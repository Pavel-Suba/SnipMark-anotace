import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

export type PresetSliderTheme = 'light' | 'dark';
export type PresetSliderPreviewKind = 'stroke' | 'highlighter' | 'blur' | 'font' | 'none';

interface CompactPresetSliderProps {
  value: number;
  presets: number[];
  min: number;
  max: number;
  step?: number;
  unit?: string;
  label?: string;
  ariaLabel: string;
  popoverTitle?: string;
  theme?: PresetSliderTheme;
  previewKind?: PresetSliderPreviewKind;
  previewColor?: string;
  popoverId?: string;
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onChange: (next: number) => void;
  onPresetSelect?: (next: number) => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  showPresetsInline?: boolean;
  popoverAlign?: 'left' | 'right';
  compact?: boolean;
}

export default function CompactPresetSlider({
  value,
  presets,
  min,
  max,
  step = 1,
  unit = 'px',
  label,
  ariaLabel,
  popoverTitle,
  theme = 'light',
  previewKind = 'none',
  previewColor = '#ef4444',
  popoverId,
  isOpen,
  onOpenChange,
  onChange,
  onPresetSelect,
  onDragStart,
  onDragEnd,
  showPresetsInline = true,
  popoverAlign = 'left',
  compact = false,
}: CompactPresetSliderProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const controlled = typeof isOpen === 'boolean';
  const open = controlled ? isOpen : internalOpen;

  const setOpen = (next: boolean) => {
    if (controlled) {
      onOpenChange?.(next);
    } else {
      setInternalOpen(next);
      onOpenChange?.(next);
    }
  };

  useEffect(() => {
    if (!open || controlled) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (rootRef.current && target && rootRef.current.contains(target)) {
        return;
      }
      setInternalOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInternalOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, controlled]);

  const isDark = theme === 'dark';
  const clampedValue = Math.max(min, Math.min(max, value));
  const titleText = popoverTitle ?? label ?? ariaLabel;

  const handlePresetClick = (preset: number) => {
    if (onPresetSelect) {
      onPresetSelect(preset);
    } else {
      onChange(preset);
    }
  };

  const handleSliderPointerDown = () => {
    if (!draggingRef.current) {
      draggingRef.current = true;
      onDragStart?.();
    }
  };

  const handleSliderPointerUp = () => {
    if (draggingRef.current) {
      draggingRef.current = false;
      onDragEnd?.();
    }
  };

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = Math.max(min, Math.min(max, Number(e.target.value)));
    onChange(next);
  };

  const presetBaseClass = compact
    ? 'px-1.5 py-0.5 text-[11px] font-mono tabular-nums rounded-md border transition-colors cursor-pointer whitespace-nowrap shrink-0'
    : 'px-1.5 py-1 text-xs font-mono tabular-nums rounded-md border transition-colors cursor-pointer whitespace-nowrap shrink-0';

  const presetActiveClass = isDark
    ? 'bg-blue-600 text-white border-blue-500'
    : 'bg-slate-900 text-white border-slate-900';

  const presetInactiveClass = isDark
    ? 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700 hover:text-white'
    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50';

  const triggerClass = compact
    ? `inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
        open
          ? isDark
            ? 'bg-slate-700 text-white border-slate-500'
            : 'bg-slate-900 text-white border-slate-900'
          : isDark
          ? 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'
          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
      }`
    : `inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
        open
          ? isDark
            ? 'bg-slate-700 text-white border-slate-500'
            : 'bg-slate-100 text-slate-900 border-slate-300'
          : isDark
          ? 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'
          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
      }`;

  const popoverPanelClass = isDark
    ? 'bg-slate-900 text-slate-100 border border-slate-700 shadow-xl'
    : 'bg-white text-slate-900 border border-slate-200 shadow-lg';

  const previewStrokeHeight =
    previewKind === 'highlighter'
      ? Math.max(4, Math.min(34, clampedValue))
      : Math.max(1, Math.min(20, clampedValue));

  return (
    <div
      ref={rootRef}
      data-toolbar-popover={popoverId}
      onPointerDown={(e) => e.stopPropagation()}
      className="relative flex items-center gap-1 shrink-0"
      role="group"
      aria-label={ariaLabel}
    >
      {label && (
        <span
          className={`whitespace-nowrap shrink-0 ${
            compact
              ? 'text-[11px] text-slate-400 mr-0.5'
              : 'text-xs text-slate-500 mr-0.5 hidden xl:inline'
          }`}
        >
          {label}
        </span>
      )}

      {showPresetsInline &&
        presets.map((preset) => {
          const isActive = Math.round(clampedValue) === preset;
          return (
            <button
              key={preset}
              type="button"
              aria-pressed={isActive}
              onClick={() => handlePresetClick(preset)}
              className={`${presetBaseClass} ${isActive ? presetActiveClass : presetInactiveClass}`}
            >
              {preset}
              {unit}
            </button>
          );
        })}

      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${titleText} — ruční nastavení`}
        className={triggerClass}
      >
        <span className="font-mono tabular-nums">
          {Math.round(clampedValue)}
          {unit}
        </span>
        <ChevronDown
          className={`w-3 h-3 shrink-0 transition-transform ${open ? 'rotate-180' : ''} ${
            isDark ? 'text-slate-400' : 'text-slate-400'
          }`}
        />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={`${titleText} — posuvník`}
          className={`absolute ${
            popoverAlign === 'right' ? 'right-0' : 'left-0'
          } top-full mt-1.5 w-52 rounded-xl p-3 z-50 space-y-2.5 ${popoverPanelClass}`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className={`text-xs font-semibold ${isDark ? 'text-slate-100' : 'text-slate-900'}`}>
              {titleText}
            </span>
            <span
              className={`text-xs font-mono tabular-nums font-semibold ${
                isDark ? 'text-blue-400' : 'text-blue-600'
              }`}
            >
              {Math.round(clampedValue)} {unit}
            </span>
          </div>

          {!showPresetsInline && (
            <div className="grid grid-cols-3 gap-1">
              {presets.map((preset) => {
                const isActive = Math.round(clampedValue) === preset;
                return (
                  <button
                    key={`pop-${preset}`}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => handlePresetClick(preset)}
                    className={`py-1 text-xs font-mono tabular-nums rounded-md border transition-colors cursor-pointer ${
                      isActive ? presetActiveClass : presetInactiveClass
                    }`}
                  >
                    {preset}
                    {unit}
                  </button>
                );
              })}
            </div>
          )}

          {previewKind !== 'none' && (
            <div
              className={`h-10 rounded-lg border flex items-center justify-center px-3 overflow-hidden ${
                isDark
                  ? 'bg-slate-950/60 border-slate-800'
                  : 'bg-slate-50 border-slate-200'
              }`}
            >
              {(previewKind === 'stroke' || previewKind === 'highlighter') && (
                <div
                  className="w-full rounded-full transition-all duration-75"
                  style={{
                    height: previewStrokeHeight,
                    backgroundColor:
                      previewKind === 'highlighter' && previewColor === '#0f172a'
                        ? '#eab308'
                        : previewColor,
                    opacity: previewKind === 'highlighter' ? 0.42 : 1,
                  }}
                />
              )}
              {previewKind === 'blur' && (
                <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider select-none">
                  <span
                    style={{
                      filter: `blur(${Math.max(0.5, Math.min(8, clampedValue * 0.35))}px)`,
                    }}
                    className={isDark ? 'text-slate-200' : 'text-slate-800'}
                  >
                    CZ65 0800 1920
                  </span>
                </div>
              )}
              {previewKind === 'font' && (
                <span
                  className={`font-semibold leading-none truncate ${
                    isDark ? 'text-slate-100' : 'text-slate-900'
                  }`}
                  style={{ fontSize: Math.max(10, Math.min(30, clampedValue)) }}
                >
                  Ukázka Aa
                </span>
              )}
            </div>
          )}

          <div className="space-y-1">
            <input
              type="range"
              min={min}
              max={max}
              step={step}
              aria-label={ariaLabel}
              value={clampedValue}
              onPointerDown={handleSliderPointerDown}
              onPointerUp={handleSliderPointerUp}
              onPointerCancel={handleSliderPointerUp}
              onBlur={handleSliderPointerUp}
              onKeyDown={(e) => {
                if (
                  e.key === 'ArrowLeft' ||
                  e.key === 'ArrowRight' ||
                  e.key === 'ArrowUp' ||
                  e.key === 'ArrowDown'
                ) {
                  handleSliderPointerDown();
                }
              }}
              onKeyUp={handleSliderPointerUp}
              onChange={handleSliderChange}
              className={`w-full cursor-pointer ${
                isDark ? 'accent-blue-500' : 'accent-blue-600'
              }`}
            />
            <div
              className={`flex items-center justify-between text-[10px] font-mono tabular-nums ${
                isDark ? 'text-slate-400' : 'text-slate-400'
              }`}
            >
              <span>
                {min}
                {unit}
              </span>
              <span>
                {max}
                {unit}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
