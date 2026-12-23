import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Check,
  ClipboardPaste,
  Crop,
  ImagePlus,
  Mic,
  MicOff,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import {
  AnnotationShape,
  CropRect,
  TextBoxBlock,
  TextBoxImageBlock,
  TextBoxTextBlock,
} from '../types';
import {
  getShapeBoundingBox,
  getTextBoxBlocks,
  getTextBoxImageBlock,
  getTextBoxPlainText,
} from '../services/annotationRenderer';

/**
 * Ikona nástroje Textové pole s podporou obrázku (kombinace písmene „T“ a symbolu obrázku).
 */
export function TextWithImageIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {/* Písmeno T v horní levé části */}
      <path d="M3 5h10" />
      <path d="M8 5v10" />
      <path d="M5.5 15h5" />
      {/* Miniatura rámečku obrázku vpravo dole */}
      <rect x="12" y="11" width="9.5" height="9.5" rx="2" />
      <circle cx="15" cy="14" r="0.9" fill="currentColor" stroke="none" />
      <path d="M12.6 18.8l2.5-2.5 1.8 1.6 2.1-2.4 2 2.4" />
    </svg>
  );
}

/**
 * Spočítá výchozí rozměry vkládaného obrázku tak, aby se vešel do stávajícího textového pole.
 */
export function fitImageToTextBox(
  naturalWidth: number,
  naturalHeight: number,
  boxWidth: number,
  boxHeight: number,
  existingTextHeight = 0
): { displayWidth: number; displayHeight: number } {
  const nw = Math.max(1, naturalWidth);
  const nh = Math.max(1, naturalHeight);
  const maxW = Math.max(48, boxWidth - 20);
  const maxH = Math.max(32, boxHeight - 16 - existingTextHeight);
  const ratio = Math.min(1, maxW / nw, maxH / nh);
  return {
    displayWidth: Math.max(24, Math.round(nw * ratio)),
    displayHeight: Math.max(20, Math.round(nh * ratio)),
  };
}

export function estimateTextHeight(text: string, boxWidth: number, fontSize: number): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const approxCharsPerLine = Math.max(8, Math.floor((boxWidth - 20) / (fontSize * 0.56)));
  const lines = trimmed
    .split('\n')
    .reduce((sum, p) => sum + Math.max(1, Math.ceil(p.length / approxCharsPerLine)), 0);
  return lines * fontSize * 1.35 + 8;
}

/**
 * Zajistí, že kolem případného obrázku jsou vždy editovatelné textové bloky (nad i pod ním),
 * aby šlo psát před obrázek i za obrázek bez zvláštních tlačítek.
 */
function ensureTextSlotsAroundImage(blocks: TextBoxBlock[]): TextBoxBlock[] {
  const uid = () => `tb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const imgIdx = blocks.findIndex((b) => b.kind === 'image');
  if (imgIdx === -1) {
    return blocks.length > 0 ? blocks : [{ id: uid(), kind: 'text', text: '' }];
  }
  const result = [...blocks];
  if (imgIdx === 0 || result[imgIdx - 1]?.kind !== 'text') {
    result.splice(imgIdx, 0, { id: uid(), kind: 'text', text: '' });
  }
  const newImgIdx = result.findIndex((b) => b.kind === 'image');
  if (newImgIdx === result.length - 1 || result[newImgIdx + 1]?.kind !== 'text') {
    result.splice(newImgIdx + 1, 0, { id: uid(), kind: 'text', text: '' });
  }
  return result;
}

/**
 * Vloží nebo nahradí jediný povolený obrázek v posloupnosti bloků textového pole.
 * Pokud je zadán targetTextBlockId a cursorOffset, rozdělí textový blok v místě kurzoru.
 */
export function insertOrReplaceImageInBlocks(
  currentBlocks: TextBoxBlock[],
  newImage: TextBoxImageBlock,
  targetTextBlockId?: string,
  cursorOffset?: number
): TextBoxBlock[] {
  const uid = () => `tb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  if (targetTextBlockId && typeof cursorOffset === 'number') {
    const withoutOldImage = currentBlocks.filter((b) => b.kind !== 'image');
    const result: TextBoxBlock[] = [];
    for (const block of withoutOldImage) {
      if (block.kind === 'text' && block.id === targetTextBlockId) {
        const before = block.text.slice(0, cursorOffset);
        const after = block.text.slice(cursorOffset);
        result.push({ id: block.id, kind: 'text', text: before });
        result.push(newImage);
        result.push({ id: uid(), kind: 'text', text: after });
      } else {
        result.push(block);
      }
    }
    return ensureTextSlotsAroundImage(result);
  }

  const existingImageIdx = currentBlocks.findIndex((b) => b.kind === 'image');
  if (existingImageIdx !== -1) {
    return ensureTextSlotsAroundImage(
      currentBlocks.map((b, idx) => (idx === existingImageIdx ? newImage : b))
    );
  }

  return ensureTextSlotsAroundImage([...currentBlocks, newImage]);
}

/**
 * Odebere obrázek z bloků a sloučí sousední textové bloky, aby nevznikaly zbytečné mezery.
 */
export function removeImageFromBlocks(currentBlocks: TextBoxBlock[]): TextBoxBlock[] {
  const withoutImage = currentBlocks.filter((b): b is TextBoxTextBlock => b.kind === 'text');
  const merged = withoutImage
    .map((b) => b.text)
    .filter((t) => t.length > 0)
    .join('\n');
  return [
    {
      id: withoutImage[0]?.id ?? `tb-${Date.now()}`,
      kind: 'text',
      text: merged,
    },
  ];
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike {
  readonly error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function insertTranscriptAtSelection(
  currentText: string,
  transcript: string,
  selectionStart: number,
  selectionEnd: number
): { nextText: string; nextCursor: number } {
  const cleaned = transcript.trim();
  if (!cleaned) {
    return { nextText: currentText, nextCursor: selectionEnd };
  }
  const safeStart = Math.max(0, Math.min(currentText.length, selectionStart));
  const safeEnd = Math.max(safeStart, Math.min(currentText.length, selectionEnd));
  const before = currentText.slice(0, safeStart);
  const after = currentText.slice(safeEnd);
  const startsWithPunctuation = /^[.,!?;:)\]]/.test(cleaned);
  const needsLeadingSpace =
    before.length > 0 && !/\s$/.test(before) && !startsWithPunctuation;
  const needsTrailingSpace =
    after.length > 0 && !/^\s/.test(after) && !/^[.,!?;:)\]]/.test(after);
  const inserted = `${needsLeadingSpace ? ' ' : ''}${cleaned}${needsTrailingSpace ? ' ' : ''}`;
  const nextText = `${before}${inserted}${after}`;
  const nextCursor = before.length + (needsLeadingSpace ? 1 : 0) + cleaned.length;
  return { nextText, nextCursor };
}

function AutoResizeTextarea({
  value,
  placeholder,
  autoFocus,
  fontSize,
  reserveMicSpace = false,
  registerTextarea,
  onCursorChange,
  onChange,
  onPasteImage,
  onRightClick,
}: {
  value: string;
  placeholder?: string;
  autoFocus?: boolean;
  fontSize: number;
  reserveMicSpace?: boolean;
  registerTextarea?: (el: HTMLTextAreaElement | null) => void;
  onCursorChange?: (selectionStart: number, selectionEnd: number) => void;
  onChange: (nextVal: string) => void;
  onPasteImage: (file: File, cursorOffset: number) => void;
  onRightClick: (clientX: number, clientY: number, cursorOffset: number) => void;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  const reportCursor = (el: HTMLTextAreaElement) => {
    onCursorChange?.(el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length);
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let lastWidth = el.clientWidth;
    const syncHeight = () => {
      const prevHeight = el.style.height;
      el.style.height = 'auto';
      const nextHeight = `${Math.max(Math.round(fontSize * 1.45), el.scrollHeight)}px`;
      if (prevHeight !== nextHeight) {
        el.style.height = nextHeight;
      } else {
        el.style.height = prevHeight;
      }
    };
    syncHeight();
    let rafId = 0;
    const ro = new ResizeObserver(() => {
      const nextWidth = el.clientWidth;
      if (nextWidth === lastWidth) return;
      lastWidth = nextWidth;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        syncHeight();
      });
    });
    ro.observe(el);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [value, fontSize]);

  return (
    <textarea
      ref={(node) => {
        ref.current = node;
        registerTextarea?.(node);
      }}
      autoFocus={autoFocus}
      rows={1}
      value={value}
      placeholder={placeholder}
      onFocus={(e) => reportCursor(e.currentTarget)}
      onClick={(e) => reportCursor(e.currentTarget)}
      onKeyUp={(e) => reportCursor(e.currentTarget)}
      onSelect={(e) => reportCursor(e.currentTarget)}
      onChange={(e) => {
        onChange(e.target.value);
        reportCursor(e.currentTarget);
      }}
      onPaste={(e) => {
        const items = e.clipboardData?.items;
        if (!items) return;
        for (const item of Array.from(items)) {
          if (item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file) {
              e.preventDefault();
              e.stopPropagation();
              onPasteImage(file, e.currentTarget.selectionStart ?? value.length);
            }
            break;
          }
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onRightClick(
          e.clientX,
          e.clientY,
          e.currentTarget.selectionStart ?? value.length
        );
      }}
      style={{
        fontSize,
        lineHeight: 1.35,
        fontFamily: '"DM Sans", system-ui, -apple-system, sans-serif',
        ...(reserveMicSpace ? { paddingRight: 30 } : {}),
      }}
      className="block w-full p-0 bg-transparent text-slate-900 font-semibold border-0 focus:outline-none resize-none overflow-hidden placeholder:text-slate-400 placeholder:font-normal"
    />
  );
}

function CroppedImagePreview({
  block,
  width,
  height,
}: {
  block: TextBoxImageBlock;
  width: number;
  height: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(width));
    const ph = Math.max(1, Math.round(height));
    canvas.width = Math.round(pw * dpr);
    canvas.height = Math.round(ph * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = new Image();
    img.onload = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, pw, ph);
      const sx = block.crop ? Math.max(0, block.crop.x) : 0;
      const sy = block.crop ? Math.max(0, block.crop.y) : 0;
      const sw = block.crop
        ? Math.max(1, Math.min(img.naturalWidth - sx, block.crop.width))
        : img.naturalWidth;
      const sh = block.crop
        ? Math.max(1, Math.min(img.naturalHeight - sy, block.crop.height))
        : img.naturalHeight;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, pw, ph);
    };
    img.src = block.dataUrl;
  }, [block.dataUrl, block.crop, width, height]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width, height }}
      className="block rounded border border-slate-200 bg-slate-100"
    />
  );
}

interface TextBoxInlineEditorProps {
  shape: AnnotationShape;
  zoom: number;
  isCropModalOpen: boolean;
  isContextMenuOpen: boolean;
  onUpdateShape: (patch: Partial<AnnotationShape>, pushHistory?: boolean) => void;
  onPasteImageIntoBlock: (
    file: File,
    targetTextBlockId?: string,
    cursorOffset?: number
  ) => void;
  onOpenContextMenu: (
    clientX: number,
    clientY: number,
    targetTextBlockId?: string,
    cursorOffset?: number
  ) => void;
  onOpenCropModal: () => void;
  onClose: () => void;
}

export function TextBoxInlineEditor({
  shape,
  zoom,
  isCropModalOpen,
  isContextMenuOpen,
  onUpdateShape,
  onPasteImageIntoBlock,
  onOpenContextMenu,
  onOpenCropModal,
  onClose,
}: TextBoxInlineEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textareaRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const box = getShapeBoundingBox(shape);
  const rawBlocks = getTextBoxBlocks(shape);
  const imageBlock = getTextBoxImageBlock(shape);
  const blocks = imageBlock ? ensureTextSlotsAroundImage(rawBlocks) : rawBlocks;
  const fontSize = Math.max(10, Math.round((shape.fontSize ?? 15) * zoom));

  const isSpeechSupported = getSpeechRecognitionCtor() !== null;
  const [isListening, setIsListening] = useState(false);
  const [interimText, setInterimText] = useState('');
  const [speechError, setSpeechError] = useState<string | null>(null);

  const blocksRef = useRef<TextBoxBlock[]>(blocks);
  const onUpdateShapeRef = useRef(onUpdateShape);
  const activeBlockIdRef = useRef<string | null>(
    blocks.find((b) => b.kind === 'text')?.id ?? null
  );
  const selectionRef = useRef<{ start: number; end: number } | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const shouldListenRef = useRef(false);
  const restartTimerRef = useRef<number | null>(null);
  const quickFailCountRef = useRef(0);
  const lastStartAtRef = useRef(0);

  blocksRef.current = blocks;
  onUpdateShapeRef.current = onUpdateShape;

  // Zavření editoru kliknutím vedle (zachycení ve fázi capture, ale ignoruje vlastní kontextové menu / modál / mini-lištu)
  useEffect(() => {
    const handlePointerDown = (e: PointerEvent) => {
      if (isCropModalOpen || isContextMenuOpen) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-textbox-floating="true"]')) return;
      if (containerRef.current && !containerRef.current.contains(target)) {
        onClose();
      }
    };
    window.addEventListener('pointerdown', handlePointerDown, true);
    return () => window.removeEventListener('pointerdown', handlePointerDown, true);
  }, [isCropModalOpen, isContextMenuOpen, onClose]);

  const stopDictation = useCallback((abort = false) => {
    shouldListenRef.current = false;
    quickFailCountRef.current = 0;
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        if (abort) rec.abort();
        else rec.stop();
      } catch {
        // Ignorujeme chybu při ukončení již zastavené instance
      }
    }
    setIsListening(false);
    setInterimText('');
  }, []);

  // Úklid aktivního mikrofonu při zavření nebo odmontování editoru
  useEffect(() => {
    return () => {
      stopDictation(true);
    };
  }, [stopDictation]);

  const applyBlocks = (
    nextBlocks: TextBoxBlock[],
    pushHistory = false,
    extraPatch?: Partial<AnnotationShape>
  ) => {
    blocksRef.current = nextBlocks;
    onUpdateShapeRef.current(
      {
        blocks: nextBlocks,
        text: getTextBoxPlainText(nextBlocks),
        ...extraPatch,
      },
      pushHistory
    );
  };

  const insertDictatedTranscript = useCallback((transcript: string) => {
    const currentBlocks = blocksRef.current;
    const textBlocks = currentBlocks.filter((b): b is TextBoxTextBlock => b.kind === 'text');
    if (textBlocks.length === 0) return;

    const targetBlock =
      textBlocks.find((b) => b.id === activeBlockIdRef.current) ?? textBlocks[0];
    const el = textareaRefs.current[targetBlock.id];
    const selStart =
      el && document.activeElement === el
        ? el.selectionStart ?? targetBlock.text.length
        : selectionRef.current?.start ?? targetBlock.text.length;
    const selEnd =
      el && document.activeElement === el
        ? el.selectionEnd ?? selStart
        : selectionRef.current?.end ?? selStart;

    const { nextText, nextCursor } = insertTranscriptAtSelection(
      targetBlock.text,
      transcript,
      selStart,
      selEnd
    );
    if (nextText === targetBlock.text) return;

    activeBlockIdRef.current = targetBlock.id;
    selectionRef.current = { start: nextCursor, end: nextCursor };

    const nextBlocks = currentBlocks.map((b) =>
      b.id === targetBlock.id && b.kind === 'text' ? { ...b, text: nextText } : b
    );
    applyBlocks(nextBlocks, true);

    requestAnimationFrame(() => {
      const targetEl = textareaRefs.current[targetBlock.id];
      if (targetEl && document.activeElement === targetEl) {
        targetEl.setSelectionRange(nextCursor, nextCursor);
      }
    });
  }, []);

  const startRecognitionInstance = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      shouldListenRef.current = false;
      setIsListening(false);
      setSpeechError('Váš prohlížeč nepodporuje hlasové diktování (Web Speech API).');
      return;
    }

    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }

    const rec = new Ctor();
    rec.lang = 'cs-CZ';
    rec.continuous = true;
    rec.interimResults = true;
    recognitionRef.current = rec;
    lastStartAtRef.current = Date.now();

    rec.onresult = (event) => {
      quickFailCountRef.current = 0;
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const piece = result[0]?.transcript ?? '';
        if (!piece) continue;
        if (result.isFinal) {
          insertDictatedTranscript(piece);
        } else {
          interim += piece;
        }
      }
      setInterimText(interim.trim());
    };

    rec.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted') {
        return;
      }
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setSpeechError('Přístup k mikrofonu byl zamítnut. Povolte mikrofon v prohlížeči.');
        stopDictation(true);
        return;
      }
      if (event.error === 'audio-capture') {
        setSpeechError('Mikrofon nebyl nalezen nebo je obsazen jinou aplikací.');
        stopDictation(true);
        return;
      }
      if (event.error === 'network') {
        setSpeechError('Chyba sítě při rozpoznávání řeči.');
        stopDictation(true);
        return;
      }
      setSpeechError('Diktování bylo přerušeno chybou rozpoznávání řeči.');
      stopDictation(true);
    };

    rec.onend = () => {
      if (recognitionRef.current === rec) {
        recognitionRef.current = null;
      }
      setInterimText('');
      if (!shouldListenRef.current) {
        setIsListening(false);
        return;
      }
      const elapsed = Date.now() - lastStartAtRef.current;
      if (elapsed < 350) {
        quickFailCountRef.current += 1;
      } else {
        quickFailCountRef.current = 0;
      }
      if (quickFailCountRef.current >= 3) {
        shouldListenRef.current = false;
        setIsListening(false);
        setSpeechError('Nepodařilo se udržet aktivní diktování. Zkuste to znovu.');
        return;
      }
      const delay = quickFailCountRef.current > 0 ? 400 : 180;
      restartTimerRef.current = window.setTimeout(() => {
        restartTimerRef.current = null;
        if (shouldListenRef.current) {
          startRecognitionInstance();
        }
      }, delay);
    };

    try {
      rec.start();
      setIsListening(true);
    } catch {
      shouldListenRef.current = false;
      recognitionRef.current = null;
      setIsListening(false);
      setSpeechError('Diktování se nepodařilo spustit.');
    }
  }, [insertDictatedTranscript, stopDictation]);

  const handleToggleDictation = () => {
    if (shouldListenRef.current || isListening) {
      stopDictation(false);
      return;
    }
    setSpeechError(null);
    shouldListenRef.current = true;
    quickFailCountRef.current = 0;
    startRecognitionInstance();
  };

  const handleTextChange = (blockId: string, nextText: string) => {
    const base = blocks.some((b) => b.id === blockId) ? blocks : rawBlocks;
    const nextBlocks = base.map((b) =>
      b.id === blockId && b.kind === 'text' ? { ...b, text: nextText } : b
    );
    applyBlocks(nextBlocks, false);
  };

  const handleStartImageDragResize = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (!imageBlock) return;
    const startX = e.clientX;
    const startW = imageBlock.displayWidth;
    const aspect = imageBlock.displayHeight / Math.max(1, startW);
    let latestW = startW;
    let latestH = imageBlock.displayHeight;

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / Math.max(0.25, zoom);
      latestW = Math.max(28, Math.min(900, Math.round(startW + dx)));
      latestH = Math.max(24, Math.round(latestW * aspect));
      const nextBlocks = blocks.map((b) =>
        b.kind === 'image' ? { ...b, displayWidth: latestW, displayHeight: latestH } : b
      );
      const requiredBoxW = Math.max(box.width, latestW + 24);
      const textH = blocks
        .filter((b): b is TextBoxTextBlock => b.kind === 'text')
        .reduce((sum, b) => sum + estimateTextHeight(b.text, requiredBoxW, shape.fontSize ?? 15), 0);
      const requiredBoxH = Math.max(box.height, latestH + textH + 24);
      applyBlocks(nextBlocks, false, {
        width: requiredBoxW,
        height: requiredBoxH,
      });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const nextBlocks = blocks.map((b) =>
        b.kind === 'image' ? { ...b, displayWidth: latestW, displayHeight: latestH } : b
      );
      applyBlocks(nextBlocks, true);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const borderPx = Math.max(2, Math.round((shape.strokeWidth || 2.5) * zoom));
  const padX = Math.max(6, Math.round(10 * zoom));
  const padY = Math.max(5, Math.round(8 * zoom));

  // Při psaní, změně písma nebo zobrazení diktování automaticky rozšiřuje výšku boxu
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;
      const neededCanvasH = Math.ceil(
        (container.scrollHeight + borderPx * 2) / Math.max(0.25, zoom)
      );
      if (neededCanvasH > box.height + 2) {
        onUpdateShape({ height: neededCanvasH }, false);
      }
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape.text, shape.blocks, shape.fontSize, zoom, borderPx, isListening, interimText, speechError]);

  return (
    <div
      ref={containerRef}
      data-textbox-floating="true"
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpenContextMenu(e.clientX, e.clientY);
      }}
      style={{
        left: box.x * zoom,
        top: box.y * zoom,
        width: Math.max(120, box.width * zoom),
        minHeight: Math.max(36, box.height * zoom),
        borderColor: shape.color,
        borderWidth: borderPx,
        padding: `${padY}px ${padX}px`,
      }}
      className="absolute z-30 bg-white rounded-[6px] shadow-md flex flex-col gap-1.5 overflow-y-auto max-h-[420px]"
    >
      <button
        type="button"
        disabled={!isSpeechSupported}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          handleToggleDictation();
        }}
        title={
          !isSpeechSupported
            ? 'Váš prohlížeč nepodporuje hlasové diktování (Web Speech API).'
            : isListening
            ? 'Zastavit diktování'
            : 'Diktovat hlasem (cs-CZ)'
        }
        aria-label={isListening ? 'Zastavit diktování' : 'Diktovat hlasem'}
        aria-pressed={isListening}
        className={`absolute top-1.5 right-1.5 z-10 w-6 h-6 rounded-md flex items-center justify-center transition-colors ${
          !isSpeechSupported
            ? 'bg-slate-100 text-slate-300 cursor-not-allowed'
            : isListening
            ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-xs cursor-pointer'
            : 'bg-slate-100 hover:bg-slate-200 text-slate-600 hover:text-slate-900 cursor-pointer'
        }`}
      >
        {isListening ? (
          <>
            <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-rose-400 animate-ping" />
            <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-rose-500 border border-white" />
            <MicOff className="w-3.5 h-3.5" />
          </>
        ) : (
          <Mic className="w-3.5 h-3.5" />
        )}
      </button>

      {blocks.map((block, idx) => {
        if (block.kind === 'text') {
          const isOnlyText = !imageBlock && idx === 0;
          const placeholder = isOnlyText
            ? 'Pište text (Ctrl+V nebo pravé tlačítko pro obrázek)...'
            : idx === 0
            ? 'Text nad obrázkem...'
            : 'Text pod obrázkem...';
          return (
            <AutoResizeTextarea
              key={block.id}
              value={block.text}
              placeholder={placeholder}
              autoFocus={idx === 0}
              fontSize={fontSize}
              reserveMicSpace={idx === 0}
              registerTextarea={(el) => {
                textareaRefs.current[block.id] = el;
              }}
              onCursorChange={(start, end) => {
                activeBlockIdRef.current = block.id;
                selectionRef.current = { start, end };
              }}
              onChange={(val) => handleTextChange(block.id, val)}
              onPasteImage={(file, cursorOffset) =>
                onPasteImageIntoBlock(file, block.id, cursorOffset)
              }
              onRightClick={(cx, cy, cursorOffset) =>
                onOpenContextMenu(cx, cy, block.id, cursorOffset)
              }
            />
          );
        }

        const previewW = Math.max(28, Math.round(block.displayWidth * zoom));
        const previewH = Math.max(20, Math.round(block.displayHeight * zoom));

        return (
          <div key={block.id} className="group relative self-start max-w-full">
            <div className="relative inline-block max-w-full">
              <CroppedImagePreview block={block} width={previewW} height={previewH} />
              <div className="absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-0.5 bg-slate-900/85 text-white px-1.5 py-0.5 rounded-md text-[10px] shadow-sm">
                <button
                  type="button"
                  onClick={onOpenCropModal}
                  title="Ořezat obrázek"
                  className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded hover:bg-slate-700 cursor-pointer whitespace-nowrap"
                >
                  <Crop className="w-2.5 h-2.5" />
                  Ořez
                </button>
                <button
                  type="button"
                  onClick={() => applyBlocks(removeImageFromBlocks(blocks), true)}
                  title="Odebrat obrázek"
                  className="p-0.5 rounded text-rose-300 hover:bg-rose-600/40 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
              <div
                onPointerDown={handleStartImageDragResize}
                title="Tažením zvětšíte nebo zmenšíte obrázek"
                className="absolute -right-1.5 -bottom-1.5 w-3.5 h-3.5 rounded-xs bg-white border-2 border-blue-600 shadow cursor-nwse-resize"
              />
            </div>
          </div>
        );
      })}
      {(isListening || interimText) && (
        <div className="border-t border-slate-100 pt-1 flex items-center gap-1.5 text-[11px] leading-snug text-slate-500">
          <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse shrink-0" />
          <span className="italic truncate">
            {interimText || 'Poslouchám (cs-CZ)...'}
          </span>
        </div>
      )}

      {speechError && (
        <div
          role="alert"
          className="rounded bg-rose-50 border border-rose-200 px-1.5 py-1 text-[11px] leading-snug text-rose-700 flex items-start justify-between gap-1.5"
        >
          <span>{speechError}</span>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              setSpeechError(null);
            }}
            aria-label="Zavřít upozornění"
            className="text-rose-500 hover:text-rose-800 shrink-0 cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}
    </div>
  );
}

export type LayerMoveDirection = 'front' | 'forward' | 'backward' | 'back';

interface TextBoxContextMenuProps {
  x: number;
  y: number;
  mode?: 'textbox' | 'generic';
  shapeLabel?: string;
  hasImage?: boolean;
  canMoveForward?: boolean;
  canMoveBackward?: boolean;
  onMoveLayer?: (direction: LayerMoveDirection) => void;
  onPasteFromClipboard?: () => void;
  onUploadFromFile?: () => void;
  onRemoveImage?: () => void;
  onEditContent?: () => void;
  onDeleteShape: () => void;
  onClose: () => void;
}

export function TextBoxContextMenu({
  x,
  y,
  mode = 'textbox',
  shapeLabel,
  hasImage = false,
  canMoveForward = false,
  canMoveBackward = false,
  onMoveLayer,
  onPasteFromClipboard,
  onUploadFromFile,
  onRemoveImage,
  onEditContent,
  onDeleteShape,
  onClose,
}: TextBoxContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const isTextbox = mode === 'textbox';

  useEffect(() => {
    // Capture fáze zajistí zavření menu i při kliknutí na prvky se stopPropagation() (plátno, mini-lišta, editor)
    const onPointerDown = (e: Event) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);

  const estimatedHeight = isTextbox ? (onMoveLayer ? 350 : 210) : 215;
  const left = typeof window !== 'undefined' ? Math.min(x, window.innerWidth - 236) : x;
  const top = typeof window !== 'undefined' ? Math.min(y, window.innerHeight - estimatedHeight) : y;

  return (
    <div
      ref={menuRef}
      data-textbox-floating="true"
      onPointerDown={(e) => e.stopPropagation()}
      role="menu"
      style={{ left: Math.max(8, left), top: Math.max(8, top) }}
      className="fixed z-50 w-56 bg-white border border-slate-200 rounded-lg shadow-lg py-1 text-xs text-slate-700"
    >
      {!isTextbox && shapeLabel && (
        <div className="px-3 py-1.5 text-[11px] font-medium text-slate-400 border-b border-slate-100 truncate">
          {shapeLabel}
        </div>
      )}

      {isTextbox && (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onPasteFromClipboard?.();
              onClose();
            }}
            className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-slate-50 hover:text-slate-900 cursor-pointer whitespace-nowrap"
          >
            <ClipboardPaste className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            Vložit obrázek ze schránky
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onUploadFromFile?.();
              onClose();
            }}
            className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-slate-50 hover:text-slate-900 cursor-pointer whitespace-nowrap"
          >
            <ImagePlus className="w-3.5 h-3.5 text-slate-600 shrink-0" />
            Nahrát obrázek ze souboru
          </button>

          <button
            type="button"
            role="menuitem"
            disabled={!hasImage}
            onClick={() => {
              onRemoveImage?.();
              onClose();
            }}
            className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40 disabled:pointer-events-none cursor-pointer whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5 text-rose-500 shrink-0" />
            Odebrat obrázek
          </button>

          <div className="my-1 border-t border-slate-100" />

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onEditContent?.();
              onClose();
            }}
            className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-slate-50 hover:text-slate-900 cursor-pointer whitespace-nowrap"
          >
            <Pencil className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            Upravit text
          </button>
        </>
      )}

      {onMoveLayer && (
        <>
          {isTextbox && <div className="my-1 border-t border-slate-100" />}

          <button
            type="button"
            role="menuitem"
            disabled={!canMoveForward}
            onClick={() => {
              onMoveLayer('front');
              onClose();
            }}
            className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-40 disabled:pointer-events-none cursor-pointer whitespace-nowrap"
          >
            <ArrowUpToLine className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            Přenést úplně dopředu
          </button>

          <button
            type="button"
            role="menuitem"
            disabled={!canMoveForward}
            onClick={() => {
              onMoveLayer('forward');
              onClose();
            }}
            className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-40 disabled:pointer-events-none cursor-pointer whitespace-nowrap"
          >
            <ArrowUp className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            Přenést dopředu
          </button>

          <button
            type="button"
            role="menuitem"
            disabled={!canMoveBackward}
            onClick={() => {
              onMoveLayer('backward');
              onClose();
            }}
            className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-40 disabled:pointer-events-none cursor-pointer whitespace-nowrap"
          >
            <ArrowDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            Odeslat dozadu
          </button>

          <button
            type="button"
            role="menuitem"
            disabled={!canMoveBackward}
            onClick={() => {
              onMoveLayer('back');
              onClose();
            }}
            className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-40 disabled:pointer-events-none cursor-pointer whitespace-nowrap"
          >
            <ArrowDownToLine className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            Odeslat úplně dozadu
          </button>
        </>
      )}

      <div className="my-1 border-t border-slate-100" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onDeleteShape();
          onClose();
        }}
        className="w-full px-3 py-2 text-left flex items-center gap-2 text-rose-600 hover:bg-rose-50 cursor-pointer whitespace-nowrap"
      >
        <Trash2 className="w-3.5 h-3.5 shrink-0" />
        {isTextbox ? 'Smazat textové pole' : 'Smazat prvek'}
      </button>
    </div>
  );
}

interface TextBoxImageCropModalProps {
  imageBlock: TextBoxImageBlock;
  onApply: (crop: CropRect | undefined) => void;
  onClose: () => void;
}

type CropDragMode = 'new' | 'move' | 'n' | 's' | 'w' | 'e' | 'nw' | 'ne' | 'sw' | 'se';

export function TextBoxImageCropModal({
  imageBlock,
  onApply,
  onClose,
}: TextBoxImageCropModalProps) {
  const [draftCrop, setDraftCrop] = useState<CropRect>(
    imageBlock.crop ?? {
      x: 0,
      y: 0,
      width: imageBlock.naturalWidth,
      height: imageBlock.naturalHeight,
    }
  );
  const [dragMode, setDragMode] = useState<CropDragMode | null>(null);
  const startPtRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const origCropRef = useRef<CropRect>(draftCrop);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const maxPreviewW = 560;
  const maxPreviewH = 360;
  const scale = Math.min(
    1,
    maxPreviewW / Math.max(1, imageBlock.naturalWidth),
    maxPreviewH / Math.max(1, imageBlock.naturalHeight)
  );
  const viewW = Math.round(imageBlock.naturalWidth * scale);
  const viewH = Math.round(imageBlock.naturalHeight * scale);
  const minCrop = Math.min(16, imageBlock.naturalWidth, imageBlock.naturalHeight);

  const toNaturalCoords = (clientX: number, clientY: number) => {
    const el = imgRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const nx = ((clientX - rect.left) / Math.max(1, rect.width)) * imageBlock.naturalWidth;
    const ny = ((clientY - rect.top) / Math.max(1, rect.height)) * imageBlock.naturalHeight;
    return {
      x: Math.max(0, Math.min(imageBlock.naturalWidth, Math.round(nx))),
      y: Math.max(0, Math.min(imageBlock.naturalHeight, Math.round(ny))),
    };
  };

  const beginDrag = (e: React.PointerEvent, mode: CropDragMode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    stageRef.current?.setPointerCapture(e.pointerId);
    const pt = toNaturalCoords(e.clientX, e.clientY);
    startPtRef.current = pt;
    origCropRef.current = { ...draftCrop };
    setDragMode(mode);
    if (mode === 'new') {
      setDraftCrop({ x: pt.x, y: pt.y, width: 1, height: 1 });
    }
  };

  const cropLeft = draftCrop.x * scale;
  const cropTop = draftCrop.y * scale;
  const cropW = draftCrop.width * scale;
  const cropH = draftCrop.height * scale;

  return (
    <div
      data-textbox-floating="true"
      onPointerDown={(e) => e.stopPropagation()}
      className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4"
    >
      <div className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-2xl w-full overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Ořez obrázku v textovém poli</h3>
            <p className="text-xs text-slate-500">
              Upravte výřez potažením za rohy nebo strany, případně vyberte tažením novou oblast.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 bg-slate-50 flex items-center justify-center">
          <div
            ref={stageRef}
            className="relative select-none border border-slate-300 bg-white"
            style={{ width: viewW, height: viewH }}
            onPointerDown={(e) => beginDrag(e, 'new')}
            onPointerMove={(e) => {
              if (!dragMode) return;
              const pt = toNaturalCoords(e.clientX, e.clientY);
              const sx = startPtRef.current.x;
              const sy = startPtRef.current.y;
              const dx = pt.x - sx;
              const dy = pt.y - sy;
              const orig = origCropRef.current;

              if (dragMode === 'new') {
                setDraftCrop({
                  x: Math.min(sx, pt.x),
                  y: Math.min(sy, pt.y),
                  width: Math.max(1, Math.abs(pt.x - sx)),
                  height: Math.max(1, Math.abs(pt.y - sy)),
                });
                return;
              }

              if (dragMode === 'move') {
                setDraftCrop({
                  x: Math.max(0, Math.min(imageBlock.naturalWidth - orig.width, orig.x + dx)),
                  y: Math.max(0, Math.min(imageBlock.naturalHeight - orig.height, orig.y + dy)),
                  width: orig.width,
                  height: orig.height,
                });
                return;
              }

              let left = orig.x;
              let right = orig.x + orig.width;
              let top = orig.y;
              let bottom = orig.y + orig.height;

              if (dragMode.includes('w')) {
                left = Math.max(0, Math.min(right - minCrop, orig.x + dx));
              }
              if (dragMode.includes('e')) {
                right = Math.min(
                  imageBlock.naturalWidth,
                  Math.max(left + minCrop, orig.x + orig.width + dx)
                );
              }
              if (dragMode.includes('n')) {
                top = Math.max(0, Math.min(bottom - minCrop, orig.y + dy));
              }
              if (dragMode.includes('s')) {
                bottom = Math.min(
                  imageBlock.naturalHeight,
                  Math.max(top + minCrop, orig.y + orig.height + dy)
                );
              }

              setDraftCrop({
                x: left,
                y: top,
                width: right - left,
                height: bottom - top,
              });
            }}
            onPointerUp={() => {
              if (dragMode === 'new' && (draftCrop.width < 12 || draftCrop.height < 12)) {
                setDraftCrop({
                  x: 0,
                  y: 0,
                  width: imageBlock.naturalWidth,
                  height: imageBlock.naturalHeight,
                });
              }
              setDragMode(null);
            }}
            onPointerCancel={() => setDragMode(null)}
          >
            {/* Vnitřní vrstva obrázku a tmavého ořezového stínu */}
            <div className="relative w-full h-full overflow-hidden">
              <img
                ref={imgRef}
                src={imageBlock.dataUrl}
                alt="Náhled obrázku pro ořez"
                referrerPolicy="no-referrer"
                draggable={false}
                style={{ width: viewW, height: viewH }}
                className="block cursor-crosshair"
              />
              <div
                onPointerDown={(e) => beginDrag(e, 'move')}
                title="Tažením posunete výřez"
                className="absolute border-2 border-white shadow-[0_0_0_9999px_rgba(15,23,42,0.45)] cursor-move"
                style={{
                  left: cropLeft,
                  top: cropTop,
                  width: cropW,
                  height: cropH,
                }}
              />
            </div>

            {/* 8 úchytů pro rohy a strany výřezu (mimo overflow-hidden, aby nebyly oříznuty u krajů) */}
            {/* Rohy */}
            <div
              onPointerDown={(e) => beginDrag(e, 'nw')}
              style={{ left: cropLeft - 5, top: cropTop - 5 }}
              className="absolute z-10 w-3 h-3 rounded-xs bg-white border-2 border-blue-600 shadow cursor-nwse-resize"
            />
            <div
              onPointerDown={(e) => beginDrag(e, 'ne')}
              style={{ left: cropLeft + cropW - 5, top: cropTop - 5 }}
              className="absolute z-10 w-3 h-3 rounded-xs bg-white border-2 border-blue-600 shadow cursor-nesw-resize"
            />
            <div
              onPointerDown={(e) => beginDrag(e, 'sw')}
              style={{ left: cropLeft - 5, top: cropTop + cropH - 5 }}
              className="absolute z-10 w-3 h-3 rounded-xs bg-white border-2 border-blue-600 shadow cursor-nesw-resize"
            />
            <div
              onPointerDown={(e) => beginDrag(e, 'se')}
              style={{ left: cropLeft + cropW - 5, top: cropTop + cropH - 5 }}
              className="absolute z-10 w-3 h-3 rounded-xs bg-white border-2 border-blue-600 shadow cursor-nwse-resize"
            />

            {/* Strany */}
            <div
              onPointerDown={(e) => beginDrag(e, 'n')}
              style={{ left: cropLeft + cropW / 2 - 10, top: cropTop - 4 }}
              className="absolute z-10 w-5 h-2 rounded-xs bg-white border border-blue-600 shadow cursor-ns-resize"
            />
            <div
              onPointerDown={(e) => beginDrag(e, 's')}
              style={{ left: cropLeft + cropW / 2 - 10, top: cropTop + cropH - 4 }}
              className="absolute z-10 w-5 h-2 rounded-xs bg-white border border-blue-600 shadow cursor-ns-resize"
            />
            <div
              onPointerDown={(e) => beginDrag(e, 'w')}
              style={{ left: cropLeft - 4, top: cropTop + cropH / 2 - 10 }}
              className="absolute z-10 w-2 h-5 rounded-xs bg-white border border-blue-600 shadow cursor-ew-resize"
            />
            <div
              onPointerDown={(e) => beginDrag(e, 'e')}
              style={{ left: cropLeft + cropW - 4, top: cropTop + cropH / 2 - 10 }}
              className="absolute z-10 w-2 h-5 rounded-xs bg-white border border-blue-600 shadow cursor-ew-resize"
            />
          </div>
        </div>

        <div className="px-4 py-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-white">
          <div className="flex items-center gap-3 text-xs text-slate-600">
            <span className="font-mono tabular-nums">
              Výřez: {Math.round(draftCrop.width)} × {Math.round(draftCrop.height)} px
            </span>
            <button
              type="button"
              onClick={() =>
                setDraftCrop({
                  x: 0,
                  y: 0,
                  width: imageBlock.naturalWidth,
                  height: imageBlock.naturalHeight,
                })
              }
              className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 font-medium cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Původní velikost
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
            >
              Zrušit
            </button>
            <button
              type="button"
              onClick={() => {
                const isFull =
                  draftCrop.x <= 1 &&
                  draftCrop.y <= 1 &&
                  draftCrop.width >= imageBlock.naturalWidth - 2 &&
                  draftCrop.height >= imageBlock.naturalHeight - 2;
                onApply(isFull ? undefined : draftCrop);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              Použít ořez
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
