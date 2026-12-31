import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  ArrowRight,
  AudioWaveform,
  Check,
  Clapperboard,
  Command,
  Compass,
  Copy,
  CornerDownLeft,
  Crosshair,
  Disc3,
  Heart,
  Home,
  Keyboard,
  Languages,
  Layers,
  Library,
  ListMusic,
  ListOrdered,
  LogIn,
  Mic2,
  Moon,
  Music2,
  Palette,
  Pause,
  PictureInPicture2,
  Pin,
  PinOff,
  Play,
  Repeat,
  Repeat1,
  Search,
  Settings,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  Sun,
  Timer,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  getPillTransition,
  useAppReducedMotion,
} from '../constants/motion';
import { PLAYER_STYLE_OPTIONS } from '../constants/playerThemes';
import { JIZURA_STYLE_CATALOG } from '../engines/jizura';
import {
  isSongLiked,
  resolveEffectiveShowTrans,
  usePlayerStore,
} from '../store/playerStore';
import {
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type FoliaThemeId,
  type PlayMode,
  type PlayQuality,
  type PlayerStyle,
  type Song,
} from '../types/music';
import { FOLIA_THEME_CATALOG } from './theater/folia/foliaLyricsEngine';

export type CommandPaletteMode = 'commands' | 'shortcuts';

export interface CommandPaletteProps {
  open: boolean;
  mode: CommandPaletteMode;
  onClose: () => void;
  onModeChange: (mode: CommandPaletteMode) => void;
  onToggleStudio: () => void;
  onFocusSearch: () => void;
  onToggleMiniPlayer: () => void;
  onToggleAlwaysOnTop: () => void;
  miniMode: boolean;
  alwaysOnTop: boolean;
}

type CommandGroupId =
  | 'navigation'
  | 'current'
  | 'playback'
  | 'stage'
  | 'quality'
  | 'tracks';

interface CommandItem {
  id: string;
  group: CommandGroupId;
  title: string;
  subtitle?: string;
  keywords: string;
  shortcut?: string;
  active?: boolean;
  swatch?: string;
  coverUrl?: string;
  icon?: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  /** Higher base weight surfaces more common actions when query is empty */
  priority?: number;
  /** Hide when query is empty unless user is actively filtering */
  searchOnly?: boolean;
  run: () => void;
}

const GROUP_LABELS: Record<CommandGroupId, string> = {
  navigation: '快速跳转',
  current: '当前在播快捷',
  playback: '播控与窗口',
  stage: '歌词舞台与主题',
  quality: '音质偏好',
  tracks: '当前队列与曲库快搜',
};

const GROUP_ORDER: CommandGroupId[] = [
  'navigation',
  'current',
  'playback',
  'stage',
  'quality',
  'tracks',
];

const PLAY_MODE_LABELS: Record<PlayMode, string> = {
  loop: '列表循环',
  shuffle: '随机播放',
  single: '单曲循环',
  sequence: '顺序播放',
};

async function copyCommandText(text: string): Promise<boolean> {
  const trimmed = text.trim();
  if (!trimmed) return false;
  try {
    await navigator.clipboard.writeText(trimmed);
    return true;
  } catch {
    // Fallback textarea copy
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = trimmed;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return Boolean(ok);
  } catch {
    return false;
  }
}

interface ShortcutEntry {
  keys: string[];
  label: string;
}

interface ShortcutGroup {
  title: string;
  items: ShortcutEntry[];
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: '播放控制',
    items: [
      { keys: ['Space'], label: '播放 / 暂停' },
      { keys: ['←', '→'], label: '快退 / 快进 5 秒' },
      { keys: ['Ctrl', '← / →'], label: '上一首 / 下一首' },
      { keys: ['Ctrl', '↑ / ↓'], label: '音量增减 5%' },
      { keys: ['M'], label: '静音 / 取消静音' },
      { keys: ['L'], label: '红心收藏当前歌曲' },
    ],
  },
  {
    title: '视图与舞台',
    items: [
      { keys: ['F'], label: '展开 / 收起歌词舞台' },
      { keys: ['Ctrl', 'L'], label: '展开 / 收起歌词舞台' },
      { keys: ['Q'], label: '展开 / 收起播放队列' },
      { keys: ['Alt', '← / →'], label: '浏览历史后退 / 前进' },
      { keys: ['鼠标侧键'], label: '后退 / 前进 / 收起舞台' },
    ],
  },
  {
    title: '效率与面板',
    items: [
      { keys: ['Ctrl', 'K'], label: '打开统一命令面板' },
      { keys: ['Ctrl', 'Shift', 'K'], label: '打开流光工坊 Studio' },
      { keys: ['Ctrl', 'F'], label: '聚焦顶栏搜索框' },
      { keys: ['/'], label: '快速聚焦搜索框' },
      { keys: ['?'], label: '打开快捷键速查卡' },
      { keys: ['Esc'], label: '按层级逐一关闭浮层' },
    ],
  },
];

const FIELD_WEIGHT_TITLE = 1.6;
const FIELD_WEIGHT_KEYWORDS = 1.15;
const FIELD_WEIGHT_SUBTITLE = 0.75;

function isTokenBoundary(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prev = text[index - 1];
  if (/[\s·/(\-_:：，,、.|[\]【】「」"'“”‘’+]/.test(prev)) {
    return true;
  }
  const curr = text[index];
  const prevIsAsciiWord = /[a-z0-9]/i.test(prev);
  const currIsAsciiWord = /[a-z0-9]/i.test(curr);
  return prevIsAsciiWord !== currIsAsciiWord;
}

/**
 * 4-tier single-term scorer within a single normalized field:
 * 1) Exact full equality (+260)
 * 2) Field-start prefix (+210) or token-boundary prefix (+165)
 * 3) Contiguous substring (+125 - exactIdx * 0.8)
 * 4) Compact ordered subsequence (only when term.length >= 2 and span <= term.length * 4)
 */
function scoreTermInField(term: string, text: string): number {
  if (!text || !term) return 0;
  if (text === term) return 260;

  // Scan all contiguous occurrences to pick the strongest tier (prefix > word-boundary > substring)
  let searchFrom = 0;
  let firstSubstringIdx = -1;
  while (searchFrom <= text.length - term.length) {
    const idx = text.indexOf(term, searchFrom);
    if (idx === -1) break;
    if (idx === 0) {
      return 210;
    }
    if (isTokenBoundary(text, idx)) {
      const endIdx = idx + term.length;
      const fullTokenHit =
        endIdx >= text.length || isTokenBoundary(text, endIdx);
      return (
        165 +
        (fullTokenHit ? 12 : 0) -
        Math.min(22, idx * 0.28)
      );
    }
    if (firstSubstringIdx === -1) {
      firstSubstringIdx = idx;
    }
    searchFrom = idx + 1;
  }

  if (firstSubstringIdx !== -1) {
    return Math.max(68, 125 - firstSubstringIdx * 0.8);
  }

  // Tier 4: Compact cross-token subsequence (strictly bounded span prevents false positives)
  if (term.length < 2) return 0;
  const maxAllowedSpan = term.length * 4;
  let bestSubseqScore = 0;

  for (let start = 0; start <= text.length - term.length; start++) {
    if (text[start] !== term[0]) continue;
    let qi = 1;
    let consecutive = 1;
    let bestConsecutive = 1;
    let lastHit = start;

    for (
      let ti = start + 1;
      ti < text.length && qi < term.length && ti - start <= maxAllowedSpan;
      ti++
    ) {
      if (text[ti] === term[qi]) {
        lastHit = ti;
        qi += 1;
        consecutive += 1;
        if (consecutive > bestConsecutive) {
          bestConsecutive = consecutive;
        }
      } else {
        consecutive = 0;
      }
    }

    if (qi < term.length) continue;
    const span = lastHit - start;
    if (span > maxAllowedSpan) continue;

    const candidateScore = Math.max(
      16,
      Math.min(
        62,
        34 +
          Math.min(20, bestConsecutive * 6) -
          Math.min(18, Math.max(0, span - (term.length - 1)) * 1.4) -
          Math.min(8, start * 0.15)
      )
    );
    if (candidateScore > bestSubseqScore) {
      bestSubseqScore = candidateScore;
    }
  }

  return bestSubseqScore;
}

/**
 * Multi-field weighted fuzzy scorer (`title ×1.6`, `keywords ×1.15`, `subtitle ×0.75`)
 * with multi-term AND semantics across fields.
 */
function scoreCommandMatch(
  rawQuery: string,
  item: Pick<CommandItem, 'title' | 'keywords' | 'subtitle'>
): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 1;

  const titleText = item.title.trim().toLowerCase();
  const keywordsText = item.keywords.trim().toLowerCase();
  const subtitleText = (item.subtitle ?? '').trim().toLowerCase();

  const terms = q.split(/\s+/).filter(Boolean);
  let totalScore = 0;

  for (const term of terms) {
    const sTitle = scoreTermInField(term, titleText) * FIELD_WEIGHT_TITLE;
    const sKeywords =
      scoreTermInField(term, keywordsText) * FIELD_WEIGHT_KEYWORDS;
    const sSubtitle =
      scoreTermInField(term, subtitleText) * FIELD_WEIGHT_SUBTITLE;

    const primary = Math.max(sTitle, sKeywords, sSubtitle);
    if (primary <= 0) {
      return 0;
    }
    const secondary = (sTitle + sKeywords + sSubtitle - primary) * 0.12;
    totalScore += primary + secondary;
  }

  if (terms.length > 1) {
    if (titleText === q) totalScore += 65;
    else if (titleText.startsWith(q)) totalScore += 40;
    else if (titleText.includes(q)) totalScore += 22;
  }

  return totalScore;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  mode,
  onClose,
  onModeChange,
  onToggleStudio,
  onFocusSearch,
  onToggleMiniPlayer,
  onToggleAlwaysOnTop,
  miniMode,
  alwaysOnTop,
}) => {
  const prefersReducedMotion = useAppReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  const themeMode = usePlayerStore((s) => s.themeMode);
  const activePage = usePlayerStore((s) => s.activePage);
  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const currentSong = usePlayerStore((s) => s.currentSong);
  const queue = usePlayerStore((s) => s.queue);
  const playHistory = usePlayerStore((s) => s.playHistory);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const playMode = usePlayerStore((s) => s.playMode);
  const quality = usePlayerStore((s) => s.quality);
  const stageMode = usePlayerStore((s) => s.stageMode);
  const playerStyle = usePlayerStore((s) => s.playerStyle);
  const foliaTheme = usePlayerStore((s) => s.foliaTheme);
  const jizuraStyleId = usePlayerStore((s) => s.jizuraConfig.styleId);
  const lyricsOpen = usePlayerStore((s) => s.lyricsOpen);
  const effectiveShowTrans = usePlayerStore(resolveEffectiveShowTrans);
  const showRoma = usePlayerStore((s) => s.showRoma);
  const queueDrawerOpen = usePlayerStore((s) => s.queueDrawerOpen);
  const sleepTimerEndAt = usePlayerStore((s) => s.sleepTimerEndAt);
  const sleepTimerAfterCurrent = usePlayerStore((s) => s.sleepTimerAfterCurrent);
  const userProfile = usePlayerStore((s) => s.userProfile);
  const neteaseUserProfile = usePlayerStore((s) => s.neteaseUserProfile);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const canGoBack = usePlayerStore((s) => s.navIndex > 0);
  const canGoForward = usePlayerStore(
    (s) => s.navIndex < s.navHistory.length - 1
  );

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const pointerMovedRef = useRef(false);

  const isLight = themeMode === 'light';
  const isLiked = isSongLiked(currentSong, likedIds, neteaseLikedIds);
  const coverInsetShadow = isLight
    ? 'inset 0 0 0 1px var(--cover-hairline, rgba(15, 23, 42, 0.10)), inset 0 1px 0 var(--cover-top-bevel, rgba(255, 255, 255, 0.72))'
    : 'inset 0 0 0 1px var(--cover-hairline, rgba(255, 255, 255, 0.14)), inset 0 1px 0 var(--cover-top-bevel, rgba(255, 255, 255, 0.22))';

  // Reset search state and focus input cleanly whenever opened
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    if (mode === 'commands') {
      const raf = window.requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [open, mode]);

  const executeAndClose = useCallback(
    (action: () => void) => {
      onClose();
      action();
    },
    [onClose]
  );

  // Build full command registry (memoized per open state & relevant store fields)
  const allCommands = useMemo<CommandItem[]>(() => {
    if (!open) return [];
    const items: CommandItem[] = [];

    // 1. Navigation commands
    const navItems: Array<{
      id: 'home' | 'discover' | 'library' | 'search' | 'favorites' | 'settings';
      title: string;
      subtitle: string;
      keywords: string;
      icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
    }> = [
      {
        id: 'home',
        title: '前往首页',
        subtitle: '推荐歌单、私人 FM 与每日精选',
        keywords: 'home 首页 shouye sy 推荐 fm',
        icon: Home,
      },
      {
        id: 'discover',
        title: '前往发现',
        subtitle: '排行榜、歌单分类与新专上架',
        keywords: 'discover 发现 faxian fx 榜单 排行榜',
        icon: Compass,
      },
      {
        id: 'library',
        title: '前往我的曲库',
        subtitle: '自建与收藏歌单、专辑架',
        keywords: 'library 曲库 quku qk 歌单 专辑',
        icon: Library,
      },
      {
        id: 'favorites',
        title: '前往我喜欢',
        subtitle: '红心收藏曲目与批量播控',
        keywords: 'favorites 我喜欢 woxihuan xh 红心 收藏 like heart',
        icon: Heart,
      },
      {
        id: 'search',
        title: '前往搜索页',
        subtitle: '双平台聚合搜索歌曲、歌手与专辑',
        keywords: 'search 搜索 sousuo ss 查找',
        icon: Search,
      },
      {
        id: 'settings',
        title: '打开偏好设置',
        subtitle: '外观主题、动态壁纸、双平台与侧栏排序',
        keywords: 'settings 设置 偏好设置 shezhi sz 主题 壁纸',
        icon: Settings,
      },
    ];

    const ensureFullWindow = () => {
      if (miniMode) {
        onToggleMiniPlayer();
      }
    };

    navItems.forEach((nav, navIdx) => {
      items.push({
        id: `nav:${nav.id}`,
        group: 'navigation',
        title: nav.title,
        subtitle: nav.subtitle,
        keywords: nav.keywords,
        active: activePage === nav.id,
        icon: nav.icon,
        priority: 88 - navIdx,
        run: () => {
          ensureFullWindow();
          usePlayerStore.getState().setActivePage(nav.id);
        },
      });
    });

    if (canGoBack) {
      items.push({
        id: 'nav:back',
        group: 'navigation',
        title: '后退到上一页',
        subtitle: '返回浏览历史上一视图',
        keywords: 'back 后退 返回 houtui',
        shortcut: 'Alt+←',
        icon: ArrowLeft,
        searchOnly: true,
        run: () => usePlayerStore.getState().goBack(),
      });
    }
    if (canGoForward) {
      items.push({
        id: 'nav:forward',
        group: 'navigation',
        title: '前进到下一页',
        subtitle: '前往浏览历史下一视图',
        keywords: 'forward 前进 qianjin',
        shortcut: 'Alt+→',
        icon: ArrowRight,
        searchOnly: true,
        run: () => usePlayerStore.getState().goForward(),
      });
    }

    // Account Login quick launchers (QQ / WeChat & NetEase)
    items.push(
      {
        id: 'auth:login-qq',
        group: 'navigation',
        title: userProfile
          ? `管理 / 切换 QQ 音乐账号（${userProfile.nickname}）`
          : '登录 QQ 音乐 / 微信账号',
        subtitle: '打开安全扫码弹窗同步 QQ 音乐红心与收藏歌单',
        keywords:
          'login auth account qq wechat wx 登录 账号 扫码 qq登录 微信登录 切换账号 denglu',
        active: Boolean(userProfile),
        icon: LogIn,
        priority: 65,
        searchOnly: true,
        run: () => {
          ensureFullWindow();
          usePlayerStore.getState().openLoginModal('qq');
        },
      },
      {
        id: 'auth:login-netease',
        group: 'navigation',
        title: neteaseUserProfile
          ? `管理 / 切换网易云音乐账号（${neteaseUserProfile.nickname}）`
          : '登录网易云音乐账号（扫码 / Cookie）',
        subtitle: '支持网易云 App 扫码或粘贴 MUSIC_U Cookie 登录',
        keywords:
          'login auth account netease 163 cookie music_u 登录 账号 扫码 网易云 网易云登录 denglu',
        active: Boolean(neteaseUserProfile),
        icon: LogIn,
        priority: 64,
        searchOnly: true,
        run: () => {
          ensureFullWindow();
          usePlayerStore.getState().openLoginModal('netease');
        },
      }
    );

    // 1.5 Current Playing Song Contextual Quick Group
    if (currentSong) {
      const primaryArtist = currentSong.artists?.[0];
      const primaryArtistName =
        primaryArtist?.name?.trim() ||
        currentSong.artistText?.split(/[\/、,&]/)[0]?.trim() ||
        '';
      const songPlatform = resolvePlatform(currentSong.platform);
      const albumMid = currentSong.album?.mid?.trim();
      const albumId = currentSong.album?.id;
      const albumName = currentSong.album?.name?.trim();
      const canOpenCurrentAlbum = Boolean(
        albumMid || (albumId && albumId > 0) || albumName
      );

      items.push({
        id: 'context:locate-current',
        group: 'current',
        title: '在队列中定位当前播放歌曲',
        subtitle: `${currentSong.title}${currentSong.artistText ? ` · ${currentSong.artistText}` : ''}`,
        keywords: `locate current playing queue 定位 当前播放 正在播放 队列 找歌 dingwei ${currentSong.title} ${currentSong.artistText}`,
        icon: Crosshair,
        priority: 89,
        run: () => {
          ensureFullWindow();
          const s = usePlayerStore.getState();
          if (s.lyricsOpen) {
            s.setLyricsOpen(false);
          }
          if (s.queueDrawerOpen) {
            s.setQueueDrawerOpen(false);
            window.requestAnimationFrame(() => {
              usePlayerStore.getState().setQueueDrawerOpen(true);
              window.dispatchEvent(
                new CustomEvent('scaiom:locate-current-track')
              );
            });
          } else {
            s.setQueueDrawerOpen(true);
            window.dispatchEvent(
              new CustomEvent('scaiom:locate-current-track')
            );
          }
        },
      });

      if (primaryArtist || primaryArtistName) {
        items.push({
          id: 'context:open-artist',
          group: 'current',
          title: `前往当前歌曲歌手页 · ${primaryArtist?.name || primaryArtistName}`,
          subtitle: `浏览 ${primaryArtist?.name || primaryArtistName} 的热门单曲与专辑`,
          keywords: `artist singer current 歌手 艺人 当前歌手 前往歌手页 geshou ${primaryArtist?.name ?? ''} ${currentSong.artistText}`,
          icon: Mic2,
          priority: 85,
          run: () => {
            ensureFullWindow();
            const s = usePlayerStore.getState();
            if (s.lyricsOpen) s.setLyricsOpen(false);
            if (primaryArtist) {
              s.openArtist({
                id: primaryArtist.id,
                mid: primaryArtist.mid || undefined,
                name: primaryArtist.name,
                avatar: primaryArtist.avatar,
                platform: primaryArtist.platform ?? songPlatform,
              });
            } else {
              s.openArtist({
                name: primaryArtistName,
                platform: songPlatform,
              });
            }
          },
        });
      }

      if (canOpenCurrentAlbum) {
        items.push({
          id: 'context:open-album',
          group: 'current',
          title: `前往当前歌曲专辑页${albumName ? ` · ${albumName}` : ''}`,
          subtitle: `查看《${currentSong.title}》所属专辑完整曲目`,
          keywords: `album record current 专辑 唱片 当前专辑 前往专辑页 zhuanji ${albumName ?? ''} ${currentSong.title}`,
          icon: Disc3,
          priority: 84,
          run: () => {
            ensureFullWindow();
            const s = usePlayerStore.getState();
            if (s.lyricsOpen) s.setLyricsOpen(false);
            if (albumMid) s.openPlaylist(`album:${albumMid}`, songPlatform);
            else if (albumId && albumId > 0)
              s.openPlaylist(`album:${albumId}`, songPlatform);
            else if (albumName) s.navigateSearch(albumName);
          },
        });
      }

      items.push({
        id: 'context:copy-song',
        group: 'current',
        title: '复制当前歌名与歌手',
        subtitle: currentSong.artistText
          ? `${currentSong.title} - ${currentSong.artistText}`
          : currentSong.title,
        keywords: `copy current song title artist 复制 歌名 歌手 当前歌曲 分享 fuzhi ${currentSong.title} ${currentSong.artistText}`,
        icon: Copy,
        priority: 79,
        run: () => {
          const label = currentSong.artistText
            ? `${currentSong.title} - ${currentSong.artistText}`
            : currentSong.title;
          void copyCommandText(label).then((ok) => {
            if (ok) {
              window.dispatchEvent(
                new CustomEvent('scaiom:action-feedback', {
                  detail: { message: '已复制当前歌名与歌手' },
                })
              );
            }
          });
        },
      });
    }

    // 2. Playback, Studio & Window actions
    items.push(
      {
        id: 'action:studio',
        group: 'playback',
        title: '打开流光工坊 · Scaiom Studio',
        subtitle: '10 段均衡器、环境白噪音、定时关闭与听歌档案',
        keywords: 'studio 流光工坊 eq 均衡器 白噪音 定时 睡眠 档案 lg',
        shortcut: 'Ctrl+Shift+K',
        icon: Sparkles,
        priority: 95,
        run: () => onToggleStudio(),
      },
      {
        id: 'action:toggle-play',
        group: 'playback',
        title: isPlaying ? '暂停播放' : '继续播放',
        subtitle: currentSong
          ? `${currentSong.title} · ${currentSong.artistText}`
          : '控制当前音频播放状态',
        keywords: 'play pause 播放 暂停 bofang zanting',
        shortcut: 'Space',
        icon: isPlaying ? Pause : Play,
        priority: 90,
        run: () => usePlayerStore.getState().togglePlay(),
      },
      {
        id: 'action:next-track',
        group: 'playback',
        title: '播放下一首',
        subtitle: '切至播放队列下一曲目',
        keywords: 'next 下一首 xiayishou 切歌',
        shortcut: 'Ctrl+→',
        icon: SkipForward,
        priority: 72,
        run: () => {
          usePlayerStore.getState().nextTrack(true);
          window.dispatchEvent(
            new CustomEvent('scaiom:track-impulse', { detail: 'next' })
          );
        },
      },
      {
        id: 'action:prev-track',
        group: 'playback',
        title: '播放上一首',
        subtitle: '返回上一曲目',
        keywords: 'prev previous 上一首 shangyishou 切歌',
        shortcut: 'Ctrl+←',
        icon: SkipBack,
        priority: 70,
        run: () => {
          usePlayerStore.getState().prevTrack();
          window.dispatchEvent(
            new CustomEvent('scaiom:track-impulse', { detail: 'prev' })
          );
        },
      },
      {
        id: 'action:lyrics',
        group: 'playback',
        title: lyricsOpen ? '收起全屏歌词舞台' : '展开全屏歌词舞台',
        subtitle: '进入或退出沉浸式歌词视觉舞台',
        keywords: 'lyrics stage 歌词 舞台 全屏 geci wutai',
        shortcut: 'F',
        icon: Music2,
        priority: 88,
        run: () => {
          if (miniMode) ensureFullWindow();
          usePlayerStore.getState().toggleLyricsOpen();
        },
      },
      {
        id: 'action:queue',
        group: 'playback',
        title: queueDrawerOpen ? '收起播放队列' : `打开播放队列 (${queue.length})`,
        subtitle: '查看并管理当前正在播放列表',
        keywords: 'queue 队列 播放列表 duilie',
        shortcut: 'Q',
        icon: ListMusic,
        priority: 75,
        run: () => {
          if (miniMode) ensureFullWindow();
          const s = usePlayerStore.getState();
          s.setQueueDrawerOpen(!s.queueDrawerOpen);
        },
      },
      {
        id: 'action:mini',
        group: 'playback',
        title: miniMode ? '还原完整主窗口' : '切换紧凑迷你播放器',
        subtitle: miniMode
          ? '退出 360×88 悬浮玻璃播控条并恢复完整界面'
          : '切换为 360×88 悬浮玻璃播控条并置顶',
        keywords: 'mini compact 迷你 悬浮 紧凑 窗口 小窗 mn',
        icon: PictureInPicture2,
        priority: 86,
        run: () => onToggleMiniPlayer(),
      },
      {
        id: 'action:pin',
        group: 'playback',
        title: alwaysOnTop ? '取消窗口置顶' : '开启窗口置顶 (Pin)',
        subtitle: alwaysOnTop
          ? '当前窗口已保持置顶显示'
          : '让 ScaiomMusic 悬浮在其它窗口之上',
        keywords: 'pin top alwaysontop 置顶 固定 悬浮 zd',
        active: alwaysOnTop,
        icon: alwaysOnTop ? PinOff : Pin,
        priority: 82,
        run: () => onToggleAlwaysOnTop(),
      },
      {
        id: 'action:theme',
        group: 'playback',
        title:
          themeMode === 'dark' ? '切换浅色琉璃主题' : '切换深色流光主题',
        subtitle: `当前外观：${themeMode === 'dark' ? '深色模式' : '浅色模式'}`,
        keywords: 'theme dark light 主题 深色 浅色 暗黑 明亮 日间 夜间',
        icon: themeMode === 'dark' ? Sun : Moon,
        priority: 78,
        run: () => usePlayerStore.getState().toggleThemeMode(),
      },
      {
        id: 'action:platform',
        group: 'playback',
        title:
          activePlatform === 'netease'
            ? '切换音源至 QQ 音乐'
            : '切换音源至网易云音乐',
        subtitle: `当前优先平台：${activePlatform === 'netease' ? '网易云音乐' : 'QQ 音乐'}`,
        keywords: 'platform qq netease 平台 音源 网易云 qq音乐 切换',
        icon: Disc3,
        priority: 66,
        run: () => usePlayerStore.getState().toggleActivePlatform(),
      },
      {
        id: 'action:focus-search',
        group: 'playback',
        title: '聚焦顶栏全局搜索',
        subtitle: '快速输入关键词查找歌曲、歌手或专辑',
        keywords: 'focus search 聚焦 搜索框 chazhao',
        shortcut: 'Ctrl+F',
        icon: Search,
        searchOnly: true,
        run: () => onFocusSearch(),
      },
      {
        id: 'action:mute',
        group: 'playback',
        title: isMuted ? '取消静音' : '静音',
        subtitle: isMuted ? '恢复音频输出音量' : '立即静音当前播放',
        keywords: 'mute volume 静音 音量 jingyin',
        shortcut: 'M',
        icon: isMuted ? Volume2 : VolumeX,
        searchOnly: true,
        run: () => {
          usePlayerStore.getState().toggleMute();
          window.dispatchEvent(new CustomEvent('scaiom:volume-hud'));
        },
      }
    );

    if (currentSong) {
      items.push({
        id: 'action:like',
        group: 'playback',
        title: isLiked
          ? `取消喜欢「${currentSong.title}」`
          : `红心喜欢「${currentSong.title}」`,
        subtitle: currentSong.artistText,
        keywords: `like heart 红心 喜欢 收藏 ${currentSong.title} ${currentSong.artistText}`,
        shortcut: 'L',
        icon: Heart,
        active: isLiked,
        searchOnly: true,
        run: () => {
          const s = usePlayerStore.getState();
          if (!s.currentSong) return;
          const wasLiked = isSongLiked(
            s.currentSong,
            s.likedIds,
            s.neteaseLikedIds
          );
          void s.toggleLike(s.currentSong);
          if (!wasLiked) {
            window.dispatchEvent(new CustomEvent('scaiom:heart-burst'));
          }
        },
      });
    }

    // Play Mode direct switchers (cycle + shuffle / single / loop / sequence)
    const PlayModeCycleIcon =
      playMode === 'shuffle'
        ? Shuffle
        : playMode === 'single'
          ? Repeat1
          : Repeat;

    items.push(
      {
        id: 'playmode:cycle',
        group: 'playback',
        title: `轮换播放模式（当前：${PLAY_MODE_LABELS[playMode]}）`,
        subtitle: '按 列表循环 → 随机播放 → 单曲循环 → 顺序播放 依次切换',
        keywords: 'playmode mode cycle 播放模式 循环 模式 切换 bofangmoshi',
        icon: PlayModeCycleIcon,
        priority: 73,
        searchOnly: true,
        run: () => usePlayerStore.getState().cyclePlayMode(),
      },
      {
        id: 'playmode:shuffle',
        group: 'playback',
        title: '播放模式 · 随机播放',
        subtitle: '打乱队列曲目顺序随机漫游播放',
        keywords: 'playmode shuffle random 随机 随机播放 乱序 播放模式 suiji',
        active: playMode === 'shuffle',
        icon: Shuffle,
        priority: 72,
        searchOnly: true,
        run: () => usePlayerStore.getState().setPlayMode('shuffle'),
      },
      {
        id: 'playmode:single',
        group: 'playback',
        title: '播放模式 · 单曲循环',
        subtitle: '持续循环重播当前单曲',
        keywords:
          'playmode single repeat1 one 单曲 单曲循环 重复单曲 播放模式 danqu',
        active: playMode === 'single',
        icon: Repeat1,
        priority: 72,
        searchOnly: true,
        run: () => usePlayerStore.getState().setPlayMode('single'),
      },
      {
        id: 'playmode:loop',
        group: 'playback',
        title: '播放模式 · 列表循环',
        subtitle: '播放队列结束后自动从头循环',
        keywords:
          'playmode loop repeat all 列表 列表循环 全部循环 播放模式 liebiao',
        active: playMode === 'loop',
        icon: Repeat,
        priority: 71,
        searchOnly: true,
        run: () => usePlayerStore.getState().setPlayMode('loop'),
      },
      {
        id: 'playmode:sequence',
        group: 'playback',
        title: '播放模式 · 顺序播放',
        subtitle: '按队列顺序播完最后一首后自动停播',
        keywords:
          'playmode sequence order 顺序 顺序播放 播完暂停 播放模式 shunxu',
        active: playMode === 'sequence',
        icon: ListOrdered,
        priority: 70,
        searchOnly: true,
        run: () => usePlayerStore.getState().setPlayMode('sequence'),
      }
    );

    // Sleep Timer quick presets (15 / 30 / 60 min, after current track, cancel)
    const remainingSleepMin =
      sleepTimerEndAt && sleepTimerEndAt > Date.now()
        ? Math.max(1, Math.ceil((sleepTimerEndAt - Date.now()) / 60000))
        : null;
    const hasActiveSleepTimer = Boolean(
      sleepTimerAfterCurrent || remainingSleepMin !== null
    );

    items.push(
      {
        id: 'sleep:15',
        group: 'playback',
        title: '睡眠定时 · 15 分钟后停播',
        subtitle: '开启 15 分钟倒计时，到点自动柔和暂停播放',
        keywords:
          'sleep timer 15 睡眠 定时 定时关闭 睡眠定时 15分钟 倒计时 shuimian dingshi',
        icon: Timer,
        priority: 69,
        searchOnly: true,
        run: () => usePlayerStore.getState().setSleepTimerMinutes(15),
      },
      {
        id: 'sleep:30',
        group: 'playback',
        title: '睡眠定时 · 30 分钟后停播',
        subtitle: '开启 30 分钟倒计时，到点自动柔和暂停播放',
        keywords:
          'sleep timer 30 睡眠 定时 定时关闭 睡眠定时 30分钟 半小时 倒计时 shuimian dingshi',
        icon: Timer,
        priority: 69,
        searchOnly: true,
        run: () => usePlayerStore.getState().setSleepTimerMinutes(30),
      },
      {
        id: 'sleep:60',
        group: 'playback',
        title: '睡眠定时 · 60 分钟后停播',
        subtitle: '开启 60 分钟倒计时，到点自动柔和暂停播放',
        keywords:
          'sleep timer 60 睡眠 定时 定时关闭 睡眠定时 60分钟 1小时 一小时 倒计时 shuimian dingshi',
        icon: Timer,
        priority: 68,
        searchOnly: true,
        run: () => usePlayerStore.getState().setSleepTimerMinutes(60),
      },
      {
        id: 'sleep:after-current',
        group: 'playback',
        title: sleepTimerAfterCurrent
          ? '取消「播完当前曲目后停播」'
          : '睡眠定时 · 播完当前曲目后停播',
        subtitle: '自然听完当前正在播放的歌曲后自动暂停',
        keywords:
          'sleep timer after current track 睡眠 定时 播完当前 本首播完 自动暂停 shuimian dingshi',
        active: sleepTimerAfterCurrent,
        icon: Timer,
        priority: 70,
        searchOnly: !sleepTimerAfterCurrent,
        run: () => {
          const s = usePlayerStore.getState();
          s.setSleepTimerAfterCurrent(!s.sleepTimerAfterCurrent);
        },
      },
      {
        id: 'sleep:cancel',
        group: 'playback',
        title: '取消睡眠定时',
        subtitle: sleepTimerAfterCurrent
          ? '当前已开启：播完当前曲目后自动停播'
          : remainingSleepMin !== null
            ? `当前剩余约 ${remainingSleepMin} 分钟后自动停播`
            : '当前未开启睡眠定时',
        keywords:
          'sleep timer cancel clear off 取消定时 关闭定时 停止睡眠定时 quxiaodingshi',
        active: hasActiveSleepTimer,
        icon: Timer,
        priority: hasActiveSleepTimer ? 91 : 60,
        searchOnly: !hasActiveSleepTimer,
        run: () => usePlayerStore.getState().clearSleepTimer(),
      }
    );

    // 3. Stage Modes & Specific Themes (Classic / Folia / JIZURA)
    const openStageWith = (apply: (s: ReturnType<typeof usePlayerStore.getState>) => void) => {
      ensureFullWindow();
      const s = usePlayerStore.getState();
      apply(s);
      s.setLyricsOpen(true);
    };

    items.push(
      {
        id: 'stage:classic',
        group: 'stage',
        title: '切换经典歌词舞台',
        subtitle: '双栏杂志 / Apple AMLL / Lyricify 全屏',
        keywords: 'stage classic 经典 舞台 歌词舞台 editorial apple lyricify',
        active: stageMode === 'classic',
        icon: Layers,
        priority: 76,
        run: () => openStageWith((s) => s.setStageMode('classic')),
      },
      {
        id: 'stage:folia',
        group: 'stage',
        title: '切换 Folia 剧场舞台',
        subtitle: '星轨几何、浮名、流光等 6 套排版剧场',
        keywords: 'stage folia 剧场 舞台 folia舞台',
        active: stageMode === 'folia',
        icon: Palette,
        priority: 75,
        run: () => openStageWith((s) => s.setStageMode('folia')),
      },
      {
        id: 'stage:jizura',
        group: 'stage',
        title: '切换 JIZURA 视觉舞台',
        subtitle: '27 套动态平面海报 PV 引擎',
        keywords: 'stage jizura 视觉 海报 pv 舞台',
        active: stageMode === 'jizura',
        icon: Clapperboard,
        priority: 74,
        run: () => openStageWith((s) => s.setStageMode('jizura')),
      },
      {
        id: 'lyrics:toggle-trans',
        group: 'stage',
        title: effectiveShowTrans ? '隐藏歌词双语译文' : '开启歌词双语译文',
        subtitle: `当前状态：${effectiveShowTrans ? '已显示中文翻译副行' : '已隐藏译文副行'}`,
        keywords:
          'lyrics translation trans bilingual 译文 翻译 双语 中文字幕 歌词译文 yiwen fanyi',
        active: effectiveShowTrans,
        icon: Languages,
        priority: 73,
        run: () => usePlayerStore.getState().toggleShowTrans(),
      },
      {
        id: 'lyrics:toggle-roma',
        group: 'stage',
        title: showRoma ? '隐藏歌词罗马音注音' : '开启歌词罗马音注音',
        subtitle: `当前状态：${showRoma ? '已显示罗马音注音行' : '已隐藏罗马音注音行'}`,
        keywords:
          'lyrics romaji roma phonetic 罗马音 注音 假名 拼音 歌词罗马音 luomayin',
        active: showRoma,
        icon: Languages,
        priority: 71,
        searchOnly: true,
        run: () => usePlayerStore.getState().toggleShowRoma(),
      }
    );

    // Classic sub-styles
    for (const opt of PLAYER_STYLE_OPTIONS) {
      items.push({
        id: `stage:classic:${opt.id}`,
        group: 'stage',
        title: `经典风格 · ${opt.name}`,
        subtitle: opt.subtitle,
        keywords: `classic 经典 风格 ${opt.id} ${opt.name} ${opt.shortName} ${opt.subtitle}`,
        active: stageMode === 'classic' && playerStyle === opt.id,
        icon: Layers,
        searchOnly: true,
        run: () =>
          openStageWith((s) => {
            s.setStageMode('classic');
            s.setPlayerStyle(opt.id as PlayerStyle);
          }),
      });
    }

    // All 6 Folia themes
    for (const theme of FOLIA_THEME_CATALOG) {
      items.push({
        id: `stage:folia:${theme.id}`,
        group: 'stage',
        title: `Folia 主题 · ${theme.name}`,
        subtitle: `${theme.hint} · ${theme.desc}`,
        keywords: `folia 剧场 主题 ${theme.id} ${theme.name} ${theme.shortName} ${theme.hint}`,
        active: stageMode === 'folia' && foliaTheme === theme.id,
        swatch: theme.swatch,
        priority: 52,
        run: () =>
          openStageWith((s) => {
            s.setStageMode('folia');
            s.setFoliaTheme(theme.id as FoliaThemeId);
          }),
      });
    }

    // JIZURA auto + all 27 catalog styles (top ones visible by default, all searchable!)
    items.push({
      id: 'stage:jizura:auto',
      group: 'stage',
      title: 'JIZURA 主题 · 智能按曲匹配 (Auto)',
      subtitle: '随每首歌声学与特征自动分配视觉海报风格',
      keywords: 'jizura auto 自动 匹配 主题 舞台',
      active: stageMode === 'jizura' && jizuraStyleId === 'auto',
      swatch: 'linear-gradient(135deg, #0b0d14 0%, #f28ba8 50%, #8ea8ff 100%)',
      searchOnly: true,
      run: () =>
        openStageWith((s) => {
          s.setStageMode('jizura');
          s.setJizuraStyleId('auto');
        }),
    });

    for (let idx = 0; idx < JIZURA_STYLE_CATALOG.length; idx++) {
      const style = JIZURA_STYLE_CATALOG[idx];
      items.push({
        id: `stage:jizura:${style.id}`,
        group: 'stage',
        title: `JIZURA · ${style.name}`,
        subtitle: style.desc,
        keywords: `jizura 视觉 海报 主题 ${style.id} ${style.name} ${style.desc} ${style.category}`,
        active: stageMode === 'jizura' && jizuraStyleId === style.id,
        swatch: `linear-gradient(135deg, ${style.bg} 0%, ${style.fg} 52%, ${style.accent} 100%)`,
        searchOnly: idx >= 3,
        priority: 44 - idx,
        run: () =>
          openStageWith((s) => {
            s.setStageMode('jizura');
            s.setJizuraStyleId(style.id);
          }),
      });
    }

    // 4. Quality commands
    const qualityItems: Array<{
      value: PlayQuality;
      title: string;
      subtitle: string;
      keywords: string;
    }> = [
      {
        value: 'sq',
        title: '切换音质 · 无损品质 SQ',
        subtitle: '16-bit / 44.1kHz FLAC 无损流',
        keywords: 'quality sq flac 无损 音质 yinzhi',
      },
      {
        value: 'hq',
        title: '切换音质 · 极高音质 HQ',
        subtitle: '320kbps 高码率 MP3',
        keywords: 'quality hq 320 极高 音质 yinzhi',
      },
      {
        value: 'std',
        title: '切换音质 · 标准音质 STD',
        subtitle: '128kbps 流畅省流量模式',
        keywords: 'quality std 128 标准 流畅 音质 yinzhi',
      },
    ];

    qualityItems.forEach((qItem, qIdx) => {
      items.push({
        id: `quality:${qItem.value}`,
        group: 'quality',
        title: qItem.title,
        subtitle: qItem.subtitle,
        keywords: qItem.keywords,
        active: quality === qItem.value,
        icon: Volume2,
        priority: 62 - qIdx,
        run: () => usePlayerStore.getState().setQuality(qItem.value),
      });
    });

    // 5. Current queue & recently played local track search
    const seenTrackKeys = new Set<string>();
    const combinedTracks: Array<{ song: Song; sourceLabel: string }> = [];
    for (const song of queue) {
      const k = getSongUniqueKey(song);
      if (seenTrackKeys.has(k)) continue;
      seenTrackKeys.add(k);
      combinedTracks.push({ song, sourceLabel: '当前队列' });
    }
    for (let i = playHistory.length - 1; i >= 0; i--) {
      const song = playHistory[i];
      const k = getSongUniqueKey(song);
      if (seenTrackKeys.has(k)) continue;
      seenTrackKeys.add(k);
      combinedTracks.push({ song, sourceLabel: '最近播放' });
    }

    combinedTracks.forEach(({ song, sourceLabel }, idx) => {
      const playingThis = isSameTrack(currentSong, song);
      items.push({
        id: `track:${getSongUniqueKey(song)}`,
        group: 'tracks',
        title: song.title,
        subtitle: `${song.artistText}${song.album?.name ? ` · ${song.album.name}` : ''} · ${sourceLabel}`,
        keywords: `${song.title} ${song.artistText} ${song.album?.name ?? ''} ${sourceLabel}`,
        active: playingThis,
        coverUrl: song.coverUrl,
        searchOnly: idx >= 6,
        priority: playingThis ? 68 : 40 - idx,
        run: () => {
          const s = usePlayerStore.getState();
          s.playOrResume(song, s.queue.length > 0 ? s.queue : [song]);
        },
      });
    });

    return items;
  }, [
    open,
    activePage,
    canGoBack,
    canGoForward,
    isPlaying,
    currentSong,
    lyricsOpen,
    queueDrawerOpen,
    queue,
    playHistory,
    miniMode,
    alwaysOnTop,
    themeMode,
    activePlatform,
    isMuted,
    isLiked,
    playMode,
    effectiveShowTrans,
    showRoma,
    sleepTimerEndAt,
    sleepTimerAfterCurrent,
    userProfile,
    neteaseUserProfile,
    stageMode,
    playerStyle,
    foliaTheme,
    jizuraStyleId,
    quality,
    onToggleStudio,
    onFocusSearch,
    onToggleMiniPlayer,
    onToggleAlwaysOnTop,
  ]);

  // Filter & rank commands based on 4-tier weighted fuzzy query + dynamic group ordering
  const { groupedResults, flatResults } = useMemo(() => {
    const trimmed = query.trim();
    const matched: Array<{ item: CommandItem; score: number }> = [];

    for (const item of allCommands) {
      if (!trimmed && item.searchOnly) continue;
      const matchScore = scoreCommandMatch(trimmed, item);
      if (matchScore <= 0) continue;
      matched.push({
        item,
        score: matchScore + (item.priority ?? 0) * (trimmed ? 0.1 : 1),
      });
    }

    matched.sort((a, b) => b.score - a.score);

    const buckets = new Map<CommandGroupId, CommandItem[]>();
    const maxGroupScore = new Map<CommandGroupId, number>();
    for (const g of GROUP_ORDER) {
      buckets.set(g, []);
      maxGroupScore.set(g, -Infinity);
    }

    for (const entry of matched) {
      const g = entry.item.group;
      const list = buckets.get(g)!;
      const prevMax = maxGroupScore.get(g) ?? -Infinity;
      if (entry.score > prevMax) {
        maxGroupScore.set(g, entry.score);
      }
      const limit = trimmed
        ? g === 'tracks'
          ? 12
          : 10
        : g === 'navigation'
          ? 7
          : g === 'current'
            ? 4
            : 6;
      if (list.length < limit) {
        list.push(entry.item);
      }
    }

    // Dynamic group order when searching so the highest-scoring item is always flatResults[0]
    const activeGroups = GROUP_ORDER.filter(
      (g) => (buckets.get(g)?.length ?? 0) > 0
    );
    if (trimmed) {
      activeGroups.sort((a, b) => {
        const diff =
          (maxGroupScore.get(b) ?? -Infinity) -
          (maxGroupScore.get(a) ?? -Infinity);
        if (diff !== 0) return diff;
        return GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b);
      });
    }

    // Append fallback global catalog search action at the end of 'tracks' without inflating group rank
    if (trimmed) {
      const fallbackSearchItem: CommandItem = {
        id: `global-search:${trimmed}`,
        group: 'tracks',
        title: `在曲库中全局搜索 “${trimmed}”`,
        subtitle: '跳转搜索页获取 QQ / 网易云全量歌曲、歌手与专辑',
        keywords: trimmed,
        icon: Search,
        run: () => {
          if (miniMode) onToggleMiniPlayer();
          usePlayerStore.getState().navigateSearch(trimmed);
        },
      };
      const trackBucket = buckets.get('tracks')!;
      const hadRealTrackHits = trackBucket.length > 0;
      trackBucket.push(fallbackSearchItem);
      if (!hadRealTrackHits) {
        activeGroups.push('tracks');
      }
    }

    const grouped: Array<{
      group: CommandGroupId;
      label: string;
      items: CommandItem[];
    }> = [];
    const flat: CommandItem[] = [];
    for (const g of activeGroups) {
      const list = buckets.get(g)!;
      if (list.length > 0) {
        grouped.push({ group: g, label: GROUP_LABELS[g], items: list });
        for (const item of list) flat.push(item);
      }
    }

    return { groupedResults: grouped, flatResults: flat };
  }, [allCommands, query, miniMode, onToggleMiniPlayer]);

  // Prune stale trailing DOM references whenever filtered result length shrinks
  itemRefs.current.length = flatResults.length;

  // Clamp activeIndex whenever filtered list changes
  useEffect(() => {
    setActiveIndex(0);
  }, [query, mode]);

  // Keep highlighted row smoothly visible during rapid keyboard navigation (respects scroll-padding & sticky headers)
  useEffect(() => {
    if (!open || mode !== 'commands') return;
    const el = itemRefs.current[activeIndex];
    el?.scrollIntoView({
      block: 'nearest',
      behavior: 'instant' as ScrollBehavior,
    });
  }, [activeIndex, open, mode, flatResults.length]);

  // Capture-phase keyboard handler: 2-stage Escape (clear query -> close), Tab mode switch, Arrow/Enter & focus recovery
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      // Let context menu win if opened on top of CommandPalette
      if (document.querySelector('[data-custom-context-menu="true"]')) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (mode === 'commands' && query.length > 0) {
          setQuery('');
          setActiveIndex(0);
          window.requestAnimationFrame(() => {
            inputRef.current?.focus({ preventScroll: true });
          });
          return;
        }
        onClose();
        return;
      }

      if (mode === 'shortcuts' && e.key === '?') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
        return;
      }

      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        onModeChange(mode === 'commands' ? 'shortcuts' : 'commands');
        return;
      }

      if (mode !== 'commands') return;

      // Auto-restore input focus if user types printable chars or Backspace after clicking tabs/headers
      if (document.activeElement !== inputRef.current) {
        if (
          e.key === 'Backspace' &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey
        ) {
          e.preventDefault();
          e.stopPropagation();
          inputRef.current?.focus({ preventScroll: true });
          setQuery((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev));
          return;
        }
        if (
          e.key.length === 1 &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          e.key !== ' '
        ) {
          inputRef.current?.focus({ preventScroll: true });
        }
      }

      if (flatResults.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        pointerMovedRef.current = false;
        setActiveIndex((prev) => (prev + 1) % flatResults.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        pointerMovedRef.current = false;
        setActiveIndex(
          (prev) => (prev - 1 + flatResults.length) % flatResults.length
        );
      } else if (
        e.key === 'Home' &&
        (document.activeElement !== inputRef.current || query.length === 0)
      ) {
        e.preventDefault();
        e.stopPropagation();
        pointerMovedRef.current = false;
        setActiveIndex(0);
      } else if (
        e.key === 'End' &&
        (document.activeElement !== inputRef.current || query.length === 0)
      ) {
        e.preventDefault();
        e.stopPropagation();
        pointerMovedRef.current = false;
        setActiveIndex(flatResults.length - 1);
      } else if (e.key === 'Enter') {
        const target = flatResults[activeIndex];
        if (target) {
          e.preventDefault();
          e.stopPropagation();
          executeAndClose(target.run);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    open,
    mode,
    query,
    flatResults,
    activeIndex,
    onClose,
    onModeChange,
    executeAndClose,
  ]);

  if (typeof document === 'undefined') return null;

  let runningFlatIndex = 0;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="command-palette-backdrop"
          role="presentation"
          data-command-palette="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.05 } }}
          transition={{ duration: 0.05 }}
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) {
              onClose();
            }
          }}
          className="fixed inset-0 z-[110] flex items-start justify-center px-4 pt-[clamp(20px,8.5vh,92px)] pb-5 select-none"
          style={{
            background: isLight
              ? 'var(--backdrop-scrim, radial-gradient(ellipse 68% 58% at 50% 45%, rgba(26, 38, 66, 0.16) 0%, rgba(16, 25, 48, 0.32) 100%))'
              : 'var(--backdrop-scrim, radial-gradient(ellipse 68% 58% at 50% 45%, rgba(8, 12, 24, 0.40) 0%, rgba(3, 6, 14, 0.68) 100%))',
            backdropFilter: 'blur(14px) saturate(150%)',
            WebkitBackdropFilter: 'blur(14px) saturate(150%)',
          }}
        >
          <motion.div
            key="command-palette-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={mode === 'commands' ? '命令面板' : '快捷键速查'}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.05 } }}
            transition={{ duration: 0.05 }}
            onPointerMove={() => {
              pointerMovedRef.current = true;
            }}
            onClick={(e) => {
              if (mode !== 'commands') return;
              const target = e.target as HTMLElement | null;
              if (!target?.closest('button, input, textarea, a')) {
                window.requestAnimationFrame(() => {
                  inputRef.current?.focus({ preventScroll: true });
                });
              }
            }}
            className="relative flex max-h-[calc(100vh-40px)] w-full max-w-[616px] flex-col overflow-hidden rounded-[24px]"
            style={{
              background: isLight
                ? 'var(--glass-modal-bg, linear-gradient(160deg, rgba(253, 254, 255, 0.85) 0%, rgba(244, 247, 254, 0.83) 100%))'
                : 'var(--glass-modal-bg, linear-gradient(160deg, rgba(22, 27, 44, 0.82) 0%, rgba(14, 18, 30, 0.86) 100%))',
              border: '1px solid var(--glass-border-strong)',
              backdropFilter: 'blur(40px) saturate(195%)',
              WebkitBackdropFilter: 'blur(40px) saturate(195%)',
              boxShadow: isLight
                ? 'var(--glass-highlight), var(--glass-shadow-float, 0 2px 6px rgba(22, 33, 58, 0.08), 0 12px 28px -6px rgba(22, 33, 58, 0.13), 0 28px 64px -16px rgba(22, 33, 58, 0.14))'
                : 'var(--glass-highlight), var(--glass-shadow-float, 0 0 0 0.5px rgba(2, 5, 14, 0.58), 0 8px 20px -4px rgba(2, 5, 14, 0.48), 0 26px 64px -14px rgba(2, 5, 14, 0.62)), 0 0 32px -14px var(--accent-glow)',
            }}
          >
            {/* Top Centered 1px Specular Crown Line */}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 z-20 h-px"
              style={{
                background: isLight
                  ? 'linear-gradient(90deg, transparent 12%, rgba(255, 255, 255, 0.92) 50%, transparent 88%)'
                  : 'linear-gradient(90deg, transparent 12%, rgba(255, 255, 255, 0.3) 50%, transparent 88%)',
              }}
            />
            {/* Header Bar: Mode Segmented Tabs + Close */}
            <div className="flex shrink-0 items-center justify-between border-b border-[var(--glass-border)] px-4 py-2.5">
              <div
                role="tablist"
                aria-label="面板模式"
                className="relative inline-flex items-center gap-1 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] p-0.5"
              >
                {(
                  [
                    {
                      id: 'commands' as const,
                      label: '命令面板',
                      kbd: 'Ctrl+K',
                      icon: Command,
                    },
                    {
                      id: 'shortcuts' as const,
                      label: '快捷键速查',
                      kbd: '?',
                      icon: Keyboard,
                    },
                  ] as const
                ).map((tab) => {
                  const active = mode === tab.id;
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => {
                        onModeChange(tab.id);
                        if (tab.id === 'commands') {
                          window.requestAnimationFrame(() => {
                            inputRef.current?.focus({ preventScroll: true });
                          });
                        }
                      }}
                      className="btn-press relative inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium"
                      style={{
                        color: active
                          ? 'var(--text-primary)'
                          : 'var(--text-tertiary)',
                      }}
                    >
                      {active && (
                        <motion.span
                          layoutId="command-palette-mode-pill"
                          transition={pillTransition}
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-active)]"
                        />
                      )}
                      <Icon className="relative z-10 h-3.5 w-3.5" strokeWidth={1.75} />
                      <span className="relative z-10">{tab.label}</span>
                      <kbd className="kbd-cap relative z-10 shrink-0 font-sans text-[var(--text-tertiary)]">
                        {tab.kbd}
                      </kbd>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="关闭命令面板"
                className="btn-press-icon flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" strokeWidth={1.8} />
              </button>
            </div>

            {mode === 'commands' ? (
              <>
                {/* Search Input with Topward Soft Sheen */}
                <div
                  className="flex shrink-0 items-center gap-2.5 border-b border-[var(--glass-border)] px-4 py-3"
                  style={{
                    background: isLight
                      ? 'linear-gradient(180deg, rgba(255, 255, 255, 0.52) 0%, transparent 100%)'
                      : 'linear-gradient(180deg, rgba(255, 255, 255, 0.045) 0%, transparent 100%)',
                  }}
                >
                  <Search
                    className="h-[17px] w-[17px] shrink-0 text-[var(--accent)]"
                    strokeWidth={1.8}
                  />
                  <input
                    ref={inputRef}
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="输入命令、播放模式、睡眠定时、舞台主题或当前队列歌曲..."
                    aria-label="搜索命令与曲目"
                    className="w-full bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
                  />
                  {query.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery('');
                        inputRef.current?.focus({ preventScroll: true });
                      }}
                      aria-label="清空输入"
                      className="btn-press-icon flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                    </button>
                  )}
                </div>

                {/* Filtered Results List */}
                <div
                  role="listbox"
                  aria-label="命令结果列表"
                  className="min-h-0 flex-1 max-h-[min(420px,calc(100vh-190px))] scroll-pt-9 scroll-pb-3 overflow-y-auto overscroll-contain px-2 py-2.5"
                  style={{
                    scrollPaddingTop: '36px',
                    scrollPaddingBottom: '12px',
                    maskImage:
                      'linear-gradient(to bottom, transparent 0px, #000 10px, #000 calc(100% - 10px), transparent 100%)',
                    WebkitMaskImage:
                      'linear-gradient(to bottom, transparent 0px, #000 10px, #000 calc(100% - 10px), transparent 100%)',
                  }}
                >
                  {groupedResults.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-11 text-center">
                      <div
                        className="mb-3 flex h-9 w-9 items-center justify-center rounded-[11px] border border-[var(--glass-border-strong)] bg-[var(--glass-bg-inset,var(--glass-bg))] text-[var(--text-tertiary)]"
                        style={{ boxShadow: 'var(--glass-highlight)' }}
                      >
                        <Search className="h-4 w-4 opacity-80" strokeWidth={1.75} />
                      </div>
                      <p className="text-[13px] font-medium text-[var(--text-secondary)]">
                        未匹配到相关命令或曲目
                      </p>
                      <p className="mt-1 text-[11px] text-[var(--text-tertiary)]">
                        Esc 清空 · Tab 快捷键速查
                      </p>
                    </div>
                  ) : (
                    groupedResults.map((section, sIdx) => (
                      <div
                        key={section.group}
                        className={
                          sIdx > 0
                            ? 'mt-2.5 border-t border-[var(--glass-border)] pt-1.5'
                            : ''
                        }
                      >
                        <div
                          className="sticky top-0 z-10 -mx-1 mb-0.5 flex items-center justify-between rounded-[10px] px-2.5 py-1.5 text-[10.5px] font-semibold tracking-wider text-[var(--text-tertiary)] backdrop-blur-md"
                          style={{
                            background: isLight
                              ? 'rgba(248, 250, 255, 0.84)'
                              : 'rgba(18, 23, 38, 0.84)',
                            boxShadow: isLight
                              ? '0 1px 0 rgba(22, 33, 58, 0.05)'
                              : '0 1px 0 rgba(255, 255, 255, 0.06)',
                          }}
                        >
                          <span>{section.label}</span>
                          <span className="tabular-nums font-medium opacity-70">
                            {section.items.length}
                          </span>
                        </div>
                        <div className="flex flex-col gap-0.5">
                          {section.items.map((item) => {
                            const idx = runningFlatIndex++;
                            const selected = idx === activeIndex;
                            const Icon = item.icon;
                            return (
                              <button
                                key={item.id}
                                ref={(el) => {
                                  itemRefs.current[idx] = el;
                                }}
                                type="button"
                                role="option"
                                aria-selected={selected}
                                onMouseEnter={() => {
                                  if (pointerMovedRef.current) {
                                    setActiveIndex(idx);
                                  }
                                }}
                                onClick={() => executeAndClose(item.run)}
                                className="relative flex w-full items-center justify-between gap-3 rounded-[14px] py-1.5 pl-3 pr-2.5 text-left focus:outline-none"
                                style={{
                                  background: selected
                                    ? 'var(--glass-bg-active)'
                                    : 'transparent',
                                  boxShadow: selected
                                    ? 'var(--glass-highlight), inset 0 0 0 1px var(--glass-border-strong)'
                                    : 'none',
                                }}
                              >
                                {selected && (
                                  <span
                                    aria-hidden="true"
                                    className="pointer-events-none absolute left-1 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full bg-[var(--accent)] shadow-[0_0_10px_var(--accent-glow)]"
                                  />
                                )}
                                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                  {item.coverUrl ? (
                                    <span className="relative h-8 w-8 shrink-0 overflow-hidden rounded-[8px]">
                                      <img
                                        src={item.coverUrl}
                                        alt={item.title}
                                        className="h-full w-full object-cover"
                                      />
                                      <span
                                        aria-hidden="true"
                                        className="pointer-events-none absolute inset-0 rounded-[inherit]"
                                        style={{ boxShadow: coverInsetShadow }}
                                      />
                                    </span>
                                  ) : item.swatch ? (
                                    <span
                                      aria-hidden="true"
                                      className="relative h-8 w-8 shrink-0 overflow-hidden rounded-[8px] shadow-sm"
                                      style={{ background: item.swatch }}
                                    >
                                      <span
                                        className="pointer-events-none absolute inset-0 rounded-[inherit]"
                                        style={{ boxShadow: coverInsetShadow }}
                                      />
                                    </span>
                                  ) : (
                                    <span
                                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] border border-[var(--glass-border)]"
                                      style={{
                                        background: selected
                                          ? 'var(--accent-soft)'
                                          : 'var(--glass-bg)',
                                        color: selected
                                          ? 'var(--accent)'
                                          : 'var(--text-secondary)',
                                      }}
                                    >
                                      {Icon ? (
                                        <Icon
                                          className="h-[15px] w-[15px]"
                                          strokeWidth={1.8}
                                        />
                                      ) : (
                                        <Sparkles
                                          className="h-[15px] w-[15px]"
                                          strokeWidth={1.8}
                                        />
                                      )}
                                    </span>
                                  )}

                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <span className="truncate tabular-nums text-[13px] font-medium text-[var(--text-primary)]">
                                        {item.title}
                                      </span>
                                      {item.active && (
                                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--accent-soft)] px-1.5 py-[1px] text-[10px] font-semibold text-[var(--accent)]">
                                          <Check className="h-2.5 w-2.5" strokeWidth={2} />
                                          当前
                                        </span>
                                      )}
                                    </div>
                                    {item.subtitle && (
                                      <p className="truncate tabular-nums text-[11px] text-[var(--text-tertiary)]">
                                        {item.subtitle}
                                      </p>
                                    )}
                                  </div>
                                </div>

                                <div className="flex shrink-0 items-center gap-1.5">
                                  {item.shortcut && (
                                    <kbd className="kbd-cap shrink-0 font-sans text-[var(--text-tertiary)]">
                                      {item.shortcut}
                                    </kbd>
                                  )}
                                  {selected && (
                                    <CornerDownLeft
                                      className="h-3.5 w-3.5 text-[var(--accent)]"
                                      strokeWidth={1.8}
                                    />
                                  )}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              /* Shortcuts Cheatsheet View (?) */
              <div
                className="min-h-0 flex-1 max-h-[min(460px,calc(100vh-140px))] overflow-y-auto overscroll-contain p-4"
                style={{
                  maskImage:
                    'linear-gradient(to bottom, transparent 0px, #000 10px, #000 calc(100% - 10px), transparent 100%)',
                  WebkitMaskImage:
                    'linear-gradient(to bottom, transparent 0px, #000 10px, #000 calc(100% - 10px), transparent 100%)',
                }}
              >
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  {SHORTCUT_GROUPS.map((group, gIdx) => (
                    <div
                      key={group.title}
                      className={`rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-3.5 ${
                        gIdx === SHORTCUT_GROUPS.length - 1 ? 'sm:col-span-2' : ''
                      }`}
                    >
                      <h3 className="mb-2.5 text-[11.5px] font-semibold tracking-wide text-[var(--accent)]">
                        {group.title}
                      </h3>
                      <div
                        className={`grid gap-2 ${
                          gIdx === SHORTCUT_GROUPS.length - 1
                            ? 'grid-cols-1 sm:grid-cols-2'
                            : 'grid-cols-1'
                        }`}
                      >
                        {group.items.map((sc) => (
                          <div
                            key={`${group.title}-${sc.keys.join('+')}`}
                            className="flex items-center justify-between gap-2 text-[12px]"
                          >
                            <span className="truncate tabular-nums text-[var(--text-secondary)]">
                              {sc.label}
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              {sc.keys.map((k) => (
                                <kbd
                                  key={k}
                                  className="kbd-cap shrink-0 font-sans text-[var(--text-primary)]"
                                >
                                  {k}
                                </kbd>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Footer Hints */}
            <div className="flex shrink-0 items-center justify-between border-t border-[var(--glass-border)] px-4 py-2 text-[11px] text-[var(--text-tertiary)]">
              <div className="flex items-center gap-3">
                {mode === 'commands' && (
                  <>
                    <span className="inline-flex items-center gap-1">
                      <kbd className="kbd-cap font-sans">↑↓</kbd>
                      选择
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <kbd className="kbd-cap font-sans">Enter</kbd>
                      执行
                    </span>
                  </>
                )}
                <span className="inline-flex items-center gap-1">
                  <kbd className="kbd-cap font-sans">Tab</kbd>
                  切换面板
                </span>
              </div>
              <div className="flex items-center gap-3">
                {mode === 'commands' && (
                  <span className="tabular-nums text-[10.5px] opacity-75">
                    {flatResults.length} 项
                  </span>
                )}
                <span className="inline-flex items-center gap-1">
                  <kbd className="kbd-cap font-sans">Esc</kbd>
                  {mode === 'commands' && query.length > 0 ? '清空' : '关闭'}
                </span>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};

export default CommandPalette;
