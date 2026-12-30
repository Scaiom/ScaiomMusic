import type { LyricLine, LyricWord, ParsedLyrics } from '../types/music';

/**
 * Lyric content filtering mode.
 * - `'explicit'` (default): original lyrics untouched verbatim.
 * - `'clean'`: render-layer non-destructive profanity masking.
 */
export type LyricContentMode = 'explicit' | 'clean';

interface MaskRange {
  start: number;
  end: number;
}

/**
 * English profanity word stems & common inflections (plural, past, progressive, comparative, compounds).
 * Always wrapped in strict word boundaries (`\b`) so substrings inside normal words
 * (e.g. classic, pass, glass, assume, Scunthorpe, title, hello, cocktail, Dickens) are NEVER touched.
 */
const ENGLISH_PROFANITY_PARTS: readonly string[] = [
  // fuck family (compounds first)
  'm(?:o|u)th(?:er|a)fu+ck(?:ers?|as?|ings?|in|ed)?',
  '(?:cluster|mind)fu+ck(?:ers?|ings?|ed|s)?',
  'fu+ck(?:ers?|as?|ings?|in|ed|s|heads?|faces?|boys?|bois?|wits?|tards?|ups?|off)?',
  'fuk(?:ers?|ing|in|ed|s)?',
  // shit family
  '(?:bull|horse|dip|ape|bat|chicken|dog|jack)shi+t(?:ters?|ting|ted|s)?',
  'shi+t(?:heads?|holes?|shows?|storms?|loads?|faced|posts?|talk(?:ing)?|ters?|ting|tin|ted|tier|tiest|ty|s|e)?',
  // bitch family
  'sonofabi+tch',
  'bi+tch(?:ass|boy|made|slap|es|ed|ing|in|ier|iest|y)?',
  // ass / arse family (protected by \b against classic, pass, glass, assume, compass, bass, etc.)
  '(?:bad|dumb|jack|smart|fat|kick|head|lard)ass(?:es)?',
  'ass(?:holes?|wipes?|hats?|es)?',
  'arse(?:holes?|s)?',
  // dick / cock family (protected by \b against Dickens, predict, cocktail, peacock, etc.)
  'dick(?:heads?|bags?|faces?|weeds?|wads?|less|suckers?|s)?',
  'cock(?:suckers?|sucking|suckin|heads?|block(?:ed|ing)?|s)?',
  // cunt / pussy / twat (protected by \b against Scunthorpe, country, pussycat, etc.)
  'cu+nt(?:s|y)?',
  'puss(?:y|ies)',
  'twats?',
  // whore / slut / hoe / bastard / skank
  '(?:man|attention)?whor(?:es?|ed|ing|in|ehouse)',
  'slut(?:s|ty|tier|tiest|tish)?',
  'hoes?',
  'bastards?',
  'skank(?:s|y)?',
  // slurs
  'nigg(?:ers?|as?|az|uhs?)',
  'fag(?:gots?|gy|s)?',
  'retard(?:ed|s)?',
  'chinks?',
  'spics?',
  'kikes?',
  'wetbacks?',
  // other explicit profanity
  'piss(?:ed|es|ing|in|ers?|off)?',
  'wank(?:ers?|ing|in|s)?',
  'douche(?:bags?|s)?',
  '(?:blow|hand|rim|tit|foot)jobs?',
  '(?:jack|jerk)off',
  'cum(?:ming|min|shots?|s)?',
  'jizz(?:ed|ing)?',
  'dildos?',
  'tit(?:s|ties|ty)',
  'bollocks',
  'bugger(?:ed|ing|s)?',
  'goddamn(?:ed|it|mit)?',
];

const ENGLISH_PROFANITY_REGEX = new RegExp(
  `\\b(?:${ENGLISH_PROFANITY_PARTS.join('|')})\\b`,
  'gi'
);

/**
 * High-confidence Chinese profanity dictionary.
 * Deliberately excludes ambiguous everyday phrases (e.g. 妈妈的话, 我靠在肩上, 我擦干眼泪,
 * 我操作, 几把吉他, 傻瓜, 笨蛋, 操场, 青草, 明日你在哪) so normal lyrics are never damaged.
 */
const CHINESE_PROFANITY_TERMS: readonly string[] = [
  // 5+ chars
  '妈了个巴子',
  '泥马勒戈壁',
  // 4 chars
  '操你妈的',
  '草你妈的',
  '操他妈的',
  '草他妈的',
  '肏你妈的',
  '去你妈的',
  '去他妈的',
  '去她妈的',
  '滚你妈的',
  '滚他妈的',
  '操你大爷',
  '去你大爷',
  '操你祖宗',
  '操你全家',
  '妈了个逼',
  '草你妈逼',
  '操你妈逼',
  '去你妈逼',
  '狗娘养的',
  '王八羔子',
  '马勒戈壁',
  '日你先人',
  '屌你老母',
  '屌你老味',
  '丢你老母',
  '全家死光',
  '断子绝孙',
  // 3 chars
  '操你妈',
  '草你妈',
  '草泥马',
  '操他妈',
  '草他妈',
  '肏你妈',
  '操你娘',
  '肏你娘',
  '干你娘',
  '干你妈',
  '日你妈',
  '日你娘',
  '操你妹',
  '操你爸',
  '去你妈',
  '去他妈',
  '去她妈',
  '去尼玛',
  '操尼玛',
  '他妈的',
  '她妈的',
  '它妈的',
  '特么的',
  '他妈逼',
  '你妈逼',
  '妈个逼',
  '妈卖批',
  '尼玛逼',
  '逼崽子',
  '臭婊子',
  '绿茶婊',
  '王八蛋',
  '龟儿子',
  '龟孙子',
  '狗日的',
  '狗杂种',
  '狗东西',
  '滚犊子',
  '死全家',
  '大鸡巴',
  '小鸡巴',
  '冚家铲',
  '咸家铲',
  '含家铲',
  '老母閪',
  '死扑街',
  // 2 chars
  '操你',
  '肏你',
  '操蛋',
  '操逼',
  '草逼',
  '干逼',
  '日逼',
  '傻逼',
  '傻屄',
  '煞笔',
  '二逼',
  '牛逼',
  '装逼',
  '撕逼',
  '臭逼',
  '烂逼',
  '骚逼',
  '浪逼',
  '贱逼',
  '卧槽',
  '我槽',
  '婊子',
  '骚货',
  '贱货',
  '贱人',
  '荡妇',
  '杂种',
  '野种',
  '畜生',
  '狗屎',
  '狗屁',
  '放屁',
  '吃屎',
  '拉屎',
  '鸡巴',
  '屌你',
  '屌爆',
  '臭閪',
  '戆鸠',
  '傻鸠',
  '死妈',
  '傻缺',
  // 1-char exclusively vulgar characters
  '肏',
  '屄',
  '閪',
];

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SORTED_CHINESE_TERMS = [...CHINESE_PROFANITY_TERMS]
  .sort((a, b) => b.length - a.length)
  .map(escapeRegexLiteral);

/**
 * Context-guarded Chinese profanity rules to prevent false positives such as
 * "听妈妈的话", "听你妈的话", "我操作着方向盘", "傻boy".
 */
const CHINESE_CONTEXT_PATTERNS: readonly string[] = [
  '(?<![\\u4e00-\\u9fff])你妈的',
  '(?<![\\u4e00-\\u9fff])妈的',
  '(?<![\\u4e00-\\u9fff])我操(?![心作劳练场纵控持守办盘行])',
  '(?:傻|牛|装|撕|二)[bB](?![A-Za-z])',
];

const CHINESE_PROFANITY_REGEX = new RegExp(
  `(?:${[...SORTED_CHINESE_TERMS, ...CHINESE_CONTEXT_PATTERNS].join('|')})`,
  'g'
);

/**
 * Collect exact character ranges `[start, end)` that should be replaced with `*`.
 * - English profanity: AMLL style — preserve first & last character (keeps original casing),
 *   mask interior characters `[matchStart + 1, matchEnd - 1)`.
 * - Chinese profanity: equal-length `*` replacement across `[matchStart, matchEnd)`.
 */
function collectMaskRanges(text: string): MaskRange[] {
  const ranges: MaskRange[] = [];

  ENGLISH_PROFANITY_REGEX.lastIndex = 0;
  let enMatch: RegExpExecArray | null;
  while ((enMatch = ENGLISH_PROFANITY_REGEX.exec(text)) !== null) {
    const matched = enMatch[0];
    const start = enMatch.index;
    const end = start + matched.length;
    if (matched.length >= 3) {
      ranges.push({ start: start + 1, end: end - 1 });
    } else if (matched.length === 2) {
      ranges.push({ start: start + 1, end });
    } else if (matched.length === 1) {
      ranges.push({ start, end });
    }
  }

  CHINESE_PROFANITY_REGEX.lastIndex = 0;
  let zhMatch: RegExpExecArray | null;
  while ((zhMatch = CHINESE_PROFANITY_REGEX.exec(text)) !== null) {
    const matched = zhMatch[0];
    const start = zhMatch.index;
    const end = start + matched.length;
    if (end > start) {
      ranges.push({ start, end });
    }
  }

  return ranges;
}

/**
 * Apply mask ranges to `text`, strictly preserving string length (1:1 code-unit substitution).
 */
function applyMaskRanges(text: string, ranges: readonly MaskRange[]): string {
  if (ranges.length === 0) return text;
  const chars = text.split('');
  for (let i = 0; i < ranges.length; i++) {
    const { start, end } = ranges[i];
    const clampedStart = Math.max(0, start);
    const clampedEnd = Math.min(chars.length, end);
    for (let idx = clampedStart; idx < clampedEnd; idx++) {
      chars[idx] = '*';
    }
  }
  return chars.join('');
}

/**
 * Non-destructively censor a plain lyric or translation string.
 * In `'explicit'` mode, returns `text` verbatim.
 */
export function censorText(text: string, mode: LyricContentMode): string {
  if (mode !== 'clean' || !text) return text;
  const ranges = collectMaskRanges(text);
  if (ranges.length === 0) return text;
  return applyMaskRanges(text, ranges);
}

/**
 * Non-destructively censor a single `LyricLine` (including word-by-word syllables & translation).
 *
 * Word-by-word (KRC / QRC / TTML) safety guarantee:
 * 1. Joins `line.words` into the full line text to detect profanity spans even across split syllables
 *    (e.g. `["fu", "ck"]` -> `["f*", "*k"]`, `["mo", "ther", "fu", "cker"]` -> `["m*", "****", "**", "***r"]`).
 * 2. Slices the equal-length masked string back into each word slot so every syllable preserves
 *    its exact `startMs` and `durationMs` without breaking karaoke sweep animations.
 * 3. Never mutates the input `line` or its `words` array.
 */
export function censorLyricLine(
  line: LyricLine,
  mode: LyricContentMode
): LyricLine {
  if (mode !== 'clean') return line;

  let nextWords: LyricWord[] = line.words;
  let joinedMasked: string | null = null;
  let joinedOriginal: string | null = null;

  if (line.words.length > 0) {
    joinedOriginal = line.words.map((w) => w.text).join('');
    const wordMaskRanges = collectMaskRanges(joinedOriginal);
    if (wordMaskRanges.length > 0) {
      joinedMasked = applyMaskRanges(joinedOriginal, wordMaskRanges);
      let offset = 0;
      let anyWordChanged = false;
      const mappedWords: LyricWord[] = new Array(line.words.length);

      for (let i = 0; i < line.words.length; i++) {
        const word = line.words[i];
        const len = word.text.length;
        const maskedSlice = joinedMasked.slice(offset, offset + len);
        offset += len;

        if (maskedSlice !== word.text) {
          anyWordChanged = true;
          mappedWords[i] = {
            ...word,
            text: maskedSlice,
          };
        } else {
          mappedWords[i] = word;
        }
      }

      if (anyWordChanged) {
        nextWords = mappedWords;
      }
    }
  }

  const nextText =
    joinedOriginal !== null && line.text === joinedOriginal
      ? (joinedMasked ?? line.text)
      : censorText(line.text, mode);

  const nextTrans =
    line.trans !== undefined ? censorText(line.trans, mode) : line.trans;

  if (
    nextText === line.text &&
    nextWords === line.words &&
    nextTrans === line.trans
  ) {
    return line;
  }

  return {
    ...line,
    text: nextText,
    words: nextWords,
    trans: nextTrans,
  };
}

/**
 * Non-destructively map an entire `ParsedLyrics` payload for rendering.
 * Returns the original object reference untouched when `mode === 'explicit'` or nothing matches.
 */
export function censorParsedLyrics(
  lyrics: ParsedLyrics | null,
  mode: LyricContentMode
): ParsedLyrics | null {
  if (!lyrics || mode !== 'clean') return lyrics;

  let anyLineChanged = false;
  const nextLines = lyrics.lines.map((line) => {
    const censored = censorLyricLine(line, mode);
    if (censored !== line) anyLineChanged = true;
    return censored;
  });

  if (!anyLineChanged) return lyrics;

  return {
    ...lyrics,
    lines: nextLines,
  };
}
