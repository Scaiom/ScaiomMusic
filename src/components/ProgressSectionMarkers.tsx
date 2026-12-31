import React, { useMemo, useState } from 'react';
import type { SongSectionMarker } from '../utils/songSections';

export interface MagneticSnapResult {
  ratio: number;
  timeMs: number;
  snappedMarker: SongSectionMarker | null;
}

/**
 * Light magnetic snap when dragging a scrubber close to a Chorus or Bridge marker.
 * Keeps fine scrubbing responsive while giving a gentle tactile detent onto section starts.
 */
export function snapRatioToSectionMarker(
  rawRatio: number,
  durationMs: number,
  markers: SongSectionMarker[],
  thresholdRatio = 0.013,
  thresholdMs = 2400
): MagneticSnapResult {
  const clampedRatio = Math.max(0, Math.min(1, rawRatio));
  const safeDur = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  const rawTimeMs = clampedRatio * safeDur;

  if (!markers.length) {
    return { ratio: clampedRatio, timeMs: rawTimeMs, snappedMarker: null };
  }

  const effectiveRatioThreshold =
    safeDur > 0
      ? Math.max(0.0085, Math.min(thresholdRatio, thresholdMs / safeDur))
      : thresholdRatio;

  let closest: SongSectionMarker | null = null;
  let minDiff = Infinity;
  for (const marker of markers) {
    const diff = Math.abs(marker.ratio - clampedRatio);
    if (diff <= effectiveRatioThreshold && diff < minDiff) {
      minDiff = diff;
      closest = marker;
    }
  }

  if (!closest) {
    return { ratio: clampedRatio, timeMs: rawTimeMs, snappedMarker: null };
  }

  return {
    ratio: closest.ratio,
    timeMs: safeDur > 0 ? closest.timeMs : closest.ratio * safeDur,
    snappedMarker: closest,
  };
}

interface SectionBand {
  marker: SongSectionMarker;
  startPct: number;
  widthPct: number;
}

function computeSectionBands(
  markers: SongSectionMarker[],
  durationMs?: number
): SectionBand[] {
  if (!markers.length) return [];
  const safeDur =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
      ? durationMs
      : 0;

  return markers.map((marker, idx) => {
    const nextMarker = markers[idx + 1];
    const defaultSpanMs = marker.kind === 'bridge' ? 16_000 : 25_000;
    const rawSpanRatio =
      safeDur > 0
        ? defaultSpanMs / safeDur
        : marker.kind === 'bridge'
          ? 0.068
          : 0.098;
    const clampedSpan =
      marker.kind === 'bridge'
        ? Math.max(0.042, Math.min(0.105, rawSpanRatio))
        : Math.max(0.058, Math.min(0.145, rawSpanRatio));

    const maxEnd = nextMarker
      ? Math.max(marker.ratio, nextMarker.ratio - 0.006)
      : 0.988;
    const endRatio = Math.min(maxEnd, marker.ratio + clampedSpan);
    const availableSpan = Math.max(0, maxEnd - marker.ratio);
    const widthRatio = nextMarker
      ? Math.min(availableSpan, Math.max(0.004, endRatio - marker.ratio))
      : Math.max(0.012, endRatio - marker.ratio);

    return {
      marker,
      startPct: marker.ratio * 100,
      widthPct: widthRatio * 100,
    };
  });
}

export interface ProgressSectionMarkersProps {
  markers: SongSectionMarker[];
  onSeekToMarker: (marker: SongSectionMarker) => void;
  onHoverMarker?: (marker: SongSectionMarker | null) => void;
  /** Compact variant for ultra-thin edge progress bar */
  compact?: boolean;
  /** Dark stage styling (always luminous on dark immersive backdrops) */
  stageTheme?: boolean;
  /** Optional track duration (ms) for accurate Chorus/Bridge luminous band span */
  durationMs?: number;
  /** Marker id currently magnetized during drag scrub */
  snappedMarkerId?: string | null;
  /** Marker id currently hovered */
  hoveredMarkerId?: string | null;
}

/**
 * Renders subtle semi-transparent Chorus (rose glow) and Bridge (indigo-sky glow)
 * highlight bands plus luminous clickable entry tick markers directly on the playback
 * progress bar. Supports magnetic-snap visual emphasis during active drag scrubbing.
 */
export const ProgressSectionMarkers: React.FC<ProgressSectionMarkersProps> = ({
  markers,
  onSeekToMarker,
  onHoverMarker,
  compact = false,
  stageTheme = false,
  durationMs,
  snappedMarkerId = null,
  hoveredMarkerId = null,
}) => {
  const [focusedMarkerId, setFocusedMarkerId] = useState<string | null>(null);
  const bands = useMemo(
    () => computeSectionBands(markers, durationMs),
    [markers, durationMs]
  );

  if (!markers.length) return null;

  return (
    <>
      {/* Semi-transparent Chorus / Bridge luminous highlight bands (quiet at rest, blooms on hover/snap/focus) */}
      {bands.map(({ marker, startPct, widthPct }) => {
        if (widthPct <= 0.05) return null;
        const isBridge = marker.kind === 'bridge';
        const isSnapped = snappedMarkerId === marker.id;
        const isHovered =
          hoveredMarkerId === marker.id || focusedMarkerId === marker.id;
        const isEmphasized = isSnapped || isHovered;

        const bandBackground = isBridge
          ? stageTheme
            ? isEmphasized
              ? 'linear-gradient(90deg, rgba(147, 197, 253, 0.56) 0%, rgba(147, 197, 253, 0.30) 68%, rgba(147, 197, 253, 0.04) 100%)'
              : 'linear-gradient(90deg, rgba(147, 197, 253, 0.30) 0%, rgba(147, 197, 253, 0.14) 68%, rgba(147, 197, 253, 0.02) 100%)'
            : isEmphasized
              ? 'linear-gradient(90deg, rgba(120, 152, 255, 0.44) 0%, rgba(120, 152, 255, 0.22) 72%, rgba(120, 152, 255, 0.02) 100%)'
              : 'linear-gradient(90deg, rgba(120, 152, 255, 0.24) 0%, rgba(120, 152, 255, 0.10) 72%, rgba(120, 152, 255, 0.01) 100%)'
          : stageTheme
            ? isEmphasized
              ? 'linear-gradient(90deg, rgba(253, 164, 175, 0.62) 0%, rgba(253, 164, 175, 0.34) 68%, rgba(253, 164, 175, 0.04) 100%)'
              : 'linear-gradient(90deg, rgba(253, 164, 175, 0.32) 0%, rgba(253, 164, 175, 0.15) 68%, rgba(253, 164, 175, 0.02) 100%)'
            : isEmphasized
              ? 'linear-gradient(90deg, rgba(242, 139, 168, 0.48) 0%, rgba(242, 139, 168, 0.24) 72%, rgba(242, 139, 168, 0.02) 100%)'
              : 'linear-gradient(90deg, rgba(242, 139, 168, 0.25) 0%, rgba(242, 139, 168, 0.11) 72%, rgba(242, 139, 168, 0.01) 100%)';

        const bandGlow = isBridge
          ? '0 0 10px rgba(147, 197, 253, 0.42)'
          : '0 0 10px rgba(253, 164, 175, 0.48)';

        return (
          <span
            key={`${marker.id}-band`}
            aria-hidden="true"
            style={{
              left: `${startPct.toFixed(3)}%`,
              width: `${widthPct.toFixed(3)}%`,
              background: bandBackground,
              boxShadow: isEmphasized ? bandGlow : 'none',
            }}
            className={`pointer-events-none absolute z-10 rounded-full transition-[opacity,transform,box-shadow] duration-[160ms] ease-lyric ${
              stageTheme ? 'mix-blend-screen' : ''
            } ${
              compact
                ? isEmphasized
                  ? 'bottom-0 h-[5px] origin-bottom scale-y-[1.15] opacity-100'
                  : 'bottom-0 h-[5px] origin-bottom scale-y-[0.72] opacity-[0.38] group-hover:scale-y-100 group-hover:opacity-95'
                : isSnapped
                  ? 'top-1/2 -translate-y-1/2 h-[5px] scale-y-[1.16] opacity-100'
                  : isHovered
                    ? 'top-1/2 -translate-y-1/2 h-[5px] scale-y-100 opacity-100'
                    : 'top-1/2 -translate-y-1/2 h-[5px] scale-y-[0.6] opacity-[0.38] group-focus-within:scale-y-100 group-active:scale-y-100 group-hover:scale-y-100 group-hover:opacity-95'
            }`}
          />
        );
      })}

      {/* Clickable Section Entry Tick Markers (whisper-subtle at rest, crisp on hover/snap/focus-visible) */}
      {markers.map((marker, idx) => {
        const isBridge = marker.kind === 'bridge';
        const isSnapped = snappedMarkerId === marker.id;
        const isFocused = focusedMarkerId === marker.id;
        const isHovered = hoveredMarkerId === marker.id || isFocused;

        const prevGap =
          idx > 0 ? Math.abs(marker.ratio - markers[idx - 1].ratio) : 1;
        const nextGap =
          idx < markers.length - 1
            ? Math.abs(markers[idx + 1].ratio - marker.ratio)
            : 1;
        const minNeighborGap = Math.min(prevGap, nextGap);
        const hitWidthCss =
          minNeighborGap < 0.04
            ? `clamp(5px, ${(minNeighborGap * 86).toFixed(2)}%, 14px)`
            : '14px';

        const dotColor = isBridge
          ? stageTheme
            ? '#93c5fd'
            : 'var(--accent-secondary)'
          : stageTheme
            ? '#fda4af'
            : 'var(--accent)';
        const glowColor = isBridge
          ? isSnapped
            ? 'rgba(147, 197, 253, 0.96)'
            : 'rgba(142, 168, 255, 0.65)'
          : isSnapped
            ? 'rgba(253, 164, 175, 0.96)'
            : 'rgba(242, 139, 168, 0.68)';

        const fullDesc = `${marker.label}${
          marker.previewText ? ` · ${marker.previewText}` : ''
        }`;

        return (
          <button
            key={marker.id}
            type="button"
            aria-label={`跳转到 ${fullDesc}`}
            title={onHoverMarker ? undefined : fullDesc}
            onPointerDown={(e) => {
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              onSeekToMarker(marker);
            }}
            onPointerEnter={() => onHoverMarker?.(marker)}
            onPointerLeave={() => onHoverMarker?.(null)}
            onFocus={(e) => {
              if (e.currentTarget.matches(':focus-visible')) {
                setFocusedMarkerId(marker.id);
                onHoverMarker?.(marker);
              }
            }}
            onBlur={() => {
              setFocusedMarkerId((cur) => (cur === marker.id ? null : cur));
              onHoverMarker?.(null);
            }}
            style={{
              left: `${(marker.ratio * 100).toFixed(3)}%`,
              width: hitWidthCss,
            }}
            className={`group/mk absolute z-20 -translate-x-1/2 flex items-center justify-center focus:outline-none focus-visible:z-30 ${
              compact
                ? 'bottom-0 h-4 items-end pb-[1px]'
                : 'top-1/2 -translate-y-1/2 h-5'
            }`}
          >
            <span
              aria-hidden="true"
              className={`rounded-full transition-[transform,opacity,box-shadow] duration-[160ms] ease-lyric group-focus-visible/mk:opacity-100 group-focus-visible/mk:scale-x-[1.9] group-focus-visible/mk:scale-y-[2.3] group-focus-visible/mk:ring-2 group-focus-visible/mk:ring-white/75 ${
                isSnapped
                  ? compact
                    ? 'h-[4px] w-[2px] opacity-100 scale-x-[2] scale-y-[2.3]'
                    : 'h-[4px] w-[2px] opacity-100 scale-x-[2.1] scale-y-[2.6]'
                  : isHovered
                    ? 'h-[4px] w-[2px] opacity-100 scale-x-[1.6] scale-y-[2.0]'
                    : compact
                      ? 'h-[3.5px] w-[2px] opacity-45 group-hover:opacity-85 group-hover:scale-y-[1.7] group-hover/mk:opacity-100 group-hover/mk:scale-x-[1.6] group-hover/mk:scale-y-[2.0]'
                      : 'h-[4px] w-[2px] opacity-45 group-hover:opacity-[0.88] group-hover:scale-x-[1.35] group-hover:scale-y-[1.85] group-hover/mk:opacity-100 group-hover/mk:scale-x-[1.75] group-hover/mk:scale-y-[2.15]'
              }`}
              style={{
                background: dotColor,
                boxShadow: isSnapped
                  ? `0 0 11px ${glowColor}, 0 0 4px rgba(255,255,255,0.85)`
                  : isHovered
                    ? `0 0 7px ${glowColor}`
                    : 'none',
              }}
            />
          </button>
        );
      })}
    </>
  );
};

export default ProgressSectionMarkers;
