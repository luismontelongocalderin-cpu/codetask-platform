import { Router } from "express";
import { z } from "zod";
import { hashPassword, prisma, signAuthToken, verifyPassword } from "@codetask/core";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";

const RegisterSchema = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(160),
  password: z.string().min(8).max(128),
});

const LoginSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(1).max(128),
});

export function createAuthRouter(): Router {
  const router = Router();

  router.post("/register", async (req, res, next) => {
    try {
      const parsed = RegisterSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Datos de registro inválidos" });
        return;
      }

      const email = parsed.data.email.toLowerCase();
      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing) {
        res.status(409).json({ error: "Ya existe una cuenta con ese correo electrónico" });
        return;
      }

      const user = await prisma.user.create({
        data: {
          email,
          name: parsed.data.name,
          passwordHash: hashPassword(parsed.data.password),
        },
        include: { telegramConnection: true },
      });

      const token = signAuthToken({ sub: user.id, email: user.email });
      res.status(201).json({
        token,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          telegramLinked: Boolean(user.telegramConnection?.active),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/login", async (req, res, next) => {
    try {
      const parsed = LoginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Credenciales inválidas" });
        return;
      }

      const email = parsed.data.email.toLowerCase();
      const user = await prisma.user.findUnique({
        where: { email },
        include: { telegramConnection: true },
      });

      if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
        res.status(401).json({ error: "Correo o contraseña incorrectos" });
        return;
      }

      const token = signAuthToken({ sub: user.id, email: user.email });
      res.json({
        token,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          telegramLinked: Boolean(user.telegramConnection?.active),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/me", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = await prisma.user.findUnique({
        where: { id: req.user!.id },
        include: { telegramConnection: true },
      });
      if (!user) {
        res.status(401).json({ error: "Usuario no encontrado" });
        return;
      }
      res.json({
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          telegramLinked: Boolean(user.telegramConnection?.active),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
