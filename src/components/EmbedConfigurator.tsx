import React, { useEffect, useRef, useState } from 'react';
import { Check, Clock, Copy, ExternalLink, Layers, Loader2, Play, Scissors, X } from 'lucide-react';
import { CAPTURE_DELAY_OPTIONS, EmbedButtonSize, EmbedConfig } from '../types';
import { captureDomElement } from '../services/captureService';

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
    buttonLabel: 'Výstřižek & Anotace',
    buttonSize: 'large',
    shortcut: 'Alt+S',
    accentColor: '#2563EB',
    captureDelay: 0,
    showLiveButton: true,
  });
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isTestingIframe, setIsTestingIframe] = useState<boolean>(false);
  const [iframeDataUrl, setIframeDataUrl] = useState<string | null>(null);
  const [isCapturingTest, setIsCapturingTest] = useState<boolean>(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://vase-aplikace.app';

  const activeSizeOption =
    SIZE_OPTIONS.find((opt) => opt.value === config.buttonSize) ?? SIZE_OPTIONS[2];
  const previewTextColor = getContrastTextColor(config.accentColor);

  const scriptSnippet = `<script
  src="${origin}/embed.js"
  data-position="${config.position}"
  data-label="${config.buttonLabel}"
  data-size="${config.buttonSize}"
  data-shortcut="${config.shortcut}"
  data-accent="${config.accentColor}"
  data-delay="${config.captureDelay}"
  data-live="${config.showLiveButton ? 'true' : 'false'}"
></script>`;

  const openCallSnippet =
    config.captureDelay > 0
      ? `window.SnipMark?.open({ delay: ${config.captureDelay} })`
      : 'window.SnipMark?.open()';

  const customButtonSnippet = `<button type="button" onclick="${openCallSnippet}">
  ${config.buttonLabel}
</button>
<button type="button" onclick="window.SnipMark?.openLive()">
  Živá vrstva
</button>`;

  const vibePrompt = `Napoj do této webové aplikace můj externí anotační nástroj SnipMark:
1. Do souboru index.html před uzavírací tag </body> vlož skript:
   <script src="${origin}/embed.js" data-position="${config.position}" data-label="${config.buttonLabel}" data-size="${config.buttonSize}" data-shortcut="${config.shortcut}" data-accent="${config.accentColor}" data-delay="${config.captureDelay}" data-live="${config.showLiveButton ? 'true' : 'false'}"></script>
2. Pokud je pozice nastavena na "custom", přidej do horního menu aplikace tlačítka "${config.buttonLabel}" (volá ${openCallSnippet}) a "Živá vrstva" (volá window.SnipMark?.openLive()).
3. Plovoucí tlačítko "Živá vrstva" umožní kreslit anotace přímo nad stránkou aplikace bez otevírání prohlížečového okna, vyříznout oblast a zkopírovat přes Ctrl+C, stáhnout JPG nebo otevřít v editoru.
4. Volitelně můžeš poslouchat na událost window.addEventListener('snipmark:saved', (e) => console.log(e.detail.dataUrl)).`;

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

  // Skutečný end-to-end test iframe + postMessage komunikace přímo na této stránce
  useEffect(() => {
    if (!isTestingIframe) return;
    const onMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'SNIPMARK_READY' && iframeDataUrl && iframeRef.current?.contentWindow) {
        iframeRef.current.contentWindow.postMessage(
          {
            type: 'LOAD_SCREENSHOT',
            dataUrl: iframeDataUrl,
            title: 'Test embed vrstvy (iframe + postMessage)',
          },
          '*'
        );
      } else if (msg.type === 'CLOSE_ANNOTATOR') {
        setIsTestingIframe(false);
        setIframeDataUrl(null);
        onNotify('Embed iframe vrstva byla zavřena zprávou CLOSE_ANNOTATOR.');
      } else if (msg.type === 'ANNOTATION_SAVED') {
        onNotify('Nadřazená aplikace přijala hotový výstřižek přes postMessage.', 'success');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [isTestingIframe, iframeDataUrl, onNotify]);

  const handleRunIframeTest = async () => {
    if (!containerRef.current) return;
    setIsCapturingTest(true);
    try {
      const captured = await captureDomElement(containerRef.current);
      setIframeDataUrl(captured.dataUrl);
      setIsTestingIframe(true);
    } catch {
      onNotify('Nepodařilo se vytvořit snímek pro test embed vrstvy.', 'error');
    } finally {
      setIsCapturingTest(false);
    }
  };

  return (
    <div ref={containerRef} className="flex-1 overflow-y-auto bg-slate-50">
      <div className="max-w-5xl mx-auto px-6 py-8 space-y-8">
        {/* Úvod */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="max-w-2xl">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 text-balance">
              Napojení do dalších webových aplikací
            </h1>
            <p className="mt-1.5 text-sm text-slate-600">
              Soubor <code className="font-mono text-xs text-slate-800">/embed.js</code> je součástí
              této aplikace. Po vložení do jakékoli vaší vibe-coded webové aplikace vyfotí stránku a
              otevře nad ní izolovanou vrstvu s tímto editorem přes <code className="font-mono text-xs text-slate-800">iframe</code> a <code className="font-mono text-xs text-slate-800">postMessage</code>.
            </p>
          </div>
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
            Vyzkoušet embed iframe naživo
          </button>
        </div>

        {/* Nastavení tlačítka + generované kódy */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Levý sloupec: konfigurace */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
            <h2 className="text-sm font-bold text-slate-900">Nastavení spouštěcího tlačítka</h2>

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

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium text-slate-700">
                  Výchozí zpoždění snímku
                </span>
                <span className="text-[11px] text-slate-500">
                  Pro zachycení tooltipů
                </span>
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

            <div className="flex items-center justify-between gap-3 pt-1">
              <div>
                <span className="block text-xs font-medium text-slate-700">
                  Plovoucí tlačítko „Živá vrstva“
                </span>
                <span className="block text-[11px] text-slate-500">
                  Anotace přímo nad stránkou bez výběru okna + výřez, Ctrl+C, JPG
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={config.showLiveButton}
                onClick={() =>
                  setConfig((prev) => ({ ...prev, showLiveButton: !prev.showLiveButton }))
                }
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                  config.showLiveButton
                    ? 'bg-blue-600 border-blue-600'
                    : 'bg-slate-200 border-slate-300'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                    config.showLiveButton ? 'translate-x-5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="pt-3 border-t border-slate-100">
              <p className="text-xs font-medium text-slate-700 mb-2">Náhled tlačítka</p>
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-end min-h-[72px]">
                <div className="inline-flex items-center gap-1.5 flex-wrap justify-end">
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
                  {config.showLiveButton && (
                    <span
                      title="Živá vrstva — anotace přímo na stránce"
                      className={`inline-flex items-center gap-1.5 font-semibold bg-white text-blue-700 border border-blue-500/45 shadow-sm ${activeSizeOption.previewClass}`}
                    >
                      <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      {config.buttonSize !== 'compact' && <span>Živá vrstva</span>}
                    </span>
                  )}
                  <span
                    title={config.buttonLabel || 'Výstřižek'}
                    className={`inline-flex items-center font-semibold shadow-sm transition-all ${activeSizeOption.previewClass}`}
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
                      <Scissors className="w-[18px] h-[18px]" aria-hidden="true" />
                    ) : (
                      config.buttonLabel || 'Výstřižek'
                    )}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Pravý sloupec: hotové snippety */}
          <div className="lg:col-span-7 space-y-5">
            {/* 1. Script tag */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-900">
                    1. Vložení jedním řádkem do HTML (doporučeno)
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

            {/* 2. Vlastní tlačítko */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-900">
                    2. Spuštění z vlastního tlačítka v aplikaci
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

            {/* 3. Prompt pro vibe-coding */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-900">
                    3. Hotový prompt pro vibe-coding nástroje
                  </h3>
                  <p className="text-xs text-slate-500">
                    Zkopírujte a vložte do projektu, do kterého chcete anotační vrstvu přidat.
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
              <p className="px-4 py-2.5 border-t border-slate-200 bg-white text-xs text-slate-600">
                Tip: Pokud chcete tlačítko integrovat přímo do horního menu cílové aplikace místo
                plovoucího tlačítka, zvolte vlevo{' '}
                <span className="font-semibold text-slate-800">Vlastní tlačítko</span> nebo v
                promptu přepište{' '}
                <code className="font-mono text-[11px] text-slate-800">
                  data-position=&quot;bottom-right&quot;
                </code>{' '}
                na{' '}
                <code className="font-mono text-[11px] text-slate-800">
                  data-position=&quot;custom&quot;
                </code>
                .
              </p>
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
