import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Download,
  EyeOff,
  Film,
  Grid,
  ImagePlus,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Scissors,
  Sliders,
  Sparkles,
  Trash2,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  BlurStyleMode,
  RecordedVideoSession,
  VIDEO_EXPORT_FPS_PRESETS,
  VideoBlurRegion,
  VideoExportFormat,
  VideoExportFps,
} from '../types';
import { isTauriDesktop } from '../services/captureService';
import {
  downloadBlob,
  estimateVideoExportSizeBytes,
  exportDesktopVideo,
  exportWebVideo,
  extractVideoFrameDataUrl,
  formatDurationPrecise,
  formatFileSize,
  isBrowserMp4RecordingSupported,
  listenForDesktopVideoExportProgress,
} from '../services/videoService';

interface VideoEditorProps {
  session: RecordedVideoSession | null;
  onStartNewRecording: () => void;
  onExtractFrameToEditor: (dataUrl: string, width: number, height: number, title: string) => void;
  onBackToImageEditor: () => void;
  onNotify: (message: string, tone?: 'neutral' | 'success' | 'error') => void;
}

type BlurDragMode =
  | { type: 'create'; originX: number; originY: number; id: string }
  | { type: 'move'; id: string; startX: number; startY: number; origRect: VideoBlurRegion }
  | {
      type: 'resize';
      id: string;
      handle: 'nw' | 'ne' | 'sw' | 'se';
      startX: number;
      startY: number;
      origRect: VideoBlurRegion;
    };

export default function VideoEditor({
  session,
  onStartNewRecording,
  onExtractFrameToEditor,
  onBackToImageEditor,
  onNotify,
}: VideoEditorProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState<number>(session?.durationSec ?? 0);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [trimStart, setTrimStart] = useState<number>(0);
  const [trimEnd, setTrimEnd] = useState<number>(session?.durationSec ?? 0);
  const [muteAudio, setMuteAudio] = useState<boolean>(false);

  // Statické rozmazání citlivých oblastí přímo v editoru
  const [blurRegions, setBlurRegions] = useState<VideoBlurRegion[]>([]);
  const [selectedBlurId, setSelectedBlurId] = useState<string | null>(null);
  const [isDrawBlurMode, setIsDrawBlurMode] = useState<boolean>(false);
  const [defaultBlurMode, setDefaultBlurMode] = useState<BlurStyleMode>('gaussian');
  const [defaultBlurRadius, setDefaultBlurRadius] = useState<number>(14);
  const [dragState, setDragState] = useState<BlurDragMode | null>(null);

  // Export
  const [exportFormat, setExportFormat] = useState<VideoExportFormat>(() =>
    isTauriDesktop() || isBrowserMp4RecordingSupported() ? 'mp4' : 'webm'
  );
  const [videoExportFps, setVideoExportFps] = useState<VideoExportFps>(30);
  const [gifExportFps, setGifExportFps] = useState<6 | 15>(15);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportStage, setExportStage] = useState('');

  // Reset editor state when a new recording session arrives
  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    const dur = session?.durationSec ?? 0;
    setDuration(dur);
    setTrimStart(0);
    setTrimEnd(dur);
    setBlurRegions([]);
    setSelectedBlurId(null);
    setIsDrawBlurMode(false);
    setMuteAudio(false);
    setVideoExportFps(30);
    setGifExportFps(15);
    setIsExporting(false);
    setExportProgress(0);
    setExportStage('');
  }, [session?.id, session?.durationSec]);

  // Listen to native desktop FFmpeg export progress
  useEffect(() => {
    if (!isTauriDesktop()) return;
    return listenForDesktopVideoExportProgress((payload) => {
      setExportProgress(Math.max(0, Math.min(100, Math.round(payload.percent))));
      if (payload.stage) setExportStage(payload.stage);
    });
  }, []);

  const selectedBlur = useMemo(
    () => blurRegions.find((r) => r.id === selectedBlurId) ?? null,
    [blurRegions, selectedBlurId]
  );

  const clipDuration = Math.max(0.1, trimEnd - trimStart);
  const effectiveExportFps: VideoExportFps = exportFormat === 'gif' ? gifExportFps : videoExportFps;
  const selectedExportPreset = useMemo(
    () =>
      VIDEO_EXPORT_FPS_PRESETS.find((p) => p.fps === effectiveExportFps) ??
      VIDEO_EXPORT_FPS_PRESETS[2],
    [effectiveExportFps]
  );

  const handleSelectExportFps = useCallback(
    (nextFps: VideoExportFps) => {
      if (exportFormat === 'gif') {
        if (nextFps <= 15) {
          setGifExportFps(nextFps === 6 ? 6 : 15);
        }
        return;
      }
      setVideoExportFps(nextFps);
      setGifExportFps(nextFps === 6 ? 6 : 15);
    },
    [exportFormat]
  );

  const estimatedExportBytes = useMemo(() => {
    if (!session) return 0;
    return estimateVideoExportSizeBytes({
      session,
      clipDurationSec: clipDuration,
      format: exportFormat,
      exportFps: effectiveExportFps,
      includeAudio: exportFormat !== 'gif' && !muteAudio && session.hasAudio,
    });
  }, [session, clipDuration, exportFormat, effectiveExportFps, muteAudio]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      if (video.currentTime < trimStart || video.currentTime >= trimEnd - 0.05) {
        video.currentTime = trimStart;
      }
      void video.play();
    } else {
      video.pause();
    }
  }, [trimEnd, trimStart]);

  const seekTo = useCallback(
    (timeSec: number) => {
      const video = videoRef.current;
      if (!video) return;
      const clamped = Math.max(0, Math.min(duration || 0, timeSec));
      video.currentTime = clamped;
      setCurrentTime(clamped);
    },
    [duration]
  );

  // Klávesové zkratky video editoru
  useEffect(() => {
    if (!session) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (event.code === 'Space') {
        event.preventDefault();
        togglePlay();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        seekTo(currentTime - (event.shiftKey ? 2 : 0.25));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        seekTo(currentTime + (event.shiftKey ? 2 : 0.25));
      } else if (event.key.toLowerCase() === 'i') {
        event.preventDefault();
        setTrimStart(Math.min(currentTime, Math.max(0, trimEnd - 0.2)));
      } else if (event.key.toLowerCase() === 'o') {
        event.preventDefault();
        setTrimEnd(Math.max(currentTime, Math.min(duration, trimStart + 0.2)));
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && selectedBlurId) {
        event.preventDefault();
        setBlurRegions((prev) => prev.filter((r) => r.id !== selectedBlurId));
        setSelectedBlurId(null);
      } else if (event.key === 'Escape') {
        setIsDrawBlurMode(false);
        setSelectedBlurId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session, togglePlay, seekTo, currentTime, trimEnd, trimStart, duration, selectedBlurId]);

  const handleVideoLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video) return;
    const metaDur =
      Number.isFinite(video.duration) && video.duration > 0 && video.duration !== Infinity
        ? video.duration
        : session?.durationSec ?? 0;
    if (metaDur > 0) {
      setDuration(metaDur);
      setTrimStart(0);
      setTrimEnd(metaDur);
    }
  };

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    const t = video.currentTime;
    setCurrentTime(t);
    if (isPlaying && trimEnd > 0 && t >= trimEnd) {
      video.pause();
      video.currentTime = trimStart;
      setCurrentTime(trimStart);
      setIsPlaying(false);
    }
  };

  // Přidání výchozího rozmazaného obdélníku uprostřed nebo aktivace tažení myší
  const handleQuickAddBlur = () => {
    const id = `blur-${Date.now()}`;
    const newRegion: VideoBlurRegion = {
      id,
      x: 0.34,
      y: 0.4,
      width: 0.32,
      height: 0.14,
      blurRadius: defaultBlurRadius,
      mode: defaultBlurMode,
      startTime: 0,
      endTime: Math.max(0.5, duration || session?.durationSec || 10),
      label: `Rozmazání ${blurRegions.length + 1}`,
    };
    setBlurRegions((prev) => [...prev, newRegion]);
    setSelectedBlurId(id);
    setIsDrawBlurMode(false);
  };

  const updateBlurRegion = useCallback((id: string, patch: Partial<VideoBlurRegion>) => {
    setBlurRegions((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }, []);

  const deleteBlurRegion = useCallback((id: string) => {
    setBlurRegions((prev) => prev.filter((r) => r.id !== id));
    setSelectedBlurId((cur) => (cur === id ? null : cur));
  }, []);

  // Převod bodu na normované souřadnice 0..1 v rámci videa
  const pointerToNorm = (clientX: number, clientY: number) => {
    const el = stageRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height))),
    };
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (!isDrawBlurMode) {
      setSelectedBlurId(null);
      return;
    }
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = pointerToNorm(e.clientX, e.clientY);
    const id = `blur-${Date.now()}`;
    const newRegion: VideoBlurRegion = {
      id,
      x: pt.x,
      y: pt.y,
      width: 0.01,
      height: 0.01,
      blurRadius: defaultBlurRadius,
      mode: defaultBlurMode,
      startTime: 0,
      endTime: Math.max(0.5, duration || session?.durationSec || 10),
      label: `Rozmazání ${blurRegions.length + 1}`,
    };
    setBlurRegions((prev) => [...prev, newRegion]);
    setSelectedBlurId(id);
    setDragState({ type: 'create', originX: pt.x, originY: pt.y, id });
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragState) return;
    const pt = pointerToNorm(e.clientX, e.clientY);

    if (dragState.type === 'create') {
      const x = Math.min(dragState.originX, pt.x);
      const y = Math.min(dragState.originY, pt.y);
      const width = Math.max(0.01, Math.abs(pt.x - dragState.originX));
      const height = Math.max(0.01, Math.abs(pt.y - dragState.originY));
      updateBlurRegion(dragState.id, { x, y, width, height });
    } else if (dragState.type === 'move') {
      const dx = pt.x - dragState.startX;
      const dy = pt.y - dragState.startY;
      const nx = Math.max(0, Math.min(1 - dragState.origRect.width, dragState.origRect.x + dx));
      const ny = Math.max(0, Math.min(1 - dragState.origRect.height, dragState.origRect.y + dy));
      updateBlurRegion(dragState.id, { x: nx, y: ny });
    } else if (dragState.type === 'resize') {
      const orig = dragState.origRect;
      const dx = pt.x - dragState.startX;
      const dy = pt.y - dragState.startY;
      let left = orig.x;
      let top = orig.y;
      let right = orig.x + orig.width;
      let bottom = orig.y + orig.height;

      if (dragState.handle.includes('w')) left = Math.min(right - 0.03, Math.max(0, orig.x + dx));
      if (dragState.handle.includes('e')) right = Math.max(left + 0.03, Math.min(1, right + dx));
      if (dragState.handle.includes('n')) top = Math.min(bottom - 0.03, Math.max(0, orig.y + dy));
      if (dragState.handle.includes('s')) bottom = Math.max(top + 0.03, Math.min(1, bottom + dy));

      updateBlurRegion(dragState.id, {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
      });
    }
  };

  const handleStagePointerUp = () => {
    if (!dragState) return;
    if (dragState.type === 'create') {
      const created = blurRegions.find((r) => r.id === dragState.id);
      if (created && (created.width < 0.025 || created.height < 0.025)) {
        deleteBlurRegion(dragState.id);
      } else {
        setIsDrawBlurMode(false);
      }
    }
    setDragState(null);
  };

  // Ovládání časové osy a táhel ořezu (Trim)
  const startTimelineDrag = (
    e: React.PointerEvent,
    kind: 'playhead' | 'trim-start' | 'trim-end'
  ) => {
    e.stopPropagation();
    const bar = timelineRef.current;
    if (!bar || duration <= 0) return;

    const updateFromClientX = (clientX: number) => {
      const rect = bar.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const t = ratio * duration;
      if (kind === 'playhead') {
        seekTo(t);
      } else if (kind === 'trim-start') {
        const nextStart = Math.max(0, Math.min(t, trimEnd - 0.25));
        setTrimStart(nextStart);
        if (currentTime < nextStart) seekTo(nextStart);
      } else {
        const nextEnd = Math.min(duration, Math.max(t, trimStart + 0.25));
        setTrimEnd(nextEnd);
        if (currentTime > nextEnd) seekTo(nextEnd);
      }
    };

    updateFromClientX(e.clientX);

    const onMove = (ev: PointerEvent) => updateFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Extrakce aktuálního políčka videa přímo do anotačního editoru SnipMark
  const handleExtractFrame = () => {
    const video = videoRef.current;
    if (!video || !session) return;
    try {
      video.pause();
      setIsPlaying(false);
      const frame = extractVideoFrameDataUrl(video, blurRegions, true);
      onExtractFrameToEditor(
        frame.dataUrl,
        frame.width,
        frame.height,
        `Snímek z videa (${formatDurationPrecise(video.currentTime)})`
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Nepodařilo se extrahovat snímek z videa.',
        'error'
      );
    }
  };

  // Export výsledného videa (Desktop nativní FFmpeg vs. Web exportér)
  const handleExport = async () => {
    if (!session || isExporting) return;

    setIsExporting(true);
    setExportProgress(2);
    setExportStage('Připravuji export…');

    const timestamp = new Date()
      .toISOString()
      .replace(/[:T]/g, '-')
      .slice(0, 19);
    const baseName = `snipmark-video-${timestamp}`;

    try {
      if (session.source === 'desktop' && session.desktopFilePath && isTauriDesktop()) {
        const res = await exportDesktopVideo({
          inputPath: session.desktopFilePath,
          format: exportFormat,
          trimStart,
          trimEnd,
          fps: effectiveExportFps,
          muteAudio,
          blurRegions,
          suggestedName: `${baseName}.${exportFormat}`,
          width: session.width,
          height: session.height,
        });
        if (res.cancelled) {
          onNotify('Export byl zrušen.');
        } else {
          onNotify(
            `Video uloženo (${exportFormat.toUpperCase()}, ${formatFileSize(res.sizeBytes)}).`,
            'success'
          );
        }
      } else {
        const abort = new AbortController();
        exportAbortRef.current = abort;
        const result = await exportWebVideo({
          session,
          format: exportFormat,
          trimStart,
          trimEnd,
          fps: effectiveExportFps,
          muteAudio,
          blurRegions,
          onProgress: (pct, stage) => {
            setExportProgress(pct);
            setExportStage(stage);
          },
          signal: abort.signal,
        });
        downloadBlob(result.blob, `${baseName}.${result.extension}`);
        onNotify(
          `Export dokončen (${result.extension.toUpperCase()}, ${formatFileSize(result.blob.size)}).`,
          'success'
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Export videa selhal.';
      if (msg.toLowerCase().includes('zrušen')) {
        onNotify('Export byl zrušen.');
      } else {
        onNotify(msg, 'error');
      }
    } finally {
      exportAbortRef.current = null;
      setIsExporting(false);
      setExportProgress(0);
      setExportStage('');
    }
  };

  if (!session) {
    return (
      <div className="flex-1 flex flex-col bg-slate-50 text-slate-900">
        <div className="h-12 px-4 bg-white border-b border-slate-200 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <span className="w-7 h-7 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center">
              <Video className="w-4 h-4" />
            </span>
            <span className="text-sm font-semibold text-slate-900">Video studio SnipMark</span>
          </div>
          <button
            type="button"
            onClick={onBackToImageEditor}
            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
          >
            Zpět na editor snímků
          </button>
        </div>

        <div className="flex-1 flex items-center justify-center p-8">
          <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-xs space-y-5">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-50 border border-rose-100 text-rose-600 flex items-center justify-center">
              <Film className="w-7 h-7" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-semibold text-slate-900">
                Nahrajte obrazovku jako video nebo GIF
              </h2>
              <p className="text-xs text-slate-500 leading-relaxed">
                Přidejte mikrofon či systémový zvuk, zvýraznění kliknutí a kláves, a po dotočení
                snadno ořízněte délku nebo trvale rozmažte citlivé údaje.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={onStartNewRecording}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
              >
                <Video className="w-4 h-4" />
                <span>Spustit nahrávání videa</span>
              </button>
              <button
                type="button"
                onClick={onBackToImageEditor}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>Editor snímků</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const trimStartPct = duration > 0 ? (trimStart / duration) * 100 : 0;
  const trimEndPct = duration > 0 ? (trimEnd / duration) * 100 : 100;
  const playheadPct = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-slate-100 text-slate-900 select-none overflow-hidden">
      {/* Horní kontextová lišta — shodný 48px rytmus se SnipMark editorem */}
      <div className="h-12 px-3 bg-white border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onStartNewRecording}
            disabled={isExporting}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Video className="w-3.5 h-3.5" />
            <span>Nové video</span>
          </button>

          <button
            type="button"
            onClick={onBackToImageEditor}
            disabled={isExporting}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Camera className="w-3.5 h-3.5" />
            <span>Editor snímků</span>
          </button>

          <div className="h-5 w-px bg-slate-200 mx-0.5 shrink-0" />

          {/* Nástroj statického rozmazání přímo nad videem */}
          <button
            type="button"
            disabled={isExporting}
            onClick={() => setIsDrawBlurMode((v) => !v)}
            title="Nakreslete myší oblast na videu, která zůstane trvale rozmazaná"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isDrawBlurMode
                ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <EyeOff className="w-3.5 h-3.5" />
            <span>{isDrawBlurMode ? 'Táhněte oblast na videu…' : 'Rozmazat oblast'}</span>
          </button>

          <button
            type="button"
            disabled={isExporting}
            onClick={handleExtractFrame}
            title="Vyřízne aktuální snímek z videa a otevře ho v anotačním editoru SnipMark"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <ImagePlus className="w-3.5 h-3.5 text-blue-600" />
            <span>Otevřít snímek v editoru</span>
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden md:flex items-center gap-2 text-[11px] text-slate-500 font-mono tabular-nums px-2">
            <span>
              {session.width}×{session.height}
            </span>
            <span>·</span>
            <span>{session.fps} fps</span>
            <span>·</span>
            <span>{formatFileSize(session.sizeBytes)}</span>
          </div>

          <button
            type="button"
            disabled={isExporting}
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            {isExporting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Exportuji {exportProgress}%</span>
              </>
            ) : (
              <>
                <Download className="w-3.5 h-3.5" />
                <span>Exportovat {exportFormat.toUpperCase()}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Pracovní plocha: Náhled videa + časová osa vlevo, inspektor úprav a exportu vpravo */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Střed: Video plátno + Timeline */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          {/* Video viewport */}
          <div className="flex-1 min-h-0 flex items-center justify-center p-5 overflow-hidden bg-slate-900/95 relative">
            <div
              ref={stageRef}
              onPointerDown={handleStagePointerDown}
              onPointerMove={handleStagePointerMove}
              onPointerUp={handleStagePointerUp}
              className={`relative max-w-full max-h-full shadow-2xl rounded-lg overflow-hidden bg-black ${
                isDrawBlurMode ? 'cursor-crosshair' : 'cursor-default'
              }`}
              style={{
                aspectRatio: `${Math.max(1, session.width)} / ${Math.max(1, session.height)}`,
              }}
            >
              <video
                ref={videoRef}
                src={session.videoUrl}
                muted={muteAudio}
                playsInline
                onLoadedMetadata={handleVideoLoadedMetadata}
                onTimeUpdate={handleTimeUpdate}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => setIsPlaying(false)}
                onClick={(e) => {
                  if (isDrawBlurMode) return;
                  e.stopPropagation();
                  togglePlay();
                }}
                className="w-full h-full object-contain block"
              />

              {/* Živá interaktivní vrstva statických rozmazaných oblastí */}
              {blurRegions.map((region) => {
                const isActiveAtTime =
                  currentTime >= region.startTime - 0.05 && currentTime <= region.endTime + 0.05;
                const isSelected = region.id === selectedBlurId;
                if (!isActiveAtTime && !isSelected) return null;

                return (
                  <div
                    key={region.id}
                    onPointerDown={(e) => {
                      if (isDrawBlurMode) return;
                      e.stopPropagation();
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setSelectedBlurId(region.id);
                      const pt = pointerToNorm(e.clientX, e.clientY);
                      setDragState({
                        type: 'move',
                        id: region.id,
                        startX: pt.x,
                        startY: pt.y,
                        origRect: { ...region },
                      });
                    }}
                    className={`absolute transition-opacity ${
                      isDrawBlurMode ? 'pointer-events-none' : 'cursor-move'
                    } ${
                      isSelected
                        ? 'ring-2 ring-blue-500 shadow-[0_0_0_1px_rgba(255,255,255,0.7)]'
                        : 'ring-1 ring-white/40 hover:ring-blue-400'
                    }`}
                    style={{
                      left: `${region.x * 100}%`,
                      top: `${region.y * 100}%`,
                      width: `${region.width * 100}%`,
                      height: `${region.height * 100}%`,
                      opacity: isActiveAtTime ? 1 : 0.35,
                      backdropFilter:
                        region.mode === 'gaussian'
                          ? `blur(${region.blurRadius}px)`
                          : `blur(${Math.max(4, Math.round(region.blurRadius * 0.65))}px)`,
                      WebkitBackdropFilter:
                        region.mode === 'gaussian'
                          ? `blur(${region.blurRadius}px)`
                          : `blur(${Math.max(4, Math.round(region.blurRadius * 0.65))}px)`,
                      backgroundColor:
                        region.mode === 'pixelate'
                          ? 'rgba(15, 23, 42, 0.38)'
                          : 'rgba(15, 23, 42, 0.14)',
                      backgroundImage:
                        region.mode === 'pixelate'
                          ? 'repeating-conic-gradient(rgba(255,255,255,0.16) 0% 25%, rgba(15,23,42,0.18) 0% 50%)'
                          : undefined,
                      backgroundSize:
                        region.mode === 'pixelate'
                          ? `${Math.max(8, region.blurRadius)}px ${Math.max(8, region.blurRadius)}px`
                          : undefined,
                    }}
                  >
                    {isSelected && (
                      <>
                        <div className="absolute -top-6 left-0 px-1.5 py-0.5 rounded bg-slate-900/95 text-[10px] font-medium text-white whitespace-nowrap shadow-md pointer-events-none">
                          {region.mode === 'pixelate' ? 'Mozaika' : 'Rozostření'} ·{' '}
                          {formatDurationPrecise(region.startTime)}–
                          {formatDurationPrecise(region.endTime)}
                        </div>
                        {(['nw', 'ne', 'sw', 'se'] as const).map((handle) => (
                          <div
                            key={handle}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              e.currentTarget.setPointerCapture(e.pointerId);
                              const pt = pointerToNorm(e.clientX, e.clientY);
                              setDragState({
                                type: 'resize',
                                id: region.id,
                                handle,
                                startX: pt.x,
                                startY: pt.y,
                                origRect: { ...region },
                              });
                            }}
                            className={`absolute w-3 h-3 rounded-xs bg-white border-2 border-blue-600 shadow-sm ${
                              handle === 'nw'
                                ? '-top-1.5 -left-1.5 cursor-nwse-resize'
                                : handle === 'ne'
                                ? '-top-1.5 -right-1.5 cursor-nesw-resize'
                                : handle === 'sw'
                                ? '-bottom-1.5 -left-1.5 cursor-nesw-resize'
                                : '-bottom-1.5 -right-1.5 cursor-nwse-resize'
                            }`}
                          />
                        ))}
                      </>
                    )}
                  </div>
                );
              })}

              {isDrawBlurMode && (
                <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-md bg-blue-600/95 text-white text-xs font-medium shadow-lg pointer-events-none">
                  Táhněte myší nad citlivými údaji pro vytvoření rozmazání (Esc zruší)
                </div>
              )}
            </div>

            {/* Průběh exportu přes plátno */}
            {isExporting && (
              <div className="absolute inset-0 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center z-20">
                <div className="w-80 bg-white rounded-xl p-5 shadow-2xl border border-slate-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900">
                      Exportuji {exportFormat.toUpperCase()}…
                    </span>
                    <span className="font-mono tabular-nums text-xs font-semibold text-blue-600">
                      {exportProgress}%
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-150"
                      style={{ width: `${exportProgress}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500 truncate">{exportStage}</span>
                    {exportAbortRef.current && (
                      <button
                        type="button"
                        onClick={() => exportAbortRef.current?.abort()}
                        className="text-[11px] font-medium text-rose-600 hover:text-rose-700 cursor-pointer shrink-0"
                      >
                        Zrušit
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Spodní panel: Ovládání přehrávání + Časová osa s ořezem (Trim) */}
          <div className="bg-white border-t border-slate-200 px-4 py-3 space-y-2.5 shrink-0">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={togglePlay}
                  title="Přehrát / Pozastavit (Mezerník)"
                  className="w-8 h-8 rounded-lg bg-slate-900 hover:bg-slate-800 text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  {isPlaying ? (
                    <Pause className="w-4 h-4" />
                  ) : (
                    <Play className="w-4 h-4 translate-x-0.5" />
                  )}
                </button>

                <div className="font-mono tabular-nums text-xs text-slate-700 px-1.5">
                  <span className="font-semibold text-slate-900">
                    {formatDurationPrecise(currentTime)}
                  </span>
                  <span className="mx-1 text-slate-400">/</span>
                  <span>{formatDurationPrecise(duration)}</span>
                </div>

                {session.hasAudio && (
                  <button
                    type="button"
                    onClick={() => setMuteAudio((m) => !m)}
                    title={
                      muteAudio
                        ? 'Zvuk je ztlumen (i ve výsledném exportu)'
                        : 'Ztlumit zvukovou stopu'
                    }
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer ${
                      muteAudio
                        ? 'bg-rose-50 border-rose-200 text-rose-700'
                        : 'bg-slate-50 border-slate-200 text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {muteAudio ? (
                      <VolumeX className="w-3.5 h-3.5" />
                    ) : (
                      <Volume2 className="w-3.5 h-3.5" />
                    )}
                    <span>{muteAudio ? 'Bez zvuku' : 'Zvuk zap.'}</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1 text-slate-500">
                  <Scissors className="w-3.5 h-3.5 text-blue-600" />
                  <span>Výřez:</span>
                  <strong className="font-mono tabular-nums text-slate-900">
                    {formatDurationPrecise(trimStart)} – {formatDurationPrecise(trimEnd)}
                  </strong>
                  <span className="font-mono tabular-nums text-blue-600">
                    ({formatDurationPrecise(clipDuration)})
                  </span>
                </span>

                {(trimStart > 0.05 || trimEnd < Math.max(0.1, duration - 0.05)) && (
                  <button
                    type="button"
                    onClick={() => {
                      setTrimStart(0);
                      setTrimEnd(duration);
                    }}
                    title="Obnovit plnou délku videa"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset ořezu</span>
                  </button>
                )}
              </div>
            </div>

            {/* Interaktivní časová osa s ořezovými táhly */}
            <div
              ref={timelineRef}
              onPointerDown={(e) => startTimelineDrag(e, 'playhead')}
              className="relative h-11 rounded-lg bg-slate-100 border border-slate-200 cursor-pointer overflow-visible"
            >
              {/* Oříznuté okraje (mimo výsledný export) */}
              <div
                className="absolute top-0 bottom-0 left-0 bg-slate-300/70 rounded-l-lg pointer-events-none"
                style={{ width: `${trimStartPct}%` }}
              />
              <div
                className="absolute top-0 bottom-0 right-0 bg-slate-300/70 rounded-r-lg pointer-events-none"
                style={{ width: `${Math.max(0, 100 - trimEndPct)}%` }}
              />

              {/* Aktivní rozsah exportu */}
              <div
                className="absolute top-0 bottom-0 border-y-2 border-blue-600 bg-blue-500/10 pointer-events-none"
                style={{
                  left: `${trimStartPct}%`,
                  width: `${Math.max(0.5, trimEndPct - trimStartPct)}%`,
                }}
              />

              {/* Proužky časového výskytu jednotlivých rozmazání */}
              <div className="absolute inset-x-0 bottom-1.5 h-2 pointer-events-none px-0.5">
                {blurRegions.map((r) => {
                  const left = duration > 0 ? (r.startTime / duration) * 100 : 0;
                  const width =
                    duration > 0 ? ((r.endTime - r.startTime) / duration) * 100 : 100;
                  return (
                    <div
                      key={r.id}
                      className={`absolute top-0 bottom-0 rounded-xs ${
                        r.id === selectedBlurId ? 'bg-amber-500' : 'bg-amber-400/70'
                      }`}
                      style={{
                        left: `${Math.max(0, left)}%`,
                        width: `${Math.max(1, Math.min(100 - left, width))}%`,
                      }}
                    />
                  );
                })}
              </div>

              {/* Levé táhlo ořezu (Trim Start) */}
              <div
                onPointerDown={(e) => startTimelineDrag(e, 'trim-start')}
                title="Začátek ořezu (klávesa I)"
                className="absolute top-0 bottom-0 w-3 -ml-1.5 bg-blue-600 hover:bg-blue-700 rounded-l-md cursor-ew-resize flex items-center justify-center shadow-sm z-10"
                style={{ left: `${trimStartPct}%` }}
              >
                <div className="w-0.5 h-4 bg-white/90 rounded-full" />
              </div>

              {/* Pravé táhlo ořezu (Trim End) */}
              <div
                onPointerDown={(e) => startTimelineDrag(e, 'trim-end')}
                title="Konec ořezu (klávesa O)"
                className="absolute top-0 bottom-0 w-3 -ml-1.5 bg-blue-600 hover:bg-blue-700 rounded-r-md cursor-ew-resize flex items-center justify-center shadow-sm z-10"
                style={{ left: `${trimEndPct}%` }}
              >
                <div className="w-0.5 h-4 bg-white/90 rounded-full" />
              </div>

              {/* Playhead (aktuální čas) */}
              <div
                className="absolute -top-1 -bottom-1 w-0.5 bg-rose-600 pointer-events-none z-20"
                style={{ left: `${playheadPct}%` }}
              >
                <div className="w-2.5 h-2.5 -ml-[4px] -mt-0.5 rounded-full bg-rose-600 shadow-xs" />
              </div>
            </div>
          </div>
        </div>

        {/* Pravý inspektor: Statické rozmazání + Nastavení exportu */}
        <aside className="w-80 bg-white border-l border-slate-200 flex flex-col overflow-y-auto shrink-0">
          {/* Sekce 1: Statické rozmazání citlivých údajů */}
          <div className="p-4 border-b border-slate-200 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <EyeOff className="w-4 h-4 text-blue-600" />
                <h3 className="text-xs font-semibold text-slate-900">
                  Rozmazání citlivých údajů
                </h3>
              </div>
              <button
                type="button"
                onClick={handleQuickAddBlur}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-[11px] font-medium text-slate-700 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>Přidat</span>
              </button>
            </div>

            <p className="text-[11px] text-slate-500 leading-relaxed">
              Zakryjte e-maily, IBAN nebo hesla. Rozmazání se při exportu natrvalo zapeče do videa
              i GIFu.
            </p>

            {/* Seznam přidaných oblastí */}
            {blurRegions.length === 0 ? (
              <button
                type="button"
                onClick={() => setIsDrawBlurMode(true)}
                className="w-full py-3 px-3 rounded-lg border border-dashed border-slate-300 hover:border-blue-400 hover:bg-blue-50/40 text-xs text-slate-600 hover:text-blue-700 transition-colors cursor-pointer"
              >
                Klikněte a natáhněte obdélník nad citlivou částí videa
              </button>
            ) : (
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {blurRegions.map((region, idx) => {
                  const active = region.id === selectedBlurId;
                  return (
                    <div
                      key={region.id}
                      onClick={() => setSelectedBlurId(region.id)}
                      className={`px-2.5 py-2 rounded-lg border flex items-center justify-between gap-2 text-xs cursor-pointer transition-colors ${
                        active
                          ? 'bg-blue-50 border-blue-300 text-blue-900'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-medium truncate">
                          {region.label || `Rozmazání ${idx + 1}`}
                        </div>
                        <div className="text-[10px] font-mono tabular-nums text-slate-500">
                          {region.mode === 'pixelate' ? 'Mozaika' : 'Rozostření'} ·{' '}
                          {formatDurationPrecise(region.startTime)}–
                          {formatDurationPrecise(region.endTime)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteBlurRegion(region.id);
                        }}
                        title="Smazat rozmazání"
                        className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Detail vybraného rozmazání */}
            {selectedBlur && (
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-700">
                  <span className="flex items-center gap-1.5">
                    <Sliders className="w-3.5 h-3.5 text-blue-600" />
                    Vlastnosti oblasti
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedBlurId(null)}
                    className="text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Typ: Rozostření vs Mozaika */}
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      ['gaussian', 'Rozostření', Sparkles],
                      ['pixelate', 'Mozaika', Grid],
                    ] as const
                  ).map(([m, label, Icon]) => {
                    const active = selectedBlur.mode === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          setDefaultBlurMode(m);
                          updateBlurRegion(selectedBlur.id, { mode: m });
                        }}
                        className={`inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md border text-[11px] font-medium cursor-pointer ${
                          active
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        <Icon className="w-3 h-3" />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Síla rozmazání */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-600">
                    <span>Intenzita</span>
                    <span className="font-mono tabular-nums font-semibold">
                      {selectedBlur.blurRadius} px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={6}
                    max={30}
                    step={2}
                    value={selectedBlur.blurRadius}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setDefaultBlurRadius(val);
                      updateBlurRegion(selectedBlur.id, { blurRadius: val });
                    }}
                    className="w-full accent-blue-600 cursor-pointer"
                  />
                </div>

                {/* Časové rozpětí výskytu rozmazání */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-slate-600">
                    <span>Aktivní v čase</span>
                    <button
                      type="button"
                      onClick={() =>
                        updateBlurRegion(selectedBlur.id, {
                          startTime: 0,
                          endTime: duration,
                        })
                      }
                      className="text-[10px] font-medium text-blue-600 hover:underline cursor-pointer"
                    >
                      Celé video
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        updateBlurRegion(selectedBlur.id, {
                          startTime: Math.min(currentTime, Math.max(0, selectedBlur.endTime - 0.1)),
                        })
                      }
                      className="px-2 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-[11px] text-slate-700 cursor-pointer"
                    >
                      Od teď ({formatDurationPrecise(selectedBlur.startTime)})
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateBlurRegion(selectedBlur.id, {
                          endTime: Math.max(
                            currentTime,
                            Math.min(duration, selectedBlur.startTime + 0.1)
                          ),
                        })
                      }
                      className="px-2 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-[11px] text-slate-700 cursor-pointer"
                    >
                      Do teď ({formatDurationPrecise(selectedBlur.endTime)})
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Sekce 2: Export do MP4 / WebM / GIF */}
          <div className="p-4 space-y-3.5">
            <h3 className="text-xs font-semibold text-slate-900">Export záznamu</h3>

            <div className="space-y-1.5">
              {(
                [
                  [
                    'mp4',
                    'MP4 (H.264)',
                    session.source === 'desktop'
                      ? 'Univerzální video pro Teams, e-mail i Windows'
                      : isBrowserMp4RecordingSupported()
                      ? 'Univerzální video pro prohlížeče a Windows'
                      : 'V tomto prohlížeči se automaticky uloží jako WebM',
                  ],
                  ['webm', 'WebM (VP9)', 'Kompaktní webový formát s vysokou ostrostí textu'],
                  ['gif', 'Animovaný GIF', 'Smyčka bez přehrávače do Jira, GitHubu a dokumentace'],
                ] as const
              ).map(([fmt, title, desc]) => {
                const active = exportFormat === fmt;
                return (
                  <button
                    key={fmt}
                    type="button"
                    disabled={isExporting}
                    onClick={() => setExportFormat(fmt)}
                    className={`w-full p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-blue-50 border-blue-400'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`text-xs font-semibold ${
                          active ? 'text-blue-800' : 'text-slate-900'
                        }`}
                      >
                        {title}
                      </span>
                      {active && <Check className="w-3.5 h-3.5 text-blue-600" />}
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500 leading-snug">{desc}</p>
                  </button>
                );
              })}
            </div>

            {/* Výběr velikosti a snímkové frekvence exportu (6 / 15 / 30 fps) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-700">
                  Velikost a plynulost
                </span>
                {exportFormat === 'gif' && (
                  <span className="text-[10px] text-slate-400">GIF max. 15 fps</span>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {VIDEO_EXPORT_FPS_PRESETS.map((preset) => {
                  const disabledByGif = exportFormat === 'gif' && preset.fps > 15;
                  const active = effectiveExportFps === preset.fps && !disabledByGif;
                  return (
                    <button
                      key={preset.fps}
                      type="button"
                      disabled={isExporting || disabledByGif}
                      onClick={() => handleSelectExportFps(preset.fps)}
                      title={
                        disabledByGif
                          ? 'Animovaný GIF podporuje maximálně 15 fps'
                          : preset.description
                      }
                      className={`flex flex-col items-center justify-center px-2 py-2 rounded-lg border text-center transition-colors ${
                        disabledByGif
                          ? 'bg-slate-50 border-slate-200 text-slate-300 cursor-not-allowed'
                          : active
                          ? 'bg-blue-50 border-blue-400 text-blue-800 shadow-xs cursor-pointer'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer'
                      }`}
                    >
                      <span className="font-mono tabular-nums text-xs font-semibold">
                        {preset.fps} fps
                      </span>
                      <span
                        className={`text-[10px] leading-tight mt-0.5 ${
                          disabledByGif
                            ? 'text-slate-300'
                            : active
                            ? 'text-blue-600 font-medium'
                            : 'text-slate-500'
                        }`}
                      >
                        {preset.label}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-slate-500 leading-snug">
                {exportFormat === 'gif'
                  ? effectiveExportFps <= 6
                    ? 'Nejmenší animovaný GIF pro e-mail a dlouhé postupy (6 fps)'
                    : 'Plynulý animovaný GIF pro dokumentaci a Jira (strop 15 fps)'
                  : selectedExportPreset.description}
              </p>
            </div>

            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1 text-[11px] text-slate-600">
              <div className="flex justify-between">
                <span>Délka výsledku:</span>
                <span className="font-mono tabular-nums font-semibold text-slate-900">
                  {formatDurationPrecise(clipDuration)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Snímková frekvence:</span>
                <span className="font-mono tabular-nums font-semibold text-slate-900">
                  {exportFormat === 'gif'
                    ? `${effectiveExportFps} fps (GIF)`
                    : `${effectiveExportFps} fps · ${selectedExportPreset.label}`}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Odhad velikosti:</span>
                <span className="font-mono tabular-nums font-semibold text-slate-900">
                  ~{formatFileSize(estimatedExportBytes)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Rozmazané oblasti:</span>
                <span className="font-mono tabular-nums font-semibold text-slate-900">
                  {blurRegions.length}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Zvuková stopa:</span>
                <span className="font-semibold text-slate-900">
                  {exportFormat === 'gif' || muteAudio || !session.hasAudio ? 'Bez zvuku' : 'Zachovat'}
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={isExporting}
              onClick={() => void handleExport()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer disabled:opacity-60"
            >
              {isExporting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Zpracovávám ({exportProgress}%)…</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>Uložit {exportFormat.toUpperCase()}</span>
                </>
              )}
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
