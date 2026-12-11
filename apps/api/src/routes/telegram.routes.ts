import { Router } from "express";
import { z } from "zod";
import { prisma, type TelegramService, type TelegramUpdate } from "@codetask/core";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";

const LinkCodeSchema = z.object({
  code: z.string().trim().min(4).max(16),
});

export function createTelegramRouter(telegram: TelegramService): Router {
  const router = Router();

  router.get("/status", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const connection = await prisma.telegramConnection.findUnique({
        where: { userId: req.user!.id },
        select: { active: true, verifiedAt: true },
      });

      res.json({
        linked: Boolean(connection?.active),
        linkedAt: connection?.verifiedAt?.toISOString() ?? null,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/link", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = LinkCodeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Introduce un código de vinculación válido." });
        return;
      }

      await telegram.verifyAndLinkCode(req.user!.id, parsed.data.code);
      res.json({
        linked: true,
        message: "Tu cuenta de Telegram se ha vinculado correctamente.",
      });
    } catch (err) {
      if (err instanceof Error && err.message.includes("inválido o expirado")) {
        res.status(400).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  /**
   * POST /api/telegram/webhook
   * Secured via Telegram's X-Telegram-Bot-Api-Secret-Token header.
   */
  router.post("/webhook", async (req, res, next) => {
    try {
      const secretHeader = req.header("x-telegram-bot-api-secret-token");
      if (!telegram.verifyWebhookSecret(secretHeader)) {
        res.status(403).json({ error: "Forbidden webhook request" });
        return;
      }

      await telegram.handleWebhookUpdate(req.body as TelegramUpdate);
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
