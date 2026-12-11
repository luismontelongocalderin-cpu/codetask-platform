import { FormEvent, useState } from "react";
import { CheckCircle2, Loader2, Send, X } from "lucide-react";
import { linkTelegramAccount } from "../lib/api";

interface TelegramLinkModalProps {
  open: boolean;
  linked: boolean;
  onClose: () => void;
  onLinked: () => void;
}

export function TelegramLinkModal({
  open,
  linked,
  onClose,
  onLinked,
}: TelegramLinkModalProps) {
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!code.trim()) return;
    setLoading(true);
    setError(null);
    setSuccess(null);

    try {
      const res = await linkTelegramAccount(code);
      setSuccess(res.message || "Telegram vinculado correctamente.");
      setCode("");
      onLinked();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Código inválido o expirado");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-sm rounded-3xl bg-[#0e1526] border border-slate-800 p-6 space-y-4 shadow-2xl animate-fade-up">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
              <Send className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">Notificaciones Telegram</h2>
              <p className="text-xs text-slate-400">
                {linked ? "Cuenta vinculada" : "Vincula tu chat privado"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full text-slate-400 hover:text-white hover:bg-slate-800"
            aria-label="Cerrar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <ol className="text-xs text-slate-300 space-y-1.5 bg-slate-950/70 border border-slate-800/80 rounded-2xl p-3.5 list-decimal list-inside">
          <li>Abre el bot de CodeTask en Telegram.</li>
          <li>
            Envía el comando <code className="text-blue-400 font-mono">/start</code>.
          </li>
          <li>Introduce aquí el código temporal de 6 caracteres.</li>
        </ol>

        <form onSubmit={handleSubmit} className="space-y-3">
          <input
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="Ej. A7K9M2"
            maxLength={12}
            autoComplete="off"
            className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-center font-mono text-lg tracking-[0.25em] text-white placeholder:text-slate-600 focus:outline-none focus:border-blue-500"
          />

          {error && <p className="text-xs text-rose-400 text-center">{error}</p>}
          {success && (
            <p className="text-xs text-emerald-400 flex items-center justify-center gap-1.5">
              <CheckCircle2 className="w-4 h-4" />
              {success}
            </p>
          )}

          <button
            type="submit"
            disabled={loading || code.trim().length < 4}
            className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 transition"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            {linked ? "Actualizar vinculación" : "Vincular Telegram"}
          </button>
        </form>
      </div>
    </div>
  );
}
