/**
 * 2D Architectural Venue Seat Geometry & Binaural Acoustic Telemetry Engine
 * for Live Concert Mode.
 *
 * Models three physically distinct concert architectures with spacious, museum-grade
 * architectural seating blocks, generous breathing aisles, subtle stage-facing front
 * accent lines, and physically grounded 3D seat-orientation binaural azimuths
 * (`[-62°..+62°]`, strictly antisymmetric around `seatX = 0`):
 *
 * - `livehouse`: ~650-cap brick & steel-truss club (18m W x 26m D x 7.5m H),
 *                wide stage with dual sub arrays + 8 architectural zones (incl. 2F U-balcony)
 * - `arena`:     ~18,000-cap enclosed concrete dome arena (110m W x 145m L x 34m dome),
 *                unified thrust T-stage + 7 floor zones (F1..F7) + 2 horseshoe rings (101..109, 301..311) = 27 zones
 * - `stadium`:   ~70,000-cap LA SoFi Stadium ETFE canopy bowl (265m N-S x 210m E-W x 58m canopy),
 *                Taylor Swift "The Eras Tour" unified curved North Main Stage + Runway +
 *                central Diamond Stage + front T-tip + 6 crisp floor zones (A1/A2/B1/B2 & side-by-side C1/C2) +
 *                3 radially aligned equal-arc bowl rings (7 numbered sectors each) = 27 zones
 *
 * Pure deterministic math with zero browser/DOM dependencies so both Web UI and
 * Node unit tests share identical section geometry and acoustic telemetry.
 */

import type { ConcertVenueId } from './concertModeEngine';

export interface ConcertSeatCoord {
  seatX: number; // [-1..1] 左(-1/西) <-> 中(0) <-> 右(+1/东)
  seatY: number; // [-1..1] 上(-1/北) <-> 中(0) <-> 下(+1/南)
}

export type ConcertElevationTier =
  | 'pit'
  | 'floor'
  | 'lower-bowl'
  | 'club-mid'
  | 'upper-stand';

export type ConcertSectionVisualGroup =
  | 'floor-vip'
  | 'lower-premium'
  | 'lower-bowl'
  | 'mid-bowl'
  | 'upper-bowl'
  | 'console';

export interface ConcertVenueSection {
  id: string;
  venue: ConcertVenueId;
  name: string;
  shortName: string;
  tier: ConcertElevationTier;
  anchor: ConcertSeatCoord;
  acousticHint: string;
}

export type SeatPoint2D = readonly [number, number];
export type SeatSegment2D = readonly [SeatPoint2D, SeatPoint2D];

export interface ConcertSeatPolygonBlock extends ConcertVenueSection {
  /** Short clean code printed centered on the venue block (e.g. 'A1', 'C111', '121', '228', '528') */
  code: string;
  visualGroup: ConcertSectionVisualGroup;
  ringLabel?: 'FLOOR' | '1F' | '2F' | '3F';
  /** Polygon vertices in normalized [-1, 1] venue coordinates */
  points: ReadonlyArray<SeatPoint2D>;
  /** Optional subtle stage-facing front edge accent segments */
  row1Edges?: ReadonlyArray<SeatSegment2D>;
  /** Optional explicit label position if geometric centroid is visually offset */
  labelPos?: SeatPoint2D;
  /** Whether shown in the minimalist 4-pill quick-jump bar */
  isQuickPreset?: boolean;
}

export interface ConcertSeatTelemetry {
  venue: ConcertVenueId;
  seatX: number;
  seatY: number;
  seatDistance: number;        // [0..1] 0=最近护栏VIP, 1=最远顶层看台
  stageDistanceMeters: number; // 到主舞台/钻石台/主线阵PA的真实物理距离（米）
  compassAngleDeg: number;     // [-180..180] 相对舞台焦点的方位角（0°=正南中轴，+90°=东/右，-90°=西/左）
  binauralAzimuthDeg: number;  // [-65..+65] 真实座椅朝向3D双耳声像偏角（负=舞台偏左/西看台，0=居中，正=舞台偏右/东看台）
  paOffAxisNorm: number;       // [0..1] PA线阵号角偏轴度（0=正轴黄金覆盖，1=大偏角/极高看台）
  tier: ConcertElevationTier;
  elevationNorm: number;       // [0..1] 席位高度（0=内场平地，1=最高天幕看台）
  wallAsymmetry: number;       // [-1..1] 左右反射墙体近场非对称度（-1靠左墙，+1靠右墙，0对称中轴）
  leftBoundaryMeters: number;  // 当前座位到左翼反射界面物理距离（米）
  rightBoundaryMeters: number; // 当前座位到右翼反射界面物理距离（米）
  rearBoundaryMeters: number;  // 当前座位到后方/对侧看台反射面物理距离（米）
  canopyHeightMeters: number;  // 当前座位到顶棚/天幕反射高度（米）
  sectionId: string;
  sectionName: string;
  compassLabel: string;
}

// ---------------------------------------------------------------------------
// Numeric & 2D Computational Geometry Helpers
// ---------------------------------------------------------------------------

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function roundTo(v: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  const res = Math.round(v * factor) / factor;
  return Object.is(res, -0) ? 0 : res;
}

function sanitizeCoordComponent(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

interface Vec2 {
  x: number;
  y: number;
}

function normalize2(x: number, y: number, fallbackX = 0, fallbackY = -1): Vec2 {
  const len = Math.hypot(x, y);
  if (len < 1e-9) return { x: fallbackX, y: fallbackY };
  return { x: x / len, y: y / len };
}

function rectPoints(
  x0: number,
  y0: number,
  x1: number,
  y1: number
): ReadonlyArray<SeatPoint2D> {
  return [
    [roundTo(x0, 4), roundTo(y0, 4)],
    [roundTo(x1, 4), roundTo(y0, 4)],
    [roundTo(x1, 4), roundTo(y1, 4)],
    [roundTo(x0, 4), roundTo(y1, 4)],
  ];
}

function mirrorPointsX(
  pts: ReadonlyArray<SeatPoint2D>
): ReadonlyArray<SeatPoint2D> {
  return [...pts]
    .reverse()
    .map(([x, y]) => [roundTo(-x, 4), roundTo(y, 4)] as const);
}

function mirrorSegmentsX(
  segs: ReadonlyArray<SeatSegment2D>
): ReadonlyArray<SeatSegment2D> {
  return segs.map(
    ([[x0, y0], [x1, y1]]) =>
      [
        [roundTo(-x0, 4), roundTo(y0, 4)],
        [roundTo(-x1, 4), roundTo(y1, 4)],
      ] as const
  );
}

function polygonCentroid(pts: ReadonlyArray<SeatPoint2D>): ConcertSeatCoord {
  let sx = 0;
  let sy = 0;
  for (const [x, y] of pts) {
    sx += x;
    sy += y;
  }
  const n = Math.max(1, pts.length);
  return { seatX: roundTo(sx / n, 4), seatY: roundTo(sy / n, 4) };
}

/** Ray-casting point-in-polygon check (inclusive of boundary). */
function pointInPolygon(
  px: number,
  py: number,
  poly: ReadonlyArray<SeatPoint2D>
): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersects =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Shortest 2D distance from point (px, py) to segment (ax, ay)-(bx, by). */
function distToSegment2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  if (len2 < 1e-9) return Math.hypot(px - ax, py - ay);
  const t = clamp01(((px - ax) * vx + (py - ay) * vy) / len2);
  const cx = ax + t * vx;
  const cy = ay + t * vy;
  return Math.hypot(px - cx, py - cy);
}

/** Shortest 2D distance from point (px, py) to polygon boundary (0 if inside). */
function distToPolygon(
  px: number,
  py: number,
  poly: ReadonlyArray<SeatPoint2D>
): number {
  if (pointInPolygon(px, py, poly)) return 0;
  let minD = Number.POSITIVE_INFINITY;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const d = distToSegment2D(px, py, a[0], a[1], b[0], b[1]);
    if (d < minD) minD = d;
  }
  return minD;
}

/** Find the exact containing or nearest discrete venue polygon block. */
function findMatchingBlock(
  blocks: ReadonlyArray<ConcertSeatPolygonBlock>,
  seatX: number,
  seatY: number
): ConcertSeatPolygonBlock {
  for (const blk of blocks) {
    if (pointInPolygon(seatX, seatY, blk.points)) {
      return blk;
    }
  }
  let best = blocks[0];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const blk of blocks) {
    const d = distToPolygon(seatX, seatY, blk.points);
    if (d < bestDist - 1e-7) {
      bestDist = d;
      best = blk;
    } else if (Math.abs(d - bestDist) <= 1e-7) {
      const da = Math.hypot(seatX - blk.anchor.seatX, seatY - blk.anchor.seatY);
      const db = Math.hypot(seatX - best.anchor.seatX, seatY - best.anchor.seatY);
      if (da < db) best = blk;
    }
  }
  return best;
}

/** Exact ray distance from an interior point (ox, oy) along unit vector (dx, dy) to box. */
function rayToBox(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minClearance = 1.0
): number {
  let tMin = Number.POSITIVE_INFINITY;
  if (dx > 1e-9) {
    tMin = Math.min(tMin, (maxX - ox) / dx);
  } else if (dx < -1e-9) {
    tMin = Math.min(tMin, (minX - ox) / dx);
  }
  if (dy > 1e-9) {
    tMin = Math.min(tMin, (maxY - oy) / dy);
  } else if (dy < -1e-9) {
    tMin = Math.min(tMin, (minY - oy) / dy);
  }
  if (!Number.isFinite(tMin) || tMin < minClearance) return minClearance;
  return tMin;
}

/** Exact ray distance from an interior point (ox, oy) along unit vector (dx, dy) to ellipse. */
function rayToEllipse(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  minClearance = 2.0
): number {
  const px = ox - cx;
  const py = oy - cy;
  const invRx2 = 1 / (rx * rx);
  const invRy2 = 1 / (ry * ry);
  const a = dx * dx * invRx2 + dy * dy * invRy2;
  const b = px * dx * invRx2 + py * dy * invRy2;
  const c = px * px * invRx2 + py * py * invRy2 - 1;
  if (a < 1e-12) return minClearance;
  const disc = b * b - a * c;
  if (disc <= 0) return minClearance;
  const t = (-b + Math.sqrt(disc)) / a;
  if (!Number.isFinite(t) || t < minClearance) return minClearance;
  return t;
}

function computeCompassAngleDeg(dx: number, dy: number): number {
  if (Math.hypot(dx, dy) < 1e-9) return 0;
  let deg = (Math.atan2(dx, dy) * 180) / Math.PI;
  if (Math.abs(deg + 180) < 1e-6) deg = 180;
  return roundTo(clamp(deg, -180, 180), 1);
}

function formatCompassLabel(venue: ConcertVenueId, deg: number): string {
  if (venue === 'stadium') {
    const abs = Math.abs(deg);
    if (abs <= 12) return '正南中轴';
    if (deg > 12 && deg <= 45) return '东南看台';
    if (deg > 45 && deg <= 105) return '东看台翼';
    if (deg > 105) return '东北侧台';
    if (deg < -12 && deg >= -45) return '西南看台';
    if (deg < -45 && deg >= -105) return '西看台翼';
    return '西北侧台';
  }
  if (venue === 'livehouse') {
    if (Math.abs(deg) <= 10) return '正前中轴';
    if (deg > 10 && deg <= 32) return '中右声区';
    if (deg > 32) return '右翼近墙';
    if (deg < -10 && deg >= -32) return '中左声区';
    return '左翼近墙';
  }
  if (Math.abs(deg) <= 10) return '正南中轴';
  if (deg > 10 && deg <= 38) return '东南前区';
  if (deg > 38 && deg <= 76) return '东南看台';
  if (deg > 76) return '东侧看台';
  if (deg < -10 && deg >= -38) return '西南前区';
  if (deg < -38 && deg >= -76) return '西南看台';
  return '西侧看台';
}

// ---------------------------------------------------------------------------
// Venue Geometric Constants & Shared Stage Shapes
// ---------------------------------------------------------------------------

const LIVEHOUSE_BOUNDS = {
  minX: -0.88,
  maxX: 0.88,
  minY: -0.56,
  maxY: 0.88,
  stageY: -0.82,
  hallHalfW: 9.0,  // 18m wide
  hallHalfD: 13.0, // 26m deep
  audScaleY: 10.6,
  ceilingH: 7.5,
  minDistM: 3.5,
  maxDistM: 19.0,
} as const;

const ARENA_BOUNDS = {
  outerRx: 0.94,
  outerRy: 0.92,
  stageBlindY: -0.64,
  stageBlindHalfX: 0.46,
  catwalkEndY: -0.255,
  catwalkTopHalfX: 0.095,
  catwalkBotHalfX: 0.075,
  stageY: -0.74,
  audScaleX: 45.0,
  audScaleY: 43.9,
  shellRx: 55.0,
  shellRy: 68.0,
  domeApexH: 34.0,
  minDistM: 9.0,
  maxDistM: 66.0,
} as const;

const STADIUM_BOUNDS = {
  outerRx: 0.96,
  outerRy: 0.86,
  // Taylor Swift The Eras Tour @ SoFi Stadium North-to-Center stage geometry
  stageBackY: -0.62,
  stageBackHalfX: 0.44,
  mainStageFrontY: -0.46,
  mainStageHalfX: 0.31,
  runwayHalfX: 0.038,
  diamondCy: -0.095,
  diamondRx: 0.152,
  diamondRy: 0.146,
  lowerRunwayHalfX: 0.032,
  tTipY0: 0.082,
  tTipY1: 0.130,
  tTipHalfX: 0.076,
  // LA SoFi Stadium physical acoustic envelope: 265m N-S x 210m E-W x 58m ETFE canopy
  physScaleX: 104.16, // 0.96 * 104.16 = 100.0m E-W rim
  physScaleY: 141.86, // 0.86 * 141.86 = 122.0m N-S rim
  shellRx: 105.0,     // 210m E-W reflective envelope
  shellRy: 132.5,     // 265m N-S reflective envelope
  shellOffsetY: 8.0,  // North steep bowl vs South open canyon
  canopyApexH: 58.0,
  minDistM: 14.0,
  maxDistM: 122.0,
} as const;

/** Shared SoFi Stadium Eras Tour stage & Oculus geometry for zero-drift SVG rendering. */
export const SOFI_ERAS_STAGE_GEOMETRY = {
  outerRx: STADIUM_BOUNDS.outerRx,
  outerRy: STADIUM_BOUNDS.outerRy,
  mainStageDeck: [
    [-0.295, -0.622],
    [0.295, -0.622],
    [0.295, -0.492],
    [0.252, -0.466],
    [-0.252, -0.466],
    [-0.295, -0.492],
  ] as ReadonlyArray<SeatPoint2D>,
  upperRunway: rectPoints(-0.028, -0.468, 0.028, -0.232),
  diamondStage: [
    [0, -0.236],
    [0.144, -0.095],
    [0, 0.046],
    [-0.144, -0.095],
  ] as ReadonlyArray<SeatPoint2D>,
  lowerRunway: rectPoints(-0.022, 0.042, 0.022, 0.090),
  frontTTip: [
    [-0.068, 0.084],
    [0.068, 0.084],
    [0.062, 0.124],
    [-0.062, 0.124],
  ] as ReadonlyArray<SeatPoint2D>,
  consoleDeck: [
    [-0.112, 0.302],
    [0.112, 0.302],
    [0.100, 0.348],
    [-0.100, 0.348],
  ] as ReadonlyArray<SeatPoint2D>,
  oculusRing: {
    cx: 0,
    cy: -0.095,
    rx: 0.325,
    ry: 0.172,
  },
  stageBackAngleDeg: 141,
} as const;

/** Shared Arena stage geometry for zero-drift SVG rendering. */
export const ARENA_STAGE_GEOMETRY = {
  outerRx: ARENA_BOUNDS.outerRx,
  outerRy: ARENA_BOUNDS.outerRy,
  mainStageBar: rectPoints(-0.42, -0.825, 0.42, -0.682),
  thrustStage: [
    [-0.084, -0.686],
    [0.084, -0.686],
    [0.068, -0.258],
    [-0.068, -0.258],
  ] as ReadonlyArray<SeatPoint2D>,
  consoleDeck: [
    [-0.168, 0.166],
    [0.168, 0.166],
    [0.148, 0.236],
    [-0.148, 0.236],
  ] as ReadonlyArray<SeatPoint2D>,
} as const;

export const CONCERT_VENUE_DEFAULT_SEATS: Readonly<
  Record<ConcertVenueId, Readonly<ConcertSeatCoord>>
> = {
  livehouse: { seatX: 0, seatY: -0.18 },
  arena: { seatX: 0, seatY: -0.05 },
  stadium: { seatX: 0, seatY: 0.445 }, // SoFi 正南 121 核心黄金看台
};

// ---------------------------------------------------------------------------
// Parametric Stadium & Arena Curved Sector Polygon Builders
// ---------------------------------------------------------------------------

/**
 * SoFi Stadium football-field superellipse inner rim (p = 2.6) interpolating
 * smoothly to the outer elliptical 500-level canopy rim (rx = 0.954, ry = 0.856).
 * Angle `deg`: 0° = South (+Y), +90° = East (+X), -90° = West (-X), ±180° = North (-Y).
 */
export function sofiBowlPoint(deg: number, t: number): SeatPoint2D {
  const rad = (deg * Math.PI) / 180;
  const sx = Math.sin(rad);
  const sy = Math.cos(rad);
  const p = 2.6;
  const denom = Math.pow(
    Math.pow(Math.abs(sx), p) + Math.pow(Math.abs(sy), p),
    1 / p
  );
  const ix = (sx / Math.max(1e-6, denom)) * 0.415;
  const iy = -0.050 + (sy / Math.max(1e-6, denom)) * 0.422;
  const ox = sx * 0.954;
  const oy = sy * 0.856;
  return [roundTo(ix + (ox - ix) * t, 4), roundTo(iy + (oy - iy) * t, 4)];
}

function buildSofiSectorPolygon(
  a0Deg: number,
  a1Deg: number,
  t0: number,
  t1: number,
  samples = 10
): ReadonlyArray<SeatPoint2D> {
  const pts: SeatPoint2D[] = [];
  for (let i = 0; i <= samples; i++) {
    const a = a0Deg + ((a1Deg - a0Deg) * i) / samples;
    pts.push(sofiBowlPoint(a, t0));
  }
  for (let i = samples; i >= 0; i--) {
    const a = a0Deg + ((a1Deg - a0Deg) * i) / samples;
    pts.push(sofiBowlPoint(a, t1));
  }
  return pts;
}

/**
 * Arena horseshoe bowl point interpolating between an inner field superellipse
 * and outer 2F/300 horseshoe oval (rx = 0.934, ry = 0.912).
 */
export function arenaBowlPoint(deg: number, t: number): SeatPoint2D {
  const rad = (deg * Math.PI) / 180;
  const sx = Math.sin(rad);
  const sy = Math.cos(rad);
  const p = 2.25;
  const denom = Math.pow(
    Math.pow(Math.abs(sx), p) + Math.pow(Math.abs(sy), p),
    1 / p
  );
  const ix = (sx / Math.max(1e-6, denom)) * 0.435;
  const iy = -0.045 + (sy / Math.max(1e-6, denom)) * 0.390;
  const ox = sx * 0.934;
  const oy = sy * 0.912;
  return [roundTo(ix + (ox - ix) * t, 4), roundTo(iy + (oy - iy) * t, 4)];
}

function buildArenaSectorPolygon(
  a0Deg: number,
  a1Deg: number,
  t0: number,
  t1: number,
  samples = 10
): ReadonlyArray<SeatPoint2D> {
  const pts: SeatPoint2D[] = [];
  for (let i = 0; i <= samples; i++) {
    const a = a0Deg + ((a1Deg - a0Deg) * i) / samples;
    pts.push(arenaBowlPoint(a, t0));
  }
  for (let i = samples; i >= 0; i--) {
    const a = a0Deg + ((a1Deg - a0Deg) * i) / samples;
    pts.push(arenaBowlPoint(a, t1));
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Spacious Architectural Seat Block Registries (Single Source of Truth)
// ---------------------------------------------------------------------------

/** Livehouse: 8 boutique architectural club zones with U-shaped 2F mezzanine balcony. */
function buildLivehouseBlocks(): readonly ConcertSeatPolygonBlock[] {
  const vipPts = rectPoints(-0.49, -0.56, 0.49, -0.37);
  const corePts = rectPoints(-0.49, -0.325, 0.49, 0.145);
  const leftBarPts = rectPoints(-0.86, -0.56, -0.545, 0.365);
  const rightBoothPts = rectPoints(0.545, -0.56, 0.86, 0.365);
  const fohPts = rectPoints(-0.49, 0.195, 0.49, 0.455);
  // U-shaped 2F balcony: left corner wing, center panoramic deck, right corner wing
  const balLPts: ReadonlyArray<SeatPoint2D> = [
    [-0.86, 0.425],
    [-0.545, 0.425],
    [-0.545, 0.548],
    [-0.315, 0.548],
    [-0.315, 0.875],
    [-0.86, 0.875],
  ];
  const balCPts = rectPoints(-0.275, 0.548, 0.275, 0.875);
  const balRPts = mirrorPointsX(balLPts);

  return [
    {
      id: 'livehouse-rail-vip',
      code: 'VIP 前排',
      venue: 'livehouse',
      name: 'VIP 前排护栏',
      shortName: 'VIP 前排',
      tier: 'pit',
      visualGroup: 'floor-vip',
      ringLabel: 'FLOOR',
      anchor: { seatX: 0, seatY: -0.465 },
      points: vipPts,
      row1Edges: [[[-0.49, -0.56], [0.49, -0.56]]],
      acousticHint: '贴近舞台前沿 · 强劲低音直达冲击',
      isQuickPreset: true,
    },
    {
      id: 'livehouse-mosh-a1',
      code: '核心池',
      venue: 'livehouse',
      name: '核心蹦迪池',
      shortName: '核心池',
      tier: 'floor',
      visualGroup: 'lower-premium',
      ringLabel: 'FLOOR',
      anchor: { seatX: 0, seatY: -0.18 },
      labelPos: [0, -0.09],
      points: corePts,
      row1Edges: [[[-0.49, -0.325], [0.49, -0.325]]],
      acousticHint: '左右主扩声黄金交汇 · 密集近场包围',
      isQuickPreset: false,
    },
    {
      id: 'livehouse-left-bar',
      code: '左吧台',
      venue: 'livehouse',
      name: '左吧台声区',
      shortName: '左吧台',
      tier: 'floor',
      visualGroup: 'lower-bowl',
      ringLabel: '1F',
      anchor: { seatX: -0.71, seatY: -0.05 },
      points: leftBarPts,
      acousticHint: '舞台偏左定位 · 左侧墙面紧凑早反射',
      isQuickPreset: true,
    },
    {
      id: 'livehouse-right-booth',
      code: '右卡座',
      venue: 'livehouse',
      name: '右卡座声区',
      shortName: '右卡座',
      tier: 'floor',
      visualGroup: 'lower-bowl',
      ringLabel: '1F',
      anchor: { seatX: 0.71, seatY: -0.05 },
      points: rightBoothPts,
      acousticHint: '舞台偏右定位 · 右侧壁紧致反射',
      isQuickPreset: true,
    },
    {
      id: 'livehouse-foh-golden',
      code: 'FOH 控台',
      venue: 'livehouse',
      name: 'FOH 调音控台',
      shortName: 'FOH 控台',
      tier: 'lower-bowl',
      visualGroup: 'console',
      ringLabel: '1F',
      anchor: { seatX: 0, seatY: 0.325 },
      points: fohPts,
      acousticHint: '调音师参考甜点位 · 频响最为均衡',
      isQuickPreset: false,
    },
    {
      id: 'livehouse-balcony-left',
      code: '2F 左廊',
      venue: 'livehouse',
      name: '2F 左环廊看台',
      shortName: '2F 左廊',
      tier: 'upper-stand',
      visualGroup: 'upper-bowl',
      ringLabel: '2F',
      anchor: { seatX: -0.59, seatY: 0.715 },
      labelPos: [-0.59, 0.715],
      points: balLPts,
      acousticHint: '二楼左翼俯瞰 · 低顶棚饱满堂音',
      isQuickPreset: false,
    },
    {
      id: 'livehouse-balcony-center',
      code: '2F 中央看台',
      venue: 'livehouse',
      name: '2F 中央全景环廊',
      shortName: '2F 环廊',
      tier: 'upper-stand',
      visualGroup: 'upper-bowl',
      ringLabel: '2F',
      anchor: { seatX: 0, seatY: 0.715 },
      points: balCPts,
      acousticHint: '二楼正中俯瞰全景 · 堂音醇厚立体',
      isQuickPreset: true,
    },
    {
      id: 'livehouse-balcony-right',
      code: '2F 右廊',
      venue: 'livehouse',
      name: '2F 右环廊看台',
      shortName: '2F 右廊',
      tier: 'upper-stand',
      visualGroup: 'upper-bowl',
      ringLabel: '2F',
      anchor: { seatX: 0.59, seatY: 0.715 },
      labelPos: [0.59, 0.715],
      points: balRPts,
      acousticHint: '二楼右翼俯瞰 · 低顶棚饱满堂音',
      isQuickPreset: false,
    },
  ];
}

/**
 * Arena: Iconic official-blueprint horseshoe layout —
 * 7 crisp coral floor blocks (F1..F7 with Row 1 bright edges) +
 * 9 lower 1F golden sectors (101..109) + 11 upper 2F panoramic sectors (301..311) = 27 zones.
 */
function buildArenaBlocks(): readonly ConcertSeatPolygonBlock[] {
  const blocks: ConcertSeatPolygonBlock[] = [];

  // 1. Seven crisp geometric floor VIP blocks framing the unified wide T-stage
  // F1 (左主台前) & F7 (右主台前)
  const f1Pts: ReadonlyArray<SeatPoint2D> = [
    [-0.294, -0.614],
    [-0.114, -0.614],
    [-0.114, -0.442],
    [-0.294, -0.442],
  ];
  const f1Row1: ReadonlyArray<SeatSegment2D> = [
    [[-0.294, -0.614], [-0.114, -0.614]],
    [[-0.114, -0.614], [-0.114, -0.442]],
  ];

  // F2 (T台左翼) & F6 (T台右翼)
  const f2Pts: ReadonlyArray<SeatPoint2D> = [
    [-0.294, -0.408],
    [-0.114, -0.408],
    [-0.114, -0.244],
    [-0.294, -0.244],
  ];
  const f2Row1: ReadonlyArray<SeatSegment2D> = [
    [[-0.114, -0.408], [-0.114, -0.244]],
  ];

  // F3 (T台前左斜切梯形) & F5 (T台前右斜切梯形)
  const f3Pts: ReadonlyArray<SeatPoint2D> = [
    [-0.312, -0.208],
    [-0.130, -0.208],
    [-0.130, 0.128],
    [-0.236, 0.128],
  ];
  const f3Row1: ReadonlyArray<SeatSegment2D> = [
    [[-0.312, -0.208], [-0.130, -0.208]],
  ];

  // F4 (T台正前黄金中心区, contains default seat (0, -0.05))
  const f4Pts: ReadonlyArray<SeatPoint2D> = [
    [-0.104, -0.194],
    [0.104, -0.194],
    [0.104, 0.128],
    [-0.104, 0.128],
  ];
  const f4Row1: ReadonlyArray<SeatSegment2D> = [
    [[-0.104, -0.194], [0.104, -0.194]],
  ];

  const floorSpecs: Array<{
    id: string;
    code: string;
    name: string;
    shortName: string;
    tier: ConcertElevationTier;
    pts: ReadonlyArray<SeatPoint2D>;
    row1: ReadonlyArray<SeatSegment2D>;
    anchor?: ConcertSeatCoord;
    labelPos?: SeatPoint2D;
    hint: string;
    quick?: boolean;
  }> = [
    {
      id: 'arena-floor-f1',
      code: 'F1',
      name: '内场 F1 · 左主台前区',
      shortName: 'F1 左前',
      tier: 'pit',
      pts: f1Pts,
      row1: f1Row1,
      hint: '贴近主舞台与左侧延伸 T 台 · 偏左强劲直达',
    },
    {
      id: 'arena-floor-f2',
      code: 'F2',
      name: '内场 F2 · T台左翼区',
      shortName: 'F2 T台左',
      tier: 'pit',
      pts: f2Pts,
      row1: f2Row1,
      hint: '紧邻 T 台左缘 · 饱满近场与清晰左向声像',
    },
    {
      id: 'arena-floor-f3',
      code: 'F3',
      name: '内场 F3 · T台前左区',
      shortName: 'F3 前左',
      tier: 'floor',
      pts: f3Pts,
      row1: f3Row1,
      anchor: { seatX: -0.212, seatY: -0.04 },
      labelPos: [-0.212, -0.04],
      hint: '环抱延伸台西南前沿 · 近场直达与左向包围感',
    },
    {
      id: 'arena-floor-f4',
      code: 'F4',
      name: '内场 F4 · T台正前黄金区',
      shortName: 'T台正前',
      tier: 'floor',
      pts: f4Pts,
      row1: f4Row1,
      anchor: { seatX: 0, seatY: -0.05 },
      labelPos: [0, -0.032],
      hint: '主线阵正中黄金轴线 · 直达与 34m 穹顶均衡融合',
      quick: true,
    },
    {
      id: 'arena-floor-f5',
      code: 'F5',
      name: '内场 F5 · T台前右区',
      shortName: 'F5 前右',
      tier: 'floor',
      pts: mirrorPointsX(f3Pts),
      row1: mirrorSegmentsX(f3Row1),
      anchor: { seatX: 0.212, seatY: -0.04 },
      labelPos: [0.212, -0.04],
      hint: '环抱延伸台东南前沿 · 近场直达与右向包围感',
    },
    {
      id: 'arena-floor-f6',
      code: 'F6',
      name: '内场 F6 · T台右翼区',
      shortName: 'F6 T台右',
      tier: 'pit',
      pts: mirrorPointsX(f2Pts),
      row1: mirrorSegmentsX(f2Row1),
      hint: '紧邻 T 台右缘 · 饱满近场与清晰右向声像',
    },
    {
      id: 'arena-floor-f7',
      code: 'F7',
      name: '内场 F7 · 右主台前区',
      shortName: 'F7 右前',
      tier: 'pit',
      pts: mirrorPointsX(f1Pts),
      row1: mirrorSegmentsX(f1Row1),
      hint: '贴近主舞台与右侧延伸 T 台 · 偏右强劲直达',
    },
  ];

  for (const f of floorSpecs) {
    const c = f.anchor ?? polygonCentroid(f.pts);
    blocks.push({
      id: f.id,
      code: f.code,
      venue: 'arena',
      name: f.name,
      shortName: f.shortName,
      tier: f.tier,
      visualGroup: 'floor-vip',
      ringLabel: 'FLOOR',
      anchor: c,
      labelPos: f.labelPos,
      points: f.pts,
      row1Edges: f.row1,
      acousticHint: f.hint,
      isQuickPreset: f.quick,
    });
  }

  // 2. Inner 100-Level Golden Horseshoe Ring: 9 visually equal-arc sectors (101..109)
  const arenaInnerBounds: ReadonlyArray<readonly [number, number]> = [
    [-134, -104],
    [-104, -71],
    [-71, -40],
    [-40, -13],
    [-13, 13],
    [13, 40],
    [40, 71],
    [71, 104],
    [104, 134],
  ];

  const innerRingMeta: ReadonlyArray<{
    id: string;
    code: string;
    name: string;
    shortName: string;
    premium: boolean;
    quick?: boolean;
  }> = [
    { id: 'arena-1f-101', code: '101', name: '1F 西北看台 101 区', shortName: '101 区', premium: true },
    // Preserve 'arena-1f-14' & 'arena-1f-2' IDs for cross-module acoustic test compatibility
    { id: 'arena-1f-14', code: '102', name: '1F 西翼黄金 102 区', shortName: '西看台', premium: true, quick: true },
    { id: 'arena-1f-103', code: '103', name: '1F 西南看台 103 区', shortName: '103 区', premium: true },
    { id: 'arena-1f-104', code: '104', name: '1F 南偏西看台 104 区', shortName: '104 区', premium: false },
    { id: 'arena-1f-105', code: '105', name: '1F 正南核心 105 区', shortName: '105 区', premium: false },
    { id: 'arena-1f-106', code: '106', name: '1F 南偏东看台 106 区', shortName: '106 区', premium: false },
    { id: 'arena-1f-107', code: '107', name: '1F 东南看台 107 区', shortName: '107 区', premium: true },
    { id: 'arena-1f-2', code: '108', name: '1F 东翼黄金 108 区', shortName: '东看台', premium: true, quick: true },
    { id: 'arena-1f-109', code: '109', name: '1F 东北看台 109 区', shortName: '109 区', premium: true },
  ];

  const innerHalfGap = 1.65;
  for (let i = 0; i < arenaInnerBounds.length; i++) {
    const [rawA0, rawA1] = arenaInnerBounds[i];
    const a0 = i === 0 ? rawA0 : rawA0 + innerHalfGap;
    const a1 = i === arenaInnerBounds.length - 1 ? rawA1 : rawA1 - innerHalfGap;
    const midA = (a0 + a1) * 0.5;
    const meta = innerRingMeta[i];
    const pts = buildArenaSectorPolygon(a0, a1, 0.06, 0.455);
    const anchor = arenaBowlPoint(midA, 0.258);
    blocks.push({
      id: meta.id,
      code: meta.code,
      venue: 'arena',
      name: meta.name,
      shortName: meta.shortName,
      tier: 'lower-bowl',
      visualGroup: meta.premium ? 'lower-premium' : 'lower-bowl',
      ringLabel: '1F',
      anchor: { seatX: anchor[0], seatY: anchor[1] },
      points: pts,
      acousticHint:
        midA < -40
          ? '西翼一层看台 · 舞台清晰偏左 + 左壁混凝土近反射'
          : midA > 40
            ? '东翼一层看台 · 舞台清晰偏右 + 右壁混凝土近反射'
            : '正南一层阶梯看台 · 立体声场宽阔宏大',
      isQuickPreset: meta.quick,
    });
  }

  // 3. Outer 300-Level Panoramic Dome Ring: 11 visually equal-arc sectors (301..311)
  const arenaOuterBounds: ReadonlyArray<readonly [number, number]> = [
    [-136, -112],
    [-112, -85],
    [-85, -58],
    [-58, -33],
    [-33, -11],
    [-11, 11],
    [11, 33],
    [33, 58],
    [58, 85],
    [85, 112],
    [112, 136],
  ];

  const outerRingMeta: ReadonlyArray<{
    id: string;
    code: string;
    name: string;
    shortName: string;
    quick?: boolean;
  }> = [
    { id: 'arena-2f-301', code: '301', name: '2F 西北穹顶 301 区', shortName: '301 区' },
    { id: 'arena-2f-302', code: '302', name: '2F 西翼穹顶 302 区', shortName: '302 区' },
    { id: 'arena-2f-303', code: '303', name: '2F 西南穹顶 303 区', shortName: '303 区' },
    { id: 'arena-2f-304', code: '304', name: '2F 南偏西穹顶 304 区', shortName: '304 区' },
    { id: 'arena-2f-305', code: '305', name: '2F 正南左穹顶 305 区', shortName: '305 区' },
    { id: 'arena-2f-306', code: '306', name: '2F 正南全景 306 区', shortName: '穹顶全景', quick: true },
    { id: 'arena-2f-307', code: '307', name: '2F 正南右穹顶 307 区', shortName: '307 区' },
    { id: 'arena-2f-308', code: '308', name: '2F 南偏东穹顶 308 区', shortName: '308 区' },
    { id: 'arena-2f-309', code: '309', name: '2F 东南穹顶 309 区', shortName: '309 区' },
    { id: 'arena-2f-310', code: '310', name: '2F 东翼穹顶 310 区', shortName: '310 区' },
    { id: 'arena-2f-311', code: '311', name: '2F 东北穹顶 311 区', shortName: '311 区' },
  ];

  const outerHalfGap = 1.2;
  for (let i = 0; i < arenaOuterBounds.length; i++) {
    const [rawA0, rawA1] = arenaOuterBounds[i];
    const a0 = i === 0 ? rawA0 : rawA0 + outerHalfGap;
    const a1 = i === arenaOuterBounds.length - 1 ? rawA1 : rawA1 - outerHalfGap;
    const midA = (a0 + a1) * 0.5;
    const meta = outerRingMeta[i];
    const pts = buildArenaSectorPolygon(a0, a1, 0.545, 0.99);
    const anchor = arenaBowlPoint(midA, 0.768);
    blocks.push({
      id: meta.id,
      code: meta.code,
      venue: 'arena',
      name: meta.name,
      shortName: meta.shortName,
      tier: 'upper-stand',
      visualGroup: 'upper-bowl',
      ringLabel: '2F',
      anchor: { seatX: anchor[0], seatY: anchor[1] },
      points: pts,
      acousticHint: '贴近 34m 封闭穹顶高台 · 宏大环场堂音与全景视角',
      isQuickPreset: meta.quick,
    });
  }

  return blocks;
}

/**
 * SoFi Stadium (Taylor Swift Eras Diamond T-Stage):
 * 6 crisp geometric inner floor blocks inside the pitch perimeter (A1/A2, B1/B2, side-by-side C1/C2) +
 * 3 radially aligned equal-arc bowl rings × 7 full numbered sectors (21 bowl zones) = 27 zones total.
 */
function buildSoFiStadiumBlocks(): readonly ConcertSeatPolygonBlock[] {
  const blocks: ConcertSeatPolygonBlock[] = [];

  // 1. Six crisp geometric stadium-lawn floor VIP blocks inside the pitch perimeter
  // A1 (左主台前) & A2 (右主台前)
  const a1Pts: ReadonlyArray<SeatPoint2D> = [
    [-0.242, -0.418],
    [-0.056, -0.418],
    [-0.056, -0.266],
    [-0.326, -0.266],
  ];
  const a1Row1: ReadonlyArray<SeatSegment2D> = [
    [[-0.242, -0.418], [-0.056, -0.418]],
    [[-0.056, -0.418], [-0.056, -0.266]],
  ];

  // B1 (钻石左翼) & B2 (钻石右翼)
  const b1Pts: ReadonlyArray<SeatPoint2D> = [
    [-0.348, -0.232],
    [-0.098, -0.232],
    [-0.180, -0.095],
    [-0.098, 0.082],
    [-0.348, 0.082],
    [-0.378, -0.095],
  ];
  const b1Row1: ReadonlyArray<SeatSegment2D> = [
    [[-0.098, -0.232], [-0.180, -0.095]],
    [[-0.180, -0.095], [-0.098, 0.082]],
  ];

  // C1 (中轴左侧, preserves 'sofi-floor-f5' ID) & C2 (中轴右侧) — side-by-side with clean center aisle + FOH below
  const c1Pts: ReadonlyArray<SeatPoint2D> = [
    [-0.314, 0.144],
    [-0.028, 0.144],
    [-0.028, 0.278],
    [-0.262, 0.278],
  ];
  const c1Row1: ReadonlyArray<SeatSegment2D> = [
    [[-0.314, 0.144], [-0.028, 0.144]],
  ];

  const floorSpecs: Array<{
    id: string;
    code: string;
    name: string;
    shortName: string;
    tier: ConcertElevationTier;
    pts: ReadonlyArray<SeatPoint2D>;
    row1: ReadonlyArray<SeatSegment2D>;
    anchor?: ConcertSeatCoord;
    labelPos?: SeatPoint2D;
    hint: string;
    quick?: boolean;
  }> = [
    {
      id: 'sofi-floor-a1',
      code: 'A1',
      name: '内场 A1 · 左前主台区',
      shortName: 'A1 左前',
      tier: 'pit',
      pts: a1Pts,
      row1: a1Row1,
      anchor: { seatX: -0.178, seatY: -0.342 },
      labelPos: [-0.178, -0.342],
      hint: '紧邻主舞台与长 T 道左翼 · 极致近场直达与左向声像',
    },
    {
      id: 'sofi-floor-a2',
      code: 'A2',
      name: '内场 A2 · 右前主台区',
      shortName: 'A2 右前',
      tier: 'pit',
      pts: mirrorPointsX(a1Pts),
      row1: mirrorSegmentsX(a1Row1),
      anchor: { seatX: 0.178, seatY: -0.342 },
      labelPos: [0.178, -0.342],
      hint: '紧邻主舞台与长 T 道右翼 · 极致近场直达与右向声像',
    },
    {
      id: 'sofi-floor-b1',
      code: 'B1',
      name: '内场 B1 · 钻石左翼区',
      shortName: 'B1 钻石左',
      tier: 'pit',
      pts: b1Pts,
      row1: b1Row1,
      anchor: { seatX: -0.268, seatY: -0.075 },
      labelPos: [-0.275, -0.075],
      hint: '环抱中央发光钻石舞台西侧 · 贴身沉浸与鲜明左向立体感',
    },
    {
      id: 'sofi-floor-b2',
      code: 'B2',
      name: '内场 B2 · 钻石右翼区',
      shortName: 'B2 钻石右',
      tier: 'pit',
      pts: mirrorPointsX(b1Pts),
      row1: mirrorSegmentsX(b1Row1),
      anchor: { seatX: 0.268, seatY: -0.075 },
      labelPos: [0.275, -0.075],
      hint: '环抱中央发光钻石舞台东侧 · 贴身沉浸与鲜明右向立体感',
    },
    {
      id: 'sofi-floor-f5',
      code: 'C1',
      name: '内场 C1 · 钻石台前左区',
      shortName: '钻石台前',
      tier: 'pit',
      pts: c1Pts,
      row1: c1Row1,
      anchor: { seatX: -0.145, seatY: 0.205 },
      labelPos: [-0.165, 0.212],
      hint: '正对钻石舞台与 T 台前沿左侧 · 黄金近场沉浸与均衡包围',
      quick: true,
    },
    {
      id: 'sofi-floor-c2',
      code: 'C2',
      name: '内场 C2 · 钻石台前右区',
      shortName: 'C2 台前右',
      tier: 'floor',
      pts: mirrorPointsX(c1Pts),
      row1: mirrorSegmentsX(c1Row1),
      anchor: { seatX: 0.145, seatY: 0.205 },
      labelPos: [0.165, 0.212],
      hint: '正对钻石舞台与 T 台前沿右侧 · 直达人声与巨碗混响平衡',
    },
  ];

  for (const f of floorSpecs) {
    const c = f.anchor ?? polygonCentroid(f.pts);
    blocks.push({
      id: f.id,
      code: f.code,
      venue: 'stadium',
      name: f.name,
      shortName: f.shortName,
      tier: f.tier,
      visualGroup: 'floor-vip',
      ringLabel: 'FLOOR',
      anchor: c,
      labelPos: f.labelPos,
      points: f.pts,
      row1Edges: f.row1,
      acousticHint: f.hint,
      isQuickPreset: f.quick,
    });
  }

  // 2. Three radially aligned equal-arc concentric rings (7 full numbered sectors each = 21 blocks)
  // Visually equal-arc cuts across -143°..+143°: [-143, -108, -62, -18, 18, 62, 108, 143]
  const sofiArcBounds: ReadonlyArray<readonly [number, number]> = [
    [-143, -108],
    [-108, -62],
    [-62, -18],
    [-18, 18],
    [18, 62],
    [62, 108],
    [108, 143],
  ];

  // Ring 1: 100 Lower Golden Bowl (108 / C110 / 116 / 121 / 126 / C131 / 134)
  const ring100Specs: ReadonlyArray<{
    id: string;
    code: string;
    name: string;
    shortName: string;
    premium?: boolean;
    quick?: boolean;
    anchorOverride?: ConcertSeatCoord;
  }> = [
    {
      id: 'sofi-108',
      code: '108',
      name: 'SoFi 西北下层 108 看台',
      shortName: '108 看台',
    },
    {
      // Preserve 'sofi-c111' ID for cross-module acoustic test compatibility
      id: 'sofi-c111',
      code: 'C110',
      name: 'SoFi 西侧黄金 C110 看台',
      shortName: '西看台',
      premium: true,
      quick: true,
    },
    {
      id: 'sofi-116',
      code: '116',
      name: 'SoFi 西南下层 116 看台',
      shortName: '116 看台',
    },
    {
      id: 'sofi-121',
      code: '121',
      name: 'SoFi 正南核心 121 黄金看台',
      shortName: '121 正南',
      anchorOverride: { seatX: 0, seatY: 0.445 },
    },
    {
      id: 'sofi-126',
      code: '126',
      name: 'SoFi 东南下层 126 看台',
      shortName: '126 看台',
    },
    {
      id: 'sofi-c131',
      code: 'C131',
      name: 'SoFi 东侧黄金 C131 看台',
      shortName: '东看台',
      premium: true,
      quick: true,
    },
    {
      id: 'sofi-134',
      code: '134',
      name: 'SoFi 东北下层 134 看台',
      shortName: '134 看台',
    },
  ];

  const r1Gaps: ReadonlyArray<number> = [2.1, 2.0, 1.55, 1.55, 2.0, 2.1];
  for (let i = 0; i < sofiArcBounds.length; i++) {
    const [rawA0, rawA1] = sofiArcBounds[i];
    const a0 = i === 0 ? rawA0 : rawA0 + r1Gaps[i - 1];
    const a1 = i === sofiArcBounds.length - 1 ? rawA1 : rawA1 - r1Gaps[i];
    const midA = (a0 + a1) * 0.5;
    const spec = ring100Specs[i];
    const pts = buildSofiSectorPolygon(a0, a1, 0.055, 0.32);
    const geomCenter = sofiBowlPoint(midA, 0.188);
    blocks.push({
      id: spec.id,
      code: spec.code,
      venue: 'stadium',
      name: spec.name,
      shortName: spec.shortName,
      tier: 'lower-bowl',
      visualGroup: spec.premium ? 'lower-premium' : 'lower-bowl',
      ringLabel: '1F',
      anchor: spec.anchorOverride ?? { seatX: geomCenter[0], seatY: geomCenter[1] },
      labelPos: geomCenter,
      points: pts,
      acousticHint:
        midA < -50
          ? '西翼下层黄金看台 · 主舞台清晰偏左 + 东侧巨碗回声呼应'
          : midA > 50
            ? '东翼下层黄金看台 · 主舞台清晰偏右 + 西侧巨碗回声呼应'
            : 'SoFi 正南下层黄金视听 · 钻石舞台与主屏居中宏阔展开',
      isQuickPreset: spec.quick,
    });
  }

  // Ring 2: 200 Mid Club Concourse (208 / 214 / 219 / 228 / 234 / 240 / 246)
  const ring200Codes = ['208', '214', '219', '228', '234', '240', '246'] as const;
  const ring200Sides = [
    '西北中层',
    '西翼中层',
    '西南中层',
    '正南中层',
    '东南中层',
    '东翼中层',
    '东北中层',
  ] as const;
  const r2Gaps: ReadonlyArray<number> = [1.6, 1.55, 1.2, 1.2, 1.55, 1.6];
  for (let i = 0; i < sofiArcBounds.length; i++) {
    const [rawA0, rawA1] = sofiArcBounds[i];
    const a0 = i === 0 ? rawA0 : rawA0 + r2Gaps[i - 1];
    const a1 = i === sofiArcBounds.length - 1 ? rawA1 : rawA1 - r2Gaps[i];
    const midA = (a0 + a1) * 0.5;
    const code = ring200Codes[i];
    const pts = buildSofiSectorPolygon(a0, a1, 0.398, 0.662);
    const center = sofiBowlPoint(midA, 0.53);
    blocks.push({
      id: `sofi-${code}`,
      code,
      venue: 'stadium',
      name: `SoFi ${ring200Sides[i]} ${code} 环廊`,
      shortName: `${code} 中层`,
      tier: 'club-mid',
      visualGroup: 'mid-bowl',
      ringLabel: '2F',
      anchor: { seatX: center[0], seatY: center[1] },
      points: pts,
      acousticHint: '200 层俱乐部环廊 · 开阔全景视角与柔和环场堂音',
    });
  }

  // Ring 3: 500 Panoramic ETFE Sky Deck (508 / 514 / 519 / 528 / 534 / 540 / 546)
  const ring500Codes = ['508', '514', '519', '528', '534', '540', '546'] as const;
  const ring500Sides = [
    '西北高空',
    '西翼高空',
    '西南高空',
    '正南全景',
    '东南高空',
    '东翼高空',
    '东北高空',
  ] as const;
  const r3Gaps: ReadonlyArray<number> = [1.35, 1.3, 1.0, 1.0, 1.3, 1.35];
  for (let i = 0; i < sofiArcBounds.length; i++) {
    const [rawA0, rawA1] = sofiArcBounds[i];
    const a0 = i === 0 ? rawA0 : rawA0 + r3Gaps[i - 1];
    const a1 = i === sofiArcBounds.length - 1 ? rawA1 : rawA1 - r3Gaps[i];
    const midA = (a0 + a1) * 0.5;
    const code = ring500Codes[i];
    const pts = buildSofiSectorPolygon(a0, a1, 0.735, 0.992);
    const center = sofiBowlPoint(midA, 0.864);
    blocks.push({
      id: `sofi-${code}`,
      code,
      venue: 'stadium',
      name: `SoFi ${ring500Sides[i]} ${code} 看台`,
      shortName: code === '528' ? '高空全景' : `${code} 高空`,
      tier: 'upper-stand',
      visualGroup: 'upper-bowl',
      ringLabel: '3F',
      anchor: { seatX: center[0], seatY: center[1] },
      points: pts,
      acousticHint: '500 层天幕全景看台 · 高空补声清晰人声 + 7 万人浩瀚回荡',
      isQuickPreset: code === '528',
    });
  }

  return blocks;
}

const VENUE_BLOCKS_MAP: Readonly<
  Record<ConcertVenueId, readonly ConcertSeatPolygonBlock[]>
> = {
  livehouse: buildLivehouseBlocks(),
  arena: buildArenaBlocks(),
  stadium: buildSoFiStadiumBlocks(),
};

// ---------------------------------------------------------------------------
// Public API: Defaults, Clamping, Legacy Distance Mapping & Section Blocks
// ---------------------------------------------------------------------------

export function getDefaultSeatForVenue(venue: ConcertVenueId): ConcertSeatCoord {
  const def =
    CONCERT_VENUE_DEFAULT_SEATS[venue] ?? CONCERT_VENUE_DEFAULT_SEATS.arena;
  return { seatX: def.seatX, seatY: def.seatY };
}

export function getVenueSeatBlocks(
  venue: ConcertVenueId
): readonly ConcertSeatPolygonBlock[] {
  return VENUE_BLOCKS_MAP[venue] ?? VENUE_BLOCKS_MAP.arena;
}

export function getVenueSections(
  venue: ConcertVenueId
): readonly ConcertVenueSection[] {
  return getVenueSeatBlocks(venue);
}

/**
 * Compute real physical architectural chair-facing unit vector in normalized
 * venue coordinates (+X East/Right, +Y South/Down, -Y North/Up).
 * Strictly mirror-symmetric across `seatX = 0` with zero singularities.
 */
export function getVenueSeatFacingVector(
  venue: ConcertVenueId,
  seatX: number,
  seatY: number
): Vec2 {
  if (venue === 'livehouse') {
    const absX = Math.abs(seatX);
    const sideInward = clamp01((absX - 0.12) / 0.65);
    const fx = -seatX * (0.95 + 0.85 * sideInward);
    const fy = -0.62 - 0.38 * clamp01((seatY + 0.56) / 1.44);
    return normalize2(fx, fy, 0, -1);
  }
  if (venue === 'arena') {
    const absX = Math.abs(seatX);
    const sideTurn = clamp01((absX - 0.14) / 0.46) * Math.max(0, -seatY);
    const fx = -seatX * (1.22 + 0.52 * clamp01(absX / ARENA_BOUNDS.outerRx));
    const fy = -0.26 - 0.88 * Math.max(0, seatY) + 0.78 * sideTurn;
    return normalize2(fx, fy, 0, -1);
  }
  const absX = Math.abs(seatX);
  const northWingTurn = clamp01((absX - 0.14) / 0.38) * Math.max(0, -seatY);
  const fx = -seatX * (1.32 + 0.58 * clamp01(absX / STADIUM_BOUNDS.outerRx));
  const fy = -0.24 - 0.90 * Math.max(0, seatY) + 0.96 * northWingTurn;
  return normalize2(fx, fy, 0, -1);
}

/**
 * Clamp raw normalized coordinates into the valid audience area of each venue,
 * strictly excluding stage decks, runways, SoFi Diamond Stage, T-tip, and North
 * backstage LED blind zones while remaining idempotent.
 */
export function clampSeatToVenue(
  venue: ConcertVenueId,
  raw: Partial<ConcertSeatCoord>
): ConcertSeatCoord {
  const def = getDefaultSeatForVenue(venue);
  let x = clamp(sanitizeCoordComponent(raw.seatX, def.seatX), -1, 1);
  let y = clamp(sanitizeCoordComponent(raw.seatY, def.seatY), -1, 1);

  if (venue === 'livehouse') {
    x = clamp(x, LIVEHOUSE_BOUNDS.minX, LIVEHOUSE_BOUNDS.maxX);
    y = clamp(y, LIVEHOUSE_BOUNDS.minY, LIVEHOUSE_BOUNDS.maxY);
    return { seatX: roundTo(x, 4), seatY: roundTo(y, 4) };
  }

  if (venue === 'arena') {
    const {
      outerRx,
      outerRy,
      stageBlindY,
      stageBlindHalfX,
      catwalkEndY,
      catwalkTopHalfX,
      catwalkBotHalfX,
    } = ARENA_BOUNDS;

    const projectArenaOnce = (px: number, py: number): [number, number] => {
      let cx = px;
      let cy = py;
      const ell = Math.hypot(cx / outerRx, cy / outerRy);
      if (ell > 1) {
        const scale = 0.9994 / ell;
        cx *= scale;
        cy *= scale;
      }

      if (cy < stageBlindY && Math.abs(cx) < stageBlindHalfX) {
        const distToFront = stageBlindY - cy;
        const sideSign = cx < 0 ? -1 : 1;
        const distToSide = stageBlindHalfX - Math.abs(cx);
        const sideFitsOuter =
          Math.hypot(stageBlindHalfX / outerRx, cy / outerRy) <= 0.9994;
        if (sideFitsOuter && Math.abs(cx) > 0.10 && distToSide < distToFront) {
          cx = sideSign * stageBlindHalfX;
        } else {
          cy = stageBlindY;
        }
      }

      if (cy < catwalkEndY) {
        const t = clamp01((cy - stageBlindY) / (catwalkEndY - stageBlindY));
        const halfW = catwalkTopHalfX + (catwalkBotHalfX - catwalkTopHalfX) * t;
        if (Math.abs(cx) < halfW) {
          const distToTip = catwalkEndY - cy;
          const distToSide = halfW - Math.abs(cx);
          if (Math.abs(cx) < 0.015 || distToTip <= distToSide) {
            cy = catwalkEndY;
          } else {
            cx = (cx < 0 ? -1 : 1) * (halfW + 0.0005);
          }
        }
      }
      return [cx, cy];
    };

    [x, y] = projectArenaOnce(x, y);
    let rx = roundTo(x, 4);
    let ry = roundTo(y, 4);
    if (Math.hypot(rx / outerRx, ry / outerRy) > 1) {
      const k = 0.999 / Math.hypot(rx / outerRx, ry / outerRy);
      rx = roundTo(rx * k, 4);
      ry = roundTo(ry * k, 4);
    }
    [rx, ry] = projectArenaOnce(rx, ry);
    return { seatX: roundTo(rx, 4), seatY: roundTo(ry, 4) };
  }

  // stadium: SoFi Stadium + Taylor Swift Eras Tour Stage Exclusion
  const {
    outerRx,
    outerRy,
    stageBackY,
    stageBackHalfX,
    mainStageFrontY,
    mainStageHalfX,
    runwayHalfX,
    diamondCy,
    diamondRx,
    diamondRy,
    lowerRunwayHalfX,
    tTipY0,
    tTipY1,
    tTipHalfX,
  } = STADIUM_BOUNDS;

  const projectStadiumOnce = (px: number, py: number): [number, number] => {
    let cx = px;
    let cy = py;

    const ell = Math.hypot(cx / outerRx, cy / outerRy);
    if (ell > 1) {
      const scale = 0.9994 / ell;
      cx *= scale;
      cy *= scale;
    }

    if (cy < stageBackY && Math.abs(cx) < stageBackHalfX) {
      const sideFits =
        Math.hypot(stageBackHalfX / outerRx, cy / outerRy) <= 0.9994;
      const distSide = stageBackHalfX - Math.abs(cx);
      const distFront = mainStageFrontY - cy;
      if (sideFits && Math.abs(cx) > 0.14 && distSide < distFront) {
        cx = (cx < 0 ? -1 : 1) * stageBackHalfX;
      } else if (Math.abs(cx) < 0.012) {
        cx = 0;
        cy = tTipY1 + 0.004;
      } else {
        cy = mainStageFrontY;
      }
    }

    if (cy < mainStageFrontY && Math.abs(cx) < mainStageHalfX) {
      const distFront = mainStageFrontY - cy;
      const distSide = mainStageHalfX - Math.abs(cx);
      if (Math.abs(cx) < 0.012) {
        cx = 0;
        cy = tTipY1 + 0.004;
      } else if (
        distSide < distFront &&
        Math.hypot(mainStageHalfX / outerRx, cy / outerRy) <= 0.9994
      ) {
        cx = (cx < 0 ? -1 : 1) * mainStageHalfX;
      } else {
        cy = mainStageFrontY;
      }
    }

    if (
      cy >= mainStageFrontY &&
      cy <= diamondCy - diamondRy + 0.01 &&
      Math.abs(cx) < runwayHalfX
    ) {
      if (Math.abs(cx) < 0.008) {
        cx = 0;
        cy = tTipY1 + 0.004;
      } else {
        cx = (cx < 0 ? -1 : 1) * (runwayHalfX + 0.001);
      }
    }

    const dNorm =
      Math.abs(cx) / diamondRx + Math.abs(cy - diamondCy) / diamondRy;
    if (dNorm < 1) {
      if (Math.abs(cx) < 0.008) {
        cx = 0;
        cy = tTipY1 + 0.004;
      } else {
        const pushScale = 1.006 / Math.max(1e-6, dNorm);
        cx *= pushScale;
        cy = diamondCy + (cy - diamondCy) * pushScale;
      }
    }

    if (cy >= 0.042 && cy < tTipY1) {
      const halfW = cy >= tTipY0 ? tTipHalfX : lowerRunwayHalfX;
      if (Math.abs(cx) < halfW) {
        const distFront = tTipY1 - cy;
        const distSide = halfW - Math.abs(cx);
        if (Math.abs(cx) < 0.012 || distFront <= distSide) {
          cy = tTipY1 + 0.002;
        } else {
          cx = (cx < 0 ? -1 : 1) * (halfW + 0.002);
        }
      }
    }

    const ell2 = Math.hypot(cx / outerRx, cy / outerRy);
    if (ell2 > 1) {
      const k = 0.9992 / ell2;
      cx *= k;
      cy *= k;
    }

    return [cx, cy];
  };

  [x, y] = projectStadiumOnce(x, y);
  let rx = roundTo(x, 4);
  let ry = roundTo(y, 4);
  [rx, ry] = projectStadiumOnce(rx, ry);
  return { seatX: roundTo(rx, 4), seatY: roundTo(ry, 4) };
}

export function seatCoordFromLegacyDistance(
  venue: ConcertVenueId,
  seatDistance: number
): ConcertSeatCoord {
  const d = Number.isFinite(seatDistance) ? clamp01(seatDistance) : 0.38;
  if (venue === 'livehouse') {
    const y =
      LIVEHOUSE_BOUNDS.minY +
      d * (LIVEHOUSE_BOUNDS.maxY - LIVEHOUSE_BOUNDS.minY);
    return clampSeatToVenue('livehouse', { seatX: 0, seatY: y });
  }
  if (venue === 'arena') {
    const y =
      ARENA_BOUNDS.catwalkEndY +
      d * (ARENA_BOUNDS.outerRy - ARENA_BOUNDS.catwalkEndY);
    return clampSeatToVenue('arena', { seatX: 0, seatY: y });
  }
  const minY = STADIUM_BOUNDS.tTipY1 + 0.004;
  const y = minY + d * (STADIUM_BOUNDS.outerRy - minY);
  return clampSeatToVenue('stadium', { seatX: 0, seatY: y });
}

// ---------------------------------------------------------------------------
// Venue-Specific Physical Acoustic Telemetry Solvers
// ---------------------------------------------------------------------------

function resolveLivehouseTelemetry(coord: ConcertSeatCoord): ConcertSeatTelemetry {
  const { seatX, seatY } = coord;
  const {
    minY,
    maxY,
    hallHalfW,
    hallHalfD,
    audScaleY,
    ceilingH,
    minDistM,
    maxDistM,
  } = LIVEHOUSE_BOUNDS;

  const xM = seatX * hallHalfW;
  const yM = seatY * audScaleY;

  const block = findMatchingBlock(VENUE_BLOCKS_MAP.livehouse, seatX, seatY);

  const tier: ConcertElevationTier = block.tier;
  let elevationNorm = 0;
  if (tier === 'pit') {
    elevationNorm = 0;
  } else if (tier === 'upper-stand') {
    elevationNorm = clamp01(0.55 + ((Math.max(0.54, seatY) - 0.54) / (maxY - 0.54)) * 0.45);
  } else if (tier === 'lower-bowl') {
    elevationNorm = 0.14;
  } else {
    elevationNorm = 0.02;
  }

  const listenerZ = 1.65 + elevationNorm * 3.05;
  const canopyHeightMeters = roundTo(Math.max(2.4, ceilingH - listenerZ), 2);

  const stageFrontY = -9.44;
  const horizDist = distToSegment2D(xM, yM, -5.4, stageFrontY, 5.4, stageFrontY);
  const stageDistanceMeters = roundTo(
    clamp(Math.hypot(horizDist, Math.max(0, listenerZ - 2.0)), minDistM, maxDistM),
    1
  );
  const seatDistance = roundTo(
    clamp01((stageDistanceMeters - minDistM) / (maxDistM - minDistM)),
    3
  );

  const compassAngleDeg = computeCompassAngleDeg(xM, yM - -9.5);
  const compassLabel = formatCompassLabel('livehouse', compassAngleDeg);

  const stageFwd = normalize2(0 - xM, -9.5 - yM, 0, -1);
  const stageRight: Vec2 = { x: -stageFwd.y, y: stageFwd.x };

  const seatFwd = getVenueSeatFacingVector('livehouse', seatX, seatY);
  const seatRight: Vec2 = { x: -seatFwd.y, y: seatFwd.x };
  const sMain = normalize2(0 - xM, -9.5 - yM, 0, -1);
  const chairAzDeg =
    (Math.atan2(
      sMain.x * seatRight.x + sMain.y * seatRight.y,
      Math.max(0.25, sMain.x * seatFwd.x + sMain.y * seatFwd.y)
    ) *
      180) /
    Math.PI;

  const paL = { x: -5.8, y: -8.8 };
  const paR = { x: 5.8, y: -8.8 };
  const dL2 = (paL.x - xM) ** 2 + (paL.y - yM) ** 2 + 2.5;
  const dR2 = (paR.x - xM) ** 2 + (paR.y - yM) ** 2 + 2.5;
  const wL = 1 / (dL2 * Math.sqrt(dL2));
  const wR = 1 / (dR2 * Math.sqrt(dR2));
  const paDom = (wR - wL) / Math.max(1e-12, wL + wR);

  const depthFactor = 1.0 - 0.24 * clamp01((seatY - minY) / (maxY - minY));
  const lateralShape =
    Math.sign(seatX) * Math.pow(Math.min(1, Math.abs(seatX) / 0.88), 0.78);
  const binauralAzimuthDeg = roundTo(
    clamp(
      chairAzDeg * 0.65 + paDom * 20.0 + lateralShape * 24.0 * depthFactor,
      -56,
      56
    ),
    1
  );

  const lateralOffAxis =
    Math.abs(seatX) * (0.58 - 0.18 * clamp01((seatY - minY) / (maxY - minY)));
  const balconyShadow = elevationNorm * 0.32;
  const paOffAxisNorm = roundTo(clamp01(lateralOffAxis * 0.72 + balconyShadow), 3);

  const leftBoundaryMeters = roundTo(
    rayToBox(xM, yM, -stageRight.x, -stageRight.y, -hallHalfW, hallHalfW, -hallHalfD, hallHalfD, 1.0),
    2
  );
  const rightBoundaryMeters = roundTo(
    rayToBox(xM, yM, stageRight.x, stageRight.y, -hallHalfW, hallHalfW, -hallHalfD, hallHalfD, 1.0),
    2
  );
  const rearBoundaryMeters = roundTo(
    rayToBox(xM, yM, -stageFwd.x, -stageFwd.y, -hallHalfW, hallHalfW, -hallHalfD, hallHalfD, 1.5),
    2
  );

  const rawAsym =
    (leftBoundaryMeters - rightBoundaryMeters) /
    Math.max(0.5, leftBoundaryMeters + rightBoundaryMeters);
  const wallAsymmetry = roundTo(clamp(rawAsym * 1.12, -1, 1), 3);

  return {
    venue: 'livehouse',
    seatX,
    seatY,
    seatDistance,
    stageDistanceMeters,
    compassAngleDeg,
    binauralAzimuthDeg,
    paOffAxisNorm,
    tier,
    elevationNorm: roundTo(elevationNorm, 3),
    wallAsymmetry,
    leftBoundaryMeters,
    rightBoundaryMeters,
    rearBoundaryMeters,
    canopyHeightMeters,
    sectionId: block.id,
    sectionName: block.name,
    compassLabel,
  };
}

function resolveArenaTelemetry(coord: ConcertSeatCoord): ConcertSeatTelemetry {
  const { seatX, seatY } = coord;
  const {
    outerRx,
    outerRy,
    audScaleX,
    audScaleY,
    shellRx,
    shellRy,
    domeApexH,
    minDistM,
    maxDistM,
  } = ARENA_BOUNDS;

  const xM = seatX * audScaleX;
  const yM = seatY * audScaleY;

  const block = findMatchingBlock(VENUE_BLOCKS_MAP.arena, seatX, seatY);

  const bowlNorm = Math.hypot(seatX / outerRx, seatY / outerRy);
  const tier: ConcertElevationTier = block.tier;
  let elevationNorm: number;
  if (tier === 'pit') {
    elevationNorm = 0;
  } else if (tier === 'floor') {
    elevationNorm = 0.03;
  } else if (tier === 'lower-bowl') {
    elevationNorm = clamp01(0.16 + ((bowlNorm - 0.36) / 0.38) * 0.34);
  } else if (tier === 'club-mid') {
    elevationNorm = clamp01(0.48 + ((bowlNorm - 0.70) / 0.10) * 0.2);
  } else {
    elevationNorm = clamp01(0.64 + ((bowlNorm - 0.68) / 0.32) * 0.36);
  }

  const domeRoofZ = domeApexH - 7.0 * Math.pow(clamp01(bowlNorm), 1.6);
  const listenerZ = 1.65 + Math.pow(elevationNorm, 1.25) * 18.8;
  const canopyHeightMeters = roundTo(Math.max(5.5, domeRoofZ - listenerZ), 2);

  const mainPaY = -30.5;
  const thrustEndYM = ARENA_BOUNDS.catwalkEndY * audScaleY;
  const paZ = 11.2;
  const dMainPaHoriz = distToSegment2D(xM, yM, -13.5, mainPaY, 13.5, mainPaY);
  const dMainPa = Math.hypot(dMainPaHoriz, paZ - listenerZ);
  const dMainBar = distToSegment2D(xM, yM, -14.0, mainPaY + 2.5, 14.0, mainPaY + 2.5);
  const dThrust = distToSegment2D(xM, yM, 0, mainPaY + 2.5, 0, thrustEndYM);
  const dTStage = Math.hypot(
    Math.min(dMainBar, dThrust),
    Math.max(0, listenerZ - 2.2)
  );
  const rawDistM = 0.42 * dMainPa + 0.58 * dTStage + Math.max(0, seatY - 0.1) * 5.5;
  const stageDistanceMeters = roundTo(clamp(rawDistM, minDistM, maxDistM), 1);
  const seatDistance = roundTo(
    clamp01((stageDistanceMeters - minDistM) / (maxDistM - minDistM)),
    3
  );

  const compassAngleDeg = computeCompassAngleDeg(xM, yM - -31.5);
  const compassLabel = formatCompassLabel('arena', compassAngleDeg);

  const stageFwd = normalize2(0 - xM, -28.5 - yM, 0, -1);
  const stageRight: Vec2 = { x: -stageFwd.y, y: stageFwd.x };

  const seatFwd = getVenueSeatFacingVector('arena', seatX, seatY);
  const seatRight: Vec2 = { x: -seatFwd.y, y: seatFwd.x };
  const sMain = normalize2(0 - xM, -32.0 - yM, 0, -1);
  const chairAzDeg =
    (Math.atan2(
      sMain.x * seatRight.x + sMain.y * seatRight.y,
      Math.max(0.22, sMain.x * seatFwd.x + sMain.y * seatFwd.y)
    ) *
      180) /
    Math.PI;

  const paL = { x: -16.5, y: -30.5 };
  const paR = { x: 16.5, y: -30.5 };
  const dL2 = (paL.x - xM) ** 2 + (paL.y - yM) ** 2 + 28.0;
  const dR2 = (paR.x - xM) ** 2 + (paR.y - yM) ** 2 + 28.0;
  const wL = 1 / (dL2 * Math.sqrt(dL2));
  const wR = 1 / (dR2 * Math.sqrt(dR2));
  const paDom = (wR - wL) / Math.max(1e-12, wL + wR);

  const depthFactor = 1.0 - 0.30 * clamp01((seatY + 0.35) / 1.27);
  const lateralShape =
    Math.sign(seatX) * Math.pow(Math.min(1, Math.abs(seatX) / 0.88), 0.78);
  const binauralAzimuthDeg = roundTo(
    clamp(
      chairAzDeg * 0.62 + paDom * 17.5 + lateralShape * 19.5 * depthFactor,
      -60,
      60
    ),
    1
  );

  const angleOffNorm = clamp01((Math.abs(compassAngleDeg) - 18) / 78);
  const paOffAxisNorm = roundTo(
    clamp01(angleOffNorm * 0.56 + elevationNorm * 0.48),
    3
  );

  const leftBoundaryMeters = roundTo(
    rayToEllipse(xM, yM, -stageRight.x, -stageRight.y, 0, 0, shellRx, shellRy, 3.0),
    2
  );
  const rightBoundaryMeters = roundTo(
    rayToEllipse(xM, yM, stageRight.x, stageRight.y, 0, 0, shellRx, shellRy, 3.0),
    2
  );
  const rearBoundaryMeters = roundTo(
    rayToEllipse(xM, yM, -stageFwd.x, -stageFwd.y, 0, 0, shellRx, shellRy, 3.5),
    2
  );

  const rawAsym =
    (leftBoundaryMeters - rightBoundaryMeters) /
    Math.max(1.0, leftBoundaryMeters + rightBoundaryMeters);
  const wallAsymmetry = roundTo(clamp(rawAsym * 1.35, -1, 1), 3);

  return {
    venue: 'arena',
    seatX,
    seatY,
    seatDistance,
    stageDistanceMeters,
    compassAngleDeg,
    binauralAzimuthDeg,
    paOffAxisNorm,
    tier,
    elevationNorm: roundTo(elevationNorm, 3),
    wallAsymmetry,
    leftBoundaryMeters,
    rightBoundaryMeters,
    rearBoundaryMeters,
    canopyHeightMeters,
    sectionId: block.id,
    sectionName: block.name,
    compassLabel,
  };
}

/** Shortest physical 2D distance (meters) from (xM, yM) to SoFi Eras Tour stage complex. */
function distanceToSoFiErasStageMeters(xM: number, yM: number): number {
  const sx = STADIUM_BOUNDS.physScaleX;
  const sy = STADIUM_BOUNDS.physScaleY;
  const dMain = distToSegment2D(
    xM,
    yM,
    -0.29 * sx,
    -0.466 * sy,
    0.29 * sx,
    -0.466 * sy
  );
  const dRunway = distToSegment2D(xM, yM, 0, -0.466 * sy, 0, 0.124 * sy);
  const dTop = [0, -0.236 * sy] as const;
  const dRight = [0.144 * sx, -0.095 * sy] as const;
  const dBot = [0, 0.046 * sy] as const;
  const dLeft = [-0.144 * sx, -0.095 * sy] as const;
  const dDiam = Math.min(
    distToSegment2D(xM, yM, dTop[0], dTop[1], dRight[0], dRight[1]),
    distToSegment2D(xM, yM, dRight[0], dRight[1], dBot[0], dBot[1]),
    distToSegment2D(xM, yM, dBot[0], dBot[1], dLeft[0], dLeft[1]),
    distToSegment2D(xM, yM, dLeft[0], dLeft[1], dTop[0], dTop[1])
  );
  const dTTip = distToSegment2D(
    xM,
    yM,
    -0.064 * sx,
    0.124 * sy,
    0.064 * sx,
    0.124 * sy
  );
  return Math.min(dMain, dRunway, dDiam, dTTip);
}

/**
 * Compute continuous radial ring progression `tBowl ∈ [0, 1]` inside SoFi bowl:
 * 0 = inner field floor, >0..0.33 = 100-level, 0.39..0.67 = 200-level, 0.73..1.0 = 500 canopy.
 */
function computeSoFiBowlRadialT(seatX: number, seatY: number): number {
  const dx = seatX;
  const dy = seatY + 0.050;
  const rInner = Math.hypot(dx, dy);
  if (rInner < 1e-6) return 0;
  const angDeg = (Math.atan2(dx, dy) * 180) / Math.PI;
  const pIn = sofiBowlPoint(angDeg, 0);
  const pOut = sofiBowlPoint(angDeg, 1);
  const dIn = Math.hypot(pIn[0], pIn[1] + 0.050);
  const dOut = Math.hypot(pOut[0], pOut[1] + 0.050);
  return clamp01((rInner - dIn) / Math.max(1e-4, dOut - dIn));
}

function resolveStadiumTelemetry(coord: ConcertSeatCoord): ConcertSeatTelemetry {
  const { seatX, seatY } = coord;
  const {
    outerRy,
    physScaleX,
    physScaleY,
    shellRx,
    shellRy,
    shellOffsetY,
    canopyApexH,
    minDistM,
    maxDistM,
  } = STADIUM_BOUNDS;

  const xM = seatX * physScaleX;
  const yM = seatY * physScaleY;

  const block = findMatchingBlock(VENUE_BLOCKS_MAP.stadium, seatX, seatY);
  const bowlT = computeSoFiBowlRadialT(seatX, seatY);
  const floorRadialNorm = clamp01(
    Math.hypot(seatX / 0.415, (seatY + 0.050) / 0.422)
  );

  const tier: ConcertElevationTier = block.tier;
  let elevationNorm: number;
  if (bowlT <= 0.001) {
    elevationNorm =
      tier === 'pit'
        ? clamp01(Math.max(0, floorRadialNorm - 0.55) * 0.14)
        : clamp01(0.03 + Math.max(0, floorRadialNorm - 0.6) * 0.18);
  } else if (bowlT <= 0.36) {
    elevationNorm = clamp01(0.11 + (bowlT / 0.36) * 0.27);
  } else if (bowlT <= 0.70) {
    elevationNorm = clamp01(0.38 + ((bowlT - 0.36) / 0.34) * 0.30);
  } else {
    elevationNorm = clamp01(0.68 + ((bowlT - 0.70) / 0.30) * 0.32);
  }

  const listenerZ = 1.65 + Math.pow(elevationNorm, 1.32) * 34.0;
  const canopyRoofZ =
    canopyApexH - 9.2 * Math.pow(bowlT, 1.4) - 3.4 * (seatY / outerRy);
  const canopyHeightMeters = roundTo(Math.max(8.5, canopyRoofZ - listenerZ), 2);

  const dStageEdgeM = distanceToSoFiErasStageMeters(xM, yM);
  const zDelta = Math.max(0, listenerZ - 14.0);
  // Smoothly maps South T-tip front (14.0m) -> South 500 rim (122.0m), preserving 265m N-S > 210m E-W
  const rawDistM =
    12.55 + Math.hypot(dStageEdgeM * 1.032, zDelta * 0.72);
  const stageDistanceMeters = roundTo(clamp(rawDistM, minDistM, maxDistM), 1);
  const seatDistance = roundTo(
    clamp01((stageDistanceMeters - minDistM) / (maxDistM - minDistM)),
    3
  );

  const compassAngleDeg = computeCompassAngleDeg(
    seatX,
    seatY - STADIUM_BOUNDS.diamondCy
  );
  const compassLabel = formatCompassLabel('stadium', compassAngleDeg);

  const stageFwd = normalize2(0 - xM, -14.0 - yM, 0, -1);

  const seatFwd = getVenueSeatFacingVector('stadium', seatX, seatY);
  const seatRight: Vec2 = { x: -seatFwd.y, y: seatFwd.x };

  const sMain = normalize2(0 - xM, -92.0 - yM, 0, -1);
  const mainForward = sMain.x * seatFwd.x + sMain.y * seatFwd.y;
  const mainRight = sMain.x * seatRight.x + sMain.y * seatRight.y;
  const chairStageParallaxDeg =
    (Math.atan2(mainRight, Math.max(0.24, mainForward)) * 180) / Math.PI;

  const paL = { x: -38.0, y: -84.0 };
  const paR = { x: 38.0, y: -84.0 };
  const dL2 = (paL.x - xM) ** 2 + (paL.y - yM) ** 2 + 150.0;
  const dR2 = (paR.x - xM) ** 2 + (paR.y - yM) ** 2 + 150.0;
  const wL = 1 / (dL2 * Math.sqrt(dL2));
  const wR = 1 / (dR2 * Math.sqrt(dR2));
  const paDom = (wR - wL) / Math.max(1e-12, wL + wR);

  const depthFactor = 1.0 - 0.25 * clamp01((seatY + 0.42) / 1.28);
  const lateralShape =
    Math.sign(seatX) * Math.pow(Math.min(1, Math.abs(seatX) / 0.86), 0.76);
  const rawAzimuthDeg =
    chairStageParallaxDeg * 0.66 +
    paDom * 16.5 +
    lateralShape * 21.5 * depthFactor;
  const binauralAzimuthDeg = roundTo(clamp(rawAzimuthDeg, -62, 62), 1);

  const wingOffAxis = clamp01((Math.abs(compassAngleDeg) - 55) / 85) * 0.24;
  const elevationRoll = 0.76 * Math.pow(elevationNorm, 1.02);
  const paOffAxisNorm = roundTo(clamp01(elevationRoll + wingOffAxis), 3);

  const wallFwd = normalize2(0 - xM, -82.0 - yM, 0, -1);
  const wallRight: Vec2 = { x: -wallFwd.y, y: wallFwd.x };
  const leftBoundaryMeters = roundTo(
    rayToEllipse(xM, yM, -wallRight.x, -wallRight.y, 0, shellOffsetY, shellRx, shellRy, 4.5),
    2
  );
  const rightBoundaryMeters = roundTo(
    rayToEllipse(xM, yM, wallRight.x, wallRight.y, 0, shellOffsetY, shellRx, shellRy, 4.5),
    2
  );
  const rearBoundaryMeters = roundTo(
    rayToEllipse(xM, yM, -stageFwd.x, -stageFwd.y, 0, shellOffsetY, shellRx, shellRy, 4.5),
    2
  );

  const rawAsym =
    (leftBoundaryMeters - rightBoundaryMeters) /
    Math.max(1.0, leftBoundaryMeters + rightBoundaryMeters);
  const wallAsymmetry = roundTo(clamp(rawAsym * 1.45, -1, 1), 3);

  return {
    venue: 'stadium',
    seatX,
    seatY,
    seatDistance,
    stageDistanceMeters,
    compassAngleDeg,
    binauralAzimuthDeg,
    paOffAxisNorm,
    tier,
    elevationNorm: roundTo(elevationNorm, 3),
    wallAsymmetry,
    leftBoundaryMeters,
    rightBoundaryMeters,
    rearBoundaryMeters,
    canopyHeightMeters,
    sectionId: block.id,
    sectionName: block.name,
    compassLabel,
  };
}

// ---------------------------------------------------------------------------
// Unified Public Telemetry Entry Point
// ---------------------------------------------------------------------------

export function resolveConcertSeatTelemetry(
  venue: ConcertVenueId,
  rawCoord?: Partial<ConcertSeatCoord> | null,
  fallbackSeatDistance?: number
): ConcertSeatTelemetry {
  const hasValidX =
    typeof rawCoord?.seatX === 'number' && Number.isFinite(rawCoord.seatX);
  const hasValidY =
    typeof rawCoord?.seatY === 'number' && Number.isFinite(rawCoord.seatY);

  let baseCoord: ConcertSeatCoord;
  if (hasValidX && hasValidY) {
    baseCoord = clampSeatToVenue(venue, rawCoord!);
  } else {
    const fallbackCoord =
      typeof fallbackSeatDistance === 'number' &&
      Number.isFinite(fallbackSeatDistance)
        ? seatCoordFromLegacyDistance(venue, fallbackSeatDistance)
        : getDefaultSeatForVenue(venue);
    baseCoord = clampSeatToVenue(venue, {
      seatX: hasValidX ? rawCoord!.seatX : fallbackCoord.seatX,
      seatY: hasValidY ? rawCoord!.seatY : fallbackCoord.seatY,
    });
  }

  if (venue === 'livehouse') return resolveLivehouseTelemetry(baseCoord);
  if (venue === 'arena') return resolveArenaTelemetry(baseCoord);
  return resolveStadiumTelemetry(baseCoord);
}
