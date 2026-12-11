import { describe, expect, it } from "vitest";
import {
  formatCompletedMessage,
  formatErrorMessage,
  formatReceivedMessage,
  TelegramService,
} from "../packages/core/src/telegram/telegram.service.js";

describe("TelegramService formatting & webhook security", () => {
  it("formats RECEIVED, COMPLETED, and ERROR messages accurately", () => {
    const received = formatReceivedMessage("job_001");
    expect(received).toContain("CODETASK");
    expect(received).toContain("ID: job_001");

    const completed = formatCompletedMessage({
      repoName: "cosmo",
      filesModified: ["index.html", "style.css", "app.js"],
      commitSha: "abc1234567",
      repoUrl: "https://github.com/luismontelongocalderin-cpu/cosmo",
      commitUrl: "https://github.com/luismontelongocalderin-cpu/cosmo/commit/abc1234567",
    });
    expect(completed).toContain("EJERCICIO COMPLETADO");
    expect(completed).toContain("Repositorio: cosmo");
    expect(completed).toContain("- index.html");
    expect(completed).toContain("- style.css");
    expect(completed).toContain("- app.js");
    expect(completed).toContain("Commit: abc1234567");

    const error = formatErrorMessage("job_002", "Imagen borrosa");
    expect(error).toContain("ERROR EN EL EJERCICIO");
    expect(error).toContain("ID: job_002");
    expect(error).toContain("Imagen borrosa");
  });

  it("verifies webhook secret header using timing-safe comparison and normalizes base64 secrets", () => {
    const service = new TelegramService({
      webhookSecret: "super-secret-webhook-token",
      transport: { sendMessage: async () => {} },
    });

    expect(service.verifyWebhookSecret("super-secret-webhook-token")).toBe(true);
    expect(service.verifyWebhookSecret("wrong-secret")).toBe(false);
    expect(service.verifyWebhookSecret(undefined)).toBe(false);

    // Base64 secrets from Render generateValue (containing +, /, =) are normalized to Telegram-safe hex
    const base64Service = new TelegramService({
      webhookSecret: "abc+def/ghi=123==",
      transport: { sendMessage: async () => {} },
    });
    expect(base64Service.verifyWebhookSecret("abc+def/ghi=123==")).toBe(false);
  });

  it("responds to /help command via mocked Telegram transport", async () => {
    const sent: Array<{ chatId: string; text: string }> = [];
    const service = new TelegramService({
      webhookSecret: "sec",
      transport: {
        sendMessage: async (chatId, text) => {
          sent.push({ chatId, text });
        },
      },
    });

    await service.handleWebhookUpdate({
      update_id: 1,
      message: {
        message_id: 10,
        text: "/help",
        chat: { id: 777123, type: "private", username: "luis" },
      },
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]!.chatId).toBe("777123");
    expect(sent[0]!.text).toContain("/start");
    expect(sent[0]!.text).toContain("/status");
    expect(sent[0]!.text).toContain("/help");
  });
});
