import type { LyricLine, ParsedLyrics } from '../types/music';
import {
  applyMaskRanges,
  censorLyricLine,
  censorParsedLyrics,
  censorText,
} from './lyricCensor.ts';

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `[FAIL] ${message}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`
    );
  }
}

function assertDeepEqual(
  actual: unknown,
  expected: unknown,
  message: string
): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    throw new Error(
      `[FAIL] ${message}\n  expected: ${b}\n  actual:   ${a}`
    );
  }
}

export function runLyricCensorTests(): { passed: number } {
  let passed = 0;
  const test = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running lyricCensor unit tests...');

  // 1. Explicit mode is strictly a no-op
  test('explicit mode preserves text verbatim', () => {
    const sample = "Fuck this shit, motherfucker! 他妈的傻逼操你妈";
    assertEqual(censorText(sample, 'explicit'), sample, 'explicit censorText');
  });

  // 2. Core English profanity AMLL first+last masking
  test('English core profanity and inflections (AMLL style)', () => {
    const cases: Array<[string, string]> = [
      ['fuck', 'f**k'],
      ['fucking', 'f*****g'],
      ['fucked', 'f****d'],
      ['fucks', 'f***s'],
      ['fucker', 'f****r'],
      ['fuckers', 'f*****s'],
      ["fuckin'", "f****n'"],
      ['shit', 's**t'],
      ['shitting', 's******g'],
      ['shitty', 's****y'],
      ['bullshit', 'b******t'],
      ['bitch', 'b***h'],
      ['bitches', 'b*****s'],
      ['bitching', 'b******g'],
      ['ass', 'a*s'],
      ['asshole', 'a*****e'],
      ['assholes', 'a******s'],
      ['dumbass', 'd*****s'],
      ['badass', 'b****s'],
      ['motherfucker', 'm**********r'],
      ['motherfuckers', 'm***********s'],
      ['motherfucking', 'm***********g'],
      ["motherfuckin'", "m**********n'"],
      ['dick', 'd**k'],
      ['dicks', 'd***s'],
      ['dickhead', 'd******d'],
      ['cunt', 'c**t'],
      ['cunts', 'c***s'],
      ['whore', 'w***e'],
      ['whores', 'w****s'],
      ['slut', 's**t'],
      ['sluts', 's***s'],
      ['bastard', 'b*****d'],
      ['bastards', 'b******s'],
      ['nigga', 'n***a'],
      ['niggas', 'n****s'],
      ['nigger', 'n****r'],
      ['niggers', 'n*****s'],
      ['pussy', 'p***y'],
      ['cock', 'c**k'],
      ['cocksucker', 'c********r'],
      ['pissed', 'p****d'],
      ['goddamn', 'g*****n'],
      ['goddammit', 'g*******t'],
      ['WTF', 'W*F'],
      ['wtf', 'w*f'],
      ['STFU', 'S**U'],
      ['GTFO', 'G**O'],
      ['MF', 'M*'],
      ['MFs', 'M*s'],
      ['MFer', 'M**r'],
      ['MFers', 'M***s'],
      ['fuckin’', 'f****n’'],
      ['motherfuckin’', 'm**********n’'],
      ['bullshittin’', 'b*********n’'],
      ['f’ck', 'f**k'],
      ['sh’t', 's**t'],
      ['b’tch’s', 'b***h’s'],
    ];

    for (const [input, expected] of cases) {
      assertEqual(
        censorText(input, 'clean'),
        expected,
        `censorText(${JSON.stringify(input)}, 'clean')`
      );
    }
  });

  // 3. Preserves original casing & punctuation
  test('preserves original casing and punctuation', () => {
    assertEqual(censorText('Fuck', 'clean'), 'F**k', 'Title case Fuck');
    assertEqual(censorText('SHIT', 'clean'), 'S**T', 'UPPERCASE SHIT');
    assertEqual(censorText('Bitch!', 'clean'), 'B***h!', 'Capitalized with bang');
    assertEqual(
      censorText('MoThErFuCkEr', 'clean'),
      'M**********r',
      'Mixed case Motherfucker'
    );
    assertEqual(
      censorText("What the fuck?! Don't give a SHIT, bitch's game.", 'clean'),
      "What the f**k?! Don't give a S**T, b***h's game.",
      'Sentence punctuation and possessive'
    );
  });

  // 4. Strict word boundary: zero false positives on normal English words
  test('does not touch normal English words (Scunthorpe problem)', () => {
    const safeWords = [
      'classic',
      'classical',
      'pass',
      'passed',
      'passing',
      'passage',
      'passenger',
      'glass',
      'glasses',
      'hourglass',
      'assume',
      'assumed',
      'assuming',
      'assumption',
      'Scunthorpe',
      'title',
      'subtitle',
      'hello',
      'shell',
      'dwell',
      'swell',
      'hell',
      'heaven and hell',
      'cocktail',
      'peacock',
      'cockpit',
      'Hancock',
      'Dickens',
      'predict',
      'addict',
      'verdict',
      'dictionary',
      'shirt',
      'shift',
      'sheet',
      'shutter',
      'pitch',
      'witch',
      'stitch',
      'ditch',
      'switch',
      'snigger',
      'bigger',
      'trigger',
      'country',
      'county',
      'account',
      'discount',
      'cunning',
      'document',
      'cucumber',
      'cumulative',
      'succumb',
      'scum',
      'Mississippi',
      'parse',
      'sparse',
      'coarse',
      'arsenal',
      'rehearse',
      'assassin',
      'assign',
      'assist',
      'asset',
      'compass',
      'bypass',
      'embassy',
      'bass',
      'mass',
      'class',
      'grass',
      'brass',
      'shoe',
      'shoes',
      'heroes',
      'echoes',
      'pussycat',
      'entity',
      'identity',
      'attitude',
      'appetite',
      'sob',
      'sobbing',
      'whole',
      'whose',
      'whorl',
      'bastion',
      'tit for tat',
      'magna cum laude',
      'summa cum laude',
      'cum laude',
      'pussy willow',
      'pussy-willow',
      'pussy willows',
      'cock-a-doodle-doo',
      'cock a doodle doo',
      'cock-and-bull',
      'a chink in the armor',
      'chink in my armour',
      'chinks in the armor',
      'chink of light',
      'spic and span',
      'spic & span',
      'spic-and-span',
      "spic 'n' span",
      'html',
      'postmodern',
      'atmosphere',
    ];

    for (const word of safeWords) {
      assertEqual(
        censorText(word, 'clean'),
        word,
        `safe English word untouched: ${word}`
      );
    }
  });

  // 5. Chinese profanity censoring + zero false positives on everyday Chinese lyrics
  test('Chinese profanity censoring and everyday phrase safety', () => {
    assertEqual(censorText('你他妈的闭嘴', 'clean'), '你***闭嘴', '他妈的');
    assertEqual(censorText('操你妈的', 'clean'), '****', '操你妈的');
    assertEqual(censorText('草泥马别烦我', 'clean'), '***别烦我', '草泥马');
    assertEqual(censorText('真是个傻逼', 'clean'), '真是个**', '傻逼');
    assertEqual(censorText('别在这里装逼了', 'clean'), '别在这里**了', '装逼');
    assertEqual(censorText('卧槽这也太离谱', 'clean'), '**这也太离谱', '卧槽');
    assertEqual(censorText('妈的，真倒霉', 'clean'), '**，真倒霉', 'sentence-start 妈的');
    assertEqual(censorText('我操，吓我一跳', 'clean'), '**，吓我一跳', 'interjection 我操');
    assertEqual(censorText('这人真傻B', 'clean'), '这人真**', '傻B');
    assertEqual(censorText('去你的fuck啊', 'clean'), '去你的f**k啊', 'mixed Chinese + English');
    assertEqual(censorText('这TMD也太离谱了', 'clean'), '这***也太离谱了', 'TMD');
    assertEqual(censorText('tmd别烦我', 'clean'), '***别烦我', 'lowercase tmd');
    assertEqual(censorText('骂人NMSL和MLGB', 'clean'), '骂人****和****', 'NMSL & MLGB');
    assertEqual(censorText('你TM在干嘛', 'clean'), '***在干嘛', '你TM');
    assertEqual(censorText('他tm闭嘴', 'clean'), '***闭嘴', '他tm');
    assertEqual(censorText('你TMD闭嘴', 'clean'), '你***闭嘴', '你TMD');

    const safeChineseLines = [
      '听妈妈的话，别让她受伤',
      '妈妈的爱一直都在',
      '老妈的唠叨我记在心里',
      '听你妈的话早点回家',
      '妈的话我记在心里',
      '妈的笑容像春风一样',
      '妈的饭菜最香甜',
      '妈的背影和白发',
      '你妈的叮嘱别忘记',
      '你妈的唠叨都是爱',
      '我靠在你的肩膀上睡着了',
      '我擦干眼泪继续往前走',
      '我操作着方向盘穿过黑夜',
      '我操心着你的每一天',
      '我草率了没听清你的话',
      '青草地上风轻轻吹',
      '操场上奔跑的少年',
      '逼真的梦境渐渐逼近',
      '干杯敬我们干净的青春',
      '明日你在哪座城市看落日',
      '那日你转身离开没有回头',
      '翻滚的云层下摇滚不息',
      '这几把吉他陪我走过四季',
      '你这个傻瓜别再傻笑了',
      '像个傻boy一样追着风',
      '姑娘和新娘站在日光下',
      '扎西与尼玛唱起山歌',
    ];

    for (const line of safeChineseLines) {
      assertEqual(
        censorText(line, 'clean'),
        line,
        `safe Chinese line untouched: ${line}`
      );
    }
  });

  // 6. Word-by-word cross-syllable censoring preserves timestamps & exact alignment
  test('word-by-word split syllables: fu + ck -> f* + *k with preserved timestamps', () => {
    const line: LyricLine = {
      startMs: 1000,
      durationMs: 1200,
      text: "What the fuck?",
      words: [
        { startMs: 1000, durationMs: 300, text: 'What ' },
        { startMs: 1300, durationMs: 250, text: 'the ' },
        { startMs: 1550, durationMs: 300, text: 'fu' },
        { startMs: 1850, durationMs: 350, text: 'ck?' },
      ],
      trans: '搞什么鬼他妈的？',
    };

    const censored = censorLyricLine(line, 'clean');

    assertEqual(censored.text, 'What the f**k?', 'line.text censored');
    assertEqual(censored.trans, '搞什么鬼***？', 'line.trans censored');
    assertDeepEqual(
      censored.words,
      [
        { startMs: 1000, durationMs: 300, text: 'What ' },
        { startMs: 1300, durationMs: 250, text: 'the ' },
        { startMs: 1550, durationMs: 300, text: 'f*' },
        { startMs: 1850, durationMs: 350, text: '*k?' },
      ],
      'split syllable fu+ck masked while preserving timestamps'
    );
    assertEqual(
      censored.words.map((w) => w.text).join(''),
      'What the f**k?',
      'rejoined words match masked text'
    );

    // Non-destructive verification: original input untouched
    assertEqual(line.text, 'What the fuck?', 'original line.text unmutated');
    assertEqual(line.words[2].text, 'fu', 'original word[2] unmutated');
    assertEqual(line.words[3].text, 'ck?', 'original word[3] unmutated');
    assertEqual(line.trans, '搞什么鬼他妈的？', 'original trans unmutated');
  });

  test('word-by-word 4-syllable split: mo + ther + fu + cker', () => {
    const line: LyricLine = {
      startMs: 5000,
      durationMs: 900,
      text: 'Motherfucker!',
      words: [
        { startMs: 5000, durationMs: 200, text: 'Mo' },
        { startMs: 5200, durationMs: 200, text: 'ther' },
        { startMs: 5400, durationMs: 220, text: 'fu' },
        { startMs: 5620, durationMs: 280, text: 'cker!' },
      ],
    };

    const censored = censorLyricLine(line, 'clean');

    assertDeepEqual(
      censored.words,
      [
        { startMs: 5000, durationMs: 200, text: 'M*' },
        { startMs: 5200, durationMs: 200, text: '****' },
        { startMs: 5400, durationMs: 220, text: '**' },
        { startMs: 5620, durationMs: 280, text: '***r!' },
      ],
      '4-syllable split preserves casing, punctuation & timestamps'
    );
    assertEqual(
      censored.words.map((w) => w.text).join(''),
      'M**********r!',
      'rejoined 4-syllable word'
    );
  });

  test('word-by-word Chinese character split preserves timestamps', () => {
    const line: LyricLine = {
      startMs: 8000,
      durationMs: 1000,
      text: '别他妈的装逼',
      words: [
        { startMs: 8000, durationMs: 150, text: '别' },
        { startMs: 8150, durationMs: 150, text: '他' },
        { startMs: 8300, durationMs: 150, text: '妈' },
        { startMs: 8450, durationMs: 150, text: '的' },
        { startMs: 8600, durationMs: 200, text: '装' },
        { startMs: 8800, durationMs: 200, text: '逼' },
      ],
    };

    const censored = censorLyricLine(line, 'clean');
    assertEqual(censored.text, '别*****', 'Chinese line masked');
    assertDeepEqual(
      censored.words.map((w) => [w.text, w.startMs, w.durationMs]),
      [
        ['别', 8000, 150],
        ['*', 8150, 150],
        ['*', 8300, 150],
        ['*', 8450, 150],
        ['*', 8600, 200],
        ['*', 8800, 200],
      ],
      'Chinese per-char timestamps preserved'
    );
  });

  // 7. ParsedLyrics non-destructive switching Clean <-> Explicit
  test('censorParsedLyrics toggles non-destructively between clean and explicit', () => {
    const original: ParsedLyrics = {
      isWordByWord: true,
      hasTrans: true,
      hasRoma: false,
      lines: [
        {
          startMs: 0,
          durationMs: 1000,
          text: 'Classic glass pass',
          words: [
            { startMs: 0, durationMs: 300, text: 'Classic ' },
            { startMs: 300, durationMs: 350, text: 'glass ' },
            { startMs: 650, durationMs: 350, text: 'pass' },
          ],
          trans: '经典玻璃穿过',
        },
        {
          startMs: 1000,
          durationMs: 1000,
          text: 'Bullshit bitch',
          words: [
            { startMs: 1000, durationMs: 500, text: 'Bullshit ' },
            { startMs: 1500, durationMs: 500, text: 'bitch' },
          ],
          trans: '胡说八道臭婊子',
        },
      ],
    };

    const cleanView = censorParsedLyrics(original, 'clean')!;
    assertEqual(cleanView.lines[0], original.lines[0], 'clean untouched line reuses reference');
    assertEqual(cleanView.lines[1].text, 'B******t b***h', 'dirty line masked');
    assertEqual(cleanView.lines[1].trans, '胡说八道***', 'dirty trans masked');

    const backToExplicit = censorParsedLyrics(original, 'explicit')!;
    assertEqual(backToExplicit, original, 'explicit returns exact original reference');
    assertEqual(backToExplicit.lines[1].text, 'Bullshit bitch', 'original text intact');
    assertEqual(backToExplicit.lines[1].trans, '胡说八道臭婊子', 'original trans intact');
  });

  // 8. Additional edge cases: single-letter syllables, emoji surrogate pairs, LRC fallback, punctuation separators & repeated calls
  test('edge cases: single-char syllables, emoji surrogate pairs, mixed safe/dirty split & metadata preservation', () => {
    // Single-letter syllables + empty syllable
    const singleCharLine: LyricLine = {
      startMs: 12000,
      durationMs: 600,
      text: 'fuck',
      words: [
        { startMs: 12000, durationMs: 150, text: 'f' },
        { startMs: 12150, durationMs: 0, text: '' },
        { startMs: 12150, durationMs: 150, text: 'u' },
        { startMs: 12300, durationMs: 150, text: 'c' },
        { startMs: 12450, durationMs: 150, text: 'k' },
      ],
      isDuet: true,
      isBackground: true,
      roma: 'hoe fuku',
    };
    const censoredSingle = censorLyricLine(singleCharLine, 'clean');
    assertDeepEqual(
      censoredSingle.words.map((w) => [w.text, w.startMs, w.durationMs]),
      [
        ['f', 12000, 150],
        ['', 12150, 0],
        ['*', 12150, 150],
        ['*', 12300, 150],
        ['k', 12450, 150],
      ],
      'single-char + empty syllable censoring'
    );
    assertEqual(censoredSingle.isDuet, true, 'isDuet preserved');
    assertEqual(censoredSingle.isBackground, true, 'isBackground preserved');
    assertEqual(censoredSingle.roma, 'hoe fuku', 'roma untouched');

    // Emoji surrogate pairs & mixed safe/dirty split syllables
    const emojiLine: LyricLine = {
      startMs: 20000,
      durationMs: 1000,
      text: '🔥 classic fucking pass 🔥',
      words: [
        { startMs: 20000, durationMs: 400, text: '🔥 classic fu' },
        { startMs: 20400, durationMs: 600, text: 'cking pass 🔥' },
      ],
    };
    const censoredEmoji = censorLyricLine(emojiLine, 'clean');
    assertEqual(
      censoredEmoji.text,
      '🔥 classic f*****g pass 🔥',
      'emoji + safe + dirty line'
    );
    assertDeepEqual(
      censoredEmoji.words.map((w) => w.text),
      ['🔥 classic f*', '****g pass 🔥'],
      'emoji surrogate pairs do not shift mask offsets'
    );

    // Non-word-by-word LRC line (empty words array)
    const lrcLine: LyricLine = {
      startMs: 30000,
      durationMs: 2000,
      text: 'fuck/shit,bitch-ass',
      words: [],
      trans: '去你妈的狗屎',
    };
    const censoredLrc = censorLyricLine(lrcLine, 'clean');
    assertEqual(censoredLrc.text, 'f**k/s**t,b***h-a*s', 'slash/comma/hyphen separated');
    assertEqual(censoredLrc.trans, '******', 'LRC trans censored');
    assertEqual(censoredLrc.words, lrcLine.words, 'empty words reference preserved');

    // Repeated invocations stay stateless
    for (let i = 0; i < 5; i++) {
      assertEqual(censorText('fuck shit 他妈的', 'clean'), 'f**k s**t ***', `repeat #${i}`);
    }

    // UTF-16 surrogate-pair boundary safety: applyMaskRanges never splits a non-BMP code point
    const leadingEmoji = '🔥bc'; // length 4: [0..1] = 🔥, [2] = b, [3] = c
    const safeLeading = applyMaskRanges(leadingEmoji, [{ start: 1, end: 3 }]);
    assertEqual(safeLeading, '🔥*c', 'leading surrogate pair never split at start=1');
    assertEqual(safeLeading.length, leadingEmoji.length, 'preserves exact UTF-16 length');

    const trailingEmoji = 'ab🔥'; // length 4: [0] = a, [1] = b, [2..3] = 🔥
    const safeTrailing = applyMaskRanges(trailingEmoji, [{ start: 1, end: 3 }]);
    assertEqual(safeTrailing, 'a*🔥', 'trailing surrogate pair never split at end=3');
    assertEqual(safeTrailing.length, trailingEmoji.length, 'preserves exact UTF-16 length');
  });

  console.log(`All ${passed} lyricCensor tests passed!`);
  return { passed };
}

// Auto-execute when invoked directly via `node src/utils/lyricCensor.test.ts`
const isBrowser = typeof window !== 'undefined';
if (!isBrowser) {
  runLyricCensorTests();
}
