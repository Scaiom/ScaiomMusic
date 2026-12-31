import {
  getSongUniqueKey,
  resolvePlatform,
  type AlbumSummary,
  type ArtistRef,
  type MusicPlatform,
  type PlaylistSummary,
  type SearchResult,
  type Song,
} from '../types/music.ts';

export const COVER_OR_INST_PATTERN =
  /(伴奏|纯音乐|卡拉\s*ok|消音|翻唱|\bcover\b|instrumental|karaoke|off\s*vocal|\binst\.|dj版|广场舞|铃声|和声伴奏|钢琴伴奏)/i;

export const QUERY_COVER_INTENT_PATTERN =
  /(伴奏|纯音乐|卡拉\s*ok|消音|翻唱|\bcover\b|instrumental|karaoke|off\s*vocal|\binst\b|\bdj\b)/i;

const CJK_CHAR_RE = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const LATIN_WORD_RE = /[a-zA-Z]/;

const GENERIC_ALIAS_FIRST_TOKEN_STOPWORDS = new Set([
  'the',
  'mr',
  'ms',
  'mrs',
  'dr',
  'dj',
  'mc',
  'st',
  'la',
  'le',
  'de',
  'el',
  'lil',
  'big',
  'old',
  'new',
  'young',
  'sir',
  'feat',
  'ft',
  'and',
  'of',
]);

interface CanonicalArtistGroup {
  canonical: string;
  /** Unambiguous names/aliases safely shared as strict artist identities across platforms */
  identityAliases: readonly string[];
  /** Shorter stage names / English first names / nicknames used ONLY for query-to-artist matching */
  queryAliases: readonly string[];
}

const CANONICAL_ARTIST_GROUPS: readonly CanonicalArtistGroup[] = [
  {
    canonical: '周杰伦',
    identityAliases: ['周杰伦', '周杰倫', 'jay chou', 'jaychou', '周董'],
    queryAliases: ['jay', 'jay chou', 'jaychou', '周董'],
  },
  {
    canonical: '陈奕迅',
    identityAliases: ['陈奕迅', '陳奕迅', 'eason chan', 'easonchan', '陈医生', '吹神'],
    queryAliases: ['eason', 'eason chan', 'easonchan', '陈医生', '吹神'],
  },
  {
    canonical: '林俊杰',
    identityAliases: ['林俊杰', '林俊傑', 'jj lin', 'jjlin', 'wayne lim'],
    queryAliases: ['jj', 'jj lin', 'jjlin'],
  },
  {
    canonical: '邓紫棋',
    identityAliases: ['邓紫棋', '鄧紫棋', 'g.e.m. 邓紫棋', 'g.e.m.邓紫棋', 'g.e.m.', 'gloria tang'],
    queryAliases: ['gem', 'g e m', 'g.e.m', 'gloria tang'],
  },
  {
    canonical: '陶喆',
    identityAliases: ['陶喆', 'david tao', 'davidtao'],
    queryAliases: ['dt', 'david', 'david tao', 'davidtao'],
  },
  {
    canonical: '王力宏',
    identityAliases: ['王力宏', 'leehom wang', 'wang leehom', 'leehom'],
    queryAliases: ['leehom', 'leehom wang', 'wang leehom'],
  },
  {
    canonical: '五月天',
    identityAliases: ['五月天', 'mayday'],
    queryAliases: ['mayday'],
  },
  {
    canonical: '蔡依林',
    identityAliases: ['蔡依林', 'jolin tsai', 'jolintsai'],
    queryAliases: ['jolin', 'jolin tsai', 'jolintsai'],
  },
  {
    canonical: '许嵩',
    identityAliases: ['许嵩', '許嵩', 'vae xu', 'vae'],
    queryAliases: ['vae', 'vae xu'],
  },
  {
    canonical: '薛之谦',
    identityAliases: ['薛之谦', '薛之謙', 'joker xue', 'jokerxue'],
    queryAliases: ['joker', 'joker xue', 'jokerxue'],
  },
  {
    canonical: '王菲',
    identityAliases: ['王菲', 'faye wong', 'fayewong'],
    queryAliases: ['faye', 'faye wong', 'fayewong'],
  },
  {
    canonical: '张国荣',
    identityAliases: ['张国荣', '張國榮', 'leslie cheung', 'lesliecheung'],
    queryAliases: ['leslie', 'leslie cheung', '哥哥'],
  },
  {
    canonical: '张学友',
    identityAliases: ['张学友', '張學友', 'jacky cheung', 'jackycheung'],
    queryAliases: ['jacky', 'jacky cheung'],
  },
  {
    canonical: '刘德华',
    identityAliases: ['刘德华', '劉德華', 'andy lau', 'andylau'],
    queryAliases: ['andy lau', 'andylau'],
  },
  {
    canonical: '田馥甄',
    identityAliases: ['田馥甄', 'hebe tien', 'hebetien'],
    queryAliases: ['hebe', 'hebe tien'],
  },
  {
    canonical: '蔡健雅',
    identityAliases: ['蔡健雅', 'tanya chua', 'tanyachua'],
    queryAliases: ['tanya', 'tanya chua'],
  },
  {
    canonical: '苏打绿',
    identityAliases: ['苏打绿', '蘇打綠', 'sodagreen', '鱼丁糸', '魚丁糸'],
    queryAliases: ['sodagreen', '鱼丁糸'],
  },
  {
    canonical: '周兴哲',
    identityAliases: ['周兴哲', '周興哲', 'eric chou', 'ericchou'],
    queryAliases: ['eric chou', 'ericchou'],
  },
  {
    canonical: '周深',
    identityAliases: ['周深', 'charlie zhou', 'zhou shen'],
    queryAliases: ['charlie zhou', 'zhou shen', '卡布'],
  },
  {
    canonical: '毛不易',
    identityAliases: ['毛不易', 'mao buyi', 'maobuyi'],
    queryAliases: ['mao buyi', 'maobuyi'],
  },
  {
    canonical: '李荣浩',
    identityAliases: ['李荣浩', '李榮浩', 'li ronghao', 'ronghao li'],
    queryAliases: ['ronghao', 'li ronghao'],
  },
  {
    canonical: '方大同',
    identityAliases: ['方大同', 'khalil fong', 'khalilfong'],
    queryAliases: ['khalil', 'khalil fong'],
  },
  {
    canonical: '孙燕姿',
    identityAliases: ['孙燕姿', '孫燕姿', 'stefanie sun', 'stephanie sun'],
    queryAliases: ['stefanie', 'stefanie sun', 'yanzi'],
  },
  {
    canonical: '梁静茹',
    identityAliases: ['梁静茹', '梁靜茹', 'fish leong', 'fishleong'],
    queryAliases: ['fish leong', 'fishleong'],
  },
  {
    canonical: '张惠妹',
    identityAliases: ['张惠妹', '張惠妹', 'a-mei', 'amei', 'amit'],
    queryAliases: ['a mei', 'amei', 'amit'],
  },
  {
    canonical: '林宥嘉',
    identityAliases: ['林宥嘉', 'yoga lin', 'yogalin'],
    queryAliases: ['yoga lin', 'yogalin'],
  },
  {
    canonical: '权志龙',
    identityAliases: ['权志龙', '權志龍', 'g-dragon', 'gdragon'],
    queryAliases: ['gd', 'g dragon', 'gdragon'],
  },
  {
    canonical: 'iu',
    identityAliases: ['iu', '李知恩', 'lee jieun', 'lee ji-eun'],
    queryAliases: ['iu', '李知恩', 'lee jieun'],
  },
  {
    canonical: 'bts',
    identityAliases: ['bts', '防弹少年团', '防彈少年團', '방탄소년단', 'bangtan'],
    queryAliases: ['bts', '防弹少年团', 'bangtan'],
  },
  {
    canonical: 'blackpink',
    identityAliases: ['blackpink', '블랙핑크', '粉墨'],
    queryAliases: ['blackpink', 'bp', '粉墨'],
  },
  {
    canonical: '米津玄师',
    identityAliases: ['米津玄师', '米津玄師', 'kenshi yonezu', 'kenshiyonezu', 'ハチ'],
    queryAliases: ['kenshi', 'kenshi yonezu', 'yonezu', '八爷', 'hachi'],
  },
  {
    canonical: '宇多田光',
    identityAliases: ['宇多田光', '宇多田ヒカル', 'hikaru utada', 'utada hikaru'],
    queryAliases: ['utada', 'hikaru utada', 'utada hikaru', '熊光'],
  },
  {
    canonical: 'yoasobi',
    identityAliases: ['yoasobi'],
    queryAliases: ['yoasobi', '夜游'],
  },
  {
    canonical: 'radwimps',
    identityAliases: ['radwimps'],
    queryAliases: ['radwimps'],
  },
  {
    canonical: 'eill',
    identityAliases: ['eill'],
    queryAliases: ['eill'],
  },
  {
    canonical: 'ヨルシカ',
    identityAliases: ['ヨルシカ', 'yorushika', '夜鹿'],
    queryAliases: ['yorushika', '夜鹿'],
  },
  {
    canonical: '藤井风',
    identityAliases: ['藤井风', '藤井風', 'fujii kaze', 'fujiikaze'],
    queryAliases: ['fujii kaze', 'fujiikaze', 'kaze'],
  },
  {
    canonical: 'taylorswift',
    identityAliases: ['taylor swift', 'taylorswift', '泰勒·斯威夫特', '泰勒斯威夫特'],
    queryAliases: ['taylor', 'taylor swift', 'taylorswift', '霉霉'],
  },
  {
    canonical: 'michaeljackson',
    identityAliases: ['michael jackson', 'michaeljackson', '迈克尔·杰克逊', '迈克尔杰克逊'],
    queryAliases: ['mj', 'michael jackson'],
  },
  {
    canonical: 'justinbieber',
    identityAliases: ['justin bieber', 'justinbieber', '贾斯汀·比伯', '贾斯汀比伯'],
    queryAliases: ['jb', 'bieber', 'justin bieber'],
  },
  {
    canonical: 'brunomars',
    identityAliases: ['bruno mars', 'brunomars', '布鲁诺·马尔斯', '布鲁诺马尔斯'],
    queryAliases: ['bruno', 'bruno mars', '火星哥'],
  },
  {
    canonical: 'theweeknd',
    identityAliases: ['the weeknd', 'theweeknd', '威肯'],
    queryAliases: ['weeknd', 'the weeknd', '盆栽哥'],
  },
  {
    canonical: 'edsheeran',
    identityAliases: ['ed sheeran', 'edsheeran', '艾德·希兰', '艾德希兰'],
    queryAliases: ['ed sheeran', '黄老板'],
  },
  {
    canonical: 'adele',
    identityAliases: ['adele', '阿黛尔', '阿黛爾'],
    queryAliases: ['adele', '阿黛尔'],
  },
  {
    canonical: 'coldplay',
    identityAliases: ['coldplay', '酷玩乐队', '酷玩'],
    queryAliases: ['coldplay', '酷玩'],
  },
  {
    canonical: 'billieeilish',
    identityAliases: ['billie eilish', 'billieeilish', '比莉·艾利什'],
    queryAliases: ['billie', 'billie eilish', '碧梨'],
  },
  {
    canonical: 'lanadelrey',
    identityAliases: ['lana del rey', 'lanadelrey', '拉娜·德雷'],
    queryAliases: ['lana', 'lana del rey', '打雷姐'],
  },
  {
    canonical: 'arianagrande',
    identityAliases: ['ariana grande', 'arianagrande', '爱莉安娜·格兰德'],
    queryAliases: ['ariana', 'ariana grande', 'a妹'],
  },
  {
    canonical: 'charlieputh',
    identityAliases: ['charlie puth', 'charlieputh', '查理·普斯'],
    queryAliases: ['charlie puth', '断眉'],
  },
  {
    canonical: 'linkinpark',
    identityAliases: ['linkin park', 'linkinpark', '林肯公园', '林肯公園'],
    queryAliases: ['linkin park', '林肯公园'],
  },
  {
    canonical: 'ladygaga',
    identityAliases: ['lady gaga', 'ladygaga'],
    queryAliases: ['gaga', 'lady gaga'],
  },
  {
    canonical: 'kanyewest',
    identityAliases: ['kanye west', 'kanyewest', 'ye', '坎耶·维斯特'],
    queryAliases: ['kanye', 'kanye west', '侃爷'],
  },
];

export function normalizeMatchText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\u3000/g, ' ')
    .replace(
      /[()（）【】[\]《》「」『』·•\-_—–/|、,，.。!！?？:：;；'’"“”]+/g,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();
}

export function compactMatchText(raw: string): string {
  return normalizeMatchText(raw).replace(/\s+/g, '');
}

export function stripParentheticalSuffix(raw: string): string {
  return raw
    .replace(/(?:\s*(?:\([^)]*\)|（[^）]*）|【[^】]*】|\[[^\]]*\]))+\s*$/g, '')
    .trim();
}

export function extractParentheticalSegments(raw: string): string[] {
  const segments: string[] = [];
  const regex = /\(([^)]+)\)|（([^）]+)）|\[([^\]]+)\]|【([^】]+)】/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(raw)) !== null) {
    const inner = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (!inner) continue;
    segments.push(inner);
    if (/[\/|、;；,，]/.test(inner)) {
      for (const part of inner.split(/[\/|、;；,，]+/)) {
        const trimmed = part.trim();
        if (trimmed && trimmed !== inner) {
          segments.push(trimmed);
        }
      }
    }
  }
  return segments;
}

export function isAccompanimentOrCover(song: Song): boolean {
  const text = `${song.title} ${song.subtitle ?? ''}`;
  return COVER_OR_INST_PATTERN.test(text);
}

// Build fast lookup tables for canonical identity resolution & query alias fallback
const IDENTITY_ALIAS_TO_CANONICAL = new Map<string, string>();
const QUERY_ALIAS_TO_CANONICALS = new Map<string, Set<string>>();
const CANONICAL_TO_QUERY_ALIASES = new Map<string, Set<string>>();

for (const group of CANONICAL_ARTIST_GROUPS) {
  const canonicalKey = compactMatchText(group.canonical);
  if (!canonicalKey) continue;

  const qSet = CANONICAL_TO_QUERY_ALIASES.get(canonicalKey) ?? new Set<string>();
  CANONICAL_TO_QUERY_ALIASES.set(canonicalKey, qSet);

  for (const idAlias of group.identityAliases) {
    const compact = compactMatchText(idAlias);
    if (compact) {
      IDENTITY_ALIAS_TO_CANONICAL.set(compact, canonicalKey);
      qSet.add(compact);
    }
  }

  for (const qAlias of group.queryAliases) {
    const norm = normalizeMatchText(qAlias);
    const compact = compactMatchText(qAlias);
    for (const key of [norm, compact]) {
      if (!key) continue;
      let targets = QUERY_ALIAS_TO_CANONICALS.get(key);
      if (!targets) {
        targets = new Set<string>();
        QUERY_ALIAS_TO_CANONICALS.set(key, targets);
      }
      targets.add(canonicalKey);
      qSet.add(key);
    }
  }
}

function extractBilingualParts(raw: string): { cjk: string; latin: string } | null {
  const stripped = stripParentheticalSuffix(raw) || raw;
  if (!CJK_CHAR_RE.test(stripped) || !LATIN_WORD_RE.test(stripped)) {
    return null;
  }
  const cjkMatches = stripped.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g);
  const latinMatches = stripped.match(/[a-zA-Z0-9][a-zA-Z0-9.'&\-\s]*/g);
  const cjk = (cjkMatches ?? []).join(' ').trim();
  const latin = (latinMatches ?? []).join(' ').replace(/\s+/g, ' ').trim();
  if (compactMatchText(cjk).length >= 2 && compactMatchText(latin).length >= 2) {
    return { cjk, latin };
  }
  return null;
}

export interface ArtistMatchProfile {
  primaryName: string;
  normPrimary: string;
  compactPrimary: string;
  normFull: string;
  compactFull: string;
  /** Full aliases (parentheticals + artist.aliases + bilingual parts) */
  aliases: string[];
  normAliases: string[];
  compactAliases: string[];
  /** Leading standalone stage-name tokens from aliases (e.g. "Jay Chou" -> "jay") */
  aliasFirstTokens: Set<string>;
  /** Leading standalone word from primary name (e.g. "Jay Rock" -> "jay") */
  primaryFirstToken: string | null;
  /** Canonical group keys matched via unambiguous identity aliases */
  canonicalKeys: Set<string>;
  /** Strict identity keys safe for cross-platform consensus & representative-song verification */
  strictIdentityKeys: Set<string>;
}

export function buildArtistMatchProfile(
  artist: Pick<ArtistRef, 'name' | 'aliases'>
): ArtistMatchProfile {
  const rawName = (artist.name || '').trim();
  const primaryName = stripParentheticalSuffix(rawName) || rawName;
  const normPrimary = normalizeMatchText(primaryName);
  const compactPrimary = compactMatchText(primaryName);
  const normFull = normalizeMatchText(rawName);
  const compactFull = compactMatchText(rawName);

  const rawAliasPool: string[] = [];
  const seenAliasCompact = new Set<string>();

  const pushAlias = (candidate: string) => {
    const trimmed = candidate.trim();
    if (!trimmed) return;
    const compact = compactMatchText(trimmed);
    if (!compact || seenAliasCompact.has(compact)) return;
    seenAliasCompact.add(compact);
    rawAliasPool.push(trimmed);
  };

  for (const seg of extractParentheticalSegments(rawName)) {
    pushAlias(seg);
  }
  for (const ext of artist.aliases ?? []) {
    pushAlias(ext);
    for (const seg of extractParentheticalSegments(ext)) {
      pushAlias(seg);
    }
  }

  const bilingual = extractBilingualParts(rawName);
  if (bilingual) {
    pushAlias(bilingual.cjk);
    pushAlias(bilingual.latin);
  }

  const normAliases: string[] = [];
  const compactAliases: string[] = [];
  const aliasFirstTokens = new Set<string>();

  for (const al of rawAliasPool) {
    const norm = normalizeMatchText(al);
    const compact = compactMatchText(al);
    if (!compact) continue;
    normAliases.push(norm);
    compactAliases.push(compact);

    const words = norm.split(' ').filter(Boolean);
    if (words.length >= 2) {
      const first = words[0];
      if (
        first.length >= 2 &&
        /^[a-z0-9]+$/i.test(first) &&
        !GENERIC_ALIAS_FIRST_TOKEN_STOPWORDS.has(first)
      ) {
        aliasFirstTokens.add(first);
      }
    }
  }

  const primaryWords = normPrimary.split(' ').filter(Boolean);
  let primaryFirstToken: string | null = null;
  if (primaryWords.length >= 2) {
    const first = primaryWords[0];
    if (
      first.length >= 2 &&
      /^[a-z0-9]+$/i.test(first) &&
      !GENERIC_ALIAS_FIRST_TOKEN_STOPWORDS.has(first)
    ) {
      primaryFirstToken = first;
    }
  }

  const strictIdentityKeys = new Set<string>();
  const canonicalKeys = new Set<string>();

  const registerIdentity = (compactKey: string) => {
    if (!compactKey) return;
    strictIdentityKeys.add(compactKey);
    const canonical = IDENTITY_ALIAS_TO_CANONICAL.get(compactKey);
    if (canonical) {
      canonicalKeys.add(canonical);
      strictIdentityKeys.add(canonical);
    }
  };

  registerIdentity(compactPrimary);

  if (bilingual) {
    registerIdentity(compactMatchText(bilingual.cjk));
    const latinCompact = compactMatchText(bilingual.latin);
    if (latinCompact.length >= 4 || IDENTITY_ALIAS_TO_CANONICAL.has(latinCompact)) {
      registerIdentity(latinCompact);
    }
  }

  for (let i = 0; i < compactAliases.length; i++) {
    const compact = compactAliases[i];
    const norm = normAliases[i];
    const isMultiWord = norm.includes(' ');
    const isCjk = CJK_CHAR_RE.test(norm) && compact.length >= 2;
    const isSafeLatin = compact.length >= 4 && (isMultiWord || !/^[a-z]+$/.test(compact) || compact.length >= 5);
    if (isCjk || isSafeLatin || IDENTITY_ALIAS_TO_CANONICAL.has(compact)) {
      registerIdentity(compact);
    }
  }

  return {
    primaryName,
    normPrimary,
    compactPrimary,
    normFull,
    compactFull,
    aliases: rawAliasPool,
    normAliases,
    compactAliases,
    aliasFirstTokens,
    primaryFirstToken,
    canonicalKeys,
    strictIdentityKeys,
  };
}

export type ArtistQueryMatchTier =
  | 'exact_primary'
  | 'exact_alias'
  | 'alias_word_prefix'
  | 'primary_word_prefix'
  | 'prefix'
  | 'contains'
  | 'none';

export interface ArtistQueryMatchResult {
  tier: ArtistQueryMatchTier;
  matchedViaKnownAlias: boolean;
}

export function evaluateArtistQueryMatch(
  profile: ArtistMatchProfile,
  normQuery: string,
  compactQuery: string
): ArtistQueryMatchResult {
  if (!compactQuery) {
    return { tier: 'none', matchedViaKnownAlias: false };
  }

  if (
    profile.normPrimary === normQuery ||
    profile.compactPrimary === compactQuery ||
    profile.normFull === normQuery ||
    profile.compactFull === compactQuery
  ) {
    return { tier: 'exact_primary', matchedViaKnownAlias: false };
  }

  // Exact match against extracted parenthetical / API / bilingual aliases
  for (let i = 0; i < profile.compactAliases.length; i++) {
    if (
      profile.normAliases[i] === normQuery ||
      profile.compactAliases[i] === compactQuery
    ) {
      return { tier: 'exact_alias', matchedViaKnownAlias: false };
    }
  }

  // Built-in superstar alias fallback (only activates if artist's canonical identity matches!)
  const knownTargets =
    QUERY_ALIAS_TO_CANONICALS.get(normQuery) ??
    QUERY_ALIAS_TO_CANONICALS.get(compactQuery);
  if (knownTargets && profile.canonicalKeys.size > 0) {
    for (const cKey of profile.canonicalKeys) {
      if (knownTargets.has(cKey)) {
        return { tier: 'exact_alias', matchedViaKnownAlias: true };
      }
    }
  }

  // Standalone English/Latin first-word stage name in aliases (e.g. "Jay Chou" -> "jay", "Hins Cheung" -> "hins")
  if (
    normQuery.length >= 2 &&
    !normQuery.includes(' ') &&
    profile.aliasFirstTokens.has(normQuery)
  ) {
    return { tier: 'alias_word_prefix', matchedViaKnownAlias: false };
  }

  // Word-boundary prefix in an alias (e.g. "jay ch" matching "jay chou")
  for (const normAlias of profile.normAliases) {
    if (normAlias.startsWith(`${normQuery} `)) {
      return { tier: 'alias_word_prefix', matchedViaKnownAlias: false };
    }
  }

  // Leading whole word in primary name (e.g. "taylor" matching "taylor swift", "jay" matching "jay rock")
  if (
    normQuery.length >= 2 &&
    !normQuery.includes(' ') &&
    profile.primaryFirstToken === normQuery
  ) {
    return { tier: 'primary_word_prefix', matchedViaKnownAlias: false };
  }
  if (profile.normPrimary.startsWith(`${normQuery} `)) {
    return { tier: 'primary_word_prefix', matchedViaKnownAlias: false };
  }

  // Prefix match on primary name or aliases
  if (
    profile.normPrimary.startsWith(normQuery) ||
    profile.compactPrimary.startsWith(compactQuery) ||
    profile.normAliases.some((a) => a.startsWith(normQuery)) ||
    profile.compactAliases.some((a) => a.startsWith(compactQuery))
  ) {
    return { tier: 'prefix', matchedViaKnownAlias: false };
  }

  // Substring containment on full name or aliases
  if (
    profile.normFull.includes(normQuery) ||
    profile.compactFull.includes(compactQuery) ||
    profile.normAliases.some((a) => a.includes(normQuery)) ||
    profile.compactAliases.some((a) => a.includes(compactQuery))
  ) {
    return { tier: 'contains', matchedViaKnownAlias: false };
  }

  return { tier: 'none', matchedViaKnownAlias: false };
}

export interface ArtistCorpusStats {
  weight: number;
  songCount: number;
  share: number;
  bestRank: number;
  platformCount: number;
}

interface MutableConsensusBucket {
  weight: number;
  songCount: number;
  bestRank: number;
  platforms: Set<MusicPlatform>;
}

export interface SongCorpusConsensus {
  byPlatformId: Map<string, MutableConsensusBucket>;
  byIdentityKey: Map<string, MutableConsensusBucket>;
  totalCorpusWeight: number;
  totalCorpusSongs: number;
  maxArtistSongs: number;
  maxArtistShare: number;
}

function splitArtistTextFallback(artistText: string): string[] {
  return artistText
    .split(/(?:\s*(?:\/|、|&|,|，|;|；|\bfeat\.?\b|\bft\.?\b)\s*)/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

function addConsensusHit(
  map: Map<string, MutableConsensusBucket>,
  key: string,
  weight: number,
  rank: number,
  platform: MusicPlatform,
  countSong: boolean
) {
  let bucket = map.get(key);
  if (!bucket) {
    bucket = {
      weight: 0,
      songCount: 0,
      bestRank: rank,
      platforms: new Set<MusicPlatform>(),
    };
    map.set(key, bucket);
  }
  bucket.weight += weight;
  if (countSong) {
    bucket.songCount += 1;
  }
  if (rank < bucket.bestRank) {
    bucket.bestRank = rank;
  }
  bucket.platforms.add(platform);
}

/**
 * Aggregate Song-Corpus Artist Authority across per-platform song lists.
 * Top 40 songs per platform contribute position-decayed weight so dominant artists
 * in upstream search results naturally rise above obscure 0-song namesakes.
 */
export function buildSongCorpusConsensus(
  songLists: readonly (readonly Song[])[],
  queryWantsCover = false
): SongCorpusConsensus {
  const byPlatformId = new Map<string, MutableConsensusBucket>();
  const byIdentityKey = new Map<string, MutableConsensusBucket>();
  let totalCorpusWeight = 0;
  let totalCorpusSongs = 0;

  for (const list of songLists) {
    const cap = Math.min(list.length, 40);
    for (let i = 0; i < cap; i++) {
      const song = list[i];
      const platform = resolvePlatform(song.platform);
      const isCover = !queryWantsCover && isAccompanimentOrCover(song);
      const baseWeight = Math.max(1.5, 16 - i * 0.42);
      const songWeight = isCover ? baseWeight * 0.2 : baseWeight;

      totalCorpusWeight += songWeight;
      if (!isCover) {
        totalCorpusSongs += 1;
      }

      const rawArtists: Array<Pick<ArtistRef, 'id' | 'mid' | 'name' | 'aliases'>> =
        song.artists && song.artists.length > 0
          ? song.artists
          : splitArtistTextFallback(song.artistText || '').map((name) => ({
              id: 0,
              mid: '',
              name,
            }));

      const seenIdentityThisSong = new Set<string>();
      const seenPidThisSong = new Set<string>();

      for (let aIdx = 0; aIdx < rawArtists.length; aIdx++) {
        const art = rawArtists[aIdx];
        if (!art.name?.trim()) continue;
        const roleFactor = aIdx === 0 ? 1.0 : 0.55;
        const w = songWeight * roleFactor;
        const countSong = !isCover;

        const cleanMid = (art.mid ?? '').trim().toLowerCase();
        if (cleanMid) {
          const pk = `${platform}:mid:${cleanMid}`;
          if (!seenPidThisSong.has(pk)) {
            seenPidThisSong.add(pk);
            addConsensusHit(byPlatformId, pk, w, i, platform, countSong);
          }
        }
        if (art.id && art.id > 0) {
          const pk = `${platform}:id:${art.id}`;
          if (!seenPidThisSong.has(pk)) {
            seenPidThisSong.add(pk);
            addConsensusHit(byPlatformId, pk, w, i, platform, countSong);
          }
        }

        const profile = buildArtistMatchProfile(art);
        for (const idKey of profile.strictIdentityKeys) {
          if (seenIdentityThisSong.has(idKey)) continue;
          seenIdentityThisSong.add(idKey);
          addConsensusHit(byIdentityKey, idKey, w, i, platform, countSong);
        }
      }
    }
  }

  let maxArtistSongs = 0;
  let maxArtistWeight = 0;
  for (const b of byIdentityKey.values()) {
    if (b.songCount > maxArtistSongs) maxArtistSongs = b.songCount;
    if (b.weight > maxArtistWeight) maxArtistWeight = b.weight;
  }
  for (const b of byPlatformId.values()) {
    if (b.songCount > maxArtistSongs) maxArtistSongs = b.songCount;
    if (b.weight > maxArtistWeight) maxArtistWeight = b.weight;
  }

  const maxArtistShare =
    totalCorpusWeight > 0 ? Math.min(1, maxArtistWeight / totalCorpusWeight) : 0;

  return {
    byPlatformId,
    byIdentityKey,
    totalCorpusWeight,
    totalCorpusSongs,
    maxArtistSongs,
    maxArtistShare,
  };
}

export function getArtistCorpusStats(
  artist: ArtistRef,
  profile: ArtistMatchProfile,
  consensus: SongCorpusConsensus
): ArtistCorpusStats {
  const platform = resolvePlatform(artist.platform);
  const candidates: MutableConsensusBucket[] = [];

  const cleanMid = (artist.mid ?? '').trim().toLowerCase();
  if (cleanMid) {
    const b = consensus.byPlatformId.get(`${platform}:mid:${cleanMid}`);
    if (b) candidates.push(b);
  }
  if (artist.id && artist.id > 0) {
    const b = consensus.byPlatformId.get(`${platform}:id:${artist.id}`);
    if (b) candidates.push(b);
  }
  for (const idKey of profile.strictIdentityKeys) {
    const b = consensus.byIdentityKey.get(idKey);
    if (b) candidates.push(b);
  }

  if (candidates.length === 0) {
    return {
      weight: 0,
      songCount: 0,
      share: 0,
      bestRank: Number.POSITIVE_INFINITY,
      platformCount: 0,
    };
  }

  let bestWeight = 0;
  let bestSongCount = 0;
  let bestRank = Number.POSITIVE_INFINITY;
  const platforms = new Set<MusicPlatform>();

  for (const c of candidates) {
    if (c.weight > bestWeight) bestWeight = c.weight;
    if (c.songCount > bestSongCount) bestSongCount = c.songCount;
    if (c.bestRank < bestRank) bestRank = c.bestRank;
    for (const p of c.platforms) platforms.add(p);
  }

  const share =
    consensus.totalCorpusWeight > 0
      ? Math.min(1, bestWeight / consensus.totalCorpusWeight)
      : 0;

  return {
    weight: bestWeight,
    songCount: bestSongCount,
    share,
    bestRank,
    platformCount: platforms.size,
  };
}

function scoreCatalogVolume(artist: ArtistRef): number {
  const songs = Math.max(0, artist.songCount ?? 0);
  const albums = Math.max(0, artist.albumCount ?? 0);
  if (songs === 0 && albums === 0) return 0;
  const songPts = songs > 0 ? Math.min(14, Math.log1p(songs) * 2.15) : 0;
  const albumPts = albums > 0 ? Math.min(6, Math.log1p(albums) * 1.55) : 0;
  return songPts + albumPts;
}

function scoreCorpusAuthority(stats: ArtistCorpusStats): number {
  if (stats.songCount <= 0 && stats.weight <= 0) return 0;
  const weightTerm = Math.min(82, Math.log1p(stats.weight) * 13.5);
  const shareTerm = Math.min(44, stats.share * 52);
  const topRankTerm =
    stats.bestRank <= 2
      ? 10 - stats.bestRank * 2
      : stats.bestRank <= 5
        ? 3
        : 0;
  const crossPlatformTerm = stats.platformCount >= 2 ? 10 : 0;
  return weightTerm + shareTerm + topRankTerm + crossPlatformTerm;
}

function scoreArtistRelevance(
  artist: ArtistRef,
  upstreamIdx: number,
  normQuery: string,
  compactQuery: string,
  consensus: SongCorpusConsensus
): number {
  const profile = buildArtistMatchProfile(artist);
  const match = evaluateArtistQueryMatch(profile, normQuery, compactQuery);
  const stats = getArtistCorpusStats(artist, profile, consensus);

  let score = Math.max(0, 30 - upstreamIdx * 1.4);

  const hasDominantCorpus =
    consensus.totalCorpusSongs >= 5 &&
    (consensus.maxArtistSongs >= 3 || consensus.maxArtistShare >= 0.15);
  const strongCorpusConfirm =
    stats.songCount >= 2 ||
    (stats.songCount >= 1 && (stats.bestRank <= 5 || stats.share >= 0.08));
  const weakCorpusConfirm = stats.songCount >= 1 && !strongCorpusConfirm;
  const hasStrongCatalog =
    (artist.songCount ?? 0) >= 60 || (artist.albumCount ?? 0) >= 8;

  switch (match.tier) {
    case 'exact_primary':
      if (strongCorpusConfirm) {
        score += 78;
      } else if (weakCorpusConfirm) {
        score += 52;
      } else if (!hasDominantCorpus) {
        score += 72;
      } else {
        // Suppress blind exact-name bonus for 0-song namesakes when another artist dominates the songs
        score += hasStrongCatalog ? 34 : 24;
      }
      break;
    case 'exact_alias':
      if (strongCorpusConfirm) {
        score += 62;
      } else if (weakCorpusConfirm) {
        score += 46;
      } else if (!hasDominantCorpus) {
        score += 54;
      } else {
        score += 28;
      }
      break;
    case 'alias_word_prefix':
      if (strongCorpusConfirm) {
        score += 50;
      } else if (weakCorpusConfirm) {
        score += 36;
      } else if (!hasDominantCorpus) {
        score += 38;
      } else {
        score += 18;
      }
      break;
    case 'primary_word_prefix':
      if (strongCorpusConfirm) {
        score += 42;
      } else if (weakCorpusConfirm) {
        score += 28;
      } else if (!hasDominantCorpus) {
        score += 28;
      } else {
        score += 14;
      }
      break;
    case 'prefix':
      score += strongCorpusConfirm ? 26 : 14;
      break;
    case 'contains':
      score += strongCorpusConfirm ? 14 : 8;
      break;
    case 'none':
      break;
  }

  score += scoreCorpusAuthority(stats);
  score += scoreCatalogVolume(artist);

  if (artist.avatar) {
    score += 2;
  }

  return score;
}

/**
 * Augment a single platform's artist list with any query-matching dominant artist
 * appearing repeatedly in that platform's top songs when the artist search endpoint
 * omitted them from page 1.
 */
function augmentMissingDominantArtistsForPlatform(
  platformArtists: ArtistRef[],
  platformSongs: Song[],
  platform: MusicPlatform,
  normQuery: string,
  compactQuery: string,
  queryWantsCover: boolean
): ArtistRef[] {
  if (!compactQuery || platformSongs.length === 0) {
    return platformArtists;
  }

  const existingIds = new Set<string>();
  const existingPrimaries = new Set<string>();
  for (const a of platformArtists) {
    if (a.mid) existingIds.add(`mid:${a.mid.toLowerCase()}`);
    if (a.id > 0) existingIds.add(`id:${a.id}`);
    const p = buildArtistMatchProfile(a);
    if (p.compactPrimary) existingPrimaries.add(p.compactPrimary);
    for (const cKey of p.canonicalKeys) existingPrimaries.add(cKey);
  }

  const songDerived = new Map<
    string,
    { artist: ArtistRef; count: number; firstRank: number }
  >();

  const cap = Math.min(platformSongs.length, 30);
  for (let i = 0; i < cap; i++) {
    const song = platformSongs[i];
    if (!queryWantsCover && isAccompanimentOrCover(song)) continue;
    for (const a of song.artists ?? []) {
      if (!a.name?.trim()) continue;
      if (!a.mid && (!a.id || a.id <= 0)) continue;
      const midKey = a.mid ? `mid:${a.mid.toLowerCase()}` : '';
      const idKey = a.id > 0 ? `id:${a.id}` : '';
      if ((midKey && existingIds.has(midKey)) || (idKey && existingIds.has(idKey))) {
        continue;
      }
      const profile = buildArtistMatchProfile(a);
      if (
        (profile.compactPrimary && existingPrimaries.has(profile.compactPrimary)) ||
        Array.from(profile.canonicalKeys).some((ck) => existingPrimaries.has(ck))
      ) {
        continue;
      }
      const match = evaluateArtistQueryMatch(profile, normQuery, compactQuery);
      if (match.tier === 'none') continue;

      const bucketKey = midKey || idKey || profile.compactPrimary;
      const cur = songDerived.get(bucketKey);
      if (!cur) {
        songDerived.set(bucketKey, {
          artist: {
            ...a,
            avatar: a.avatar || song.coverUrl,
            platform: resolvePlatform(a.platform ?? platform),
          },
          count: 1,
          firstRank: i,
        });
      } else {
        cur.count += 1;
        if (!cur.artist.avatar && (a.avatar || song.coverUrl)) {
          cur.artist = { ...cur.artist, avatar: a.avatar || song.coverUrl };
        }
      }
    }
  }

  const extras = Array.from(songDerived.values())
    .filter((entry) => entry.count >= 2)
    .sort((a, b) => b.count - a.count || a.firstRank - b.firstRank)
    .map((entry) => entry.artist);

  return extras.length > 0 ? [...platformArtists, ...extras] : platformArtists;
}

function collectArtistSearchTerms(
  artistRefs: readonly Pick<ArtistRef, 'name' | 'aliases'>[],
  artistText: string
): { cleanNames: string[]; normJoined: string; exactArtistCompacts: Set<string> } {
  const cleanNamesSet = new Set<string>();
  const exactArtistCompacts = new Set<string>();

  for (const ref of artistRefs) {
    if (!ref.name?.trim()) continue;
    const profile = buildArtistMatchProfile(ref);
    cleanNamesSet.add(ref.name.trim());
    if (profile.primaryName) cleanNamesSet.add(profile.primaryName);
    if (profile.compactPrimary) exactArtistCompacts.add(profile.compactPrimary);
    if (profile.compactFull) exactArtistCompacts.add(profile.compactFull);

    for (const al of profile.aliases) {
      cleanNamesSet.add(al);
      const c = compactMatchText(al);
      if (c) exactArtistCompacts.add(c);
    }
    for (const tk of profile.aliasFirstTokens) {
      cleanNamesSet.add(tk);
    }
    for (const ck of profile.canonicalKeys) {
      const qAliases = CANONICAL_TO_QUERY_ALIASES.get(ck);
      if (qAliases) {
        for (const qa of qAliases) {
          cleanNamesSet.add(qa);
          exactArtistCompacts.add(compactMatchText(qa));
        }
      }
    }
  }

  for (const part of splitArtistTextFallback(artistText)) {
    cleanNamesSet.add(part);
    const stripped = stripParentheticalSuffix(part);
    if (stripped) {
      cleanNamesSet.add(stripped);
      exactArtistCompacts.add(compactMatchText(stripped));
    }
    const cPart = compactMatchText(part);
    const canonical = IDENTITY_ALIAS_TO_CANONICAL.get(cPart);
    if (canonical) {
      const qAliases = CANONICAL_TO_QUERY_ALIASES.get(canonical);
      if (qAliases) {
        for (const qa of qAliases) {
          cleanNamesSet.add(qa);
          exactArtistCompacts.add(compactMatchText(qa));
        }
      }
    }
  }

  const cleanNames = Array.from(cleanNamesSet).filter(Boolean);
  const normJoined = normalizeMatchText(cleanNames.join(' '));
  return { cleanNames, normJoined, exactArtistCompacts };
}

export function evaluateTitleArtistDualHit(
  title: string,
  artistNames: string[],
  artistText: string,
  normQuery: string,
  compactQuery: string,
  artistRefs?: readonly Pick<ArtistRef, 'name' | 'aliases'>[]
): { dualHit: boolean; exactCombo: boolean } {
  if (!normQuery || !compactQuery) {
    return { dualHit: false, exactCombo: false };
  }
  const normTitle = normalizeMatchText(title);
  const compactTitle = compactMatchText(title);
  const compactBaseTitle = compactMatchText(stripParentheticalSuffix(title));
  if (!compactTitle) {
    return { dualHit: false, exactCombo: false };
  }

  const refs: Array<Pick<ArtistRef, 'name' | 'aliases'>> =
    artistRefs && artistRefs.length > 0
      ? [...artistRefs]
      : artistNames.map((name) => ({ name }));

  const { cleanNames, normJoined, exactArtistCompacts } =
    collectArtistSearchTerms(refs, artistText);

  // If the entire query itself is an exact match for the artist's name/alias
  // (e.g. searching "Jay Chou" or "周杰伦"), do NOT misclassify as "Artist + Song Title" dual hit!
  if (exactArtistCompacts.has(compactQuery)) {
    return { dualHit: false, exactCombo: false };
  }

  const tokens = normQuery.split(' ').filter(Boolean);
  if (tokens.length >= 2) {
    const artistTokens = new Set(normJoined.split(' ').filter(Boolean));
    let titleTokenHits = 0;
    let artistTokenHits = 0;
    let titleOnlyHit = false;
    let artistOnlyHit = false;

    for (const tk of tokens) {
      const inTitle = normTitle.includes(tk);
      const inArtist =
        artistTokens.has(tk) || (tk.length >= 2 && normJoined.includes(tk));
      if (inTitle) titleTokenHits += 1;
      if (inArtist) artistTokenHits += 1;
      if (inTitle && !inArtist) titleOnlyHit = true;
      if (inArtist && !inTitle) artistOnlyHit = true;
    }

    if (
      titleTokenHits > 0 &&
      artistTokenHits > 0 &&
      (titleOnlyHit || artistOnlyHit)
    ) {
      for (const art of cleanNames) {
        const compactArt = compactMatchText(art);
        if (!compactArt) continue;
        if (
          compactQuery === `${compactArt}${compactTitle}` ||
          compactQuery === `${compactTitle}${compactArt}` ||
          (compactBaseTitle &&
            (compactQuery === `${compactArt}${compactBaseTitle}` ||
              compactQuery === `${compactBaseTitle}${compactArt}`))
        ) {
          return { dualHit: true, exactCombo: true };
        }
      }
      return { dualHit: true, exactCombo: false };
    }
  }

  for (const art of cleanNames) {
    const compactArt = compactMatchText(art);
    if (compactArt.length < 2 || !compactQuery.includes(compactArt)) continue;
    const remainder = compactQuery.replace(compactArt, '').trim();
    if (!remainder) continue;
    if (
      remainder === compactTitle ||
      (compactBaseTitle && remainder === compactBaseTitle)
    ) {
      return { dualHit: true, exactCombo: true };
    }
    if (compactTitle.includes(remainder) || remainder.includes(compactTitle)) {
      return { dualHit: true, exactCombo: false };
    }
  }

  return { dualHit: false, exactCombo: false };
}

export function scoreSongRelevance(
  song: Song,
  upstreamIdx: number,
  normQuery: string,
  compactQuery: string,
  queryWantsCover: boolean
): number {
  let score = Math.max(0, 30 - upstreamIdx * 1.2);
  if (!compactQuery) return score;

  const normTitle = normalizeMatchText(song.title);
  const compactTitle = compactMatchText(song.title);
  const normBaseTitle = normalizeMatchText(stripParentheticalSuffix(song.title));
  const compactBaseTitle = compactMatchText(
    stripParentheticalSuffix(song.title)
  );

  if (normTitle === normQuery || compactTitle === compactQuery) {
    score += 45;
  } else if (
    compactBaseTitle &&
    (normBaseTitle === normQuery || compactBaseTitle === compactQuery)
  ) {
    score += 32;
  } else if (
    normTitle.startsWith(normQuery) ||
    compactTitle.startsWith(compactQuery)
  ) {
    score += 20;
  } else if (
    normTitle.includes(normQuery) ||
    compactTitle.includes(compactQuery)
  ) {
    score += 10;
  }

  const artistRefs = song.artists ?? [];
  const artistNames = artistRefs.map((a) => a.name);
  const { dualHit, exactCombo } = evaluateTitleArtistDualHit(
    song.title,
    artistNames,
    song.artistText || '',
    normQuery,
    compactQuery,
    artistRefs
  );
  if (dualHit) {
    score += 35 + (exactCombo ? 20 : 0);
  } else {
    let bestArtistTier: ArtistQueryMatchTier = 'none';
    for (const art of artistRefs) {
      const m = evaluateArtistQueryMatch(
        buildArtistMatchProfile(art),
        normQuery,
        compactQuery
      );
      if (m.tier === 'exact_primary') {
        bestArtistTier = 'exact_primary';
        break;
      }
      if (m.tier === 'exact_alias' && bestArtistTier !== 'exact_alias') {
        bestArtistTier = 'exact_alias';
      } else if (
        m.tier === 'alias_word_prefix' &&
        bestArtistTier === 'none'
      ) {
        bestArtistTier = 'alias_word_prefix';
      }
    }
    if (
      bestArtistTier === 'none' &&
      compactMatchText(song.artistText || '') === compactQuery
    ) {
      bestArtistTier = 'exact_primary';
    }

    if (bestArtistTier === 'exact_primary') {
      score += 22;
    } else if (bestArtistTier === 'exact_alias') {
      score += 20;
    } else if (bestArtistTier === 'alias_word_prefix') {
      score += 16;
    }
  }

  if (song.hasHiRes || song.hasSq) {
    score += 6;
  }

  if (!queryWantsCover && isAccompanimentOrCover(song)) {
    score -= 38;
  }

  return score;
}

interface RankedCandidate<T> {
  item: T;
  score: number;
  upstreamIdx: number;
  interleaveOrder: number;
}

function sortRankedCandidates<T>(candidates: RankedCandidate<T>[]): T[] {
  return candidates
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.upstreamIdx !== b.upstreamIdx) return a.upstreamIdx - b.upstreamIdx;
      return a.interleaveOrder - b.interleaveOrder;
    })
    .map((c) => c.item);
}

export function rankAggregatedSongs(
  qqSongs: Song[],
  neSongs: Song[],
  keyword: string
): Song[] {
  const normQuery = normalizeMatchText(keyword);
  const compactQuery = compactMatchText(keyword);
  const queryWantsCover = QUERY_COVER_INTENT_PATTERN.test(keyword);
  const seen = new Set<string>();
  const candidates: RankedCandidate<Song>[] = [];
  const maxLen = Math.max(qqSongs.length, neSongs.length);

  for (let i = 0; i < maxLen; i++) {
    if (i < qqSongs.length) {
      const song = qqSongs[i];
      const key = getSongUniqueKey(song);
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push({
          item: song,
          score: scoreSongRelevance(
            song,
            i,
            normQuery,
            compactQuery,
            queryWantsCover
          ),
          upstreamIdx: i,
          interleaveOrder: i * 2,
        });
      }
    }
    if (i < neSongs.length) {
      const song = neSongs[i];
      const key = getSongUniqueKey(song);
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push({
          item: song,
          score: scoreSongRelevance(
            song,
            i,
            normQuery,
            compactQuery,
            queryWantsCover
          ),
          upstreamIdx: i,
          interleaveOrder: i * 2 + 1,
        });
      }
    }
  }

  return sortRankedCandidates(candidates);
}

export function rankAggregatedArtists(
  qqArtists: ArtistRef[],
  neArtists: ArtistRef[],
  keyword: string,
  options?: {
    qqSongs?: Song[];
    neSongs?: Song[];
    extraCorpusSongs?: Song[];
  }
): ArtistRef[] {
  const normQuery = normalizeMatchText(keyword);
  const compactQuery = compactMatchText(keyword);
  const queryWantsCover = QUERY_COVER_INTENT_PATTERN.test(keyword);

  const qqSongs = options?.qqSongs ?? [];
  const neSongs = options?.neSongs ?? [];
  const extraSongs = options?.extraCorpusSongs ?? [];

  const effectiveQqArtists = augmentMissingDominantArtistsForPlatform(
    qqArtists,
    qqSongs,
    'qq',
    normQuery,
    compactQuery,
    queryWantsCover
  );
  const effectiveNeArtists = augmentMissingDominantArtistsForPlatform(
    neArtists,
    neSongs,
    'netease',
    normQuery,
    compactQuery,
    queryWantsCover
  );

  const corpusLists: (readonly Song[])[] = [];
  if (qqSongs.length > 0) corpusLists.push(qqSongs);
  if (neSongs.length > 0) corpusLists.push(neSongs);
  if (extraSongs.length > 0 && qqSongs.length === 0 && neSongs.length === 0) {
    // Split extraSongs by platform so each platform keeps its own rank decay
    const exQq = extraSongs.filter((s) => resolvePlatform(s.platform) === 'qq');
    const exNe = extraSongs.filter(
      (s) => resolvePlatform(s.platform) === 'netease'
    );
    if (exQq.length > 0) corpusLists.push(exQq);
    if (exNe.length > 0) corpusLists.push(exNe);
  }

  const consensus = buildSongCorpusConsensus(corpusLists, queryWantsCover);

  const seen = new Set<string>();
  const candidates: RankedCandidate<ArtistRef>[] = [];
  const maxLen = Math.max(effectiveQqArtists.length, effectiveNeArtists.length);

  for (let i = 0; i < maxLen; i++) {
    if (i < effectiveQqArtists.length) {
      const artist = effectiveQqArtists[i];
      const key = `${resolvePlatform(artist.platform ?? 'qq')}:${(
        artist.mid ||
        String(artist.id || '') ||
        artist.name
      ).toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push({
          item: artist,
          score: scoreArtistRelevance(
            artist,
            i,
            normQuery,
            compactQuery,
            consensus
          ),
          upstreamIdx: i,
          interleaveOrder: i * 2,
        });
      }
    }
    if (i < effectiveNeArtists.length) {
      const artist = effectiveNeArtists[i];
      const key = `${resolvePlatform(artist.platform ?? 'netease')}:${(
        artist.mid ||
        String(artist.id || '') ||
        artist.name
      ).toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push({
          item: artist,
          score: scoreArtistRelevance(
            artist,
            i,
            normQuery,
            compactQuery,
            consensus
          ),
          upstreamIdx: i,
          interleaveOrder: i * 2 + 1,
        });
      }
    }
  }

  return sortRankedCandidates(candidates);
}

export function rankSinglePlatformArtists(
  artists: ArtistRef[],
  songs: Song[],
  keyword: string,
  platform: MusicPlatform
): ArtistRef[] {
  return platform === 'qq'
    ? rankAggregatedArtists(artists, [], keyword, { qqSongs: songs })
    : rankAggregatedArtists([], artists, keyword, { neSongs: songs });
}

export function rankAggregatedAlbums(
  qqAlbums: AlbumSummary[],
  neAlbums: AlbumSummary[],
  keyword: string
): AlbumSummary[] {
  const normQuery = normalizeMatchText(keyword);
  const compactQuery = compactMatchText(keyword);
  const seen = new Set<string>();
  const candidates: RankedCandidate<AlbumSummary>[] = [];
  const maxLen = Math.max(qqAlbums.length, neAlbums.length);

  const scoreAlbum = (album: AlbumSummary, upstreamIdx: number): number => {
    let score = Math.max(0, 30 - upstreamIdx * 1.3);
    const normTitle = normalizeMatchText(album.title);
    const compactTitle = compactMatchText(album.title);
    if (
      compactQuery &&
      (normTitle === normQuery || compactTitle === compactQuery)
    ) {
      score += 75;
    } else if (
      compactQuery &&
      (normTitle.startsWith(normQuery) || compactTitle.startsWith(compactQuery))
    ) {
      score += 20;
    } else if (
      compactQuery &&
      (normTitle.includes(normQuery) || compactTitle.includes(compactQuery))
    ) {
      score += 10;
    }
    const { dualHit, exactCombo } = evaluateTitleArtistDualHit(
      album.title,
      album.artistName ? [album.artistName] : [],
      album.artistName || '',
      normQuery,
      compactQuery
    );
    if (dualHit) {
      score += 36 + (exactCombo ? 16 : 0);
    } else if (album.artistName) {
      const m = evaluateArtistQueryMatch(
        buildArtistMatchProfile({ name: album.artistName }),
        normQuery,
        compactQuery
      );
      if (m.tier === 'exact_primary') score += 22;
      else if (m.tier === 'exact_alias') score += 18;
    }
    return score;
  };

  for (let i = 0; i < maxLen; i++) {
    if (i < qqAlbums.length) {
      const album = qqAlbums[i];
      const key = `${resolvePlatform(album.platform)}:${album.mid || album.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push({
          item: album,
          score: scoreAlbum(album, i),
          upstreamIdx: i,
          interleaveOrder: i * 2,
        });
      }
    }
    if (i < neAlbums.length) {
      const album = neAlbums[i];
      const key = `${resolvePlatform(album.platform)}:${album.mid || album.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push({
          item: album,
          score: scoreAlbum(album, i),
          upstreamIdx: i,
          interleaveOrder: i * 2 + 1,
        });
      }
    }
  }

  return sortRankedCandidates(candidates);
}

export function rankAggregatedPlaylists(
  qqPlaylists: PlaylistSummary[],
  nePlaylists: PlaylistSummary[],
  keyword: string
): PlaylistSummary[] {
  const normQuery = normalizeMatchText(keyword);
  const compactQuery = compactMatchText(keyword);
  const seen = new Set<string>();
  const candidates: RankedCandidate<PlaylistSummary>[] = [];
  const maxLen = Math.max(qqPlaylists.length, nePlaylists.length);

  const scorePlaylist = (pl: PlaylistSummary, upstreamIdx: number): number => {
    let score = Math.max(0, 30 - upstreamIdx * 1.25);
    const normTitle = normalizeMatchText(pl.title);
    const compactTitle = compactMatchText(pl.title);
    if (
      compactQuery &&
      (normTitle === normQuery || compactTitle === compactQuery)
    ) {
      score += 48;
    } else if (
      compactQuery &&
      (normTitle.startsWith(normQuery) || compactTitle.startsWith(compactQuery))
    ) {
      score += 20;
    } else if (
      compactQuery &&
      (normTitle.includes(normQuery) || compactTitle.includes(compactQuery))
    ) {
      score += 10;
    }
    return score;
  };

  for (let i = 0; i < maxLen; i++) {
    if (i < qqPlaylists.length) {
      const pl = qqPlaylists[i];
      const key = `${resolvePlatform(pl.platform)}:${pl.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push({
          item: pl,
          score: scorePlaylist(pl, i),
          upstreamIdx: i,
          interleaveOrder: i * 2,
        });
      }
    }
    if (i < nePlaylists.length) {
      const pl = nePlaylists[i];
      const key = `${resolvePlatform(pl.platform)}:${pl.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push({
          item: pl,
          score: scorePlaylist(pl, i),
          upstreamIdx: i,
          interleaveOrder: i * 2 + 1,
        });
      }
    }
  }

  return sortRankedCandidates(candidates);
}

export function rankAggregatedResults(params: {
  qqSongs: Song[];
  neSongs: Song[];
  qqPlaylists: PlaylistSummary[];
  nePlaylists: PlaylistSummary[];
  qqAlbums: AlbumSummary[];
  neAlbums: AlbumSummary[];
  qqArtists: ArtistRef[];
  neArtists: ArtistRef[];
  keyword: string;
  extraCorpusSongs?: Song[];
}): Pick<SearchResult, 'songs' | 'playlists' | 'albums' | 'artists'> {
  return {
    songs: rankAggregatedSongs(params.qqSongs, params.neSongs, params.keyword),
    playlists: rankAggregatedPlaylists(
      params.qqPlaylists,
      params.nePlaylists,
      params.keyword
    ),
    albums: rankAggregatedAlbums(
      params.qqAlbums,
      params.neAlbums,
      params.keyword
    ),
    artists: rankAggregatedArtists(
      params.qqArtists,
      params.neArtists,
      params.keyword,
      {
        qqSongs: params.qqSongs,
        neSongs: params.neSongs,
        extraCorpusSongs: params.extraCorpusSongs,
      }
    ),
  };
}

/**
 * Strictly verify whether a song is performed by the given artist.
 * Matches either exact platform + mid/id OR strict normalized primary/canonical identity
 * (never loose substring checks that could confuse "JAY" with "Jay Chou" or "Jay Rock").
 */
export function isSongPerformedByArtist(
  song: Song,
  artist: ArtistRef,
  artistProfile?: ArtistMatchProfile
): boolean {
  const profile = artistProfile ?? buildArtistMatchProfile(artist);
  const artistPlatform = resolvePlatform(artist.platform);
  const songPlatform = resolvePlatform(song.platform);
  const cleanArtistMid = (artist.mid ?? '').trim().toLowerCase();

  if (songPlatform === artistPlatform) {
    for (const sa of song.artists ?? []) {
      const saMid = (sa.mid ?? '').trim().toLowerCase();
      if (cleanArtistMid && saMid && cleanArtistMid === saMid) {
        return true;
      }
      if (artist.id > 0 && sa.id > 0 && artist.id === sa.id) {
        return true;
      }
    }
  }

  for (const sa of song.artists ?? []) {
    if (!sa.name?.trim()) continue;
    const saProfile = buildArtistMatchProfile(sa);
    for (const k of saProfile.strictIdentityKeys) {
      if (profile.strictIdentityKeys.has(k)) {
        return true;
      }
    }
  }

  if (!song.artists || song.artists.length === 0) {
    for (const name of splitArtistTextFallback(song.artistText || '')) {
      const saProfile = buildArtistMatchProfile({ name });
      for (const k of saProfile.strictIdentityKeys) {
        if (profile.strictIdentityKeys.has(k)) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Find the highest-ranked eligible song strictly verified to belong to `artist`.
 * Returns `null` when no song belongs to this artist — NEVER falls back to `eligibleSongs[0]`.
 */
export function findArtistRepresentativeSong(
  artist: ArtistRef,
  eligibleSongs: readonly Song[]
): Song | null {
  if (eligibleSongs.length === 0) return null;
  const profile = buildArtistMatchProfile(artist);
  const artistPlatform = resolvePlatform(artist.platform);
  const cleanArtistMid = (artist.mid ?? '').trim().toLowerCase();

  // Pass 1: same-platform exact mid/id match
  for (const song of eligibleSongs) {
    if (resolvePlatform(song.platform) !== artistPlatform) continue;
    for (const sa of song.artists ?? []) {
      const saMid = (sa.mid ?? '').trim().toLowerCase();
      if (
        (cleanArtistMid && saMid && cleanArtistMid === saMid) ||
        (artist.id > 0 && sa.id > 0 && artist.id === sa.id)
      ) {
        return song;
      }
    }
  }

  // Pass 2: same-platform strict identity match
  for (const song of eligibleSongs) {
    if (resolvePlatform(song.platform) !== artistPlatform) continue;
    if (isSongPerformedByArtist(song, artist, profile)) {
      return song;
    }
  }

  // Pass 3: cross-platform strict identity match (same verified artist on the other platform)
  for (const song of eligibleSongs) {
    if (resolvePlatform(song.platform) === artistPlatform) continue;
    if (isSongPerformedByArtist(song, artist, profile)) {
      return song;
    }
  }

  return null;
}

export function findAlbumRepresentativeSong(
  album: AlbumSummary,
  eligibleSongs: readonly Song[]
): Song | null {
  if (eligibleSongs.length === 0) return null;
  const albumPlatform = resolvePlatform(album.platform);
  const cleanAlbMid = (album.mid ?? '').trim().toLowerCase();
  const compactTitle = compactMatchText(album.title);
  const compactBaseTitle = compactMatchText(
    stripParentheticalSuffix(album.title)
  );

  // Pass 1: same-platform exact mid/id match
  for (const song of eligibleSongs) {
    if (resolvePlatform(song.platform) !== albumPlatform) continue;
    const sAlbMid = (song.album?.mid ?? '').trim().toLowerCase();
    if (
      (cleanAlbMid && sAlbMid && cleanAlbMid === sAlbMid) ||
      (album.id > 0 && (song.album?.id ?? 0) > 0 && album.id === song.album.id)
    ) {
      return song;
    }
  }

  // Pass 2: exact normalized album name match (strictly verified, never steals unrelated songs)
  if (compactTitle) {
    for (const song of eligibleSongs) {
      const sCompact = compactMatchText(song.album?.name || '');
      const sBase = compactMatchText(
        stripParentheticalSuffix(song.album?.name || '')
      );
      if (
        sCompact === compactTitle ||
        (compactBaseTitle && sBase && sBase === compactBaseTitle)
      ) {
        return song;
      }
    }
  }

  return null;
}

export type TopMatchCandidate =
  | {
      kind: 'song';
      categoryLabel: string;
      song: Song;
      platform: MusicPlatform;
    }
  | {
      kind: 'artist';
      categoryLabel: string;
      artist: ArtistRef;
      platform: MusicPlatform;
      representativeSong: Song | null;
    }
  | {
      kind: 'album';
      categoryLabel: string;
      album: AlbumSummary;
      platform: MusicPlatform;
      representativeSong: Song | null;
    };

export interface ResolveTopMatchParams {
  keyword: string;
  songs: Song[];
  artists: ArtistRef[];
  albums: AlbumSummary[];
  /** Optional per-platform song lists for unbiased rank-decay consensus */
  qqSongs?: Song[];
  neSongs?: Song[];
}

export function resolveTopMatchCandidate(
  params: ResolveTopMatchParams
): TopMatchCandidate | null {
  const activeQuery = params.keyword.trim();
  if (!activeQuery) return null;

  const normQ = normalizeMatchText(activeQuery);
  const compactQ = compactMatchText(activeQuery);
  if (!compactQ) return null;

  const queryWantsCover = QUERY_COVER_INTENT_PATTERN.test(activeQuery);
  const eligibleSongs = params.songs.filter(
    (s) => queryWantsCover || !isAccompanimentOrCover(s)
  );

  const corpusLists: (readonly Song[])[] = [];
  if (params.qqSongs && params.qqSongs.length > 0) {
    corpusLists.push(params.qqSongs);
  }
  if (params.neSongs && params.neSongs.length > 0) {
    corpusLists.push(params.neSongs);
  }
  if (corpusLists.length === 0 && params.songs.length > 0) {
    const qqPart = params.songs.filter(
      (s) => resolvePlatform(s.platform) === 'qq'
    );
    const nePart = params.songs.filter(
      (s) => resolvePlatform(s.platform) === 'netease'
    );
    if (qqPart.length > 0) corpusLists.push(qqPart);
    if (nePart.length > 0) corpusLists.push(nePart);
  }
  const consensus = buildSongCorpusConsensus(corpusLists, queryWantsCover);

  // 1. High-confidence Title + Artist Dual Hit song (e.g. "周杰伦 晴天", "Jay 晴天")
  for (const song of eligibleSongs.slice(0, 8)) {
    const { dualHit } = evaluateTitleArtistDualHit(
      song.title,
      (song.artists ?? []).map((a) => a.name),
      song.artistText || '',
      normQ,
      compactQ,
      song.artists
    );
    if (dualHit) {
      return {
        kind: 'song',
        categoryLabel: '单曲',
        song,
        platform: resolvePlatform(song.platform),
      };
    }
  }

  // Locate exact song title candidate in top 6 eligible songs (used for conflict resolution too)
  const exactSongIdx = eligibleSongs.slice(0, 6).findIndex((s) => {
    const normT = normalizeMatchText(s.title);
    const compactT = compactMatchText(s.title);
    return normT === normQ || compactT === compactQ;
  });
  const exactSong = exactSongIdx >= 0 ? eligibleSongs[exactSongIdx] : null;

  // 2. High-Confidence Corpus-Backed Artist Match
  // Supports exact primary name, exact/known alias ("JAY" -> 周杰伦, "Eason" -> 陈奕迅),
  // alias first-word ("Hins" -> 张敬轩 (Hins Cheung)), and dominant primary first-word ("Taylor" -> Taylor Swift).
  for (const artist of params.artists.slice(0, 8)) {
    const profile = buildArtistMatchProfile(artist);
    const match = evaluateArtistQueryMatch(profile, normQ, compactQ);
    if (match.tier === 'none' || match.tier === 'contains' || match.tier === 'prefix') {
      continue;
    }

    const stats = getArtistCorpusStats(artist, profile, consensus);
    const isStrongCorpusArtist =
      (match.tier === 'exact_primary' ||
        match.tier === 'exact_alias' ||
        match.tier === 'alias_word_prefix') &&
      (stats.songCount >= 2 ||
        (stats.songCount >= 1 && (stats.bestRank <= 3 || stats.share >= 0.12)));

    const isDominantPrimaryFirstWord =
      match.tier === 'primary_word_prefix' &&
      stats.songCount >= 3 &&
      stats.share >= 0.3;

    if (!isStrongCorpusArtist && !isDominantPrimaryFirstWord) {
      continue;
    }

    // If an exact song title hit sits in top 3 and belongs to a DIFFERENT artist,
    // and this artist does NOT dominate the corpus, let the exact song win!
    if (
      exactSong &&
      exactSongIdx <= 2 &&
      !isSongPerformedByArtist(exactSong, artist, profile) &&
      stats.share < 0.25 &&
      stats.songCount < 3
    ) {
      continue;
    }

    return {
      kind: 'artist',
      categoryLabel: '歌手',
      artist,
      platform: resolvePlatform(artist.platform),
      representativeSong: findArtistRepresentativeSong(artist, eligibleSongs),
    };
  }

  // 3. Exact Song Title Match (e.g. "晴天", "起风了", "Lemon")
  if (exactSong) {
    return {
      kind: 'song',
      categoryLabel: '单曲',
      song: exactSong,
      platform: resolvePlatform(exactSong.platform),
    };
  }

  // 4. Exact Primary / Alias Artist Match even without corpus songs (e.g. niche/indie artist search)
  // Strictly verifies representativeSong (returns null rather than stealing eligibleSongs[0]).
  const fallbackArtist = params.artists.slice(0, 6).find((artist) => {
    const profile = buildArtistMatchProfile(artist);
    const match = evaluateArtistQueryMatch(profile, normQ, compactQ);
    return match.tier === 'exact_primary' || match.tier === 'exact_alias';
  });
  if (fallbackArtist) {
    return {
      kind: 'artist',
      categoryLabel: '歌手',
      artist: fallbackArtist,
      platform: resolvePlatform(fallbackArtist.platform),
      representativeSong: findArtistRepresentativeSong(
        fallbackArtist,
        eligibleSongs
      ),
    };
  }

  // 5. Exact Album Title Match (e.g. "叶惠美", "范特西")
  const exactAlbum = params.albums.slice(0, 6).find((alb) => {
    const normT = normalizeMatchText(alb.title);
    const compactT = compactMatchText(alb.title);
    return normT === normQ || compactT === compactQ;
  });
  if (exactAlbum) {
    return {
      kind: 'album',
      categoryLabel: '专辑',
      album: exactAlbum,
      platform: resolvePlatform(exactAlbum.platform),
      representativeSong: findAlbumRepresentativeSong(exactAlbum, eligibleSongs),
    };
  }

  // 6. Stripped base-title high-confidence song match (e.g. "晴天 (Live)")
  const baseSong = eligibleSongs.slice(0, 4).find((s, idx) => {
    const compactBase = compactMatchText(stripParentheticalSuffix(s.title));
    if (!compactBase || compactBase !== compactQ) return false;
    return scoreSongRelevance(s, idx, normQ, compactQ, queryWantsCover) >= 56;
  });
  if (baseSong) {
    return {
      kind: 'song',
      categoryLabel: '代表作',
      song: baseSong,
      platform: resolvePlatform(baseSong.platform),
    };
  }

  return null;
}
