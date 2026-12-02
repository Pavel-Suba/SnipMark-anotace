import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Clock, Info, Layers, Loader2, Search, X } from 'lucide-react';
import { AnnotationShape, CAPTURE_DELAY_OPTIONS, CaptureDelaySeconds } from '../types';
import { captureDomElement, waitWithCountdown } from '../services/captureService';
import LivePageOverlay from './LivePageOverlay';

interface DemoSandboxProps {
  onCapturedToEditor: (
    dataUrl: string,
    width: number,
    height: number,
    title: string,
    shapes?: AnnotationShape[]
  ) => void;
  onNotify: (message: string, tone?: 'neutral' | 'success' | 'error') => void;
}

interface DemoInvoice {
  id: string;
  client: string;
  email: string;
  iban: string;
  dueDate: string;
  amount: string;
  status: 'Uhrazeno' | 'Čeká na platbu' | 'Po splatnosti';
  statusNote: string;
}

const DEMO_INVOICES: DemoInvoice[] = [
  {
    id: '2026-4819',
    client: 'Novotný Logistika s.r.o.',
    email: 'karel.novotny@logistika-brno.cz',
    iban: 'CZ65 0800 0000 1920 0014 5399',
    dueDate: '24. 11. 2026',
    amount: '48 620,00 Kč',
    status: 'Uhrazeno',
    statusNote: 'Platba připsána 21. 11. 2026 · VS 20264819 (automaticky spárováno).',
  },
  {
    id: '2026-4820',
    client: 'Moravia Tech Systems a.s.',
    email: 'fakturace@moraviatech.cz',
    iban: 'CZ12 2010 0000 0024 0189 4412',
    dueDate: '29. 11. 2026',
    amount: '124 900,00 Kč',
    status: 'Čeká na platbu',
    statusNote: 'Zbývají 4 dny do splatnosti · e-mailová připomínka naplánována na 28. 11.',
  },
  {
    id: '2026-4821',
    client: 'Alena Dvořáková · Architektura',
    email: 'alena@dvorakova-studio.cz',
    iban: 'CZ88 0100 0000 5184 9201 0227',
    dueDate: '12. 11. 2026',
    amount: '19 450,00 Kč',
    status: 'Po splatnosti',
    statusNote: '13 dní po splatnosti · 1. upomínka odeslána 18. 11. 2026.',
  },
  {
    id: '2026-4822',
    client: 'Kovovýroba Kladno s.r.o.',
    email: 'ucetni@kovovyroba-kladno.cz',
    iban: 'CZ44 0300 0000 0002 7491 8830',
    dueDate: '04. 12. 2026',
    amount: '82 150,00 Kč',
    status: 'Čeká na platbu',
    statusNote: 'Doklad doručen 19. 11. 2026 · schváleno účtárnou klienta.',
  },
  {
    id: '2026-4823',
    client: 'Nordic Print CZ s.r.o.',
    email: 'objednavky@nordicprint.cz',
    iban: 'CZ91 5500 0000 0010 4928 1104',
    dueDate: '18. 11. 2026',
    amount: '31 280,00 Kč',
    status: 'Uhrazeno',
    statusNote: 'Platba připsána 15. 11. 2026 · bez rozdílu v haléřovém vyrovnání.',
  },
];

export default function DemoSandbox({
  onCapturedToEditor,
  onNotify,
}: DemoSandboxProps) {
  const [query, setQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'Vše' | DemoInvoice['status']>('Vše');
  const [liveOverlayOpen, setLiveOverlayOpen] = useState<boolean>(false);
  const [isCapturing, setIsCapturing] = useState<boolean>(false);
  const [captureDelay, setCaptureDelay] = useState<CaptureDelaySeconds>(0);
  const [countdownRemaining, setCountdownRemaining] = useState<number | null>(null);
  const [hoveredTooltipId, setHoveredTooltipId] = useState<string | null>(null);
  const sandboxRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && abortRef.current) {
        abortRef.current.abort();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      abortRef.current?.abort();
    };
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return DEMO_INVOICES.filter((inv) => {
      const matchesStatus = statusFilter === 'Vše' || inv.status === statusFilter;
      const matchesQuery =
        !q ||
        inv.client.toLowerCase().includes(q) ||
        inv.id.toLowerCase().includes(q) ||
        inv.email.toLowerCase().includes(q);
      return matchesStatus && matchesQuery;
    });
  }, [query, statusFilter]);

  const handleInstantCapture = async () => {
    if (abortRef.current) {
      abortRef.current.abort();
      return;
    }
    if (!sandboxRef.current) return;

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      if (captureDelay > 0) {
        await waitWithCountdown(captureDelay, setCountdownRemaining, controller.signal);
      }
      if (!sandboxRef.current || controller.signal.aborted) return;

      setIsCapturing(true);
      const captured = await captureDomElement(sandboxRef.current);
      onCapturedToEditor(
        captured.dataUrl,
        captured.width,
        captured.height,
        'Výstřižek ukázkové aplikace'
      );
      onNotify('Stránka zachycena a otevřena v editoru.', 'success');
    } catch (err) {
      if (err instanceof Error && err.name === 'CaptureCancelledError') {
        onNotify('Odpočet zachycení byl zrušen.');
      } else {
        onNotify('Zachycení stránky se nezdařilo.', 'error');
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setCountdownRemaining(null);
      setIsCapturing(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50">
      <div className="max-w-6xl mx-auto px-6 py-8 space-y-6">
        {/* Horní ovládací pruh pískoviště */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="max-w-2xl">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 text-balance">
              Živý test anotační vrstvy nad webovou aplikací
            </h1>
            <p className="mt-1.5 text-sm text-slate-600">
              Níže je ukázková obrazovka s citlivými daty (e-maily, IBAN) a hover tooltipy u stavů
              faktur. Zvolte zpoždění (např. 3 s), klikněte na vyfocení a během odpočtu najeďte myší
              na stav dokladu.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setLiveOverlayOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <Layers className="w-4 h-4" />
              Spustit živou vrstvu
            </button>

            <div className="inline-flex items-stretch rounded-lg">
              <div
                className="inline-flex items-center gap-0.5 px-1.5 py-1 bg-white border border-r-0 border-slate-200 rounded-l-lg"
                role="group"
                aria-label="Zpoždění snímku"
              >
                <Clock className="w-3.5 h-3.5 text-slate-400 mx-1 shrink-0" />
                {CAPTURE_DELAY_OPTIONS.map((sec) => {
                  const active = captureDelay === sec;
                  return (
                    <button
                      key={sec}
                      type="button"
                      disabled={countdownRemaining !== null || isCapturing}
                      onClick={() => setCaptureDelay(sec)}
                      title={sec === 0 ? 'Okamžitý snímek' : `Zpoždění ${sec} s`}
                      className={`px-2 py-1 text-[11px] font-mono tabular-nums font-medium rounded-md transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                        active
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      {sec}s
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={isCapturing}
                onClick={handleInstantCapture}
                title={
                  countdownRemaining !== null
                    ? 'Kliknutím zrušíte odpočet (nebo stiskněte Esc)'
                    : captureDelay > 0
                    ? `Vyfotit obrazovku za ${captureDelay} s`
                    : 'Vyfotit obrazovku okamžitě'
                }
                className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border rounded-r-lg transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 ${
                  countdownRemaining !== null
                    ? 'bg-amber-600 text-white border-amber-600 hover:bg-amber-700'
                    : 'text-slate-800 bg-white border-slate-200 hover:bg-slate-100'
                }`}
              >
                {isCapturing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : countdownRemaining !== null ? (
                  <span className="w-2 h-2 rounded-full bg-white animate-pulse" aria-hidden="true" />
                ) : (
                  <Camera className="w-4 h-4" />
                )}
                {countdownRemaining !== null ? (
                  <>
                    <span className="font-mono tabular-nums">Fotím za {countdownRemaining} s</span>
                    <X className="w-3.5 h-3.5" />
                  </>
                ) : (
                  'Vyfotit do editoru'
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Cílová ukázková webová aplikace (přes ni se spouští LivePageOverlay) */}
        <div
          ref={sandboxRef}
          className="relative bg-white border border-slate-200 rounded-xl overflow-hidden"
        >
          {/* Simulovaný interní systém */}
          <div className="px-6 py-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                FakturacePlus · Přehled vydaných faktur
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Období listopad 2026 · 5 aktivních dokladů · Celkem 306 400,00 Kč
              </p>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Hledat klienta nebo e-mail..."
                  className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 w-56 focus:bg-white focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Přehled metrik */}
          <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border-b border-slate-200">
            <div className="px-6 py-4">
              <p className="text-xs text-slate-500">Uhrazeno tento měsíc</p>
              <p className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
                79 900,00 Kč
              </p>
            </div>
            <div className="px-6 py-4">
              <p className="text-xs text-slate-500">Čeká na úhradu</p>
              <p className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
                207 050,00 Kč
              </p>
            </div>
            <div className="px-6 py-4">
              <p className="text-xs text-slate-500">Po splatnosti</p>
              <p className="mt-1 text-xl font-bold font-mono tabular-nums text-rose-600">
                19 450,00 Kč
              </p>
            </div>
          </div>

          {/* Filtrační lišta */}
          <div className="px-6 py-3 border-b border-slate-200 flex items-center justify-between gap-4 bg-slate-50/60">
            <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
              {(['Vše', 'Uhrazeno', 'Čeká na platbu', 'Po splatnosti'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setStatusFilter(tab)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    statusFilter === tab
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              Zobrazeno {filtered.length} z {DEMO_INVOICES.length}
            </span>
          </div>

          {/* Datová tabulka s citlivými údaji k otestování rozmazání */}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500 bg-white">
                  <th className="py-3 pl-6 pr-3">Doklad</th>
                  <th className="py-3 px-3">Klient a kontakt</th>
                  <th className="py-3 px-3">Bankovní účet (IBAN)</th>
                  <th className="py-3 px-3">Splatnost</th>
                  <th className="py-3 px-3">Stav</th>
                  <th className="py-3 pl-3 pr-6 text-right">Částka</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((inv, rowIndex) => {
                  const isTooltipOpen = hoveredTooltipId === inv.id;
                  return (
                    <tr key={inv.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3.5 pl-6 pr-3 font-mono tabular-nums text-xs font-semibold text-slate-900 whitespace-nowrap">
                        #{inv.id}
                      </td>
                      <td className="py-3.5 px-3">
                        <p className="text-sm font-medium text-slate-900">{inv.client}</p>
                        <p className="text-xs text-slate-500">{inv.email}</p>
                      </td>
                      <td className="py-3.5 px-3 font-mono tabular-nums text-xs text-slate-700 whitespace-nowrap">
                        {inv.iban}
                      </td>
                      <td className="py-3.5 px-3 font-mono tabular-nums text-xs text-slate-600 whitespace-nowrap">
                        {inv.dueDate}
                      </td>
                      <td className="py-3.5 px-3 text-xs font-medium whitespace-nowrap">
                        <div
                          className="relative inline-flex items-center"
                          onMouseEnter={() => setHoveredTooltipId(inv.id)}
                          onMouseLeave={() =>
                            setHoveredTooltipId((cur) => (cur === inv.id ? null : cur))
                          }
                        >
                          <span
                            className={`inline-flex items-center gap-1 cursor-help ${
                              inv.status === 'Uhrazeno'
                                ? 'text-emerald-700'
                                : inv.status === 'Po splatnosti'
                                ? 'text-rose-700'
                                : 'text-amber-700'
                            }`}
                          >
                            {inv.status}
                            <Info className="w-3.5 h-3.5 opacity-60" aria-hidden="true" />
                          </span>

                          {isTooltipOpen && (
                            <div
                              role="tooltip"
                              className={`absolute left-0 z-30 w-64 px-3 py-2 rounded-lg bg-slate-900 text-white text-[11px] leading-relaxed shadow-lg whitespace-normal pointer-events-none ${
                                rowIndex === 0 ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
                              }`}
                            >
                              <p className="font-semibold text-slate-100">
                                Detail stavu · #{inv.id}
                              </p>
                              <p className="mt-0.5 text-slate-300">{inv.statusNote}</p>
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 pl-3 pr-6 text-right font-mono tabular-nums text-sm font-semibold text-slate-900 whitespace-nowrap">
                        {inv.amount}
                      </td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-sm text-slate-500">
                      Žádné doklady neodpovídají zadanému filtru.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Plovoucí tlačítko uvnitř ukázkové aplikace — simuluje vložený embed skript */}
          {!liveOverlayOpen && (
            <button
              type="button"
              data-annotation-ignore="true"
              onClick={() => setLiveOverlayOpen(true)}
              className="absolute bottom-4 right-4 z-20 inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg shadow-md transition-colors cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              Anotovat tuto obrazovku
            </button>
          )}

          {/* Živá anotační vrstva vykreslená přes cílovou aplikaci */}
          {liveOverlayOpen && (
            <LivePageOverlay
              targetElementRef={sandboxRef}
              onClose={() => setLiveOverlayOpen(false)}
              onSendToEditor={(dataUrl, width, height, shapes) =>
                onCapturedToEditor(
                  dataUrl,
                  width,
                  height,
                  'Živý výstřižek z ukázkové aplikace',
                  shapes
                )
              }
              onNotify={onNotify}
            />
          )}
        </div>
      </div>
    </div>
  );
}
