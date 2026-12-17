import {
  AnnotationShape,
  BoundingBox,
  CropRect,
  DEFAULT_PIN_RADIUS,
  ExportFormat,
  RectShapeKind,
  TextBoxBlock,
  TextBoxImageBlock,
} from '../types';

export interface RenderOptions {
  isLiveOverlay?: boolean;
  editingTextBoxId?: string | null;
}

// Mezipaměť načtených obrázků pro synchronní vykreslování textových polí na 2D Canvas
const textBoxImageCache = new Map<string, HTMLImageElement>();

export function getCachedTextBoxImage(
  dataUrl: string,
  onLoad?: () => void
): HTMLImageElement | null {
  if (!dataUrl) return null;
  const cached = textBoxImageCache.get(dataUrl);
  if (cached) {
    if (cached.complete && cached.naturalWidth > 0) return cached;
    if (onLoad) {
      cached.addEventListener('load', onLoad, { once: true });
    }
    return null;
  }
  const img = new Image();
  textBoxImageCache.set(dataUrl, img);
  if (onLoad) {
    img.addEventListener('load', onLoad, { once: true });
  }
  img.src = dataUrl;
  return img.complete && img.naturalWidth > 0 ? img : null;
}

export function getTextBoxBlocks(shape: AnnotationShape): TextBoxBlock[] {
  if (shape.blocks && shape.blocks.length > 0) {
    return shape.blocks;
  }
  return [
    {
      id: `${shape.id}-text-0`,
      kind: 'text',
      text: shape.text ?? '',
    },
  ];
}

export function getTextBoxPlainText(blocks: TextBoxBlock[]): string {
  return blocks
    .filter((b): b is Extract<TextBoxBlock, { kind: 'text' }> => b.kind === 'text')
    .map((b) => b.text)
    .filter((t) => t.trim().length > 0)
    .join('\n');
}

export function getTextBoxImageBlock(shape: AnnotationShape): TextBoxImageBlock | null {
  const blocks = getTextBoxBlocks(shape);
  return blocks.find((b): b is TextBoxImageBlock => b.kind === 'image') ?? null;
}

export function getRectLineEndpoints(shape: AnnotationShape): {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
} {
  const scale = shape.scale ?? 1;
  const rawX = shape.x ?? 0;
  const rawY = shape.y ?? 0;
  if (typeof shape.arrowEndX === 'number' && typeof shape.arrowEndY === 'number') {
    return {
      x1: rawX,
      y1: rawY,
      x2: shape.arrowEndX,
      y2: shape.arrowEndY,
    };
  }
  const rawW = (shape.width ?? 0) * scale;
  const rawH = (shape.height ?? 0) * scale;
  const rx = rawW >= 0 ? rawX : rawX + rawW;
  const ry = rawH >= 0 ? rawY : rawY + rawH;
  const rw = Math.abs(rawW);
  const rh = Math.abs(rawH);
  return {
    x1: rx,
    y1: ry + rh / 2,
    x2: rx + rw,
    y2: ry + rh / 2,
  };
}

export function convertRectShapeKind(
  shape: AnnotationShape,
  nextKind: RectShapeKind
): AnnotationShape {
  const prevKind = shape.shapeKind ?? 'rect';
  if (prevKind === nextKind) return shape;

  if (nextKind === 'line' && prevKind !== 'line') {
    const box = getShapeBoundingBox(shape);
    const cy = box.y + box.height / 2;
    return {
      ...shape,
      shapeKind: 'line',
      x: box.x,
      y: cy,
      arrowEndX: box.x + box.width,
      arrowEndY: cy,
    };
  }

  if (nextKind !== 'line' && prevKind === 'line') {
    const { x1, y1, x2, y2 } = getRectLineEndpoints(shape);
    const rawW = Math.abs(x2 - x1);
    const rawH = Math.abs(y2 - y1);
    const w = Math.max(48, rawW);
    const h = Math.max(48, rawH);
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    return {
      ...shape,
      shapeKind: nextKind,
      x: rawW < 48 ? cx - w / 2 : Math.min(x1, x2),
      y: rawH < 48 ? cy - h / 2 : Math.min(y1, y2),
      width: w,
      height: h,
      arrowEndX: undefined,
      arrowEndY: undefined,
    };
  }

  return {
    ...shape,
    shapeKind: nextKind,
  };
}

function buildBasicShapePath(
  ctx: CanvasRenderingContext2D,
  kind: Exclude<RectShapeKind, 'line'>,
  rx: number,
  ry: number,
  rw: number,
  rh: number
) {
  ctx.beginPath();
  if (kind === 'ellipse') {
    ctx.ellipse(rx + rw / 2, ry + rh / 2, rw / 2, rh / 2, 0, 0, Math.PI * 2);
    return;
  }
  if (kind === 'triangle') {
    ctx.moveTo(rx + rw / 2, ry);
    ctx.lineTo(rx + rw, ry + rh);
    ctx.lineTo(rx, ry + rh);
    ctx.closePath();
    return;
  }
  if (kind === 'star') {
    const cx = rx + rw / 2;
    const cy = ry + rh / 2;
    const outerRx = rw / 2;
    const outerRy = rh / 2;
    const innerRx = outerRx * 0.42;
    const innerRy = outerRy * 0.42;
    for (let i = 0; i < 10; i++) {
      const angle = -Math.PI / 2 + (i * Math.PI) / 5;
      const rX = i % 2 === 0 ? outerRx : innerRx;
      const rY = i % 2 === 0 ? outerRy : innerRy;
      const px = cx + Math.cos(angle) * rX;
      const py = cy + Math.sin(angle) * rY;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    return;
  }
  ctx.rect(rx, ry, rw, rh);
}

function drawLineArrowHead(
  ctx: CanvasRenderingContext2D,
  tipX: number,
  tipY: number,
  angle: number,
  headLen: number,
  headHalf: number,
  color: string,
  outlineWidth: number
) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const baseX = tipX - cos * headLen;
  const baseY = tipY - sin * headLen;
  const leftX = baseX - sin * headHalf;
  const leftY = baseY + cos * headHalf;
  const rightX = baseX + sin * headHalf;
  const rightY = baseY - cos * headHalf;

  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(leftX, leftY);
  ctx.lineTo(rightX, rightY);
  ctx.closePath();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = outlineWidth;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
}

/**
 * Vykreslí všechny anotační tvary na daný 2D Canvas kontext.
 * Při `isLiveOverlay: true` (průhledné plátno nad živým DOMem) vykreslí u `blur` jen jemné ohraničení,
 * protože vlastní rozmazání v reálném čase řeší CSS `backdrop-filter`.
 * Při exportu a v editoru s obrázkem na pozadí provádí skutečné pixelové rozmazání nebo mozaiku.
 */
export function drawAnnotationShapesOnContext(
  ctx: CanvasRenderingContext2D,
  shapes: AnnotationShape[],
  selectedShapeId?: string | null,
  options?: RenderOptions
) {
  const isLiveOverlay = Boolean(options?.isLiveOverlay);

  for (const shape of shapes) {
    const scale = shape.scale ?? 1;
    ctx.save();

    if (shape.type === 'pen' || shape.type === 'highlighter') {
      const pts = shape.points ?? [];
      if (pts.length > 0) {
        ctx.beginPath();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = shape.color;
        ctx.lineWidth = Math.max(1, (shape.strokeWidth || 4) * scale);
        if (shape.type === 'highlighter') {
          ctx.globalAlpha = 0.36;
          ctx.globalCompositeOperation = 'multiply';
        }
        ctx.moveTo(pts[0].x, pts[0].y);
        if (pts.length === 1) {
          ctx.lineTo(pts[0].x + 0.5, pts[0].y + 0.5);
        } else {
          for (let i = 1; i < pts.length; i++) {
            const prev = pts[i - 1];
            const curr = pts[i];
            const midX = (prev.x + curr.x) / 2;
            const midY = (prev.y + curr.y) / 2;
            ctx.quadraticCurveTo(prev.x, prev.y, midX, midY);
          }
          const last = pts[pts.length - 1];
          ctx.lineTo(last.x, last.y);
        }
        ctx.stroke();
      }
    } else if (shape.type === 'blur') {
      const rawX = shape.x ?? 0;
      const rawY = shape.y ?? 0;
      const rawW = (shape.width ?? 0) * scale;
      const rawH = (shape.height ?? 0) * scale;
      const rx = rawW >= 0 ? rawX : rawX + rawW;
      const ry = rawH >= 0 ? rawY : rawY + rawH;
      const rw = Math.abs(rawW);
      const rh = Math.abs(rawH);

      if (rw >= 2 && rh >= 2) {
        if (isLiveOverlay) {
          ctx.strokeStyle =
            selectedShapeId === shape.id
              ? 'rgba(15, 23, 42, 0.78)'
              : 'rgba(100, 116, 139, 0.5)';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 4]);
          ctx.strokeRect(rx, ry, rw, rh);
          ctx.setLineDash([]);
        } else {
          applyCanvasBlurOrPixelate(ctx, shape, rx, ry, rw, rh, selectedShapeId === shape.id);
        }
      }
    } else if (shape.type === 'arrow') {
      const x1 = shape.x ?? 0;
      const y1 = shape.y ?? 0;
      const x2 = shape.arrowEndX ?? x1;
      const y2 = shape.arrowEndY ?? y1;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const dist = Math.hypot(dx, dy);
      const sw = Math.max(2, (shape.strokeWidth || 4) * scale);

      if (dist >= 4) {
        const angle = Math.atan2(dy, dx);
        const neckHalf = Math.min(dist * 0.11, Math.max(3.2, sw * 1.45));
        const headHalf = Math.min(dist * 0.28, neckHalf * 2.35);
        const headLen = Math.min(dist * 0.45, Math.max(15, headHalf * 1.85));
        const shaftLen = Math.max(2, dist - headLen);
        const whiteBorder = Math.max(2.2, sw * 0.65);

        ctx.translate(x1, y1);
        ctx.rotate(angle);

        // Jednotný zužující se polygon: ostrý ocas -> rozšiřující se tělo -> ostrá ramena -> hrot
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(shaftLen, -neckHalf);
        ctx.lineTo(shaftLen, -headHalf);
        ctx.lineTo(dist, 0);
        ctx.lineTo(shaftLen, headHalf);
        ctx.lineTo(shaftLen, neckHalf);
        ctx.closePath();

        // Bílý vnější lem + jemný stín pod šipkou
        ctx.save();
        ctx.shadowColor = 'rgba(15, 23, 42, 0.26)';
        ctx.shadowBlur = Math.max(5, sw * 1.6);
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = Math.max(1.5, sw * 0.45);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = whiteBorder * 2;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.restore();

        // Čistá barevná výplň překryje vnitřní polovinu bílého obrysu
        ctx.fillStyle = shape.color;
        ctx.fill();
      }
    } else if (shape.type === 'rect') {
      const kind = shape.shapeKind ?? 'rect';
      const sw = Math.max(1.5, (shape.strokeWidth || 3) * scale);

      if (kind === 'line') {
        const { x1, y1, x2, y2 } = getRectLineEndpoints(shape);
        const dx = x2 - x1;
        const dy = y2 - y1;
        const dist = Math.hypot(dx, dy);

        if (dist >= 2) {
          const angle = Math.atan2(dy, dx);
          const headLen = Math.min(dist * 0.42, Math.max(13, sw * 3.4));
          const headHalf = Math.max(6, headLen * 0.52);
          const hasStart = Boolean(shape.lineArrowStart);
          const hasEnd = Boolean(shape.lineArrowEnd);
          const startTrim = hasStart && dist > headLen * 1.4 ? headLen * 0.65 : 0;
          const endTrim = hasEnd && dist > headLen * 1.4 ? headLen * 0.65 : 0;

          const sx = x1 + Math.cos(angle) * startTrim;
          const sy = y1 + Math.sin(angle) * startTrim;
          const ex = x2 - Math.cos(angle) * endTrim;
          const ey = y2 - Math.sin(angle) * endTrim;

          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(ex, ey);
          ctx.lineCap = 'round';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = sw + 2.5;
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(ex, ey);
          ctx.lineCap = 'round';
          ctx.strokeStyle = shape.color;
          ctx.lineWidth = sw;
          ctx.stroke();

          if (hasEnd) {
            drawLineArrowHead(ctx, x2, y2, angle, headLen, headHalf, shape.color, 2.4);
          }
          if (hasStart) {
            drawLineArrowHead(ctx, x1, y1, angle + Math.PI, headLen, headHalf, shape.color, 2.4);
          }
        }
      } else {
        const rawX = shape.x ?? 0;
        const rawY = shape.y ?? 0;
        const rawW = (shape.width ?? 0) * scale;
        const rawH = (shape.height ?? 0) * scale;
        const rx = rawW >= 0 ? rawX : rawX + rawW;
        const ry = rawH >= 0 ? rawY : rawY + rawH;
        const rw = Math.abs(rawW);
        const rh = Math.abs(rawH);

        if (rw >= 2 && rh >= 2) {
          if (shape.fillColor) {
            const alpha =
              typeof shape.fillOpacity === 'number'
                ? Math.max(0, Math.min(1, shape.fillOpacity))
                : 0.25;
            if (alpha > 0) {
              ctx.save();
              ctx.globalAlpha = alpha;
              buildBasicShapePath(ctx, kind, rx, ry, rw, rh);
              ctx.fillStyle = shape.fillColor;
              ctx.fill();
              ctx.restore();
            }
          }

          ctx.lineJoin = 'round';
          buildBasicShapePath(ctx, kind, rx, ry, rw, rh);
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = sw + 2;
          ctx.stroke();

          buildBasicShapePath(ctx, kind, rx, ry, rw, rh);
          ctx.strokeStyle = shape.color;
          ctx.lineWidth = sw;
          ctx.stroke();
        }
      }
    } else if (shape.type === 'textbox') {
      const rawX = shape.x ?? 0;
      const rawY = shape.y ?? 0;
      const rawW = (shape.width ?? 180) * scale;
      const rawH = (shape.height ?? 56) * scale;
      const rx = rawW >= 0 ? rawX : rawX + rawW;
      const ry = rawH >= 0 ? rawY : rawY + rawH;
      const rw = Math.max(40, Math.abs(rawW));
      const rh = Math.max(28, Math.abs(rawH));

      // Volitelná směrová šipka z textového pole
      if (typeof shape.arrowEndX === 'number' && typeof shape.arrowEndY === 'number') {
        const cx = rx + rw / 2;
        const cy = ry + rh / 2;
        const ax = shape.arrowEndX;
        const ay = shape.arrowEndY;
        const dx = ax - cx;
        const dy = ay - cy;
        const dist = Math.hypot(dx, dy);

        if (dist > 0) {
          const tx = Math.abs(dx) > 1e-6 ? (rw / 2) / Math.abs(dx) : Infinity;
          const ty = Math.abs(dy) > 1e-6 ? (rh / 2) / Math.abs(dy) : Infinity;
          const tEdge = Math.min(tx, ty);

          if (tEdge < 1 && (1 - tEdge) * dist > 6) {
            const angle = Math.atan2(dy, dx);
            const startX = cx + dx * tEdge;
            const startY = cy + dy * tEdge;
            const headLen = 13;
            const shaftEndX = ax - Math.cos(angle) * (headLen * 0.6);
            const shaftEndY = ay - Math.sin(angle) * (headLen * 0.6);

            ctx.beginPath();
            ctx.moveTo(startX, startY);
            ctx.lineTo(shaftEndX, shaftEndY);
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 6;
            ctx.lineCap = 'round';
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(startX, startY);
            ctx.lineTo(shaftEndX, shaftEndY);
            ctx.strokeStyle = shape.color;
            ctx.lineWidth = 3;
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(
              ax - headLen * Math.cos(angle - Math.PI / 6.5),
              ay - headLen * Math.sin(angle - Math.PI / 6.5)
            );
            ctx.lineTo(
              ax - headLen * Math.cos(angle + Math.PI / 6.5),
              ay - headLen * Math.sin(angle + Math.PI / 6.5)
            );
            ctx.closePath();
            ctx.fillStyle = shape.color;
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
        }
      }

      if (options?.editingTextBoxId !== shape.id) {
        // Pozadí textového boxu
        const strokeW = Math.max(2, (shape.strokeWidth || 2.5) * scale);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
        roundRectPath(ctx, rx, ry, rw, rh, 6);
        ctx.fill();
        ctx.strokeStyle = shape.color;
        ctx.lineWidth = strokeW;
        ctx.stroke();

        // Vykreslení sekvence bloků textu a volitelného obrázku s ořezem uvnitř boxu
        const blocks = getTextBoxBlocks(shape);
        const borderInset = Math.round(strokeW);
        const padX = Math.max(6, Math.round(10 * scale));
        const padY = Math.max(5, Math.round(8 * scale));
        const contentX = rx + borderInset + padX;
        const innerW = Math.max(16, rw - (borderInset + padX) * 2);
        const innerBottom = ry + rh - (borderInset + padY);
        const fontSize = Math.max(11, Math.round((shape.fontSize ?? 15) * scale));
        const lineHeight = fontSize * 1.35;
        let cursorY = ry + borderInset + padY;

        ctx.save();
        roundRectPath(ctx, rx + 2, ry + 2, Math.max(4, rw - 4), Math.max(4, rh - 4), 4);
        ctx.clip();

        for (const block of blocks) {
          if (cursorY >= innerBottom) break;

          if (block.kind === 'text') {
            if (block.text.trim().length === 0) continue;
            ctx.font = `600 ${fontSize}px "DM Sans", system-ui, -apple-system, sans-serif`;
            ctx.fillStyle = '#0f172a';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            const nextY = drawWrappedText(
              ctx,
              block.text,
              contentX,
              cursorY,
              innerW,
              lineHeight,
              Math.max(0, innerBottom - cursorY)
            );
            cursorY = nextY + 6;
          } else if (block.kind === 'image') {
            const dw = Math.max(16, block.displayWidth * scale);
            const dh = Math.max(16, block.displayHeight * scale);
            const drawW = Math.min(innerW, dw);
            const drawH = dw > 0 ? dh * (drawW / dw) : dh;
            const imgX = contentX;
            const imgY = cursorY;

            const cachedImg = getCachedTextBoxImage(block.dataUrl);
            if (cachedImg) {
              const sx = block.crop ? Math.max(0, block.crop.x) : 0;
              const sy = block.crop ? Math.max(0, block.crop.y) : 0;
              const sw = block.crop
                ? Math.max(1, Math.min(cachedImg.naturalWidth - sx, block.crop.width))
                : cachedImg.naturalWidth;
              const sh = block.crop
                ? Math.max(1, Math.min(cachedImg.naturalHeight - sy, block.crop.height))
                : cachedImg.naturalHeight;

              ctx.save();
              roundRectPath(ctx, imgX, imgY, drawW, drawH, 4);
              ctx.clip();
              ctx.drawImage(cachedImg, sx, sy, sw, sh, imgX, imgY, drawW, drawH);
              ctx.restore();

              ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
              ctx.lineWidth = 1;
              roundRectPath(ctx, imgX, imgY, drawW, drawH, 4);
              ctx.stroke();
            } else {
              ctx.fillStyle = '#f1f5f9';
              roundRectPath(ctx, imgX, imgY, drawW, drawH, 4);
              ctx.fill();
            }
            cursorY += drawH + 8;
          }
        }

        ctx.restore();
      }
    } else if (shape.type === 'pin') {
      const cx = shape.x ?? 0;
      const cy = shape.y ?? 0;
      const r = Math.max(11, (shape.radius ?? DEFAULT_PIN_RADIUS) * scale);

      // Volitelná směrová šipka z kolíčku
      if (
        typeof shape.arrowEndX === 'number' &&
        typeof shape.arrowEndY === 'number' &&
        Math.hypot(shape.arrowEndX - cx, shape.arrowEndY - cy) > r + 6
      ) {
        const ax = shape.arrowEndX;
        const ay = shape.arrowEndY;
        const angle = Math.atan2(ay - cy, ax - cx);
        const startX = cx + Math.cos(angle) * r;
        const startY = cy + Math.sin(angle) * r;
        const headLen = 13;
        const shaftEndX = ax - Math.cos(angle) * (headLen * 0.6);
        const shaftEndY = ay - Math.sin(angle) * (headLen * 0.6);

        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.lineTo(shaftEndX, shaftEndY);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 6;
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.lineTo(shaftEndX, shaftEndY);
        ctx.strokeStyle = shape.color;
        ctx.lineWidth = 3;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(
          ax - headLen * Math.cos(angle - Math.PI / 6.5),
          ay - headLen * Math.sin(angle - Math.PI / 6.5)
        );
        ctx.lineTo(
          ax - headLen * Math.cos(angle + Math.PI / 6.5),
          ay - headLen * Math.sin(angle + Math.PI / 6.5)
        );
        ctx.closePath();
        ctx.fillStyle = shape.color;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Kruh kolíčku
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = shape.color;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Číslo uvnitř kolíčku
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${Math.round(r * 0.92)}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(shape.pinNumber ?? 1), cx, cy + 0.5);
    }

    ctx.restore();
  }
}

function applyCanvasBlurOrPixelate(
  ctx: CanvasRenderingContext2D,
  shape: AnnotationShape,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  isSelected: boolean
) {
  const m = ctx.getTransform();
  const px = m.a * rx + m.e;
  const py = m.d * ry + m.f;
  const pw = m.a * rw;
  const ph = m.d * rh;

  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  const ix0 = Math.max(0, Math.floor(px));
  const iy0 = Math.max(0, Math.floor(py));
  const ix1 = Math.min(cw, Math.ceil(px + pw));
  const iy1 = Math.min(ch, Math.ceil(py + ph));

  if (ix1 <= ix0 || iy1 <= iy0 || cw <= 0 || ch <= 0) return;

  const boxW = ix1 - ix0;
  const boxH = iy1 - iy0;
  const scaleFactor = Math.max(1, Math.abs(m.a));
  const radius = shape.blurRadius ?? 6;
  const mode = shape.blurMode ?? 'gaussian';

  if (mode === 'pixelate') {
    const blockSize = Math.max(4, Math.round(radius * 0.9 * scaleFactor));
    const tinyW = Math.max(1, Math.round(boxW / blockSize));
    const tinyH = Math.max(1, Math.round(boxH / blockSize));

    const tiny = document.createElement('canvas');
    tiny.width = tinyW;
    tiny.height = tinyH;
    const tinyCtx = tiny.getContext('2d');

    if (tinyCtx) {
      tinyCtx.imageSmoothingEnabled = false;
      tinyCtx.drawImage(ctx.canvas, ix0, iy0, boxW, boxH, 0, 0, tinyW, tinyH);

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tiny, 0, 0, tinyW, tinyH, ix0, iy0, boxW, boxH);
      ctx.strokeStyle = isSelected
        ? 'rgba(37, 99, 235, 0.85)'
        : 'rgba(100, 116, 139, 0.38)';
      ctx.lineWidth = Math.max(1, scaleFactor);
      ctx.strokeRect(ix0 + 0.5, iy0 + 0.5, Math.max(0, boxW - 1), Math.max(0, boxH - 1));
      ctx.restore();
    }
    tiny.width = 0;
    tiny.height = 0;
    return;
  }

  // Skutečné Gaussian rozmazání s ochranným okrajem proti průsvitu hran
  const blurPx = Math.max(4, Math.round(radius * scaleFactor));
  const pad = blurPx * 2;
  const sx0 = Math.max(0, ix0 - pad);
  const sy0 = Math.max(0, iy0 - pad);
  const sx1 = Math.min(cw, ix1 + pad);
  const sy1 = Math.min(ch, iy1 + pad);
  const sw = sx1 - sx0;
  const sh = sy1 - sy0;

  const tmpSrc = document.createElement('canvas');
  tmpSrc.width = sw;
  tmpSrc.height = sh;
  const tmpSrcCtx = tmpSrc.getContext('2d');

  const tmpBlur = document.createElement('canvas');
  tmpBlur.width = sw;
  tmpBlur.height = sh;
  const tmpBlurCtx = tmpBlur.getContext('2d');

  if (tmpSrcCtx && tmpBlurCtx) {
    tmpSrcCtx.drawImage(ctx.canvas, sx0, sy0, sw, sh, 0, 0, sw, sh);
    // Podkladová vrstva bez filtru brání blednutí okrajů do průhlednosti
    tmpBlurCtx.drawImage(tmpSrc, 0, 0);
    if (typeof tmpBlurCtx.filter === 'string') {
      tmpBlurCtx.filter = `blur(${blurPx}px)`;
      tmpBlurCtx.drawImage(tmpSrc, 0, 0);
      tmpBlurCtx.filter = 'none';
    } else {
      const fallbackCtx = tmpBlurCtx as CanvasRenderingContext2D;
      const tiny = document.createElement('canvas');
      tiny.width = Math.max(2, Math.round(sw / 12));
      tiny.height = Math.max(2, Math.round(sh / 12));
      const tinyCtx = tiny.getContext('2d');
      if (tinyCtx) {
        tinyCtx.imageSmoothingEnabled = true;
        tinyCtx.drawImage(tmpSrc, 0, 0, tiny.width, tiny.height);
        fallbackCtx.imageSmoothingEnabled = true;
        fallbackCtx.drawImage(tiny, 0, 0, sw, sh);
      }
      tiny.width = 0;
      tiny.height = 0;
    }

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(ix0, iy0, boxW, boxH);
    ctx.clip();
    ctx.drawImage(
      tmpBlur,
      ix0 - sx0,
      iy0 - sy0,
      boxW,
      boxH,
      ix0,
      iy0,
      boxW,
      boxH
    );
    ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.fillRect(ix0, iy0, boxW, boxH);
    ctx.strokeStyle = isSelected
      ? 'rgba(37, 99, 235, 0.85)'
      : 'rgba(100, 116, 139, 0.35)';
    ctx.lineWidth = Math.max(1, scaleFactor);
    ctx.strokeRect(ix0 + 0.5, iy0 + 0.5, Math.max(0, boxW - 1), Math.max(0, boxH - 1));
    ctx.restore();
  }

  tmpSrc.width = 0;
  tmpSrc.height = 0;
  tmpBlur.width = 0;
  tmpBlur.height = 0;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxHeight: number
): number {
  const paragraphs = text.split('\n');
  let cursorY = y;

  for (const paragraph of paragraphs) {
    const words = paragraph.split(' ');
    let line = '';
    for (let i = 0; i < words.length; i++) {
      const testLine = line ? `${line} ${words[i]}` : words[i];
      if (ctx.measureText(testLine).width > maxWidth && line) {
        if (cursorY + lineHeight > y + maxHeight + 4) return cursorY;
        ctx.fillText(line, x, cursorY);
        line = words[i];
        cursorY += lineHeight;
      } else {
        line = testLine;
      }
    }
    if (cursorY + lineHeight > y + maxHeight + 4) return cursorY;
    ctx.fillText(line, x, cursorY);
    cursorY += lineHeight;
  }
  return cursorY;
}

export function getShapeBoundingBox(shape: AnnotationShape): BoundingBox {
  const scale = shape.scale ?? 1;

  if (shape.type === 'rect' && shape.shapeKind === 'line') {
    const { x1, y1, x2, y2 } = getRectLineEndpoints(shape);
    return {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      width: Math.max(12, Math.abs(x2 - x1)),
      height: Math.max(12, Math.abs(y2 - y1)),
    };
  }

  if (shape.type === 'rect' || shape.type === 'textbox' || shape.type === 'blur') {
    const rx = shape.x ?? 0;
    const ry = shape.y ?? 0;
    const rw = (shape.width ?? 0) * scale;
    const rh = (shape.height ?? 0) * scale;
    return {
      x: rw >= 0 ? rx : rx + rw,
      y: rh >= 0 ? ry : ry + rh,
      width: Math.max(12, Math.abs(rw)),
      height: Math.max(12, Math.abs(rh)),
    };
  }

  if (shape.type === 'arrow') {
    const x1 = shape.x ?? 0;
    const y1 = shape.y ?? 0;
    const x2 = shape.arrowEndX ?? x1;
    const y2 = shape.arrowEndY ?? y1;
    return {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      width: Math.max(16, Math.abs(x2 - x1)),
      height: Math.max(16, Math.abs(y2 - y1)),
    };
  }

  if (shape.type === 'pin') {
    const cx = shape.x ?? 0;
    const cy = shape.y ?? 0;
    const r = Math.max(11, (shape.radius ?? DEFAULT_PIN_RADIUS) * scale);
    return {
      x: cx - r,
      y: cy - r,
      width: r * 2,
      height: r * 2,
    };
  }

  const pts = shape.points ?? [];
  if (pts.length === 0) {
    return { x: 0, y: 0, width: 12, height: 12 };
  }
  let minX = pts[0].x;
  let maxX = pts[0].x;
  let minY = pts[0].y;
  let maxY = pts[0].y;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const pad = Math.max(6, (shape.strokeWidth || 4) / 2);
  return {
    x: minX - pad,
    y: minY - pad,
    width: Math.max(12, maxX - minX + pad * 2),
    height: Math.max(12, maxY - minY + pad * 2),
  };
}

function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function findShapeAtPoint(
  shapes: AnnotationShape[],
  x: number,
  y: number
): AnnotationShape | null {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const sh = shapes[i];

    if (sh.type === 'arrow') {
      const x1 = sh.x ?? 0;
      const y1 = sh.y ?? 0;
      const x2 = sh.arrowEndX ?? x1;
      const y2 = sh.arrowEndY ?? y1;
      const dist = distToSegment(x, y, x1, y1, x2, y2);
      if (dist <= Math.max(12, (sh.strokeWidth || 4) + 7)) return sh;
      continue;
    }

    if (sh.type === 'rect' && sh.shapeKind === 'line') {
      const { x1, y1, x2, y2 } = getRectLineEndpoints(sh);
      const dist = distToSegment(x, y, x1, y1, x2, y2);
      if (dist <= Math.max(12, (sh.strokeWidth || 3) + 8)) return sh;
      continue;
    }

    if (sh.type === 'pin') {
      const cx = sh.x ?? 0;
      const cy = sh.y ?? 0;
      const r = Math.max(11, (sh.radius ?? DEFAULT_PIN_RADIUS) * (sh.scale ?? 1)) + 4;
      if (Math.hypot(x - cx, y - cy) <= r) return sh;
      continue;
    }

    if (sh.type === 'pen' || sh.type === 'highlighter') {
      const pts = sh.points ?? [];
      const threshold = Math.max(10, (sh.strokeWidth || 4) * 0.75 + 4);
      for (let j = 1; j < pts.length; j++) {
        if (distToSegment(x, y, pts[j - 1].x, pts[j - 1].y, pts[j].x, pts[j].y) <= threshold) {
          return sh;
        }
      }
      if (pts.length === 1 && Math.hypot(x - pts[0].x, y - pts[0].y) <= threshold) {
        return sh;
      }
      continue;
    }

    const box = getShapeBoundingBox(sh);
    if (
      x >= box.x - 4 &&
      x <= box.x + box.width + 4 &&
      y >= box.y - 4 &&
      y <= box.y + box.height + 4
    ) {
      return sh;
    }

    if (
      sh.type === 'textbox' &&
      typeof sh.arrowEndX === 'number' &&
      typeof sh.arrowEndY === 'number'
    ) {
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      if (distToSegment(x, y, cx, cy, sh.arrowEndX, sh.arrowEndY) <= 10) {
        return sh;
      }
    }
  }
  return null;
}

/**
 * Vykreslí výsledný exportovaný obrázek (včetně ořezu a zapečených pixelových rozmazání) v plném rozlišení.
 */
export function exportAnnotatedCanvas(
  sourceImg: HTMLImageElement,
  shapes: AnnotationShape[],
  cropRect: CropRect | null,
  format: ExportFormat = 'image/png',
  quality = 0.94
): string {
  const fullW = sourceImg.naturalWidth || sourceImg.width;
  const fullH = sourceImg.naturalHeight || sourceImg.height;

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = fullW;
  fullCanvas.height = fullH;
  const fullCtx = fullCanvas.getContext('2d');
  if (!fullCtx) return '';

  fullCtx.drawImage(sourceImg, 0, 0, fullW, fullH);
  drawAnnotationShapesOnContext(fullCtx, shapes, null, { isLiveOverlay: false });

  if (!cropRect || cropRect.width < 10 || cropRect.height < 10) {
    const url = fullCanvas.toDataURL(format, quality);
    fullCanvas.width = 0;
    fullCanvas.height = 0;
    return url;
  }

  const cx = Math.max(0, Math.min(fullW - 1, Math.round(cropRect.x)));
  const cy = Math.max(0, Math.min(fullH - 1, Math.round(cropRect.y)));
  const cw = Math.max(10, Math.min(fullW - cx, Math.round(cropRect.width)));
  const ch = Math.max(10, Math.min(fullH - cy, Math.round(cropRect.height)));

  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = cw;
  cropCanvas.height = ch;
  const cropCtx = cropCanvas.getContext('2d');
  if (!cropCtx) return fullCanvas.toDataURL(format, quality);

  cropCtx.drawImage(fullCanvas, cx, cy, cw, ch, 0, 0, cw, ch);
  const url = cropCanvas.toDataURL(format, quality);

  fullCanvas.width = 0;
  fullCanvas.height = 0;
  cropCanvas.width = 0;
  cropCanvas.height = 0;
  return url;
}

/**
 * Vytvoří ostrý výchozí náhledový snímek webové aplikace (fakturační rozhraní),
 * aby měl uživatel okamžitě nad čím vyzkoušet rozmazání citlivých údajů i ukazovací šipku.
 */
export function createStarterPreviewDataUrl(): {
  dataUrl: string;
  width: number;
  height: number;
  starterShapes: AnnotationShape[];
} {
  const width = 1120;
  const height = 680;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { dataUrl: '', width, height, starterShapes: [] };
  }

  // Pozadí ukázkové webové aplikace
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, width, height);

  // Horní lišta ukázkové aplikace
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, 64);
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 63, width, 1);

  ctx.fillStyle = '#0f172a';
  ctx.font = '700 18px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText('FakturacePlus · Detail objednávky #2026-4819', 36, 39);

  ctx.fillStyle = '#2563eb';
  roundRectPath(ctx, width - 196, 16, 160, 32, 7);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '600 13px "DM Sans", system-ui, sans-serif';
  ctx.fillText('Odeslat klientovi', width - 170, 37);

  // Levý informační panel
  ctx.fillStyle = '#ffffff';
  roundRectPath(ctx, 36, 94, 490, 260, 12);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = '#64748b';
  ctx.font = '600 12px "DM Sans", system-ui, sans-serif';
  ctx.fillText('FAKTURAČNÍ ÚDAJE ZÁKAZNÍKA', 60, 128);

  const clientRows: [string, string][] = [
    ['Odběratel', 'Karel Novotný · Novotný Logistika s.r.o.'],
    ['E-mail', 'karel.novotny@logistika-brno.cz'],
    ['Telefon', '+420 731 842 915'],
    ['Číslo účtu (IBAN)', 'CZ65 0800 0000 1920 0014 5399'],
    ['IČO / DIČ', '04829104 / CZ04829104'],
  ];

  clientRows.forEach(([label, value], i) => {
    const y = 166 + i * 36;
    ctx.fillStyle = '#64748b';
    ctx.font = '500 13px "DM Sans", system-ui, sans-serif';
    ctx.fillText(label, 60, y);

    ctx.fillStyle = '#0f172a';
    ctx.font = i === 3 ? '600 13px "JetBrains Mono", monospace' : '600 13px "DM Sans", system-ui, sans-serif';
    ctx.fillText(value, 200, y);

    if (i < clientRows.length - 1) {
      ctx.fillStyle = '#f1f5f9';
      ctx.fillRect(60, y + 12, 442, 1);
    }
  });

  // Pravý souhrn částek
  ctx.fillStyle = '#ffffff';
  roundRectPath(ctx, 554, 94, 530, 260, 12);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();

  ctx.fillStyle = '#64748b';
  ctx.font = '600 12px "DM Sans", system-ui, sans-serif';
  ctx.fillText('SOUHRN PLATBY A STAV', 578, 128);

  ctx.fillStyle = '#0f172a';
  ctx.font = '700 34px "JetBrains Mono", monospace';
  ctx.fillText('48 620,00 Kč', 578, 184);

  ctx.fillStyle = '#16a34a';
  ctx.font = '600 13px "DM Sans", system-ui, sans-serif';
  ctx.fillText('Uhrazeno převodem · 24. 11. 2026', 578, 214);

  ctx.fillStyle = '#f8fafc';
  roundRectPath(ctx, 578, 240, 482, 88, 8);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();

  ctx.fillStyle = '#334155';
  ctx.font = '600 13px "DM Sans", system-ui, sans-serif';
  ctx.fillText('Poznámka k vývoji:', 596, 268);
  ctx.fillStyle = '#475569';
  ctx.font = '400 13px "DM Sans", system-ui, sans-serif';
  ctx.fillText('Tlačítko pro export PDF se na mobilu posouvá mimo lištu.', 596, 294);
  ctx.fillText('Je potřeba upravit zarovnání a skrýt citlivý IBAN v náhledu.', 596, 314);

  // Spodní tabulka položek
  ctx.fillStyle = '#ffffff';
  roundRectPath(ctx, 36, 382, 1048, 262, 12);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(37, 383, 1046, 42);
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(37, 425, 1046, 1);

  ctx.fillStyle = '#64748b';
  ctx.font = '600 12px "DM Sans", system-ui, sans-serif';
  ctx.fillText('POLOŽKA', 60, 408);
  ctx.fillText('MNOŽSTVÍ', 560, 408);
  ctx.fillText('SAZBA DPH', 720, 408);
  ctx.fillText('CELKEM S DPH', 920, 408);

  const items: [string, string, string, string][] = [
    ['Přeprava paletové zásilky Praha → Brno (Expres)', '2 ks', '21 %', '18 400,00 Kč'],
    ['Skladování a kompletace zakázky — listopad 2026', '1 měsíc', '21 %', '22 720,00 Kč'],
    ['Pojištění nadrozměrného nákladu (tarif B2B)', '1 ks', '21 %', '7 500,00 Kč'],
  ];

  items.forEach(([name, qty, vat, total], idx) => {
    const y = 466 + idx * 54;
    ctx.fillStyle = '#0f172a';
    ctx.font = '500 14px "DM Sans", system-ui, sans-serif';
    ctx.fillText(name, 60, y);

    ctx.fillStyle = '#475569';
    ctx.font = '500 13px "JetBrains Mono", monospace';
    ctx.fillText(qty, 560, y);
    ctx.fillText(vat, 720, y);

    ctx.fillStyle = '#0f172a';
    ctx.font = '600 14px "JetBrains Mono", monospace';
    ctx.fillText(total, 920, y);

    if (idx < items.length - 1) {
      ctx.fillStyle = '#f1f5f9';
      ctx.fillRect(60, y + 22, 1000, 1);
    }
  });

  const dataUrl = canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;

  const starterShapes: AnnotationShape[] = [
    {
      id: 'starter-blur-1',
      type: 'blur',
      color: '#0f172a',
      strokeWidth: 2,
      scale: 1,
      x: 192,
      y: 256,
      width: 306,
      height: 30,
      blurRadius: 6,
      blurMode: 'gaussian',
    },
    {
      id: 'starter-arrow-1',
      type: 'arrow',
      color: '#ef4444',
      strokeWidth: 4,
      scale: 1,
      x: 840,
      y: 122,
      arrowEndX: 938,
      arrowEndY: 54,
    },
    {
      id: 'starter-pin-1',
      type: 'pin',
      color: '#2563eb',
      strokeWidth: 3,
      scale: 1,
      x: 526,
      y: 271,
      radius: 14,
      pinNumber: 1,
      noteText: 'Citlivý IBAN zákazníka zakrytý rozmazáním před sdílením.',
    },
  ];

  return { dataUrl, width, height, starterShapes };
}
