import { ShieldCheck } from 'lucide-react';
import { usePlayerStore, type LyricContentMode } from '../store/playerStore';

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
  const isClean = lyricContentMode === 'clean';

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 py-2">
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        <ShieldCheck className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
        <div className="min-w-0">
          <p className="text-[14px] font-medium text-[var(--text-primary)]">
            歌词内容过滤（Explicit / Clean）
          </p>
          <p className="text-xs text-[var(--text-tertiary)] mt-0.5 leading-relaxed">
            {isClean
              ? '已开启纯净模式：仅在渲染层对英文粗口保留首尾打星、中文粗口星号替换，不改动原始歌词缓存，切回原版即时恢复'
              : '默认原版模式：完整保留原版歌词与译文，一字不改；切换为纯净模式可自动脱敏中英文粗口'}
          </p>
        </div>
      </div>

      <div
        role="radiogroup"
        aria-label="歌词内容模式"
        className="inline-flex items-center p-1 rounded-full bg-[var(--glass-bg)] border border-[var(--glass-border)] shrink-0"
      >
        {MODE_OPTIONS.map((opt) => {
          const active = lyricContentMode === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setLyricContentMode(opt.id)}
              className={`btn-press px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                active
                  ? 'bg-[var(--accent)] text-white shadow-sm'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default LyricContentModeControl;
