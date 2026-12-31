import { ShieldCheck } from 'lucide-react';
import { usePlayerStore, type LyricContentMode } from '../store/playerStore';
import { SettingsSegmented } from './settings/SettingsPrimitives';

const MODE_OPTIONS: Array<{
  id: LyricContentMode;
  label: string;
}> = [
  { id: 'explicit', label: '原版 Explicit' },
  { id: 'clean', label: '纯净 Clean' },
];

/**
 * Compact settings-only toggle for Explicit / Clean lyric rendering.
 * Never rendered on playback pages, song lists, or player bars.
 */
export function LyricContentModeControl() {
  const lyricContentMode = usePlayerStore((s) => s.lyricContentMode);
  const setLyricContentMode = usePlayerStore((s) => s.setLyricContentMode);

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 py-1">
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <ShieldCheck
          className={`w-4 h-4 shrink-0 transition-colors duration-150 ${
            lyricContentMode === 'clean'
              ? 'text-[var(--tone-ok-fg)]'
              : 'text-[var(--text-tertiary)]'
          }`}
        />
        <div className="min-w-0">
          <p className="text-[14px] font-medium text-[var(--text-primary)]">
            歌词内容过滤
          </p>
          <p className="text-[11.5px] text-[var(--text-tertiary)] mt-0.5">
            纯净模式无损屏蔽粗口与高频缩写，完整保留逐字时间轴与罗马音
          </p>
        </div>
      </div>

      <SettingsSegmented
        options={MODE_OPTIONS}
        value={lyricContentMode}
        onChange={setLyricContentMode}
        layoutId="settings-lyric-content-mode-pill"
        ariaLabel="歌词内容模式"
        size="sm"
        className="ml-auto shrink-0"
      />
    </div>
  );
}

export default LyricContentModeControl;
