export interface JizuraScheme {
  bg: string;
  fg: string;
  sub: string;
  accent: string;
  accent2: string;
  ink: string;
  dim: string;
  ghostA: string;
  ghostB: string;
  grad?: [string, string];
  paper?: boolean;
  swap?: boolean;
}

export interface JizuraStyleDef {
  name: string;
  desc: string;
  schemes: JizuraScheme[];
  moods?: string[];
  set?: string;
  hud?: boolean;
  glow?: number;
}

export interface JizuraCut {
  index: number;
  line: number;
  start: number;
  end: number;
  dur: number;
  text: string;
  lineText: string;
  layout: string;
  scheme: number;
}

export interface JizuraPlan {
  version: number;
  title: string;
  artist: string;
  W: number;
  H: number;
  fps: number;
  duration: number;
  styleKey: string;
  style: JizuraStyleDef;
  seed: number;
  lang: string;
  cuts: JizuraCut[];
  lines: Array<{
    index: number;
    text: string;
    start: number;
    end: number;
    visEnd: number;
    interlude?: boolean;
    seed?: number;
  }>;
  events: Array<{ t: number; type: string; amp: number; dur: number }>;
}

export interface JizuraProject {
  version: number;
  timingOrder?: number;
  title: string;
  artist: string;
  lyrics: string;
  style: string;
  mood?: string | null;
  extra: boolean;
  extra2: boolean;
  wa: boolean;
  horror: boolean;
  typo: boolean;
  kinetic: boolean;
  lang: 'auto' | 'ja' | 'zh-Hant' | 'zh-Hans' | 'ko' | 'en';
  keyBg: 'off' | 'green' | 'black';
  unify: boolean;
  typeset: boolean;
  centerFree: boolean;
  seed: number;
  aspect: '16:9' | '21:9' | '4:3' | '1:1' | '4:5' | '3:4' | '9:16';
  res: number;
  fps: number;
  fx: {
    motion: number;
    glitch: number;
    chroma: number;
    decor: number;
    density: number;
    texture: number;
    flash: boolean;
    onTwos: boolean;
    koma: number;
    hud: 'auto' | 'on' | 'off';
    bgSwitch: number;
    hideNo: boolean;
    hideTime: boolean;
  };
  timing: {
    bpm: number;
    offset: number;
    snap: boolean;
    tail: number;
    lastDur: number;
    tailFixed: boolean;
    lineTimes: Record<number, number>;
    lineScale: number;
    useAudioLength?: boolean;
  };
  fadeOut: { video: number; audio: number };
  overrides: Record<string, unknown>;
  locks: { tech: Record<string, unknown>; params: Record<string, unknown> };
  colors: { enabled: boolean };
  fonts: Record<string, unknown>;
  enabled?: Record<string, Record<string, boolean>>;
}

export interface JizuraLiveBeat {
  since: number;
  len: number;
  index: number;
  pulse?: number;
}

export interface JizuraFrameOptions {
  scale?: number;
  transparent?: boolean;
  backdropBlend?: number;
  liveEnergy?: number;
  liveBeat?: JizuraLiveBeat | null;
  reduceMotion?: boolean;
  realtimePerf?: boolean;
  fast?: boolean;
  noPost?: boolean;
  noHud?: boolean;
  noTrans?: boolean;
  noGhost?: boolean;
}

export interface JizuraRenderer {
  frame(
    ctx: CanvasRenderingContext2D,
    plan: JizuraPlan,
    t: number,
    opt?: JizuraFrameOptions
  ): void;
  paper(W: number, H: number, inverted?: boolean): HTMLCanvasElement;
  dispose(): void;
  paperCache: Map<string, HTMLCanvasElement>;
  transACache?: { plan: JizuraPlan; key: string; hits: number } | null;
}

export interface JizuraRuntime {
  STYLES: Record<string, JizuraStyleDef>;
  STYLE_ORDER: string[];
  defaultProject(): JizuraProject;
  plan(
    project: JizuraProject,
    audio?: { duration?: number; beats?: number[]; energy?: number[]; energyRate?: number } | null
  ): JizuraPlan;
  cutAt(plan: JizuraPlan, t: number): JizuraCut | null;
  lineSnapshot(plan: JizuraPlan, lineIndex: number): unknown[] | null;
  titleSnapshot(plan: JizuraPlan): Record<string, unknown> | null;
  Renderer: new () => JizuraRenderer;
  setCustomFontOverride(family: string | null): void;
  glyphs: { clear(): void };
  metrics: { clear(): void };
}

export function createJizuraRuntime(): JizuraRuntime;
