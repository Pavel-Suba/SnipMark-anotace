import React, { useCallback, useEffect, useState } from 'react';
import { Copy, Download, Pencil, X } from 'lucide-react';
import {
  completeDesktopCaptureAction,
  DesktopQuickActionSummary,
  getPendingCaptureSummary,
} from '../services/captureService';

export default function DesktopCaptureActionPopup() {
  const [summary, setSummary] = useState<DesktopQuickActionSummary | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    getPendingCaptureSummary()
      .then((data) => {
        if (mounted) setSummary(data);
      })
      .catch((err) => {
        if (mounted) {
          setErrorText(err instanceof Error ? err.message : 'Nepodařilo se načíst výstřižek.');
        }
      });
    return () => {
      mounted = false;
    };
  }, []);

  const handleAction = useCallback(
    (action: 'copy' | 'edit' | 'save' | 'dismiss') => {
      if (isSubmitting) return;
      setIsSubmitting(true);
      setErrorText(null);
      completeDesktopCaptureAction(action).catch((err) => {
        setErrorText(err instanceof Error ? err.message : 'Akce se nepodařila dokončit.');
        setIsSubmitting(false);
      });
    },
    [isSubmitting]
  );

  // Rychlé klávesové zkratky přímo v malém okně
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isSubmitting) return;
      const key = event.key.toLowerCase();
      if (event.key === 'Escape') {
        event.preventDefault();
        handleAction('dismiss');
      } else if (key === 'c') {
        event.preventDefault();
        handleAction('copy');
      } else if (key === 'e' || event.key === 'Enter') {
        event.preventDefault();
        handleAction('edit');
      } else if (key === 's') {
        event.preventDefault();
        handleAction('save');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleAction, isSubmitting]);

  return (
    <div className="h-screen w-screen bg-slate-900 text-slate-100 border border-slate-700/90 flex flex-col justify-between p-4 select-none overflow-hidden">
      {/* Horní řádek: miniatura výstřižku, rozměry a zavření */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div className="w-16 h-12 rounded-md bg-slate-950 border border-slate-700/80 overflow-hidden flex items-center justify-center shrink-0">
            {summary?.previewDataUrl ? (
              <img
                src={summary.previewDataUrl}
                alt="Náhled výstřižku"
                className="w-full h-full object-contain"
              />
            ) : (
              <div className="w-4 h-4 rounded-full border-2 border-slate-600 border-t-blue-500 animate-spin" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-white truncate">
              {summary?.title || 'Výstřižek připraven'}
            </div>
            <div className="mt-0.5 text-xs text-slate-400 flex items-center gap-1.5">
              {summary ? (
                <span className="font-mono tabular-nums">
                  {summary.width} × {summary.height} px
                </span>
              ) : (
                <span>Načítání…</span>
              )}
              <span aria-hidden="true">·</span>
              <span>Vyberte akci</span>
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={isSubmitting}
          onClick={() => handleAction('dismiss')}
          title="Zavřít (Esc)"
          aria-label="Zavřít okno"
          className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0 cursor-pointer disabled:opacity-50"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {summary?.notice && !errorText && (
        <div className="px-2.5 py-1 rounded bg-slate-800/90 border border-slate-700/80 text-[11px] text-slate-200 truncate">
          {summary.notice}
        </div>
      )}

      {errorText && (
        <div className="px-2.5 py-1 rounded bg-rose-950/90 border border-rose-700/60 text-[11px] text-rose-100 truncate">
          {errorText}
        </div>
      )}

      {/* Tři jasná akční tlačítka s ikonami */}
      <div className="grid grid-cols-3 gap-2.5">
        <button
          type="button"
          disabled={isSubmitting || !summary}
          onClick={() => handleAction('copy')}
          title="Zkopírovat výstřižek do schránky (C)"
          className="inline-flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
        >
          <Copy className="w-4 h-4 text-slate-200 shrink-0" />
          <span>Kopírovat</span>
        </button>

        <button
          type="button"
          disabled={isSubmitting || !summary}
          onClick={() => handleAction('edit')}
          title="Otevřít výstřižek v editoru SnipMark (E / Enter)"
          className="inline-flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
        >
          <Pencil className="w-4 h-4 shrink-0" />
          <span>Editovat</span>
        </button>

        <button
          type="button"
          disabled={isSubmitting || !summary}
          onClick={() => handleAction('save')}
          title="Uložit výstřižek jako soubor na disk (S)"
          className="inline-flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
        >
          <Download className="w-4 h-4 text-slate-200 shrink-0" />
          <span>Uložit</span>
        </button>
      </div>
    </div>
  );
}
