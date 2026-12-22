import * as THREE from 'three';
import { NOISE, UNIFORMS, FRAG, SKY } from './glsl.js';
import { CYP_TREES, heightAt, heightParts, MAP_N, WATER_Y, LAKE, START, VIEW, mulberry32, snoise2 } from './world.js';

const V3 = THREE.Vector3;

function makeMat(S, vs, fs, extra = {}, opts = {}, sky = false) {
  const pre = NOISE + UNIFORMS + `#define WATER_Y ${WATER_Y.toFixed(2)}\nconst vec2 START_XZ = vec2(${START.x.toFixed(2)}, ${START.z.toFixed(2)});\nconst vec2 VIEW_FWD = vec2(${(-Math.sin(VIEW.yaw)).toFixed(4)}, ${(-Math.cos(VIEW.yaw)).toFixed(4)});\n`;
  return new THREE.ShaderMaterial({
    uniforms: { ...S, ...extra },
    vertexShader: pre + vs,
    fragmentShader: pre + FRAG + (sky ? SKY : '') + fs,
    ...opts,
  });
}

// ---------------------------------------------------------------- sky
function buildSky(S) {
  const geo = new THREE.SphereGeometry(1500, 64, 32);
  const mat = makeMat(S, /* glsl */ `
    varying vec3 vDir;
    void main(){
      vDir = position;
      vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      gl_Position = p.xyww;
      gl_Position.z = p.w * 0.99999;
    }`, /* glsl */ `
    uniform float uSkySeedF;
    varying vec3 vDir;
    void main(){
      vec3 d = normalize(vDir);
      vec3 tang, wd;
      // which stroke this is, and so the moment it was last painted: the sky is shaded as it was then
      strokeCellSky(d, uSkySeedF * 1.7);   // the sky's strokes are finer than the land's: about 0.6% of the canvas height, as measured
      float tPaint = repaintStart(gS.z, repaintEpoch(gS.z, uSwirlT));
      vec3 col = skyShade(d, tang, wd, tPaint);
      vec3 wp = cameraPosition + d * 1000.0;
      vec3 T = tang - d * dot(tang, d);
      vec2 seeds = vec2(vnoise3(wd * uSkySeedF), vnoise3(wd * uSkySeedF + 31.7));
      seeds = clamp((seeds - 0.5) * 1.6 + 0.5, 0.0, 1.0);
      writeOut(col, gSkyId, 0.0, screenDir(wp, T), seeds);
    }`, {}, { side: THREE.BackSide, depthWrite: false }, true);
  // Drawn after everything solid, and only where nothing stands in front (its depth lies just short of the
  // far plane): the sky is the costliest thing to shade, and laid first, under the land, most of it was
  // shaded only to be painted over.
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 1000;
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------- terrain
function buildTerrain(S, world) {
  const SEG = 400, EXT = 760;
  const map = (u) => EXT * (0.28 * u + 0.72 * u * u * u); // dense near the middle, sparse at the mountains
  const pos = new Float32Array((SEG + 1) * (SEG + 1) * 3), hills = new Float32Array((SEG + 1) * (SEG + 1) * 4), pin = new Float32Array((SEG + 1) * (SEG + 1)), lay = [0, 0, 0, 0];
  // (the far villages stand on the hills, and the hills hold still beneath them in a dream)
  const holdAt = (x, z) => { let k = 1; for (const v of world.villages) k = Math.min(k, Math.max(0, Math.min(1, (Math.hypot(x - v.x, z - v.z) - v.r) / 50))); return k; };
  let o = 0, q = 0;
  for (let j = 0; j <= SEG; j++) {
    const z = map((j / SEG) * 2 - 1);
    for (let i = 0; i <= SEG; i++) {
      const x = map((i / SEG) * 2 - 1);
      pos[o++] = x; pos[o++] = heightParts(x, z, lay); pos[o++] = z;
      pin[q / 4] = holdAt(x, z); hills[q++] = lay[0]; hills[q++] = lay[1]; hills[q++] = lay[2]; hills[q++] = lay[3];
    }
  }
  const idx = new Uint32Array(SEG * SEG * 6);
  o = 0;
  for (let j = 0; j < SEG; j++) for (let i = 0; i < SEG; i++) {
    const a = j * (SEG + 1) + i, b = a + 1, c = a + SEG + 1, d = c + 1;
    idx[o++] = a; idx[o++] = c; idx[o++] = b; idx[o++] = b; idx[o++] = c; idx[o++] = d;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aHill', new THREE.BufferAttribute(hills, 4));   // (the three ranges of hills here, and the land beneath)
  geo.setAttribute('aMove', new THREE.BufferAttribute(pin, 1));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();

  const tPatch = new THREE.DataTexture(world.patch, MAP_N, MAP_N, THREE.RGBAFormat);
  tPatch.magFilter = tPatch.minFilter = THREE.NearestFilter; tPatch.needsUpdate = true;
  const tRoad = new THREE.DataTexture(world.road, MAP_N, MAP_N, THREE.RGBAFormat);
  tRoad.magFilter = tRoad.minFilter = THREE.LinearFilter; tRoad.needsUpdate = true;

  const mat = makeMat(S, /* glsl */ `
    attribute vec4 aHill; attribute float aMove;
    varying vec3 vW; varying vec3 vN; varying vec3 vRest; varying vec3 vLay;
    void main(){
      vec3 p = position;
      vRest = position;
      // In a dream each of the three ranges of hills rises and sinks on its own: slow swells run round
      // each, the near range one way, the middle the other, the far one slowest, so their outlines slide
      // over one another. (Each range's height is scaled where it stands and the land takes the highest,
      // as at rest, so the ranges stay joined where one meets the next; the land you walk on never moves.)
      vec3 L = aHill.xyz; float g = aHill.w;
      float ang = atan(p.z, p.x);
      vec3 sw = 1.0 + dreamMove() * 0.3 * sin(uTime * vec3(0.23, 0.17, 0.11) + ang * vec3(2.0, -3.0, 1.0) + vec3(0.0, 2.1, 4.2));
      float hm = max(g, max(L.x, max(L.y, L.z)));
      p.y += (max(g, max(L.x * sw.x, max(L.y * sw.y, L.z * sw.z))) - hm) * smoothstep(370.0, 430.0, length(p.xz)) * aMove;
      // (which range this is, for its colour)
      vLay = vec3(step(g, L.x) * step(L.y, L.x) * step(L.z, L.x), step(g, L.y) * step(L.x, L.y) * step(L.z, L.y), step(g, L.z) * step(L.x, L.z) * step(L.y, L.z));
      vW = p; vN = normal;
      gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
    }`, /* glsl */ `
    uniform sampler2D tPatch; uniform sampler2D tRoad;
    varying vec3 vW; varying vec3 vN; varying vec3 vRest; varying vec3 vLay;
    void main(){
      vec3 n = normalize(vN);
      float dist = length(cameraPosition - vW);
      vec2 seeds = strokeSeeds(vRest, dist);
      // Stroke size follows distance alone. Sizing them by viewing angle as well (to broaden the near
      // ground) made them swap constantly as you walk, and any fixed minimum shatters the near ground.
      strokeCellMoved(vRest, vW, dist);
      float sx = seeds.x, sy = seeds.y;
      vec2 muv = (vW.xz + 512.0) / 1024.0;
      vec2 jit = vec2(snoise(vec3(vW.xz * 0.11, 1.0)), snoise(vec3(vW.xz * 0.11, 7.0))) * 1.4 / 1024.0;
      vec4 P = texture(tPatch, muv + jit);
      vec4 R = texture(tRoad, muv);
      float type = floor(P.r * 255.0 / 32.0 + 0.5);
      float ang = P.g * 3.14159; float prnd = P.b;
      vec3 fdir = vec3(cos(ang), 0.0, sin(ang));
      vec2 perp = vec2(-fdir.z, fdir.x);
      float stripe = sin(dot(vW.xz, perp) * 2.3 + prnd * 20.0 + snoise(vec3(vW.xz * 0.05, 4.0)) * 2.0);
      float st = smoothstep(-0.3, 0.3, stripe);
      vec3 contour = cross(n, vec3(0.0, 1.0, 0.0)); float sl = length(contour);
      vec2 cn = vec2(snoise(vec3(vW.xz * 0.016, 3.0)), snoise(vec3(vW.xz * 0.016, 9.0)));
      vec3 curl = normalize(vec3(cn.x, 0.0, cn.y) + vec3(1e-3, 0.0, 0.0));
      vec3 meadowT = sl > 0.03 ? normalize(mix(curl, contour / sl, smoothstep(0.08, 0.35, sl))) : curl;
      vec3 T = meadowT;
      vec3 base;
      if (type < 0.5) {            // meadow
        base = mix(vec3(0.22, 0.45, 0.22), vec3(0.5, 0.68, 0.27), sx);
        base = mix(base, vec3(0.7, 0.74, 0.34), smoothstep(0.72, 0.97, sy) * 0.7);
        base = mix(base, vec3(0.14, 0.34, 0.32), smoothstep(0.3, 0.05, sy) * 0.6);
      } else if (type < 2.5) {     // ploughed earth, furrows converging in perspective
        base = mix(vec3(0.4, 0.25, 0.2), vec3(0.7, 0.46, 0.22), st);
        base = mix(base, vec3(0.36, 0.28, 0.56), (1.0 - st) * smoothstep(0.5, 0.1, sy) * 0.85);
        base = mix(base, vec3(0.9, 0.58, 0.26), smoothstep(0.8, 1.0, sx) * 0.6);
        T = fdir;
      } else if (type < 3.5) {     // lavender rows
        base = mix(vec3(0.26, 0.46, 0.26), vec3(0.5, 0.42, 0.8), st);
        base = mix(base, vec3(0.72, 0.56, 0.88), smoothstep(0.72, 1.0, sx) * st * 0.7);
        T = fdir;
      } else if (type < 4.5) {     // young crops
        base = mix(vec3(0.8, 0.68, 0.35), vec3(0.34, 0.6, 0.24), st);
        base = mix(base, vec3(0.55, 0.76, 0.3), sx * 0.4);
        T = fdir;
      } else {                     // olive grove ground
        base = mix(vec3(0.5, 0.58, 0.32), vec3(0.74, 0.65, 0.4), sx);
        base = mix(base, vec3(0.42, 0.48, 0.58), smoothstep(0.3, 0.05, sy) * 0.6);
      }
      // roads: pale ochre, strokes run along the road
      float rm = R.r;
      vec3 rdir = normalize(vec3(R.g * 2.0 - 1.0, 0.0, R.b * 2.0 - 1.0) + vec3(1e-4, 0.0, 0.0));
      base = mix(base, mix(vec3(0.88, 0.76, 0.52), vec3(0.78, 0.56, 0.32), sx), rm);
      T = normalize(mix(T, rdir, rm));
      // shore
      float shore = smoothstep(1.0, 0.0, vW.y - WATER_Y);
      base = mix(base, mix(vec3(0.8, 0.72, 0.5), vec3(0.3, 0.56, 0.52), sy), shore * 0.85);
      // At night the land takes the painting's colours: deep blue-greens and ultramarine, with lighter
      // blue-green strokes where the moon catches it. The fields keep only a little of their own hue.
      // (laid on strongly: the blue moonlight greys them)
      // The land stays darker than the sky, as in the painting, even where it faces the moon.
      // (measured from the painting: slate blues and grey-greens)
      // (measured again on the fields left of the cypress: deep blue #2d435c, dark grey #323c45, olive #565b4d)
      vec3 nightLand = mix(vec3(0.14, 0.25, 0.35), vec3(0.3, 0.33, 0.25), smoothstep(0.35, 0.9, sx));   // slate blue to olive
      nightLand = mix(nightLand, vec3(0.12, 0.16, 0.3), smoothstep(0.5, 0.12, sy) * 0.85);              // deep blue
      nightLand = mix(nightLand, vec3(0.44, 0.54, 0.5), smoothstep(0.82, 0.97, sy) * 0.8);              // moonlit
      base = mix(base, mix(nightLand, base * 0.6, 0.15), uNight);
      // the Alpilles
      float rC = length(vW.xz), rS = length(vW.xz - START_XZ);
      float mt = max(smoothstep(290.0, 420.0, rC), smoothstep(200.0, 260.0, rS)) * smoothstep(5.0, 18.0, vW.y + snoise(vec3(vW.xz * 0.01, 2.0)) * 6.0);
      // in the painting's view, everything across the valley beyond the trees is hills
      float inView = smoothstep(0.45, 0.6, dot((vW.xz - START_XZ) / max(rS, 1.0), VIEW_FWD));
      mt = max(mt, smoothstep(215.0, 290.0, rS + snoise(vec3(vW.xz * 0.02, 5.0)) * 25.0) * inView);   // (from the near hill at the far left on)
      float ridge = snoise(vec3(vW.xz * 0.03, vW.y * 0.05));
      // the hills in the painting's blues: mid blue with lighter and deeper strokes
      // (at night, as measured from the painting: teal blues with grey-green lights)
      vec3 mcol = mix(mix(vec3(0.2, 0.27, 0.58), vec3(0.11, 0.22, 0.56), uNight), mix(vec3(0.4, 0.5, 0.8), vec3(0.26, 0.42, 0.74), uNight), sx);
      mcol = mix(mcol, mix(vec3(0.13, 0.19, 0.44), vec3(0.14, 0.2, 0.32), uNight), smoothstep(0.0, -0.5, ridge) * 0.6);
      mcol = mix(mcol, mix(vec3(0.55, 0.64, 0.88), vec3(0.5, 0.62, 0.6), uNight), smoothstep(0.5, 0.9, ridge) * smoothstep(0.6, 0.9, sy) * 0.5);
      // and, as in the painting, light blue strokes running along them, so they roll rather than lie flat
      mcol = mix(mcol, mix(vec3(0.5, 0.64, 0.95), vec3(0.48, 0.66, 0.78), uNight), smoothstep(0.72, 0.95, sy) * smoothstep(0.1, 0.5, ridge + 0.4) * 0.45);
      // Each range in its own colour, as painted (measured on MoMA's photograph): the far hills at the left a
      // lighter teal-blue (#356079), the hill left of the spire indigo (#293255) with strong blue, the rounded
      // hill right of it mid blue, the long ridge in front at the right a cobalt (#2d4b75, #46647a); the big hill
      // behind that ridge near black (below)
      vec2 relH = vW.xz - START_XZ; float fH = dot(relH, VIEW_FWD);
      float bH = atan(relH.y * VIEW_FWD.x - relH.x * VIEW_FWD.y, fH);
      float farL = smoothstep(-0.2, -0.3, bH) * inView;
      mcol = mix(mcol, mix(vec3(0.27, 0.4, 0.58), vec3(0.46, 0.68, 0.72), smoothstep(0.7, 0.92, sx)), farL * 0.8 * uNight);
      float indigo = smoothstep(-0.3, -0.2, bH) * smoothstep(0.02, -0.06, bH) * inView;
      mcol = mix(mcol, mix(vec3(0.27, 0.3, 0.55), vec3(0.12, 0.3, 0.58), smoothstep(0.6, 0.85, sx)), indigo * 0.7 * uNight);
      float front = smoothstep(0.2, 0.3, bH) * smoothstep(450.0, 425.0, fH) * inView;
      mcol = mix(mcol, mix(vec3(0.2, 0.33, 0.66), vec3(0.34, 0.5, 0.66), smoothstep(0.75, 0.95, sx)), front * 0.9 * uNight);
      // and out of the painting's view each range in one of those colours, so they stand apart one behind
      // the other: the near range cobalt, the middle indigo, the far range the lighter teal-blue
      float outV = (1.0 - inView) * uNight * 0.75;
      mcol = mix(mcol, mix(vec3(0.2, 0.33, 0.66), vec3(0.34, 0.5, 0.66), smoothstep(0.75, 0.95, sx)), vLay.x * outV);
      mcol = mix(mcol, mix(vec3(0.27, 0.3, 0.55), vec3(0.12, 0.3, 0.58), smoothstep(0.6, 0.85, sx)), vLay.y * outV);
      mcol = mix(mcol, mix(vec3(0.27, 0.4, 0.58), vec3(0.46, 0.68, 0.72), smoothstep(0.7, 0.92, sx)), vLay.z * outV);
      // (by night their blues saturated, as measured: #254775 deep, #3a5c78 and #506f85 lighter, not greyed lilac)
      mcol = mix(vec3(dot(mcol, vec3(0.299, 0.587, 0.114))), mcol, 1.0 + 0.35 * uNight) * mix(vec3(1.0), vec3(0.87, 1.02, 0.91), uNight);   // (and toward teal: they came out violet)
      base = mix(base, mcol * (1.0 - 0.4 * uNight), mt);   // the hills stand darker than the night sky
      // and the high hill under the moon is nearly black-blue, as Vincent painted it
      // (only the big hill on the painting's right, behind the long ridge in front of it)
      vec2 rel = vW.xz - START_XZ;
      float bRight = atan(rel.y * VIEW_FWD.x - rel.x * VIEW_FWD.y, dot(rel, VIEW_FWD));
      base = mix(base, vec3(0.06, 0.08, 0.14), smoothstep(0.22, 0.3, bRight) * smoothstep(480.0, 530.0, dot(rel, VIEW_FWD)) * smoothstep(25.0, 50.0, vW.y) * inView * mt * uNight * 0.8);
      T = normalize(mix(T, sl > 0.03 ? contour / sl : T, mt));
      // across the valley, as in the painting, the hills' strokes slant up to the right
      vec3 rightW = vec3(-VIEW_FWD.y, 0.0, VIEW_FWD.x);
      T = normalize(mix(T, normalize(T * sign(dot(T, rightW) + 1e-4) + vec3(0.0, 0.75, 0.0)), mt * inView));
      T = normalize(T - n * dot(T, n) + vec3(1e-5));
      // Each range of hills brushed as painted (measured on MoMA's photograph): right under its own ridge
      // the strokes run along the outline, rising and falling with it; below that they come down the
      // hill's face toward you, slanting up to the right, square to the ridge above and leaning with it, so
      // the hill reads as a rounded form (see horizonAt in world.js). (Run along the ridge all the way down,
      // the hills were ploughed in level lines; along each spot's own fall line, the bumps of the land
      // turned every stroke its own way.)
      float rng = vLay.x + vLay.y + vLay.z;
      if (mt * rng > 0.01){
        vec4 ch = vLay.x > 0.5 ? vec4(0, 1, 0, 0) : (vLay.y > 0.5 ? vec4(0, 0, 1, 0) : vec4(0, 0, 0, 1));
        vec3 Vd = normalize(vW - cameraPosition), Wd = skylineTangent(Vd, ch);
        vec3 Ts = cross(n, cross(Vd, Wd));
        if (dot(Ts, Wd) < 0.0) Ts = -Ts;
        Ts = normalize(Ts + vec3(1e-5));
        float below = horizonAt(atan(Vd.x, Vd.z), ch) - asin(clamp(Vd.y, -1.0, 1.0));   // (how far under its ridge, in angle)
        vec3 Th = normalize(mix(normalize(vec3(0.0, 1.0, 0.0) + Ts * 0.9), Ts, smoothstep(0.045, 0.012, below)));
        T = normalize(mix(T, Th, mt * rng));
      }
      // (the hills' strokes finer than the land's, as measured: some 0.3% of the canvas wide)
      float sDist = dist * mix(1.0, 0.8, mt);
      strokeCellAlong(vRest, vW, sDist, T, 6.0);   // long strokes, side by side
      // The hills' strokes all much the same width near and far, as painted: not stepping between one size
      // and twice it with distance, as the land's do, but each drawn at the size its distance calls for
      // (its centres still laid at the stepped spacing, so none slides as you walk)
      { float sc = strokeScale(vRest, vW, sDist); gS.w *= mix(1.0, exp2(log2(max(sDist * uStrokeWorld, 1e-4))) / sc, mt * 0.85); }
      float ao = 1.0 - R.a * 0.62;
      vec3 col = shadeLit(base, n, ao);
      // the far hills turn away from the moon, but the painting gives them their blues all the same
      col = mix(col, base * 0.95, uNight * max(mt * 0.7, 0.45));   // (and the land its deep blue-greens)
      col *= 1.0 - 0.2 * uNight * (1.0 - mt);   // (the low land by night a fifth darker still, as measured: slate, not pale)
      // (and the fields across the valley, left of the cypress, darker again: measured #2d435c and #323c45 there)
      col *= 1.0 - 0.25 * uNight * (1.0 - mt) * inView * smoothstep(90.0, 140.0, rS);
      col += lampLight(vW, base);
      col = nightShift(col);
      col = applyFog(col, dist);
      // no contour lines across the land (the skyline keeps its own), except where one far hill stands in front of another
      writeOut(col, 1.0, step(0.5, mt) * step(250.0, rS), screenDir(vW, T), seeds);
    }`, { tPatch: { value: tPatch }, tRoad: { value: tRoad } });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------- cypresses
// Vincent's cypress is not a column but a cluster of flame tongues: a tall central flame with shorter
// ones round it, each tapering to a point and curving upward, the lower ones leaning out, so the
// silhouette is ragged with many tips. Where tongues overlap, the outline pass draws umber lines.
function cypressGeometry(seed) {
  const R = mulberry32(seed);
  const pos = [], nor = [], tan = [], info = [], idx = [];
  const NT = 9, RINGS = 28, SEG = 10;
  let base = 0;
  for (let k = 0; k < NT; k++) {
    const main = k === 0;
    const H = main ? 1.0 : 0.45 + R() * 0.45;
    const y0 = main ? 0.0 : R() * 0.1;
    const ang = (k / NT) * Math.PI * 2 + R() * 0.8;
    const off = main ? 0.0 : 0.22 + R() * 0.28;
    const lean = main ? 0.06 : 0.14 + R() * 0.2 * (1.2 - H);       // lower tongues lean further out
    const rad = main ? 0.5 : 0.28 + R() * 0.16;
    const ph = R() * 6.28, wig = main ? 0.12 : 0.1 + R() * 0.12;
    // swoosh: the tongue twists round the trunk as it rises, swings in an S, and its tip hooks over
    const twist = (R() < 0.5 ? -1 : 1) * (0.5 + R() * 0.7);
    const hookA = ang + (R() < 0.5 ? -1.6 : 1.6), hook = 0.12 + R() * 0.16;
    const spine = (t) => {
      const at = ang + twist * t, rr = off + lean * t * t;
      const hk = hook * Math.pow(Math.max(0, t - 0.6) / 0.4, 2);
      return [
        Math.cos(at) * rr + Math.sin(t * 4.2 + ph) * wig * t + Math.cos(hookA) * hk,
        y0 + (H - y0) * t,
        Math.sin(at) * rr + Math.cos(t * 3.6 + ph) * wig * t + Math.sin(hookA) * hk,
      ];
    };
    const tr = R();
    for (let j = 0; j <= RINGS; j++) {
      const t = j / RINGS;
      const c = spine(t), c2 = spine(Math.min(1, t + 0.02)), c1 = spine(Math.max(0, t - 0.02));
      let tx = c2[0] - c1[0], ty = c2[1] - c1[1], tz = c2[2] - c1[2];
      const tl = Math.hypot(tx, ty, tz); tx /= tl; ty /= tl; tz /= tl;
      // a rounded foot, a full body and a sharp tip
      const r = rad * Math.pow(1 - t, 0.8) * Math.min(1, (t + 0.06) / 0.22);
      for (let s = 0; s <= SEG; s++) {
        const a = (s / SEG) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        pos.push(c[0] + ca * r, c[1], c[2] + sa * r);
        const ny = rad / Math.max(0.2, H - y0) * 0.8;
        const nl = Math.hypot(ca, ny, sa);
        nor.push(ca / nl, ny / nl, sa / nl);
        tan.push(tx, ty, tz);
        info.push(tr, t, k === 0 ? 1 : 0);
      }
    }
    for (let j = 0; j < RINGS; j++) for (let s = 0; s < SEG; s++) {
      const a = base + j * (SEG + 1) + s, b = a + SEG + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
    base += (RINGS + 1) * (SEG + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('aTan', new THREE.Float32BufferAttribute(tan, 3));
  geo.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 3));
  geo.setIndex(idx);
  return geo;
}

// The painting's own cypress, drawn on the canvas as seen from the start: each tongue of flame is given
// by its foot (below the canvas) and its tip, where MoMA's photograph has them, and stands at its own
// depth, so it keeps that outline on the canvas. A broad foot of flames, most of them to the right, the
// tall spire swaying in an S to its point, and every tongue waving as it rises and hooking at its tip.
const CYPRESS_TONGUES = [ // foot u, tip u, tip v, half width at the foot (of the canvas's width), depth (m, for the spire's tree), phase, hook (+ right)
  [0.17, 0.152, 0.316, 0.03, 16.7, 0.8, -0.6],   // the long tongue down the left side
  [0.31, 0.335, 0.585, 0.05, 16.8, -1.42, -1.7],  // the big round flame on the right of the spire, its tip leaning in
  [0.42, 0.41, 0.775, 0.05, 16.2, 0.4, -0.6],     // the one below it at the right, leaning in too (sky between the two, as painted)
  [0.405, 0.43, 0.785, 0.012, 16.0, 3.0, 1.4],    // and the thin curl off its tip
  [0.25, 0.266, 0.613, 0.022, 16.4, 0.5, 0.4],    // the thin flame between the spire and the big one, closing the gap
  [0.136, 0.124, 0.78, 0.036, 16.0, 2.2, -1],    // low on the left
  [0.205, 0.226, 0.44, 0.03, 16.0, 1.4, 1, 1],      // and in front, inside the outline, so their edges draw
  [0.168, 0.186, 0.55, 0.03, 15.6, 2.9, -1, 1],     // lines (kept inside it: no spikes of them against the sky)
  [0.243, 0.258, 0.69, 0.036, 15.4, 1.7, -1, 1],
  [0.2, 0.19, 0.62, 0.034, 15.2, 0.9, -1, 1],
  [0.27, 0.28, 0.8, 0.05, 15.9, 2.0, 1, 1],        // filling the foot, as the painting's flames do
  [0.15, 0.16, 0.9, 0.04, 15.2, 2.7, -1, 1],
];
// which of the three trees each flame belongs to (see CYP_TREES): the left ones and those in front of the
// spire to its tree, the round flame at the right and those round it to the nearer tree, the low one at
// the right and its curl to the small far one
const CYPRESS_TREE = [0, 1, 2, 2, 1, 0, 0, 0, 1, 0, 1, 0];
// the spire and trunk: [v, centre u, half width], measured from the photograph
const CYPRESS_SPIRE = [[1.06, 0.2, 0.05], [0.6, 0.199, 0.048], [0.5, 0.197, 0.045], [0.4, 0.199, 0.035], [0.33, 0.206, 0.022],
  [0.3, 0.209, 0.016], [0.25, 0.202, 0.011], [0.2, 0.193, 0.008], [0.14, 0.19, 0.006], [0.1, 0.194, 0.004], [0.07, 0.199, 0.0]];
// and the outline of the whole tree, [v, left u, right u], measured from the photograph: the flames
// lie on one dark mass, so no sky shows between them
// (on the right it stays inside the flames there, so their round bellies make the outline, with sky
// between them up where they part)
const CYPRESS_BODY = [[1.06, 0.116, 0.42], [1.0, 0.116, 0.4], [0.9, 0.119, 0.36], [0.8, 0.122, 0.32], [0.75, 0.13, 0.29],
  [0.7, 0.155, 0.292], [0.65, 0.15, 0.285], [0.6, 0.146, 0.255], [0.5, 0.146, 0.242], [0.4, 0.158, 0.234], [0.35, 0.165, 0.226], [0.32, 0.19, 0.225]];
const cypSpire = (v) => {
  let k = 0; while (k < CYPRESS_SPIRE.length - 2 && CYPRESS_SPIRE[k + 1][0] > v) k++;
  const [v0, u0, w0] = CYPRESS_SPIRE[k], [v1, u1, w1] = CYPRESS_SPIRE[k + 1], f = Math.min(1, Math.max(0, (v - v0) / (v1 - v0)));
  return [u0 + (u1 - u0) * f, w0 + (w1 - w0) * f];
};
const cypBody = (v) => {
  let k = 0; while (k < CYPRESS_BODY.length - 2 && CYPRESS_BODY[k + 1][0] > v) k++;
  const [v0, l0, r0] = CYPRESS_BODY[k], [v1, l1, r1] = CYPRESS_BODY[k + 1], f = Math.min(1, Math.max(0, (v - v0) / (v1 - v0)));
  return [l0 + (l1 - l0) * f, r0 + (r1 - r0) * f];
};
const CYP_VF = 1.06;   // (the canvas's foot, a little below its edge, where the tongues stand)
// the tongues: the spire first, then the two trees' bodies (a little behind their flames, and just inside the
// outline, so the flames' own edges draw the contour; the spire's tree to the left of the seam between them,
// the nearer tree's to its right), then the flames, each at its own tree's depth: [..., tree]
const CYP_SEAM = 0.25, CYP_B_RIGHT = 0.4;
const cypTongues = (D) => [[0.2, 0.199, 0.07, 0.05, D, 0, 0, 0, 0], [0.29, 0.2, 0.32, 0, D + 0.9, 0, 0, 0, 0],
  [0.32, 0.3, 0.6, 0, D + CYP_TREES[1].dd + 0.9, 0, 0, 0, 1],
  ...CYPRESS_TONGUES.map((tg, i) => { const tr = CYPRESS_TREE[i], o = tg.slice(); o[4] += CYP_TREES[tr].dd; o[7] = o[7] || 0; o[8] = tr; return o; })];
// tongue k at t (0 at its foot, 1 at its tip) -> [u, v, half width] on the canvas
function cypAlong([uf, ut, vt, hw, , ph, hook, inside = 0], k, t) {
  const v = CYP_VF + (vt - CYP_VF) * t;
  if (k === 0) { const [u, w] = cypSpire(v); return [u, v, w]; }
  if (k === 1 || k === 2) {
    let [l, r] = cypBody(v);
    if (k === 1) r = Math.min(r, CYP_SEAM + 0.005); else { l = CYP_SEAM - 0.005; r = Math.max(l, Math.min(r, CYP_B_RIGHT)); }
    return [(l + r) / 2, v, ((r - l) / 2) * 0.94 * Math.min(1, (1 - t) * 6)];
  }
  const sw = Math.sin(t * 4.6 + ph) * 0.026 * Math.sin(Math.PI * Math.min(1, t * 1.1));   // a broad S, as a flame sways
  const hk = Math.pow(Math.max(0, t - 0.5) / 0.5, 2) * 0.025 * hook;   // and curls over at its tip
  // a flame's shape: full to half way up, then rounding in to its point (convex like a candle's flame,
  // as the painting's are: never drawn in to a thorn)
  const e = Math.max(0, (t - 0.55) / 0.45);
  const w = hw * (1 - e * e) * (0.94 + 0.06 * Math.sin(t * 7.0 + ph * 2.0));
  // (kept inside the tree's measured left edge; on the right the flames make the outline)
  let u = uf + (ut - uf) * Math.pow(t, 1.3) + sw + hk;
  if (v > 0.32) u = Math.max(u, cypBody(v)[0] + w * 0.9);
  if (inside) u = Math.min(u, cypBody(v)[1] - w * 0.6);
  return [u, v, w];
}
// The painting's umber lines, traced from MoMA's photograph (scripts in tools: the photograph's brown
// over the cypress, thinned to its middle lines, each the longest run through its piece): some thirty
// long strokes, broad S-curves up the flames and a few short ones up the spire, each [u, v, half width
// in canvas widths] from its foot up. (Drawn along every flame's edge they made a lattice the painting
// hasn't: its lines are fewer, broader, and seldom cross.)
const CYPRESS_LINES = [
  [[0.1933,0.3877,0.0025],[0.1922,0.3804,0.0027],[0.1928,0.3701,0.0033],[0.1909,0.3501,0.003],[0.1938,0.3191,0.0029],[0.1929,0.3163,0.0027],[0.1899,0.3155,0.0026]],
  [[0.1745,0.3974,0.0019],[0.1762,0.3962,0.0019],[0.1776,0.3931,0.002],[0.1801,0.3774,0.0023],[0.1808,0.3652,0.0022],[0.1803,0.3367,0.0022]],
  [[0.2025,0.532,0.0029],[0.203,0.5035,0.0024],[0.2019,0.4756,0.0025],[0.2011,0.4708,0.0028],[0.1982,0.4652,0.0032],[0.1975,0.4617,0.0034],[0.1924,0.398,0.0021]],
  [[0.1769,0.4829,0.0021],[0.1769,0.4186,0.0017]],
  [[0.2383,0.5144,0.0025],[0.2388,0.5012,0.0031],[0.2357,0.492,0.0037],[0.2363,0.4841,0.0038],[0.2359,0.4611,0.0036],[0.2368,0.4514,0.003],[0.2368,0.4319,0.0028],[0.2359,0.4253,0.0027]],
  [[0.1924,0.6291,0.0043],[0.194,0.6254,0.0043],[0.1943,0.617,0.0042],[0.1924,0.5946,0.0044],[0.1908,0.5921,0.0045],[0.1861,0.5911,0.0047],[0.1841,0.589,0.0048],[0.1798,0.5733,0.0044],[0.176,0.5654,0.0039],[0.1702,0.5478,0.0035],[0.166,0.5302,0.0039],[0.1624,0.5243,0.005],[0.1595,0.5234,0.0053],[0.1571,0.526,0.0052],[0.1549,0.5337,0.0043],[0.1505,0.5405,0.0033],[0.1484,0.5502,0.0029]],
  [[0.1692,0.5969,0.0024],[0.1663,0.5812,0.0028],[0.1613,0.5605,0.0027],[0.1614,0.5545,0.0025]],
  [[0.2479,0.6218,0.0016],[0.2475,0.6139,0.0016],[0.2486,0.5818,0.0016],[0.2465,0.5618,0.0016]],
  [[0.2465,0.6922,0.0022],[0.2455,0.6837,0.0025],[0.2455,0.6388,0.0029],[0.2475,0.6248,0.0018]],
  [[0.2272,0.7607,0.0034],[0.2259,0.7589,0.0034],[0.2229,0.7486,0.0033],[0.2196,0.731,0.0034],[0.2187,0.7116,0.0043],[0.2208,0.6984,0.0037],[0.2224,0.6966,0.0039],[0.225,0.6956,0.0043],[0.2261,0.6938,0.0042],[0.2264,0.6703,0.0036],[0.2294,0.6612,0.0036],[0.2342,0.6394,0.0028],[0.2383,0.6254,0.0028]],
  [[0.3054,0.7201,0.0024],[0.3024,0.7098,0.0023],[0.3011,0.7013,0.0018],[0.3018,0.6988,0.0019],[0.3056,0.6955,0.0023],[0.3057,0.6903,0.0025],[0.3006,0.6715,0.0021],[0.2984,0.654,0.0027],[0.2925,0.6345,0.0028],[0.2929,0.6273,0.0024]],
  [[0.3557,0.714,0.0022],[0.3581,0.7182,0.0024],[0.3602,0.7273,0.0032],[0.3603,0.7294,0.0033],[0.359,0.7308,0.0033],[0.3552,0.7304,0.003],[0.3524,0.7289,0.003],[0.3309,0.7061,0.0034],[0.317,0.6831,0.0029],[0.3142,0.6752,0.003],[0.3122,0.6649,0.003],[0.3077,0.657,0.0027],[0.3056,0.6503,0.0024],[0.3035,0.6467,0.0024]],
  [[0.2658,0.7231,0.0024],[0.267,0.6994,0.0028],[0.2663,0.6964,0.0026],[0.2626,0.6891,0.0023],[0.2624,0.6867,0.0022]],
  [[0.2856,0.7971,0.0016],[0.2855,0.7856,0.0016],[0.2825,0.7753,0.0022],[0.2808,0.7619,0.0016]],
  [[0.4118,0.9979,0.0031],[0.413,0.9969,0.0031],[0.4139,0.9942,0.0031],[0.4149,0.9845,0.0041],[0.4171,0.9779,0.0053],[0.4175,0.9718,0.0055],[0.4168,0.9688,0.0052],[0.4133,0.9627,0.0043],[0.4118,0.9549,0.004],[0.4099,0.951,0.0041],[0.4016,0.9409,0.0043],[0.3929,0.9337,0.0041],[0.3818,0.9285,0.0038],[0.3659,0.9191,0.004],[0.3568,0.9127,0.0045],[0.3528,0.9083,0.0045],[0.3485,0.9057,0.0047],[0.3471,0.9033,0.0048],[0.3515,0.8796,0.0038],[0.3602,0.8602,0.0038],[0.3688,0.8522,0.0051],[0.3762,0.8329,0.0047],[0.377,0.8135,0.0046],[0.3797,0.8007,0.0037],[0.3779,0.7662,0.0029]],
  [[0.2489,0.9651,0.0026],[0.2475,0.9475,0.0027],[0.2482,0.9354,0.0032],[0.2504,0.9251,0.0038],[0.2589,0.9093,0.0034],[0.2656,0.9002,0.003],[0.2728,0.8857,0.0035],[0.2808,0.8789,0.0029],[0.293,0.863,0.0042],[0.2944,0.8596,0.0044],[0.2955,0.8517,0.0041],[0.2924,0.8311,0.0034],[0.2882,0.8214,0.0043],[0.2863,0.8138,0.0037],[0.2809,0.8103,0.0036],[0.2755,0.8045,0.0042],[0.258,0.7935,0.005],[0.2542,0.7949,0.0042],[0.2493,0.8005,0.0031],[0.2442,0.8024,0.0029],[0.2431,0.8074,0.0027],[0.2433,0.8159,0.0031],[0.2406,0.8256,0.0043],[0.2369,0.8353,0.0044],[0.2239,0.8603,0.0036],[0.2208,0.8729,0.0034],[0.2156,0.8796,0.0038],[0.2127,0.8857,0.0035],[0.2112,0.8966,0.0025]],
  [[0.1522,0.825,0.0018],[0.1581,0.8038,0.0023],[0.1627,0.7971,0.0032],[0.1672,0.785,0.003],[0.1711,0.7686,0.0022]],
  [[0.3422,0.8468,0.0024],[0.3458,0.8141,0.0023],[0.3456,0.7874,0.002],[0.3447,0.7783,0.0019],[0.3431,0.7728,0.0019]],
  [[0.2156,0.8408,0.0024],[0.2152,0.8195,0.0033],[0.2164,0.8074,0.0026],[0.2142,0.7838,0.0026],[0.2127,0.7759,0.0027]],
  [[0.3016,0.8814,0.0019],[0.313,0.8553,0.0018],[0.3161,0.8414,0.002],[0.316,0.8335,0.0028],[0.3133,0.8189,0.0033],[0.3132,0.8068,0.0025],[0.3123,0.7983,0.0021],[0.3083,0.7825,0.0019]],
  [[0.3557,0.8377,0.0016],[0.3572,0.828,0.0017],[0.3562,0.802,0.0018]],
  [[0.1933,0.8917,0.0028],[0.1811,0.8783,0.0031],[0.1732,0.8602,0.0031],[0.1696,0.8456,0.003],[0.1648,0.8171,0.0029]],
  [[0.2533,0.8826,0.0024],[0.259,0.8717,0.0029],[0.2624,0.8584,0.0033],[0.2634,0.8432,0.0033],[0.2634,0.8189,0.0031]],
  [[0.1416,0.8317,0.003],[0.1411,0.8414,0.0034],[0.1443,0.8844,0.0037],[0.1454,0.8905,0.0038],[0.1509,0.9051,0.0045],[0.1522,0.9105,0.0043],[0.1508,0.9144,0.0038],[0.1469,0.9162,0.0034],[0.1437,0.9153,0.0032],[0.1415,0.9124,0.0033],[0.134,0.8935,0.0034],[0.1334,0.8851,0.0029],[0.1296,0.8669,0.0031],[0.1284,0.8547,0.0034],[0.1277,0.839,0.0033],[0.1281,0.8208,0.0025]],
  [[0.4079,0.8572,0.0021],[0.4051,0.8546,0.0021],[0.4031,0.8505,0.0022],[0.4012,0.8341,0.0028],[0.4028,0.8318,0.0027],[0.4074,0.8334,0.0021],[0.4113,0.8335,0.0017]],
  [[0.3069,0.9979,0.0022],[0.3118,0.9926,0.0026],[0.3171,0.9932,0.0034],[0.317,0.9797,0.0033],[0.3162,0.9761,0.0031],[0.3092,0.9627,0.0031],[0.3064,0.9548,0.0028],[0.3003,0.9491,0.0034],[0.2916,0.9342,0.0041],[0.2896,0.9287,0.0038],[0.2885,0.9087,0.0035],[0.2888,0.9008,0.0033],[0.2911,0.8887,0.0031],[0.2934,0.8826,0.0033]],
  [[0.433,0.9985,0.0025],[0.4408,0.9961,0.003],[0.4521,0.9897,0.0047],[0.4595,0.9712,0.0051],[0.4609,0.9536,0.0047],[0.4601,0.9457,0.0042],[0.4602,0.9324,0.0043],[0.4578,0.9209,0.0041],[0.4533,0.9109,0.004],[0.448,0.9028,0.0037],[0.4321,0.8875,0.0032]],
  [[0.2083,0.9663,0.0029],[0.2093,0.9597,0.0029],[0.2091,0.95,0.0031],[0.201,0.9324,0.0024],[0.1919,0.9198,0.0024],[0.173,0.9069,0.0021]],
  [[0.2146,0.6903,0.0018],[0.2139,0.6758,0.0019],[0.2093,0.6521,0.0016]],
  [[0.3185,0.9609,0.0021],[0.3167,0.9427,0.0028],[0.3173,0.9324,0.0029],[0.3238,0.9081,0.0036],[0.328,0.8996,0.0035],[0.3441,0.8772,0.0027]],
  [[0.3654,0.9724,0.0037],[0.3571,0.9603,0.0047],[0.3508,0.9529,0.0047],[0.3481,0.9475,0.0048],[0.3445,0.9366,0.0043],[0.3428,0.9251,0.004],[0.3427,0.9178,0.0037]]
];
// for the shader: every segment (its ends, in canvas widths: v scaled by the canvas's height), its half
// widths and how far along its line each end lies (0 at the foot, 1 at the tip); the segments in runs of
// four, each run's box and segments; and each line's box, runs and length. (A pixel looks only in the
// boxes it lies in: tested against every segment of every line near it, the tree took a millisecond more.)
const CYP_SEG = [], CYP_SEGW = [], CYP_LBOX = [], CYP_LINF = [], CYP_CBOX = [], CYP_CINF = [];
const boxOf = (Q, m) => [Math.min(...Q.map((q) => q[0])) - m, Math.min(...Q.map((q) => q[1])) - m, Math.max(...Q.map((q) => q[0])) + m, Math.max(...Q.map((q) => q[1])) + m];
for (const L of CYPRESS_LINES) {
  // (its corners cut once, so it runs on in a curve)
  const P0 = L.map(([u, v, w]) => [u, v / VIEW.aspect, w]);
  const P = [P0[0], ...P0.slice(1).flatMap((q, i) => { const o = P0[i]; return [o.map((x, k) => 0.75 * x + 0.25 * q[k]), o.map((x, k) => 0.25 * x + 0.75 * q[k])]; }), P0[P0.length - 1]];
  const len = [0]; for (let i = 1; i < P.length; i++) len.push(len[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const tot = len[len.length - 1], mw = (Q) => 1.25 * Math.max(...Q.map((q) => q[2])) + 0.0005;   // (as far as a line is ever looked at: 1.2 half widths)
  CYP_LINF.push([CYP_CINF.length, Math.ceil((P.length - 1) / 4), tot]);
  CYP_LBOX.push(boxOf(P, mw(P)));
  for (let c = 0; c < P.length - 1; c += 4) { const Q = P.slice(c, Math.min(c + 5, P.length)); CYP_CINF.push([CYP_SEG.length + c, Q.length - 1]); CYP_CBOX.push(boxOf(Q, mw(Q))); }
  for (let i = 1; i < P.length; i++) { CYP_SEG.push([P[i - 1][0], P[i - 1][1], P[i][0], P[i][1]]); CYP_SEGW.push([P[i - 1][2], P[i][2], len[i - 1] / tot, len[i] / tot]); }
}
// (all of it in a small float texture, a row each: as constant arrays the shader copied them in for every
// pixel, at more cost than the search)
function cypLineTex() {
  const rows = [CYP_SEG, CYP_SEGW, CYP_CBOX, CYP_CINF, CYP_LBOX, CYP_LINF], W = Math.max(...rows.map((r) => r.length));
  const d = new Float32Array(W * rows.length * 4);
  rows.forEach((r, y) => r.forEach((q, x) => q.forEach((v, k) => { d[(y * W + x) * 4 + k] = v; })));
  const t = new THREE.DataTexture(d, W, rows.length, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true;
  return t;
}
// The way the strokes run, over the canvas: in the painting each flame is brushed along its own edges, so
// the umber lines read as its outline and the greens between them sweep with them. Here, over a grid on the
// canvas, the lines' own directions, each weighted by its nearness (as doubled angles: a stroke has no
// front or back), and how near the nearest is (0 to 1).
const CYP_FLOW = { u0: 0.06, v0: 0.04, u1: 0.5, v1: 1.08, nu: 88, nv: 208 };
function cypFlowTex() {
  const { u0, v0, u1, v1, nu, nv } = CYP_FLOW, d = new Uint8Array(nu * nv * 4);
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const px = u0 + (i + 0.5) / nu * (u1 - u0), py = (v0 + (j + 0.5) / nv * (v1 - v0)) / VIEW.aspect;
    let c = 0, sn = 0, near = 1e3;
    CYP_SEG.forEach(([ax, ay, bx, by]) => {
      const ex = bx - ax, ey = by - ay, L2 = ex * ex + ey * ey || 1e-12;
      const t = Math.max(0, Math.min(1, ((px - ax) * ex + (py - ay) * ey) / L2));
      const dd = Math.hypot(px - ax - ex * t, py - ay - ey * t);
      if (dd > 0.06) return;
      near = Math.min(near, dd);
      const w = Math.sqrt(L2) / (dd * dd + 1.6e-5), a = 2 * Math.atan2(ey, ex);
      c += w * Math.cos(a); sn += w * Math.sin(a);
    });
    const l = Math.hypot(c, sn) || 1, k = (j * nu + i) * 4;
    d[k] = Math.round((c / l * 0.5 + 0.5) * 255); d[k + 1] = Math.round((sn / l * 0.5 + 0.5) * 255);
    d[k + 2] = Math.round(Math.exp(-near / 0.02) * 255); d[k + 3] = 255;
  }
  const t = new THREE.DataTexture(d, nu, nv, THREE.RGBAFormat);
  t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}
function paintedCypressGeometry(c) {
  const tf = Math.tan((VIEW.vfov * Math.PI) / 360), K = 2 * tf * VIEW.aspect;
  const xs = (u) => (u - 0.5) * K, ys = (v) => ((0.5 - v) * 2 + VIEW.shift) * tf;
  const xo = xs(c.u) * c.D, H = c.h;
  // a point on the canvas at a depth -> metres in the tree's frame (x right, z toward the eye)
  const at = (u, v, d) => [xs(u) * d - xo, c.eyeY + ys(v) * d - c.y, c.D - d];
  const tongues = cypTongues(c.D);
  const pos = [], nor = [], tan = [], info = [], idx = [], flame = [], round = [];
  const SEG = 12, VF = CYP_VF;
  let base = 0;
  tongues.forEach((tg, k) => {
    const [uf, , vt, hw, d, , , , tree] = tg;
    const main = k === 0, mass = k === 1 || k === 2, RINGS = main ? 64 : 36;
    const along = (t) => cypAlong(tg, k, t);   // -> [u, v, half width] along the tongue, t from foot to tip
    // below the canvas each tongue goes straight on down into the ground (wherever the slope has it)
    const cy = Math.cos(c.rot), sy = Math.sin(c.rot);
    const [fx, , fz] = at(uf, VF, d), gy = heightAt(c.x + fx * cy + fz * sy, c.z - fx * sy + fz * cy) - 0.8;
    const vg = Math.max(VF, 0.5 - ((gy - c.eyeY) / d / tf - VIEW.shift) / 2);
    const tr = (k * 0.37) % 1;
    const ny = Math.min(0.6, ((hw * K * d) / ((vt < VF ? VF - vt : 1) * 2 * tf * d)) * 0.8);   // the tongue's taper, tilting its normals up
    // The strokes are laid out on the canvas, as Vincent laid them: each point of every tongue carries where
    // it lies on the canvas (as seen from the start) and how far a step across or up the canvas takes it there,
    // so one lattice of strokes runs on unbroken over the flames where they overlap (one per tongue would
    // flicker where the front tongue changes from pixel to pixel). [u, v, depth] and [metres per u, per v]
    for (let j = -2; j <= RINGS; j++) {
      const t = Math.max(0, j / RINGS);
      const [u, v0, w] = along(t), v = j < 0 ? VF + (vg - VF) * (-j / 2) : v0;
      const cc = at(u, v, d), c2 = at(...along(Math.min(1, t + 0.02)).slice(0, 2), d), c1 = at(...along(Math.max(0, t - 0.02)).slice(0, 2), d);
      let tx = c2[0] - c1[0], ty = c2[1] - c1[1], tz = c2[2] - c1[2];
      const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      const rx = w * K * d, rz = rx * 0.7;
      for (let s = 0; s <= SEG; s++) {
        const a = (s / SEG) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        pos.push(cc[0] + ca * rx, cc[1] / H, cc[2] + sa * rz);
        const nl = Math.hypot(ca, ny, sa);
        nor.push(ca / nl, ny / nl, sa / nl);
        tan.push(tx, ty / H, tz);   // (in the tree's frame, whose height the instance scales by H)
        flame.push(u + ca * w, v, d);
        round.push(K * d, -2 * tf * d, tree);   // (and which tree, so each sways on its own)
        info.push(tr, t, main ? 1 : (mass ? 2 : 0));   // (2: the body, which draws no lines of its own)
      }
    }
    for (let j = 0; j < RINGS + 2; j++) for (let s = 0; s < SEG; s++) {
      const a = base + j * (SEG + 1) + s, b = a + SEG + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
    base += (RINGS + 3) * (SEG + 1);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('aTan', new THREE.Float32BufferAttribute(tan, 3));
  geo.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 3));
  geo.setAttribute('aFlame', new THREE.Float32BufferAttribute(flame, 3));
  geo.setAttribute('aRound', new THREE.Float32BufferAttribute(round, 3));
  geo.setIndex(idx);
  return geo;
}

function buildCypresses(S, world) {
  const mat = makeMat(S, /* glsl */ `
    attribute vec3 aTan; attribute vec3 aInfo; attribute vec3 aFlame; attribute vec3 aRound;
    varying vec3 vW; varying vec3 vN; varying vec3 vT; varying float vH; varying float vRnd; varying vec3 vInfo; varying vec3 vRest;
    varying vec3 vFlame; varying vec3 vRound; varying vec3 vRoundV;
    void main(){
      vFlame = aFlame;
      vec3 ip = instanceMatrix[3].xyz;
      mat3 M = mat3(instanceMatrix);   // each tree turned its own way (set on the instance), so no two show the same flames
      float sx = length(instanceMatrix[0].xyz), sy = length(instanceMatrix[1].xyz);
      float rnd = hash12(ip.xz + aRound.z * 3.7);
      float h = position.y;
      vec3 w = ip + M * position;
      vRest = w;
      float sway = sin(uTime * 0.6 + rnd * 6.0) * 0.4 + snoise(vec3(ip.xz * 0.02, uTime * 0.15));
      w.xz += (uWind * (sway * 0.5 + 0.4)) * h * h * sy * 0.025 * (1.0 + dreamMove() * 1.3);
      vW = w; vN = normalize(M * (normal / vec3(sx * sx, sy * sy, sx * sx))); vT = normalize(M * aTan);
      vH = h; vRnd = rnd; vInfo = aInfo;
      vRound = M * vec3(aRound.x, 0.0, 0.0); vRoundV = M * vec3(0.0, aRound.y / sy, 0.0);   // metres per step across, and up, the canvas
      gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
    }`, /* glsl */ `
    varying vec3 vW; varying vec3 vN; varying vec3 vT; varying float vH; varying float vRnd; varying vec3 vInfo; varying vec3 vRest;
    varying vec3 vFlame; varying vec3 vRound; varying vec3 vRoundV;
    const int NL = ${CYP_LINF.length};
    uniform highp sampler2D tLines; uniform sampler2D tFlowC;
    vec4 LD(int x, int row){ return texelFetch(tLines, ivec2(x, row), 0); }
    // the painted line nearest the canvas point uv: x its distance over its half width there (narrowed at
    // its ends, where the brush landed and lifted), y which side, z how far along it in canvas widths, w
    // which line; and that half width
    vec4 umberLine(vec2 uv, out float hw){
      vec2 p = vec2(uv.x, uv.y / ${VIEW.aspect.toFixed(4)});
      vec4 best = vec4(1e3, 0.0, 0.0, 0.0); hw = 1.0;
      for (int k = 0; k < NL; k++){
        vec4 bx = LD(k, 4);
        if (p.x < bx.x || p.y < bx.y || p.x > bx.z || p.y > bx.w) continue;
        vec3 li = LD(k, 5).xyz;
        for (int c = int(li.x); c < int(li.x + li.y); c++){
         vec4 cb = LD(c, 2);
         if (p.x < cb.x || p.y < cb.y || p.x > cb.z || p.y > cb.w) continue;
         vec2 ci = LD(c, 3).xy;
         for (int i = int(ci.x); i < int(ci.x + ci.y); i++){
          vec4 sg = LD(i, 0), sw = LD(i, 1);
          vec2 a = sg.xy, ab = sg.zw - sg.xy;
          float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-9), 0.0, 1.0);
          vec2 q = p - a - ab * t;
          float at = mix(sw.z, sw.w, t);
          float w = mix(sw.x, sw.y, t) * mix(0.65, 1.0, smoothstep(0.0, 0.05, at)) * mix(0.3, 1.0, smoothstep(1.0, 0.88, at));
          float f = length(q) / w;
          if (f < best.x){ best = vec4(f, sign(ab.x * q.y - ab.y * q.x), at * li.z, float(k)); hw = w; }
         }
        }
      }
      return best;
    }
    void main(){
      vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;
      float lineM = 0.0;    // (1 on one of the painting's umber lines, drawn whole)
      vec4 ln = vec4(1e3, 0.0, 0.0, 0.0); float lineHair = 0.5, lineRim = 0.0, lineSeg = -1.0;
      float dist = length(cameraPosition - vW);
      vec2 seeds = strokeSeeds(vRest, dist);
      if (vFlame.z > 0.0){
        // the painting's own cypress: strokes some 0.8% of the canvas's height across and eight times as
        // long, in columns up the canvas, staggered (larger, by octaves, as you come close, like every
        // other stroke; each is drawn along its flame by the stroke pass)
        float lod = log2(max(dist / vFlame.z, 1e-3)), l0 = floor(lod);
        // (between sizes whole strokes of the larger take over one by one: decided per larger stroke, so
        // none is left in fragments)
        float sc = 0.008 * exp2(l0 + 1.0), su, Lk, i, hi, jj, hj;
        for (int o = 0; o < 2; o++){
          su = sc / ${(VIEW.aspect).toFixed(4)}; Lk = 6.5 * sc;
          i = floor(vFlame.x / su); hi = hash12(vec2(i, sc * 917.0));
          jj = floor(vFlame.y / Lk + hi); hj = hash12(vec2(i * 7.13 + jj, sc * 531.0 + 3.0));
          if (o == 0 && fract(hj * 7.77 + 0.31) >= lod - l0) sc *= 0.5; else break;
        }
        float uC = (i + 0.5 + (hj - 0.5) * 0.3) * su;
        float vC = (jj + 0.5 - hi + (fract(hj * 13.7) - 0.5) * 0.3) * Lk;
        vec3 cw = vRest + vRound * (uC - vFlame.x) + vRoundV * (vC - vFlame.y);
        // The painting's umber lines, each one long stroke of a loaded brush, swelling and thinning: laid
        // whole, as paint of their own (built of the tree's short strokes they came out as broken dashes).
        // Each is dragged: streaked along its length by the brush's hairs, the hairs running dry and
        // ragged at its edges, so the green beside it shows through, and some carrying a little of the
        // wet green they were dragged through.
        float lw; ln = umberLine(vFlame.xy, lw);
        if (ln.x < 1.2){
          float acr = ln.x * ln.y * 0.5 + 0.5;                         // across the line, 0 to 1
          float nh = 5.0, hb = acr * nh, hf = floor(hb);
          float alongN = ln.z / 0.004;                                    // (in hair lengths)
          // each hair's paint varies along it, and the whole line is mottled where the brush's load ran
          // thick and thin
          lineHair = clamp(hash12(vec2(hf, ln.w * 13.1)) + 0.35 * snoise(vec3(hf * 1.7 + ln.w * 3.0, alongN * 0.25, 6.0))
                         + 0.3 * snoise(vec3(acr * 2.0, alongN * 0.5, ln.w * 2.3)), 0.0, 1.0);
          // and, near, the single hairs' furrows (three to a broad stroke-hair), shown only where they are a
          // few pixels across, so they never shimmer
          float fh = acr * nh * 3.0, fine = 1.0 - smoothstep(0.25, 0.5, fwidth(fh));
          lineHair = clamp(lineHair + fine * 0.35 * (hash12(vec2(floor(fh), ln.w * 7.7 + floor(alongN * 0.08))) - 0.5), 0.0, 1.0);
          float dryE = 0.5 + 0.5 * snoise(vec3(hf * 3.1 + ln.w * 7.0, alongN * 0.35, 2.0));
          float edgeAt = 1.0 - 0.22 * smoothstep(0.4, 0.85, dryE);
          lineM = step(ln.x, edgeAt);
          lineRim = 1.0 - ln.x;
          // Near, a line parts into strokes of its own paint laid side by side, each some seven times as long
          // as it is wide, about as broad as the tree's green strokes there: so close up it is brushwork like
          // the rest, not a band cut out of paper. (By octaves, as the green strokes: each stroke of the
          // coarser deciding by itself when it parts, so none is ever left in pieces.)
          float lb = log2(2.0 * lw / (0.0144 * exp2(lod + 1.0) / ${VIEW.aspect.toFixed(4)}));
          float nb = exp2(max(floor(lb), 0.0)), bi = floor(acr * nb);
          if (lb >= 0.0 && hash12(vec2(bi + nb * 3.1, ln.w * 5.7)) < fract(lb)){ nb *= 2.0; bi = floor(acr * nb); }
          if (nb > 1.5){
            float Lb = 2.0 * lw / nb * 7.0, ob = hash12(vec2(bi, nb * 1.7 + ln.w));
            float sj = floor(ln.z / Lb + ob), fa = fract(ln.z / Lb + ob);
            lineSeg = hash12(vec2(bi * 13.1 + sj, nb + ln.w * 3.3));
            float g = 0.06 + 0.1 * fract(lineSeg * 7.3);                  // (a little of the green between them)
            vec2 e = vec2((fract(acr * nb) - 0.5) * 2.0 / (1.0 - 2.0 * g), max(abs(fa - 0.5) * 2.0 - 0.75, 0.0) / 0.25);
            float r = length(e);
            lineM *= step(r, 1.0) * step(0.1, lineSeg);                   // (and now and then one left out)
            lineRim = min(lineRim, 1.0 - r);
            lineHair = mix(lineHair, fract(lineSeg * 3.9), 0.5);
          }
        }
        strokeFromCentre(cw + (vW - vRest), fract(hj * 3.71 + hi * 1.37), length(vRound) * su, vW);
      } else strokeCellAlong(vRest, vW, dist, vT, 5.0);   // long strokes up the flames
      vec3 V = normalize(cameraPosition - vW);
      // deep green flames, lighter and blue-green where they turn to the light, umber at their edges
      // the painting's cypress: mid greens with lighter strokes, and warm, fairly light browns
      // (at night, as measured from the painting: greyer greens, teal-blue strokes and pale grey-green lights)
      // (at night, as measured from MoMA's photograph: deep greens, a dark grey-green, umber in a fifth of
      // the strokes, running up the flames, and a few teal ones)
      vec3 dark = mix(vec3(0.09, 0.26, 0.13), vec3(0.08, 0.2, 0.15), uNight);
      vec3 mid = mix(vec3(0.17, 0.44, 0.2), vec3(0.05, 0.24, 0.16), uNight);
      vec3 hi = mix(vec3(0.36, 0.62, 0.27), vec3(0.2, 0.36, 0.26), uNight);
      vec3 blueGreen = mix(vec3(0.12, 0.38, 0.33), vec3(0.14, 0.34, 0.4), uNight), umber = vec3(0.6, 0.34, 0.13);
      vec3 base = mix(dark, mid, 0.35 + 0.65 * seeds.x * (0.6 + 0.4 * vInfo.x));
      // (by night its strokes take their paints one by one in the stroke pass, so beneath them it is one deep green)
      base = mix(base, hi, smoothstep(0.62, 0.95, seeds.x) * smoothstep(-0.2, 0.6, dot(n, uLightDir)) * 0.8 * (1.0 - uNight));
      base = mix(base, blueGreen, smoothstep(0.3 + 0.16 * uNight, 0.05, seeds.y) * (0.45 + 0.35 * uNight) * (1.0 - uNight));
      base = mix(base, umber * 0.8, smoothstep(0.7, 0.76, seeds.y) * 0.5 * (1.0 - uNight));   // (by night none in patches: the umber is drawn along the flames' edges)
      float rim = 1.0 - abs(dot(n, V));
      float edgeLine = smoothstep(0.52, 0.8, rim) * (0.8 + 0.2 * vInfo.x) * step(vInfo.z, 1.5);   // each tongue drawn round in umber
      edgeLine *= 1.0 - uNight;   // (by night no rim of its own: the umber lines are strokes)
      base = mix(base, umber, edgeLine * 0.85);
      vec3 col = shadeLit(base * mix(1.35, 1.15, uNight), n, mix(0.6, 1.0, smoothstep(0.0, 0.3, vH)));
      col = mix(col, base, uNight * 0.6);   // by night the painting keeps its colours, not the moon's
      col += lampLight(vW, base) * 0.6;
      col = mix(col, nightShift(col), 0.15);                // keep its greens and browns at night
      col = mix(col, base * 1.2, edgeLine * 0.45);
      // (the lines a greyed umber, as measured on MoMA's photograph: #4e3c31, #473f32 and #39332b, each
      // line its own mix of them; by day warmer)
      float lp = lineSeg >= 0.0 ? fract(lineSeg * 11.7) : hash12(vec2(ln.w, 5.3));   // (each line, or near each of its strokes, its own)
      vec3 lineCol = lp < 0.4 ? vec3(0.33, 0.25, 0.185) : (lp < 0.75 ? vec3(0.3, 0.255, 0.195) : vec3(0.25, 0.215, 0.17));
      lineCol = mix(lineCol * vec3(1.25, 1.1, 0.9), lineCol, uNight);
      lineCol *= 0.84 + 0.32 * lineHair;                                   // streaked along by the hairs
      lineCol = mix(lineCol, mix(col, base, uNight * 0.6), step(0.8, lineHair) * 0.45);   // (some hairs dragging the wet green)
      col = mix(col, lineCol, lineM);
      col = applyFog(col, dist);
      // strokes run up each tongue along its own spine; each line is a stroke of its own paint (id 14), not
      // swept into the green strokes beside it, its relief carried in the seed: a ridge along each edge,
      // furrowed by the hairs, as the stroke pass moulds its strokes
      float lr = smoothstep(0.0, 0.2, lineRim) * (1.0 - smoothstep(0.2, 0.62, lineRim));
      float lh = (0.46 + 0.1 * smoothstep(0.0, 0.1, lineRim) + 0.22 * lr) * (0.8 + 0.2 * lineHair);
      // the strokes brushed along the flames' umber edges where they are near (see cypFlowTex)
      vec3 sT = vT;
      if (vFlame.z > 0.0){
        vec4 fl = texture(tFlowC, (vFlame.xy - vec2(${CYP_FLOW.u0}, ${CYP_FLOW.v0})) / vec2(${(CYP_FLOW.u1 - CYP_FLOW.u0).toFixed(4)}, ${(CYP_FLOW.v1 - CYP_FLOW.v0).toFixed(4)}));
        float a = 0.5 * atan(fl.y * 2.0 - 1.0, fl.x * 2.0 - 1.0);
        vec3 Tl = vRound * cos(a) + vRoundV * (sin(a) * ${VIEW.aspect.toFixed(4)});
        if (dot(Tl, sT) < 0.0) Tl = -Tl;
        sT = normalize(mix(sT, normalize(Tl) * length(sT), smoothstep(0.05, 0.6, fl.z) * 0.9));
      }
      writeOut(col, lineM > 0.5 ? 14.0 : 3.0, 1.0, screenDir(vW, sT), lineM > 0.5 ? vec2(0.5 + lh / 2.4, seeds.y) : seeds);
    }`, { tLines: { value: cypLineTex() }, tFlowC: { value: cypFlowTex() } }, { side: THREE.DoubleSide });
  const list = world.cypresses.filter((c) => !c.painted);
  const group = new THREE.Group();
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), Y = new V3(0, 1, 0);
  for (const c of world.cypresses.filter((t) => t.painted)) {
    const mesh = new THREE.InstancedMesh(paintedCypressGeometry(c), mat, 1);
    m.compose(new V3(c.x, c.y, c.z), q.setFromAxisAngle(Y, c.rot), new V3(1, c.h, 1));
    mesh.setMatrixAt(0, m); mesh.instanceMatrix.needsUpdate = true; mesh.frustumCulled = false;
    group.add(mesh);
  }
  for (let v = 0; v < 3; v++) {
    const sub = list.filter((_, i) => i % 3 === v);
    if (!sub.length) continue;
    const mesh = new THREE.InstancedMesh(cypressGeometry(500 + v * 77), mat, sub.length);
    // the cluster is wider than the old single column; scale it to keep the trees' footprint
    sub.forEach((c, i) => {
      const ra = (Math.sin(c.x * 12.9898 + c.z * 78.233) * 43758.5453 % 1) * Math.PI * 2;
      m.compose(new V3(c.x, c.y, c.z), q.setFromAxisAngle(Y, ra), new V3(c.r * 1.25, c.h, c.r * 1.25)); mesh.setMatrixAt(i, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false;
    group.add(mesh);
  }
  return group;
}

// ---------------------------------------------------------------- olive trees
function mergeParts(parts) {
  for (const p of parts) { if (p.geo.index) p.geo = p.geo.toNonIndexed(); if (!p.geo.attributes.normal) p.geo.computeVertexNormals(); }
  let n = 0; for (const p of parts) n += p.geo.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), part = new Float32Array(n);
  let o = 0;
  for (const p of parts) {
    const g = p.geo;
    pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3);
    part.fill(p.part, o, o + g.attributes.position.count);
    o += g.attributes.position.count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('aPart', new THREE.BufferAttribute(part, 1));
  return geo;
}
function oliveGeometry(seed) {
  const r = mulberry32(seed);
  const parts = [];
  const pts = [new V3(0, -0.6, 0)];
  let x = 0, z = 0;
  for (let i = 1; i <= 4; i++) { x += (r() - 0.5) * 0.8; z += (r() - 0.5) * 0.8; pts.push(new V3(x, i * 0.62 - 0.4, z)); }
  parts.push({ geo: new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 14, 0.3, 7, false), part: 0 });
  const top = pts[pts.length - 1];
  for (let b = 0; b < 3; b++) {
    const a = r() * Math.PI * 2;
    const bp = [top.clone().add(new V3(0, -0.3, 0)), top.clone().add(new V3(Math.cos(a) * 0.9, 0.5, Math.sin(a) * 0.9)), top.clone().add(new V3(Math.cos(a) * 1.6, 1.0 + r() * 0.4, Math.sin(a) * 1.6))];
    parts.push({ geo: new THREE.TubeGeometry(new THREE.CatmullRomCurve3(bp), 8, 0.14, 5, false), part: 0 });
  }
  const crown = top.clone().add(new V3(0, 1.4, 0));
  for (let k = 0; k < 7; k++) {
    const rad = 0.9 + r() * 0.8;
    const g = new THREE.IcosahedronGeometry(rad, 2);
    const p = g.attributes.position;
    const off = new V3((r() - 0.5) * 3.2, (r() - 0.3) * 1.3, (r() - 0.5) * 3.2);
    for (let i = 0; i < p.count; i++) {
      const vx = p.getX(i), vy = p.getY(i), vz = p.getZ(i);
      const d = 1 + 0.25 * snoise2(vx * 1.3 + seed, vz * 1.3 + vy) ;
      p.setXYZ(i, vx * d + crown.x + off.x, vy * d * 0.75 + crown.y + off.y, vz * d + crown.z + off.z);
    }
    g.computeVertexNormals();
    parts.push({ geo: g, part: 1 });
  }
  return mergeParts(parts);
}
function buildOlives(S, world) {
  const mat = makeMat(S, /* glsl */ `
    attribute float aPart;
    varying vec3 vW; varying vec3 vN; varying float vPart; varying vec3 vRest; varying float vScl; varying vec3 vCrown; varying float vWarm; varying float vBw;
    void main(){
      #ifdef USE_INSTANCING_COLOR
        vWarm = instanceColor.r;   // (1 for the yellow-green bushes the painting has at its lower left)
        vBw = instanceColor.g;     // (the width of its strokes, if it has its own)
      #else
        vWarm = 0.0; vBw = 0.0;
      #endif
      vec4 w = instanceMatrix * vec4(position, 1.0);
      vRest = w.xyz; vScl = length(instanceMatrix[0].xyz); vCrown = (instanceMatrix * vec4(0.0, 3.3, 0.0, 1.0)).xyz;
      vec3 ip = instanceMatrix[3].xyz;
      float sway = snoise(vec3(ip.xz * 0.05, uTime * 0.2));
      w.xz += uWind * (0.15 + 0.25 * sway) * aPart * max(position.y - 1.2, 0.0) * 0.3 * (1.0 + dreamMove() * 0.9);
      vW = w.xyz; vN = normalize(mat3(instanceMatrix) * normal); vPart = aPart;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`, /* glsl */ `
    varying vec3 vW; varying vec3 vN; varying float vPart; varying vec3 vRest; varying float vScl; varying vec3 vCrown; varying float vWarm; varying float vBw;
    void main(){
      vec3 n = normalize(vN);
      // the width of the crown's arcs and strokes: the tree's own (set by how far it stands from the start, so
      // each stroke is about as wide on the canvas as the land's), or by its size
      float bw = vBw > 0.0 ? vBw : 0.6 * max(vScl, 0.5); float dist = length(cameraPosition - vW);
      vec2 seeds = strokeSeeds(vRest, dist);
      strokeCellMoved(vRest, vW, dist * (vPart > 0.5 ? 2.0 : 1.0));   // the crowns in a few broad strokes, as Vincent painted them
      vec3 base; vec3 T; float id;
      if (vPart < 0.5){
        base = mix(vec3(0.34, 0.24, 0.2), vec3(0.6, 0.46, 0.3), seeds.x);
        base = mix(base, vec3(0.24, 0.3, 0.52), smoothstep(0.32, 0.05, seeds.y) * 0.6);
        T = vec3(0.0, 1.0, 0.0); id = 5.0;
      } else {
        base = mix(vec3(0.3, 0.46, 0.36), vec3(0.6, 0.68, 0.48), seeds.x);
        base = mix(base, vec3(0.8, 0.82, 0.62), smoothstep(0.74, 0.98, seeds.y) * 0.7);
        base = mix(base, vec3(0.3, 0.42, 0.62), smoothstep(0.32, 0.05, seeds.y) * 0.55);
        // foliage painted in curls, like the rounded blue-green trees round the painting's village:
        // strokes wind round small centres scattered over the crown, each curl with a pale rim
        base = mix(base * 1.12, vec3(0.26, 0.52, 0.42), 0.35);
        // curls sized with the tree (constant for each tree), a few to a crown: finer than the strokes, they
        // turned to speckle at a distance, and each stroke's colour and direction jumped as the view moved
        float cs = 2.4 * max(1.0, vScl);
        vec4 cc = nearestCentre(vRest / cs);
        vec3 rv = vRest - cc.xyz * cs; rv -= n * dot(rv, n);
        float rr = length(rv) / cs;
        // the strokes arc round the crown, over its rounded top, as in the painting; the curls only bend them
        vec3 ring = cross(vec3(0.0, 1.0, 0.0), vRest - vCrown);
        T = normalize(normalize(ring + vec3(1e-3, 0.0, 0.0)) + normalize(cross(n, rv) + vec3(1e-4)) * 0.15);
        base = mix(base * 0.78, base * 1.2 + vec3(0.06, 0.07, 0.05), smoothstep(0.18, 0.5, rr));
        // at night, as measured from MoMA's photograph: blues and teal-greys, curls of pale grey-green
        vec3 nb = mix(vec3(0.07, 0.19, 0.38), vec3(0.13, 0.28, 0.3), seeds.x);
        nb = mix(nb, vec3(0.3, 0.38, 0.36), smoothstep(0.6, 0.9, seeds.y) * 0.8);
        nb = mix(nb * 0.85, nb * 1.25 + vec3(0.02, 0.06, 0.09), smoothstep(0.18, 0.5, rr));
        nb = mix(nb, vec3(0.2, 0.4, 0.5), smoothstep(0.35, 0.95, n.y) * 0.35);   // their rounded tops catch the light
        // As in the painting, each crown is laid in arcs, one inside another over its rounded top like
        // stacked rainbows, in turn ultramarine, teal, green and pale teal, with dark between them; the
        // arcs are drawn round the crown as you see it, from a little below its middle.
        vec3 Vc = normalize(cameraPosition - vCrown);
        vec3 pr = vRest - (vCrown - vec3(0.0, 1.4 * vScl, 0.0)); pr -= Vc * dot(pr, Vc);
        float ar = length(pr) / bw, band = floor(ar), bf = ar - band;
        float bh = hash13(vec3(floor(vCrown.xz), band));
        // (measured on the band below the hills: teal, dark green-teal, olive #526153 and sage #68817c, little ultramarine)
        vec3 arc = bh < 0.16 ? vec3(0.1, 0.19, 0.4) : (bh < 0.48 ? vec3(0.13, 0.3, 0.33) : (bh < 0.76 ? vec3(0.38, 0.39, 0.18) : vec3(0.43, 0.5, 0.4)));   // (its pale arcs grey-green, as measured, not cyan)
        // the bushes at the painting's lower left: olive and yellow-green arcs between deep blue ones, and some teal
        vec3 warmArc = bh < 0.34 ? vec3(0.08, 0.16, 0.44) : (bh < 0.62 ? vec3(0.42, 0.42, 0.14) : (bh < 0.84 ? vec3(0.56, 0.56, 0.22) : vec3(0.14, 0.34, 0.3)));   // (measured: olive #616036 and dark grey-green, a third deep blue; not pale yellow)
        arc = mix(arc, warmArc, step(0.5, vWarm));
        arc *= 1.0 - 0.35 * smoothstep(0.8, 0.97, bf);
        nb = mix(nb, arc, 0.8);
        vec3 ringV = cross(Vc, pr);
        T = normalize(mix(T, normalize(ringV + vec3(1e-4)), uNight));
        base = mix(base, nb, uNight);
        id = 4.0;
        // and each arc is a few long strokes laid end to end round it (some four arcs' widths long), so a
        // crown reads as a handful of distinct curved strokes rather than a heap of dabs
        vec3 rgt = normalize(cross(vec3(0.0, 1.0, 0.0), Vc) + vec3(1e-4, 0.0, 0.0)), upv = cross(Vc, rgt);
        float th = atan(dot(pr, upv), dot(pr, rgt));
        float N = max(3.0, floor(6.2832 * (band + 0.5) / 4.5));
        float hb = hash13(vec3(floor(vCrown.xz * 3.1), band + 17.0));
        float jc = floor(th / 6.2832 * N + hb);
        float thc = (jc + 0.5 - hb) / N * 6.2832;
        vec3 arcC = vCrown - vec3(0.0, 1.4 * vScl, 0.0);
        vec3 cw = arcC + (rgt * cos(thc) + upv * sin(thc)) * (band + 0.5) * bw;
        strokeFromCentre(cw + (vW - vRest), fract(hash13(vec3(floor(vCrown.xz * 3.1), band * 7.0 + jc)) + 0.001), bw * 0.85, vW);
      }
      vec3 col = shadeLit(base, n, 1.0) + lampLight(vW, base) * 0.5;
      if (vPart > 0.5) col = mix(col, base, uNight * 0.6);   // the painting keeps their colours by night
      col = nightShift(col); col = applyFog(col, dist);
      writeOut(col, id, vPart > 0.5 ? 0.0 : 1.0, screenDir(vW, T), seeds);   // (the painting draws no line round its trees)
    }`);
  const group = new THREE.Group();
  for (let v = 0; v < 3; v++) {
    const list = world.olives.filter((o) => o.v === v);
    if (!list.length) continue;
    const mesh = new THREE.InstancedMesh(oliveGeometry(100 + v * 31), mat, list.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion();
    list.forEach((o, i) => {
      q.setFromAxisAngle(new V3(0, 1, 0), o.rot);
      const sc = o.round ? new V3(o.s * 1.2, o.s * 1.1, o.s * 1.2) : new V3(o.s, o.s, o.s);   // the painting's trees are broad, rounded clumps
      m.compose(new V3(o.x, o.y - (o.round ? o.s * 0.6 : 0), o.z), q, sc); mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, new THREE.Color(o.warm ? 1 : 0, o.bw || 0, 0));
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false;
    group.add(mesh);
  }
  return group;
}

// ---------------------------------------------------------------- village
function buildVillage(S, world) {
  const P = [], N = [], UV = [], INFO = [], TAN = [], WU = [], WV = [];
  const tri = (a, b, c, uva, uvb, uvc, info, tan) => {
    const e1 = new V3().subVectors(b, a), e2 = new V3().subVectors(c, a);
    const n = new V3().crossVectors(e1, e2).normalize();
    // the face's own axes: how far in the world one unit of u, and of v, goes (so its strokes can be laid on it)
    const d1x = uvb[0] - uva[0], d1y = uvb[1] - uva[1], d2x = uvc[0] - uva[0], d2y = uvc[1] - uva[1], D = d1x * d2y - d2x * d1y || 1e-9;
    const wu = new V3().addScaledVector(e1, d2y / D).addScaledVector(e2, -d1y / D);
    const wv = new V3().addScaledVector(e1, -d2x / D).addScaledVector(e2, d1x / D);
    for (const [p, uv] of [[a, uva], [b, uvb], [c, uvc]]) { P.push(p.x, p.y, p.z); N.push(n.x, n.y, n.z); UV.push(uv[0], uv[1]); INFO.push(...info); TAN.push(tan.x, tan.y, tan.z); WU.push(wu.x, wu.y, wu.z); WV.push(wv.x, wv.y, wv.z); }
  };
  const quad = (a, b, c, d, uva, uvb, uvc, uvd, info, tan) => { tri(a, b, c, uva, uvb, uvc, info, tan); tri(a, c, d, uva, uvc, uvd, info, tan); };

  const box = (xf, w, d, h, seed, part, ground = -2.5, caps = false) => {
    const hw = w / 2, hd = d / 2;
    const c = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
    for (let k = 0; k < 4; k++) {
      const [ax, az] = c[k], [bx, bz] = c[(k + 1) % 4];
      const len = Math.hypot(bx - ax, bz - az);
      const A = xf(ax, ground, az), B = xf(bx, ground, bz), C = xf(bx, h, bz), D = xf(ax, h, az);
      const tan = new V3().subVectors(B, A).normalize();
      // wind so the outward face is front-facing
      quad(A, D, C, B, [0, ground], [0, h], [len, h], [len, ground], [seed, h, len, part], tan);
    }
    // closed above, and below where it stands clear of the ground (the arch's vault, seen as you walk under it)
    if (caps) {
      const face = (y, up) => {
        const q = c.map(([x, z]) => xf(x, y, z));
        const n = new V3().crossVectors(new V3().subVectors(q[1], q[0]), new V3().subVectors(q[2], q[0]));
        if ((n.y > 0) !== up) q.reverse();
        quad(q[0], q[1], q[2], q[3], [0, 0], [w, 0], [w, d], [0, d], [seed, h, w, part], new V3().subVectors(q[1], q[0]).normalize());
      };
      face(h, true);
      if (ground > -2.5) face(ground, false);
    }
  };
  const gableRoof = (xf, w, d, h, rh, seed, wallPart, roofPart = 1) => {
    const hd = d / 2 + 0.45;
    // The roof is laid on the walls' own corners (the gables' tips and the tops of the long walls, each
    // already drawn a little off true), then carried out past them for the overhang, so it always sits on
    // its house: the gable's tip never pokes through the ridge, nor a wall through the eaves.
    const AA = xf(-w / 2, h + rh, 0), AB = xf(w / 2, h + rh, 0);
    const TA1 = xf(-w / 2, h, d / 2), TB1 = xf(w / 2, h, d / 2), TA2 = xf(-w / 2, h, -d / 2), TB2 = xf(w / 2, h, -d / 2);
    const ov = 0.45 / w, ex = 0.45 / (d / 2), lift = new V3(0, 0.06, 0);
    const out = (p, a, b, k) => new V3().subVectors(a, b).multiplyScalar(k).add(p);
    const ridgeA = out(AA, AA, AB, ov).add(lift), ridgeB = out(AB, AB, AA, ov).add(lift);
    const eave = (T, Tother, apex) => out(out(T, T, apex, ex), T, Tother, ov).add(lift);
    const eA1 = eave(TA1, TB1, AA), eB1 = eave(TB1, TA1, AB), eA2 = eave(TA2, TB2, AA), eB2 = eave(TB2, TA2, AB);
    const s1 = new V3().subVectors(eA1, ridgeA).normalize(), s2 = new V3().subVectors(eA2, ridgeA).normalize();
    const L = Math.hypot(hd, rh + 0.2);
    quad(ridgeA, eA1, eB1, ridgeB, [0, 0], [0, L], [w, L], [w, 0], [seed, h, w, roofPart], s1);
    quad(ridgeB, eB2, eA2, ridgeA, [0, 0], [0, L], [w, L], [w, 0], [seed, h, w, roofPart], s2);
    // and their undersides, so from below the eaves still roof the house instead of vanishing
    quad(ridgeA, ridgeB, eB1, eA1, [0, 0], [w, 0], [w, L], [0, L], [seed, h, w, roofPart], s1);
    quad(ridgeB, ridgeA, eA2, eB2, [0, 0], [w, 0], [w, L], [0, L], [seed, h, w, roofPart], s2);
    // gable ends (wall)
    const g1 = [xf(-w / 2, h, -d / 2), xf(-w / 2, h, d / 2), xf(-w / 2, h + rh, 0)];
    const g2 = [xf(w / 2, h, d / 2), xf(w / 2, h, -d / 2), xf(w / 2, h + rh, 0)];
    tri(g1[0], g1[1], g1[2], [0, h], [d, h], [d / 2, h + rh], [seed, h, d, wallPart], new V3(0, 1, 0));
    tri(g2[0], g2[1], g2[2], [0, h], [d, h], [d / 2, h + rh], [seed, h, d, wallPart], new V3(0, 1, 0));
  };
  const pyramid = (xf, w, h, rh, seed) => {
    const hw = w / 2 + 0.2;
    const apex = xf(0, h + rh, 0);
    const c = [xf(-hw, h, -hw), xf(hw, h, -hw), xf(hw, h, hw), xf(-hw, h, hw)];
    for (let k = 0; k < 4; k++) {
      const a = c[k], b = c[(k + 1) % 4];
      const mid = new V3().addVectors(a, b).multiplyScalar(0.5);
      tri(apex, b, a, [0, 0], [w, rh], [0, rh], [seed, h, w, 3], new V3().subVectors(mid, apex).normalize());
    }
  };

  for (const hs of world.houses) {
    const c = Math.cos(hs.rot), s = Math.sin(hs.rot);
    // Vincent's houses are never true: each leans a little, and every corner above the ground is drawn
    // a hand's breadth off, so walls bow and ridges sag (the same corner always moves the same way, so
    // the faces that share it stay joined). The monuments stand straighter.
    const fract = (v) => v - Math.floor(v);
    const loose = hs.kind ? 0.3 : 1;
    const leanX = (fract(hs.seed * 17.3) - 0.5) * 0.09 * loose, leanZ = (fract(hs.seed * 29.1) - 0.5) * 0.07 * loose;
    const wob = (x, y, z, k) => (fract(Math.sin(x * 12.99 + y * 37.72 + z * 78.23 + hs.seed * 91.7 + k * 4.1) * 43758.55) - 0.5) * loose;
    const mk = (ox, oz) => (x, y, z) => {
      const up = Math.max(0, Math.min(1, y / 3));
      const X = x + ox + y * leanX + wob(x + ox, y, z + oz, 0) * 0.5 * up, Z = z + oz + y * leanZ + wob(x + ox, y, z + oz, 1) * 0.5 * up;
      const Y = y + wob(x + ox, y, z + oz, 2) * 0.45 * up;
      return new V3(hs.x + X * c - Z * s, hs.y + Y, hs.z + X * s + Z * c);
    };
    if (hs.kind === 'mausoleum') {
      // a square plinth, a storey of four arches, and a round temple of columns with a conical roof
      const xf = mk(0, 0);
      box(xf, 6, 6, 4.5, 0.62, 2);
      box(xf, 5, 5, 9.5, 0.62, 2, 4.5);
      box(xf, 4.6, 4.6, 10.3, 0.62, 2, 9.5);
      for (let k = 0; k < 8; k++) box(mk(Math.cos(k * Math.PI / 4) * 1.6, Math.sin(k * Math.PI / 4) * 1.6), 0.5, 0.5, 14.6, 0.62, 2, 10.3);
      box(xf, 3.9, 3.9, 15.2, 0.62, 2, 14.6);
      pyramid(xf, 3.9, 15.2, 2.8, 0.62);
    } else if (hs.kind === 'arch') {
      // the arch: two piers and the vault over them, its top long gone
      box(mk(-4.4, 0), 3.7, hs.d, hs.h, 0.62, 2, -2.5, true);
      box(mk(4.4, 0), 3.7, hs.d, hs.h, 0.62, 2, -2.5, true);
      box(mk(0, 0), 5.1, hs.d, hs.h, 0.62, 2, 5.6, true);
    } else if (hs.church) {
      const xf = mk(0, 0);
      box(xf, hs.w, hs.d, hs.h, 0.62, 2);
      gableRoof((x, y, z) => xf(-z, y, x), hs.d, hs.w, hs.h, 5.6, 0.62, 2, 4);   // (its roof a dark blue, as painted: only its gable wall and needle pale)
      // a short tower and a tall, slender spire: the painting's needle, rising above the hills' foot
      // (a needle, as painted: some sixty times as tall as it is wide at its foot, on a narrow tower)
      const tf = mk(0, hs.d / 2 + 1.3);
      box(tf, 2.6, 2.6, hs.h + 3, 0.62, 2);
      pyramid(tf, 1.9, hs.h + 3, 18, 0.62);   // (measured: the needle some 0.14 of the canvas tall)
    } else {
      const xf = mk(0, 0);
      box(xf, hs.w, hs.d, hs.h, hs.seed, 0);
      gableRoof(xf, hs.w, hs.d, hs.h, hs.d * (0.3 + hs.seed * 0.12), hs.seed, 0);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  geo.setAttribute('aUV', new THREE.Float32BufferAttribute(UV, 2));
  geo.setAttribute('aInfo', new THREE.Float32BufferAttribute(INFO, 4));
  geo.setAttribute('aTan', new THREE.Float32BufferAttribute(TAN, 3));
  geo.setAttribute('aWu', new THREE.Float32BufferAttribute(WU, 3));
  geo.setAttribute('aWv', new THREE.Float32BufferAttribute(WV, 3));

  const mat = makeMat(S, /* glsl */ `
    attribute vec2 aUV; attribute vec4 aInfo; attribute vec3 aTan; attribute vec3 aWu; attribute vec3 aWv;
    varying vec2 vUV; flat varying vec4 vInfo; flat varying vec3 vTan; varying vec3 vW; varying vec3 vN; flat varying vec3 vWu; flat varying vec3 vWv;
    void main(){
      vUV = aUV; vInfo = aInfo; vTan = aTan; vW = position; vN = normal; vWu = aWu; vWv = aWv;
      gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
    }`, /* glsl */ `
    // (each house's seed, size and part passed flat, exactly as given: blended across a triangle they came out a
    // hair different at each pixel, and a window whose lot to be lit fell near the threshold was lit at some
    // pixels and dark at others, strewn with specks that changed every frame)
    varying vec2 vUV; flat varying vec4 vInfo; flat varying vec3 vTan; varying vec3 vW; varying vec3 vN; flat varying vec3 vWu; flat varying vec3 vWv;
    // A house's strokes are laid on each face itself, on flat grids in the face's own coordinates (metres
    // across it and up it), stretched k times along the strokes. They used to be taken from a grid filling
    // the space round the house and cut by the wall: each stroke's centre lay somewhere off the wall, in
    // front of it or behind it, so as you walked up it slid across the wall against the plaster, and the
    // wall's cut through the cells left odd scraps of strokes that came and went with every step.
    // Strokes come in sizes a factor of two apart, one grid each. Each stroke is there or not by its own
    // distance alone: a stroke of size 2^M lives while its distance, in those units, lies between M - 1 + e
    // and M + e, e its own lot. So as you walk up, the big strokes leave one at a time and small ones
    // arrive one at a time, each whole; a point of the wall belongs to the nearest stroke there is,
    // reckoned in each stroke's own size, and its neighbours grow or shrink a little as one comes or goes.
    // (sizes taken from a grid of cells instead cut the big strokes off at the small ones' cells, in scraps)
    void strokeCellFace(float dist, bool alongV, float k, float fh){
      float lu = length(vWu), lv = length(vWv);
      vec3 Eu = vWu / max(lu, 1e-6), Ev = vWv / max(lv, 1e-6);
      vec2 uv = vUV * vec2(lu, lv);
      vec2 St = alongV ? vec2(1.0, k) : vec2(k, 1.0);
      float kd = dist / max(length(cameraPosition - vW), 1e-4) * uStrokeWorld;
      float m0 = floor(log2(max(dist * uStrokeWorld, 1e-4)) - 0.5);
      float best = 1e9; vec4 r = vec4(0.0, 0.0, 0.0, 1.0);
      for (int L = 0; L < 3; L++){
        float M = m0 + float(L), s = exp2(M);
        vec2 S = s * St, q = uv / S, b = floor(q);
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
          vec2 c = b + vec2(float(i), float(j)), hp = c + vec2(fh * 61.7, fh * 23.3) + M * 7.31;
          float hc = hash12(hp);
          vec2 fp = c + 0.15 + 0.7 * fract(hc * vec2(1.0, 37.93) + vec2(0.0, 0.31));
          vec2 dd = fp - q; float d = dot(dd, dd);
          if (d >= best) continue;
          vec2 o = fp * S - uv;
          float lp = log2(max(length(cameraPosition - (vW + Eu * o.x + Ev * o.y)) * kd, 1e-4)) - M;
          float e = hash12(hp + 17.17);
          if (lp < e - 1.0 || lp >= e) continue;
          best = d; r = vec4(o, fract(hc * 911.71 + 0.123), s);
        }
      }
      strokeFromCentre(vW + Eu * r.x + Ev * r.y, r.z, r.w, vW);
    }
    void main(){
      vec3 n = normalize(vN); float dist = length(cameraPosition - vW);
      vec2 seeds = strokeSeeds(vW, dist);
      float seed = vInfo.x; float part = vInfo.w;
      float k = floor(seed * 4.0);
      vec3 wall = k < 1.0 ? vec3(0.93, 0.84, 0.6) : k < 2.0 ? vec3(0.66, 0.77, 0.88) : k < 3.0 ? vec3(0.9, 0.7, 0.4) : vec3(0.95, 0.91, 0.82);
      float k2 = floor(fract(seed * 7.13) * 4.0);
      vec3 roof = k2 < 1.0 ? vec3(0.8, 0.36, 0.2) : k2 < 2.0 ? vec3(0.88, 0.52, 0.22) : k2 < 3.0 ? vec3(0.34, 0.42, 0.64) : vec3(0.28, 0.54, 0.46);
      vec3 base; vec3 T = vTan; float id = 6.0; float glow = 0.0;
      if (part > 0.5 && part < 1.5 || part > 2.5){
        base = part > 2.5 ? vec3(0.22, 0.26, 0.42) : roof;
        id = 7.0;
        base = mix(base, base * 0.6 + vec3(0.08, 0.08, 0.26), smoothstep(0.32, 0.05, seeds.y) * 0.55);
        base *= 0.88 + 0.24 * seeds.x;
      } else {
        if (part > 1.5) wall = vec3(0.6, 0.66, 0.8);
        base = wall * (0.9 + 0.16 * seeds.x);
        base = mix(base, vec3(0.55, 0.65, 0.9), smoothstep(0.22, 0.02, seeds.y) * 0.22);
        base = mix(base, vec3(1.0, 0.86, 0.55), smoothstep(0.85, 1.0, seeds.y) * 0.2);
        if (fract(seed * 3.7) < 0.5) T = vec3(0.0, 1.0, 0.0);
        vec2 uv = vUV; float H = vInfo.y; float L = vInfo.z;
        vec2 g = vec2((uv.x - 0.7) / 2.3, (uv.y - 0.9) / 2.4);
        vec2 cell = floor(g); vec2 f = fract(g);
        float inside = step(0.0, g.x) * step(uv.x, L - 0.9) * step(0.0, g.y) * step(uv.y, H - 0.6);
        float win = inside * step(0.27, f.x) * step(f.x, 0.6) * step(0.1, f.y) * step(f.y, 0.56);
        float shutter = inside * (step(0.1, f.x) * step(f.x, 0.25) + step(0.62, f.x) * step(f.x, 0.77)) * step(0.1, f.y) * step(f.y, 0.56);
        vec3 shutCol = fract(seed * 5.3) < 0.5 ? vec3(0.22, 0.5, 0.44) : vec3(0.28, 0.44, 0.78);
        // (by night the painting shows only the lit windows: no shutters, and the dark ones barely there)
        base = mix(base, shutCol, shutter * 0.85 * (1.0 - uNight));
        base = mix(base, vec3(0.1, 0.14, 0.3), win * (1.0 - 0.8 * uNight));
        // Seen from afar a lit window is smaller than a brush stroke and the paint would lose it; the
        // painting makes them big yellow blobs, a stroke or two across, with a warm haze round them. So
        // their light grows with distance, past its own cell of the wall, and shrinks smoothly back to the
        // window as you come near.
        float grow = smoothstep(90.0, 260.0, dist);
        vec2 rw = vec2(0.36 + 1.3 * grow, 0.5 + 1.1 * grow);
        float near1 = 9.0;
        if (part < 1.5) for (int dy = -1; dy <= 1; dy++) for (int dx = -1; dx <= 1; dx++){
          vec2 c = cell + vec2(float(dx), float(dy));
          vec2 wc = vec2(0.7 + (c.x + 0.435) * 2.3, 0.9 + (c.y + 0.33) * 2.4);
          if (c.x < 0.0 || c.y < 0.0 || wc.x > L - 0.5 || wc.y > H - 0.35) continue;   // (windows on the wall only)
          if (hash12(c + seed * 91.0) < 0.7) continue;   // (a third of them lit: counted on the painting, some ten in the village)
          vec2 e = abs(uv - wc) / rw; near1 = min(near1, mix(length(e), max(e.x, e.y), 0.6));   // (squarish dabs)
        }
        glow = smoothstep(1.0, 0.75, near1) * uWindowAmt;
      }
      T = normalize(T + vec3(1e-5));
      // At night, as measured on the painting: the walls blue-grey and teal, a little lighter than the
      // roofs, which are deep blue and teal with a few still orange-red; nothing turns quite grey, and
      // nothing pale (the village measures no pale paint at all)
      // (measured again: the walls a greyed blue-teal, #627f8a and #546e75, now and then a pale one; not lilac)
      float kw = fract(seed * 11.7);
      vec3 nWall = kw < 0.45 ? vec3(0.4, 0.5, 0.52) : (kw < 0.85 ? vec3(0.33, 0.42, 0.45) : vec3(0.56, 0.62, 0.62));   // (greyer: measured #4c616b, #434f51)
      vec3 nRoof = k2 < 1.0 ? vec3(0.5, 0.24, 0.2) : (k2 < 2.5 ? vec3(0.14, 0.2, 0.36) : vec3(0.14, 0.3, 0.34));
      if (part > 2.5) nRoof = part > 3.5 ? vec3(0.16, 0.22, 0.38) : vec3(0.44, 0.52, 0.6);   // (the church's needle a pale blue-grey, its roof deep blue, as painted)
      // the roofs as painted: long stripes down the slope side by side, in grey-green, red-brown, slate blue,
      // ochre-grey and now and then a dark line (measured: #5a5e5b, #53453c, #343e4f, #6b726b); each stripe a stroke's width across, held to the roof so it stays put as you move
      if (id > 6.5 && part < 2.5){
        float sr = hash12(vec2(floor(vUV.x / 0.8), seed * 53.0 + step(0.0, dot(n, T)) * 7.0));   // (across the roof, along its ridge)
        // each roof in its own colour, as painted (one red-brown, the next green, slate blue, ochre or teal), its
        // stripes lighter and darker of that colour, now and then one of another, and a dark line here and there
        float kr = fract(seed * 7.31 + 0.17);
        vec3 dom = kr < 0.24 ? vec3(0.58, 0.28, 0.18) : (kr < 0.46 ? vec3(0.26, 0.5, 0.32) : (kr < 0.68 ? vec3(0.24, 0.32, 0.6) : (kr < 0.84 ? vec3(0.6, 0.52, 0.3) : vec3(0.16, 0.42, 0.44))));
        vec3 alt = kr < 0.46 ? vec3(0.3, 0.37, 0.5) : vec3(0.44, 0.32, 0.26);
        vec3 stripe = sr < 0.1 ? vec3(0.12, 0.14, 0.26) : (sr < 0.2 ? alt : dom * (0.8 + 0.4 * fract(sr * 13.7)));
        nRoof = stripe;
      }
      vec3 nb = (id > 6.5 ? nRoof : nWall) * (base / max(lum(base), 0.05)) * 0.2 + (id > 6.5 ? nRoof : nWall) * 0.8;
      base = mix(base, nb, uNight * 0.9);   // (little of the day's colour left: no lilac walls)

      vec3 col = shadeLit(base, n, 1.0) + lampLight(vW, base);
      // (the painting's walls are pale whichever way they face: mid blue-grey, some near white, in the village;
      // the houses at the canvas's foot darker, a deep blue-grey)
      if (id < 6.5) col = mix(col, base * mix(0.47, 0.8, smoothstep(75.0, 105.0, dist)), uNight * 0.7);
      if (part > 2.5) col = mix(col, base * 0.85, uNight * 0.8);   // (and the church's pale needle too)
      else if (id > 6.5) col = mix(col, base * 0.9, uNight * 0.7);   // (and the roofs keep their stripes' colours, lit or not)
      col = nightShift(col);
      if (id > 6.5 && n.y < 0.0) col *= 0.55;   // (the eaves' underside in shadow)
      // (no warm haze round them on the wall: the painting has none, and it read as light shining through the plaster)
      // (painted yellow, not lit from within: bright enough to read as lamplight but under the bloom's threshold, so
      // no halo of light spreads from a window over the houses in front of it, nor blinks as it slips between pixels)
      col = mix(col, vec3(1.0, 0.8, 0.28) * 1.05, glow);
      // the roofs in a few long strokes laid side by side down their slope, as Vincent painted them
      // and the walls in a few broad ones too, up or along them
      // (each face its own grid, so strokes break off at a corner, as a painter's do)
      float fh = fract(seed * 7.77 + dot(floor(n * 3.0 + 0.5), vec3(0.131, 0.377, 0.713)) + part * 0.193);
      strokeCellFace(dist * (id > 6.5 ? 1.3 : 2.2), id > 6.5 || abs(T.y) > 0.7, id > 6.5 ? 6.0 : 3.0, fh);   // (the roofs' strokes narrower than their stripes, so each lies within one)
      if (glow > 0.002) id = 9.0;   // each lit window a dab of its own yellow paint, not smeared by the wall's strokes
                                     // (its soft rim too: a wall stroke laid from a pixel of the rim was a yellow fleck by the window, blinking as you moved)
      col = applyFog(col, dist);
      writeOut(col, id, 1.0, screenDir(vW, T), seeds);
    }`);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------- lake
function buildWater(S) {
  const geo = new THREE.PlaneGeometry(LAKE.rx * 2.8, LAKE.rz * 2.8, 1, 1);
  geo.rotateX(-Math.PI / 2);
  geo.rotateY(LAKE.rot);
  geo.translate(LAKE.x, WATER_Y, LAKE.z);
  const mat = makeMat(S, /* glsl */ `
    varying vec3 vW;
    void main(){ vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`, /* glsl */ `
    uniform vec3 uWaterDeep;
    varying vec3 vW;
    float column(vec3 V, vec3 dm, float r1, float width){
      vec2 a = normalize(V.xz + 1e-5), b = normalize(dm.xz + 1e-5);
      float dh = 1.0 - dot(a, b) + r1 * 0.00003;
      float dv = V.y - dm.y;
      return exp(-abs(dh) / width) * exp(-dv * dv / (dv < 0.0 ? 0.012 : 0.0008));
    }
    void main(){
      vec3 toF = vW - cameraPosition; float dist = length(toF); vec3 V = toF / dist;
      vec2 rp = vW.xz;
      float r1 = snoise(vec3(rp * vec2(0.08, 0.35), uTime * 0.25));
      float r2 = snoise(vec3(rp * vec2(0.25, 0.9), uTime * 0.4 + 5.0));
      vec3 n = normalize(vec3(r1 * 0.05 + r2 * 0.02, 1.0, r1 * 0.12 + r2 * 0.08));
      vec3 r = reflect(V, n); r.y = abs(r.y) * 2.2 + 0.1; r = normalize(r); // painted reflections lean upward into the swirls
      vec3 tang, wd; vec3 sky = skyShade(r, tang, wd, uSwirlT);
      float fres = 0.6 + 0.4 * pow(1.0 - max(-V.y, 0.0), 3.0);
      vec3 col = mix(uWaterDeep, sky * 1.05, fres);
      col = mix(col, col * vec3(0.8, 1.05, 1.0), 0.5 * (r1 * 0.5 + 0.5));
      float dash = 0.55 + 0.45 * smoothstep(-0.2, 0.4, sin(vW.z * 4.0 + vW.x * 1.5 + r1 * 5.0 + uTime));
      vec3 glow = vec3(0.0);
      for (int i = 0; i < NLAMPS; i++){
        vec3 M = uLamps[i]; M.y = 2.0 * WATER_Y - M.y;
        glow += uLampCol * column(V, normalize(M - cameraPosition), r1, 0.00008) * dash;
      }
      col += glow * uLampAmt * 2.4;
      vec3 mm = vec3(uMoonDir.x, -uMoonDir.y, uMoonDir.z);
      col += vec3(1.0, 0.75, 0.25) * column(V, mm, r1, 0.0004) * dash * uMoonAmt * smoothstep(0.0, 0.1, uMoonDir.y);
      vec3 sm = vec3(uSunDir.x, -uSunDir.y, uSunDir.z);
      col += uSunCol * column(V, sm, r1, 0.0012) * dash * uSunAmt * smoothstep(0.0, 0.05, uSunDir.y) * 0.8;
      col = applyFog(col, dist);
      vec3 T = normalize(vec3(cos(${LAKE.rot.toFixed(3)}), 0.0, -sin(${LAKE.rot.toFixed(3)})) + vec3(0.0, 0.0, r1 * 0.25));
      vec2 seeds = strokeSeeds(vW * vec3(1.0, 1.0, 2.5), dist);
      strokeCell(vW, dist);
      writeOut(col, 8.0, 0.0, screenDir(vW, T), seeds);
    }`, { uWaterDeep: { value: new THREE.Color(0.08, 0.2, 0.4) } }, {}, true);
  const mesh = new THREE.Mesh(geo, mat);
  return mesh;
}

// ---------------------------------------------------------------- lamps
function buildLamps(S, world) {
  const solid = makeMat(S, /* glsl */ `
    varying vec3 vW; varying vec3 vN;
    void main(){ vec4 w = instanceMatrix * vec4(position, 1.0); vW = w.xyz; vN = normal; gl_Position = projectionMatrix * viewMatrix * w; }`, /* glsl */ `
    varying vec3 vW; varying vec3 vN;
    void main(){
      float dist = length(cameraPosition - vW);
      vec3 col = shadeLit(vec3(0.12, 0.14, 0.24), normalize(vN), 1.0) + lampLight(vW, vec3(0.3)) * 0.3;
      writeOut(applyFog(col, dist), 5.0, 1.0, screenDir(vW, vec3(0.0, 1.0, 0.0)), strokeSeeds(vW, dist));
    }`);
  const glowMat = makeMat(S, /* glsl */ `
    varying vec3 vW; varying vec3 vN;
    void main(){ vec4 w = instanceMatrix * vec4(position, 1.0); vW = w.xyz; vN = normal; gl_Position = projectionMatrix * viewMatrix * w; }`, /* glsl */ `
    varying vec3 vW; varying vec3 vN;
    void main(){
      float dist = length(cameraPosition - vW);
      vec3 col = mix(vec3(0.5, 0.45, 0.3), uLampCol * 0.95 + 0.05, uLampAmt);   // (as the windows: no bloom shining through the houses)
      vec3 V = normalize(cameraPosition - vW);
      writeOut(col, 9.0, 0.0, screenDir(vW, cross(normalize(vN), V) + vec3(1e-4)), strokeSeeds(vW, dist));
    }`);
  const n = world.lamps.length;
  const posts = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.06, 0.09, 2.6, 6).translate(0, 1.3, 0), solid, n);
  const lights = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.26, 1), glowMat, n);
  const m = new THREE.Matrix4();
  world.lamps.forEach((l, i) => { m.makeTranslation(l.x, l.y - 0.1, l.z); posts.setMatrixAt(i, m); m.makeTranslation(l.x, l.y + 2.65, l.z); lights.setMatrixAt(i, m); });
  posts.frustumCulled = lights.frustumCulled = false;
  const g = new THREE.Group(); g.add(posts, lights);
  return g;
}

// ---------------------------------------------------------------- points: flowers & fireflies
function pointsMaterial(S, isGlow) {
  return makeMat(S, /* glsl */ `
    attribute vec3 aColor; attribute float aSize;
    uniform float uPxScale; uniform float uAmt;
    varying vec3 vCol; varying vec3 vW; varying float vSeed;
    void main(){
      vec3 p = position;
      ${isGlow ? '' : `
      // flowers nod in slow waves of wind
      float gust = snoise(vec3(p.xz * 0.035 - uWind * uTime * 0.4, uTime * 0.05));
      p.xz += uWind * (0.06 + 0.1 * gust) * (1.0 + dreamMove() * 0.5);
      vec2 away = p.xz - uPlayer.xz; float dp = length(away);
      p.xz += away / max(dp, 0.01) * smoothstep(1.4, 0.2, dp) * 0.5;`}
      vec4 mv = viewMatrix * vec4(p, 1.0);
      gl_PointSize = clamp(aSize * uAmt * uPxScale / -mv.z${isGlow ? '' : ' * 1.7'}, 0.0, ${isGlow ? '40.0' : '34.0'}) * smoothstep(0.6, 2.5, -mv.z);
      ${isGlow ? '' : 'gl_PointSize *= 1.0 - uNight;   // the painting has no flowers: they close at night'}
      vCol = aColor; vW = p; vSeed = hash12(position.xz * 7.0);
      ${isGlow ? '' : `
      // fewer, broader dabs: about half the flowers are painted, and tiny far ones thin out
      // steadily (each flower has a fixed chance) instead of flickering as specks
      float keep = hash12(position.xz * 3.3 + 1.7);
      if (keep > 0.48 * smoothstep(1.5, 5.0, gl_PointSize)) { gl_PointSize = 0.0; mv.z = 1.0; }`}
      gl_Position = projectionMatrix * mv;
    }`, /* glsl */ `
    uniform float uAmt;
    varying vec3 vCol; varying vec3 vW; varying float vSeed;
    void main(){
      vec2 c = gl_PointCoord - 0.5;
      ${isGlow ? 'float r = length(c);' : `
      // a single loaded dab of paint: an irregular blob rather than a disc
      c.y *= 1.35; // a dab laid on sideways, wider than tall
      float a = atan(c.y, c.x);
      float rim = 0.82 + 0.12 * sin(a * 3.0 + vSeed * 40.0) + 0.06 * sin(a * 5.0 + vSeed * 17.0);
      float r = length(c) / rim;`}
      if (r > 0.5) discard;
      float dist = length(cameraPosition - vW);
      vec3 col;
      ${isGlow ? `col = vCol * (1.3 + 0.9 * (1.0 - r * 2.0));` : `
      col = shadeLit(vCol, vec3(0.0, 1.0, 0.0), 1.0) * 1.2 + lampLight(vW, vCol) * 0.5;
      col = nightShift(col); col = applyFog(col, dist);`}
      vec2 dir = normalize(vec2(c.y + 0.35, -c.x + 0.1));
      // flowers pass a dome as their first seed: the paint pass turns it into a raised blob
      writeOut(col, ${isGlow ? '9.0' : '11.0'}, 0.0, dir, ${isGlow ? 'vec2(vSeed, fract(vSeed * 7.0 + r))' : 'vec2(0.5 + 0.4 * (1.0 - 4.0 * r * r), vSeed)'});
    }`, { uPxScale: S.uPxScale, uAmt: { value: 1 } });
}
function buildFlowers(S, world) {
  const f = world.flowers, n = f.length / 7;
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    pos.set([f[i * 7], f[i * 7 + 1], f[i * 7 + 2]], i * 3);
    col.set([f[i * 7 + 3], f[i * 7 + 4], f[i * 7 + 5]], i * 3);
    size[i] = f[i * 7 + 6];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  const pts = new THREE.Points(geo, pointsMaterial(S, false));
  pts.frustumCulled = false;
  return pts;
}
// Fireflies are not painted: they glow on top of the finished painting (see Post), so they never
// disturb the strokes around them. They hide behind anything standing in front of them.
function buildFireflies(S) {
  const n = 110;
  const rng = mulberry32(9);
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n);
  const seeds = [];
  for (let i = 0; i < n; i++) {
    seeds.push([rng(), rng(), rng(), rng()]);
    const warm = rng();
    col.set(warm < 0.7 ? [1.0, 0.86, 0.36] : [0.75, 1.0, 0.55], i * 3);
    size[i] = 0.1 + rng() * 0.1;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uPxScale: S.uPxScale, uAmt: { value: 1 }, tDepth: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uNear: { value: 0.1 }, uFar: { value: 3000 } },
    vertexShader: /* glsl */ `
      attribute vec3 aColor; attribute float aSize;
      uniform float uPxScale; uniform float uAmt;
      varying vec3 vCol; varying float vDepth;
      void main(){
        vec4 mv = viewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(aSize * uAmt * uPxScale / -mv.z * 3.0, 0.0, 70.0) * smoothstep(0.6, 2.5, -mv.z);
        vCol = aColor; vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDepth; uniform vec2 uRes; uniform float uNear, uFar, uAmt;
      varying vec3 vCol; varying float vDepth;
      void main(){
        float r = length(gl_PointCoord - 0.5) * 2.0;
        if (r > 1.0) discard;
        float d = texture(tDepth, gl_FragCoord.xy / uRes).r * 2.0 - 1.0;
        float sceneD = 2.0 * uNear * uFar / (uFar + uNear - d * (uFar - uNear));
        if (sceneD < vDepth - 0.3) discard;               // something stands in front
        float core = smoothstep(0.32, 0.0, r), halo = (1.0 - r) * (1.0 - r);
        gl_FragColor = vec4(vCol * (core * 1.3 + halo * 0.35) * min(uAmt, 1.0), 1.0);
      }`,
    transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  const BOX = 70;
  pts.userData.update = (t, player, amt) => {
    mat.uniforms.uAmt.value = amt;
    if (amt <= 0.001) return;
    const p = geo.attributes.position.array;
    for (let i = 0; i < n; i++) {
      const s = seeds[i];
      const wx = ((s[0] * BOX + Math.sin(t * 0.13 + s[3] * 20) * 6 + t * 0.4 * (s[2] - 0.5) - player.x) % BOX + BOX * 1.5) % BOX - BOX / 2 + player.x;
      const wz = ((s[1] * BOX + Math.cos(t * 0.11 + s[2] * 20) * 6 - player.z) % BOX + BOX * 1.5) % BOX - BOX / 2 + player.z;
      p[i * 3] = wx; p[i * 3 + 2] = wz;
      p[i * 3 + 1] = heightAt(wx, wz) + 0.6 + s[2] * 2.8 + Math.sin(t * (0.7 + s[3]) + s[0] * 30) * 0.4;
    }
    geo.attributes.position.needsUpdate = true;
  };
  return pts;
}

// ---------------------------------------------------------------- crows
function buildCrows(S) {
  const P = [], W = [];
  const add = (x, y, z, w) => { P.push(x, y, z); W.push(w); };
  // body
  add(0, 0, 0.32, 0); add(-0.07, 0, -0.05, 0); add(0.07, 0, -0.05, 0);
  add(-0.07, 0, -0.05, 0); add(0, 0, -0.36, 0); add(0.07, 0, -0.05, 0);
  add(-0.12, 0, -0.42, 0); add(0, 0, -0.25, 0); add(0.12, 0, -0.42, 0);
  // wings
  for (const sgn of [-1, 1]) {
    add(0, 0, 0.12, 0); add(0, 0, -0.12, 0); add(sgn * 0.38, 0, 0.02, sgn * 0.5);
    add(sgn * 0.38, 0, 0.02, sgn * 0.5); add(0, 0, -0.12, 0); add(sgn * 0.72, 0, -0.12, sgn * 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  geo.setAttribute('aWing', new THREE.Float32BufferAttribute(W, 1));
  const mat = makeMat(S, /* glsl */ `
    attribute float aWing;
    varying vec3 vW;
    void main(){
      vec3 p = position;
      float ph = uTime * 8.0 + float(gl_InstanceID) * 1.7;
      p.y += sin(ph) * abs(aWing) * 0.38;
      p.x *= 1.0 - 0.15 * abs(aWing) * (0.5 + 0.5 * sin(ph));
      vec4 w = instanceMatrix * vec4(p, 1.0);
      vW = w.xyz;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`, /* glsl */ `
    varying vec3 vW;
    void main(){
      float dist = length(cameraPosition - vW);
      vec3 col = mix(vec3(0.03, 0.04, 0.1), vec3(0.12, 0.13, 0.28), uDay * 0.4);
      writeOut(applyFog(col, dist), 10.0, 0.0, screenDir(vW, vec3(1.0, 0.0, 0.0)), vec2(0.5));
    }`, {}, { side: THREE.DoubleSide, depthWrite: false }); // birds leave no depth, so the background never bends round them
  const n = 14;
  const mesh = new THREE.InstancedMesh(geo, mat, n);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1001;   // (after the sky: leaving no depth, they would be painted over)
  const rng = mulberry32(31);
  const flocks = [{ x: 70, z: 10, r: 45 }, { x: 10, z: 70, r: 38 }, { x: -60, z: -90, r: 50 }];
  const birds = [];
  for (let i = 0; i < n; i++) {
    const f = flocks[i % flocks.length];
    birds.push({ f, ph: rng() * Math.PI * 2, sp: (0.18 + rng() * 0.1) * (rng() < 0.5 ? 1 : -1), rr: f.r * (0.6 + rng() * 0.6), alt: 14 + rng() * 14, wob: rng() * 10 });
  }
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new V3();
  mesh.userData.update = (t, amt) => {
    mesh.visible = amt > 0.01;   // (not drawn at all while they are away)
    if (!mesh.visible) return;
    birds.forEach((b, i) => {
      const a = b.ph + t * b.sp;
      const x = b.f.x + Math.cos(a) * b.rr + Math.sin(t * 0.3 + b.wob) * 6;
      const z = b.f.z + Math.sin(a) * b.rr * 0.7 + Math.cos(t * 0.23 + b.wob) * 6;
      const y = heightAt(b.f.x, b.f.z) + b.alt + Math.sin(t * 0.5 + b.wob) * 3 + (1 - amt) * 120;
      const dx = -Math.sin(a) * b.sp, dz = Math.cos(a) * b.sp * 0.7;
      e.set(0, Math.atan2(dx, dz), -Math.sign(b.sp) * 0.35);
      q.setFromEuler(e);
      s.setScalar(amt > 0.01 ? 1.5 : 0);
      m.compose(new V3(x, y, z), q, s);
      mesh.setMatrixAt(i, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
  };
  return mesh;
}

export function buildScene(S, world) {
  const scene = new THREE.Scene();
  const sky = buildSky(S);
  scene.add(sky);
  // Nearer things first, so the land hidden behind the trees and houses is never shaded (the GPU skips what
  // lies behind what is drawn already); left to itself three.js draws in the order the materials were made,
  // the land first, and shades all of it before the trees cover it. (Order changes nothing on screen.)
  const first = (o, k) => { o.traverse((m) => { m.renderOrder = k; }); return o; };
  scene.add(buildTerrain(S, world));
  scene.add(buildWater(S));
  scene.add(first(buildVillage(S, world), -2));
  scene.add(first(buildCypresses(S, world), -3));
  scene.add(first(buildOlives(S, world), -1));
  scene.add(buildLamps(S, world));
  scene.add(buildFlowers(S, world));
  const fireflies = buildFireflies(S); // drawn by Post as a glowing overlay, not into the painted scene
  const crows = buildCrows(S); scene.add(crows);
  return { scene, sky, fireflies, crows };
}
