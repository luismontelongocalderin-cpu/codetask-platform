import type { JobSummaryDTO } from "@codetask/shared";
import { Eye, ExternalLink, FileCode2, GitBranch, GitCommitHorizontal } from "lucide-react";
import { StatusBadge } from "./StatusBadge";

function formatRelativeDate(iso: string): string {
  const date = new Date(iso);
  return new Intl.DateTimeFormat("es-ES", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

interface JobCardProps {
  job: JobSummaryDTO;
  detailed?: boolean;
  onInspectFiles?: (jobId: string) => void;
}

export function JobCard({ job, detailed = false, onInspectFiles }: JobCardProps) {
  return (
    <article className="rounded-2xl bg-[#0e1526] border border-slate-800/90 p-4 space-y-2.5 transition hover:border-slate-700/90 animate-fade-up">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-100 truncate">
            {job.title || `Trabajo ${job.id.slice(0, 8)}`}
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            {formatRelativeDate(job.createdAt)} · {job.imageCount}{" "}
            {job.imageCount === 1 ? "foto" : "fotos"}
          </p>
        </div>
        <StatusBadge status={job.status} />
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
        <span className="inline-flex items-center gap-1">
          <GitBranch className="w-3.5 h-3.5 text-blue-400" />
          {job.repository}
        </span>

        {job.skipGitHub && (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-950/60 border border-blue-800/60 text-blue-300 text-[11px]">
            <Eye className="w-3 h-3" />
            Sin commit
          </span>
        )}

        {job.commitSha && (
          <span className="inline-flex items-center gap-1 font-mono text-slate-300">
            <GitCommitHorizontal className="w-3.5 h-3.5 text-emerald-400" />
            {job.commitUrl ? (
              <a
                href={job.commitUrl}
                target="_blank"
                rel="noreferrer"
                className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1 underline-offset-2 hover:underline"
              >
                {job.commitSha.slice(0, 7)}
                <ExternalLink className="w-3 h-3" />
              </a>
            ) : (
              job.commitSha.slice(0, 7)
            )}
          </span>
        )}

        {job.filesModified.length > 0 && (
          <span className="inline-flex items-center gap-1">
            <FileCode2 className="w-3.5 h-3.5 text-slate-400" />
            {job.filesModified.length}{" "}
            {job.filesModified.length === 1 ? "archivo" : "archivos"}
          </span>
        )}
      </div>

      {detailed && job.filesModified.length > 0 && (
        <div className="pt-1 flex flex-wrap gap-1.5">
          {job.filesModified.map((file) => (
            <span
              key={file}
              className="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-800 font-mono text-[11px] text-slate-300"
            >
              {file}
            </span>
          ))}
        </div>
      )}

      {job.status === "COMPLETED" && job.filesModified.length > 0 && onInspectFiles && (
        <button
          type="button"
          onClick={() => onInspectFiles(job.id)}
          className="w-full py-2 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-xs font-medium text-blue-300 flex items-center justify-center gap-1.5 transition"
        >
          <Eye className="w-3.5 h-3.5" />
          Ver vista previa / descargar código
        </button>
      )}

      {job.errorMessage && (
        <p className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/60 rounded-xl px-3 py-2 leading-relaxed">
          {job.errorMessage}
        </p>
      )}
    </article>
  );
}
