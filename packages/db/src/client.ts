import { PrismaClient } from "./generated";

declare global {
  // eslint-disable-next-line no-var
  var __storyreelPrisma: PrismaClient | undefined;
}

export const prisma: PrismaClient =
  globalThis.__storyreelPrisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalThis.__storyreelPrisma = prisma;
}

export * from "./generated";
