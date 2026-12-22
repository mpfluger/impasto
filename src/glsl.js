// Shared GLSL. Every scene material writes two render targets:
//   location 0: colour (rgb) + material id (a; +0.5 = "no outline")
//   location 1: screen-space brush direction (xy) + two world-anchored stroke seeds (zw)
//   location 2: the stroke this pixel belongs to: offset to its centre in pixels (xy), a hash (z),
//               and the brush width in pixels (w). Stroke centres are scattered in world space,
//               so every stroke stays put on the surface it was painted on.
import { HORIZON_N, VIEW } from './world.js';

export const NLAMPS = 10;
export const NV = 13;  // sky vortices: the painting's three, and more scattered over the rest of the sky
export const NS = 64;  // the eleven stars of the painting, and more scattered over the rest of the sky

export const NOISE = /* glsl */ `
float hash13(vec3 p3){ p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise3(vec3 p){
  vec3 i = floor(p); vec3 f = fract(p); vec3 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), u.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), u.x), u.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), u.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), u.x), u.y), u.z);
}
vec3 mod289(vec3 x){ return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x){ return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x){ return mod289(((x * 34.0) + 10.0) * x); }
vec4 taylorInvSqrt(vec4 r){ return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.5 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
  m = m * m;
  return 105.0 * dot(m * m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}
float fbm3(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++){ s += a * snoise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s; }
`;

export const UNIFORMS = /* glsl */ `
#define NLAMPS ${NLAMPS}
uniform float uTime;
uniform float uDream;
// How far things move in a dream: as deep as the dream up to the full dream, and beyond it growing only
// slowly (a quarter as fast), so a deep dream drifts further in colour without the hills and the picture
// heaving and wobbling three times as far. (As main.js's dreamMove, which sets the dream's clock.)
float dreamMove(){ return uDream <= 1.0 ? uDream : 1.0 + (uDream - 1.0) * 0.25; }
uniform float uNight;
uniform float uDay;
uniform vec3 uLightDir;
uniform vec3 uLightCol;
uniform vec3 uAmbSky;
uniform vec3 uAmbGround;
uniform vec3 uShadowTint;
uniform vec3 uFogCol;
uniform float uStrokeWorld;
uniform vec3 uPlayer;
// The skyline all round where you stand (see horizonAt in world.js): at bearing a (looking along (sin a,
// cos a)), the land's height as an angle (ch 0), or one range of hills' alone (ch 1 to 3)
uniform highp sampler2D tHorizon;
// (the channel picked by a one-hot vec4, not a dynamic index: indexed by a variable, ANGLE's code for it
// cost the land some 7 ms a frame)
float horizonAt(float a, vec4 ch){
  float x = fract(a / 6.2831853 + 0.5) * ${HORIZON_N}.0 - 0.5, i = floor(x);
  int i0 = (int(i) + ${HORIZON_N}) % ${HORIZON_N}, i1 = (i0 + 1) % ${HORIZON_N};
  return dot(mix(texelFetch(tHorizon, ivec2(i0, 0), 0), texelFetch(tHorizon, ivec2(i1, 0), 0), x - i), ch);
}
// the way along that skyline at direction d (from where you stand), rising and falling with it
vec3 skylineTangent(vec3 d, vec4 ch){
  float a = atan(d.x, d.z), e = asin(clamp(d.y, -1.0, 1.0));
  float slope = (horizonAt(a + 0.012, ch) - horizonAt(a - 0.012, ch)) / 0.024;
  vec3 east = vec3(cos(a), 0.0, -sin(a)), up = vec3(-sin(e) * sin(a), cos(e), -sin(e) * cos(a));
  return normalize(east * cos(e) + up * slope);
}
uniform vec2 uWind;
uniform vec3 uLamps[NLAMPS];
uniform float uLampAmt;
uniform vec3 uLampCol;
uniform float uWindowAmt;

// ---- in a dream, the sky is painted live ----
// About half the sky strokes are repainted in place, each every 1-2 minutes at its own moment. Between repaints it
// keeps exactly the colour the sky had when it was laid; when its turn comes a new stroke, with a new
// shape and the newer colours of the turning swirl, is dragged in over it.
float repaintPeriod(float h){ return fract(h * 5.71) < 0.45 ? 1e6 : 60.0 + 60.0 * fract(h * 17.31); } // about half never repaint
float repaintEpoch(float h, float t){ float P = repaintPeriod(h); return floor((t + h * P) / P); }
float repaintStart(float h, float e){ float P = repaintPeriod(h); return P > 1e5 ? 0.0 : e * P - h * P; }

// ---- stroke centres (shared by vertex and fragment shaders) ----
// Nearest of the jittered points in the 2x2x2 cells around q, and its hash.
vec4 nearestCentre(vec3 q){
  vec3 b = floor(q - 0.5);
  float best = 1e9; vec4 r = vec4(0.0);
  for (int i = 0; i < 8; i++){
    vec3 c = b + vec3(float(i & 1), float((i >> 1) & 1), float(i >> 2));
    float hc = hash13(c);
    vec3 fp = c + 0.15 + 0.7 * fract(hc * vec3(1.0, 37.93, 413.31) + vec3(0.0, 0.31, 0.67));
    vec3 dd = fp - q; float d = dot(dd, dd);
    if (d < best){ best = d; r = vec4(fp, fract(hc * 911.71 + 0.123)); }
  }
  return r;
}
// Stroke centres live on a world-space grid whose size follows distance, so strokes keep
// roughly the same size on screen; between two sizes the choice is dithered cell by cell,
// so strokes are swapped one at a time rather than in a visible band.
// Each cell makes that choice once, from how far its middle lies, never pixel by pixel: decided at
// each pixel's own distance, the line between the two sizes ran through the cells and swept over a
// near wall as you walked toward it, breaking its strokes into flickering fragments.
// (rest: where the point lies on the grid; wp: where it is now; dist: its distance, times the caller's factor)
float strokeScale(vec3 rest, vec3 wp, float dist){
  float lod = log2(max(dist * uStrokeWorld, 1e-4));
  float l0 = floor(lod);
  float s = exp2(l0);
  vec3 cell = floor(rest / s);
  float k = dist / max(length(cameraPosition - wp), 1e-4);
  vec3 mid = (cell + 0.5) * s + (wp - rest);
  float t = clamp(log2(max(length(cameraPosition - mid) * k * uStrokeWorld, 1e-4)) - l0, 0.0, 1.0);
  return hash13(cell + 0.37) < t ? s * 2.0 : s;
}
vec4 strokeCentre(vec3 rest, vec3 wp, float dist, out float s){
  s = strokeScale(rest, wp, dist);
  vec4 c = nearestCentre(rest / s);
  return vec4(c.xyz * s, fract(c.w + s * 0.137));
}
`;

export const FRAG = /* glsl */ `
layout(location = 1) out highp vec4 gFlow;
layout(location = 2) out highp vec4 gStroke;
uniform float uPxScale;
vec4 gS = vec4(0.0); // set by strokeCell / strokeCellDir, written by writeOut

float lum(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }

// Project a world-space tangent to a screen-space direction (pixel units, y up).
vec2 screenDir(vec3 wp, vec3 wt){
  vec3 p = (viewMatrix * vec4(wp, 1.0)).xyz;
  vec3 t = (viewMatrix * vec4(wt, 0.0)).xyz;
  vec2 d = t.xy * (-p.z) + p.xy * t.z;
  float l = length(d);
  return l > 1e-6 ? d / l : vec2(1.0, 0.0);
}

vec2 toScreen(vec3 v){ return v.xy / max(-v.z, 1e-3) * uPxScale; }
// The stroke a surface point belongs to, from its centre (world), hash and cell size.
void strokeFromCentre(vec3 cw, float h, float s, vec3 wp){
  vec3 vc = (viewMatrix * vec4(cw, 1.0)).xyz, vp = (viewMatrix * vec4(wp, 1.0)).xyz;
  gS = vec4(toScreen(vc) - toScreen(vp), h, s * uPxScale / max(-vp.z, 1e-3));
}
void strokeCell(vec3 wp, float dist){
  float s; vec4 c = strokeCentre(wp, wp, dist, s);
  strokeFromCentre(c.xyz, c.w, s, wp);
}
// For things that move (trees swaying, hills heaving in a dream): strokes are chosen on the resting
// shape and carried along with it, so they sway with the tree instead of crawling over it.
void strokeCellMoved(vec3 rest, vec3 wp, float dist){
  float s; vec4 c = strokeCentre(rest, wp, dist, s);
  strokeFromCentre(c.xyz + (wp - rest), c.w, s, wp);
}
// Long strokes laid side by side, as in the painting: the centres' lattice is stretched k times along the
// strokes' direction T, so each stroke can be k times as long as it is wide without lying over a heap of
// others (when they did, only scraps of each showed, like dabs). T is taken to the nearest of a few fixed
// directions, so the lattice never swims as T turns; strokes break off where it changes, as a painter's do.
void strokeCellAlong(vec3 rest, vec3 wp, float dist, vec3 T, float k){
  float s = strokeScale(rest, wp, dist);
  vec3 Tq = normalize(floor(T * 1.5 + 0.5) + vec3(1e-4, 0.0, 0.0));
  vec3 p = rest / s;
  vec4 c = nearestCentre(p - Tq * dot(p, Tq) * (1.0 - 1.0 / k));
  vec3 cp = c.xyz + Tq * dot(c.xyz, Tq) * (k - 1.0);
  strokeFromCentre(cp * s + (wp - rest), fract(c.w + s * 0.137 + dot(Tq, vec3(0.13, 0.29, 0.53))), s, wp);
}
// The same for things at infinity (the sky): centres scattered over the sphere of directions.
void strokeCellDir(vec3 d, float F){
  vec4 c = nearestCentre(d * F);
  vec3 vc = (viewMatrix * vec4(c.xyz / F, 0.0)).xyz, vp = (viewMatrix * vec4(d, 0.0)).xyz;
  gS = vec4(toScreen(vc) - toScreen(vp), floor(c.w * 1024.0) / 1024.0, uPxScale / F);
}

// Two stroke seeds anchored to the surface, with octave blending by distance so
// a stroke stays roughly the same size on screen without swimming.
vec2 strokeSeeds(vec3 wp, float dist){
  strokeCell(wp, dist);
  float lod = log2(max(dist * uStrokeWorld, 1e-4));
  float l0 = floor(lod); float t = lod - l0;
  vec3 p0 = wp / exp2(l0); vec3 p1 = wp / exp2(l0 + 1.0);
  vec2 drift = vec2(0.0);
  float a = mix(vnoise3(p0 + drift.x), vnoise3(p1 + 17.1), t);
  float b = mix(vnoise3(p0 + 41.7), vnoise3(p1 + 63.3 + drift.y), t);
  float k = inversesqrt(t * t + (1.0 - t) * (1.0 - t));
  return clamp((vec2(a, b) - 0.5) * k * 1.35 + 0.5, 0.0, 1.0);
}

// Stylised light: banded lambert, shadows pushed toward the complementary (violet / blue).
vec3 shadeLit(vec3 base, vec3 n, float ao){
  float ndl = dot(n, uLightDir);
  float lit = smoothstep(-0.1, 0.3, ndl) * 0.6 + smoothstep(0.42, 0.85, ndl) * 0.4;
  vec3 amb = mix(uAmbGround, uAmbSky, n.y * 0.5 + 0.5);
  vec3 col = base * (amb + uLightCol * lit * 1.15);
  col = mix(col, col * 0.55 + uShadowTint * lum(base) * 0.75, (1.0 - lit) * 0.5);
  return col * ao;
}
vec3 lampLight(vec3 wp, vec3 base){
  float a = 0.0;
  for (int i = 0; i < NLAMPS; i++){ vec3 d = uLamps[i] - wp; a += 1.0 / (1.0 + dot(d, d) * 0.09); }
  return base * uLampCol * a * uLampAmt * 1.3;
}
vec3 nightShift(vec3 col){
  float l = lum(col);
  vec3 nc = vec3(l * 0.72, l * 1.0 + 0.02, l * 1.12 + 0.04);
  return mix(col, nc, uNight * 0.16) * (1.0 + uNight * 0.18);   // a light grey-teal cast, as in the painting
}
vec3 applyFog(vec3 col, float dist){
  float f = smoothstep(80.0, 900.0, dist);
  return mix(col, uFogCol, f * mix(0.5, 0.15, uNight));   // (the painting's night has hardly any haze: its far hills keep their blues)
}
vec3 rotateAround(vec3 t, vec3 n, float a){ return t * cos(a) + cross(n, t) * sin(a); }

void writeOut(vec3 col, float id, float outline, vec2 sdir, vec2 seeds){
  pc_fragColor = vec4(max(col, 0.0), id + (outline > 0.5 ? 0.0 : 0.5));
  gFlow = vec4(sdir, seeds);
  gStroke = gS;
}
`;

// The sky: Starry-Night vortices, haloed stars, crescent moon, a Sower sun, swirling day clouds.
export const SKY = /* glsl */ `
#define NV ${NV}
#define NS ${NS}
uniform vec3 uVC[NV];
uniform vec3 uVU[NV];
uniform vec3 uVV[NV];
uniform vec4 uVP[NV];   // radius, base spin, spiral arms, speed
uniform vec4 uStars[NS];
// how each of the painting's eleven stars is painted, as read from MoMA's photograph (in the order of
// palette.js's table): the yellow disc's radius (of the halo's), its colour, the halo's colours, and the
// orange heart's radius; the stars beyond the canvas take one of these at random
// (radii of the halo, which reaches 1.3 times the bright part palette.js measured: the discs measured at
// about 0.36 of it)
const vec4 STAR_LOOK[11] = vec4[11](
  vec4(0.365, 0.0, 1.0, 0.087), vec4(0.261, 1.0, 3.0, 0.122), vec4(0.261, 0.0, 0.0, 0.070), vec4(0.296, 1.0, 4.0, 0.139),
  vec4(0.209, 2.0, 1.0, 0.061), vec4(0.391, 1.0, 2.0, 0.087), vec4(0.174, 3.0, 1.0, 0.061), vec4(0.209, 3.0, 2.0, 0.000),
  vec4(0.261, 2.0, 3.0, 0.070), vec4(0.22, 0.0, 2.0, 0.07), vec4(0.2, 0.0, 1.0, 0.07));
// (measured again: the discs a deep ochre-yellow by night, not near white)
// (and measured once more, disc by disc: by night an olive or straw yellow, #b6ae5c, #919f5f, #b29c3b, not a
// bright or orange yellow)
vec3 starCore(float k){
  vec3 day = k < 0.5 ? vec3(0.96, 0.83, 0.3) : (k < 1.5 ? vec3(0.95, 0.64, 0.18) : (k < 2.5 ? vec3(0.95, 0.92, 0.5) : vec3(0.97, 0.95, 0.8)));
  vec3 night = k < 0.5 ? vec3(0.74, 0.71, 0.38) : (k < 1.5 ? vec3(0.7, 0.6, 0.25) : (k < 2.5 ? vec3(0.66, 0.68, 0.4) : vec3(0.78, 0.78, 0.6)));
  return mix(day, night, uNight);
}
// the halo's two paints, the cool one between its rings and the pale one in them: blue and white, yellow-
// green, cream, teal, and a warm yellow
void starHalo(float k, out vec3 a, out vec3 b){
  if (k < 0.5){ a = vec3(0.5, 0.66, 0.78); b = vec3(0.86, 0.9, 0.82); }
  else if (k < 1.5){ a = vec3(0.54, 0.7, 0.52); b = vec3(0.84, 0.88, 0.54); }
  else if (k < 2.5){ a = vec3(0.6, 0.7, 0.72); b = vec3(0.94, 0.9, 0.68); }
  else if (k < 3.5){ a = vec3(0.36, 0.6, 0.66); b = vec3(0.72, 0.88, 0.84); }
  else { a = vec3(0.62, 0.68, 0.5); b = vec3(0.94, 0.8, 0.46); }
}
uniform vec3 uSkyTop, uSkyMid, uSkyHor, uSwirlA, uSwirlB, uSunCol, uStarCore, uStarHalo, uCloudCol, uCloudShade;
uniform vec3 uSunDir, uMoonDir;
uniform float uSunSize, uStarAmt, uCloudAmt, uMoonAmt, uSunAmt;
uniform mat3 uCanvasM; uniform vec3 uCanvasK;
float gSkyId = 0.0;   // set by skyShade where the moon or a star lies: their paint is kept apart from the sky's   // the canvas's width and height (as tangents) and where its eye level lies

// The wave: the pale band that sweeps along the lower sky of The Starry Night, under the great spiral,
// round the smaller one and up toward the moon, drawn where the painting has it on the canvas
// (as seen from the start). Its points are [u, v] on the canvas, with the band's half-width.
// After a break (a point with no width), the second, fainter band that arcs down the upper left of the
// canvas into the great spiral's outer arm.
#define NWAVE 20
// (measured again: along the hills it hugs them, a thin blue gap between, from the dark hill at the right
// down under the small spiral and on under the great star)
const vec3 WAVE[NWAVE] = vec3[](vec3(-0.25, 0.5, 0.05), vec3(-0.02, 0.47, 0.05), vec3(0.12, 0.51, 0.045), vec3(0.27, 0.58, 0.04),
  vec3(0.42, 0.625, 0.04), vec3(0.56, 0.608, 0.045), vec3(0.68, 0.58, 0.04), vec3(0.79, 0.53, 0.045), vec3(0.9, 0.46, 0.058), vec3(1.25, 0.38, 0.075),
  vec3(0.0, 0.0, -1.0), vec3(-0.05, 0.1, 0.04), vec3(0.0, 0.17, 0.045), vec3(0.05, 0.235, 0.045), vec3(0.11, 0.28, 0.045), vec3(0.17, 0.297, 0.04), vec3(0.24, 0.3, 0.04), vec3(0.31, 0.25, 0.04), vec3(0.38, 0.2, 0.035), vec3(0.44, 0.175, 0.025));
// -> weight (0-1) of the band here, its direction along the canvas (u, v), and how far along it (u)
vec4 waveAt(vec3 d){
  vec3 c = uCanvasM * d;
  if (c.z > -0.05) return vec4(0.0);
  vec2 uv = vec2(c.x / -c.z / uCanvasK.x + 0.5, uCanvasK.z - c.y / -c.z / uCanvasK.y);
  float asp = uCanvasK.x / uCanvasK.y;
  float best = 1e9, hw = 0.05; vec2 dir = vec2(1.0, 0.0);
  for (int i = 0; i < NWAVE - 1; i++){
    if (WAVE[i].z < 0.0 || WAVE[i + 1].z < 0.0) continue;
    vec2 a = WAVE[i].xy, b = WAVE[i + 1].xy;
    vec2 ab = (b - a) * vec2(asp, 1.0), ap = (uv - a) * vec2(asp, 1.0);
    float t = clamp(dot(ap, ab) / dot(ab, ab), 0.0, 1.0);
    float dd = length(ap - ab * t);
    if (dd < best){ best = dd; hw = mix(WAVE[i].z, WAVE[i + 1].z, t); dir = b - a; }
  }
  return vec4(smoothstep(hw * 1.5, hw * 0.4, best), normalize(dir), uv.x);
}
// a direction along the canvas (u, v) at d, in the world
vec3 canvasTangent(vec3 d, vec2 duv){
  vec3 c = uCanvasM * d;
  vec3 t = vec3(duv.x * uCanvasK.x, -duv.y * uCanvasK.y, 0.0) * -c.z;
  return transpose(uCanvasM) * t;
}

// The hills' skyline on the canvas (see skylineV in world.js): v at u, sampled from u -0.2 to 1.2. The
// glow over the hills follows it, as painted: a band of pale strokes hugging the ridges, laid along them.
uniform float uSkyline[48];
float skylineAt(float u){
  float x = clamp((u + 0.2) / 1.4, 0.0, 1.0) * 47.0, i = min(floor(x), 46.0);
  return mix(uSkyline[int(i)], uSkyline[int(i) + 1], x - i);
}
// -> how far above the skyline d lies (in canvas heights), the skyline's slope there (its rise in angle per
// angle round), and 1 (it is everywhere: the glow over the hills follows them all round, as across the canvas)
// (and haloW: how far above the ridge the glow reaches there, broad over the low hills at the canvas's left
// and narrowing to its right, as painted)
float haloW = 0.13;
vec2 gCanvasUV = vec2(-9.0);   // (and where d lies on the canvas, set by ridgeAt)
vec3 ridgeAt(vec3 d){
  vec3 c = uCanvasM * d;
  haloW = 0.14; gCanvasUV = vec2(-9.0);
  if (c.z < -0.05){
    vec2 uv = vec2(c.x / -c.z / uCanvasK.x + 0.5, uCanvasK.z - c.y / -c.z / uCanvasK.y);
    haloW = mix(0.14, mix(0.22, 0.12, smoothstep(0.35, 0.62, uv.x)), smoothstep(-0.4, -0.15, uv.x) * smoothstep(1.4, 1.15, uv.x));
    gCanvasUV = uv;
  }
  float a = atan(d.x, d.z), e = asin(clamp(d.y, -1.0, 1.0));
  float sl = (horizonAt(a + 0.012, vec4(1, 0, 0, 0)) - horizonAt(a - 0.012, vec4(1, 0, 0, 0))) / 0.024;
  return vec3((e - horizonAt(a, vec4(1, 0, 0, 0))) / ${(VIEW.vfov * Math.PI / 180).toFixed(4)}, sl, 1.0);
}
vec3 rotAxis(vec3 v, vec3 k, float a){ float c = cos(a), s = sin(a); return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c); }

// The sky's strokes are laid by whichever painted feature turns them at d: a vortex (0 to NV-1), the
// open sky's level courses (-1), the wave (100), the moon (101) or a star (200 + j). The flow and the
// courses of strokes both follow that one feature, each feature's pull on the flow cubed so the strongest
// all but decides it: where the strokes ran one way and their courses another, they broke up into
// short dabs, like gravel.
float flowW(float w){ return w * w * w; }
// The great spiral is drawn out into an oval along a tilt, as painted, its eye a short run of strokes
// along the oval's length rather than rings narrowing to a point. Offsets from a vortex's centre are
// taken in its oval's frame (x along its length), in radians scaled so the oval comes out round.
const float EYE_E = 1.1, EYE_T = -0.785, EYE_R = 0.3;   // the oval's aspect, its tilt, and its eye (of the vortex's radius)
float ovalE(int i){ return i == 0 ? EYE_E : 1.0; }
vec2 ovalA(int i){ return i == 0 ? vec2(cos(EYE_T), sin(EYE_T)) : vec2(1.0, 0.0); }
vec2 ovalQ(int i, vec3 d){
  vec2 q = vec2(dot(d, uVU[i]), dot(d, uVV[i])), a = ovalA(i);
  q *= acos(clamp(dot(d, uVC[i]), -1.0, 1.0)) / max(length(q), 1e-6);   // (as an angle, not its sine)
  return vec2(dot(q, a) / ovalE(i), dot(q, vec2(-a.y, a.x)) * ovalE(i));
}
// a direction in the oval's frame, in the world
vec3 ovalVec(int i, vec2 o){ vec2 a = ovalA(i), r = vec2(o.x * ovalE(i), o.y / ovalE(i)); vec2 q = a * r.x + vec2(-a.y, a.x) * r.y; return uVU[i] * q.x + uVV[i] * q.y; }
vec3 ovalDir(int i, vec2 o){
  vec3 q = ovalVec(i, o); float l = length(q);
  return l < 1e-7 ? uVC[i] : uVC[i] * cos(l) + q / l * sin(l);
}
// where d lies from star j, in radii of its halo (1e3 when nowhere near); the painting's own are round on the canvas
float starX(int j, vec3 d, vec3 cvd){
  vec4 S = uStars[j];
  float cd = dot(d, S.xyz);
  if (cd < 0.985) return 1e3;
  float a;
  if (S.w < 0.0){
    vec3 cs = uCanvasM * S.xyz;
    if (cvd.z > -0.05 || cs.z > -0.05) return 1e3;
    a = length(cvd.xy / -cvd.z - cs.xy / -cs.z);
  } else a = acos(clamp(cd, -1.0, 1.0));
  return a / abs(S.w);
}
// where d lies from the moon: on the flat canvas, as painted (so it is round and full-sized in the corner
// of the view, where a lens would stretch it), or in the open sky once the moon has moved away from the canvas
const float MOON_R = 0.079, MOON_HR = 0.2;
vec2 moonQ(vec3 d, vec3 cvd){
  vec3 side = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0))), upm = cross(side, uMoonDir);
  vec2 qs = vec2(dot(d, side), dot(d, upm)) / max(dot(d, uMoonDir), 0.1);
  vec3 cm = uCanvasM * uMoonDir;
  vec2 qc = cvd.z < -0.05 && cm.z < -0.05 ? cvd.xy / -cvd.z - cm.xy / -cm.z : qs;
  return mix(qs, qc, smoothstep(-0.2, -0.45, cm.z));
}
int skySource(vec3 d){
  int src = -1; float bw = 0.0, vsum = 0.0;
  for (int i = 0; i < NV; i++){
    float rr = acos(clamp(dot(d, uVC[i]), -1.0, 1.0)) / uVP[i].x;
    if (rr > 3.2) continue;
    float fall = exp(-rr * rr); vsum += fall;
    if (fall * 3.0 > bw){ bw = fall * 3.0; src = i; }
    if (i == 0 && length(ovalQ(0, d)) / uVP[0].x < 0.92 && bw < 3.0){ bw = 3.0; src = 0; }   // (its rings run out to its outer coil)
  }
  float w = 0.45 + max(0.0, 1.0 - vsum); if (w > bw){ bw = w; src = -1; }
  vec3 rg = ridgeAt(d);
  w = smoothstep(haloW * 0.75, 0.03, rg.x) * 4.0 * rg.z; if (w > bw){ bw = w; src = 102; }   // (the courses over the hills follow them)
  w = waveAt(d).x * 5.0; if (w > bw){ bw = w; src = 100; }
  vec3 cvd = uCanvasM * d;
  if (uStarAmt > 0.01) for (int j = 0; j < NS; j++){
    w = smoothstep(1.2, 0.55, starX(j, d, cvd)) * 8.0 * uStarAmt; if (w > bw){ bw = w; src = 200 + j; }
  }
  if (uMoonAmt > 0.01 && dot(d, uMoonDir) > cos(MOON_HR * 1.5)){
    w = smoothstep(1.0, 0.62, length(moonQ(d, cvd)) / MOON_HR) * 10.0 * uMoonAmt; if (w > bw){ bw = w; src = 101; }
  }
  return src;
}

uniform float uSwirlT; // the sky's clock: it runs only in a dream (integrated, so it never lurches)
vec3 skyShade(vec3 d, out vec3 tang, out vec3 wd, float t){
  float dream = 1.0;
  float hc = max(d.y, 0.0);
  vec3 col = mix(uSkyHor, uSkyMid, smoothstep(0.0, 0.3, hc));
  col = mix(col, uSkyTop, smoothstep(0.34, 0.85, hc));   // (as measured: deep ultramarine only high up, teal in the middle)
  // by night, the ground of the sky in the blues measured on MoMA's photograph: a greyed cobalt, a little
  // deeper and more ultramarine high up
  col = mix(col, mix(vec3(0.15, 0.42, 0.55), vec3(0.2, 0.29, 0.47), smoothstep(0.32, 0.62, hc)), uNight);   // (high up a violet-tinged ultramarine, #3b547e, measured at the canvas's top)
  vec2 dxz = normalize(d.xz + vec2(1e-5));
  float sunAz = max(0.0, dot(dxz, normalize(uSunDir.xz + vec2(1e-5))));
  col = mix(col, uSunCol, pow(sunAz, 5.0) * (1.0 - smoothstep(0.0, 0.45, hc)) * uSunAmt * 0.45);

  vec3 up = vec3(0.0, 1.0, 0.0);
  vec3 az = cross(up, d); float azl = length(az); az = azl > 1e-4 ? az / azl : vec3(1.0, 0.0, 0.0);
  float phiAz = atan(d.z, d.x);
  float wave = sin(phiAz * 3.0 + d.y * 8.0 - t * 0.005 * dream);
  vec3 windT = normalize(az + up * wave * 0.45);

  wd = d; tang = vec3(0.0); float vsum = 0.0; float bands = 0.0, big = 0.0, bigBand = 0.0, small = 0.0, smallBand = 0.0;
  for (int i = 0; i < NV; i++){
    vec3 c = uVC[i]; vec4 P = uVP[i];
    float ca = clamp(dot(d, c), -1.0, 1.0);
    float ang = acos(ca);
    float rr = ang / P.x;
    if (rr > 3.2) continue;   // (too far to turn anything here)
    float fall = exp(-rr * rr);
    // (the painting's two spirals twist the sky only close round them: beyond their outer coil its strokes run level)
    wd = rotAxis(wd, c, (P.y + t * P.w * 0.003) * (i == 0 ? fall * fall * fall : (i == 1 ? fall * fall : fall)));
    vec3 q = d - c * ca; float ql = length(q);
    vec2 o = ovalQ(i, d); float ro = length(o);
    float phi = atan(o.y, o.x);
    if (i == 0) rr = ro / P.x;   // (the great spiral's bands follow its oval)
    // the bands turn slowly, at about the pace of the courses of strokes (see strokeCellSky),
    // so the strokes carry their colour round instead of colour sliding beneath them
    float ph = rr * (i == 0 ? 1.6 : 3.4) + phi / 6.2831 * P.z - t * P.w * 0.007 * P.z / 6.2831;   // slow, so strokes laid minutes apart still agree
    float band = 0.5 + 0.5 * cos(6.2831 * ph + snoise(d * 5.0 + float(i) * 3.7) * 1.4);
    bands += (i == 0 ? smoothstep(0.95, 0.78, rr) : fall) * smoothstep(0.05, 0.4, rr) * band;   // (the great spiral's coil stops at its outer ring)
    // the great spiral in the middle of the canvas: one coil winding in, painted whole out to its outer ring
    if (i == 0){ big = smoothstep(0.95, 0.78, rr); bigBand = band; }
    if (i == 1){ small = fall; smallBand = band; }   // and the smaller one curling below it, to the right
    vec3 rot = cross(c, d); float rl = length(rot);
    vec3 rad = ql > 1e-4 ? -q / ql : vec3(0.0);
    if (i == 0 && rl > 1e-5){
      // round the oval, and in its eye along its length
      vec3 to = ovalVec(i, vec2(-o.y, o.x)), ax = ovalVec(i, vec2(1.0, 0.0));
      to = normalize(to + 1e-7) * sign(dot(to, rot) + 1e-9);
      ax = normalize(ax) * sign(dot(ax, rot) + 1e-9);
      rot = mix(to, ax, smoothstep(EYE_R * 1.1, EYE_R * 0.85, rr)) * rl;
    }
    if (rl > 1e-5) tang += normalize(rot / rl + rad * 0.3 * smoothstep(EYE_R * (i == 0 ? 0.9 : 0.0), EYE_R * (i == 0 ? 1.3 : 0.01), rr)) * flowW(fall * 3.0);
    vsum += fall;
  }
  tang += windT * flowW(0.45 + max(0.0, 1.0 - vsum));

  // flowing strands that ride the vortex field
  float n1 = snoise(vec3(wd.x * 2.4, wd.y * 11.0, wd.z * 2.4) + vec3(0.0, 0.0, t * 0.01));
  float n2 = fbm3(wd * 3.2 + 7.0);
  float s = 0.5 + 0.5 * (n1 * 0.5 + n2 * 0.65);
  s = s * 0.72 + bands * 0.5 - 0.08;
  float horizonFade = smoothstep(-0.05, 0.03, d.y);   // the strokes run right down to the hills, as in the painting
  float sA = smoothstep(0.38, 0.72, s) * horizonFade;   // plenty of pale streaks, as in the painting
  float sB = smoothstep(0.68, 0.98, s) * horizonFade;
  float sD = smoothstep(0.36, 0.1, s);
  float strandAmt = 1.0 - uCloudAmt * 0.6;
  col = mix(col, uSwirlA, sA * 0.78 * strandAmt * (1.0 - 0.4 * smoothstep(0.38, 0.62, hc) * uNight));   // (fewer pale streaks high up)
  col = mix(col, uSwirlB, sB * 0.75 * strandAmt);
  col = mix(col, col * 0.75, sD * (0.4 - 0.15 * uNight) * (1.0 - 0.7 * big));
  col = mix(col, vec3(0.16, 0.23, 0.43), sD * 0.45 * uNight * (1.0 - 0.7 * big));   // (by night its darks are ultramarine, as measured, not grey-teal)
  // The two spirals of the painting are painted in their own bands: pale arms of light greyed blue
  // winding in round the eye, with deep cobalt between them (measured on MoMA's photograph: a sixth of
  // the great spiral deep blue, half middle blues, a third pale), not the sky's scattered strands.
  float spW = max(big, smoothstep(0.2, 0.55, small));
  if (spW > 0.0){
    // (and stroke by stroke, pale beside dark, as painted: a fine grain the strokes each take one value of)
    float x = clamp((big > small ? bigBand : smallBand) * 0.75 + (n2 * 0.5) * 0.25 + snoise(d * 38.0) * 0.32 - 0.02, 0.0, 1.0);
    vec3 sp = mix(vec3(0.12, 0.28, 0.42), vec3(0.17, 0.38, 0.5), smoothstep(0.0, 0.25, x));   // (its darks #254d6a, measured: less violet)
    sp = mix(sp, vec3(0.25, 0.45, 0.58), smoothstep(0.22, 0.45, x));
    sp = mix(sp, vec3(0.36, 0.51, 0.6), smoothstep(0.48, 0.7, x));
    sp = mix(sp, vec3(0.52, 0.6, 0.61), smoothstep(0.72, 0.95, x));   // (its palest a light grey-blue, #839c9f, not cyan)
    col = mix(col, sp, spW * 0.9 * (1.0 - uCloudAmt));
  }

  // Darker patches in the sky, as painted: here and there the blue deepens to a near-black ultramarine
  // over a stretch of strokes (measured on MoMA's photograph, the share of dark strokes in a grid over the
  // sky: left of the moon, and high up left of the great spiral). Beyond the canvas, a few such patches
  // scattered by noise.
  {
    vec3 cq = uCanvasM * d; float pk = 0.0, inC = 0.0;
    if (cq.z < -0.05){
      vec2 uv = vec2(cq.x / -cq.z / uCanvasK.x + 0.5, uCanvasK.z - cq.y / -cq.z / uCanvasK.y);
      vec2 a1 = (uv - vec2(0.7, 0.1)) / vec2(0.06, 0.05), a2 = (uv - vec2(0.255, 0.11)) / vec2(0.05, 0.045), a3 = (uv - vec2(0.375, 0.12)) / vec2(0.03, 0.03);
      pk = exp(-dot(a1, a1)) + exp(-dot(a2, a2)) * 0.8 + exp(-dot(a3, a3)) * 0.6;
      inC = smoothstep(-0.25, -0.05, uv.x) * smoothstep(1.25, 1.05, uv.x) * smoothstep(-0.3, -0.1, uv.y);
    }
    pk = mix(smoothstep(0.62, 0.82, fbm3(d * 2.4 + 40.0) * 0.5 + 0.5) * 0.8, pk, inC);
    float pd = pk * smoothstep(0.35, 0.7, 0.5 + 0.5 * snoise(d * 26.0 + 5.0)) * (1.0 - big * 0.7);   // (broken up stroke by stroke)
    col = mix(col, vec3(0.1, 0.17, 0.32), min(1.0, pd * 1.3) * 0.8 * uNight * (1.0 - uCloudAmt));
  }

  // the wave, in pale creams and light blues, broken by the strands, its strokes running along it
  // a glow over the hills all round, as in the painting: the sky just above them lighter and greener,
  // in pale strokes (measured: some 0.08 lighter than the blue above, with a fifth of it pale or cream)
  // (measured on the photograph: a warm grey-green, #6d8e87, with cream and pale sage strokes in it, not cyan)
  // (and, measured again: its ground stays the sky's blue, lightened a little, with a third of it pale
  // grey-cream and sage strokes laid over it)
  vec3 rg = ridgeAt(d);
  // (it hugs the hills' outline all round, a band of pale strokes laid along the ridges, as painted)
  float hglow = smoothstep(haloW, 0.02, rg.x) * horizonFade * (1.0 - uCloudAmt);
  tang += skylineTangent(d, vec4(1, 0, 0, 0)) * flowW(smoothstep(haloW * 0.75, 0.02, rg.x) * 4.0 * rg.z);
  vec3 hlight = mix(vec3(0.6, 0.66, 0.52), vec3(0.7, 0.72, 0.56), smoothstep(0.45, 0.8, n2 * 0.5 + 0.5));
  hlight = mix(hlight, vec3(0.62, 0.62, 0.5), smoothstep(0.15, 0.21, haloW) * 0.6);
  // (its ground a saturated teal-blue, measured #2c627c and #3a7284 between the pale strokes, not grey)
  col = mix(col, mix(vec3(0.36, 0.5, 0.54), vec3(0.42, 0.56, 0.53), uNight), hglow * 0.45);   // (a grey sage, #6f8675 and #819483, not teal)
  float hq = s * 0.6 + 0.4 * (0.5 + 0.5 * snoise(d * 34.0));   // (stroke by stroke: about a third of them pale, as measured)
  col = mix(col, hlight, smoothstep(mix(0.36, 0.26, smoothstep(0.1, 0.2, haloW)), 0.56, hq) * hglow * 0.8);   // (measured again: the band clearly lighter than the sky above, nearly half its strokes pale)   // (more of them over the low hills at the left, warm cream-grey there, #999b81)
  // and, right along the ridges, a band of light strokes hugging each hill's outline (a few hundredths of the
  // canvas deep, over the hill's own dark contour), as Vincent painted the light over the hills
  // (measured: the band right over the ridges the lightest of the lower sky, pale sage and cream, #8fafa1,
  // #bacdb2 and #c5ded0, so the hills stand dark against a clear light, its strokes laid along the slopes)
  float rim = smoothstep(0.003, 0.01, rg.x) * smoothstep(0.085, 0.035, rg.x) * rg.z * horizonFade * (1.0 - uCloudAmt);
  col = mix(col, mix(vec3(0.54, 0.66, 0.63), vec3(0.74, 0.8, 0.68), smoothstep(0.4, 0.68, hq)), rim * (0.4 + 0.35 * smoothstep(0.3, 0.6, hq)) * uNight);
  // the sky at the canvas's left, under the pale arm that arcs down from its top, is a lighter blue than the
  // middle (measured #567d91 beside the cypress's top)
  float leftLift = smoothstep(0.22, 0.1, gCanvasUV.x) * smoothstep(0.16, 0.26, gCanvasUV.y) * smoothstep(0.5, 0.4, gCanvasUV.y) * smoothstep(-0.5, -0.3, gCanvasUV.x);
  col = mix(col, vec3(0.34, 0.49, 0.57), leftLift * 0.55 * uNight);
  vec4 wv = waveAt(d);
  if (wv.x > 0.0){
    float wb = wv.x * (0.75 + 0.25 * smoothstep(0.3, 0.7, s)) * horizonFade * (1.0 - uCloudAmt);
    float wr = smoothstep(0.7, 0.88, wv.w);   // (its tail over the hills at the right: broad, warm cream and yellow-green)
    // pale teal-white and cream, broken by the blue between its strokes (as measured: about half the
    // wave in the painting is pale, the rest light and middle blue)
    vec3 wc = mix(uSwirlA, uSwirlB, smoothstep(0.55, 0.9, n2 * 0.5 + 0.5 + (s - 0.5) * 0.6) * 0.7);
    wc = mix(wc, vec3(0.6, 0.66, 0.54), 0.9 * uNight);   // (by night sage and cream, as measured (#789681, #94a994, #a39e80), not cyan)
    wc = mix(wc, mix(mix(vec3(0.86, 0.85, 0.58), vec3(0.8, 0.81, 0.66), uNight), mix(vec3(0.7, 0.78, 0.52), vec3(0.68, 0.73, 0.6), uNight), smoothstep(0.4, 0.7, s)), wr * 0.9);
    // (measured: pale in some two strokes of five along it; at its tail each stroke either pale sage or a
    // saturated teal-blue, #2c627c and #43798f, little between them)
    float gq = s + 0.25 * n1 + snoise(d * 38.0) * 0.25 * wr;
    col = mix(col, vec3(0.18, 0.4, 0.5), min(1.0, wb) * wr * 0.85 * uNight);
    col = mix(col, wc * (1.1 - 0.1 * uNight), min(1.0, wb * (0.85 + 0.3 * wr)) * mix(smoothstep(0.22, 0.56, gq), smoothstep(0.24, 0.3, gq), wr));
    tang += normalize(canvasTangent(d, wv.yz)) * flowW(wv.x * 5.0);
  }

  // and between the pale strokes over the hills, deep blue ones, as painted (measured a third of them #2e5b70,
  // under the great spiral): the band over the hills is not a pale wash
  float hz = smoothstep(0.17, 0.07, rg.x) * smoothstep(0.0, 0.015, rg.x) * rg.z * (1.0 - smoothstep(0.38, 0.25, gCanvasUV.x) * smoothstep(-0.9, -0.5, gCanvasUV.x)) * horizonFade * (1.0 - uCloudAmt);   // (not over the low hills at the canvas's left: those glow pale and warm; but all round beyond it, fading in
  // well away from the canvas, where gCanvasUV, unset, jumps: cut off there, the band ran on flat with a seam)
  float dk = smoothstep(0.52, 0.66, 0.5 + 0.5 * snoise(d * 31.0 + 17.0));
  col = mix(col, vec3(0.16, 0.33, 0.42), hz * dk * 0.9 * uNight);
  col = mix(col, col * vec3(1.12, 1.02, 0.86), hz * 0.6 * uNight);   // (and the rest warmer: sage and grey-green, #839984, not cyan)

  // swirling clouds by day
  float cl = smoothstep(0.48, 0.74, s + fbm3(wd * 1.6 + 3.0) * 0.3) * uCloudAmt * smoothstep(-0.02, 0.15, d.y);
  vec3 cc = mix(uCloudShade, uCloudCol, smoothstep(0.5, 0.95, s + dot(d, uSunDir) * 0.2));
  col = mix(col, cc, cl);

  // The eleven stars of The Starry Night (and a few behind you): a small orange-yellow core, a pale
  // yellow centre, and a halo of concentric creamy-white and greenish-yellow courses cooling into the blue.
  vec3 cvd = uCanvasM * d;                           // d on the canvas's plane: (x, y) / -z
  if (uStarAmt > 0.01){
    for (int j = 0; j < NS; j++){
      vec4 S = uStars[j];
      float x = starX(j, d, cvd);                       // (in radii of its halo)
      if (x < 1.25){
        float tw = 0.93 + 0.07 * sin(t * 1.3 + float(j) * 2.1);
        // they glow: the halo is laid on fully, in warm creams and yellow-greens, so each star reads as
        // a lamp in the sky rather than a pale patch in the swirl
        // As in the painting: a round disc of clear rings, cream and pale yellow-green alternating with
        // light blue, round a yellow centre with an orange heart, and a crisp edge against the sky.
        // (as in the photograph: a solid yellow disc, crisp-edged, about 0.45 of the halo across, with an
        // orange dot at its heart; round it broken rings of white and pale blue, fading into the sky)
        // each star painted its own way: the painting's eleven as they are, the rest at random among them
        vec4 L = STAR_LOOK[j < 11 ? j : int(floor(fract(sin(float(j) * 12.9898) * 43758.5453) * 11.0))];
        vec3 ha, hb; starHalo(L.z, ha, hb);
        // the halo fades into the sky at its edge, not ringed there in white as a lens would draw it
        // (in the painting the halo's outer courses are the sky's own strokes, bent round the star and taking
        // its light: so only the disc and the bright rings next to it are a patch of paint of their own, and the
        // rest is laid by the sky's strokes, in the sky's colours mixed with the halo's)
        // (measured again: the halo's pale rings carry on out to near its edge, a third of it pale)
        float halo = smoothstep(1.2, 0.75, x) * tw;
        if (x < L.x + 0.22 && uStarAmt > 0.5) gSkyId = 13.0;      // its own patch of paint, so no sky stroke crosses it
        // and its disc a flat dab of yellow with the orange dot at its heart, as painted: laid in ring strokes
        // like the halo, the strokes took the disc's paint round with them and the dot vanished
        if (x < L.x - 0.015 && uStarAmt > 0.5) gSkyId = 15.0;
        float rings = smoothstep(0.25, 0.75, 0.5 + 0.5 * cos(x * (11.0 + mod(float(j), 4.0)) + float(j)));
        vec3 hc = mix(ha, hb, rings * (1.0 - 0.5 * smoothstep(0.6, 1.0, x)));
        hc = mix(hc, hb, smoothstep(L.x + 0.2, L.x + 0.05, x) * 0.6);   // brightest close round the disc
        hc = mix(hc, vec3(0.68, 0.8, 0.9), smoothstep(0.5, 0.8, x) * rings * 0.75);   // its outer rings pale sky blue and white, as measured
        hc = mix(hc, col, smoothstep(L.x + 0.3, 1.15, x) * 0.4);          // cooling into the sky's own colours
        hc *= 1.0 - 0.18 * uNight;                                        // (greyed a little by night, as painted)
        col = mix(col, hc, halo * uStarAmt);
        col = mix(col, starCore(L.y), smoothstep(L.x + 0.02, L.x - 0.02, x) * uStarAmt);
        col = mix(col, mix(vec3(0.92, 0.5, 0.12), vec3(0.84, 0.46, 0.14), uNight), smoothstep(L.w, L.w - 0.03, x) * uStarAmt);   // (an orange dot, as in the photograph, not ochre)
        vec3 ct = cross(S.xyz, d); float cl2 = length(ct);
        if (cl2 > 1e-5) tang += ct / cl2 * flowW(smoothstep(1.2, 0.55, x) * 8.0 * uStarAmt);
      }
    }
  }

  // the crescent moon of the painting: a thick golden crescent opening to the upper right, its dark
  // side filled with pale paint, inside a wide yellow-green halo of concentric strokes
  if (uMoonAmt > 0.01){
    float mr = MOON_R, HR = MOON_HR;
    if (dot(d, uMoonDir) > cos(HR * 1.5)){
      vec3 side = normalize(cross(uMoonDir, up)), upm = cross(side, uMoonDir);
      vec2 q = moonQ(d, cvd);
      float a = length(q);
      // (measured from the photograph: the dark side is a disc of 0.74 the radius, set off by
      // (0.26, 0.22) of it to the upper right, so the horns wrap round to a narrow opening facing up and
      // right (some 64 degrees across, centred 40 degrees up), and the C is
      // about 0.6 of the radius wide at its back)
      float a2 = length(q - vec2(0.26, 0.22) * mr);
      float disk = smoothstep(mr, mr * 0.97, a);
      float cres = disk * smoothstep(mr * 0.715, mr * 0.76, a2);
      float rim = cres * smoothstep(mr * 0.88, mr * 0.99, a);   // drawn round in orange-brown, as Vincent did
      float rimIn = disk * smoothstep(mr * 0.7, mr * 0.75, a2) * smoothstep(mr * 0.85, mr * 0.77, a2);   // and along its inner edge
      if (a < mr * 1.01 && uMoonAmt > 0.5) gSkyId = 12.0;                        // the moon is its own patch of paint: no sky stroke crosses it
      float x = a / HR;
      float halo = smoothstep(1.0, 0.62, x);
      float rings = 0.5 + 0.5 * cos(x * 14.0);
      // (measured from MoMA's photograph: pale lemon next to the moon, a yellow-green beyond, cooling to a
      // sea green only at its rim, some two and a half times its radius)
      // (and measured again by night: lemon, not green, and less bright: #b8bc79 and #9ba464, cooling to #668b7c)
      vec3 hc = mix(mix(vec3(0.86, 0.9, 0.54), vec3(0.83, 0.85, 0.53), uNight), mix(vec3(0.68, 0.78, 0.46), vec3(0.62, 0.73, 0.5), uNight), smoothstep(0.42, 0.66, x));
      hc = mix(hc, vec3(0.42, 0.58, 0.52), smoothstep(0.64, 0.92, x));
      hc = mix(hc, hc * 0.86, rings * 0.6);
      col = mix(col, hc, halo * 0.9 * uMoonAmt);
      col = mix(col, mix(vec3(0.84, 0.82, 0.56), vec3(0.72, 0.73, 0.47), uNight), disk * uMoonAmt);           // the dark side, filled with pale cream
      // (its crescent an ochre-yellow, as measured, #af932a: not orange)
      col = mix(col, mix(vec3(0.78, 0.58, 0.12), vec3(0.86, 0.7, 0.2), smoothstep(mr * 0.9, mr * 0.7, a)) * (1.0 - 0.1 * uNight), cres * uMoonAmt);
      col = mix(col, vec3(0.64, 0.42, 0.1), max(rim * 0.8, rimIn * 0.55) * uMoonAmt);
      // the halo's strokes run round the moon; inside it they run round the dark side, along the crescent
      // as Vincent laid it, so the smear that follows them keeps the crescent's inner edge sharp
      vec3 c2w = normalize(uMoonDir + (side * 0.26 + upm * 0.22) * mr * 0.8);
      vec3 ct = cross(uMoonDir, d), ci = cross(c2w, d); float cl3 = length(ct), cl5 = length(ci);
      float inner = smoothstep(mr * 1.02, mr * 0.95, a);
      if (cl3 > 1e-5 && cl5 > 1e-5) tang += normalize(mix(ct / cl3 * halo, ci / cl5 * 1.5, inner) + 1e-6) * flowW(mix(halo, 1.5, inner) * 10.0 * uMoonAmt);
    }
  }

  // the sun, enormous at the horizon like The Sower
  if (uSunAmt > 0.01){
    float a = acos(clamp(dot(d, uSunDir), -1.0, 1.0));
    float sr = uSunSize;
    float disk = smoothstep(sr, sr * 0.9, a);
    float halo = exp(-a / (sr * 1.3));
    float rings = 0.6 + 0.4 * cos(a / sr * 6.0);
    col = mix(col, mix(uSunCol, vec3(1.0, 1.0, 0.86), 0.35), clamp(halo * rings, 0.0, 1.0) * 0.8 * uSunAmt);
    col = mix(col, uSunCol * 1.05 + vec3(0.04), disk * uSunAmt);
    vec3 radial = d - uSunDir * dot(d, uSunDir); float rl = length(radial);
    vec3 ct = cross(uSunDir, d); float cl4 = length(ct);
    if (rl > 1e-5 && cl4 > 1e-5) tang += (ct / cl4 * 0.5 + radial / rl * 0.9) * halo * 10.0 * uSunAmt;
  }
  return col;
}

// Sky strokes, laid in courses one brush wide, each course a row of long strokes. Around each vortex
// the courses are concentric rings; elsewhere, in the open sky, they run level round the horizon, as
// Vincent laid the long strokes of the lower sky. (Scattered like the land's, the open sky's strokes
// came out as short dabs, like gravel.)
void ringStroke(vec3 d, vec3 C, vec3 U, vec3 V, float F, float salt){
  float ringW = 1.0 / F;
  float ang = acos(clamp(dot(d, C), -1.0, 1.0));
  float k = floor(ang / ringW);
  float rk = (k + 0.5) * ringW;
  float phi = atan(dot(d, V), dot(d, U));
  float n = max(3.0, floor(6.2831 * sin(rk) / (ringW * 3.6)));   // strokes in this course
  float hk = hash12(vec2(k, salt * 7.0 + 0.5));
  float u = phi / 6.2831 * n + hk * 3.0;                          // strokes stay where they were laid
  float j = floor(u);
  float hj = hash12(vec2(k * 13.1 + mod(j, n), salt * 3.0 + 1.0));
  float phc = (j + 0.5 + (hj - 0.5) * 0.3 - hk * 3.0) / n * 6.2831;
  float rc = rk + (hj - 0.5) * ringW * 0.25;
  vec3 cen = cos(rc) * C + sin(rc) * (cos(phc) * U + sin(phc) * V);
  vec3 vc = (viewMatrix * vec4(cen, 0.0)).xyz, vp = (viewMatrix * vec4(d, 0.0)).xyz;
  // the hash is kept to 1/1024 so the paint pass reads back exactly the same repaint schedule
  gS = vec4(toScreen(vc) - toScreen(vp), floor(fract(hj * 7.31 + k * 0.137 + salt * 0.311) * 1024.0) / 1024.0, uPxScale / F);
}
// Along the wave the courses run with the band, laid on the canvas as it was painted: rows of strokes
// one brush wide, parallel to the band's line.
void waveStroke(vec3 d, float F){
  vec3 c = uCanvasM * d;
  vec2 uv = vec2(c.x / -c.z / uCanvasK.x + 0.5, uCanvasK.z - c.y / -c.z / uCanvasK.y);
  float asp = uCanvasK.x / uCanvasK.y;
  vec2 P = uv * vec2(asp, 1.0), a0 = vec2(0.0), tn = vec2(1.0, 0.0);
  float best = 1e9, acc = 0.0, at0 = 0.0, sAl = 0.0, sAc = 0.0;
  for (int i = 0; i < NWAVE - 1; i++){
    if (WAVE[i].z < 0.0 || WAVE[i + 1].z < 0.0) continue;
    vec2 a = WAVE[i].xy * vec2(asp, 1.0), ab = WAVE[i + 1].xy * vec2(asp, 1.0) - a;
    float L = length(ab), t = clamp(dot(P - a, ab) / (L * L), 0.0, 1.0), dd = length(P - a - ab * t);
    if (dd < best){ best = dd; tn = ab / L; a0 = a; at0 = acc; sAl = acc + t * L; sAc = dot(P - a, vec2(-tn.y, tn.x)); }
    acc += L;
  }
  float w = 1.0 / F / uCanvasK.y;                   // a course's width on the canvas (in canvas heights)
  float k = floor(sAc / w), Lc = w * 3.6;
  float hk = hash12(vec2(k, 70.5));
  float j = floor(sAl / Lc + hk * 3.0);
  float hj = hash12(vec2(k * 13.1 + j, 211.0));
  float sc = (j + 0.5 + (hj - 0.5) * 0.3 - hk * 3.0) * Lc, ac = (k + 0.5 + (hj - 0.5) * 0.25) * w;
  vec2 pc = a0 + tn * (sc - at0) + vec2(-tn.y, tn.x) * ac;
  vec3 cen = transpose(uCanvasM) * normalize(vec3((pc.x / asp - 0.5) * uCanvasK.x, (uCanvasK.z - pc.y) * uCanvasK.y, -1.0));
  vec3 vc = (viewMatrix * vec4(cen, 0.0)).xyz, vp = (viewMatrix * vec4(d, 0.0)).xyz;
  gS = vec4(toScreen(vc) - toScreen(vp), floor(fract(hj * 7.31 + k * 0.137 + 0.77) * 1024.0) / 1024.0, uPxScale / F);
}
// Over the hills the courses run along the skyline, one brush wide each, stacked up from the ridge: the
// skyline where you stand, all round (see horizonAt), in angles. (Laid on the canvas's plane along the
// painting's own skyline, beyond its frame their centres fell far from the ridge and none were drawn: the
// band there was a smear, with a seam where it met the strokes.)
void ridgeStroke(vec3 d, float F){
  float a = atan(d.x, d.z), e = asin(clamp(d.y, -1.0, 1.0));
  float w = 1.0 / F, ab = e - horizonAt(a, vec4(1, 0, 0, 0));
  float k = floor(ab / w), n = floor(6.2831853 / (w * 3.6)), Lc = 6.2831853 / n;   // (a whole number of strokes round)
  float hk = hash12(vec2(k, 83.5));
  float j = floor((a + 3.1415927) / Lc + hk * 3.0);
  float hj = hash12(vec2(k * 13.1 + mod(j, n), 307.0));
  float sc = (j + 0.5 + (hj - 0.5) * 0.3 - hk * 3.0) * Lc - 3.1415927, ac = (k + 0.5 + (hj - 0.5) * 0.25) * w;
  float el = horizonAt(sc, vec4(1, 0, 0, 0)) + ac;
  vec3 cen = vec3(sin(sc) * cos(el), sin(el), cos(sc) * cos(el));
  vec3 vc = (viewMatrix * vec4(cen, 0.0)).xyz, vp = (viewMatrix * vec4(d, 0.0)).xyz;
  gS = vec4(toScreen(vc) - toScreen(vp), floor(fract(hj * 7.31 + k * 0.137 + 0.53) * 1024.0) / 1024.0, uPxScale / F);
}
// the great spiral's courses: ovals round its eye, and in the eye straight courses along its length
void ovalStroke(vec3 d, int vi, float F){
  float ringW = 1.0 / F, salt = float(vi);
  vec2 o = ovalQ(vi, d), oc; float ro = length(o), k, hj;
  if (ro < EYE_R * uVP[vi].x){
    k = floor(o.y / ringW); float hk = hash12(vec2(k, salt * 7.0 + 90.5)), Lc = ringW * 3.6;
    float j = floor(o.x / Lc + hk * 3.0); hj = hash12(vec2(k * 13.1 + j, salt * 3.0 + 91.0));
    oc = vec2((j + 0.5 + (hj - 0.5) * 0.3 - hk * 3.0) * Lc, (k + 0.5 + (hj - 0.5) * 0.25) * ringW);
    k += 500.0;
  } else {
    k = floor(ro / ringW); float rk = (k + 0.5) * ringW, phi = atan(o.y, o.x);
    float n = max(3.0, floor(6.2831 * rk / (ringW * 3.6)));
    float hk = hash12(vec2(k, salt * 7.0 + 0.5));
    float j = floor(phi / 6.2831 * n + hk * 3.0);
    hj = hash12(vec2(k * 13.1 + mod(j, n), salt * 3.0 + 1.0));
    float phc = (j + 0.5 + (hj - 0.5) * 0.3 - hk * 3.0) / n * 6.2831, rc = rk + (hj - 0.5) * ringW * 0.25;
    oc = rc * vec2(cos(phc), sin(phc));
  }
  vec3 cen = ovalDir(vi, oc);
  vec3 vc = (viewMatrix * vec4(cen, 0.0)).xyz, vp = (viewMatrix * vec4(d, 0.0)).xyz;
  gS = vec4(toScreen(vc) - toScreen(vp), floor(fract(hj * 7.31 + k * 0.137 + salt * 0.311) * 1024.0) / 1024.0, uPxScale / F);
}
void strokeCellSky(vec3 d, float F){
  int src = skySource(d);
  if (src >= 200){                                                // round a star
    vec3 C = uStars[src - 200].xyz, U = normalize(cross(C, vec3(0.0, 1.0, 0.0)));
    ringStroke(d, C, U, cross(C, U), F, 50.0 + float(src - 200)); return;
  }
  if (src == 101){                                                // round the moon
    vec3 U = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
    ringStroke(d, uMoonDir, U, cross(uMoonDir, U), F, 40.0); return;
  }
  if (src == 100){ waveStroke(d, F); return; }
  if (src == 102){ ridgeStroke(d, F); return; }
  if (src < 0){ ringStroke(d, vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0), F, 11.0); return; }
  if (src == 0){ ovalStroke(d, 0, F); return; }
  if (acos(clamp(dot(d, uVC[src]), -1.0, 1.0)) < 0.7 / F){ strokeCellDir(d, F); return; }   // the very eye of a vortex
  ringStroke(d, uVC[src], uVU[src], uVV[src], F, float(src));
}
`;
