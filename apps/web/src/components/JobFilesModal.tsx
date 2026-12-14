import { useEffect, useMemo, useState } from "react";
import type { JobDetailDTO } from "@codetask/shared";
import { Check, Code2, Copy, Download, Eye, Loader2, X } from "lucide-react";
import { fetchJobDetail } from "../lib/api";

interface JobFilesModalProps {
  jobId: string | null;
  onClose: () => void;
}

function buildLivePreviewHtml(files: JobDetailDTO["files"]): string | null {
  const htmlFile = files.find((f) => f.path.toLowerCase().endsWith(".html") && f.content);
  if (!htmlFile?.content) return null;

  let doc = htmlFile.content;
  const cssFiles = files.filter((f) => f.path.toLowerCase().endsWith(".css") && f.content);
  const jsFiles = files.filter((f) => f.path.toLowerCase().endsWith(".js") && f.content);

  // Inline modified CSS files into the live preview document
  for (const css of cssFiles) {
    const escaped = css.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const linkPattern = new RegExp(`<link[^>]+href=["'](?:\\./)?${escaped}["'][^>]*>`, "gi");
    const inlineStyle = `<style>\n${css.content}\n</style>`;
    if (linkPattern.test(doc)) {
      doc = doc.replace(linkPattern, inlineStyle);
    } else if (doc.includes("</head>")) {
      doc = doc.replace("</head>", `${inlineStyle}\n</head>`);
    } else {
      doc = `${inlineStyle}\n${doc}`;
    }
  }

  // Inline modified JS files into the live preview document
  for (const js of jsFiles) {
    const escaped = js.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const scriptPattern = new RegExp(
      `<script[^>]+src=["'](?:\\./)?${escaped}["'][^>]*>\\s*</script>`,
      "gi"
    );
    const inlineScript = `<script>\n${js.content}\n</script>`;
    if (scriptPattern.test(doc)) {
      doc = doc.replace(scriptPattern, inlineScript);
    } else if (doc.includes("</body>")) {
      doc = doc.replace("</body>", `${inlineScript}\n</body>`);
    } else {
      doc = `${doc}\n${inlineScript}`;
    }
  }

  return doc;
}

export function JobFilesModal({ jobId, onClose }: JobFilesModalProps) {
  const [detail, setDetail] = useState<JobDetailDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [mode, setMode] = useState<"code" | "preview">("code");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!jobId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDetail(null);
    setMode("code");

    fetchJobDetail(jobId)
      .then(({ job }) => {
        if (cancelled) return;
        setDetail(job);
        setSelectedPath(job.files[0]?.path ?? null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "No se pudieron cargar los archivos.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [jobId]);

  const activeFile = useMemo(
    () => detail?.files.find((f) => f.path === selectedPath) ?? detail?.files[0] ?? null,
    [detail, selectedPath]
  );

  const previewHtml = useMemo(
    () => (detail ? buildLivePreviewHtml(detail.files) : null),
    [detail]
  );

  if (!jobId) return null;

  async function handleCopy() {
    if (!activeFile?.content) return;
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  }

  function handleDownload(file: { path: string; content: string | null }) {
    if (file.content == null) return;
    const blob = new Blob([file.content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.path.split("/").pop() || "archivo.txt";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#070b14]/98 safe-top safe-bottom">
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-white truncate">
            {detail?.title || "Código generado"}
          </h2>
          {detail?.skipGitHub && (
            <p className="text-[11px] text-blue-300">Solo vista previa · sin commit en GitHub</p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-2 rounded-full bg-slate-900 text-slate-300 hover:text-white"
          aria-label="Cerrar"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {loading ? (
        <div className="flex-1 flex items-center justify-center">
          <Loader2 className="w-6 h-6 text-blue-500 animate-spin" />
        </div>
      ) : error ? (
        <div className="p-6 text-center text-sm text-rose-300">{error}</div>
      ) : !detail || detail.files.length === 0 ? (
        <div className="p-6 text-center text-sm text-slate-400">
          Este trabajo no tiene contenido de archivos guardado.
        </div>
      ) : (
        <>
          {/* File tabs + Code/Preview switch */}
          <div className="px-4 py-2.5 border-b border-slate-800/80 flex items-center justify-between gap-2 overflow-x-auto">
            <div className="flex items-center gap-1.5">
              {detail.files.map((file) => (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => {
                    setSelectedPath(file.path);
                    setMode("code");
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-mono whitespace-nowrap border transition ${
                    mode === "code" && activeFile?.path === file.path
                      ? "bg-blue-600/20 border-blue-500/60 text-blue-200"
                      : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {file.path}
                </button>
              ))}
            </div>

            {previewHtml && (
              <button
                type="button"
                onClick={() => setMode((prev) => (prev === "code" ? "preview" : "code"))}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium whitespace-nowrap border flex items-center gap-1.5 transition shrink-0 ${
                  mode === "preview"
                    ? "bg-emerald-600/20 border-emerald-500/60 text-emerald-200"
                    : "bg-slate-900 border-slate-700 text-slate-200 hover:border-blue-500"
                }`}
              >
                {mode === "preview" ? (
                  <>
                    <Code2 className="w-3.5 h-3.5" />
                    Código
                  </>
                ) : (
                  <>
                    <Eye className="w-3.5 h-3.5" />
                    Vista previa
                  </>
                )}
              </button>
            )}
          </div>

          {mode === "preview" && previewHtml ? (
            <div className="flex-1 bg-white">
              <iframe
                title="Vista previa del ejercicio"
                sandbox="allow-scripts"
                srcDoc={previewHtml}
                className="w-full h-full border-0"
              />
            </div>
          ) : (
            <>
              <div className="px-4 py-2 bg-[#0c1222] border-b border-slate-800/70 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={handleCopy}
                  disabled={!activeFile?.content}
                  className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5 disabled:opacity-40"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      Copiado
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copiar
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => activeFile && handleDownload(activeFile)}
                  disabled={!activeFile?.content}
                  className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-40"
                >
                  <Download className="w-3.5 h-3.5" />
                  Descargar
                </button>
              </div>
              <pre className="flex-1 overflow-auto p-4 text-xs font-mono text-slate-200 leading-relaxed bg-[#070b14] whitespace-pre-wrap break-words">
                {activeFile?.content ?? "(Sin contenido guardado para este archivo)"}
              </pre>
            </>
          )}
        </>
      )}
    </div>
  );
}
