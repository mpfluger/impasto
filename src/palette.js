import * as THREE from 'three';
import { NV, NS, NLAMPS } from './glsl.js';
import { mulberry32, canvasDir, VIEW, skylineV, SKYLINE_N, SKYLINE_U0, SKYLINE_U1, HORIZON_N } from './world.js';

const V3 = THREE.Vector3;

// Four moods, each a homage: The Starry Night, a rose dawn, Wheat Field with Cypresses, The Sower.
const MOODS = {
  // measured from the painting itself (MoMA's photograph): a mid-toned, grey-teal blue night with
  // cream and yellow-green lights, far from a deep ultramarine
  night: {
    skyTop: '#6b90b8', skyMid: '#6290aa', skyHor: '#6593a8', swirlA: '#98b0ac', swirlB: '#e0deb0',
    sunCol: '#ffe070', starCore: '#fff6c0', starHalo: '#e6dc8c', cloudCol: '#c8d8f0', cloudShade: '#5a78b0',
    lightCol: '#b4c2bc', ambSky: '#7890a0', ambGround: '#4a5a64', shadowTint: '#2a3c52', fog: '#6a8cb0',
    outline: '#18242c', waterDeep: '#1c3a50', lampCol: '#ffc04a', canvas: '#e9e1cc',
    cloudAmt: 0.0, lampAmt: 1.0, windowAmt: 1.0, sat: 1.05, contrast: 1.0, vignette: 0.1, bloom: 0.35,
  },
  dawn: {
    skyTop: '#4f62b4', skyMid: '#d9a3b0', skyHor: '#f6cf86', swirlA: '#f8d6b8', swirlB: '#fff4d8',
    sunCol: '#ffd36a', starCore: '#fff8d0', starHalo: '#f2dc8a', cloudCol: '#fbe8d8', cloudShade: '#a88ab8',
    lightCol: '#ffb08a', ambSky: '#8e86cc', ambGround: '#5e4c78', shadowTint: '#4a3a98', fog: '#c8a8b8',
    outline: '#2a1a50', waterDeep: '#3a4a8a', lampCol: '#ffc870', canvas: '#efe6d2',
    cloudAmt: 0.45, lampAmt: 0.35, windowAmt: 0.45, sat: 1.1, contrast: 1.04, vignette: 0.26, bloom: 0.7,
  },
  day: {
    skyTop: '#2963c0', skyMid: '#5b9ad8', skyHor: '#acd4e2', swirlA: '#e6f0f2', swirlB: '#ffffff',
    sunCol: '#fff3a8', starCore: '#ffffff', starHalo: '#ffffff', cloudCol: '#fbfaf0', cloudShade: '#9ab2d8',
    lightCol: '#fff0c4', ambSky: '#6c8ccc', ambGround: '#5a6a3a', shadowTint: '#3c4aa0', fog: '#9cbad8',
    outline: '#16264e', waterDeep: '#2f6ab0', lampCol: '#ffd080', canvas: '#f2ead6',
    cloudAmt: 1.0, lampAmt: 0.0, windowAmt: 0.0, sat: 1.1, contrast: 1.05, vignette: 0.22, bloom: 0.45,
  },
  gold: {
    skyTop: '#9fc464', skyMid: '#e2d64a', skyHor: '#f3bf3c', swirlA: '#faea7a', swirlB: '#fffacc',
    sunCol: '#ffe23c', starCore: '#fffbd0', starHalo: '#f2dc66', cloudCol: '#fff2b0', cloudShade: '#c8a050',
    lightCol: '#ffb45a', ambSky: '#9488da', ambGround: '#6a5a9a', shadowTint: '#4a3aa8', fog: '#c8b070',
    outline: '#2a1848', waterDeep: '#3a3a8a', lampCol: '#ffc050', canvas: '#efe4c8',
    cloudAmt: 0.35, lampAmt: 0.45, windowAmt: 0.55, sat: 1.14, contrast: 1.05, vignette: 0.28, bloom: 0.8,
  },
};
const COLOR_KEYS = Object.keys(MOODS.night).filter((k) => typeof MOODS.night[k] === 'string');
const moodCols = {};
for (const [name, m] of Object.entries(MOODS)) { moodCols[name] = {}; for (const k of COLOR_KEYS) moodCols[name][k] = new THREE.Color(m[k]); }

const dirFromAzEl = (az, el) => { const a = (az * Math.PI) / 180, e = (el * Math.PI) / 180; return new V3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)).normalize(); };
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function createUniforms(world) {
  const u = (v) => ({ value: v });
  const S = {
    uTime: u(0), uSwirlT: u(0), uDream: u(0), uNight: u(1), uDay: u(0),
    uLightDir: u(new V3(0, 1, 0)), uLightCol: u(new THREE.Color()), uAmbSky: u(new THREE.Color()), uAmbGround: u(new THREE.Color()),
    uShadowTint: u(new THREE.Color()), uFogCol: u(new THREE.Color()), uStrokeWorld: u(0.0092), uPlayer: u(new V3()), uWind: u(new THREE.Vector2(1, 0)),
    uLamps: u([]), uLampAmt: u(1), uLampCol: u(new THREE.Color()), uWindowAmt: u(1), uPxScale: u(500),
    // sky
    uVC: u([]), uVU: u([]), uVV: u([]), uVP: u([]), uStars: u([]),
    uSkyTop: u(new THREE.Color()), uSkyMid: u(new THREE.Color()), uSkyHor: u(new THREE.Color()), uSwirlA: u(new THREE.Color()), uSwirlB: u(new THREE.Color()),
    uSunCol: u(new THREE.Color()), uStarCore: u(new THREE.Color()), uStarHalo: u(new THREE.Color()), uCloudCol: u(new THREE.Color()), uCloudShade: u(new THREE.Color()),
    uSunDir: u(new V3()), uMoonDir: u(new V3()), uSunSize: u(0.08), uStarAmt: u(1), uCloudAmt: u(0), uMoonAmt: u(1), uSunAmt: u(0), uSkySeedF: u(100),
    // the painting's view (world to camera) and the canvas size in it, so the sky can follow the canvas
    uSkyline: u(Array.from({ length: SKYLINE_N }, (_, i) => skylineV(SKYLINE_U0 + ((SKYLINE_U1 - SKYLINE_U0) * i) / (SKYLINE_N - 1)))),
    tHorizon: u((() => {   // (filled from where you stand: see horizonAt in world.js)
      const t = new THREE.DataTexture(new Float32Array(HORIZON_N * 4), HORIZON_N, 1, THREE.RGBAFormat, THREE.FloatType);
      t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true; return t;
    })()),
    uCanvasM: u(new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(VIEW.pitch, VIEW.yaw, 0, 'YXZ'))).transpose()),
    uCanvasK: u(new THREE.Vector3(2 * Math.tan((VIEW.vfov * Math.PI) / 360) * VIEW.aspect, 2 * Math.tan((VIEW.vfov * Math.PI) / 360), 0.5 + VIEW.shift / 2)),
  };
  // The painting's own stars and spirals stand exactly where it has them; the rest of the sky has more of
  // the same, scattered at random (seeded, so always the same sky), but never inside the canvas's view.
  const rng = mulberry32(1889);
  const t = Math.tan((VIEW.vfov * Math.PI) / 360), cy = Math.cos(VIEW.yaw), sy = Math.sin(VIEW.yaw);
  const onCanvas = (d, pad) => {
    const x1 = d.x * cy - d.z * sy, z1 = d.x * sy + d.z * cy;
    if (z1 > -0.05) return false;
    const u = x1 / -z1 / (2 * t * VIEW.aspect) + 0.5, v = 0.5 + VIEW.shift / 2 - d.y / -z1 / (2 * t);
    return u > -pad && u < 1 + pad && v > -pad && v < 0.8;
  };
  // a direction in the open sky, off the canvas and clear of those already placed (by at least sep radians)
  const scatter = (placed, sep, pad) => {
    for (let k = 0; k < 400; k++) {
      const az = rng() * 360, el = (Math.asin(Math.sin(0.1) + rng() * (Math.sin(1.35) - Math.sin(0.1))) * 180) / Math.PI;
      const d = dirFromAzEl(az, el);
      if (onCanvas(d, pad) || placed.some((p) => p.angleTo(d) < sep)) continue;
      return d;
    }
    return dirFromAzEl(rng() * 360, 60);
  };
  // vortices: where they turn, radius, spin, arms, speed. In the painting's view: the great spiral at the
  // middle and the smaller one curling into it lower right, the two together making the wave (and no
  // other: the painting has one great swirl). Elsewhere, spirals of the same sizes turning either way,
  // kept well clear of the canvas.
  const CANVAS_VORT = [[0.518, 0.355, 0.3, 2.4, 1, 1.0], [0.68, 0.475, 0.15, -2.2, 1, -1.3]];
  const VORT = CANVAS_VORT.map(([u, v, r, sp, arms, spd]) => [new V3(...canvasDir(u, v)), r, sp, arms, spd]);
  while (VORT.length < NV) {
    const [, , r, sp, arms, spd] = CANVAS_VORT[VORT.length % CANVAS_VORT.length], f = rng() < 0.5 ? -1 : 1;
    VORT.push([scatter(VORT.map((v) => v[0]), 0.55, 0.4), r * (0.9 + rng() * 0.5), sp * f, arms, spd * f]);
  }
  for (let i = 0; i < NV; i++) {
    const [c, r, sp, arms, spd] = VORT[i];
    const U = new V3().crossVectors(new V3(0, 1, 0), c).normalize();
    const Vv = new V3().crossVectors(c, U).normalize();
    S.uVC.value.push(c); S.uVU.value.push(U); S.uVV.value.push(Vv); S.uVP.value.push(new THREE.Vector4(r, sp, arms, spd));
  }
  // The eleven stars, each where it is on the canvas [u, v, halo radius as a fraction of the canvas
  // width], measured from MoMA's photograph; and the rest of the sky as thickly starred, in the same sizes.
  const fixed = [[0.109, 0.048, 0.037], [0.231, 0.036, 0.021], [0.346, 0.042, 0.029], [0.415, 0.069, 0.021], [0.608, 0.09, 0.037],
    [0.236, 0.175, 0.037], [0.707, 0.231, 0.039], [0.327, 0.325, 0.029], [0.043, 0.452, 0.024], [0.13, 0.476, 0.031], [0.356, 0.53, 0.06]];
  const W = 2 * Math.tan((VIEW.vfov * Math.PI) / 360) * VIEW.aspect; // the canvas width, in radians near its middle
  // (the painting's own are sized on the flat canvas, flagged by a negative radius, so they stay round and
  // as large as painted even in the corners of the view, where a lens stretches what is round in the sky)
  // (the halos' pale rings reach some 1.3 times as far as these radii, which measured the bright part: the
  // discs keep their size, see STAR_LOOK)
  const HALO = 1.3;
  const stars = fixed.map(([u, v, r]) => [new V3(...canvasDir(u, v)), -r * W * HALO]);
  while (stars.length < NS) {
    const r = fixed[Math.floor(rng() * 10)][2] * W * (0.85 + rng() * 0.3);   // (the great star by the cypress stays the only one)
    stars.push([scatter(stars.map((p) => p[0]), 0.2, 0.06), r * 1.2 * HALO]);
  }
  for (const [d, r] of stars) S.uStars.value.push(new THREE.Vector4(d.x, d.y, d.z, r));
  for (let i = 0; i < NLAMPS; i++) {
    const l = world.lamps[i];
    S.uLamps.value.push(l ? new V3(l.x, l.y + 2.65, l.z) : new V3(0, -9999, 0));
  }
  return S;
}

// The moon's path through the night, turned so that at the hour of The Starry Night it stands where
// the painting has it, high at the right of the canvas.
const moonPath = (t) => { const mt = 2 * Math.PI * t; return new V3(0.5 - 0.9 * Math.sin(mt), 0.5 * Math.cos(mt), -0.75).normalize(); };
const MOON_TURN = new THREE.Quaternion().setFromUnitVectors(moonPath(0.02), new V3(...canvasDir(0.904, 0.187)));

export class TimeOfDay {
  constructor(S) {
    this.S = S;
    this.t = 0.02; // just after midnight: The Starry Night
    this.grade = {};
    this.night = 1; this.day = 0;
  }
  advance(dt, mult) {
    const CYCLE = 840; // seconds for a full day
    const rate = (this.night > 0.5 ? 0.75 : 1.0) * mult;
    this.t = (this.t + (dt / CYCLE) * rate) % 1;
  }
  jump(t) { this.t = t; }
  update(time) {
    const S = this.S, t = this.t;
    const a = 2 * Math.PI * (t - 0.25);
    const sun = new V3(Math.cos(a), Math.sin(a) * 0.82, Math.sin(a) * 0.5).normalize();
    const moon = moonPath(t).applyQuaternion(MOON_TURN);
    const e = sun.y;
    const night = ss(0.02, -0.2, e), day = ss(0.12, 0.42, e);
    const golden = Math.max(0, 1 - night - day);
    const dawnness = ss(-0.2, 0.2, sun.x);
    this.night = night; this.day = day;
    const w = { night, day, gold: golden * (1 - dawnness), dawn: golden * dawnness };
    const tmp = new THREE.Color();
    const blend = (key, out) => { out.setRGB(0, 0, 0); for (const m in w) { if (w[m] > 0) { tmp.copy(moodCols[m][key]).multiplyScalar(w[m]); out.add(tmp); } } return out; };
    const blendN = (key) => { let v = 0; for (const m in w) v += MOODS[m][key] * w[m]; return v; };
    const map = { skyTop: 'uSkyTop', skyMid: 'uSkyMid', skyHor: 'uSkyHor', swirlA: 'uSwirlA', swirlB: 'uSwirlB', sunCol: 'uSunCol', starCore: 'uStarCore', starHalo: 'uStarHalo', cloudCol: 'uCloudCol', cloudShade: 'uCloudShade', lightCol: 'uLightCol', ambSky: 'uAmbSky', ambGround: 'uAmbGround', shadowTint: 'uShadowTint', fog: 'uFogCol', lampCol: 'uLampCol' };
    for (const k in map) blend(k, S[map[k]].value);
    this.grade.outline = blend('outline', this.grade.outline || new THREE.Color());
    this.grade.waterDeep = blend('waterDeep', this.grade.waterDeep || new THREE.Color());
    this.grade.canvas = blend('canvas', this.grade.canvas || new THREE.Color());
    for (const k of ['sat', 'contrast', 'vignette', 'bloom']) this.grade[k] = blendN(k);

    S.uCloudAmt.value = blendN('cloudAmt');
    S.uLampAmt.value = blendN('lampAmt');
    S.uWindowAmt.value = blendN('windowAmt');
    S.uNight.value = night; S.uDay.value = day;
    S.uSunDir.value.copy(sun);
    S.uMoonDir.value.copy(moon);
    S.uSunAmt.value = ss(-0.12, 0.02, e);
    S.uSunSize.value = 0.07 + 0.085 * (1 - ss(0.0, 0.35, e));
    S.uStarAmt.value = ss(-0.02, -0.16, e);
    S.uMoonAmt.value = ss(0.0, 0.12, moon.y) * (1 - day * 0.85);
    // key light: sun by day, moon by night (kept low for long raking light)
    const ls = sun.clone(); ls.y = Math.max(ls.y, 0.1); ls.normalize();
    const lm = moon.clone(); lm.y = Math.min(Math.max(lm.y, 0.25), 0.5); lm.normalize();
    S.uLightDir.value.copy(lm.lerp(ls, ss(-0.1, 0.06, e))).normalize();
    // wind slowly turns and breathes
    const wa = 0.6 + Math.sin(time * 0.013) * 0.8, ws = 0.75 + 0.35 * Math.sin(time * 0.05) + 0.25 * day;
    S.uWind.value.set(Math.cos(wa) * ws, Math.sin(wa) * ws);
    return this.grade;
  }
}
