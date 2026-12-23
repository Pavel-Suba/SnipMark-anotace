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

interface TauriCapturePayload {
  dataUrl: string;
  width: number;
  height: number;
  monitorName?: string;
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

/**
 * Vrací true, pokud aplikace běží v desktopovém Tauri (.exe) kontejneru.
 */
export function isTauriDesktop(): boolean {
  return getTauriApi() !== null;
}

/**
 * Přihlásí se k odběru snímků spuštěných globální zkratkou (Ctrl+Shift+S) nebo z tray ikony v Tauri.
 */
export function listenForDesktopCaptures(
  onCapture: (shot: { dataUrl: string; width: number; height: number; monitorName?: string }) => void
): () => void {
  const api = getTauriApi();
  if (!api?.event?.listen) {
    return () => {};
  }

  let unlistenFn: (() => void) | null = null;
  let cancelled = false;

  api.event
    .listen<TauriCapturePayload>('snipmark://capture-ready', (event) => {
      if (event?.payload?.dataUrl) {
        onCapture(event.payload);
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
 * Zachytí obrazovku / okno / záložku.
 * - V desktopové verzi (Tauri .exe) skryje okno SnipMark a nativně sejme celou obrazovku mimo aplikaci bez dialogu prohlížeče.
 * - V prohlížeči použije getDisplayMedia ve vyšším rozlišení.
 */
export async function captureSystemScreen(
  options?: CaptureCountdownOptions
): Promise<{
  dataUrl: string;
  width: number;
  height: number;
}> {
  const tauriApi = getTauriApi();
  if (tauriApi?.core?.invoke) {
    const delaySeconds = Math.max(0, Math.round(options?.delaySeconds ?? 0));
    if (delaySeconds > 0) {
      await waitWithCountdown(delaySeconds, options?.onCountdownTick, options?.signal);
    }
    if (options?.signal?.aborted) {
      throw createCaptureAbortError();
    }
    const shot = await tauriApi.core.invoke<TauriCapturePayload>('capture_primary_screen', {
      hideWindow: true,
      delayMs: 0,
    });
    return {
      dataUrl: shot.dataUrl,
      width: shot.width,
      height: shot.height,
    };
  }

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

