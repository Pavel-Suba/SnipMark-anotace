import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Layers,
  Loader2,
  Play,
  Save,
  Scissors,
  X,
} from 'lucide-react';
import {
  AnnotationShape,
  CAPTURE_DELAY_OPTIONS,
  EmbedButtonSize,
  EmbedConfig,
  EmbedLaunchMode,
  HostSavePayload,
  HostSaveResult,
} from '../types';
import { captureDomElement } from '../services/captureService';
import LivePageOverlay from './LivePageOverlay';

interface EmbedConfiguratorProps {
  onNotify: (message: string, tone?: 'neutral' | 'success' | 'error') => void;
}

const ACCENT_OPTIONS = [
  { hex: '#2563EB', label: 'Modrá' },
  { hex: '#4F46E5', label: 'Indigová' },
  { hex: '#7C3AED', label: 'Fialová' },
  { hex: '#DB2777', label: 'Růžová' },
  { hex: '#DC2626', label: 'Červená' },
  { hex: '#EA580C', label: 'Oranžová' },
  { hex: '#D97706', label: 'Jantarová' },
  { hex: '#16A34A', label: 'Zelená' },
  { hex: '#0D9488', label: 'Tyrkysová' },
  { hex: '#0284C7', label: 'Azurová' },
  { hex: '#475569', label: 'Šedá' },
  { hex: '#0F172A', label: 'Tmavá břidlice' },
];

const SIZE_OPTIONS: {
  value: EmbedButtonSize;
  label: string;
  previewClass: string;
}[] = [
  {
    value: 'compact',
    label: 'Kompaktní',
    previewClass: 'w-9 h-9 p-0 justify-center rounded-[10px]',
  },
  {
    value: 'medium',
    label: 'Střední',
    previewClass: 'px-[9px] py-[5px] text-[11px] leading-[1.2] rounded-[6px]',
  },
  {
    value: 'large',
    label: 'Velké',
    previewClass: 'px-4 py-[10px] text-[13px] leading-[1.25] rounded-[10px]',
  },
];

const LAUNCH_MODE_OPTIONS: {
  value: EmbedLaunchMode;
  label: string;
  hint: string;
}[] = [
  {
    value: 'live',
    label: 'Plovoucí lišta na stránce (Doporučeno)',
    hint: 'Anotujete přímo nad stránkou bez otevírání nového okna.',
  },
  {
    value: 'editor',
    label: 'Rovnou do editoru',
    hint: 'Po kliknutí rovnou pořídí snímek a otevře plný editor.',
  },
  {
    value: 'both',
    label: 'Obě tlačítka',
    hint: 'Zobrazí samostatné tlačítko pro živou lištu i plný editor.',
  },
];

function getContrastTextColor(hex: string): string {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (full.length !== 6) return '#ffffff';
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return '#ffffff';
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.65 ? '#0F172A' : '#FFFFFF';
}

export default function EmbedConfigurator({ onNotify }: EmbedConfiguratorProps) {
  const [config, setConfig] = useState<EmbedConfig>({
    position: 'bottom-right',
    buttonLabel: 'Anotovat stránku',
    buttonSize: 'large',
    shortcut: 'Alt+S',
    accentColor: '#2563EB',
    captureDelay: 0,
    showLiveButton: true,
    launchMode: 'live',
    saveEnabled: true,
    saveLabel: 'Uložit do aplikace',
  });
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isTestingIframe, setIsTestingIframe] = useState<boolean>(false);
  const [isTestingLive, setIsTestingLive] = useState<boolean>(false);
  const [iframeDataUrl, setIframeDataUrl] = useState<string | null>(null);
  const [iframeShapes, setIframeShapes] = useState<AnnotationShape[]>([]);
  const [isCapturingTest, setIsCapturingTest] = useState<boolean>(false);
  const [simulateSaveOutcome, setSimulateSaveOutcome] = useState<'success' | 'error'>('success');
  const [simulatedSavedItem, setSimulatedSavedItem] = useState<HostSavePayload | null>(null);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://vase-aplikace.app';

  const activeSizeOption =
    SIZE_OPTIONS.find((opt) => opt.value === config.buttonSize) ?? SIZE_OPTIONS[2];
  const previewTextColor = getContrastTextColor(config.accentColor);
  const effectiveSaveLabel = config.saveLabel.trim() || 'Uložit do aplikace';

  const saveAttributesLines = config.saveEnabled
    ? `\n  data-save="true"\n  data-save-label="${effectiveSaveLabel}"`
    : '';

  const scriptSnippet = `<script
  src="${origin}/embed.js"
  data-launch="${config.launchMode}"
  data-position="${config.position}"
  data-label="${config.buttonLabel}"
  data-size="${config.buttonSize}"
  data-shortcut="${config.shortcut}"
  data-accent="${config.accentColor}"
  data-delay="${config.captureDelay}"${saveAttributesLines}
></script>`;

  const bookmarkletHref = `javascript:(function(){if(window.SnipMark){window.SnipMark.openLive();return;}var s=document.createElement('script');s.src='${origin}/embed.js';s.setAttribute('data-auto-open','live');s.setAttribute('data-bookmarklet','true');s.setAttribute('data-launch','live');document.body.appendChild(s);})();`;

  const openCallSnippet =
    config.captureDelay > 0
      ? `window.SnipMark?.open({ delay: ${config.captureDelay} })`
      : 'window.SnipMark?.open()';

  const customButtonSnippet =
    config.launchMode === 'live'
      ? `<button type="button" onclick="window.SnipMark?.openLive()">
  ${config.buttonLabel}
</button>`
      : config.launchMode === 'editor'
      ? `<button type="button" onclick="${openCallSnippet}">
  ${config.buttonLabel}
</button>`
      : `<button type="button" onclick="window.SnipMark?.openLive()">
  Živá vrstva
</button>
<button type="button" onclick="${openCallSnippet}">
  ${config.buttonLabel}
</button>`;

  const inlineSaveAttrs = config.saveEnabled
    ? ` data-save="true" data-save-label="${effectiveSaveLabel}"`
    : '';

  const vibePrompt = `Napoj do této webové aplikace můj externí anotační nástroj SnipMark:
1. Do souboru index.html před uzavírací tag </body> vlož skript:
   <script src="${origin}/embed.js" data-launch="${config.launchMode}" data-position="${config.position}" data-label="${config.buttonLabel}" data-size="${config.buttonSize}" data-shortcut="${config.shortcut}" data-accent="${config.accentColor}" data-delay="${config.captureDelay}"${inlineSaveAttrs}></script>
2. Pokud je pozice nastavena na "custom", přidej do horního menu tlačítko "${config.buttonLabel}" volající ${
    config.launchMode === 'editor' ? openCallSnippet : 'window.SnipMark?.openLive()'
  }.
3. Plovoucí lišta umožní anotovat přímo nad stránkou (šipky, text T s paprskem, rozmazání, výřez oblasti), měnit velikost prvků, kopírovat přes Ctrl+C, uložit PNG/JPG nebo vše předat do editoru.${
    config.saveEnabled
      ? `\n4. Pro uložení do aplikace poslouchej na window událost 'snipmark:save' (CustomEvent i postMessage) s { requestId, imageDataUrl, mimeType, width, height, pageUrl, pageTitle, note, capturedAt } a po uložení odpověz pomocí window.dispatchEvent(new CustomEvent('snipmark:save-result', { detail: { requestId, ok: true } })) nebo { ok: false, error: '...' }.`
      : `\n4. Volitelně můžeš naslouchat na událost window.addEventListener('snipmark:saved', (e) => console.log(e.detail.dataUrl)).`
  }`;

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      onNotify('Kód byl zkopírován do schránky.', 'success');
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      onNotify('Kopírování se nezdařilo — označte a zkopírujte text ručně.', 'error');
    }
  };

  const simulateHostSave = async (payload: HostSavePayload): Promise<HostSaveResult> => {
    try {
      window.dispatchEvent(new CustomEvent('snipmark:save', { detail: payload }));
    } catch {
      // Ignorujeme případné omezení CustomEvent
    }

    await new Promise((r) => setTimeout(r, 220));

    if (simulateSaveOutcome === 'error') {
      const errorRes: HostSaveResult = {
        requestId: payload.requestId,
        ok: false,
        error: 'Simulovaná chyba uložení na straně hostitele — rozpracovaný snímek zůstal zachován.',
      };
      try {
        window.dispatchEvent(new CustomEvent('snipmark:save-result', { detail: errorRes }));
      } catch {
        // Ignore
      }
      return errorRes;
    }

    setSimulatedSavedItem(payload);
    const okRes: HostSaveResult = {
      requestId: payload.requestId,
      ok: true,
    };
    try {
      window.dispatchEvent(new CustomEvent('snipmark:save-result', { detail: okRes }));
    } catch {
      // Ignore
    }
    onNotify('Simulátor hostitele přijal snímek přes snipmark:save a potvrdil snipmark:save-result.', 'success');
    return okRes;
  };

  // Skutečný end-to-end test iframe + postMessage komunikace přímo na této stránce
  useEffect(() => {
    if (!isTestingIframe) return;
    const onMessage = async (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'SNIPMARK_READY' && iframeDataUrl && iframeRef.current?.contentWindow) {
        iframeRef.current.contentWindow.postMessage(
          {
            type: 'LOAD_SCREENSHOT',
            dataUrl: iframeDataUrl,
            title: 'Test embed vrstvy (iframe + postMessage)',
            shapes: iframeShapes,
            saveEnabled: config.saveEnabled,
            saveLabel: effectiveSaveLabel,
            pageUrl: window.location.href,
            pageTitle: document.title || 'SnipMark · Napojení',
          },
          '*'
        );
      } else if (msg.type === 'CLOSE_ANNOTATOR') {
        setIsTestingIframe(false);
        setIframeDataUrl(null);
        setIframeShapes([]);
        onNotify('Embed iframe vrstva byla zavřena zprávou CLOSE_ANNOTATOR.');
      } else if (msg.type === 'ANNOTATION_SAVED') {
        onNotify('Nadřazená aplikace přijala hotový výstřižek přes postMessage.', 'success');
      } else if (msg.type === 'SNIPMARK_SAVE_REQUEST') {
        const result = await simulateHostSave({
          requestId:
            typeof msg.requestId === 'string'
              ? msg.requestId
              : `snip_${Date.now()}`,
          imageDataUrl: String(msg.imageDataUrl || ''),
          mimeType: 'image/png',
          width: Number(msg.width) || 0,
          height: Number(msg.height) || 0,
          pageUrl: typeof msg.pageUrl === 'string' ? msg.pageUrl : window.location.href,
          pageTitle: typeof msg.pageTitle === 'string' ? msg.pageTitle : document.title || '',
          note: typeof msg.note === 'string' ? msg.note : '',
          capturedAt:
            typeof msg.capturedAt === 'string' ? msg.capturedAt : new Date().toISOString(),
        });
        if (iframeRef.current?.contentWindow) {
          iframeRef.current.contentWindow.postMessage(
            {
              type: 'SNIPMARK_SAVE_RESULT',
              requestId: result.requestId,
              ok: result.ok,
              error: result.error,
            },
            '*'
          );
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    isTestingIframe,
    iframeDataUrl,
    iframeShapes,
    config.saveEnabled,
    effectiveSaveLabel,
    simulateSaveOutcome,
    onNotify,
  ]);

  const handleRunIframeTest = async () => {
    if (!containerRef.current) return;
    setIsCapturingTest(true);
    try {
      const captured = await captureDomElement(containerRef.current);
      setIframeShapes([]);
      setIframeDataUrl(captured.dataUrl);
      setIsTestingIframe(true);
    } catch {
      onNotify('Nepodařilo se vytvořit snímek pro test embed vrstvy.', 'error');
    } finally {
      setIsCapturingTest(false);
    }
  };

  return (
    <div ref={containerRef} className="relative flex-1 overflow-y-auto bg-slate-50">
      <div className="max-w-5xl mx-auto px-6 py-8 space-y-8">
        {/* Úvod */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="max-w-2xl">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 text-balance">
              Napojení do dalších webových aplikací
            </h1>
            <p className="mt-1.5 text-sm text-slate-600">
              Vložte plovoucí anotační lištu do vlastního webu přes{' '}
              <code className="font-mono text-xs text-slate-800">/embed.js</code> nebo si ji
              přetáhněte jako bookmarklet do lišty záložek pro použití na jakékoli stránce.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsTestingLive((prev) => !prev)}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Layers className="w-4 h-4 text-blue-600" />
              {isTestingLive ? 'Skrýt plovoucí lištu' : 'Vyzkoušet plovoucí lištu'}
            </button>
            <button
              type="button"
              disabled={isCapturingTest}
              onClick={handleRunIframeTest}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {isCapturingTest ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4" />
              )}
              Vyzkoušet embed iframe
            </button>
          </div>
        </div>

        {/* Nastavení tlačítka + generované kódy */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Levý sloupec: konfigurace */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
            <h2 className="text-sm font-bold text-slate-900">Nastavení spouštěcího tlačítka</h2>

            <div>
              <span className="block text-xs font-medium text-slate-700 mb-1.5">
                Co se spustí po kliknutí
              </span>
              <div className="space-y-1.5">
                {LAUNCH_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        launchMode: opt.value,
                        showLiveButton: opt.value !== 'editor',
                      }))
                    }
                    className={`w-full px-3 py-2 text-left rounded-lg border transition-colors cursor-pointer ${
                      config.launchMode === opt.value
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <span className="block text-xs font-semibold">{opt.label}</span>
                    <span
                      className={`block text-[11px] mt-0.5 ${
                        config.launchMode === opt.value ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {opt.hint}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Umístění v cílové aplikaci
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    ['bottom-right', 'Vpravo dole'],
                    ['bottom-left', 'Vlevo dole'],
                    ['top-right', 'Vpravo nahoře'],
                    ['custom', 'Vlastní tlačítko'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setConfig((prev) => ({ ...prev, position: val }))}
                    className={`px-3 py-2 text-xs font-medium rounded-lg border text-left transition-colors cursor-pointer ${
                      config.position === val
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="embed-label" className="block text-xs font-medium text-slate-700 mb-1.5">
                Text na tlačítku
              </label>
              <input
                id="embed-label"
                type="text"
                value={config.buttonLabel}
                onChange={(e) => setConfig((prev) => ({ ...prev, buttonLabel: e.target.value }))}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-700 mb-1.5">
                Velikost tlačítka
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {SIZE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setConfig((prev) => ({ ...prev, buttonSize: opt.value }))}
                    className={`px-3 py-2 text-xs font-medium rounded-lg border text-center transition-colors cursor-pointer ${
                      config.buttonSize === opt.value
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium text-slate-700">
                  Barva plovoucího tlačítka
                </span>
                <span className="text-[11px] font-mono text-slate-500 uppercase">
                  {config.accentColor}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {ACCENT_OPTIONS.map((opt) => (
                  <button
                    key={opt.hex}
                    type="button"
                    title={opt.label}
                    onClick={() => setConfig((prev) => ({ ...prev, accentColor: opt.hex }))}
                    className={`w-7 h-7 rounded-lg border transition-transform cursor-pointer ${
                      config.accentColor.toLowerCase() === opt.hex.toLowerCase()
                        ? 'ring-2 ring-blue-600 ring-offset-2 border-white scale-105'
                        : 'border-slate-300 hover:scale-105'
                    }`}
                    style={{ backgroundColor: opt.hex }}
                    aria-label={opt.label}
                  />
                ))}
                <label
                  title="Vlastní barva"
                  className={`relative w-7 h-7 rounded-lg border border-dashed border-slate-400 flex items-center justify-center text-[10px] font-semibold text-slate-600 bg-slate-50 hover:bg-slate-100 cursor-pointer overflow-hidden ${
                    !ACCENT_OPTIONS.some(
                      (opt) => opt.hex.toLowerCase() === config.accentColor.toLowerCase()
                    )
                      ? 'ring-2 ring-blue-600 ring-offset-2'
                      : ''
                  }`}
                >
                  <span aria-hidden="true">+</span>
                  <input
                    type="color"
                    aria-label="Vybrat vlastní barvu tlačítka"
                    value={config.accentColor}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, accentColor: e.target.value.toUpperCase() }))
                    }
                    className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                  />
                </label>
              </div>
            </div>

            {config.launchMode !== 'live' && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs font-medium text-slate-700">
                    Výchozí zpoždění snímku
                  </span>
                  <span className="text-[11px] text-slate-500">Pro zachycení tooltipů</span>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {CAPTURE_DELAY_OPTIONS.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setConfig((prev) => ({ ...prev, captureDelay: sec }))}
                      className={`px-2.5 py-2 text-xs font-mono tabular-nums font-medium rounded-lg border text-center transition-colors cursor-pointer ${
                        config.captureDelay === sec
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {sec === 0 ? '0 s' : `${sec} s`}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="pt-3 border-t border-slate-100 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="block text-xs font-semibold text-slate-900">
                    Uložení do hostitelské aplikace
                  </span>
                  <span className="block text-[11px] text-slate-500 mt-0.5">
                    Zapne tlačítko s poznámkou a kontrakt <code className="font-mono">snipmark:save</code>.
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={config.saveEnabled}
                  onClick={() =>
                    setConfig((prev) => ({ ...prev, saveEnabled: !prev.saveEnabled }))
                  }
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                    config.saveEnabled ? 'bg-blue-600' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                      config.saveEnabled ? 'translate-x-4.5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {config.saveEnabled && (
                <div>
                  <label
                    htmlFor="embed-save-label"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    Popisek tlačítka uložení
                  </label>
                  <input
                    id="embed-save-label"
                    type="text"
                    value={config.saveLabel}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, saveLabel: e.target.value }))
                    }
                    placeholder="Uložit do aplikace"
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-100">
              <p className="text-xs font-medium text-slate-700 mb-2">Náhled tlačítka</p>
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-end min-h-[72px]">
                <div className="inline-flex items-center gap-1.5 flex-wrap justify-end">
                  {config.launchMode !== 'live' && (
                    <span
                      title={`Přepínač zpoždění (${config.captureDelay} s)`}
                      className={`inline-flex items-center gap-1 font-mono tabular-nums font-semibold bg-white text-slate-700 border border-slate-200 shadow-sm ${
                        config.buttonSize === 'compact'
                          ? 'h-9 px-2 text-[11px] rounded-[10px]'
                          : config.buttonSize === 'medium'
                          ? 'px-2 py-[5px] text-[11px] leading-[1.2] rounded-[6px]'
                          : 'px-2.5 py-[10px] text-xs leading-[1.25] rounded-[10px]'
                      }`}
                    >
                      <Clock className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                      {config.captureDelay > 0 && <span>{config.captureDelay}s</span>}
                    </span>
                  )}
                  {config.launchMode === 'both' && (
                    <span
                      title="Živá vrstva — anotace přímo na stránce"
                      className={`inline-flex items-center gap-1.5 font-semibold bg-white text-blue-700 border border-blue-500/45 shadow-sm ${activeSizeOption.previewClass}`}
                    >
                      <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      {config.buttonSize !== 'compact' && <span>Živá vrstva</span>}
                    </span>
                  )}
                  <span
                    title={config.buttonLabel || 'Anotovat stránku'}
                    className={`inline-flex items-center gap-1.5 font-semibold shadow-sm transition-all ${activeSizeOption.previewClass}`}
                    style={{
                      backgroundColor: config.accentColor,
                      color: previewTextColor,
                      border:
                        previewTextColor === '#0F172A'
                          ? '1px solid rgba(15,23,42,0.16)'
                          : '1px solid rgba(255,255,255,0.18)',
                    }}
                  >
                    {config.buttonSize === 'compact' ? (
                      config.launchMode === 'live' ? (
                        <Layers className="w-[18px] h-[18px]" aria-hidden="true" />
                      ) : (
                        <Scissors className="w-[18px] h-[18px]" aria-hidden="true" />
                      )
                    ) : (
                      config.buttonLabel || 'Anotovat stránku'
                    )}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Pravý sloupec: hotové snippety + Bookmarklet */}
          <div className="lg:col-span-7 space-y-5">
            {/* 1. Script tag */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-900">
                    1. Vložení jedním řádkem do vlastního webu (doporučeno)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Vložte před uzavírací tag &lt;/body&gt; v cílové aplikaci.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy('script', scriptSnippet)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  {copiedId === 'script' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedId === 'script' ? 'Zkopírováno' : 'Kopírovat'}
                </button>
              </div>
              <pre className="p-4 text-xs font-mono text-slate-800 bg-slate-50/70 overflow-x-auto leading-relaxed">
                <code>{scriptSnippet}</code>
              </pre>
            </div>

            {/* 2. Bookmarklet pro cizí weby */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-900">
                    2. Bookmarklet do záložek pro libovolný web
                  </h3>
                  <p className="text-xs text-slate-500">
                    Pro stránky, do kterých nemůžete vložit kód. Přetáhněte tlačítko do lišty záložek.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy('bookmarklet', bookmarkletHref)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  {copiedId === 'bookmarklet' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedId === 'bookmarklet' ? 'Zkopírováno' : 'Kopírovat URL'}
                </button>
              </div>
              <div className="p-4 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <a
                  href={bookmarkletHref}
                  onClick={(e) => {
                    e.preventDefault();
                    handleCopy('bookmarklet', bookmarkletHref);
                  }}
                  title="Přetáhněte myší do lišty záložek v prohlížeči"
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-grab active:cursor-grabbing whitespace-nowrap shrink-0 self-start"
                >
                  <Bookmark className="w-3.5 h-3.5 text-amber-400" />
                  SnipMark · Živá lišta
                </a>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Přetáhněte do lišty záložek nebo vytvořte novou záložku s URL kódem vpravo. Na cizích webech s přísným zabezpečením CSP může prohlížeč vložení skriptu blokovat — v takovém případě snímek vložte přímo do editoru přes <span className="font-mono text-[11px] font-semibold text-slate-800">Ctrl+V</span>.
                </p>
              </div>
            </div>

            {/* 3. Vlastní tlačítko */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-900">
                    3. Spuštění z vlastního tlačítka v aplikaci
                  </h3>
                  <p className="text-xs text-slate-500">
                    Použijte kdykoliv s režimem „Vlastní tlačítko“ nebo jako doplněk do horní lišty.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy('button', customButtonSnippet)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  {copiedId === 'button' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedId === 'button' ? 'Zkopírováno' : 'Kopírovat'}
                </button>
              </div>
              <pre className="p-4 text-xs font-mono text-slate-800 bg-slate-50/70 overflow-x-auto leading-relaxed">
                <code>{customButtonSnippet}</code>
              </pre>
            </div>

            {/* 4. Prompt pro vibe-coding */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-900">
                    4. Hotový prompt pro vibe-coding nástroje
                  </h3>
                  <p className="text-xs text-slate-500">
                    Zkopírujte a vložte do projektu, do kterého chcete plovoucí anotační lištu přidat.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy('prompt', vibePrompt)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  {copiedId === 'prompt' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedId === 'prompt' ? 'Zkopírováno' : 'Kopírovat'}
                </button>
              </div>
              <pre className="p-4 text-xs font-mono text-slate-800 bg-slate-50/70 overflow-x-auto whitespace-pre-wrap leading-relaxed">
                <code>{vibePrompt}</code>
              </pre>
            </div>

            {/* 5. Simulátor příjmu snímku v hostiteli */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-900">
                    5. Simulátor uložení do hostitelské aplikace
                  </h3>
                  <p className="text-xs text-slate-500">
                    Testuje příjem události <code className="font-mono">snipmark:save</code> a odpověď{' '}
                    <code className="font-mono">snipmark:save-result</code>.
                  </p>
                </div>
                <div className="inline-flex items-center gap-1 p-0.5 bg-slate-100 border border-slate-200 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setSimulateSaveOutcome('success')}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      simulateSaveOutcome === 'success'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Úspěch (ok: true)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSimulateSaveOutcome('error')}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      simulateSaveOutcome === 'error'
                        ? 'bg-white text-rose-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Chyba (ok: false)
                  </button>
                </div>
              </div>

              {simulatedSavedItem ? (
                <div className="p-4 flex flex-col sm:flex-row gap-4 items-start bg-slate-50/50">
                  <div className="w-full sm:w-44 aspect-video rounded-lg border border-slate-200 bg-white overflow-hidden shrink-0">
                    <img
                      src={simulatedSavedItem.imageDataUrl}
                      alt="Náhled snímku přijatého hostitelskou aplikací"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain bg-slate-100"
                    />
                  </div>
                  <div className="flex-1 min-w-0 space-y-1.5 text-xs">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-500 font-mono tabular-nums text-[11px]">
                      <span className="font-semibold text-emerald-700">Uloženo</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {simulatedSavedItem.width} × {simulatedSavedItem.height} px
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{simulatedSavedItem.mimeType}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {new Date(simulatedSavedItem.capturedAt).toLocaleTimeString('cs-CZ', {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                    </div>
                    <p className="font-semibold text-slate-900 truncate">
                      {simulatedSavedItem.pageTitle || 'Bez názvu stránky'}
                    </p>
                    <p className="font-mono text-[11px] text-blue-700 truncate">
                      {simulatedSavedItem.pageUrl}
                    </p>
                    <p className="text-slate-700 whitespace-pre-wrap break-words pt-1 border-t border-slate-200/70">
                      {simulatedSavedItem.note ? simulatedSavedItem.note : 'Bez poznámky'}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="p-4 bg-slate-50/60 flex items-center gap-3 text-xs text-slate-600">
                  <Save className="w-4 h-4 text-slate-400 shrink-0" />
                  <span>
                    {config.saveEnabled
                      ? 'Spusťte nahoře „Vyzkoušet plovoucí lištu“ nebo „Vyzkoušet embed iframe“ a klikněte na „Uložit do aplikace“.'
                      : 'Zapněte vlevo volbu „Uložení do hostitelské aplikace“, aby se tlačítko zobrazilo v testovacích náhledech.'}
                  </span>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
              <span>Přímá adresa skriptu: {origin}/embed.js</span>
              <a
                href="/embed.js"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-700 font-medium"
              >
                Zobrazit embed.js
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>
        </div>
      </div>

      {/* Živý test plovoucí lišty nad touto stránkou */}
      {isTestingLive && (
        <LivePageOverlay
          targetElementRef={containerRef}
          onClose={() => setIsTestingLive(false)}
          onSendToEditor={(dataUrl, _width, _height, shapes) => {
            setIsTestingLive(false);
            setIframeDataUrl(dataUrl);
            setIframeShapes(shapes);
            setIsTestingIframe(true);
          }}
          onNotify={onNotify}
          hostSaveEnabled={config.saveEnabled}
          hostSaveLabel={effectiveSaveLabel}
          onHostSave={async (payload) =>
            simulateHostSave({
              requestId: `snip_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
              imageDataUrl: payload.imageDataUrl,
              mimeType: 'image/png',
              width: payload.width,
              height: payload.height,
              pageUrl: window.location.href,
              pageTitle: document.title || 'SnipMark · Napojení',
              note: payload.note,
              capturedAt: new Date().toISOString(),
            })
          }
        />
      )}

      {/* Živý test izolovaného iframe overlaye */}
      {isTestingIframe && (
        <div className="fixed inset-0 z-50 bg-slate-900/75 flex flex-col">
          <div className="px-4 py-2 bg-slate-900 text-white border-b border-slate-700 flex items-center justify-between text-xs">
            <span className="font-medium">
              Simulace cizí aplikace · Izolovaný &lt;iframe src=&quot;/?mode=embed&quot;&gt; komunikující přes postMessage
            </span>
            <button
              type="button"
              onClick={() => {
                setIsTestingIframe(false);
                setIframeDataUrl(null);
                setIframeShapes([]);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-800 hover:bg-slate-700 rounded-md cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              Zavřít simulaci
            </button>
          </div>
          <iframe
            ref={iframeRef}
            src="/?mode=embed"
            title="SnipMark Embed Preview"
            allow="clipboard-write; display-capture"
            className="flex-1 w-full border-0 bg-slate-50"
          />
        </div>
      )}
    </div>
  );
}
