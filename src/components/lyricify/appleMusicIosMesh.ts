/**
 * Port of WXRIW/Lyricify-Backgrounds AppleMusicIosMesh (Apache-2.0)
 * Structured-grid Catmull-Clark subdivision & portrait/landscape warp presets.
 */

export interface Vec2 {
  x: number;
  y: number;
}

export interface PinchMeshGeometry {
  /** Interleaved float buffer: [fromX, fromY, toX, toY, u, v] per vertex */
  vertices: Float32Array;
  indices: Uint16Array;
  vertexCount: number;
  indexCount: number;
}

interface MeshPreset {
  from: Vec2[];
  to: Vec2[];
}

export const PRESET_SLOT_COUNT = 5;
const MINIMUM_CONTROL_POINT_COUNT = 2;
const MAXIMUM_CONTROL_POINT_COUNT = 16;
const MAXIMUM_SUBDIVISION_LEVELS = 4;
const DEFAULT_PORTRAIT_CONTROL_POINT_COUNT = 6;
const DEFAULT_PORTRAIT_SUBDIVISION_LEVELS = 2;
const DEFAULT_LANDSCAPE_CONTROL_POINT_COUNT = 9;
const DEFAULT_LANDSCAPE_SUBDIVISION_LEVELS = 2;

function v2(x: number, y: number): Vec2 {
  return { x, y };
}

function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

function scale(a: Vec2, s: number): Vec2 {
  return { x: a.x * s, y: a.y * s };
}

function lerp(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function createIdentityGrid(count: number): Vec2[] {
  const points: Vec2[] = new Array(count * count);
  const denom = count - 1;
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      points[row * count + col] = v2(col / denom, row / denom);
    }
  }
  return points;
}

function toGrid(points: Vec2[], count: number): Vec2[][] {
  const grid: Vec2[][] = new Array(count);
  for (let row = 0; row < count; row++) {
    const line: Vec2[] = new Array(count);
    for (let col = 0; col < count; col++) {
      line[col] = points[row * count + col];
    }
    grid[row] = line;
  }
  return grid;
}

function resampleGrid(source: Vec2[][], targetCount: number): Vec2[][] {
  const srcRows = source.length;
  const srcCols = source[0].length;
  const result: Vec2[][] = new Array(targetCount);
  const denom = targetCount - 1;
  for (let row = 0; row < targetCount; row++) {
    const srcY = (row * (srcRows - 1)) / denom;
    const r0 = Math.min(Math.floor(srcY), srcRows - 1);
    const r1 = Math.min(r0 + 1, srcRows - 1);
    const rowMix = srcY - r0;
    const line: Vec2[] = new Array(targetCount);
    for (let col = 0; col < targetCount; col++) {
      const srcX = (col * (srcCols - 1)) / denom;
      const c0 = Math.min(Math.floor(srcX), srcCols - 1);
      const c1 = Math.min(c0 + 1, srcCols - 1);
      const colMix = srcX - c0;
      const first = lerp(source[r0][c0], source[r0][c1], colMix);
      const second = lerp(source[r1][c0], source[r1][c1], colMix);
      line[col] = lerp(first, second, rowMix);
    }
    result[row] = line;
  }
  return result;
}

/**
 * Structured-grid Catmull-Clark subdivision step.
 */
function subdivide(source: Vec2[][]): Vec2[][] {
  const rows = source.length;
  const cols = source[0].length;

  const facePoints: Vec2[][] = new Array(rows - 1);
  for (let row = 0; row < rows - 1; row++) {
    const line: Vec2[] = new Array(cols - 1);
    for (let col = 0; col < cols - 1; col++) {
      line[col] = scale(
        add(
          add(source[row][col], source[row][col + 1]),
          add(source[row + 1][col], source[row + 1][col + 1])
        ),
        0.25
      );
    }
    facePoints[row] = line;
  }

  const outRows = rows * 2 - 1;
  const outCols = cols * 2 - 1;
  const result: Vec2[][] = Array.from({ length: outRows }, () =>
    new Array<Vec2>(outCols)
  );

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const boundaryRow = row === 0 || row === rows - 1;
      const boundaryCol = col === 0 || col === cols - 1;
      const point = source[row][col];

      if (boundaryRow && boundaryCol) {
        result[row * 2][col * 2] = point;
      } else if (boundaryRow) {
        result[row * 2][col * 2] = scale(
          add(add(source[row][col - 1], scale(point, 6)), source[row][col + 1]),
          0.125
        );
      } else if (boundaryCol) {
        result[row * 2][col * 2] = scale(
          add(add(source[row - 1][col], scale(point, 6)), source[row + 1][col]),
          0.125
        );
      } else {
        const faceAvg = scale(
          add(
            add(facePoints[row - 1][col - 1], facePoints[row - 1][col]),
            add(facePoints[row][col - 1], facePoints[row][col])
          ),
          0.25
        );
        const edgeAvg = scale(
          add(
            add(
              scale(add(point, source[row - 1][col]), 0.5),
              scale(add(point, source[row + 1][col]), 0.5)
            ),
            add(
              scale(add(point, source[row][col - 1]), 0.5),
              scale(add(point, source[row][col + 1]), 0.5)
            )
          ),
          0.25
        );
        result[row * 2][col * 2] = scale(
          add(add(faceAvg, scale(edgeAvg, 2)), point),
          0.25
        );
      }
    }
  }

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols - 1; col++) {
      const first = source[row][col];
      const second = source[row][col + 1];
      result[row * 2][col * 2 + 1] =
        row === 0 || row === rows - 1
          ? scale(add(first, second), 0.5)
          : scale(
              add(
                add(first, second),
                add(facePoints[row - 1][col], facePoints[row][col])
              ),
              0.25
            );
    }
  }

  for (let row = 0; row < rows - 1; row++) {
    for (let col = 0; col < cols; col++) {
      const first = source[row][col];
      const second = source[row + 1][col];
      result[row * 2 + 1][col * 2] =
        col === 0 || col === cols - 1
          ? scale(add(first, second), 0.5)
          : scale(
              add(
                add(first, second),
                add(facePoints[row][col - 1], facePoints[row][col])
              ),
              0.25
            );
    }
  }

  for (let row = 0; row < rows - 1; row++) {
    for (let col = 0; col < cols - 1; col++) {
      result[row * 2 + 1][col * 2 + 1] = facePoints[row][col];
    }
  }

  return result;
}

const PRESET_0_FROM: Vec2[] = [
  v2(0, 0), v2(0.2, 0), v2(0.4, 0), v2(0.6, 0), v2(0.8, 0), v2(1, 0),
  v2(0, 0.2), v2(-0.0933, 0.4), v2(0.4, 0.2), v2(0.6, 0.2), v2(0.3653, 0.1335), v2(1, 0.2),
  v2(0, 0.4), v2(0.4232, 0.359), v2(0.3429, 0.5349), v2(0.6, 0.4), v2(0.832, 0.4148), v2(1, 0.4),
  v2(0, 0.6), v2(0.2, 0.6), v2(0.2293, 0.7775), v2(0.7829, 0.5595), v2(0.6514, 0.7302), v2(1, 0.6),
  v2(0, 0.8), v2(0.2, 0.8), v2(0.28, 0.9195), v2(0.4773, 0.8), v2(0.8, 0.8), v2(1, 0.8),
  v2(0, 1), v2(0.6514, 1.1073), v2(0.4, 1), v2(1, 1.0317), v2(1, 1.1302), v2(1, 1),
];

const PRESET_0_TO: Vec2[] = [
  v2(0, 0), v2(0.2, 0), v2(0.4, 0), v2(0.6, 0), v2(0.8, 0), v2(1, 0),
  v2(0, 0.2), v2(-0.0933, 0.4), v2(0.4, 0.2), v2(0.6, 0.2), v2(0.8587, 0.2234), v2(1, 0.2),
  v2(0, 0.4), v2(0.4526, 0.6053), v2(0.3429, 0.5349), v2(0.6, 0.4), v2(0.832, 0.4148), v2(1, 0.4),
  v2(0, 0.6), v2(0.2, 0.6), v2(0.2293, 0.7775), v2(0.7829, 0.5595), v2(0.6514, 0.7302), v2(1, 0.6),
  v2(0, 0.8), v2(0.2, 0.8), v2(0.28, 0.9195), v2(0.4773, 0.8), v2(0.8, 0.8), v2(1, 0.8),
  v2(0, 1), v2(0.6514, 1.1073), v2(0.4, 1), v2(1, 1.0317), v2(1, 1.1302), v2(1, 1),
];

const PRESET_1_FROM: Vec2[] = [
  v2(0, 0), v2(0.2, 0), v2(0.4, 0), v2(0.6, 0), v2(0.8, 0), v2(1, 0),
  v2(0, 0.2), v2(0.3265, 0.3839), v2(0.4, 0.2), v2(0.462, 0.3424), v2(0.683, 0.2797), v2(1, 0.2),
  v2(0, 0.4), v2(0.2, 0.4), v2(0.4, 0.4), v2(0.6, 0.4903), v2(0.6574, 0.4903), v2(1.1357, 0.4),
  v2(-0.1173, 0.4597), v2(0.3771, 0.4384), v2(0.6415, 0.5947), v2(0.8254, 0.6935), v2(0.9334, 0.5862), v2(1, 0.6),
  v2(-0.0437, 0.6533), v2(0.2, 0.6618), v2(0.683, 0.7362), v2(0.8139, 0.833), v2(0.9104, 0.8085), v2(1, 0.8),
  v2(0, 1), v2(0.2, 1), v2(0.4, 1), v2(0.6, 1), v2(0.8, 1), v2(1, 1),
];

const PRESET_1_TO: Vec2[] = [
  v2(0, 0), v2(0.2, 0), v2(0.4, 0), v2(0.6, 0), v2(0.8, 0), v2(1, 0),
  v2(0, 0.2), v2(0.2437, 0.4392), v2(0.4, 0.2), v2(0.462, 0.3424), v2(0.683, 0.2797), v2(1, 0.2),
  v2(0, 0.4), v2(0.1494, 0.4787), v2(0.4, 0.5063), v2(0.6966, 0.516), v2(0.8139, 0.4478), v2(1.1357, 0.4),
  v2(-0.1173, 0.4597), v2(0.2437, 0.6085), v2(0.6414, 0.5756), v2(0.8254, 0.6935), v2(0.9334, 0.5862), v2(1, 0.6),
  v2(-0.0437, 0.6533), v2(0.2, 0.6618), v2(0.683, 0.7362), v2(0.8139, 0.833), v2(0.9104, 0.8085), v2(1, 0.8),
  v2(0, 1), v2(0.2, 1), v2(0.4, 1), v2(0.6, 1), v2(0.8, 1), v2(1, 1),
];

const PRESET_2_FROM: Vec2[] = [
  v2(0, 0), v2(0.2, 0), v2(0.4, 0), v2(0.7465, -0.0935), v2(0.9702, -0.0872), v2(1.5935, -0.0308),
  v2(-0.1675, 0.2878), v2(0.7185, 0.3087), v2(0.5952, 0.0728), v2(0.7823, 0.0815), v2(0.9318, 0.301), v2(1.1369, 0.3756),
  v2(0, 0.4), v2(0.3295, 0.4607), v2(0.7823, 0.3087), v2(0.7465, 0.365), v2(0.9514, 0.4305), v2(1.1514, 0.4424),
  v2(0, 0.6), v2(0.2, 0.6), v2(0.3295, 0.4424), v2(0.5703, 0.5), v2(0.7887, 0.4847), v2(1, 0.6),
  v2(0, 0.8), v2(0.2414, 0.7926), v2(0.0418, 0.7303), v2(0.5952, 0.4688), v2(0.9433, 0.6929), v2(1, 0.8),
  v2(0, 1), v2(0.2, 1), v2(0.4, 1), v2(0.6, 1), v2(0.8, 1), v2(1, 1),
];

const PRESET_2_TO: Vec2[] = [
  v2(0, 0), v2(0.2, 0), v2(0.4, 0), v2(0.7465, -0.0935), v2(0.9702, -0.0872), v2(1.5935, -0.0308),
  v2(-0.1675, 0.2878), v2(0.5414, 0.2825), v2(0.5952, 0.0728), v2(0.7823, 0.0815), v2(0.9318, 0.301), v2(1.1369, 0.3756),
  v2(0, 0.4), v2(0.2881, 0.4479), v2(0.7823, 0.3087), v2(0.8363, 0.3661), v2(0.9514, 0.4305), v2(1.1514, 0.4424),
  v2(0, 0.6), v2(0.177, 0.6), v2(0.4, 0.4775), v2(0.5703, 0.5), v2(0.7887, 0.4847), v2(1, 0.6),
  v2(0, 0.8), v2(0.2414, 0.7926), v2(0.1499, 0.7324), v2(0.5952, 0.5623), v2(0.9433, 0.6929), v2(1, 0.8),
  v2(0, 1), v2(0.2, 1), v2(0.4, 1), v2(0.6, 1), v2(0.8, 1), v2(1, 1),
];

const PRESET_3_FROM: Vec2[] = [
  v2(-0.2351, -0.0967), v2(0.2135, -0.1414), v2(0.9221, -0.0908), v2(0.9221, -0.0685), v2(1.3027, 0.0253), v2(1.2351, 0.1786),
  v2(-0.3768, 0.1851), v2(0.2, 0.2), v2(0.6615, 0.3146), v2(0.9543, 0), v2(0.6969, 0.1911), v2(1, 0.2),
  v2(0, 0.4), v2(0.2, 0.4), v2(0.0776, 0.2318), v2(0.6, 0.4), v2(0.6615, 0.3851), v2(1, 0.4),
  v2(0, 0.6), v2(0.1291, 0.6), v2(0.4, 0.6), v2(0.4, 0.4304), v2(0.4264, 0.5792), v2(1.2029, 0.8188),
  v2(-0.1192, 1), v2(0.6, 0.8), v2(0.4264, 0.8104), v2(0.6, 0.8), v2(0.8, 0.8), v2(1, 0.8),
  v2(0, 1), v2(0.0776, 1.0283), v2(0.4, 1), v2(0.6, 1), v2(0.8, 1), v2(1.1868, 1.0283),
];

const PRESET_3_TO: Vec2[] = [
  v2(-0.2351, -0.0967), v2(0.2135, -0.1414), v2(0.9221, -0.0908), v2(0.9221, -0.0685), v2(1.3027, 0.0253), v2(1.2351, 0.1786),
  v2(-0.3768, 0.1851), v2(0.1839, 0.2), v2(0.7034, 0.2952), v2(0.9543, 0), v2(0.7775, 0.3339), v2(1, 0.2),
  v2(0, 0.4), v2(0.0357, 0.5369), v2(0.0776, 0.2318), v2(0.6, 0.4), v2(0.6615, 0.3851), v2(1, 0.4),
  v2(0, 0.6), v2(0.2, 0.6878), v2(0.4, 0.6), v2(0.5, 0.5896), v2(0.6454, 0.6878), v2(1.2029, 0.8188),
  v2(-0.1192, 1), v2(0.6193, 0.9027), v2(0.4264, 0.8104), v2(0.6, 0.8), v2(0.8, 0.8), v2(1, 0.8),
  v2(0, 1), v2(0.0776, 1.0283), v2(0.4, 1), v2(0.6, 1), v2(0.8, 1), v2(1.1868, 1.0283),
];

const PORTRAIT_PRESETS: MeshPreset[] = [
  { from: PRESET_0_FROM, to: PRESET_0_TO },
  { from: PRESET_1_FROM, to: PRESET_1_TO },
  { from: PRESET_2_FROM, to: PRESET_2_TO },
  { from: PRESET_3_FROM, to: PRESET_3_TO },
];

const LANDSCAPE_IDENTITY: Vec2[] = createIdentityGrid(
  DEFAULT_LANDSCAPE_CONTROL_POINT_COUNT
);

const LANDSCAPE_PRESET_0_TO: Vec2[] = [
  v2(-0.2292, -0.0529), v2(-0.0402, -0.127), v2(0.1116, -0.3122), v2(0.0923, -0.336), v2(1.1205, -0.164), v2(1.0089, -0.0635), v2(1.1205, -0.0529), v2(1.1116, -0.0899), v2(1.1979, -0.0741),
  v2(-0.2202, 0.2685), v2(0.0238, 0.1435), v2(0.0997, 0.0933), v2(0.0774, 0.1091), v2(0.75, 0.0933), v2(0.7738, 0.1091), v2(0.7991, 0.1435), v2(1.2798, 0.088), v2(1.1801, 0.1435),
  v2(-0.1667, 0.3611), v2(0.0432, 0.25), v2(0.1116, 0.25), v2(0.0923, 0.2791), v2(0.5387, 0.2791), v2(0.5908, 0.3161), v2(0.625, 0.3161), v2(0.9896, 0.2791), v2(1.0893, 0.2341),
  v2(-0.1176, 0.4544), v2(0.0625, 0.3909), v2(0.1503, 0.4418), v2(0.1637, 0.4306), v2(0.4836, 0.3909), v2(0.6161, 0.4544), v2(0.6458, 0.4544), v2(0.7411, 0.3909), v2(1.064, 0.338),
  v2(-0.0625, 0.5344), v2(0.0997, 0.5159), v2(0.2664, 0.5721), v2(0.2589, 0.5721), v2(0.4836, 0.5344), v2(0.7113, 0.5344), v2(0.7411, 0.5344), v2(0.7991, 0.5159), v2(1.0461, 0.5),
  v2(-0.0402, 0.6574), v2(0.375, 0.713), v2(0.3929, 0.6574), v2(0.375, 0.625), v2(0.5, 0.6038), v2(0.7991, 0.5721), v2(0.808, 0.625), v2(0.875, 0.625), v2(1.0461, 0.6435),
  v2(-0.0298, 0.7685), v2(0.3586, 0.9041), v2(0.4063, 0.8003), v2(0.4568, 0.75), v2(0.625, 0.6574), v2(0.8616, 0.67), v2(0.8408, 0.713), v2(0.8943, 0.7288), v2(1.1265, 0.8214),
  v2(-0.0402, 0.9041), v2(0.2589, 1.0152), v2(0.4747, 0.9676), v2(0.4568, 0.8882), v2(0.7411, 0.8538), v2(0.8616, 0.8538), v2(0.8408, 0.875), v2(0.9211, 0.9438), v2(1.1116, 0.9676),
  v2(-0.0625, 1.0979), v2(0.0238, 1.2196), v2(0.3304, 1.0688), v2(0.375, 1), v2(0.7887, 1.0556), v2(0.8408, 1.0556), v2(0.875, 1.0688), v2(0.9435, 1.0688), v2(1.0893, 1.2196),
];

const LANDSCAPE_PRESET_1_TO: Vec2[] = [
  v2(-0.1726, -0.1984), v2(0.0551, -0.2593), v2(0.2158, -0.2593), v2(0.3839, -0.1984), v2(0.5119, -0.1984), v2(0.6473, -0.1243), v2(0.744, -0.2698), v2(1.0179, -0.4259), v2(1.2515, -0.2698),
  v2(0, 0.0562), v2(0.125, 0.1971), v2(0.2381, 0.2679), v2(0.375, 0.2917), v2(0.5, 0.2202), v2(0.625, 0.125), v2(0.8467, -0.1111), v2(1, -0.1528), v2(1.1042, 0.0146),
  v2(-0.0193, 0.0357), v2(0.125, 0.1766), v2(0.25, 0.25), v2(0.375, 0.3082), v2(0.5, 0.25), v2(0.625, 0.1766), v2(0.7887, 0.0146), v2(0.9598, -0.0648), v2(1.0551, -0.0172),
  v2(0, 0.3353), v2(0.125, 0.3896), v2(0.2167, 0.3444), v2(0.375, 0.3231), v2(0.5119, 0.3772), v2(0.625, 0.3353), v2(0.7768, 0.1025), v2(0.9464, 0.0562), v2(1.0685, 0.1647),
  v2(-0.0521, 0.5192), v2(0.125, 0.4471), v2(0.2229, 0.3824), v2(0.375, 0.3444), v2(0.5119, 0.3933), v2(0.6577, 0.4353), v2(0.75, 0.4677), v2(0.8601, 0.4353), v2(1.1473, 0.2345),
  v2(-0.0402, 0.6442), v2(0.125, 0.5192), v2(0.2277, 0.4), v2(0.375, 0.3664), v2(0.5119, 0.4074), v2(0.6577, 0.4677), v2(0.75, 0.5), v2(0.8527, 0.4471), v2(1.128, 0.2345),
  v2(-0.0253, 0.7718), v2(0.1116, 0.5675), v2(0.2339, 0.4353), v2(0.3708, 0.4219), v2(0.5148, 0.4353), v2(0.6726, 0.5), v2(0.7649, 0.578), v2(0.8601, 0.5357), v2(1.1622, 0.3082),
  v2(-0.0253, 0.9041), v2(0.0982, 0.7718), v2(0.2381, 0.6872), v2(0.375, 0.6442), v2(0.5119, 0.6442), v2(0.6577, 0.6872), v2(0.8229, 0.7348), v2(0.875, 0.875), v2(1.2411, 1.1343),
  v2(-0.0521, 1.1005), v2(0.0982, 1.0556), v2(0.2277, 1.0556), v2(0.3557, 1.0556), v2(0.5, 1.1587), v2(0.625, 1.1799), v2(0.7649, 1.3677), v2(0.8958, 1.4841), v2(1.0685, 1.3519),
];

const LANDSCAPE_PRESET_2_TO: Vec2[] = [
  v2(-0.064, -0.1323), v2(0.0893, -0.1614), v2(0.25, -0.0608), v2(0.5729, -0.1614), v2(0.6771, -0.1614), v2(0.7292, -0.1614), v2(0.7634, -0.1217), v2(0.875, -0.0608), v2(1.0164, -0.0423),
  v2(-0.0714, 0.1091), v2(0.2054, 0.0985), v2(0.2292, 0.1091), v2(0.375, 0.125), v2(0.5357, 0.2077), v2(0.6131, 0.25), v2(0.6458, 0.125), v2(0.75, -0.0284), v2(1.0164, 0.1091),
  v2(-0.0565, 0.25), v2(0.1696, 0.2077), v2(0.1771, 0.2262), v2(0.2143, 0.2262), v2(0.375, 0.1759), v2(0.625, 0.2937), v2(0.6369, 0.3161), v2(0.6652, 0.2262), v2(1.0104, 0.2262),
  v2(-0.0565, 0.375), v2(0.0997, 0.375), v2(0.125, 0.375), v2(0.1771, 0.3882), v2(0.3616, 0.2077), v2(0.6131, 0.3406), v2(0.6548, 0.3406), v2(0.7068, 0.375), v2(1.0313, 0.3538),
  v2(-0.1429, 0.6058), v2(0.1414, 0.5), v2(0.1563, 0.5), v2(0.1949, 0.5), v2(0.5193, 0.2937), v2(0.6964, 0.4517), v2(0.7158, 0.4517), v2(0.7902, 0.4841), v2(1.0461, 0.4841),
  v2(-0.0714, 0.6753), v2(0.2054, 0.625), v2(0.2054, 0.625), v2(0.2292, 0.625), v2(0.6131, 0.375), v2(0.7158, 0.5298), v2(0.7634, 0.5456), v2(0.8557, 0.625), v2(1.0789, 0.625),
  v2(-0.0565, 0.8108), v2(0.2143, 0.75), v2(0.2292, 0.75), v2(0.25, 0.7315), v2(0.6652, 0.6865), v2(0.7634, 0.6462), v2(0.8095, 0.7077), v2(0.8914, 0.75), v2(1.0923, 0.75),
  v2(-0.0565, 0.9306), v2(0.2054, 0.9067), v2(0.2054, 0.9306), v2(0.2292, 0.9411), v2(0.625, 0.875), v2(0.7634, 0.7718), v2(0.8557, 0.8108), v2(0.939, 0.8538), v2(1.0789, 0.9306),
  v2(0, 1), v2(-0.0714, 1.2169), v2(0.125, 1.4021), v2(0.25, 1.0794), v2(0.625, 1.0794), v2(0.7902, 1.0794), v2(0.875, 1.0794), v2(0.9509, 1.0582), v2(1.0104, 1.0794),
];

const LANDSCAPE_PRESET_3_TO: Vec2[] = [
  v2(-0.2292, -0.3968), v2(0.0699, -0.3439), v2(0.2217, -0.1799), v2(0.3512, -0.1376), v2(0.6533, -0.2407), v2(0.6845, -0.164), v2(0.7753, -0.3148), v2(0.9494, -0.3677), v2(1.381, -0.5476),
  v2(-0.1711, 0.0827), v2(-0.0387, -0.1263), v2(0.25, 0.125), v2(0.2887, 0.125), v2(0.5, 0.125), v2(0.5565, 0.125), v2(0.7827, -0.0787), v2(0.9182, -0.1799), v2(1.2039, -0.0628),
  v2(-0.1057, 0.2209), v2(0.0268, 0.1918), v2(0.25, 0.25), v2(0.2679, 0.2844), v2(0.2887, 0.2685), v2(0.3958, 0.2844), v2(0.6771, 0.125), v2(0.9702, 0.0542), v2(1.2113, 0.1091),
  v2(-0.1176, 0.2983), v2(0.1101, 0.33), v2(0.25, 0.42), v2(0.317, 0.42), v2(0.3571, 0.42), v2(0.3958, 0.42), v2(0.6369, 0.2983), v2(0.9107, 0.2844), v2(1.2113, 0.33),
  v2(-0.1533, 0.375), v2(0.1533, 0.375), v2(0.2292, 0.42), v2(0.375, 0.5), v2(0.4301, 0.5377), v2(0.4583, 0.5377), v2(0.6845, 0.4735), v2(0.811, 0.4735), v2(1.1369, 0.463),
  v2(-0.0938, 0.5728), v2(0.1533, 0.4054), v2(0.3363, 0.5), v2(0.4167, 0.5377), v2(0.5, 0.625), v2(0.5476, 0.6991), v2(0.7887, 0.6118), v2(0.8378, 0.588), v2(1.1563, 0.5608),
  v2(-0.0789, 0.75), v2(0.25, 0.5608), v2(0.3958, 0.5608), v2(0.4732, 0.625), v2(0.5402, 0.75), v2(0.5967, 0.7976), v2(0.8839, 0.7361), v2(0.8839, 0.7811), v2(1.1563, 0.6389),
  v2(-0.1057, 0.9226), v2(0.125, 0.875), v2(0.2976, 0.875), v2(0.4464, 0.8882), v2(0.5908, 0.9041), v2(0.625, 0.875), v2(0.9702, 0.9041), v2(1.0268, 1), v2(1.1726, 1.0443),
  v2(-0.0387, 1.1138), v2(0.0878, 1.1349), v2(0.2292, 1.1138), v2(0.4301, 1.1852), v2(0.625, 1.2804), v2(0.625, 1.3254), v2(1.0372, 1.2328), v2(0.9568, 1.2328), v2(1.0938, 1.2328),
];

const LANDSCAPE_PRESET_4_TO: Vec2[] = [
  v2(-0.0952, -0.1561), v2(0.0997, -0.1561), v2(0.2396, -0.0847), v2(0.3586, -0.0608), v2(0.4926, -0.0608), v2(0.6086, -0.1561), v2(0.7426, -0.1772), v2(0.8616, -0.1561), v2(1.064, -0.2275),
  v2(-0.0521, 0.0933), v2(-0.0521, 0.3062), v2(0.2708, 0.375), v2(0.375, 0.3485), v2(0.4926, 0.3062), v2(0.625, 0.2335), v2(0.75, 0.125), v2(0.875, -0.0337), v2(1.064, -0.1772),
  v2(-0.125, 0.3611), v2(0.0789, 0.5), v2(0.2827, 0.4147), v2(0.3824, 0.375), v2(0.4926, 0.33), v2(0.625, 0.25), v2(0.75, 0.1812), v2(0.8988, 0.0146), v2(1.0804, -0.123),
  v2(-0.0952, 0.5119), v2(0.1518, 0.5344), v2(0.2827, 0.4683), v2(0.3824, 0.4147), v2(0.4926, 0.375), v2(0.625, 0.2851), v2(0.7589, 0.2163), v2(0.8988, 0.2335), v2(1.119, 0.4147),
  v2(-0.0521, 0.625), v2(0.2827, 0.5344), v2(0.2961, 0.5985), v2(0.3646, 0.5119), v2(0.4926, 0.3995), v2(0.6324, 0.3062), v2(0.7589, 0.2619), v2(0.9286, 0.3062), v2(1.1071, 0.4683),
  v2(-0.1399, 0.6938), v2(0.2902, 0.5721), v2(0.2604, 0.6759), v2(0.3586, 0.5344), v2(0.5, 0.4286), v2(0.6414, 0.33), v2(0.8006, 0.3062), v2(0.9673, 0.375), v2(1.119, 0.5985),
  v2(-0.0521, 0.7897), v2(0.192, 0.8294), v2(0.25, 0.75), v2(0.2708, 0.6759), v2(0.5, 0.5119), v2(0.7738, 0.5589), v2(0.8988, 0.7315), v2(0.9286, 0.713), v2(1.119, 0.75),
  v2(-0.0685, 0.9438), v2(0.1518, 0.9438), v2(0.1979, 0.875), v2(0.25, 0.957), v2(0.5, 0.7718), v2(0.7738, 0.7315), v2(0.936, 0.9755), v2(1, 1.0205), v2(1.1726, 0.957),
  v2(-0.0283, 1.0873), v2(0.0997, 1.1561), v2(0.125, 1.1799), v2(0.2604, 1.1243), v2(0.4926, 1.0688), v2(0.8006, 1.0873), v2(0.9167, 1.1376), v2(1.0313, 1.2698), v2(1.1548, 1.3228),
];

const LANDSCAPE_PRESETS: MeshPreset[] = [
  { from: LANDSCAPE_IDENTITY, to: LANDSCAPE_PRESET_0_TO },
  { from: LANDSCAPE_IDENTITY, to: LANDSCAPE_PRESET_1_TO },
  { from: LANDSCAPE_IDENTITY, to: LANDSCAPE_PRESET_2_TO },
  { from: LANDSCAPE_IDENTITY, to: LANDSCAPE_PRESET_3_TO },
  { from: LANDSCAPE_IDENTITY, to: LANDSCAPE_PRESET_4_TO },
];

export function resolvePortraitPreset(slot: number): number {
  const clamped = clamp(Math.floor(slot), 0, PRESET_SLOT_COUNT - 1);
  if (clamped === 0) return 0;
  if (clamped === 1) return 1;
  if (clamped === 2 || clamped === 3) return 2;
  return 3;
}

export function createAppleMusicIosMesh(
  presetSlot: number,
  isVerticalLayout: boolean,
  controlPointCount?: number,
  subdivisionLevels?: number,
  aspectRatio?: number
): PinchMeshGeometry {
  const presets = isVerticalLayout ? PORTRAIT_PRESETS : LANDSCAPE_PRESETS;
  const resolvedIndex = isVerticalLayout
    ? resolvePortraitPreset(presetSlot)
    : clamp(Math.floor(presetSlot), 0, presets.length - 1);
  const preset = presets[resolvedIndex];

  const sourceCount = isVerticalLayout
    ? DEFAULT_PORTRAIT_CONTROL_POINT_COUNT
    : DEFAULT_LANDSCAPE_CONTROL_POINT_COUNT;
  const defaultSubdiv = isVerticalLayout
    ? DEFAULT_PORTRAIT_SUBDIVISION_LEVELS
    : DEFAULT_LANDSCAPE_SUBDIVISION_LEVELS;

  const effectiveCount = clamp(
    controlPointCount && controlPointCount > 0 ? controlPointCount : sourceCount,
    MINIMUM_CONTROL_POINT_COUNT,
    MAXIMUM_CONTROL_POINT_COUNT
  );
  const effectiveSubdiv = clamp(
    subdivisionLevels !== undefined && subdivisionLevels >= 0
      ? subdivisionLevels
      : defaultSubdiv,
    0,
    MAXIMUM_SUBDIVISION_LEVELS
  );

  let fromGrid = toGrid(preset.from, sourceCount);
  let toGridData = toGrid(preset.to, sourceCount);

  if (effectiveCount !== sourceCount) {
    fromGrid = resampleGrid(fromGrid, effectiveCount);
    toGridData = resampleGrid(toGridData, effectiveCount);
  }

  for (let level = 0; level < effectiveSubdiv; level++) {
    fromGrid = subdivide(fromGrid);
    toGridData = subdivide(toGridData);
  }

  // Damp long-axis warp displacement on ultrawide (>1.85) or ultra-tall (<0.54) viewports
  let xWarpDamp = 1.0;
  let yWarpDamp = 1.0;
  if (
    aspectRatio !== undefined &&
    Number.isFinite(aspectRatio) &&
    aspectRatio > 0
  ) {
    if (aspectRatio > 1.85) {
      xWarpDamp = 1 / Math.sqrt(aspectRatio / 1.8);
    } else if (aspectRatio < 0.54) {
      const tallRatio = 1 / aspectRatio;
      yWarpDamp = 1 / Math.sqrt(tallRatio / 1.8);
    }
  }

  const rows = fromGrid.length;
  const cols = fromGrid[0].length;
  const lastRow = rows - 1;
  const lastCol = cols - 1;
  const vertexCount = rows * cols;
  const vertices = new Float32Array(vertexCount * 6);

  for (let row = 0; row < rows; row++) {
    // WebGL FBO texture space has v=0 at bottom (NDC y=-1), v=1 at top (NDC y=+1)
    const v = row / lastRow;
    for (let col = 0; col < cols; col++) {
      const u = col / lastCol;
      const fromPt = fromGrid[row][col];
      const toPt = toGridData[row][col];

      let fromX = fromPt.x;
      let fromY = fromPt.y;
      let toX = fromX + (toPt.x - fromX) * xWarpDamp;
      let toY = fromY + (toPt.y - fromY) * yWarpDamp;

      // Outer-border zero-gap envelope anchoring: prevent recessed presets (e.g. PRESET_3 bottom edge)
      // from exposing unwarped backing pixels in NDC [-1, 1] when gl.BLEND is disabled.
      if (col === 0) {
        fromX = Math.min(fromX, -0.02);
        toX = Math.min(toX, -0.02);
      } else if (col === lastCol) {
        fromX = Math.max(fromX, 1.02);
        toX = Math.max(toX, 1.02);
      }

      if (row === 0) {
        fromY = Math.min(fromY, -0.02);
        toY = Math.min(toY, -0.02);
      } else if (row === lastRow) {
        fromY = Math.max(fromY, 1.02);
        toY = Math.max(toY, 1.02);
      }

      const base = (row * cols + col) * 6;
      vertices[base] = fromX * 2 - 1;
      vertices[base + 1] = fromY * 2 - 1;
      vertices[base + 2] = toX * 2 - 1;
      vertices[base + 3] = toY * 2 - 1;
      vertices[base + 4] = u;
      vertices[base + 5] = v;
    }
  }

  const indexCount = (rows - 1) * (cols - 1) * 6;
  const indices = new Uint16Array(indexCount);
  let idx = 0;
  for (let row = 0; row < rows - 1; row++) {
    for (let col = 0; col < cols - 1; col++) {
      const bottomLeft = row * cols + col;
      const bottomRight = bottomLeft + 1;
      const topLeft = bottomLeft + cols;
      const topRight = topLeft + 1;

      indices[idx++] = bottomLeft;
      indices[idx++] = topLeft;
      indices[idx++] = topRight;
      indices[idx++] = topRight;
      indices[idx++] = bottomRight;
      indices[idx++] = bottomLeft;
    }
  }

  return { vertices, indices, vertexCount, indexCount };
}
