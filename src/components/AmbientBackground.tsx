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
 * Global ambient background powered by the dual-layer WallpaperBackdropLayer
 * (custom user wallpaper + WXRIW/Lyricify-Backgrounds Apple Music iOS WebGL pipeline),
 * synchronized with root CSS accent tokens.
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
