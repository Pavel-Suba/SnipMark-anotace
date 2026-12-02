import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Download,
  Eraser,
  EyeOff,
  Highlighter,
  Loader2,
  MapPin,
  Minus,
  MousePointer2,
  Pencil,
  Plus,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { AnnotationShape, AnnotationTool } from '../types';
import {
  drawAnnotationShapesOnContext,
  findShapeAtPoint,
  getShapeBoundingBox,
} from '../services/annotationRenderer';
import { captureDomElement, downloadDataUrl } from '../services/captureService';

interface LivePageOverlayProps {
  targetElementRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onSendToEditor: (
    dataUrl: string,
    width: number,
    height: number,
    shapes: AnnotationShape[]
  ) => void;
  onNotify: (message: string, tone?: 'neutral' | 'success' | 'error') => void;
}

const LIVE_TOOLS: { id: AnnotationTool; label: string; icon: React.ReactNode }[] = [
  { id: 'select', label: 'Výběr', icon: <MousePointer2 className="w-4 h-4" /> },
  { id: 'arrow', label: 'Šipka', icon: <ArrowUpRight className="w-4 h-4" /> },
  { id: 'blur', label: 'Rozmazání', icon: <EyeOff className="w-4 h-4" /> },
  { id: 'rect', label: 'Obdélník', icon: <Square className="w-4 h-4" /> },
  { id: 'highlighter', label: 'Zvýrazňovač', icon: <Highlighter className="w-4 h-4" /> },
  { id: 'pen', label: 'Pero', icon: <Pencil className="w-4 h-4" /> },
  { id: 'pin', label: 'Bod', icon: <MapPin className="w-4 h-4" /> },
  { id: 'eraser', label: 'Guma', icon: <Eraser className="w-4 h-4" /> },
];

const COLORS = ['#ef4444', '#f97316', '#eab308', '#16a34a', '#2563eb', '#0f172a'];

/**
 * Živá průhledná anotační vrstva přímo nad DOMem cílové webové aplikace.
 * Používá dvouvrstvé rozmazání: živě na stránce přes CSS `backdrop-filter: blur(...)`
 * a při uložení/stažení zapeče reálné pixely screenshotu přes Canvas.
 */
export default function LivePageOverlay({
  targetElementRef,
  onClose,
  onSendToEditor,
  onNotify,
}: LivePageOverlayProps) {
  const [activeTool, setActiveTool] = useState<AnnotationTool>('blur');
  const [activeColor, setActiveColor] = useState<string>('#ef4444');
  const [shapes, setShapes] = useState<AnnotationShape[]>([]);
  const [draftShape, setDraftShape] = useState<AnnotationShape | null>(null);
  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);
  const [hoveredShapeId, setHoveredShapeId] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [layerSize, setLayerSize] = useState<{ width: number; height: number }>({
    width: 960,
    height: 600,
  });

  const [interactionMode, setInteractionMode] = useState<
    'none' | 'drawing' | 'moving' | 'moving_arrow_start' | 'moving_arrow_end' | 'erasing'
  >('none');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const origShapeRef = useRef<AnnotationShape | null>(null);

  const selectedShape = useMemo(
    () => shapes.find((s) => s.id === selectedShapeId) ?? null,
    [shapes, selectedShapeId]
  );

  // Sledování rozměru cílového DOM kontejneru
  useEffect(() => {
    const el = targetElementRef.current;
    if (!el) return;
    const sync = () => {
      setLayerSize({
        width: el.clientWidth,
        height: el.clientHeight,
      });
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [targetElementRef]);

  // Vykreslení průhledného plátna nad živou stránkou
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(layerSize.width * dpr));
    canvas.height = Math.max(1, Math.round(layerSize.height * dpr));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, layerSize.width, layerSize.height);
    const list = draftShape ? [...shapes, draftShape] : shapes;
    drawAnnotationShapesOnContext(ctx, list, selectedShapeId, { isLiveOverlay: true });
  }, [shapes, draftShape, selectedShapeId, layerSize]);

  const getCoords = (e: React.PointerEvent): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, e.clientY - rect.top)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const { x, y } = getCoords(e);
    dragStartRef.current = { x, y };

    if (activeTool === 'eraser') {
      setInteractionMode('erasing');
      const hit = findShapeAtPoint(shapes, x, y);
      if (hit) setShapes((prev) => prev.filter((s) => s.id !== hit.id));
      return;
    }

    // Při najetí na existující objekt ho lze rovnou uchopit a přesunout bez přepínání na Výběr
    const hit = findShapeAtPoint(shapes, x, y);
    if (hit) {
      setSelectedShapeId(hit.id);
      origShapeRef.current = structuredClone(hit);
      setInteractionMode('moving');
      return;
    }

    if (activeTool === 'select') {
      setSelectedShapeId(null);
      return;
    }

    setSelectedShapeId(null);

    if (activeTool === 'arrow') {
      setInteractionMode('drawing');
      setDraftShape({
        id: `live-arrow-${Date.now()}`,
        type: 'arrow',
        color: activeColor,
        strokeWidth: 4,
        scale: 1,
        x,
        y,
        arrowEndX: x,
        arrowEndY: y,
      });
      return;
    }

    if (activeTool === 'blur' || activeTool === 'rect') {
      setInteractionMode('drawing');
      setDraftShape({
        id: `live-${activeTool}-${Date.now()}`,
        type: activeTool,
        color: activeColor,
        strokeWidth: 3,
        scale: 1,
        x,
        y,
        width: 1,
        height: 1,
        ...(activeTool === 'blur' ? { blurRadius: 10, blurMode: 'gaussian' } : {}),
      });
      return;
    }

    if (activeTool === 'pen' || activeTool === 'highlighter') {
      setInteractionMode('drawing');
      setDraftShape({
        id: `live-${activeTool}-${Date.now()}`,
        type: activeTool,
        color: activeTool === 'highlighter' ? '#eab308' : activeColor,
        strokeWidth: activeTool === 'highlighter' ? 18 : 4,
        scale: 1,
        points: [{ x, y }],
      });
      return;
    }

    if (activeTool === 'pin') {
      const nextNum =
        shapes.reduce((m, s) => (s.type === 'pin' ? Math.max(m, s.pinNumber ?? 0) : m), 0) + 1;
      const pin: AnnotationShape = {
        id: `live-pin-${Date.now()}`,
        type: 'pin',
        color: activeColor,
        strokeWidth: 3,
        scale: 1,
        x,
        y,
        radius: 42,
        pinNumber: nextNum,
      };
      setShapes((prev) => [...prev, pin]);
      setSelectedShapeId(pin.id);
      setHoveredShapeId(pin.id);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = getCoords(e);
    if (interactionMode === 'none') {
      if (activeTool !== 'eraser') {
        const hit = findShapeAtPoint(shapes, x, y);
        const nextHoverId = hit ? hit.id : null;
        if (nextHoverId !== hoveredShapeId) {
          setHoveredShapeId(nextHoverId);
        }
      } else if (hoveredShapeId !== null) {
        setHoveredShapeId(null);
      }
      return;
    }
    const dx = x - dragStartRef.current.x;
    const dy = y - dragStartRef.current.y;

    if (interactionMode === 'erasing') {
      const hit = findShapeAtPoint(shapes, x, y);
      if (hit) setShapes((prev) => prev.filter((s) => s.id !== hit.id));
      return;
    }

    if (interactionMode === 'drawing' && draftShape) {
      if (draftShape.type === 'arrow') {
        setDraftShape({ ...draftShape, arrowEndX: x, arrowEndY: y });
      } else if (draftShape.type === 'blur' || draftShape.type === 'rect') {
        setDraftShape({
          ...draftShape,
          width: x - (draftShape.x ?? 0),
          height: y - (draftShape.y ?? 0),
        });
      } else if (draftShape.type === 'pen' || draftShape.type === 'highlighter') {
        setDraftShape({
          ...draftShape,
          points: [...(draftShape.points ?? []), { x, y }],
        });
      }
      return;
    }

    if (interactionMode === 'moving' && selectedShapeId && origShapeRef.current) {
      const orig = origShapeRef.current;
      setShapes((prev) =>
        prev.map((sh) => {
          if (sh.id !== selectedShapeId) return sh;
          if (sh.type === 'arrow') {
            return {
              ...sh,
              x: (orig.x ?? 0) + dx,
              y: (orig.y ?? 0) + dy,
              arrowEndX: (orig.arrowEndX ?? orig.x ?? 0) + dx,
              arrowEndY: (orig.arrowEndY ?? orig.y ?? 0) + dy,
            };
          }
          if (sh.type === 'pen' || sh.type === 'highlighter') {
            return {
              ...sh,
              points: (orig.points ?? []).map((p) => ({ x: p.x + dx, y: p.y + dy })),
            };
          }
          if (sh.type === 'pin' || sh.type === 'textbox') {
            return {
              ...sh,
              x: (orig.x ?? 0) + dx,
              y: (orig.y ?? 0) + dy,
              ...(typeof orig.arrowEndX === 'number' && typeof orig.arrowEndY === 'number'
                ? { arrowEndX: orig.arrowEndX + dx, arrowEndY: orig.arrowEndY + dy }
                : {}),
            };
          }
          return { ...sh, x: (orig.x ?? 0) + dx, y: (orig.y ?? 0) + dy };
        })
      );
      return;
    }

    if (interactionMode === 'moving_arrow_start' && selectedShapeId) {
      setShapes((prev) =>
        prev.map((sh) => (sh.id === selectedShapeId ? { ...sh, x, y } : sh))
      );
      return;
    }

    if (interactionMode === 'moving_arrow_end' && selectedShapeId) {
      setShapes((prev) =>
        prev.map((sh) =>
          sh.id === selectedShapeId ? { ...sh, arrowEndX: x, arrowEndY: y } : sh
        )
      );
    }
  };

  const handlePointerUp = () => {
    if (interactionMode === 'drawing' && draftShape) {
      let finalized = draftShape;
      if (draftShape.type === 'blur' || draftShape.type === 'rect') {
        const rawW = draftShape.width ?? 0;
        const rawH = draftShape.height ?? 0;
        if (Math.abs(rawW) < 8 && Math.abs(rawH) < 8) {
          setDraftShape(null);
          setInteractionMode('none');
          return;
        }
        finalized = {
          ...draftShape,
          x: rawW >= 0 ? draftShape.x ?? 0 : (draftShape.x ?? 0) + rawW,
          y: rawH >= 0 ? draftShape.y ?? 0 : (draftShape.y ?? 0) + rawH,
          width: Math.max(20, Math.abs(rawW)),
          height: Math.max(18, Math.abs(rawH)),
        };
      } else if (draftShape.type === 'arrow') {
        const x1 = draftShape.x ?? 0;
        const y1 = draftShape.y ?? 0;
        const x2 = draftShape.arrowEndX ?? x1;
        const y2 = draftShape.arrowEndY ?? y1;
        if (Math.hypot(x2 - x1, y2 - y1) < 8) {
          finalized = {
            ...draftShape,
            x: Math.max(8, x1 - 64),
            y: y1 + 38,
            arrowEndX: x1,
            arrowEndY: y1,
          };
        }
      }
      setShapes((prev) => [...prev, finalized]);
      setSelectedShapeId(finalized.id);
      setDraftShape(null);
    }
    setInteractionMode('none');
  };

  const bakeAndExport = async (mode: 'editor' | 'download') => {
    const el = targetElementRef.current;
    if (!el) return;
    setIsExporting(true);
    try {
      const captured = await captureDomElement(el);
      const scaleX = captured.width / Math.max(1, layerSize.width);
      const scaleY = captured.height / Math.max(1, layerSize.height);

      const scaledShapes: AnnotationShape[] = shapes.map((s) => ({
        ...s,
        strokeWidth: Math.round((s.strokeWidth || 4) * scaleX),
        ...(typeof s.x === 'number' ? { x: s.x * scaleX } : {}),
        ...(typeof s.y === 'number' ? { y: s.y * scaleY } : {}),
        ...(typeof s.width === 'number' ? { width: s.width * scaleX } : {}),
        ...(typeof s.height === 'number' ? { height: s.height * scaleY } : {}),
        ...(typeof s.arrowEndX === 'number' ? { arrowEndX: s.arrowEndX * scaleX } : {}),
        ...(typeof s.arrowEndY === 'number' ? { arrowEndY: s.arrowEndY * scaleY } : {}),
        ...(typeof s.radius === 'number' ? { radius: s.radius * scaleX } : {}),
        ...(s.points
          ? { points: s.points.map((p) => ({ x: p.x * scaleX, y: p.y * scaleY })) }
          : {}),
      }));

      if (mode === 'editor') {
        onSendToEditor(captured.dataUrl, captured.width, captured.height, scaledShapes);
        onClose();
        return;
      }

      // Přímé zapečení na canvas a stažení PNG
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = reject;
        img.src = captured.dataUrl;
      });
      const out = document.createElement('canvas');
      out.width = captured.width;
      out.height = captured.height;
      const ctx = out.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0);
        drawAnnotationShapesOnContext(ctx, scaledShapes, null, { isLiveOverlay: false });
        downloadDataUrl(out.toDataURL('image/png'), `snipmark-live-${Date.now()}.png`);
        onNotify('Živý výstřižek včetně rozmazání byl stažen jako PNG.', 'success');
      }
      out.width = 0;
      out.height = 0;
    } catch {
      onNotify('Nepodařilo se zachytit podkladovou vrstvu.', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const allBlurShapes = useMemo(
    () => [...shapes, ...(draftShape ? [draftShape] : [])].filter((s) => s.type === 'blur'),
    [shapes, draftShape]
  );

  return (
    <div
      data-annotation-ignore="true"
      className="absolute inset-0 z-30 select-none"
      aria-label="Živá anotační vrstva"
    >
      {/* Živé CSS backdrop-filter vrstvy pod průhledným plátnem */}
      {allBlurShapes.map((blurShape) => {
        const box = getShapeBoundingBox(blurShape);
        const radius = blurShape.blurRadius ?? 10;
        return (
          <div
            key={`live-blur-${blurShape.id}`}
            className="pointer-events-none absolute rounded-xs"
            style={{
              left: box.x,
              top: box.y,
              width: box.width,
              height: box.height,
              backdropFilter: `blur(${radius}px)`,
              WebkitBackdropFilter: `blur(${radius}px)`,
              backgroundColor: 'rgba(255, 255, 255, 0.08)',
            }}
          />
        );
      })}

      {/* Průhledné kreslicí plátno */}
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={() => {
          if (interactionMode === 'none') setHoveredShapeId(null);
        }}
        className="absolute inset-0 w-full h-full touch-none"
        style={{
          cursor:
            interactionMode === 'moving'
              ? 'grabbing'
              : activeTool === 'eraser'
              ? 'cell'
              : hoveredShapeId
              ? 'grab'
              : activeTool === 'select'
              ? 'default'
              : 'crosshair',
        }}
      />

      {/* Úchyty pro označenou šipku na živé vrstvě */}
      {selectedShape && selectedShape.type === 'arrow' && (() => {
        const x1 = selectedShape.x ?? 0;
        const y1 = selectedShape.y ?? 0;
        const x2 = selectedShape.arrowEndX ?? x1;
        const y2 = selectedShape.arrowEndY ?? y1;
        return (
          <>
            <div
              onPointerDown={(e) => {
                e.stopPropagation();
                canvasRef.current?.setPointerCapture(e.pointerId);
                setInteractionMode('moving_arrow_start');
              }}
              style={{ left: x1 - 8, top: y1 - 8 }}
              className="absolute z-40 w-4 h-4 rounded-full bg-white border-2 border-slate-900 shadow cursor-grab"
            />
            <div
              onPointerDown={(e) => {
                e.stopPropagation();
                canvasRef.current?.setPointerCapture(e.pointerId);
                setInteractionMode('moving_arrow_end');
              }}
              style={{ left: x2 - 9, top: y2 - 9 }}
              className="absolute z-40 w-[18px] h-[18px] rounded-full bg-amber-400 border-2 border-slate-900 shadow cursor-grab"
            />
          </>
        );
      })()}

      {/* Mini-lišta pro vybrané živé rozmazání nebo šipku */}
      {selectedShape && (() => {
        const box = getShapeBoundingBox(selectedShape);
        return (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              left: Math.max(80, Math.min(layerSize.width - 80, box.x + box.width / 2)),
              top: Math.max(64, box.y - 42),
            }}
            className="absolute z-40 -translate-x-1/2 bg-slate-900 text-white px-2 py-1 rounded-lg shadow-md border border-slate-700 flex items-center gap-1 whitespace-nowrap"
          >
            {selectedShape.type === 'blur' && (
              <button
                type="button"
                onClick={() => {
                  const cur = selectedShape.blurRadius ?? 10;
                  const next = cur <= 6 ? 10 : cur <= 10 ? 16 : 6;
                  setShapes((prev) =>
                    prev.map((s) => (s.id === selectedShape.id ? { ...s, blurRadius: next } : s))
                  );
                }}
                className="px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums bg-slate-800 hover:bg-slate-700 cursor-pointer"
              >
                Blur {selectedShape.blurRadius ?? 10}px
              </button>
            )}
            {selectedShape.type === 'arrow' && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    setShapes((prev) =>
                      prev.map((s) =>
                        s.id === selectedShape.id
                          ? { ...s, strokeWidth: Math.max(2, (s.strokeWidth || 4) - 1) }
                          : s
                      )
                    )
                  }
                  className="p-1 hover:bg-slate-800 rounded cursor-pointer"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <span className="text-[11px] font-mono tabular-nums px-1">
                  {selectedShape.strokeWidth || 4}px
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setShapes((prev) =>
                      prev.map((s) =>
                        s.id === selectedShape.id
                          ? { ...s, strokeWidth: Math.min(12, (s.strokeWidth || 4) + 1) }
                          : s
                      )
                    )
                  }
                  className="p-1 hover:bg-slate-800 rounded cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setShapes((prev) => prev.filter((s) => s.id !== selectedShape.id));
                setSelectedShapeId(null);
              }}
              className="p-1 text-rose-400 hover:text-rose-200 hover:bg-rose-600/30 rounded cursor-pointer"
              title="Smazat"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })()}

      {/* Plovoucí ovládací lišta živé vrstvy nahoře */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="absolute top-3 left-1/2 -translate-x-1/2 z-50 bg-slate-900 text-white px-3 py-2 rounded-xl shadow-lg border border-slate-700 flex items-center gap-2 flex-wrap max-w-[95%]"
      >
        <div className="flex items-center gap-1">
          {LIVE_TOOLS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTool(t.id)}
              title={t.label}
              className={`p-2 rounded-lg transition-colors cursor-pointer ${
                activeTool === t.id
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              {t.icon}
            </button>
          ))}
        </div>

        <div className="h-5 w-px bg-slate-700" />

        <div className="flex items-center gap-1">
          {COLORS.map((hex) => (
            <button
              key={hex}
              type="button"
              onClick={() => setActiveColor(hex)}
              className={`w-5 h-5 rounded-md border cursor-pointer ${
                activeColor === hex ? 'border-white ring-2 ring-blue-500' : 'border-slate-600'
              }`}
              style={{ backgroundColor: hex }}
              aria-label={`Barva ${hex}`}
            />
          ))}
        </div>

        <div className="h-5 w-px bg-slate-700" />

        <button
          type="button"
          disabled={isExporting}
          onClick={() => bakeAndExport('editor')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
        >
          {isExporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowRight className="w-3.5 h-3.5" />}
          Otevřít v editoru
        </button>

        <button
          type="button"
          disabled={isExporting}
          onClick={() => bakeAndExport('download')}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
        >
          <Download className="w-3.5 h-3.5" />
          PNG
        </button>

        <button
          type="button"
          onClick={onClose}
          title="Ukončit živou vrstvu"
          className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
