// Stylizer — composite pass ported line-for-line from the Unity plugin's
// GaussianComposite.shader, same effect order: halftone → RGB ghost → grading.
// (Per-splat comic dots + baked color groups are the next phase; the halftone
// runs with palette-snap off until the groups land.)
import * as pc from 'playcanvas';

const FS = /* glsl */ `
uniform sampler2D uColorBuffer;
uniform vec2 uResolution;

uniform float uOn;
uniform float uExposure, uContrast, uSaturation, uVibrance, uHue, uTemp;

uniform float uRgbOn, uRgbStr;
uniform vec2 uRgbDir;              // pixels
uniform vec3 uRgbA, uRgbB;

uniform float uHtOn, uHtScale, uHtSnap;
uniform vec2 uHtDir;               // (cos a, sin a)
uniform vec3 uHtPaper;
uniform vec3 uPalette[18];
uniform float uGroupCount;

varying vec2 vUv0;

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

// SnapToGroupPalette — same weighted nearest-colour rule as the VR shaders
vec3 snapToPalette(vec3 c, float amount) {
  if (amount <= 0.001 || uGroupCount < 0.5) return c;
  vec3 best = c;
  float bd = 1e9;
  for (int i = 0; i < 18; i++) {
    if (float(i) >= uGroupCount) break;
    vec3 d = c - uPalette[i];
    float dist = dot(d * vec3(0.6, 1.0, 0.8), d);
    if (dist < bd) { bd = dist; best = uPalette[i]; }
  }
  return mix(c, best, amount);
}

vec3 stylizeGrade(vec3 c) {
  c *= exp2(uExposure);
  c = (c - 0.5) * uContrast + 0.5;
  c += vec3(uTemp, 0.0, -uTemp) * 0.15;
  float l = luma(clamp(c, 0.0, 1.0));
  float sat = uSaturation + uVibrance * (1.0 - abs(2.0 * l - 1.0));
  c = mix(vec3(l), clamp(c, 0.0, 1.0), sat);
  float cs = cos(uHue), sn = sin(uHue);
  vec3 k = vec3(0.57735);
  c = c * cs + cross(k, c) * sn + k * dot(k, c) * (1.0 - cs);
  return clamp(c, 0.0, 1.0);
}

// Warhol/Ben-Day screen — tone-preserving coverage (the printing math):
// choose ink area so a*ink + (1-a)*paper averages back to the original tone.
vec3 stylizeHalftone(vec2 px, vec3 center) {
  float cell = max(uHtScale, 2.0);
  vec2 rp = vec2(uHtDir.x * px.x - uHtDir.y * px.y,
                 uHtDir.y * px.x + uHtDir.x * px.y);
  vec2 cCtr = (floor(rp / cell) + 0.5) * cell;
  vec2 cPx = vec2(uHtDir.x * cCtr.x + uHtDir.y * cCtr.y,
                 -uHtDir.y * cCtr.x + uHtDir.x * cCtr.y);
  vec3 tone = texture2D(uColorBuffer, clamp(cPx / uResolution, 0.0, 1.0)).rgb;

  float Lt = luma(tone);
  vec3 inks = snapToPalette(tone, uHtSnap);
  float Li = luma(inks);
  float Lp = luma(uHtPaper);
  if (Li > Lt) { inks *= Lt / max(Li, 1e-4); Li = Lt; }
  float a = clamp((Lp - Lt) / max(Lp - Li, 1e-4), 0.0, 1.0);
  float radius = cell * sqrt(a / 3.14159265);
  float dist = length(rp - cCtr);
  float dotAA = 1.0 - smoothstep(radius - 1.0, radius + 1.0, dist);
  return mix(uHtPaper, inks, dotAA);
}

void main() {
  vec4 col = texture2D(uColorBuffer, vUv0);
  if (uOn > 0.5) {
    vec2 px = vUv0 * uResolution;

    if (uHtOn > 0.5) col.rgb = stylizeHalftone(px, col.rgb);

    if (uRgbOn > 0.5) {
      // edge-masked ghosting: flat areas keep their colour — tinted ghosts only
      // appear where the shifted samples are BRIGHTER (signed, like the VR build)
      vec3 sa = texture2D(uColorBuffer, vUv0 + uRgbDir / uResolution).rgb;
      vec3 sb = texture2D(uColorBuffer, vUv0 - uRgbDir / uResolution).rgb;
      float baseL = luma(col.rgb);
      float da = clamp((luma(sa) - baseL) * 2.0, 0.0, 1.0);
      float db = clamp((luma(sb) - baseL) * 2.0, 0.0, 1.0);
      col.rgb = clamp(col.rgb + (uRgbA * da + uRgbB * db) * clamp(uRgbStr, 0.0, 1.0), 0.0, 1.0);
    }

    col.rgb = stylizeGrade(col.rgb);
  }
  gl_FragColor = col;
}
`;

// defaults mirror ComicSettings / GradingSettings
export const DEFAULTS = {
  uOn: 0,
  uExposure: 0, uContrast: 1.05, uSaturation: 1.15, uVibrance: 0, uHue: 0, uTemp: 0.1,
  uRgbOn: 0, uRgbStr: 0.8, rgbDistance: 8, rgbAngle: 0, rgbHue: 335,
  uHtOn: 0, uHtScale: 9, htAngle: 15, uHtSnap: 0.8,
};

// SplatStyleApplier.ApplyPreset, verbatim (both presets ship with ghost+halftone off)
export const PRESETS = {
  neon: { uOn: 1, uExposure: 0.1, uContrast: 1.15, uSaturation: 1.85, uVibrance: 0.6, uHue: 0, uTemp: 0, uRgbOn: 0, uHtOn: 0 },
  noir: { uOn: 1, uExposure: -0.15, uContrast: 1.3, uSaturation: 0.12, uVibrance: 0, uHue: 0, uTemp: -0.05, uRgbOn: 0, uHtOn: 0 },
};

class CompositeEffect extends pc.PostEffect {
  constructor(device) {
    super(device);
    this.shader = pc.ShaderUtils.createShader(device, {
      uniqueName: 'ReVisionStylize',
      attributes: { aPosition: pc.SEMANTIC_POSITION },
      vertexGLSL: pc.PostEffect.quadVertexShader,
      fragmentGLSL: FS,
    });
    this.u = { ...DEFAULTS };
  }

  render(inputTarget, outputTarget) {
    const scope = this.device.scope;
    scope.resolve('uColorBuffer').setValue(inputTarget.colorBuffer);
    scope.resolve('uResolution').setValue([inputTarget.width, inputTarget.height]);

    const u = this.u;
    const rgbRad = (u.rgbAngle * Math.PI) / 180;
    const htRad = (u.htAngle * Math.PI) / 180;
    const ghostHue = (u.rgbHue * Math.PI) / 180;

    scope.resolve('uOn').setValue(u.uOn);
    for (const k of ['uExposure', 'uContrast', 'uSaturation', 'uVibrance', 'uTemp']) scope.resolve(k).setValue(u[k]);
    scope.resolve('uHue').setValue((u.uHue * Math.PI) / 180);

    scope.resolve('uRgbOn').setValue(u.uRgbOn);
    scope.resolve('uRgbStr').setValue(u.uRgbStr);
    scope.resolve('uRgbDir').setValue([Math.cos(rgbRad) * u.rgbDistance, Math.sin(rgbRad) * u.rgbDistance]);
    scope.resolve('uRgbA').setValue(hsv(u.rgbHue / 360, 1, 1));
    scope.resolve('uRgbB').setValue(hsv(((u.rgbHue + 180) % 360) / 360, 0.9, 1));

    scope.resolve('uHtOn').setValue(u.uHtOn);
    scope.resolve('uHtScale').setValue(u.uHtScale);
    scope.resolve('uHtSnap').setValue(u.uHtSnap);
    scope.resolve('uHtDir').setValue([Math.cos(htRad), Math.sin(htRad)]);
    scope.resolve('uHtPaper').setValue([1, 1, 1]);
    scope.resolve('uGroupCount').setValue(this.groupCount ?? 0);
    scope.resolve('uPalette[0]').setValue(this.paletteFlat ?? new Float32Array(54));

    this.drawQuad(outputTarget, this.shader);
  }
}

function hsv(h, s, v) {
  const c = new pc.Color();
  c.fromHsv ? c.fromHsv(h, s, v) : null;
  if (!c.fromHsv) {
    const i = Math.floor(h * 6), f = h * 6 - i;
    const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    const rgb = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
    return rgb;
  }
  return [c.r, c.g, c.b];
}

export class Stylizer {
  constructor(app, cameraEntity) {
    this.effect = new CompositeEffect(app.graphicsDevice);
    cameraEntity.camera.postEffects.addEffect(this.effect);
    this.onChange = null;   // UI sync callback
  }

  setPalette(list) {
    const flat = new Float32Array(54);
    (list ?? []).forEach((c, i) => { flat[i * 3] = c[0]; flat[i * 3 + 1] = c[1]; flat[i * 3 + 2] = c[2]; });
    this.effect.paletteFlat = flat;
    this.effect.groupCount = list ? list.length : 0;
  }

  get params() { return this.effect.u; }

  set(key, value) {
    this.effect.u[key] = value;
    if (this.effect.u.uOn === 0 && key !== 'uOn') this.effect.u.uOn = 1;   // edits imply style on
  }

  applyPreset(name) {
    const p = PRESETS[name];
    if (!p) return;
    Object.assign(this.effect.u, p);
    this.onChange?.();
  }

  off() {
    this.effect.u.uOn = 0;
    this.onChange?.();
  }
}
