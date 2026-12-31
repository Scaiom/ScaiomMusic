import type {
  LyricLine,
  LyricMotionStyle,
  LyricStyle,
  ParsedLyrics,
} from '../types/music';
import {
  AMLL_BEZ_IN,
  AMLL_BEZ_OUT,
  CSS_EASE_OUT,
  LYRIC_MOTION,
  LYRIC_MOTION_PROFILES,
  amllEmpEasing,
  buildLrcSweepGradient,
  buildPaddedWordMaskSweepSpec,
  buildWordMaskSweepSpec,
  calculateAmllEmphasizeParams,
  computeCascadeDelaySec,
  computeDampingRatio,
  computeEffectiveWordDurationMs,
  computeInterludes,
  computeLrcSweepBgPosPct,
  computePaddedWordMaskPosPct,
  cubicBezier,
  evaluateAmllCharEmphasizePose,
  evaluateAmllWordFloatYEm,
  evaluateElasticWordLift,
  evaluateInkHandwriteWordKinematics,
  evaluateJellyWordKinematics,
  findEffectiveLastWordIndex,
  getAdaptiveLineSpring,
  getLineEndMs,
  getLyricMotionProfile,
  resolveLyricCursorWithPreAdvance,
  shouldEmphasizeAmll,
  splitWordIntoAmllChars,
  stepKineticSpring,
  stepLineSpring,
  stepScaleSpring,
  type KineticSpringState,
  type LineSpringState,
  type ScaleSpringState,
} from './lyricMotion.ts';
import {
  LYRIC_OFFSETS_LRU_LIMIT,
  LYRIC_OFFSETS_STORAGE_KEY,
  MAX_LYRIC_OFFSET_MS,
  MAX_OFFSETS_SERIALIZED_BYTES,
  MAX_OFFSET_KEY_LEN,
  MIN_LYRIC_OFFSET_MS,
  clampLyricOffsetMs,
  clearSongLyricOffsetMs,
  formatLyricOffsetLabel,
  getSongLyricOffsetKey,
  getSongLyricOffsetMs,
  getLyricToolUiSnapshot,
  hasSearchableLyricLines,
  hasTimedLyricLines,
  isInstrumentalPlaceholderLyrics,
  listStoredLyricOffsets,
  openLyricSearch,
  resetLyricToolUi,
  setLyricAlignMode,
  setSongLyricOffsetMs,
  subscribeLyricToolUi,
  type LyricOffsetStorageLike,
} from './lyricOffsets.ts';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`[FAIL] ${message}`);
  }
}

function assertNear(
  actual: number,
  expected: number,
  eps: number,
  label: string
): void {
  if (!(Math.abs(actual - expected) <= eps)) {
    throw new Error(
      `[FAIL] ${label}: expected ${expected.toFixed(6)} ± ${eps}, got ${actual.toFixed(6)}`
    );
  }
}

function assertInRange(
  val: number,
  min: number,
  max: number,
  label: string
): void {
  if (!(val >= min && val <= max)) {
    throw new Error(
      `[FAIL] ${label}: expected [${min}, ${max}], got ${val.toFixed(4)}`
    );
  }
}

function simulateLineStep(
  motionStyle: LyricMotionStyle,
  initialY: number,
  fps: number,
  intervalMs?: number
): { maxOvershootPct: number; settledSec: number; finalY: number } {
  const policy = getAdaptiveLineSpring(intervalMs, motionStyle);
  const state: LineSpringState = {
    y: initialY,
    v: 0,
    delaySec: 0,
    mass: policy.mass,
    stiffness: policy.stiffness,
    damping: policy.damping,
  };
  const dt = 1 / fps;
  let minY = initialY;
  let settledSec = 5;
  for (let i = 1; i <= fps * 5; i++) {
    const active = stepLineSpring(state, dt);
    if (state.y < minY) minY = state.y;
    if (!active) {
      settledSec = i * dt;
      break;
    }
  }
  const maxOvershootPct =
    initialY > 0 ? Math.max(0, (-minY / initialY) * 100) : 0;
  return { maxOvershootPct, settledSec, finalY: state.y };
}

export function runLyricMotionTests(): { passed: number } {
  let passed = 0;
  const test = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log(
    'Running lyricMotion 6-style physics, tail-protection & official AMLL 1:1 long-note unit tests...'
  );

  test('all 6 motion styles expose calibrated damping ratios ζ, AMLL multipliers & safe configs', () => {
    const amll = getLyricMotionProfile('amll-spring');
    assertInRange(
      computeDampingRatio(amll.slowMass, amll.slowStiffness, amll.slowDamping),
      0.7,
      0.74,
      'amll-spring slow ζ (velvet golden range)'
    );
    assertInRange(
      computeDampingRatio(amll.fastMass, amll.fastStiffness, amll.fastDamping),
      0.74,
      0.78,
      'amll-spring fast ζ (velvet golden range)'
    );
    assertInRange(
      computeDampingRatio(
        amll.scaleMass,
        amll.scaleStiffness,
        amll.scaleDamping
      ),
      0.66,
      0.71,
      'amll-spring scale ζ'
    );
    assert(
      amll.scaleEntryVelocityKick === 0,
      'amll-spring removes aggressive scale kick'
    );
    assertInRange(amll.staggerSlowBaseMs, 58, 66, 'amll-spring slow stagger');
    assertInRange(amll.staggerFastBaseMs, 44, 52, 'amll-spring fast stagger');
    assertNear(amll.wordFloatLiftEm, 0.05, 1e-9, 'amll-spring exact 0.05em float');
    assertNear(
      amll.bgWordFloatLiftEm,
      0.1,
      1e-9,
      'amll-spring exact 0.10em bg float'
    );
    assert(
      amll.amllScaleMul === 1.0 &&
        amll.amllFloatMul === 1.0 &&
        amll.amllGlowMul === 1.0,
      'amll-spring uses 1.0x official AMLL multipliers'
    );

    const silky = getLyricMotionProfile('silky-fluid');
    assertInRange(
      computeDampingRatio(
        silky.slowMass,
        silky.slowStiffness,
        silky.slowDamping
      ),
      0.94,
      0.99,
      'silky-fluid slow ζ'
    );
    assertInRange(silky.staggerSlowBaseMs, 18, 28, 'silky-fluid stagger');
    assertInRange(
      silky.wordFloatLiftEm,
      0.048,
      0.062,
      'silky-fluid graceful visible word lift'
    );
    assert(
      silky.amllScaleMul === 0.72 &&
        silky.amllFloatMul === 0.78 &&
        silky.amllGlowMul === 0.85,
      'silky-fluid AMLL softened multipliers (0.72 / 0.78 / 0.85)'
    );

    const jelly = getLyricMotionProfile('jelly-bounce');
    assertInRange(
      computeDampingRatio(
        jelly.slowMass,
        jelly.slowStiffness,
        jelly.slowDamping
      ),
      0.55,
      0.59,
      'jelly-bounce slow ζ (collision-free bounce floor)'
    );
    assertInRange(
      computeDampingRatio(
        jelly.fastMass,
        jelly.fastStiffness,
        jelly.fastDamping
      ),
      0.55,
      0.59,
      'jelly-bounce fast ζ (collision-free bounce floor)'
    );
    assertInRange(
      computeDampingRatio(
        jelly.scaleMass,
        jelly.scaleStiffness,
        jelly.scaleDamping
      ),
      0.55,
      0.6,
      'jelly-bounce scale ζ'
    );
    assert(
      jelly.scaleEntryVelocityKick <= 0.16,
      'jelly-bounce moderate safe scale kick'
    );
    assertInRange(
      jelly.wordFloatLiftEm,
      0.11,
      0.13,
      'jelly-bounce safe word lift'
    );
    assert(
      jelly.amllScaleMul === 1.18 &&
        jelly.amllFloatMul === 1.25 &&
        jelly.amllGlowMul === 1.08,
      'jelly-bounce AMLL lively multipliers (1.18 / 1.25 / 1.08)'
    );

    const cinema = getLyricMotionProfile('cinema-focus');
    assertInRange(
      computeDampingRatio(
        cinema.slowMass,
        cinema.slowStiffness,
        cinema.slowDamping
      ),
      1.0,
      1.08,
      'cinema-focus slow ζ'
    );
    assertNear(
      cinema.wordFloatLiftEm,
      amll.wordFloatLiftEm,
      1e-9,
      'cinema-focus matches amll-spring 0.05em word float'
    );
    assertNear(
      cinema.bgWordFloatLiftEm,
      amll.bgWordFloatLiftEm,
      1e-9,
      'cinema-focus matches amll-spring 0.10em bg word float'
    );
    assert(
      cinema.wordFloatMinMs === amll.wordFloatMinMs,
      'cinema-focus matches amll-spring 1000ms word float duration floor'
    );
    assert(
      cinema.amllScaleMul === 1.0 &&
        cinema.amllFloatMul === 1.0 &&
        cinema.amllGlowMul === 1.0,
      'cinema-focus matches amll-spring 1.0x official AMLL multipliers'
    );
    assert(
      cinema.maskAngleDeg === amll.maskAngleDeg &&
        cinema.maskFeatherScale === amll.maskFeatherScale,
      'cinema-focus matches amll-spring 90deg mask & 1.0 feather scale'
    );
    assertNear(
      cinema.focusRackBlurPx,
      2.2,
      1e-9,
      'cinema-focus true 2.2px short-distance rack-focus pull'
    );
    assertInRange(
      cinema.focusRackDurationMs,
      360,
      480,
      'cinema-focus rack-focus pull duration'
    );
    assertNear(
      cinema.focusDollyStartScale ?? 0,
      0.98,
      1e-9,
      'cinema-focus slow dolly start scale 0.98'
    );
    assertNear(
      cinema.focusDollyEndScale ?? 0,
      1.015,
      1e-9,
      'cinema-focus slow dolly end scale 1.015'
    );
    assertInRange(
      cinema.blurMultiplier,
      1.12,
      1.24,
      'cinema-focus refined bokeh multiplier'
    );
    assertInRange(
      cinema.filterTransitionMs,
      480,
      560,
      'cinema-focus crisp filter transition'
    );

    const kinetic = getLyricMotionProfile('kinetic-slide');
    assertInRange(
      kinetic.kineticSlidePx,
      10,
      16,
      'kinetic-slide safe inward travel'
    );
    assert(
      kinetic.kineticSkewDeg === 0,
      'kinetic-slide strictly zero skewX distortion'
    );
    assert(
      kinetic.amllScaleMul === 0.92 &&
        kinetic.amllFloatMul === 0.9 &&
        kinetic.amllGlowMul === 0.95,
      'kinetic-slide AMLL crisp multipliers (0.92 / 0.90 / 0.95)'
    );

    const ink = getLyricMotionProfile('ink-handwrite');
    assertInRange(
      computeDampingRatio(ink.slowMass, ink.slowStiffness, ink.slowDamping),
      0.9,
      0.96,
      'ink-handwrite gentle scroll ζ'
    );
    assert(ink.maskAngleDeg === 108, 'ink-handwrite 108deg oblique nib');
    assert(
      ink.unsungAlphaOverride === 0.19,
      'ink-handwrite balanced 0.19 draft alpha'
    );
    assert(
      ink.amllScaleMul === 0 && ink.amllFloatMul === 0 && ink.amllGlowMul > 0,
      'ink-handwrite preserves unbroken whole-word stroke with soft ink emphasize glow'
    );
  });

  test('step-response simulation verifies poised overshoot bands & 60Hz/120Hz frame-rate invariance', () => {
    const amll60 = simulateLineStep('amll-spring', 100, 60);
    const amll120 = simulateLineStep('amll-spring', 100, 120);
    assertInRange(
      amll60.maxOvershootPct,
      2.3,
      4.5,
      'amll-spring slow velvet overshoot %'
    );
    assert(
      Math.abs(amll60.maxOvershootPct - amll120.maxOvershootPct) < 0.35,
      'amll-spring 60Hz vs 120Hz overshoot consistency'
    );
    assert(
      amll60.finalY === 0 && amll120.finalY === 0,
      'amll-spring settles to 0'
    );

    const amllFast = simulateLineStep('amll-spring', 100, 120, 1100);
    assertInRange(
      amllFast.maxOvershootPct,
      1.8,
      3.5,
      'amll-spring fast velvet overshoot %'
    );

    const silky = simulateLineStep('silky-fluid', 100, 120);
    assertInRange(silky.maxOvershootPct, 0, 0.1, 'silky-fluid zero overshoot');
    assert(silky.finalY === 0, 'silky-fluid settles to 0');

    const jelly = simulateLineStep('jelly-bounce', 100, 120);
    assertInRange(
      jelly.maxOvershootPct,
      9.5,
      13.2,
      'jelly-bounce collision-free Q-bounce %'
    );
    assert(jelly.finalY === 0, 'jelly-bounce settles to 0');

    const cinema = simulateLineStep('cinema-focus', 100, 120);
    assertInRange(
      cinema.maxOvershootPct,
      0,
      0.05,
      'cinema-focus zero overshoot'
    );
    assert(
      cinema.settledSec > silky.settledSec * 0.9,
      'cinema-focus unhurried glide'
    );

    const ink = simulateLineStep('ink-handwrite', 100, 120);
    assertInRange(ink.maxOvershootPct, 0, 0.25, 'ink-handwrite calm scroll');
    assert(ink.finalY === 0, 'ink-handwrite settles to 0');
  });

  test('scaleSpring & kineticSpring settle cleanly without excessive surge or skew', () => {
    const amll = LYRIC_MOTION_PROFILES['amll-spring'];
    const scaleState: ScaleSpringState = {
      value: 0.94,
      target: 1.02,
      v: amll.scaleEntryVelocityKick,
      delaySec: 0,
      mass: amll.scaleMass,
      stiffness: amll.scaleStiffness,
      damping: amll.scaleDamping,
    };
    let maxScale = scaleState.value;
    for (let i = 0; i < 360; i++) {
      stepScaleSpring(scaleState, 1 / 120);
      if (scaleState.value > maxScale) maxScale = scaleState.value;
    }
    assertInRange(
      maxScale,
      1.021,
      1.028,
      'amll-spring gentle velvet scale bloom'
    );
    assert(
      Math.abs(scaleState.value - 1.02) < 0.001,
      'scaleSpring settles at target'
    );

    const kProf = LYRIC_MOTION_PROFILES['kinetic-slide'];
    const kState: KineticSpringState = {
      x: kProf.kineticSlidePx,
      vx: 0,
      skewDeg: 0,
      vSkew: 0,
      scaleXDelta: 0,
      vScaleX: 0,
      delaySec: 0,
      mass: kProf.kineticMass,
      stiffness: kProf.kineticStiffness,
      damping: kProf.kineticDamping,
    };
    let active = true;
    for (let i = 0; i < 360 && active; i++) {
      active = stepKineticSpring(kState, 1 / 120);
      assert(
        kState.skewDeg === 0,
        'kineticSpring maintains strictly zero skewDeg'
      );
    }
    assert(!active && kState.x === 0, 'kineticSpring settles cleanly to 0');
  });

  test('preAdvance strictly protects tail words and eliminates long gray gaps', () => {
    const lines: LyricLine[] = [
      {
        startMs: 1000,
        durationMs: 2800,
        text: 'Pull me closer ',
        words: [
          { startMs: 1000, durationMs: 400, text: 'Pull ' },
          { startMs: 1400, durationMs: 350, text: 'me ' },
          { startMs: 1750, durationMs: 1050, text: 'closer' },
          { startMs: 2800, durationMs: 0, text: ' ' },
        ],
      },
      {
        // Tight back-to-back line starting only 50ms after "closer" finishes at 2800ms
        startMs: 2850,
        durationMs: 2000,
        text: 'Right now',
        words: [
          { startMs: 2850, durationMs: 800, text: 'Right ' },
          { startMs: 3650, durationMs: 900, text: 'now' },
        ],
      },
      {
        // Medium gap: 2000ms after line 1 finishes at 4550ms -> starts at 6550ms
        startMs: 6550,
        durationMs: 1600,
        text: 'Stay here',
        words: [
          { startMs: 6550, durationMs: 700, text: 'Stay ' },
          { startMs: 7250, durationMs: 800, text: 'here' },
        ],
      },
    ];

    assert(
      getLineEndMs(lines[0], lines[1]) === 2800,
      'line 0 ends at last effective word (2800ms)'
    );

    // Tail word "closer" is still singing until 2800ms — MUST NOT advance early at 2550..2799ms!
    for (const t of [2550, 2650, 2750, 2790, 2799]) {
      const cur = resolveLyricCursorWithPreAdvance(lines, [], t);
      assert(
        cur.activeIndex === 0,
        `tail-word protection holds line 0 at ${t}ms (before curEnd=2800ms), got ${cur.activeIndex}`
      );
    }

    // Tight back-to-back line: after curEnd=2800ms and within tightLineLeadMs (<= 36ms before 2850ms)
    assert(
      resolveLyricCursorWithPreAdvance(lines, [], 2820).activeIndex === 1,
      'tight line advances cleanly once curEnd has passed and gap <= tightLineLeadMs'
    );

    assert(
      resolveLyricCursorWithPreAdvance(lines, [], 4549).activeIndex === 1,
      'line 1 holds before curEnd=4550ms'
    );
    assert(
      resolveLyricCursorWithPreAdvance(lines, [], 4610).activeIndex === 1,
      'line 1 holds during postLineBreathMs & long gap'
    );
    assert(
      resolveLyricCursorWithPreAdvance(lines, [], 5500).activeIndex === 1,
      'line 1 does NOT create a 1+ sec gray gap before line 2'
    );
    assert(
      resolveLyricCursorWithPreAdvance(lines, [], 5900).activeIndex === 2,
      'line 1 pre-advances smoothly to line 2 within 720ms window'
    );
  });

  test('shouldEmphasizeAmll matches official AMLL base/line.ts thresholds (CJK / Latin / bounds / rawDur only)', () => {
    // 1. CJK characters (Han / Kana / Hangul): rawDurMs >= 1000 && 1 <= len <= 4
    assert(shouldEmphasizeAmll('梦', 1000), 'single Hanzi at exact 1000ms qualifies');
    assert(!shouldEmphasizeAmll('梦', 999), 'single Hanzi at 999ms rejected');
    assert(shouldEmphasizeAmll(' 梦 ', 1200), 'trimmed single Hanzi at 1200ms qualifies');
    assert(shouldEmphasizeAmll('温柔', 1050), '2-char Hanzi at 1050ms qualifies');
    assert(shouldEmphasizeAmll('あ', 1000), 'single Hiragana at 1000ms qualifies');
    assert(shouldEmphasizeAmll('愛してる', 1300), '4-char Japanese phrase at 1300ms qualifies');
    assert(shouldEmphasizeAmll('사랑해', 1100), '3-char Hangul word at 1100ms qualifies');
    assert(!shouldEmphasizeAmll('夜空中最亮', 1800), '5-char CJK phrase rejected (prevents long-word wrap explosion)');
    assert(!shouldEmphasizeAmll('夜空中最亮的星', 2600), '7-char CJK phrase rejected (len > 4)');
    assert(!shouldEmphasizeAmll('ありがとうご', 1600), '6-char Kana phrase rejected (len > 4)');

    // 2. Non-CJK Latin words: rawDurMs >= 1000 && 1 < trimmedLen <= 7
    assert(!shouldEmphasizeAmll('I', 1800), '1-char Latin "I" rejected (len <= 1)');
    assert(!shouldEmphasizeAmll('a', 1500), '1-char Latin "a" rejected (len <= 1)');
    assert(shouldEmphasizeAmll('me', 1000), '2-char Latin "me" at 1000ms qualifies');
    assert(!shouldEmphasizeAmll('me', 999), '2-char Latin "me" at 999ms rejected');
    assert(shouldEmphasizeAmll('beef', 1000), '4-char "beef" at 1000ms qualifies');
    assert(shouldEmphasizeAmll(' closer ', 1200), '6-char trimmed " closer " at 1200ms qualifies');
    assert(shouldEmphasizeAmll('forever', 1000), '7-char upper bound "forever" at 1000ms qualifies');
    assert(!shouldEmphasizeAmll('brighter', 1500), '8-char "brighter" rejected (len > 7)');
    assert(!shouldEmphasizeAmll('everything', 2400), '10-char "everything" rejected (len > 7)');

    // 3. Strictly raw duration only: NO 800ms last-word exception, NO trailing silence padding!
    assert(!shouldEmphasizeAmll('die', 800), '800ms rejected (no legacy 800ms exception)');
    assert(!shouldEmphasizeAmll('die', 950), '950ms rejected (< 1000ms)');
    assert(!shouldEmphasizeAmll('die', 999), '999ms rejected (< 1000ms)');

    const guiltyLine: LyricLine = {
      startMs: 10000,
      durationMs: 2200,
      text: 'What if I die?',
      words: [
        { startMs: 10000, durationMs: 220, text: 'What ' },
        { startMs: 10220, durationMs: 210, text: 'if ' },
        { startMs: 10430, durationMs: 650, text: 'die' },
        { startMs: 11080, durationMs: 0, text: '?' },
        { startMs: 11080, durationMs: 0, text: '  ' },
      ],
    };
    const nextLine: LyricLine = {
      startMs: 12500,
      durationMs: 1800,
      text: 'Next',
      words: [{ startMs: 12500, durationMs: 600, text: 'Next' }],
    };
    assert(
      findEffectiveLastWordIndex(guiltyLine.words) === 2,
      'findEffectiveLastWordIndex skips trailing punctuation & spaces'
    );
    const paddedEffDur = computeEffectiveWordDurationMs(guiltyLine, 2, nextLine);
    assert(paddedEffDur > 1000, 'silence-padded duration exceeds 1000ms');
    assert(
      !shouldEmphasizeAmll(guiltyLine.words[2].text, guiltyLine.words[2].durationMs),
      'raw word.durationMs (650ms) does NOT trigger AMLL emphasize even with long trailing silence'
    );

    // 4. Multi-word phrases with internal spaces & pure punctuation/whitespace rejected
    assert(!shouldEmphasizeAmll('I want', 1500), 'multi-word phrase with internal space rejected');
    assert(!shouldEmphasizeAmll('back to me', 1800), '3-word phrase rejected');
    assert(!shouldEmphasizeAmll('我 爱', 1600), 'CJK with internal space rejected');
    assert(!shouldEmphasizeAmll('   ', 2000), 'whitespace-only rejected');
    assert(!shouldEmphasizeAmll('...', 2000), 'punctuation-only "..." rejected');
    assert(!shouldEmphasizeAmll('??', 2000), 'punctuation-only "??" rejected');
    assert(!shouldEmphasizeAmll('beef', Number.NaN), 'NaN duration rejected');

    // 5. splitWordIntoAmllChars preserves every single character without loss
    for (const raw of ['beef', ' closer ', '梦', '温柔', "don't ", 'sin?', '  forever  ']) {
      const sp = splitWordIntoAmllChars(raw);
      assert(
        sp.leadingSpace + sp.chars.join('') + sp.trailingSpace === raw,
        `zero dropped characters for "${raw}"`
      );
      assert(sp.coreText === raw.trim(), `exact coreText for "${raw}"`);
    }
  });

  test('cubicBezier & amllEmpEasing achieve < 1e-6 precision and exact official dual-bezier profile', () => {
    const linear = cubicBezier(0, 0, 1, 1);
    for (const x of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
      assertNear(linear(x), x, 1e-7, `linear bezier(${x})`);
    }

    // Parametric verification: for any t in [0, 1], cubicBezier(x1,y1,x2,y2)(Bx(t)) === By(t)
    const verifyBezierExact = (
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      fn: (x: number) => number,
      name: string
    ) => {
      assertNear(fn(0), 0, 1e-9, `${name}(0) === 0`);
      assertNear(fn(1), 1, 1e-9, `${name}(1) === 1`);
      for (const t of [0.05, 0.15, 0.25, 0.4, 0.5, 0.65, 0.8, 0.95]) {
        const omt = 1 - t;
        const bx = 3 * omt * omt * t * x1 + 3 * omt * t * t * x2 + t * t * t;
        const by = 3 * omt * omt * t * y1 + 3 * omt * t * t * y2 + t * t * t;
        assertNear(fn(bx), by, 1e-6, `${name}(Bx(${t})) === By(${t})`);
      }
    };

    verifyBezierExact(0.2, 0.4, 0.58, 1.0, AMLL_BEZ_IN, 'AMLL_BEZ_IN');
    verifyBezierExact(0.3, 0.0, 0.58, 1.0, AMLL_BEZ_OUT, 'AMLL_BEZ_OUT');
    verifyBezierExact(0.0, 0.0, 0.58, 1.0, CSS_EASE_OUT, 'CSS_EASE_OUT');

    // amllEmpEasing envelope checks: 0 -> 1 (at 0.5) -> 0
    assertNear(amllEmpEasing(0), 0, 1e-9, 'amllEmpEasing(0) === 0');
    assertNear(amllEmpEasing(0.5), 1, 1e-9, 'amllEmpEasing(0.5) === 1');
    assertNear(amllEmpEasing(1), 0, 1e-9, 'amllEmpEasing(1) === 0');
    assertNear(amllEmpEasing(-0.2), 0, 1e-9, 'amllEmpEasing clamps < 0');
    assertNear(amllEmpEasing(1.5), 0, 1e-9, 'amllEmpEasing clamps > 1');

    // C0 continuity across peak x = 0.5
    assert(
      amllEmpEasing(0.4999) > 0.999 && amllEmpEasing(0.5001) > 0.999,
      'amllEmpEasing is C0 continuous across x=0.5 peak'
    );

    // Monotonic rise on [0, 0.5] and monotonic release on [0.5, 1]
    let prev = 0;
    for (let i = 1; i <= 50; i++) {
      const val = amllEmpEasing(i / 100);
      assert(val >= prev - 1e-9, `monotonic rise at x=${i / 100}`);
      prev = val;
    }
    for (let i = 51; i <= 100; i++) {
      const val = amllEmpEasing(i / 100);
      assert(val <= prev + 1e-9, `monotonic release at x=${i / 100}`);
      prev = val;
    }

    // Fast expressive attack (bezIn), lingering top plateau (x=0.6), and smooth bezOut release (x=0.75)
    assertNear(
      amllEmpEasing(0.25),
      AMLL_BEZ_IN(0.5),
      1e-9,
      'amllEmpEasing(0.25) === bezIn(0.5)'
    );
    assertNear(
      amllEmpEasing(0.75),
      1 - AMLL_BEZ_OUT(0.5),
      1e-9,
      'amllEmpEasing(0.75) === 1 - bezOut(0.5)'
    );
    assertInRange(amllEmpEasing(0.25), 0.65, 0.85, 'bezIn brisk vocal attack');
    assertInRange(amllEmpEasing(0.6), 0.82, 0.96, 'bezOut lingering top plateau right after peak');
    assertInRange(amllEmpEasing(0.75), 0.41, 0.46, 'bezOut smooth mid-release');
  });

  test('calculateAmllEmphasizeParams matches official AMLL dom/animation/emphasize/index.ts numbers exactly', () => {
    // Case 1: 1000ms mid-line (cubic branch for both amount & blur)
    const p1000 = calculateAmllEmphasizeParams(1000, 4, false);
    assertNear(p1000.du, 1000, 1e-9, '1000ms du');
    assertNear(p1000.amount, 0.5 ** 3 * 0.6, 1e-9, '1000ms amount = 0.075');
    assertNear(p1000.blur, (1 / 3) ** 3 * 0.5, 1e-9, '1000ms blur = 1/54');
    assertNear(
      p1000.blurRadiusEm,
      ((1 / 3) ** 3 * 0.5) * 0.3,
      1e-9,
      '1000ms blurRadiusEm'
    );
    assertNear(p1000.floatDurMs, 1400, 1e-9, '1000ms floatDurMs = du * 1.4');
    assertNear(p1000.charDelayStepMs, 100, 1e-9, '1000ms/4 charDelayStepMs = 100');

    // Case 2: 2000ms mid-line vs last-word boost (1.6× amount, 1.5× blur, 1.2× du)
    const p2000Mid = calculateAmllEmphasizeParams(2000, 4, false);
    assertNear(p2000Mid.du, 2000, 1e-9, '2000ms mid du');
    assertNear(p2000Mid.amount, 0.6, 1e-9, '2000ms mid amount = 0.6');
    assertNear(p2000Mid.blur, (2 / 3) ** 3 * 0.5, 1e-9, '2000ms mid blur = 4/27');

    const p2000Last = calculateAmllEmphasizeParams(2000, 4, true);
    assertNear(p2000Last.du, 2400, 1e-9, '2000ms last du = 2400');
    assertNear(p2000Last.amount, 0.96, 1e-9, '2000ms last amount = 0.96');
    assertNear(
      p2000Last.blur,
      (2 / 3) ** 3 * 0.5 * 1.5,
      1e-9,
      '2000ms last blur = 2/9'
    );
    assertNear(p2000Last.floatDurMs, 3360, 1e-9, '2000ms last floatDurMs = 3360');
    assertNear(p2000Last.charDelayStepMs, 240, 1e-9, '2000ms last charDelayStepMs = 240');

    // Case 3: 4000ms mid-line (sqrt branch for both amount & blur)
    const p4000 = calculateAmllEmphasizeParams(4000, 5, false);
    assertNear(p4000.du, 4000, 1e-9, '4000ms du');
    assertNear(
      p4000.amount,
      Math.sqrt(2) * 0.6,
      1e-9,
      '4000ms sqrt amount'
    );
    assertNear(
      p4000.blur,
      Math.sqrt(4 / 3) * 0.5,
      1e-9,
      '4000ms sqrt blur'
    );

    // Case 4: 5000ms last-word clamps strictly at amount <= 1.2, blur <= 0.8, blurRadiusEm <= 0.3
    const p5000Last = calculateAmllEmphasizeParams(5000, 4, true);
    assertNear(p5000Last.du, 6000, 1e-9, '5000ms last du = 6000');
    assertNear(p5000Last.amount, 1.2, 1e-9, 'amount clamped at 1.2');
    assertNear(p5000Last.blur, 0.8, 1e-9, 'blur clamped at 0.8');
    assertNear(
      p5000Last.blurRadiusEm,
      0.24,
      1e-9,
      'blurRadiusEm = min(0.3, 0.8 * 0.3) = 0.24'
    );

    // Case 5: Sub-1000ms floor
    const pFloor = calculateAmllEmphasizeParams(400, 3, false);
    assertNear(pFloor.du, 1000, 1e-9, 'du floors at 1000ms');
  });

  test('AMLL offsetX center-outward push, first-40% stagger, -400ms sine float & zero frame-0 jump', () => {
    const params4 = calculateAmllEmphasizeParams(2000, 4, true); // du=2400, amount=0.96, blur=2/9, step=240ms

    // 1. Stagger compressed in first 40% (`charDelayMs = (du / 2.5 / totalChars) * charIndex`)
    for (let i = 0; i < 4; i++) {
      const charDelay = (params4.du / 2.5 / 4) * i;
      assert(charDelay < params4.du * 0.4, `char ${i} starts within first 40%`);
      // Before charDelay: Layer A strictly 0!
      const pre = evaluateAmllCharEmphasizePose(
        params4,
        i,
        charDelay - 1,
        1200,
        false,
        'amll-spring',
        'apple-glow'
      );
      assert(
        pre.transX === 0 &&
          pre.scaleDelta === 0 &&
          pre.offsetXEm === 0 &&
          pre.offsetYEm === 0 &&
          pre.glowAlpha === 0,
        `char ${i} Layer A strictly 0 before charDelayMs (${charDelay}ms)`
      );
    }

    // 2. Official AMLL center-outward offsetX & Layer A exact peak values on 4-char word ("beef")
    const peakOffsets4: number[] = [];
    for (let i = 0; i < 4; i++) {
      const charDelay = (params4.du / 2.5 / 4) * i;
      const peak = evaluateAmllCharEmphasizePose(
        params4,
        i,
        charDelay + params4.du * 0.5,
        1200,
        false,
        'amll-spring',
        'apple-glow'
      );
      assertNear(peak.transX, 1, 1e-9, `char ${i} peak transX === 1`);
      assertNear(
        peak.scaleDelta,
        0.1 * params4.amount,
        1e-9,
        `char ${i} peak scaleDelta`
      );
      assertNear(
        peak.offsetYEm,
        -0.025 * params4.amount,
        1e-9,
        `char ${i} peak offsetYEm`
      );
      assertNear(
        peak.offsetXEm,
        -0.03 * params4.amount * (4 / 2 - i),
        1e-9,
        `char ${i} exact official AMLL offsetX`
      );
      assertNear(peak.glowAlpha, params4.blur, 1e-9, `char ${i} peak glowAlpha`);
      peakOffsets4.push(peak.offsetXEm);
    }
    assert(peakOffsets4[0] < 0 && peakOffsets4[1] < 0, 'left chars push left');
    assertNear(peakOffsets4[2], 0, 1e-9, 'center anchor char stays at 0');
    assert(peakOffsets4[3] > 0, 'right char pushes right');
    for (let i = 0; i < 3; i++) {
      assertNear(
        peakOffsets4[i + 1] - peakOffsets4[i],
        0.03 * params4.amount,
        1e-9,
        `uniform outward spacing delta between char ${i} and ${i + 1}`
      );
    }

    // 5-char word ("dream") pushes left half left & right half right monotonically
    const params5 = calculateAmllEmphasizeParams(2000, 5, false);
    const offsets5 = [0, 1, 2, 3, 4].map((i) => {
      const d = (params5.du / 2.5 / 5) * i;
      return evaluateAmllCharEmphasizePose(
        params5,
        i,
        d + params5.du * 0.5,
        1000,
        false,
        'amll-spring',
        'apple-glow'
      ).offsetXEm;
    });
    assert(offsets5[0] < offsets5[1] && offsets5[1] < offsets5[2], 'left half monotonic');
    assert(offsets5[2] < offsets5[3] && offsets5[3] < offsets5[4], 'right half monotonic');
    assert(offsets5[0] < 0 && offsets5[4] > 0, 'outer chars expand outward from center');

    // Single-char CJK ("梦") keeps offsetX === 0 (zero unilateral drift)
    const params1 = calculateAmllEmphasizeParams(1600, 1, false);
    const singleCjkPeak = evaluateAmllCharEmphasizePose(
      params1,
      0,
      params1.du * 0.5,
      800,
      false,
      'amll-spring',
      'apple-glow'
    );
    assert(singleCjkPeak.offsetXEm === 0, 'single-char CJK keeps offsetX === 0');
    assert(singleCjkPeak.scaleDelta > 0 && singleCjkPeak.offsetYEm < 0, 'single-char CJK scales & lifts');

    // 3. Layer B: -400ms anticipatory sine float for mid-line word (`wordOffsetInLineMs = 1200ms`)
    const atEarlyStart = evaluateAmllCharEmphasizePose(
      params4,
      0,
      -400,
      1200,
      false,
      'amll-spring',
      'apple-glow'
    );
    assert(atEarlyStart.floatYEm === 0, 'mid-line float starts at exact 0 at elapsed=-400ms');

    const atAnticipation = evaluateAmllCharEmphasizePose(
      params4,
      0,
      -200,
      1200,
      false,
      'amll-spring',
      'apple-glow'
    );
    assert(
      atAnticipation.floatYEm < -0.005 &&
        atAnticipation.transX === 0 &&
        atAnticipation.glowAlpha === 0 &&
        atAnticipation.scaleDelta === 0,
      'mid-line word gently rises 200ms ahead of vocal hit while Layer A stays 0'
    );

    const floatMidElapsed = -400 + params4.floatDurMs * 0.5;
    const mainFloatPeak = evaluateAmllCharEmphasizePose(
      params4,
      0,
      floatMidElapsed,
      1200,
      false,
      'amll-spring',
      'apple-glow'
    );
    const bgFloatPeak = evaluateAmllCharEmphasizePose(
      params4,
      0,
      floatMidElapsed,
      1200,
      true,
      'amll-spring',
      'apple-glow'
    );
    assertNear(mainFloatPeak.floatYEm, -0.05, 1e-9, 'Layer B main vocal peak === -0.05em');
    assertNear(bgFloatPeak.floatYEm, -0.1, 1e-9, 'Layer B bg vocal peak === -0.10em');

    // 4. Zero frame-0 jump guard when `wordOffsetInLine + charDelayMs - 400 < 0` (first word of line!)
    const firstWordPre = evaluateAmllCharEmphasizePose(
      params4,
      0,
      -120,
      0,
      false,
      'amll-spring',
      'apple-glow'
    );
    const firstWordFrame0 = evaluateAmllCharEmphasizePose(
      params4,
      0,
      0,
      0,
      false,
      'amll-spring',
      'apple-glow'
    );
    const firstWordFrame1 = evaluateAmllCharEmphasizePose(
      params4,
      0,
      16,
      0,
      false,
      'amll-spring',
      'apple-glow'
    );
    assert(
      firstWordPre.floatYEm === 0 && firstWordPre.totalYEm === 0,
      'first word strictly 0 before line start'
    );
    assert(
      firstWordFrame0.floatYEm === 0 &&
        firstWordFrame0.offsetYEm === 0 &&
        firstWordFrame0.totalYEm === 0,
      'first word has strictly ZERO frame-0 jump at elapsedMs === 0'
    );
    assert(
      firstWordFrame1.floatYEm < 0 && Math.abs(firstWordFrame1.floatYEm) < 0.002,
      'first word smoothly lifts from 0 at frame 1 (16ms)'
    );

    // Partial clamp: word starting 150ms into line -> clamped to line start (`elapsed = -150ms`)
    const earlyWordAtLineStart = evaluateAmllCharEmphasizePose(
      params4,
      0,
      -150,
      150,
      false,
      'amll-spring',
      'apple-glow'
    );
    const earlyWordAfterLineStart = evaluateAmllCharEmphasizePose(
      params4,
      0,
      -100,
      150,
      false,
      'amll-spring',
      'apple-glow'
    );
    assert(
      earlyWordAtLineStart.floatYEm === 0,
      'early word (offset 150ms) starts cleanly at 0 when timeMs === line.startMs'
    );
    assert(
      earlyWordAfterLineStart.floatYEm < 0 &&
        Math.abs(earlyWordAfterLineStart.floatYEm) < 0.005,
      'early word smoothly starts floating 50ms into line with zero jump'
    );

    // 5. Word-level regular float (`dom/animation/float/index.ts`)
    assert(evaluateAmllWordFloatYEm(0, 400, false) === 0, 'word float starts at 0');
    assert(evaluateAmllWordFloatYEm(-50, 400, false) === 0, 'word float 0 before word start');
    assertNear(
      evaluateAmllWordFloatYEm(1000, 400, false),
      -0.05,
      1e-9,
      'short 400ms word floats over floored 1000ms to exact -0.05em'
    );
    assertNear(
      evaluateAmllWordFloatYEm(1000, 400, true),
      -0.1,
      1e-9,
      'bg vocal word floats to exact -0.10em'
    );
    assertNear(
      evaluateAmllWordFloatYEm(500, 400, false),
      -0.05 * CSS_EASE_OUT(0.5),
      1e-9,
      'word float follows exact CSS ease-out curve'
    );
  });

  test('all 6 motion styles × 3 visual styles apply exact AMLL layering multipliers with zero NaN', () => {
    const params = calculateAmllEmphasizeParams(2400, 4, true); // du=2880
    const peakT = params.du * 0.5; // char 0 peak -> transX = 1
    const base = evaluateAmllCharEmphasizePose(
      params,
      0,
      peakT,
      1200,
      false,
      'amll-spring',
      'apple-glow'
    );

    const silky = evaluateAmllCharEmphasizePose(
      params,
      0,
      peakT,
      1200,
      false,
      'silky-fluid',
      'apple-glow'
    );
    assertNear(silky.scaleDelta, base.scaleDelta * 0.72, 1e-9, 'silky 0.72x scale');
    assertNear(silky.offsetXEm, base.offsetXEm * 0.72, 1e-9, 'silky 0.72x offsetX');
    assertNear(silky.offsetYEm, base.offsetYEm * 0.78, 1e-9, 'silky 0.78x offsetY');
    assertNear(silky.floatYEm, base.floatYEm * 0.78, 1e-9, 'silky 0.78x floatY');
    assertNear(silky.glowAlpha, base.glowAlpha * 0.85, 1e-9, 'silky 0.85x glow');

    const jelly = evaluateAmllCharEmphasizePose(
      params,
      0,
      peakT,
      1200,
      false,
      'jelly-bounce',
      'apple-glow'
    );
    assertNear(jelly.scaleDelta, base.scaleDelta * 1.18, 1e-9, 'jelly 1.18x scale');
    assertNear(jelly.offsetXEm, base.offsetXEm * 1.18, 1e-9, 'jelly 1.18x offsetX');
    assertNear(jelly.offsetYEm, base.offsetYEm * 1.25, 1e-9, 'jelly 1.25x offsetY');
    assertNear(jelly.floatYEm, base.floatYEm * 1.25, 1e-9, 'jelly 1.25x floatY');
    assertNear(
      jelly.glowAlpha,
      Math.min(1, base.glowAlpha * 1.08),
      1e-9,
      'jelly 1.08x glow'
    );

    const kinetic = evaluateAmllCharEmphasizePose(
      params,
      0,
      peakT,
      1200,
      false,
      'kinetic-slide',
      'apple-glow'
    );
    assertNear(kinetic.scaleDelta, base.scaleDelta * 0.92, 1e-9, 'kinetic 0.92x scale');
    assertNear(kinetic.offsetYEm, base.offsetYEm * 0.9, 1e-9, 'kinetic 0.90x offsetY');
    assertNear(kinetic.floatYEm, base.floatYEm * 0.9, 1e-9, 'kinetic 0.90x floatY');
    assertNear(kinetic.glowAlpha, base.glowAlpha * 0.95, 1e-9, 'kinetic 0.95x glow');

    const cinema = evaluateAmllCharEmphasizePose(
      params,
      0,
      peakT,
      1200,
      false,
      'cinema-focus',
      'apple-glow'
    );
    assertNear(cinema.transX, base.transX, 1e-9, 'cinema-focus matches amll-spring transX');
    assertNear(cinema.scaleDelta, base.scaleDelta, 1e-9, 'cinema-focus matches amll-spring 1.0x scale');
    assertNear(cinema.offsetXEm, base.offsetXEm, 1e-9, 'cinema-focus matches amll-spring 1.0x offsetX');
    assertNear(cinema.offsetYEm, base.offsetYEm, 1e-9, 'cinema-focus matches amll-spring 1.0x offsetY');
    assertNear(cinema.floatYEm, base.floatYEm, 1e-9, 'cinema-focus matches amll-spring 1.0x floatY');
    assertNear(cinema.totalYEm, base.totalYEm, 1e-9, 'cinema-focus matches amll-spring totalY');
    assertNear(cinema.glowAlpha, base.glowAlpha, 1e-9, 'cinema-focus matches amll-spring dual-bezier glow');
    assertNear(cinema.blurRadiusEm, base.blurRadiusEm, 1e-9, 'cinema-focus matches amll-spring blurRadius');

    // editorial-bold gentle 0.72x scale cap prevents hero headline clipping
    const editorial = evaluateAmllCharEmphasizePose(
      params,
      0,
      peakT,
      1200,
      false,
      'amll-spring',
      'editorial-bold'
    );
    assertNear(
      editorial.scaleDelta,
      base.scaleDelta * 0.72,
      1e-9,
      'editorial-bold caps AMLL scaleDelta gently at 0.72x'
    );

    // Exhaustive cross-matrix finite check (6 motion × 3 visual × 6 timestamps × 4 chars)
    const motions: LyricMotionStyle[] = [
      'amll-spring',
      'silky-fluid',
      'jelly-bounce',
      'cinema-focus',
      'kinetic-slide',
      'ink-handwrite',
    ];
    const visuals: LyricStyle[] = ['apple-glow', 'amll-duet', 'editorial-bold'];
    for (const m of motions) {
      for (const v of visuals) {
        for (const t of [-500, -150, 0, 450, 1440, 3500]) {
          for (let c = 0; c < 4; c++) {
            const p = evaluateAmllCharEmphasizePose(
              params,
              c,
              t,
              1200,
              false,
              m,
              v
            );
            assert(
              Number.isFinite(p.transX) &&
                Number.isFinite(p.offsetXEm) &&
                Number.isFinite(p.offsetYEm) &&
                Number.isFinite(p.floatYEm) &&
                Number.isFinite(p.totalYEm) &&
                Number.isFinite(p.scaleDelta) &&
                Number.isFinite(p.glowAlpha) &&
                Number.isFinite(p.blurRadiusEm),
              `zero NaN for ${m}/${v} char=${c} t=${t}`
            );
            if (m === 'cinema-focus') {
              const amllRef = evaluateAmllCharEmphasizePose(
                params,
                c,
                t,
                1200,
                false,
                'amll-spring',
                v
              );
              assertNear(
                p.offsetXEm,
                amllRef.offsetXEm,
                1e-12,
                `cinema-focus matches amll-spring offsetX (${v}, char=${c}, t=${t})`
              );
              assertNear(
                p.offsetYEm,
                amllRef.offsetYEm,
                1e-12,
                `cinema-focus matches amll-spring offsetY (${v}, char=${c}, t=${t})`
              );
              assertNear(
                p.floatYEm,
                amllRef.floatYEm,
                1e-12,
                `cinema-focus matches amll-spring floatY (${v}, char=${c}, t=${t})`
              );
              assertNear(
                p.totalYEm,
                amllRef.totalYEm,
                1e-12,
                `cinema-focus matches amll-spring totalY (${v}, char=${c}, t=${t})`
              );
              assertNear(
                p.scaleDelta,
                amllRef.scaleDelta,
                1e-12,
                `cinema-focus matches amll-spring scaleDelta (${v}, char=${c}, t=${t})`
              );
              assertNear(
                p.glowAlpha,
                amllRef.glowAlpha,
                1e-12,
                `cinema-focus matches amll-spring glowAlpha (${v}, char=${c}, t=${t})`
              );
            }
          }
        }
      }
    }
  });

  test('padded whole-word continuous mask aligns sweep strictly to glyph bounds without pre-leak or clipping', () => {
    for (const token of ['梦', 'beef', 'closer', 'forever', '温柔']) {
      const spec = buildPaddedWordMaskSweepSpec(token, 0.35, 'amll-spring');
      assert(
        spec.maskImage.startsWith('linear-gradient(90deg,'),
        `90deg whole-word mask for "${token}"`
      );
      assert(
        spec.featherFraction > 0.05 && spec.estimatedPadRatio > 0.05,
        `valid feather & padRatio for "${token}"`
      );

      const p0 = computePaddedWordMaskPosPct(
        0,
        spec.estimatedPadRatio,
        spec.featherFraction
      );
      const pStart = computePaddedWordMaskPosPct(
        0.001,
        spec.estimatedPadRatio,
        spec.featherFraction
      );
      const pMid = computePaddedWordMaskPosPct(
        0.5,
        spec.estimatedPadRatio,
        spec.featherFraction
      );
      const pEnd = computePaddedWordMaskPosPct(
        1,
        spec.estimatedPadRatio,
        spec.featherFraction
      );
      assert(p0 === 100, `prog=0 stays 100% dim for "${token}"`);
      assert(pStart > pMid && pMid > pEnd, `monotonically sweeps right for "${token}"`);

      // Check geometry: dimStart at pStart <= real glyph left edge (zero pre-leak),
      // brightEnd at pEnd >= real glyph right edge (100% full illumination).
      const dimStartAtStart = (1 + spec.featherFraction) * (1 - pStart / 100);
      const brightEndAtEnd = 1 - (pEnd / 100) * (1 + spec.featherFraction);
      assert(
        dimStartAtStart <= spec.estimatedPadRatio + 1e-6,
        `zero pre-leak on left glyph edge for "${token}"`
      );
      assert(
        brightEndAtEnd >= 1 - spec.estimatedPadRatio - 1e-6,
        `100% glyph illumination at prog=1 for "${token}"`
      );
    }
  });

  test('word kinematics curves deliver refined, collision-free tactile arcs', () => {
    assert(evaluateElasticWordLift(0) === 0, 'elastic lift starts at 0');
    assert(evaluateElasticWordLift(1) === 1, 'elastic lift ends at 1');
    let elasticPeak = 0;
    for (let i = 0; i <= 100; i++) {
      elasticPeak = Math.max(elasticPeak, evaluateElasticWordLift(i / 100));
    }
    assertInRange(elasticPeak, 1.04, 1.14, 'poised elastic crest');

    let maxJellyLift = 0;
    let maxJellyScale = 0;
    for (let ms = 0; ms <= 700; ms += 10) {
      const k = evaluateJellyWordKinematics(ms, 500, false);
      maxJellyLift = Math.max(maxJellyLift, k.liftEm);
      maxJellyScale = Math.max(maxJellyScale, k.scaleDelta);
    }
    assertInRange(
      maxJellyLift,
      0.115,
      0.135,
      'jelly-bounce safe peak word lift (em)'
    );
    assertInRange(
      maxJellyScale,
      0.045,
      0.058,
      'jelly-bounce safe peak scale delta'
    );

    const startInk = evaluateInkHandwriteWordKinematics(1, 400, 0.01);
    const pressInk = evaluateInkHandwriteWordKinematics(80, 400, 0.2);
    const endInk = evaluateInkHandwriteWordKinematics(400, 400, 1.0);
    assertInRange(
      startInk.rotateDeg,
      -0.86,
      -0.78,
      'ink-handwrite poised -0.85deg start'
    );
    assert(
      Math.abs(endInk.rotateDeg) < 0.01,
      'ink-handwrite straightens to 0deg'
    );
    assert(
      pressInk.liftEm < 0 && pressInk.liftEm > -0.03,
      'ink-handwrite delicate micro press'
    );
    assert(
      endInk.nibGlowBoost >= 0.2,
      'ink-handwrite retains settled dry ink glow'
    );
  });

  test('ink-handwrite 108deg oblique mask guarantees zero pre-leak & full ink completion with 0.19 draft alpha', () => {
    const samples: Array<{ token: string; testAspects: number[] }> = [
      { token: '梦', testAspects: [1.65, 2.2] },
      { token: 'i', testAspects: [3.6, 4.5, 5.5] },
      { token: 'l', testAspects: [3.6, 4.5, 5.5] },
      { token: '!', testAspects: [3.6, 4.5, 5.5] },
      { token: "'", testAspects: [3.6, 4.5, 5.5] },
      { token: 'b', testAspects: [2.5, 3.6, 4.2] },
      { token: 'e', testAspects: [2.5, 3.6, 4.2] },
      { token: '光', testAspects: [1.65, 2.2] },
      { token: 'butterfly', testAspects: [0.6, 0.9] },
      { token: '夜空中最亮的星', testAspects: [0.4, 0.6] },
    ];
    const sinA = Math.abs(Math.sin((108 * Math.PI) / 180));
    const cosA = Math.abs(Math.cos((108 * Math.PI) / 180));

    for (const { token, testAspects } of samples) {
      const spec = buildWordMaskSweepSpec(token, 0.35, 'ink-handwrite');
      assert(
        spec.maskImage.startsWith('linear-gradient(108deg,'),
        `108deg angle for "${token}"`
      );
      assert(
        spec.maskImage.includes('rgba(0, 0, 0, 0.19)'),
        `0.19 unsung draft alpha for "${token}"`
      );

      const sizeMatch = spec.maskSize.match(/^([\d.]+)%/);
      const stops = Array.from(
        spec.maskImage.matchAll(/(\d+\.\d+)%/g),
        (m) => Number(m[1])
      );
      assert(
        Boolean(sizeMatch) && stops.length >= 2,
        `parse stops for "${token}"`
      );
      const totalM = Number(sizeMatch![1]) / 100;
      const brightEnd = stops[0];
      const dimStart = stops[1];
      assert(brightEnd < dimStart, `valid ramp order for "${token}"`);
      assert(totalM > 2.2, `angle-compensated maskSize for "${token}"`);

      for (const testAspect of testAspects) {
        const gradLen = totalM * sinA + testAspect * cosA;
        const startTopLeftPct = (((totalM - 1) * sinA) / gradLen) * 100;
        const endBottomRightPct = ((sinA + testAspect * cosA) / gradLen) * 100;
        assert(
          startTopLeftPct >= dimStart - 0.1,
          `zero pre-leak at prog=0 for "${token}" @ H/W=${testAspect} (${startTopLeftPct.toFixed(2)}% >= ${dimStart}%)`
        );
        assert(
          endBottomRightPct <= brightEnd + 0.1,
          `full completion at prog=1 for "${token}" @ H/W=${testAspect} (${endBottomRightPct.toFixed(2)}% <= ${brightEnd}%)`
        );
      }
    }
  });

  test('plain LRC sweep gradients & cascade delays support all 6 motion styles', () => {
    const styles: LyricMotionStyle[] = [
      'amll-spring',
      'silky-fluid',
      'jelly-bounce',
      'cinema-focus',
      'kinetic-slide',
      'ink-handwrite',
    ];
    for (const style of styles) {
      const grad = buildLrcSweepGradient(0.35, style);
      assert(
        grad.startsWith('linear-gradient('),
        `LRC gradient valid for ${style}`
      );
      if (style === 'ink-handwrite') {
        assert(grad.includes('108deg'), 'LRC ink-handwrite uses 108deg');
        assert(
          grad.includes('0.19'),
          'LRC ink-handwrite uses 0.19 draft alpha'
        );
      }
      assert(
        computeLrcSweepBgPosPct(1, style) === 0,
        `LRC bgPos reaches 0% at prog=1 for ${style}`
      );
      const profile = getLyricMotionProfile(style);
      const d = computeCascadeDelaySec(
        5,
        2,
        8,
        4,
        1,
        profile.staggerSlowBaseMs,
        profile.staggerDecay
      );
      assert(d > 0 && d <= 0.54, `valid stagger delay for ${style}`);
    }
  });

  test('cinema-focus matches amll-spring across lyric sweep gradients, positions, word masks & subtle float while retaining optical rack-focus', () => {
    const cinemaProfile = getLyricMotionProfile('cinema-focus');
    const amllProfile = getLyricMotionProfile('amll-spring');

    // 1. Plain LRC sweep gradient & background-position travel match amll-spring 100%
    for (const alpha of [0.28, 0.35, 0.42]) {
      assert(
        buildLrcSweepGradient(alpha, 'cinema-focus') ===
          buildLrcSweepGradient(alpha, 'amll-spring'),
        `cinema-focus LRC sweep gradient equals amll-spring (alpha=${alpha})`
      );
      assert(
        buildLrcSweepGradient(alpha, 'cinema-focus').includes('33.33%') &&
          buildLrcSweepGradient(alpha, 'cinema-focus').includes('44%'),
        `cinema-focus LRC sweep uses exact 33.33% -> 44% feather (alpha=${alpha})`
      );
    }
    for (const prog of [0, 0.15, 0.5, 0.85, 1]) {
      assertNear(
        computeLrcSweepBgPosPct(prog, 'cinema-focus'),
        computeLrcSweepBgPosPct(prog, 'amll-spring'),
        1e-9,
        `cinema-focus LRC bgPos equals amll-spring at prog=${prog}`
      );
    }

    // 2. Regular word mask & AMLL padded long-word mask specs match amll-spring 100%
    for (const token of ['梦', '星光', 'forever', 'I']) {
      for (const dur of [140, 480, 1200]) {
        const cSpec = buildWordMaskSweepSpec(token, 0.35, 'cinema-focus', dur);
        const aSpec = buildWordMaskSweepSpec(token, 0.35, 'amll-spring', dur);
        assert(
          cSpec.maskImage === aSpec.maskImage &&
            cSpec.maskSize === aSpec.maskSize &&
            cSpec.feather === aSpec.feather &&
            cSpec.rawUnits === aSpec.rawUnits,
          `cinema-focus regular word mask equals amll-spring ("${token}", dur=${dur}ms)`
        );
      }
      const cPadded = buildPaddedWordMaskSweepSpec(token, 0.35, 'cinema-focus');
      const aPadded = buildPaddedWordMaskSweepSpec(token, 0.35, 'amll-spring');
      assert(
        cPadded.maskImage === aPadded.maskImage &&
          cPadded.maskSize === aPadded.maskSize &&
          cPadded.featherFraction === aPadded.featherFraction &&
          cPadded.estimatedPadRatio === aPadded.estimatedPadRatio,
        `cinema-focus padded word mask equals amll-spring ("${token}")`
      );
    }

    // 3. Word float curve endpoints & profile fields align with amll-spring (0 -> -0.05em / bg -0.10em)
    assertNear(
      cinemaProfile.wordFloatLiftEm,
      amllProfile.wordFloatLiftEm,
      1e-9,
      'cinema-focus wordFloatLiftEm equals amll-spring'
    );
    assertNear(
      cinemaProfile.bgWordFloatLiftEm,
      amllProfile.bgWordFloatLiftEm,
      1e-9,
      'cinema-focus bgWordFloatLiftEm equals amll-spring'
    );
    assert(
      cinemaProfile.wordFloatMinMs === amllProfile.wordFloatMinMs,
      'cinema-focus wordFloatMinMs equals amll-spring'
    );
    assertNear(
      evaluateAmllWordFloatYEm(1000, 400, false),
      -cinemaProfile.wordFloatLiftEm,
      1e-9,
      'cinema-focus main word float settles at -0.05em'
    );
    assertNear(
      evaluateAmllWordFloatYEm(1000, 400, true),
      -cinemaProfile.bgWordFloatLiftEm,
      1e-9,
      'cinema-focus bg vocal float settles at -0.10em'
    );

    // 4. Preserve cinema-focus signature inter-line optical rack-focus & bokeh parameters
    assertNear(
      cinemaProfile.focusRackBlurPx,
      2.2,
      1e-9,
      'cinema-focus preserves 2.2px focusRackBlurPx'
    );
    assert(
      cinemaProfile.focusRackDurationMs === 420,
      'cinema-focus preserves 420ms focusRackDurationMs'
    );
    assertNear(
      cinemaProfile.blurMultiplier,
      1.18,
      1e-9,
      'cinema-focus preserves 1.18 blurMultiplier'
    );
    assertNear(
      cinemaProfile.focusDollyStartScale ?? 0,
      0.98,
      1e-9,
      'cinema-focus preserves 0.98 dolly start scale'
    );
    assertNear(
      cinemaProfile.focusDollyEndScale ?? 0,
      1.015,
      1e-9,
      'cinema-focus preserves 1.015 dolly end scale'
    );
  });

  test('resolveLyricCursorWithPreAdvance supports concurrent duet & x-bg multi-line active sets', () => {
    const duetLines: LyricLine[] = [
      {
        startMs: 1000,
        durationMs: 4000,
        text: 'Lead vocal holds long note',
        words: [
          { startMs: 1000, durationMs: 2000, text: 'Lead vocal ' },
          { startMs: 3000, durationMs: 2000, text: 'holds' },
        ],
      },
      {
        startMs: 2200,
        durationMs: 1400,
        text: '(oh yeah)',
        isBackground: true,
        words: [{ startMs: 2200, durationMs: 1400, text: '(oh yeah)' }],
      },
      {
        startMs: 3400,
        durationMs: 3000,
        text: 'Duet partner enters',
        isDuet: true,
        words: [{ startMs: 3400, durationMs: 3000, text: 'Duet partner enters' }],
      },
      {
        startMs: 7000,
        durationMs: 2000,
        text: 'Next phrase',
        words: [{ startMs: 7000, durationMs: 2000, text: 'Next phrase' }],
      },
    ];

    // Before bg enters: only main line 0 is active
    const c0 = resolveLyricCursorWithPreAdvance(duetLines, [], 1500);
    assert(c0.primaryIndex === 0, 'primary is line 0 at 1500ms');
    assert(
      c0.activeIndices.length === 1 && c0.activeIndices[0] === 0,
      'activeIndices === [0] at 1500ms'
    );

    // During bg vocal overlap (2200..3400): BOTH [0, 1] active, primary stays on main vocal 0!
    const c1 = resolveLyricCursorWithPreAdvance(duetLines, [], 2600);
    assert(c1.primaryIndex === 0, 'primary prefers main vocal 0 over x-bg 1');
    assert(
      c1.activeIndices.length === 2 &&
        c1.activeIndices[0] === 0 &&
        c1.activeIndices[1] === 1,
      `expected [0, 1] at 2600ms, got [${c1.activeIndices.join(',')}]`
    );

    // All three overlapping briefly at 3500ms (0: 1000..5000, 1: 2200..3600, 2: 3400..6400)
    const c2 = resolveLyricCursorWithPreAdvance(duetLines, [], 3500);
    assert(
      c2.activeIndices.length === 3 &&
        c2.activeIndices[0] === 0 &&
        c2.activeIndices[1] === 1 &&
        c2.activeIndices[2] === 2,
      `expected [0, 1, 2] at 3500ms, got [${c2.activeIndices.join(',')}]`
    );
    assert(
      c2.primaryIndex === 2,
      'primary advances to entering non-bg duet partner line 2'
    );

    // After bg finishes at 3600, both duet lines [0, 2] stay concurrently active until 5000
    const c3 = resolveLyricCursorWithPreAdvance(duetLines, [], 4200);
    assert(
      c3.activeIndices.length === 2 &&
        c3.activeIndices[0] === 0 &&
        c3.activeIndices[1] === 2,
      `expected [0, 2] at 4200ms, got [${c3.activeIndices.join(',')}]`
    );
    assert(c3.primaryIndex === 2, 'primary remains on duet line 2 at 4200ms');

    // After line 0 finishes at 5000, only duet line 2 remains active
    const c4 = resolveLyricCursorWithPreAdvance(duetLines, [], 5500);
    assert(
      c4.activeIndices.length === 1 && c4.activeIndices[0] === 2,
      `expected [2] at 5500ms, got [${c4.activeIndices.join(',')}]`
    );
  });

  test('computeInterludes uses runningMaxEndMs to prevent false 3-dot interludes on sandwiched short x-bg lines', () => {
    const lines: LyricLine[] = [
      {
        startMs: 1000,
        durationMs: 9000, // ends at 10000ms
        text: 'Sustained main chorus line',
        words: [{ startMs: 1000, durationMs: 9000, text: 'Sustained' }],
      },
      {
        startMs: 2500,
        durationMs: 1200, // short sandwiched x-bg ends at 3700ms (6600ms before line 2!)
        text: '(echo)',
        isBackground: true,
        words: [{ startMs: 2500, durationMs: 1200, text: '(echo)' }],
      },
      {
        startMs: 10300, // only 300ms after line 0 ends -> MUST NOT spawn interlude!
        durationMs: 2200, // ends at 12500ms
        text: 'Immediate next line',
        words: [{ startMs: 10300, durationMs: 2200, text: 'Immediate' }],
      },
      {
        startMs: 19500, // 7000ms real instrumental break after 12500ms -> MUST spawn interlude!
        durationMs: 2000,
        text: 'Post-interlude verse',
        words: [{ startMs: 19500, durationMs: 2000, text: 'Post-interlude' }],
      },
    ];

    const gaps = computeInterludes(lines);
    assert(
      gaps.length === 1,
      `expected exactly 1 real interlude (zero false x-bg gap), got ${gaps.length}`
    );
    assert(
      gaps[0].afterIndex === 2 &&
        gaps[0].startMs === 12920 &&
        gaps[0].endMs === 19500,
      'real interlude begins after runningMaxEndMs + 420ms settle grace (12500 + 420 = 12920) to 19500'
    );

    // During sandwiched window (e.g. 6000ms), line 0 is STILL active & NO interlude fires
    const midCursor = resolveLyricCursorWithPreAdvance(lines, gaps, 6000);
    assert(
      midCursor.activeInterludeAfter === null &&
        midCursor.activeIndices.includes(0),
      'line 0 remains active at 6000ms with no false interlude'
    );

    // Outgoing vocal tail settle grace (12500..12919ms) holds line 2 before dots enter at 12920ms
    const settleGraceCursor = resolveLyricCursorWithPreAdvance(lines, gaps, 12800);
    assert(
      settleGraceCursor.activeInterludeAfter === null &&
        settleGraceCursor.activeIndex === 2,
      '420ms interludeEntryGraceMs lets outgoing vocal glow finish before dots enter'
    );

    // Pre-advance exit window: gapDur = 19500 - 12920 = 6580ms -> exitLead = min(720, max(520, 6580*0.18)) = 720ms -> exit at 18780ms
    const stillDots = resolveLyricCursorWithPreAdvance(lines, gaps, 18770);
    const preAdvanced = resolveLyricCursorWithPreAdvance(lines, gaps, 18800);
    assert(
      stillDots.activeInterludeAfter === 2,
      'interlude dots remain active just before 720ms exit window (18770ms)'
    );
    assert(
      preAdvanced.activeInterludeAfter === null &&
        preAdvanced.activeIndex === 3,
      'interlude smoothly pre-advances to line 3 at 18800ms (within 720ms exit window)'
    );

    // Intro interlude starts at 0ms (zero 0->300ms line-0 flash) and rejects < 5000ms short intros
    const shortIntroLines: LyricLine[] = [
      { startMs: 4800, durationMs: 2000, text: 'Short intro', words: [] },
    ];
    assert(
      computeInterludes(shortIntroLines).length === 0,
      '4.8s short intro (< 5000ms) does not flash transient interlude dots'
    );

    const longIntroLines: LyricLine[] = [
      { startMs: 6200, durationMs: 2000, text: 'Long intro vocal', words: [] },
    ];
    const introGaps = computeInterludes(longIntroLines);
    assert(
      introGaps.length === 1 &&
        introGaps[0].afterIndex === -1 &&
        introGaps[0].startMs === 0 &&
        introGaps[0].endMs === 6200,
      'long intro (>= 5000ms) starts interlude dots immediately at 0ms'
    );
    for (const t of [0, 120, 299, 1500]) {
      const c = resolveLyricCursorWithPreAdvance(longIntroLines, introGaps, t);
      assert(
        c.activeInterludeAfter === -1 && c.activeIndices.length === 0,
        `intro interlude holds cleanly from 0ms without line-0 flash (t=${t}ms)`
      );
    }
  });

  test('lyricOffsets persists ±30000ms per-song memory with 300-entry LRU eviction & zero cleanup', () => {
    const store = new Map<string, string>();
    const mockStorage: LyricOffsetStorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
      removeItem: (k) => {
        store.delete(k);
      },
    };

    // Clamping & formatting
    assert(clampLyricOffsetMs(-99999) === MIN_LYRIC_OFFSET_MS, 'clamps low to -30000ms');
    assert(clampLyricOffsetMs(99999) === MAX_LYRIC_OFFSET_MS, 'clamps high to +30000ms');
    assert(clampLyricOffsetMs(Number.NaN) === 0, 'NaN defaults to 0');
    assert(formatLyricOffsetLabel(0) === '0.0s', 'formats 0ms');
    assert(formatLyricOffsetLabel(1200) === '+1.2s', 'formats +1200ms');
    assert(formatLyricOffsetLabel(-500) === '-0.5s', 'formats -500ms');
    assert(formatLyricOffsetLabel(1250) === '+1.25s', 'formats sub-100ms precision');
    assert(
      getSongLyricOffsetKey({ id: 1, mid: 'abc', platform: 'qq' }) === 'qq:abc',
      'song key prefers platform:mid'
    );
    assert(
      getSongLyricOffsetKey({ id: 42, mid: '', platform: 'netease' }) === 'netease:id:42',
      'song key falls back to platform:id'
    );

    // Fill 300 entries, touch song-0 to promote MRU, then add song-300 -> song-1 must evict, song-0 survives!
    for (let i = 0; i < LYRIC_OFFSETS_LRU_LIMIT; i++) {
      setSongLyricOffsetMs(`qq:song-${i}`, (i + 1) * 100, mockStorage);
    }
    assert(
      listStoredLyricOffsets(mockStorage).length === LYRIC_OFFSETS_LRU_LIMIT,
      'stores full 300 entries'
    );
    assert(
      getSongLyricOffsetMs('qq:song-0', mockStorage) === 100,
      'reading song-0 returns 100ms and promotes to MRU'
    );

    setSongLyricOffsetMs('qq:song-300', -1500, mockStorage);
    assert(
      listStoredLyricOffsets(mockStorage).length === LYRIC_OFFSETS_LRU_LIMIT,
      'caps cleanly at 300 entries after overflow'
    );
    assert(
      getSongLyricOffsetMs('qq:song-0', mockStorage) === 100,
      'MRU-promoted song-0 survives eviction'
    );
    assert(
      getSongLyricOffsetMs('qq:song-1', mockStorage) === 0,
      'oldest untouched song-1 evicted by LRU'
    );
    assert(
      getSongLyricOffsetMs('qq:song-300', mockStorage) === -1500,
      'newly inserted song-300 persisted'
    );

    // Setting offset back to 0 deletes entry
    clearSongLyricOffsetMs('qq:song-300', mockStorage);
    assert(
      getSongLyricOffsetMs('qq:song-300', mockStorage) === 0 &&
        listStoredLyricOffsets(mockStorage).length === LYRIC_OFFSETS_LRU_LIMIT - 1,
      'clearing offset removes entry cleanly'
    );

    // Oversized dirty keys (> 160 chars) & 16KB UTF-8 byte budget enforcement
    const oversizedKey = `qq:${'x'.repeat(MAX_OFFSET_KEY_LEN + 20)}`;
    setSongLyricOffsetMs(oversizedKey, 800, mockStorage);
    assert(
      getSongLyricOffsetMs(oversizedKey, mockStorage) === 0,
      'rejects oversized dirty key > MAX_OFFSET_KEY_LEN'
    );

    const budgetStore = new Map<string, string>();
    const budgetStorage: LyricOffsetStorageLike = {
      getItem: (k) => budgetStore.get(k) ?? null,
      setItem: (k, v) => {
        budgetStore.set(k, v);
      },
    };
    for (let i = 0; i < 260; i++) {
      const longKey = `netease:${String(i).padStart(4, '0')}-${'k'.repeat(110)}`;
      setSongLyricOffsetMs(longKey, 600, budgetStorage);
    }
    const serializedRaw = budgetStore.get(LYRIC_OFFSETS_STORAGE_KEY) ?? '';
    const actualUtf8Bytes = new TextEncoder().encode(serializedRaw).byteLength;
    assert(
      actualUtf8Bytes <= MAX_OFFSETS_SERIALIZED_BYTES,
      `enforces 16KB UTF-8 byte budget (actual=${actualUtf8Bytes})`
    );
    assert(
      getSongLyricOffsetMs(
        `netease:0259-${'k'.repeat(110)}`,
        budgetStorage
      ) === 600,
      'newest MRU key survives 16KB byte-budget pruning'
    );

    // QuotaExceededError 50% eviction self-healing preserves newly calibrated MRU offset
    const quotaStore = new Map<string, string>();
    const quotaStorage: LyricOffsetStorageLike = {
      getItem: (k) => quotaStore.get(k) ?? null,
      setItem: (k, v) => {
        const parsedLen = (JSON.parse(v) as unknown[]).length;
        if (parsedLen > 40) {
          const err = new Error('QuotaExceededError');
          err.name = 'QuotaExceededError';
          throw err;
        }
        quotaStore.set(k, v);
      },
    };
    for (let i = 0; i < 65; i++) {
      setSongLyricOffsetMs(`qq:q-${i}`, -400, quotaStorage);
    }
    assert(
      getSongLyricOffsetMs('qq:q-64', quotaStorage) === -400,
      'QuotaExceededError self-heals by evicting oldest 50% so newest calibration survives'
    );
    assert(
      listStoredLyricOffsets(quotaStorage).length <= 40,
      'self-healed storage fits strictly within tight quota cap'
    );

    // Atomic resetLyricToolUi & timed/instrumental lyric classification helpers
    let notifyCount = 0;
    const unsub = subscribeLyricToolUi(() => {
      notifyCount += 1;
    });
    resetLyricToolUi(); // already closed -> 0 notifications
    const baselineCount = notifyCount;
    openLyricSearch();
    setLyricAlignMode(true);
    const beforeReset = notifyCount;
    resetLyricToolUi();
    assert(
      notifyCount === beforeReset + 1 &&
        !getLyricToolUiSnapshot().alignMode &&
        !getLyricToolUiSnapshot().searchOpen,
      'resetLyricToolUi atomically resets in 1 notification'
    );
    resetLyricToolUi();
    assert(
      notifyCount === beforeReset + 1 && baselineCount === 0,
      'resetLyricToolUi short-circuits with 0 notifications when already closed'
    );
    unsub();

    const instrumentalPayload: ParsedLyrics = {
      isWordByWord: false,
      hasTrans: false,
      hasRoma: false,
      lines: [{ startMs: 0, durationMs: 4000, text: '纯音乐，请欣赏', words: [] }],
    };
    const unsyncedPayload: ParsedLyrics = {
      isWordByWord: false,
      hasTrans: false,
      hasRoma: false,
      lines: [0, 1, 2, 3].map((idx) => ({
        startMs: idx * 3500,
        durationMs: 3500,
        text: `Plain line ${idx}`,
        words: [],
      })),
    };
    const syncedPayload: ParsedLyrics = {
      isWordByWord: false,
      hasTrans: true,
      hasRoma: false,
      lines: [
        { startMs: 1200, durationMs: 3000, text: 'First timed line', words: [] },
        { startMs: 4800, durationMs: 3200, text: 'Second timed line', words: [] },
      ],
    };
    assert(
      isInstrumentalPlaceholderLyrics(instrumentalPayload) &&
        !hasSearchableLyricLines(instrumentalPayload) &&
        !hasTimedLyricLines(instrumentalPayload),
      'single-line 纯音乐，请欣赏 excluded from searchable & timed lyrics'
    );
    assert(
      !isInstrumentalPlaceholderLyrics(unsyncedPayload) &&
        hasSearchableLyricLines(unsyncedPayload) &&
        !hasTimedLyricLines(unsyncedPayload),
      'unsynced plain-text lyrics remain searchable while disabling offset LRU pollution'
    );
    assert(
      hasSearchableLyricLines(syncedPayload) && hasTimedLyricLines(syncedPayload),
      'normal synced lyrics enable both search & offset calibration'
    );
  });

  console.log(`All ${passed} lyricMotion tests passed!`);
  return { passed };
}

const isBrowser = typeof window !== 'undefined';
if (!isBrowser) {
  runLyricMotionTests();
}
