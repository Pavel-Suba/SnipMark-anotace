import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  GripHorizontal,
  Mic,
  MicOff,
  Pause,
  Pencil,
  Play,
  Square,
  X,
} from 'lucide-react';
import { DesktopVideoStatus } from '../types';
import {
  controlDesktopVideo,
  formatDuration,
  formatFileSize,
  getDesktopVideoStatus,
  listenForDesktopVideoStatus,
} from '../services/videoService';

/**
 * Plovoucí bezrámečkové okno ovládání desktopového video záznamu (?mode=capture-video-hud).
 * Na Windows má nastavené WDA_EXCLUDEFROMCAPTURE (set_content_protected(true)), takže se vůbec
 * neobjeví ve výsledném nahraném videu.
 */
export default function DesktopVideoHud() {
  const [status, setStatus] = useState<DesktopVideoStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let mounted = true;
    getDesktopVideoStatus()
      .then((initial) => {
        if (mounted) setStatus(initial);
      })
      .catch(() => {});

    const unlisten = listenForDesktopVideoStatus((next) => {
      if (!mounted) return;
      setStatus(next);
      setBusy(false);
    });

    return () => {
      mounted = false;
      unlisten();
    };
  }, []);

  const sendAction = useCallback(
    (
      action:
        | 'pause'
        | 'resume'
        | 'stop'
        | 'cancel'
        | 'toggle-mic'
        | 'toggle-live-draw'
    ) => {
      if (busy && (action === 'stop' || action === 'cancel')) return;
      if (action === 'stop' || action === 'cancel') setBusy(true);
      controlDesktopVideo(action).catch(() => {
        setBusy(false);
      });
    },
    [busy]
  );

  const phase = status?.phase ?? 'countdown';
  const isCountdown = phase === 'countdown';
  const isPaused = phase === 'paused';
  const isFinalizing = phase === 'finalizing';
  const isError = phase === 'error';

  return (
    <div
      className={`h-screen w-screen text-slate-100 border flex items-center justify-between gap-2 px-3 select-none overflow-hidden ${
        isError
          ? 'bg-rose-950 border-rose-500/70'
          : 'bg-slate-900 border-slate-700/90'
      }`}
    >
      {/* Přetažitelný úchyt okna */}
      <div
        data-tauri-drag-region
        title="Přetáhnout lištu"
        className="flex items-center gap-2 min-w-0 cursor-move"
      >
        <GripHorizontal
          data-tauri-drag-region
          className="w-4 h-4 text-slate-500 shrink-0 pointer-events-none"
        />

        {isError ? (
          <div className="flex items-center gap-2 min-w-0 pointer-events-none">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span
              className="text-xs font-medium text-rose-100 truncate"
              title={status?.message || 'Nahrávání selhalo'}
            >
              {status?.message || 'Nahrávání selhalo'}
            </span>
          </div>
        ) : isCountdown ? (
          <div className="flex items-center gap-2 pointer-events-none">
            <span className="w-6 h-6 rounded-md bg-rose-600 text-white font-mono tabular-nums text-sm font-bold flex items-center justify-center">
              {status?.countdownRemaining ?? 3}
            </span>
            <span className="text-xs font-semibold text-white whitespace-nowrap">
              Začínám za {status?.countdownRemaining ?? 3} s…
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-2 pointer-events-none">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                isPaused
                  ? 'bg-amber-400'
                  : isFinalizing
                  ? 'bg-blue-400 animate-pulse'
                  : 'bg-rose-500 animate-pulse'
              }`}
            />
            <span className="font-mono tabular-nums text-sm font-semibold text-white">
              {formatDuration((status?.elapsedMs ?? 0) / 1000)}
            </span>
            <span className="font-mono tabular-nums text-[10px] text-slate-400 whitespace-nowrap">
              {status?.fps ?? 15} fps · {formatFileSize(status?.fileSizeBytes ?? 0)}
            </span>
          </div>
        )}
      </div>

      {/* Ovládací tlačítka */}
      <div className="flex items-center gap-1.5 shrink-0">
        {!isCountdown && !isError && (
          <>
            <button
              type="button"
              disabled={busy || isFinalizing}
              onClick={() => sendAction(isPaused ? 'resume' : 'pause')}
              title={isPaused ? 'Pokračovat v nahrávání' : 'Pozastavit nahrávání'}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
            >
              {isPaused ? (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>Pokračovat</span>
                </>
              ) : (
                <>
                  <Pause className="w-3.5 h-3.5" />
                  <span>Pauza</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={busy || isFinalizing}
              onClick={() => sendAction('toggle-live-draw')}
              title="Přepnout živé dočasné kreslení nad obrazovkou (čáry po 2,5 s samy zmizí)"
              className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors disabled:opacity-50 ${
                status?.liveDrawMode
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700'
              }`}
            >
              <Pencil className="w-3.5 h-3.5" />
              <span>Kreslit</span>
            </button>

            <button
              type="button"
              disabled={busy || isFinalizing}
              onClick={() => sendAction('toggle-mic')}
              title={status?.micEnabled ? 'Mikrofon zapnut' : 'Mikrofon vypnut'}
              className={`p-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 ${
                status?.micEnabled
                  ? 'bg-slate-800 text-emerald-400 hover:bg-slate-700'
                  : 'bg-slate-800/70 text-slate-500 hover:text-slate-300'
              }`}
            >
              {status?.micEnabled ? (
                <Mic className="w-3.5 h-3.5" />
              ) : (
                <MicOff className="w-3.5 h-3.5" />
              )}
            </button>

            <button
              type="button"
              disabled={busy || isFinalizing}
              onClick={() => sendAction('stop')}
              title="Ukončit nahrávání a otevřít video editor"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>{isFinalizing ? 'Ukládám…' : 'Stop'}</span>
            </button>
          </>
        )}

        <button
          type="button"
          disabled={busy || isFinalizing}
          onClick={() => sendAction('cancel')}
          title="Zrušit a zahodit záznam"
          aria-label="Zrušit záznam"
          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
