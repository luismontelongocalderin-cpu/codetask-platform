import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../src/security/crypto.js";

const prisma = new PrismaClient();

async function main() {
  const owner = process.env.GITHUB_OWNER || "luismontelongocalderin-cpu";
  const repo = process.env.GITHUB_REPO || "cosmo";
  const baseBranch = process.env.GITHUB_BASE_BRANCH || "main";

  await prisma.repositoryConfig.upsert({
    where: { owner_repo: { owner, repo } },
    update: { baseBranch, active: true },
    create: { owner, repo, baseBranch, active: true },
  });

  const seedEmail = process.env.SEED_USER_EMAIL?.trim().toLowerCase();
  const seedPassword = process.env.SEED_USER_PASSWORD;

  if (seedEmail && seedPassword && seedPassword.length >= 8) {
    const existing = await prisma.user.findUnique({ where: { email: seedEmail } });
    if (!existing) {
      await prisma.user.create({
        data: {
          email: seedEmail,
          name: "Administrador CodeTask",
          passwordHash: hashPassword(seedPassword),
        },
      });
      console.log(`Seeded initial user: ${seedEmail}`);
    }
  }

  console.log(`Seeded fixed RepositoryConfig: ${owner}/${repo}@${baseBranch}`);
}

main()
  .catch((err) => {
    console.error("Prisma seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
