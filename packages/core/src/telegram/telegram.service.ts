import { ACTIVE_JOB_STATUSES, type JobStatus } from "@codetask/shared";
import { getEnv } from "../config/env.js";
import { prisma } from "../db/prisma.js";
import { logger } from "../logger/index.js";
import {
  decryptSensitive,
  encryptSensitive,
  generateLinkCode,
  hmacSha256Hex,
  sha256Hex,
  timingSafeStringEqual,
} from "../security/crypto.js";

/**
 * Telegram setWebhook only permits [A-Za-z0-9_-] (1..256 chars) in secret_token.
 * If a hosting provider (e.g. Render generateValue) produces base64 with + / =,
 * deterministically derive a 48-char hex secret so setWebhook and verification match.
 */
function normalizeTelegramWebhookSecret(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^[A-Za-z0-9_-]{1,256}$/.test(trimmed)) {
    return trimmed;
  }
  return sha256Hex(trimmed).slice(0, 48);
}

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    text?: string;
    chat: {
      id: number;
      type: string;
      username?: string;
    };
    from?: {
      id: number;
      username?: string;
      first_name?: string;
    };
  };
}

export interface TelegramNotificationPayload {
  jobId: string;
  userId: string;
  eventKey: string;
  status: JobStatus;
  skipGitHub?: boolean;
  repoName?: string;
  filesModified?: string[];
  commitSha?: string;
  repoUrl?: string;
  commitUrl?: string;
  errorMessage?: string;
}

export interface TelegramTransport {
  sendMessage(chatId: string, text: string): Promise<void>;
}

export class HttpTelegramTransport implements TelegramTransport {
  private readonly botToken: string;
  private readonly fetchImpl: typeof fetch;

  constructor(botToken?: string, fetchImpl: typeof fetch = fetch) {
    this.botToken = botToken ?? getEnv().TELEGRAM_BOT_TOKEN;
    this.fetchImpl = fetchImpl;
  }

  async sendMessage(chatId: string, text: string): Promise<void> {
    if (!this.botToken) {
      logger.warn("TELEGRAM_BOT_TOKEN not configured; skipping outbound Telegram message");
      return;
    }

    const response = await this.fetchImpl(
      `https://api.telegram.org/bot${this.botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          disable_web_page_preview: true,
        }),
      }
    );

    if (!response.ok) {
      const errBody = await response.text();
      throw new Error(`Telegram sendMessage failed (${response.status}): ${errBody.slice(0, 300)}`);
    }
  }
}

export function formatReceivedMessage(jobId: string): string {
  return [
    "📥 CODETASK",
    "",
    "Tu ejercicio ha sido recibido.",
    "",
    `ID: ${jobId}`,
    "",
    "Estamos analizando las fotografías.",
  ].join("\n");
}

export function formatProcessingStartedMessage(jobId: string): string {
  return [
    "⚙️ CODETASK",
    "",
    "Ha comenzado el procesamiento de tu ejercicio.",
    "",
    `ID: ${jobId}`,
    "",
    "Gemini está analizando los requisitos y preparando la implementación.",
  ].join("\n");
}

export function formatCompletedMessage(params: {
  repoName: string;
  filesModified: string[];
  commitSha: string;
  repoUrl: string;
  commitUrl: string;
}): string {
  const filesList =
    params.filesModified.length > 0
      ? params.filesModified.map((f) => `- ${f}`).join("\n")
      : "- (sin cambios)";

  return [
    "✅ EJERCICIO COMPLETADO",
    "",
    "El ejercicio se ha implementado correctamente.",
    "",
    `Repositorio: ${params.repoName}`,
    "",
    "Archivos modificados:",
    filesList,
    "",
    `Commit: ${params.commitSha}`,
    "",
    "Repositorio:",
    params.repoUrl,
    "",
    "Commit:",
    params.commitUrl,
  ].join("\n");
}

export function formatSaturationMessage(jobId: string): string {
  return [
    "⏳ CODETASK — ALTA DEMANDA EN GEMINI",
    "",
    "El servicio de IA está temporalmente saturado (503/429).",
    "",
    `ID: ${jobId}`,
    "",
    "No tienes que hacer nada: CodeTask seguirá reintentando automáticamente hasta completar el ejercicio y avisarte aquí.",
  ].join("\n");
}

export function formatPreviewReadyMessage(params: {
  jobId: string;
  filesModified: string[];
  appUrl: string;
}): string {
  const filesList =
    params.filesModified.length > 0
      ? params.filesModified.map((f) => `- ${f}`).join("\n")
      : "- (sin cambios)";

  return [
    "✅ EJERCICIO LISTO (SOLO VISTA PREVIA)",
    "",
    "El ejercicio se ha resuelto y validado sin crear ningún commit en GitHub.",
    "",
    `ID: ${params.jobId}`,
    "",
    "Archivos generados:",
    filesList,
    "",
    "Ábrelo y descárgalo en CodeTask:",
    params.appUrl,
  ].join("\n");
}

export function formatErrorMessage(jobId: string, errorMessage: string): string {
  return [
    "❌ ERROR EN EL EJERCICIO",
    "",
    "No ha sido posible completar el trabajo.",
    "",
    `ID: ${jobId}`,
    "",
    "Motivo:",
    errorMessage,
  ].join("\n");
}

export class TelegramService {
  private readonly transport: TelegramTransport;
  private readonly webhookSecret: string;

  constructor(options?: { transport?: TelegramTransport; webhookSecret?: string }) {
    this.transport = options?.transport ?? new HttpTelegramTransport();
    this.webhookSecret = normalizeTelegramWebhookSecret(
      options?.webhookSecret ?? getEnv().TELEGRAM_WEBHOOK_SECRET
    );
  }

  verifyWebhookSecret(headerValue: string | undefined): boolean {
    if (!this.webhookSecret) {
      // Only permit unsigned webhook in non-production local testing
      return getEnv().NODE_ENV !== "production";
    }
    if (!headerValue) return false;
    return timingSafeStringEqual(headerValue, this.webhookSecret);
  }

  /**
   * Registers the HTTPS Telegram webhook automatically when TELEGRAM_BOT_TOKEN
   * and PUBLIC_API_URL (or Render's RENDER_EXTERNAL_URL) are configured.
   */
  async registerWebhookIfConfigured(): Promise<boolean> {
    const env = getEnv();
    const baseUrl = (env.PUBLIC_API_URL || env.RENDER_EXTERNAL_URL).replace(/\/$/, "");
    if (!env.TELEGRAM_BOT_TOKEN) {
      logger.warn("Skipping Telegram setWebhook: TELEGRAM_BOT_TOKEN is empty");
      return false;
    }
    if (!baseUrl || !baseUrl.startsWith("https://")) {
      logger.warn(
        { baseUrl },
        "Skipping Telegram setWebhook: PUBLIC_API_URL / RENDER_EXTERNAL_URL is missing or not HTTPS"
      );
      return false;
    }

    const webhookUrl = `${baseUrl}/api/telegram/webhook`;
    const response = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setWebhook`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: webhookUrl,
          ...(this.webhookSecret ? { secret_token: this.webhookSecret } : {}),
          allowed_updates: ["message"],
        }),
      }
    );

    const bodyText = await response.text();
    if (!response.ok) {
      throw new Error(`Telegram setWebhook failed (${response.status}): ${bodyText.slice(0, 300)}`);
    }

    logger.info({ webhookUrl, telegramResponse: bodyText.slice(0, 200) }, "Telegram webhook registered automatically");
    return true;
  }

  /**
   * Handles incoming Telegram bot commands: /start, /status, /help.
   */
  async handleWebhookUpdate(update: TelegramUpdate): Promise<void> {
    const message = update.message;
    if (!message || !message.text) return;

    const chatId = String(message.chat.id);
    const username = message.from?.username ?? message.chat.username ?? null;
    const command = message.text.trim().split(/\s+/)[0]?.toLowerCase() ?? "";

    if (command === "/start") {
      const code = generateLinkCode(6);
      const codeHash = hmacSha256Hex(code);
      const chatIdHash = hmacSha256Hex(chatId);
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      await prisma.telegramLinkCode.create({
        data: {
          codeHash,
          encryptedChatId: encryptSensitive(chatId),
          chatIdHash,
          username,
          expiresAt,
        },
      });

      const appUrl = getEnv().APP_URL;
      await this.transport.sendMessage(
        chatId,
        [
          "👋 Bienvenido a CodeTask.",
          "",
          "Para vincular tu cuenta de forma segura, entra en CodeTask e introduce este código temporal (válido 15 minutos):",
          "",
          `🔑 Código: ${code}`,
          "",
          `App: ${appUrl}`,
        ].join("\n")
      );
      return;
    }

    if (command === "/help") {
      await this.transport.sendMessage(
        chatId,
        [
          "ℹ️ Ayuda de CodeTask",
          "",
          "/start — Generar código para vincular tu cuenta",
          "/status — Consultar trabajos pendientes y en ejecución",
          "/help — Mostrar esta ayuda",
          "",
          "Envía las fotografías de tus ejercicios desde la app móvil de CodeTask y te avisaré aquí cuando el commit esté listo en GitHub.",
        ].join("\n")
      );
      return;
    }

    if (command === "/status") {
      const chatIdHash = hmacSha256Hex(chatId);
      const connection = await prisma.telegramConnection.findUnique({
        where: { chatIdHash },
        include: {
          user: {
            include: {
              jobs: {
                orderBy: { createdAt: "desc" },
                take: 10,
              },
            },
          },
        },
      });

      if (!connection || !connection.active) {
        await this.transport.sendMessage(
          chatId,
          "🔒 Este chat aún no está vinculado a ninguna cuenta de CodeTask. Envía /start para obtener un código de vinculación."
        );
        return;
      }

      const activeJobs = connection.user.jobs.filter((job) =>
        ACTIVE_JOB_STATUSES.has(job.status as JobStatus)
      );

      if (activeJobs.length === 0) {
        const lastJob = connection.user.jobs[0];
        const tail = lastJob
          ? `\n\nÚltimo trabajo: ${lastJob.id} (${lastJob.status})`
          : "";
        await this.transport.sendMessage(
          chatId,
          `✨ No hay trabajos pendientes ni en ejecución en este momento.${tail}`
        );
        return;
      }

      const lines = activeJobs.map(
        (job) => `• ${job.id} — ${job.title} [${job.status}]`
      );
      await this.transport.sendMessage(
        chatId,
        [
          `📊 Trabajos activos (${activeJobs.length}):`,
          "",
          ...lines,
        ].join("\n")
      );
      return;
    }

    await this.transport.sendMessage(
      chatId,
      "Comando no reconocido. Usa /start, /status o /help."
    );
  }

  /**
   * Verifies a temporary linking code from an authenticated CodeTask user and saves encrypted chat_id.
   */
  async verifyAndLinkCode(userId: string, rawCode: string): Promise<{ linked: boolean }> {
    const normalized = rawCode.trim().toUpperCase();
    const codeHash = hmacSha256Hex(normalized);

    const record = await prisma.telegramLinkCode.findUnique({
      where: { codeHash },
    });

    if (!record || record.consumedAt || record.expiresAt.getTime() < Date.now()) {
      throw new Error("Código de vinculación inválido o expirado. Solicita uno nuevo con /start en Telegram.");
    }

    await prisma.$transaction([
      prisma.telegramLinkCode.update({
        where: { id: record.id },
        data: { consumedAt: new Date() },
      }),
      // Detach any previous user bound to the same chat_id before re-binding
      prisma.telegramConnection.deleteMany({
        where: {
          chatIdHash: record.chatIdHash,
          NOT: { userId },
        },
      }),
      prisma.telegramConnection.upsert({
        where: { userId },
        update: {
          encryptedChatId: record.encryptedChatId,
          chatIdHash: record.chatIdHash,
          username: record.username,
          active: true,
          verifiedAt: new Date(),
        },
        create: {
          userId,
          encryptedChatId: record.encryptedChatId,
          chatIdHash: record.chatIdHash,
          username: record.username,
          active: true,
        },
      }),
    ]);

    try {
      const chatId = decryptSensitive(record.encryptedChatId);
      await this.transport.sendMessage(
        chatId,
        "✅ Tu chat de Telegram ha sido vinculado correctamente a CodeTask. Recibirás aquí las notificaciones de tus ejercicios."
      );
    } catch (err) {
      logger.warn({ err, userId }, "Linked Telegram account but confirmation message failed");
    }

    return { linked: true };
  }

  /**
   * Sends a deduplicated Telegram notification for a specific job milestone.
   * Retries of the same stage never send duplicate messages thanks to (jobId, eventKey) tracking.
   */
  async notifyJobEventOnce(payload: TelegramNotificationPayload): Promise<boolean> {
    const existingEvent = await prisma.jobEvent.findUnique({
      where: {
        jobId_eventKey: {
          jobId: payload.jobId,
          eventKey: payload.eventKey,
        },
      },
    });

    if (existingEvent?.notifiedTelegram) {
      logger.debug(
        { jobId: payload.jobId, eventKey: payload.eventKey },
        "Skipping duplicate Telegram notification"
      );
      return false;
    }

    const connection = await prisma.telegramConnection.findUnique({
      where: { userId: payload.userId },
    });

    let text: string;
    if (payload.eventKey === "TELEGRAM_SATURATED") {
      text = formatSaturationMessage(payload.jobId);
    } else if (payload.status === "RECEIVED") {
      text = formatReceivedMessage(payload.jobId);
    } else if (payload.status === "ANALYZING") {
      text = formatProcessingStartedMessage(payload.jobId);
    } else if (payload.status === "COMPLETED" && payload.skipGitHub) {
      text = formatPreviewReadyMessage({
        jobId: payload.jobId,
        filesModified: payload.filesModified ?? [],
        appUrl: getEnv().APP_URL,
      });
    } else if (payload.status === "COMPLETED") {
      text = formatCompletedMessage({
        repoName: payload.repoName ?? getEnv().GITHUB_REPO,
        filesModified: payload.filesModified ?? [],
        commitSha: payload.commitSha ?? "N/A",
        repoUrl: payload.repoUrl ?? "",
        commitUrl: payload.commitUrl ?? "",
      });
    } else {
      text = formatErrorMessage(
        payload.jobId,
        payload.errorMessage ?? "Error inesperado durante el procesamiento."
      );
    }

    let sent = false;
    if (connection && connection.active) {
      try {
        const chatId = decryptSensitive(connection.encryptedChatId);
        await this.transport.sendMessage(chatId, text);
        sent = true;
      } catch (err) {
        logger.error({ err, jobId: payload.jobId, eventKey: payload.eventKey }, "Telegram notify failed");
      }
    }

    await prisma.jobEvent.upsert({
      where: {
        jobId_eventKey: {
          jobId: payload.jobId,
          eventKey: payload.eventKey,
        },
      },
      update: {
        notifiedTelegram: sent ? true : existingEvent?.notifiedTelegram ?? false,
      },
      create: {
        jobId: payload.jobId,
        status: payload.status,
        eventKey: payload.eventKey,
        message: text.slice(0, 500),
        notifiedTelegram: sent,
      },
    });

    return sent;
  }
}
