import { isTauriDesktop } from './captureService';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'unconfigured'
  | 'error';

export interface UpdateCheckResult {
  status: 'up-to-date' | 'available' | 'unconfigured';
  currentVersion: string;
  version?: string | null;
  date?: string | null;
  notes?: string | null;
  message?: string | null;
}

export interface UpdateProgressPayload {
  phase: 'downloading' | 'installing';
  downloaded: number;
  total?: number | null;
  percent?: number | null;
}

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  availableVersion: string | null;
  releaseDate: string | null;
  releaseNotes: string | null;
  message: string | null;
  error: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  progressPercent: number | null;
  isDesktop: boolean;
}

interface TauriCoreApi {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

interface TauriEventApi {
  listen: <T = unknown>(
    event: string,
    handler: (evt: { payload: T }) => void
  ) => Promise<() => void>;
}

function getTauriCore(): TauriCoreApi | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    __TAURI__?: { core?: TauriCoreApi };
    __TAURI_INTERNALS__?: { invoke?: TauriCoreApi['invoke'] };
  };
  if (w.__TAURI__?.core?.invoke) return w.__TAURI__.core;
  if (w.__TAURI_INTERNALS__?.invoke) {
    return { invoke: w.__TAURI_INTERNALS__.invoke };
  }
  return null;
}

function getTauriEvent(): TauriEventApi | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    __TAURI__?: { event?: TauriEventApi };
  };
  return w.__TAURI__?.event ?? null;
}

const FALLBACK_APP_VERSION = '1.3.8';

export function createInitialUpdateState(): UpdateState {
  return {
    status: 'idle',
    currentVersion: FALLBACK_APP_VERSION,
    availableVersion: null,
    releaseDate: null,
    releaseNotes: null,
    message: null,
    error: null,
    downloadedBytes: 0,
    totalBytes: null,
    progressPercent: null,
    isDesktop: isTauriDesktop(),
  };
}

export async function fetchAppVersion(): Promise<string> {
  const core = getTauriCore();
  if (!core) return FALLBACK_APP_VERSION;
  try {
    const version = await core.invoke<string>('get_app_version');
    return typeof version === 'string' && version.trim() ? version.trim() : FALLBACK_APP_VERSION;
  } catch {
    return FALLBACK_APP_VERSION;
  }
}

export async function checkForAppUpdate(): Promise<UpdateCheckResult> {
  const core = getTauriCore();
  if (!core) {
    return {
      status: 'unconfigured',
      currentVersion: FALLBACK_APP_VERSION,
      message: 'Kontrola aktualizací je dostupná v nainstalované desktopové aplikaci SnipMark pro Windows.',
    };
  }
  return core.invoke<UpdateCheckResult>('check_for_update');
}

export async function downloadAndInstallAppUpdate(): Promise<void> {
  const core = getTauriCore();
  if (!core) {
    throw new Error('Automatická instalace je dostupná pouze v desktopové aplikaci pro Windows.');
  }
  await core.invoke<void>('download_and_install_update');
}

export function listenForUpdateProgress(
  onProgress: (payload: UpdateProgressPayload) => void
): () => void {
  const eventApi = getTauriEvent();
  if (!eventApi?.listen) return () => {};
  let unlistenFn: (() => void) | null = null;
  let disposed = false;

  eventApi
    .listen<UpdateProgressPayload>('snipmark://update-progress', (evt) => {
      if (evt?.payload) {
        onProgress(evt.payload);
      }
    })
    .then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlistenFn = fn;
      }
    })
    .catch(() => {
      // Události průběhu nejsou dostupné mimo desktopové prostředí
    });

  return () => {
    disposed = true;
    unlistenFn?.();
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatReleaseDate(rawDate: string | null): string | null {
  if (!rawDate) return null;
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString('cs-CZ', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}
