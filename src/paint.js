// Per-splat styling — ports of the Unity plugin's RenderStylizedSplats.shader
// modes via PlayCanvas's gsplat modify hooks (legacy pipeline):
//   mode 1 (paint):  brush-stroke splats — size/elongation, bristles, paint grade
//   mode 2 (dots):   comic dot splats — SDF shapes, size jitter, palette blend
// Color groups arrive as a baked k-means palette; group matching is
// nearest-palette-color, the same rule the Unity composite uses.
import * as pc from 'playcanvas';

const MAX_GROUPS = 18;

const VS_CHUNK = /* glsl */ `
uniform float uSplatMode;          // 0 off, 1 paint, 2 dots
uniform float uBrushSize;
uniform float uStrokeElongate;
uniform float uPaintSat;
uniform float uPaintLevels;
uniform float uColorVariation;
uniform float uDotMinSize;
uniform float uDotMaxSize;
uniform vec3 uPalette[${MAX_GROUPS}];
uniform float uGroupCount;

float styleHash(vec3 p) {
  return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
}

vec3 nearestGroupVS(vec3 c) {
  vec3 best = c;
  float bd = 1e9;
  for (int i = 0; i < ${MAX_GROUPS}; i++) {
    if (float(i) >= uGroupCount) break;
    vec3 d = c - uPalette[i];
    float dist = dot(d * vec3(0.6, 1.0, 0.8), d);
    if (dist < bd) { bd = dist; best = uPalette[i]; }
  }
  return best;
}

void modifySplatCenter(inout vec3 center) {
}

void modifySplatRotationScale(vec3 originalCenter, vec3 modifiedCenter, inout vec4 rotation, inout vec3 scale) {
  if (uSplatMode > 1.5) {
    // comic dots: per-splat size jitter (Unity adds group-consistent jitter via ids)
    float rnd = styleHash(originalCenter);
    scale *= mix(uDotMinSize, uDotMaxSize, rnd) * 1.6;
  } else if (uSplatMode > 0.5) {
    scale *= uBrushSize;
    // stroke: stretch the splat's dominant axis
    if (scale.x >= scale.y && scale.x >= scale.z) scale.x *= uStrokeElongate;
    else if (scale.y >= scale.z) scale.y *= uStrokeElongate;
    else scale.z *= uStrokeElongate;
  }
}

void modifySplatColor(vec3 center, inout vec4 color) {
  if (uSplatMode > 0.5 && uSplatMode < 1.5) {
    // ApplyPaintGrade, verbatim
    float l = dot(color.rgb, vec3(0.299, 0.587, 0.114));
    color.rgb = mix(vec3(l), color.rgb, uPaintSat);
    if (uPaintLevels >= 1.0) {
      vec3 q = floor(color.rgb * uPaintLevels + 0.5) / uPaintLevels;
      color.rgb = mix(color.rgb, q, 0.6);
    }
    float warm = (styleHash(center) - 0.5) * 2.0 * uColorVariation;
    color.r = clamp(color.r + warm * 0.06, 0.0, 1.0);
    color.b = clamp(color.b - warm * 0.06, 0.0, 1.0);
    // watercolor is always painted from the room's colour-group palette
    if (uGroupCount > 0.5)
      color.rgb = nearestGroupVS(color.rgb);
  }
}
`;

const PS_CHUNK = /* glsl */ `
uniform float uSplatMode;
uniform float uBristleStrength;
uniform float uBristleFreq;
uniform float uDotShape;           // 0 circle, 1 square, 2 rounded, 3 diamond
uniform float uDotSoftness;
uniform float uDotOpacity;
uniform float uDotBlend;
uniform vec3 uPalette[${MAX_GROUPS}];
uniform float uGroupCount;

const float EXP4_S = 0.01831563889;
float gaussAlpha(float A) { return (exp(A * -4.0) - EXP4_S) / (1.0 - EXP4_S); }

vec3 nearestGroup(vec3 c) {
  vec3 best = c;
  float bd = 1e9;
  for (int i = 0; i < ${MAX_GROUPS}; i++) {
    if (float(i) >= uGroupCount) break;
    vec3 d = c - uPalette[i];
    float dist = dot(d * vec3(0.6, 1.0, 0.8), d);
    if (dist < bd) { bd = dist; best = uPalette[i]; }
  }
  return best;
}

float dotSdf(vec2 p) {
  const float outerR = 0.85;
  vec2 q = abs(p);
  if (uDotShape > 2.5) return q.x + q.y - outerR;                    // diamond
  if (uDotShape > 1.5) {                                             // rounded square
    float corner = 0.45 * outerR;
    vec2 d = q - (outerR - corner);
    return length(max(d, vec2(0.0))) + min(max(d.x, d.y), 0.0) - corner;
  }
  if (uDotShape > 0.5) return max(q.x, q.y) - outerR;                // square
  return length(q) - outerR;                                         // circle
}

void modifySplatColor(vec2 gaussianUV, inout vec4 color) {
  if (uSplatMode > 1.5) {
    // recover the source alpha the engine multiplied in, swap gaussian for the SDF
    float A = dot(gaussianUV, gaussianUV);
    float g = max(gaussAlpha(A), 1e-3);
    float src = clamp(color.a / g, 0.0, 1.0);
    float sd = dotSdf(gaussianUV);
    float fade = max(0.85 * clamp(uDotSoftness, 0.0, 1.0), 0.02);
    float alpha = 1.0 - smoothstep(-fade, 0.0, sd);
    color.a = alpha * clamp(src * 2.0, 0.0, 1.0) * clamp(uDotOpacity, 0.0, 1.0);
    // palette snap — nearest-colour grouping, same rule as the VR composite
    if (uGroupCount > 0.5) color.rgb = mix(color.rgb, nearestGroup(color.rgb), uDotBlend);
  } else if (uSplatMode > 0.5) {
    float g = exp(-dot(gaussianUV, gaussianUV) * 4.0);
    float phase = fract(sin(dot(color.rgb, vec3(12.9898, 78.233, 37.719))) * 43758.5453) * 6.2831853;
    float streak = 0.5 + 0.5 * sin(gaussianUV.x * uBristleFreq * 2.0 + phase);
    float bristle = mix(1.0, streak, uBristleStrength);
    color.a *= mix(1.0, bristle, smoothstep(0.02, 0.2, g));
  }
}
`;

// PainterlySettings + ComicSettings defaults
export const PAINT_DEFAULTS = {
  uSplatMode: 0,
  uBrushSize: 1.4,
  uStrokeElongate: 1.6,
  uBristleStrength: 0.5,
  uBristleFreq: 7,
  uPaintSat: 1.25,
  uPaintLevels: 6,
  uColorVariation: 0.35,
  uDotMinSize: 0.25,
  uDotMaxSize: 0.9,
  uDotShape: 0,
  uDotSoftness: 0.12,
  uDotOpacity: 1,
  uDotBlend: 0.85,
  uGroupCount: 0,
};

export class Paint {
  constructor() {
    this.params = { ...PAINT_DEFAULTS };
    this.material = null;
    this.palette = null;    // { p18: [[r,g,b]..], p12: [...] }
    this.groupCount = 18;
  }

  attach(splatEntity) {
    const mat = splatEntity.gsplat?.material;
    if (!mat) { console.warn('[style] no gsplat material'); return; }
    this.material = mat;
    const chunks = mat.getShaderChunks?.(pc.SHADERLANGUAGE_GLSL) ?? mat.shaderChunks?.glsl;
    if (!chunks) { console.warn('[style] no chunk API'); return; }
    chunks.set('gsplatModifyVS', VS_CHUNK);
    chunks.set('gsplatModifyPS', PS_CHUNK);
    this.push();
    mat.update?.();
  }

  setPalette(paletteJson) {
    this.palette = paletteJson;
    this.setGroupCount(this.groupCount);
  }

  setGroupCount(count) {
    this.groupCount = count;
    const list = this.palette ? (count >= 15 ? this.palette.p18 : this.palette.p12) : null;
    if (!list) { this.params.uGroupCount = 0; this.push(); return; }
    const flat = new Float32Array(MAX_GROUPS * 3);
    list.forEach((c, i) => { flat[i * 3] = c[0]; flat[i * 3 + 1] = c[1]; flat[i * 3 + 2] = c[2]; });
    this.params.uGroupCount = list.length;
    this.paletteFlat = flat;
    this.push();
  }

  push() {
    if (!this.material) return;
    for (const [k, v] of Object.entries(this.params)) this.material.setParameter(k, v);
    if (this.paletteFlat) this.material.setParameter('uPalette[0]', this.paletteFlat);
  }

  set(key, value) {
    this.params[key] = value;
    this.push();
  }
}
