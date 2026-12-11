import type { NextFunction, Request, Response } from "express";
import { verifyAuthToken } from "@codetask/core";

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
  };
}

export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    res.status(401).json({ error: "Autenticación requerida", code: "UNAUTHORIZED" });
    return;
  }

  const token = header.slice("Bearer ".length).trim();
  try {
    const payload = verifyAuthToken(token);
    req.user = { id: payload.sub, email: payload.email };
    next();
  } catch {
    res.status(401).json({ error: "Sesión inválida o expirada", code: "INVALID_TOKEN" });
  }
}
