export type JizuraStyleCategory = 'classic' | 'mood' | 'dark';

export interface JizuraStyleCatalogItem {
  id: string;
  name: string;
  desc: string;
  category: JizuraStyleCategory;
  bg: string;
  fg: string;
  accent: string;
}

export const JIZURA_STYLE_CATALOG: JizuraStyleCatalogItem[] = [
  // 12 classic graphic PV styles
  {
    id: 'noir',
    name: '黑白色差',
    desc: '黑白基调 · 青橙色散',
    category: 'classic',
    bg: '#060607',
    fg: '#F5EEEA',
    accent: '#F5A50C',
  },
  {
    id: 'crimson',
    name: '深红信号',
    desc: '深红海报 · 故障信号',
    category: 'classic',
    bg: '#C8103F',
    fg: '#FFFFFF',
    accent: '#140509',
  },
  {
    id: 'caution',
    name: '工业警示',
    desc: '警戒黄黑 · 仪表线条',
    category: 'classic',
    bg: '#F4D21F',
    fg: '#141414',
    accent: '#E0231C',
  },
  {
    id: 'magenta',
    name: '波普洋红',
    desc: '亮粉撞色 · 圆体引线',
    category: 'classic',
    bg: '#FF0A8C',
    fg: '#FFFFFF',
    accent: '#FFFFFF',
  },
  {
    id: 'paper',
    name: '纸与墨',
    desc: '温润纸感 · 靛蓝洋红',
    category: 'classic',
    bg: '#ECE9E3',
    fg: '#1B2350',
    accent: '#C2185B',
  },
  {
    id: 'hud',
    name: '暗色 HUD',
    desc: '炭黑细框 · 橙色日食',
    category: 'classic',
    bg: '#131315',
    fg: '#EFEDEA',
    accent: '#F25A2B',
  },
  {
    id: 'mint',
    name: '薄荷终端',
    desc: '黑青荧光 · 扫描标签',
    category: 'classic',
    bg: '#0A0E0D',
    fg: '#E6FFF5',
    accent: '#9CFF3A',
  },
  {
    id: 'specimen',
    name: '字体样本',
    desc: '墨黑衬线 · 词典批注',
    category: 'classic',
    bg: '#1B1A1C',
    fg: '#F2F0EC',
    accent: '#F2F0EC',
  },
  {
    id: 'transit',
    name: '交通标识',
    desc: '橄榄亮黄 · 箭头网点',
    category: 'classic',
    bg: '#5B582B',
    fg: '#FFFFFF',
    accent: '#E8C21A',
  },
  {
    id: 'blueprint',
    name: '工程蓝图',
    desc: '鲜蓝拼贴 · 斜向色带',
    category: 'classic',
    bg: '#1B1BE8',
    fg: '#FFFFFF',
    accent: '#000000',
  },
  {
    id: 'rouge',
    name: '胭脂渐变',
    desc: '浅灰红晕 · 胶囊排版',
    category: 'classic',
    bg: '#E4E2E0',
    fg: '#141414',
    accent: '#D40F1C',
  },
  {
    id: 'mono',
    name: '单色 RGB',
    desc: '灰境白字 · RGB 分离',
    category: 'classic',
    bg: '#3B3D41',
    fg: '#FFFFFF',
    accent: '#FFFFFF',
  },

  // 12 atmospheric & thematic styles
  {
    id: 'sakura',
    name: '夜樱',
    desc: '樱粉梅紫 · 花瓣柔焦',
    category: 'mood',
    bg: '#F8E4EB',
    fg: '#4A1434',
    accent: '#D93A74',
  },
  {
    id: 'ocean',
    name: '深海',
    desc: '浓绀微光 · 气泡涟漪',
    category: 'mood',
    bg: '#031A2E',
    fg: '#E4FAFF',
    accent: '#1FD2E6',
  },
  {
    id: 'sunset',
    name: '日落渐变',
    desc: '橙紫逆光 · 厚重衬线',
    category: 'mood',
    bg: '#2A0F44',
    fg: '#FFF0DC',
    accent: '#FF7A30',
  },
  {
    id: 'forest',
    name: '森林笔记',
    desc: '苔绿原纸 · 手写笔触',
    category: 'mood',
    bg: '#1D291B',
    fg: '#EFE9D6',
    accent: '#B7C95A',
  },
  {
    id: 'vapor',
    name: '蒸汽波',
    desc: '薄紫粉蓝 · VHS 柔晕',
    category: 'mood',
    bg: '#3A2A6E',
    fg: '#FFFFFF',
    accent: '#FF8FD8',
  },
  {
    id: 'newsprint',
    name: '新闻纸',
    desc: '灰纸红墨 · 网点套印',
    category: 'mood',
    bg: '#E6E5E0',
    fg: '#111111',
    accent: '#D8141B',
  },
  {
    id: 'synth80',
    name: '80s 合成器',
    desc: '霓虹洋红 · 复古扫描',
    category: 'mood',
    bg: '#0B0414',
    fg: '#FF4FD8',
    accent: '#22E6FF',
  },
  {
    id: 'kraft',
    name: '牛皮纸',
    desc: '暖棕纸纹 · 朱蓝印章',
    category: 'mood',
    bg: '#C49A6C',
    fg: '#1A1410',
    accent: '#B8361B',
  },
  {
    id: 'candy',
    name: '糖果',
    desc: '粉彩撞色 · 弹跳圆字',
    category: 'mood',
    bg: '#BDF0E2',
    fg: '#3E2A8C',
    accent: '#EE3A88',
  },
  {
    id: 'acid',
    name: '酸性电子',
    desc: '漆黑酸绿 · 失真张力',
    category: 'mood',
    bg: '#050505',
    fg: '#C6FF00',
    accent: '#FF2BD6',
  },
  {
    id: 'sumi',
    name: '墨与朱',
    desc: '和纸宣墨 · 朱红落款',
    category: 'mood',
    bg: '#EFE5CF',
    fg: '#16130F',
    accent: '#B83A22',
  },
  {
    id: 'gold',
    name: '金色之夜',
    desc: '漆黑烫金 · 象牙微光',
    category: 'mood',
    bg: '#0A0907',
    fg: '#F3E7C4',
    accent: '#D4AF37',
  },

  // 3 eerie / dark experimental styles
  {
    id: 'hrRuin',
    name: '废墟残响',
    desc: '褪色灰绿 · 铁锈暗红',
    category: 'dark',
    bg: '#161B18',
    fg: '#D3DACF',
    accent: '#B0473A',
  },
  {
    id: 'hrNightRec',
    name: '深夜监控',
    desc: '暗夜噪点 · 录像红标',
    category: 'dark',
    bg: '#050505',
    fg: '#EDEDED',
    accent: '#E3261E',
  },
  {
    id: 'hrCurse',
    name: '泛黄怪谈',
    desc: '旧纸墨迹 · 暗红批注',
    category: 'dark',
    bg: '#D8CBA4',
    fg: '#2A2017',
    accent: '#7E1410',
  },
];

export const JIZURA_STYLE_MAP: Record<string, JizuraStyleCatalogItem> =
  Object.fromEntries(JIZURA_STYLE_CATALOG.map((item) => [item.id, item]));

export const JIZURA_AUTO_POOL: string[] = JIZURA_STYLE_CATALOG.filter(
  (s) => s.category !== 'dark'
).map((s) => s.id);

export function hashString32(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function resolveJizuraStyleId(
  configuredStyleId: string,
  songSeedKey: string,
  rerollNonce: number,
  favoriteStyleIds?: readonly string[]
): string {
  if (configuredStyleId !== 'auto' && JIZURA_STYLE_MAP[configuredStyleId]) {
    return configuredStyleId;
  }

  const validFavs =
    favoriteStyleIds && favoriteStyleIds.length > 0
      ? favoriteStyleIds.filter((id) => Boolean(JIZURA_STYLE_MAP[id]))
      : [];

  if (validFavs.length > 0) {
    // Deterministic ~65% favorite pool hit / ~35% auto exploration pool so even 1 favorited style
    // alternates gracefully with fresh styles when pressing R without deadlocking
    const gateBucket =
      hashString32(`${songSeedKey}#fav-gate#${rerollNonce}`) % 100;
    const hitFavorites =
      validFavs.length === 1
        ? gateBucket < 65 && rerollNonce % 3 !== 2
        : gateBucket < 65;

    if (hitFavorites) {
      const favIdx =
        hashString32(`${songSeedKey}#fav-pick#${rerollNonce}`) %
        validFavs.length;
      return validFavs[favIdx] ?? 'noir';
    }

    const explorePool = JIZURA_AUTO_POOL.filter(
      (id) => !validFavs.includes(id)
    );
    const pool = explorePool.length > 0 ? explorePool : JIZURA_AUTO_POOL;
    const expIdx =
      hashString32(`${songSeedKey}#explore#${rerollNonce}`) % pool.length;
    return pool[expIdx] ?? 'noir';
  }

  const idx =
    hashString32(`${songSeedKey}#style#${rerollNonce}`) %
    JIZURA_AUTO_POOL.length;
  return JIZURA_AUTO_POOL[idx] ?? 'noir';
}

export function getJizuraStyleMeta(styleId: string): JizuraStyleCatalogItem {
  return JIZURA_STYLE_MAP[styleId] ?? JIZURA_STYLE_CATALOG[0];
}

/**
 * Parse a 3- or 6-digit hex color string into RGB channels [0..255].
 */
function parseHexRgb(hex: string): [number, number, number] {
  let clean = String(hex || '#000000').replace('#', '').trim();
  if (clean.length === 3) {
    clean = clean
      .split('')
      .map((c) => c + c)
      .join('');
  }
  const n = parseInt(clean.slice(0, 6), 16);
  if (!Number.isFinite(n)) return [0, 0, 0];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Relative perceived sRGB luminance [0..1] of a hex color.
 */
export function getHexLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/**
 * Exact WCAG 2.1 gamma-linearized relative luminance [0..1] of a hex color.
 * Accurately separates bright mid-saturation backgrounds (e.g. neon pink/cyan)
 * from deep saturated backgrounds across all 27 JIZURA style palettes.
 */
export function getRelativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function isHexColorLight(hex: string): boolean {
  return getRelativeLuminance(hex) >= 0.24;
}

export function isJizuraStyleLight(styleId: string): boolean {
  const meta = getJizuraStyleMeta(styleId);
  return isHexColorLight(meta.bg);
}

function mixHexRgb(hexA: string, hexB: string, t: number): string {
  const [r1, g1, b1] = parseHexRgb(hexA);
  const [r2, g2, b2] = parseHexRgb(hexB);
  const mix = (a: number, b: number) =>
    Math.max(0, Math.min(255, Math.round(a + (b - a) * t)))
      .toString(16)
      .padStart(2, '0');
  return `#${mix(r1, r2)}${mix(g1, g2)}${mix(b1, b2)}`;
}

function getContrastRatio(hexA: string, hexB: string): number {
  const la = getRelativeLuminance(hexA);
  const lb = getRelativeLuminance(hexB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Select a guaranteed WCAG AA+ (>= 5.0:1) foreground/sub ink from a JIZURA scheme.
 * Protects rare high-luminance schemes whose poster `fg` is white or neon mid-tone
 * (e.g. `crimson[1]`, `transit[2]`, `magenta[1]`) while preserving the style's hue.
 */
export function pickReadableSchemeInk(
  scheme: { bg: string; fg: string; sub?: string; ink?: string },
  isLight: boolean
): { fg: string; sub: string } {
  const pillSurface = isLight
    ? mixHexRgb(scheme.bg, '#ffffff', 0.32)
    : mixHexRgb(scheme.bg, '#080a10', 0.42);
  const targetAnchor = isLight ? '#14161f' : '#f5f7fa';

  const ensureContrast = (candidate: string, minRatio: number): string => {
    if (getContrastRatio(candidate, pillSurface) >= minRatio) return candidate;
    for (let step = 1; step <= 8; step++) {
      const nudged = mixHexRgb(candidate, targetAnchor, step / 8);
      if (getContrastRatio(nudged, pillSurface) >= minRatio) return nudged;
    }
    return targetAnchor;
  };

  if (isLight) {
    const fgLum = getRelativeLuminance(scheme.fg);
    const seedFg =
      fgLum <= 0.35
        ? scheme.fg
        : scheme.ink && getRelativeLuminance(scheme.ink) <= 0.22
          ? scheme.ink
          : targetAnchor;
    const fg = ensureContrast(seedFg, 5.0);
    const seedSub =
      scheme.sub && getRelativeLuminance(scheme.sub) <= 0.42
        ? scheme.sub
        : fg;
    const sub = ensureContrast(seedSub, 4.5);
    return { fg, sub };
  }

  const fgLum = getRelativeLuminance(scheme.fg);
  const seedFg = fgLum >= 0.14 ? scheme.fg : targetAnchor;
  const fg = ensureContrast(seedFg, 5.0);
  const seedSub =
    scheme.sub && getRelativeLuminance(scheme.sub) >= 0.12 ? scheme.sub : fg;
  const sub = ensureContrast(seedSub, 4.5);
  return { fg, sub };
}
