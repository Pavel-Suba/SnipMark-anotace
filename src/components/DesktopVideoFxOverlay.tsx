import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Pencil, Square, X } from 'lucide-react';
import { DesktopVideoStatus } from '../types';
import {
  controlDesktopVideo,
  getDesktopVideoStatus,
  listenForDesktopVideoInputFx,
  listenForDesktopVideoStatus,
} from '../services/videoService';

interface LocalRipple {
  x: number;
  y: number;
  button: 'left' | 'right' | 'middle';
  createdAt: number;
}

interface LocalKeyBadge {
  label: string;
  createdAt: number;
}

interface LocalStroke {
  id: number;
  kind: 'pen' | 'arrow' | 'rect';
  color: string;
  points: Array<{ x: number; y: number }>;
  finishedAt: number | null;
}

/**
 * Celoobrazovková průhledná FX vrstva nad nahrávaným monitorem (?mode=capture-video-fx).
 * Během běžného záznamu je kliknutím průchozí (set_ignore_cursor_events(true)) a vykresluje:
 * - Zvýraznění kliknutí myší (z nativního Windows monitoru)
 * - Štítek stisknutých klávesových zkratek
 * - Kulatou bublinu webkamery v rohu nahrávané oblasti
 * - Živé dočasné anotace, když uživatel zapne režim "Kreslit" na HUD liště
 */
export default function DesktopVideoFxOverlay() {
  const [status, setStatus] = useState<DesktopVideoStatus | null>(null);
  const [drawTool, setDrawTool] = useState<'arrow' | 'pen' | 'rect'>('arrow');
  const [drawColor, setDrawColor] = useState('#ef4444');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const webcamRef = useRef<HTMLVideoElement | null>(null);
  const ripplesRef = useRef<LocalRipple[]>([]);
  const keyBadgeRef = useRef<LocalKeyBadge | null>(null);
  const strokesRef = useRef<LocalStroke[]>([]);
  const activeStrokeIdRef = useRef<number | null>(null);
  const nextStrokeIdRef = useRef(1);
  const rafIdRef = useRef<number>(0);
  const scheduleRenderRef = useRef<() => void>(() => {});
  const statusRef = useRef<DesktopVideoStatus | null>(null);
  statusRef.current = status;

  // Průhledné pozadí dokumentu pro Tauri transparentní okno
  useEffect(() => {
    const prevHtmlBg = document.documentElement.style.background;
    const prevBodyBg = document.body.style.background;
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    return () => {
      document.documentElement.style.background = prevHtmlBg;
      document.body.style.background = prevBodyBg;
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    getDesktopVideoStatus()
      .then((initial) => {
        if (mounted) setStatus(initial);
      })
      .catch(() => {});

    const unlistenStatus = listenForDesktopVideoStatus((next) => {
      if (mounted) setStatus(next);
    });

    const unlistenFx = listenForDesktopVideoInputFx((ev) => {
      const cur = statusRef.current;
      if (!cur) return;
      if (ev.kind === 'click' && cur.highlightClicks && typeof ev.x === 'number' && typeof ev.y === 'number') {
        const vw = Math.max(1, window.innerWidth);
        const vh = Math.max(1, window.innerHeight);
        const monW = Math.max(1, cur.monitorWidth || vw);
        const monH = Math.max(1, cur.monitorHeight || vh);
        const lx = ((ev.x - cur.monitorX) / monW) * vw;
        const ly = ((ev.y - cur.monitorY) / monH) * vh;
        ripplesRef.current.push({
          x: lx,
          y: ly,
          button: ev.button ?? 'left',
          createdAt: performance.now(),
        });
        scheduleRenderRef.current();
      } else if (ev.kind === 'key' && cur.showKeystrokes && ev.label) {
        keyBadgeRef.current = {
          label: ev.label,
          createdAt: performance.now(),
        };
        scheduleRenderRef.current();
      }
    });

    return () => {
      mounted = false;
      unlistenStatus();
      unlistenFx();
    };
  }, []);

  // Aktivace webkamery v rohu pokud je zapnuta
  useEffect(() => {
    if (!status?.enableWebcamPip) return;
    let stream: MediaStream | null = null;
    let active = true;

    navigator.mediaDevices
      ?.getUserMedia({
        video: { width: { ideal: 320 }, height: { ideal: 320 }, facingMode: 'user' },
        audio: false,
      })
      .then((s) => {
        if (!active) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        if (webcamRef.current) {
          webcamRef.current.srcObject = s;
          void webcamRef.current.play();
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [status?.enableWebcamPip]);

  // Klávesa Escape ukončí režim kreslení a vrátí okno do průchozího stavu
  useEffect(() => {
    if (!status?.liveDrawMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void controlDesktopVideo('toggle-live-draw');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [status?.liveDrawMode]);

  // On-demand animační smyčka: běží pouze po dobu aktivního kliku, klávesy nebo tahu (0 % zátěž v klidu)
  // a čistí jen minimální špinavý obdélník místo celé obrazovky, aby zbytečně nezatěžovala DWM kompozitor.
  useEffect(() => {
    let prevDirty: { x: number; y: number; w: number; h: number } | null = null;

    const render = () => {
      rafIdRef.current = 0;
      const canvas = canvasRef.current;
      const cur = statusRef.current;
      const now = performance.now();

      // Vyčištění doznělých efektů
      strokesRef.current = strokesRef.current.filter(
        (s) => s.finishedAt === null || now - s.finishedAt < 2900
      );
      ripplesRef.current = ripplesRef.current.filter((r) => now - r.createdAt < 650);
      if (keyBadgeRef.current && now - keyBadgeRef.current.createdAt >= 1700) {
        keyBadgeRef.current = null;
      }

      if (canvas) {
        const vw = window.innerWidth || 1;
        const vh = window.innerHeight || 1;
        if (canvas.width !== vw || canvas.height !== vh) {
          canvas.width = vw;
          canvas.height = vh;
          prevDirty = null;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          if (prevDirty) {
            ctx.clearRect(prevDirty.x, prevDirty.y, prevDirty.w, prevDirty.h);
          } else {
            ctx.clearRect(0, 0, vw, vh);
          }

          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          const expandDirty = (x1: number, y1: number, x2: number, y2: number, pad: number) => {
            minX = Math.min(minX, x1 - pad);
            minY = Math.min(minY, y1 - pad);
            maxX = Math.max(maxX, x2 + pad);
            maxY = Math.max(maxY, y2 + pad);
          };

          // 1. Dočasné živé kreslení
          for (const s of strokesRef.current) {
            if (s.points.length < 2) continue;
            for (const pt of s.points) {
              expandDirty(pt.x, pt.y, pt.x, pt.y, 24);
            }
            let alpha = 1;
            if (s.finishedAt !== null) {
              const age = now - s.finishedAt;
              if (age > 2000) alpha = Math.max(0, 1 - (age - 2000) / 900);
            }
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.strokeStyle = s.color;
            ctx.fillStyle = s.color;
            ctx.lineWidth = 4;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            if (s.kind === 'pen') {
              ctx.beginPath();
              ctx.moveTo(s.points[0].x, s.points[0].y);
              for (let i = 1; i < s.points.length; i++) {
                ctx.lineTo(s.points[i].x, s.points[i].y);
              }
              ctx.stroke();
            } else if (s.kind === 'rect') {
              const p0 = s.points[0];
              const p1 = s.points[s.points.length - 1];
              ctx.strokeRect(
                Math.min(p0.x, p1.x),
                Math.min(p0.y, p1.y),
                Math.abs(p1.x - p0.x),
                Math.abs(p1.y - p0.y)
              );
            } else {
              const p0 = s.points[0];
              const p1 = s.points[s.points.length - 1];
              ctx.beginPath();
              ctx.moveTo(p0.x, p0.y);
              ctx.lineTo(p1.x, p1.y);
              ctx.stroke();
              const angle = Math.atan2(p1.y - p0.y, p1.x - p0.x);
              const head = 18;
              ctx.beginPath();
              ctx.moveTo(p1.x, p1.y);
              ctx.lineTo(p1.x - head * Math.cos(angle - Math.PI / 6), p1.y - head * Math.sin(angle - Math.PI / 6));
              ctx.lineTo(p1.x - head * Math.cos(angle + Math.PI / 6), p1.y - head * Math.sin(angle + Math.PI / 6));
              ctx.closePath();
              ctx.fill();
            }
            ctx.restore();
          }

          // 2. Pulzující kruhy při kliknutí myší
          for (const r of ripplesRef.current) {
            const p = Math.min(1, (now - r.createdAt) / 650);
            const radius = 10 + p * 28;
            const alpha = 1 - p;
            const color = r.button === 'right' ? '#f59e0b' : '#3b82f6';
            expandDirty(r.x - radius, r.y - radius, r.x + radius, r.y + radius, 8);
            ctx.save();
            ctx.globalAlpha = alpha * 0.9;
            ctx.strokeStyle = color;
            ctx.lineWidth = 3.5;
            ctx.beginPath();
            ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
            ctx.stroke();
            ctx.globalAlpha = alpha * 0.22;
            ctx.fillStyle = color;
            ctx.fill();
            ctx.restore();
          }

          // 3. Štítek stisknuté klávesy uprostřed dole v nahrávané oblasti
          const badge = keyBadgeRef.current;
          if (badge && cur) {
            const age = now - badge.createdAt;
            const alpha = age > 1200 ? Math.max(0, 1 - (age - 1200) / 500) : 1;
            const monW = Math.max(1, cur.monitorWidth || vw);
            const monH = Math.max(1, cur.monitorHeight || vh);
            const capLeft = ((cur.captureX - cur.monitorX) / monW) * vw;
            const capTop = ((cur.captureY - cur.monitorY) / monH) * vh;
            const capW = (cur.width / monW) * vw;
            const capH = (cur.height / monH) * vh;

            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.font = '600 18px "JetBrains Mono", monospace';
            const tw = ctx.measureText(badge.label).width;
            const bw = tw + 34;
            const bh = 38;
            const bx = capLeft + (capW - bw) / 2;
            const by = capTop + capH - bh - 24;
            expandDirty(bx, by, bx + bw, by + bh, 8);

            ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
            ctx.beginPath();
            ctx.roundRect(bx, by, bw, bh, 10);
            ctx.fill();
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.4)';
            ctx.lineWidth = 1.5;
            ctx.stroke();

            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(badge.label, bx + bw / 2, by + bh / 2 + 1);
            ctx.restore();
          }

          if (minX <= maxX && minY <= maxY) {
            const rx = Math.max(0, Math.floor(minX));
            const ry = Math.max(0, Math.floor(minY));
            const rw = Math.min(vw - rx, Math.ceil(maxX - rx));
            const rh = Math.min(vh - ry, Math.ceil(maxY - ry));
            prevDirty = rw > 0 && rh > 0 ? { x: rx, y: ry, w: rw, h: rh } : null;
          } else {
            prevDirty = { x: 0, y: 0, w: 1, h: 1 };
          }
        }
      }

      const hasActiveFx =
        strokesRef.current.length > 0 ||
        ripplesRef.current.length > 0 ||
        keyBadgeRef.current !== null;
      if (hasActiveFx) {
        rafIdRef.current = requestAnimationFrame(render);
      }
    };

    const scheduleRender = () => {
      if (rafIdRef.current === 0) {
        rafIdRef.current = requestAnimationFrame(render);
      }
    };

    scheduleRenderRef.current = scheduleRender;

    return () => {
      if (rafIdRef.current !== 0) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      scheduleRenderRef.current = () => {};
    };
  }, []);

  // Výpočet pozice webkamery uvnitř vybrané nahrávané oblasti
  const webcamBoxStyle = (() => {
    if (!status) return {};
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const monW = Math.max(1, status.monitorWidth || vw);
    const monH = Math.max(1, status.monitorHeight || vh);
    const capLeft = ((status.captureX - status.monitorX) / monW) * vw;
    const capTop = ((status.captureY - status.monitorY) / monH) * vh;
    const capW = (status.width / monW) * vw;
    const capH = (status.height / monH) * vh;
    const size = Math.max(96, Math.min(180, Math.round(Math.min(capW, capH) * 0.2)));
    const pad = 20;
    const left = status.webcamCorner.endsWith('right')
      ? capLeft + capW - size - pad
      : capLeft + pad;
    const top = status.webcamCorner.startsWith('bottom')
      ? capTop + capH - size - pad
      : capTop + pad;
    return {
      left: `${left}px`,
      top: `${top}px`,
      width: `${size}px`,
      height: `${size}px`,
    };
  })();

  return (
    <div className="fixed inset-0 w-screen h-screen overflow-hidden select-none bg-transparent">
      <canvas
        ref={canvasRef}
        onPointerDown={(e) => {
          if (!status?.liveDrawMode || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const id = nextStrokeIdRef.current++;
          activeStrokeIdRef.current = id;
          strokesRef.current.push({
            id,
            kind: drawTool,
            color: drawColor,
            points: [{ x: e.clientX, y: e.clientY }],
            finishedAt: null,
          });
          scheduleRenderRef.current();
        }}
        onPointerMove={(e) => {
          if (!status?.liveDrawMode || activeStrokeIdRef.current === null) return;
          const s = strokesRef.current.find((item) => item.id === activeStrokeIdRef.current);
          if (!s) return;
          if (s.kind === 'pen') {
            s.points.push({ x: e.clientX, y: e.clientY });
          } else if (s.points.length === 1) {
            s.points.push({ x: e.clientX, y: e.clientY });
          } else {
            s.points[1] = { x: e.clientX, y: e.clientY };
          }
          scheduleRenderRef.current();
        }}
        onPointerUp={() => {
          if (activeStrokeIdRef.current === null) return;
          const s = strokesRef.current.find((item) => item.id === activeStrokeIdRef.current);
          if (s) s.finishedAt = performance.now();
          activeStrokeIdRef.current = null;
          scheduleRenderRef.current();
        }}
        className={`fixed inset-0 w-full h-full ${
          status?.liveDrawMode ? 'cursor-crosshair pointer-events-auto' : 'pointer-events-none'
        }`}
      />

      {/* Webkamera v rohu (PiP kulatá bublina) */}
      {status?.enableWebcamPip && (
        <div
          style={webcamBoxStyle}
          className="fixed rounded-full overflow-hidden border-[3px] border-white shadow-2xl pointer-events-none bg-slate-900"
        >
          <video
            ref={webcamRef}
            muted
            playsInline
            className="w-full h-full object-cover -scale-x-100"
          />
        </div>
      )}

      {/* Kompaktní lišta nástrojů živého kreslení (pouze když je aktivní režim Kreslit) */}
      {status?.liveDrawMode && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900/95 border border-slate-700 shadow-2xl text-xs text-white">
          {(
            [
              ['arrow', 'Šipka', ArrowUpRight],
              ['pen', 'Pero', Pencil],
              ['rect', 'Rámeček', Square],
            ] as const
          ).map(([t, label, Icon]) => (
            <button
              key={t}
              type="button"
              onClick={() => setDrawTool(t)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md cursor-pointer ${
                drawTool === t ? 'bg-blue-600 text-white' : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
          <div className="w-px h-4 bg-slate-700 mx-0.5" />
          {['#ef4444', '#f59e0b', '#22c55e', '#3b82f6'].map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setDrawColor(c)}
              className={`w-4 h-4 rounded-full cursor-pointer ${
                drawColor === c ? 'ring-2 ring-white scale-110' : 'opacity-80'
              }`}
              style={{ backgroundColor: c }}
            />
          ))}
          <div className="w-px h-4 bg-slate-700 mx-0.5" />
          <button
            type="button"
            onClick={() => void controlDesktopVideo('toggle-live-draw')}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Hotovo (Esc)</span>
          </button>
        </div>
      )}
    </div>
  );
}
