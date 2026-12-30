import {
  DEFAULT_VIDEO_RECORDING_SETTINGS,
  DesktopVideoInputFxEvent,
  DesktopVideoReadyPayload,
  DesktopVideoStatus,
  RecordedVideoSession,
  VIDEO_FPS_PRESETS,
  VideoAudioMode,
  VideoBlurRegion,
  VideoExportFormat,
  VideoExportFps,
  VideoRecordingSettings,
} from '../types';
import { DesktopRegionRatio, isTauriDesktop, listenDesktopEvent } from './captureService';
import { encodeAnimatedGif, GifFrameInput } from './gifEncoder';

export const VIDEO_AUDIO_MODE_STORAGE_KEY = 'snipmark_video_audio_mode_v1';

export function isValidVideoAudioMode(value: unknown): value is VideoAudioMode {
  return value === 'none' || value === 'mic' || value === 'system' || value === 'both';
}

export function loadSavedVideoAudioMode(): VideoAudioMode {
  if (typeof window === 'undefined') {
    return DEFAULT_VIDEO_RECORDING_SETTINGS.audioMode;
  }
  try {
    const raw = window.localStorage.getItem(VIDEO_AUDIO_MODE_STORAGE_KEY);
    if (isValidVideoAudioMode(raw)) {
      return raw;
    }
  } catch {
    // localStorage nemusí být dostupné v omezeném kontextu
  }
  return DEFAULT_VIDEO_RECORDING_SETTINGS.audioMode;
}

export function saveVideoAudioMode(audioMode: VideoAudioMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VIDEO_AUDIO_MODE_STORAGE_KEY, audioMode);
  } catch {
    // Ignorujeme chybu zápisu (např. plné úložiště / anonymní režim)
  }
}

export function getVideoAudioFlags(audioMode: VideoAudioMode): { mic: boolean; system: boolean } {
  return {
    mic: audioMode === 'mic' || audioMode === 'both',
    system: audioMode === 'system' || audioMode === 'both',
  };
}

export function combineVideoAudioFlags(mic: boolean, system: boolean): VideoAudioMode {
  if (mic && system) return 'both';
  if (mic) return 'mic';
  if (system) return 'system';
  return 'none';
}

/**
 * Orientační odhad velikosti výsledného exportovaného videa/GIFu podle reálné velikosti záznamu,
 * délky oříznutého úseku, formátu, zvolených 6/15/30 fps a zvukové stopy.
 */
export function estimateVideoExportSizeBytes(params: {
  session: RecordedVideoSession;
  clipDurationSec: number;
  format: VideoExportFormat;
  exportFps: VideoExportFps;
  includeAudio: boolean;
}): number {
  const { session, clipDurationSec, format, exportFps, includeAudio } = params;
  const dur = Math.max(0.1, clipDurationSec);

  if (format === 'gif') {
    const gifFps = Math.min(exportFps, 15);
    const outW = Math.min(900, Math.max(160, session.width || 1280));
    const aspect = (session.height || 720) / Math.max(1, session.width || 1280);
    const outH = Math.max(90, Math.round(outW * aspect));
    const bytesPerFrame = Math.max(12_000, outW * outH * 0.08);
    return Math.round(bytesPerFrame * gifFps * dur);
  }

  const mp4VideoFactor = exportFps <= 6 ? 0.22 : exportFps <= 15 ? 0.48 : 1.0;
  const formatFactor = format === 'webm' ? 0.78 : 1.0;

  let baseVideoBytesPerSec: number;
  if (session.sizeBytes > 0 && session.durationSec > 0.1) {
    const totalBps = session.sizeBytes / session.durationSec;
    const srcAudioBps = session.hasAudio ? 16_000 : 0;
    const srcFpsRatio = Math.max(0.2, Math.min(2, 30 / Math.max(6, session.fps || 30)));
    baseVideoBytesPerSec = Math.max(18_000, (totalBps - srcAudioBps) * srcFpsRatio);
  } else {
    baseVideoBytesPerSec = 150_000;
  }

  const estimatedVideoBytes = baseVideoBytesPerSec * mp4VideoFactor * formatFactor * dur;

  let audioBytesPerSec = 0;
  if (includeAudio && session.hasAudio) {
    if (format === 'webm') {
      audioBytesPerSec = exportFps <= 6 ? 6_000 : exportFps <= 15 ? 8_000 : 12_000;
    } else {
      audioBytesPerSec = exportFps <= 6 ? 8_000 : exportFps <= 15 ? 12_000 : 16_000;
    }
  }

  return Math.max(16_000, Math.round(estimatedVideoBytes + audioBytesPerSec * dur));
}

export interface EphemeralStroke {
  id: number;
  kind: 'pen' | 'arrow' | 'rect';
  color: string;
  points: Array<{ x: number; y: number }>; // normalizované 0..1
  createdAt: number;
  finishedAt: number | null;
}

interface ClickRipple {
  x: number; // 0..1
  y: number; // 0..1
  button: 'left' | 'right' | 'middle';
  createdAt: number;
}

interface KeyBadge {
  label: string;
  createdAt: number;
}

export interface WebRecorderLiveState {
  phase: 'idle' | 'countdown' | 'recording' | 'paused' | 'finalizing';
  countdownRemaining: number;
  elapsedMs: number;
  estimatedBytes: number;
  micEnabled: boolean;
  systemAudioEnabled: boolean;
  hasMicTrack: boolean;
  hasSystemAudioTrack: boolean;
  fps: number;
  width: number;
  height: number;
}

export interface DesktopFfmpegCheck {
  available: boolean;
  path?: string | null;
  audioDevices: string[];
  hasSystemLoopback: boolean;
  systemLoopbackDevice?: string | null;
  defaultMicDevice?: string | null;
}

export interface DesktopVideoExportRequest {
  inputPath: string;
  format: VideoExportFormat;
  trimStart: number;
  trimEnd: number;
  fps: number;
  muteAudio: boolean;
  blurRegions: VideoBlurRegion[];
  suggestedName: string;
  width?: number;
  height?: number;
}

export interface DesktopVideoExportResult {
  savedPath?: string | null;
  cancelled: boolean;
  sizeBytes: number;
}

interface TauriCoreApi {
  core?: {
    invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
}

async function invokeTauriVideo<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const api = (window as unknown as { __TAURI__?: TauriCoreApi }).__TAURI__;
  if (!api?.core?.invoke) {
    throw new Error('Desktopové Tauri rozhraní není dostupné.');
  }
  return api.core.invoke<T>(cmd, args);
}

/**
 * Spustí časovač s konstantní frekvencí přes Web Worker, aby Chrome/Edge při přepnutí
 * do jiného okna nebo záložky neomezil snímkování na 1 FPS.
 */
function createUnthrottledInterval(callback: () => void, intervalMs: number): () => void {
  const safeMs = Math.max(10, Math.round(intervalMs));
  if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
    try {
      const workerCode = `let id=null;self.onmessage=(e)=>{if(e.data==='stop'){if(id!==null)clearInterval(id);id=null;}else{if(id!==null)clearInterval(id);id=setInterval(()=>self.postMessage(0),e.data);}};`;
      const blob = new Blob([workerCode], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      const worker = new Worker(blobUrl);
      worker.onmessage = () => {
        callback();
      };
      worker.postMessage(safeMs);
      return () => {
        try {
          worker.postMessage('stop');
          worker.terminate();
        } catch {
          // Ignore worker shutdown errors
        }
        URL.revokeObjectURL(blobUrl);
      };
    } catch {
      // Fallback na standardní interval při přísném CSP
    }
  }
  const timerId = window.setInterval(callback, safeMs);
  return () => {
    window.clearInterval(timerId);
  };
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatDurationPrecise(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function pickSupportedMimeType(preferred: 'mp4' | 'webm' = 'mp4'): string {
  if (typeof MediaRecorder === 'undefined') return 'video/webm';

  const mp4Candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1.4D401E,mp4a.40.2',
    'video/mp4;codecs=h264,aac',
    'video/mp4',
  ];
  const webmCandidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];

  const ordered =
    preferred === 'mp4' ? [...mp4Candidates, ...webmCandidates] : [...webmCandidates, ...mp4Candidates];

  for (const mime of ordered) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // Pokračujeme dalším kodekem
    }
  }
  return 'video/webm';
}

export function isBrowserMp4RecordingSupported(): boolean {
  if (typeof MediaRecorder === 'undefined') return false;
  return [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1.4D401E,mp4a.40.2',
    'video/mp4',
  ].some((m) => {
    try {
      return MediaRecorder.isTypeSupported(m);
    } catch {
      return false;
    }
  });
}

/**
 * Aplikuje všechny aktivní oblasti rozmazání (Gaussian / Mozaika) pro daný čas videa na 2D canvas.
 */
export function applyVideoBlurRegions(
  ctx: CanvasRenderingContext2D,
  sourceCanvasOrVideo: HTMLCanvasElement | HTMLVideoElement,
  canvasW: number,
  canvasH: number,
  currentTimeSec: number,
  blurRegions: VideoBlurRegion[]
) {
  const activeRegions = blurRegions.filter(
    (r) =>
      r.width > 0.002 &&
      r.height > 0.002 &&
      currentTimeSec >= r.startTime - 0.04 &&
      currentTimeSec <= r.endTime + 0.04
  );

  if (activeRegions.length === 0) return;

  for (const region of activeRegions) {
    const rx = Math.max(0, Math.round(region.x * canvasW));
    const ry = Math.max(0, Math.round(region.y * canvasH));
    const rw = Math.max(4, Math.min(canvasW - rx, Math.round(region.width * canvasW)));
    const rh = Math.max(4, Math.min(canvasH - ry, Math.round(region.height * canvasH)));

    if (region.mode === 'pixelate') {
      const blockSize = Math.max(4, Math.round(region.blurRadius * 0.9));
      const smallW = Math.max(2, Math.ceil(rw / blockSize));
      const smallH = Math.max(2, Math.ceil(rh / blockSize));
      const off = document.createElement('canvas');
      off.width = smallW;
      off.height = smallH;
      const offCtx = off.getContext('2d');
      if (!offCtx) {
        off.width = 0;
        off.height = 0;
        continue;
      }

      offCtx.imageSmoothingEnabled = true;
      offCtx.drawImage(sourceCanvasOrVideo, rx, ry, rw, rh, 0, 0, smallW, smallH);

      ctx.save();
      ctx.beginPath();
      ctx.rect(rx, ry, rw, rh);
      ctx.clip();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, 0, 0, smallW, smallH, rx, ry, rw, rh);
      ctx.restore();
      off.width = 0;
      off.height = 0;
    } else {
      // Čisté Gaussian rozmazání s oříznutím uvnitř obdélníku (žádné přetékání okrajů)
      const pad = Math.min(40, Math.max(12, Math.round(region.blurRadius * 2)));
      const sx = Math.max(0, rx - pad);
      const sy = Math.max(0, ry - pad);
      const sw = Math.min(canvasW - sx, rw + pad * 2);
      const sh = Math.min(canvasH - sy, rh + pad * 2);

      const off = document.createElement('canvas');
      off.width = sw;
      off.height = sh;
      const offCtx = off.getContext('2d');
      if (!offCtx) {
        off.width = 0;
        off.height = 0;
        continue;
      }

      offCtx.filter = `blur(${Math.max(4, Math.round(region.blurRadius))}px)`;
      offCtx.drawImage(sourceCanvasOrVideo, sx, sy, sw, sh, 0, 0, sw, sh);

      ctx.save();
      ctx.beginPath();
      ctx.rect(rx, ry, rw, rh);
      ctx.clip();
      ctx.drawImage(off, rx - sx, ry - sy, rw, rh, rx, ry, rw, rh);
      ctx.restore();
      off.width = 0;
      off.height = 0;
    }
  }
}

/**
 * Extrahuje aktuální snímek z `<video>` jako PNG data URL (volitelně včetně aplikovaných oblastí rozmazání).
 */
export function extractVideoFrameDataUrl(
  video: HTMLVideoElement,
  blurRegions: VideoBlurRegion[] = [],
  includeBlur = true
): { dataUrl: string; width: number; height: number } {
  const width = video.videoWidth || 1280;
  const height = video.videoHeight || 720;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Nelze vytvořit plátno pro extrakci snímku.');
  }

  ctx.drawImage(video, 0, 0, width, height);
  if (includeBlur && blurRegions.length > 0) {
    applyVideoBlurRegions(ctx, canvas, width, height, video.currentTime, blurRegions);
  }

  const dataUrl = canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;
  return { dataUrl, width, height };
}

/**
 * Exportuje upravené video z webového editoru (ořez, trvalé rozmazání citlivých oblastí, ztlumení zvuku, GIF/MP4/WebM).
 */
export async function exportWebVideo(options: {
  session: RecordedVideoSession;
  format: VideoExportFormat;
  trimStart: number;
  trimEnd: number;
  fps?: number;
  muteAudio: boolean;
  blurRegions: VideoBlurRegion[];
  gifMaxWidth?: number;
  onProgress?: (percent: number, stageLabel: string) => void;
  signal?: AbortSignal;
}): Promise<{ blob: Blob; extension: string; mimeType: string }> {
  const {
    session,
    format,
    trimStart,
    trimEnd,
    fps,
    muteAudio,
    blurRegions,
    gifMaxWidth = 860,
    onProgress,
    signal,
  } = options;

  const targetFps = Math.max(6, Math.min(60, Math.round(fps ?? session.fps ?? 30)));
  const sourceFps = Math.max(6, Math.min(60, Math.round(session.fps || 30)));
  const needsFpsChange = Math.abs(targetFps - sourceFps) >= 1;

  const hasTrim = trimStart > 0.08 || trimEnd < Math.max(0.1, session.durationSec - 0.08);
  const hasBlur = blurRegions.length > 0;
  const isSourceMp4 = session.mimeType.includes('mp4');
  const isSourceWebm = session.mimeType.includes('webm');

  // Rychlá cesta bez překódování, pokud nejsou žádné úpravy a formát i FPS sedí
  if (
    format !== 'gif' &&
    !hasTrim &&
    !hasBlur &&
    !muteAudio &&
    !needsFpsChange &&
    session.blob &&
    ((format === 'mp4' && isSourceMp4) || (format === 'webm' && isSourceWebm))
  ) {
    onProgress?.(100, 'Připraveno k uložení');
    return {
      blob: session.blob,
      extension: format,
      mimeType: session.mimeType,
    };
  }

  const video = document.createElement('video');
  video.src = session.videoUrl;
  video.crossOrigin = 'anonymous';
  video.playsInline = true;
  video.preload = 'auto';

  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error('Nepodařilo se načíst zdrojové video pro export.'));
  });

  const safeStart = Math.max(0, Math.min(trimStart, (video.duration || session.durationSec) - 0.1));
  const safeEnd = Math.max(
    safeStart + 0.1,
    Math.min(trimEnd, video.duration || session.durationSec)
  );
  const clipDuration = safeEnd - safeStart;

  if (format === 'gif') {
    onProgress?.(5, 'Vzorkování snímků pro GIF…');
    const srcW = video.videoWidth || session.width || 1280;
    const srcH = video.videoHeight || session.height || 720;
    const scale = Math.min(1, gifMaxWidth / Math.max(1, srcW));
    const outW = Math.max(2, Math.round(srcW * scale) & ~1);
    const outH = Math.max(2, Math.round(srcH * scale) & ~1);

    const gifFps = Math.min(Math.max(4, targetFps), 15);
    const maxFrames = 180; // ochrana prohlížeče u dlouhých videí
    const rawFrameCount = Math.max(2, Math.ceil(clipDuration * gifFps));
    const frameCount = Math.min(maxFrames, rawFrameCount);
    const stepSec = clipDuration / frameCount;
    const delayCs = Math.max(4, Math.round(stepSec * 100));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Nelze vytvořit plátno pro GIF export.');

    const frames: GifFrameInput[] = [];
    video.muted = true;

    for (let i = 0; i < frameCount; i++) {
      if (signal?.aborted) throw new Error('Export byl zrušen.');
      const t = Math.min(safeEnd - 0.01, safeStart + i * stepSec);
      await seekVideoTo(video, t);
      ctx.drawImage(video, 0, 0, outW, outH);
      if (hasBlur) {
        applyVideoBlurRegions(ctx, canvas, outW, outH, t, blurRegions);
      }
      const imgData = ctx.getImageData(0, 0, outW, outH);
      frames.push({
        rgba: new Uint8ClampedArray(imgData.data),
        delayCs,
      });
      onProgress?.(Math.round(5 + ((i + 1) / frameCount) * 55), `Snímek ${i + 1} / ${frameCount}`);
    }

    onProgress?.(62, 'Komprese animovaného GIFu…');
    const gifBlob = encodeAnimatedGif(outW, outH, frames, (pct) => {
      onProgress?.(Math.round(62 + pct * 0.38), 'Komprese animovaného GIFu…');
    });

    canvas.width = 0;
    canvas.height = 0;
    return { blob: gifBlob, extension: 'gif', mimeType: 'image/gif' };
  }

  // MP4 / WebM re-encoding přes skryté plátno + MediaRecorder (trvalé zapečení ořezu, FPS a rozmazání)
  const outW = (video.videoWidth || session.width || 1280) & ~1;
  const outH = (video.videoHeight || session.height || 720) & ~1;

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Nelze vytvořit plátno pro export videa.');

  const canvasStream = canvas.captureStream(targetFps);
  const combinedTracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];

  // Pokud video obsahuje zvuk a uživatel ho neztlumil, přepojíme audio stopu
  let audioCtx: AudioContext | null = null;
  if (session.hasAudio && !muteAudio) {
    try {
      audioCtx = new AudioContext();
      const sourceNode = audioCtx.createMediaElementSource(video);
      const destNode = audioCtx.createMediaStreamDestination();
      sourceNode.connect(destNode);
      const audioTrack = destNode.stream.getAudioTracks()[0];
      if (audioTrack) {
        combinedTracks.push(audioTrack);
      }
      video.muted = false;
      video.volume = 1;
    } catch {
      video.muted = true;
    }
  } else {
    video.muted = true;
  }

  const mimeType = pickSupportedMimeType(format);
  const preset =
    VIDEO_FPS_PRESETS.find((p) => p.fps === targetFps) ?? VIDEO_FPS_PRESETS[2];
  const recordedChunks: Blob[] = [];
  const recorder = new MediaRecorder(new MediaStream(combinedTracks), {
    mimeType,
    videoBitsPerSecond: preset.bitrateBps,
  });

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      recordedChunks.push(ev.data);
    }
  };

  try {
    await seekVideoTo(video, safeStart);
    onProgress?.(4, 'Vykresluji upravené video…');

    const stopPromise = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => {
        resolve(new Blob(recordedChunks, { type: mimeType }));
      };
      recorder.onerror = () => reject(new Error('Chyba při kódování exportovaného videa.'));
    });

    recorder.start(250);
    await video.play();

    await new Promise<void>((resolve, reject) => {
      const frameIntervalMs = Math.max(12, Math.round(1000 / targetFps));
      let settled = false;

      const drawStep = () => {
        if (settled) return;
        if (signal?.aborted) {
          settled = true;
          stopTick();
          video.pause();
          reject(new Error('Export byl zrušen.'));
          return;
        }

        ctx.drawImage(video, 0, 0, outW, outH);
        if (hasBlur) {
          applyVideoBlurRegions(ctx, canvas, outW, outH, video.currentTime, blurRegions);
        }

        const pct = Math.min(
          98,
          Math.max(4, Math.round(((video.currentTime - safeStart) / Math.max(0.1, clipDuration)) * 94 + 4))
        );
        onProgress?.(pct, 'Vykresluji upravené video…');

        if (video.ended || video.currentTime >= safeEnd) {
          settled = true;
          stopTick();
          video.pause();
          resolve();
        }
      };

      const stopTick = createUnthrottledInterval(drawStep, frameIntervalMs);
      video.onended = () => {
        if (!settled) {
          settled = true;
          stopTick();
          resolve();
        }
      };
      drawStep();
    });

    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    const outBlob = await stopPromise;

    onProgress?.(100, 'Hotovo');
    const actualExt = mimeType.includes('mp4') ? 'mp4' : 'webm';
    return { blob: outBlob, extension: actualExt, mimeType };
  } finally {
    video.pause();
    video.onended = null;
    if (recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore stop errors on cleanup
      }
    }
    combinedTracks.forEach((t) => t.stop());
    if (audioCtx) {
      await audioCtx.close().catch(() => {});
    }
    canvas.width = 0;
    canvas.height = 0;
  }
}

function seekVideoTo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve) => {
    const clamped = Math.max(0, Math.min(timeSec, Number.isFinite(video.duration) ? video.duration : timeSec));
    if (Math.abs(video.currentTime - clamped) < 0.008) {
      resolve();
      return;
    }
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.currentTime = clamped;
  });
}

/**
 * Webový záznamník obrazovky se směšováním mikrofonu + systémového zvuku,
 * přesným FPS (6/15/30/60), webkamerou v rohu, zvýrazněním kliknutí, kláves a dočasnými anotacemi.
 */
export class WebVideoRecorder {
  private settings: VideoRecordingSettings;
  private onStateChange: (state: WebRecorderLiveState) => void;
  private onCompleted: (session: RecordedVideoSession) => void;
  private onError: (message: string) => void;

  private displayStream: MediaStream | null = null;
  private micStream: MediaStream | null = null;
  private webcamStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private micGainNode: GainNode | null = null;
  private sysGainNode: GainNode | null = null;

  private screenVideo: HTMLVideoElement | null = null;
  private webcamVideo: HTMLVideoElement | null = null;
  private compositeCanvas: HTMLCanvasElement | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private mimeType = 'video/webm';

  private stopDrawTimer: (() => void) | null = null;
  private statusTimerId: number | null = null;
  private countdownTimerId: number | null = null;

  private state: WebRecorderLiveState;
  private recordingStartTs = 0;
  private accumulatedPausedMs = 0;
  private pauseStartedTs = 0;
  private cancelled = false;
  private finishing = false;

  // Živé efekty (kliknutí, klávesy, dočasné kreslení)
  private clicks: ClickRipple[] = [];
  private keyBadge: KeyBadge | null = null;
  private strokes: EphemeralStroke[] = [];
  private nextStrokeId = 1;

  private windowClickListener: ((e: MouseEvent) => void) | null = null;
  private windowKeyListener: ((e: KeyboardEvent) => void) | null = null;

  constructor(params: {
    settings: VideoRecordingSettings;
    onStateChange: (state: WebRecorderLiveState) => void;
    onCompleted: (session: RecordedVideoSession) => void;
    onError: (message: string) => void;
  }) {
    this.settings = params.settings;
    this.onStateChange = params.onStateChange;
    this.onCompleted = params.onCompleted;
    this.onError = params.onError;

    this.state = {
      phase: 'idle',
      countdownRemaining: 0,
      elapsedMs: 0,
      estimatedBytes: 0,
      micEnabled: params.settings.audioMode === 'mic' || params.settings.audioMode === 'both',
      systemAudioEnabled:
        params.settings.audioMode === 'system' || params.settings.audioMode === 'both',
      hasMicTrack: false,
      hasSystemAudioTrack: false,
      fps: params.settings.fps,
      width: 1280,
      height: 720,
    };
  }

  public async start(): Promise<void> {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('Tento prohlížeč nepodporuje nahrávání obrazovky (getDisplayMedia).');
    }

    const wantSysAudio =
      this.settings.audioMode === 'system' || this.settings.audioMode === 'both';
    const wantMic = this.settings.audioMode === 'mic' || this.settings.audioMode === 'both';

    // 1. Získání obrazovky (+ volitelného systémového zvuku)
    this.displayStream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: this.settings.fps, max: Math.max(30, this.settings.fps) },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: wantSysAudio,
    } as DisplayMediaStreamOptions);

    // 2. Volitelný mikrofon
    if (wantMic && navigator.mediaDevices.getUserMedia) {
      try {
        this.micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
          },
        });
      } catch {
        // Pokračujeme bez mikrofonu, pokud nebyl povolen
        this.state.micEnabled = false;
      }
    }

    // 3. Volitelná webkamera pro PiP bublinu v rohu
    if (this.settings.enableWebcamPip && navigator.mediaDevices.getUserMedia) {
      try {
        this.webcamStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 360 }, height: { ideal: 360 }, facingMode: 'user' },
          audio: false,
        });
        const camVideo = document.createElement('video');
        camVideo.srcObject = this.webcamStream;
        camVideo.muted = true;
        camVideo.playsInline = true;
        await camVideo.play();
        this.webcamVideo = camVideo;
      } catch {
        // Pokračujeme bez webkamery
      }
    }

    const screenVideo = document.createElement('video');
    screenVideo.srcObject = this.displayStream;
    screenVideo.muted = true;
    screenVideo.playsInline = true;
    await new Promise<void>((resolve, reject) => {
      screenVideo.onloadedmetadata = () => resolve();
      screenVideo.onerror = () => reject(new Error('Nepodařilo se spustit náhled obrazovky.'));
    });
    await screenVideo.play();
    this.screenVideo = screenVideo;

    const width = Math.max(2, (screenVideo.videoWidth || 1280) & ~1);
    const height = Math.max(2, (screenVideo.videoHeight || 720) & ~1);
    this.state.width = width;
    this.state.height = height;

    // Ukončení, pokud uživatel klikne na nativní tlačítko "Přestat sdílet" v prohlížeči
    const videoTrack = this.displayStream.getVideoTracks()[0];
    videoTrack?.addEventListener('ended', () => {
      if (this.state.phase === 'recording' || this.state.phase === 'paused') {
        this.stop();
      } else if (this.state.phase === 'countdown') {
        this.cancel();
      }
    });

    // Odpočet 3-2-1 před začátkem záznamu
    if (this.settings.countdownSeconds > 0) {
      await this.runCountdown(this.settings.countdownSeconds);
      if (this.cancelled) return;
    }

    await this.beginActualRecording(width, height);
  }

  private runCountdown(seconds: number): Promise<void> {
    return new Promise((resolve) => {
      let remaining = seconds;
      this.emitState({ phase: 'countdown', countdownRemaining: remaining });

      this.countdownTimerId = window.setInterval(() => {
        if (this.cancelled) {
          if (this.countdownTimerId !== null) clearInterval(this.countdownTimerId);
          this.countdownTimerId = null;
          resolve();
          return;
        }
        remaining -= 1;
        if (remaining <= 0) {
          if (this.countdownTimerId !== null) clearInterval(this.countdownTimerId);
          this.countdownTimerId = null;
          this.emitState({ countdownRemaining: 0 });
          resolve();
        } else {
          this.emitState({ countdownRemaining: remaining });
        }
      }, 1000);
    });
  }

  private async beginActualRecording(width: number, height: number): Promise<void> {
    // Směšování zvuku přes AudioContext (umožňuje živé zapínání/vypínání mikrofonu i systémového zvuku)
    const sysAudioTracks = this.displayStream?.getAudioTracks() ?? [];
    const micAudioTracks = this.micStream?.getAudioTracks() ?? [];
    const rawVideoTrack = this.displayStream?.getVideoTracks()[0] ?? null;
    const outputTracks: MediaStreamTrack[] = [];

    const needsCanvasComposite =
      Boolean(this.webcamVideo) ||
      this.settings.highlightClicks ||
      this.settings.showKeystrokes ||
      this.settings.enableLiveAnnotations;

    let compositeCtx: CanvasRenderingContext2D | null = null;
    if (!needsCanvasComposite && rawVideoTrack) {
      // Přímý hardwarový průchod stopy obrazovky bez 2D canvas kopie a bez JS časovače
      outputTracks.push(rawVideoTrack);
    } else {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Nelze inicializovat kompoziční plátno pro nahrávání.');
      }
      this.compositeCanvas = canvas;
      compositeCtx = ctx;

      const canvasStream = canvas.captureStream(this.settings.fps);
      outputTracks.push(...canvasStream.getVideoTracks());
    }

    if (sysAudioTracks.length > 0 || micAudioTracks.length > 0) {
      const audioCtx = new AudioContext();
      this.audioCtx = audioCtx;
      const dest = audioCtx.createMediaStreamDestination();

      if (sysAudioTracks.length > 0) {
        const sysSource = audioCtx.createMediaStreamSource(new MediaStream(sysAudioTracks));
        const sysGain = audioCtx.createGain();
        sysGain.gain.value = this.state.systemAudioEnabled ? 1 : 0;
        sysSource.connect(sysGain);
        sysGain.connect(dest);
        this.sysGainNode = sysGain;
        this.state.hasSystemAudioTrack = true;
      }

      if (micAudioTracks.length > 0) {
        const micSource = audioCtx.createMediaStreamSource(new MediaStream(micAudioTracks));
        const micGain = audioCtx.createGain();
        micGain.gain.value = this.state.micEnabled ? 1 : 0;
        micSource.connect(micGain);
        micGain.connect(dest);
        this.micGainNode = micGain;
        this.state.hasMicTrack = true;
      }

      const mixedAudioTrack = dest.stream.getAudioTracks()[0];
      if (mixedAudioTrack) {
        outputTracks.push(mixedAudioTrack);
      }
    }

    const mimeType = pickSupportedMimeType('mp4');
    this.mimeType = mimeType;
    const preset =
      VIDEO_FPS_PRESETS.find((p) => p.fps === this.settings.fps) ?? VIDEO_FPS_PRESETS[2];

    const recorder = new MediaRecorder(new MediaStream(outputTracks), {
      mimeType,
      videoBitsPerSecond: preset.bitrateBps,
    });
    this.mediaRecorder = recorder;
    this.chunks = [];

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
        const totalSize = this.chunks.reduce((sum, b) => sum + b.size, 0);
        this.state.estimatedBytes = totalSize;
      }
    };

    recorder.onerror = () => {
      this.onError('Nahrávání bylo přerušeno chybou kodeku.');
      this.cleanup();
    };

    recorder.onstop = () => {
      void this.handleRecorderStop();
    };

    this.attachInputEffectListeners();

    if (compositeCtx) {
      const ctx = compositeCtx;
      const frameIntervalMs = Math.max(15, Math.round(1000 / this.settings.fps));
      const drawCompositeFrame = () => {
        if (!this.screenVideo || !this.compositeCanvas || this.state.phase === 'paused') return;
        ctx.drawImage(this.screenVideo, 0, 0, width, height);
        this.drawOverlaysOntoCanvas(ctx, width, height);
      };

      drawCompositeFrame();
      // Web Worker časovač zabraňuje Chrome/Edge v přepnutí nahrávání na 1 FPS na pozadí
      this.stopDrawTimer = createUnthrottledInterval(drawCompositeFrame, frameIntervalMs);
    }

    this.recordingStartTs = performance.now();
    this.accumulatedPausedMs = 0;
    recorder.start(400);

    this.emitState({ phase: 'recording', elapsedMs: 0 });

    this.statusTimerId = window.setInterval(() => {
      if (this.state.phase === 'recording') {
        const elapsedMs = Math.max(
          0,
          Math.round(performance.now() - this.recordingStartTs - this.accumulatedPausedMs)
        );
        this.emitState({ elapsedMs });
      }
    }, 250);
  }

  private attachInputEffectListeners() {
    if (this.settings.highlightClicks) {
      this.windowClickListener = (e: MouseEvent) => {
        const vw = Math.max(1, window.innerWidth);
        const vh = Math.max(1, window.innerHeight);
        this.pushClickRipple(
          e.clientX / vw,
          e.clientY / vh,
          e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left'
        );
      };
      window.addEventListener('mousedown', this.windowClickListener, true);
    }

    if (this.settings.showKeystrokes) {
      this.windowKeyListener = (e: KeyboardEvent) => {
        const parts: string[] = [];
        if (e.ctrlKey) parts.push('Ctrl');
        if (e.altKey) parts.push('Alt');
        if (e.shiftKey) parts.push('Shift');
        if (e.metaKey) parts.push('Win');
        const rawKey = e.key;
        if (!['Control', 'Alt', 'Shift', 'Meta'].includes(rawKey)) {
          const pretty =
            rawKey === ' '
              ? 'Mezerník'
              : rawKey === 'Escape'
              ? 'Esc'
              : rawKey.length === 1
              ? rawKey.toUpperCase()
              : rawKey;
          parts.push(pretty);
        }
        if (parts.length > 0) {
          this.pushKeystroke(parts.join(' + '));
        }
      };
      window.addEventListener('keydown', this.windowKeyListener, true);
    }
  }

  public pushClickRipple(normX: number, normY: number, button: 'left' | 'right' | 'middle' = 'left') {
    this.clicks.push({ x: normX, y: normY, button, createdAt: performance.now() });
  }

  public pushKeystroke(label: string) {
    this.keyBadge = { label, createdAt: performance.now() };
  }

  public beginLiveStroke(
    kind: 'pen' | 'arrow' | 'rect',
    color: string,
    normX: number,
    normY: number
  ): number {
    const id = this.nextStrokeId++;
    this.strokes.push({
      id,
      kind,
      color,
      points: [{ x: normX, y: normY }],
      createdAt: performance.now(),
      finishedAt: null,
    });
    return id;
  }

  public extendLiveStroke(id: number, normX: number, normY: number) {
    const stroke = this.strokes.find((s) => s.id === id);
    if (!stroke) return;
    if (stroke.kind === 'pen') {
      stroke.points.push({ x: normX, y: normY });
    } else if (stroke.points.length === 1) {
      stroke.points.push({ x: normX, y: normY });
    } else {
      stroke.points[1] = { x: normX, y: normY };
    }
  }

  public finishLiveStroke(id: number) {
    const stroke = this.strokes.find((s) => s.id === id);
    if (stroke) {
      stroke.finishedAt = performance.now();
    }
  }

  private drawOverlaysOntoCanvas(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const now = performance.now();

    // 1. Dočasné živé kreslení (s plynulým vyblednutím po 2.6 s)
    const strokeFadeStart = 2000;
    const strokeFadeDuration = 900;
    this.strokes = this.strokes.filter(
      (s) => s.finishedAt === null || now - s.finishedAt < strokeFadeStart + strokeFadeDuration
    );
    for (const s of this.strokes) {
      if (s.points.length < 2) continue;
      let alpha = 1;
      if (s.finishedAt !== null) {
        const age = now - s.finishedAt;
        if (age > strokeFadeStart) {
          alpha = Math.max(0, 1 - (age - strokeFadeStart) / strokeFadeDuration);
        }
      }
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = s.color;
      ctx.fillStyle = s.color;
      ctx.lineWidth = Math.max(4, Math.round(Math.min(w, h) * 0.005));
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (s.kind === 'pen') {
        ctx.beginPath();
        ctx.moveTo(s.points[0].x * w, s.points[0].y * h);
        for (let i = 1; i < s.points.length; i++) {
          ctx.lineTo(s.points[i].x * w, s.points[i].y * h);
        }
        ctx.stroke();
      } else if (s.kind === 'rect') {
        const p0 = s.points[0];
        const p1 = s.points[s.points.length - 1];
        const rx = Math.min(p0.x, p1.x) * w;
        const ry = Math.min(p0.y, p1.y) * h;
        const rw = Math.abs(p1.x - p0.x) * w;
        const rh = Math.abs(p1.y - p0.y) * h;
        ctx.strokeRect(rx, ry, rw, rh);
      } else if (s.kind === 'arrow') {
        const p0 = s.points[0];
        const p1 = s.points[s.points.length - 1];
        const x1 = p0.x * w;
        const y1 = p0.y * h;
        const x2 = p1.x * w;
        const y2 = p1.y * h;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const headLen = Math.max(14, ctx.lineWidth * 3.5);
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
        ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // 2. Zvýraznění kliknutí myší (pulzující kruh)
    this.clicks = this.clicks.filter((c) => now - c.createdAt < 650);
    for (const c of this.clicks) {
      const progress = Math.min(1, (now - c.createdAt) / 650);
      const radius = 10 + progress * 28;
      const alpha = 1 - progress;
      const color = c.button === 'right' ? '#f59e0b' : '#3b82f6';
      ctx.save();
      ctx.globalAlpha = alpha * 0.9;
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(c.x * w, c.y * h, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = alpha * 0.25;
      ctx.fillStyle = color;
      ctx.fill();
      ctx.restore();
    }

    // 3. Zobrazení stisknutých kláves
    if (this.keyBadge && now - this.keyBadge.createdAt < 1700) {
      const age = now - this.keyBadge.createdAt;
      const alpha = age > 1200 ? Math.max(0, 1 - (age - 1200) / 500) : 1;
      const fontSize = Math.max(16, Math.round(h * 0.025));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `600 ${fontSize}px "JetBrains Mono", monospace`;
      const textW = ctx.measureText(this.keyBadge.label).width;
      const padX = 18;
      const boxW = textW + padX * 2;
      const boxH = fontSize + 18;
      const bx = (w - boxW) / 2;
      const by = h - boxH - 28;

      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 10);
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.keyBadge.label, w / 2, by + boxH / 2 + 1);
      ctx.restore();
    }

    // 4. Webkamera v rohu (kulatá bublina PiP)
    if (this.webcamVideo && this.webcamVideo.readyState >= 2) {
      const size = Math.round(Math.min(w, h) * 0.2);
      const margin = Math.round(Math.min(w, h) * 0.03);
      const corner = this.settings.webcamCorner;
      const cx = corner.endsWith('right') ? w - margin - size / 2 : margin + size / 2;
      const cy = corner.startsWith('bottom') ? h - margin - size / 2 : margin + size / 2;

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();

      const camW = this.webcamVideo.videoWidth || 320;
      const camH = this.webcamVideo.videoHeight || 240;
      const minSide = Math.min(camW, camH);
      const sx = (camW - minSide) / 2;
      const sy = (camH - minSide) / 2;

      // Zrcadlové otočení webkamery pro přirozený vzhled mluvčího
      ctx.translate(cx, cy);
      ctx.scale(-1, 1);
      ctx.drawImage(this.webcamVideo, sx, sy, minSide, minSide, -size / 2, -size / 2, size, size);
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3.5;
      ctx.stroke();
      ctx.restore();
    }
  }

  public togglePause() {
    if (!this.mediaRecorder) return;
    if (this.state.phase === 'recording' && this.mediaRecorder.state === 'recording') {
      this.mediaRecorder.pause();
      this.pauseStartedTs = performance.now();
      this.emitState({ phase: 'paused' });
    } else if (this.state.phase === 'paused' && this.mediaRecorder.state === 'paused') {
      this.accumulatedPausedMs += performance.now() - this.pauseStartedTs;
      this.mediaRecorder.resume();
      this.emitState({ phase: 'recording' });
    }
  }

  public toggleMic() {
    this.state.micEnabled = !this.state.micEnabled;
    if (this.micGainNode) {
      this.micGainNode.gain.value = this.state.micEnabled ? 1 : 0;
    }
    this.emitState({ micEnabled: this.state.micEnabled });
  }

  public toggleSystemAudio() {
    this.state.systemAudioEnabled = !this.state.systemAudioEnabled;
    if (this.sysGainNode) {
      this.sysGainNode.gain.value = this.state.systemAudioEnabled ? 1 : 0;
    }
    this.emitState({ systemAudioEnabled: this.state.systemAudioEnabled });
  }

  public stop() {
    if (this.finishing) return;
    this.finishing = true;
    if (this.state.phase === 'paused') {
      this.accumulatedPausedMs += performance.now() - this.pauseStartedTs;
    }
    const finalElapsed = Math.max(
      100,
      Math.round(performance.now() - this.recordingStartTs - this.accumulatedPausedMs)
    );
    this.emitState({ phase: 'finalizing', elapsedMs: finalElapsed });

    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.stop();
    } else {
      this.cleanup();
    }
  }

  public cancel() {
    this.cancelled = true;
    this.finishing = true;
    if (this.countdownTimerId !== null) {
      clearInterval(this.countdownTimerId);
      this.countdownTimerId = null;
    }
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {
        // Ignore stop errors on cancel
      }
    }
    this.cleanup();
    this.emitState({ phase: 'idle', countdownRemaining: 0 });
  }

  private async handleRecorderStop() {
    const wasCancelled = this.cancelled;
    const elapsedSec = Math.max(0.2, this.state.elapsedMs / 1000);
    const width = this.state.width;
    const height = this.state.height;
    const hasAudio = this.state.hasMicTrack || this.state.hasSystemAudioTrack;
    const blob = new Blob(this.chunks, { type: this.mimeType });
    this.cleanup();

    if (wasCancelled) {
      return;
    }

    const videoUrl = URL.createObjectURL(blob);
    const timeLabel = new Date().toLocaleTimeString('cs-CZ', {
      hour: '2-digit',
      minute: '2-digit',
    });

    const session: RecordedVideoSession = {
      id: `video-${Date.now()}`,
      title: `Záznam obrazovky · ${timeLabel}`,
      createdAt: timeLabel,
      source: 'web',
      videoUrl,
      blob,
      mimeType: this.mimeType,
      durationSec: elapsedSec,
      width,
      height,
      fps: this.settings.fps,
      sizeBytes: blob.size,
      hasAudio,
    };

    this.emitState({ phase: 'idle' });
    this.onCompleted(session);
  }

  private cleanup() {
    if (this.stopDrawTimer) {
      this.stopDrawTimer();
      this.stopDrawTimer = null;
    }
    if (this.statusTimerId !== null) {
      clearInterval(this.statusTimerId);
      this.statusTimerId = null;
    }
    if (this.countdownTimerId !== null) {
      clearInterval(this.countdownTimerId);
      this.countdownTimerId = null;
    }
    if (this.windowClickListener) {
      window.removeEventListener('mousedown', this.windowClickListener, true);
      this.windowClickListener = null;
    }
    if (this.windowKeyListener) {
      window.removeEventListener('keydown', this.windowKeyListener, true);
      this.windowKeyListener = null;
    }
    this.displayStream?.getTracks().forEach((t) => t.stop());
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.webcamStream?.getTracks().forEach((t) => t.stop());
    this.displayStream = null;
    this.micStream = null;
    this.webcamStream = null;
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.compositeCanvas) {
      this.compositeCanvas.width = 0;
      this.compositeCanvas.height = 0;
      this.compositeCanvas = null;
    }
    this.screenVideo = null;
    this.webcamVideo = null;
    this.mediaRecorder = null;
  }

  private emitState(patch: Partial<WebRecorderLiveState>) {
    this.state = { ...this.state, ...patch };
    this.onStateChange(this.state);
  }
}

// ================================
// Desktop (Tauri Rust) Video IPC
// ================================

export async function checkDesktopFfmpeg(): Promise<DesktopFfmpegCheck> {
  if (!isTauriDesktop()) {
    return {
      available: false,
      audioDevices: [],
      hasSystemLoopback: false,
    };
  }
  return invokeTauriVideo<DesktopFfmpegCheck>('check_desktop_ffmpeg');
}

export async function startDesktopVideoCaptureSession(
  settings: VideoRecordingSettings
): Promise<void> {
  await invokeTauriVideo<void>('start_video_capture_session', { settings });
}

export async function updateDesktopVideoSettings(
  settings: VideoRecordingSettings
): Promise<void> {
  await invokeTauriVideo<void>('set_overlay_video_settings', { settings });
}

export async function setDesktopOverlayVideoMode(enabled: boolean): Promise<void> {
  await invokeTauriVideo<void>('set_overlay_video_mode', { enabled });
}

export async function commitDesktopVideoRegion(
  monitorId: number,
  region: DesktopRegionRatio,
  settings: VideoRecordingSettings
): Promise<void> {
  await invokeTauriVideo<void>('start_desktop_video_region', {
    monitorId,
    region,
    settings,
  });
}

export async function commitDesktopVideoMonitor(
  monitorId: number,
  settings: VideoRecordingSettings
): Promise<void> {
  await invokeTauriVideo<void>('start_desktop_video_monitor', {
    monitorId,
    settings,
  });
}

export async function commitDesktopVideoWindow(
  windowId: number,
  settings: VideoRecordingSettings
): Promise<void> {
  await invokeTauriVideo<void>('start_desktop_video_window', {
    windowId,
    settings,
  });
}

export async function getDesktopVideoStatus(): Promise<DesktopVideoStatus> {
  return invokeTauriVideo<DesktopVideoStatus>('get_desktop_video_status');
}

export async function controlDesktopVideo(
  action: 'pause' | 'resume' | 'stop' | 'cancel' | 'toggle-mic' | 'toggle-system-audio' | 'toggle-live-draw'
): Promise<void> {
  await invokeTauriVideo<void>('control_desktop_video', { action });
}

export async function exportDesktopVideo(
  request: DesktopVideoExportRequest
): Promise<DesktopVideoExportResult> {
  return invokeTauriVideo<DesktopVideoExportResult>('export_desktop_video', { request });
}

export async function discardDesktopVideo(filePath: string): Promise<void> {
  if (!isTauriDesktop()) return;
  await invokeTauriVideo<void>('discard_desktop_video', { filePath });
}

export async function takePendingDesktopVideo(): Promise<DesktopVideoReadyPayload | null> {
  if (!isTauriDesktop()) return null;
  return invokeTauriVideo<DesktopVideoReadyPayload | null>('take_pending_desktop_video');
}

export function listenForDesktopVideoReady(
  onReady: (payload: DesktopVideoReadyPayload) => void
): () => void {
  return listenDesktopEvent<DesktopVideoReadyPayload>('snipmark://video-ready', (payload) => {
    if (payload?.streamUrl) {
      onReady(payload);
    }
  });
}

export function listenForDesktopVideoError(
  onError: (message: string) => void
): () => void {
  return listenDesktopEvent<string>('snipmark://video-error', (payload) => {
    if (typeof payload === 'string' && payload.trim()) {
      onError(payload);
    }
  });
}

export function listenForDesktopVideoStatus(
  onStatus: (status: DesktopVideoStatus) => void
): () => void {
  return listenDesktopEvent<DesktopVideoStatus>('snipmark://video-status', (payload) => {
    if (payload) {
      onStatus(payload);
    }
  });
}

export function listenForDesktopVideoInputFx(
  onFx: (ev: DesktopVideoInputFxEvent) => void
): () => void {
  return listenDesktopEvent<DesktopVideoInputFxEvent>('snipmark://video-input-fx', (payload) => {
    if (payload) {
      onFx(payload);
    }
  });
}

export function listenForDesktopVideoExportProgress(
  onProgress: (payload: { percent: number; stage: string }) => void
): () => void {
  return listenDesktopEvent<{ percent: number; stage: string }>(
    'snipmark://video-export-progress',
    (payload) => {
      if (payload) {
        onProgress(payload);
      }
    }
  );
}
