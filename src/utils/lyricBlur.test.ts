import type { LyricStyle } from '../types/music';
import {
  DEFAULT_BG_BLUR,
  DEFAULT_DEPTH_BLUR_AMOUNT,
  MAX_BG_BLUR,
  MAX_DEPTH_BLUR_AMOUNT,
  MAX_LYRIC_DEPTH_BLUR_PX,
  MIN_BG_BLUR,
  MIN_DEPTH_BLUR_AMOUNT,
  clampBgBlur,
  clampDepthBlurAmount,
  computeLyricLineDepthBlurPx,
  computeMinDistanceToActiveLines,
  resolveEffectiveDepthBlurAmount,
} from './lyricBlur.ts';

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
      `[FAIL] ${label}: expected ${expected.toFixed(4)} ± ${eps}, got ${actual.toFixed(4)}`
    );
  }
}

export function runLyricBlurTests(): { passed: number } {
  let passed = 0;
  const test = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running lyricBlur unit tests...');

  test('clampDepthBlurAmount bounds and sanitizes inputs', () => {
    assert(
      clampDepthBlurAmount(-0.5) === MIN_DEPTH_BLUR_AMOUNT,
      'negative clamps to 0'
    );
    assert(
      clampDepthBlurAmount(5) === MAX_DEPTH_BLUR_AMOUNT,
      'high clamps to 2'
    );
    assert(
      clampDepthBlurAmount(Number.NaN) === DEFAULT_DEPTH_BLUR_AMOUNT,
      'NaN falls back to 1'
    );
    assert(
      clampDepthBlurAmount(1.356) === 1.36,
      'rounds cleanly to 2 decimal places'
    );
  });

  test('clampBgBlur bounds and rounds inputs', () => {
    assert(clampBgBlur(0) === MIN_BG_BLUR, 'low clamps to 16');
    assert(clampBgBlur(999) === MAX_BG_BLUR, 'high clamps to 120');
    assert(
      clampBgBlur(Number.POSITIVE_INFINITY) === DEFAULT_BG_BLUR,
      'Infinity falls back to 68'
    );
    assert(clampBgBlur(71.6) === 72, 'rounds to nearest integer px');
  });

  test('resolveEffectiveDepthBlurAmount respects enabled toggle', () => {
    assert(
      resolveEffectiveDepthBlurAmount(false, 1.5) === 0,
      'disabled yields 0 even when remembered amount > 0'
    );
    assert(
      resolveEffectiveDepthBlurAmount(true, 1.5) === 1.5,
      'enabled returns clamped amount'
    );
    assert(
      resolveEffectiveDepthBlurAmount(true, 0) === 0,
      'enabled with 0 yields 0'
    );
  });

  test('active, hovered/browsing, or zero-strength lines always return 0px blur', () => {
    const styles: LyricStyle[] = ['apple-glow', 'amll-duet', 'editorial-bold'];
    for (const lyricStyle of styles) {
      assert(
        computeLyricLineDepthBlurPx({
          distance: 3,
          isActive: true,
          isHoveredOrBrowsing: false,
          lyricStyle,
          motionBlurMultiplier: 1.18,
          depthBlurStrength: 2,
        }) === 0,
        `${lyricStyle} active line must never blur`
      );
      assert(
        computeLyricLineDepthBlurPx({
          distance: 3,
          isActive: false,
          isHoveredOrBrowsing: true,
          lyricStyle,
          motionBlurMultiplier: 1.18,
          depthBlurStrength: 2,
        }) === 0,
        `${lyricStyle} hovered/browsing line must clear blur immediately`
      );
      assert(
        computeLyricLineDepthBlurPx({
          distance: 3,
          isActive: false,
          isHoveredOrBrowsing: false,
          lyricStyle,
          motionBlurMultiplier: 1.18,
          depthBlurStrength: 0,
        }) === 0,
        `${lyricStyle} 0% blur strength must yield crisp 0px`
      );
    }
  });

  test('100% baseline matches historical per-style optical curve exactly', () => {
    assertNear(
      computeLyricLineDepthBlurPx({
        distance: 1,
        isActive: false,
        isHoveredOrBrowsing: false,
        lyricStyle: 'editorial-bold',
        motionBlurMultiplier: 1,
        depthBlurStrength: 1,
      }),
      0.65,
      1e-6,
      'editorial distance 1'
    );
    assertNear(
      computeLyricLineDepthBlurPx({
        distance: 2,
        isActive: false,
        isHoveredOrBrowsing: false,
        lyricStyle: 'amll-duet',
        motionBlurMultiplier: 1,
        depthBlurStrength: 1,
      }),
      2.15,
      1e-6,
      'amll distance 2'
    );
    assertNear(
      computeLyricLineDepthBlurPx({
        distance: 3,
        isActive: false,
        isHoveredOrBrowsing: false,
        lyricStyle: 'apple-glow',
        motionBlurMultiplier: 1,
        depthBlurStrength: 1,
      }),
      2.6,
      1e-6,
      'apple-glow distance 3'
    );
  });

  test('scales monotonically across 50% -> 100% -> 200% and caps safely within optical bleed', () => {
    const low = computeLyricLineDepthBlurPx({
      distance: 2,
      isActive: false,
      isHoveredOrBrowsing: false,
      lyricStyle: 'apple-glow',
      motionBlurMultiplier: 1,
      depthBlurStrength: 0.5,
    });
    const mid = computeLyricLineDepthBlurPx({
      distance: 2,
      isActive: false,
      isHoveredOrBrowsing: false,
      lyricStyle: 'apple-glow',
      motionBlurMultiplier: 1,
      depthBlurStrength: 1,
    });
    const high = computeLyricLineDepthBlurPx({
      distance: 2,
      isActive: false,
      isHoveredOrBrowsing: false,
      lyricStyle: 'apple-glow',
      motionBlurMultiplier: 1,
      depthBlurStrength: 2,
    });
    assert(low < mid && mid < high, 'blur increases monotonically with strength');
    assertNear(low, 0.925, 1e-6, '50% strength halves baseline');
    assertNear(high, 3.7, 1e-6, '200% strength doubles baseline');

    const extreme = computeLyricLineDepthBlurPx({
      distance: 20,
      isActive: false,
      isHoveredOrBrowsing: false,
      lyricStyle: 'amll-duet',
      motionBlurMultiplier: 2,
      depthBlurStrength: 2,
    });
    assertNear(
      extreme,
      MAX_LYRIC_DEPTH_BLUR_PX,
      1e-6,
      'caps cleanly at MAX_LYRIC_DEPTH_BLUR_PX'
    );
  });

  test('concurrent activeIndices force 0px blur for every active line and measure distance to nearest active row', () => {
    const activeIndices = [4, 5, 7];
    assert(
      computeMinDistanceToActiveLines(4, activeIndices, 4) === 0 &&
        computeMinDistanceToActiveLines(5, activeIndices, 4) === 0 &&
        computeMinDistanceToActiveLines(7, activeIndices, 4) === 0,
      'every line in activeIndices has optical distance 0'
    );
    assert(
      computeMinDistanceToActiveLines(6, activeIndices, 4) === 1,
      'row sandwiched between active lines 5 and 7 has distance 1'
    );
    assert(
      computeMinDistanceToActiveLines(2, activeIndices, 4) === 2,
      'row 2 measures distance to nearest active line 4'
    );
    assert(
      computeMinDistanceToActiveLines(10, [], 4) === 6,
      'empty activeIndices falls back cleanly to primary index'
    );

    const styles: LyricStyle[] = ['apple-glow', 'amll-duet', 'editorial-bold'];
    for (const lyricStyle of styles) {
      for (const activeIdx of activeIndices) {
        assert(
          computeLyricLineDepthBlurPx({
            distance: 3,
            isActive: false,
            lineIndex: activeIdx,
            activeIndices,
            isHoveredOrBrowsing: false,
            lyricStyle,
            motionBlurMultiplier: 1.18,
            depthBlurStrength: 2,
          }) === 0,
          `${lyricStyle} line ${activeIdx} inside activeIndices MUST force 0px blur`
        );
      }
      assert(
        computeLyricLineDepthBlurPx({
          distance: computeMinDistanceToActiveLines(6, activeIndices, 4),
          isActive: false,
          lineIndex: 6,
          activeIndices,
          isHoveredOrBrowsing: false,
          lyricStyle,
          motionBlurMultiplier: 1,
          depthBlurStrength: 1,
        }) > 0,
        `${lyricStyle} inactive line outside activeIndices receives calibrated bokeh blur`
      );
    }
  });

  test('sandwiched row inside concurrent duet/BG cluster receives 0.55x attenuation & high lyricFontScale damps max blur cap', () => {
    const clusterActive = [4, 6];
    const styles: LyricStyle[] = ['apple-glow', 'amll-duet', 'editorial-bold'];

    for (const lyricStyle of styles) {
      for (const isPast of [false, true]) {
        const outerBlur = computeLyricLineDepthBlurPx({
          distance: 1,
          isActive: false,
          lineIndex: isPast ? 3 : 7,
          activeIndices: clusterActive,
          isHoveredOrBrowsing: false,
          lyricStyle,
          motionBlurMultiplier: 1,
          depthBlurStrength: 1.5,
          isPast,
        });
        const sandwichedBlur = computeLyricLineDepthBlurPx({
          distance: 1,
          isActive: false,
          lineIndex: 5,
          activeIndices: clusterActive,
          isHoveredOrBrowsing: false,
          lyricStyle,
          motionBlurMultiplier: 1,
          depthBlurStrength: 1.5,
          isPast,
        });
        assertNear(
          sandwichedBlur,
          outerBlur * 0.55,
          1e-6,
          `${lyricStyle} (isPast=${isPast}) sandwiched line 5 attenuated to 0.55x`
        );
      }
    }

    // Font scale <= 1.15 keeps full MAX_LYRIC_DEPTH_BLUR_PX (10.4px)
    for (const scale of [0.85, 1.0, 1.15]) {
      const capped = computeLyricLineDepthBlurPx({
        distance: 20,
        isActive: false,
        isHoveredOrBrowsing: false,
        lyricStyle: 'amll-duet',
        motionBlurMultiplier: 2,
        depthBlurStrength: 2,
        isPast: false,
        lyricFontScale: scale,
      });
      assertNear(
        capped,
        MAX_LYRIC_DEPTH_BLUR_PX,
        1e-6,
        `lyricFontScale=${scale} keeps full 10.4px cap`
      );
    }

    // Font scale > 1.15 smoothly damps max cap within 44px optical bleed gutter
    for (const scale of [1.35, 1.6]) {
      const damped = computeLyricLineDepthBlurPx({
        distance: 20,
        isActive: false,
        isHoveredOrBrowsing: false,
        lyricStyle: 'amll-duet',
        motionBlurMultiplier: 2,
        depthBlurStrength: 2,
        isPast: false,
        lyricFontScale: scale,
      });
      const expectedCap = MAX_LYRIC_DEPTH_BLUR_PX / Math.sqrt(scale / 1.15);
      assertNear(
        damped,
        expectedCap,
        1e-6,
        `lyricFontScale=${scale} damps max blur to ${expectedCap.toFixed(4)}px`
      );
      assert(
        damped * 3 + 14 < 44,
        `3σ blur halo + 14px kinetic travel stays strictly inside 44px optical bleed for scale=${scale}`
      );
    }
  });

  console.log(`All ${passed} lyricBlur tests passed!`);
  return { passed };
}

runLyricBlurTests();
