import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, Play, ScrollText, Square, X } from 'lucide-react';
import {
  controlDesktopScrollCapture,
  DesktopScrollCaptureStatus,
  getDesktopScrollCaptureStatus,
  listenDesktopEvent,
} from '../services/captureService';

function formatPx(value: number): string {
  return value.toLocaleString('cs-CZ');
}

export default function DesktopScrollCaptureHud() {
  const [status, setStatus] = useState<DesktopScrollCaptureStatus | null>(null);
  const [isSending, setIsSending] = useState(false);

  useEffect(() => {
    let mounted = true;
    getDesktopScrollCaptureStatus()
      .then((initial) => {
        if (mounted) setStatus(initial);
      })
      .catch(() => {
        // Stav se aktualizuje i přes živý event stream
      });

    const unlisten = listenDesktopEvent<DesktopScrollCaptureStatus>(
      'snipmark://scroll-progress',
      (payload) => {
        if (!mounted) return;
        setStatus(payload);
        setIsSending(false);
      }
    );

    return () => {
      mounted = false;
      unlisten();
    };
  }, []);

  const sendAction = useCallback(
    (action: 'continue' | 'finish' | 'cancel') => {
      if (isSending) return;
      setIsSending(true);
      controlDesktopScrollCapture(action).catch(() => {
        setIsSending(false);
      });
    },
    [isSending]
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isSending) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        sendAction('finish');
      } else if (event.key === 'Enter' && status?.phase === 'paused_limit') {
        event.preventDefault();
        sendAction('finish');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSending, sendAction, status?.phase]);

  const isPausedAtLimit = status?.phase === 'paused_limit';
  const isPausedByMouse = status?.phase === 'paused_mouse';
  const isFinishing = status?.phase === 'finishing';
  const capturedWidth = status?.capturedWidth ?? 0;
  const capturedHeight = status?.capturedHeight ?? 0;
  const currentLimitPx = status?.currentLimitPx ?? 15000;
  const steps = status?.steps ?? 0;
  const progressPct = Math.min(100, Math.round((capturedHeight / Math.max(1, currentLimitPx)) * 100));

  return (
    <div className="h-screen w-screen bg-slate-900 text-slate-100 border border-slate-700/90 flex flex-col justify-between p-4 select-none overflow-hidden">
      {/* Hlavička */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <div
            className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border ${
              isPausedAtLimit
                ? 'bg-amber-950/90 border-amber-500/45 text-amber-400'
                : 'bg-slate-800 border-slate-700 text-blue-400'
            }`}
          >
            {isPausedAtLimit ? (
              <AlertTriangle className="w-4 h-4" />
            ) : (
              <ScrollText className="w-4 h-4" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-white truncate">
              {isPausedAtLimit
                ? 'Dosažen bezpečnostní limit'
                : isFinishing
                ? 'Skládání výsledného snímku…'
                : isPausedByMouse
                ? 'Rolování pozastaveno'
                : 'Rolující snímek probíhá'}
            </div>
            <div className="mt-0.5 text-xs text-slate-400 truncate">
              {status ? `${status.appName} · ${status.windowTitle}` : 'Připravuji vybrané okno…'}
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={isSending || isFinishing}
          onClick={() => sendAction('cancel')}
          title="Zahodit rozpracovaný snímek"
          aria-label="Zahodit"
          className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0 cursor-pointer disabled:opacity-50"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Živé metriky + průběh nebo upozornění na limit */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 text-xs text-slate-300">
          <div className="font-mono tabular-nums text-white">
            {formatPx(capturedWidth)} × {formatPx(capturedHeight)} px
          </div>
          <div className="text-[11px] text-slate-400 font-mono tabular-nums">
            <span>Limit {formatPx(currentLimitPx)} px</span>
            <span className="mx-1.5 text-slate-600">·</span>
            <span>{steps} kroků</span>
          </div>
        </div>

        <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
          <div
            className={`h-full transition-all duration-150 ${
              isPausedAtLimit ? 'bg-amber-500' : 'bg-blue-500'
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <p
          className={`text-[11px] leading-snug ${
            isPausedAtLimit
              ? 'text-amber-200'
              : isPausedByMouse
              ? 'text-blue-200'
              : 'text-slate-400'
          }`}
        >
          {status?.message ||
            'Klávesa Esc nebo tlačítko Dokončit teď ukončí rolování a otevře nabídku.'}
        </p>
      </div>

      {/* Akční tlačítka podle stavu */}
      {isPausedAtLimit ? (
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isSending}
            onClick={() => sendAction('finish')}
            title="Ukončit snímání a použít dosud nasnímaný obrázek (Enter / Esc)"
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Check className="w-3.5 h-3.5 shrink-0" />
            <span>Ukončit a použít</span>
          </button>

          {status?.canContinue && (
            <button
              type="button"
              disabled={isSending}
              onClick={() => sendAction('continue')}
              title="Pokračovat v rolování o dalších 15 000 px"
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 shrink-0" />
              <span>Pokračovat (+15k)</span>
            </button>
          )}

          <button
            type="button"
            disabled={isSending}
            onClick={() => sendAction('cancel')}
            title="Zahodit rozpracovaný snímek"
            className="inline-flex items-center justify-center px-2.5 py-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 border border-slate-700/80 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            Zahodit
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            disabled={isSending || isFinishing}
            onClick={() => sendAction('finish')}
            title="Ukončit rolování a otevřít nabídku Kopírovat / Editovat / Uložit (Esc)"
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Square className="w-3.5 h-3.5 shrink-0" />
            <span>Dokončit teď (Esc)</span>
          </button>

          <button
            type="button"
            disabled={isSending || isFinishing}
            onClick={() => sendAction('cancel')}
            title="Zahodit dosud nasnímaný obsah bez uložení"
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <X className="w-3.5 h-3.5 shrink-0" />
            <span>Zahodit</span>
          </button>
        </div>
      )}
    </div>
  );
}
