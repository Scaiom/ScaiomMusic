/**
 * WebGL2 / WebGL1 port of WXRIW/Lyricify-Backgrounds AppleMusicInspired.Ios (Apache-2.0)
 *
 * Upgraded pipeline stages (B1 + M6):
 *  1. RotationPass     : Aspect-fill artwork base + 3 counter-clockwise rotating/orbiting layers
 *                        (periods 120s / 70s / 90s, layer 2 inherits layer 0 parent rotation)
 *                        with smoothstep + perceptual OKLab/OKLCh chroma-preserving crossfade,
 *                        rapid-skip GPU blend baking (zero flash), monotonic time-integrated
 *                        acoustic flow speed, and subtle optional FFT bass breath pulse.
 *  2. Dual-Kawase Blur : 3-level downsample (5-tap) + 3-level upsample (8-tap) pyramid replacing
 *                        the legacy 155-tap single-pass separable Gaussian blur (~96% lower fragment
 *                        texture bandwidth and lower FBO VRAM footprint), with lazy ordinaryBlurFbo
 *                        allocation and delayed release after lyrics-mode transitions.
 *  3. CompositePass    : Fullscreen treated fallback + Catmull-Clark subdivided Pinch warp mesh,
 *                        saturation shaping, scrim, and interleaved gradient noise dithering.
 */

import {
  PRESET_SLOT_COUNT,
  createAppleMusicIosMesh,
  type PinchMeshGeometry,
} from './appleMusicIosMesh';

const ARTWORK_TRANSITION_SECONDS = 0.78;
const LYRICS_MODE_TRANSITION_SECONDS = 0.25;
const ORDINARY_FBO_IDLE_RELEASE_SECONDS = 2.0;
const BLUR_SURFACE_DOWNSAMPLE = 4;
const GAUSSIAN_KERNEL_SIGMA = 42.5;
const LYRICS_BLUR_SIGMA = 42.5;
const ORDINARY_BLUR_SIGMA = 80.0;
const PORTRAIT_TEXTURE_SCALE = 1.0;
const LANDSCAPE_TEXTURE_SCALE = 0.8;

// ---------------------------------------------------------------------------
// GLSL ES 1.00 Shaders (100% compatible with both WebGL2 and WebGL1)
// ---------------------------------------------------------------------------

const PERCEPTUAL_MIX_GLSL = `
vec3 srgbToLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 linearToSrgb(vec3 c) {
  return pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
}

vec3 linearToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;

  float l_ = pow(max(l, 1e-6), 0.33333333);
  float m_ = pow(max(m, 1e-6), 0.33333333);
  float s_ = pow(max(s, 1e-6), 0.33333333);

  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

vec3 oklabToLinear(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;

  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;

  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

vec3 mixPerceptual(vec3 prevSrgb, vec3 currSrgb, float rawT) {
  if (rawT <= 0.0005) return prevSrgb;
  if (rawT >= 0.9995) return currSrgb;

  float ct = clamp(rawT, 0.0, 1.0);
  float t = ct * ct * ct * (ct * (ct * 6.0 - 15.0) + 10.0);
  vec3 lab0 = linearToOklab(srgbToLinear(prevSrgb));
  vec3 lab1 = linearToOklab(srgbToLinear(currSrgb));

  float L = mix(lab0.x, lab1.x, t);
  vec2 abCart = mix(lab0.yz, lab1.yz, t);

  float c0 = length(lab0.yz);
  float c1 = length(lab1.yz);
  float polarWeight = smoothstep(0.02, 0.09, min(c0, c1));

  vec2 ab = abCart;
  if (polarWeight > 0.001) {
    float safeY0 = abs(lab0.y) < 1e-6 ? 1e-6 : lab0.y;
    float safeY1 = abs(lab1.y) < 1e-6 ? 1e-6 : lab1.y;
    float h0 = atan(lab0.z, safeY0);
    float h1 = atan(lab1.z, safeY1);
    float dh = mod(h1 - h0 + 3.14159265, 6.28318530) - 3.14159265;
    float h = h0 + dh * t;
    float c = mix(c0, c1, t);
    vec2 abPolar = vec2(cos(h), sin(h)) * c;
    ab = mix(abCart, abPolar, polarWeight);
  }

  return linearToSrgb(oklabToLinear(vec3(L, ab)));
}
`;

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

  // u_rotationScale is held strictly constant at 1.0 so accumulated u_time never
  // snaps backward/forward when audio energy fluctuates (strictly monotonic, C1-continuous
  // even after 10+ hours of playback). Acoustic speed boost is incrementally integrated into u_time.
  float angle = u_time * u_rotationScale * TWO_PI / period;
  vec2 pos = rotateCCW(a_pos, angle);
  pos *= modelScale;
  pos += translation;

  if (u_instanceId >= 1.5) {
    float parentAngle = u_time * u_rotationScale * TWO_PI / 120.0;
    pos = rotateCCW(pos, parentAngle);
  }

  pos *= u_viewScale * u_imageScale;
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

${PERCEPTUAL_MIX_GLSL}

void main() {
  vec3 currentCol = texture2D(u_source0, v_uv).rgb;
  vec3 prevCol = texture2D(u_source1, v_uv).rgb;
  vec3 col = mixPerceptual(prevCol, currentCol, u_transitionMix);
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

// 5-tap Dual-Kawase downsample pass
const KAWASE_DOWN_FS = `
precision highp float;
uniform sampler2D u_source0;
uniform vec2 u_halfPixel;
uniform float u_offset;
varying vec2 v_uv;

void main() {
  vec2 o = u_halfPixel * u_offset;
  vec4 sum = texture2D(u_source0, v_uv) * 4.0;
  sum += texture2D(u_source0, v_uv - o);
  sum += texture2D(u_source0, v_uv + o);
  sum += texture2D(u_source0, v_uv + vec2(o.x, -o.y));
  sum += texture2D(u_source0, v_uv - vec2(o.x, -o.y));
  gl_FragColor = vec4(sum.rgb * 0.125, 1.0);
}
`;

// 8-tap Dual-Kawase upsample pass
const KAWASE_UP_FS = `
precision highp float;
uniform sampler2D u_source0;
uniform vec2 u_halfPixel;
uniform float u_offset;
varying vec2 v_uv;

void main() {
  vec2 o = u_halfPixel * u_offset;
  vec4 sum = texture2D(u_source0, v_uv + vec2(-o.x * 2.0, 0.0));
  sum += texture2D(u_source0, v_uv + vec2(-o.x, o.y)) * 2.0;
  sum += texture2D(u_source0, v_uv + vec2(0.0, o.y * 2.0));
  sum += texture2D(u_source0, v_uv + vec2(o.x, o.y)) * 2.0;
  sum += texture2D(u_source0, v_uv + vec2(o.x * 2.0, 0.0));
  sum += texture2D(u_source0, v_uv + vec2(o.x, -o.y)) * 2.0;
  sum += texture2D(u_source0, v_uv + vec2(0.0, -o.y * 2.0));
  sum += texture2D(u_source0, v_uv + vec2(-o.x, -o.y)) * 2.0;
  gl_FragColor = vec4(sum.rgb / 12.0, 1.0);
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
  float mixValue = 0.5 - 0.5 * cos(u_time * PI / MESH_WARP_TIME_SCALE);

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

  vec3 darkLinear = max(color, vec3(0.0)) * (1.0 - u_blackScrimAlpha);
  float y = dot(darkLinear, vec3(0.2126, 0.7152, 0.0722));
  float yComp = y > 0.42 ? 0.42 + (0.26 * (y - 0.42)) / (0.26 + (y - 0.42)) : y;
  darkLinear *= (y > 1e-4 ? yComp / y : 1.0);
  vec3 deepToe = vec3(0.048, 0.060, 0.090);
  vec3 darkResult = deepToe + darkLinear * (1.0 - deepToe);

  vec3 clamped = clamp(color, 0.0, 1.0);
  vec3 vividLight = clamp(applySaturation(clamped, 1.24), 0.0, 1.0);
  vec3 lifted = mix(vec3(0.935, 0.948, 0.976), vividLight, 0.46) + vividLight * 0.12;
  vec3 lightResult = clamp(mix(vec3(0.942, 0.953, 0.980), lifted, 0.74), 0.0, 0.965);
  return mix(darkResult, lightResult, u_lightMode);
}

vec3 sampleTreated(sampler2D tex, vec2 uv) {
  vec4 s = texture2D(tex, uv);
  vec3 c = s.rgb / max(s.a, 1.0 / 65535.0);
  return applyTreatedMaterial(c);
}

float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

vec4 finishMaterial(vec3 color, vec2 pixelPos) {
  vec3 n1 = vec3(
    ign(pixelPos),
    ign(pixelPos + vec2(17.0, 9.0)),
    ign(pixelPos + vec2(31.0, 23.0))
  );
  vec3 n2 = vec3(
    ign(pixelPos + vec2(5.0, 13.0)),
    ign(pixelPos + vec2(29.0, 3.0)),
    ign(pixelPos + vec2(11.0, 37.0))
  );
  float shadowW = mix(
    1.15,
    0.65,
    smoothstep(0.15, 0.85, dot(color, vec3(0.2126, 0.7152, 0.0722)))
  );
  color += (n1 - n2) * ((u_outputDitherStrength * shadowW) / 255.0);
  vec3 minFloor = mix(vec3(0.045, 0.056, 0.084), vec3(0.0), u_lightMode);
  return vec4(clamp(color, minFloor, vec3(0.972)), 1.0);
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
  /** Real wall-clock time (seconds) driving 0.55s artwork & 0.25s mode crossfades */
  wallTime: number;
  isPlaying: boolean;
  isBehindLyrics: boolean;
  lightMode: boolean;
  blurScale: number;
  blackScrimAlpha: number;
  /**
   * Static rotation multiplier — must remain constant (1.0) so rotation phase stays strictly
   * monotonic and C1-continuous; acoustic speed modulation is incrementally integrated into `time`.
   */
  rotationScale: number;
  bassPulse: number;
}

export interface SetArtworkOptions {
  /** Skip crossfade and swap immediately (used for frame-0 cache hit or context restore) */
  immediate?: boolean;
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
    console.warn(
      '[LyricifyBackground] Shader compile error:',
      gl.getShaderInfoLog(shader)
    );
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
    console.warn(
      '[LyricifyBackground] Program link error:',
      gl.getProgramInfoLog(program)
    );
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

function softViewAxisScale(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 1.0) return 1.0;
  if (ratio <= 1.85) return ratio;
  return 1.85 + Math.log1p(ratio - 1.85) * 0.55;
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
  private artworkBlendProg: ProgramBundle;
  private rotationProg: ProgramBundle;
  private kawaseDownProg: ProgramBundle;
  private kawaseUpProg: ProgramBundle;
  private fullscreenMatProg: ProgramBundle;
  private pinchMatProg: ProgramBundle;

  private quadVbo: WebGLBuffer;
  private quadIbo: WebGLBuffer;
  private pinchVbo: WebGLBuffer;
  private pinchIbo: WebGLBuffer;
  private pinchIndexCount = 0;
  private isVerticalMesh = false;
  private pinchMeshOrientationLocked = false;
  private lastMeshAspect = 16 / 9;

  // Dual-Kawase 3-level pyramid render targets
  private rotationFbo: FboTarget | null = null;
  private kawase1Fbo: FboTarget | null = null;
  private kawase2Fbo: FboTarget | null = null;
  private kawase3Fbo: FboTarget | null = null;
  private outputBlurFbo: FboTarget | null = null;
  // Lazily allocated only while lyricsModeMix is in (0, 1) and auto-released after idle
  private ordinaryBlurFbo: FboTarget | null = null;
  private ordinaryBlurLastUsedWallTime = 0;

  private backdropWidth = 0;
  private backdropHeight = 0;
  private outputWidth = 0;
  private outputHeight = 0;

  private currentArtworkTex: WebGLTexture | null = null;
  private previousArtworkTex: WebGLTexture | null = null;
  private artworkWidth = 256;
  private artworkHeight = 256;
  private transitionStartWallTime = 0;
  private isTransitioning = false;

  private lyricsModeInitialized = false;
  private lyricsModeTarget = 0;
  private lyricsModeMix = 0;
  private lyricsModeFrom = 0;
  private lyricsModeTransitionStartWallTime = 0;
  private lyricsModeTransitioning = false;

  private disposed = false;

  private constructor(
    gl: WebGLRenderingContext,
    isWebGL2: boolean,
    presetSlot: number,
    programs: {
      artworkFill: ProgramBundle;
      artworkBlend: ProgramBundle;
      rotation: ProgramBundle;
      kawaseDown: ProgramBundle;
      kawaseUp: ProgramBundle;
      fullscreenMat: ProgramBundle;
      pinchMat: ProgramBundle;
    }
  ) {
    this.gl = gl;
    this.isWebGL2 = isWebGL2;
    this.presetSlot = presetSlot;
    this.artworkFillProg = programs.artworkFill;
    this.artworkBlendProg = programs.artworkBlend;
    this.rotationProg = programs.rotation;
    this.kawaseDownProg = programs.kawaseDown;
    this.kawaseUpProg = programs.kawaseUp;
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
      gl = canvas.getContext(
        'webgl2',
        contextAttrs
      ) as WebGL2RenderingContext | null;
      if (gl) {
        isWebGL2 = true;
      } else {
        gl =
          (canvas.getContext(
            'webgl',
            contextAttrs
          ) as WebGLRenderingContext | null) ||
          (canvas.getContext(
            'experimental-webgl',
            contextAttrs
          ) as WebGLRenderingContext | null);
      }
    } catch {
      gl = null;
    }

    if (!gl || gl.isContextLost()) return null;

    const artworkFill = linkProgram(
      gl,
      ARTWORK_FILL_VS,
      ROTATION_FS,
      ['a_pos', 'a_uv'],
      ['u_viewScale', 'u_source0', 'u_source1', 'u_transitionMix']
    );
    const artworkBlend = linkProgram(
      gl,
      FULLSCREEN_VS,
      ROTATION_FS,
      ['a_pos', 'a_uv'],
      ['u_source0', 'u_source1', 'u_transitionMix']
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
    const kawaseDown = linkProgram(
      gl,
      FULLSCREEN_VS,
      KAWASE_DOWN_FS,
      ['a_pos', 'a_uv'],
      ['u_source0', 'u_halfPixel', 'u_offset']
    );
    const kawaseUp = linkProgram(
      gl,
      FULLSCREEN_VS,
      KAWASE_UP_FS,
      ['a_pos', 'a_uv'],
      ['u_source0', 'u_halfPixel', 'u_offset']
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

    if (
      !artworkFill ||
      !artworkBlend ||
      !rotation ||
      !kawaseDown ||
      !kawaseUp ||
      !fullscreenMat ||
      !pinchMat
    ) {
      if (artworkFill) gl.deleteProgram(artworkFill.program);
      if (artworkBlend) gl.deleteProgram(artworkBlend.program);
      if (rotation) gl.deleteProgram(rotation.program);
      if (kawaseDown) gl.deleteProgram(kawaseDown.program);
      if (kawaseUp) gl.deleteProgram(kawaseUp.program);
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
        artworkBlend,
        rotation,
        kawaseDown,
        kawaseUp,
        fullscreenMat,
        pinchMat,
      });
    } catch {
      return null;
    }
  }

  public isContextLost(): boolean {
    return this.disposed || this.gl.isContextLost();
  }

  public hasActiveRenderTargets(): boolean {
    return Boolean(
      this.rotationFbo &&
        this.kawase1Fbo &&
        this.kawase2Fbo &&
        this.kawase3Fbo &&
        this.outputBlurFbo
    );
  }

  public isAnimatingTransition(wallTimeSec?: number): boolean {
    if (this.lyricsModeTransitioning) return true;
    if (!this.isTransitioning || !this.previousArtworkTex) return false;
    const now = wallTimeSec ?? performance.now() / 1000;
    return now - this.transitionStartWallTime < ARTWORK_TRANSITION_SECONDS + 0.04;
  }

  public hasOrdinaryBlurTarget(): boolean {
    return Boolean(this.ordinaryBlurFbo);
  }

  public releaseOrdinaryBlurTarget(): void {
    if (this.disposed || !this.ordinaryBlurFbo) return;
    this.destroyFbo(this.ordinaryBlurFbo);
    this.ordinaryBlurFbo = null;
  }

  public finishTransitionsImmediately(): void {
    if (this.disposed) return;
    if (this.previousArtworkTex) {
      if (!this.gl.isContextLost()) {
        this.gl.deleteTexture(this.previousArtworkTex);
      }
      this.previousArtworkTex = null;
    }
    this.isTransitioning = false;
    this.lyricsModeMix = this.lyricsModeTarget;
    this.lyricsModeFrom = this.lyricsModeTarget;
    this.lyricsModeTransitioning = false;
  }

  /**
   * Release all offscreen FBO render targets to reclaim GPU VRAM when window is hidden
   * in tray or fully covered by opaque wallpaper/theater for >3s. Shaders, meshes, and
   * active artwork texture stay resident so recovery on next `render()` is instant.
   */
  public releaseRenderTargets(): void {
    if (this.disposed) return;
    this.destroyFbo(this.rotationFbo);
    this.destroyFbo(this.kawase1Fbo);
    this.destroyFbo(this.kawase2Fbo);
    this.destroyFbo(this.kawase3Fbo);
    this.destroyFbo(this.outputBlurFbo);
    this.destroyFbo(this.ordinaryBlurFbo);

    this.rotationFbo = null;
    this.kawase1Fbo = null;
    this.kawase2Fbo = null;
    this.kawase3Fbo = null;
    this.outputBlurFbo = null;
    this.ordinaryBlurFbo = null;
    this.backdropWidth = 0;
    this.backdropHeight = 0;
  }

  private uploadPinchMesh(isVertical: boolean, aspectRatio = 16 / 9): void {
    const mesh: PinchMeshGeometry = createAppleMusicIosMesh(
      this.presetSlot,
      isVertical,
      undefined,
      undefined,
      aspectRatio
    );
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pinchVbo);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.pinchIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
    this.pinchIndexCount = mesh.indexCount;
    this.isVerticalMesh = isVertical;
    this.lastMeshAspect = aspectRatio;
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
    if (!this.gl.isContextLost()) {
      this.gl.deleteFramebuffer(target.fbo);
      this.gl.deleteTexture(target.texture);
    }
  }

  private ensureSurfaces(
    outputWidth: number,
    outputHeight: number,
    blurScale: number
  ): boolean {
    const safeOutW = Math.max(16, Math.round(outputWidth));
    const safeOutH = Math.max(16, Math.round(outputHeight));

    const maxKernelScale =
      (Math.max(LYRICS_BLUR_SIGMA, ORDINARY_BLUR_SIGMA) / GAUSSIAN_KERNEL_SIGMA) *
      Math.max(0.5, blurScale);
    const downsample = BLUR_SURFACE_DOWNSAMPLE * Math.max(1.0, maxKernelScale * 0.85);

    const targetBackdropW = Math.max(
      128,
      Math.min(320, Math.floor(safeOutW / downsample))
    );
    const targetBackdropH = Math.max(
      88,
      Math.min(224, Math.floor(safeOutH / downsample))
    );

    const aspect = safeOutW / safeOutH;
    let nextVertical = this.isVerticalMesh;
    if (!this.pinchMeshOrientationLocked) {
      nextVertical = aspect < 1.0;
      this.pinchMeshOrientationLocked = true;
      if (
        nextVertical !== this.isVerticalMesh ||
        aspect > 1.85 ||
        aspect < 0.54
      ) {
        this.uploadPinchMesh(nextVertical, aspect);
      } else {
        this.lastMeshAspect = aspect;
      }
    } else {
      // Schmitt hysteresis band [0.92, 1.08] prevents VBO upload thrashing near 1:1 square windows
      if (this.isVerticalMesh && aspect > 1.08) {
        nextVertical = false;
      } else if (!this.isVerticalMesh && aspect < 0.92) {
        nextVertical = true;
      }

      const inExtremeBand =
        aspect > 1.85 ||
        aspect < 0.54 ||
        this.lastMeshAspect > 1.85 ||
        this.lastMeshAspect < 0.54;
      const extremeDampShifted =
        inExtremeBand && Math.abs(aspect - this.lastMeshAspect) >= 0.14;

      if (nextVertical !== this.isVerticalMesh || extremeDampShifted) {
        this.uploadPinchMesh(nextVertical, aspect);
      }
    }

    this.outputWidth = safeOutW;
    this.outputHeight = safeOutH;

    if (
      this.rotationFbo &&
      this.kawase1Fbo &&
      this.kawase2Fbo &&
      this.kawase3Fbo &&
      this.outputBlurFbo &&
      Math.abs(this.backdropWidth - targetBackdropW) <= 4 &&
      Math.abs(this.backdropHeight - targetBackdropH) <= 4
    ) {
      return true;
    }

    const k1W = Math.max(16, Math.round(targetBackdropW * 0.5));
    const k1H = Math.max(12, Math.round(targetBackdropH * 0.5));
    const k2W = Math.max(10, Math.round(k1W * 0.5));
    const k2H = Math.max(8, Math.round(k1H * 0.5));
    const k3W = Math.max(6, Math.round(k2W * 0.5));
    const k3H = Math.max(6, Math.round(k2H * 0.5));

    const nextRot = this.createFbo(targetBackdropW, targetBackdropH);
    const nextK1 = this.createFbo(k1W, k1H);
    const nextK2 = this.createFbo(k2W, k2H);
    const nextK3 = this.createFbo(k3W, k3H);
    const nextOut = this.createFbo(targetBackdropW, targetBackdropH);

    if (!nextRot || !nextK1 || !nextK2 || !nextK3 || !nextOut) {
      this.destroyFbo(nextRot);
      this.destroyFbo(nextK1);
      this.destroyFbo(nextK2);
      this.destroyFbo(nextK3);
      this.destroyFbo(nextOut);
      return false;
    }

    this.destroyFbo(this.rotationFbo);
    this.destroyFbo(this.kawase1Fbo);
    this.destroyFbo(this.kawase2Fbo);
    this.destroyFbo(this.kawase3Fbo);
    this.destroyFbo(this.outputBlurFbo);
    // Destroy any stale ordinaryBlurFbo; it will re-allocate lazily only during mode transitions
    this.destroyFbo(this.ordinaryBlurFbo);
    this.ordinaryBlurFbo = null;

    this.rotationFbo = nextRot;
    this.kawase1Fbo = nextK1;
    this.kawase2Fbo = nextK2;
    this.kawase3Fbo = nextK3;
    this.outputBlurFbo = nextOut;
    this.backdropWidth = targetBackdropW;
    this.backdropHeight = targetBackdropH;
    return true;
  }

  private ensureOrdinaryBlurFbo(): FboTarget | null {
    if (
      this.ordinaryBlurFbo &&
      this.ordinaryBlurFbo.width === this.backdropWidth &&
      this.ordinaryBlurFbo.height === this.backdropHeight
    ) {
      return this.ordinaryBlurFbo;
    }
    this.destroyFbo(this.ordinaryBlurFbo);
    this.ordinaryBlurFbo = this.createFbo(this.backdropWidth, this.backdropHeight);
    return this.ordinaryBlurFbo;
  }

  /**
   * Bake the currently visible mid-transition blend (`mixPerceptual(prev, curr, rawMix)`)
   * into a standalone RGBA texture so rapid song skips never jump/flash back to an unblended cover.
   */
  private bakeCurrentBlendToTexture(rawMix: number): WebGLTexture | null {
    if (!this.previousArtworkTex || !this.currentArtworkTex) return null;
    const gl = this.gl;
    if (gl.isContextLost()) return null;

    const bakeW = Math.max(64, Math.min(300, this.artworkWidth || 256));
    const bakeH = Math.max(64, Math.min(300, this.artworkHeight || 256));

    const bakedTex = gl.createTexture();
    const tempFbo = gl.createFramebuffer();
    if (!bakedTex || !tempFbo) {
      if (bakedTex) gl.deleteTexture(bakedTex);
      if (tempFbo) gl.deleteFramebuffer(tempFbo);
      return null;
    }

    gl.bindTexture(gl.TEXTURE_2D, bakedTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      bakeW,
      bakeH,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null
    );

    gl.bindFramebuffer(gl.FRAMEBUFFER, tempFbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      bakedTex,
      0
    );

    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.deleteFramebuffer(tempFbo);
      gl.deleteTexture(bakedTex);
      return null;
    }

    gl.viewport(0, 0, bakeW, bakeH);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.currentArtworkTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.previousArtworkTex);

    gl.useProgram(this.artworkBlendProg.program);
    gl.uniform1i(this.artworkBlendProg.uniforms.u_source0, 0);
    gl.uniform1i(this.artworkBlendProg.uniforms.u_source1, 1);
    gl.uniform1f(this.artworkBlendProg.uniforms.u_transitionMix, rawMix);
    this.bindQuadAttribs(this.artworkBlendProg);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    this.unbindQuadAttribs(this.artworkBlendProg);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(tempFbo);

    return bakedTex;
  }

  public setArtwork(source: HTMLCanvasElement, options?: SetArtworkOptions): void {
    if (this.disposed || this.gl.isContextLost()) return;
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

    const immediate = Boolean(options?.immediate);
    const nowWall = performance.now() / 1000;

    if (immediate) {
      if (this.previousArtworkTex) gl.deleteTexture(this.previousArtworkTex);
      if (this.currentArtworkTex) gl.deleteTexture(this.currentArtworkTex);
      this.previousArtworkTex = null;
      this.currentArtworkTex = tex;
      this.artworkWidth = source.width || 256;
      this.artworkHeight = source.height || 256;
      this.isTransitioning = false;
      return;
    }

    // Rapid-skip anti-flash: if already mid-crossfade, bake current mixed frame as new previousArtworkTex
    if (this.isTransitioning && this.previousArtworkTex && this.currentArtworkTex) {
      const rawMix = Math.max(
        0,
        Math.min(1, (nowWall - this.transitionStartWallTime) / ARTWORK_TRANSITION_SECONDS)
      );

      if (rawMix > 0.008 && rawMix < 0.992) {
        const baked = this.bakeCurrentBlendToTexture(rawMix);
        if (baked) {
          gl.deleteTexture(this.previousArtworkTex);
          gl.deleteTexture(this.currentArtworkTex);
          this.previousArtworkTex = baked;
          this.currentArtworkTex = tex;
          this.artworkWidth = source.width || 256;
          this.artworkHeight = source.height || 256;
          this.isTransitioning = true;
          this.transitionStartWallTime = nowWall;
          return;
        }
      } else if (rawMix <= 0.008) {
        // Still essentially showing previousArtworkTex: keep it and only replace current target
        gl.deleteTexture(this.currentArtworkTex);
        this.currentArtworkTex = tex;
        this.artworkWidth = source.width || 256;
        this.artworkHeight = source.height || 256;
        this.isTransitioning = true;
        this.transitionStartWallTime = nowWall;
        return;
      }
    }

    if (this.previousArtworkTex) {
      gl.deleteTexture(this.previousArtworkTex);
    }
    this.previousArtworkTex = this.currentArtworkTex;
    this.currentArtworkTex = tex;
    this.artworkWidth = source.width || 256;
    this.artworkHeight = source.height || 256;

    if (this.previousArtworkTex) {
      this.isTransitioning = true;
      this.transitionStartWallTime = nowWall;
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
    if (prog.attribs.a_fromPos >= 0)
      gl.disableVertexAttribArray(prog.attribs.a_fromPos);
    if (prog.attribs.a_toPos >= 0)
      gl.disableVertexAttribArray(prog.attribs.a_toPos);
    if (prog.attribs.a_uv >= 0) gl.disableVertexAttribArray(prog.attribs.a_uv);
  }

  private runKawasePass(
    prog: ProgramBundle,
    src: FboTarget,
    dst: FboTarget,
    offset: number
  ): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.width, dst.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.texture);
    gl.uniform1i(prog.uniforms.u_source0, 0);
    gl.uniform2f(
      prog.uniforms.u_halfPixel,
      0.5 / Math.max(1, src.width),
      0.5 / Math.max(1, src.height)
    );
    gl.uniform1f(prog.uniforms.u_offset, offset);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  }

  private renderBackdrop(
    targetFbo: FboTarget,
    time: number,
    transitionMix: number,
    viewScaleX: number,
    viewScaleY: number,
    rotationScale: number,
    imageScale: number,
    kawaseOffset: number
  ): void {
    const gl = this.gl;
    const rotFbo = this.rotationFbo!;
    const k1 = this.kawase1Fbo!;
    const k2 = this.kawase2Fbo!;
    const k3 = this.kawase3Fbo!;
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

    // Unbind secondary texture unit before Kawase pyramid passes
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);

    // 2. 3-Level Dual-Kawase Downsample Pyramid (5 taps/pixel per down pass)
    const downOffset = Math.max(0.65, Math.min(2.75, kawaseOffset));
    gl.useProgram(this.kawaseDownProg.program);
    this.bindQuadAttribs(this.kawaseDownProg);
    this.runKawasePass(this.kawaseDownProg, rotFbo, k1, downOffset);
    this.runKawasePass(this.kawaseDownProg, k1, k2, downOffset * 1.05);
    this.runKawasePass(this.kawaseDownProg, k2, k3, downOffset * 1.1);
    this.unbindQuadAttribs(this.kawaseDownProg);

    // 3. 3-Level Dual-Kawase Upsample Pyramid (8 taps/pixel per up pass)
    const upOffset = Math.max(0.65, Math.min(2.6, kawaseOffset * 0.94));
    gl.useProgram(this.kawaseUpProg.program);
    this.bindQuadAttribs(this.kawaseUpProg);
    this.runKawasePass(this.kawaseUpProg, k3, k2, upOffset * 1.08);
    this.runKawasePass(this.kawaseUpProg, k2, k1, upOffset * 1.02);
    this.runKawasePass(this.kawaseUpProg, k1, targetFbo, upOffset);
    this.unbindQuadAttribs(this.kawaseUpProg);
  }

  public render(
    outputWidth: number,
    outputHeight: number,
    params: LyricifyRenderParams
  ): void {
    if (this.disposed || this.gl.isContextLost() || !this.currentArtworkTex) return;
    if (!this.ensureSurfaces(outputWidth, outputHeight, params.blurScale)) return;

    const gl = this.gl;
    const time = params.time;
    const wallTime = params.wallTime;

    // Resolve artwork crossfade progress on real wall-clock time (exact 0.55s even if throttled)
    let transitionMix = 1.0;
    if (this.isTransitioning && this.previousArtworkTex) {
      const p =
        (wallTime - this.transitionStartWallTime) / ARTWORK_TRANSITION_SECONDS;
      if (p >= 1.0) {
        this.isTransitioning = false;
        gl.deleteTexture(this.previousArtworkTex);
        this.previousArtworkTex = null;
        transitionMix = 1.0;
      } else {
        transitionMix = Math.max(0.0, Math.min(1.0, p));
      }
    }

    // Resolve lyrics mode mix transition on real wall-clock time (0.25s smooth morph)
    const desiredLyricsMix = params.isBehindLyrics ? 1.0 : 0.0;
    if (!this.lyricsModeInitialized) {
      this.lyricsModeInitialized = true;
      this.lyricsModeTarget = desiredLyricsMix;
      this.lyricsModeMix = desiredLyricsMix;
      this.lyricsModeFrom = desiredLyricsMix;
      this.lyricsModeTransitioning = false;
    } else if (desiredLyricsMix !== this.lyricsModeTarget) {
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
          this.lyricsModeFrom +
          (this.lyricsModeTarget - this.lyricsModeFrom) * eased;
      }
    }

    const aspect = this.outputWidth / Math.max(1, this.outputHeight);
    const viewScaleX =
      aspect >= 1.0 ? 1.0 : softViewAxisScale(1.0 / Math.max(1e-4, aspect));
    const viewScaleY = aspect >= 1.0 ? softViewAxisScale(aspect) : 1.0;

    const pinchTexScale = this.isVerticalMesh
      ? PORTRAIT_TEXTURE_SCALE
      : LANDSCAPE_TEXTURE_SCALE;
    const pinchTexOffset = (1.0 - pinchTexScale) * 0.5;

    // Calibrated Dual-Kawase radius preserving silky Apple Music fluid glow
    const currentBlurSigma =
      ORDINARY_BLUR_SIGMA +
      (LYRICS_BLUR_SIGMA - ORDINARY_BLUR_SIGMA) * this.lyricsModeMix;
    const normalizedSigma =
      (currentBlurSigma / GAUSSIAN_KERNEL_SIGMA) * Math.max(0.35, params.blurScale);
    const kawaseOffset = Math.max(0.65, Math.min(2.6, 0.85 + normalizedSigma * 0.68));

    // Lock u_rotationScale to constant 1.0 so u_time * u_rotationScale stays strictly monotonic
    // and C1-continuous without phase snap-back; bass speed gain is incrementally integrated into `time`.
    const constantRotationScale = 1.0;
    const lyricsImageScale = 1.0 + Math.max(0, Math.min(0.12, params.bassPulse));
    const needsOrdinary = this.lyricsModeMix < 0.9999;
    const needsLyrics = this.lyricsModeMix > 0.0001;

    let lyricsBackdropTex: WebGLTexture;
    let ordinaryBackdropTex: WebGLTexture;

    if (needsOrdinary && needsLyrics) {
      // Lazily allocate ordinaryBlurFbo only during the 0.25s lyricsModeMix transition
      const ordinaryFbo = this.ensureOrdinaryBlurFbo();
      this.ordinaryBlurLastUsedWallTime = wallTime;

      if (ordinaryFbo) {
        this.renderBackdrop(
          ordinaryFbo,
          time,
          transitionMix,
          viewScaleX,
          viewScaleY,
          constantRotationScale,
          1.0,
          kawaseOffset * 1.12
        );
        this.renderBackdrop(
          this.outputBlurFbo!,
          time,
          transitionMix,
          viewScaleX,
          viewScaleY,
          constantRotationScale,
          lyricsImageScale,
          kawaseOffset
        );
        ordinaryBackdropTex = ordinaryFbo.texture;
        lyricsBackdropTex = this.outputBlurFbo!.texture;
      } else {
        this.renderBackdrop(
          this.outputBlurFbo!,
          time,
          transitionMix,
          viewScaleX,
          viewScaleY,
          constantRotationScale,
          lyricsImageScale,
          kawaseOffset
        );
        lyricsBackdropTex = this.outputBlurFbo!.texture;
        ordinaryBackdropTex = lyricsBackdropTex;
      }
    } else {
      // Delayed release of ordinaryBlurFbo once mode transition has settled
      if (
        this.ordinaryBlurFbo &&
        wallTime - this.ordinaryBlurLastUsedWallTime >= ORDINARY_FBO_IDLE_RELEASE_SECONDS
      ) {
        this.destroyFbo(this.ordinaryBlurFbo);
        this.ordinaryBlurFbo = null;
      }

      this.renderBackdrop(
        this.outputBlurFbo!,
        time,
        transitionMix,
        viewScaleX,
        viewScaleY,
        constantRotationScale,
        needsLyrics ? lyricsImageScale : 1.0,
        kawaseOffset
      );
      lyricsBackdropTex = this.outputBlurFbo!.texture;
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
    const outputDitherStrength = this.supportsHalfFloatFbo ? 1.45 : 1.85;

    // 4a. Fullscreen treated backing layer (also guarantees zero gaps at warped mesh borders)
    gl.useProgram(this.fullscreenMatProg.program);
    gl.uniform1i(this.fullscreenMatProg.uniforms.u_source0, 0);
    gl.uniform1i(this.fullscreenMatProg.uniforms.u_source1, 1);
    gl.uniform1f(
      this.fullscreenMatProg.uniforms.u_blackScrimAlpha,
      params.blackScrimAlpha
    );
    gl.uniform1f(
      this.fullscreenMatProg.uniforms.u_outputDitherStrength,
      outputDitherStrength
    );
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
      gl.uniform1f(
        this.pinchMatProg.uniforms.u_blackScrimAlpha,
        params.blackScrimAlpha
      );
      gl.uniform1f(
        this.pinchMatProg.uniforms.u_outputDitherStrength,
        outputDitherStrength
      );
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

    this.releaseRenderTargets();

    if (!gl.isContextLost()) {
      if (this.currentArtworkTex) gl.deleteTexture(this.currentArtworkTex);
      if (this.previousArtworkTex) gl.deleteTexture(this.previousArtworkTex);

      gl.deleteBuffer(this.quadVbo);
      gl.deleteBuffer(this.quadIbo);
      gl.deleteBuffer(this.pinchVbo);
      gl.deleteBuffer(this.pinchIbo);

      gl.deleteProgram(this.artworkFillProg.program);
      gl.deleteProgram(this.artworkBlendProg.program);
      gl.deleteProgram(this.rotationProg.program);
      gl.deleteProgram(this.kawaseDownProg.program);
      gl.deleteProgram(this.kawaseUpProg.program);
      gl.deleteProgram(this.fullscreenMatProg.program);
      gl.deleteProgram(this.pinchMatProg.program);
    }

    this.currentArtworkTex = null;
    this.previousArtworkTex = null;
  }
}
