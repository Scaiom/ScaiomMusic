import React, { useCallback, useId, useMemo, useRef, useState } from 'react';
import type { ConcertVenueId } from '../utils/concertModeEngine';
import {
  ARENA_STAGE_GEOMETRY,
  SOFI_ERAS_STAGE_GEOMETRY,
  arenaBowlPoint,
  clampSeatToVenue,
  getDefaultSeatForVenue,
  getVenueSeatBlocks,
  getVenueSeatFacingVector,
  resolveConcertSeatTelemetry,
  sofiBowlPoint,
  type ConcertSeatPolygonBlock,
  type ConcertSeatTelemetry,
  type ConcertSectionVisualGroup,
  type SeatPoint2D,
} from '../utils/concertSeatGeometry';

export interface ConcertVenueSeatMapProps {
  venue: ConcertVenueId;
  seatX: number;
  seatY: number;
  enabled: boolean;
  bypassed?: boolean;
  reducedMotion?: boolean;
  onSelectSeat: (seatX: number, seatY: number) => void;
  onSelectVenue?: (venue: ConcertVenueId) => void;
}

// ---------------------------------------------------------------------------
// Balanced Architectural Canvas Coordinate Frames (700 x 476)
// Keeps every venue generously centered with symmetric safe margins so even
// extreme southern rim beacons (e.g. SoFi 528 / Arena 306 / Livehouse 2F)
// breathe cleanly inside the canvas without ever clipping the bottom edge.
// ---------------------------------------------------------------------------

const SVG_W = 700;
const SVG_H = 476;

interface CanvasFrame {
  cx: number;
  cy: number;
  sx: number;
  sy: number;
}

const VENUE_FRAMES: Record<ConcertVenueId, CanvasFrame> = {
  stadium: { cx: 350, cy: 238, sx: 326, sy: 228 },
  arena: { cx: 350, cy: 238, sx: 322, sy: 215 },
  livehouse: { cx: 350, cy: 242, sx: 312, sy: 214 },
};

function makeProjector(venue: ConcertVenueId) {
  const { cx, cy, sx, sy } = VENUE_FRAMES[venue];
  return {
    cx,
    cy,
    sx,
    sy,
    toX: (x: number) => cx + x * sx,
    toY: (y: number) => cy + y * sy,
  };
}

/**
 * Convert a normalized polygon into a crisp architectural SVG path with smooth
 * quadratic Bézier corner fillets on structural turns while keeping sampled arcs exact.
 */
function buildFilletedPolygonPath(
  pts: ReadonlyArray<SeatPoint2D>,
  toX: (x: number) => number,
  toY: (y: number) => number,
  cornerRadius = 5.5
): string {
  const n = pts.length;
  if (n < 3) return '';
  const px = pts.map(([x, y]) => [toX(x), toY(y)] as const);
  const parts: string[] = [];

  for (let i = 0; i < n; i++) {
    const prev = px[(i - 1 + n) % n];
    const curr = px[i];
    const next = px[(i + 1) % n];

    const inDx = curr[0] - prev[0];
    const inDy = curr[1] - prev[1];
    const outDx = next[0] - curr[0];
    const outDy = next[1] - curr[1];
    const inLen = Math.hypot(inDx, inDy);
    const outLen = Math.hypot(outDx, outDy);

    if (inLen < 1e-4 || outLen < 1e-4) continue;

    const uInX = inDx / inLen;
    const uInY = inDy / inLen;
    const uOutX = outDx / outLen;
    const uOutY = outDy / outLen;
    const dot = uInX * uOutX + uInY * uOutY;

    if (dot < 0.88 && cornerRadius > 0.5) {
      const r = Math.min(cornerRadius, inLen * 0.36, outLen * 0.36);
      const bx = curr[0] - uInX * r;
      const by = curr[1] - uInY * r;
      const ax = curr[0] + uOutX * r;
      const ay = curr[1] + uOutY * r;
      parts.push(
        `${i === 0 ? 'M' : 'L'} ${bx.toFixed(1)} ${by.toFixed(1)} Q ${curr[0].toFixed(1)} ${curr[1].toFixed(1)} ${ax.toFixed(1)} ${ay.toFixed(1)}`
      );
    } else {
      parts.push(
        `${i === 0 ? 'M' : 'L'} ${curr[0].toFixed(1)} ${curr[1].toFixed(1)}`
      );
    }
  }

  return `${parts.join(' ')} Z`;
}

/** Trim a Row 1 front-row bright edge slightly inward so it rests cleanly inside fillets. */
function trimEdgeSegment(
  p0: SeatPoint2D,
  p1: SeatPoint2D,
  toX: (x: number) => number,
  toY: (y: number) => number,
  insetPx = 5
): readonly [number, number, number, number] | null {
  const x0 = toX(p0[0]);
  const y0 = toY(p0[1]);
  const x1 = toX(p1[0]);
  const y1 = toY(p1[1]);
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len <= insetPx * 2.1) return null;
  const ux = (x1 - x0) / len;
  const uy = (y1 - y0) / len;
  return [
    x0 + ux * insetPx,
    y0 + uy * insetPx,
    x1 - ux * insetPx,
    y1 - uy * insetPx,
  ];
}

function buildSampledArcPath(
  pointFn: (deg: number) => SeatPoint2D,
  startDeg: number,
  endDeg: number,
  samples: number,
  toX: (x: number) => number,
  toY: (y: number) => number,
  closed = false
): string {
  const parts: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const deg = startDeg + ((endDeg - startDeg) * i) / samples;
    const [x, y] = pointFn(deg);
    parts.push(`${i === 0 ? 'M' : 'L'} ${toX(x).toFixed(1)} ${toY(y).toFixed(1)}`);
  }
  return closed ? `${parts.join(' ')} Z` : parts.join(' ');
}

const VENUE_ARIA_TITLES: Record<ConcertVenueId, string> = {
  livehouse: 'Livehouse 建筑选座图',
  arena: '万人室内体育馆选座图',
  stadium: 'SoFi 万人体育场钻石 T 台选座图',
};

function formatConciseAzimuth(deg: number): string {
  if (Math.abs(deg) < 2) return '居中';
  if (deg < 0) return `偏左 ${Math.abs(Math.round(deg))}°`;
  return `偏右 ${Math.round(deg)}°`;
}

// ---------------------------------------------------------------------------
// Scoped Dual-Theme Architectural 3-Tier Glass Palette
// Preserves unmistakable Coral Floor / Indigo Lower Bowl / Steel Mid / Mist Upper
// zoning in BOTH Dark & Light themes, independent of muted album cover accents.
// ---------------------------------------------------------------------------

const SEATMAP_THEME_STYLES = `
.csm-root {
  --csm-shell-fill: rgba(13, 19, 34, 0.50);
  --csm-shell-stroke: rgba(148, 176, 224, 0.16);
  --csm-backstage-fill: rgba(24, 34, 56, 0.42);
  --csm-backstage-stroke: rgba(148, 176, 224, 0.18);
  --csm-pitch-fill: rgba(9, 15, 28, 0.62);
  --csm-pitch-stroke: rgba(160, 188, 234, 0.28);
  --csm-pitch-hairline: rgba(148, 176, 224, 0.10);

  --csm-stage-top: #2a3650;
  --csm-stage-bot: #161f33;
  --csm-stage-stroke-live: rgba(154, 196, 255, 0.48);
  --csm-stage-stroke-idle: rgba(148, 163, 184, 0.26);
  --csm-stage-text: rgba(232, 241, 255, 0.78);
  --csm-stage-detail: rgba(148, 186, 248, 0.22);
  --csm-foh-fill: rgba(24, 32, 50, 0.88);
  --csm-foh-stroke: rgba(245, 207, 134, 0.36);
  --csm-foh-text: rgba(253, 230, 178, 0.82);

  /* Tier 1: Warm Coral-Rose VIP Floor */
  --csm-floor-fill: rgba(251, 118, 136, 0.30);
  --csm-floor-fill-hover: rgba(253, 136, 154, 0.44);
  --csm-floor-stroke: rgba(253, 164, 178, 0.62);
  --csm-floor-stroke-hover: rgba(255, 212, 220, 0.88);
  --csm-floor-text: #fff5f6;
  --csm-row1-stroke: #ffffff;

  /* Tier 2: Starlight Indigo Golden Lower Bowl (100 / 1F) */
  --csm-lower-prem-fill: rgba(99, 132, 248, 0.27);
  --csm-lower-prem-fill-hover: rgba(118, 150, 255, 0.40);
  --csm-lower-prem-stroke: rgba(154, 180, 255, 0.52);
  --csm-lower-prem-stroke-hover: rgba(196, 214, 255, 0.84);
  --csm-lower-prem-text: #eef2ff;

  --csm-lower-fill: rgba(88, 120, 236, 0.185);
  --csm-lower-fill-hover: rgba(108, 140, 250, 0.31);
  --csm-lower-stroke: rgba(138, 165, 248, 0.38);
  --csm-lower-stroke-hover: rgba(180, 200, 255, 0.74);
  --csm-lower-text: rgba(228, 238, 255, 0.94);

  /* Tier 3: Cool Arctic Steel Mid Bowl (200) */
  --csm-mid-fill: rgba(114, 156, 208, 0.145);
  --csm-mid-fill-hover: rgba(138, 178, 230, 0.26);
  --csm-mid-stroke: rgba(164, 198, 238, 0.32);
  --csm-mid-stroke-hover: rgba(200, 222, 250, 0.64);
  --csm-mid-text: rgba(214, 230, 250, 0.90);

  /* Tier 4: Airy Mist Slate Panoramic Upper Deck (500 / 300 / 2F) */
  --csm-upper-fill: rgba(148, 165, 190, 0.075);
  --csm-upper-fill-hover: rgba(172, 190, 216, 0.175);
  --csm-upper-stroke: rgba(178, 196, 220, 0.22);
  --csm-upper-stroke-hover: rgba(212, 226, 245, 0.54);
  --csm-upper-text: rgba(198, 212, 232, 0.84);

  /* Console / Acoustic Sweet Spot */
  --csm-console-fill: rgba(245, 207, 134, 0.17);
  --csm-console-fill-hover: rgba(245, 207, 134, 0.29);
  --csm-console-stroke: rgba(245, 207, 134, 0.44);
  --csm-console-stroke-hover: rgba(253, 224, 164, 0.76);
  --csm-console-text: #fef3c7;

  /* Selected State & VIP Fascia Ribbon */
  --csm-sel-fill: color-mix(in oklab, var(--accent) 44%, rgba(255, 255, 255, 0.14));
  --csm-sel-stroke: color-mix(in oklab, var(--accent) 76%, #ffffff);
  --csm-sel-text: #ffffff;
  --csm-sel-text-shadow: 0 1px 3px rgba(6, 10, 22, 0.72);
  --csm-ribbon-a: #6366f1;
  --csm-ribbon-b: #a5b4fc;
  --csm-ribbon-c: #c084fc;
  --csm-stage-led-a: #67e8f9;
  --csm-stage-led-b: #93c5fd;
  --csm-pin-bg: #0c1220;
  --csm-pin-ring: color-mix(in oklab, var(--accent) 82%, #ffffff);
  --csm-legend-coral: #fb7185;
  --csm-legend-indigo: #818cf8;
  --csm-legend-mist: #94a3b8;
}

[data-theme='light'] .csm-root {
  --csm-shell-fill: rgba(226, 234, 248, 0.46);
  --csm-shell-stroke: rgba(34, 49, 84, 0.15);
  --csm-backstage-fill: rgba(214, 224, 242, 0.62);
  --csm-backstage-stroke: rgba(34, 49, 84, 0.16);
  --csm-pitch-fill: rgba(218, 228, 244, 0.54);
  --csm-pitch-stroke: rgba(42, 60, 98, 0.28);
  --csm-pitch-hairline: rgba(42, 60, 98, 0.10);

  --csm-stage-top: #313d56;
  --csm-stage-bot: #1f293d;
  --csm-stage-stroke-live: rgba(30, 41, 64, 0.72);
  --csm-stage-stroke-idle: rgba(51, 65, 85, 0.44);
  --csm-stage-text: rgba(241, 246, 255, 0.86);
  --csm-stage-detail: rgba(191, 219, 254, 0.26);
  --csm-foh-fill: rgba(38, 48, 68, 0.90);
  --csm-foh-stroke: rgba(217, 154, 46, 0.52);
  --csm-foh-text: rgba(254, 243, 199, 0.92);

  /* Tier 1: Warm Coral-Rose VIP Floor (Light) */
  --csm-floor-fill: rgba(242, 92, 118, 0.28);
  --csm-floor-fill-hover: rgba(242, 92, 118, 0.40);
  --csm-floor-stroke: rgba(218, 52, 84, 0.58);
  --csm-floor-stroke-hover: rgba(190, 24, 64, 0.84);
  --csm-floor-text: #881337;
  --csm-row1-stroke: #ffffff;

  /* Tier 2: Sapphire Indigo Golden Lower Bowl (Light) */
  --csm-lower-prem-fill: rgba(79, 108, 240, 0.23);
  --csm-lower-prem-fill-hover: rgba(79, 108, 240, 0.34);
  --csm-lower-prem-stroke: rgba(67, 94, 224, 0.50);
  --csm-lower-prem-stroke-hover: rgba(55, 78, 204, 0.80);
  --csm-lower-prem-text: #1e2d6e;

  --csm-lower-fill: rgba(79, 108, 240, 0.155);
  --csm-lower-fill-hover: rgba(79, 108, 240, 0.26);
  --csm-lower-stroke: rgba(79, 108, 240, 0.38);
  --csm-lower-stroke-hover: rgba(67, 94, 224, 0.70);
  --csm-lower-text: #243576;

  /* Tier 3: Cool Steel Mid Bowl (Light) */
  --csm-mid-fill: rgba(74, 116, 172, 0.14);
  --csm-mid-fill-hover: rgba(74, 116, 172, 0.24);
  --csm-mid-stroke: rgba(66, 104, 158, 0.34);
  --csm-mid-stroke-hover: rgba(51, 82, 128, 0.62);
  --csm-mid-text: #233856;

  /* Tier 4: Mist Slate Panoramic Upper Deck (Light) */
  --csm-upper-fill: rgba(100, 116, 139, 0.068);
  --csm-upper-fill-hover: rgba(100, 116, 139, 0.15);
  --csm-upper-stroke: rgba(100, 116, 139, 0.24);
  --csm-upper-stroke-hover: rgba(51, 65, 85, 0.50);
  --csm-upper-text: #3d4f68;

  /* Console / Acoustic Sweet Spot (Light) */
  --csm-console-fill: rgba(217, 146, 36, 0.18);
  --csm-console-fill-hover: rgba(217, 146, 36, 0.28);
  --csm-console-stroke: rgba(180, 110, 16, 0.48);
  --csm-console-stroke-hover: rgba(146, 84, 10, 0.74);
  --csm-console-text: #783f08;

  /* Selected State & VIP Fascia Ribbon (Light) */
  --csm-sel-fill: color-mix(in oklab, var(--accent) 32%, rgba(255, 255, 255, 0.72));
  --csm-sel-stroke: color-mix(in oklab, var(--accent) 88%, #1e293b);
  --csm-sel-text: #0f172a;
  --csm-sel-text-shadow: 0 1px 2px rgba(255, 255, 255, 0.72);
  --csm-ribbon-a: #4f46e5;
  --csm-ribbon-b: #6366f1;
  --csm-ribbon-c: #8b5cf6;
  --csm-stage-led-a: #38bdf8;
  --csm-stage-led-b: #818cf8;
  --csm-pin-bg: #ffffff;
  --csm-pin-ring: color-mix(in oklab, var(--accent) 90%, #0f172a);
  --csm-legend-coral: #e11d48;
  --csm-legend-indigo: #4f46e5;
  --csm-legend-mist: #64748b;
}
`;

interface BlockVisualStyle {
  fill: string;
  stroke: string;
  strokeWidth: number;
  labelColor: string;
  fontWeight: number;
  textShadow?: string;
}

function getBlockVisualStyle(
  group: ConcertSectionVisualGroup,
  isSelected: boolean,
  isHovered: boolean,
  isLive: boolean
): BlockVisualStyle {
  if (isSelected) {
    return {
      fill: isLive
        ? 'var(--csm-sel-fill)'
        : 'color-mix(in oklab, var(--text-primary) 16%, var(--glass-bg-active))',
      stroke: isLive ? 'var(--csm-sel-stroke)' : 'var(--glass-border-strong)',
      strokeWidth: 1.9,
      labelColor: isLive ? 'var(--csm-sel-text)' : 'var(--text-primary)',
      fontWeight: 700,
      textShadow: isLive ? 'var(--csm-sel-text-shadow)' : undefined,
    };
  }

  switch (group) {
    case 'floor-vip':
      return {
        fill: isHovered ? 'var(--csm-floor-fill-hover)' : 'var(--csm-floor-fill)',
        stroke: isHovered ? 'var(--csm-floor-stroke-hover)' : 'var(--csm-floor-stroke)',
        strokeWidth: isHovered ? 1.35 : 1.05,
        labelColor: 'var(--csm-floor-text)',
        fontWeight: 700,
      };
    case 'lower-premium':
      return {
        fill: isHovered
          ? 'var(--csm-lower-prem-fill-hover)'
          : 'var(--csm-lower-prem-fill)',
        stroke: isHovered
          ? 'var(--csm-lower-prem-stroke-hover)'
          : 'var(--csm-lower-prem-stroke)',
        strokeWidth: isHovered ? 1.3 : 1.05,
        labelColor: 'var(--csm-lower-prem-text)',
        fontWeight: 600,
      };
    case 'lower-bowl':
      return {
        fill: isHovered ? 'var(--csm-lower-fill-hover)' : 'var(--csm-lower-fill)',
        stroke: isHovered ? 'var(--csm-lower-stroke-hover)' : 'var(--csm-lower-stroke)',
        strokeWidth: isHovered ? 1.25 : 1.0,
        labelColor: 'var(--csm-lower-text)',
        fontWeight: 600,
      };
    case 'mid-bowl':
      return {
        fill: isHovered ? 'var(--csm-mid-fill-hover)' : 'var(--csm-mid-fill)',
        stroke: isHovered ? 'var(--csm-mid-stroke-hover)' : 'var(--csm-mid-stroke)',
        strokeWidth: isHovered ? 1.2 : 0.95,
        labelColor: 'var(--csm-mid-text)',
        fontWeight: 600,
      };
    case 'upper-bowl':
      return {
        fill: isHovered ? 'var(--csm-upper-fill-hover)' : 'var(--csm-upper-fill)',
        stroke: isHovered ? 'var(--csm-upper-stroke-hover)' : 'var(--csm-upper-stroke)',
        strokeWidth: isHovered ? 1.2 : 0.95,
        labelColor: 'var(--csm-upper-text)',
        fontWeight: 500,
      };
    case 'console':
      return {
        fill: isHovered ? 'var(--csm-console-fill-hover)' : 'var(--csm-console-fill)',
        stroke: isHovered
          ? 'var(--csm-console-stroke-hover)'
          : 'var(--csm-console-stroke)',
        strokeWidth: isHovered ? 1.25 : 1.0,
        labelColor: 'var(--csm-console-text)',
        fontWeight: 600,
      };
  }
}

// ---------------------------------------------------------------------------
// Unified Architectural Stage, Pitch Bowl & VIP Fascia Layers
// ---------------------------------------------------------------------------

interface StageLayerProps {
  uid: string;
  isLive: boolean;
}

const SoFiStageLayer: React.FC<StageLayerProps> = ({ uid, isLive }) => {
  const { cx, cy, sx, sy, toX, toY } = useMemo(() => makeProjector('stadium'), []);
  const outerRx = SOFI_ERAS_STAGE_GEOMETRY.outerRx * sx + 10;
  const outerRy = SOFI_ERAS_STAGE_GEOMETRY.outerRy * sy + 8;

  // 1. Pitch Perimeter Wall: closed superellipse field bowl enclosing A1..C2 & FOH
  const pitchWallPath = useMemo(
    () => buildSampledArcPath((d) => sofiBowlPoint(d, 0), -180, 180, 72, toX, toY, true),
    [toX, toY]
  );

  // Subtle recessed inner pitch turf guideline
  const pitchInnerGuidePath = useMemo(
    () =>
      buildSampledArcPath(
        (d) => {
          const [x, y] = sofiBowlPoint(d, 0);
          return [x * 0.94, -0.05 + (y + 0.05) * 0.94] as const;
        },
        -180,
        180,
        64,
        toX,
        toY,
        true
      ),
    [toX, toY]
  );

  // 2. Open North Stage-Back Architectural Canopy Truss Arcs (never resembles an unlabeled sector)
  const northCanopyOuterArc = useMemo(
    () =>
      buildSampledArcPath(
        (d) => sofiBowlPoint(d > 180 ? d - 360 : d, 0.94),
        146,
        214,
        24,
        toX,
        toY,
        false
      ),
    [toX, toY]
  );
  const northCanopyInnerArc = useMemo(
    () =>
      buildSampledArcPath(
        (d) => sofiBowlPoint(d > 180 ? d - 360 : d, 0.78),
        149,
        211,
        20,
        toX,
        toY,
        false
      ),
    [toX, toY]
  );

  // 3. Luminous Indigo-Violet VIP Fascia Ribbon Arc flush with 108..134 outer edge
  const vipFasciaArcPath = useMemo(
    () =>
      buildSampledArcPath((d) => sofiBowlPoint(d, 0.358), -141.5, 141.5, 64, toX, toY, false),
    [toX, toY]
  );

  // 4. Unified Monolith Stage Path: single continuous closed SVG silhouette fusing
  //    North curved main stage + long central T-runway + central diamond + front T-tip
  const unifiedStagePath = useMemo(() => {
    const xL = toX(-0.295);
    const xR = toX(0.295);
    const xBL = toX(-0.252);
    const xBR = toX(0.252);
    const yTop = toY(-0.592);
    const yArcPeak = toY(-0.654);
    const yMid = toY(-0.492);
    const yMainBot = toY(-0.466);

    const runUR = toX(0.028);
    const runUL = toX(-0.028);
    const diamJoinTopY = toY(-0.2085);
    const diamEastX = toX(0.144);
    const diamWestX = toX(-0.144);
    const diamMidY = toY(-0.095);
    const runLR = toX(0.022);
    const runLL = toX(-0.022);
    const diamJoinBotY = toY(0.0245);

    const tTopY = toY(0.084);
    const tBotY = toY(0.124);
    const tTopR = toX(0.068);
    const tTopL = toX(-0.068);
    const tBotR = toX(0.062);
    const tBotL = toX(-0.062);

    return [
      `M ${(xL + 8).toFixed(1)} ${yTop.toFixed(1)}`,
      `Q ${cx.toFixed(1)} ${yArcPeak.toFixed(1)} ${(xR - 8).toFixed(1)} ${yTop.toFixed(1)}`,
      `Q ${xR.toFixed(1)} ${yTop.toFixed(1)} ${xR.toFixed(1)} ${(yTop + 8).toFixed(1)}`,
      `L ${xR.toFixed(1)} ${(yMid - 4).toFixed(1)}`,
      `Q ${xR.toFixed(1)} ${(yMid + 3).toFixed(1)} ${(xBR + 5).toFixed(1)} ${yMainBot.toFixed(1)}`,
      `L ${(runUR + 7).toFixed(1)} ${yMainBot.toFixed(1)}`,
      `Q ${runUR.toFixed(1)} ${yMainBot.toFixed(1)} ${runUR.toFixed(1)} ${(yMainBot + 7).toFixed(1)}`,
      `L ${runUR.toFixed(1)} ${diamJoinTopY.toFixed(1)}`,
      `L ${(diamEastX - 5).toFixed(1)} ${(diamMidY - 3.6).toFixed(1)}`,
      `Q ${diamEastX.toFixed(1)} ${diamMidY.toFixed(1)} ${(diamEastX - 5).toFixed(1)} ${(diamMidY + 3.6).toFixed(1)}`,
      `L ${runLR.toFixed(1)} ${diamJoinBotY.toFixed(1)}`,
      `L ${runLR.toFixed(1)} ${tTopY.toFixed(1)}`,
      `L ${(tTopR - 3.5).toFixed(1)} ${tTopY.toFixed(1)}`,
      `Q ${tTopR.toFixed(1)} ${tTopY.toFixed(1)} ${(tTopR - 0.5).toFixed(1)} ${(tTopY + 3.5).toFixed(1)}`,
      `L ${(tBotR + 0.5).toFixed(1)} ${(tBotY - 3).toFixed(1)}`,
      `Q ${tBotR.toFixed(1)} ${tBotY.toFixed(1)} ${(tBotR - 3.5).toFixed(1)} ${tBotY.toFixed(1)}`,
      `L ${(tBotL + 3.5).toFixed(1)} ${tBotY.toFixed(1)}`,
      `Q ${tBotL.toFixed(1)} ${tBotY.toFixed(1)} ${(tBotL - 0.5).toFixed(1)} ${(tBotY - 3).toFixed(1)}`,
      `L ${(tTopL + 0.5).toFixed(1)} ${(tTopY + 3.5).toFixed(1)}`,
      `Q ${tTopL.toFixed(1)} ${tTopY.toFixed(1)} ${(tTopL + 3.5).toFixed(1)} ${tTopY.toFixed(1)}`,
      `L ${runLL.toFixed(1)} ${tTopY.toFixed(1)}`,
      `L ${runLL.toFixed(1)} ${diamJoinBotY.toFixed(1)}`,
      `L ${(diamWestX + 5).toFixed(1)} ${(diamMidY + 3.6).toFixed(1)}`,
      `Q ${diamWestX.toFixed(1)} ${diamMidY.toFixed(1)} ${(diamWestX + 5).toFixed(1)} ${(diamMidY - 3.6).toFixed(1)}`,
      `L ${runUL.toFixed(1)} ${diamJoinTopY.toFixed(1)}`,
      `L ${runUL.toFixed(1)} ${(yMainBot + 7).toFixed(1)}`,
      `Q ${runUL.toFixed(1)} ${yMainBot.toFixed(1)} ${(runUL - 7).toFixed(1)} ${yMainBot.toFixed(1)}`,
      `L ${(xBL - 5).toFixed(1)} ${yMainBot.toFixed(1)}`,
      `Q ${xL.toFixed(1)} ${(yMid + 3).toFixed(1)} ${xL.toFixed(1)} ${(yMid - 4).toFixed(1)}`,
      `L ${xL.toFixed(1)} ${(yTop + 8).toFixed(1)}`,
      `Q ${xL.toFixed(1)} ${yTop.toFixed(1)} ${(xL + 8).toFixed(1)} ${yTop.toFixed(1)}`,
      'Z',
    ].join(' ');
  }, [cx, toX, toY]);

  const innerDiamondPath = useMemo(() => {
    const midY = -0.095;
    const scale = 0.58;
    const scaled = SOFI_ERAS_STAGE_GEOMETRY.diamondStage.map(
      ([x, y]) => [x * scale, midY + (y - midY) * scale] as const
    );
    return buildFilletedPolygonPath(scaled, toX, toY, 2.5);
  }, [toX, toY]);

  const consolePath = useMemo(
    () => buildFilletedPolygonPath(SOFI_ERAS_STAGE_GEOMETRY.consoleDeck, toX, toY, 4),
    [toX, toY]
  );

  const { cx: ocx, cy: ocy, rx: orx, ry: ory } = SOFI_ERAS_STAGE_GEOMETRY.oculusRing;

  return (
    <g className="pointer-events-none">
      {/* Outer Stadium Canopy Bowl Silhouette */}
      <ellipse
        cx={cx}
        cy={cy}
        rx={outerRx}
        ry={outerRy}
        style={{
          fill: 'var(--csm-shell-fill)',
          stroke: 'var(--csm-shell-stroke)',
        }}
        strokeWidth="1.1"
      />

      {/* Whisper-Thin North ETFE Canopy Roof Truss Arcs behind Main Stage */}
      <path
        d={northCanopyOuterArc}
        fill="none"
        style={{ stroke: 'var(--csm-backstage-stroke)' }}
        strokeWidth="1.15"
        strokeLinecap="round"
        strokeDasharray="6 4"
      />
      <path
        d={northCanopyInnerArc}
        fill="none"
        style={{ stroke: 'var(--csm-backstage-stroke)' }}
        strokeWidth="0.85"
        strokeLinecap="round"
        strokeOpacity="0.65"
      />

      {/* Stadium Pitch Perimeter Bowl (separating grass field from tiered seating) */}
      <path
        d={pitchWallPath}
        style={{
          fill: 'var(--csm-pitch-fill)',
          stroke: 'var(--csm-pitch-stroke)',
        }}
        strokeWidth="1.25"
      />
      <path
        d={pitchInnerGuidePath}
        fill="none"
        style={{ stroke: 'var(--csm-pitch-hairline)' }}
        strokeWidth="0.75"
        strokeDasharray="3 4"
      />

      {/* Luminous Indigo-Violet VIP Fascia Ribbon Arc (between 100 & 200 levels) */}
      <path
        d={vipFasciaArcPath}
        fill="none"
        stroke={`url(#${uid}-vip-ribbon)`}
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeOpacity={isLive ? 0.9 : 0.42}
        filter={isLive ? `url(#${uid}-soft-glow)` : undefined}
      />

      {/* Subtle Samsung Oculus Architectural Watermark Ring */}
      <ellipse
        cx={toX(ocx)}
        cy={toY(ocy)}
        rx={orx * sx}
        ry={ory * sy}
        fill="none"
        stroke={`url(#${uid}-stage-ribbon)`}
        strokeWidth="0.85"
        strokeOpacity={isLive ? 0.2 : 0.09}
      />

      {/* Unified Monolith Sculpted Stage (Main Stage + Runway + Diamond + T-Tip) */}
      <path
        d={unifiedStagePath}
        fill={`url(#${uid}-stage-surface)`}
        style={{
          stroke: isLive ? 'var(--csm-stage-stroke-live)' : 'var(--csm-stage-stroke-idle)',
        }}
        strokeWidth="1.25"
        strokeLinejoin="round"
      />

      {/* Luminous North Main Stage Curved LED Ribbon */}
      <path
        d={`M ${toX(-0.264).toFixed(1)} ${toY(-0.594).toFixed(1)} Q ${cx.toFixed(1)} ${toY(-0.648).toFixed(1)} ${toX(0.264).toFixed(1)} ${toY(-0.594).toFixed(1)}`}
        fill="none"
        stroke={`url(#${uid}-stage-ribbon)`}
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeOpacity={isLive ? 0.96 : 0.4}
        filter={isLive ? `url(#${uid}-soft-glow)` : undefined}
      />

      {/* Subtle Runway Center Light Filament & Diamond Inner Luminance */}
      <line
        x1={cx}
        y1={toY(-0.456)}
        x2={cx}
        y2={toY(-0.18)}
        stroke={`url(#${uid}-runway-filament)`}
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeOpacity={isLive ? 0.66 : 0.24}
      />
      <path
        d={innerDiamondPath}
        fill={`url(#${uid}-diamond-fill)`}
        stroke={`url(#${uid}-stage-ribbon)`}
        strokeWidth="1"
        strokeOpacity={isLive ? 0.72 : 0.28}
      />
      <line
        x1={toX(-0.048)}
        y1={toY(0.118)}
        x2={toX(0.048)}
        y2={toY(0.118)}
        stroke={`url(#${uid}-stage-ribbon)`}
        strokeWidth="2"
        strokeLinecap="round"
        strokeOpacity={isLive ? 0.88 : 0.34}
      />

      {/* Crisp Restrained STAGE Wordmark */}
      <text
        x={cx}
        y={toY(-0.532)}
        textAnchor="middle"
        fontSize="8"
        fontWeight="700"
        letterSpacing="3"
        fontFamily="var(--font-mono)"
        style={{ fill: 'var(--csm-stage-text)' }}
        className="select-none"
      >
        STAGE
      </text>

      {/* Petite FOH Console Badge tucked cleanly south of C1/C2 inside the pitch */}
      <path
        d={consolePath}
        style={{
          fill: 'var(--csm-foh-fill)',
          stroke: 'var(--csm-foh-stroke)',
        }}
        strokeWidth="1"
      />
      <text
        x={cx}
        y={toY(0.328) + 2.5}
        textAnchor="middle"
        fontSize="7.2"
        fontWeight="600"
        letterSpacing="1.6"
        fontFamily="var(--font-mono)"
        style={{ fill: 'var(--csm-foh-text)' }}
        className="select-none"
      >
        FOH
      </text>
    </g>
  );
};

const ArenaStageLayer: React.FC<StageLayerProps> = ({ uid, isLive }) => {
  const { cx, cy, sx, sy, toX, toY } = useMemo(() => makeProjector('arena'), []);
  const outerRx = ARENA_STAGE_GEOMETRY.outerRx * sx + 10;
  const outerRy = ARENA_STAGE_GEOMETRY.outerRy * sy + 8;

  // 1. Arena Inner Pitch Perimeter Wall: smooth sculpted horseshoe curving neatly into main stage
  const arenaPitchWallPath = useMemo(() => {
    const pts: string[] = [];
    const samples = 48;
    const [leftStartX, leftStartY] = arenaBowlPoint(-134, 0);
    const [rightEndX, rightEndY] = arenaBowlPoint(134, 0);
    pts.push(`M ${toX(-0.335).toFixed(1)} ${toY(-0.678).toFixed(1)}`);
    pts.push(
      `Q ${toX(-0.345).toFixed(1)} ${toY(-0.475).toFixed(1)} ${toX(leftStartX).toFixed(1)} ${toY(leftStartY).toFixed(1)}`
    );
    for (let i = 1; i <= samples; i++) {
      const deg = -134 + (268 * i) / samples;
      const [x, y] = arenaBowlPoint(deg, 0);
      pts.push(`L ${toX(x).toFixed(1)} ${toY(y).toFixed(1)}`);
    }
    pts.push(
      `Q ${toX(0.345).toFixed(1)} ${toY(-0.475).toFixed(1)} ${toX(0.335).toFixed(1)} ${toY(-0.678).toFixed(1)} Z`
    );
    void rightEndX;
    void rightEndY;
    return pts.join(' ');
  }, [toX, toY]);

  // 2. Open Backstage Dome Acoustic Roof Rib behind wide main stage (never looks like a blank sector)
  const backstageRoofArc = useMemo(
    () =>
      buildSampledArcPath(
        (d) => arenaBowlPoint(d > 180 ? d - 360 : d, 0.94),
        142,
        218,
        22,
        toX,
        toY,
        false
      ),
    [toX, toY]
  );

  // 3. Iconic Periwinkle-Indigo VIP Fascia Arc flush with 101..109 outer rim
  const vipFasciaArcPath = useMemo(
    () =>
      buildSampledArcPath((d) => arenaBowlPoint(d, 0.498), -133, 133, 60, toX, toY, false),
    [toX, toY]
  );

  // 4. Unified Monolith Wide T-Stage Silhouette (zero internal seam)
  const unifiedTStagePath = useMemo(() => {
    const pts: ReadonlyArray<SeatPoint2D> = [
      [-0.43, -0.828],
      [0.43, -0.828],
      [0.43, -0.682],
      [0.084, -0.682],
      [0.068, -0.258],
      [-0.068, -0.258],
      [-0.084, -0.682],
      [-0.43, -0.682],
    ];
    return buildFilletedPolygonPath(pts, toX, toY, 6);
  }, [toX, toY]);

  const consolePath = useMemo(
    () => buildFilletedPolygonPath(ARENA_STAGE_GEOMETRY.consoleDeck, toX, toY, 4.5),
    [toX, toY]
  );

  return (
    <g className="pointer-events-none">
      {/* Outer Enclosed Arena Dome Envelope */}
      <ellipse
        cx={cx}
        cy={cy}
        rx={outerRx}
        ry={outerRy}
        style={{
          fill: 'var(--csm-shell-fill)',
          stroke: 'var(--csm-shell-stroke)',
        }}
        strokeWidth="1.1"
      />

      {/* Delicate North Dome Roof Rib Arc behind Main Stage */}
      <path
        d={backstageRoofArc}
        fill="none"
        style={{ stroke: 'var(--csm-backstage-stroke)' }}
        strokeWidth="1.15"
        strokeLinecap="round"
        strokeDasharray="6 4"
      />

      {/* Arena Inner Pitch Perimeter Wall */}
      <path
        d={arenaPitchWallPath}
        style={{
          fill: 'var(--csm-pitch-fill)',
          stroke: 'var(--csm-pitch-stroke)',
        }}
        strokeWidth="1.25"
      />

      {/* Luminous Indigo-Violet VIP Fascia Ribbon Arc (between 100 & 300 tiers) */}
      <path
        d={vipFasciaArcPath}
        fill="none"
        stroke={`url(#${uid}-vip-ribbon)`}
        strokeWidth="3.0"
        strokeLinecap="round"
        strokeOpacity={isLive ? 0.92 : 0.42}
        filter={isLive ? `url(#${uid}-soft-glow)` : undefined}
      />

      {/* Seamless Unified Sculpted T-Stage Monolith */}
      <path
        d={unifiedTStagePath}
        fill={`url(#${uid}-stage-surface)`}
        style={{
          stroke: isLive ? 'var(--csm-stage-stroke-live)' : 'var(--csm-stage-stroke-idle)',
        }}
        strokeWidth="1.25"
        strokeLinejoin="round"
      />

      {/* Luminous Stage Front Accent Ribbon & Runway Filament */}
      <line
        x1={toX(-0.375)}
        y1={toY(-0.822)}
        x2={toX(0.375)}
        y2={toY(-0.822)}
        stroke={`url(#${uid}-stage-ribbon)`}
        strokeWidth="3.1"
        strokeLinecap="round"
        strokeOpacity={isLive ? 0.95 : 0.36}
        filter={isLive ? `url(#${uid}-soft-glow)` : undefined}
      />
      <line
        x1={cx}
        y1={toY(-0.656)}
        x2={cx}
        y2={toY(-0.278)}
        stroke={`url(#${uid}-runway-filament)`}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeOpacity={isLive ? 0.72 : 0.25}
      />
      <line
        x1={toX(-0.048)}
        y1={toY(-0.264)}
        x2={toX(0.048)}
        y2={toY(-0.264)}
        stroke={`url(#${uid}-stage-ribbon)`}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeOpacity={isLive ? 0.85 : 0.3}
      />

      <text
        x={cx}
        y={toY(-0.742)}
        textAnchor="middle"
        fontSize="8"
        fontWeight="700"
        letterSpacing="3"
        fontFamily="var(--font-mono)"
        style={{ fill: 'var(--csm-stage-text)' }}
        className="select-none"
      >
        STAGE
      </text>

      {/* Architectural FOH Console Deck behind F3/F4/F5 */}
      <path
        d={consolePath}
        style={{
          fill: 'var(--csm-foh-fill)',
          stroke: 'var(--csm-foh-stroke)',
        }}
        strokeWidth="1"
      />
      <text
        x={cx}
        y={toY(0.203) + 2.5}
        textAnchor="middle"
        fontSize="7.4"
        fontWeight="600"
        letterSpacing="1.8"
        fontFamily="var(--font-mono)"
        style={{ fill: 'var(--csm-foh-text)' }}
        className="select-none"
      >
        FOH
      </text>
    </g>
  );
};

const LivehouseStageLayer: React.FC<StageLayerProps> = ({ uid, isLive }) => {
  const { cx, toX, toY } = useMemo(() => makeProjector('livehouse'), []);

  const hallLeft = toX(-0.91);
  const hallRight = toX(0.91);
  const hallTop = toY(-0.92);
  const hallBottom = toY(0.92);

  const stageLeft = toX(-0.79);
  const stageRight = toX(0.79);
  const stageTop = toY(-0.88);
  const stageBottom = toY(-0.632);

  // U-shaped 2F Mezzanine Balcony Luminous Rail
  const balconyRailPath = [
    `M ${toX(-0.865).toFixed(1)} ${toY(0.396).toFixed(1)}`,
    `L ${toX(-0.528).toFixed(1)} ${toY(0.396).toFixed(1)}`,
    `Q ${toX(-0.518).toFixed(1)} ${toY(0.396).toFixed(1)} ${toX(-0.518).toFixed(1)} ${toY(0.415).toFixed(1)}`,
    `L ${toX(-0.518).toFixed(1)} ${toY(0.502).toFixed(1)}`,
    `Q ${toX(-0.518).toFixed(1)} ${toY(0.514).toFixed(1)} ${toX(-0.502).toFixed(1)} ${toY(0.514).toFixed(1)}`,
    `L ${toX(0.502).toFixed(1)} ${toY(0.514).toFixed(1)}`,
    `Q ${toX(0.518).toFixed(1)} ${toY(0.514).toFixed(1)} ${toX(0.518).toFixed(1)} ${toY(0.502).toFixed(1)}`,
    `L ${toX(0.518).toFixed(1)} ${toY(0.415).toFixed(1)}`,
    `Q ${toX(0.518).toFixed(1)} ${toY(0.396).toFixed(1)} ${toX(0.528).toFixed(1)} ${toY(0.396).toFixed(1)}`,
    `L ${toX(0.865).toFixed(1)} ${toY(0.396).toFixed(1)}`,
  ].join(' ');

  return (
    <g className="pointer-events-none">
      {/* Boutique Architectural Club Hall Envelope */}
      <rect
        x={hallLeft}
        y={hallTop}
        width={hallRight - hallLeft}
        height={hallBottom - hallTop}
        rx={22}
        style={{
          fill: 'var(--csm-shell-fill)',
          stroke: 'var(--csm-shell-stroke)',
        }}
        strokeWidth="1.2"
      />

      {/* Recessed Inner Floor Acoustic Boundary */}
      <rect
        x={toX(-0.878)}
        y={toY(-0.585)}
        width={toX(0.878) - toX(-0.878)}
        height={toY(0.892) - toY(-0.585)}
        rx={14}
        style={{
          fill: 'var(--csm-pitch-fill)',
          stroke: 'var(--csm-pitch-stroke)',
        }}
        strokeWidth="0.95"
      />

      {/* Wide Unified Architectural Club Stage Deck */}
      <rect
        x={stageLeft}
        y={stageTop}
        width={stageRight - stageLeft}
        height={stageBottom - stageTop}
        rx={11}
        fill={`url(#${uid}-stage-surface)`}
        style={{
          stroke: isLive ? 'var(--csm-stage-stroke-live)' : 'var(--csm-stage-stroke-idle)',
        }}
        strokeWidth="1.25"
      />

      {/* Left & Right Dual 18" Subwoofer Array Stacks (architectural acoustic cabinets) */}
      {[stageLeft + 12, stageRight - 52].map((sxBox, sideIdx) => (
        <g key={sideIdx}>
          {[stageTop + 8, stageTop + 28].map((syBox, rowIdx) => (
            <g key={rowIdx}>
              <rect
                x={sxBox}
                y={syBox}
                width={40}
                height={16}
                rx={3.5}
                style={{
                  fill: 'rgba(8, 13, 25, 0.64)',
                  stroke: 'var(--csm-stage-detail)',
                }}
                strokeWidth="0.95"
              />
              {/* Twin Subwoofer Acoustic Driver Rings */}
              <circle
                cx={sxBox + 12}
                cy={syBox + 8}
                r={4.2}
                fill="none"
                style={{ stroke: 'var(--csm-stage-detail)' }}
                strokeWidth="0.95"
              />
              <circle
                cx={sxBox + 28}
                cy={syBox + 8}
                r={4.2}
                fill="none"
                style={{ stroke: 'var(--csm-stage-detail)' }}
                strokeWidth="0.95"
              />
              <circle
                cx={sxBox + 12}
                cy={syBox + 8}
                r={1.3}
                fill={`url(#${uid}-stage-ribbon)`}
                fillOpacity={isLive ? 0.72 : 0.25}
              />
              <circle
                cx={sxBox + 28}
                cy={syBox + 8}
                r={1.3}
                fill={`url(#${uid}-stage-ribbon)`}
                fillOpacity={isLive ? 0.72 : 0.25}
              />
            </g>
          ))}
        </g>
      ))}

      {/* Subtle Stage Front Monitor Wedges */}
      {[-0.26, 0, 0.26].map((mx) => (
        <rect
          key={mx}
          x={toX(mx) - 14}
          y={stageBottom - 8.5}
          width={28}
          height={4.5}
          rx={2}
          style={{ fill: 'var(--csm-stage-detail)' }}
        />
      ))}

      {/* Luminous Front Stage Light Strip */}
      <line
        x1={stageLeft + 26}
        y1={stageBottom - 1}
        x2={stageRight - 26}
        y2={stageBottom - 1}
        stroke={`url(#${uid}-stage-ribbon)`}
        strokeWidth="3"
        strokeLinecap="round"
        strokeOpacity={isLive ? 0.94 : 0.36}
        filter={isLive ? `url(#${uid}-soft-glow)` : undefined}
      />

      <text
        x={cx}
        y={(stageTop + stageBottom) * 0.5 + 1.5}
        textAnchor="middle"
        fontSize="8.5"
        fontWeight="700"
        letterSpacing="3.4"
        fontFamily="var(--font-mono)"
        style={{ fill: 'var(--csm-stage-text)' }}
        className="select-none"
      >
        STAGE
      </text>

      {/* Luminous U-Shaped 2F Mezzanine Balcony Rail */}
      <path
        d={balconyRailPath}
        fill="none"
        stroke={`url(#${uid}-vip-ribbon)`}
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeOpacity={isLive ? 0.85 : 0.38}
        filter={isLive ? `url(#${uid}-soft-glow)` : undefined}
      />
    </g>
  );
};

// ---------------------------------------------------------------------------
// Main Flagship 3-Tier Color-Coded Architectural Seat Map Component
// ---------------------------------------------------------------------------

export const ConcertVenueSeatMap: React.FC<ConcertVenueSeatMapProps> = ({
  venue,
  seatX,
  seatY,
  enabled,
  bypassed = false,
  reducedMotion = false,
  onSelectSeat,
}) => {
  const rawUid = useId();
  const uid = useMemo(
    () => `seatmap-${rawUid.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    [rawUid]
  );

  const svgRef = useRef<SVGSVGElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null);

  const isLive = enabled && !bypassed;
  const proj = useMemo(() => makeProjector(venue), [venue]);

  const telemetry = useMemo<ConcertSeatTelemetry>(
    () => resolveConcertSeatTelemetry(venue, { seatX, seatY }),
    [venue, seatX, seatY]
  );

  const allBlocks = useMemo(() => getVenueSeatBlocks(venue), [venue]);

  // Precompute smooth filleted SVG paths, Row 1 bright edges & pixel bounding boxes per venue
  const renderedBlocks = useMemo(
    () =>
      allBlocks.map((block) => {
        const radius =
          venue === 'livehouse'
            ? 8
            : block.visualGroup === 'floor-vip'
              ? 4.8
              : 4.5;
        const d = buildFilletedPolygonPath(block.points, proj.toX, proj.toY, radius);
        const edgeInset = venue === 'livehouse' ? 9 : 4.5;
        const accentEdges = (block.row1Edges ?? [])
          .map(([p0, p1]) => trimEdgeSegment(p0, p1, proj.toX, proj.toY, edgeInset))
          .filter(
            (seg): seg is readonly [number, number, number, number] =>
              seg !== null
          );
        const labelX = proj.toX(
          block.labelPos ? block.labelPos[0] : block.anchor.seatX
        );
        const labelY = proj.toY(
          block.labelPos ? block.labelPos[1] : block.anchor.seatY
        );
        let minX = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        for (const [px, py] of block.points) {
          const sxp = proj.toX(px);
          const syp = proj.toY(py);
          if (sxp < minX) minX = sxp;
          if (sxp > maxX) maxX = sxp;
          if (syp < minY) minY = syp;
          if (syp > maxY) maxY = syp;
        }
        return {
          block,
          d,
          accentEdges,
          labelX,
          labelY,
          boxW: maxX - minX,
          boxH: maxY - minY,
        };
      }),
    [allBlocks, proj, venue]
  );

  const hoveredBlock = useMemo(
    () =>
      hoveredBlockId
        ? allBlocks.find((b) => b.id === hoveredBlockId) ?? null
        : null,
    [allBlocks, hoveredBlockId]
  );

  // Strictly keep 4 iconic golden-seat quick-jump pills
  const quickPresets = useMemo<readonly ConcertSeatPolygonBlock[]>(
    () => allBlocks.filter((b) => b.isQuickPreset).slice(0, 4),
    [allBlocks]
  );

  const clientPointToSeat = useCallback(
    (clientX: number, clientY: number) => {
      const svg = svgRef.current;
      if (!svg) return null;

      let svgX: number;
      let svgY: number;
      const ctm = svg.getScreenCTM();
      if (ctm) {
        const pt = svg.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        const local = pt.matrixTransform(ctm.inverse());
        svgX = local.x;
        svgY = local.y;
      } else {
        const rect = svg.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        svgX = ((clientX - rect.left) / rect.width) * SVG_W;
        svgY = ((clientY - rect.top) / rect.height) * SVG_H;
      }

      const rawX = (svgX - proj.cx) / proj.sx;
      const rawY = (svgY - proj.cy) / proj.sy;
      return clampSeatToVenue(venue, { seatX: rawX, seatY: rawY });
    },
    [proj, venue]
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      setIsDragging(true);
      const clamped = clientPointToSeat(e.clientX, e.clientY);
      if (clamped) {
        onSelectSeat(clamped.seatX, clamped.seatY);
      }
    },
    [clientPointToSeat, onSelectSeat]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (!isDragging) return;
      const clamped = clientPointToSeat(e.clientX, e.clientY);
      if (clamped) {
        onSelectSeat(clamped.seatX, clamped.seatY);
      }
    },
    [clientPointToSeat, isDragging, onSelectSeat]
  );

  const handlePointerUpOrCancel = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setIsDragging(false);
    },
    []
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<SVGSVGElement>) => {
      const step = e.shiftKey ? 0.1 : 0.04;
      let dx = 0;
      let dy = 0;
      if (e.key === 'ArrowLeft') dx = -step;
      else if (e.key === 'ArrowRight') dx = step;
      else if (e.key === 'ArrowUp') dy = -step;
      else if (e.key === 'ArrowDown') dy = step;
      else if (e.key === 'Home' || e.key === '0') {
        e.preventDefault();
        const def = getDefaultSeatForVenue(venue);
        onSelectSeat(def.seatX, def.seatY);
        return;
      } else {
        return;
      }
      e.preventDefault();
      const next = clampSeatToVenue(venue, {
        seatX: telemetry.seatX + dx,
        seatY: telemetry.seatY + dy,
      });
      onSelectSeat(next.seatX, next.seatY);
    },
    [venue, telemetry.seatX, telemetry.seatY, onSelectSeat]
  );

  // Listener marker pixel coordinates & gentle facing direction cone (ZERO text-piercing rays!)
  const lx = proj.toX(telemetry.seatX);
  const ly = proj.toY(telemetry.seatY);

  const seatFacing = useMemo(
    () => getVenueSeatFacingVector(venue, telemetry.seatX, telemetry.seatY),
    [venue, telemetry.seatX, telemetry.seatY]
  );
  const facingSvgRad = Math.atan2(seatFacing.y * proj.sy, seatFacing.x * proj.sx);
  const fanRadius = 26;
  const fanHalfSpread = 0.42;
  const fx1 = lx + Math.cos(facingSvgRad - fanHalfSpread) * fanRadius;
  const fy1 = ly + Math.sin(facingSvgRad - fanHalfSpread) * fanRadius;
  const fx2 = lx + Math.cos(facingSvgRad + fanHalfSpread) * fanRadius;
  const fy2 = ly + Math.sin(facingSvgRad + fanHalfSpread) * fanRadius;
  const fanPath = `M ${lx.toFixed(1)} ${ly.toFixed(1)} L ${fx1.toFixed(1)} ${fy1.toFixed(1)} A ${fanRadius} ${fanRadius} 0 0 1 ${fx2.toFixed(1)} ${fy2.toFixed(1)} Z`;

  return (
    <div
      className="csm-root flex h-full flex-col justify-between overflow-hidden rounded-[20px] border transition-[border-color,box-shadow] duration-200"
      style={{
        borderColor: isLive
          ? 'var(--accent-border, var(--glass-border-strong))'
          : 'var(--glass-border)',
        backgroundColor: 'var(--glass-bg)',
        boxShadow: isLive
          ? 'var(--glass-highlight), 0 12px 32px -22px var(--accent-glow)'
          : 'var(--glass-highlight)',
      }}
    >
      <style>{SEATMAP_THEME_STYLES}</style>

      {/* Architectural Seat Canvas (adapts seamlessly to Dark & Light themes) */}
      <div
        className="relative flex flex-1 items-center justify-center px-1.5 py-1"
        style={{
          background:
            'radial-gradient(ellipse 74% 66% at 50% 44%, color-mix(in oklab, var(--accent-secondary) 8%, transparent) 0%, color-mix(in oklab, var(--accent) 5%, transparent) 44%, transparent 100%)',
        }}
      >
        {/* Whisper Hover Pill (top-left, only while hovering a sector) */}
        {hoveredBlock && !isDragging && (
          <div
            className="pointer-events-none absolute left-3 top-2.5 z-10 flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10.5px] shadow-sm transition-opacity duration-150"
            style={{
              backgroundColor: 'var(--glass-popover-bg)',
              borderColor: 'var(--glass-border)',
              color: 'var(--text-primary)',
              boxShadow: 'var(--glass-highlight), var(--glass-shadow-sm)',
            }}
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{
                backgroundColor:
                  hoveredBlock.visualGroup === 'floor-vip'
                    ? 'var(--csm-legend-coral)'
                    : hoveredBlock.visualGroup === 'lower-premium' ||
                        hoveredBlock.visualGroup === 'lower-bowl'
                      ? 'var(--csm-legend-indigo)'
                      : 'var(--csm-legend-mist)',
              }}
            />
            <span className="font-medium">{hoveredBlock.name}</span>
          </div>
        )}

        {/* Ultra-Clean 3-Tier Architectural Micro-Legend (top-right, zero clutter) */}
        <div
          className="pointer-events-none absolute right-3 top-2.5 z-10 hidden items-center gap-2.5 rounded-full border px-2.5 py-1 text-[9.5px] sm:flex"
          style={{
            backgroundColor:
              'color-mix(in oklab, var(--glass-popover-bg) 72%, transparent)',
            borderColor: 'var(--glass-border)',
            color: 'var(--text-secondary)',
          }}
        >
          <span className="flex items-center gap-1">
            <span
              className="h-2 w-2 rounded-[3px]"
              style={{ backgroundColor: 'var(--csm-legend-coral)' }}
            />
            <span>内场 VIP</span>
          </span>
          <span className="flex items-center gap-1">
            <span
              className="h-2 w-2 rounded-[3px]"
              style={{ backgroundColor: 'var(--csm-legend-indigo)' }}
            />
            <span>黄金看台</span>
          </span>
          <span className="flex items-center gap-1">
            <span
              className="h-2 w-2 rounded-[3px]"
              style={{ backgroundColor: 'var(--csm-legend-mist)' }}
            />
            <span>全景层</span>
          </span>
        </div>

        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          role="application"
          tabIndex={0}
          aria-label={`${VENUE_ARIA_TITLES[venue]}，当前位于 ${telemetry.sectionName}，距舞台 ${telemetry.stageDistanceMeters.toFixed(1)} 米，${formatConciseAzimuth(telemetry.binauralAzimuthDeg)}，点击分区或拖拽自由选座`}
          aria-valuetext={`${telemetry.sectionName}，距舞台 ${telemetry.stageDistanceMeters.toFixed(1)} 米，${formatConciseAzimuth(telemetry.binauralAzimuthDeg)}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUpOrCancel}
          onPointerCancel={handlePointerUpOrCancel}
          onPointerLeave={() => setHoveredBlockId(null)}
          onKeyDown={handleKeyDown}
          className={`block aspect-[700/476] w-full touch-none select-none outline-none ${
            isDragging ? 'cursor-grabbing' : 'cursor-pointer'
          }`}
        >
          <defs>
            {/* Unified Sculpted Stage Surface Gradient */}
            <linearGradient id={`${uid}-stage-surface`} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="var(--csm-stage-top)" />
              <stop offset="100%" stopColor="var(--csm-stage-bot)" />
            </linearGradient>

            {/* Luminous Stage Front LED Ribbon */}
            <linearGradient id={`${uid}-stage-ribbon`} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="var(--csm-stage-led-b)" stopOpacity="0.86" />
              <stop offset="50%" stopColor="var(--csm-stage-led-a)" stopOpacity="1" />
              <stop offset="100%" stopColor="var(--csm-stage-led-b)" stopOpacity="0.86" />
            </linearGradient>

            {/* Iconic Periwinkle-Indigo VIP Fascia Arc Gradient */}
            <linearGradient id={`${uid}-vip-ribbon`} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="var(--csm-ribbon-a)" stopOpacity="0.85" />
              <stop offset="32%" stopColor="var(--csm-ribbon-b)" stopOpacity="1" />
              <stop offset="50%" stopColor="var(--csm-ribbon-c)" stopOpacity="1" />
              <stop offset="68%" stopColor="var(--csm-ribbon-b)" stopOpacity="1" />
              <stop offset="100%" stopColor="var(--csm-ribbon-a)" stopOpacity="0.85" />
            </linearGradient>

            {/* Slender Runway Center Filament */}
            <linearGradient id={`${uid}-runway-filament`} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="var(--csm-stage-led-b)" stopOpacity="0.32" />
              <stop offset="100%" stopColor="var(--csm-stage-led-a)" stopOpacity="0.95" />
            </linearGradient>

            {/* Central Diamond Subtle Luminance */}
            <radialGradient id={`${uid}-diamond-fill`} cx="50%" cy="48%" r="68%">
              <stop
                offset="0%"
                stopColor="var(--csm-stage-led-a)"
                stopOpacity={isLive ? 0.34 : 0.12}
              />
              <stop
                offset="65%"
                stopColor="var(--csm-ribbon-b)"
                stopOpacity={isLive ? 0.16 : 0.06}
              />
              <stop offset="100%" stopColor="var(--csm-stage-bot)" stopOpacity="0.2" />
            </radialGradient>

            {/* Delicate Facing Direction Light Fan */}
            <radialGradient
              id={`${uid}-facing-fan`}
              gradientUnits="userSpaceOnUse"
              cx={lx}
              cy={ly}
              r={fanRadius}
            >
              <stop
                offset="0%"
                stopColor="var(--csm-pin-ring)"
                stopOpacity={isLive ? 0.34 : 0.14}
              />
              <stop
                offset="68%"
                stopColor="var(--csm-pin-ring)"
                stopOpacity={isLive ? 0.12 : 0.05}
              />
              <stop offset="100%" stopColor="var(--csm-pin-ring)" stopOpacity="0" />
            </radialGradient>

            {/* Listener Beacon Ambient Halo */}
            <radialGradient id={`${uid}-beacon-halo`} cx="50%" cy="50%" r="50%">
              <stop
                offset="0%"
                stopColor="var(--csm-pin-ring)"
                stopOpacity={isLive ? 0.38 : 0.15}
              />
              <stop offset="100%" stopColor="var(--csm-pin-ring)" stopOpacity="0" />
            </radialGradient>

            {/* Restrained Soft Luminous Glow */}
            <filter id={`${uid}-soft-glow`} x="-25%" y="-25%" width="150%" height="150%">
              <feGaussianBlur stdDeviation="2.2" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* 1. Unified Venue Architecture, Pitch Bowl, Stage Monolith & VIP Fascia Arc */}
          {venue === 'stadium' && <SoFiStageLayer uid={uid} isLive={isLive} />}
          {venue === 'arena' && <ArenaStageLayer uid={uid} isLive={isLive} />}
          {venue === 'livehouse' && <LivehouseStageLayer uid={uid} isLive={isLive} />}

          {/* 2. Three-Tier Color-Coded Architectural Seating Blocks (100% Numbered) */}
          <g>
            {renderedBlocks.map(
              ({ block, d, accentEdges, labelX, labelY, boxW, boxH }) => {
                const isSelected = block.id === telemetry.sectionId;
                const isHovered = block.id === hoveredBlockId;
                const visual = getBlockVisualStyle(
                  block.visualGroup,
                  isSelected,
                  isHovered,
                  isLive
                );

                const fontSize =
                  venue === 'livehouse'
                    ? 10.5
                    : block.visualGroup === 'floor-vip'
                      ? 10.2
                      : block.code.length >= 4
                        ? 9.5
                        : 9.9;

                // Exact pin-circle vs text-box collision check so centered labels stay
                // dead-center whenever the pin is already clear above/below, and dodge
                // cleanly only on genuine visual overlap.
                let glyphUnits = 0;
                for (const ch of block.code) {
                  glyphUnits += ch.charCodeAt(0) > 255 ? 1.0 : 0.62;
                }
                const estHalfW = glyphUnits * fontSize * 0.5;
                const overlapX = Math.abs(lx - labelX) < estHalfW + 10.5;
                const overlapY = Math.abs(ly - labelY) < 14.5;
                let dodgeX = 0;
                let dodgeY = 0;
                if (overlapX && overlapY) {
                  const neededShiftX = estHalfW + 13;
                  const canDodgeHoriz =
                    boxW >= boxH * 1.12 && neededShiftX <= boxW * 0.34;
                  if (canDodgeHoriz) {
                    dodgeX = lx >= labelX ? -neededShiftX : neededShiftX;
                  } else {
                    const maxShiftY = Math.min(18, Math.max(13, boxH * 0.26));
                    dodgeY = ly >= labelY ? -maxShiftY : maxShiftY;
                  }
                }

                return (
                  <g
                    key={block.id}
                    onPointerEnter={() => setHoveredBlockId(block.id)}
                    onPointerLeave={() =>
                      setHoveredBlockId((prev) =>
                        prev === block.id ? null : prev
                      )
                    }
                    style={{ cursor: isDragging ? 'grabbing' : 'pointer' }}
                  >
                    <path
                      d={d}
                      style={{
                        fill: visual.fill,
                        stroke: visual.stroke,
                        transition: 'fill 160ms ease, stroke 160ms ease',
                      }}
                      strokeWidth={visual.strokeWidth}
                      strokeLinejoin="round"
                      filter={
                        isSelected && isLive
                          ? `url(#${uid}-soft-glow)`
                          : undefined
                      }
                    />

                    {/* Crisp Pure-White Row 1 Front-Row Highlight Edge on Floor VIP Blocks */}
                    {accentEdges.map(([x0, y0, x1, y1], eIdx) => (
                      <line
                        key={eIdx}
                        x1={x0}
                        y1={y0}
                        x2={x1}
                        y2={y1}
                        style={{
                          stroke: 'var(--csm-row1-stroke)',
                        }}
                        strokeWidth={isSelected ? 2.3 : 2.0}
                        strokeLinecap="round"
                        strokeOpacity={isSelected ? 0.99 : isLive ? 0.94 : 0.48}
                        className="pointer-events-none"
                      />
                    ))}

                    {/* Clean Centered Uniform Section Code (100% present on every sector) */}
                    <text
                      x={labelX + dodgeX}
                      y={labelY + dodgeY + fontSize * 0.35}
                      textAnchor="middle"
                      fontSize={fontSize}
                      fontWeight={visual.fontWeight}
                      fontFamily={
                        venue === 'livehouse' ? 'var(--font-sans)' : 'var(--font-mono)'
                      }
                      letterSpacing={venue === 'livehouse' ? '0.02em' : '0.03em'}
                      style={{
                        fill: visual.labelColor,
                        textShadow: visual.textShadow,
                        transition: 'fill 160ms ease',
                      }}
                      className="pointer-events-none select-none"
                    >
                      {block.code}
                    </text>
                  </g>
                );
              }
            )}
          </g>

          {/* 3. Crystal Dual-Layer Listener Beacon + Gentle Ripple (Zero Text-Piercing Lines!) */}
          <g className="pointer-events-none">
            {/* Soft Translucent Seat-Facing Direction Cone */}
            <path d={fanPath} fill={`url(#${uid}-facing-fan)`} />

            {/* Soft Ambient Glow Halo */}
            <circle
              cx={lx}
              cy={ly}
              r={isDragging ? 19 : 14}
              fill={`url(#${uid}-beacon-halo)`}
            />

            {/* Calm Breathing Ripple Ring */}
            {isLive && !reducedMotion && (
              <circle
                cx={lx}
                cy={ly}
                r={7}
                fill="none"
                style={{ stroke: 'var(--csm-pin-ring)' }}
                strokeWidth="1.25"
              >
                <animate
                  attributeName="r"
                  from="6.5"
                  to="17.5"
                  dur="2.4s"
                  repeatCount="indefinite"
                />
                <animate
                  attributeName="stroke-opacity"
                  from="0.62"
                  to="0"
                  dur="2.4s"
                  repeatCount="indefinite"
                />
              </circle>
            )}

            {/* Dual-Layer Crystal Listener Pin */}
            <circle
              cx={lx}
              cy={ly}
              r={isDragging ? 7.6 : 6.4}
              style={{
                fill: 'var(--csm-pin-bg)',
                stroke: isLive ? 'var(--csm-pin-ring)' : 'var(--text-secondary)',
              }}
              strokeWidth={isDragging ? 2.4 : 2.0}
            />
            <circle
              cx={lx}
              cy={ly}
              r={isDragging ? 3.4 : 2.8}
              style={{
                fill: isLive ? 'var(--csm-pin-ring)' : 'var(--text-secondary)',
              }}
            />
          </g>
        </svg>
      </div>

      {/* Single Minimalist Info & 4-Pill Quick-Jump Footer Bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2"
        style={{
          borderColor: 'var(--glass-border)',
          backgroundColor: 'color-mix(in oklab, var(--glass-bg) 56%, transparent)',
        }}
      >
        {/* Left: Concise Active Section & Distance */}
        <div className="flex min-w-0 items-center gap-2 text-[11px]">
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full transition-colors"
            style={{
              backgroundColor: bypassed
                ? 'var(--tone-warn-fg)'
                : isLive
                  ? 'var(--accent)'
                  : 'var(--text-muted)',
              boxShadow: isLive ? '0 0 6px var(--accent-glow)' : 'none',
            }}
          />
          <span className="truncate font-semibold text-[var(--text-primary)]">
            {telemetry.sectionName}
          </span>
          <span className="text-[var(--text-muted)]">·</span>
          <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--text-secondary)]">
            {telemetry.stageDistanceMeters.toFixed(1)}m
          </span>
          <span className="hidden shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-tertiary)] sm:inline">
            {formatConciseAzimuth(telemetry.binauralAzimuthDeg)}
          </span>
        </div>

        {/* Right: 4 Iconic Golden-Seat Quick-Jump Micro-Pills */}
        <div
          className="flex flex-wrap items-center gap-1"
          role="group"
          aria-label="快捷黄金席位"
        >
          {quickPresets.map((sec) => {
            const isCurrent = sec.id === telemetry.sectionId;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => onSelectSeat(sec.anchor.seatX, sec.anchor.seatY)}
                title={`${sec.name} — ${sec.acousticHint}`}
                aria-pressed={isCurrent}
                className={`btn-press rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium transition-[background-color,border-color,color] duration-150 ${
                  isCurrent && isLive
                    ? 'border-[var(--accent-border,var(--accent-glow))] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : isCurrent
                      ? 'border-[var(--glass-border-strong)] bg-[var(--glass-bg-hover)] text-[var(--text-primary)]'
                      : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                {sec.shortName}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default ConcertVenueSeatMap;
