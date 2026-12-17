import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ClipboardCopy,
  Clock,
  Crop,
  Download,
  Eraser,
  EyeOff,
  FileText,
  FolderOpen,
  Hand,
  Highlighter,
  History,
  Layers,
  Loader2,
  MapPin,
  Maximize2,
  Minus,
  Monitor,
  MousePointer2,
  Pencil,
  Plus,
  Redo2,
  Save,
  Square,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  AnnotationShape,
  AnnotationTool,
  BlurStyleMode,
  CAPTURE_DELAY_OPTIONS,
  CaptureDelaySeconds,
  CropRect,
  DEFAULT_PIN_RADIUS,
  ExportFormat,
  HostSaveResult,
  RectShapeKind,
  SavedSnip,
  TextBoxImageBlock,
} from '../types';
import {
  convertRectShapeKind,
  drawAnnotationShapesOnContext,
  exportAnnotatedCanvas,
  findShapeAtPoint,
  getCachedTextBoxImage,
  getRectLineEndpoints,
  getShapeBoundingBox,
  getTextBoxBlocks,
  getTextBoxImageBlock,
  getTextBoxPlainText,
} from '../services/annotationRenderer';
import {
  buildPinNotesText,
  copyDataUrlToClipboard,
  downloadDataUrl,
  downloadTextFile,
  getImageDimensions,
} from '../services/captureService';
import {
  estimateTextHeight,
  fitImageToTextBox,
  insertOrReplaceImageInBlocks,
  removeImageFromBlocks,
  TextBoxContextMenu,
  TextBoxImageCropModal,
  TextBoxInlineEditor,
  TextWithImageIcon,
} from './TextBoxRichOverlay';

interface AnnotationEditorProps {
  sourceDataUrl: string;
  imageWidth: number;
  imageHeight: number;
  snipTitle: string;
  shapes: AnnotationShape[];
  onShapesChange: (nextShapes: AnnotationShape[]) => void;
  onReplaceImage: (dataUrl: string, width: number, height: number, title?: string) => void;
  onSystemCapture: () => void;
  captureDelay?: CaptureDelaySeconds;
  onCaptureDelayChange?: (delay: CaptureDelaySeconds) => void;
  captureCountdown?: number | null;
  onNotify: (message: string, tone?: 'neutral' | 'success' | 'error') => void;
  savedSnips: SavedSnip[];
  onSaveSnip: (previewDataUrl: string) => void;
  onLoadSnip: (snip: SavedSnip) => void;
  onDeleteSnip: (id: string) => void;
  isEmbedMode?: boolean;
  onCloseEmbed?: () => void;
  hostSaveEnabled?: boolean;
  hostSaveLabel?: string;
  onHostSave?: (payload: {
    imageDataUrl: string;
    width: number;
    height: number;
    note: string;
  }) => Promise<HostSaveResult>;
}

const PALETTE = [
  { hex: '#ef4444', name: 'Červená' },
  { hex: '#f97316', name: 'Oranžová' },
  { hex: '#eab308', name: 'Žlutá' },
  { hex: '#16a34a', name: 'Zelená' },
  { hex: '#2563eb', name: 'Modrá' },
  { hex: '#0f172a', name: 'Tmavá' },
];

const BLUR_STEPS = [4, 6, 10, 16];

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.15;

const TOOL_LIST: {
  id: AnnotationTool;
  label: string;
  shortcut: string;
  icon: React.ReactNode;
}[] = [
  { id: 'select', label: 'Výběr a přesun', shortcut: 'V', icon: <MousePointer2 className="w-4 h-4" /> },
  { id: 'crop', label: 'Ořez výstřižku', shortcut: 'C', icon: <Crop className="w-4 h-4" /> },
  { id: 'arrow', label: 'Šipka (ukazatel)', shortcut: 'A', icon: <ArrowUpRight className="w-4 h-4" /> },
  { id: 'blur', label: 'Rozmazání (cenzura)', shortcut: 'B', icon: <EyeOff className="w-4 h-4" /> },
  { id: 'rect', label: 'Obdélník', shortcut: 'R', icon: <Square className="w-4 h-4" /> },
  { id: 'highlighter', label: 'Zvýrazňovač', shortcut: 'H', icon: <Highlighter className="w-4 h-4" /> },
  { id: 'pen', label: 'Pero', shortcut: 'P', icon: <Pencil className="w-4 h-4" /> },
  { id: 'textbox', label: 'Textové pole s obrázkem', shortcut: 'T', icon: <TextWithImageIcon className="w-4 h-4" /> },
  { id: 'pin', label: 'Číslovaný bod', shortcut: 'N', icon: <MapPin className="w-4 h-4" /> },
  { id: 'eraser', label: 'Guma', shortcut: 'E', icon: <Eraser className="w-4 h-4" /> },
];

type InteractionMode =
  | 'none'
  | 'drawing'
  | 'moving'
  | 'resizing_se'
  | 'moving_arrow_start'
  | 'moving_arrow_end'
  | 'pulling_pin_arrow'
  | 'cropping'
  | 'erasing'
  | 'panning';

const SHAPE_KIND_OPTIONS: { id: RectShapeKind; label: string }[] = [
  { id: 'rect', label: 'Obdélník' },
  { id: 'ellipse', label: 'Elipsa' },
  { id: 'line', label: 'Čára' },
  { id: 'triangle', label: 'Trojúhelník' },
  { id: 'star', label: 'Hvězda' },
];

function renderShapeKindIcon(kind: RectShapeKind, className = 'w-3.5 h-3.5') {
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

function getShapeTypeLabel(type: AnnotationShape['type'], shapeKind?: RectShapeKind): string {
  switch (type) {
    case 'arrow':
      return 'Šipka';
    case 'blur':
      return 'Rozmazání';
    case 'rect':
      switch (shapeKind ?? 'rect') {
        case 'ellipse':
          return 'Elipsa';
        case 'line':
          return 'Čára';
        case 'triangle':
          return 'Trojúhelník';
        case 'star':
          return 'Hvězda';
        default:
          return 'Obdélník';
      }
    case 'textbox':
      return 'Text';
    case 'pin':
      return 'Bod';
    case 'highlighter':
      return 'Zvýrazňovač';
    case 'pen':
      return 'Pero';
  }
}

export default function AnnotationEditor({
  sourceDataUrl,
  imageWidth,
  imageHeight,
  snipTitle,
  shapes,
  onShapesChange,
  onReplaceImage,
  onSystemCapture,
  captureDelay = 0,
  onCaptureDelayChange,
  captureCountdown = null,
  onNotify,
  savedSnips,
  onSaveSnip,
  onLoadSnip,
  onDeleteSnip,
  isEmbedMode = false,
  onCloseEmbed,
  hostSaveEnabled = false,
  hostSaveLabel = 'Uložit do aplikace',
  onHostSave,
}: AnnotationEditorProps) {
  const [activeTool, setActiveTool] = useState<AnnotationTool>('textbox');
  const [activeColor, setActiveColor] = useState<string>('#ef4444');
  const [activeStrokeWidth, setActiveStrokeWidth] = useState<number>(4);
  const [activeFontSize, setActiveFontSize] = useState<number>(16);
  const [activeBlurRadius, setActiveBlurRadius] = useState<number>(6);
  const [activeBlurMode, setActiveBlurMode] = useState<BlurStyleMode>('gaussian');
  const [activeShapeKind, setActiveShapeKind] = useState<RectShapeKind>('rect');
  const [activeFillColor, setActiveFillColor] = useState<string | null>(null);
  const [activeFillOpacity, setActiveFillOpacity] = useState<number>(0.25);
  const [activeLineArrowStart, setActiveLineArrowStart] = useState<boolean>(false);
  const [activeLineArrowEnd, setActiveLineArrowEnd] = useState<boolean>(false);

  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);
  const [hoveredShapeId, setHoveredShapeId] = useState<string | null>(null);
  const [isPanHandActive, setIsPanHandActive] = useState<boolean>(false);
  const [editingTextBoxId, setEditingTextBoxId] = useState<string | null>(null);
  const [contextMenuState, setContextMenuState] = useState<{
    shapeId: string;
    x: number;
    y: number;
    targetTextBlockId?: string;
    cursorOffset?: number;
  } | null>(null);
  const [cropModalShapeId, setCropModalShapeId] = useState<string | null>(null);
  const [textImgTick, setTextImgTick] = useState<number>(0);
  const [draftShape, setDraftShape] = useState<AnnotationShape | null>(null);
  const [interactionMode, setInteractionMode] = useState<InteractionMode>('none');

  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [inspectorTab, setInspectorTab] = useState<'layers' | 'history'>('layers');
  const [isDraggingFile, setIsDraggingFile] = useState<boolean>(false);

  const [hostSavePopoverOpen, setHostSavePopoverOpen] = useState<boolean>(false);
  const [hostSaveNote, setHostSaveNote] = useState<string>('');
  const [hostSavePending, setHostSavePending] = useState<boolean>(false);
  const [hostSaveAction, setHostSaveAction] = useState<'save' | 'save-close' | null>(null);
  const [hostSaveError, setHostSaveError] = useState<string | null>(null);
  const hostSaveWrapRef = useRef<HTMLDivElement | null>(null);
  const hostSaveTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Undo / Redo historie tvarů
  const [historyPast, setHistoryPast] = useState<AnnotationShape[][]>([]);
  const [historyFuture, setHistoryFuture] = useState<AnnotationShape[][]>([]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textBoxFileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetTextBoxRef = useRef<{
    shapeId: string;
    targetTextBlockId?: string;
    cursorOffset?: number;
  } | null>(null);
  const sourceImgRef = useRef<HTMLImageElement | null>(null);
  const [imgLoadedVersion, setImgLoadedVersion] = useState<number>(0);

  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const panStartRef = useRef<{
    clientX: number;
    clientY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({ clientX: 0, clientY: 0, scrollLeft: 0, scrollTop: 0 });
  const originalShapeRef = useRef<AnnotationShape | null>(null);
  const snapshotBeforeMoveRef = useRef<AnnotationShape[] | null>(null);
  const hasMovedRef = useRef<boolean>(false);
  const zoomRef = useRef<number>(zoom);
  zoomRef.current = zoom;
  const zoomAnchorRef = useRef<{
    normX: number;
    normY: number;
    clientX: number;
    clientY: number;
  } | null>(null);

  const selectedShape = useMemo(
    () => shapes.find((s) => s.id === selectedShapeId) ?? null,
    [shapes, selectedShapeId]
  );

  // Načtení podkladového obrázku do Image objektu
  useEffect(() => {
    if (!sourceDataUrl) return;
    const img = new Image();
    img.onload = () => {
      sourceImgRef.current = img;
      setImgLoadedVersion((v) => v + 1);
    };
    img.src = sourceDataUrl;
  }, [sourceDataUrl]);

  // Automatické přizpůsobení zoomu při změně rozměrů obrázku
  const fitCanvasToViewport = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp || !imageWidth || !imageHeight) return;
    const availW = Math.max(320, vp.clientWidth - 64);
    const availH = Math.max(240, vp.clientHeight - 64);
    const nextZoom = Math.min(1, availW / imageWidth, availH / imageHeight);
    setZoom(Math.max(MIN_ZOOM, Math.round(nextZoom * 100) / 100));
  }, [imageWidth, imageHeight]);

  useEffect(() => {
    fitCanvasToViewport();
  }, [fitCanvasToViewport, imgLoadedVersion]);

  // Zachování pozice pod kurzorem při zoomování pomocí Ctrl + kolečko myši
  useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current;
    if (!anchor) return;
    zoomAnchorRef.current = null;
    const vp = viewportRef.current;
    const canvas = canvasRef.current;
    if (!vp || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const targetLeft = rect.left + anchor.normX * rect.width;
    const targetTop = rect.top + anchor.normY * rect.height;
    vp.scrollLeft += targetLeft - anchor.clientX;
    vp.scrollTop += targetTop - anchor.clientY;
  }, [zoom]);

  // Ovládání kolečka myši nad plátnem: Ctrl+kolečko (zoom ke kurzoru), Alt+kolečko (horizontální posun), kolečko (vertikální posun)
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (e.deltaY === 0) return;
        const prevZoom = zoomRef.current;
        const delta =
          Math.abs(e.deltaY) < 40
            ? Math.sign(-e.deltaY) *
              Math.max(0.02, Math.min(0.35, Math.abs(e.deltaY * 0.004 * prevZoom)))
            : e.deltaY < 0
            ? ZOOM_STEP
            : -ZOOM_STEP;
        const nextZoom = Math.min(
          MAX_ZOOM,
          Math.max(MIN_ZOOM, Math.round((prevZoom + delta) * 100) / 100)
        );
        if (nextZoom === prevZoom) return;

        const canvas = canvasRef.current;
        if (canvas) {
          const rect = canvas.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            zoomAnchorRef.current = {
              normX: (e.clientX - rect.left) / rect.width,
              normY: (e.clientY - rect.top) / rect.height,
              clientX: e.clientX,
              clientY: e.clientY,
            };
          }
        }
        zoomRef.current = nextZoom;
        setZoom(nextZoom);
        return;
      }

      if (e.altKey) {
        e.preventDefault();
        const horizontalDelta =
          Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        vp.scrollLeft += horizontalDelta;
        return;
      }

      if (e.deltaY !== 0 || e.deltaX !== 0) {
        e.preventDefault();
        if (e.deltaY !== 0) vp.scrollTop += e.deltaY;
        if (e.deltaX !== 0) vp.scrollLeft += e.deltaX;
      }
    };

    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, []);

  // Historie změn
  const commitShapes = useCallback(
    (nextShapes: AnnotationShape[], pushHistory = true) => {
      if (pushHistory) {
        setHistoryPast((prev) => [...prev.slice(-39), shapes]);
        setHistoryFuture([]);
      }
      onShapesChange(nextShapes);
    },
    [shapes, onShapesChange]
  );

  const handleUndo = useCallback(() => {
    if (historyPast.length === 0) return;
    const previous = historyPast[historyPast.length - 1];
    setHistoryPast((prev) => prev.slice(0, -1));
    setHistoryFuture((prev) => [shapes, ...prev]);
    onShapesChange(previous);
    setSelectedShapeId(null);
    setEditingTextBoxId(null);
  }, [historyPast, shapes, onShapesChange]);

  const handleRedo = useCallback(() => {
    if (historyFuture.length === 0) return;
    const next = historyFuture[0];
    setHistoryFuture((prev) => prev.slice(1));
    setHistoryPast((prev) => [...prev, shapes]);
    onShapesChange(next);
  }, [historyFuture, shapes, onShapesChange]);

  const handleDeleteSelected = useCallback(() => {
    if (!selectedShapeId) return;
    commitShapes(
      shapes.filter((s) => s.id !== selectedShapeId),
      true
    );
    setSelectedShapeId(null);
    setEditingTextBoxId(null);
  }, [selectedShapeId, shapes, commitShapes]);

  // Přednačtení obrázků vložených v textových polích pro synchronní vykreslení na Canvas
  useEffect(() => {
    for (const sh of shapes) {
      if (sh.type !== 'textbox') continue;
      const imgBlock = getTextBoxImageBlock(sh);
      if (imgBlock) {
        getCachedTextBoxImage(imgBlock.dataUrl, () => setTextImgTick((v) => v + 1));
      }
    }
  }, [shapes]);

  // Hlavní vykreslovací efekt plátna
  useEffect(() => {
    const canvas = canvasRef.current;
    const img = sourceImgRef.current;
    if (!canvas || !img) return;

    const w = img.naturalWidth || imageWidth;
    const h = img.naturalHeight || imageHeight;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    const renderList = draftShape ? [...shapes, draftShape] : shapes;
    drawAnnotationShapesOnContext(ctx, renderList, selectedShapeId, {
      isLiveOverlay: false,
      editingTextBoxId,
    });
  }, [shapes, draftShape, selectedShapeId, editingTextBoxId, imgLoadedVersion, imageWidth, imageHeight, textImgTick]);

  const insertImageBlobIntoTextBox = useCallback(
    async (
      shapeId: string,
      blob: Blob,
      targetTextBlockId?: string,
      cursorOffset?: number
    ) => {
      const targetShape = shapes.find((s) => s.id === shapeId && s.type === 'textbox');
      if (!targetShape) return;

      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => resolve('');
        reader.readAsDataURL(blob);
      });
      if (!dataUrl) {
        onNotify('Obrázek se nepodařilo načíst.', 'error');
        return;
      }

      try {
        const dims = await getImageDimensions(dataUrl);
        const box = getShapeBoundingBox(targetShape);
        const existingBlocks = getTextBoxBlocks(targetShape);
        const existingTextH = existingBlocks
          .filter((b): b is Extract<typeof b, { kind: 'text' }> => b.kind === 'text')
          .reduce(
            (sum, b) => sum + estimateTextHeight(b.text, box.width, targetShape.fontSize ?? 15),
            0
          );

        const fitted = fitImageToTextBox(
          dims.width,
          dims.height,
          box.width,
          box.height,
          existingTextH
        );

        const newImageBlock: TextBoxImageBlock = {
          id: `tb-img-${Date.now()}`,
          kind: 'image',
          dataUrl,
          naturalWidth: dims.width,
          naturalHeight: dims.height,
          displayWidth: fitted.displayWidth,
          displayHeight: fitted.displayHeight,
        };

        const nextBlocks = insertOrReplaceImageInBlocks(
          existingBlocks,
          newImageBlock,
          targetTextBlockId,
          cursorOffset
        );

        getCachedTextBoxImage(dataUrl, () => setTextImgTick((v) => v + 1));

        commitShapes(
          shapes.map((s) =>
            s.id === shapeId
              ? {
                  ...s,
                  blocks: nextBlocks,
                  text: getTextBoxPlainText(nextBlocks),
                }
              : s
          ),
          true
        );
        onNotify('Obrázek byl vložen do textového pole.', 'success');
      } catch {
        onNotify('Obrázek se nepodařilo zpracovat.', 'error');
      }
    },
    [shapes, commitShapes, onNotify]
  );

  const handlePasteFromClipboardApi = useCallback(
    async (
      shapeId: string,
      targetTextBlockId?: string,
      cursorOffset?: number
    ) => {
      if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
        setSelectedShapeId(shapeId);
        setEditingTextBoxId(shapeId);
        onNotify('Prohlížeč nepodporuje čtení schránky tlačítkem — stiskněte Ctrl+V.', 'neutral');
        return;
      }
      try {
        const clipboardItems = await navigator.clipboard.read();
        for (const item of clipboardItems) {
          const imageType = item.types.find((t) => t.startsWith('image/'));
          if (imageType) {
            const blob = await item.getType(imageType);
            await insertImageBlobIntoTextBox(shapeId, blob, targetTextBlockId, cursorOffset);
            return;
          }
        }
        onNotify('Ve schránce není žádný obrázek.', 'error');
      } catch {
        setSelectedShapeId(shapeId);
        setEditingTextBoxId(shapeId);
        onNotify('Přístup ke schránce byl zamítnut — použijte Ctrl+V nebo nahrajte soubor.', 'neutral');
      }
    },
    [insertImageBlobIntoTextBox, onNotify]
  );

  const handleRemoveImageFromTextBox = useCallback(
    (shapeId: string) => {
      const target = shapes.find((s) => s.id === shapeId && s.type === 'textbox');
      if (!target) return;
      const nextBlocks = removeImageFromBlocks(getTextBoxBlocks(target));
      commitShapes(
        shapes.map((s) =>
          s.id === shapeId
            ? {
                ...s,
                blocks: nextBlocks,
                text: getTextBoxPlainText(nextBlocks),
              }
            : s
        ),
        true
      );
      onNotify('Obrázek byl z textového pole odebrán.');
    },
    [shapes, commitShapes, onNotify]
  );

  // Klávesové zkratky + Ctrl+V pro vložení obrázku ze schránky
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInputFocused =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && !e.altKey && !hostSavePopoverOpen) {
        const isZoomIn =
          e.key === '+' ||
          e.key === '=' ||
          e.code === 'Equal' ||
          e.code === 'NumpadAdd';
        const isZoomOut =
          e.key === '-' ||
          e.key === '_' ||
          e.code === 'Minus' ||
          e.code === 'NumpadSubtract';
        const isZoomReset =
          e.key === '0' ||
          e.code === 'Digit0' ||
          e.code === 'Numpad0';

        if (isZoomIn) {
          e.preventDefault();
          setZoom((z) => Math.min(MAX_ZOOM, Math.round((z + ZOOM_STEP) * 100) / 100));
          return;
        }
        if (isZoomOut) {
          e.preventDefault();
          setZoom((z) => Math.max(MIN_ZOOM, Math.round((z - ZOOM_STEP) * 100) / 100));
          return;
        }
        if (isZoomReset) {
          e.preventDefault();
          fitCanvasToViewport();
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (isInputFocused) return;
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        if (isInputFocused) return;
        e.preventDefault();
        handleRedo();
        return;
      }

      if (e.key === 'Escape') {
        if (hostSavePopoverOpen) {
          if (!hostSavePending) setHostSavePopoverOpen(false);
          return;
        }
        setContextMenuState(null);
        setCropModalShapeId(null);
        setSelectedShapeId(null);
        setEditingTextBoxId(null);
        setCropRect(null);
        if (activeTool === 'crop') setActiveTool('select');
        return;
      }

      if (isInputFocused) return;

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedShapeId) {
          e.preventDefault();
          handleDeleteSelected();
        }
        return;
      }

      const key = e.key.toLowerCase();
      const map: Record<string, AnnotationTool> = {
        v: 'select',
        c: 'crop',
        a: 'arrow',
        b: 'blur',
        r: 'rect',
        h: 'highlighter',
        p: 'pen',
        t: 'textbox',
        n: 'pin',
        e: 'eraser',
      };
      if (!e.ctrlKey && !e.metaKey && !e.altKey && map[key]) {
        setActiveTool(map[key]);
        if (map[key] !== 'crop') setCropRect(null);
        if (map[key] !== 'select') setIsPanHandActive(false);
      }
    };

    const onPaste = async (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (!blob) continue;

          // Pokud je otevřené nebo vybrané textové pole, vložíme obrázek přímo do něj
          const targetTextBoxId =
            editingTextBoxId ??
            (selectedShape?.type === 'textbox' ? selectedShape.id : null);

          if (targetTextBoxId) {
            e.preventDefault();
            await insertImageBlobIntoTextBox(targetTextBoxId, blob);
            break;
          }

          const reader = new FileReader();
          reader.onload = async () => {
            const dataUrl = String(reader.result || '');
            if (!dataUrl) return;
            try {
              const dims = await getImageDimensions(dataUrl);
              onReplaceImage(dataUrl, dims.width, dims.height, 'Vložený snímek ze schránky');
              setHistoryPast([]);
              setHistoryFuture([]);
              setSelectedShapeId(null);
              setCropRect(null);
              onNotify('Obrázek byl vložen ze schránky.', 'success');
            } catch {
              onNotify('Obrázek ze schránky se nepodařilo načíst.', 'error');
            }
          };
          reader.readAsDataURL(blob);
          break;
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('paste', onPaste);
    };
  }, [
    activeTool,
    selectedShapeId,
    selectedShape,
    editingTextBoxId,
    hostSavePopoverOpen,
    hostSavePending,
    fitCanvasToViewport,
    handleDeleteSelected,
    handleUndo,
    handleRedo,
    insertImageBlobIntoTextBox,
    onReplaceImage,
    onNotify,
  ]);

  const getImageCoords = (
    e: Pick<React.MouseEvent, 'clientX' | 'clientY'>
  ): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: Math.max(0, Math.min(canvas.width, (e.clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.min(canvas.height, (e.clientY - rect.top) * scaleY)),
    };
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const { x, y } = getImageCoords(e);
    dragStartRef.current = { x, y };

    hasMovedRef.current = false;

    if (activeTool === 'crop') {
      setInteractionMode('cropping');
      setSelectedShapeId(null);
      setEditingTextBoxId(null);
      setCropRect({ x, y, width: 0, height: 0 });
      return;
    }

    if (activeTool === 'eraser') {
      setInteractionMode('erasing');
      const hit = findShapeAtPoint(shapes, x, y);
      if (hit) {
        commitShapes(
          shapes.filter((s) => s.id !== hit.id),
          true
        );
        if (selectedShapeId === hit.id) setSelectedShapeId(null);
      }
      return;
    }

    if (activeTool === 'select' && isPanHandActive) {
      const vp = viewportRef.current;
      if (vp) {
        panStartRef.current = {
          clientX: e.clientX,
          clientY: e.clientY,
          scrollLeft: vp.scrollLeft,
          scrollTop: vp.scrollTop,
        };
        setInteractionMode('panning');
      }
      return;
    }

    // Při najetí na existující objekt ho lze rovnou uchopit a přesunout bez přepínání na Výběr
    const hit = findShapeAtPoint(shapes, x, y);
    if (hit) {
      setSelectedShapeId(hit.id);
      setEditingTextBoxId(null);
      originalShapeRef.current = structuredClone(hit);
      snapshotBeforeMoveRef.current = shapes;
      setInteractionMode('moving');
      return;
    }

    if (activeTool === 'select') {
      setSelectedShapeId(null);
      setEditingTextBoxId(null);
      const vp = viewportRef.current;
      if (vp) {
        panStartRef.current = {
          clientX: e.clientX,
          clientY: e.clientY,
          scrollLeft: vp.scrollLeft,
          scrollTop: vp.scrollTop,
        };
        setInteractionMode('panning');
      }
      return;
    }

    setSelectedShapeId(null);
    setEditingTextBoxId(null);

    if (activeTool === 'arrow') {
      setInteractionMode('drawing');
      setDraftShape({
        id: `arrow-${Date.now()}`,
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

    if (activeTool === 'blur') {
      setInteractionMode('drawing');
      setDraftShape({
        id: `blur-${Date.now()}`,
        type: 'blur',
        color: '#0f172a',
        strokeWidth: 2,
        scale: 1,
        x,
        y,
        width: 1,
        height: 1,
        blurRadius: activeBlurRadius,
        blurMode: activeBlurMode,
      });
      return;
    }

    if (activeTool === 'rect' || activeTool === 'textbox') {
      setInteractionMode('drawing');
      const isLine = activeTool === 'rect' && activeShapeKind === 'line';
      setDraftShape({
        id: `${activeTool}-${Date.now()}`,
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
        ...(activeTool === 'textbox'
          ? {
              text: '',
              fontSize: activeFontSize,
              blocks: [{ id: `tb-${Date.now()}-0`, kind: 'text', text: '' }],
            }
          : {}),
      });
      return;
    }

    if (activeTool === 'pen' || activeTool === 'highlighter') {
      setInteractionMode('drawing');
      setDraftShape({
        id: `${activeTool}-${Date.now()}`,
        type: activeTool,
        color: activeTool === 'highlighter' ? (activeColor === '#0f172a' ? '#eab308' : activeColor) : activeColor,
        strokeWidth: activeTool === 'highlighter' ? 18 : activeStrokeWidth,
        scale: 1,
        points: [{ x, y }],
      });
      return;
    }

    if (activeTool === 'pin') {
      const nextNum =
        shapes.reduce((max, s) => (s.type === 'pin' ? Math.max(max, s.pinNumber ?? 0) : max), 0) +
        1;
      const newPin: AnnotationShape = {
        id: `pin-${Date.now()}`,
        type: 'pin',
        color: activeColor,
        strokeWidth: 3,
        scale: 1,
        x,
        y,
        radius: DEFAULT_PIN_RADIUS,
        pinNumber: nextNum,
        noteText: '',
      };
      commitShapes([...shapes, newPin], true);
      setSelectedShapeId(newPin.id);
      setHoveredShapeId(newPin.id);
      setInspectorTab('layers');
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (interactionMode === 'panning') {
      const vp = viewportRef.current;
      if (vp) {
        vp.scrollLeft = panStartRef.current.scrollLeft - (e.clientX - panStartRef.current.clientX);
        vp.scrollTop = panStartRef.current.scrollTop - (e.clientY - panStartRef.current.clientY);
      }
      return;
    }
    const { x, y } = getImageCoords(e);
    if (interactionMode === 'none') {
      if (activeTool === 'select' && isPanHandActive) {
        if (hoveredShapeId !== null) setHoveredShapeId(null);
        return;
      }
      if (activeTool !== 'crop' && activeTool !== 'eraser') {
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
      const sx = dragStartRef.current.x;
      const sy = dragStartRef.current.y;
      setCropRect({
        x: Math.min(sx, x),
        y: Math.min(sy, y),
        width: Math.abs(x - sx),
        height: Math.abs(y - sy),
      });
      return;
    }

    if (interactionMode === 'erasing') {
      const hit = findShapeAtPoint(shapes, x, y);
      if (hit) {
        commitShapes(
          shapes.filter((s) => s.id !== hit.id),
          false
        );
      }
      return;
    }

    if (interactionMode === 'drawing' && draftShape) {
      if (draftShape.type === 'pen' || draftShape.type === 'highlighter') {
        setDraftShape({
          ...draftShape,
          points: [...(draftShape.points ?? []), { x, y }],
        });
      } else if (
        draftShape.type === 'arrow' ||
        (draftShape.type === 'rect' && draftShape.shapeKind === 'line')
      ) {
        setDraftShape({
          ...draftShape,
          arrowEndX: x,
          arrowEndY: y,
        });
      } else if (
        draftShape.type === 'rect' ||
        draftShape.type === 'textbox' ||
        draftShape.type === 'blur'
      ) {
        setDraftShape({
          ...draftShape,
          width: x - (draftShape.x ?? 0),
          height: y - (draftShape.y ?? 0),
        });
      }
      return;
    }

    if (interactionMode === 'moving' && selectedShapeId && originalShapeRef.current) {
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        hasMovedRef.current = true;
      }
      const orig = originalShapeRef.current;
      onShapesChange(
        shapes.map((sh) => {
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
          if (sh.type === 'pen' || sh.type === 'highlighter') {
            return {
              ...sh,
              points: (orig.points ?? []).map((p) => ({ x: p.x + dx, y: p.y + dy })),
            };
          }
          return {
            ...sh,
            x: (orig.x ?? 0) + dx,
            y: (orig.y ?? 0) + dy,
          };
        })
      );
      return;
    }

    if (interactionMode === 'resizing_se' && selectedShapeId && originalShapeRef.current) {
      hasMovedRef.current = true;
      const orig = originalShapeRef.current;
      if (orig.type === 'pin') {
        const nextRadius = Math.round(
          Math.max(11, Math.min(80, (orig.radius ?? DEFAULT_PIN_RADIUS) + (dx + dy) / 2))
        );
        onShapesChange(
          shapes.map((sh) =>
            sh.id === selectedShapeId ? { ...sh, radius: nextRadius } : sh
          )
        );
        return;
      }
      const minW = orig.type === 'textbox' ? 90 : 20;
      const minH = orig.type === 'textbox' ? 38 : 18;
      onShapesChange(
        shapes.map((sh) =>
          sh.id === selectedShapeId
            ? {
                ...sh,
                width: Math.max(minW, (orig.width ?? 60) + dx),
                height: Math.max(minH, (orig.height ?? 40) + dy),
              }
            : sh
        )
      );
      return;
    }

    if (interactionMode === 'moving_arrow_start' && selectedShapeId) {
      hasMovedRef.current = true;
      onShapesChange(
        shapes.map((sh) => (sh.id === selectedShapeId ? { ...sh, x, y } : sh))
      );
      return;
    }

    if (
      (interactionMode === 'moving_arrow_end' || interactionMode === 'pulling_pin_arrow') &&
      selectedShapeId
    ) {
      hasMovedRef.current = true;
      onShapesChange(
        shapes.map((sh) =>
          sh.id === selectedShapeId ? { ...sh, arrowEndX: x, arrowEndY: y } : sh
        )
      );
    }
  };

  const handleCanvasPointerUp = () => {
    if (interactionMode === 'panning') {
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
            x: Math.max(12, x1 - 55),
            y: y1,
            arrowEndX: Math.min(imageWidth - 12, x1 + 55),
            arrowEndY: y1,
          };
        }
      } else if (
        draftShape.type === 'rect' ||
        draftShape.type === 'textbox' ||
        draftShape.type === 'blur'
      ) {
        const rawW = draftShape.width ?? 0;
        const rawH = draftShape.height ?? 0;
        const isQuickClick =
          draftShape.type === 'textbox' && Math.abs(rawW) < 18 && Math.abs(rawH) < 18;
        const normX = isQuickClick
          ? (draftShape.x ?? 0)
          : rawW >= 0
          ? (draftShape.x ?? 0)
          : (draftShape.x ?? 0) + rawW;
        const normY = isQuickClick
          ? (draftShape.y ?? 0)
          : rawH >= 0
          ? (draftShape.y ?? 0)
          : (draftShape.y ?? 0) + rawH;
        const minW = draftShape.type === 'textbox' ? 100 : 24;
        const minH = draftShape.type === 'textbox' ? 40 : 20;

        if (draftShape.type !== 'textbox' && Math.abs(rawW) < 8 && Math.abs(rawH) < 8) {
          setDraftShape(null);
          setInteractionMode('none');
          return;
        }

        finalized = {
          ...draftShape,
          x: normX,
          y: normY,
          width: isQuickClick ? 220 : Math.max(minW, Math.abs(rawW)),
          height: isQuickClick ? 68 : Math.max(minH, Math.abs(rawH)),
          scale: 1,
        };
      } else if (draftShape.type === 'arrow') {
        const x1 = draftShape.x ?? 0;
        const y1 = draftShape.y ?? 0;
        const x2 = draftShape.arrowEndX ?? x1;
        const y2 = draftShape.arrowEndY ?? y1;
        if (Math.hypot(x2 - x1, y2 - y1) < 10) {
          finalized = {
            ...draftShape,
            x: Math.max(12, x1 - 74),
            y: Math.min(imageHeight - 12, y1 + 44),
            arrowEndX: x1,
            arrowEndY: y1,
          };
        }
      }

      commitShapes([...shapes, finalized], true);
      setDraftShape(null);

      if (
        finalized.type === 'arrow' ||
        finalized.type === 'blur' ||
        finalized.type === 'rect' ||
        finalized.type === 'textbox'
      ) {
        setSelectedShapeId(finalized.id);
        if (finalized.type === 'textbox') {
          setEditingTextBoxId(finalized.id);
        }
      }
    } else if (
      (interactionMode === 'moving' ||
        interactionMode === 'resizing_se' ||
        interactionMode === 'moving_arrow_start' ||
        interactionMode === 'moving_arrow_end' ||
        interactionMode === 'pulling_pin_arrow') &&
      snapshotBeforeMoveRef.current
    ) {
      if (hasMovedRef.current) {
        setHistoryPast((prev) => [...prev.slice(-39), snapshotBeforeMoveRef.current!]);
        setHistoryFuture([]);
      }
      snapshotBeforeMoveRef.current = null;
    }

    hasMovedRef.current = false;
    setInteractionMode('none');
  };

  // Aplikace ořezu přímo na zdrojový obrázek a přepočet souřadnic tvarů
  const handleApplyCrop = async () => {
    const img = sourceImgRef.current;
    if (!img || !cropRect || cropRect.width < 20 || cropRect.height < 20) {
      onNotify('Vyberte nejprve tažením oblast ořezu (min. 20 × 20 px).', 'error');
      return;
    }

    const cx = Math.max(0, Math.round(cropRect.x));
    const cy = Math.max(0, Math.round(cropRect.y));
    const cw = Math.min(imageWidth - cx, Math.round(cropRect.width));
    const ch = Math.min(imageHeight - cy, Math.round(cropRect.height));

    const off = document.createElement('canvas');
    off.width = cw;
    off.height = ch;
    const ctx = off.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(img, cx, cy, cw, ch, 0, 0, cw, ch);
    const croppedUrl = off.toDataURL('image/png');
    off.width = 0;
    off.height = 0;

    // Posuneme existující tvary tak, aby seděly na oříznutém plátně
    const shiftedShapes: AnnotationShape[] = shapes.map((s) => ({
      ...s,
      ...(typeof s.x === 'number' ? { x: s.x - cx } : {}),
      ...(typeof s.y === 'number' ? { y: s.y - cy } : {}),
      ...(typeof s.arrowEndX === 'number' ? { arrowEndX: s.arrowEndX - cx } : {}),
      ...(typeof s.arrowEndY === 'number' ? { arrowEndY: s.arrowEndY - cy } : {}),
      ...(s.points ? { points: s.points.map((p) => ({ x: p.x - cx, y: p.y - cy })) } : {}),
    }));

    onReplaceImage(croppedUrl, cw, ch, snipTitle);
    onShapesChange(shiftedShapes);
    setCropRect(null);
    setActiveTool('select');
    onNotify(`Obrázek oříznut na ${cw} × ${ch} px.`, 'success');
  };

  const updateSelectedShape = (patch: Partial<AnnotationShape>) => {
    if (!selectedShapeId) return;
    commitShapes(
      shapes.map((s) => (s.id === selectedShapeId ? { ...s, ...patch } : s)),
      true
    );
  };

  const hasPins = useMemo(() => shapes.some((s) => s.type === 'pin'), [shapes]);

  const handleExportDownload = (format: ExportFormat) => {
    const img = sourceImgRef.current;
    if (!img) return;
    const dataUrl = exportAnnotatedCanvas(img, shapes, null, format, 0.94);
    const ext = format === 'image/jpeg' ? 'jpg' : 'png';
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    downloadDataUrl(dataUrl, `snipmark-${stamp}.${ext}`);

    const notesText = buildPinNotesText(snipTitle, shapes);
    if (notesText) {
      window.setTimeout(() => {
        downloadTextFile(notesText, `snipmark-${stamp}.txt`);
      }, 180);
      onNotify(`Výstřižek uložen jako ${ext.toUpperCase()} + popisky bodů (TXT).`, 'success');
    } else {
      onNotify(`Výstřižek uložen jako ${ext.toUpperCase()}.`, 'success');
    }
  };

  const handleExportPinNotesOnly = () => {
    const notesText = buildPinNotesText(snipTitle, shapes);
    if (!notesText) {
      onNotify('Na plátně nejsou žádné číslované body k exportu.', 'error');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    downloadTextFile(notesText, `snipmark-${stamp}-body.txt`);
    onNotify('Seznam číslovaných bodů uložen jako TXT.', 'success');
  };

  const handleCopyImage = async () => {
    const img = sourceImgRef.current;
    if (!img) return;
    const dataUrl = exportAnnotatedCanvas(img, shapes, null, 'image/png');
    const ok = await copyDataUrlToClipboard(dataUrl, isEmbedMode);
    if (ok) {
      onNotify('Výstřižek zkopírován do schránky.', 'success');
    } else {
      onNotify('Kopírování do schránky blokuje prohlížeč — použijte stažení PNG.', 'error');
    }
  };

  const handleSaveToHistory = () => {
    const img = sourceImgRef.current;
    if (!img) return;
    const previewUrl = exportAnnotatedCanvas(img, shapes, null, 'image/jpeg', 0.85);
    onSaveSnip(previewUrl);
    if (isEmbedMode && window.parent !== window) {
      const fullPng = exportAnnotatedCanvas(img, shapes, null, 'image/png');
      window.parent.postMessage(
        {
          type: 'ANNOTATION_SAVED',
          dataUrl: fullPng,
          title: snipTitle,
          shapesCount: shapes.length,
        },
        '*'
      );
    }
  };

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

  const handleSubmitHostSave = async (closeAfterSave = false) => {
    if (!onHostSave || hostSavePending) return;
    const img = sourceImgRef.current;
    if (!img) return;
    setEditingTextBoxId(null);
    setHostSavePending(true);
    setHostSaveAction(closeAfterSave ? 'save-close' : 'save');
    setHostSaveError(null);
    try {
      const imageDataUrl = exportAnnotatedCanvas(img, shapes, cropRect, 'image/png');
      const dims = await getImageDimensions(imageDataUrl).catch(() => ({
        width: imageWidth,
        height: imageHeight,
      }));
      const result = await onHostSave({
        imageDataUrl,
        width: dims.width,
        height: dims.height,
        note: hostSaveNote.trim(),
      });
      if (result.ok) {
        setHostSaveNote('');
        setHostSavePopoverOpen(false);
        onNotify('Uloženo do aplikace.', 'success');
        if (closeAfterSave) {
          handleSaveToHistory();
          onCloseEmbed?.();
        }
      } else {
        const msg = result.error || 'Uložení do aplikace se nezdařilo.';
        setHostSaveError(msg);
        onNotify(msg, 'error');
      }
    } catch {
      const msg = 'Nepodařilo se připravit snímek pro uložení.';
      setHostSaveError(msg);
      onNotify(msg, 'error');
    } finally {
      setHostSavePending(false);
      setHostSaveAction(null);
    }
  };

  const handleFileImport = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      onNotify('Vyberte prosím obrázek (PNG, JPG nebo WebP).', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result || '');
      try {
        const dims = await getImageDimensions(dataUrl);
        onReplaceImage(dataUrl, dims.width, dims.height, file.name.replace(/\.[^.]+$/, ''));
        setHistoryPast([]);
        setHistoryFuture([]);
        setSelectedShapeId(null);
        setCropRect(null);
        onNotify(`Načten obrázek ${file.name} (${dims.width} × ${dims.height} px).`, 'success');
      } catch {
        onNotify('Soubor se nepodařilo načíst jako obrázek.', 'error');
      }
    };
    reader.readAsDataURL(file);
  };

  const startHandleDrag = (
    e: React.PointerEvent,
    mode: 'resizing_se' | 'moving_arrow_start' | 'moving_arrow_end' | 'pulling_pin_arrow'
  ) => {
    e.stopPropagation();
    if (!selectedShape) return;
    const canvas = canvasRef.current;
    if (canvas) {
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      dragStartRef.current = {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleY,
      };
      canvas.setPointerCapture(e.pointerId);
    }
    hasMovedRef.current = false;
    originalShapeRef.current = structuredClone(selectedShape);
    snapshotBeforeMoveRef.current = shapes;
    setInteractionMode(mode);
  };

  const selectedBounds = useMemo(
    () => (selectedShape ? getShapeBoundingBox(selectedShape) : null),
    [selectedShape]
  );

  const scaledW = Math.round(imageWidth * zoom);
  const scaledH = Math.round(imageHeight * zoom);

  return (
    <div
      className="flex flex-col flex-1 min-h-0 bg-slate-50"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingFile(true);
      }}
      onDragLeave={() => setIsDraggingFile(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingFile(false);
        const file = e.dataTransfer.files?.[0];
        if (file) handleFileImport(file);
      }}
    >
      {/* Horní kontextová lišta editoru */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-white border-b border-slate-200 shrink-0">
        <div className="flex items-center gap-3 flex-wrap">
          {/* Barvy */}
          <div className="flex items-center gap-1.5" role="group" aria-label="Výběr barvy">
            {PALETTE.map((c) => {
              const isCurrent =
                selectedShape && selectedShape.type !== 'blur'
                  ? selectedShape.color === c.hex
                  : activeColor === c.hex;
              return (
                <button
                  key={c.hex}
                  type="button"
                  title={c.name}
                  onClick={() => {
                    setActiveColor(c.hex);
                    if (selectedShape && selectedShape.type !== 'blur') {
                      updateSelectedShape({ color: c.hex });
                    }
                  }}
                  className={`w-6 h-6 rounded-md border transition-transform cursor-pointer ${
                    isCurrent
                      ? 'scale-110 ring-2 ring-blue-600 ring-offset-1 border-white'
                      : 'border-slate-300 hover:scale-105'
                  }`}
                  style={{ backgroundColor: c.hex }}
                  aria-label={`Barva ${c.name}`}
                />
              );
            })}
          </div>

          <div className="h-5 w-px bg-slate-200" />

          {/* Kontextové volby podle aktivního nebo vybraného nástroje */}
          {activeTool === 'blur' || selectedShape?.type === 'blur' ? (
            <div className="flex items-center gap-2">
              <div className="flex items-center p-0.5 bg-slate-100 rounded-lg border border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setActiveBlurMode('gaussian');
                    if (selectedShape?.type === 'blur') {
                      updateSelectedShape({ blurMode: 'gaussian' });
                    }
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    (selectedShape?.type === 'blur' ? selectedShape.blurMode ?? 'gaussian' : activeBlurMode) ===
                    'gaussian'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Rozmazání
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveBlurMode('pixelate');
                    if (selectedShape?.type === 'blur') {
                      updateSelectedShape({ blurMode: 'pixelate' });
                    }
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    (selectedShape?.type === 'blur' ? selectedShape.blurMode ?? 'gaussian' : activeBlurMode) ===
                    'pixelate'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Mozaika
                </button>
              </div>
              <div className="flex items-center gap-1">
                {BLUR_STEPS.map((step) => {
                  const active =
                    (selectedShape?.type === 'blur'
                      ? selectedShape.blurRadius ?? 6
                      : activeBlurRadius) === step;
                  return (
                    <button
                      key={step}
                      type="button"
                      onClick={() => {
                        setActiveBlurRadius(step);
                        if (selectedShape?.type === 'blur') {
                          updateSelectedShape({ blurRadius: step });
                        }
                      }}
                      className={`px-2 py-1 text-xs font-mono tabular-nums rounded-md border transition-colors cursor-pointer ${
                        active
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {step}px
                    </button>
                  );
                })}
              </div>
            </div>
          ) : activeTool === 'crop' ? (
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-600 font-mono tabular-nums">
                {cropRect && cropRect.width >= 10
                  ? `${Math.round(cropRect.width)} × ${Math.round(cropRect.height)} px`
                  : 'Táhněte na plátně pro výběr oblasti'}
              </span>
              <button
                type="button"
                onClick={handleApplyCrop}
                disabled={!cropRect || cropRect.width < 20 || cropRect.height < 20}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5" />
                Použít ořez
              </button>
              <button
                type="button"
                onClick={() => {
                  setCropRect(null);
                  setActiveTool('select');
                }}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                Zrušit
              </button>
            </div>
          ) : activeTool === 'textbox' || selectedShape?.type === 'textbox' ? (
            <div className="flex items-center gap-2 flex-wrap" role="group" aria-label="Velikost písma">
              <span className="text-xs text-slate-500">Velikost textu</span>
              <div className="inline-flex items-center gap-0.5 bg-slate-100 rounded-lg p-0.5 border border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    const current = selectedShape?.type === 'textbox' ? selectedShape.fontSize ?? 15 : activeFontSize;
                    const next = Math.max(10, current - 2);
                    setActiveFontSize(next);
                    if (selectedShape?.type === 'textbox') {
                      updateSelectedShape({ fontSize: next });
                    }
                  }}
                  title="Zmenšit text"
                  className="p-1 text-slate-600 hover:text-slate-900 rounded cursor-pointer"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="px-1.5 text-xs font-mono tabular-nums text-slate-900">
                  {selectedShape?.type === 'textbox' ? selectedShape.fontSize ?? 15 : activeFontSize}px
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const current = selectedShape?.type === 'textbox' ? selectedShape.fontSize ?? 15 : activeFontSize;
                    const next = Math.min(72, current + 2);
                    setActiveFontSize(next);
                    if (selectedShape?.type === 'textbox') {
                      updateSelectedShape({ fontSize: next });
                    }
                  }}
                  title="Zvětšit text"
                  className="p-1 text-slate-600 hover:text-slate-900 rounded cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="hidden sm:flex items-center gap-1">
                {[13, 16, 22, 30, 40].map((size) => {
                  const current = selectedShape?.type === 'textbox' ? selectedShape.fontSize ?? 15 : activeFontSize;
                  const isActive = current === size;
                  return (
                    <button
                      key={size}
                      type="button"
                      onClick={() => {
                        setActiveFontSize(size);
                        if (selectedShape?.type === 'textbox') {
                          updateSelectedShape({ fontSize: size });
                        }
                      }}
                      className={`px-2 py-1 text-xs font-mono tabular-nums rounded-md border transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {size}px
                    </button>
                  );
                })}
              </div>
            </div>
          ) : activeTool === 'rect' || selectedShape?.type === 'rect' ? (
            (() => {
              const selRect = selectedShape?.type === 'rect' ? selectedShape : null;
              const currentKind: RectShapeKind = selRect ? selRect.shapeKind ?? 'rect' : activeShapeKind;
              const currentFillColor = selRect ? selRect.fillColor ?? null : activeFillColor;
              const currentFillOpacity = selRect ? selRect.fillOpacity ?? 0.25 : activeFillOpacity;
              const currentArrowStart = selRect ? Boolean(selRect.lineArrowStart) : activeLineArrowStart;
              const currentArrowEnd = selRect ? Boolean(selRect.lineArrowEnd) : activeLineArrowEnd;

              return (
                <div className="flex items-center gap-2.5 flex-wrap">
                  {/* Přepínač 5 základních tvarů */}
                  <div
                    className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg border border-slate-200 gap-0.5"
                    role="group"
                    aria-label="Typ tvaru"
                  >
                    {SHAPE_KIND_OPTIONS.map((opt) => {
                      const isActive = currentKind === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          title={opt.label}
                          aria-label={opt.label}
                          aria-pressed={isActive}
                          onClick={() => {
                            setActiveShapeKind(opt.id);
                            if (selRect) {
                              commitShapes(
                                shapes.map((s) =>
                                  s.id === selRect.id ? convertRectShapeKind(s, opt.id) : s
                                ),
                                true
                              );
                            }
                          }}
                          className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {renderShapeKindIcon(opt.id)}
                          <span className="hidden xl:inline">{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {currentKind === 'line' ? (
                    <div className="flex items-center gap-1" role="group" aria-label="Šipky na koncích čáry">
                      <span className="text-xs text-slate-500 mr-0.5">Šipky</span>
                      <button
                        type="button"
                        onClick={() => {
                          const next = !currentArrowStart;
                          setActiveLineArrowStart(next);
                          if (selRect) updateSelectedShape({ lineArrowStart: next });
                        }}
                        title="Přidat/odebrat šipku vlevo (začátek čáry)"
                        aria-pressed={currentArrowStart}
                        className={`px-2 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                          currentArrowStart
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        ← Vlevo
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = !currentArrowEnd;
                          setActiveLineArrowEnd(next);
                          if (selRect) updateSelectedShape({ lineArrowEnd: next });
                        }}
                        title="Přidat/odebrat šipku vpravo (konec čáry)"
                        aria-pressed={currentArrowEnd}
                        className={`px-2 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                          currentArrowEnd
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        Vpravo →
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Výplň tvaru">
                      <span className="text-xs text-slate-500">Výplň</span>
                      <button
                        type="button"
                        title="Bez výplně"
                        aria-label="Bez výplně"
                        aria-pressed={!currentFillColor}
                        onClick={() => {
                          setActiveFillColor(null);
                          if (selRect) updateSelectedShape({ fillColor: null });
                        }}
                        className={`w-6 h-6 rounded-md border flex items-center justify-center bg-white transition-transform cursor-pointer ${
                          !currentFillColor
                            ? 'ring-2 ring-blue-600 ring-offset-1 border-slate-400 text-slate-900'
                            : 'border-slate-300 text-slate-400 hover:text-slate-700'
                        }`}
                      >
                        <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                          <line x1="2.5" y1="13.5" x2="13.5" y2="2.5" className="text-rose-500" />
                        </svg>
                      </button>
                      {PALETTE.map((c) => {
                        const isFillSel = currentFillColor === c.hex;
                        return (
                          <button
                            key={`fill-${c.hex}`}
                            type="button"
                            title={`Výplň: ${c.name}`}
                            aria-label={`Výplň ${c.name}`}
                            onClick={() => {
                              setActiveFillColor(c.hex);
                              const nextOp = currentFillOpacity > 0 ? currentFillOpacity : 0.25;
                              setActiveFillOpacity(nextOp);
                              if (selRect) {
                                updateSelectedShape({ fillColor: c.hex, fillOpacity: nextOp });
                              }
                            }}
                            className={`w-5 h-5 rounded-md border transition-transform cursor-pointer ${
                              isFillSel
                                ? 'scale-110 ring-2 ring-blue-600 ring-offset-1 border-white'
                                : 'border-slate-300 hover:scale-105'
                            }`}
                            style={{ backgroundColor: c.hex }}
                          />
                        );
                      })}
                      <label
                        title="Vlastní barva výplně"
                        className="w-5 h-5 rounded-md border border-slate-300 overflow-hidden cursor-pointer relative shrink-0"
                        style={{
                          background: currentFillColor ?? 'conic-gradient(#ef4444, #eab308, #16a34a, #2563eb, #ef4444)',
                        }}
                      >
                        <input
                          type="color"
                          aria-label="Vlastní barva výplně"
                          value={currentFillColor ?? activeColor}
                          onChange={(e) => {
                            const hex = e.target.value;
                            const nextOp = currentFillOpacity > 0 ? currentFillOpacity : 0.25;
                            setActiveFillColor(hex);
                            setActiveFillOpacity(nextOp);
                            if (selRect) {
                              onShapesChange(
                                shapes.map((s) =>
                                  s.id === selRect.id
                                    ? { ...s, fillColor: hex, fillOpacity: nextOp }
                                    : s
                                )
                              );
                            }
                          }}
                          className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
                        />
                      </label>
                      {currentFillColor && (
                        <div className="flex items-center gap-1.5 ml-1">
                          <input
                            type="range"
                            min={5}
                            max={100}
                            step={5}
                            aria-label="Průhlednost výplně"
                            title="Průhlednost výplně"
                            value={Math.round(currentFillOpacity * 100)}
                            onPointerDown={() => {
                              if (selRect) snapshotBeforeMoveRef.current = shapes;
                            }}
                            onChange={(e) => {
                              const op = Math.max(0.05, Math.min(1, Number(e.target.value) / 100));
                              setActiveFillOpacity(op);
                              if (selRect) {
                                onShapesChange(
                                  shapes.map((s) =>
                                    s.id === selRect.id ? { ...s, fillOpacity: op } : s
                                  )
                                );
                              }
                            }}
                            onPointerUp={() => {
                              if (selRect && snapshotBeforeMoveRef.current) {
                                setHistoryPast((prev) => [
                                  ...prev.slice(-39),
                                  snapshotBeforeMoveRef.current!,
                                ]);
                                setHistoryFuture([]);
                                snapshotBeforeMoveRef.current = null;
                              }
                            }}
                            className="w-16 accent-blue-600 cursor-pointer"
                          />
                          <span className="text-xs font-mono tabular-nums text-slate-700 w-9">
                            {Math.round(currentFillOpacity * 100)}%
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="h-5 w-px bg-slate-200" />

                  <div className="flex items-center gap-1" role="group" aria-label="Tloušťka čáry">
                    <span className="text-xs text-slate-500 mr-0.5">Obrys</span>
                    {[2, 4, 6, 8].map((w) => {
                      const isActive = selRect
                        ? selRect.strokeWidth === w
                        : activeStrokeWidth === w;
                      return (
                        <button
                          key={w}
                          type="button"
                          onClick={() => {
                            setActiveStrokeWidth(w);
                            if (selRect) updateSelectedShape({ strokeWidth: w });
                          }}
                          className={`px-2 py-1 text-xs font-mono tabular-nums rounded-md border transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          {w}px
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })()
          ) : (
            <div className="flex items-center gap-2 flex-wrap">
              {activeTool === 'select' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setIsPanHandActive((v) => !v);
                      setEditingTextBoxId(null);
                    }}
                    title="Ručka pro posun celého obrázku po plátně (když je plátno přiblížené; mimo objekty funguje posun tažením vždy)"
                    aria-pressed={isPanHandActive}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                      isPanHandActive
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <Hand className="w-3.5 h-3.5" />
                    Ručka
                  </button>
                  <div className="h-5 w-px bg-slate-200" />
                </>
              )}
              <div className="flex items-center gap-1" role="group" aria-label="Tloušťka čáry">
                <span className="text-xs text-slate-500 mr-1">Tloušťka</span>
                {[2, 4, 6, 8].map((w) => {
                  const isActive =
                    selectedShape && selectedShape.type !== 'blur' && selectedShape.type !== 'pin'
                      ? selectedShape.strokeWidth === w
                      : activeStrokeWidth === w;
                  return (
                    <button
                      key={w}
                      type="button"
                      onClick={() => {
                        setActiveStrokeWidth(w);
                        if (selectedShape && selectedShape.type !== 'blur') {
                          updateSelectedShape({ strokeWidth: w });
                        }
                      }}
                      className={`px-2 py-1 text-xs font-mono tabular-nums rounded-md border transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {w}px
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="h-5 w-px bg-slate-200 hidden sm:block" />

          {/* Historie zpět / vpřed / vyčistit */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleUndo}
              disabled={historyPast.length === 0}
              title="Zpět (Ctrl+Z)"
              className="p-1.5 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={historyFuture.length === 0}
              title="Vpřed (Ctrl+Y)"
              className="p-1.5 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
            >
              <Redo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (shapes.length === 0) return;
                commitShapes([], true);
                setSelectedShapeId(null);
                setEditingTextBoxId(null);
                onNotify('Všechny anotace byly vymazány.');
              }}
              disabled={shapes.length === 0}
              title="Smazat všechny anotace"
              className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-35 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Pravá strana: vstupní akce + zoom + export */}
        <div className="flex items-center gap-2 flex-wrap">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleFileImport(file);
              e.target.value = '';
            }}
          />

          <input
            ref={textBoxFileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              const target = uploadTargetTextBoxRef.current;
              if (file && target) {
                insertImageBlobIntoTextBox(
                  target.shapeId,
                  file,
                  target.targetTextBlockId,
                  target.cursorOffset
                );
              }
              uploadTargetTextBoxRef.current = null;
              e.target.value = '';
            }}
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Nahrát obrázek z počítače (nebo přetáhněte soubor / Ctrl+V)"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            Nahrát
          </button>

          <div className="inline-flex items-stretch rounded-lg">
            <button
              type="button"
              onClick={onSystemCapture}
              title={
                captureCountdown !== null
                  ? 'Kliknutím zrušíte odpočet (nebo stiskněte Esc)'
                  : captureDelay > 0
                  ? `Zachytit obrazovku se zpožděním ${captureDelay} s`
                  : 'Zachytit libovolné okno nebo obrazovku přes prohlížeč'
              }
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                onCaptureDelayChange ? 'rounded-l-lg' : 'rounded-lg'
              } ${
                captureCountdown !== null
                  ? 'bg-amber-600 text-white border-amber-600 hover:bg-amber-700 font-semibold'
                  : 'text-slate-700 bg-white border-slate-200 hover:bg-slate-50'
              }`}
            >
              {captureCountdown !== null ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-white animate-pulse" aria-hidden="true" />
                  <span className="font-mono tabular-nums">Fotím za {captureCountdown} s</span>
                  <X className="w-3.5 h-3.5" />
                </>
              ) : (
                <>
                  <Monitor className="w-3.5 h-3.5" />
                  Snímat obrazovku
                </>
              )}
            </button>

            {onCaptureDelayChange && (
              <label
                title="Zpoždění snímku (pro zachycení tooltipů)"
                className={`inline-flex items-center gap-1 px-2 py-1.5 text-xs font-mono tabular-nums border border-l-0 rounded-r-lg transition-colors ${
                  captureCountdown !== null
                    ? 'bg-amber-50 text-amber-800 border-amber-600 opacity-70 cursor-not-allowed'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100 cursor-pointer'
                }`}
              >
                <Clock className="w-3 h-3 text-slate-500 shrink-0" />
                <select
                  aria-label="Zpoždění snímku obrazovky"
                  disabled={captureCountdown !== null}
                  value={captureDelay}
                  onChange={(e) =>
                    onCaptureDelayChange(Number(e.target.value) as CaptureDelaySeconds)
                  }
                  className="bg-transparent text-xs font-mono tabular-nums text-slate-700 focus:outline-none cursor-pointer disabled:cursor-not-allowed"
                >
                  {CAPTURE_DELAY_OPTIONS.map((sec) => (
                    <option key={sec} value={sec}>
                      {sec}s
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          <div className="h-5 w-px bg-slate-200 hidden md:block" />

          {/* Zoom */}
          <div className="hidden md:flex items-center gap-0.5 bg-slate-100 rounded-lg p-0.5 border border-slate-200">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Math.round((z - ZOOM_STEP) * 100) / 100))}
              title="Oddálit (Ctrl+- / Ctrl+kolečko)"
              className="p-1 text-slate-600 hover:text-slate-900 rounded cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={fitCanvasToViewport}
              title="Přizpůsobit oknu (Ctrl+0)"
              className="px-1.5 text-xs font-mono tabular-nums text-slate-700 hover:text-slate-900 cursor-pointer"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Math.round((z + ZOOM_STEP) * 100) / 100))}
              title="Přiblížit (Ctrl++ / Ctrl+kolečko)"
              className="p-1 text-slate-600 hover:text-slate-900 rounded cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleCopyImage}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            <ClipboardCopy className="w-3.5 h-3.5" />
            Kopírovat
          </button>

          <button
            type="button"
            onClick={() => handleExportDownload('image/png')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            PNG
          </button>

          <button
            type="button"
            onClick={() => handleExportDownload('image/jpeg')}
            className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            JPG
          </button>

          <button
            type="button"
            onClick={handleExportPinNotesOnly}
            disabled={!hasPins}
            title="Stáhnout jen seznam číslovaných bodů a jejich popisků (.txt)"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5" />
            TXT
          </button>

          {!isEmbedMode && (
            <button
              type="button"
              onClick={handleSaveToHistory}
              title="Uložit výstřižek do lokální historie"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5" />
              Uložit
            </button>
          )}

          {isEmbedMode && hostSaveEnabled && onHostSave && (
            <div ref={hostSaveWrapRef} className="relative">
              <button
                type="button"
                disabled={hostSavePending}
                onClick={handleOpenHostSavePopover}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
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
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault();
                      handleSubmitHostSave(false);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      if (!hostSavePending) setHostSavePopoverOpen(false);
                    }
                  }}
                  className="absolute right-0 top-full mt-2 w-[400px] max-w-[calc(100vw-24px)] bg-white border border-slate-200 rounded-xl shadow-lg p-3.5 z-50 text-slate-900"
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-semibold text-slate-900">
                      Poznámka ke snímku
                    </span>
                    <span className="text-[11px] text-slate-500">Volitelné</span>
                  </div>

                  <textarea
                    ref={hostSaveTextareaRef}
                    rows={3}
                    maxLength={2000}
                    value={hostSaveNote}
                    onChange={(e) => setHostSaveNote(e.target.value)}
                    placeholder="Popište, čeho se pořízený snímek týká…"
                    className="w-full px-2.5 py-2 text-xs leading-relaxed bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-blue-600 focus:outline-none resize-y min-h-[68px] max-h-40"
                  />

                  {hostSaveError && (
                    <div className="mt-2 px-2.5 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-[11px] text-rose-700 leading-snug">
                      {hostSaveError}
                    </div>
                  )}

                  <div className="mt-2.5 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500 whitespace-nowrap">Ctrl+Enter uloží</span>
                    <div className="inline-flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={hostSavePending}
                        onClick={() => setHostSavePopoverOpen(false)}
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        Zrušit
                      </button>
                      <button
                        type="button"
                        disabled={hostSavePending}
                        onClick={() => handleSubmitHostSave(false)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-700 rounded-lg cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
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
                        onClick={() => handleSubmitHostSave(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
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

          {isEmbedMode && onCloseEmbed && (
            <button
              type="button"
              onClick={() => {
                handleSaveToHistory();
                onCloseEmbed();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <X className="w-3.5 h-3.5" />
              Zavřít vrstvu
            </button>
          )}
        </div>
      </div>

      {/* Hlavní tělo: levá lišta nástrojů + plátno + pravý inspektor */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Levý panel nástrojů */}
        <aside
          aria-label="Nástroje anotace"
          className="w-14 bg-white border-r border-slate-200 flex flex-col items-center py-3 gap-1 shrink-0 overflow-y-auto"
        >
          {TOOL_LIST.map((tool) => {
            const isActive = activeTool === tool.id;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => {
                  setActiveTool(tool.id);
                  if (tool.id !== 'crop') setCropRect(null);
                  if (tool.id !== 'select') {
                    setEditingTextBoxId(null);
                    setIsPanHandActive(false);
                  }
                }}
                title={`${tool.label} (${tool.shortcut})`}
                aria-label={tool.label}
                aria-pressed={isActive}
                className={`relative w-10 h-10 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {tool.icon}
                <span
                  className={`absolute bottom-0.5 right-1 text-[9px] font-mono leading-none ${
                    isActive ? 'text-blue-100' : 'text-slate-400'
                  }`}
                >
                  {tool.shortcut}
                </span>
              </button>
            );
          })}
        </aside>

        {/* Centrální plocha plátna */}
        <div
          ref={viewportRef}
          onPointerDown={(e) => {
            if (activeTool !== 'select' || e.button !== 0) return;
            if (e.target !== viewportRef.current) return;
            const vp = viewportRef.current;
            if (!vp) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            panStartRef.current = {
              clientX: e.clientX,
              clientY: e.clientY,
              scrollLeft: vp.scrollLeft,
              scrollTop: vp.scrollTop,
            };
            setSelectedShapeId(null);
            setEditingTextBoxId(null);
            setInteractionMode('panning');
          }}
          onPointerMove={(e) => {
            if (interactionMode !== 'panning') return;
            const vp = viewportRef.current;
            if (!vp) return;
            vp.scrollLeft = panStartRef.current.scrollLeft - (e.clientX - panStartRef.current.clientX);
            vp.scrollTop = panStartRef.current.scrollTop - (e.clientY - panStartRef.current.clientY);
          }}
          onPointerUp={() => {
            if (interactionMode === 'panning') setInteractionMode('none');
          }}
          onPointerCancel={() => {
            if (interactionMode === 'panning') setInteractionMode('none');
          }}
          style={{
            cursor:
              interactionMode === 'panning'
                ? 'grabbing'
                : activeTool === 'select'
                ? 'grab'
                : undefined,
          }}
          className="relative flex-1 overflow-auto canvas-backdrop-grid flex p-6"
        >
          {isDraggingFile && (
            <div className="absolute inset-4 z-40 rounded-xl border-2 border-dashed border-blue-500 bg-blue-50/90 flex items-center justify-center pointer-events-none">
              <p className="text-sm font-semibold text-blue-900">
                Pusťte obrázek pro otevření v editoru
              </p>
            </div>
          )}

          <div
            className="relative m-auto bg-white shadow-sm border border-slate-300 select-none shrink-0"
            style={{ width: scaledW, height: scaledH }}
          >
            <canvas
              ref={canvasRef}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              onPointerLeave={() => {
                if (interactionMode === 'none') setHoveredShapeId(null);
              }}
              onDoubleClick={(e) => {
                const { x, y } = getImageCoords(e);
                const hit = findShapeAtPoint(shapes, x, y);
                if (hit && hit.type === 'textbox') {
                  setSelectedShapeId(hit.id);
                  setEditingTextBoxId(hit.id);
                }
              }}
              onContextMenu={(e) => {
                const { x, y } = getImageCoords(e);
                const hit = findShapeAtPoint(shapes, x, y);
                if (hit && hit.type === 'textbox') {
                  e.preventDefault();
                  setSelectedShapeId(hit.id);
                  setContextMenuState({
                    shapeId: hit.id,
                    x: e.clientX,
                    y: e.clientY,
                  });
                }
              }}
              style={{
                width: scaledW,
                height: scaledH,
                cursor:
                  interactionMode === 'moving' || interactionMode === 'panning'
                    ? 'grabbing'
                    : activeTool === 'select' && isPanHandActive
                    ? 'grab'
                    : activeTool === 'crop'
                    ? 'crosshair'
                    : activeTool === 'eraser'
                    ? 'cell'
                    : hoveredShapeId
                    ? activeTool === 'select'
                      ? 'move'
                      : 'grab'
                    : activeTool === 'select'
                    ? 'grab'
                    : 'crosshair',
              }}
              className="block touch-none"
            />

            {/* Přímý blokový editor textového pole (text + obrázek) nad plátnem */}
            {editingTextBoxId &&
              (() => {
                const tb = shapes.find((s) => s.id === editingTextBoxId);
                if (!tb || tb.type !== 'textbox') return null;
                return (
                  <TextBoxInlineEditor
                    shape={tb}
                    zoom={zoom}
                    isCropModalOpen={cropModalShapeId === tb.id}
                    isContextMenuOpen={contextMenuState?.shapeId === tb.id}
                    onUpdateShape={(patch, pushHistory = false) => {
                      const nextShapes = shapes.map((s) =>
                        s.id === tb.id ? { ...s, ...patch } : s
                      );
                      if (pushHistory) {
                        commitShapes(nextShapes, true);
                      } else {
                        onShapesChange(nextShapes);
                      }
                    }}
                    onPasteImageIntoBlock={(file, targetBlockId, cursorOffset) => {
                      insertImageBlobIntoTextBox(tb.id, file, targetBlockId, cursorOffset);
                    }}
                    onOpenContextMenu={(clientX, clientY, targetTextBlockId, cursorOffset) => {
                      setContextMenuState({
                        shapeId: tb.id,
                        x: clientX,
                        y: clientY,
                        targetTextBlockId,
                        cursorOffset,
                      });
                    }}
                    onOpenCropModal={() => setCropModalShapeId(tb.id)}
                    onClose={() => setEditingTextBoxId(null)}
                  />
                );
              })()}

            {/* Interaktivní překryv ořezu */}
            {activeTool === 'crop' && cropRect && cropRect.width >= 4 && cropRect.height >= 4 && (
              <div
                className="pointer-events-none absolute inset-0 z-20"
                style={{ backgroundColor: 'rgba(15, 23, 42, 0.45)' }}
              >
                <div
                  className="absolute border-2 border-white shadow-[0_0_0_9999px_rgba(15,23,42,0.45)]"
                  style={{
                    left: cropRect.x * zoom,
                    top: cropRect.y * zoom,
                    width: cropRect.width * zoom,
                    height: cropRect.height * zoom,
                  }}
                >
                  <span className="absolute -top-7 left-0 px-2 py-0.5 bg-slate-900 text-white text-[11px] font-mono tabular-nums rounded">
                    {Math.round(cropRect.width)} × {Math.round(cropRect.height)} px
                  </span>
                </div>
              </div>
            )}

            {/* Úchyty a plovoucí mini-lišta pro vybranou ŠIPKU */}
            {selectedShape && selectedShape.type === 'arrow' && (() => {
              const x1 = (selectedShape.x ?? 0) * zoom;
              const y1 = (selectedShape.y ?? 0) * zoom;
              const x2 = (selectedShape.arrowEndX ?? selectedShape.x ?? 0) * zoom;
              const y2 = (selectedShape.arrowEndY ?? selectedShape.y ?? 0) * zoom;
              const midX = (x1 + x2) / 2;
              const topY = Math.max(8, Math.min(y1, y2) - 44);

              return (
                <>
                  <div
                    onPointerDown={(e) => startHandleDrag(e, 'moving_arrow_start')}
                    title="Tažením posunete začátek šipky"
                    style={{ left: x1 - 8, top: y1 - 8 }}
                    className={`${
                      interactionMode === 'none' ? 'pointer-events-auto' : 'pointer-events-none'
                    } absolute z-30 w-4 h-4 rounded-full bg-white border-2 border-slate-900 shadow cursor-grab active:cursor-grabbing`}
                  />
                  <div
                    onPointerDown={(e) => startHandleDrag(e, 'moving_arrow_end')}
                    title="Tažením namíříte hrot šipky"
                    style={{ left: x2 - 9, top: y2 - 9 }}
                    className={`${
                      interactionMode === 'none' ? 'pointer-events-auto' : 'pointer-events-none'
                    } absolute z-30 w-[18px] h-[18px] rounded-full bg-amber-400 border-2 border-slate-900 shadow cursor-grab active:cursor-grabbing`}
                  />
                  <div
                    onPointerDown={(e) => e.stopPropagation()}
                    style={{ left: Math.max(76, Math.min(scaledW - 76, midX)), top: topY }}
                    className={`${
                      interactionMode === 'none' ? 'pointer-events-auto' : 'pointer-events-none'
                    } absolute z-30 -translate-x-1/2 bg-slate-900 text-white px-2 py-1 rounded-lg shadow-md border border-slate-700 flex items-center gap-1 whitespace-nowrap`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        updateSelectedShape({
                          strokeWidth: Math.max(2, (selectedShape.strokeWidth || 4) - 1),
                        })
                      }
                      className="p-1 hover:bg-slate-800 rounded text-slate-300 hover:text-white cursor-pointer"
                      title="Ztenčit šipku"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="text-[11px] font-mono tabular-nums text-slate-200 px-1">
                      {selectedShape.strokeWidth || 4}px
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateSelectedShape({
                          strokeWidth: Math.min(12, (selectedShape.strokeWidth || 4) + 1),
                        })
                      }
                      className="p-1 hover:bg-slate-800 rounded text-slate-300 hover:text-white cursor-pointer"
                      title="Zesílit šipku"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                    <div className="h-3.5 w-px bg-slate-700 mx-0.5" />
                    <button
                      type="button"
                      onClick={handleDeleteSelected}
                      className="p-1 hover:bg-rose-600/30 rounded text-rose-400 hover:text-rose-200 cursor-pointer"
                      title="Smazat šipku (Delete)"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </>
              );
            })()}

            {/* Rámeček, úchyty a mini-lišta pro ostatní tvary (blur, rect, textbox, pin, pen) */}
            {selectedShape && selectedShape.type !== 'arrow' && selectedBounds && (() => {
              const bx = selectedBounds.x * zoom;
              const by = selectedBounds.y * zoom;
              const bw = selectedBounds.width * zoom;
              const bh = selectedBounds.height * zoom;
              const isLineShape = selectedShape.type === 'rect' && selectedShape.shapeKind === 'line';
              const canResize =
                selectedShape.type === 'blur' ||
                (selectedShape.type === 'rect' && !isLineShape) ||
                selectedShape.type === 'textbox' ||
                selectedShape.type === 'pin';
              const linePts = isLineShape ? getRectLineEndpoints(selectedShape) : null;

              return (
                <>
                  {!isLineShape && (
                    <div
                      className="pointer-events-none absolute z-20 border border-blue-600 rounded-[2px]"
                      style={{ left: bx - 2, top: by - 2, width: bw + 4, height: bh + 4 }}
                    />
                  )}

                  {isLineShape && linePts && (
                    <>
                      <div
                        onPointerDown={(e) => startHandleDrag(e, 'moving_arrow_start')}
                        title="Tažením posunete začátek čáry"
                        style={{ left: linePts.x1 * zoom - 8, top: linePts.y1 * zoom - 8 }}
                        className={`${
                          interactionMode === 'none' ? 'pointer-events-auto' : 'pointer-events-none'
                        } absolute z-30 w-4 h-4 rounded-full bg-white border-2 border-slate-900 shadow cursor-grab active:cursor-grabbing`}
                      />
                      <div
                        onPointerDown={(e) => startHandleDrag(e, 'moving_arrow_end')}
                        title="Tažením posunete konec čáry"
                        style={{ left: linePts.x2 * zoom - 9, top: linePts.y2 * zoom - 9 }}
                        className={`${
                          interactionMode === 'none' ? 'pointer-events-auto' : 'pointer-events-none'
                        } absolute z-30 w-[18px] h-[18px] rounded-full bg-amber-400 border-2 border-slate-900 shadow cursor-grab active:cursor-grabbing`}
                      />
                    </>
                  )}

                  {canResize && (
                    <div
                      onPointerDown={(e) => startHandleDrag(e, 'resizing_se')}
                      title="Tažením změníte velikost"
                      style={{ left: bx + bw - 6, top: by + bh - 6 }}
                      className={`${
                        interactionMode === 'none' ? 'pointer-events-auto' : 'pointer-events-none'
                      } absolute z-30 w-3.5 h-3.5 rounded-xs bg-white border-2 border-blue-600 shadow cursor-nwse-resize`}
                    />
                  )}

                  {(selectedShape.type === 'pin' || selectedShape.type === 'textbox') && (() => {
                    const defaultHandleX =
                      selectedShape.type === 'pin'
                        ? (selectedShape.x ?? 0) + (selectedShape.radius ?? DEFAULT_PIN_RADIUS) + 14
                        : selectedBounds.x + selectedBounds.width + 14;
                    const defaultHandleY =
                      selectedShape.type === 'pin'
                        ? (selectedShape.y ?? 0)
                        : selectedBounds.y + selectedBounds.height / 2;
                    return (
                      <div
                        onPointerDown={(e) => startHandleDrag(e, 'pulling_pin_arrow')}
                        title={
                          selectedShape.type === 'pin'
                            ? 'Tažením vytáhnete směrovou šipku z bodu'
                            : 'Tažením vytáhnete směrovou šipku z textového pole'
                        }
                        style={{
                          left: (selectedShape.arrowEndX ?? defaultHandleX) * zoom - 7,
                          top: (selectedShape.arrowEndY ?? defaultHandleY) * zoom - 7,
                        }}
                        className={`${
                          interactionMode === 'none' ? 'pointer-events-auto' : 'pointer-events-none'
                        } absolute z-30 w-3.5 h-3.5 rounded-full bg-amber-400 border-2 border-slate-900 shadow cursor-grab`}
                      />
                    );
                  })()}

                  {/* Plovoucí mini-lišta nad vybraným tvarem */}
                  <div
                    onPointerDown={(e) => e.stopPropagation()}
                    style={{
                      left: Math.max(
                        selectedShape.type === 'rect' ? 190 : 88,
                        Math.min(scaledW - (selectedShape.type === 'rect' ? 190 : 88), bx + bw / 2)
                      ),
                      top: Math.max(8, by - 44),
                    }}
                    className={`${
                      interactionMode === 'none' ? 'pointer-events-auto' : 'pointer-events-none'
                    } absolute z-30 -translate-x-1/2 bg-slate-900 text-white px-2 py-1 rounded-lg shadow-md border border-slate-700 flex items-center gap-1 whitespace-nowrap`}
                  >
                    {selectedShape.type === 'blur' && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedShape({
                              blurMode:
                                (selectedShape.blurMode ?? 'gaussian') === 'gaussian'
                                  ? 'pixelate'
                                  : 'gaussian',
                            })
                          }
                          className="px-1.5 py-0.5 text-[11px] font-medium bg-slate-800 hover:bg-slate-700 rounded text-slate-100 cursor-pointer"
                        >
                          {(selectedShape.blurMode ?? 'gaussian') === 'gaussian'
                            ? 'Rozmazání'
                            : 'Mozaika'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const cur = selectedShape.blurRadius ?? 6;
                            const idx = BLUR_STEPS.indexOf(cur);
                            const next = BLUR_STEPS[(idx + 1) % BLUR_STEPS.length];
                            updateSelectedShape({ blurRadius: next });
                          }}
                          className="px-1.5 py-0.5 text-[11px] font-mono tabular-nums bg-slate-800 hover:bg-slate-700 rounded text-slate-200 cursor-pointer"
                          title="Přepnout sílu rozmazání"
                        >
                          {selectedShape.blurRadius ?? 6}px
                        </button>
                        <div className="h-3.5 w-px bg-slate-700 mx-0.5" />
                      </>
                    )}

                    {selectedShape.type === 'rect' && (() => {
                      const curKind = selectedShape.shapeKind ?? 'rect';
                      const curFill = selectedShape.fillColor ?? null;
                      const curOpacity = selectedShape.fillOpacity ?? 0.25;
                      return (
                        <>
                          {SHAPE_KIND_OPTIONS.map((opt) => {
                            const active = curKind === opt.id;
                            return (
                              <button
                                key={`mini-shape-${opt.id}`}
                                type="button"
                                title={`Změnit tvar na: ${opt.label}`}
                                onClick={() => {
                                  setActiveShapeKind(opt.id);
                                  commitShapes(
                                    shapes.map((s) =>
                                      s.id === selectedShape.id ? convertRectShapeKind(s, opt.id) : s
                                    ),
                                    true
                                  );
                                }}
                                className={`p-1 rounded cursor-pointer transition-colors ${
                                  active
                                    ? 'bg-blue-600 text-white'
                                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                                }`}
                              >
                                {renderShapeKindIcon(opt.id, 'w-3.5 h-3.5')}
                              </button>
                            );
                          })}
                          <div className="h-3.5 w-px bg-slate-700 mx-0.5" />

                          {curKind === 'line' ? (
                            <>
                              <button
                                type="button"
                                title="Šipka vlevo (začátek čáry)"
                                onClick={() => {
                                  const next = !selectedShape.lineArrowStart;
                                  setActiveLineArrowStart(next);
                                  updateSelectedShape({ lineArrowStart: next });
                                }}
                                className={`px-1.5 py-0.5 text-[11px] font-medium rounded cursor-pointer ${
                                  selectedShape.lineArrowStart
                                    ? 'bg-blue-600 text-white'
                                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                                }`}
                              >
                                ←
                              </button>
                              <button
                                type="button"
                                title="Šipka vpravo (konec čáry)"
                                onClick={() => {
                                  const next = !selectedShape.lineArrowEnd;
                                  setActiveLineArrowEnd(next);
                                  updateSelectedShape({ lineArrowEnd: next });
                                }}
                                className={`px-1.5 py-0.5 text-[11px] font-medium rounded cursor-pointer ${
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
                                  setActiveFillColor(null);
                                  updateSelectedShape({ fillColor: null });
                                }}
                                className={`w-4 h-4 rounded-xs border flex items-center justify-center cursor-pointer ${
                                  !curFill
                                    ? 'border-white bg-slate-700'
                                    : 'border-slate-600 bg-slate-800 hover:border-slate-400'
                                }`}
                              >
                                <span className="block w-3 h-[1.5px] bg-rose-400 -rotate-45" />
                              </button>
                              {PALETTE.map((c) => (
                                <button
                                  key={`mini-fill-${c.hex}`}
                                  type="button"
                                  title={`Výplň: ${c.name}`}
                                  onClick={() => {
                                    const nextOp = curOpacity > 0 ? curOpacity : 0.25;
                                    setActiveFillColor(c.hex);
                                    setActiveFillOpacity(nextOp);
                                    updateSelectedShape({ fillColor: c.hex, fillOpacity: nextOp });
                                  }}
                                  style={{ backgroundColor: c.hex }}
                                  className={`w-3.5 h-3.5 rounded-xs border cursor-pointer ${
                                    curFill === c.hex
                                      ? 'border-white ring-1 ring-blue-400 scale-110'
                                      : 'border-slate-600 hover:scale-105'
                                  }`}
                                />
                              ))}
                              {curFill && (
                                <div className="flex items-center gap-1 ml-0.5">
                                  <button
                                    type="button"
                                    title="Snížit krytí výplně"
                                    onClick={() => {
                                      const nextOp = Math.max(0.1, Math.round((curOpacity - 0.15) * 100) / 100);
                                      setActiveFillOpacity(nextOp);
                                      updateSelectedShape({ fillOpacity: nextOp });
                                    }}
                                    className="p-0.5 hover:bg-slate-800 rounded text-slate-300 hover:text-white cursor-pointer"
                                  >
                                    <Minus className="w-2.5 h-2.5" />
                                  </button>
                                  <span className="text-[10px] font-mono tabular-nums text-slate-200">
                                    {Math.round(curOpacity * 100)}%
                                  </span>
                                  <button
                                    type="button"
                                    title="Zvýšit krytí výplně"
                                    onClick={() => {
                                      const nextOp = Math.min(1, Math.round((curOpacity + 0.15) * 100) / 100);
                                      setActiveFillOpacity(nextOp);
                                      updateSelectedShape({ fillOpacity: nextOp });
                                    }}
                                    className="p-0.5 hover:bg-slate-800 rounded text-slate-300 hover:text-white cursor-pointer"
                                  >
                                    <Plus className="w-2.5 h-2.5" />
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                          <div className="h-3.5 w-px bg-slate-700 mx-0.5" />
                          <button
                            type="button"
                            title="Ztenčit obrys"
                            onClick={() =>
                              updateSelectedShape({
                                strokeWidth: Math.max(2, (selectedShape.strokeWidth || 3) - 1),
                              })
                            }
                            className="p-1 hover:bg-slate-800 rounded text-slate-300 hover:text-white cursor-pointer"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="text-[11px] font-mono tabular-nums text-slate-200 px-0.5">
                            {selectedShape.strokeWidth || 3}px
                          </span>
                          <button
                            type="button"
                            title="Zesílit obrys"
                            onClick={() =>
                              updateSelectedShape({
                                strokeWidth: Math.min(12, (selectedShape.strokeWidth || 3) + 1),
                              })
                            }
                            className="p-1 hover:bg-slate-800 rounded text-slate-300 hover:text-white cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                          <div className="h-3.5 w-px bg-slate-700 mx-0.5" />
                        </>
                      );
                    })()}

                    {selectedShape.type === 'textbox' && (
                      <>
                        <button
                          type="button"
                          onClick={() => setEditingTextBoxId(selectedShape.id)}
                          className="px-1.5 py-0.5 text-[11px] font-medium bg-slate-800 hover:bg-slate-700 rounded text-slate-100 cursor-pointer"
                        >
                          Upravit text
                        </button>
                        <div className="h-3.5 w-px bg-slate-700 mx-0.5" />
                        <button
                          type="button"
                          onClick={() => {
                            const next = Math.max(10, (selectedShape.fontSize ?? 15) - 2);
                            setActiveFontSize(next);
                            updateSelectedShape({ fontSize: next });
                          }}
                          className="p-1 hover:bg-slate-800 rounded text-slate-300 hover:text-white cursor-pointer"
                          title="Zmenšit text"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="text-[11px] font-mono tabular-nums text-slate-200 px-1">
                          {selectedShape.fontSize ?? 15}px
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const next = Math.min(72, (selectedShape.fontSize ?? 15) + 2);
                            setActiveFontSize(next);
                            updateSelectedShape({ fontSize: next });
                          }}
                          className="p-1 hover:bg-slate-800 rounded text-slate-300 hover:text-white cursor-pointer"
                          title="Zvětšit text"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                        <div className="h-3.5 w-px bg-slate-700 mx-0.5" />
                      </>
                    )}

                    {selectedShape.type === 'pin' && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedShape({
                              radius: Math.max(11, (selectedShape.radius ?? DEFAULT_PIN_RADIUS) - 2),
                            })
                          }
                          className="p-1 hover:bg-slate-800 rounded text-slate-300 hover:text-white cursor-pointer"
                          title="Zmenšit bod"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="text-[11px] font-mono tabular-nums text-slate-200 px-1">
                          {Math.round((selectedShape.radius ?? DEFAULT_PIN_RADIUS) * 2)}px
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedShape({
                              radius: Math.min(80, (selectedShape.radius ?? DEFAULT_PIN_RADIUS) + 2),
                            })
                          }
                          className="p-1 hover:bg-slate-800 rounded text-slate-300 hover:text-white cursor-pointer"
                          title="Zvětšit bod"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                        <div className="h-3.5 w-px bg-slate-700 mx-0.5" />
                      </>
                    )}

                    <button
                      type="button"
                      onClick={handleDeleteSelected}
                      className="p-1 hover:bg-rose-600/30 rounded text-rose-400 hover:text-rose-200 cursor-pointer"
                      title="Smazat (Delete)"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </>
              );
            })()}
          </div>
        </div>

        {/* Pravý inspektor (Vrstvy / Historie) */}
        <aside className="hidden lg:flex w-72 bg-white border-l border-slate-200 flex-col shrink-0">
          <div className="p-3 border-b border-slate-200">
            <div className="flex items-center p-0.5 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setInspectorTab('layers')}
                className={`flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  inspectorTab === 'layers'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                Prvky ({shapes.length})
              </button>
              <button
                type="button"
                onClick={() => setInspectorTab('history')}
                className={`flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  inspectorTab === 'history'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                Uložené ({savedSnips.length})
              </button>
            </div>
          </div>

          {inspectorTab === 'layers' ? (
            <div className="flex-1 overflow-y-auto flex flex-col">
              {/* Metadata aktuálního snímku */}
              <div className="px-4 py-3 border-b border-slate-100">
                <p className="text-xs font-semibold text-slate-900 truncate">{snipTitle}</p>
                <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 font-mono tabular-nums">
                  <span>
                    {imageWidth} × {imageHeight} px
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{shapes.length} anotací</span>
                </div>
              </div>

              {/* Detail vybraného prvku */}
              {selectedShape && (
                <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900">
                      Vybráno: {getShapeTypeLabel(selectedShape.type, selectedShape.shapeKind)}
                      {selectedShape.type === 'pin' ? ` #${selectedShape.pinNumber}` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={handleDeleteSelected}
                      className="text-xs text-rose-600 hover:text-rose-700 font-medium cursor-pointer"
                    >
                      Smazat
                    </button>
                  </div>

                  {selectedBounds && (
                    <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums text-slate-600">
                      <div>
                        X: <span className="text-slate-900">{Math.round(selectedBounds.x)}</span>
                      </div>
                      <div>
                        Y: <span className="text-slate-900">{Math.round(selectedBounds.y)}</span>
                      </div>
                      <div>
                        Š: <span className="text-slate-900">{Math.round(selectedBounds.width)}</span>
                      </div>
                      <div>
                        V: <span className="text-slate-900">{Math.round(selectedBounds.height)}</span>
                      </div>
                    </div>
                  )}

                  {selectedShape.type === 'pin' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Poznámka k bodu #{selectedShape.pinNumber}
                      </label>
                      <textarea
                        rows={3}
                        value={selectedShape.noteText ?? ''}
                        onChange={(e) =>
                          onShapesChange(
                            shapes.map((s) =>
                              s.id === selectedShape.id ? { ...s, noteText: e.target.value } : s
                            )
                          )
                        }
                        placeholder="Popište chybu nebo úpravu..."
                        className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:border-blue-600 focus:outline-none resize-none"
                      />
                    </div>
                  )}

                  {selectedShape.type === 'textbox' && (() => {
                    const tbBlocks = getTextBoxBlocks(selectedShape);
                    const tbImage = getTextBoxImageBlock(selectedShape);
                    const curFontSize = selectedShape.fontSize ?? 15;
                    return (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-slate-600">Velikost textu</span>
                          <div className="inline-flex items-center gap-0.5 bg-white border border-slate-200 rounded-lg p-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                const next = Math.max(10, curFontSize - 2);
                                setActiveFontSize(next);
                                updateSelectedShape({ fontSize: next });
                              }}
                              title="Zmenšit text"
                              className="p-1 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="px-1.5 text-xs font-mono tabular-nums text-slate-900">
                              {curFontSize}px
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                const next = Math.min(72, curFontSize + 2);
                                setActiveFontSize(next);
                                updateSelectedShape({ fontSize: next });
                              }}
                              title="Zvětšit text"
                              className="p-1 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">
                            Text popisku
                          </label>
                          {tbBlocks.filter((b) => b.kind === 'text').length <= 1 ? (
                            <textarea
                              rows={2}
                              value={
                                tbBlocks.find((b) => b.kind === 'text')?.text ??
                                selectedShape.text ??
                                ''
                              }
                              onChange={(e) => {
                                const val = e.target.value;
                                const nextBlocks = tbBlocks.some((b) => b.kind === 'text')
                                  ? tbBlocks.map((b) =>
                                      b.kind === 'text' ? { ...b, text: val } : b
                                    )
                                  : [{ id: `tb-${Date.now()}`, kind: 'text' as const, text: val }, ...tbBlocks];
                                onShapesChange(
                                  shapes.map((s) =>
                                    s.id === selectedShape.id
                                      ? {
                                          ...s,
                                          blocks: nextBlocks,
                                          text: getTextBoxPlainText(nextBlocks),
                                        }
                                      : s
                                  )
                                );
                              }}
                              placeholder="Text na plátně..."
                              className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:border-blue-600 focus:outline-none resize-none"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => setEditingTextBoxId(selectedShape.id)}
                              className="w-full px-2.5 py-2 text-xs text-left bg-white border border-slate-200 hover:border-blue-500 rounded-lg text-slate-700 cursor-pointer"
                            >
                              Upravit přímo na plátně ({tbBlocks.length} bloků)
                            </button>
                          )}
                        </div>

                        {tbImage && (
                          <div className="p-2.5 rounded-lg border border-slate-200 bg-white space-y-2">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-medium text-slate-700">Obrázek v poli</span>
                              <span className="font-mono tabular-nums text-[11px] text-slate-500">
                                {Math.round(tbImage.displayWidth)}×{Math.round(tbImage.displayHeight)}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  const aspect = tbImage.displayHeight / Math.max(1, tbImage.displayWidth);
                                  const nextW = Math.max(28, Math.round(tbImage.displayWidth * 0.85));
                                  const nextH = Math.max(24, Math.round(nextW * aspect));
                                  const nextBlocks = tbBlocks.map((b) =>
                                    b.kind === 'image' ? { ...b, displayWidth: nextW, displayHeight: nextH } : b
                                  );
                                  updateSelectedShape({ blocks: nextBlocks });
                                }}
                                title="Zmenšit obrázek"
                                className="p-1 rounded border border-slate-200 hover:bg-slate-50 text-slate-700 cursor-pointer"
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const aspect = tbImage.displayHeight / Math.max(1, tbImage.displayWidth);
                                  const nextW = Math.min(900, Math.round(tbImage.displayWidth * 1.18));
                                  const nextH = Math.max(24, Math.round(nextW * aspect));
                                  const nextBlocks = tbBlocks.map((b) =>
                                    b.kind === 'image' ? { ...b, displayWidth: nextW, displayHeight: nextH } : b
                                  );
                                  const box = getShapeBoundingBox(selectedShape);
                                  updateSelectedShape({
                                    blocks: nextBlocks,
                                    width: Math.max(box.width, nextW + 24),
                                    height: Math.max(box.height, nextH + 36),
                                  });
                                }}
                                title="Zvětšit obrázek"
                                className="p-1 rounded border border-slate-200 hover:bg-slate-50 text-slate-700 cursor-pointer"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setCropModalShapeId(selectedShape.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium border border-slate-200 rounded hover:bg-slate-50 text-slate-700 cursor-pointer"
                              >
                                <Crop className="w-3 h-3" />
                                Ořezat
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemoveImageFromTextBox(selectedShape.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium border border-rose-200 rounded hover:bg-rose-50 text-rose-600 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                                Odebrat
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Seznam prvků */}
              <div className="flex-1 p-2 space-y-1">
                {shapes.length === 0 ? (
                  <div className="px-3 py-8 text-center">
                    <p className="text-xs font-medium text-slate-700">Zatím žádné anotace</p>
                    <p className="mt-1 text-xs text-slate-500">
                      Zvolte vlevo Šipku (A) nebo Rozmazání (B) a táhněte na plátně.
                    </p>
                  </div>
                ) : (
                  [...shapes].reverse().map((sh) => {
                    const isSel = sh.id === selectedShapeId;
                    return (
                      <div
                        key={sh.id}
                        onClick={() => {
                          setSelectedShapeId(sh.id);
                          setActiveTool('select');
                        }}
                        className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs cursor-pointer transition-colors ${
                          isSel
                            ? 'bg-blue-50 text-blue-900 font-medium'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-xs shrink-0 border border-black/15"
                            style={{
                              backgroundColor: sh.type === 'blur' ? '#64748b' : sh.color,
                            }}
                          />
                          <span className="truncate">
                            {getShapeTypeLabel(sh.type, sh.shapeKind)}
                            {sh.type === 'pin' ? ` #${sh.pinNumber}` : ''}
                            {sh.type === 'blur'
                              ? ` · ${(sh.blurMode ?? 'gaussian') === 'pixelate' ? 'Mozaika' : `${sh.blurRadius ?? 6}px`}`
                              : ''}
                            {sh.type === 'textbox' && sh.text ? ` · ${sh.text}` : ''}
                            {sh.type === 'pin' && sh.noteText ? ` · ${sh.noteText}` : ''}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            commitShapes(
                              shapes.filter((item) => item.id !== sh.id),
                              true
                            );
                            if (selectedShapeId === sh.id) setSelectedShapeId(null);
                          }}
                          className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                          title="Smazat prvek"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Rychlá nápověda zkratek */}
              <div className="px-4 py-3 border-t border-slate-200 text-[11px] text-slate-500 flex items-center justify-between">
                <span>Vložení obrázku: Ctrl+V</span>
                <button
                  type="button"
                  onClick={fitCanvasToViewport}
                  className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900 font-medium cursor-pointer"
                >
                  <Maximize2 className="w-3 h-3" />
                  Přizpůsobit
                </button>
              </div>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              {savedSnips.length === 0 ? (
                <div className="px-3 py-8 text-center">
                  <p className="text-xs font-medium text-slate-700">Historie je prázdná</p>
                  <p className="mt-1 text-xs text-slate-500">
                    Klikněte na „Uložit“ v horní liště pro uchování aktuálního výstřižku včetně
                    upravitelných anotací.
                  </p>
                </div>
              ) : (
                savedSnips.map((snip) => (
                  <div
                    key={snip.id}
                    className="group border border-slate-200 rounded-lg overflow-hidden bg-white hover:border-slate-300 transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => onLoadSnip(snip)}
                      className="block w-full text-left cursor-pointer"
                    >
                      <div className="h-28 bg-slate-100 overflow-hidden border-b border-slate-100">
                        <img
                          src={snip.previewDataUrl}
                          alt={snip.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover object-top"
                        />
                      </div>
                      <div className="p-2.5">
                        <p className="text-xs font-semibold text-slate-900 truncate">
                          {snip.title}
                        </p>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500 font-mono tabular-nums">
                          <span>{snip.createdAt}</span>
                          <span aria-hidden="true">·</span>
                          <span>{snip.shapes.length} prvků</span>
                        </div>
                      </div>
                    </button>
                    <div className="px-2.5 pb-2 flex justify-end">
                      <button
                        type="button"
                        onClick={() => onDeleteSnip(snip.id)}
                        className="text-[11px] text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        Odebrat
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </aside>
      </div>

      {/* Kontextové menu pravého tlačítka pro textové pole */}
      {contextMenuState && (() => {
        const targetTb = shapes.find(
          (s) => s.id === contextMenuState.shapeId && s.type === 'textbox'
        );
        if (!targetTb) return null;
        const hasImg = Boolean(getTextBoxImageBlock(targetTb));
        return (
          <TextBoxContextMenu
            x={contextMenuState.x}
            y={contextMenuState.y}
            hasImage={hasImg}
            onPasteFromClipboard={() =>
              handlePasteFromClipboardApi(
                targetTb.id,
                contextMenuState.targetTextBlockId,
                contextMenuState.cursorOffset
              )
            }
            onUploadFromFile={() => {
              uploadTargetTextBoxRef.current = {
                shapeId: targetTb.id,
                targetTextBlockId: contextMenuState.targetTextBlockId,
                cursorOffset: contextMenuState.cursorOffset,
              };
              textBoxFileInputRef.current?.click();
            }}
            onRemoveImage={() => handleRemoveImageFromTextBox(targetTb.id)}
            onEditContent={() => {
              setSelectedShapeId(targetTb.id);
              setEditingTextBoxId(targetTb.id);
            }}
            onDeleteShape={() => {
              commitShapes(
                shapes.filter((s) => s.id !== targetTb.id),
                true
              );
              if (selectedShapeId === targetTb.id) setSelectedShapeId(null);
              if (editingTextBoxId === targetTb.id) setEditingTextBoxId(null);
            }}
            onClose={() => setContextMenuState(null)}
          />
        );
      })()}

      {/* Dialog pro ořez obrázku uvnitř textového pole */}
      {cropModalShapeId && (() => {
        const targetTb = shapes.find(
          (s) => s.id === cropModalShapeId && s.type === 'textbox'
        );
        const imgBlock = targetTb ? getTextBoxImageBlock(targetTb) : null;
        if (!targetTb || !imgBlock) return null;

        return (
          <TextBoxImageCropModal
            imageBlock={imgBlock}
            onApply={(nextCrop) => {
              const cropW = nextCrop ? nextCrop.width : imgBlock.naturalWidth;
              const cropH = nextCrop ? nextCrop.height : imgBlock.naturalHeight;
              const nextDisplayH = Math.max(
                20,
                Math.round(imgBlock.displayWidth * (cropH / Math.max(1, cropW)))
              );
              const nextBlocks = getTextBoxBlocks(targetTb).map((b) =>
                b.kind === 'image'
                  ? {
                      ...b,
                      crop: nextCrop,
                      displayHeight: nextDisplayH,
                    }
                  : b
              );
              commitShapes(
                shapes.map((s) =>
                  s.id === targetTb.id ? { ...s, blocks: nextBlocks } : s
                ),
                true
              );
              setCropModalShapeId(null);
              onNotify('Ořez obrázku v textovém poli byl uložen.', 'success');
            }}
            onClose={() => setCropModalShapeId(null)}
          />
        );
      })()}
    </div>
  );
}
