/**
 * WebGL2 / WebGL1 port of WXRIW/Lyricify-Backgrounds AppleMusicInspired.Ios (Apache-2.0)
 *
 * Pipeline stages (1:1 faithful to AppleMusicIosBackground.hlsl & AppleMusicIosRenderer.cs):
 *  1. RotationPass  : Aspect-fill artwork base + 3 counter-clockwise rotating/orbiting layers
 *                     (periods 120s / 70s / 90s, layer 2 inherits layer 0 parent rotation)
 *                     with 0.5s smooth crossfade & optional FFT bass scale pulse.
 *  2. BlurH / BlurV : Separable 77-paired-tap normalized sigma-42.5 Gaussian blur with
 *                     zero-border edge coverage normalization (eliminates dark border bleeding).
 *  3. CompositePass : Fullscreen treated fallback + Catmull-Clark subdivided Pinch warp mesh,
 *                     saturation shaping (1.4 -> clamp[-0.753, 1.251] -> 0.70), scrim, and
 *                     interleaved gradient noise anti-banding dithering.
 */

import {
  PRESET_SLOT_COUNT,
  createAppleMusicIosMesh,
  type PinchMeshGeometry,
} from './appleMusicIosMesh';

const ARTWORK_TRANSITION_SECONDS = 0.55;
const LYRICS_MODE_TRANSITION_SECONDS = 0.25;
const BLUR_SURFACE_DOWNSAMPLE = 4;
const GAUSSIAN_KERNEL_SIGMA = 42.5;
const LYRICS_BLUR_SIGMA = 42.5;
const ORDINARY_BLUR_SIGMA = 80.0;
const PORTRAIT_TEXTURE_SCALE = 1.0;
const LANDSCAPE_TEXTURE_SCALE = 0.8;

// Exact sigma-42.5 paired bilinear kernel from AppleMusicIosBackground.hlsl
const BLUR_CENTER_WEIGHT = 0.009389731878;
const BLUR_OFFSETS = new Float32Array([
  1.499792388, 3.499515571, 5.499238755, 7.498961939,
  9.498685124, 11.49840831, 13.498131497, 15.497854684,
  17.497577874, 19.497301064, 21.497024257, 23.496747451,
  25.496470647, 27.496193845, 29.495917046, 31.495640249,
  33.495363455, 35.495086663, 37.494809875, 39.49453309,
  41.494256308, 43.49397953, 45.493702755, 47.493425984,
  49.493149218, 51.492872455, 53.492595697, 55.492318943,
  57.492042195, 59.49176545, 61.491488712, 63.491211978,
  65.490935249, 67.490658527, 69.490381809, 71.490105098,
  73.489828393, 75.489551694, 77.489275002, 79.488998316,
  81.488721637, 83.488444964, 85.488168299, 87.487891641,
  89.487614991, 91.487338348, 93.487061713, 95.486785085,
  97.486508466, 99.486231855, 101.485955253, 103.485678659,
  105.485402074, 107.485125498, 109.484848931, 111.484572373,
  113.484295824, 115.484019286, 117.483742757, 119.483466238,
  121.483189729, 123.482913231, 125.482636742, 127.482360265,
  129.482083798, 131.481807343, 133.481530898, 135.481254465,
  137.480978043, 139.480701633, 141.480425235, 143.480148848,
  145.479872474, 147.479596112, 149.479319763, 151.479043426,
  153.0,
]);

const BLUR_WEIGHTS = new Float32Array([
  0.0187664737, 0.01871460399, 0.01862159953, 0.01848807512,
  0.01831490985, 0.01810323743, 0.01785443382, 0.01757010239,
  0.01725205665, 0.01690230103, 0.01652300989, 0.01611650499,
  0.01568523193, 0.01523173574, 0.01475863601, 0.01426860189,
  0.01376432738, 0.01324850701, 0.01272381248, 0.01219287029,
  0.0116582408, 0.01112239879, 0.01058771585, 0.01005644461,
  0.00953070502, 0.00901247274, 0.00850356966, 0.0080056566,
  0.00752022811, 0.0070486094, 0.00659195523, 0.00615125069,
  0.0057273138, 0.00532079962, 0.00493220595, 0.0045618802,
  0.0042100274, 0.00387671917, 0.00356190339, 0.00326541439,
  0.00298698364, 0.0027262505, 0.00248277319, 0.00225603955,
  0.00204547767, 0.00185046618, 0.00167034405, 0.00150441998,
  0.0013519811, 0.00121230117, 0.00108464796, 0.00096829001,
  0.00086250273, 0.00076657363, 0.00067980702, 0.00060152792,
  0.00053108534, 0.00046785492, 0.00041124106, 0.00036067838,
  0.0003156328, 0.00027560209, 0.00024011609, 0.0002087365,
  0.00018105641, 0.00015669956, 0.00013531939, 0.00011659788,
  0.0001002443, 0.00008599378, 0.00007360593, 0.00006286326,
  0.00005356972, 0.00004554915, 0.00003864377, 0.00003271276,
  0.00001440207,
]);

// ---------------------------------------------------------------------------
// GLSL ES 1.00 Shaders (100% compatible with both WebGL2 and WebGL1)
// ---------------------------------------------------------------------------

const ARTWORK_FILL_VS = `
attribute vec2 a_pos;
attribute vec2 a_uv;
uniform vec2 u_viewScale;
varying vec2 v_uv;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
  v_uv = (a_uv - 0.5) / u_viewScale + 0.5;
}
`;

const ROTATION_VS = `
attribute vec2 a_pos;
attribute vec2 a_uv;
uniform float u_time;
uniform float u_rotationScale;
uniform float u_imageScale;
uniform vec2 u_viewScale;
uniform float u_instanceId;
varying vec2 v_uv;

vec2 rotateCCW(vec2 v, float angle) {
  float s = sin(angle);
  float c = cos(angle);
  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
}

void main() {
  const float TWO_PI = 6.283185307179586;
  float period = 120.0;
  float modelScale = 1.4;
  vec2 translation = vec2(0.0, 0.0);

  if (u_instanceId > 0.5 && u_instanceId < 1.5) {
    period = 70.0;
    modelScale = 0.7;
    translation = vec2(-0.25, 0.15);
  } else if (u_instanceId >= 1.5) {
    period = 90.0;
    modelScale = 0.7;
    translation = vec2(0.7, 0.7);
  }

  float angle = u_time * u_rotationScale * TWO_PI / period;
  vec2 pos = rotateCCW(a_pos, angle);
  pos *= modelScale;
  pos += translation;
  pos *= u_viewScale;

  if (u_instanceId >= 1.5) {
    float parentAngle = u_time * u_rotationScale * TWO_PI / 120.0;
    pos = rotateCCW(pos, parentAngle);
  }

  pos *= u_imageScale;
  gl_Position = vec4(pos, 0.0, 1.0);
  v_uv = a_uv;
}
`;

const ROTATION_FS = `
precision highp float;
uniform sampler2D u_source0;
uniform sampler2D u_source1;
uniform float u_transitionMix;
varying vec2 v_uv;

void main() {
  vec3 currentCol = texture2D(u_source0, v_uv).rgb;
  vec3 prevCol = texture2D(u_source1, v_uv).rgb;
  vec3 col = mix(prevCol, currentCol, u_transitionMix);
  gl_FragColor = vec4(col, 1.0);
}
`;

const FULLSCREEN_VS = `
attribute vec2 a_pos;
attribute vec2 a_uv;
varying vec2 v_uv;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
  v_uv = a_uv;
}
`;

const BLUR_FS = `
precision highp float;
uniform sampler2D u_source0;
uniform vec2 u_direction;
uniform float u_normalizeOutput;
uniform float u_centerWeight;
uniform float u_offsets[77];
uniform float u_weights[77];
varying vec2 v_uv;

vec4 sampleZeroBorder(vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4(0.0);
  }
  return texture2D(u_source0, uv);
}

void main() {
  vec4 acc = sampleZeroBorder(v_uv) * u_centerWeight;
  for (int i = 0; i < 77; i++) {
    vec2 offset = u_direction * u_offsets[i];
    acc += (sampleZeroBorder(v_uv + offset) + sampleZeroBorder(v_uv - offset)) * u_weights[i];
  }
  if (u_normalizeOutput > 0.5) {
    acc.rgb /= max(acc.a, 1.0 / 65535.0);
    acc.a = 1.0;
  }
  gl_FragColor = acc;
}
`;

const PINCH_VS = `
attribute vec2 a_fromPos;
attribute vec2 a_toPos;
attribute vec2 a_uv;
uniform float u_time;
uniform vec4 u_pinchTextureTransform;
varying vec2 v_uv;
varying vec2 v_screenUv;

void main() {
  const float PI = 3.141592653589793;
  const float MESH_WARP_TIME_SCALE = 5.0;
  float phase = acos(clamp(sin(u_time * PI / MESH_WARP_TIME_SCALE), -1.0, 1.0)) / PI;
  float mixValue = phase * phase * (3.0 - 2.0 * phase);

  vec2 warpedPos = mix(a_fromPos, a_toPos, mixValue);
  gl_Position = vec4(warpedPos, 0.0, 1.0);
  v_uv = a_uv * u_pinchTextureTransform.xy + u_pinchTextureTransform.zw;
  v_screenUv = warpedPos * 0.5 + 0.5;
}
`;

const MATERIAL_COMMON_FS = `
precision highp float;
uniform sampler2D u_source0;
uniform sampler2D u_source1;
uniform float u_blackScrimAlpha;
uniform float u_outputDitherStrength;
uniform float u_lyricsModeMix;
uniform float u_lightMode;

vec3 applySaturation(vec3 color, float saturation) {
  vec3 redColumn = vec3(
    0.2126 + 0.7873 * saturation,
    0.2126 - 0.2126 * saturation,
    0.2126 - 0.2126 * saturation
  );
  vec3 greenColumn = vec3(
    0.7152 - 0.7152 * saturation,
    0.7152 + 0.2848 * saturation,
    0.7152 - 0.7152 * saturation
  );
  vec3 blueColumn = vec3(
    0.0722 - 0.0722 * saturation,
    0.0722 - 0.0722 * saturation,
    0.0722 + 0.9278 * saturation
  );
  return redColumn * color.r + greenColumn * color.g + blueColumn * color.b;
}

vec3 applyTreatedMaterial(vec3 color) {
  color = applySaturation(color, 1.45);
  color = clamp(color, vec3(-0.752941), vec3(1.25098));
  color = applySaturation(color, 0.86);
  vec3 darkResult = mix(color, vec3(0.0), u_blackScrimAlpha);
  vec3 clamped = clamp(color, 0.0, 1.0);
  vec3 lightResult = mix(vec3(0.945, 0.955, 0.98), clamped * 0.56 + vec3(0.42), 0.62);
  return mix(darkResult, lightResult, u_lightMode);
}

vec3 sampleTreated(sampler2D tex, vec2 uv) {
  vec4 s = texture2D(tex, uv);
  vec3 c = s.rgb / max(s.a, 1.0 / 65535.0);
  return applyTreatedMaterial(c);
}

vec4 finishMaterial(vec3 color, vec2 pixelPos) {
  float dither = fract(
    52.9829189 * fract(dot(pixelPos, vec2(0.06711056, 0.00583715)))
  ) - 0.5;
  color += dither * (u_outputDitherStrength / 255.0);
  return vec4(clamp(color, 0.07, 0.97), 1.0);
}
`;

const FULLSCREEN_MATERIAL_FS = `
${MATERIAL_COMMON_FS}
varying vec2 v_uv;
void main() {
  vec3 lyricCol = sampleTreated(u_source0, v_uv);
  if (u_lyricsModeMix < 0.9999 && u_lyricsModeMix > 0.0001) {
    vec3 ordinaryCol = sampleTreated(u_source1, v_uv);
    gl_FragColor = finishMaterial(mix(ordinaryCol, lyricCol, u_lyricsModeMix), gl_FragCoord.xy);
  } else {
    gl_FragColor = finishMaterial(lyricCol, gl_FragCoord.xy);
  }
}
`;

const PINCH_MATERIAL_FS = `
${MATERIAL_COMMON_FS}
varying vec2 v_uv;
varying vec2 v_screenUv;
void main() {
  vec3 lyricCol = sampleTreated(u_source0, v_uv);
  if (u_lyricsModeMix < 0.9999) {
    vec3 ordinaryCol = sampleTreated(u_source1, v_screenUv);
    gl_FragColor = finishMaterial(mix(ordinaryCol, lyricCol, u_lyricsModeMix), gl_FragCoord.xy);
  } else {
    gl_FragColor = finishMaterial(lyricCol, gl_FragCoord.xy);
  }
}
`;

interface FboTarget {
  fbo: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
}

interface ProgramBundle {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
  attribs: Record<string, number>;
}

export interface LyricifyRenderParams {
  /** Animation clock (seconds) driving layer rotation and pinch mesh warp */
  time: number;
  /** Real wall-clock time (seconds) driving 0.5s artwork & mode crossfades */
  wallTime: number;
  isPlaying: boolean;
  isBehindLyrics: boolean;
  lightMode: boolean;
  blurScale: number;
  blackScrimAlpha: number;
  rotationScale: number;
  bassPulse: number;
}

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('[LyricifyBackground] Shader compile error:', gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function linkProgram(
  gl: WebGLRenderingContext,
  vsSource: string,
  fsSource: string,
  attribNames: string[],
  uniformNames: string[]
): ProgramBundle | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }

  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('[LyricifyBackground] Program link error:', gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }

  const attribs: Record<string, number> = {};
  for (const name of attribNames) {
    attribs[name] = gl.getAttribLocation(program, name);
  }
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  for (const name of uniformNames) {
    uniforms[name] =
      gl.getUniformLocation(program, name) ??
      gl.getUniformLocation(program, `${name}[0]`);
  }
  return { program, uniforms, attribs };
}

function evaluateStandardEaseInOut(progress: number): number {
  if (progress <= 0 || progress >= 1) return progress;
  let lower = 0;
  let upper = 1;
  let parameter = progress;
  for (let i = 0; i < 12; i++) {
    parameter = (lower + upper) * 0.5;
    const inv = 1 - parameter;
    const x =
      3 * inv * inv * parameter * 0.42 +
      3 * inv * parameter * parameter * 0.58 +
      parameter * parameter * parameter;
    if (x < progress) lower = parameter;
    else upper = parameter;
  }
  return parameter * parameter * (3 - 2 * parameter);
}

export class AppleMusicIosWebGLEngine {
  private readonly gl: WebGLRenderingContext;
  private readonly isWebGL2: boolean;
  private readonly supportsHalfFloatFbo: boolean;
  private readonly presetSlot: number;

  private artworkFillProg: ProgramBundle;
  private rotationProg: ProgramBundle;
  private blurProg: ProgramBundle;
  private fullscreenMatProg: ProgramBundle;
  private pinchMatProg: ProgramBundle;

  private quadVbo: WebGLBuffer;
  private quadIbo: WebGLBuffer;
  private pinchVbo: WebGLBuffer;
  private pinchIbo: WebGLBuffer;
  private pinchIndexCount = 0;
  private isVerticalMesh = false;

  private rotationFbo: FboTarget | null = null;
  private horizontalBlurFbo: FboTarget | null = null;
  private verticalBlurFbo: FboTarget | null = null;
  private ordinaryBlurFbo: FboTarget | null = null;
  private backdropWidth = 0;
  private backdropHeight = 0;
  private outputWidth = 0;
  private outputHeight = 0;

  private currentArtworkTex: WebGLTexture | null = null;
  private previousArtworkTex: WebGLTexture | null = null;
  private transitionStartWallTime = 0;
  private isTransitioning = false;

  private lyricsModeTarget = 1;
  private lyricsModeMix = 1;
  private lyricsModeFrom = 1;
  private lyricsModeTransitionStartWallTime = 0;
  private lyricsModeTransitioning = false;

  private disposed = false;

  private constructor(
    gl: WebGLRenderingContext,
    isWebGL2: boolean,
    presetSlot: number,
    programs: {
      artworkFill: ProgramBundle;
      rotation: ProgramBundle;
      blur: ProgramBundle;
      fullscreenMat: ProgramBundle;
      pinchMat: ProgramBundle;
    }
  ) {
    this.gl = gl;
    this.isWebGL2 = isWebGL2;
    this.presetSlot = presetSlot;
    this.artworkFillProg = programs.artworkFill;
    this.rotationProg = programs.rotation;
    this.blurProg = programs.blur;
    this.fullscreenMatProg = programs.fullscreenMat;
    this.pinchMatProg = programs.pinchMat;

    // Probe half-float render target support (mirrors D3D11 R16G16B16A16_Float)
    if (isWebGL2) {
      const gl2 = gl as WebGL2RenderingContext;
      const colorFloatExt = gl2.getExtension('EXT_color_buffer_float');
      const colorHalfFloatExt = gl2.getExtension('EXT_color_buffer_half_float');
      this.supportsHalfFloatFbo = Boolean(colorFloatExt || colorHalfFloatExt);
    } else {
      this.supportsHalfFloatFbo = false;
    }

    // Upload blur kernel constants once
    gl.useProgram(this.blurProg.program);
    gl.uniform1f(this.blurProg.uniforms.u_centerWeight, BLUR_CENTER_WEIGHT);
    gl.uniform1fv(this.blurProg.uniforms.u_offsets, BLUR_OFFSETS);
    gl.uniform1fv(this.blurProg.uniforms.u_weights, BLUR_WEIGHTS);

    // Static fullscreen quad: [x, y, u, v]
    const quadVerts = new Float32Array([
      -1, -1, 0, 0,
      -1, 1, 0, 1,
      1, 1, 1, 1,
      1, -1, 1, 0,
    ]);
    const quadIndices = new Uint16Array([0, 1, 2, 2, 3, 0]);

    const qVbo = gl.createBuffer();
    const qIbo = gl.createBuffer();
    const pVbo = gl.createBuffer();
    const pIbo = gl.createBuffer();
    if (!qVbo || !qIbo || !pVbo || !pIbo) {
      throw new Error('Failed to allocate WebGL buffers');
    }
    this.quadVbo = qVbo;
    this.quadIbo = qIbo;
    this.pinchVbo = pVbo;
    this.pinchIbo = pIbo;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.quadIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, quadIndices, gl.STATIC_DRAW);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);

    this.uploadPinchMesh(false);
  }

  public static create(
    canvas: HTMLCanvasElement,
    presetSlot?: number
  ): AppleMusicIosWebGLEngine | null {
    const contextAttrs: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'default',
      preserveDrawingBuffer: false,
    };

    let isWebGL2 = false;
    let gl: WebGLRenderingContext | null = null;
    try {
      gl = canvas.getContext('webgl2', contextAttrs) as WebGL2RenderingContext | null;
      if (gl) {
        isWebGL2 = true;
      } else {
        gl =
          (canvas.getContext('webgl', contextAttrs) as WebGLRenderingContext | null) ||
          (canvas.getContext('experimental-webgl', contextAttrs) as WebGLRenderingContext | null);
      }
    } catch {
      gl = null;
    }

    if (!gl) return null;

    const artworkFill = linkProgram(
      gl,
      ARTWORK_FILL_VS,
      ROTATION_FS,
      ['a_pos', 'a_uv'],
      ['u_viewScale', 'u_source0', 'u_source1', 'u_transitionMix']
    );
    const rotation = linkProgram(
      gl,
      ROTATION_VS,
      ROTATION_FS,
      ['a_pos', 'a_uv'],
      [
        'u_time',
        'u_rotationScale',
        'u_imageScale',
        'u_viewScale',
        'u_instanceId',
        'u_source0',
        'u_source1',
        'u_transitionMix',
      ]
    );
    const blur = linkProgram(
      gl,
      FULLSCREEN_VS,
      BLUR_FS,
      ['a_pos', 'a_uv'],
      [
        'u_source0',
        'u_direction',
        'u_normalizeOutput',
        'u_centerWeight',
        'u_offsets',
        'u_weights',
      ]
    );
    const fullscreenMat = linkProgram(
      gl,
      FULLSCREEN_VS,
      FULLSCREEN_MATERIAL_FS,
      ['a_pos', 'a_uv'],
      [
        'u_source0',
        'u_source1',
        'u_blackScrimAlpha',
        'u_outputDitherStrength',
        'u_lyricsModeMix',
        'u_lightMode',
      ]
    );
    const pinchMat = linkProgram(
      gl,
      PINCH_VS,
      PINCH_MATERIAL_FS,
      ['a_fromPos', 'a_toPos', 'a_uv'],
      [
        'u_time',
        'u_pinchTextureTransform',
        'u_source0',
        'u_source1',
        'u_blackScrimAlpha',
        'u_outputDitherStrength',
        'u_lyricsModeMix',
        'u_lightMode',
      ]
    );

    if (!artworkFill || !rotation || !blur || !fullscreenMat || !pinchMat) {
      if (artworkFill) gl.deleteProgram(artworkFill.program);
      if (rotation) gl.deleteProgram(rotation.program);
      if (blur) gl.deleteProgram(blur.program);
      if (fullscreenMat) gl.deleteProgram(fullscreenMat.program);
      if (pinchMat) gl.deleteProgram(pinchMat.program);
      return null;
    }

    const slot =
      presetSlot !== undefined && presetSlot >= 0
        ? presetSlot % PRESET_SLOT_COUNT
        : Math.floor(Math.random() * PRESET_SLOT_COUNT);

    try {
      return new AppleMusicIosWebGLEngine(gl, isWebGL2, slot, {
        artworkFill,
        rotation,
        blur,
        fullscreenMat,
        pinchMat,
      });
    } catch {
      return null;
    }
  }

  private uploadPinchMesh(isVertical: boolean): void {
    const mesh: PinchMeshGeometry = createAppleMusicIosMesh(
      this.presetSlot,
      isVertical
    );
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pinchVbo);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.pinchIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
    this.pinchIndexCount = mesh.indexCount;
    this.isVerticalMesh = isVertical;
  }

  private createFbo(width: number, height: number): FboTarget | null {
    const gl = this.gl;
    const texture = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!texture || !fbo) {
      if (texture) gl.deleteTexture(texture);
      if (fbo) gl.deleteFramebuffer(fbo);
      return null;
    }

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const allocate = (useHalfFloat: boolean) => {
      if (useHalfFloat && this.isWebGL2) {
        const gl2 = gl as WebGL2RenderingContext;
        gl2.texImage2D(
          gl2.TEXTURE_2D,
          0,
          gl2.RGBA16F,
          width,
          height,
          0,
          gl2.RGBA,
          gl2.HALF_FLOAT,
          null
        );
      } else {
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          width,
          height,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          null
        );
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        texture,
        0
      );
      return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    };

    let complete = false;
    if (this.supportsHalfFloatFbo) {
      complete = allocate(true);
    }
    if (!complete) {
      complete = allocate(false);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);

    if (!complete) {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(texture);
      return null;
    }

    return { fbo, texture, width, height };
  }

  private destroyFbo(target: FboTarget | null): void {
    if (!target) return;
    this.gl.deleteFramebuffer(target.fbo);
    this.gl.deleteTexture(target.texture);
  }

  private ensureSurfaces(outputWidth: number, outputHeight: number, blurScale: number): boolean {
    const safeOutW = Math.max(16, Math.round(outputWidth));
    const safeOutH = Math.max(16, Math.round(outputHeight));

    const maxKernelScale =
      (Math.max(LYRICS_BLUR_SIGMA, ORDINARY_BLUR_SIGMA) / GAUSSIAN_KERNEL_SIGMA) *
      Math.max(0.5, blurScale);
    const downsample = BLUR_SURFACE_DOWNSAMPLE * Math.max(1.0, maxKernelScale);

    const targetBackdropW = Math.max(128, Math.min(360, Math.floor(safeOutW / downsample)));
    const targetBackdropH = Math.max(88, Math.min(260, Math.floor(safeOutH / downsample)));

    const isVertical = safeOutH > safeOutW;
    if (isVertical !== this.isVerticalMesh) {
      this.uploadPinchMesh(isVertical);
    }

    this.outputWidth = safeOutW;
    this.outputHeight = safeOutH;

    if (
      this.rotationFbo &&
      this.horizontalBlurFbo &&
      this.verticalBlurFbo &&
      this.ordinaryBlurFbo &&
      Math.abs(this.backdropWidth - targetBackdropW) <= 4 &&
      Math.abs(this.backdropHeight - targetBackdropH) <= 4
    ) {
      return true;
    }

    const nextRot = this.createFbo(targetBackdropW, targetBackdropH);
    const nextH = this.createFbo(targetBackdropW, targetBackdropH);
    const nextV = this.createFbo(targetBackdropW, targetBackdropH);
    const nextOrd = this.createFbo(targetBackdropW, targetBackdropH);

    if (!nextRot || !nextH || !nextV || !nextOrd) {
      this.destroyFbo(nextRot);
      this.destroyFbo(nextH);
      this.destroyFbo(nextV);
      this.destroyFbo(nextOrd);
      return false;
    }

    this.destroyFbo(this.rotationFbo);
    this.destroyFbo(this.horizontalBlurFbo);
    this.destroyFbo(this.verticalBlurFbo);
    this.destroyFbo(this.ordinaryBlurFbo);

    this.rotationFbo = nextRot;
    this.horizontalBlurFbo = nextH;
    this.verticalBlurFbo = nextV;
    this.ordinaryBlurFbo = nextOrd;
    this.backdropWidth = targetBackdropW;
    this.backdropHeight = targetBackdropH;
    return true;
  }

  public setArtwork(source: HTMLCanvasElement): void {
    if (this.disposed) return;
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) return;

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.bindTexture(gl.TEXTURE_2D, null);

    if (this.previousArtworkTex) {
      gl.deleteTexture(this.previousArtworkTex);
    }
    this.previousArtworkTex = this.currentArtworkTex;
    this.currentArtworkTex = tex;

    if (this.previousArtworkTex) {
      this.isTransitioning = true;
      this.transitionStartWallTime = performance.now() / 1000;
    } else {
      this.isTransitioning = false;
    }
  }

  private bindQuadAttribs(prog: ProgramBundle): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.quadIbo);

    const posLoc = prog.attribs.a_pos;
    const uvLoc = prog.attribs.a_uv;
    if (posLoc >= 0) {
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
    }
    if (uvLoc >= 0) {
      gl.enableVertexAttribArray(uvLoc);
      gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 16, 8);
    }
  }

  private unbindQuadAttribs(prog: ProgramBundle): void {
    const gl = this.gl;
    if (prog.attribs.a_pos >= 0) gl.disableVertexAttribArray(prog.attribs.a_pos);
    if (prog.attribs.a_uv >= 0) gl.disableVertexAttribArray(prog.attribs.a_uv);
  }

  private bindPinchAttribs(prog: ProgramBundle): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pinchVbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.pinchIbo);

    const fromLoc = prog.attribs.a_fromPos;
    const toLoc = prog.attribs.a_toPos;
    const uvLoc = prog.attribs.a_uv;
    if (fromLoc >= 0) {
      gl.enableVertexAttribArray(fromLoc);
      gl.vertexAttribPointer(fromLoc, 2, gl.FLOAT, false, 24, 0);
    }
    if (toLoc >= 0) {
      gl.enableVertexAttribArray(toLoc);
      gl.vertexAttribPointer(toLoc, 2, gl.FLOAT, false, 24, 8);
    }
    if (uvLoc >= 0) {
      gl.enableVertexAttribArray(uvLoc);
      gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 24, 16);
    }
  }

  private unbindPinchAttribs(prog: ProgramBundle): void {
    const gl = this.gl;
    if (prog.attribs.a_fromPos >= 0) gl.disableVertexAttribArray(prog.attribs.a_fromPos);
    if (prog.attribs.a_toPos >= 0) gl.disableVertexAttribArray(prog.attribs.a_toPos);
    if (prog.attribs.a_uv >= 0) gl.disableVertexAttribArray(prog.attribs.a_uv);
  }

  private renderBackdrop(
    targetFbo: FboTarget,
    time: number,
    transitionMix: number,
    viewScaleX: number,
    viewScaleY: number,
    rotationScale: number,
    imageScale: number,
    blurScaleX: number,
    blurScaleY: number
  ): void {
    const gl = this.gl;
    const rotFbo = this.rotationFbo!;
    const hFbo = this.horizontalBlurFbo!;
    const curTex = this.currentArtworkTex!;
    const prevTex = this.previousArtworkTex ?? curTex;

    // 1. Rotation pass into rotationFbo
    gl.bindFramebuffer(gl.FRAMEBUFFER, rotFbo.fbo);
    gl.viewport(0, 0, rotFbo.width, rotFbo.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, curTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, prevTex);

    // 1a. Aspect-fill backing copy so rotating layers never expose empty corners
    gl.useProgram(this.artworkFillProg.program);
    gl.uniform2f(this.artworkFillProg.uniforms.u_viewScale, viewScaleX, viewScaleY);
    gl.uniform1i(this.artworkFillProg.uniforms.u_source0, 0);
    gl.uniform1i(this.artworkFillProg.uniforms.u_source1, 1);
    gl.uniform1f(this.artworkFillProg.uniforms.u_transitionMix, transitionMix);
    this.bindQuadAttribs(this.artworkFillProg);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    this.unbindQuadAttribs(this.artworkFillProg);

    // 1b. Three independent rotating / orbiting layers (instanceId = 0, 1, 2)
    gl.useProgram(this.rotationProg.program);
    gl.uniform1f(this.rotationProg.uniforms.u_time, time);
    gl.uniform1f(this.rotationProg.uniforms.u_rotationScale, rotationScale);
    gl.uniform1f(this.rotationProg.uniforms.u_imageScale, imageScale);
    gl.uniform2f(this.rotationProg.uniforms.u_viewScale, viewScaleX, viewScaleY);
    gl.uniform1i(this.rotationProg.uniforms.u_source0, 0);
    gl.uniform1i(this.rotationProg.uniforms.u_source1, 1);
    gl.uniform1f(this.rotationProg.uniforms.u_transitionMix, transitionMix);
    this.bindQuadAttribs(this.rotationProg);

    for (let instanceId = 0; instanceId < 3; instanceId++) {
      gl.uniform1f(this.rotationProg.uniforms.u_instanceId, instanceId);
      gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    }
    this.unbindQuadAttribs(this.rotationProg);

    // 2. Horizontal separable 77-tap Gaussian blur
    gl.bindFramebuffer(gl.FRAMEBUFFER, hFbo.fbo);
    gl.viewport(0, 0, hFbo.width, hFbo.height);
    gl.useProgram(this.blurProg.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, rotFbo.texture);
    gl.uniform1i(this.blurProg.uniforms.u_source0, 0);
    gl.uniform2f(this.blurProg.uniforms.u_direction, blurScaleX / rotFbo.width, 0.0);
    gl.uniform1f(this.blurProg.uniforms.u_normalizeOutput, 0.0);
    this.bindQuadAttribs(this.blurProg);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);

    // 3. Vertical separable 77-tap Gaussian blur with coverage normalization
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo.fbo);
    gl.viewport(0, 0, targetFbo.width, targetFbo.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, hFbo.texture);
    gl.uniform2f(this.blurProg.uniforms.u_direction, 0.0, blurScaleY / hFbo.height);
    gl.uniform1f(this.blurProg.uniforms.u_normalizeOutput, 1.0);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    this.unbindQuadAttribs(this.blurProg);
  }

  public render(
    outputWidth: number,
    outputHeight: number,
    params: LyricifyRenderParams
  ): void {
    if (this.disposed || !this.currentArtworkTex) return;
    if (!this.ensureSurfaces(outputWidth, outputHeight, params.blurScale)) return;

    const gl = this.gl;
    const time = params.time;
    const wallTime = params.wallTime;

    // Resolve artwork crossfade progress on real wall-clock time (exact 0.55s even if paused/throttled)
    let transitionMix = 1.0;
    if (this.isTransitioning && this.previousArtworkTex) {
      const p = (wallTime - this.transitionStartWallTime) / ARTWORK_TRANSITION_SECONDS;
      if (p >= 1.0) {
        this.isTransitioning = false;
        gl.deleteTexture(this.previousArtworkTex);
        this.previousArtworkTex = null;
        transitionMix = 1.0;
      } else {
        transitionMix = Math.max(0.0, Math.min(1.0, p));
      }
    }

    // Resolve lyrics mode mix transition on real wall-clock time
    const desiredLyricsMix = params.isBehindLyrics ? 1.0 : 0.0;
    if (desiredLyricsMix !== this.lyricsModeTarget) {
      this.lyricsModeTarget = desiredLyricsMix;
      this.lyricsModeFrom = this.lyricsModeMix;
      this.lyricsModeTransitionStartWallTime = wallTime;
      this.lyricsModeTransitioning =
        Math.abs(this.lyricsModeTarget - this.lyricsModeFrom) > 0.0001;
    }
    if (this.lyricsModeTransitioning) {
      const p =
        (wallTime - this.lyricsModeTransitionStartWallTime) /
        LYRICS_MODE_TRANSITION_SECONDS;
      if (p >= 1.0) {
        this.lyricsModeTransitioning = false;
        this.lyricsModeMix = this.lyricsModeTarget;
      } else {
        const eased = evaluateStandardEaseInOut(Math.max(0, Math.min(1, p)));
        this.lyricsModeMix =
          this.lyricsModeFrom + (this.lyricsModeTarget - this.lyricsModeFrom) * eased;
      }
    }

    const aspect = this.outputWidth / Math.max(1, this.outputHeight);
    const viewScaleX = aspect >= 1.0 ? 1.0 : 1.0 / aspect;
    const viewScaleY = aspect >= 1.0 ? aspect : 1.0;

    const pinchTexScale = this.isVerticalMesh
      ? PORTRAIT_TEXTURE_SCALE
      : LANDSCAPE_TEXTURE_SCALE;
    const pinchTexOffset = (1.0 - pinchTexScale) * 0.5;

    // Calibrated separable blur radius preserving rich multi-layer fluid color separation
    const currentBlurSigma =
      ORDINARY_BLUR_SIGMA +
      (LYRICS_BLUR_SIGMA - ORDINARY_BLUR_SIGMA) * this.lyricsModeMix;
    const normalizedSigma =
      (currentBlurSigma / GAUSSIAN_KERNEL_SIGMA) * Math.max(0.35, params.blurScale);
    const blurScaleX = normalizedSigma * 0.34;
    const blurScaleY = normalizedSigma * 0.34;

    const lyricsImageScale = 1.0 + Math.max(0, Math.min(0.42, params.bassPulse));
    const needsOrdinary = this.lyricsModeMix < 0.9999;
    const needsLyrics = this.lyricsModeMix > 0.0001;

    let lyricsBackdropTex: WebGLTexture;
    let ordinaryBackdropTex: WebGLTexture;

    if (needsOrdinary && needsLyrics) {
      this.renderBackdrop(
        this.ordinaryBlurFbo!,
        time,
        transitionMix,
        viewScaleX,
        viewScaleY,
        params.rotationScale,
        1.0,
        blurScaleX,
        blurScaleY
      );
      this.renderBackdrop(
        this.verticalBlurFbo!,
        time,
        transitionMix,
        viewScaleX,
        viewScaleY,
        params.rotationScale,
        lyricsImageScale,
        blurScaleX,
        blurScaleY
      );
      ordinaryBackdropTex = this.ordinaryBlurFbo!.texture;
      lyricsBackdropTex = this.verticalBlurFbo!.texture;
    } else {
      this.renderBackdrop(
        this.verticalBlurFbo!,
        time,
        transitionMix,
        viewScaleX,
        viewScaleY,
        params.rotationScale,
        needsLyrics ? lyricsImageScale : 1.0,
        blurScaleX,
        blurScaleY
      );
      lyricsBackdropTex = this.verticalBlurFbo!.texture;
      ordinaryBackdropTex = lyricsBackdropTex;
    }

    // 4. Composite final output to default canvas framebuffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.outputWidth, this.outputHeight);
    gl.clearColor(0.04, 0.05, 0.08, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, lyricsBackdropTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, ordinaryBackdropTex);

    const lightModeFloat = params.lightMode ? 1.0 : 0.0;

    // 4a. Fullscreen treated backing layer (also guarantees zero gaps at warped mesh borders)
    gl.useProgram(this.fullscreenMatProg.program);
    gl.uniform1i(this.fullscreenMatProg.uniforms.u_source0, 0);
    gl.uniform1i(this.fullscreenMatProg.uniforms.u_source1, 1);
    gl.uniform1f(this.fullscreenMatProg.uniforms.u_blackScrimAlpha, params.blackScrimAlpha);
    gl.uniform1f(this.fullscreenMatProg.uniforms.u_outputDitherStrength, 1.0);
    gl.uniform1f(this.fullscreenMatProg.uniforms.u_lyricsModeMix, this.lyricsModeMix);
    gl.uniform1f(this.fullscreenMatProg.uniforms.u_lightMode, lightModeFloat);
    this.bindQuadAttribs(this.fullscreenMatProg);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    this.unbindQuadAttribs(this.fullscreenMatProg);

    // 4b. Subdivided Catmull-Clark Pinch Warp Mesh (when behind lyrics)
    if (this.lyricsModeMix > 0.0001) {
      gl.useProgram(this.pinchMatProg.program);
      gl.uniform1f(this.pinchMatProg.uniforms.u_time, time);
      gl.uniform4f(
        this.pinchMatProg.uniforms.u_pinchTextureTransform,
        pinchTexScale,
        pinchTexScale,
        pinchTexOffset,
        pinchTexOffset
      );
      gl.uniform1i(this.pinchMatProg.uniforms.u_source0, 0);
      gl.uniform1i(this.pinchMatProg.uniforms.u_source1, 1);
      gl.uniform1f(this.pinchMatProg.uniforms.u_blackScrimAlpha, params.blackScrimAlpha);
      gl.uniform1f(this.pinchMatProg.uniforms.u_outputDitherStrength, 1.0);
      gl.uniform1f(this.pinchMatProg.uniforms.u_lyricsModeMix, this.lyricsModeMix);
      gl.uniform1f(this.pinchMatProg.uniforms.u_lightMode, lightModeFloat);
      this.bindPinchAttribs(this.pinchMatProg);
      gl.drawElements(gl.TRIANGLES, this.pinchIndexCount, gl.UNSIGNED_SHORT, 0);
      this.unbindPinchAttribs(this.pinchMatProg);
    }

    // Unbind textures cleanly to avoid any feedback-loop warnings on next frame
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;

    this.destroyFbo(this.rotationFbo);
    this.destroyFbo(this.horizontalBlurFbo);
    this.destroyFbo(this.verticalBlurFbo);
    this.destroyFbo(this.ordinaryBlurFbo);

    if (this.currentArtworkTex) gl.deleteTexture(this.currentArtworkTex);
    if (this.previousArtworkTex) gl.deleteTexture(this.previousArtworkTex);

    gl.deleteBuffer(this.quadVbo);
    gl.deleteBuffer(this.quadIbo);
    gl.deleteBuffer(this.pinchVbo);
    gl.deleteBuffer(this.pinchIbo);

    gl.deleteProgram(this.artworkFillProg.program);
    gl.deleteProgram(this.rotationProg.program);
    gl.deleteProgram(this.blurProg.program);
    gl.deleteProgram(this.fullscreenMatProg.program);
    gl.deleteProgram(this.pinchMatProg.program);
  }
}
