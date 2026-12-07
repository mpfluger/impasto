// World generation: terrain height, field patchwork, roads, lake, village, vegetation.
// Everything is deterministic (seeded) so the landscape is the same on every visit.

export const MAP_N = 1024;          // world map texture resolution
export const MAP_HALF = 512;        // map covers [-512, 512] metres
export const WATER_Y = -0.6;
export const VILLAGE = { x: -28, z: -172 };
export const LAKE = { x: 80, z: -210, rx: 62, rz: 38, rot: 0.35 };
// The walk begins on a knoll above the village, where the view is The Starry Night itself
export const START = { x: -30, z: -75 };
// The view of The Starry Night from the start: which way it looks, and the canvas it fills (the
// painting is 92.1 x 73.7 cm; on a wider screen it is the middle of the view, at the full height).
// Vincent kept his verticals upright: the eye looks level, and the picture is shifted up instead of
// tilted (as a view camera's lens is). Eye level is then the lowest point of the painted skyline, the far
// hills at the left, 72% of the way down: a crest drawn below eye level could not be a skyline, since
// the land behind it would show above it.
// shift is that offset, in half-heights of the screen; the game's camera always has it.
export const VIEW = { yaw: 0.19, pitch: 0, shift: 0.44, vfov: 62, aspect: 92.1 / 73.7 };
// The direction in the world of a point on the canvas (u from the left, v from the top, 0-1),
// seen from the start: so the stars, the moon, the swirls and the cypress go where Vincent put them.
export function canvasDir(u, v) {
  const t = Math.tan((VIEW.vfov * Math.PI) / 360);
  const xs = (u - 0.5) * 2 * t * VIEW.aspect, ys = ((0.5 - v) * 2 + VIEW.shift) * t;
  const cp = Math.cos(VIEW.pitch), sp = Math.sin(VIEW.pitch), cy = Math.cos(VIEW.yaw), sy = Math.sin(VIEW.yaw);
  const y = ys * cp + sp, z = ys * sp - cp;
  const x2 = xs * cy + z * sy, z2 = -xs * sy + z * cy;
  const l = Math.hypot(x2, y, z2);
  return [x2 / l, y / l, z2 / l];
}
const VIEW_F = [-Math.sin(VIEW.yaw), -Math.cos(VIEW.yaw)]; // the view's forward, on the ground
// And back: where a point in the world (seen from an eye at the start) lands on the canvas: [u, v, depth].
export function canvasOf(x, y, z, eyeY) {
  const t = Math.tan((VIEW.vfov * Math.PI) / 360);
  const cp = Math.cos(VIEW.pitch), sp = Math.sin(VIEW.pitch), cy = Math.cos(VIEW.yaw), sy = Math.sin(VIEW.yaw);
  const dx = x - START.x, dy = y - eyeY, dz = z - START.z;
  const x1 = dx * cy - dz * sy, z1 = dx * sy + dz * cy;
  const y2 = dy * cp + z1 * sp, z2 = -dy * sp + z1 * cp;
  return [x1 / -z2 / (2 * t * VIEW.aspect) + 0.5, 0.5 + VIEW.shift / 2 - y2 / -z2 / (2 * t), -z2];
}
export const OLIVE = { x: -128, z: -40, r: 72 };
// The painting's cypress as three trees: the spire's, the round flames' at its right (nearer you), and the
// small one low at the right (farther off): where each stands on the canvas (u), how much nearer or
// farther than the spire (metres), and its girth (for walking into it)
export const CYP_TREES = [{ u: 0.19, dd: 0, r: 3.3 }, { u: 0.3, dd: -3, r: 3.0 }, { u: 0.415, dd: 3.5, r: 2.4 }];
export const BOUNDS = 360;

// ---------- seeded random + noise ----------
export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const seedRng = mulberry32(1889);
const perm = new Uint8Array(512);
{
  const p = [...Array(256).keys()];
  for (let i = 255; i > 0; i--) { const j = Math.floor(seedRng() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
}
const GR = [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
const F2 = 0.5 * (Math.sqrt(3) - 1), G2 = (3 - Math.sqrt(3)) / 6;
export function snoise2(x, y) {
  const s = (x + y) * F2;
  const i = Math.floor(x + s), j = Math.floor(y + s);
  const t = (i + j) * G2;
  const x0 = x - (i - t), y0 = y - (j - t);
  const i1 = x0 > y0 ? 1 : 0, j1 = x0 > y0 ? 0 : 1;
  const x1 = x0 - i1 + G2, y1 = y0 - j1 + G2, x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
  const ii = i & 255, jj = j & 255;
  let n = 0, tt;
  tt = 0.5 - x0 * x0 - y0 * y0; if (tt > 0) { const g = GR[perm[ii + perm[jj]] & 7]; tt *= tt; n += tt * tt * (g[0] * x0 + g[1] * y0); }
  tt = 0.5 - x1 * x1 - y1 * y1; if (tt > 0) { const g = GR[perm[ii + i1 + perm[jj + j1]] & 7]; tt *= tt; n += tt * tt * (g[0] * x1 + g[1] * y1); }
  tt = 0.5 - x2 * x2 - y2 * y2; if (tt > 0) { const g = GR[perm[ii + 1 + perm[jj + 1]] & 7]; tt *= tt; n += tt * tt * (g[0] * x2 + g[1] * y2); }
  return 70 * n;
}
export function fbm2(x, y, oct = 4) {
  let a = 0.5, f = 1, s = 0, n = 0;
  for (let i = 0; i < oct; i++) { s += a * snoise2(x * f + i * 17.3, y * f - i * 9.1); n += a; a *= 0.5; f *= 2.03; }
  return s / n;
}
export const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
const LOOK_H = 17; // the knoll's top, some 15 m above the village
// The hills across the valley, one by one, as the painting draws them seen from the knoll: where each one's
// crest stands on the canvas [u, v] (measured on a grid over MoMA's photograph), how far it reaches to
// either side (in canvas widths), and how far off it stands (metres). Low far hills at the left and behind
// the cypress (and a low, nearer one in front of them at the far left, its rolling side painted in bold
// strokes, not a far plain), a low one right of the cypress, the rounded hill right of the spire, the long ridge in front
// at the right with the big dark hill rising behind it (flat-topped, falling steeply on its left, as painted);
// and more past the canvas's edges. Nearer hills stand in front of farther ones, so their outlines cross,
// as in the painting.
const HILLS = [ // u, crest v, reach left, reach right, distance, roundness (1: a dome; less: flatter on top)
  [-0.32, 0.69, 0.14, 0.14, 560, 1], [0.0, 0.706, 0.18, 0.13, 430, 1], [0.04, 0.735, 0.16, 0.12, 260, 0.8], [0.25, 0.703, 0.18, 0.17, 660, 1], [0.445, 0.688, 0.09, 0.075, 520, 0.6],
  [0.655, 0.627, 0.17, 0.12, 470, 1], [0.9, 0.618, 0.22, 0.22, 400, 0.5], [0.935, 0.512, 0.075, 0.2, 610, 0.3], [0.835, 0.61, 0.16, 0.07, 600, 0.9], [1.27, 0.64, 0.14, 0.15, 520, 1],
].map(([u, v, wl, wr, D, p]) => {
  const t = Math.tan((VIEW.vfov * Math.PI) / 360), K = 2 * t * VIEW.aspect;
  const top = LOOK_H + 1.65 + (0.5 + VIEW.shift / 2 - v) * 2 * t * D;
  return { x: (u - 0.5) * K * D, D, top, p, wl: wl * K * D, wr: wr * K * D, rd: 0.55 * (wl + wr) * 0.5 * K * D };
});
const HILL_BASE = 3;
// The skyline the hills draw on the canvas: where (v) the highest crest stands at u (from their crests, as
// the painting has them; the sky's glow over the hills follows it)
export const SKYLINE_N = 48, SKYLINE_U0 = -0.2, SKYLINE_U1 = 1.2;
export function skylineV(u) {
  const t = Math.tan((VIEW.vfov * Math.PI) / 360), K = 2 * t * VIEW.aspect;
  let best = 0.5 + VIEW.shift / 2 - (HILL_BASE + 3 - LOOK_H - 1.65) / (2 * t * 350);   // (the plain, where no hill stands)
  for (const H of HILLS) {
    const lat = (u - 0.5) * K * H.D - H.x, r2 = (lat / (lat < 0 ? H.wl : H.wr)) ** 2;
    if (r2 >= 1) continue;
    const h = HILL_BASE + (H.top - HILL_BASE) * Math.pow(1 - r2, H.p);
    best = Math.min(best, 0.5 + VIEW.shift / 2 - (h - LOOK_H - 1.65) / (2 * t * H.D));
  }
  return best;
}
// Each hill belongs to one of three ranges, one behind the other: the nearer hills, the middle ones and
// the far high ones (in a dream each range heaves on its own).
const layerOf = (D) => (D < 350 ? 0 : D < 550 ? 1 : 2);
for (const H of HILLS) H.L = layerOf(H.D);
// -> the hills here, range by range, into lay[0..2] (times k), from x right and depth ahead in the painting's view
function hillsAt(cx, cd, k, lay) {
  for (const H of HILLS) {
    const lat = cx - H.x, dep = cd - H.D;
    const r2 = (lat / (lat < 0 ? H.wl : H.wr)) ** 2 + (dep / H.rd) ** 2;
    if (r2 < 1) lay[H.L] = Math.max(lay[H.L], (HILL_BASE + (H.top - HILL_BASE) * Math.pow(1 - r2, H.p)) * k);
  }
}
// And all round the valley, out of the painting's view, the same rounded hills in the same three ranges,
// one behind the other, so their outlines cross as they do in the painting: low humps in front, then
// higher ones, and the high far range behind. As the painting looks east, the Alpilles stand highest to
// the south (+x), the Montagnette's low hills lie to the west (+z), and the plain runs away north toward
// Maillane, where the hills are lowest and fewest. (Rings round the middle of the land, all beyond where
// you can walk.)
const RING = [];
{
  const R = mulberry32(4711);
  // ring radius, crest (lowest, highest), half-width (narrowest, widest), metres
  const RANGES = [[445, 32, 58, 110, 170], [565, 58, 100, 160, 240], [685, 92, 160, 220, 320]];
  RANGES.forEach(([Rr, h0, h1, w0, w1], L) => {
    const a0 = R() * Math.PI * 2;
    for (let a = a0; a < a0 + Math.PI * 2 - 0.05;) {
      const w = w0 + (w1 - w0) * R(), c = Math.cos(a), sn = Math.sin(a);
      const south = Math.max(0, c), north = Math.max(0, -c), west = Math.max(0, sn);
      const top = (h0 + (h1 - h0) * R()) * (1 + 0.35 * Math.pow(south, 1.3) - 0.4 * north + 0.1 * west);
      const rr = Rr + (R() - 0.5) * 50;
      if (!(L === 0 && R() < 0.18 + 0.4 * north))   // (here and there a gap in the front range, wider to the north)
        RING.push({ x: c * rr, z: sn * rr, rx: c, rz: sn, wl: w, wr: w * (0.75 + 0.5 * R()), rd: Math.min(0.6 * w, 110), top, p: 0.7 + 0.6 * R(), L });
      a += (w * (1.0 + 0.45 * R())) / Rr;
    }
  });
}
function ringAt(x, z, lay) {
  for (const H of RING) {
    const dx = x - H.x, dz = z - H.z, dep = dx * H.rx + dz * H.rz;
    if (dep > H.rd || dep < -H.rd) continue;
    const lat = dz * H.rx - dx * H.rz;
    const r2 = (lat / (lat < 0 ? H.wl : H.wr)) ** 2 + (dep / H.rd) ** 2;
    if (r2 < 1) lay[H.L] = Math.max(lay[H.L], 2 + H.top * Math.pow(1 - r2, H.p));
  }
}

// ---------- lake ----------
const LC = Math.cos(LAKE.rot), LS = Math.sin(LAKE.rot);
export function lakeField(x, z) {
  const dx = x - LAKE.x, dz = z - LAKE.z;
  const u = (dx * LC - dz * LS) / LAKE.rx, v = (dx * LS + dz * LC) / LAKE.rz;
  return Math.hypot(u, v) + snoise2(x * 0.025 + 11, z * 0.025 - 3) * 0.12;
}
export function lakePoint(theta, scale) {
  const u = Math.cos(theta) * LAKE.rx * scale, v = Math.sin(theta) * LAKE.rz * scale;
  return [LAKE.x + u * LC + v * LS, LAKE.z - u * LS + v * LC];
}

// ---------- roads ----------
const ROADS = [
  [[2, 14], [4, -20], [-4, -55], [-14, -95], [-22, -130], [-27, -160], [-30, -185]],
  [[-27, -160], [-6, -178], [16, -192], [30, -205]],
  [[2, 14], [10, 42], [36, 82], [74, 110], [120, 120]],
  [[-4, -55], [-48, -52], [-100, -38], [-150, -30]],
  [[4, -20], [40, -28], [92, -18], [150, 12]],
  [[-30, -185], [-60, -200], [-110, -205]],
];
function catmull(pts, step = 2.5) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const n = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}
export const roadPolylines = ROADS.map((r) => catmull(r));

// map helpers
const N = MAP_N;
const toTex = (w) => (w + MAP_HALF) * (N / (2 * MAP_HALF)) - 0.5;
const toWorld = (i) => (i + 0.5) * ((2 * MAP_HALF) / N) - MAP_HALF;

const roadDist = new Float32Array(N * N).fill(99);
const roadDX = new Float32Array(N * N), roadDZ = new Float32Array(N * N);
for (const pl of roadPolylines) {
  for (let k = 0; k < pl.length - 1; k++) {
    const [ax, az] = pl[k], [bx, bz] = pl[k + 1];
    const ex = bx - ax, ez = bz - az, el2 = ex * ex + ez * ez || 1, el = Math.sqrt(el2);
    const R = 8;
    const i0 = Math.max(0, Math.floor(toTex(Math.min(ax, bx) - R))), i1 = Math.min(N - 1, Math.ceil(toTex(Math.max(ax, bx) + R)));
    const j0 = Math.max(0, Math.floor(toTex(Math.min(az, bz) - R))), j1 = Math.min(N - 1, Math.ceil(toTex(Math.max(az, bz) + R)));
    for (let j = j0; j <= j1; j++) {
      const wz = toWorld(j);
      for (let i = i0; i <= i1; i++) {
        const wx = toWorld(i);
        const t = Math.min(1, Math.max(0, ((wx - ax) * ex + (wz - az) * ez) / el2));
        const d = Math.hypot(wx - (ax + ex * t), wz - (az + ez * t));
        const idx = j * N + i;
        if (d < roadDist[idx]) { roadDist[idx] = d; roadDX[idx] = ex / el; roadDZ[idx] = ez / el; }
      }
    }
  }
}
function sampleBilinear(arr, x, z) {
  const fx = toTex(x), fz = toTex(z);
  if (fx < 0 || fz < 0 || fx >= N - 1 || fz >= N - 1) return 99;
  const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
  const a = arr[j * N + i], b = arr[j * N + i + 1], c = arr[(j + 1) * N + i], d = arr[(j + 1) * N + i + 1];
  return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
}
export function roadDistance(x, z) { return sampleBilinear(roadDist, x, z); }
const roadMaskFromDist = (d, x, z) => smoothstep(2.9 + snoise2(x * 0.08, z * 0.08) * 0.6, 1.3, d);

// ---------- height ----------
const _lay = [0, 0, 0, 0];
export function heightAt(x, z) { return heightParts(x, z, _lay); }
// The skyline all round where you stand: for each of HORIZON_N bearings (bearing a looks along (sin a,
// cos a)), how high the land rises above level as seen from (x, y, z), as an angle; and, the same, the
// outline of each of the three ranges of hills alone. The glow over the hills hangs on the first, so it
// follows them whichever way you look, as it does across the painting; the strokes on each range run
// along its own outline. -> out[0..3]
export const HORIZON_N = 256;
const _hl = [0, 0, 0, 0];
export function horizonAt(x, y, z, a, out) {
  const sx = Math.sin(a), sz = Math.cos(a);
  out[0] = out[1] = out[2] = out[3] = -0.3;
  for (let r = 4; r < 2600; r *= 1.11) {
    const h = heightParts(x + sx * r, z + sz * r, _hl);
    out[0] = Math.max(out[0], Math.atan2(h - y, r));
    for (let i = 0; i < 3; i++) if (_hl[i] > 0) out[i + 1] = Math.max(out[i + 1], Math.atan2(_hl[i] - y, r));
  }
  return out;
}
// The height here, and in lay the three ranges of hills (0 where there is none) and the land beneath
// them: the height is the highest of the four, then shaped by the knoll and the roads.
export function heightParts(x, z, lay) {
  lay[0] = lay[1] = lay[2] = 0;
  let h = fbm2(x / 170, z / 170, 4) * 14 + 3;
  h += fbm2(x / 45, z / 45, 2) * 1.6;
  // the hill the old road climbs from the south
  h += 7 * Math.exp(-((x - 2) ** 2 + (z - 4) ** 2) / (58 * 58));
  // valley that holds the village
  const dv = (x - VILLAGE.x) ** 2 + (z - VILLAGE.z) ** 2;
  const vm = Math.exp(-dv / (100 * 100)) * 0.85;
  h = h * (1 - vm) + vm * (1.4 + fbm2(x / 40, z / 40, 2) * 1.0);
  // lake basin with gentle shore
  const lf = lakeField(x, z);
  const shore = smoothstep(1.7, 1.0, lf);
  h = lerp(h, Math.min(h, 0.8), shore * 0.8);
  const basin = smoothstep(1.02, 0.7, lf);
  h = lerp(h, -4.5, basin);
  // all round the valley, the three ranges of rounded hills
  if (x * x + z * z > 330 * 330) ringAt(x, z, lay);
  // Across the valley, in the painting's view, the land lies low and level out to the hills (and nothing
  // stands up behind them), and the hills rise from it one by one.
  {
    const dx = x - START.x, dz = z - START.z;
    const f = dx * VIEW_F[0] + dz * VIEW_F[1], sr = dz * VIEW_F[0] - dx * VIEW_F[1];
    const b = Math.atan2(sr, f), w = smoothstep(1.35, 0.95, Math.abs(b));
    if (w > 0) {
      const d = Math.hypot(dx, dz);
      const n = snoise2(x / 90, z / 90) * 0.04 + snoise2(x / 35, z / 35) * 0.015;
      const plain = HILL_BASE + 3 * smoothstep(150, 350, d) * (1 - smoothstep(0.6, 1.0, Math.abs(b))) + fbm2(x / 60, z / 60, 2) * 1.2;
      const k = w * smoothstep(150, 230, d);
      h = lerp(h, plain, k);
      for (let i = 0; i < 3; i++) lay[i] *= 1 - k;   // (the ring's hills give way to the painting's own)
      hillsAt(sr, f, (1 + n) * k, lay);   // (sr: to the view's right; f: ahead)
    }
  }
  lay[3] = h;
  const hl = Math.max(lay[0], lay[1], lay[2]);
  if (hl > 0) h = Math.max(h, hl);   // (where no hill stands, the land as it lies, below the water too)
  // the knoll you start on: a small flat top, falling away toward the village in one long, hollow slope
  // (so you look down over it onto the roofs, as in the painting), and more gently behind
  {
    const dx = x - START.x, dz = z - START.z;
    const f = dx * VIEW_F[0] + dz * VIEW_F[1], s = dx * VIEW_F[1] - dz * VIEW_F[0];
    const d = Math.hypot(s * 0.8, f > 0 ? f : f * 0.45);
    // a small flat top, then one long slope, steepest just below the top and easing out into the valley
    // (toward the village it falls away faster below the top, so from the start you look steeply down
    // onto the roofs at the canvas's foot, as the painting does, not onto the knoll's own slope)
    const k = Math.max(0, 1 - Math.max(0, d - 4) / 105), p = 2 + smoothstep(-10, 20, f);
    const top = 0.8 + (LOOK_H - 0.8) * Math.pow(k, p) + fbm2(x / 30, z / 30, 2) * 1.0 * smoothstep(3, 12, d) * k;
    h = lerp(h, top, smoothstep(0, 0.35, k));
    h = Math.max(h, lerp(h, 0.8, 1 - smoothstep(45, 85, d))); // and dry ground at its foot, down to the village
  }
  // roads sit slightly into the ground
  const rd = roadDistance(x, z);
  if (rd < 6) h -= roadMaskFromDist(rd, x, z) * 0.25;
  return h;
}
export function normalAt(x, z) {
  const e = 0.6;
  const hx = heightAt(x + e, z) - heightAt(x - e, z), hz = heightAt(x, z + e) - heightAt(x, z - e);
  const nx = -hx, ny = 2 * e, nz = -hz, l = Math.hypot(nx, ny, nz);
  return [nx / l, ny / l, nz / l];
}

// ---------- field patchwork (Voronoi) ----------
// field types are stored by number in the patch texture; 1 (once wheat) is no longer used
export const FIELD = { MEADOW: 0, WHEAT: 1, PLOUGHED: 2, LAVENDER: 3, YOUNG: 4, OLIVE: 5 };
const CELL = 34;
const CELLS = Math.ceil(MAP_HALF / CELL) + 2;
const SPAN = 2 * CELLS + 1;
const siteArr = new Array(SPAN * SPAN);
const sites = { set: (ci, cj, s) => { siteArr[(cj + CELLS) * SPAN + ci + CELLS] = s; }, get: (ci, cj) => (ci < -CELLS || cj < -CELLS || ci > CELLS || cj > CELLS ? null : siteArr[(cj + CELLS) * SPAN + ci + CELLS]), values: () => siteArr };
{
  const rng = mulberry32(77);
  for (let cj = -CELLS; cj <= CELLS; cj++) {
    for (let ci = -CELLS; ci <= CELLS; ci++) {
      const sx = (ci + 0.15 + 0.7 * rng()) * CELL, sz = (cj + 0.15 + 0.7 * rng()) * CELL;
      const r = rng();
      let type;
      const dOl = Math.hypot(sx - OLIVE.x, sz - OLIVE.z), dV = Math.hypot(sx - VILLAGE.x, sz - VILLAGE.z), dS = Math.hypot(sx - START.x, sz - START.z);
      if (dOl < OLIVE.r) type = FIELD.OLIVE;
      else if (dV < 66) type = r < 0.65 ? FIELD.MEADOW : FIELD.YOUNG;
      else if (dS < 20) type = FIELD.MEADOW;
      else type = r < 0.45 ? FIELD.MEADOW : r < 0.62 ? FIELD.PLOUGHED : r < 0.78 ? FIELD.LAVENDER : FIELD.YOUNG; // no wheat: it isn't in the painting
      sites.set(ci, cj, { x: sx, z: sz, type, angle: rng() * Math.PI, rnd: rng() });
    }
  }
  // a few fields placed on purpose near the start
  const force = (x, z, type) => { let best = null, bd = 1e9; for (const s of sites.values()) { const d = Math.hypot(s.x - x, s.z - z); if (d < bd) { bd = d; best = s; } } best.type = type; };
  force(-34, 22, FIELD.LAVENDER); force(-40, -40, FIELD.PLOUGHED);
}
function siteAt(x, z) {
  const wx = x + snoise2(x * 0.035, z * 0.035) * 7, wz = z + snoise2(x * 0.035 + 40, z * 0.035) * 7;
  const ci = Math.floor(wx / CELL), cj = Math.floor(wz / CELL);
  let best = null, bd = 1e9;
  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    const s = sites.get(ci + di, cj + dj); if (!s) continue;
    const d = (s.x - wx) ** 2 + (s.z - wz) ** 2; if (d < bd) { bd = d; best = s; }
  }
  return best;
}
export function fieldAt(x, z) { const s = siteAt(x, z); return s ? s.type : 0; }

// ---------- build everything ----------
export function buildWorld() {
  const rng = mulberry32(1853);
  const R = () => rng();

  // patch texture (nearest) & road/AO texture (linear)
  const patch = new Uint8Array(N * N * 4);
  const road = new Uint8Array(N * N * 4);
  const ao = new Float32Array(N * N);
  for (let j = 0; j < N; j++) {
    const wz = toWorld(j);
    for (let i = 0; i < N; i++) {
      const wx = toWorld(i), idx = j * N + i, o = idx * 4;
      const s = siteAt(wx, wz);
      patch[o] = s.type * 32; patch[o + 1] = Math.floor((s.angle / Math.PI) * 255); patch[o + 2] = Math.floor(s.rnd * 255); patch[o + 3] = 255;
      const rm = roadMaskFromDist(roadDist[idx], wx, wz);
      road[o] = Math.floor(rm * 255);
      road[o + 1] = Math.floor((roadDX[idx] * 0.5 + 0.5) * 255);
      road[o + 2] = Math.floor((roadDZ[idx] * 0.5 + 0.5) * 255);
    }
  }

  const obstacles = []; // {x,z,r} circles or {x,z,c,s,hw,hd} boxes
  const okGround = (x, z, roadClear = 4) => {
    if (lakeField(x, z) < 1.15) return false;
    if (roadDistance(x, z) < roadClear) return false;
    if (Math.hypot(x, z) > 330) return false;
    return true;
  };
  const splatAO = (x, z, rad, amt) => {
    const ci = toTex(x), cj = toTex(z), rr = rad * (N / (2 * MAP_HALF));
    for (let j = Math.floor(cj - rr); j <= Math.ceil(cj + rr); j++) for (let i = Math.floor(ci - rr); i <= Math.ceil(ci + rr); i++) {
      if (i < 0 || j < 0 || i >= N || j >= N) continue;
      const d = Math.hypot(i - ci, j - cj) / rr; if (d >= 1) continue;
      const idx = j * N + i; ao[idx] = Math.min(1, ao[idx] + amt * (1 - d * d));
    }
  };

  // ---- village houses ----
  const houses = [];
  const nearHouse = (x, z, pad) => houses.some((h) => Math.hypot(h.x - x, h.z - z) < pad + h.rad);
  // church
  {
    // (as painted: its pale gable end toward you at the front left, the nave running back to the tower and
    // needle at its far right end; placed so the needle stands where the painting has it)
    const rot = -2.8, tx = -38.4, tz = -172.25;   // (the tower's foot)
    const x = tx + Math.sin(rot) * 5.6, z = tz - Math.cos(rot) * 5.6;
    houses.push({ x, z, y: heightAt(x, z), w: 7, d: 8, h: 7, rot, church: true, rad: 8, seed: 0.5 });
  }
  let tries = 0;
  // small houses packed close, as the painting has them: a huddle of roofs round the church
  while (houses.length < 42 && tries++ < 6000) {
    const a = R() * Math.PI * 2, rr = Math.sqrt(R()) * 60;
    const x = VILLAGE.x + Math.cos(a) * rr, z = VILLAGE.z + Math.sin(a) * rr * 0.8;
    const w = 3.6 + R() * 3.2, d = 3.2 + R() * 2.6, h = 2.8 + R() * 2.4;
    const rad = Math.hypot(w, d) * 0.5;
    if (lakeField(x, z) < 1.25 || roadDistance(x, z) < rad + 2.0 || nearHouse(x, z, rad + 2.2)) continue;
    // orient along the nearest road, roughly
    const fx = toTex(x), fz = toTex(z); const idx = Math.round(fz) * N + Math.round(fx);
    const base = Math.atan2(roadDZ[idx], roadDX[idx]);
    const rot = -base + (R() < 0.5 ? 0 : Math.PI / 2) + (R() - 0.5) * 0.25;
    houses.push({ x, z, y: heightAt(x, z), w, d, h, rot, church: false, rad, seed: R() });
  }
  // and, as in the painting, roofs on down the slope below you toward the foot of the canvas (placed by
  // where they stand on the canvas: whatever the ray from the eye first meets)
  {
    const eye = heightAt(START.x, START.z) + 1.65;
    // (in the painting these are some 0.04-0.07 of the canvas wide: small, and spaced among trees)
    for (let k = 0, made = 0; k < 400 && made < 6; k++) {
      const d = canvasDir(0.44 + R() * 0.54, 0.82 + R() * 0.12);
      let t = 8; while (t < 160 && eye + d[1] * t > heightAt(START.x + d[0] * t, START.z + d[2] * t)) t += 1.5;
      if (t < 65 || t >= 160) continue;
      const x = START.x + d[0] * t, z = START.z + d[2] * t;
      const w = 3.4 + R() * 2.2, dd = 3.2 + R() * 2, h = 2.6 + R() * 1.6, rad = Math.hypot(w, dd) * 0.5;
      if (lakeField(x, z) < 1.25 || roadDistance(x, z) < rad + 1.5 || nearHouse(x, z, rad + 2.5)) continue;
      houses.push({ x, z, y: heightAt(x, z), w, d: dd, h, rot: VIEW.yaw + (R() < 0.5 ? 0 : Math.PI / 2) + (R() - 0.5) * 0.3, church: false, rad, seed: R() });
      made++;
    }
  }
  // and lower down, at the canvas's foot, a few low roofs close below you, seen from above as the painting
  // has them (each under a tenth of the canvas's width, as measured)
  {
    const eye = heightAt(START.x, START.z) + 1.65;
    // (they stand on the slope below you: each on the highest ground under it, so none is sunk into the
    // hill, its walls running on down into the slope on the lower side)
    for (let k = 0, made = 0; k < 400 && made < 6; k++) {
      const d = canvasDir(0.52 + R() * 0.3, 0.97 + R() * 0.08);
      let t = 8; while (t < 90 && eye + d[1] * t > heightAt(START.x + d[0] * t, START.z + d[2] * t)) t += 1;
      if (t < 38 || t >= 90) continue;   // (not too close: the painting's are under a tenth of the canvas wide)
      const x = START.x + d[0] * t, z = START.z + d[2] * t;
      const w = 3.2 + R() * 1.2, dd = 3.2 + R() * 1.2, h = 2.5 + R() * 0.7, rad = Math.hypot(w, dd) * 0.5;
      if (lakeField(x, z) < 1.25 || roadDistance(x, z) < rad + 1.5 || nearHouse(x, z, rad + 0.6)) continue;
      let y = -1e9, lo = 1e9;
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0]]) { const g = heightAt(x + a * rad * 0.75, z + b * rad * 0.75); y = Math.max(y, g); lo = Math.min(lo, g); }
      if (y - lo > 2.2) continue;   // (too steep: its walls would not reach down to the ground)
      houses.push({ x, z, y, w, d: dd, h, rot: VIEW.yaw + (R() - 0.5) * 0.25, church: false, rad, seed: R() });
      made++;
    }
  }
  // Les Antiques: the Roman mausoleum Saint-Paul-de-Mausole is named after, and the arch beside it, just
  // west of the asylum across the road to Les Baux (so behind you at the start), as the maps show them
  {
    const th = (300 * Math.PI) / 180, mx = START.x - Math.cos(th) * 70, mz = START.z - Math.sin(th) * 70;
    houses.push({ x: mx, z: mz, y: heightAt(mx, mz), w: 6, d: 6, h: 18, rot: 0.3, kind: 'mausoleum', church: false, rad: 4.6, seed: 0.62 });
    const ax = mx + 5, az = mz + 13;
    houses.push({ x: ax, z: az, y: heightAt(ax, az), w: 12.5, d: 5.5, h: 8.5, rot: 0.3, kind: 'arch', church: false, rad: 6.8, seed: 0.62 });
  }
  // The other villages round Saint-Rémy, in the directions they lie from Saint-Paul-de-Mausole (bearing
  // from north, degrees) and in the same order of distance, drawn in so they stand on the far land:
  // [bearing, metres from the start, houses, church]. The view looks east, so north is to its left.
  // (Eygalières, Mollégès and Cabannes lie inside the painting's own view, which keeps only its village.)
  const VILLAGES = [
    [355, 250, 34, true],    // Saint-Rémy itself, 1.6 km north
    [282, 330, 8, false],    // Mas-Blanc, 6 km west
    [222, 470, 14, true],    // Les Baux, 4.6 km south-west, up on the Alpilles
    [328, 410, 16, true],    // Maillane, 7.6 km north-north-west
    [330, 520, 12, true],    // Graveson, 10 km
    [275, 470, 12, true],    // Saint-Étienne-du-Grès, 9 km west
    [8, 520, 16, true],      // Châteaurenard, 12 km north
    [26, 540, 12, true],     // Noves, 13 km north-north-east
  ];
  const villages = [];   // (where each stands, so the hills beneath it hold still in a dream)
  for (const [deg, dist, n, church] of VILLAGES) {
    const th = (deg * Math.PI) / 180, cx = START.x - Math.cos(th) * dist, cz = START.z - Math.sin(th) * dist;
    const first = houses.length, spread = 5 + Math.sqrt(n) * 4.5;
    villages.push({ x: cx, z: cz, r: spread + 12 });
    if (church) houses.push({ x: cx, z: cz, y: heightAt(cx, cz), w: 6, d: 12, h: 7, rot: th, church: true, rad: 8, seed: R() });
    for (let k = 0; k < n * 40 && houses.length - first < n + (church ? 1 : 0); k++) {
      const a = R() * Math.PI * 2, rr = (0.35 + 0.65 * Math.sqrt(R())) * spread;
      const x = cx + Math.cos(a) * rr, z = cz + Math.sin(a) * rr;
      const w = 4 + R() * 3.5, d = 3.6 + R() * 2.8, h = 3 + R() * 2.6, rad = Math.hypot(w, d) * 0.5;
      if (lakeField(x, z) < 1.25 || nearHouse(x, z, rad + 0.8)) continue;
      houses.push({ x, z, y: heightAt(x, z), w, d, h, rot: th + (R() < 0.5 ? 0 : Math.PI / 2) + (R() - 0.5) * 0.4, church: false, rad, seed: R() });
    }
  }
  for (const h of houses) {
    obstacles.push({ x: h.x, z: h.z, c: Math.cos(h.rot), s: Math.sin(h.rot), hw: h.w / 2 + 0.3, hd: h.d / 2 + 0.3 });
    splatAO(h.x, h.z, h.rad + 3, 0.5);
  }

  // ---- cypresses ----
  // The painting's cypress: one great flame just down the knoll at the left, its foot below the
  // canvas and its tip near the top edge (placed by where it stands on the canvas)
  const eyeY = heightAt(START.x, START.z) + 1.65;
  // (its frame stands D metres ahead of the eye, at canvas column u; its flames are drawn on the canvas)
  const big = (() => {
    const D = 17, u = 0.25, t = Math.tan((VIEW.vfov * Math.PI) / 360);
    const xo = (u - 0.5) * 2 * t * VIEW.aspect * D, cy = Math.cos(VIEW.yaw), sy = Math.sin(VIEW.yaw);
    const x = START.x + xo * cy - D * sy, z = START.z - xo * sy - D * cy;
    const top = eyeY + ((0.5 - 0.07) * 2 + VIEW.shift) * t * D;   // the spire's point, at the canvas's top
    return { x, z, h: top - (heightAt(x, z) - 0.6), r: 3.3, painted: true, rot: VIEW.yaw, D, u, eyeY };
  })();
  // (the painting's cypress is three trees standing together: the spire with its flames at the left, a
  // tree of round flames nearer you at its right, and a small one farther off, low at the right; each
  // has its own trunk, so you walk round it, not into a wall of flames)
  big.trees = CYP_TREES.map(({ u, dd, r }) => {
    const D = big.D + dd, t = Math.tan((VIEW.vfov * Math.PI) / 360), xo = (u - 0.5) * 2 * t * VIEW.aspect * D;
    const cy = Math.cos(VIEW.yaw), sy = Math.sin(VIEW.yaw);
    return { x: START.x + xo * cy - D * sy, z: START.z - xo * sy - D * cy, r };
  });
  const cypresses = [big, { x: -15, z: -9, h: 30, r: 3.6 }];
  const addCyp = (x, z, h, r) => { cypresses.push({ x, z, h, r }); };
  // a few by the old big one, down the south road
  addCyp(-19.5, -4.5, 17, 2.4);
  tries = 0;
  while (cypresses.length < 16 && tries++ < 2000) { // around the village
    const a = R() * Math.PI * 2, rr = 25 + R() * 55;
    const x = VILLAGE.x + Math.cos(a) * rr, z = VILLAGE.z + Math.sin(a) * rr;
    if (!okGround(x, z, 3.5) || nearHouse(x, z, 3)) continue;
    addCyp(x, z, 11 + R() * 9, 1.6 + R() * 1.2);
  }
  // along the road to the village
  const mainRoad = roadPolylines[0];
  for (let k = 12; k < mainRoad.length - 6; k += 9) {
    const [ax, az] = mainRoad[k], [bx, bz] = mainRoad[k + 1];
    const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz);
    const side = (k / 9) % 2 ? 1 : -1;
    const x = ax - (dz / l) * 5.5 * side, z = az + (dx / l) * 5.5 * side;
    if (okGround(x, z, 3) && !nearHouse(x, z, 3)) addCyp(x, z, 9 + R() * 6, 1.4 + R() * 0.6);
  }
  tries = 0;
  while (cypresses.length < 60 && tries++ < 5000) { // scattered, sometimes in pairs
    const x = (R() - 0.5) * 620, z = (R() - 0.5) * 620;
    if (!okGround(x, z, 4) || nearHouse(x, z, 4) || Math.hypot(x - START.x, z - START.z) < 18) continue;
    if (normalAt(x, z)[1] < 0.92) continue;
    if (cypresses.some((c) => Math.hypot(c.x - x, c.z - z) < 10)) continue;
    const h = 8 + R() * 10;
    addCyp(x, z, h, h * (0.11 + R() * 0.03));
    if (R() < 0.35) addCyp(x + 3 + R() * 2, z + (R() - 0.5) * 4, h * 0.7, h * 0.08);
  }
  // a few halfway down the hill toward the village (their own random stream, so nothing else moves)
  const R2 = mulberry32(4242);
  const slopeAt = (t, side) => {
    const x = START.x + (VILLAGE.x - START.x) * t, z = START.z + (VILLAGE.z - START.z) * t;
    return [x + side, z + (R2() - 0.5) * 12];
  };
  const halfway = [];
  for (let k = 0, made = 0; k < 200 && made < 6; k++) {
    const [x, z] = slopeAt(0.2 + R2() * 0.35, (R2() < 0.5 ? -1 : 1) * (10 + R2() * 38));
    if (!okGround(x, z, 3.5) || nearHouse(x, z, 3) || cypresses.some((c) => Math.hypot(c.x - x, c.z - z) < 7)) continue;
    const h = 10 + R2() * 9;
    addCyp(x, z, h, h * (0.12 + R2() * 0.03)); made++;
    halfway.push([x, z]);
  }
  // The painting's village sits among rounded trees, not cypresses: thin out those close round it, a
  // few left standing (only now, once everything placed after them has been, so nothing else moves)
  for (let i = cypresses.length - 1; i >= 3; i--) {
    const c = cypresses[i];
    if (Math.hypot(c.x - VILLAGE.x, c.z - VILLAGE.z) < 68 && i % 4 !== 0) cypresses.splice(i, 1);
  }
  // and the painting has no other cypress: none stands in its view (beyond the canvas they still do)
  for (let i = cypresses.length - 1; i >= 1; i--) {
    const c = cypresses[i], y = heightAt(c.x, c.z);
    const [u, v, dep] = canvasOf(c.x, y + c.h, c.z, eyeY);   // its tip, so none even peeps in from below
    if (dep > 0 && u > -0.08 && u < 1.08 && v < 1.02 && Math.hypot(c.x - START.x, c.z - START.z) < 700) cypresses.splice(i, 1);
  }
  for (const c of cypresses) {
    c.y = heightAt(c.x, c.z) - 0.6;
    for (const t of c.trees || [c]) {
      obstacles.push({ x: t.x, z: t.z, r: t.r * 0.45 });
      splatAO(t.x, t.z, t.r * 2.2, 0.55);
    }
  }

  // ---- olive grove ----
  const olives = [];
  {
    const rot = 0.4, cr = Math.cos(rot), sr = Math.sin(rot);
    for (let a = -9; a <= 9; a++) for (let b = -9; b <= 9; b++) {
      const lx = a * 10 + (R() - 0.5) * 3, lz = b * 9 + (R() - 0.5) * 3;
      const x = OLIVE.x + lx * cr - lz * sr, z = OLIVE.z + lx * sr + lz * cr;
      if (Math.hypot(x - OLIVE.x, z - OLIVE.z) > OLIVE.r - 6) continue;
      if (!okGround(x, z, 4)) continue;
      olives.push({ x, z, y: heightAt(x, z) - 0.2, s: 0.85 + R() * 0.45, rot: R() * Math.PI * 2, v: Math.floor(R() * 3) });
    }
    tries = 0;
    while (tries++ < 400) { // a few stray olives in meadows
      const x = (R() - 0.5) * 500, z = (R() - 0.5) * 500;
      if (!okGround(x, z, 4) || fieldAt(x, z) !== FIELD.MEADOW || nearHouse(x, z, 4)) continue;
      if (Math.hypot(x - START.x, z - START.z) < 14) continue;
      olives.push({ x, z, y: heightAt(x, z) - 0.2, s: 0.8 + R() * 0.5, rot: R() * Math.PI * 2, v: Math.floor(R() * 3) });
      if (olives.length > 160) break;
    }
  }
  // rounded trees in small groups on the slope, near the new cypresses
  for (let k = 0, made = 0; k < 400 && made < 13; k++) {
    const [cx, cz] = halfway.length ? halfway[k % halfway.length] : [START.x, START.z - 50];
    const x = cx + (R2() - 0.5) * 22, z = cz + (R2() - 0.5) * 22;
    if (!okGround(x, z, 3) || nearHouse(x, z, 3) || olives.some((o) => Math.hypot(o.x - x, o.z - z) < 4.5)) continue;
    if (cypresses.some((c) => Math.hypot(c.x - x, c.z - z) < 3.5)) continue;
    olives.push({ x, z, y: heightAt(x, z) - 0.2, s: 0.85 + R2() * 0.5, rot: R2() * Math.PI * 2, v: Math.floor(R2() * 3) }); made++;
  }
  // The painting's rounded trees, found by where they are on the canvas: a deep band of them between the
  // village and the hills, more among the houses, and bushes at the foot of the cypress.
  {
    const R3 = mulberry32(1890);
    const groundAt = (u, v) => {
      const d = canvasDir(u, v);
      const below = (t) => eyeY + d[1] * t < heightAt(START.x + d[0] * t, START.z + d[2] * t);
      let a = 4;
      for (let t = 4; t < 900; a = t, t *= 1.05) {
        if (!below(t)) continue;
        for (let k = 0; k < 8; k++) { const m = (a + t) / 2; if (below(m)) t = m; else a = m; }
        return [START.x + d[0] * t, START.z + d[2] * t, t];
      }
      return null;
    };
    // (as seen from the start: would a tree here stand in front of a house and hide it?)
    const KW = 2 * Math.tan((VIEW.vfov * Math.PI) / 360) * VIEW.aspect;
    const hides = (x, z, s) => {
      const [ut, vt, dt] = canvasOf(x, heightAt(x, z) + 2.4 * s, z, eyeY);
      return houses.some((h) => {
        const [uh, vb, dh] = canvasOf(h.x, h.y, h.z, eyeY);
        return dt < dh && vt < vb && Math.abs(ut - uh) < h.rad / (KW * dh) + 1.3 * s / (KW * dt);
      });
    };
    const place = (n, u0, u1, v0, v1, s0, s1, gap, warm = false, near = 14, clear = false) => {
      let made = 0;
      for (let k = 0; k < n * 12 && made < n; k++) {
        const g = groundAt(u0 + R3() * (u1 - u0), v0 + R3() * (v1 - v0));
        if (!g || g[2] < near || g[2] > 330 || (near >= 14 && heightAt(g[0], g[1]) > 12)) continue;   // none on the knoll itself (but the foot row), nor up on the hills
        // sized by how big they look on the canvas: each crown a few percent of its width, near or far
        const [x, z, t] = g, s = Math.max(near < 14 ? 0.6 : 0.3, (s0 + R3() * (s1 - s0)) * t * 0.01);   // (the foot row's are broad)
        if (!okGround(x, z, 2.5) || nearHouse(x, z, 2.5 * s) || olives.some((o) => Math.hypot(o.x - x, o.z - z) < gap * Math.max(s, o.s))) continue;
        if (cypresses.some((c) => Math.hypot(c.x - x, c.z - z) < c.r + 2 * s)) continue;
        if (clear && hides(x, z, s)) continue;
        // (each tree's strokes a set width on the canvas, as seen from the start: some 0.65% of its height, as measured)
        olives.push({ x, z, y: heightAt(x, z) - 0.2, s, rot: R3() * Math.PI * 2, v: Math.floor(R3() * 3), round: true, warm, bw: (warm ? 0.009 : 0.0068) * t }); made++;
      }
    };
    // The painting has open field left of the cypress, its only trees the yellow-green bushes at its
    // foot: no olives stand in that corner of the view
    for (let i = olives.length - 1; i >= 0; i--) {
      const o = olives[i], [u, v, dep] = canvasOf(o.x, o.y + 3 * o.s, o.z, eyeY);
      if (dep > 0 && dep < 200 && u > -0.1 && u < 0.17 && v > 0.72) olives.splice(i, 1);
      // and none of the grove's gnarled olives stands in the painting's view at all: its trees are the round ones
      else if (dep > 0 && dep < 200 && u > -0.1 && u < 1.1 && v > 0.55 && !o.round) olives.splice(i, 1);
    }
    // (none of them standing where it would hide a house from the start: the painting shows its village
    // between its trees)
    // The band below the hills, between them and the village: rows of round trees along the fields, as
    // painted, each standing clear of the next (a crown some 3 to 4% of the canvas wide), with a strip of
    // field between one row and the next. (Scattered at random, larger, they ran together into one heap of
    // arcs where the painting has distinct trees.)
    {
      const R4 = mulberry32(1891);
      for (const [v, du] of [[0.728, 0], [0.758, 0.018], [0.789, 0.007], [0.818, 0.013]]) {
        for (let u = 0.42 + du; u < 1.25;) {
          const w = 0.034 + R4() * 0.014, g = groundAt(u, v + (R4() - 0.5) * 0.008);
          u += w * (1.0 + R4() * 0.3);
          if (!g || R4() < 0.06 || g[2] < 14 || g[2] > 480 || heightAt(g[0], g[1]) > 18) continue;   // (now and then a gap in the row; the farthest row stands at the hills' foot)
          const [x, z, t] = g, s = Math.max(0.3, (w * KW * t) / 6.5);   // (a crown is some 6.5 times its scale across)
          // (beyond the walkable land too: the far rows stand at the hills' foot, out past its edge)
          if (!(Math.hypot(x, z) > 330 ? lakeField(x, z) >= 1.15 : okGround(x, z, 2.5)) || nearHouse(x, z, 2.5 * s) || olives.some((o) => Math.hypot(o.x - x, o.z - z) < 1.2 * Math.max(s, o.s))) continue;
          if (cypresses.some((c) => Math.hypot(c.x - x, c.z - z) < c.r + 2 * s)) continue;
          // (set low, the crown on the ground: the painting shows no trunks there, only round masses)
          olives.push({ x, z, y: heightAt(x, z) - 0.2 - 1.5 * s, s, rot: R4() * Math.PI * 2, v: Math.floor(R4() * 3), round: true, warm: false, bw: 0.0068 * t });
        }
      }
    }
    place(26, 0.35, 1.15, 0.75, 1.0, 0.7, 1.1, 2.2, false, 14, true);     // among the houses (a few: the painting's village is mostly roofs and walls)
    place(30, 0.45, 1.02, 0.8, 0.97, 1.0, 1.6, 1.2, false, 14, true);   // and some in between them, never hiding one
    // bushes at the lower left, yellow-green as painted, broad (each some 0.07-0.1 of the canvas's width) and
    // filling the corner up to the cypress
    place(16, -0.2, 0.15, 0.9, 1.02, 1.2, 1.6, 1.4, true);
    place(8, -0.02, 0.16, 0.97, 1.04, 1.1, 1.5, 1.2, true, 7);   // and a row of them right along the canvas's foot
    // Beyond the painting's frame the land goes on as Vincent painted it: rows of the same round,
    // blue-green trees along the fields, all round the valley.
    for (let k = 0, rows = 0; k < 1500 && rows < 80; k++) {
      const a = R3() * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
      if (dx * VIEW_F[0] + dz * VIEW_F[1] > 0.72) continue;       // the painting's own view is laid out above
      const t = 40 + R3() * 230, ra = a + Math.PI / 2 + (R3() - 0.5) * 1.2, rx = Math.cos(ra), rz = Math.sin(ra);
      const n = 4 + Math.floor(R3() * 10), sz = 0.9 + R3() * 0.5;
      let made = 0;
      for (let i = 0; i < n; i++) {
        const s = sz * (0.85 + R3() * 0.3) * Math.min(2.0, Math.max(0.8, t * 0.009));
        const x = START.x + dx * t + rx * (i - n / 2) * 2.9 * s + (R3() - 0.5) * s, z = START.z + dz * t + rz * (i - n / 2) * 2.9 * s + (R3() - 0.5) * s;
        const gy = heightAt(x, z);
        if (Math.hypot(x - START.x, z - START.z) < 30 || !okGround(x, z, 3) || gy < WATER_Y + 0.6 || gy > 12) continue;   // in the valley, not up on the hills
        if (nearHouse(x, z, 2.5 * s) || olives.some((o) => Math.hypot(o.x - x, o.z - z) < 1.6 * Math.max(s, o.s))) continue;
        if (cypresses.some((c) => Math.hypot(c.x - x, c.z - z) < c.r + 2 * s)) continue;
        olives.push({ x, z, y: gy - 0.2, s, rot: R3() * Math.PI * 2, v: Math.floor(R3() * 3), round: true }); made++;
      }
      if (made) rows++;
    }
  }
  for (const o of olives) { obstacles.push({ x: o.x, z: o.z, r: 0.5 * o.s }); splatAO(o.x, o.z, 4.5 * o.s, 0.45); }

  // write AO into road texture alpha
  for (let i = 0; i < N * N; i++) road[i * 4 + 3] = Math.floor(Math.min(1, ao[i]) * 255);

  // ---- lamps along the lake shore and the village road ----
  const lamps = [];
  for (let k = 0; k < 7; k++) {
    const th = 2.35 + k * 0.24;
    let s = 1.08, p;
    for (let n = 0; n < 12; n++) { p = lakePoint(th, s); if (heightAt(p[0], p[1]) > WATER_Y + 0.5) break; s += 0.03; }
    lamps.push({ x: p[0], z: p[1], y: heightAt(p[0], p[1]) });
  }
  for (const k of [18, 34, 50]) {
    const pl = roadPolylines[0]; const [x, z] = pl[pl.length - k] || pl[pl.length - 1];
    lamps.push({ x: x + 3, z, y: heightAt(x + 3, z) });
  }
  // the painting has no lamps: none stands where the canvas would show it
  for (let i = lamps.length - 1; i >= 0; i--) {
    const l = lamps[i], [u, v, dep] = canvasOf(l.x, l.y + 2, l.z, eyeY);
    if (dep > 0 && u > -0.25 && u < 1.25 && v < 1.15) lamps.splice(i, 1);
  }
  for (const l of lamps) obstacles.push({ x: l.x, z: l.z, r: 0.25 });

  // ---- wildflowers (poppies, irises, daisies) ----
  const flowers = [];
  const palette = [[0.86, 0.16, 0.1], [0.92, 0.25, 0.12], [0.98, 0.95, 0.85], [0.38, 0.35, 0.85], [0.98, 0.82, 0.2], [0.85, 0.45, 0.7]];
  tries = 0;
  while (flowers.length < 3500 * 7 && tries++ < 400000) {
    const x = (R() - 0.5) * 420, z = (R() - 0.5) * 420 - 40;
    const f = fieldAt(x, z), rd = roadDistance(x, z);
    const near = Math.hypot(x - START.x, z - START.z);
    // a few patches in the meadows, and along the edges of the paths
    const keep = (rd > 1.8 && rd < 4.5 && R() < 0.6) || (f === FIELD.MEADOW && snoise2(x / 35, z / 35) > 0.5 && R() < 0.6);
    if (!keep || lakeField(x, z) < 1.1 || rd < 1.6 || Math.hypot(x, z) > 330) continue;
    const pick = near < 60 && R() < 0.3 ? 3 : Math.floor(R() * palette.length);
    const c = palette[pick];
    flowers.push(x, heightAt(x, z) + 0.25 + R() * 0.35, z, c[0], c[1], c[2], 0.14 + R() * 0.12);
  }

  return { patch, road, houses, villages, cypresses, olives, lamps, flowers: new Float32Array(flowers), obstacles };
}
