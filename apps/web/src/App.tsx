import { ChangeEvent, useCallback, useEffect, useRef, useState } from "react";
import { ACTIVE_JOB_STATUSES, type AuthUserDTO, type JobSummaryDTO } from "@codetask/shared";
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Code2,
  Download,
  History,
  ImagePlus,
  Loader2,
  LogOut,
  Send,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import {
  ApiError,
  checkBackendHealth,
  fetchJobs,
  fetchMe,
  getAuthToken,
  setAuthToken,
  submitJob,
} from "./lib/api";
import {
  formatFileSize,
  MAX_IMAGES_PER_JOB,
  prepareImageForUpload,
  type PreparedImage,
} from "./lib/imageCompression";
import { AuthView } from "./components/AuthView";
import { CameraModal } from "./components/CameraModal";
import { JobCard } from "./components/JobCard";
import { JobFilesModal } from "./components/JobFilesModal";
import { TelegramLinkModal } from "./components/TelegramLinkModal";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function App() {
  const [bootChecked, setBootChecked] = useState(false);
  const [backendAvailable, setBackendAvailable] = useState(false);
  const [user, setUser] = useState<AuthUserDTO | null>(null);
  const [activeTab, setActiveTab] = useState<"capture" | "history">("capture");

  const [images, setImages] = useState<PreparedImage[]>([]);
  const [preparingImages, setPreparingImages] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ id: string; createdAt: string } | null>(null);

  const [jobs, setJobs] = useState<JobSummaryDTO[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(false);

  const [cameraModalOpen, setCameraModalOpen] = useState(false);
  const [telegramModalOpen, setTelegramModalOpen] = useState(false);
  const [skipGitHub, setSkipGitHub] = useState(false);
  const [inspectJobId, setInspectJobId] = useState<string | null>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  const nativeCameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const handler = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  const loadJobs = useCallback(async () => {
    if (!backendAvailable) return;
    try {
      setLoadingJobs(true);
      const data = await fetchJobs();
      setJobs(data.jobs);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthToken(null);
        setUser(null);
      }
    } finally {
      setLoadingJobs(false);
    }
  }, [backendAvailable]);

  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      const apiReady = await checkBackendHealth();
      if (cancelled) return;
      setBackendAvailable(apiReady);

      if (apiReady && getAuthToken()) {
        try {
          const { user: currentUser } = await fetchMe();
          if (!cancelled) {
            setUser(currentUser);
          }
        } catch {
          setAuthToken(null);
        }
      }

      if (!cancelled) {
        setBootChecked(true);
      }
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (backendAvailable && user) {
      void loadJobs();
    }
  }, [backendAvailable, user, loadJobs]);

  // Lightweight polling ONLY while the page is open and there are active jobs
  useEffect(() => {
    if (!backendAvailable || !user) return;
    const hasActiveJobs = jobs.some((job) => ACTIVE_JOB_STATUSES.has(job.status));
    if (!hasActiveJobs) return;

    const timer = window.setInterval(() => {
      void loadJobs();
    }, 6000);
    return () => window.clearInterval(timer);
  }, [backendAvailable, user, jobs, loadJobs]);

  // Cleanup preview object URLs on unmount
  useEffect(() => {
    return () => {
      images.forEach((img) => URL.revokeObjectURL(img.previewUrl));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addFiles = useCallback(
    async (incomingFiles: File[]) => {
      if (incomingFiles.length === 0) return;
      setFormError(null);
      setReceipt(null);

      const remainingSlots = MAX_IMAGES_PER_JOB - images.length;
      if (remainingSlots <= 0) {
        setFormError(`Máximo ${MAX_IMAGES_PER_JOB} fotografías por ejercicio.`);
        return;
      }

      const filesToProcess = incomingFiles.slice(0, remainingSlots);
      if (incomingFiles.length > remainingSlots) {
        setFormError(
          `Solo se añadieron ${remainingSlots} fotos (máximo ${MAX_IMAGES_PER_JOB} por envío).`
        );
      }

      setPreparingImages(true);
      try {
        const prepared: PreparedImage[] = [];
        for (const file of filesToProcess) {
          const item = await prepareImageForUpload(file);
          prepared.push(item);
        }
        setImages((prev) => [...prev, ...prepared]);
      } catch (err) {
        setFormError(
          err instanceof Error ? err.message : "No se pudo procesar alguna imagen."
        );
      } finally {
        setPreparingImages(false);
      }
    },
    [images.length]
  );

  function handleFileInputChange(e: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(e.target.files ?? []);
    e.target.value = "";
    void addFiles(selected);
  }

  function handleOpenCamera() {
    setFormError(null);
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (isMobile) {
      nativeCameraInputRef.current?.click();
      return;
    }

    if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function") {
      setCameraModalOpen(true);
    } else {
      nativeCameraInputRef.current?.click();
    }
  }

  function removeImage(id: string) {
    setImages((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
  }

  function clearImages() {
    setImages((prev) => {
      prev.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      return [];
    });
  }

  async function handleSubmitJob() {
    if (images.length === 0 || submitting) return;

    if (!backendAvailable) {
      setFormError(
        "El backend de CodeTask todavía no está desplegado. Despliega apps/api + apps/worker y configura VITE_API_URL para procesar ejercicios y subir commits a GitHub."
      );
      return;
    }

    setSubmitting(true);
    setFormError(null);

    try {
      const result = await submitJob(
        images.map((item) => item.file),
        { skipGitHub }
      );
      clearImages();
      setReceipt({ id: result.id, createdAt: result.createdAt });
      void loadJobs();
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : "No se pudo enviar el ejercicio. Revisa tu conexión e inténtalo de nuevo."
      );
    } finally {
      setSubmitting(false);
    }
  }

  function handleLogout() {
    setAuthToken(null);
    clearImages();
    setJobs([]);
    setUser(null);
  }

  async function handleInstallPwa() {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  }

  if (!bootChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#070b14]">
        <Loader2 className="w-7 h-7 text-blue-500 animate-spin" />
      </div>
    );
  }

  // Require login whenever backend is connected; when only static Hosting is live, show UI honestly
  if (backendAvailable && !user) {
    return <AuthView onAuthenticated={(authUser) => setUser(authUser)} />;
  }

  const recentJobs = jobs.slice(0, 4);

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-[#070b14] text-slate-100 flex flex-col safe-top safe-bottom">
      {/* Hidden native inputs for camera capture and gallery selection */}
      <input
        ref={nativeCameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFileInputChange}
        className="hidden"
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        multiple
        onChange={handleFileInputChange}
        className="hidden"
      />

      {/* Minimalist Top Bar */}
      <header className="sticky top-0 z-30 backdrop-blur-md bg-[#070b14]/85 border-b border-slate-800/70">
        <div className="max-w-lg mx-auto px-4 h-14 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("capture")}
            className="flex items-center gap-2.5 text-left min-h-[44px]"
          >
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-500 to-blue-700 flex items-center justify-center shadow shadow-blue-600/30 shrink-0">
              <Code2 className="w-4 h-4 text-white" />
            </div>
            <span className="font-bold tracking-tight text-base text-white">CodeTask</span>
          </button>

          <div className="flex items-center gap-1.5">
            {installPrompt && (
              <button
                type="button"
                onClick={handleInstallPwa}
                className="min-w-[40px] min-h-[40px] p-2 rounded-xl text-blue-400 hover:bg-slate-800/80 transition flex items-center justify-center"
                title="Instalar app"
                aria-label="Instalar aplicación"
              >
                <Download className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setTelegramModalOpen(true)}
              className={`min-h-[38px] px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition ${
                user?.telegramLinked
                  ? "bg-emerald-950/50 border-emerald-800/60 text-emerald-300"
                  : "bg-blue-950/50 border-blue-800/60 text-blue-300"
              }`}
              title="Vincular Telegram"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{user?.telegramLinked ? "Telegram OK" : "Telegram"}</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setActiveTab((prev) => (prev === "capture" ? "history" : "capture"))
              }
              className={`min-w-[40px] min-h-[40px] p-2 rounded-xl transition flex items-center justify-center ${
                activeTab === "history"
                  ? "bg-blue-600/20 text-blue-400"
                  : "text-slate-400 hover:text-white hover:bg-slate-800/80"
              }`}
              aria-label="Historial de trabajos"
              title="Historial"
            >
              <History className="w-4 h-4" />
            </button>

            {user && (
              <button
                type="button"
                onClick={handleLogout}
                className="min-w-[40px] min-h-[40px] p-2 rounded-xl text-slate-400 hover:text-rose-300 hover:bg-slate-800/80 transition flex items-center justify-center"
                aria-label="Cerrar sesión"
                title="Cerrar sesión"
              >
                <LogOut className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-lg mx-auto px-4 pt-6 pb-10 space-y-6">
        {!backendAvailable && (
          <section className="rounded-2xl bg-amber-950/35 border border-amber-700/50 p-3.5 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <p className="text-xs text-amber-100/90 leading-relaxed">
              Backend pendiente de despliegue. Puedes abrir la cámara, seleccionar fotos e instalar la app en tu móvil; el envío automático a Gemini, GitHub y Telegram se activará al conectar la API (<code className="font-mono text-amber-300">VITE_API_URL</code>).
            </p>
          </section>
        )}

        {activeTab === "capture" ? (
          <>
            {/* Hero */}
            <section className="space-y-1.5">
              <h1 className="text-2xl font-bold tracking-tight text-white">Nuevo ejercicio</h1>
              <p className="text-sm text-slate-400 leading-relaxed">
                Fotografía tu ejercicio y nosotros nos encargamos del resto
              </p>
            </section>

            {/* Instant Receipt Confirmation */}
            {receipt && (
              <section className="rounded-2xl bg-emerald-950/40 border border-emerald-700/60 p-4 space-y-2 animate-fade-up">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <h2 className="text-sm font-semibold text-emerald-200">
                        Ejercicio recibido correctamente
                      </h2>
                      <p className="text-xs text-emerald-100/80 leading-relaxed">
                        Ya puedes cerrar la aplicación. Procesaremos las fotos en segundo plano y te avisaremos por Telegram cuando esté en GitHub.
                      </p>
                      <p className="text-[11px] font-mono text-emerald-300/90 pt-0.5">
                        ID: {receipt.id}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReceipt(null)}
                    className="text-emerald-300/70 hover:text-emerald-200 p-1"
                    aria-label="Cerrar aviso"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </section>
            )}

            {/* Primary Capture Actions */}
            <section className="space-y-3">
              <button
                type="button"
                onClick={handleOpenCamera}
                disabled={submitting || preparingImages}
                className="w-full min-h-[64px] py-5 px-5 rounded-3xl bg-gradient-to-br from-blue-500 to-blue-700 hover:from-blue-400 hover:to-blue-600 active:scale-[0.99] disabled:opacity-50 text-white shadow-xl shadow-blue-600/25 flex items-center justify-center gap-3 transition"
              >
                <Camera className="w-7 h-7 shrink-0" />
                <span className="text-lg font-semibold tracking-tight">Abrir cámara</span>
              </button>

              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                disabled={submitting || preparingImages}
                className="w-full min-h-[48px] py-3.5 px-4 rounded-2xl bg-[#0e1526] hover:bg-[#131d35] border border-slate-800 active:scale-[0.99] disabled:opacity-50 text-slate-200 text-sm font-medium flex items-center justify-center gap-2 transition"
              >
                <ImagePlus className="w-4 h-4 text-blue-400 shrink-0" />
                Seleccionar imágenes
              </button>

              {preparingImages && (
                <p className="text-xs text-blue-300 flex items-center justify-center gap-2 py-1">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Optimizando fotografías...
                </p>
              )}

              {formError && (
                <p className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900/60 rounded-2xl px-3.5 py-2.5 leading-relaxed">
                  {formError}
                </p>
              )}
            </section>

            {/* Selected Images Preview */}
            {images.length > 0 && (
              <section className="space-y-3 animate-fade-up">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-300">
                    {images.length} {images.length === 1 ? "imagen lista" : "imágenes listas"}
                  </span>
                  <button
                    type="button"
                    onClick={clearImages}
                    disabled={submitting}
                    className="text-xs text-slate-400 hover:text-rose-300 inline-flex items-center gap-1 py-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Limpiar
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  {images.map((item, idx) => (
                    <div
                      key={item.id}
                      className="relative aspect-square rounded-2xl overflow-hidden bg-slate-900 border border-slate-800 group"
                    >
                      <img
                        src={item.previewUrl}
                        alt={`Foto ${idx + 1}`}
                        className="w-full h-full object-cover"
                      />
                      <button
                        type="button"
                        onClick={() => removeImage(item.id)}
                        disabled={submitting}
                        className="absolute top-1.5 right-1.5 w-8 h-8 rounded-full bg-black/75 text-white flex items-center justify-center hover:bg-rose-600 transition"
                        aria-label={`Eliminar foto ${idx + 1}`}
                      >
                        <X className="w-4 h-4" />
                      </button>
                      <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-black/70 text-[10px] text-slate-200 font-mono">
                        {formatFileSize(item.compressedSize)}
                      </span>
                    </div>
                  ))}
                </div>

                <label className="flex items-start gap-3 p-3.5 rounded-2xl bg-[#0e1526] border border-slate-800/90 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={skipGitHub}
                    onChange={(e) => setSkipGitHub(e.target.checked)}
                    disabled={submitting}
                    className="mt-0.5 w-4 h-4 rounded border-slate-600 bg-slate-900 text-blue-500 focus:ring-blue-500"
                  />
                  <div className="space-y-0.5">
                    <span className="block text-xs font-semibold text-slate-100">
                      Solo vista previa (sin historial de commits)
                    </span>
                    <span className="block text-[11px] text-slate-400 leading-relaxed">
                      Resuelve y valida la página para verla y descargarla aquí sin subir commits a GitHub.
                    </span>
                  </div>
                </label>

                <button
                  type="button"
                  onClick={handleSubmitJob}
                  disabled={submitting || preparingImages}
                  className="w-full min-h-[54px] py-4 px-5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.99] disabled:opacity-50 text-white text-base font-semibold flex items-center justify-center gap-2.5 shadow-lg shadow-emerald-600/20 transition"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      Enviando ejercicio...
                    </>
                  ) : (
                    <>
                      <UploadCloud className="w-5 h-5" />
                      Enviar ejercicio
                    </>
                  )}
                </button>
              </section>
            )}

            {/* Recent Jobs */}
            <section className="space-y-3 pt-1">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-blue-400" />
                  Últimos trabajos
                </h2>
                {jobs.length > 4 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab("history")}
                    className="text-xs text-blue-400 hover:text-blue-300"
                  >
                    Ver todos ({jobs.length})
                  </button>
                )}
              </div>

              {loadingJobs && jobs.length === 0 ? (
                <div className="py-8 flex justify-center">
                  <Loader2 className="w-5 h-5 text-slate-500 animate-spin" />
                </div>
              ) : recentJobs.length === 0 ? (
                <div className="rounded-2xl bg-[#0e1526]/60 border border-dashed border-slate-800 p-6 text-center">
                  <p className="text-xs text-slate-400 leading-relaxed">
                    {backendAvailable
                      ? "Todavía no has enviado ningún ejercicio. Haz una foto para empezar."
                      : "Los trabajos enviados aparecerán aquí cuando conectes el backend de CodeTask."}
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {recentJobs.map((job) => (
                    <JobCard
                      key={job.id}
                      job={job}
                      onInspectFiles={(id) => setInspectJobId(id)}
                    />
                  ))}
                </div>
              )}
            </section>
          </>
        ) : (
          /* History Screen */
          <section className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-white">Historial</h1>
                <p className="text-xs text-slate-400">Todos tus trabajos enviados a cosmo</p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab("capture")}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white transition"
              >
                + Nuevo
              </button>
            </div>

            {jobs.length === 0 ? (
              <div className="rounded-2xl bg-[#0e1526]/60 border border-dashed border-slate-800 p-8 text-center">
                <p className="text-sm text-slate-400">
                  {backendAvailable
                    ? "No hay trabajos registrados todavía."
                    : "Conecta el backend de CodeTask para consultar el historial de ejecuciones."}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {jobs.map((job) => (
                  <JobCard
                    key={job.id}
                    job={job}
                    detailed
                    onInspectFiles={(id) => setInspectJobId(id)}
                  />
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      <CameraModal
        open={cameraModalOpen}
        onClose={() => setCameraModalOpen(false)}
        onCapture={(file) => void addFiles([file])}
        onFallbackToNative={() => nativeCameraInputRef.current?.click()}
      />

      <TelegramLinkModal
        open={telegramModalOpen}
        linked={Boolean(user?.telegramLinked)}
        onClose={() => setTelegramModalOpen(false)}
        onLinked={() => {
          setUser((prev) => (prev ? { ...prev, telegramLinked: true } : prev));
        }}
      />

      <JobFilesModal
        jobId={inspectJobId}
        onClose={() => setInspectJobId(null)}
      />
    </div>
  );
}
