import { z } from "zod";

export const JOB_STATUSES = [
  "RECEIVED",
  "QUEUED",
  "ANALYZING",
  "PLANNING",
  "IMPLEMENTING",
  "VALIDATING",
  "COMMITTING",
  "COMPLETED",
  "FAILED",
  "NEEDS_REVIEW",
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

export const TERMINAL_JOB_STATUSES: ReadonlySet<JobStatus> = new Set([
  "COMPLETED",
  "FAILED",
  "NEEDS_REVIEW",
]);

export const ACTIVE_JOB_STATUSES: ReadonlySet<JobStatus> = new Set([
  "RECEIVED",
  "QUEUED",
  "ANALYZING",
  "PLANNING",
  "IMPLEMENTING",
  "VALIDATING",
  "COMMITTING",
]);

export const ALLOWED_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
] as const;

export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export const FileOperationSchema = z.object({
  path: z.string().min(1).max(260),
  action: z.enum(["create", "modify", "delete"]),
  content: z.string().optional(),
  reason: z.string().max(500).optional(),
}).refine(
  (file) => file.action === "delete" || typeof file.content === "string",
  {
    message: "Content is required for create and modify actions",
    path: ["content"],
  }
);

export type FileOperation = z.infer<typeof FileOperationSchema>;

export const ExerciseAnalysisSchema = z.object({
  legible: z.boolean(),
  needsReview: z.boolean().default(false),
  reviewReason: z.string().optional(),
  detectedExercises: z.array(
    z.object({
      title: z.string().min(1),
      statement: z.string().min(1),
      examples: z.array(z.string()).default([]),
      mandatoryRequirements: z.array(z.string()).default([]),
      optionalRequirements: z.array(z.string()).default([]),
      technicalConstraints: z.array(z.string()).default([]),
      ambiguousOrIllegibleParts: z.array(z.string()).default([]),
    })
  ),
  targetFiles: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(1).default(0.8),
  warnings: z.array(z.string()).default([]),
});

export type ExerciseAnalysis = z.infer<typeof ExerciseAnalysisSchema>;

export const ImplementationPlanSchema = z.object({
  summary: z.string().min(1).max(1000),
  commitMessage: z.string().min(1).max(200).optional(),
  files: z.array(FileOperationSchema).min(1),
  tests: z.array(z.string()).default([]),
  warnings: z.array(z.string()).default([]),
});

export type ImplementationPlan = z.infer<typeof ImplementationPlanSchema>;

export interface JobSummaryDTO {
  id: string;
  title: string;
  status: JobStatus;
  repository: string;
  branchName: string | null;
  commitSha: string | null;
  commitUrl: string | null;
  errorMessage: string | null;
  retryCount: number;
  imageCount: number;
  filesModified: string[];
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface JobEventDTO {
  id: string;
  status: JobStatus;
  message: string;
  createdAt: string;
}

export interface JobDetailDTO extends JobSummaryDTO {
  analysisResult: ExerciseAnalysis | null;
  events: JobEventDTO[];
  files: Array<{
    path: string;
    action: string;
    validated: boolean;
  }>;
}

export interface AuthUserDTO {
  id: string;
  email: string;
  name: string;
  telegramLinked: boolean;
}
