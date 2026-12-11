import type { JobStatus } from "@codetask/shared";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  GitCommitHorizontal,
  Loader2,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";

const STATUS_META: Record<
  JobStatus,
  { label: string; classes: string; icon: typeof Clock; spin?: boolean }
> = {
  RECEIVED: {
    label: "Recibido",
    classes: "bg-slate-800 text-slate-200 border-slate-700",
    icon: Clock,
  },
  QUEUED: {
    label: "En cola",
    classes: "bg-blue-950/70 text-blue-300 border-blue-800/60",
    icon: Clock,
  },
  ANALYZING: {
    label: "Analizando",
    classes: "bg-blue-950/80 text-blue-300 border-blue-700/70",
    icon: Sparkles,
    spin: true,
  },
  PLANNING: {
    label: "Planificando",
    classes: "bg-indigo-950/80 text-indigo-300 border-indigo-700/70",
    icon: Loader2,
    spin: true,
  },
  IMPLEMENTING: {
    label: "Implementando",
    classes: "bg-sky-950/80 text-sky-300 border-sky-700/70",
    icon: Cpu,
  },
  VALIDATING: {
    label: "Validando",
    classes: "bg-cyan-950/80 text-cyan-300 border-cyan-700/70",
    icon: ShieldCheck,
  },
  COMMITTING: {
    label: "Publicando",
    classes: "bg-blue-950/80 text-blue-200 border-blue-600/70",
    icon: GitCommitHorizontal,
  },
  COMPLETED: {
    label: "Completado",
    classes: "bg-emerald-950/70 text-emerald-300 border-emerald-700/60",
    icon: CheckCircle2,
  },
  FAILED: {
    label: "Error",
    classes: "bg-rose-950/70 text-rose-300 border-rose-800/70",
    icon: XCircle,
  },
  NEEDS_REVIEW: {
    label: "Revisar foto",
    classes: "bg-amber-950/70 text-amber-300 border-amber-700/60",
    icon: AlertTriangle,
  },
};

export function StatusBadge({ status }: { status: JobStatus }) {
  const meta = STATUS_META[status] ?? STATUS_META.RECEIVED;
  const Icon = meta.icon;

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${meta.classes}`}
    >
      <Icon className={`w-3.5 h-3.5 ${meta.spin ? "animate-spin" : ""}`} />
      {meta.label}
    </span>
  );
}
