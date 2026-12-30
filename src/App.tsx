import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Download, RefreshCw, Settings } from 'lucide-react';
import {
  AnnotationShape,
  AppTab,
  CaptureDelaySeconds,
  DEFAULT_VIDEO_RECORDING_SETTINGS,
  HostSaveResult,
  RecordedVideoSession,
  SavedSnip,
  VideoRecordingSettings,
} from './types';
import { createStarterPreviewDataUrl } from './services/annotationRenderer';
import {
  captureSystemScreen,
  getImageDimensions,
  isTauriDesktop,
  listenDesktopEvent,
  listenForDesktopCaptures,
  startDesktopCaptureSession,
  waitWithCountdown,
} from './services/captureService';
import {
  discardDesktopVideo,
  isValidVideoAudioMode,
  listenForDesktopVideoError,
  listenForDesktopVideoReady,
  loadSavedVideoAudioMode,
  saveVideoAudioMode,
  startDesktopVideoCaptureSession,
  takePendingDesktopVideo,
  VIDEO_AUDIO_MODE_STORAGE_KEY,
  WebRecorderLiveState,
  WebVideoRecorder,
} from './services/videoService';
import {
  UpdateState,
  checkForAppUpdate,
  createInitialUpdateState,
  downloadAndInstallAppUpdate,
  fetchAppVersion,
  listenForUpdateProgress,
} from './services/updaterService';
import AnnotationEditor from './components/AnnotationEditor';
import DemoSandbox from './components/DemoSandbox';
import EmbedConfigurator from './components/EmbedConfigurator';
import DesktopCaptureOverlay from './components/DesktopCaptureOverlay';
import DesktopCaptureActionPopup from './components/DesktopCaptureActionPopup';
import DesktopScrollCaptureHud from './components/DesktopScrollCaptureHud';
import DesktopVideoHud from './components/DesktopVideoHud';
import DesktopVideoFxOverlay from './components/DesktopVideoFxOverlay';
import VideoEditor from './components/VideoEditor';
import {
  VideoRecordingDialog,
  WebRecordingFloatingHud,
} from './components/VideoRecordingDialog';
import UpdateDialog from './components/UpdateDialog';

const STORAGE_KEY = 'snipmark_saved_snips_v1';

interface ToastState {
  id: number;
  message: string;
  tone: 'neutral' | 'success' | 'error';
}

export default function App() {
  const appMode = useMemo(() => {
    if (typeof window === 'undefined') return 'standalone';
    const params = new URLSearchParams(window.location.search);
    return params.get('mode') || 'standalone';
  }, []);

  const overlayMonitorId = useMemo(() => {
    if (typeof window === 'undefined') return 0;
    const params = new URLSearchParams(window.location.search);
    const parsed = Number(params.get('monitorId'));
    return Number.isFinite(parsed) ? parsed : 0;
  }, []);

  const isEmbedMode = appMode === 'embed';
  const isDesktopSubWindow =
    appMode === 'capture-overlay' ||
    appMode === 'capture-action' ||
    appMode === 'capture-scroll' ||
    appMode === 'capture-video-hud' ||
    appMode === 'capture-video-fx';

  const [activeTab, setActiveTab] = useState<AppTab>('editor');
  const [sourceDataUrl, setSourceDataUrl] = useState<string>('');
  const [imageWidth, setImageWidth] = useState<number>(1120);
  const [imageHeight, setImageHeight] = useState<number>(680);
  const [snipTitle, setSnipTitle] = useState<string>('Ukázkový výstřižek · FakturacePlus');
  const [shapes, setShapes] = useState<AnnotationShape[]>([]);
  const [savedSnips, setSavedSnips] = useState<SavedSnip[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [toast, setToast] = useState<ToastState | null>(null);
  const [captureDelay, setCaptureDelay] = useState<CaptureDelaySeconds>(0);
  const [captureCountdown, setCaptureCountdown] = useState<number | null>(null);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState<boolean>(false);
  const [updateState, setUpdateState] = useState<UpdateState>(() => createInitialUpdateState());
  const [updateDialogOpen, setUpdateDialogOpen] = useState<boolean>(false);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState<boolean>(false);
  const [videoSettings, setVideoSettings] = useState<VideoRecordingSettings>(() => ({
    ...DEFAULT_VIDEO_RECORDING_SETTINGS,
    fps: 30,
    audioMode: loadSavedVideoAudioMode(),
  }));
  const [videoDialogOpen, setVideoDialogOpen] = useState<boolean>(false);
  const [recordedVideo, setRecordedVideo] = useState<RecordedVideoSession | null>(null);
  const [webRecorderState, setWebRecorderState] = useState<WebRecorderLiveState>({
    phase: 'idle',
    countdownRemaining: 0,
    elapsedMs: 0,
    estimatedBytes: 0,
    micEnabled: false,
    systemAudioEnabled: false,
    hasMicTrack: false,
    hasSystemAudioTrack: false,
    fps: 15,
    width: 1280,
    height: 720,
  });
  const webRecorderRef = useRef<WebVideoRecorder | null>(null);
  const recordedVideoRef = useRef<RecordedVideoSession | null>(null);
  recordedVideoRef.current = recordedVideo;
  const lastHandledDesktopVideoUrlRef = useRef<string | null>(null);
  const captureAbortRef = useRef<AbortController | null>(null);
  const settingsMenuRef = useRef<HTMLDivElement | null>(null);
  const updateStateRef = useRef<UpdateState>(updateState);
  updateStateRef.current = updateState;

  const [hostSaveEnabled, setHostSaveEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    const saveParam = params.get('save');
    return saveParam === 'true' || saveParam === '1';
  });
  const [hostSaveLabel, setHostSaveLabel] = useState<string>(() => {
    if (typeof window === 'undefined') return 'Uložit do aplikace';
    const params = new URLSearchParams(window.location.search);
    return params.get('saveLabel') || 'Uložit do aplikace';
  });
  const [hostPageContext, setHostPageContext] = useState<{ pageUrl: string; pageTitle: string }>({
    pageUrl: '',
    pageTitle: '',
  });
  const pendingHostSavesRef = useRef<
    Map<string, { resolve: (res: HostSaveResult) => void; timer: ReturnType<typeof setTimeout> }>
  >(new Map());

  const notify = useCallback(
    (message: string, tone: 'neutral' | 'success' | 'error' = 'neutral') => {
      const id = Date.now();
      setToast({ id, message, tone });
      setTimeout(() => {
        setToast((cur) => (cur && cur.id === id ? null : cur));
      }, 3200);
    },
    []
  );

  // Inicializace výchozího snímku v samostatném režimu
  useEffect(() => {
    if (isEmbedMode || isDesktopSubWindow) return;
    const starter = createStarterPreviewDataUrl();
    setSourceDataUrl(starter.dataUrl);
    setImageWidth(starter.width);
    setImageHeight(starter.height);
    setShapes(starter.starterShapes);
  }, [isEmbedMode, isDesktopSubWindow]);

  // Naslouchání na postMessage při spuštění v embed <iframe> režimu
  useEffect(() => {
    if (!isEmbedMode) return;

    const settleSaveResult = (detail: unknown) => {
      if (!detail || typeof detail !== 'object') return;
      const d = detail as { requestId?: unknown; ok?: unknown; error?: unknown };
      const reqId = typeof d.requestId === 'string' ? d.requestId : '';
      if (!reqId) return;
      const pending = pendingHostSavesRef.current.get(reqId);
      if (!pending) return;
      pendingHostSavesRef.current.delete(reqId);
      clearTimeout(pending.timer);
      pending.resolve({
        requestId: reqId,
        ok: Boolean(d.ok),
        error: typeof d.error === 'string' && d.error ? d.error : undefined,
      });
    };

    const handleMessage = async (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'LOAD_SCREENSHOT' && typeof msg.dataUrl === 'string') {
        try {
          const dims = await getImageDimensions(msg.dataUrl);
          setSourceDataUrl(msg.dataUrl);
          setImageWidth(dims.width);
          setImageHeight(dims.height);
          setSnipTitle(typeof msg.title === 'string' ? msg.title : 'Výstřižek aplikace');
          setShapes(Array.isArray(msg.shapes) ? msg.shapes : []);
          if (typeof msg.saveEnabled === 'boolean') {
            setHostSaveEnabled(msg.saveEnabled);
          }
          if (typeof msg.saveLabel === 'string' && msg.saveLabel.trim()) {
            setHostSaveLabel(msg.saveLabel.trim());
          }
          if (typeof msg.pageUrl === 'string' || typeof msg.pageTitle === 'string') {
            setHostPageContext({
              pageUrl: typeof msg.pageUrl === 'string' ? msg.pageUrl : '',
              pageTitle: typeof msg.pageTitle === 'string' ? msg.pageTitle : '',
            });
          }
        } catch {
          notify('Nepodařilo se načíst snímek z nadřazené aplikace.', 'error');
        }
      } else if (msg.type === 'SAVE_CONFIG_UPDATED') {
        if (typeof msg.saveEnabled === 'boolean') {
          setHostSaveEnabled(msg.saveEnabled);
        }
        if (typeof msg.saveLabel === 'string' && msg.saveLabel.trim()) {
          setHostSaveLabel(msg.saveLabel.trim());
        }
      } else if (msg.type === 'SNIPMARK_SAVE_RESULT' || msg.type === 'snipmark:save-result') {
        settleSaveResult(msg);
      }
    };

    const handleCustomResult = (event: Event) => {
      settleSaveResult((event as CustomEvent).detail);
    };

    window.addEventListener('message', handleMessage);
    window.addEventListener('snipmark:save-result', handleCustomResult);
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'SNIPMARK_READY' }, '*');
    }
    return () => {
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('snipmark:save-result', handleCustomResult);
      pendingHostSavesRef.current.forEach((entry) => clearTimeout(entry.timer));
      pendingHostSavesRef.current.clear();
    };
  }, [isEmbedMode, notify]);

  // Synchronizace historie do localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(savedSnips.slice(0, 12)));
    } catch {
      // Pokud je localStorage plné, ponecháme historii v paměti
    }
  }, [savedSnips]);

  const handleReplaceImage = useCallback(
    (dataUrl: string, width: number, height: number, title?: string) => {
      setSourceDataUrl(dataUrl);
      setImageWidth(width);
      setImageHeight(height);
      if (title) setSnipTitle(title);
      setShapes([]);
    },
    []
  );

  // Zavření nabídky nastavení kliknutím mimo a zrušení odpočtu klávesou Escape
  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (settingsMenuRef.current && !settingsMenuRef.current.contains(event.target as Node)) {
        setSettingsMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (captureAbortRef.current) {
          captureAbortRef.current.abort();
        }
        setSettingsMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  useEffect(() => {
    return () => {
      captureAbortRef.current?.abort();
    };
  }, []);

  // Příjem nativních snímků obrazovky z desktopové Tauri verze po kliknutí na "Editovat"
  useEffect(() => {
    if (isEmbedMode || isDesktopSubWindow) return;
    return listenForDesktopCaptures((shot) => {
      setSourceDataUrl(shot.dataUrl);
      setImageWidth(shot.width);
      setImageHeight(shot.height);
      const timeLabel = new Date().toLocaleTimeString('cs-CZ', {
        hour: '2-digit',
        minute: '2-digit',
      });
      setSnipTitle(
        shot.title ? `${shot.title} · ${timeLabel}` : `Snímek obrazovky · ${timeLabel}`
      );
      setShapes([]);
      setActiveTab('editor');
      notify(`Obrazovka zachycena (${shot.width} × ${shot.height} px).`, 'success');
    });
  }, [isEmbedMode, isDesktopSubWindow, notify]);

  // Příjem dokončeného nativního desktopového video záznamu z Rust backendu (včetně fallback vyzvednutí po probuzení okna)
  useEffect(() => {
    if (isEmbedMode || isDesktopSubWindow) return;

    const applyReadyDesktopVideo = (payload: {
      filePath: string;
      streamUrl: string;
      durationSec: number;
      width: number;
      height: number;
      fps: number;
      sizeBytes: number;
      hasAudio: boolean;
      title: string;
    }) => {
      if (!payload?.streamUrl) return;
      if (lastHandledDesktopVideoUrlRef.current === payload.streamUrl) return;
      lastHandledDesktopVideoUrlRef.current = payload.streamUrl;

      const prev = recordedVideoRef.current;
      if (prev?.source === 'web' && prev.videoUrl.startsWith('blob:')) {
        URL.revokeObjectURL(prev.videoUrl);
      } else if (
        prev?.source === 'desktop' &&
        prev.desktopFilePath &&
        prev.desktopFilePath !== payload.filePath
      ) {
        void discardDesktopVideo(prev.desktopFilePath).catch(() => {});
      }

      const timeLabel = new Date().toLocaleTimeString('cs-CZ', {
        hour: '2-digit',
        minute: '2-digit',
      });
      setRecordedVideo({
        id: `desktop-video-${Date.now()}`,
        title: payload.title || `Video záznam · ${timeLabel}`,
        createdAt: timeLabel,
        source: 'desktop',
        videoUrl: payload.streamUrl,
        desktopFilePath: payload.filePath,
        mimeType: 'video/mp4',
        durationSec: payload.durationSec,
        width: payload.width,
        height: payload.height,
        fps: payload.fps,
        sizeBytes: payload.sizeBytes,
        hasAudio: payload.hasAudio,
      });
      setActiveTab('video');
      notify(
        `Video záznam dokončen (${payload.width}×${payload.height} · ${payload.fps} fps).`,
        'success'
      );
    };

    const checkPendingVideo = () => {
      if (!isTauriDesktop()) return;
      void takePendingDesktopVideo()
        .then((pending) => {
          if (pending) {
            applyReadyDesktopVideo(pending);
          }
        })
        .catch(() => {});
    };

    const unlistenReady = listenForDesktopVideoReady(applyReadyDesktopVideo);
    const unlistenError = listenForDesktopVideoError((msg) => {
      notify(msg, 'error');
    });
    const unlistenOverlayVideoSettings = listenDesktopEvent<VideoRecordingSettings>(
      'snipmark://overlay-video-settings',
      (nextSettings) => {
        if (nextSettings && isValidVideoAudioMode(nextSettings.audioMode)) {
          saveVideoAudioMode(nextSettings.audioMode);
          setVideoSettings((prev) => ({
            ...prev,
            fps: 30,
            audioMode: nextSettings.audioMode,
          }));
        }
      }
    );

    const handleStorage = (e: StorageEvent) => {
      if (e.key === VIDEO_AUDIO_MODE_STORAGE_KEY && isValidVideoAudioMode(e.newValue)) {
        const nextAudioMode = e.newValue;
        setVideoSettings((prev) => ({ ...prev, fps: 30, audioMode: nextAudioMode }));
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkPendingVideo();
      }
    };

    checkPendingVideo();
    window.addEventListener('focus', checkPendingVideo);
    window.addEventListener('storage', handleStorage);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      unlistenReady();
      unlistenError();
      unlistenOverlayVideoSettings();
      window.removeEventListener('focus', checkPendingVideo);
      window.removeEventListener('storage', handleStorage);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isEmbedMode, isDesktopSubWindow, notify]);

  const handleVideoSettingsChange = useCallback((next: VideoRecordingSettings) => {
    const normalized: VideoRecordingSettings = { ...next, fps: 30 };
    saveVideoAudioMode(normalized.audioMode);
    setVideoSettings(normalized);
  }, []);

  // Úklid běžícího webového záznamníku při zavření aplikace
  useEffect(() => {
    return () => {
      webRecorderRef.current?.cancel();
      const cur = recordedVideoRef.current;
      if (cur?.source === 'web' && cur.videoUrl.startsWith('blob:')) {
        URL.revokeObjectURL(cur.videoUrl);
      }
    };
  }, []);

  const handleStartDesktopVideo = useCallback(
    async (settings: VideoRecordingSettings): Promise<boolean> => {
      try {
        const normalized: VideoRecordingSettings = { ...settings, fps: 30 };
        saveVideoAudioMode(normalized.audioMode);
        await startDesktopVideoCaptureSession(normalized);
        return true;
      } catch (err) {
        notify(
          err instanceof Error
            ? err.message
            : 'Nepodařilo se spustit desktopový výběr pro nahrávání videa.',
          'error'
        );
        return false;
      }
    },
    [notify]
  );

  const handleStartWebVideo = useCallback(
    async (settings: VideoRecordingSettings) => {
      const normalized: VideoRecordingSettings = { ...settings, fps: 30 };
      saveVideoAudioMode(normalized.audioMode);
      if (webRecorderRef.current) {
        webRecorderRef.current.cancel();
        webRecorderRef.current = null;
      }

      const recorder = new WebVideoRecorder({
        settings: normalized,
        onStateChange: (next) => setWebRecorderState(next),
        onCompleted: (session) => {
          webRecorderRef.current = null;
          const prev = recordedVideoRef.current;
          if (prev?.source === 'web' && prev.videoUrl.startsWith('blob:')) {
            URL.revokeObjectURL(prev.videoUrl);
          }
          setRecordedVideo(session);
          setActiveTab('video');
          notify(
            `Video záznam dokončen (${session.width}×${session.height} · ${session.fps} fps).`,
            'success'
          );
        },
        onError: (msg) => {
          webRecorderRef.current = null;
          notify(msg, 'error');
        },
      });

      webRecorderRef.current = recorder;
      try {
        await recorder.start();
      } catch (err) {
        webRecorderRef.current = null;
        setWebRecorderState((prev) => ({ ...prev, phase: 'idle', countdownRemaining: 0 }));
        const msg =
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Výběr obrazovky pro nahrávání byl zrušen.'
            : err instanceof Error
            ? err.message
            : 'Nahrávání obrazovky v tomto kontextu není povoleno.';
        notify(msg, 'error');
      }
    },
    [notify]
  );

  const handleExtractVideoFrameToEditor = useCallback(
    (dataUrl: string, width: number, height: number, title: string) => {
      setSourceDataUrl(dataUrl);
      setImageWidth(width);
      setImageHeight(height);
      setSnipTitle(title);
      setShapes([]);
      setActiveTab('editor');
      notify('Snímek z videa otevřen v anotačním editoru.', 'success');
    },
    [notify]
  );

  // Načtení verze, naslouchání průběhu stahování a tichá kontrola aktualizací po startu desktopové aplikace
  const runUpdateCheck = useCallback(async (silent: boolean) => {
    const current = updateStateRef.current;
    if (current.status === 'downloading' || current.status === 'installing') {
      if (!silent) setUpdateDialogOpen(true);
      return;
    }

    if (!silent) {
      setUpdateDialogOpen(true);
    }

    setUpdateState((prev) => ({
      ...prev,
      status: 'checking',
      error: null,
      message: null,
    }));

    try {
      const result = await checkForAppUpdate();
      setUpdateState((prev) => ({
        ...prev,
        currentVersion: result.currentVersion || prev.currentVersion,
        status: result.status,
        availableVersion: result.status === 'available' ? result.version ?? null : null,
        releaseDate: result.status === 'available' ? result.date ?? null : null,
        releaseNotes: result.status === 'available' ? result.notes ?? null : null,
        message: result.message ?? null,
        error: null,
      }));
      if (result.status === 'available' && silent) {
        setUpdateBannerDismissed(false);
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : typeof err === 'string' && err.trim()
          ? err
          : 'Nepodařilo se zkontrolovat aktualizace.';
      setUpdateState((prev) => ({
        ...prev,
        status: silent ? 'idle' : 'error',
        error: silent ? null : msg,
      }));
    }
  }, []);

  const handleOpenOrCheckUpdate = useCallback(() => {
    const cur = updateStateRef.current;
    if (
      cur.status === 'available' ||
      cur.status === 'downloading' ||
      cur.status === 'installing'
    ) {
      setUpdateDialogOpen(true);
      return;
    }
    void runUpdateCheck(false);
  }, [runUpdateCheck]);

  const handleInstallUpdate = useCallback(async () => {
    setUpdateDialogOpen(true);
    setUpdateState((prev) => ({
      ...prev,
      status: 'downloading',
      error: null,
      downloadedBytes: 0,
      totalBytes: null,
      progressPercent: 0,
    }));

    try {
      await downloadAndInstallAppUpdate();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : typeof err === 'string' && err.trim()
          ? err
          : 'Stažení nebo instalace aktualizace selhala.';
      setUpdateState((prev) => ({
        ...prev,
        status: 'error',
        error: msg,
      }));
    }
  }, []);

  useEffect(() => {
    if (isEmbedMode || isDesktopSubWindow) return;

    let cancelled = false;
    fetchAppVersion().then((version) => {
      if (!cancelled) {
        setUpdateState((prev) => ({ ...prev, currentVersion: version }));
      }
    });

    const unlistenProgress = listenForUpdateProgress((payload) => {
      setUpdateState((prev) => ({
        ...prev,
        status: payload.phase === 'installing' ? 'installing' : 'downloading',
        downloadedBytes: payload.downloaded,
        totalBytes: payload.total ?? prev.totalBytes,
        progressPercent: payload.percent ?? prev.progressPercent,
      }));
    });

    let timer: ReturnType<typeof setTimeout> | null = null;
    if (isTauriDesktop()) {
      timer = setTimeout(() => {
        if (!cancelled) {
          void runUpdateCheck(true);
        }
      }, 1500);
    }

    return () => {
      cancelled = true;
      unlistenProgress();
      if (timer) clearTimeout(timer);
    };
  }, [isEmbedMode, isDesktopSubWindow, runUpdateCheck]);

  const handleSystemCapture = useCallback(async () => {
    if (captureAbortRef.current) {
      captureAbortRef.current.abort();
      return;
    }

    setSettingsMenuOpen(false);
    const controller = new AbortController();
    captureAbortRef.current = controller;

    try {
      if (isTauriDesktop()) {
        if (captureDelay > 0) {
          await waitWithCountdown(captureDelay, setCaptureCountdown, controller.signal);
        }
        if (controller.signal.aborted) return;
        await startDesktopCaptureSession(0);
        return;
      }

      const shot = await captureSystemScreen({
        delaySeconds: captureDelay,
        onCountdownTick: setCaptureCountdown,
        signal: controller.signal,
      });
      setSourceDataUrl(shot.dataUrl);
      setImageWidth(shot.width);
      setImageHeight(shot.height);
      setSnipTitle(`Snímek obrazovky · ${new Date().toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' })}`);
      setShapes([]);
      setActiveTab('editor');
      notify(`Obrazovka zachycena (${shot.width} × ${shot.height} px).`, 'success');
    } catch (err) {
      if (err instanceof Error && err.name === 'CaptureCancelledError') {
        notify('Odpočet zachycení byl zrušen.');
      } else {
        const message =
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Výběr obrazovky byl zrušen.'
            : isTauriDesktop()
            ? err instanceof Error
              ? err.message
              : 'Nepodařilo se spustit snímání obrazovky.'
            : 'Snímání obrazovky není v tomto kontextu povoleno — vyzkoušejte Ukázkovou aplikaci nebo vložení Ctrl+V.';
        notify(message, 'error');
      }
    } finally {
      if (captureAbortRef.current === controller) {
        captureAbortRef.current = null;
      }
      setCaptureCountdown(null);
    }
  }, [captureDelay, notify]);

  const handleSaveSnip = useCallback(
    (previewDataUrl: string) => {
      if (!sourceDataUrl) return;
      const entry: SavedSnip = {
        id: `snip-${Date.now()}`,
        title: snipTitle,
        createdAt: new Date().toLocaleTimeString('cs-CZ', {
          hour: '2-digit',
          minute: '2-digit',
        }),
        sourceDataUrl,
        previewDataUrl,
        width: imageWidth,
        height: imageHeight,
        shapes: structuredClone(shapes),
      };
      setSavedSnips((prev) => [entry, ...prev.slice(0, 11)]);
      notify('Výstřižek byl uložen do historie.', 'success');
    },
    [sourceDataUrl, snipTitle, imageWidth, imageHeight, shapes, notify]
  );

  const handleLoadSnip = useCallback(
    (snip: SavedSnip) => {
      setSourceDataUrl(snip.sourceDataUrl);
      setImageWidth(snip.width);
      setImageHeight(snip.height);
      setSnipTitle(snip.title);
      setShapes(structuredClone(snip.shapes));
      setActiveTab('editor');
      notify(`Načten uložený výstřižek „${snip.title}“.`);
    },
    [notify]
  );

  const handleDeleteSnip = useCallback((id: string) => {
    setSavedSnips((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleCloseEmbed = useCallback(() => {
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'CLOSE_ANNOTATOR' }, '*');
    }
  }, []);

  const handleHostSaveFromEmbed = useCallback(
    (payload: { imageDataUrl: string; width: number; height: number; note: string }) => {
      const requestId = `snip_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const capturedAt = new Date().toISOString();

      return new Promise<HostSaveResult>((resolve) => {
        if (window.parent === window) {
          resolve({
            requestId,
            ok: false,
            error: 'Editor není vložen v nadřazené aplikaci.',
          });
          return;
        }

        const timer = setTimeout(() => {
          if (pendingHostSavesRef.current.has(requestId)) {
            pendingHostSavesRef.current.delete(requestId);
            resolve({
              requestId,
              ok: false,
              error: 'Hostitelská aplikace neodpověděla včas (snipmark:save-result).',
            });
          }
        }, 20000);

        pendingHostSavesRef.current.set(requestId, { resolve, timer });

        window.parent.postMessage(
          {
            type: 'SNIPMARK_SAVE_REQUEST',
            requestId,
            imageDataUrl: payload.imageDataUrl,
            mimeType: 'image/png',
            width: payload.width,
            height: payload.height,
            pageUrl: hostPageContext.pageUrl || document.referrer || window.location.href,
            pageTitle: hostPageContext.pageTitle || snipTitle,
            note: payload.note,
            capturedAt,
          },
          '*'
        );
      });
    },
    [hostPageContext.pageTitle, hostPageContext.pageUrl, snipTitle]
  );

  if (appMode === 'capture-overlay') {
    return <DesktopCaptureOverlay monitorId={overlayMonitorId} />;
  }

  if (appMode === 'capture-action') {
    return <DesktopCaptureActionPopup />;
  }

  if (appMode === 'capture-scroll') {
    return <DesktopScrollCaptureHud />;
  }

  if (appMode === 'capture-video-hud') {
    return <DesktopVideoHud />;
  }

  if (appMode === 'capture-video-fx') {
    return <DesktopVideoFxOverlay />;
  }

  if (isEmbedMode) {
    return (
      <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-50">
        {sourceDataUrl ? (
          <AnnotationEditor
            sourceDataUrl={sourceDataUrl}
            imageWidth={imageWidth}
            imageHeight={imageHeight}
            snipTitle={snipTitle}
            shapes={shapes}
            onShapesChange={setShapes}
            onReplaceImage={handleReplaceImage}
            onSystemCapture={handleSystemCapture}
            captureDelay={captureDelay}
            onCaptureDelayChange={setCaptureDelay}
            captureCountdown={captureCountdown}
            onNotify={notify}
            savedSnips={savedSnips}
            onSaveSnip={handleSaveSnip}
            onLoadSnip={handleLoadSnip}
            onDeleteSnip={handleDeleteSnip}
            isEmbedMode
            onCloseEmbed={handleCloseEmbed}
            hostSaveEnabled={hostSaveEnabled}
            hostSaveLabel={hostSaveLabel}
            onHostSave={handleHostSaveFromEmbed}
          />
        ) : (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="text-center space-y-2">
              <p className="text-sm font-semibold text-slate-900">
                Čekání na snímek z nadřazené aplikace...
              </p>
              <p className="text-xs text-slate-500">
                Odesílá se událost SNIPMARK_READY přes postMessage.
              </p>
            </div>
          </div>
        )}
        {toast && <ToastBanner toast={toast} />}
      </div>
    );
  }

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-50 text-slate-900">
      {/* Obsah zvoleného zobrazení bez horní navigační lišty */}
      <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {activeTab === 'editor' && sourceDataUrl && (
          <AnnotationEditor
            sourceDataUrl={sourceDataUrl}
            imageWidth={imageWidth}
            imageHeight={imageHeight}
            snipTitle={snipTitle}
            shapes={shapes}
            onShapesChange={setShapes}
            onReplaceImage={handleReplaceImage}
            onSystemCapture={handleSystemCapture}
            onVideoCapture={() => setVideoDialogOpen(true)}
            hasRecordedVideo={recordedVideo !== null}
            captureDelay={captureDelay}
            onCaptureDelayChange={setCaptureDelay}
            captureCountdown={captureCountdown}
            onNotify={notify}
            savedSnips={savedSnips}
            onSaveSnip={handleSaveSnip}
            onLoadSnip={handleLoadSnip}
            onDeleteSnip={handleDeleteSnip}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            appVersion={updateState.currentVersion}
            updateAvailableVersion={updateState.availableVersion}
            updateChecking={updateState.status === 'checking'}
            onCheckForUpdate={handleOpenOrCheckUpdate}
          />
        )}

        {activeTab === 'video' && (
          <VideoEditor
            session={recordedVideo}
            onStartNewRecording={() => setVideoDialogOpen(true)}
            onExtractFrameToEditor={handleExtractVideoFrameToEditor}
            onBackToImageEditor={() => setActiveTab('editor')}
            onNotify={notify}
          />
        )}

        {activeTab === 'sandbox' && (
          <DemoSandbox
            onCapturedToEditor={(dataUrl, width, height, title, incomingShapes) => {
              setSourceDataUrl(dataUrl);
              setImageWidth(width);
              setImageHeight(height);
              setSnipTitle(title);
              setShapes(incomingShapes ?? []);
              setActiveTab('editor');
            }}
            onNotify={notify}
          />
        )}

        {activeTab === 'embed' && <EmbedConfigurator onNotify={notify} />}
      </main>

      {/* Přepínání pohledů přes ikonku nastavení i mimo editor */}
      {activeTab !== 'editor' && (
        <div ref={settingsMenuRef} className="fixed bottom-4 left-4 z-40">
          <button
            type="button"
            onClick={() => setSettingsMenuOpen((open) => !open)}
            aria-haspopup="menu"
            aria-expanded={settingsMenuOpen}
            aria-label="Nastavení a přepnutí zobrazení"
            title={
              updateState.availableVersion
                ? `Nastavení — dostupná aktualizace v${updateState.availableVersion}`
                : 'Nastavení a přepnutí zobrazení'
            }
            className={`relative w-10 h-10 rounded-lg border shadow-md flex items-center justify-center transition-colors cursor-pointer ${
              settingsMenuOpen
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            <Settings className="w-4 h-4" />
            {updateState.availableVersion && (
              <span
                aria-hidden="true"
                className="absolute top-2 right-2 w-2 h-2 rounded-full bg-blue-600 ring-2 ring-white"
              />
            )}
          </button>

          {settingsMenuOpen && (
            <div
              role="menu"
              aria-label="Nastavení a přepnutí zobrazení"
              className="absolute left-0 bottom-full mb-2 w-56 bg-white border border-slate-200 rounded-lg shadow-lg py-1 z-50"
            >
              <div className="px-3 py-1.5 text-[11px] font-semibold text-slate-500 border-b border-slate-100">
                Zobrazení
              </div>
              {(
                [
                  ['editor', 'Editor snímků'],
                  ['video', 'Video studio'],
                  ['sandbox', 'Ukázková aplikace'],
                  ['embed', 'Napojení'],
                ] as const
              ).map(([tabId, label]) => {
                const active = activeTab === tabId;
                return (
                  <button
                    key={tabId}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    onClick={() => {
                      setActiveTab(tabId);
                      setSettingsMenuOpen(false);
                    }}
                    className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-blue-50 text-blue-700 font-semibold'
                        : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900'
                    }`}
                  >
                    <span>{label}</span>
                    {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                );
              })}

              <div className="px-3 py-1.5 mt-1 text-[11px] font-semibold text-slate-500 border-t border-b border-slate-100 flex items-center justify-between">
                <span>Aplikace</span>
                <span className="font-mono font-normal text-slate-400">
                  v{updateState.currentVersion}
                </span>
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setSettingsMenuOpen(false);
                  handleOpenOrCheckUpdate();
                }}
                className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer whitespace-nowrap ${
                  updateState.availableVersion
                    ? 'bg-blue-50 text-blue-700 font-semibold hover:bg-blue-100/80'
                    : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2">
                  <RefreshCw
                    className={`w-3.5 h-3.5 shrink-0 ${
                      updateState.status === 'checking' ? 'animate-spin' : ''
                    }`}
                  />
                  <span>
                    {updateState.availableVersion
                      ? `Aktualizovat na v${updateState.availableVersion}`
                      : updateState.status === 'checking'
                      ? 'Kontroluji aktualizace...'
                      : 'Aktualizovat'}
                  </span>
                </span>
                {updateState.availableVersion && (
                  <span className="w-1.5 h-1.5 rounded-full bg-blue-600 shrink-0" />
                )}
              </button>
            </div>
          )}
        </div>
      )}

      {updateState.status === 'available' &&
        updateState.availableVersion &&
        !updateDialogOpen &&
        !updateBannerDismissed && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-4 right-4 z-40 flex items-center gap-3 px-3.5 py-2.5 rounded-xl bg-white border border-blue-200 shadow-lg text-xs"
          >
            <span className="w-7 h-7 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <Download className="w-3.5 h-3.5" />
            </span>
            <div className="leading-tight">
              <p className="font-semibold text-slate-900">
                Nová verze v{updateState.availableVersion}
              </p>
              <p className="text-[11px] text-slate-500">
                Připravena ke stažení a instalaci
              </p>
            </div>
            <button
              type="button"
              onClick={() => setUpdateDialogOpen(true)}
              className="px-2.5 py-1.5 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700 transition-colors cursor-pointer whitespace-nowrap"
            >
              Aktualizovat
            </button>
            <button
              type="button"
              onClick={() => setUpdateBannerDismissed(true)}
              aria-label="Skrýt upozornění na aktualizaci"
              className="text-slate-400 hover:text-slate-700 transition-colors cursor-pointer px-1"
            >
              ×
            </button>
          </div>
        )}

      <VideoRecordingDialog
        open={videoDialogOpen}
        settings={videoSettings}
        onSettingsChange={handleVideoSettingsChange}
        onClose={() => setVideoDialogOpen(false)}
        onStartDesktopCapture={handleStartDesktopVideo}
        onStartWebRecording={(s) => void handleStartWebVideo(s)}
      />

      <WebRecordingFloatingHud
        state={webRecorderState}
        enableLiveAnnotations={videoSettings.enableLiveAnnotations}
        onTogglePause={() => webRecorderRef.current?.togglePause()}
        onStop={() => webRecorderRef.current?.stop()}
        onCancel={() => webRecorderRef.current?.cancel()}
        onToggleMic={() => webRecorderRef.current?.toggleMic()}
        onToggleSystemAudio={() => webRecorderRef.current?.toggleSystemAudio()}
        onBeginStroke={(kind, color, nx, ny) =>
          webRecorderRef.current?.beginLiveStroke(kind, color, nx, ny) ?? 0
        }
        onExtendStroke={(id, nx, ny) => webRecorderRef.current?.extendLiveStroke(id, nx, ny)}
        onFinishStroke={(id) => webRecorderRef.current?.finishLiveStroke(id)}
      />

      <UpdateDialog
        open={updateDialogOpen}
        state={updateState}
        onClose={() => setUpdateDialogOpen(false)}
        onCheckAgain={() => void runUpdateCheck(false)}
        onInstallUpdate={() => void handleInstallUpdate()}
      />

      {toast && <ToastBanner toast={toast} />}
    </div>
  );
}

function ToastBanner({ toast }: { toast: ToastState }) {
  const toneClasses =
    toast.tone === 'success'
      ? 'bg-slate-900 text-white border-emerald-500/40'
      : toast.tone === 'error'
      ? 'bg-rose-950 text-rose-50 border-rose-500/40'
      : 'bg-slate-900 text-white border-slate-700';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-lg border text-xs font-medium shadow-lg transition-opacity ${toneClasses}`}
    >
      {toast.message}
    </div>
  );
}
