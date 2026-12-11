import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  __codetaskPrisma?: PrismaClient;
};

export const prisma: PrismaClient =
  globalForPrisma.__codetaskPrisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.__codetaskPrisma = prisma;
}
