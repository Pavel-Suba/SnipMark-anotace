import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Camera,
  Check,
  Clock,
  Keyboard,
  Loader2,
  Mic,
  MicOff,
  MousePointerClick,
  Pause,
  Pencil,
  Play,
  Square,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  VIDEO_FPS_PRESETS,
  VideoAudioMode,
  VideoRecordingSettings,
  VideoWebcamCorner,
} from '../types';
import { isTauriDesktop } from '../services/captureService';
import {
  checkDesktopFfmpeg,
  DesktopFfmpegCheck,
  formatDuration,
  formatFileSize,
  WebRecorderLiveState,
} from '../services/videoService';

interface VideoRecordingDialogProps {
  open: boolean;
  settings: VideoRecordingSettings;
  onSettingsChange: (next: VideoRecordingSettings) => void;
  onClose: () => void;
  onStartDesktopCapture: (settings: VideoRecordingSettings) => Promise<boolean | void> | void;
  onStartWebRecording: (settings: VideoRecordingSettings) => void;
}

export function VideoRecordingDialog({
  open,
  settings,
  onSettingsChange,
  onClose,
  onStartDesktopCapture,
  onStartWebRecording,
}: VideoRecordingDialogProps) {
  const isDesktop = isTauriDesktop();
  const [ffmpegInfo, setFfmpegInfo] = useState<DesktopFfmpegCheck | null>(null);
  const [checkingDesktop, setCheckingDesktop] = useState(false);
  const [isLaunchingDesktop, setIsLaunchingDesktop] = useState(false);

  useEffect(() => {
    if (!open) {
      setIsLaunchingDesktop(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || !isDesktop) return;
    let active = true;
    setCheckingDesktop(true);
    checkDesktopFfmpeg()
      .then((info) => {
        if (active) setFfmpegInfo(info);
      })
      .catch(() => {
        if (active) {
          setFfmpegInfo({
            available: false,
            audioDevices: [],
            hasSystemLoopback: false,
          });
        }
      })
      .finally(() => {
        if (active) setCheckingDesktop(false);
      });
    return () => {
      active = false;
    };
  }, [open, isDesktop]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const update = (patch: Partial<VideoRecordingSettings>) => {
    onSettingsChange({ ...settings, ...patch });
  };

  const canUseNativeDesktop = isDesktop && (ffmpegInfo === null || ffmpegInfo.available);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Nastavení nahrávání videa"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-[2px] flex items-center justify-center p-4"
    >
      <div className="w-full max-w-xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Hlavička */}
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg bg-rose-50 border border-rose-100 text-rose-600 flex items-center justify-center">
              <Video className="w-4 h-4" />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Nahrávání obrazovky (video)</h2>
              <p className="text-[11px] text-slate-500">
                {isDesktop
                  ? 'Nativní Windows záznam s přesným výběrem oblasti, okna nebo monitoru'
                  : 'Záznam obrazovky, okna nebo záložky přímo v prohlížeči'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zavřít"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Obsah */}
        <div className="p-5 overflow-y-auto space-y-5">
          {/* Upozornění pokud na desktopu chybí FFmpeg */}
          {isDesktop && ffmpegInfo && !ffmpegInfo.available && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">Nativní kodér FFmpeg nebyl v tomto sestavení nalezen.</p>
                <p className="text-[11px] text-amber-800 leading-relaxed">
                  V produkčním Windows instalátoru se přibaluje automaticky. V lokálním vývojovém
                  prostředí můžete doinstalovat <code className="font-mono">ffmpeg</code> do PATH,
                  nebo použít webové nahrávání níže.
                </p>
              </div>
            </div>
          )}

          {/* 1. Předvolba kvality a FPS (6 / 15 / 30 / 60 fps) */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-900 block">
              Předvolba kvality a snímkové frekvence (FPS)
            </label>
            <div className="grid grid-cols-2 gap-2">
              {VIDEO_FPS_PRESETS.map((preset) => {
                const active = settings.fps === preset.fps;
                return (
                  <button
                    key={preset.fps}
                    type="button"
                    onClick={() => update({ fps: preset.fps })}
                    className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-blue-50 border-blue-500 ring-1 ring-blue-500/30'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-xs font-semibold ${
                          active ? 'text-blue-900' : 'text-slate-900'
                        }`}
                      >
                        {preset.label}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded font-mono tabular-nums text-[10px] font-semibold ${
                          active
                            ? 'bg-blue-600 text-white'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {preset.fps} fps
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500 leading-snug">
                      {preset.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Zvuk + Odpočet */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-900 block">Zvuková stopa</label>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    ['none', 'Bez zvuku', VolumeX],
                    ['mic', 'Mikrofon', Mic],
                    ['system', 'Systém', Volume2],
                    ['both', 'Obojí', Volume2],
                  ] as Array<[VideoAudioMode, string, typeof Mic]>
                ).map(([mode, label, Icon]) => {
                  const active = settings.audioMode === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => update({ audioMode: mode })}
                      className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
              {isDesktop &&
                ffmpegInfo?.available &&
                (settings.audioMode === 'system' || settings.audioMode === 'both') &&
                !ffmpegInfo.hasSystemLoopback && (
                  <p className="text-[10px] text-amber-700 leading-snug">
                    Pro systémový zvuk v nativním režimu povolte ve Windows „Směšovač stereo“
                    (Stereo Mix), jinak se nahraje dostupný mikrofon.
                  </p>
                )}
            </div>

            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-900 block">
                Odpočet před začátkem
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                {([0, 3, 5] as const).map((sec) => {
                  const active = settings.countdownSeconds === sec;
                  return (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => update({ countdownSeconds: sec })}
                      className={`inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <Clock className="w-3.5 h-3.5 shrink-0" />
                      <span className="font-mono tabular-nums">
                        {sec === 0 ? 'Ihned' : `${sec} s`}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-slate-500">
                Po dotočení můžete video oříznout, rozmazat citlivá data a uložit jako MP4, WebM
                nebo GIF.
              </p>
            </div>
          </div>

          {/* 3. Rozšířené efekty během záznamu */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-900 block">
              Efekty a pomocníci během záznamu
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <ToggleOptionCard
                icon={MousePointerClick}
                title="Zvýraznění kliknutí myší"
                description="Barevný pulzující kruh při kliknutí"
                checked={settings.highlightClicks}
                onToggle={() => update({ highlightClicks: !settings.highlightClicks })}
              />
              <ToggleOptionCard
                icon={Keyboard}
                title="Zobrazení kláves"
                description="Štítek se zkratkami (např. Ctrl + C)"
                checked={settings.showKeystrokes}
                onToggle={() => update({ showKeystrokes: !settings.showKeystrokes })}
              />
              <ToggleOptionCard
                icon={Pencil}
                title="Živé dočasné kreslení"
                description="Šipky a čáry, které po 2,5 s zmizí"
                checked={settings.enableLiveAnnotations}
                onToggle={() =>
                  update({ enableLiveAnnotations: !settings.enableLiveAnnotations })
                }
              />
              <ToggleOptionCard
                icon={Camera}
                title="Webkamera v rohu (PiP)"
                description="Kulatá bublina s mluvčím v záznamu"
                checked={settings.enableWebcamPip}
                onToggle={() => update({ enableWebcamPip: !settings.enableWebcamPip })}
              />
            </div>

            {settings.enableWebcamPip && (
              <div className="pt-1 flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 border border-slate-200">
                <span className="text-[11px] font-medium text-slate-600">Pozice webkamery:</span>
                <div className="flex items-center gap-1">
                  {(
                    [
                      ['bottom-right', 'Vpravo dole'],
                      ['bottom-left', 'Vlevo dole'],
                      ['top-right', 'Vpravo nahoře'],
                      ['top-left', 'Vlevo nahoře'],
                    ] as Array<[VideoWebcamCorner, string]>
                  ).map(([corner, label]) => (
                    <button
                      key={corner}
                      type="button"
                      onClick={() => update({ webcamCorner: corner })}
                      className={`px-2 py-1 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                        settings.webcamCorner === corner
                          ? 'bg-blue-600 text-white'
                          : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Patička */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 cursor-pointer"
          >
            Zrušit
          </button>

          <div className="flex items-center gap-2">
            {isDesktop && ffmpegInfo && !ffmpegInfo.available && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onStartWebRecording(settings);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
              >
                <Video className="w-3.5 h-3.5" />
                <span>Nahrát přes prohlížeč</span>
              </button>
            )}

            <button
              type="button"
              disabled={checkingDesktop || isLaunchingDesktop || (isDesktop && !canUseNativeDesktop)}
              onClick={async () => {
                if (isDesktop) {
                  setIsLaunchingDesktop(true);
                  try {
                    const started = await onStartDesktopCapture(settings);
                    if (started !== false) {
                      onClose();
                    }
                  } finally {
                    setIsLaunchingDesktop(false);
                  }
                } else {
                  onClose();
                  onStartWebRecording(settings);
                }
              }}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer disabled:opacity-60"
            >
              {isLaunchingDesktop ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Video className="w-3.5 h-3.5" />
              )}
              <span>
                {isLaunchingDesktop
                  ? 'Připravuji výběr…'
                  : isDesktop
                  ? 'Vybrat oblast / okno / monitor'
                  : 'Vybrat obrazovku a nahrávat'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function ToggleOptionCard({
  icon: Icon,
  title,
  description,
  checked,
  onToggle,
}: {
  icon: typeof Camera;
  title: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onToggle}
      className={`p-2.5 rounded-xl border text-left flex items-start gap-2.5 transition-colors cursor-pointer ${
        checked
          ? 'bg-blue-50/70 border-blue-300'
          : 'bg-white border-slate-200 hover:bg-slate-50'
      }`}
    >
      <span
        className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
          checked ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-500'
        }`}
      >
        <Icon className="w-3.5 h-3.5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-900">{title}</span>
          {checked && <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" />}
        </div>
        <p className="text-[11px] text-slate-500 leading-snug">{description}</p>
      </div>
    </button>
  );
}

interface WebRecordingFloatingHudProps {
  state: WebRecorderLiveState;
  enableLiveAnnotations: boolean;
  onTogglePause: () => void;
  onStop: () => void;
  onCancel: () => void;
  onToggleMic: () => void;
  onToggleSystemAudio: () => void;
  onBeginStroke: (kind: 'pen' | 'arrow' | 'rect', color: string, nx: number, ny: number) => number;
  onExtendStroke: (id: number, nx: number, ny: number) => void;
  onFinishStroke: (id: number) => void;
}

export function WebRecordingFloatingHud({
  state,
  enableLiveAnnotations,
  onTogglePause,
  onStop,
  onCancel,
  onToggleMic,
  onToggleSystemAudio,
  onBeginStroke,
  onExtendStroke,
  onFinishStroke,
}: WebRecordingFloatingHudProps) {
  const [drawActive, setDrawActive] = useState(false);
  const [drawTool, setDrawTool] = useState<'pen' | 'arrow' | 'rect'>('arrow');
  const [drawColor, setDrawColor] = useState('#ef4444');
  const activeStrokeIdRef = useRef<number | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const localStrokesRef = useRef<
    Array<{
      id: number;
      kind: 'pen' | 'arrow' | 'rect';
      color: string;
      points: Array<{ x: number; y: number }>;
      finishedAt: number | null;
    }>
  >([]);

  // Lokální kreslicí náhled pro webové živé dočasné kreslení
  useEffect(() => {
    if (!drawActive) return;
    let rafId = 0;

    const renderLoop = () => {
      const canvas = previewCanvasRef.current;
      if (canvas) {
        if (canvas.width !== window.innerWidth || canvas.height !== window.innerHeight) {
          canvas.width = window.innerWidth;
          canvas.height = window.innerHeight;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          const now = performance.now();
          localStrokesRef.current = localStrokesRef.current.filter(
            (s) => s.finishedAt === null || now - s.finishedAt < 2900
          );
          for (const s of localStrokesRef.current) {
            if (s.points.length < 2) continue;
            let alpha = 1;
            if (s.finishedAt !== null) {
              const age = now - s.finishedAt;
              if (age > 2000) alpha = Math.max(0, 1 - (age - 2000) / 900);
            }
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.strokeStyle = s.color;
            ctx.fillStyle = s.color;
            ctx.lineWidth = 4;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            if (s.kind === 'pen') {
              ctx.beginPath();
              ctx.moveTo(s.points[0].x, s.points[0].y);
              for (let i = 1; i < s.points.length; i++) {
                ctx.lineTo(s.points[i].x, s.points[i].y);
              }
              ctx.stroke();
            } else if (s.kind === 'rect') {
              const p0 = s.points[0];
              const p1 = s.points[s.points.length - 1];
              ctx.strokeRect(
                Math.min(p0.x, p1.x),
                Math.min(p0.y, p1.y),
                Math.abs(p1.x - p0.x),
                Math.abs(p1.y - p0.y)
              );
            } else {
              const p0 = s.points[0];
              const p1 = s.points[s.points.length - 1];
              ctx.beginPath();
              ctx.moveTo(p0.x, p0.y);
              ctx.lineTo(p1.x, p1.y);
              ctx.stroke();
              const angle = Math.atan2(p1.y - p0.y, p1.x - p0.x);
              const head = 16;
              ctx.beginPath();
              ctx.moveTo(p1.x, p1.y);
              ctx.lineTo(p1.x - head * Math.cos(angle - Math.PI / 6), p1.y - head * Math.sin(angle - Math.PI / 6));
              ctx.lineTo(p1.x - head * Math.cos(angle + Math.PI / 6), p1.y - head * Math.sin(angle + Math.PI / 6));
              ctx.closePath();
              ctx.fill();
            }
            ctx.restore();
          }
        }
      }
      rafId = requestAnimationFrame(renderLoop);
    };

    rafId = requestAnimationFrame(renderLoop);
    return () => cancelAnimationFrame(rafId);
  }, [drawActive]);

  if (state.phase === 'idle') return null;

  // Odpočet 3-2-1 uprostřed obrazovky
  if (state.phase === 'countdown') {
    return (
      <div className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[2px] flex flex-col items-center justify-center gap-4">
        <div className="w-28 h-28 rounded-3xl bg-slate-900 border-2 border-rose-500 text-white flex items-center justify-center shadow-2xl">
          <span className="font-mono tabular-nums text-6xl font-bold">
            {state.countdownRemaining}
          </span>
        </div>
        <div className="text-sm font-medium text-white bg-slate-900/90 px-4 py-1.5 rounded-lg border border-slate-700">
          Nahrávání začne za okamžik…
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="px-3.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-medium cursor-pointer"
        >
          Zrušit
        </button>
      </div>
    );
  }

  return (
    <>
      {/* Průhledné kreslicí plátno pro dočasné živé anotace ve webové verzi */}
      {drawActive && (
        <canvas
          ref={previewCanvasRef}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const nx = e.clientX / Math.max(1, window.innerWidth);
            const ny = e.clientY / Math.max(1, window.innerHeight);
            const id = onBeginStroke(drawTool, drawColor, nx, ny);
            activeStrokeIdRef.current = id;
            localStrokesRef.current.push({
              id,
              kind: drawTool,
              color: drawColor,
              points: [{ x: e.clientX, y: e.clientY }],
              finishedAt: null,
            });
          }}
          onPointerMove={(e) => {
            if (activeStrokeIdRef.current === null) return;
            const id = activeStrokeIdRef.current;
            const nx = e.clientX / Math.max(1, window.innerWidth);
            const ny = e.clientY / Math.max(1, window.innerHeight);
            onExtendStroke(id, nx, ny);
            const local = localStrokesRef.current.find((s) => s.id === id);
            if (local) {
              if (local.kind === 'pen') {
                local.points.push({ x: e.clientX, y: e.clientY });
              } else if (local.points.length === 1) {
                local.points.push({ x: e.clientX, y: e.clientY });
              } else {
                local.points[1] = { x: e.clientX, y: e.clientY };
              }
            }
          }}
          onPointerUp={() => {
            if (activeStrokeIdRef.current === null) return;
            const id = activeStrokeIdRef.current;
            activeStrokeIdRef.current = null;
            onFinishStroke(id);
            const local = localStrokesRef.current.find((s) => s.id === id);
            if (local) local.finishedAt = performance.now();
          }}
          className="fixed inset-0 z-40 cursor-crosshair"
        />
      )}

      {/* Plovoucí kompaktní nahrávací HUD lišta */}
      <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 flex flex-col items-center gap-2">
        {drawActive && (
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-900/95 border border-slate-700 shadow-xl text-xs text-white">
            {(
              [
                ['arrow', 'Šipka', ArrowUpRight],
                ['pen', 'Pero', Pencil],
                ['rect', 'Rámeček', Square],
              ] as const
            ).map(([t, label, Icon]) => (
              <button
                key={t}
                type="button"
                onClick={() => setDrawTool(t)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer ${
                  drawTool === t ? 'bg-blue-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            ))}
            <div className="w-px h-4 bg-slate-700 mx-0.5" />
            {['#ef4444', '#f59e0b', '#22c55e', '#3b82f6'].map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setDrawColor(c)}
                className={`w-4 h-4 rounded-full cursor-pointer ${
                  drawColor === c ? 'ring-2 ring-white scale-110' : 'opacity-80'
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        )}

        <div className="flex items-center gap-2 px-3 py-2 rounded-2xl bg-slate-900/95 border border-slate-700 shadow-2xl text-slate-100">
          {/* Indikátor a časovač */}
          <div className="flex items-center gap-2 px-1.5">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                state.phase === 'paused' ? 'bg-amber-400' : 'bg-rose-500 animate-pulse'
              }`}
            />
            <span className="font-mono tabular-nums text-xs font-semibold text-white">
              {formatDuration(state.elapsedMs / 1000)}
            </span>
            <span className="font-mono tabular-nums text-[10px] text-slate-400">
              {state.fps} fps · {formatFileSize(state.estimatedBytes)}
            </span>
          </div>

          <div className="w-px h-5 bg-slate-700" />

          {/* Pauza / Pokračovat */}
          <button
            type="button"
            disabled={state.phase === 'finalizing'}
            onClick={onTogglePause}
            title={state.phase === 'paused' ? 'Pokračovat v nahrávání' : 'Pozastavit nahrávání'}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
          >
            {state.phase === 'paused' ? (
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

          {/* Mikrofon */}
          {state.hasMicTrack && (
            <button
              type="button"
              onClick={onToggleMic}
              title={state.micEnabled ? 'Ztlumit mikrofon' : 'Zapnout mikrofon'}
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                state.micEnabled
                  ? 'bg-slate-800 text-emerald-400 hover:bg-slate-700'
                  : 'bg-rose-950/80 text-rose-400 hover:bg-rose-900'
              }`}
            >
              {state.micEnabled ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
            </button>
          )}

          {/* Systémový zvuk */}
          {state.hasSystemAudioTrack && (
            <button
              type="button"
              onClick={onToggleSystemAudio}
              title={state.systemAudioEnabled ? 'Ztlumit systémový zvuk' : 'Zapnout systémový zvuk'}
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                state.systemAudioEnabled
                  ? 'bg-slate-800 text-blue-400 hover:bg-slate-700'
                  : 'bg-rose-950/80 text-rose-400 hover:bg-rose-900'
              }`}
            >
              {state.systemAudioEnabled ? (
                <Volume2 className="w-4 h-4" />
              ) : (
                <VolumeX className="w-4 h-4" />
              )}
            </button>
          )}

          {/* Živé dočasné kreslení */}
          {enableLiveAnnotations && (
            <button
              type="button"
              onClick={() => setDrawActive((v) => !v)}
              title="Kreslit dočasné šipky/rámečky nad obrazovkou (zmizí po 2,5 s)"
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                drawActive
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
              }`}
            >
              <Pencil className="w-3.5 h-3.5" />
              <span>Kreslit</span>
            </button>
          )}

          {/* Zastavit a otevřít v editoru */}
          <button
            type="button"
            disabled={state.phase === 'finalizing'}
            onClick={onStop}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            <span>{state.phase === 'finalizing' ? 'Dokončuji…' : 'Zastavit'}</span>
          </button>

          {/* Zahodit */}
          <button
            type="button"
            disabled={state.phase === 'finalizing'}
            onClick={onCancel}
            title="Zrušit a zahodit záznam"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </>
  );
}
