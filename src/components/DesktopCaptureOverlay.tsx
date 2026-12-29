import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AppWindow,
  Check,
  Crop,
  Mic,
  Monitor,
  ScrollText,
  Search,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  DEFAULT_VIDEO_RECORDING_SETTINGS,
  VIDEO_FPS_PRESETS,
  VideoAudioMode,
  VideoRecordingSettings,
} from '../types';
import {
  cancelDesktopCaptureSession,
  commitDesktopMonitorCapture,
  commitDesktopRegionCapture,
  commitDesktopWindowCapture,
  DesktopCaptureMode,
  DesktopOverlayInitData,
  DesktopWindowInfo,
  focusDesktopOverlayMonitor,
  getOverlayInitData,
  listenDesktopEvent,
  setDesktopOverlayMode,
  setDesktopOverlayScrollMode,
  startDesktopScrollingWindowCapture,
} from '../services/captureService';
import {
  commitDesktopVideoMonitor,
  commitDesktopVideoRegion,
  commitDesktopVideoWindow,
  setDesktopOverlayVideoMode,
  updateDesktopVideoSettings,
} from '../services/videoService';

interface DesktopCaptureOverlayProps {
  monitorId: number;
}

interface DragRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export default function DesktopCaptureOverlay({ monitorId }: DesktopCaptureOverlayProps) {
  const [initData, setInitData] = useState<DesktopOverlayInitData | null>(null);
  const [mode, setMode] = useState<DesktopCaptureMode>('region');
  const [activeMonitorId, setActiveMonitorId] = useState<number>(monitorId);
  const [isDragging, setIsDragging] = useState(false);
  const [dragRect, setDragRect] = useState<DragRect | null>(null);
  const [hoveredWindowId, setHoveredWindowId] = useState<number | null>(null);
  const [windowSearch, setWindowSearch] = useState('');
  const [showWindowList, setShowWindowList] = useState(true);
  const [scrollWindowEnabled, setScrollWindowEnabled] = useState(false);
  const [videoModeEnabled, setVideoModeEnabled] = useState(false);
  const [videoSettings, setVideoSettings] = useState<VideoRecordingSettings>(
    DEFAULT_VIDEO_RECORDING_SETTINGS
  );
  const [isCommitting, setIsCommitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Načtení zamrzlého pozadí pro tento monitor + seznamu všech monitorů a oken
  useEffect(() => {
    let mounted = true;
    getOverlayInitData(monitorId)
      .then((data) => {
        if (!mounted) return;
        setInitData(data);
        if (
          data.initialMode === 'region' ||
          data.initialMode === 'monitor' ||
          data.initialMode === 'window'
        ) {
          setMode(data.initialMode);
        }
        setScrollWindowEnabled(Boolean(data.scrollWindowEnabled));
        setVideoModeEnabled(Boolean(data.videoModeEnabled));
        if (data.videoSettings) {
          setVideoSettings(data.videoSettings);
        }
        const primary = data.monitors.find((m) => m.isPrimary) ?? data.monitors[0];
        if (primary) {
          setActiveMonitorId(primary.id);
        }
      })
      .catch((err) => {
        if (!mounted) return;
        setErrorText(err instanceof Error ? err.message : 'Nepodařilo se načíst náhled obrazovky.');
      });

    return () => {
      mounted = false;
    };
  }, [monitorId]);

  // Synchronizace režimu a aktivního monitoru napříč všemi 1–3 monitory
  useEffect(() => {
    const unlistenMode = listenDesktopEvent<string>('snipmark://overlay-mode', (nextMode) => {
      if (nextMode === 'region' || nextMode === 'monitor' || nextMode === 'window') {
        setMode(nextMode);
        setDragRect(null);
        setIsDragging(false);
        dragOriginRef.current = null;
        if (nextMode === 'window') {
          setShowWindowList(true);
        }
      }
    });

    const unlistenActive = listenDesktopEvent<number>(
      'snipmark://overlay-active-monitor',
      (nextMonId) => {
        if (typeof nextMonId === 'number') {
          setActiveMonitorId(nextMonId);
        }
      }
    );

    const unlistenScrollMode = listenDesktopEvent<boolean>(
      'snipmark://overlay-scroll-mode',
      (enabled) => {
        if (typeof enabled === 'boolean') {
          setScrollWindowEnabled(enabled);
          if (enabled) {
            setVideoModeEnabled(false);
            setMode('window');
            setDragRect(null);
            setIsDragging(false);
            dragOriginRef.current = null;
            setShowWindowList(true);
          }
        }
      }
    );

    const unlistenVideoMode = listenDesktopEvent<boolean>(
      'snipmark://overlay-video-mode',
      (enabled) => {
        if (typeof enabled === 'boolean') {
          setVideoModeEnabled(enabled);
          if (enabled) {
            setScrollWindowEnabled(false);
          }
        }
      }
    );

    const unlistenVideoSettings = listenDesktopEvent<VideoRecordingSettings>(
      'snipmark://overlay-video-settings',
      (nextSettings) => {
        if (nextSettings && typeof nextSettings.fps === 'number') {
          setVideoSettings(nextSettings);
        }
      }
    );

    return () => {
      unlistenMode();
      unlistenActive();
      unlistenScrollMode();
      unlistenVideoMode();
      unlistenVideoSettings();
    };
  }, []);

  const handleCancel = useCallback(() => {
    if (isCommitting) return;
    setIsCommitting(true);
    cancelDesktopCaptureSession().catch(() => {
      setIsCommitting(false);
    });
  }, [isCommitting]);

  // Klávesa Escape zruší snímání z libovolného monitoru
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCancel]);

  const handleModeChange = useCallback(
    (nextMode: DesktopCaptureMode) => {
      if (scrollWindowEnabled && nextMode !== 'window') return;
      setMode(nextMode);
      setDragRect(null);
      setIsDragging(false);
      dragOriginRef.current = null;
      if (nextMode === 'window') {
        setShowWindowList(true);
      }
      setDesktopOverlayMode(nextMode).catch(() => {});
    },
    [scrollWindowEnabled]
  );

  const handleMonitorFocus = useCallback(
    (targetId: number) => {
      setActiveMonitorId(targetId);
      if (mode === 'monitor') {
        if (isCommitting) return;
        setIsCommitting(true);
        const req = videoModeEnabled
          ? commitDesktopVideoMonitor(targetId, videoSettings)
          : commitDesktopMonitorCapture(targetId);
        req.catch((err) => {
          setErrorText(
            err instanceof Error
              ? err.message
              : videoModeEnabled
              ? 'Spuštění nahrávání monitoru selhalo.'
              : 'Zachycení monitoru selhalo.'
          );
          setIsCommitting(false);
        });
      } else {
        focusDesktopOverlayMonitor(targetId).catch(() => {});
      }
    },
    [isCommitting, mode, videoModeEnabled, videoSettings]
  );

  const handleCommitCurrentMonitor = useCallback(() => {
    if (!initData || isCommitting) return;
    setIsCommitting(true);
    const req = videoModeEnabled
      ? commitDesktopVideoMonitor(initData.monitor.id, videoSettings)
      : commitDesktopMonitorCapture(initData.monitor.id);
    req.catch((err) => {
      setErrorText(
        err instanceof Error
          ? err.message
          : videoModeEnabled
          ? 'Spuštění nahrávání monitoru selhalo.'
          : 'Zachycení monitoru selhalo.'
      );
      setIsCommitting(false);
    });
  }, [initData, isCommitting, videoModeEnabled, videoSettings]);

  const handleToggleScrollWindow = useCallback(() => {
    setScrollWindowEnabled((prev) => {
      const next = !prev;
      setDesktopOverlayScrollMode(next).catch(() => {});
      if (next) {
        setVideoModeEnabled(false);
        setMode('window');
        setDragRect(null);
        setIsDragging(false);
        dragOriginRef.current = null;
        setShowWindowList(true);
        setDesktopOverlayMode('window').catch(() => {});
      }
      return next;
    });
  }, []);

  const handleToggleVideoMode = useCallback(() => {
    setVideoModeEnabled((prev) => {
      const next = !prev;
      setDesktopOverlayVideoMode(next).catch(() => {});
      if (next) {
        setScrollWindowEnabled(false);
      }
      return next;
    });
  }, []);

  const handleUpdateVideoSettings = useCallback((patch: Partial<VideoRecordingSettings>) => {
    setVideoSettings((prev) => {
      const next = { ...prev, ...patch };
      updateDesktopVideoSettings(next).catch(() => {});
      return next;
    });
  }, []);

  const handleCommitWindow = useCallback(
    (windowId: number) => {
      if (isCommitting) return;
      setIsCommitting(true);
      setErrorText(null);
      const request = videoModeEnabled
        ? commitDesktopVideoWindow(windowId, videoSettings)
        : scrollWindowEnabled
        ? startDesktopScrollingWindowCapture(windowId)
        : commitDesktopWindowCapture(windowId);
      request.catch((err) => {
        setErrorText(
          err instanceof Error
            ? err.message
            : videoModeEnabled
            ? 'Spuštění nahrávání okna selhalo.'
            : scrollWindowEnabled
            ? 'Spuštění rolujícího snímání selhalo.'
            : 'Zachycení okna selhalo.'
        );
        setIsCommitting(false);
      });
    },
    [isCommitting, scrollWindowEnabled, videoModeEnabled, videoSettings]
  );

  // Okna viditelná na tomto monitoru s přepočtem do % rozměru viewportu
  const windowsOnThisMonitor = useMemo(() => {
    if (!initData) return [];
    const mon = initData.monitor;
    if (mon.width <= 0 || mon.height <= 0) return [];

    return initData.windows
      .map((w) => {
        const left = Math.max(mon.x, w.x);
        const top = Math.max(mon.y, w.y);
        const right = Math.min(mon.x + mon.width, w.x + w.width);
        const bottom = Math.min(mon.y + mon.height, w.y + w.height);
        const interW = right - left;
        const interH = bottom - top;
        if (interW < 40 || interH < 40) return null;

        return {
          info: w,
          leftPct: ((left - mon.x) / mon.width) * 100,
          topPct: ((top - mon.y) / mon.height) * 100,
          widthPct: (interW / mon.width) * 100,
          heightPct: (interH / mon.height) * 100,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }, [initData]);

  const filteredAllWindows = useMemo(() => {
    if (!initData) return [];
    const q = windowSearch.trim().toLowerCase();
    if (!q) return initData.windows;
    return initData.windows.filter(
      (w) =>
        w.title.toLowerCase().includes(q) ||
        w.appName.toLowerCase().includes(q)
    );
  }, [initData, windowSearch]);

  const hoveredWindowOverlay = useMemo(
    () => windowsOnThisMonitor.find((w) => w.info.id === hoveredWindowId) ?? null,
    [hoveredWindowId, windowsOnThisMonitor]
  );

  // Vyhledání okna pod kurzorem (v pořadí Z-order z xcap::Window::all)
  const findWindowAtPointer = useCallback(
    (clientX: number, clientY: number): DesktopWindowInfo | null => {
      const container = containerRef.current;
      if (!container || windowsOnThisMonitor.length === 0) return null;
      const bounds = container.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return null;

      const pxPct = ((clientX - bounds.left) / bounds.width) * 100;
      const pyPct = ((clientY - bounds.top) / bounds.height) * 100;

      for (const item of windowsOnThisMonitor) {
        if (
          pxPct >= item.leftPct &&
          pxPct <= item.leftPct + item.widthPct &&
          pyPct >= item.topPct &&
          pyPct <= item.topPct + item.heightPct
        ) {
          return item.info;
        }
      }
      return null;
    },
    [windowsOnThisMonitor]
  );

  const handleSurfacePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (isCommitting || !initData) return;

    // Pravý klik kdekoliv na ploše snímání rychle zruší
    if (event.button === 2) {
      event.preventDefault();
      handleCancel();
      return;
    }

    if (event.button !== 0) return;

    if (mode === 'monitor') {
      handleCommitCurrentMonitor();
      return;
    }

    if (mode === 'window') {
      const targetWin = findWindowAtPointer(event.clientX, event.clientY);
      if (targetWin) {
        handleCommitWindow(targetWin.id);
      }
      return;
    }

    // Režim 'region' — okamžité tažení obdélníkové oblasti myší
    event.currentTarget.setPointerCapture(event.pointerId);
    const x = event.clientX;
    const y = event.clientY;
    dragOriginRef.current = { x, y };
    setIsDragging(true);
    setDragRect({ x, y, width: 0, height: 0 });
  };

  const handleSurfacePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (isCommitting) return;

    if (mode === 'window') {
      const hit = findWindowAtPointer(event.clientX, event.clientY);
      setHoveredWindowId(hit ? hit.id : null);
      return;
    }

    if (!isDragging || !dragOriginRef.current) return;
    const origin = dragOriginRef.current;
    const x = Math.min(origin.x, event.clientX);
    const y = Math.min(origin.y, event.clientY);
    const width = Math.abs(event.clientX - origin.x);
    const height = Math.abs(event.clientY - origin.y);
    setDragRect({ x, y, width, height });
  };

  const handleSurfacePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging || !dragOriginRef.current || !initData) return;

    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore release errors
    }

    const origin = dragOriginRef.current;
    dragOriginRef.current = null;
    setIsDragging(false);

    const x = Math.min(origin.x, event.clientX);
    const y = Math.min(origin.y, event.clientY);
    const width = Math.abs(event.clientX - origin.x);
    const height = Math.abs(event.clientY - origin.y);

    // Ignorujeme náhodný mikro-klik bez tažení
    if (width < 8 || height < 8) {
      setDragRect(null);
      return;
    }

    const container = containerRef.current;
    const vw = container?.clientWidth || window.innerWidth || 1;
    const vh = container?.clientHeight || window.innerHeight || 1;

    setIsCommitting(true);
    const regionPayload = {
      x: Math.max(0, Math.min(1, x / vw)),
      y: Math.max(0, Math.min(1, y / vh)),
      width: Math.max(0.002, Math.min(1, width / vw)),
      height: Math.max(0.002, Math.min(1, height / vh)),
    };
    const req = videoModeEnabled
      ? commitDesktopVideoRegion(initData.monitor.id, regionPayload, videoSettings)
      : commitDesktopRegionCapture(initData.monitor.id, regionPayload);
    req.catch((err) => {
      setErrorText(
        err instanceof Error
          ? err.message
          : videoModeEnabled
          ? 'Spuštění nahrávání oblasti selhalo.'
          : 'Ořez vybrané oblasti selhal.'
      );
      setIsCommitting(false);
      setDragRect(null);
    });
  };

  const handleMouseEnterMonitor = () => {
    if (!initData) return;
    if (activeMonitorId !== initData.monitor.id) {
      setActiveMonitorId(initData.monitor.id);
      focusDesktopOverlayMonitor(initData.monitor.id).catch(() => {});
    }
  };

  // Přepočet reálných pixelů vybrané oblasti pro živý ukazatel při tažení
  const selectionPhysicalDims = useMemo(() => {
    if (!dragRect || !initData) return null;
    const vw = containerRef.current?.clientWidth || window.innerWidth || 1;
    const vh = containerRef.current?.clientHeight || window.innerHeight || 1;
    return {
      w: Math.max(1, Math.round((dragRect.width / vw) * initData.monitor.width)),
      h: Math.max(1, Math.round((dragRect.height / vh) * initData.monitor.height)),
    };
  }, [dragRect, initData]);

  const isActiveMonitor = initData ? activeMonitorId === initData.monitor.id : true;
  const isToolbarVisibleHere = !isDragging && isActiveMonitor;

  return (
    <div
      ref={containerRef}
      onMouseEnter={handleMouseEnterMonitor}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={handleSurfacePointerDown}
      onPointerMove={handleSurfacePointerMove}
      onPointerUp={handleSurfacePointerUp}
      className={`fixed inset-0 overflow-hidden select-none bg-slate-950 ${
        mode === 'region'
          ? 'cursor-crosshair'
          : mode === 'window'
          ? 'cursor-pointer'
          : 'cursor-pointer'
      }`}
    >
      {/* Zamrzlý 1:1 snímek tohoto monitoru */}
      {initData?.backdropDataUrl && (
        <img
          src={initData.backdropDataUrl}
          alt={`Náhled ${initData.monitor.name}`}
          draggable={false}
          className="fixed inset-0 w-full h-full object-fill pointer-events-none select-none"
        />
      )}

      {/* Tmavá clona — při tažení oblasti se skládá ze 4 pásů, aby výřez uvnitř zůstal 100% jasný */}
      {mode === 'region' && dragRect && dragRect.width > 2 && dragRect.height > 2 ? (
        <>
          <div
            className="fixed left-0 right-0 top-0 bg-slate-950/48 pointer-events-none"
            style={{ height: `${dragRect.y}px` }}
          />
          <div
            className="fixed left-0 right-0 bottom-0 bg-slate-950/48 pointer-events-none"
            style={{ top: `${dragRect.y + dragRect.height}px` }}
          />
          <div
            className="fixed left-0 bg-slate-950/48 pointer-events-none"
            style={{
              top: `${dragRect.y}px`,
              height: `${dragRect.height}px`,
              width: `${dragRect.x}px`,
            }}
          />
          <div
            className="fixed right-0 bg-slate-950/48 pointer-events-none"
            style={{
              top: `${dragRect.y}px`,
              height: `${dragRect.height}px`,
              left: `${dragRect.x + dragRect.width}px`,
            }}
          />
          {/* Rámeček výběru + živý rozměr v px */}
          <div
            className="fixed border-2 border-blue-500 pointer-events-none shadow-[0_0_0_1px_rgba(255,255,255,0.5)]"
            style={{
              left: `${dragRect.x}px`,
              top: `${dragRect.y}px`,
              width: `${dragRect.width}px`,
              height: `${dragRect.height}px`,
            }}
          >
            {selectionPhysicalDims && (
              <div
                className="absolute left-0 px-2 py-0.5 rounded bg-slate-900/95 border border-slate-700 text-[11px] font-mono tabular-nums text-white whitespace-nowrap shadow-md"
                style={{
                  top: dragRect.y > 32 ? '-28px' : '6px',
                }}
              >
                {selectionPhysicalDims.w} × {selectionPhysicalDims.h} px
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="fixed inset-0 bg-slate-950/42 pointer-events-none" />
      )}

      {/* Režim Celý monitor — symetrické orámování jen na aktivním (vybíraném) monitoru */}
      {mode === 'monitor' && initData && isActiveMonitor && (
        <div
          className={`fixed inset-0 box-border border-4 pointer-events-none flex items-center justify-center ${
            videoModeEnabled ? 'border-rose-500/90' : 'border-blue-500/90'
          }`}
        >
          {isToolbarVisibleHere && (
            <div className="px-5 py-3 rounded-xl bg-slate-900/94 border border-slate-700 text-center shadow-2xl">
              <div className="text-sm font-semibold text-white">
                {videoModeEnabled
                  ? `Kliknutím nahrajete celý Monitor ${initData.monitor.index} (${videoSettings.fps} fps)`
                  : `Kliknutím zachytíte celý Monitor ${initData.monitor.index}`}
              </div>
              <div className="mt-0.5 text-xs font-mono tabular-nums text-slate-300">
                {initData.monitor.width} × {initData.monitor.height} px · {initData.monitor.name}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Režim Okno aplikace — živé zvýraznění zaměřeného okna pod kurzorem */}
      {mode === 'window' && hoveredWindowOverlay && (
        <div
          className="fixed border-2 border-blue-500 bg-blue-500/12 pointer-events-none transition-opacity duration-100"
          style={{
            left: `${hoveredWindowOverlay.leftPct}%`,
            top: `${hoveredWindowOverlay.topPct}%`,
            width: `${hoveredWindowOverlay.widthPct}%`,
            height: `${hoveredWindowOverlay.heightPct}%`,
          }}
        >
          <div className="absolute left-2 top-2 max-w-[90%] px-2.5 py-1 rounded-md bg-slate-900/95 border border-slate-700 text-xs text-white truncate shadow-lg">
            <span className="font-semibold text-blue-300">
              {hoveredWindowOverlay.info.appName}
            </span>
            <span className="mx-1.5 text-slate-500">·</span>
            <span>{hoveredWindowOverlay.info.title}</span>
            {scrollWindowEnabled && (
              <>
                <span className="mx-1.5 text-slate-500">·</span>
                <span className="text-amber-300 font-medium">Rolující snímek</span>
              </>
            )}
          </div>
        </div>
      )}

      {/* Kompaktní plovoucí horní lišta — automaticky se přesouvá na monitor s kurzorem */}
      {isToolbarVisibleHere && initData && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onPointerMove={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          className="fixed top-4 left-1/2 -translate-x-1/2 z-30 flex flex-col items-center gap-2 max-w-[94vw]"
        >
          <div className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-slate-900/95 border border-slate-700/90 shadow-2xl text-slate-100">
            {/* Režimy snímání */}
            <div className="flex items-center gap-1 p-0.5 bg-slate-950/70 rounded-lg border border-slate-800">
              {(
                [
                  ['region', 'Oblast', Crop],
                  ['monitor', 'Celý monitor', Monitor],
                  ['window', 'Okno aplikace', AppWindow],
                ] as const
              ).map(([id, label, Icon]) => {
                const active = mode === id;
                const disabledByScroll = scrollWindowEnabled && id !== 'window';
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={isCommitting || disabledByScroll}
                    onClick={() => handleModeChange(id)}
                    title={
                      disabledByScroll
                        ? 'Při zapnutém rolování lze snímat pouze Okno aplikace'
                        : undefined
                    }
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      disabledByScroll
                        ? 'text-slate-500 opacity-40 cursor-not-allowed'
                        : active
                        ? 'bg-blue-600 text-white shadow-xs cursor-pointer'
                        : 'text-slate-300 hover:text-white hover:bg-slate-800/80 cursor-pointer'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            <div className="w-px h-6 bg-slate-700/80 mx-0.5 shrink-0" />

            {/* Přepínač rolujícího snímání */}
            <button
              type="button"
              role="switch"
              aria-checked={scrollWindowEnabled}
              disabled={isCommitting}
              onClick={handleToggleScrollWindow}
              title="Rolující snímek — zachytí celý dlouhý obsah vybraného okna (bezpečnostní limit 15 000 px)"
              className={`inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                scrollWindowEnabled
                  ? 'bg-blue-600/20 border-blue-500/70 text-white'
                  : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
              }`}
            >
              <ScrollText
                className={`w-3.5 h-3.5 shrink-0 ${
                  scrollWindowEnabled ? 'text-blue-400' : 'text-slate-400'
                }`}
              />
              <span>Rolovat</span>
              <span
                aria-hidden="true"
                className={`relative inline-flex h-4 w-7 items-center rounded-full border transition-colors ${
                  scrollWindowEnabled
                    ? 'bg-blue-600 border-blue-500'
                    : 'bg-slate-800 border-slate-600'
                }`}
              >
                <span
                  className={`inline-block h-3 w-3 rounded-full bg-white shadow-xs transition-transform ${
                    scrollWindowEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
                  }`}
                />
              </span>
            </button>

            {/* Přepínač nahrávání videa přímo na overlay liště */}
            <button
              type="button"
              role="switch"
              aria-checked={videoModeEnabled}
              disabled={isCommitting}
              onClick={handleToggleVideoMode}
              title="Nahrát video — vyberte oblast, okno nebo celý monitor pro video záznam"
              className={`inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 ${
                videoModeEnabled
                  ? 'bg-rose-600/25 border-rose-500/75 text-white'
                  : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
              }`}
            >
              <Video
                className={`w-3.5 h-3.5 shrink-0 ${
                  videoModeEnabled ? 'text-rose-400' : 'text-slate-400'
                }`}
              />
              <span>Video</span>
              <span
                aria-hidden="true"
                className={`relative inline-flex h-4 w-7 items-center rounded-full border transition-colors ${
                  videoModeEnabled
                    ? 'bg-rose-600 border-rose-500'
                    : 'bg-slate-800 border-slate-600'
                }`}
              >
                <span
                  className={`inline-block h-3 w-3 rounded-full bg-white shadow-xs transition-transform ${
                    videoModeEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
                  }`}
                />
              </span>
            </button>

            {/* Výběr monitoru (při více monitorech) nebo stručná informace o monitoru */}
            {initData.monitors.length > 1 && (
              <>
                <div className="w-px h-6 bg-slate-700/80 mx-0.5 shrink-0" />
                <div className="flex items-center gap-1">
                  {initData.monitors.map((m) => {
                    const isHere = m.id === initData.monitor.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        disabled={isCommitting}
                        onClick={() => handleMonitorFocus(m.id)}
                        title={
                          mode === 'monitor'
                            ? `Ihned zachytit Monitor ${m.index} (${m.width}×${m.height})`
                            : `Přejít na Monitor ${m.index} (${m.width}×${m.height})`
                        }
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          isHere
                            ? 'bg-slate-800 text-white border border-slate-600 font-semibold'
                            : 'text-slate-300 hover:text-white hover:bg-slate-800/70 border border-transparent'
                        }`}
                      >
                        <span>M{m.index}</span>
                        <span className="font-mono tabular-nums text-[10px] text-slate-400">
                          {m.width}×{m.height}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {/* Okamžité potvrzení monitoru v režimu Celý monitor */}
            {mode === 'monitor' && (
              <>
                <div className="w-px h-6 bg-slate-700/80 mx-0.5 shrink-0" />
                <button
                  type="button"
                  disabled={isCommitting}
                  onClick={handleCommitCurrentMonitor}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    videoModeEnabled
                      ? 'bg-rose-600 hover:bg-rose-500'
                      : 'bg-blue-600 hover:bg-blue-500'
                  }`}
                >
                  {videoModeEnabled ? (
                    <Video className="w-3.5 h-3.5" />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {videoModeEnabled
                      ? `Nahrát M${initData.monitor.index}`
                      : `Zachytit M${initData.monitor.index}`}
                  </span>
                </button>
              </>
            )}

            <div className="w-px h-6 bg-slate-700/80 mx-0.5 shrink-0" />

            <button
              type="button"
              disabled={isCommitting}
              onClick={handleCancel}
              title="Zrušit snímání (Esc)"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Zrušit</span>
            </button>
          </div>

          {/* Rychlá lišta nastavení videa (FPS 6/15/30/60 + zvuk) při aktivním režimu Video */}
          {videoModeEnabled && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-900/95 border border-rose-500/40 shadow-xl text-xs text-slate-200">
              <span className="text-[11px] font-semibold text-rose-300">FPS:</span>
              <div className="flex items-center gap-1">
                {VIDEO_FPS_PRESETS.map((p) => (
                  <button
                    key={p.fps}
                    type="button"
                    onClick={() => handleUpdateVideoSettings({ fps: p.fps })}
                    title={p.description}
                    className={`px-2 py-0.5 rounded font-mono tabular-nums text-[11px] font-semibold transition-colors cursor-pointer ${
                      videoSettings.fps === p.fps
                        ? 'bg-rose-600 text-white'
                        : 'bg-slate-800 text-slate-300 hover:text-white'
                    }`}
                  >
                    {p.fps}
                  </button>
                ))}
              </div>
              <div className="w-px h-4 bg-slate-700" />
              <span className="text-[11px] font-semibold text-slate-400">Zvuk:</span>
              <div className="flex items-center gap-1">
                {(
                  [
                    ['none', 'Bez', VolumeX],
                    ['mic', 'Mikrofon', Mic],
                    ['system', 'Systém', Volume2],
                    ['both', 'Obojí', Volume2],
                  ] as Array<[VideoAudioMode, string, typeof Mic]>
                ).map(([m, label, Icon]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => handleUpdateVideoSettings({ audioMode: m })}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                      videoSettings.audioMode === m
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-800 text-slate-300 hover:text-white'
                    }`}
                  >
                    <Icon className="w-3 h-3" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Stručná nápověda podle režimu */}
          {mode === 'region' && (
            <div className="px-3 py-1 rounded-md bg-slate-900/85 border border-slate-800 text-[11px] text-slate-300 whitespace-nowrap">
              {videoModeEnabled
                ? `Táhněte myší pro výběr oblasti videa (${videoSettings.fps} fps) · Esc zruší`
                : 'Táhněte myší na libovolném monitoru pro výřez oblasti · Esc nebo pravý klik zruší'}
            </div>
          )}

          {/* Seznam otevřených oken v režimu Okno aplikace */}
          {mode === 'window' && (
            <div className="w-[480px] max-w-[92vw] rounded-xl bg-slate-900/96 border border-slate-700/90 shadow-2xl overflow-hidden text-slate-100">

              {/* Upozornění na dlouhé dokumenty a bezpečnostní pojistku 15 000 px */}
              {scrollWindowEnabled && (
                <div className="px-3.5 py-2.5 border-b border-amber-500/30 bg-amber-950/65 flex items-start gap-2.5 text-[11px] leading-relaxed text-amber-100">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <p>
                    <span className="font-semibold text-amber-200">
                      Pozor na velmi dlouhé dokumenty a webové stránky:
                    </span>{' '}
                    snímání se automaticky pozastaví na bezpečnostním limitu{' '}
                    <span className="font-mono tabular-nums font-semibold text-white">
                      15 000 px
                    </span>{' '}
                    (cca 12–15 obrazovek), kde zvolíte ukončení nebo pokračování. Pro okamžité
                    dokončení stiskněte{' '}
                    <span className="font-mono font-semibold text-white">Esc</span> nebo klikněte na
                    Dokončit.
                  </p>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-800">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={windowSearch}
                    onChange={(e) => setWindowSearch(e.target.value)}
                    placeholder="Hledat okno nebo aplikaci..."
                    className="w-full pl-8 pr-2.5 py-1.5 rounded-md bg-slate-950 border border-slate-800 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setShowWindowList((v) => !v)}
                  className="px-2.5 py-1.5 rounded-md text-[11px] font-medium text-slate-300 hover:text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {showWindowList ? 'Skrýt seznam' : `Seznam (${filteredAllWindows.length})`}
                </button>
              </div>

              {showWindowList && (
                <div className="max-h-64 overflow-y-auto divide-y divide-slate-800/80">
                  {filteredAllWindows.length === 0 ? (
                    <div className="px-4 py-6 text-center space-y-2">
                      <p className="text-xs text-slate-400">
                        {initData.windows.length === 0
                          ? 'Nebyla nalezena žádná otevřená (neminimalizovaná) okna jiných aplikací.'
                          : 'Žádné okno neodpovídá hledání.'}
                      </p>
                      <button
                        type="button"
                        onClick={() => handleModeChange('region')}
                        className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white cursor-pointer"
                      >
                        Přepnout na výběr oblasti
                      </button>
                    </div>
                  ) : (
                    filteredAllWindows.map((win) => {
                      const mon = initData.monitors.find((m) => m.id === win.monitorId);
                      const isHovered = hoveredWindowId === win.id;
                      return (
                        <button
                          key={win.id}
                          type="button"
                          disabled={isCommitting}
                          onMouseEnter={() => setHoveredWindowId(win.id)}
                          onMouseLeave={() => setHoveredWindowId(null)}
                          onClick={() => handleCommitWindow(win.id)}
                          className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                            isHovered ? 'bg-blue-600/20' : 'hover:bg-slate-800/75'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold text-white truncate">
                              {win.title}
                            </div>
                            <div className="text-[11px] text-slate-400 truncate">
                              <span>{win.appName}</span>
                              {mon && (
                                <>
                                  <span className="mx-1.5">·</span>
                                  <span>Monitor {mon.index}</span>
                                </>
                              )}
                            </div>
                          </div>
                          <span className="font-mono tabular-nums text-[11px] text-slate-400 whitespace-nowrap shrink-0">
                            {win.width}×{win.height}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}

          {errorText && (
            <div className="px-3 py-1.5 rounded-md bg-rose-950/95 border border-rose-600/50 text-xs text-rose-100 shadow-lg">
              {errorText}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
