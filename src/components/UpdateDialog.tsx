import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Info,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  UpdateState,
  formatBytes,
  formatReleaseDate,
} from '../services/updaterService';

interface UpdateDialogProps {
  open: boolean;
  state: UpdateState;
  onClose: () => void;
  onCheckAgain: () => void;
  onInstallUpdate: () => void;
}

export default function UpdateDialog({
  open,
  state,
  onClose,
  onCheckAgain,
  onInstallUpdate,
}: UpdateDialogProps) {
  if (!open) return null;

  const isBusy = state.status === 'downloading' || state.status === 'installing';
  const formattedDate = formatReleaseDate(state.releaseDate);
  const progressValue =
    state.progressPercent !== null ? Math.min(100, Math.max(0, state.progressPercent)) : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="snipmark-update-dialog-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isBusy) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-2xl overflow-hidden">
        {/* Záhlaví dialogu */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
          <div>
            <h2
              id="snipmark-update-dialog-title"
              className="text-sm font-semibold text-slate-900"
            >
              Aktualizace SnipMark
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Nainstalovaná verze: <span className="font-mono text-slate-700">v{state.currentVersion}</span>
            </p>
          </div>
          {!isBusy && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Zavřít dialog aktualizací"
              className="w-7 h-7 rounded-md flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Tělo dialogu podle aktuálního stavu */}
        <div className="px-5 py-5 space-y-4">
          {state.status === 'checking' && (
            <div className="flex items-center gap-3 text-slate-700">
              <Loader2 className="w-5 h-5 text-blue-600 animate-spin shrink-0" />
              <div>
                <p className="text-sm font-medium text-slate-900">
                  Kontroluji dostupné aktualizace...
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Ověřuji nejnovější vydání na GitHub Releases.
                </p>
              </div>
            </div>
          )}

          {state.status === 'up-to-date' && (
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-medium text-slate-900">
                  SnipMark je aktuální
                </p>
                <p className="text-xs text-slate-600 mt-1">
                  {state.message || `Používáte nejnovější dostupnou verzi v${state.currentVersion}.`}
                </p>
              </div>
            </div>
          )}

          {state.status === 'available' && (
            <div className="space-y-3">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-100 flex items-center justify-center shrink-0">
                  <Download className="w-4 h-4 text-blue-600" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">
                    Je k dispozici nová verze v{state.availableVersion}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {formattedDate ? `Vydáno ${formattedDate}` : 'Připravena ke stažení a automatické instalaci.'}
                  </p>
                </div>
              </div>

              {state.releaseNotes && state.releaseNotes.trim() && (
                <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2.5 max-h-40 overflow-y-auto">
                  <p className="text-[11px] font-semibold text-slate-600 mb-1">
                    Poznámky k vydání
                  </p>
                  <p className="text-xs text-slate-700 whitespace-pre-line leading-relaxed">
                    {state.releaseNotes.trim()}
                  </p>
                </div>
              )}

              <p className="text-[11px] text-slate-500">
                Po stažení se aktualizace ověří, nainstaluje a aplikace se sama restartuje.
              </p>
            </div>
          )}

          {state.status === 'downloading' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-900">
                  Stahování verze v{state.availableVersion}...
                </span>
                <span className="font-mono text-slate-600">
                  {progressValue !== null ? `${Math.round(progressValue)} %` : 'Probíhá'}
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                <div
                  className={`h-full bg-blue-600 transition-all duration-200 ${
                    progressValue === null ? 'w-1/3 animate-pulse' : ''
                  }`}
                  style={progressValue !== null ? { width: `${progressValue}%` } : undefined}
                />
              </div>
              <p className="text-[11px] text-slate-500 font-mono">
                {state.totalBytes
                  ? `${formatBytes(state.downloadedBytes)} / ${formatBytes(state.totalBytes)}`
                  : formatBytes(state.downloadedBytes)}
              </p>
            </div>
          )}

          {state.status === 'installing' && (
            <div className="flex items-center gap-3">
              <Loader2 className="w-5 h-5 text-blue-600 animate-spin shrink-0" />
              <div>
                <p className="text-sm font-medium text-slate-900">
                  Instaluji aktualizaci...
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Aplikace se za okamžik automaticky restartuje do nové verze.
                </p>
              </div>
            </div>
          )}

          {state.status === 'unconfigured' && (
            <div className="flex items-start gap-3">
              <Info className="w-5 h-5 text-slate-500 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-medium text-slate-900">
                  {state.isDesktop
                    ? 'Aktualizace nejsou v tomto sestavení aktivovány'
                    : 'Pouze pro desktopovou aplikaci'}
                </p>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  {state.message ||
                    'Automatické aktualizace fungují po nainstalování desktopové verze SnipMark pro Windows s nastaveným podpisovým klíčem.'}
                </p>
              </div>
            </div>
          )}

          {state.status === 'error' && (
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-medium text-slate-900">
                  Aktualizaci se nepodařilo dokončit
                </p>
                <p className="text-xs text-rose-700 mt-1 leading-relaxed">
                  {state.error || 'Zkontrolujte připojení k internetu a zkuste to znovu.'}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Patička s akčními tlačítky */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2">
          {state.status === 'available' && (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
              >
                Později
              </button>
              <button
                type="button"
                onClick={onInstallUpdate}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Aktualizovat nyní</span>
              </button>
            </>
          )}

          {(state.status === 'up-to-date' ||
            state.status === 'unconfigured' ||
            state.status === 'error') && (
            <>
              {state.isDesktop && (
                <button
                  type="button"
                  onClick={onCheckAgain}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Zkusit znovu</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
              >
                Zavřít
              </button>
            </>
          )}

          {state.status === 'checking' && (
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
            >
              Zavřít
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
