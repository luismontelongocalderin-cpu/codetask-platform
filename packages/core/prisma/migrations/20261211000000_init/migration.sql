-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM (
  'RECEIVED',
  'QUEUED',
  'ANALYZING',
  'PLANNING',
  'IMPLEMENTING',
  'VALIDATING',
  'COMMITTING',
  'COMPLETED',
  'FAILED',
  'NEEDS_REVIEW'
);

-- CreateEnum
CREATE TYPE "FileAction" AS ENUM ('CREATE', 'MODIFY', 'DELETE');

-- CreateTable
CREATE TABLE "User" (
  "id" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "passwordHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RepositoryConfig" (
  "id" TEXT NOT NULL,
  "owner" TEXT NOT NULL,
  "repo" TEXT NOT NULL,
  "baseBranch" TEXT NOT NULL DEFAULT 'main',
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RepositoryConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Job" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "repositoryConfigId" TEXT NOT NULL,
  "title" TEXT NOT NULL DEFAULT 'Nuevo ejercicio',
  "status" "JobStatus" NOT NULL DEFAULT 'RECEIVED',
  "idempotencyKey" TEXT NOT NULL,
  "branchName" TEXT,
  "baseCommitSha" TEXT,
  "commitSha" TEXT,
  "commitUrl" TEXT,
  "analysisResult" JSONB,
  "implementationPlan" JSONB,
  "errorMessage" TEXT,
  "retryCount" INTEGER NOT NULL DEFAULT 0,
  "correctionAttempts" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobImage" (
  "id" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "storageKey" TEXT NOT NULL,
  "originalName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "sha256" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "JobImage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobFile" (
  "id" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "action" "FileAction" NOT NULL,
  "contentSha256" TEXT,
  "validated" BOOLEAN NOT NULL DEFAULT false,
  "validationNotes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "JobFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TelegramConnection" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "encryptedChatId" TEXT NOT NULL,
  "chatIdHash" TEXT NOT NULL,
  "username" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TelegramConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TelegramLinkCode" (
  "id" TEXT NOT NULL,
  "codeHash" TEXT NOT NULL,
  "encryptedChatId" TEXT NOT NULL,
  "chatIdHash" TEXT NOT NULL,
  "username" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TelegramLinkCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobEvent" (
  "id" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "status" "JobStatus" NOT NULL,
  "eventKey" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "metadata" JSONB,
  "notifiedTelegram" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "JobEvent_pkey" PRIMARY KEY ("id")
);

-- Indexes & Uniques
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX "RepositoryConfig_owner_repo_key" ON "RepositoryConfig"("owner", "repo");
CREATE UNIQUE INDEX "Job_idempotencyKey_key" ON "Job"("idempotencyKey");
CREATE INDEX "Job_userId_createdAt_idx" ON "Job"("userId", "createdAt" DESC);
CREATE INDEX "Job_status_idx" ON "Job"("status");
CREATE UNIQUE INDEX "JobImage_storageKey_key" ON "JobImage"("storageKey");
CREATE INDEX "JobImage_jobId_idx" ON "JobImage"("jobId");
CREATE INDEX "JobImage_expiresAt_deletedAt_idx" ON "JobImage"("expiresAt", "deletedAt");
CREATE UNIQUE INDEX "JobFile_jobId_path_key" ON "JobFile"("jobId", "path");
CREATE INDEX "JobFile_jobId_idx" ON "JobFile"("jobId");
CREATE UNIQUE INDEX "TelegramConnection_userId_key" ON "TelegramConnection"("userId");
CREATE UNIQUE INDEX "TelegramConnection_chatIdHash_key" ON "TelegramConnection"("chatIdHash");
CREATE UNIQUE INDEX "TelegramLinkCode_codeHash_key" ON "TelegramLinkCode"("codeHash");
CREATE INDEX "TelegramLinkCode_expiresAt_idx" ON "TelegramLinkCode"("expiresAt");
CREATE UNIQUE INDEX "JobEvent_jobId_eventKey_key" ON "JobEvent"("jobId", "eventKey");
CREATE INDEX "JobEvent_jobId_createdAt_idx" ON "JobEvent"("jobId", "createdAt");

-- Foreign Keys
ALTER TABLE "Job" ADD CONSTRAINT "Job_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Job" ADD CONSTRAINT "Job_repositoryConfigId_fkey" FOREIGN KEY ("repositoryConfigId") REFERENCES "RepositoryConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JobImage" ADD CONSTRAINT "JobImage_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "JobFile" ADD CONSTRAINT "JobFile_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelegramConnection" ADD CONSTRAINT "TelegramConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "JobEvent" ADD CONSTRAINT "JobEvent_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;
