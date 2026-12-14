-- AlterTable
ALTER TABLE "Job" ADD COLUMN "skipGitHub" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "JobFile" ADD COLUMN "content" TEXT;
