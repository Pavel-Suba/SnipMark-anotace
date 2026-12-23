import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Copy,
  Crop,
  Download,
  Eraser,
  EyeOff,
  GripVertical,
  Highlighter,
  Loader2,
  MapPin,
  Minus,
  MousePointer2,
  Pencil,
  Plus,
  Save,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  AnnotationShape,
  AnnotationTool,
  BlurStyleMode,
  CropRect,
  DEFAULT_PIN_RADIUS,
  ExportFormat,
  HostSaveResult,
  RectShapeKind,
} from '../types';
import {
  convertRectShapeKind,
  drawAnnotationShapesOnContext,
  exportAnnotatedCanvas,
  findShapeAtPoint,
  getRectLineEndpoints,
  getShapeBoundingBox,
  getTextBoxBlocks,
  getTextBoxPlainText,
} from '../services/annotationRenderer';
import {
  captureDomElement,
  copyDataUrlToClipboard,
  downloadDataUrl,
  getImageDimensions,
} from '../services/captureService';
import {
  estimateTextHeight,
  fitImageToTextBox,
  insertOrReplaceImageInBlocks,
  TextBoxInlineEditor,
  TextWithImageIcon,
} from './TextBoxRichOverlay';
import CompactPresetSlider from './CompactPresetSlider';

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
  hostSaveEnabled?: boolean;
  hostSaveLabel?: string;
  onHostSave?: (payload: {
    imageDataUrl: string;
    width: number;
    height: number;
    note: string;
  }) => Promise<HostSaveResult>;
}

const LIVE_TOOLS: { id: AnnotationTool; label: string; icon: React.ReactNode }[] = [
  { id: 'select', label: 'Výběr', icon: <MousePointer2 className="w-4 h-4" /> },
  { id: 'crop', label: 'Výřez oblasti', icon: <Crop className="w-4 h-4" /> },
  { id: 'arrow', label: 'Šipka', icon: <ArrowUpRight className="w-4 h-4" /> },
  { id: 'blur', label: 'Rozmazání', icon: <EyeOff className="w-4 h-4" /> },
  { id: 'rect', label: 'Obdélník', icon: <Square className="w-4 h-4" /> },
  { id: 'highlighter', label: 'Zvýrazňovač', icon: <Highlighter className="w-4 h-4" /> },
  { id: 'pen', label: 'Pero', icon: <Pencil className="w-4 h-4" /> },
  { id: 'textbox', label: 'Text (T)', icon: <TextWithImageIcon className="w-4 h-4" /> },
  { id: 'pin', label: 'Bod', icon: <MapPin className="w-4 h-4" /> },
  { id: 'eraser', label: 'Guma', icon: <Eraser className="w-4 h-4" /> },
];

const COLORS = ['#ef4444', '#f97316', '#eab308', '#16a34a', '#2563eb', '#0f172a'];
const BLUR_STEPS = [4, 8, 14];
const STROKE_PRESETS = [2, 4, 8];
const HIGHLIGHTER_PRESETS = [12, 18, 28];
const FONT_SIZE_PRESETS = [14, 18, 26];

const LIVE_SHAPE_KINDS: { id: RectShapeKind; label: string }[] = [
  { id: 'rect', label: 'Obdélník' },
  { id: 'ellipse', label: 'Elipsa' },
  { id: 'line', label: 'Čára' },
  { id: 'triangle', label: 'Trojúhelník' },
  { id: 'star', label: 'Hvězda' },
];

function renderLiveShapeIcon(kind: RectShapeKind, className = 'w-3.5 h-3.5') {
  switch (kind) {
    case 'rect':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" className={className} aria-hidden="true">
          <rect x="2.2" y="3.2" width="11.6" height="9.6" rx="1" />
        </svg>
      );
    case 'ellipse':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" className={className} aria-hidden="true">
          <ellipse cx="8" cy="8" rx="5.8" ry="4.6" />
        </svg>
      );
    case 'line':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" className={className} aria-hidden="true">
          <line x1="2.5" y1="12.5" x2="13.5" y2="3.5" />
        </svg>
      );
    case 'triangle':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" className={className} aria-hidden="true">
          <polygon points="8,2.4 13.8,13 2.2,13" />
        </svg>
      );
    case 'star':
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" className={className} aria-hidden="true">
          <polygon points="8,1.8 9.9,5.6 14.1,6.2 11,9.1 11.8,13.3 8,11.3 4.2,13.3 5,9.1 1.9,6.2 6.1,5.6" />
        </svg>
      );
  }
}

type InteractionMode =
  | 'none'
  | 'drawing'
  | 'cropping'
  | 'moving_crop'
  | 'moving'
  | 'resizing_se'
  | 'moving_arrow_start'
  | 'moving_arrow_end'
  | 'pulling_pin_arrow'
  | 'erasing';

/**
 * Živá průhledná anotační vrstva přímo nad DOMem cílové webové aplikace.
 * Nabízí přetažitelnou lištu, výřez oblasti, text s šipkou, změnu velikosti,
 * živé CSS rozmazání a okamžité zkopírování přes Ctrl+C, uložení nebo předání do editoru.
 */
export default function LivePageOverlay({
  targetElementRef,
  onClose,
  onSendToEditor,
  onNotify,
  hostSaveEnabled = false,
  hostSaveLabel = 'Uložit do aplikace',
  onHostSave,
}: LivePageOverlayProps) {
  const [activeTool, setActiveTool] = useState<AnnotationTool>('textbox');
  const [activeColor, setActiveColor] = useState<string>('#ef4444');
  const [activeShapeKind, setActiveShapeKind] = useState<RectShapeKind>('rect');
  const [activeFillColor, setActiveFillColor] = useState<string | null>(null);
  const [activeFillOpacity, setActiveFillOpacity] = useState<number>(0.25);
  const [activeLineArrowStart, setActiveLineArrowStart] = useState<boolean>(false);
  const [activeLineArrowEnd, setActiveLineArrowEnd] = useState<boolean>(false);
  const [activeBlurRadius, setActiveBlurRadius] = useState<number>(6);
  const [activeBlurMode, setActiveBlurMode] = useState<BlurStyleMode>('gaussian');
  const [activeStrokeWidth, setActiveStrokeWidth] = useState<number>(4);
  const [activeHighlighterWidth, setActiveHighlighterWidth] = useState<number>(18);
  const [activeFontSize, setActiveFontSize] = useState<number>(15);
  const [openSliderPopover, setOpenSliderPopover] = useState<
    'stroke' | 'highlighter' | 'blur' | 'font' | null
  >(null);
  const [shapes, setShapes] = useState<AnnotationShape[]>([]);
  const [draftShape, setDraftShape] = useState<AnnotationShape | null>(null);
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const [draftCrop, setDraftCrop] = useState<CropRect | null>(null);
  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);
  const [hoveredShapeId, setHoveredShapeId] = useState<string | null>(null);
  const [editingTextBoxId, setEditingTextBoxId] = useState<string | null>(null);
  const [saveFormat, setSaveFormat] = useState<ExportFormat>('image/png');
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [hostSavePopoverOpen, setHostSavePopoverOpen] = useState<boolean>(false);
  const [hostSaveNote, setHostSaveNote] = useState<string>('');
  const [hostSavePending, setHostSavePending] = useState<boolean>(false);
  const [hostSaveAction, setHostSaveAction] = useState<'save' | 'save-close' | null>(null);
  const [hostSaveError, setHostSaveError] = useState<string | null>(null);
  const [layerSize, setLayerSize] = useState<{ width: number; height: number }>({
    width: 960,
    height: 600,
  });
  const [toolbarPos, setToolbarPos] = useState<{ x: number; y: number } | null>(null);
  const [isDraggingToolbar, setIsDraggingToolbar] = useState<boolean>(false);

  const [interactionMode, setInteractionMode] = useState<InteractionMode>('none');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const hostSaveTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const origShapeRef = useRef<AnnotationShape | null>(null);
  const origCropRef = useRef<CropRect | null>(null);
  const historyRef = useRef<AnnotationShape[][]>([]);
  const shapesRef = useRef<AnnotationShape[]>(shapes);

  shapesRef.current = shapes;

  const selectedShape = useMemo(
    () => shapes.find((s) => s.id === selectedShapeId) ?? null,
    [shapes, selectedShapeId]
  );

  const editingTextBoxShape = useMemo(
    () =>
      editingTextBoxId
        ? shapes.find((s) => s.id === editingTextBoxId && s.type === 'textbox') ?? null
        : null,
    [shapes, editingTextBoxId]
  );

  const pushHistory = useCallback((snapshot?: AnnotationShape[]) => {
    const base = snapshot ?? shapesRef.current;
    historyRef.current.push(structuredClone(base));
    if (historyRef.current.length > 30) {
      historyRef.current.shift();
    }
  }, []);

  const clampToolbarPos = useCallback(
    (x: number, y: number): { x: number; y: number } => {
      const tbRect = toolbarRef.current?.getBoundingClientRect();
      const tbW = tbRect?.width || 560;
      const tbH = tbRect?.height || 46;
      return {
        x: Math.max(8, Math.min(Math.max(8, layerSize.width - tbW - 8), x)),
        y: Math.max(8, Math.min(Math.max(8, layerSize.height - tbH - 8), y)),
      };
    },
    [layerSize.width, layerSize.height]
  );

  // Sledování rozměru cílového DOM kontejneru
  useEffect(() => {
    const el = targetElementRef.current;
    if (!el) return;
    const sync = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setLayerSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    sync();
    let rafId = 0;
    const ro = new ResizeObserver(() => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        sync();
      });
    });
    ro.observe(el);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [targetElementRef]);

  // Zavření rozbalovacího posuvníku kliknutím mimo lištu
  useEffect(() => {
    if (!openSliderPopover) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest('[data-toolbar-popover]')) {
        return;
      }
      setOpenSliderPopover(null);
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [openSliderPopover]);

  // Udržení přetažené lišty uvnitř plochy při změně velikosti kontejneru
  useEffect(() => {
    if (!toolbarPos) return;
    setToolbarPos((prev) => (prev ? clampToolbarPos(prev.x, prev.y) : null));
  }, [layerSize.width, layerSize.height, clampToolbarPos]);

  // Vykreslení průhledného plátna nad živou stránkou (včetně rámečku výřezu)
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
    drawAnnotationShapesOnContext(ctx, list, selectedShapeId, {
      isLiveOverlay: true,
      editingTextBoxId,
    });

    const activeCrop = draftCrop ?? cropRect;
    if (activeCrop && activeCrop.width >= 4 && activeCrop.height >= 4) {
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.42)';
      ctx.beginPath();
      ctx.rect(0, 0, layerSize.width, layerSize.height);
      ctx.rect(activeCrop.x, activeCrop.y, activeCrop.width, activeCrop.height);
      ctx.fill('evenodd');

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.strokeRect(activeCrop.x, activeCrop.y, activeCrop.width, activeCrop.height);
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(activeCrop.x, activeCrop.y, activeCrop.width, activeCrop.height);
      ctx.setLineDash([]);

      const corners: [number, number][] = [
        [activeCrop.x, activeCrop.y],
        [activeCrop.x + activeCrop.width, activeCrop.y],
        [activeCrop.x, activeCrop.y + activeCrop.height],
        [activeCrop.x + activeCrop.width, activeCrop.y + activeCrop.height],
      ];
      ctx.fillStyle = '#2563eb';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      for (const [cx, cy] of corners) {
        ctx.fillRect(cx - 4, cy - 4, 8, 8);
        ctx.strokeRect(cx - 4, cy - 4, 8, 8);
      }

      const dimLabel = `${Math.round(activeCrop.width)} × ${Math.round(activeCrop.height)} px`;
      ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
      const textW = ctx.measureText(dimLabel).width + 14;
      const badgeX = Math.max(8, Math.min(layerSize.width - textW - 8, activeCrop.x));
      const badgeY =
        activeCrop.y >= 28 ? activeCrop.y - 24 : activeCrop.y + activeCrop.height + 6;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.fillRect(badgeX, badgeY, textW, 20);
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(dimLabel, badgeX + 7, badgeY + 10);
      ctx.restore();
    }
  }, [shapes, draftShape, cropRect, draftCrop, selectedShapeId, editingTextBoxId, layerSize]);

  const bakeAndExport = useCallback(
    async (
      mode: 'editor' | 'save' | 'copy' | 'host-save',
      noteOverride?: string,
      closeAfterSave = false
    ) => {
      const el = targetElementRef.current;
      if (!el || isExporting) return;
      setEditingTextBoxId(null);
      setIsExporting(true);
      if (mode === 'host-save') {
        setHostSavePending(true);
        setHostSaveAction(closeAfterSave ? 'save-close' : 'save');
        setHostSaveError(null);
      }
      try {
        const captured = await captureDomElement(el);
        const scaleX = captured.width / Math.max(1, layerSize.width);
        const scaleY = captured.height / Math.max(1, layerSize.height);
        const hasCrop = Boolean(cropRect && cropRect.width >= 6 && cropRect.height >= 6);
        const offsetX = hasCrop && cropRect ? cropRect.x : 0;
        const offsetY = hasCrop && cropRect ? cropRect.y : 0;

        const scaleShape = (s: AnnotationShape, shiftX: number, shiftY: number): AnnotationShape => ({
          ...s,
          strokeWidth: Math.round((s.strokeWidth || 4) * scaleX),
          ...(typeof s.x === 'number' ? { x: (s.x - shiftX) * scaleX } : {}),
          ...(typeof s.y === 'number' ? { y: (s.y - shiftY) * scaleY } : {}),
          ...(typeof s.width === 'number' ? { width: s.width * scaleX } : {}),
          ...(typeof s.height === 'number' ? { height: s.height * scaleY } : {}),
          ...(typeof s.arrowEndX === 'number' ? { arrowEndX: (s.arrowEndX - shiftX) * scaleX } : {}),
          ...(typeof s.arrowEndY === 'number' ? { arrowEndY: (s.arrowEndY - shiftY) * scaleY } : {}),
          ...(typeof s.radius === 'number' ? { radius: s.radius * scaleX } : {}),
          ...(typeof s.fontSize === 'number' ? { fontSize: Math.round(s.fontSize * scaleX) } : {}),
          ...(s.points
            ? {
                points: s.points.map((p) => ({
                  x: (p.x - shiftX) * scaleX,
                  y: (p.y - shiftY) * scaleY,
                })),
              }
            : {}),
        });

        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = reject;
          img.src = captured.dataUrl;
        });

        if (mode === 'editor') {
          let finalDataUrl = captured.dataUrl;
          let finalW = captured.width;
          let finalH = captured.height;

          if (hasCrop && cropRect) {
            const sx = Math.max(0, Math.round(cropRect.x * scaleX));
            const sy = Math.max(0, Math.round(cropRect.y * scaleY));
            const sw = Math.min(
              captured.width - sx,
              Math.max(10, Math.round(cropRect.width * scaleX))
            );
            const sh = Math.min(
              captured.height - sy,
              Math.max(10, Math.round(cropRect.height * scaleY))
            );
            const cropCanvas = document.createElement('canvas');
            cropCanvas.width = sw;
            cropCanvas.height = sh;
            const cCtx = cropCanvas.getContext('2d');
            if (cCtx) {
              cCtx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
              finalDataUrl = cropCanvas.toDataURL('image/png');
              finalW = sw;
              finalH = sh;
            }
            cropCanvas.width = 0;
            cropCanvas.height = 0;
          }

          const editorShapes = shapesRef.current.map((s) => scaleShape(s, offsetX, offsetY));
          onSendToEditor(finalDataUrl, finalW, finalH, editorShapes);
          onClose();
          return;
        }

        const scaledShapes = shapesRef.current.map((s) => scaleShape(s, 0, 0));
        const scaledCrop: CropRect | null =
          hasCrop && cropRect
            ? {
                x: cropRect.x * scaleX,
                y: cropRect.y * scaleY,
                width: cropRect.width * scaleX,
                height: cropRect.height * scaleY,
              }
            : null;

        const targetFormat: ExportFormat =
          mode === 'copy' || mode === 'host-save' ? 'image/png' : saveFormat;
        const outUrl = exportAnnotatedCanvas(img, scaledShapes, scaledCrop, targetFormat, 0.92);

        if (mode === 'host-save') {
          if (!onHostSave) return;
          const dims = await getImageDimensions(outUrl).catch(() => ({
            width: captured.width,
            height: captured.height,
          }));
          const res = await onHostSave({
            imageDataUrl: outUrl,
            width: dims.width,
            height: dims.height,
            note: (noteOverride ?? hostSaveNote).trim(),
          });
          if (res.ok) {
            setHostSaveNote('');
            setHostSavePopoverOpen(false);
            onNotify('Uloženo do aplikace.', 'success');
            if (closeAfterSave) {
              onClose();
            }
          } else {
            const errMsg = res.error || 'Uložení do aplikace se nezdařilo.';
            setHostSaveError(errMsg);
            onNotify(errMsg, 'error');
          }
          return;
        }

        if (mode === 'copy') {
          const copied = await copyDataUrlToClipboard(outUrl, false);
          if (copied) {
            onNotify('Živý výstřižek byl zkopírován do schránky (Ctrl+C).', 'success');
          } else {
            onNotify('Prohlížeč nepovolil automatický zápis do schránky.', 'error');
          }
          return;
        }

        const ext = saveFormat === 'image/jpeg' ? 'jpg' : 'png';
        downloadDataUrl(outUrl, `snipmark-live-${Date.now()}.${ext}`);
        onNotify(`Živý výstřižek byl uložen jako ${ext.toUpperCase()}.`, 'success');
      } catch {
        const errMsg = 'Nepodařilo se zachytit podkladovou vrstvu.';
        if (mode === 'host-save') setHostSaveError(errMsg);
        onNotify(errMsg, 'error');
      } finally {
        setIsExporting(false);
        if (mode === 'host-save') {
          setHostSavePending(false);
          setHostSaveAction(null);
        }
      }
    },
    [
      targetElementRef,
      isExporting,
      layerSize.width,
      layerSize.height,
      cropRect,
      saveFormat,
      onSendToEditor,
      onClose,
      onNotify,
      onHostSave,
      hostSaveNote,
    ]
  );

  const handleOpenHostSavePopover = () => {
    setEditingTextBoxId(null);
    if (hostSavePopoverOpen) {
      if (!hostSavePending) setHostSavePopoverOpen(false);
      return;
    }
    setHostSaveError(null);
    setHostSavePopoverOpen(true);
    setTimeout(() => {
      hostSaveTextareaRef.current?.focus();
    }, 20);
  };

  // Klávesové zkratky pro živou vrstvu (Ctrl+C, Ctrl+Z, Delete, Esc)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase() ?? '';
      const isInput = tag === 'input' || tag === 'textarea' || Boolean(target?.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !isInput) {
        e.preventDefault();
        bakeAndExport('copy');
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !isInput) {
        e.preventDefault();
        const prev = historyRef.current.pop();
        if (prev) {
          setShapes(prev);
          setSelectedShapeId(null);
        }
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && !isInput && selectedShapeId) {
        e.preventDefault();
        pushHistory();
        if (editingTextBoxId === selectedShapeId) {
          setEditingTextBoxId(null);
        }
        setShapes((prev) => prev.filter((s) => s.id !== selectedShapeId));
        setSelectedShapeId(null);
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        if (openSliderPopover) {
          setOpenSliderPopover(null);
        } else if (hostSavePopoverOpen) {
          if (!hostSavePending) setHostSavePopoverOpen(false);
        } else if (editingTextBoxId) {
          setEditingTextBoxId(null);
        } else if (cropRect && activeTool === 'crop') {
          setCropRect(null);
        } else {
          onClose();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    bakeAndExport,
    selectedShapeId,
    editingTextBoxId,
    cropRect,
    activeTool,
    pushHistory,
    onClose,
    hostSavePopoverOpen,
    hostSavePending,
    openSliderPopover,
  ]);

  const getCoords = (e: React.PointerEvent): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, e.clientY - rect.top)),
    };
  };

  const handleToolbarDragStart = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !toolbarRef.current) return;
    e.preventDefault();
    e.stopPropagation();

    const tbRect = toolbarRef.current.getBoundingClientRect();
    const containerRect = canvasRef.current?.getBoundingClientRect();
    const baseLeft = containerRect ? tbRect.left - containerRect.left : tbRect.left;
    const baseTop = containerRect ? tbRect.top - containerRect.top : tbRect.top;

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    setToolbarPos({ x: baseLeft, y: baseTop });
    setIsDraggingToolbar(true);

    const onMove = (ev: PointerEvent) => {
      const next = clampToolbarPos(
        baseLeft + (ev.clientX - startClientX),
        baseTop + (ev.clientY - startClientY)
      );
      setToolbarPos(next);
    };

    const onUp = () => {
      setIsDraggingToolbar(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = findShapeAtPoint(shapes, x, y);
    if (hit && hit.type === 'textbox') {
      setSelectedShapeId(hit.id);
      setEditingTextBoxId(hit.id);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    if (editingTextBoxId) {
      setEditingTextBoxId(null);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    const { x, y } = getCoords(e);
    dragStartRef.current = { x, y };

    if (activeTool === 'crop') {
      if (
        cropRect &&
        x >= cropRect.x &&
        x <= cropRect.x + cropRect.width &&
        y >= cropRect.y &&
        y <= cropRect.y + cropRect.height
      ) {
        origCropRef.current = { ...cropRect };
        setInteractionMode('moving_crop');
      } else {
        setDraftCrop({ x, y, width: 1, height: 1 });
        setInteractionMode('cropping');
      }
      return;
    }

    if (activeTool === 'eraser') {
      setInteractionMode('erasing');
      const hit = findShapeAtPoint(shapes, x, y);
      if (hit) {
        pushHistory();
        setShapes((prev) => prev.filter((s) => s.id !== hit.id));
        if (selectedShapeId === hit.id) setSelectedShapeId(null);
      }
      return;
    }

    // Při kliknutí na existující objekt ho lze rovnou uchopit a přesunout
    const hit = findShapeAtPoint(shapes, x, y);
    if (hit) {
      pushHistory();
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
    pushHistory();

    if (activeTool === 'arrow') {
      setInteractionMode('drawing');
      setDraftShape({
        id: `live-arrow-${Date.now()}`,
        type: 'arrow',
        color: activeColor,
        strokeWidth: activeStrokeWidth,
        scale: 1,
        x,
        y,
        arrowEndX: x,
        arrowEndY: y,
      });
      return;
    }

    if (activeTool === 'blur' || activeTool === 'rect' || activeTool === 'textbox') {
      setInteractionMode('drawing');
      const isLine = activeTool === 'rect' && activeShapeKind === 'line';
      setDraftShape({
        id: `live-${activeTool}-${Date.now()}`,
        type: activeTool,
        color: activeColor,
        strokeWidth: activeTool === 'textbox' ? 2.5 : activeStrokeWidth,
        scale: 1,
        x,
        y,
        ...(isLine
          ? {
              shapeKind: 'line',
              arrowEndX: x,
              arrowEndY: y,
              lineArrowStart: activeLineArrowStart,
              lineArrowEnd: activeLineArrowEnd,
            }
          : {
              width: 1,
              height: 1,
              ...(activeTool === 'rect'
                ? {
                    shapeKind: activeShapeKind,
                    fillColor: activeFillColor,
                    fillOpacity: activeFillOpacity,
                  }
                : {}),
            }),
        ...(activeTool === 'blur' ? { blurRadius: activeBlurRadius, blurMode: activeBlurMode } : {}),
        ...(activeTool === 'textbox'
          ? {
              text: '',
              fontSize: activeFontSize,
              blocks: [{ id: `tb-${Date.now()}`, kind: 'text', text: '' }],
            }
          : {}),
      });
      return;
    }

    if (activeTool === 'pen' || activeTool === 'highlighter') {
      setInteractionMode('drawing');
      setDraftShape({
        id: `live-${activeTool}-${Date.now()}`,
        type: activeTool,
        color:
          activeTool === 'highlighter'
            ? activeColor === '#0f172a'
              ? '#eab308'
              : activeColor
            : activeColor,
        strokeWidth: activeTool === 'highlighter' ? activeHighlighterWidth : activeStrokeWidth,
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
        radius: DEFAULT_PIN_RADIUS,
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
      if (activeTool !== 'eraser' && activeTool !== 'crop') {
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

    if (interactionMode === 'cropping') {
      setDraftCrop({
        x: Math.min(dragStartRef.current.x, x),
        y: Math.min(dragStartRef.current.y, y),
        width: Math.abs(x - dragStartRef.current.x),
        height: Math.abs(y - dragStartRef.current.y),
      });
      return;
    }

    if (interactionMode === 'moving_crop' && origCropRef.current) {
      const oc = origCropRef.current;
      setCropRect({
        x: Math.max(0, Math.min(layerSize.width - oc.width, oc.x + dx)),
        y: Math.max(0, Math.min(layerSize.height - oc.height, oc.y + dy)),
        width: oc.width,
        height: oc.height,
      });
      return;
    }

    if (interactionMode === 'erasing') {
      const hit = findShapeAtPoint(shapes, x, y);
      if (hit) setShapes((prev) => prev.filter((s) => s.id !== hit.id));
      return;
    }

    if (interactionMode === 'drawing' && draftShape) {
      if (
        draftShape.type === 'arrow' ||
        (draftShape.type === 'rect' && draftShape.shapeKind === 'line')
      ) {
        setDraftShape({ ...draftShape, arrowEndX: x, arrowEndY: y });
      } else if (
        draftShape.type === 'blur' ||
        draftShape.type === 'rect' ||
        draftShape.type === 'textbox'
      ) {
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
          if (sh.type === 'arrow' || (sh.type === 'rect' && sh.shapeKind === 'line')) {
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

    if (interactionMode === 'resizing_se' && selectedShapeId && origShapeRef.current) {
      const orig = origShapeRef.current;
      setShapes((prev) =>
        prev.map((sh) => {
          if (sh.id !== selectedShapeId) return sh;
          if (sh.type === 'pin') {
            return {
              ...sh,
              radius: Math.round(
                Math.max(11, Math.min(80, (orig.radius ?? DEFAULT_PIN_RADIUS) + (dx + dy) / 2))
              ),
            };
          }
          const minW = sh.type === 'textbox' ? 100 : 20;
          const minH = sh.type === 'textbox' ? 40 : 18;
          return {
            ...sh,
            width: Math.max(minW, (orig.width ?? 60) + dx),
            height: Math.max(minH, (orig.height ?? 40) + dy),
          };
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

    if (
      (interactionMode === 'moving_arrow_end' || interactionMode === 'pulling_pin_arrow') &&
      selectedShapeId
    ) {
      setShapes((prev) =>
        prev.map((sh) =>
          sh.id === selectedShapeId ? { ...sh, arrowEndX: x, arrowEndY: y } : sh
        )
      );
    }
  };

  const handlePointerUp = () => {
    if (interactionMode === 'cropping' && draftCrop) {
      if (draftCrop.width >= 12 && draftCrop.height >= 12) {
        setCropRect(draftCrop);
        onNotify('Výřez nastaven — zkopírujte přes Ctrl+C, uložte nebo otevřete v editoru.');
      }
      setDraftCrop(null);
      setInteractionMode('none');
      return;
    }

    if (interactionMode === 'drawing' && draftShape) {
      let finalized = draftShape;
      if (draftShape.type === 'rect' && draftShape.shapeKind === 'line') {
        const x1 = draftShape.x ?? 0;
        const y1 = draftShape.y ?? 0;
        const x2 = draftShape.arrowEndX ?? x1;
        const y2 = draftShape.arrowEndY ?? y1;
        if (Math.hypot(x2 - x1, y2 - y1) < 8) {
          finalized = {
            ...draftShape,
            x: Math.max(8, x1 - 50),
            y: y1,
            arrowEndX: Math.min(layerSize.width - 8, x1 + 50),
            arrowEndY: y1,
          };
        }
      } else if (
        draftShape.type === 'blur' ||
        draftShape.type === 'rect' ||
        draftShape.type === 'textbox'
      ) {
        const rawW = draftShape.width ?? 0;
        const rawH = draftShape.height ?? 0;
        const isQuickTextClick =
          draftShape.type === 'textbox' && Math.abs(rawW) < 18 && Math.abs(rawH) < 18;

        if (draftShape.type !== 'textbox' && Math.abs(rawW) < 8 && Math.abs(rawH) < 8) {
          setDraftShape(null);
          setInteractionMode('none');
          return;
        }

        finalized = {
          ...draftShape,
          x: isQuickTextClick
            ? draftShape.x ?? 0
            : rawW >= 0
            ? draftShape.x ?? 0
            : (draftShape.x ?? 0) + rawW,
          y: isQuickTextClick
            ? draftShape.y ?? 0
            : rawH >= 0
            ? draftShape.y ?? 0
            : (draftShape.y ?? 0) + rawH,
          width: isQuickTextClick
            ? 220
            : Math.max(draftShape.type === 'textbox' ? 110 : 20, Math.abs(rawW)),
          height: isQuickTextClick
            ? 58
            : Math.max(draftShape.type === 'textbox' ? 42 : 18, Math.abs(rawH)),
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
      setInteractionMode('none');
      origShapeRef.current = null;
      origCropRef.current = null;
      if (finalized.type === 'textbox') {
        setEditingTextBoxId(finalized.id);
      }
      return;
    }

    setInteractionMode('none');
    origShapeRef.current = null;
    origCropRef.current = null;
  };

  const handlePasteImageIntoLiveTextBox = (
    shapeId: string,
    file: File,
    targetTextBlockId?: string,
    cursorOffset?: number
  ) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result ?? '');
      if (!dataUrl) return;
      const img = new Image();
      img.onload = () => {
        const targetShape = shapesRef.current.find((s) => s.id === shapeId);
        if (!targetShape) return;
        const box = getShapeBoundingBox(targetShape);
        const blocks = getTextBoxBlocks(targetShape);
        const existingTextH = blocks
          .filter((b): b is Extract<(typeof blocks)[number], { kind: 'text' }> => b.kind === 'text')
          .reduce(
            (sum, b) => sum + estimateTextHeight(b.text, box.width, targetShape.fontSize ?? 15),
            0
          );
        const fitted = fitImageToTextBox(
          img.naturalWidth,
          img.naturalHeight,
          Math.max(220, box.width),
          Math.max(180, box.height + 120),
          existingTextH
        );
        const nextBlocks = insertOrReplaceImageInBlocks(
          blocks,
          {
            id: `tb-img-${Date.now()}`,
            kind: 'image',
            dataUrl,
            naturalWidth: img.naturalWidth,
            naturalHeight: img.naturalHeight,
            displayWidth: fitted.displayWidth,
            displayHeight: fitted.displayHeight,
          },
          targetTextBlockId,
          cursorOffset
        );
        pushHistory();
        setShapes((prev) =>
          prev.map((s) =>
            s.id === shapeId
              ? {
                  ...s,
                  width: Math.max(s.width ?? 220, fitted.displayWidth + 24),
                  height: Math.max(s.height ?? 120, existingTextH + fitted.displayHeight + 24),
                  blocks: nextBlocks,
                }
              : s
          )
        );
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  };

  const allBlurShapes = useMemo(
    () => [...shapes, ...(draftShape ? [draftShape] : [])].filter((s) => s.type === 'blur'),
    [shapes, draftShape]
  );

  const selectedBox = selectedShape ? getShapeBoundingBox(selectedShape) : null;

  return (
    <div
      data-annotation-ignore="true"
      className="absolute inset-0 z-30 select-none"
      aria-label="Živá anotační vrstva"
    >
      {/* Živé CSS backdrop-filter vrstvy pod průhledným plátnem */}
      {allBlurShapes.map((blurShape) => {
        const box = getShapeBoundingBox(blurShape);
        const radius = blurShape.blurRadius ?? 6;
        const isPixelate = blurShape.blurMode === 'pixelate';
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
              backgroundColor: isPixelate ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.08)',
            }}
          />
        );
      })}

      {/* Průhledné kreslicí plátno */}
      <canvas
        ref={canvasRef}
        onDoubleClick={handleDoubleClick}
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
              : hoveredShapeId && activeTool !== 'crop'
              ? 'grab'
              : activeTool === 'select'
              ? 'default'
              : 'crosshair',
        }}
      />

      {/* Inline editor textu pro vybrané Textové pole */}
      {editingTextBoxShape && (
        <TextBoxInlineEditor
          shape={editingTextBoxShape}
          zoom={1}
          isCropModalOpen={false}
          isContextMenuOpen={false}
          onUpdateShape={(patch, shouldPush) => {
            if (shouldPush) pushHistory();
            setShapes((prev) =>
              prev.map((s) => (s.id === editingTextBoxShape.id ? { ...s, ...patch } : s))
            );
          }}
          onPasteImageIntoBlock={(file, targetBlockId, cursorOffset) =>
            handlePasteImageIntoLiveTextBox(
              editingTextBoxShape.id,
              file,
              targetBlockId,
              cursorOffset
            )
          }
          onOpenContextMenu={() => {
            // Na živé vrstvě se obrázek vkládá přímo přes Ctrl+V do textového pole
          }}
          onOpenCropModal={() => {
            onNotify('Ořez vloženého obrázku v textu je dostupný v plném editoru.');
          }}
          onClose={() => setEditingTextBoxId(null)}
        />
      )}

      {/* Úchyty pro označenou šipku nebo čáru */}
      {selectedShape &&
        (selectedShape.type === 'arrow' ||
          (selectedShape.type === 'rect' && selectedShape.shapeKind === 'line')) &&
        (() => {
          const pts =
            selectedShape.type === 'rect'
              ? getRectLineEndpoints(selectedShape)
              : {
                  x1: selectedShape.x ?? 0,
                  y1: selectedShape.y ?? 0,
                  x2: selectedShape.arrowEndX ?? selectedShape.x ?? 0,
                  y2: selectedShape.arrowEndY ?? selectedShape.y ?? 0,
                };
          return (
            <>
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  pushHistory();
                  canvasRef.current?.setPointerCapture(e.pointerId);
                  setInteractionMode('moving_arrow_start');
                }}
                title={selectedShape.type === 'arrow' ? 'Tažením posunete začátek šipky' : 'Tažením posunete začátek čáry'}
                style={{ left: pts.x1 - 8, top: pts.y1 - 8 }}
                className="absolute z-40 w-4 h-4 rounded-full bg-white border-2 border-slate-900 shadow cursor-grab"
              />
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  pushHistory();
                  canvasRef.current?.setPointerCapture(e.pointerId);
                  setInteractionMode('moving_arrow_end');
                }}
                title={selectedShape.type === 'arrow' ? 'Tažením namíříte hrot šipky' : 'Tažením posunete konec čáry'}
                style={{ left: pts.x2 - 9, top: pts.y2 - 9 }}
                className="absolute z-40 w-[18px] h-[18px] rounded-full bg-amber-400 border-2 border-slate-900 shadow cursor-grab"
              />
            </>
          );
        })()}

      {/* Rohový resize úchyt (zvětšení / zmenšení) pro blur, plošný tvar, textové pole a bod */}
      {selectedShape &&
        selectedBox &&
        (selectedShape.type === 'blur' ||
          (selectedShape.type === 'rect' && selectedShape.shapeKind !== 'line') ||
          selectedShape.type === 'textbox' ||
          selectedShape.type === 'pin') && (
          <div
            data-textbox-floating="true"
            onPointerDown={(e) => {
              e.stopPropagation();
              pushHistory();
              origShapeRef.current = structuredClone(selectedShape);
              dragStartRef.current = getCoords(e);
              canvasRef.current?.setPointerCapture(e.pointerId);
              setInteractionMode('resizing_se');
            }}
            title="Tažením zvětšíte nebo zmenšíte"
            style={{
              left: selectedBox.x + selectedBox.width - 7,
              top: selectedBox.y + selectedBox.height - 7,
            }}
            className="absolute z-40 w-3.5 h-3.5 rounded-xs bg-white border-2 border-blue-600 shadow cursor-nwse-resize"
          />
        )}

      {/* Zlatý úchyt pro vypuštění směrového paprsku se šipkou z bodu nebo textového pole */}
      {selectedShape &&
        selectedBox &&
        (selectedShape.type === 'pin' || selectedShape.type === 'textbox') &&
        (() => {
          const defX =
            selectedShape.type === 'pin'
              ? (selectedShape.x ?? 0) + (selectedShape.radius ?? DEFAULT_PIN_RADIUS) + 14
              : selectedBox.x + selectedBox.width + 14;
          const defY =
            selectedShape.type === 'pin'
              ? selectedShape.y ?? 0
              : selectedBox.y + selectedBox.height / 2;
          const rayX = selectedShape.arrowEndX ?? defX;
          const rayY = selectedShape.arrowEndY ?? defY;
          return (
            <div
              data-textbox-floating="true"
              onPointerDown={(e) => {
                e.stopPropagation();
                pushHistory();
                canvasRef.current?.setPointerCapture(e.pointerId);
                setInteractionMode('pulling_pin_arrow');
              }}
              title={
                selectedShape.type === 'pin'
                  ? 'Tažením vypustíte paprsek se šipkou z bodu'
                  : 'Tažením vypustíte paprsek se šipkou z textového pole'
              }
              style={{ left: rayX - 8, top: rayY - 8 }}
              className="absolute z-40 w-4 h-4 rounded-full bg-amber-400 border-2 border-slate-900 shadow cursor-grab"
            />
          );
        })()}

      {/* Kontextová mini-lišta nad vybraným prvkem */}
      {selectedShape && selectedBox && (
        <div
          data-textbox-floating="true"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            left: Math.max(
              selectedShape.type === 'rect' ? 190 : 110,
              Math.min(
                layerSize.width - (selectedShape.type === 'rect' ? 190 : 110),
                selectedBox.x + selectedBox.width / 2
              )
            ),
            top:
              selectedBox.y >= 54
                ? selectedBox.y - 42
                : Math.min(layerSize.height - 46, selectedBox.y + selectedBox.height + 10),
          }}
          className="absolute z-40 -translate-x-1/2 bg-slate-900 text-white px-2 py-1 rounded-lg shadow-md border border-slate-700 flex items-center gap-1 whitespace-nowrap"
        >
          {selectedShape.type === 'blur' && (
            <>
              <button
                type="button"
                onClick={() => {
                  pushHistory();
                  setShapes((prev) =>
                    prev.map((s) =>
                      s.id === selectedShape.id
                        ? {
                            ...s,
                            blurMode: (s.blurMode ?? 'gaussian') === 'gaussian' ? 'pixelate' : 'gaussian',
                          }
                        : s
                    )
                  );
                }}
                className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-slate-800 hover:bg-slate-700 cursor-pointer"
              >
                {(selectedShape.blurMode ?? 'gaussian') === 'gaussian' ? 'Rozmazání' : 'Mozaika'}
              </button>
              <button
                type="button"
                onClick={() => {
                  pushHistory();
                  const cur = selectedShape.blurRadius ?? 6;
                  const idx = BLUR_STEPS.indexOf(cur);
                  const next = BLUR_STEPS[(idx + 1) % BLUR_STEPS.length];
                  setActiveBlurRadius(next);
                  setShapes((prev) =>
                    prev.map((s) => (s.id === selectedShape.id ? { ...s, blurRadius: next } : s))
                  );
                }}
                className="px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums bg-slate-800 hover:bg-slate-700 cursor-pointer"
              >
                {selectedShape.blurRadius ?? 6}px
              </button>
            </>
          )}

          {selectedShape.type === 'rect' && (() => {
            const curKind = selectedShape.shapeKind ?? 'rect';
            const curFill = selectedShape.fillColor ?? null;
            const curOpacity = selectedShape.fillOpacity ?? 0.25;
            return (
              <>
                {LIVE_SHAPE_KINDS.map((opt) => (
                  <button
                    key={`live-mini-shape-${opt.id}`}
                    type="button"
                    title={`Změnit tvar na: ${opt.label}`}
                    onClick={() => {
                      pushHistory();
                      setActiveShapeKind(opt.id);
                      setShapes((prev) =>
                        prev.map((s) =>
                          s.id === selectedShape.id ? convertRectShapeKind(s, opt.id) : s
                        )
                      );
                    }}
                    className={`p-1 rounded cursor-pointer ${
                      curKind === opt.id
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                    }`}
                  >
                    {renderLiveShapeIcon(opt.id)}
                  </button>
                ))}
                <div className="h-3.5 w-px bg-slate-700 mx-0.5" />
                {curKind === 'line' ? (
                  <>
                    <button
                      type="button"
                      title="Šipka vlevo"
                      onClick={() => {
                        pushHistory();
                        const next = !selectedShape.lineArrowStart;
                        setActiveLineArrowStart(next);
                        setShapes((prev) =>
                          prev.map((s) =>
                            s.id === selectedShape.id ? { ...s, lineArrowStart: next } : s
                          )
                        );
                      }}
                      className={`px-1.5 py-0.5 rounded text-[11px] font-medium cursor-pointer ${
                        selectedShape.lineArrowStart
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      ←
                    </button>
                    <button
                      type="button"
                      title="Šipka vpravo"
                      onClick={() => {
                        pushHistory();
                        const next = !selectedShape.lineArrowEnd;
                        setActiveLineArrowEnd(next);
                        setShapes((prev) =>
                          prev.map((s) =>
                            s.id === selectedShape.id ? { ...s, lineArrowEnd: next } : s
                          )
                        );
                      }}
                      className={`px-1.5 py-0.5 rounded text-[11px] font-medium cursor-pointer ${
                        selectedShape.lineArrowEnd
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      →
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      title="Bez výplně"
                      onClick={() => {
                        pushHistory();
                        setActiveFillColor(null);
                        setShapes((prev) =>
                          prev.map((s) =>
                            s.id === selectedShape.id ? { ...s, fillColor: null } : s
                          )
                        );
                      }}
                      className={`w-4 h-4 rounded-xs border flex items-center justify-center cursor-pointer ${
                        !curFill ? 'border-white bg-slate-700' : 'border-slate-600 bg-slate-800'
                      }`}
                    >
                      <span className="block w-3 h-[1.5px] bg-rose-400 -rotate-45" />
                    </button>
                    {COLORS.map((hex) => (
                      <button
                        key={`live-mini-fill-${hex}`}
                        type="button"
                        title={`Výplň ${hex}`}
                        onClick={() => {
                          pushHistory();
                          const nextOp = curOpacity > 0 ? curOpacity : 0.25;
                          setActiveFillColor(hex);
                          setActiveFillOpacity(nextOp);
                          setShapes((prev) =>
                            prev.map((s) =>
                              s.id === selectedShape.id
                                ? { ...s, fillColor: hex, fillOpacity: nextOp }
                                : s
                            )
                          );
                        }}
                        style={{ backgroundColor: hex }}
                        className={`w-3.5 h-3.5 rounded-xs border cursor-pointer ${
                          curFill === hex ? 'border-white ring-1 ring-blue-400' : 'border-slate-600'
                        }`}
                      />
                    ))}
                    {curFill && (
                      <div className="flex items-center gap-0.5 ml-0.5">
                        <button
                          type="button"
                          title="Snížit krytí výplně"
                          onClick={() => {
                            pushHistory();
                            const nextOp = Math.max(0.1, Math.round((curOpacity - 0.15) * 100) / 100);
                            setActiveFillOpacity(nextOp);
                            setShapes((prev) =>
                              prev.map((s) =>
                                s.id === selectedShape.id ? { ...s, fillOpacity: nextOp } : s
                              )
                            );
                          }}
                          className="p-0.5 hover:bg-slate-800 rounded cursor-pointer"
                        >
                          <Minus className="w-2.5 h-2.5" />
                        </button>
                        <span className="text-[10px] font-mono tabular-nums">
                          {Math.round(curOpacity * 100)}%
                        </span>
                        <button
                          type="button"
                          title="Zvýšit krytí výplně"
                          onClick={() => {
                            pushHistory();
                            const nextOp = Math.min(1, Math.round((curOpacity + 0.15) * 100) / 100);
                            setActiveFillOpacity(nextOp);
                            setShapes((prev) =>
                              prev.map((s) =>
                                s.id === selectedShape.id ? { ...s, fillOpacity: nextOp } : s
                              )
                            );
                          }}
                          className="p-0.5 hover:bg-slate-800 rounded cursor-pointer"
                        >
                          <Plus className="w-2.5 h-2.5" />
                        </button>
                      </div>
                    )}
                  </>
                )}
                <div className="h-3.5 w-px bg-slate-700 mx-0.5" />
              </>
            );
          })()}

          {(selectedShape.type === 'arrow' ||
            selectedShape.type === 'rect' ||
            selectedShape.type === 'pen' ||
            selectedShape.type === 'highlighter') &&
            (() => {
              const defW =
                selectedShape.type === 'highlighter'
                  ? 18
                  : selectedShape.type === 'rect'
                  ? 3
                  : 4;
              const minW = selectedShape.type === 'highlighter' ? 8 : 1;
              const maxW = selectedShape.type === 'highlighter' ? 48 : 20;
              const stepW = selectedShape.type === 'highlighter' ? 2 : 1;
              return (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      pushHistory();
                      setShapes((prev) =>
                        prev.map((s) =>
                          s.id === selectedShape.id
                            ? { ...s, strokeWidth: Math.max(minW, (s.strokeWidth || defW) - stepW) }
                            : s
                        )
                      );
                    }}
                    className="p-1 hover:bg-slate-800 rounded cursor-pointer"
                    title="Zmenšit tloušťku"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <span className="text-[11px] font-mono tabular-nums px-1">
                    {selectedShape.strokeWidth || defW}px
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      pushHistory();
                      setShapes((prev) =>
                        prev.map((s) =>
                          s.id === selectedShape.id
                            ? { ...s, strokeWidth: Math.min(maxW, (s.strokeWidth || defW) + stepW) }
                            : s
                        )
                      );
                    }}
                    className="p-1 hover:bg-slate-800 rounded cursor-pointer"
                    title="Zvětšit tloušťku"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </>
              );
            })()}

          {selectedShape.type === 'pin' && (
            <>
              <button
                type="button"
                onClick={() => {
                  pushHistory();
                  setShapes((prev) =>
                    prev.map((s) =>
                      s.id === selectedShape.id
                        ? { ...s, radius: Math.max(11, (s.radius ?? DEFAULT_PIN_RADIUS) - 2) }
                        : s
                    )
                  );
                }}
                className="p-1 hover:bg-slate-800 rounded cursor-pointer"
                title="Zmenšit bod"
              >
                <Minus className="w-3 h-3" />
              </button>
              <span className="text-[11px] font-mono tabular-nums px-1">
                {Math.round((selectedShape.radius ?? DEFAULT_PIN_RADIUS) * 2)}px
              </span>
              <button
                type="button"
                onClick={() => {
                  pushHistory();
                  setShapes((prev) =>
                    prev.map((s) =>
                      s.id === selectedShape.id
                        ? { ...s, radius: Math.min(80, (s.radius ?? DEFAULT_PIN_RADIUS) + 2) }
                        : s
                    )
                  );
                }}
                className="p-1 hover:bg-slate-800 rounded cursor-pointer"
                title="Zvětšit bod"
              >
                <Plus className="w-3 h-3" />
              </button>
              {typeof selectedShape.arrowEndX === 'number' && (
                <button
                  type="button"
                  onClick={() => {
                    pushHistory();
                    setShapes((prev) =>
                      prev.map((s) =>
                        s.id === selectedShape.id
                          ? { ...s, arrowEndX: undefined, arrowEndY: undefined }
                          : s
                      )
                    );
                  }}
                  className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-slate-800 hover:bg-slate-700 cursor-pointer"
                >
                  Zrušit šipku
                </button>
              )}
            </>
          )}

          {selectedShape.type === 'textbox' && (
            <>
              <button
                type="button"
                onClick={() => setEditingTextBoxId(selectedShape.id)}
                className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-slate-800 hover:bg-slate-700 cursor-pointer"
              >
                Upravit text
              </button>
              <button
                type="button"
                onClick={() => {
                  pushHistory();
                  setShapes((prev) =>
                    prev.map((s) =>
                      s.id === selectedShape.id
                        ? { ...s, fontSize: Math.max(10, (s.fontSize ?? 15) - 2) }
                        : s
                    )
                  );
                }}
                className="p-1 hover:bg-slate-800 rounded cursor-pointer"
                title="Zmenšit písmo"
              >
                <Minus className="w-3 h-3" />
              </button>
              <span className="text-[11px] font-mono tabular-nums px-1">
                {selectedShape.fontSize ?? 15}px
              </span>
              <button
                type="button"
                onClick={() => {
                  pushHistory();
                  setShapes((prev) =>
                    prev.map((s) =>
                      s.id === selectedShape.id
                        ? { ...s, fontSize: Math.min(72, (s.fontSize ?? 15) + 2) }
                        : s
                    )
                  );
                }}
                className="p-1 hover:bg-slate-800 rounded cursor-pointer"
                title="Zvětšit písmo"
              >
                <Plus className="w-3 h-3" />
              </button>
              {typeof selectedShape.arrowEndX === 'number' && (
                <button
                  type="button"
                  onClick={() => {
                    pushHistory();
                    setShapes((prev) =>
                      prev.map((s) =>
                        s.id === selectedShape.id
                          ? { ...s, arrowEndX: undefined, arrowEndY: undefined }
                          : s
                      )
                    );
                  }}
                  className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-slate-800 hover:bg-slate-700 cursor-pointer"
                >
                  Zrušit šipku
                </button>
              )}
            </>
          )}

          <button
            type="button"
            onClick={() => {
              pushHistory();
              if (editingTextBoxId === selectedShape.id) {
                setEditingTextBoxId(null);
              }
              setShapes((prev) => prev.filter((s) => s.id !== selectedShape.id));
              setSelectedShapeId(null);
            }}
            className="p-1 text-rose-400 hover:text-rose-200 hover:bg-rose-600/30 rounded cursor-pointer"
            title="Smazat (Delete)"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Přetažitelná plovoucí ovládací lišta */}
      <div
        ref={toolbarRef}
        data-textbox-floating="true"
        onPointerDown={(e) => e.stopPropagation()}
        style={
          toolbarPos
            ? { left: toolbarPos.x, top: toolbarPos.y }
            : { left: '50%', top: 12, transform: 'translateX(-50%)' }
        }
        className="absolute z-50 bg-slate-900 text-white px-2.5 py-2 rounded-xl shadow-lg border border-slate-700 flex items-center gap-1.5 flex-wrap max-w-[96%]"
      >
        <button
          type="button"
          onPointerDown={handleToolbarDragStart}
          title="Tažením přesunete lištu kamkoli po obrazovce"
          aria-label="Přesunout lištu"
          style={{ cursor: isDraggingToolbar ? 'grabbing' : 'grab' }}
          className="p-1.5 text-slate-400 hover:text-white rounded-lg shrink-0"
        >
          <GripVertical className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-0.5">
          {LIVE_TOOLS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setActiveTool(t.id);
                if (t.id !== 'textbox') setEditingTextBoxId(null);
              }}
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

        {cropRect && (
          <button
            type="button"
            onClick={() => setCropRect(null)}
            className="px-2 py-1 text-[11px] font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-md cursor-pointer whitespace-nowrap"
          >
            Zrušit výřez
          </button>
        )}

        <div className="h-5 w-px bg-slate-700" />

        <div className="flex items-center gap-1">
          {COLORS.map((hex) => (
            <button
              key={hex}
              type="button"
              onClick={() => {
                setActiveColor(hex);
                if (selectedShape && selectedShape.type !== 'blur') {
                  pushHistory();
                  setShapes((prev) =>
                    prev.map((s) => (s.id === selectedShape.id ? { ...s, color: hex } : s))
                  );
                }
              }}
              className={`w-5 h-5 rounded-md border cursor-pointer ${
                (selectedShape && selectedShape.type !== 'blur'
                  ? selectedShape.color
                  : activeColor) === hex
                  ? 'border-white ring-2 ring-blue-500'
                  : 'border-slate-600'
              }`}
              style={{ backgroundColor: hex }}
              aria-label={`Barva ${hex}`}
            />
          ))}
        </div>

        {(activeTool === 'rect' || selectedShape?.type === 'rect') && (() => {
          const selRect = selectedShape?.type === 'rect' ? selectedShape : null;
          const curKind = selRect ? selRect.shapeKind ?? 'rect' : activeShapeKind;
          const curFill = selRect ? selRect.fillColor ?? null : activeFillColor;
          const curOpacity = selRect ? selRect.fillOpacity ?? 0.25 : activeFillOpacity;
          const curArrowStart = selRect ? Boolean(selRect.lineArrowStart) : activeLineArrowStart;
          const curArrowEnd = selRect ? Boolean(selRect.lineArrowEnd) : activeLineArrowEnd;
          return (
            <>
              <div className="h-5 w-px bg-slate-700" />
              <div className="flex items-center gap-0.5 bg-slate-800/80 p-0.5 rounded-lg border border-slate-700">
                {LIVE_SHAPE_KINDS.map((opt) => (
                  <button
                    key={`live-tb-shape-${opt.id}`}
                    type="button"
                    title={opt.label}
                    onClick={() => {
                      setActiveShapeKind(opt.id);
                      if (selRect) {
                        pushHistory();
                        setShapes((prev) =>
                          prev.map((s) =>
                            s.id === selRect.id ? convertRectShapeKind(s, opt.id) : s
                          )
                        );
                      }
                    }}
                    className={`p-1 rounded cursor-pointer ${
                      curKind === opt.id
                        ? 'bg-blue-600 text-white'
                        : 'text-slate-300 hover:bg-slate-700 hover:text-white'
                    }`}
                  >
                    {renderLiveShapeIcon(opt.id)}
                  </button>
                ))}
              </div>
              {curKind === 'line' ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title="Šipka vlevo"
                    onClick={() => {
                      const next = !curArrowStart;
                      setActiveLineArrowStart(next);
                      if (selRect) {
                        pushHistory();
                        setShapes((prev) =>
                          prev.map((s) =>
                            s.id === selRect.id ? { ...s, lineArrowStart: next } : s
                          )
                        );
                      }
                    }}
                    className={`px-1.5 py-1 text-[11px] font-medium rounded-md border cursor-pointer ${
                      curArrowStart
                        ? 'bg-blue-600 text-white border-blue-500'
                        : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                    }`}
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    title="Šipka vpravo"
                    onClick={() => {
                      const next = !curArrowEnd;
                      setActiveLineArrowEnd(next);
                      if (selRect) {
                        pushHistory();
                        setShapes((prev) =>
                          prev.map((s) =>
                            s.id === selRect.id ? { ...s, lineArrowEnd: next } : s
                          )
                        );
                      }
                    }}
                    className={`px-1.5 py-1 text-[11px] font-medium rounded-md border cursor-pointer ${
                      curArrowEnd
                        ? 'bg-blue-600 text-white border-blue-500'
                        : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                    }`}
                  >
                    →
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1">
                  <span className="text-[11px] text-slate-400">Výplň</span>
                  <button
                    type="button"
                    title="Bez výplně"
                    onClick={() => {
                      setActiveFillColor(null);
                      if (selRect) {
                        pushHistory();
                        setShapes((prev) =>
                          prev.map((s) =>
                            s.id === selRect.id ? { ...s, fillColor: null } : s
                          )
                        );
                      }
                    }}
                    className={`w-4 h-4 rounded-xs border flex items-center justify-center cursor-pointer ${
                      !curFill ? 'border-white bg-slate-700' : 'border-slate-600 bg-slate-800'
                    }`}
                  >
                    <span className="block w-3 h-[1.5px] bg-rose-400 -rotate-45" />
                  </button>
                  {COLORS.map((hex) => (
                    <button
                      key={`live-tb-fill-${hex}`}
                      type="button"
                      title={`Výplň ${hex}`}
                      onClick={() => {
                        const nextOp = curOpacity > 0 ? curOpacity : 0.25;
                        setActiveFillColor(hex);
                        setActiveFillOpacity(nextOp);
                        if (selRect) {
                          pushHistory();
                          setShapes((prev) =>
                            prev.map((s) =>
                              s.id === selRect.id
                                ? { ...s, fillColor: hex, fillOpacity: nextOp }
                                : s
                            )
                          );
                        }
                      }}
                      style={{ backgroundColor: hex }}
                      className={`w-4 h-4 rounded-xs border cursor-pointer ${
                        curFill === hex ? 'border-white ring-1 ring-blue-400' : 'border-slate-600'
                      }`}
                    />
                  ))}
                  {curFill && (
                    <div className="flex items-center gap-1 ml-0.5">
                      <input
                        type="range"
                        min={5}
                        max={100}
                        step={5}
                        aria-label="Průhlednost výplně"
                        value={Math.round(curOpacity * 100)}
                        onPointerDown={() => {
                          if (selRect) pushHistory();
                        }}
                        onChange={(e) => {
                          const op = Math.max(0.05, Math.min(1, Number(e.target.value) / 100));
                          setActiveFillOpacity(op);
                          if (selRect) {
                            setShapes((prev) =>
                              prev.map((s) =>
                                s.id === selRect.id ? { ...s, fillOpacity: op } : s
                              )
                            );
                          }
                        }}
                        className="w-14 accent-blue-500 cursor-pointer"
                      />
                      <span className="text-[11px] font-mono tabular-nums text-slate-300 w-8">
                        {Math.round(curOpacity * 100)}%
                      </span>
                    </div>
                  )}
                </div>
              )}
              <div className="h-5 w-px bg-slate-700" />
              <CompactPresetSlider
                theme="dark"
                compact
                popoverId="live-stroke"
                isOpen={openSliderPopover === 'stroke'}
                onOpenChange={(next) => setOpenSliderPopover(next ? 'stroke' : null)}
                label="Obrys"
                ariaLabel="Tloušťka obrysu"
                popoverTitle="Tloušťka obrysu"
                value={selRect ? selRect.strokeWidth || activeStrokeWidth : activeStrokeWidth}
                presets={STROKE_PRESETS}
                min={1}
                max={20}
                step={1}
                previewKind="stroke"
                previewColor={selRect ? selRect.color : activeColor}
                onPresetSelect={(next) => {
                  setActiveStrokeWidth(next);
                  if (selRect) {
                    pushHistory();
                    setShapes((prev) =>
                      prev.map((s) => (s.id === selRect.id ? { ...s, strokeWidth: next } : s))
                    );
                  }
                }}
                onDragStart={() => {
                  if (selRect) pushHistory();
                }}
                onChange={(next) => {
                  setActiveStrokeWidth(next);
                  if (selRect) {
                    setShapes((prev) =>
                      prev.map((s) => (s.id === selRect.id ? { ...s, strokeWidth: next } : s))
                    );
                  }
                }}
              />
            </>
          );
        })()}

        {(activeTool === 'highlighter' || selectedShape?.type === 'highlighter') && (() => {
          const selH = selectedShape?.type === 'highlighter' ? selectedShape : null;
          const curW = selH ? selH.strokeWidth || activeHighlighterWidth : activeHighlighterWidth;
          return (
            <>
              <div className="h-5 w-px bg-slate-700" />
              <CompactPresetSlider
                theme="dark"
                compact
                popoverId="live-highlighter"
                isOpen={openSliderPopover === 'highlighter'}
                onOpenChange={(next) => setOpenSliderPopover(next ? 'highlighter' : null)}
                label="Šířka"
                ariaLabel="Tloušťka zvýrazňovače"
                popoverTitle="Tloušťka zvýrazňovače"
                value={curW}
                presets={HIGHLIGHTER_PRESETS}
                min={8}
                max={48}
                step={1}
                previewKind="highlighter"
                previewColor={selH ? selH.color : activeColor}
                onPresetSelect={(next) => {
                  setActiveHighlighterWidth(next);
                  if (selH) {
                    pushHistory();
                    setShapes((prev) =>
                      prev.map((s) => (s.id === selH.id ? { ...s, strokeWidth: next } : s))
                    );
                  }
                }}
                onDragStart={() => {
                  if (selH) pushHistory();
                }}
                onChange={(next) => {
                  setActiveHighlighterWidth(next);
                  if (selH) {
                    setShapes((prev) =>
                      prev.map((s) => (s.id === selH.id ? { ...s, strokeWidth: next } : s))
                    );
                  }
                }}
              />
            </>
          );
        })()}

        {(activeTool === 'pen' ||
          activeTool === 'arrow' ||
          selectedShape?.type === 'pen' ||
          selectedShape?.type === 'arrow') &&
          activeTool !== 'highlighter' &&
          selectedShape?.type !== 'highlighter' &&
          activeTool !== 'rect' &&
          selectedShape?.type !== 'rect' &&
          activeTool !== 'blur' &&
          selectedShape?.type !== 'blur' &&
          activeTool !== 'textbox' &&
          selectedShape?.type !== 'textbox' &&
          (() => {
            const selLine =
              selectedShape?.type === 'pen' || selectedShape?.type === 'arrow'
                ? selectedShape
                : null;
            const curW = selLine ? selLine.strokeWidth || activeStrokeWidth : activeStrokeWidth;
            return (
              <>
                <div className="h-5 w-px bg-slate-700" />
                <CompactPresetSlider
                  theme="dark"
                  compact
                  popoverId="live-line-stroke"
                  isOpen={openSliderPopover === 'stroke'}
                  onOpenChange={(next) => setOpenSliderPopover(next ? 'stroke' : null)}
                  label="Tloušťka"
                  ariaLabel="Tloušťka čáry"
                  popoverTitle="Tloušťka čáry"
                  value={curW}
                  presets={STROKE_PRESETS}
                  min={1}
                  max={20}
                  step={1}
                  previewKind="stroke"
                  previewColor={selLine ? selLine.color : activeColor}
                  onPresetSelect={(next) => {
                    setActiveStrokeWidth(next);
                    if (selLine) {
                      pushHistory();
                      setShapes((prev) =>
                        prev.map((s) => (s.id === selLine.id ? { ...s, strokeWidth: next } : s))
                      );
                    }
                  }}
                  onDragStart={() => {
                    if (selLine) pushHistory();
                  }}
                  onChange={(next) => {
                    setActiveStrokeWidth(next);
                    if (selLine) {
                      setShapes((prev) =>
                        prev.map((s) => (s.id === selLine.id ? { ...s, strokeWidth: next } : s))
                      );
                    }
                  }}
                />
              </>
            );
          })()}

        {(activeTool === 'textbox' || selectedShape?.type === 'textbox') && (() => {
          const selText = selectedShape?.type === 'textbox' ? selectedShape : null;
          const curSize = selText ? selText.fontSize ?? activeFontSize : activeFontSize;
          return (
            <>
              <div className="h-5 w-px bg-slate-700" />
              <CompactPresetSlider
                theme="dark"
                compact
                popoverId="live-font"
                isOpen={openSliderPopover === 'font'}
                onOpenChange={(next) => setOpenSliderPopover(next ? 'font' : null)}
                label="Písmo"
                ariaLabel="Velikost písma"
                popoverTitle="Velikost písma"
                value={curSize}
                presets={FONT_SIZE_PRESETS}
                min={10}
                max={72}
                step={1}
                previewKind="font"
                onPresetSelect={(next) => {
                  setActiveFontSize(next);
                  if (selText) {
                    pushHistory();
                    setShapes((prev) =>
                      prev.map((s) => (s.id === selText.id ? { ...s, fontSize: next } : s))
                    );
                  }
                }}
                onDragStart={() => {
                  if (selText) pushHistory();
                }}
                onChange={(next) => {
                  setActiveFontSize(next);
                  if (selText) {
                    setShapes((prev) =>
                      prev.map((s) => (s.id === selText.id ? { ...s, fontSize: next } : s))
                    );
                  }
                }}
              />
            </>
          );
        })()}

        {(activeTool === 'blur' || selectedShape?.type === 'blur') && (() => {
          const selBlur = selectedShape?.type === 'blur' ? selectedShape : null;
          const curMode = selBlur ? selBlur.blurMode ?? 'gaussian' : activeBlurMode;
          const curRadius = selBlur ? selBlur.blurRadius ?? 6 : activeBlurRadius;
          return (
            <>
              <div className="h-5 w-px bg-slate-700" />
              <div className="flex items-center gap-0.5 bg-slate-800/80 p-0.5 rounded-lg border border-slate-700">
                <button
                  type="button"
                  onClick={() => {
                    setActiveBlurMode('gaussian');
                    if (selBlur) {
                      pushHistory();
                      setShapes((prev) =>
                        prev.map((s) => (s.id === selBlur.id ? { ...s, blurMode: 'gaussian' } : s))
                      );
                    }
                  }}
                  className={`px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                    curMode === 'gaussian'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-300 hover:bg-slate-700 hover:text-white'
                  }`}
                >
                  Rozmazání
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveBlurMode('pixelate');
                    if (selBlur) {
                      pushHistory();
                      setShapes((prev) =>
                        prev.map((s) => (s.id === selBlur.id ? { ...s, blurMode: 'pixelate' } : s))
                      );
                    }
                  }}
                  className={`px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                    curMode === 'pixelate'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-300 hover:bg-slate-700 hover:text-white'
                  }`}
                >
                  Mozaika
                </button>
              </div>
              <CompactPresetSlider
                theme="dark"
                compact
                popoverId="live-blur"
                isOpen={openSliderPopover === 'blur'}
                onOpenChange={(next) => setOpenSliderPopover(next ? 'blur' : null)}
                label="Síla"
                ariaLabel="Síla rozmazání"
                popoverTitle="Síla rozmazání"
                value={curRadius}
                presets={BLUR_STEPS}
                min={2}
                max={24}
                step={1}
                previewKind="blur"
                onPresetSelect={(next) => {
                  setActiveBlurRadius(next);
                  if (selBlur) {
                    pushHistory();
                    setShapes((prev) =>
                      prev.map((s) => (s.id === selBlur.id ? { ...s, blurRadius: next } : s))
                    );
                  }
                }}
                onDragStart={() => {
                  if (selBlur) pushHistory();
                }}
                onChange={(next) => {
                  setActiveBlurRadius(next);
                  if (selBlur) {
                    setShapes((prev) =>
                      prev.map((s) => (s.id === selBlur.id ? { ...s, blurRadius: next } : s))
                    );
                  }
                }}
              />
            </>
          );
        })()}

        <div className="h-5 w-px bg-slate-700" />

        <button
          type="button"
          disabled={isExporting}
          onClick={() => bakeAndExport('copy')}
          title="Zkopírovat stránku nebo výřez do schránky (Ctrl+C)"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
        >
          <Copy className="w-3.5 h-3.5" />
          Kopírovat (Ctrl+C)
        </button>

        <div className="inline-flex items-stretch rounded-lg overflow-hidden border border-slate-700">
          <button
            type="button"
            onClick={() =>
              setSaveFormat((prev) => (prev === 'image/png' ? 'image/jpeg' : 'image/png'))
            }
            title="Přepnout formát uložení (PNG / JPG)"
            className="px-2 py-1.5 text-[11px] font-mono font-bold bg-slate-950 text-slate-300 hover:text-white border-r border-slate-700 cursor-pointer whitespace-nowrap"
          >
            {saveFormat === 'image/jpeg' ? 'JPG' : 'PNG'}
          </button>
          <button
            type="button"
            disabled={isExporting}
            onClick={() => bakeAndExport('save')}
            title="Uložit výstřižek do souboru"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold bg-slate-800 hover:bg-slate-700 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Uložit
          </button>
        </div>

        <button
          type="button"
          disabled={isExporting}
          onClick={() => bakeAndExport('editor')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 ${
            hostSaveEnabled && onHostSave
              ? 'bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100'
              : 'bg-blue-600 hover:bg-blue-500 text-white'
          }`}
        >
          {isExporting && !hostSavePending ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <ArrowRight className="w-3.5 h-3.5" />
          )}
          Otevřít v editoru
        </button>

        {hostSaveEnabled && onHostSave && (
          <div className="relative">
            <button
              type="button"
              disabled={isExporting || hostSavePending}
              onClick={handleOpenHostSavePopover}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              {hostSavePending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              {hostSavePending ? 'Ukládám…' : hostSaveLabel || 'Uložit do aplikace'}
            </button>

            {hostSavePopoverOpen && (
              <div
                role="dialog"
                aria-label="Poznámka ke snímku"
                onPointerDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault();
                    bakeAndExport('host-save', hostSaveNote, false);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    if (!hostSavePending) setHostSavePopoverOpen(false);
                  }
                }}
                className="absolute right-0 top-full mt-2 w-[400px] max-w-[94vw] bg-slate-900 text-slate-100 border border-slate-700 rounded-xl shadow-xl p-3 z-50"
              >
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs font-semibold text-white">Poznámka ke snímku</span>
                  <span className="text-[11px] text-slate-400">Volitelné</span>
                </div>
                <textarea
                  ref={hostSaveTextareaRef}
                  rows={3}
                  maxLength={2000}
                  value={hostSaveNote}
                  onChange={(e) => setHostSaveNote(e.target.value)}
                  placeholder="Popište, čeho se pořízený snímek týká…"
                  className="w-full px-2.5 py-2 text-xs leading-relaxed bg-slate-800 border border-slate-700 rounded-lg text-white placeholder:text-slate-400 focus:border-blue-500 focus:outline-none resize-y min-h-[64px] max-h-40"
                />
                {hostSaveError && (
                  <div className="mt-2 px-2.5 py-1.5 rounded-lg bg-rose-950/70 border border-rose-500/40 text-[11px] text-rose-200 leading-snug">
                    {hostSaveError}
                  </div>
                )}
                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400 whitespace-nowrap">Ctrl+Enter uloží</span>
                  <div className="inline-flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={hostSavePending}
                      onClick={() => setHostSavePopoverOpen(false)}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-300 bg-slate-800 border border-slate-700 hover:bg-slate-700 rounded-lg cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      Zrušit
                    </button>
                    <button
                      type="button"
                      disabled={hostSavePending}
                      onClick={() => bakeAndExport('host-save', hostSaveNote, false)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-white bg-slate-700 hover:bg-slate-600 border border-slate-600 rounded-lg cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
                    >
                      {hostSaveAction === 'save' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      {hostSaveAction === 'save' ? 'Ukládám…' : 'Uložit'}
                    </button>
                    <button
                      type="button"
                      disabled={hostSavePending}
                      onClick={() => bakeAndExport('host-save', hostSaveNote, true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
                    >
                      {hostSaveAction === 'save-close' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                      {hostSaveAction === 'save-close' ? 'Ukládám…' : 'Uložit a zavřít'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onClose}
          title="Ukončit živou vrstvu (Esc)"
          className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
