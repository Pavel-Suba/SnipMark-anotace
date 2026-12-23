import { domToPng } from 'modern-screenshot';
import { AnnotationShape } from '../types';

/**
 * Zachytí DOM prvek (nebo celou stránku) pomocí modern-screenshot s podporou HiDPI.
 * Ignoruje prvky označené atributem data-annotation-ignore="true".
 */
export async function captureDomElement(
  element: HTMLElement
): Promise<{ dataUrl: string; width: number; height: number }> {
  const rect = element.getBoundingClientRect();
  const scale = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);

  const dataUrl = await domToPng(element, {
    scale,
    backgroundColor: '#ffffff',
    filter: (node) => {
      if (node instanceof HTMLElement && node.getAttribute('data-annotation-ignore') === 'true') {
        return false;
      }
      return true;
    },
  });

  const dims = await getImageDimensions(dataUrl);
  return {
    dataUrl,
    width: dims.width || Math.round(rect.width * scale),
    height: dims.height || Math.round(rect.height * scale),
  };
}

export interface CaptureCountdownOptions {
  delaySeconds?: number;
  onCountdownTick?: (remainingSeconds: number | null) => void;
  signal?: AbortSignal;
}

export function createCaptureAbortError(): Error {
  const err = new Error('Odpočet zachycení byl zrušen.');
  err.name = 'CaptureCancelledError';
  return err;
}

/**
 * Odpočítá zvolený počet sekund před zachycením s podporou okamžitého zrušení přes AbortSignal.
 */
export function waitWithCountdown(
  delaySeconds: number,
  onCountdownTick?: (remainingSeconds: number | null) => void,
  signal?: AbortSignal
): Promise<void> {
  const totalSeconds = Math.max(0, Math.round(delaySeconds));
  if (totalSeconds <= 0) {
    onCountdownTick?.(null);
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      onCountdownTick?.(null);
      reject(createCaptureAbortError());
      return;
    }

    let remaining = totalSeconds;
    onCountdownTick?.(remaining);

    const cleanup = () => {
      window.clearInterval(intervalId);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      cleanup();
      onCountdownTick?.(null);
      reject(createCaptureAbortError());
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    const intervalId = window.setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        cleanup();
        onCountdownTick?.(null);
        resolve();
      } else {
        onCountdownTick?.(remaining);
      }
    }, 1000);
  });
}

export type DesktopCaptureMode = 'region' | 'monitor' | 'window';

export interface DesktopMonitorInfo {
  id: number;
  index: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isPrimary: boolean;
}

export interface DesktopWindowInfo {
  id: number;
  title: string;
  appName: string;
  x: number;
  y: number;
  width: number;
  height: number;
  monitorId: number | null;
}

export interface DesktopOverlayInitData {
  monitor: DesktopMonitorInfo;
  backdropDataUrl: string;
  monitors: DesktopMonitorInfo[];
  windows: DesktopWindowInfo[];
  initialMode: string;
  scrollWindowEnabled: boolean;
  videoModeEnabled?: boolean;
  videoSettings?: import('../types').VideoRecordingSettings;
}

export interface DesktopQuickActionSummary {
  previewDataUrl: string;
  width: number;
  height: number;
  title: string;
  notice?: string | null;
}

export interface DesktopScrollCaptureStatus {
  phase: 'running' | 'paused_mouse' | 'paused_limit' | 'finishing' | 'error';
  windowTitle: string;
  appName: string;
  capturedWidth: number;
  capturedHeight: number;
  currentLimitPx: number;
  hardMaxPx: number;
  canContinue: boolean;
  steps: number;
  message?: string | null;
}

export interface DesktopRegionRatio {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface TauriCapturePayload {
  dataUrl: string;
  width: number;
  height: number;
  monitorName?: string;
  title?: string;
}

interface TauriGlobalApi {
  core?: {
    invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  event?: {
    listen?: <T>(
      event: string,
      handler: (event: { payload: T }) => void
    ) => Promise<() => void>;
  };
}

function getTauriApi(): TauriGlobalApi | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { __TAURI__?: TauriGlobalApi }).__TAURI__;
  return api?.core?.invoke ? api : null;
}

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const api = getTauriApi();
  if (!api?.core?.invoke) {
    throw new Error('Desktopové Tauri rozhraní není dostupné.');
  }
  return api.core.invoke<T>(cmd, args);
}

/**
 * Vrací true, pokud aplikace běží v desktopovém Tauri (.exe) kontejneru.
 */
export function isTauriDesktop(): boolean {
  return getTauriApi() !== null;
}

export function listenDesktopEvent<T>(eventName: string, onPayload: (payload: T) => void): () => void {
  const api = getTauriApi();
  if (!api?.event?.listen) {
    return () => {};
  }

  let unlistenFn: (() => void) | null = null;
  let cancelled = false;

  api.event
    .listen<T>(eventName, (event) => {
      if (event && event.payload !== undefined) {
        onPayload(event.payload);
      }
    })
    .then((unlisten) => {
      if (cancelled) {
        unlisten();
      } else {
        unlistenFn = unlisten;
      }
    })
    .catch(() => {
      // Pokud Tauri event listener není dostupný, tiše ignorujeme
    });

  return () => {
    cancelled = true;
    unlistenFn?.();
  };
}

/**
 * Přihlásí se k odběru finálních snímků poslaných do editoru po kliknutí na "Editovat" v akčním okně.
 */
export function listenForDesktopCaptures(
  onCapture: (shot: {
    dataUrl: string;
    width: number;
    height: number;
    monitorName?: string;
    title?: string;
  }) => void
): () => void {
  return listenDesktopEvent<TauriCapturePayload>('snipmark://capture-ready', (payload) => {
    if (payload?.dataUrl) {
      onCapture(payload);
    }
  });
}

export async function startDesktopCaptureSession(delayMs = 0): Promise<void> {
  await invokeTauri<void>('start_capture_session', { delayMs });
}

export async function getOverlayInitData(monitorId: number): Promise<DesktopOverlayInitData> {
  return invokeTauri<DesktopOverlayInitData>('get_overlay_init_data', { monitorId });
}

export async function setDesktopOverlayMode(mode: DesktopCaptureMode): Promise<void> {
  await invokeTauri<void>('set_overlay_mode', { mode });
}

export async function setDesktopOverlayScrollMode(enabled: boolean): Promise<void> {
  await invokeTauri<void>('set_overlay_scroll_mode', { enabled });
}

export async function focusDesktopOverlayMonitor(monitorId: number): Promise<void> {
  await invokeTauri<void>('focus_overlay_monitor', { monitorId });
}

export async function cancelDesktopCaptureSession(): Promise<void> {
  await invokeTauri<void>('cancel_capture_session');
}

export async function commitDesktopRegionCapture(
  monitorId: number,
  region: DesktopRegionRatio
): Promise<void> {
  await invokeTauri<void>('commit_region_capture', { monitorId, region });
}

export async function commitDesktopMonitorCapture(monitorId: number): Promise<void> {
  await invokeTauri<void>('commit_monitor_capture', { monitorId });
}

export async function commitDesktopWindowCapture(windowId: number): Promise<void> {
  await invokeTauri<void>('commit_window_capture', { windowId });
}

export async function startDesktopScrollingWindowCapture(windowId: number): Promise<void> {
  await invokeTauri<void>('start_scrolling_window_capture', { windowId });
}

export async function getDesktopScrollCaptureStatus(): Promise<DesktopScrollCaptureStatus> {
  return invokeTauri<DesktopScrollCaptureStatus>('get_scroll_capture_status');
}

export async function controlDesktopScrollCapture(
  action: 'continue' | 'finish' | 'cancel'
): Promise<void> {
  await invokeTauri<void>('control_scroll_capture', { action });
}

export async function getPendingCaptureSummary(): Promise<DesktopQuickActionSummary> {
  return invokeTauri<DesktopQuickActionSummary>('get_pending_capture_summary');
}

export async function completeDesktopCaptureAction(
  action: 'copy' | 'edit' | 'save' | 'dismiss'
): Promise<void> {
  await invokeTauri<void>('complete_capture_action', { action });
}

/**
 * Zachytí obrazovku / okno / záložku přes prohlížečové API getDisplayMedia ve vyšším rozlišení.
 * (Desktopová Tauri verze používá startDesktopCaptureSession s interaktivním overlayem přes všechny monitory.)
 */
export async function captureSystemScreen(
  options?: CaptureCountdownOptions
): Promise<{
  dataUrl: string;
  width: number;
  height: number;
}> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    throw new Error('Tento prohlížeč nepodporuje nativní snímání obrazovky.');
  }

  const scale = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);
  const rawW = Math.round((window.screen.width || 1920) * scale);
  const rawH = Math.round((window.screen.height || 1080) * scale);
  const maxDim = 3840;
  const clampRatio = Math.min(1, maxDim / Math.max(rawW, rawH));
  const idealWidth = Math.round(rawW * clampRatio);
  const idealHeight = Math.round(rawH * clampRatio);

  const displayOptions = {
    video: {
      cursor: 'never',
      width: { ideal: idealWidth },
      height: { ideal: idealHeight },
      frameRate: { ideal: 30 },
    } as MediaTrackConstraints,
    audio: false,
    selfBrowserSurface: 'include',
  } as DisplayMediaStreamOptions;

  const stream = await navigator.mediaDevices.getDisplayMedia(displayOptions);
  const internalAbort = new AbortController();
  const externalSignal = options?.signal;

  const forwardAbort = () => internalAbort.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      internalAbort.abort();
    } else {
      externalSignal.addEventListener('abort', forwardAbort, { once: true });
    }
  }

  const videoTrack = stream.getVideoTracks()[0];
  const handleTrackEnded = () => internalAbort.abort();
  videoTrack?.addEventListener('ended', handleTrackEnded, { once: true });

  try {
    if (videoTrack && 'contentHint' in videoTrack) {
      try {
        videoTrack.contentHint = 'text';
      } catch {
        // Některé prohlížeče contentHint nepodporují
      }
    }

    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;

    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error('Nepodařilo se načíst video stream obrazovky.'));
    });

    await video.play();

    const delaySeconds = Math.max(0, Math.round(options?.delaySeconds ?? 0));
    if (delaySeconds > 0) {
      await waitWithCountdown(delaySeconds, options?.onCountdownTick, internalAbort.signal);
    } else {
      await new Promise((resolve) => window.setTimeout(resolve, 120));
    }

    if (internalAbort.signal.aborted) {
      throw createCaptureAbortError();
    }

    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || idealWidth;
    canvas.height = video.videoHeight || idealHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Nelze vytvořit canvas kontext.');

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/png');
    const width = canvas.width;
    const height = canvas.height;
    canvas.width = 0;
    canvas.height = 0;
    video.srcObject = null;

    return { dataUrl, width, height };
  } finally {
    externalSignal?.removeEventListener('abort', forwardAbort);
    videoTrack?.removeEventListener('ended', handleTrackEnded);
    options?.onCountdownTick?.(null);
    stream.getTracks().forEach((track) => track.stop());
  }
}

export function getImageDimensions(
  dataUrl: string
): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('Obrázek se nepodařilo načíst.'));
    img.src = dataUrl;
  });
}

export async function copyDataUrlToClipboard(
  dataUrl: string,
  isEmbedMode: boolean
): Promise<boolean> {
  if (isEmbedMode && window.parent !== window) {
    window.parent.postMessage({ type: 'COPY_IMAGE', dataUrl }, '*');
  }

  try {
    const response = await fetch(dataUrl);
    const blob = await response.blob();
    if (navigator.clipboard && window.ClipboardItem) {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return true;
    }
    return isEmbedMode;
  } catch {
    return isEmbedMode;
  }
}

export function downloadDataUrl(dataUrl: string, filename: string) {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/**
 * Sestaví přehledný textový seznam číslovaných bodů (pin) s jejich popisky.
 * Pokud na plátně žádné číslované body nejsou, vrátí null.
 */
export function buildPinNotesText(
  snipTitle: string,
  shapes: AnnotationShape[]
): string | null {
  const pins = shapes
    .filter((s) => s.type === 'pin')
    .sort((a, b) => (a.pinNumber ?? 0) - (b.pinNumber ?? 0));

  if (pins.length === 0) return null;

  const timestamp = new Date().toLocaleString('cs-CZ');
  const lines: string[] = [
    `Výstřižek: ${snipTitle}`,
    `Datum: ${timestamp}`,
    '',
    'Číslované body:',
    ...pins.map((pin) => {
      const num = pin.pinNumber ?? 1;
      const note = (pin.noteText ?? '').trim() || '(bez popisku)';
      return `${num}. ${note}`;
    }),
  ];

  return lines.join('\r\n');
}

export function downloadTextFile(content: string, filename: string) {
  const blob = new Blob([`\uFEFF${content}`], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

