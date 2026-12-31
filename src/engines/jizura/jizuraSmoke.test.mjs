import { createJizuraRuntime } from './jizuraCore.js';

function assert(cond, msg) {
  if (!cond) throw new Error(`[FAIL] ${msg}`);
}

function createMockCanvasEnv() {
  const stats = {
    invertFilterCount: 0,
    radialGradientCalls: 0,
    createdCanvases: 0,
  };

  class MockPath2D {
    addPath() {}
    closePath() {}
    moveTo() {}
    lineTo() {}
    bezierCurveTo() {}
    quadraticCurveTo() {}
    arc() {}
    arcTo() {}
    ellipse() {}
    rect() {}
  }
  globalThis.Path2D = MockPath2D;

  class MockContext2D {
    constructor(canvas) {
      this.canvas = canvas;
      this.fillStyle = '#000000';
      this.strokeStyle = '#000000';
      this.font = '48px sans-serif';
      this.textAlign = 'left';
      this.textBaseline = 'alphabetic';
      this.globalAlpha = 1;
      this.globalCompositeOperation = 'source-over';
      this.lineWidth = 1;
      this.lineJoin = 'miter';
      this.lineCap = 'butt';
      this.miterLimit = 10;
      this.shadowBlur = 0;
      this.shadowColor = 'transparent';
      this.shadowOffsetX = 0;
      this.shadowOffsetY = 0;
      this.imageSmoothingEnabled = true;
      this._filterVal = 'none';
    }
    get filter() {
      return this._filterVal;
    }
    set filter(v) {
      this._filterVal = String(v);
      if (this._filterVal.includes('invert(1)')) {
        stats.invertFilterCount += 1;
      }
    }
    save() {}
    restore() {}
    scale() {}
    rotate() {}
    translate() {}
    transform() {}
    setTransform() {}
    resetTransform() {}
    getTransform() {
      return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    }
    clearRect() {}
    fillRect() {}
    strokeRect() {}
    beginPath() {}
    closePath() {}
    moveTo() {}
    lineTo() {}
    bezierCurveTo() {}
    quadraticCurveTo() {}
    arc() {}
    arcTo() {}
    ellipse() {}
    rect() {}
    roundRect() {}
    fill() {}
    stroke() {}
    clip() {}
    setLineDash() {}
    getLineDash() {
      return [];
    }
    fillText() {}
    strokeText() {}
    measureText(txt) {
      const s = String(txt || '');
      const match = /(\d+(?:\.\d+)?)px/.exec(this.font || '');
      const px = match ? parseFloat(match[1]) : 40;
      const w = Math.max(4, s.length * px * 0.62);
      return {
        width: w,
        actualBoundingBoxAscent: px * 0.8,
        actualBoundingBoxDescent: px * 0.2,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: w,
        fontBoundingBoxAscent: px * 0.85,
        fontBoundingBoxDescent: px * 0.22,
      };
    }
    drawImage() {}
    createLinearGradient() {
      return { addColorStop() {} };
    }
    createRadialGradient() {
      stats.radialGradientCalls += 1;
      return { addColorStop() {} };
    }
    createPattern() {
      return { setTransform() {} };
    }
    createImageData(w, h) {
      const cw = Math.max(1, w | 0);
      const ch = Math.max(1, h | 0);
      return { width: cw, height: ch, data: new Uint8ClampedArray(cw * ch * 4) };
    }
    getImageData(x, y, w, h) {
      const cw = Math.max(1, w | 0);
      const ch = Math.max(1, h | 0);
      const data = new Uint8ClampedArray(cw * ch * 4);
      data.fill(240);
      return { width: cw, height: ch, data };
    }
    putImageData() {}
  }

  function makeCanvas(w = 2, h = 2) {
    stats.createdCanvases += 1;
    const cv = {
      width: w,
      height: h,
      _ctx: null,
      getContext(type) {
        if (type !== '2d') return null;
        if (!this._ctx) this._ctx = new MockContext2D(this);
        return this._ctx;
      },
    };
    return cv;
  }

  globalThis.document = {
    createElement(tag) {
      if (tag === 'canvas') return makeCanvas(2, 2);
      return {};
    },
  };

  return { stats, makeCanvas };
}

function run() {
  const { stats, makeCanvas } = createMockCanvasEnv();
  const J = createJizuraRuntime();

  const sampleLrc = [
    '[00:01.00]星轨在黑夜旋转',
    '[00:04.20]Midnight city lights glow through the rain',
    '[00:07.80]微光落在纸页与墨痕之间',
    '[00:11.20]我们顺着鼓点跃入深海',
    '[00:15.00]Every heartbeat echoes across the stage',
    '[00:18.60]直到天亮前最后一帧海报定格',
  ].join('\n');

  const makePlan = (styleId, seed, overrides = {}) => {
    const project = J.defaultProject();
    project.title = '星夜巡游';
    project.artist = 'ScaiomMusic';
    project.lyrics = sampleLrc;
    project.style = styleId;
    project.seed = seed;
    project.aspect = '16:9';
    project.res = 1080;
    project.fps = 60;
    project.extra = true;
    project.extra2 = true;
    project.wa = true;
    project.typo = true;
    project.kinetic = true;
    project.unify = true;
    project.fx = {
      ...project.fx,
      motion: 0.72,
      glitch: 0.42,
      chroma: 0.62,
      decor: 0.5,
      density: 0.52,
      texture: 0.65,
      flash: false,
      onTwos: false,
      koma: 0,
      hud: 'auto',
      bgSwitch: 0.36,
    };
    project.overrides = overrides;
    return J.plan(project, { duration: 24 });
  };

  console.log('Running JIZURA offscreen Node smoke tests...');

  // 1. Dark-bg paper pre-inversion (zero ctx.filter = invert(1)) + liveBeat + realtimePerf
  const renderer = new J.Renderer();
  const mainCv = makeCanvas(2560, 1440);
  const ctx = mainCv.getContext('2d');

  const darkPlan = makePlan('noir', 1337);
  // Ensure paper texture is active on noir scheme for verification
  darkPlan.style.texture.paper = Math.max(darkPlan.style.texture.paper || 0, 0.5);

  const liveBeat = { since: 0.045, len: 0.48, index: 5, pulse: 0.88 };
  renderer.frame(ctx, darkPlan, 2.0, {
    scale: mainCv.width / darkPlan.W,
    liveEnergy: 0.82,
    liveBeat,
    realtimePerf: true,
    backdropBlend: 0.35,
  });
  assert(
    stats.invertFilterCount === 0,
    `Expected 0 ctx.filter='invert(1)' calls, got ${stats.invertFilterCount}`
  );
  assert(
    renderer.paperCache.has(`${darkPlan.W}x${darkPlan.H}:inv`),
    'Expected pre-inverted paper texture cached under WxH:inv'
  );
  console.log('  PASS  dark-bg pre-inverted paper texture eliminates ctx.filter=invert(1)');

  // 2. Vignette + bg lift radial gradient caching across repeated frames (strict 0 new allocations)
  const cutAt2 = J.cutAt(darkPlan, 2.0);
  const savedBg = cutAt2?.bg;
  const savedDecor = cutAt2?.decor;
  if (cutAt2) {
    cutAt2.bg = 'none';
    cutAt2.decor = [];
  }
  renderer.frame(ctx, darkPlan, 2.01, {
    scale: mainCv.width / darkPlan.W,
    liveEnergy: 0.65,
    liveBeat,
    realtimePerf: true,
  });
  const gradsAfterWarm = stats.radialGradientCalls;
  for (let i = 1; i <= 8; i++) {
    renderer.frame(ctx, darkPlan, 2.01 + i * 0.02, {
      scale: mainCv.width / darkPlan.W,
      liveEnergy: 0.65,
      liveBeat: { since: 0.04 + i * 0.02, len: 0.48, index: 5, pulse: 0.6 },
      realtimePerf: true,
    });
  }
  const gradsDelta = stats.radialGradientCalls - gradsAfterWarm;
  if (cutAt2) {
    cutAt2.bg = savedBg;
    cutAt2.decor = savedDecor;
  }
  assert(
    gradsDelta === 0 && renderer._vigCache.has(ctx) && renderer._bgLiftCache.has(ctx),
    `Expected 0 new vignette/bg-lift radial gradients across 8 frames, got delta=${gradsDelta}`
  );
  console.log('  PASS  vignette & bg-lift radial gradients cached (0 new allocations across 8 frames)');

  // 3. transACache verification: force a transition cut and render 10 frames within transition window
  const transPlan = makePlan('crimson', 2026);
  const cut1 = transPlan.cuts.find((c, idx) => idx > 0 && transPlan.cuts[idx - 1]);
  assert(Boolean(cut1), 'Expected at least 2 cuts in plan');
  const prevCut = transPlan.cuts[cut1.index - 1];
  cut1.start = prevCut.end;
  cut1.dur = Math.max(1.2, cut1.end - cut1.start);
  cut1.trans = Object.keys(J.TRANS)[0];
  cut1.transDur = 0.35;

  for (let f = 0; f < 10; f++) {
    const tFrame = cut1.start + 0.01 + f * 0.02;
    renderer.frame(ctx, transPlan, tFrame, {
      scale: mainCv.width / transPlan.W,
      liveEnergy: 0.7,
      liveBeat: { since: f * 0.02, len: 0.5, index: 12, pulse: 0.75 },
      realtimePerf: true,
    });
  }
  assert(
    renderer.transACache && renderer.transACache.hits >= 8,
    `Expected transACache.hits >= 8 across 10 transition frames, got ${renderer.transACache?.hits}`
  );
  console.log(`  PASS  transACache hit ${renderer.transACache.hits}/9 subsequent transition frames`);

  // 4. Full-FX 2K export (`realtimePerf: false`) + transparent PNG mode (`transparent: true`)
  const lightPlan = makePlan('paper', 8888);
  renderer.frame(ctx, lightPlan, 5.2, {
    scale: mainCv.width / lightPlan.W,
    liveEnergy: 0.55,
    liveBeat,
    realtimePerf: false,
    transparent: false,
  });
  renderer.frame(ctx, lightPlan, 5.2, {
    scale: mainCv.width / lightPlan.W,
    liveEnergy: 0.55,
    liveBeat,
    realtimePerf: false,
    transparent: true,
  });
  console.log('  PASS  full-FX (realtimePerf=false) and transparent 2K snapshot rendering');

  // 5. F8 Single-line storyboard lock via `lineSnapshot` + `project.overrides`
  const snap0 = J.lineSnapshot(darkPlan, 0);
  assert(Array.isArray(snap0) && snap0.length > 0, 'Expected valid lineSnapshot for line 0');
  const rerolledWithLock = makePlan('noir', 999991, {
    0: { lock: true, lockedCuts: snap0, lockedSeed: darkPlan.lines[0]?.seed },
  });
  const origLine0Cuts = darkPlan.cuts.filter((c) => c.line === 0);
  const lockedLine0Cuts = rerolledWithLock.cuts.filter((c) => c.line === 0);
  assert(
    lockedLine0Cuts.length === origLine0Cuts.length &&
      lockedLine0Cuts[0].layout === origLine0Cuts[0].layout &&
      lockedLine0Cuts[0].seed === origLine0Cuts[0].seed,
    'Expected locked line 0 layout & seed to survive full-song reroll'
  );
  console.log('  PASS  lineSnapshot + overrides preserves locked highlight line across rerolls');

  // 6. Memory cleanup via `dispose()`
  renderer.dispose();
  J.glyphs.clear();
  J.metrics.clear();
  assert(renderer.paperCache.size === 0, 'Expected paperCache cleared on dispose');
  assert(renderer.transACache === null, 'Expected transACache nulled on dispose');
  assert(renderer.morphCache === null, 'Expected morphCache nulled on dispose');
  assert(renderer.scratch.width === 0 && renderer.scratch.height === 0, 'Expected 2K offscreen scratch shrunk to 0x0');
  console.log('  PASS  renderer.dispose() releases 2K offscreen canvases and caches');

  console.log('All 6 JIZURA smoke tests passed!');
}

run();
