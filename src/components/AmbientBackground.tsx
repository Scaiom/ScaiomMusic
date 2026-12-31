import React from 'react';
import { usePlayerStore } from '../store/playerStore';
import { WallpaperBackdropLayer } from './WallpaperBackdropLayer';

export interface AmbientBackgroundProps {
  /** Boosts motion & pinch mesh for full-screen immersive lyrics stage */
  enhanced?: boolean;
  /** Optional className override */
  className?: string;
}

/**
 * Global persistent ambient background host powered by the dual-layer WallpaperBackdropLayer
 * (custom user wallpaper + single-instance WXRIW/Lyricify Apple Music iOS WebGL pipeline).
 * Keeps main workspace in its native light/dark theme mode even while LyricsStage opens/drags,
 * preventing light-theme flashes when LyricsStage runs its own `surface="stage" forceDark` slot.
 */
export const AmbientBackground: React.FC<AmbientBackgroundProps> = ({
  enhanced = false,
  className = '',
}) => {
  const lyricsOpen = usePlayerStore((s) => s.lyricsOpen);

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none fixed inset-0 overflow-hidden select-none ${className}`}
      style={{ zIndex: 0 }}
    >
      <WallpaperBackdropLayer
        surface={enhanced ? 'stage' : 'main'}
        behindLyrics={enhanced}
        forceDark={enhanced}
        syncRootAccent
        paused={!enhanced && lyricsOpen}
      />
    </div>
  );
};

export default AmbientBackground;
