import React from 'react';
import type { SongSectionMarker } from '../utils/songSections';

interface ProgressSectionMarkersProps {
  markers: SongSectionMarker[];
  onSeekToMarker: (marker: SongSectionMarker) => void;
  onHoverMarker?: (marker: SongSectionMarker | null) => void;
  /** Compact variant for ultra-thin edge progress bar */
  compact?: boolean;
  /** Dark stage styling (always luminous on dark immersive backdrops) */
  stageTheme?: boolean;
}

/**
 * Renders subtle luminous tick markers for Chorus (rose glow) and Bridge
 * (indigo-sky glow) entry points directly on the playback progress bar.
 * Clicking any marker jumps straight to that section without initiating drag.
 */
export const ProgressSectionMarkers: React.FC<ProgressSectionMarkersProps> = ({
  markers,
  onSeekToMarker,
  onHoverMarker,
  compact = false,
  stageTheme = false,
}) => {
  if (!markers.length) return null;

  return (
    <>
      {markers.map((marker) => {
        const isBridge = marker.kind === 'bridge';
        const dotColor = isBridge
          ? stageTheme
            ? '#93c5fd'
            : 'var(--accent-secondary)'
          : stageTheme
            ? '#fda4af'
            : 'var(--accent)';
        const glowColor = isBridge
          ? 'rgba(142, 168, 255, 0.72)'
          : 'rgba(242, 139, 168, 0.78)';

        return (
          <button
            key={marker.id}
            type="button"
            aria-label={`跳转到 ${marker.label}`}
            title={`${marker.label}${marker.previewText ? ` · ${marker.previewText}` : ''}`}
            onPointerDown={(e) => {
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              onSeekToMarker(marker);
            }}
            onPointerEnter={() => onHoverMarker?.(marker)}
            onPointerLeave={() => onHoverMarker?.(null)}
            style={{ left: `${(marker.ratio * 100).toFixed(3)}%` }}
            className={`group/mk absolute z-20 -translate-x-1/2 flex items-center justify-center focus:outline-none ${
              compact
                ? 'bottom-0 h-4 w-3.5 items-end pb-[1px]'
                : 'top-1/2 -translate-y-1/2 h-5 w-3.5'
            }`}
          >
            <span
              aria-hidden="true"
              className={`rounded-full transition-transform duration-150 ease-lyric group-hover/mk:scale-125 ${
                compact
                  ? 'h-[6px] w-[3px] group-hover:h-[8px]'
                  : 'h-[7px] w-[3px] group-hover:h-[9px] group-hover/mk:w-[4px]'
              }`}
              style={{
                background: dotColor,
                boxShadow: `0 0 8px ${glowColor}`,
              }}
            />
          </button>
        );
      })}
    </>
  );
};

export default ProgressSectionMarkers;
