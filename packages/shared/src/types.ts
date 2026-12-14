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

const StringArrayField = z
  .array(z.string())
  .nullish()
  .transform((v) => v ?? []);

const NormalizedActionSchema = z.preprocess((val) => {
  if (typeof val !== "string") return val;
  const lower = val.trim().toLowerCase();
  if (["create", "add", "new"].includes(lower)) return "create";
  if (["modify", "update", "edit", "replace", "overwrite"].includes(lower)) return "modify";
  if (["delete", "remove"].includes(lower)) return "delete";
  return lower;
}, z.enum(["create", "modify", "delete"]));

export const FileOperationSchema = z.object({
  path: z.string().trim().min(1).max(260),
  action: NormalizedActionSchema,
  content: z
    .string()
    .nullish()
    .transform((v) => (v === null ? undefined : v)),
  reason: z
    .string()
    .nullish()
    .transform((v) => (v ? v.slice(0, 500) : undefined)),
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
  needsReview: z
    .boolean()
    .nullish()
    .transform((v) => v ?? false),
  reviewReason: z
    .string()
    .nullish()
    .transform((v) => (v ? v : undefined)),
  detectedExercises: z
    .array(
      z.object({
        title: z.string().min(1),
        statement: z.string().min(1),
        examples: StringArrayField,
        mandatoryRequirements: StringArrayField,
        optionalRequirements: StringArrayField,
        technicalConstraints: StringArrayField,
        ambiguousOrIllegibleParts: StringArrayField,
      })
    )
    .nullish()
    .transform((v) => v ?? []),
  targetFiles: StringArrayField,
  confidence: z
    .number()
    .min(0)
    .max(1)
    .nullish()
    .transform((v) => v ?? 0.8),
  warnings: StringArrayField,
});

export type ExerciseAnalysis = z.infer<typeof ExerciseAnalysisSchema>;

export const ImplementationPlanSchema = z.object({
  summary: z
    .string()
    .min(1)
    .transform((v) => v.slice(0, 1000)),
  commitMessage: z
    .string()
    .nullish()
    .transform((v) => (v ? v.slice(0, 200) : undefined)),
  files: z.array(FileOperationSchema).min(1),
  tests: StringArrayField,
  warnings: StringArrayField,
});

export type ImplementationPlan = z.infer<typeof ImplementationPlanSchema>;

export interface JobSummaryDTO {
  id: string;
  title: string;
  status: JobStatus;
  skipGitHub: boolean;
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
    content: string | null;
  }>;
}

export interface AuthUserDTO {
  id: string;
  email: string;
  name: string;
  telegramLinked: boolean;
}
