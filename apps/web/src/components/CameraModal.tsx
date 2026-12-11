import { useEffect, useRef, useState } from "react";
import { Camera, ImagePlus, RefreshCw, X } from "lucide-react";

interface CameraModalProps {
  open: boolean;
  onClose: () => void;
  onCapture: (file: File) => void;
  onFallbackToNative: () => void;
}

export function CameraModal({
  open,
  onClose,
  onCapture,
  onFallbackToNative,
}: CameraModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<"environment" | "user">("environment");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    setError(null);
    setReady(false);

    async function startCamera() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setError("Tu navegador no soporta cámara en vivo. Puedes usar la cámara nativa del sistema.");
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setReady(true);
        }
      } catch (err) {
        if (cancelled) return;
        const message =
          err instanceof DOMException && err.name === "NotAllowedError"
            ? "Permiso de cámara denegado. Concédelo en el navegador o usa la captura nativa."
            : "No se pudo abrir la cámara en directo. Usa la alternativa nativa o tu galería.";
        setError(message);
      }
    }

    startCamera();

    return () => {
      cancelled = true;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    };
  }, [open, facingMode]);

  if (!open) return null;

  function handleSnap() {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) return;

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], `codetask-${Date.now()}.jpg`, {
          type: "image/jpeg",
        });
        onCapture(file);
        onClose();
      },
      "image/jpeg",
      0.9
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/95 safe-top safe-bottom">
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800/80">
        <span className="text-sm font-medium text-slate-200">Fotografiar ejercicio</span>
        <button
          type="button"
          onClick={onClose}
          className="p-2 rounded-full bg-slate-900 text-slate-300 hover:text-white"
          aria-label="Cerrar cámara"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="relative flex-1 flex items-center justify-center overflow-hidden bg-black">
        {error ? (
          <div className="max-w-xs mx-auto p-6 text-center space-y-4">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center text-blue-400">
              <Camera className="w-6 h-6" />
            </div>
            <p className="text-sm text-slate-300 leading-relaxed">{error}</p>
            <button
              type="button"
              onClick={() => {
                onClose();
                onFallbackToNative();
              }}
              className="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold flex items-center justify-center gap-2 transition"
            >
              <ImagePlus className="w-4 h-4" />
              Usar cámara nativa / galería
            </button>
          </div>
        ) : (
          <video
            ref={videoRef}
            playsInline
            muted
            className="w-full h-full object-cover"
          />
        )}
      </div>

      {!error && (
        <div className="px-6 py-5 bg-slate-950/90 border-t border-slate-800/80 flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              onClose();
              onFallbackToNative();
            }}
            className="p-3 rounded-full bg-slate-900 text-slate-300 hover:text-white"
            aria-label="Usar selector nativo"
          >
            <ImagePlus className="w-5 h-5" />
          </button>

          <button
            type="button"
            disabled={!ready}
            onClick={handleSnap}
            className="w-16 h-16 rounded-full border-4 border-white/90 bg-blue-500 disabled:opacity-40 active:scale-95 transition flex items-center justify-center shadow-lg shadow-blue-500/30"
            aria-label="Tomar foto"
          >
            <Camera className="w-7 h-7 text-white" />
          </button>

          <button
            type="button"
            onClick={() =>
              setFacingMode((prev) => (prev === "environment" ? "user" : "environment"))
            }
            className="p-3 rounded-full bg-slate-900 text-slate-300 hover:text-white"
            aria-label="Cambiar cámara"
          >
            <RefreshCw className="w-5 h-5" />
          </button>
        </div>
      )}
    </div>
  );
}
