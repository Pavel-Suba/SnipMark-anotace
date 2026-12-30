import React from 'react';
import { Mic, MicOff, Volume2, VolumeOff } from 'lucide-react';
import { VideoAudioMode } from '../types';
import { combineVideoAudioFlags, getVideoAudioFlags } from '../services/videoService';

interface VideoAudioToggleButtonsProps {
  audioMode: VideoAudioMode;
  onChange: (nextAudioMode: VideoAudioMode) => void;
  disabled?: boolean;
  theme?: 'dark' | 'light';
  size?: 'compact' | 'regular';
}

/**
 * Dvě nezávislé kompaktní ikony pro zapnutí/vypnutí mikrofonu a systémového zvuku.
 * Aktivní ikona svítí smaragdově zeleně, neaktivní je zašedlá a šikmo přeškrtnutá.
 * Při najetí myší okamžitě zobrazuje tmavý tooltip se stavem.
 */
export default function VideoAudioToggleButtons({
  audioMode,
  onChange,
  disabled = false,
  theme = 'dark',
  size = 'compact',
}: VideoAudioToggleButtonsProps) {
  const { mic, system } = getVideoAudioFlags(audioMode);

  const items = [
    {
      id: 'mic' as const,
      active: mic,
      tooltip: mic ? 'Mikrofon (zapnuto)' : 'Mikrofon (vypnuto)',
      ActiveIcon: Mic,
      InactiveIcon: MicOff,
      onToggle: () => onChange(combineVideoAudioFlags(!mic, system)),
    },
    {
      id: 'system' as const,
      active: system,
      tooltip: system ? 'Systémový zvuk (zapnuto)' : 'Systémový zvuk (vypnuto)',
      ActiveIcon: Volume2,
      InactiveIcon: VolumeOff,
      onToggle: () => onChange(combineVideoAudioFlags(mic, !system)),
    },
  ];

  const buttonPadding = size === 'compact' ? 'p-1.5 rounded-lg' : 'p-2.5 rounded-xl';
  const iconSize = size === 'compact' ? 'w-3.5 h-3.5' : 'w-4 h-4';

  return (
    <div className="inline-flex items-center gap-1.5 shrink-0">
      {items.map(({ id, active, tooltip, ActiveIcon, InactiveIcon, onToggle }) => {
        const Icon = active ? ActiveIcon : InactiveIcon;
        const toneClasses =
          theme === 'dark'
            ? active
              ? 'bg-emerald-500/20 border-emerald-400/70 text-emerald-300 shadow-[0_0_10px_rgba(16,185,129,0.45)] hover:bg-emerald-500/30 hover:text-emerald-200'
              : 'bg-slate-950/60 border-slate-800 text-slate-500 hover:text-slate-300 hover:border-slate-700'
            : active
            ? 'bg-emerald-50 border-emerald-500 text-emerald-600 shadow-[0_0_10px_rgba(16,185,129,0.35)] hover:bg-emerald-100'
            : 'bg-slate-100 border-slate-200 text-slate-400 hover:text-slate-600 hover:bg-slate-200/70';

        return (
          <div key={id} className="relative group inline-flex">
            <button
              type="button"
              disabled={disabled}
              aria-pressed={active}
              aria-label={tooltip}
              onClick={onToggle}
              className={`inline-flex items-center justify-center border transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${buttonPadding} ${toneClasses}`}
            >
              <Icon className={iconSize} />
            </button>
            <div
              role="tooltip"
              className="pointer-events-none absolute top-full left-1/2 -translate-x-1/2 mt-2 z-50 px-2 py-1 rounded-md bg-slate-950/95 border border-slate-700/90 text-[11px] font-medium text-slate-100 shadow-xl whitespace-nowrap opacity-0 translate-y-0.5 group-hover:opacity-100 group-hover:translate-y-0 group-focus-within:opacity-100 group-focus-within:translate-y-0 transition-all duration-75"
            >
              <span
                aria-hidden="true"
                className="absolute -top-1 left-1/2 -translate-x-1/2 w-2 h-2 rotate-45 bg-slate-950 border-l border-t border-slate-700/90"
              />
              <span className="relative">{tooltip}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
