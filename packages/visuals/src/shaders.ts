/** GLSL ES 3.00 sources (WebGL2 and expo-gl GLES3). */

export const FULLSCREEN_VS = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const COMMON = `
precision highp float;
float hash(float n) { return fract(sin(n) * 43758.5453123); }
float hash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2(1, 0)), u.x), mix(hash2(i + vec2(0, 1)), hash2(i + vec2(1, 1)), u.x), u.y);
}
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
vec3 hueRotate(vec3 c, float turns) {
  float a = turns * 6.2831853;
  const vec3 k = vec3(0.57735);
  float ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
`;

/** Background pass: generated pattern, or the user's image/video/camera with "cover" fit. */
export const BACKGROUND_FS = `#version 300 es
${COMMON}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTex;
uniform int uMode;        // 0 texture, 1 plasma, 2 gradient, 3 tunnel, 4 nebula
uniform vec2 uRes;        // render size
uniform vec2 uTexSize;    // background texture size
uniform float uT;         // motion time (seconds x speed)
uniform float uKeyHue;
uniform float uBass;

void main() {
  vec2 uv = vUv;
  float aspect = uRes.x / uRes.y;
  if (uMode == 0) {
    float ta = uTexSize.x / max(uTexSize.y, 1.0);
    vec2 s = aspect > ta ? vec2(1.0, ta / aspect) : vec2(aspect / ta, 1.0);
    vec2 t = (uv - 0.5) * s + 0.5;
    outColor = vec4(texture(uTex, vec2(t.x, 1.0 - t.y)).rgb, 1.0);
    return;
  }
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  vec3 col;
  if (uMode == 1) {
    float v = sin(p.x * 6.0 + uT) + sin(p.y * 5.0 - uT * 1.3) + sin((p.x + p.y) * 4.0 + uT * 0.7) + sin(length(p) * 9.0 - uT * 2.0);
    col = hsv2rgb(vec3(uKeyHue + v * 0.08 + 0.05 * sin(uT * 0.2), 0.75, 0.55 + 0.35 * sin(v * 1.5)));
  } else if (uMode == 2) {
    float g = 0.5 + 0.5 * sin(p.x * 2.0 + p.y * 1.5 + uT * 0.5);
    col = mix(hsv2rgb(vec3(uKeyHue, 0.8, 0.25)), hsv2rgb(vec3(uKeyHue + 0.12, 0.7, 0.85)), g);
  } else if (uMode == 3) {
    float a = atan(p.y, p.x) / 6.2831853;
    float r = length(p) + 1e-3;
    float z = 0.3 / r + uT * 0.6;
    float rings = 0.5 + 0.5 * sin(z * 12.0);
    float spokes = 0.5 + 0.5 * sin(a * 6.2831853 * 8.0 + uT);
    col = hsv2rgb(vec3(uKeyHue + z * 0.02, 0.8, rings * mix(0.6, 1.0, spokes))) * smoothstep(0.0, 0.35, r);
  } else {
    float n = noise(p * 3.0 + uT * 0.2) * 0.6 + noise(p * 7.0 - uT * 0.3) * 0.3 + noise(p * 15.0 + uT * 0.5) * 0.1;
    col = hsv2rgb(vec3(uKeyHue + n * 0.25, 0.7, pow(n, 1.6) * (1.1 + uBass * 0.6)));
  }
  outColor = vec4(col, 1.0);
}`;

/** Effect chain: distortions -> feedback -> colour. One pass, ~40 texture reads worst case. */
export const EFFECTS_FS = `#version 300 es
${COMMON}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uBg;
uniform sampler2D uPrev;
uniform vec2 uRes;
uniform float uTime, uT, uKeyHue;
uniform float uBrightness, uHueAmount, uHue, uSaturation, uPosterize, uSolarize, uBleach, uFlash;
uniform float uZoom, uRotate, uShake, uWobble, uMelt, uBulge, uDisplace, uKaleido;
uniform float uRgb, uSlices, uGlitch, uGlow, uGrain, uFeedback;

vec2 mirror(vec2 uv) { return 1.0 - abs(1.0 - mod(uv, 2.0)); }

vec2 distort(vec2 uv) {
  float aspect = uRes.x / uRes.y;
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  if (uKaleido > 0.01) {
    float seg = floor(2.0 + uKaleido * 10.0);
    float s = 6.2831853 / seg;
    float a = mod(atan(p.y, p.x) + uT * 0.1, s);
    a = abs(a - s * 0.5);
    p = vec2(cos(a), sin(a)) * length(p);
  }
  float ang = uRotate * 3.1415927;
  p = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * p;
  p /= 1.0 + uZoom * 1.5;
  float r = length(p);
  p *= 1.0 - uBulge * 0.7 * (1.0 - smoothstep(0.0, 0.9, r));
  uv = p / vec2(aspect, 1.0) + 0.5;
  uv += uWobble * 0.035 * vec2(sin(uv.y * 11.0 + uT * 3.0), cos(uv.x * 9.0 + uT * 2.4));
  uv.y += uMelt * 0.25 * pow(noise(vec2(uv.x * 9.0, uT * 0.3)), 2.0);
  float shakeT = floor(uTime * 30.0);
  uv += uShake * 0.05 * (vec2(hash(shakeT), hash(shakeT + 7.1)) - 0.5);
  float sliceT = floor(uTime * 12.0);
  float row = floor(uv.y * 24.0);
  uv.x += uSlices * 0.2 * (hash(row + sliceT) - 0.5) * step(0.45, hash(row * 3.1 + sliceT));
  if (uGlitch > 0.01) {
    vec2 blk = floor(uv * vec2(16.0, 9.0));
    float g = hash2(blk + floor(uTime * 20.0));
    if (g < uGlitch * 0.3) uv += (vec2(hash(g * 91.0), hash(g * 57.0)) - 0.5) * 0.25 * uGlitch;
  }
  if (uDisplace > 0.01) {
    float l = luma(texture(uBg, mirror(uv)).rgb);
    uv += (l - 0.5) * uDisplace * 0.12 * vec2(1.0, -0.6);
  }
  return mirror(uv);
}

void main() {
  vec2 uv = distort(vUv);
  vec2 off = vec2(uRgb * 0.025, uRgb * 0.004);
  vec3 col = vec3(texture(uBg, mirror(uv + off)).r, texture(uBg, uv).g, texture(uBg, mirror(uv - off)).b);

  if (uGlow > 0.01) {
    vec3 acc = vec3(0.0);
    float rad = 0.012;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.7853982;
      vec3 s = texture(uBg, mirror(uv + vec2(cos(a), sin(a)) * rad * vec2(uRes.y / uRes.x, 1.0))).rgb;
      acc += max(s - 0.55, 0.0);
    }
    col += acc * 0.25 * uGlow * 2.5;
  }

  if (uFeedback > 0.01) {
    vec2 fuv = (vUv - 0.5) * 0.985 + 0.5;
    vec3 prev = texture(uPrev, fuv).rgb * 0.96;
    col = mix(col, max(col, prev), clamp(uFeedback * 1.2, 0.0, 1.0));
    col = mix(col, prev, uFeedback * 0.35);
  }

  col = hueRotate(col, (uKeyHue + uHue) * uHueAmount + uHue * (1.0 - uHueAmount));
  float l = luma(col);
  col = mix(vec3(l), col, uSaturation * 2.0);
  if (uPosterize > 0.01) {
    float levels = mix(24.0, 3.0, uPosterize);
    col = floor(col * levels + 0.5) / levels;
  }
  col = mix(col, 1.0 - col, uSolarize * smoothstep(0.45, 0.6, l));
  col = mix(col, vec3(l) * 1.25 + 0.12, uBleach);
  col += (hash2(vUv * uRes + fract(uTime) * 100.0) - 0.5) * uGrain * 0.45;
  col *= uBrightness;
  col = mix(col, vec3(1.0), uFlash);
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

/** Copies a texture to the current framebuffer, letterboxed into the viewport. */
export const PRESENT_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uTex;
uniform vec2 uScale;
uniform float uFlipY;
void main() {
  vec2 uv = (vUv - 0.5) / uScale + 0.5;
  if (uFlipY > 0.5) uv.y = 1.0 - uv.y;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  outColor = vec4(texture(uTex, uv).rgb, 1.0);
}`;
