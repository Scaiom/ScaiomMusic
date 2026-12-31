import {
  computeStageScenePresetPatch,
  createIdleStorageBatcher,
  type StageScenePresetConfig,
  type StageScenePresetStateSlice,
} from './stageScenePreset.ts';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`[FAIL] ${message}`);
  }
}

function makeBaseState(): StageScenePresetStateSlice {
  return {
    stageMode: 'classic',
    playerStyle: 'editorial',
    lyricsLayout: 'split',
    lyricStyle: 'editorial-bold',
    lyricMotionStyle: 'amll-spring',
    lyricFontScale: 1,
    depthBlurEnabled: true,
    depthBlurAmount: 1,
    bgBlur: 68,
    foliaTheme: 'folia-orbit',
    foliaConfig: {
      atmosphereLevel: 'balanced',
      showBackdropEcho: true,
    },
    jizuraConfig: {
      styleId: 'auto',
      blendAlbumBackdrop: false,
      backdropBlend: 0.56,
      resolutionMode: '2k',
      fpsMode: '60',
    },
  };
}

export function runStageScenePresetTests(): { passed: number } {
  let passed = 0;
  const test = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running stageScenePreset atomic transaction & idle batcher tests...');

  test('computes single atomic patch across all 13 fields and syncs lyricsLayout', () => {
    const base = makeBaseState();
    const foliaPreset: StageScenePresetConfig = {
      stageMode: 'folia',
      playerStyle: 'lyricify',
      lyricStyle: 'apple-glow',
      lyricMotionStyle: 'silky-fluid',
      lyricFontScale: 1.05,
      depthBlurEnabled: true,
      depthBlurAmount: 0.85,
      bgBlur: 26,
      foliaTheme: 'folia-fume',
      foliaAtmosphereLevel: 'vivid',
      jizuraStyleId: 'noir',
      jizuraBlendAlbumBackdrop: true,
      jizuraBackdropBlend: 0.65,
    };

    const tx = computeStageScenePresetPatch(base, foliaPreset);
    assert(tx.changed === true, 'transaction should report changed');
    assert(tx.visualChanged === true, 'visual prefs should report changed');
    assert(tx.theaterChanged === true, 'theater prefs should report changed');
    assert(tx.patch !== null, 'patch should exist');
    assert(tx.patch?.stageMode === 'folia', 'stageMode updated to folia');
    assert(tx.patch?.playerStyle === 'lyricify', 'playerStyle updated to lyricify');
    assert(
      tx.patch?.lyricsLayout === 'centered',
      'lyricify playerStyle must atomically set lyricsLayout to centered'
    );
    assert(tx.patch?.lyricStyle === 'apple-glow', 'lyricStyle updated');
    assert(tx.patch?.lyricMotionStyle === 'silky-fluid', 'lyricMotionStyle updated');
    assert(tx.patch?.lyricFontScale === 1.05, 'lyricFontScale updated');
    const merged = { ...base, ...tx.patch };
    assert(
      !('depthBlurEnabled' in (tx.patch ?? {})) &&
        merged.depthBlurEnabled === true,
      'unchanged depthBlurEnabled omitted from diff patch while remaining true in merged state'
    );
    assert(tx.patch?.depthBlurAmount === 0.85, 'depthBlurAmount updated');
    assert(tx.patch?.bgBlur === 26, 'bgBlur updated');
    assert(tx.patch?.foliaTheme === 'folia-fume', 'foliaTheme updated');
    assert(
      tx.patch?.foliaConfig?.atmosphereLevel === 'vivid' &&
        tx.patch?.foliaConfig?.showBackdropEcho === true,
      'foliaConfig preserves showBackdropEcho while updating atmosphereLevel'
    );
    assert(
      tx.patch?.jizuraConfig?.styleId === 'noir' &&
        tx.patch?.jizuraConfig?.blendAlbumBackdrop === true &&
        tx.patch?.jizuraConfig?.backdropBlend === 0.65 &&
        tx.patch?.jizuraConfig?.resolutionMode === '2k' &&
        tx.patch?.jizuraConfig?.fpsMode === '60',
      'jizuraConfig preserves resolutionMode/fpsMode while updating preset fields'
    );
  });

  test('preserves foliaConfig & jizuraConfig object references when unchanged', () => {
    const base = makeBaseState();
    const appleGlowPreset: StageScenePresetConfig = {
      stageMode: 'classic',
      playerStyle: 'apple',
      lyricStyle: 'apple-glow',
      lyricMotionStyle: 'amll-spring',
      lyricFontScale: 1,
      depthBlurEnabled: true,
      depthBlurAmount: 1,
      bgBlur: 28,
      foliaTheme: 'folia-orbit',
      foliaAtmosphereLevel: 'balanced',
      jizuraStyleId: 'auto',
      jizuraBlendAlbumBackdrop: false,
      jizuraBackdropBlend: 0.56,
    };

    const tx = computeStageScenePresetPatch(base, appleGlowPreset);
    assert(tx.changed === true, 'visual fields changed');
    assert(tx.visualChanged === true, 'visualChanged is true');
    assert(
      tx.theaterChanged === false,
      'theaterChanged must be false when stageMode/folia/jizura are untouched'
    );
    assert(
      tx.patch !== null && !('foliaConfig' in tx.patch),
      'unchanged foliaConfig must not be replaced'
    );
    assert(
      tx.patch !== null && !('jizuraConfig' in tx.patch),
      'unchanged jizuraConfig must not be replaced'
    );
  });

  test('short-circuits with patch=null when preset matches all 13 state fields', () => {
    const base = makeBaseState();
    const identicalCfg: StageScenePresetConfig = {
      stageMode: 'classic',
      playerStyle: 'editorial',
      lyricStyle: 'editorial-bold',
      lyricMotionStyle: 'amll-spring',
      lyricFontScale: 1,
      depthBlurEnabled: true,
      depthBlurAmount: 1,
      bgBlur: 68,
      foliaTheme: 'folia-orbit',
      foliaAtmosphereLevel: 'balanced',
      jizuraStyleId: 'auto',
      jizuraBlendAlbumBackdrop: false,
      jizuraBackdropBlend: 0.56,
    };

    const tx = computeStageScenePresetPatch(base, identicalCfg);
    assert(tx.changed === false, 'no-op must report changed=false');
    assert(tx.patch === null, 'no-op must return null patch');
  });

  test('handles depthBlurEnabled + remembered depthBlurAmount semantics accurately', () => {
    const base = makeBaseState();

    // Disabled blur with remembered non-zero amount keeps remembered amount while disabling blur
    const disabledWithMemory = computeStageScenePresetPatch(base, {
      stageMode: 'classic',
      playerStyle: 'editorial',
      lyricStyle: 'editorial-bold',
      lyricMotionStyle: 'amll-spring',
      lyricFontScale: 1,
      depthBlurEnabled: false,
      depthBlurAmount: 1.25,
      bgBlur: 68,
      foliaTheme: 'folia-orbit',
      foliaAtmosphereLevel: 'balanced',
      jizuraStyleId: 'auto',
      jizuraBlendAlbumBackdrop: false,
      jizuraBackdropBlend: 0.56,
    });
    assert(
      disabledWithMemory.patch?.depthBlurEnabled === false &&
        disabledWithMemory.patch?.depthBlurAmount === 1.25,
      'disabled depth blur preserves remembered non-zero depthBlurAmount'
    );

    // Enabled blur with 0 amount recovers default amount 1
    const enabledFromZero = computeStageScenePresetPatch(
      { ...base, depthBlurEnabled: false, depthBlurAmount: 0 },
      {
        stageMode: 'classic',
        playerStyle: 'editorial',
        lyricStyle: 'editorial-bold',
        lyricMotionStyle: 'amll-spring',
        lyricFontScale: 1,
        depthBlurEnabled: true,
        depthBlurAmount: 0,
        bgBlur: 68,
        foliaTheme: 'folia-orbit',
        foliaAtmosphereLevel: 'balanced',
        jizuraStyleId: 'auto',
        jizuraBlendAlbumBackdrop: false,
        jizuraBackdropBlend: 0.56,
      }
    );
    assert(
      enabledFromZero.patch?.depthBlurEnabled === true &&
        enabledFromZero.patch?.depthBlurAmount === 1,
      'enabled depth blur with 0 amount restores default 1.0 depthBlurAmount'
    );
  });

  test('coalesces rapid storage writes off the hot frame and flushes once on idle', () => {
    const store = new Map<string, string>();
    let setItemCalls = 0;
    let serializeCalls = 0;
    let idleCallback: (() => void) | null = null;
    let scheduleCount = 0;

    const batcher = createIdleStorageBatcher({
      getStorage: () => ({
        setItem(k, v) {
          setItemCalls += 1;
          store.set(k, v);
        },
      }),
      scheduleIdle: (cb) => {
        scheduleCount += 1;
        idleCallback = cb;
        return 1;
      },
      cancelIdle: () => {
        idleCallback = null;
      },
    });

    // Simulate 13 rapid writes across 2 keys in the same click frame
    for (let i = 1; i <= 8; i++) {
      batcher.scheduleWrite('scaiom:player-visual-prefs', () => {
        serializeCalls += 1;
        return JSON.stringify({ step: i });
      });
    }
    for (let j = 1; j <= 5; j++) {
      batcher.scheduleWrite('scaiom:theater-prefs', () => {
        serializeCalls += 1;
        return JSON.stringify({ modeStep: j });
      });
    }

    assert(
      setItemCalls === 0 && serializeCalls === 0,
      '0 synchronous JSON.stringify or localStorage.setItem during click frame'
    );
    assert(scheduleCount === 1, 'schedules only 1 coalesced idle callback');
    assert(batcher.getPendingCount() === 2, '2 unique keys pending');

    const cbToRun = idleCallback as (() => void) | null;
    assert(cbToRun !== null, 'idle callback registered');
    if (cbToRun) cbToRun();

    assert(
      serializeCalls === 2 && setItemCalls === 2,
      'flushes only latest snapshot per unique key (2 writes instead of 13)'
    );
    assert(
      store.get('scaiom:player-visual-prefs') === '{"step":8}',
      'persists latest visual prefs value'
    );
    assert(
      store.get('scaiom:theater-prefs') === '{"modeStep":5}',
      'persists latest theater prefs value'
    );
  });

  console.log(`All ${passed} stageScenePreset tests passed!`);
  return { passed };
}

runStageScenePresetTests();
