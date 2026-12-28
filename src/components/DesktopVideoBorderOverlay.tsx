import React, { useEffect, useState } from 'react';
import { DesktopVideoStatus } from '../types';
import {
  getDesktopVideoStatus,
  listenForDesktopVideoStatus,
} from '../services/videoService';

/**
 * Celoobrazovková průhledná a kliknutím průchozí vrstva rámečku snímané oblasti (?mode=capture-video-border).
 * V Tauri běží s set_content_protected(true) (WDA_EXCLUDEFROMCAPTURE), takže ji vidí výhradně uživatel
 * a nikdy se nepropíše do výsledného video záznamu.
 * - Odpočet / záznam: tenká červená přerušovaná linka (#ef4444)
 * - Pauza: oranžová přerušovaná linka (#f59e0b) se ztlumenou průhledností
 */
export default function DesktopVideoBorderOverlay() {
  const [status, setStatus] = useState<DesktopVideoStatus | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth || 1 : 1,
    height: typeof window !== 'undefined' ? window.innerHeight || 1 : 1,
  }));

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
    const handleResize = () => {
      setViewport({
        width: window.innerWidth || 1,
        height: window.innerHeight || 1,
      });
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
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

    return () => {
      mounted = false;
      unlistenStatus();
    };
  }, []);

  const isVisible =
    status !== null &&
    (status.phase === 'countdown' ||
      status.phase === 'recording' ||
      status.phase === 'paused');

  if (!isVisible || !status) {
    return <div className="fixed inset-0 w-screen h-screen bg-transparent pointer-events-none" />;
  }

  const vw = Math.max(1, viewport.width);
  const vh = Math.max(1, viewport.height);
  const monW = Math.max(1, status.monitorWidth || vw);
  const monH = Math.max(1, status.monitorHeight || vh);

  const capLeft = ((status.captureX - status.monitorX) / monW) * vw;
  const capTop = ((status.captureY - status.monitorY) / monH) * vh;
  const capW = (status.width / monW) * vw;
  const capH = (status.height / monH) * vh;

  // Rámeček sedí 2 px vně snímané oblasti (u celého monitoru/okraje se přichytí dovnitř hranice)
  const strokeWidth = 2;
  const halfStroke = strokeWidth / 2;
  const outerOffset = 2;

  const left = Math.max(halfStroke, capLeft - outerOffset);
  const top = Math.max(halfStroke, capTop - outerOffset);
  const right = Math.min(vw - halfStroke, capLeft + capW + outerOffset);
  const bottom = Math.min(vh - halfStroke, capTop + capH + outerOffset);
  const rectW = Math.max(0, right - left);
  const rectH = Math.max(0, bottom - top);

  if (rectW < 2 || rectH < 2) {
    return <div className="fixed inset-0 w-screen h-screen bg-transparent pointer-events-none" />;
  }

  const isPaused = status.phase === 'paused';

  return (
    <div className="fixed inset-0 w-screen h-screen overflow-hidden select-none bg-transparent pointer-events-none">
      <svg
        width={vw}
        height={vh}
        viewBox={`0 0 ${vw} ${vh}`}
        className="block w-full h-full pointer-events-none"
        aria-hidden="true"
      >
        <g
          className={`transition-opacity duration-200 ${
            isPaused ? 'opacity-55' : 'opacity-95'
          }`}
        >
          {/* Jemný tmavý podklad pro čitelnost na světlém i tmavém pozadí */}
          <rect
            x={left}
            y={top}
            width={rectW}
            height={rectH}
            fill="none"
            stroke="rgba(15, 23, 42, 0.45)"
            strokeWidth={4}
            strokeDasharray="8 6"
            strokeLinecap="round"
          />
          {/* Hlavní tenká přerušovaná linka: červená při záznamu/odpočtu, oranžová při pauze */}
          <rect
            x={left}
            y={top}
            width={rectW}
            height={rectH}
            fill="none"
            strokeWidth={strokeWidth}
            strokeDasharray="8 6"
            strokeLinecap="round"
            className={`transition-[stroke] duration-200 ${
              isPaused ? 'stroke-amber-500' : 'stroke-red-500'
            }`}
          />
        </g>
      </svg>
    </div>
  );
}
