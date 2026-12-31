import type { ConcertVenueId } from './concertModeEngine.ts';
import {
  ARENA_STAGE_GEOMETRY,
  SOFI_ERAS_STAGE_GEOMETRY,
  clampSeatToVenue,
  getDefaultSeatForVenue,
  getVenueSeatBlocks,
  getVenueSeatFacingVector,
  getVenueSections,
  resolveConcertSeatTelemetry,
  seatCoordFromLegacyDistance,
  type ConcertSeatTelemetry,
  type SeatPoint2D,
} from './concertSeatGeometry.ts';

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
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > eps) {
    throw new Error(
      `[FAIL] ${label}: expected ${expected.toFixed(4)} +/- ${eps}, got ${actual}`
    );
  }
}

function pointInPoly(
  px: number,
  py: number,
  poly: ReadonlyArray<SeatPoint2D>
): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function assertTelemetryInvariants(
  t: ConcertSeatTelemetry,
  context: string
): void {
  assert(
    Number.isFinite(t.seatX) && t.seatX >= -1 && t.seatX <= 1,
    `${context}: seatX in [-1, 1] (got ${t.seatX})`
  );
  assert(
    Number.isFinite(t.seatY) && t.seatY >= -1 && t.seatY <= 1,
    `${context}: seatY in [-1, 1] (got ${t.seatY})`
  );
  assert(
    Number.isFinite(t.seatDistance) && t.seatDistance >= 0 && t.seatDistance <= 1,
    `${context}: seatDistance in [0, 1] (got ${t.seatDistance})`
  );
  assert(
    Number.isFinite(t.stageDistanceMeters) && t.stageDistanceMeters > 0,
    `${context}: stageDistanceMeters > 0 (got ${t.stageDistanceMeters})`
  );
  assert(
    Number.isFinite(t.compassAngleDeg) &&
      t.compassAngleDeg >= -180 &&
      t.compassAngleDeg <= 180,
    `${context}: compassAngleDeg in [-180, 180] (got ${t.compassAngleDeg})`
  );
  assert(
    Number.isFinite(t.binauralAzimuthDeg) &&
      t.binauralAzimuthDeg >= -65 &&
      t.binauralAzimuthDeg <= 65,
    `${context}: binauralAzimuthDeg in [-65, 65] (got ${t.binauralAzimuthDeg})`
  );
  assert(
    Number.isFinite(t.paOffAxisNorm) &&
      t.paOffAxisNorm >= 0 &&
      t.paOffAxisNorm <= 1,
    `${context}: paOffAxisNorm in [0, 1] (got ${t.paOffAxisNorm})`
  );
  assert(
    Number.isFinite(t.elevationNorm) &&
      t.elevationNorm >= 0 &&
      t.elevationNorm <= 1,
    `${context}: elevationNorm in [0, 1] (got ${t.elevationNorm})`
  );
  assert(
    Number.isFinite(t.wallAsymmetry) &&
      t.wallAsymmetry >= -1 &&
      t.wallAsymmetry <= 1,
    `${context}: wallAsymmetry in [-1, 1] (got ${t.wallAsymmetry})`
  );
  assert(
    Number.isFinite(t.leftBoundaryMeters) && t.leftBoundaryMeters > 0,
    `${context}: leftBoundaryMeters > 0 (got ${t.leftBoundaryMeters})`
  );
  assert(
    Number.isFinite(t.rightBoundaryMeters) && t.rightBoundaryMeters > 0,
    `${context}: rightBoundaryMeters > 0 (got ${t.rightBoundaryMeters})`
  );
  assert(
    Number.isFinite(t.rearBoundaryMeters) && t.rearBoundaryMeters > 0,
    `${context}: rearBoundaryMeters > 0 (got ${t.rearBoundaryMeters})`
  );
  assert(
    Number.isFinite(t.canopyHeightMeters) && t.canopyHeightMeters > 0,
    `${context}: canopyHeightMeters > 0 (got ${t.canopyHeightMeters})`
  );
  assert(
    t.sectionId.length > 0 && t.sectionName.length > 0,
    `${context}: non-empty section`
  );
  assert(t.compassLabel.length > 0, `${context}: non-empty compassLabel`);
}

export async function runConcertSeatGeometryTests(): Promise<{
  passed: number;
}> {
  let passed = 0;
  const test = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running concertSeatGeometry unit tests...');

  await test('1. golden defaults, architectural registries (27 / 27 / 8), full sector codes, 4 quick presets & anchor self-consistency', () => {
    const lhDef = getDefaultSeatForVenue('livehouse');
    assertNear(lhDef.seatX, 0, 1e-6, 'livehouse default X');
    assertNear(lhDef.seatY, -0.18, 1e-6, 'livehouse default Y');

    const arDef = getDefaultSeatForVenue('arena');
    assertNear(arDef.seatX, 0, 1e-6, 'arena default X');
    assertNear(arDef.seatY, -0.05, 1e-6, 'arena default Y');

    const stDef = getDefaultSeatForVenue('stadium');
    assertNear(stDef.seatX, 0, 1e-6, 'stadium default X');
    assertNear(stDef.seatY, 0.445, 1e-6, 'stadium default Y (South 121 golden center)');

    const lhBlocks = getVenueSeatBlocks('livehouse');
    const arBlocks = getVenueSeatBlocks('arena');
    const stBlocks = getVenueSeatBlocks('stadium');

    assert(lhBlocks.length === 8, `livehouse has 8 boutique zones incl. 3-part 2F U-balcony (got ${lhBlocks.length})`);
    assert(arBlocks.length === 27, `arena has 27 zones: F1..F7 + 101..109 + 301..311 (got ${arBlocks.length})`);
    assert(stBlocks.length === 27, `SoFi stadium has 27 zones: 6 floor + 21 bowl (7x3 rings) (got ${stBlocks.length})`);
    assert(getVenueSections('stadium').length === stBlocks.length, 'getVenueSections mirrors polygon block registry');

    // Every single rendered block across all 3 venues MUST carry a non-empty unique sector code (zero blank wedges!)
    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      const blocks = getVenueSeatBlocks(venue);
      const seenCodes = new Set<string>();
      for (const blk of blocks) {
        const trimmed = blk.code.trim();
        assert(trimmed.length > 0, `${venue}/${blk.id}: non-empty sector code required`);
        assert(!seenCodes.has(trimmed), `${venue}: duplicate sector code '${trimmed}'`);
        seenCodes.add(trimmed);
      }
    }

    // SoFi C1 & C2 sit side-by-side left & right of midline (zero stacked horizontal sausages!)
    const sofiC1 = stBlocks.find((b) => b.code === 'C1');
    const sofiC2 = stBlocks.find((b) => b.code === 'C2');
    assert(Boolean(sofiC1 && sofiC2), 'SoFi C1 & C2 floor blocks exist');
    assert(
      sofiC1!.anchor.seatX < -0.05 && sofiC2!.anchor.seatX > 0.05,
      `SoFi C1 (${sofiC1!.anchor.seatX}) and C2 (${sofiC2!.anchor.seatX}) sit side-by-side across midline`
    );
    assertNear(sofiC1!.anchor.seatX, -sofiC2!.anchor.seatX, 1e-4, 'SoFi C1/C2 mirror X');
    assertNear(sofiC1!.anchor.seatY, sofiC2!.anchor.seatY, 1e-4, 'SoFi C1/C2 aligned Y');

    // SoFi exact 7-sector ring codes across 100 / 200 / 500 levels
    const stCodes = new Set(stBlocks.map((b) => b.code));
    for (const expectedCode of [
      'A1', 'A2', 'B1', 'B2', 'C1', 'C2',
      '108', 'C110', '116', '121', '126', 'C131', '134',
      '208', '214', '219', '228', '234', '240', '246',
      '508', '514', '519', '528', '534', '540', '546',
    ]) {
      assert(stCodes.has(expectedCode), `SoFi contains required sector '${expectedCode}'`);
    }

    // Exactly 4 golden quick-jump presets per venue
    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      const presets = getVenueSeatBlocks(venue).filter((b) => b.isQuickPreset);
      assert(presets.length === 4, `${venue} exposes exactly 4 quick presets (got ${presets.length})`);
    }

    // Subtle front-row accent edges exist on all inner floor blocks across all 3 venues
    assert(
      stBlocks.filter((b) => b.visualGroup === 'floor-vip' && (b.row1Edges?.length ?? 0) > 0).length === 6,
      'SoFi all 6 FLOOR blocks (A1/A2/B1/B2/C1/C2) carry stage-facing accent edges'
    );
    assert(
      arBlocks.filter((b) => b.visualGroup === 'floor-vip' && (b.row1Edges?.length ?? 0) > 0).length === 7,
      'Arena all 7 FLOOR blocks (F1..F7) carry stage-facing accent edges'
    );
    assert(
      lhBlocks.filter((b) => (b.row1Edges?.length ?? 0) > 0).length >= 2,
      'Livehouse front blocks carry stage-facing accent edges'
    );

    // Every single block anchor stays valid after clamping, resolves to itself, and matches its tier
    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      const blocks = getVenueSeatBlocks(venue);
      for (const blk of blocks) {
        assert(blk.venue === venue, `${blk.id}: venue matches`);
        assert(blk.points.length >= 4, `${blk.id}: valid polygon`);
        const clamped = clampSeatToVenue(venue, blk.anchor);
        assertNear(clamped.seatX, blk.anchor.seatX, 1e-4, `${blk.id}: anchor X stays valid`);
        assertNear(clamped.seatY, blk.anchor.seatY, 1e-4, `${blk.id}: anchor Y stays valid`);
        const t = resolveConcertSeatTelemetry(venue, blk.anchor);
        assertTelemetryInvariants(t, `${venue}/${blk.id}`);
        assert(
          t.sectionId === blk.id,
          `${venue}/${blk.id}: anchor resolves to own sectionId (got ${t.sectionId})`
        );
        assert(
          t.tier === blk.tier,
          `${venue}/${blk.id}: anchor resolves to own tier ${blk.tier} (got ${t.tier})`
        );
      }
    }
  });

  await test('2. zero polygon overlap & crisp breathing aisle separation across all 62 venue blocks & stage footprints', () => {
    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      const blocks = getVenueSeatBlocks(venue);
      for (let i = 0; i < blocks.length; i++) {
        for (let j = i + 1; j < blocks.length; j++) {
          for (const [vx, vy] of blocks[i].points) {
            assert(
              !pointInPoly(vx, vy, blocks[j].points),
              `${venue}: ${blocks[i].code} vertex (${vx},${vy}) overlaps ${blocks[j].code}`
            );
          }
          for (const [vx, vy] of blocks[j].points) {
            assert(
              !pointInPoly(vx, vy, blocks[i].points),
              `${venue}: ${blocks[j].code} vertex (${vx},${vy}) overlaps ${blocks[i].code}`
            );
          }
        }
      }
    }

    const sofiStages = [
      SOFI_ERAS_STAGE_GEOMETRY.mainStageDeck,
      SOFI_ERAS_STAGE_GEOMETRY.upperRunway,
      SOFI_ERAS_STAGE_GEOMETRY.diamondStage,
      SOFI_ERAS_STAGE_GEOMETRY.lowerRunway,
      SOFI_ERAS_STAGE_GEOMETRY.frontTTip,
    ];
    for (const b of getVenueSeatBlocks('stadium')) {
      for (const sp of sofiStages) {
        for (const [vx, vy] of b.points) {
          assert(!pointInPoly(vx, vy, sp), `SoFi block ${b.code} must not invade stage polygon`);
        }
      }
    }

    const arenaStages = [
      ARENA_STAGE_GEOMETRY.mainStageBar,
      ARENA_STAGE_GEOMETRY.thrustStage,
    ];
    for (const b of getVenueSeatBlocks('arena')) {
      for (const sp of arenaStages) {
        for (const [vx, vy] of b.points) {
          assert(!pointInPoly(vx, vy, sp), `Arena block ${b.code} must not invade stage polygon`);
        }
      }
    }
  });

  await test('3. true 3D binauralAzimuthDeg contract: strict antisymmetry, midline 0°, strong ±38°..±62° side-stand imaging across all 3 venues', () => {
    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      for (const y of [0.22, 0.42, 0.65, 0.82]) {
        const c = resolveConcertSeatTelemetry(venue, { seatX: 0, seatY: y });
        assertNear(c.binauralAzimuthDeg, 0, 1e-6, `${venue} midline (0, ${y}) azimuth === 0°`);
      }

      for (const x of [0.18, 0.35, 0.52, 0.72, 0.86]) {
        for (const y of [-0.35, -0.1, 0.15, 0.45]) {
          const left = resolveConcertSeatTelemetry(venue, { seatX: -x, seatY: y });
          const right = resolveConcertSeatTelemetry(venue, { seatX: x, seatY: y });
          assert(
            left.binauralAzimuthDeg < 0 && right.binauralAzimuthDeg > 0,
            `${venue} (${x},${y}): left < 0 (${left.binauralAzimuthDeg}°) and right > 0 (${right.binauralAzimuthDeg}°)`
          );
          assertNear(
            left.binauralAzimuthDeg,
            -right.binauralAzimuthDeg,
            0.05,
            `${venue} (${x},${y}) strict antisymmetry`
          );
        }
      }
    }

    const c111 = resolveConcertSeatTelemetry('stadium', { seatX: -0.51, seatY: -0.13 });
    const c131 = resolveConcertSeatTelemetry('stadium', { seatX: 0.51, seatY: -0.13 });
    const w206 = resolveConcertSeatTelemetry('stadium', { seatX: -0.70, seatY: -0.05 });
    const e246 = resolveConcertSeatTelemetry('stadium', { seatX: 0.70, seatY: -0.05 });
    const w506 = resolveConcertSeatTelemetry('stadium', { seatX: -0.87, seatY: -0.05 });
    const e546 = resolveConcertSeatTelemetry('stadium', { seatX: 0.87, seatY: -0.05 });
    const s121 = resolveConcertSeatTelemetry('stadium', { seatX: 0, seatY: 0.445 });
    const b1Left = resolveConcertSeatTelemetry('stadium', { seatX: -0.265, seatY: -0.075 });
    const b2Right = resolveConcertSeatTelemetry('stadium', { seatX: 0.265, seatY: -0.075 });

    assertNear(s121.binauralAzimuthDeg, 0, 1e-6, 'SoFi South 121 dead center = 0°');
    assert(c111.binauralAzimuthDeg <= -40 && c111.binauralAzimuthDeg >= -62, `SoFi C111 West Club in [-62,-40] (got ${c111.binauralAzimuthDeg}°)`);
    assert(c131.binauralAzimuthDeg >= 40 && c131.binauralAzimuthDeg <= 62, `SoFi C131 East Club in [40,62] (got ${c131.binauralAzimuthDeg}°)`);
    assert(w206.binauralAzimuthDeg <= -40 && e246.binauralAzimuthDeg >= 40, `SoFi 2F West/East strong lateral azimuth (${w206.binauralAzimuthDeg}° / ${e246.binauralAzimuthDeg}°)`);
    assert(w506.binauralAzimuthDeg <= -40 && e546.binauralAzimuthDeg >= 40, `SoFi 500 West/East strong lateral azimuth (${w506.binauralAzimuthDeg}° / ${e546.binauralAzimuthDeg}°)`);
    assert(b1Left.binauralAzimuthDeg <= -20 && b2Right.binauralAzimuthDeg >= 20, `SoFi Diamond Floor wings B1/B2 lateral azimuth (${b1Left.binauralAzimuthDeg}° / ${b2Right.binauralAzimuthDeg}°)`);

    const arW1 = resolveConcertSeatTelemetry('arena', { seatX: -0.58, seatY: -0.15 });
    const arE1 = resolveConcertSeatTelemetry('arena', { seatX: 0.58, seatY: -0.15 });
    const arW2 = resolveConcertSeatTelemetry('arena', { seatX: -0.82, seatY: -0.15 });
    const arE2 = resolveConcertSeatTelemetry('arena', { seatX: 0.82, seatY: -0.15 });
    assert(arW1.binauralAzimuthDeg <= -38 && arE1.binauralAzimuthDeg >= 38, `Arena 1F W/E (${arW1.binauralAzimuthDeg}° / ${arE1.binauralAzimuthDeg}°)`);
    assert(arW2.binauralAzimuthDeg <= -38 && arE2.binauralAzimuthDeg >= 38, `Arena 2F W/E (${arW2.binauralAzimuthDeg}° / ${arE2.binauralAzimuthDeg}°)`);

    const lhL = resolveConcertSeatTelemetry('livehouse', { seatX: -0.71, seatY: -0.04 });
    const lhR = resolveConcertSeatTelemetry('livehouse', { seatX: 0.71, seatY: -0.04 });
    assert(lhL.binauralAzimuthDeg <= -38 && lhR.binauralAzimuthDeg >= 38, `Livehouse L/R (${lhL.binauralAzimuthDeg}° / ${lhR.binauralAzimuthDeg}°)`);

    let prevAz = resolveConcertSeatTelemetry('stadium', { seatX: -0.55, seatY: 0.40 }).binauralAzimuthDeg;
    for (let i = -10; i <= 10; i++) {
      const sx = i * 0.055;
      const curAz = resolveConcertSeatTelemetry('stadium', { seatX: sx, seatY: 0.40 }).binauralAzimuthDeg;
      assert(Math.abs(curAz - prevAz) < 8.5, `SoFi horizontal azimuth smooth at x=${sx.toFixed(2)} (${prevAz}° -> ${curAz}°)`);
      prevAz = curAz;
    }

    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      const fL = getVenueSeatFacingVector(venue, -0.6, -0.1);
      const fR = getVenueSeatFacingVector(venue, 0.6, -0.1);
      assertNear(Math.hypot(fL.x, fL.y), 1, 1e-5, `${venue} left seat facing unit len`);
      assertNear(fL.x, -fR.x, 1e-5, `${venue} seat facing X mirror`);
      assertNear(fL.y, fR.y, 1e-5, `${venue} seat facing Y mirror`);
    }
  });

  await test('4. Livehouse boundary clamping, wall reflection mirror & 2F balcony acoustics', () => {
    const probes = [
      { seatX: -1.5, seatY: -1.2 },
      { seatX: 1.4, seatY: 1.3 },
      { seatX: 0, seatY: -0.95 },
      { seatX: -0.99, seatY: 0.99 },
    ];
    for (const p of probes) {
      const c = clampSeatToVenue('livehouse', p);
      assert(c.seatX >= -0.88 && c.seatX <= 0.88, `livehouse X clamped: ${c.seatX}`);
      assert(c.seatY >= -0.56 && c.seatY <= 0.88, `livehouse Y clamped: ${c.seatY}`);
      const c2 = clampSeatToVenue('livehouse', c);
      assertNear(c2.seatX, c.seatX, 1e-6, 'livehouse clamp idempotent X');
      assertNear(c2.seatY, c.seatY, 1e-6, 'livehouse clamp idempotent Y');
    }

    const leftBar = resolveConcertSeatTelemetry('livehouse', { seatX: -0.71, seatY: -0.04 });
    const rightBooth = resolveConcertSeatTelemetry('livehouse', { seatX: 0.71, seatY: -0.04 });
    const center = resolveConcertSeatTelemetry('livehouse', { seatX: 0, seatY: -0.04 });
    const balcony = resolveConcertSeatTelemetry('livehouse', { seatX: -0.44, seatY: 0.74 });

    assert(leftBar.wallAsymmetry < -0.5, `left bar near left brick wall (got ${leftBar.wallAsymmetry})`);
    assertNear(leftBar.wallAsymmetry, -rightBooth.wallAsymmetry, 1e-4, 'L/R wallAsymmetry mirror');
    assert(leftBar.leftBoundaryMeters < leftBar.rightBoundaryMeters, 'left bar closer to left wall');
    assertNear(leftBar.leftBoundaryMeters, rightBooth.rightBoundaryMeters, 0.01, 'L/R wall mirror');
    assert(balcony.canopyHeightMeters < center.canopyHeightMeters - 2.0, '2F balcony closer to ceiling');
    assert(balcony.elevationNorm > 0.7 && center.elevationNorm < 0.1, '2F balcony elevated above floor');
  });

  await test('5. Arena horseshoe bowl clamping, backstage blind-zone & thrust T-stage exclusion', () => {
    const badProbes = [
      { seatX: 0, seatY: -0.9 },
      { seatX: 0, seatY: -0.74 },
      { seatX: -0.25, seatY: -0.78 },
      { seatX: 0.35, seatY: -0.7 },
      { seatX: 0, seatY: -0.5 },
      { seatX: 0.05, seatY: -0.35 },
      { seatX: -1.0, seatY: -1.0 },
      { seatX: 1.0, seatY: 1.0 },
      { seatX: 0.99, seatY: 0.2 },
    ];
    for (const p of badProbes) {
      const c = clampSeatToVenue('arena', p);
      const ell = Math.hypot(c.seatX / 0.94, c.seatY / 0.92);
      assert(ell <= 1.0002, `arena outer oval invariant (ell=${ell.toFixed(4)})`);
      assert(
        !(c.seatY < -0.64 && Math.abs(c.seatX) < 0.46),
        `arena backstage blind zone excluded for ${JSON.stringify(p)} -> ${JSON.stringify(c)}`
      );
      assert(
        !(c.seatY < -0.255 && Math.abs(c.seatX) < 0.074),
        `arena thrust T-stage excluded for ${JSON.stringify(p)} -> ${JSON.stringify(c)}`
      );
      const c2 = clampSeatToVenue('arena', c);
      assertNear(c2.seatX, c.seatX, 1e-4, 'arena clamp idempotent X');
      assertNear(c2.seatY, c.seatY, 1e-4, 'arena clamp idempotent Y');
    }

    const floor = resolveConcertSeatTelemetry('arena', { seatX: 0, seatY: -0.05 });
    const dome2f = resolveConcertSeatTelemetry('arena', { seatX: 0, seatY: 0.86 });
    assert(dome2f.canopyHeightMeters < floor.canopyHeightMeters - 16, '2F dome closer to ceiling than floor');
    assert(dome2f.paOffAxisNorm > floor.paOffAxisNorm + 0.3, '2F dome higher PA off-axis');
  });

  await test('6. SoFi Stadium Eras Tour stage/runway/Diamond/T-tip & North blind-zone clamping', () => {
    const forbiddenProbes = [
      { label: 'North LED blind center', seatX: 0, seatY: -0.78 },
      { label: 'North LED blind left', seatX: -0.25, seatY: -0.72 },
      { label: 'North LED blind right', seatX: 0.30, seatY: -0.68 },
      { label: 'Main Stage deck', seatX: -0.15, seatY: -0.52 },
      { label: 'Upper Runway', seatX: 0.02, seatY: -0.36 },
      { label: 'Diamond dead center', seatX: 0, seatY: -0.095 },
      { label: 'Diamond origin', seatX: 0, seatY: 0 },
      { label: 'Diamond west interior', seatX: -0.08, seatY: -0.095 },
      { label: 'Diamond east interior', seatX: 0.08, seatY: -0.095 },
      { label: 'Front T-Tip interior', seatX: 0.04, seatY: 0.11 },
      { label: 'Far outside SE', seatX: 1.4, seatY: 1.2 },
      { label: 'Far outside NW', seatX: -1.3, seatY: -1.1 },
    ];

    for (const p of forbiddenProbes) {
      const c = clampSeatToVenue('stadium', p);
      const ell = Math.hypot(c.seatX / 0.96, c.seatY / 0.86);
      assert(ell <= 1.0005, `${p.label}: outer ellipse invariant (ell=${ell.toFixed(4)})`);
      assert(
        !(c.seatY < -0.62 && Math.abs(c.seatX) < 0.44),
        `${p.label}: North blind zone excluded -> ${JSON.stringify(c)}`
      );
      assert(
        Math.abs(c.seatX) / 0.152 + Math.abs(c.seatY + 0.095) / 0.146 >= 0.998,
        `${p.label}: Diamond Stage body excluded -> ${JSON.stringify(c)}`
      );
      const c2 = clampSeatToVenue('stadium', c);
      assertNear(c2.seatX, c.seatX, 1e-4, `${p.label}: clamp idempotent X`);
      assertNear(c2.seatY, c.seatY, 1e-4, `${p.label}: clamp idempotent Y`);
    }
  });

  await test('7. physical distance monotonicity, venue scale hierarchy & SoFi N-S long axis > E-W short axis', () => {
    const expectedRanges: Record<ConcertVenueId, [number, number]> = {
      livehouse: [3.5, 19.0],
      arena: [9.0, 66.0],
      stadium: [14.0, 122.0],
    };

    const distSteps = [0, 0.15, 0.3, 0.5, 0.7, 0.85, 1.0];
    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      const [minM, maxM] = expectedRanges[venue];
      const series = distSteps.map((d) =>
        resolveConcertSeatTelemetry(venue, seatCoordFromLegacyDistance(venue, d))
      );
      assertNear(series[0].stageDistanceMeters, minM, 0.5, `${venue} min stageDistanceMeters`);
      assertNear(series[series.length - 1].stageDistanceMeters, maxM, 0.8, `${venue} max stageDistanceMeters`);
      assertNear(series[0].seatDistance, 0, 0.02, `${venue} d=0 seatDistance`);
      assertNear(series[series.length - 1].seatDistance, 1, 0.02, `${venue} d=1 seatDistance`);

      for (let i = 1; i < series.length; i++) {
        assert(
          series[i].stageDistanceMeters > series[i - 1].stageDistanceMeters,
          `${venue}: stageDistanceMeters strictly monotonic (${series[i - 1].stageDistanceMeters} -> ${series[i].stageDistanceMeters})`
        );
        assert(
          series[i].seatDistance > series[i - 1].seatDistance,
          `${venue}: seatDistance strictly monotonic (${series[i - 1].seatDistance} -> ${series[i].seatDistance})`
        );
      }
    }

    const lhMid = resolveConcertSeatTelemetry('livehouse', seatCoordFromLegacyDistance('livehouse', 0.5));
    const arMid = resolveConcertSeatTelemetry('arena', seatCoordFromLegacyDistance('arena', 0.5));
    const stMid = resolveConcertSeatTelemetry('stadium', seatCoordFromLegacyDistance('stadium', 0.5));
    assert(
      lhMid.stageDistanceMeters < arMid.stageDistanceMeters &&
        arMid.stageDistanceMeters < stMid.stageDistanceMeters,
      `venue scale hierarchy: ${lhMid.stageDistanceMeters}m < ${arMid.stageDistanceMeters}m < ${stMid.stageDistanceMeters}m`
    );

    const sofiSouthRim = resolveConcertSeatTelemetry('stadium', { seatX: 0, seatY: 0.855 });
    const sofiEastRim = resolveConcertSeatTelemetry('stadium', { seatX: 0.955, seatY: 0 });
    assert(
      sofiSouthRim.stageDistanceMeters > sofiEastRim.stageDistanceMeters + 14,
      `SoFi N-S long axis (${sofiSouthRim.stageDistanceMeters}m) exceeds E-W short axis (${sofiEastRim.stageDistanceMeters}m)`
    );
  });

  await test('8. legacy fallback resilience & dense 2D grid stress sweep across all 3 venues (363 points)', () => {
    for (const venue of ['livehouse', 'arena', 'stadium'] as ConcertVenueId[]) {
      const fromDefault = resolveConcertSeatTelemetry(venue, null);
      const def = getDefaultSeatForVenue(venue);
      assertNear(fromDefault.seatX, def.seatX, 1e-6, `${venue} null fallback X`);
      assertNear(fromDefault.seatY, def.seatY, 1e-6, `${venue} null fallback Y`);

      const fromLegacy = resolveConcertSeatTelemetry(venue, undefined, 0.8);
      const expectedLegacy = seatCoordFromLegacyDistance(venue, 0.8);
      assertNear(fromLegacy.seatX, expectedLegacy.seatX, 1e-6, `${venue} legacy fallback X`);
      assertNear(fromLegacy.seatY, expectedLegacy.seatY, 1e-6, `${venue} legacy fallback Y`);

      const fromNaN = resolveConcertSeatTelemetry(
        venue,
        { seatX: Number.NaN, seatY: Number.POSITIVE_INFINITY },
        0.2
      );
      assertTelemetryInvariants(fromNaN, `${venue} NaN/Inf fallback`);

      for (let ix = -5; ix <= 5; ix++) {
        for (let iy = -5; iy <= 5; iy++) {
          const t = resolveConcertSeatTelemetry(venue, {
            seatX: ix * 0.22,
            seatY: iy * 0.22,
          });
          assertTelemetryInvariants(t, `${venue} grid (${ix},${iy})`);
        }
      }
    }
  });

  console.log(`All ${passed} concertSeatGeometry tests passed!`);
  return { passed };
}

await runConcertSeatGeometryTests();
