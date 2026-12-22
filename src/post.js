import * as THREE from 'three';

const VS = /* glsl */ `varying vec2 vUv; void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const COMMON = /* glsl */ `
float lum(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise2(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y); }
`;

// Per material id. LEN: how far the brush drags colour (fraction of screen height).
// WID: brush width relative to the spacing of stroke centres. JIT: how differently each stroke is mixed.
//            sky   land  (2)   cyp   olive trunk wall  roof  water glow  crow  flower
const LEN = [0.085, 0.06, 0.034, 0.05, 0.042, 0.03, 0.036, 0.034, 0.07, 0.012, 0.004, 0.008, 0.03, 0.03, 0.012, 0.003];
const WID = [1.45, 1.35, 1.0, 1.2, 1.15, 1.05, 1.05, 1.05, 1.3, 1.0, 1.0, 1.0, 1.1, 1.1, 1.1, 1.1]; // overlapping, so the canvas is always covered
const JIT = [0.85, 1.0, 1.0, 1.0, 1.0, 0.8, 0.5, 0.7, 0.9, 0.25, 0.15, 0.35, 0.8, 0.8, 0.8, 0.8];

export class Post {
  constructor(renderer, S) {
    this.r = renderer; this.S = S;
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(tri);
    this.quad.frustumCulled = false;
    this.fsScene = new THREE.Scene(); this.fsScene.add(this.quad);
    this.fsCam = new THREE.Camera();

    const lin = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, type: THREE.HalfFloatType };
    this.rtScene = new THREE.WebGLRenderTarget(4, 4, { ...lin, count: 3, depthBuffer: true, depthTexture: new THREE.DepthTexture(4, 4) });
    this.rtLic = new THREE.WebGLRenderTarget(4, 4, { ...lin, count: 2, depthBuffer: false });
    this.rtPaint = new THREE.WebGLRenderTarget(4, 4, { ...lin, depthBuffer: false });
    this.rtB1 = new THREE.WebGLRenderTarget(4, 4, { ...lin, depthBuffer: false });
    this.rtB2 = new THREE.WebGLRenderTarget(4, 4, { ...lin, depthBuffer: false });
    this.rtGlow = new THREE.WebGLRenderTarget(4, 4, { ...lin, depthBuffer: false });
    // the finished frame, and the running average of past frames it is blended into (see the resolve pass)
    this.rtFinal = new THREE.WebGLRenderTarget(4, 4, { ...lin, depthBuffer: false });
    this.rtHist = [0, 1].map(() => new THREE.WebGLRenderTarget(4, 4, { ...lin, depthBuffer: false }));
    this.taa = true; this.frame = 0; this.reset = true; this.stillFrames = 0;
    this.prevVP = new THREE.Matrix4(); this.prevPos = new THREE.Vector3();
    this.overlay = new THREE.Scene(); // things that glow on top of the finished painting (fireflies)

    // Pass 1: drag colour along the brush field (line-integral convolution), and smooth the two
    // world-anchored stroke seeds: A along the flow (its level sets become lanes), B across it
    // (its level sets cut the lanes into separate strokes).
    this.licMat = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: this.rtScene.textures[0] }, tFlow: { value: this.rtScene.textures[1] },
        uRes: { value: new THREE.Vector2() }, uLen: { value: LEN },
        uDream: S.uDream, uPaintOn: { value: 1 },
      },
      vertexShader: VS,
      fragmentShader: COMMON + /* glsl */ `
        layout(location = 1) out highp vec4 gSeed;
        uniform sampler2D tColor; uniform sampler2D tFlow; uniform vec2 uRes;
        uniform float uLen[16]; uniform float uDream; uniform float uPaintOn;
        varying vec2 vUv;
        vec2 dirAt(vec2 uv){ vec2 d = texture(tFlow, uv).xy; float l = length(d); return l > 1e-4 ? d / l : vec2(1.0, 0.0); }
        void main(){
          vec4 c0 = texture(tColor, vUv); vec4 f0 = texture(tFlow, vUv);
          float id0 = floor(c0.a);
          if (uPaintOn < 0.5){ gl_FragColor = vec4(c0.rgb, id0); gSeed = vec4(0.5); return; }
          int ii = int(clamp(id0, 0.0, 15.0));
          float L = uLen[ii] * uRes.y * (1.0 + (uDream <= 1.0 ? uDream : 1.0 + (uDream - 1.0) * 0.25) * 0.45);   // (beyond the full dream, stretching slowly: see dreamMove)
          const int N = 6;
          vec2 stepUv = vec2(L / float(N)) / uRes;
          vec3 acc = c0.rgb; float accA = f0.z; float wsum = 1.0;
          // the brush direction is averaged along the path too (as doubled angles, since a stroke has no
          // front or back); the sky's strokes take their direction from this smoothed field
          vec2 dd0 = dirAt(vUv); vec2 accD = vec2(dd0.x * dd0.x - dd0.y * dd0.y, 2.0 * dd0.x * dd0.y);
          for (int s = 0; s < 2; s++){
            vec2 p = vUv; vec2 d = dd0 * (s == 0 ? 1.0 : -1.0);
            vec2 nd = dd0;
            for (int i = 1; i <= N; i++){
              if (dot(nd, d) < 0.0) nd = -nd;
              d = normalize(mix(d, nd, 0.75));
              p += d * stepUv;
              vec4 c = texture(tColor, p);
              float w = 1.0 - smoothstep(0.5, 1.0, float(i) / float(N));
              w *= abs(floor(c.a) - id0) < 0.5 ? 1.0 : 0.05;
              vec4 fp = texture(tFlow, p);                       // (read once: its seed for this step, its direction for the next)
              acc += c.rgb * w; accA += fp.z * w; wsum += w;
              accD += vec2(nd.x * nd.x - nd.y * nd.y, 2.0 * nd.x * nd.y) * w;
              float fl = length(fp.xy); nd = fl > 1e-4 ? fp.xy / fl : vec2(1.0, 0.0);
            }
          }
          float ang = 0.5 * atan(accD.y, accD.x);
          vec2 d0 = length(accD) > 1e-4 ? vec2(cos(ang), sin(ang)) : dd0;
          gl_FragColor = vec4(acc / wsum, id0);
          gSeed = vec4((accA / wsum - 0.5) * 2.4, 0.0, d0);
        }`,
      depthTest: false, depthWrite: false,
    });

    // Pass 2: lay the strokes. Every stroke has a centre scattered in world space (written by the
    // scene pass). For each pixel we gather the strokes whose centres lie nearby along the brush
    // direction, draw each as a capsule aligned with the flow at its own centre, filled with the
    // colour found at that centre, and keep the two uppermost: one stroke laid over another.
    this.paintMat = new THREE.ShaderMaterial({
      uniforms: {
        tLic: { value: this.rtLic.textures[0] }, tSeed: { value: this.rtLic.textures[1] },
        tFlow: { value: this.rtScene.textures[1] }, tStroke: { value: this.rtScene.textures[2] },
        uRes: { value: new THREE.Vector2() }, uWid: { value: WID }, uJit: { value: JIT },
        uDream: S.uDream, uPaintOn: { value: 1 }, uBrush: { value: 1 }, uTime: S.uTime, uNight: S.uNight, uSwirlT: S.uSwirlT,
      },
      vertexShader: VS,
      fragmentShader: COMMON + /* glsl */ `
        uniform sampler2D tLic; uniform sampler2D tSeed; uniform sampler2D tFlow; uniform sampler2D tStroke; uniform vec2 uRes;
        uniform float uWid[16]; uniform float uJit[16]; uniform float uDream; uniform float uPaintOn; uniform float uBrush; uniform float uTime; uniform float uNight; uniform float uSwirlT;
        // the same repaint schedule as the sky (glsl.js): it must match exactly
        float repaintPeriod(float h){ return fract(h * 5.71) < 0.45 ? 1e6 : 60.0 + 60.0 * fract(h * 17.31); } // about half never repaint
        float repaintEpoch(float h, float t){ float P = repaintPeriod(h); return floor((t + h * P) / P); }
        float repaintStart(float h, float e){ float P = repaintPeriod(h); return P > 1e5 ? 0.0 : e * P - h * P; }
        varying vec2 vUv;
        // Stroke directions. On the land and trees they come straight from the surface each stroke is
        // painted on, so they move only with that surface, never with whatever else is on screen nearby.
        // The sky takes the field smoothed along its flow: there it only ever smooths sky, so it holds still.
        int dirMode = 0;
        vec2 dirAt(vec2 uv){
          vec2 d = dirMode == 0 ? texture(tSeed, uv).zw : texture(tFlow, uv).xy;
          float l = length(d); return l > 1e-4 ? d / l : vec2(1.0, 0.0);
        }

        // Each stroke is mixed on the palette separately: a pale tint with lead white, the mid tone
        // or a deeper shade, nudged warm or cool and toward teal or violet; streaks of unmixed paint
        // run along it.
        float paleK = 1.0;   // how much lead white the pale strokes take (less in the night sky)
        float warmK = 1.0;   // strokes vary warm and cool; the night sky's vary instead between teal and ultramarine
        vec3 mixPaint(vec3 base, float r1, float r2, float streak, float bristle, float j){
          float tone = r1 < 0.2 ? 0.8 : (r1 > 0.62 ? 1.18 : 1.0 + (r1 - 0.4) * 0.3);
          vec3 c = base * mix(1.0, tone, j);
          float L = lum(base);
          vec3 white = mix(vec3(0.86, 0.95, 1.0), vec3(1.0, 0.96, 0.82), smoothstep(0.0, 0.5, base.r - base.b + 0.25));
          white = mix(white, vec3(0.94, 0.98, 0.84), 1.0 - warmK);   // the night sky's pale strokes are sage and cream, not sky blue
          float pale = r1 > 0.58 ? (0.22 + 0.3 * fract(r2 * 5.3)) : 0.0;
          c = mix(c, white * clamp(L * 1.9 + 0.2, 0.32, 1.0), pale * j * paleK);
          c += (r2 - 0.5) * j * mix(vec3(-0.03, 0.14, -0.05), vec3(0.16, 0.05, -0.16), warmK) * (0.3 + mix(0.3, 1.2, warmK) * L);
          c += (fract(r1 * 7.31 + r2 * 3.7) - 0.5) * j * vec3(-0.1, 0.12, 0.03) * (0.3 + L);
          c *= streak > 0.78 ? 1.2 : (streak < 0.22 ? 0.82 : 1.0);
          c += (streak > 0.9 ? 0.07 : 0.0) * vec3(1.0, 0.97, 0.88) * (0.3 + L);
          return c * (0.9 + 0.16 * bristle);
        }

        void main(){
          vec4 c0 = texture(tLic, vUv);
          if (uPaintOn < 0.5){ gl_FragColor = vec4(c0.rgb, 0.5); return; }
          float id0 = c0.a;
          int ii = int(clamp(id0 + 0.5, 0.0, 15.0));
          vec4 s0 = texture(tSeed, vUv);
          // flowers are single blobs of paint; glows and crows are thin, flat touches
          if (ii == 11){ gl_FragColor = vec4(c0.rgb, 0.3 + 0.7 * sqrt(clamp(s0.x / 0.96, 0.0, 1.0))); return; }
          if (ii == 9 || ii == 10){ gl_FragColor = vec4(c0.rgb, 0.3); return; }
          if (ii == 15){ gl_FragColor = vec4(c0.rgb, 0.5 + 0.1 * s0.x); return; }   // a star's disc, one flat dab with its orange heart
          if (ii == 14){ gl_FragColor = vec4(c0.rgb, clamp(s0.x, 0.2, 0.9)); return; }   // the cypress's umber lines, each one stroke, its relief its own

          dirMode = ii == 0 ? 0 : 1;
          paleK = ii == 0 ? 1.0 - 0.55 * uNight : (ii == 3 ? 0.15 : 1.0);   // the cypress takes almost no white
          warmK = ii == 0 ? 1.0 - uNight : 1.0;
          vec2 P = gl_FragCoord.xy;
          vec4 S0 = texelFetch(tStroke, ivec2(P), 0);
          float j = uJit[ii];
          // beneath the strokes lies an earlier layer of the same paint, so the canvas is always covered
          vec3 under = c0.rgb;
          if (S0.w <= 0.0){ gl_FragColor = vec4(c0.rgb, 0.3); return; }

          float wmul = uWid[ii] * 1.15 * uBrush;
          float Wn = S0.w * wmul;
          vec2 d = dirAt(vUv), n = vec2(-d.y, d.x);
          // look far enough along the flow to find the ends of the longest strokes, including the larger
          // ones where stroke size steps up with distance, so no stroke ever loses its ends
          float reach = Wn * (ii == 0 ? 6.4 : (ii == 3 || ii == 7 ? 7.0 : 5.2));

          float p1 = -1e9, p2 = -1e9;                           // order of the top two strokes (higher lies on top)
          float seenA = -1.0, seenB = -1.0, seenC = -1.0;       // centres already tested (neighbouring samples often agree)
          vec4 A1 = vec4(0.0), A2 = vec4(0.0);                  // their colour (rgb) and height (a)
          float k1 = 0.0, k2 = 0.0;                             // their coverage
          for (int i = -4; i <= 4; i++){
            for (int jj = -1; jj <= 1; jj++){
              vec2 q = P + d * (float(i) / 4.0 * reach) + n * (float(jj) * Wn * 0.6);
              ivec2 qi = ivec2(clamp(q, vec2(0.0), uRes - 1.0));
              vec4 st = texelFetch(tStroke, qi, 0);
              if (st.w <= 0.0) continue;
              float prio = st.z;
              if (prio == seenA || prio == seenB || prio == seenC) continue;
              seenC = seenB; seenB = seenA; seenA = prio;
              vec2 C = vec2(qi) + 0.5 + st.xy;                   // the stroke's centre, in pixels
              if (length(P - C) > st.w * wmul * (ii == 3 ? 6.5 : (ii == 7 ? 4.5 : 3.0))) continue;   // too far away to reach this pixel (the cypress's run long)
              vec4 lc = texture(tLic, C / uRes);
              if (abs(lc.a - id0) > 0.5) continue;              // strokes stay on their own object
              // (its colour the average round its centre, of its own object only: a wall stroke next to a lit window
              // took a yellow cast from it)
              vec3 lsum = lc.rgb; float lw = 1.0;
              for (int t = 0; t < 4; t++){
                vec2 o = t == 0 ? vec2(1.5, 0.5) : (t == 1 ? vec2(-0.5, 1.5) : (t == 2 ? vec2(-1.5, -0.5) : vec2(0.5, -1.5)));
                vec4 lt = texture(tLic, (C + o) / uRes);
                if (abs(lt.a - lc.a) < 0.5){ lsum += lt.rgb; lw += 1.0; }
              }
              lc.rgb = lsum / lw;
              // sky strokes are repainted in turn: each repaint is a new stroke (new shape, the newer colour),
              // dragged in from its start, and the most recently painted lie on top
              float ord = prio, age = 1e3, sh = prio;
              if (ii == 0){
                float e = repaintEpoch(prio, uSwirlT), t0 = repaintStart(prio, e);
                age = uSwirlT - t0; ord = t0 + prio * 0.01; sh = fract(prio + e * 0.6180339);
                if (uDream <= 0.0) age = 1e3;   // awake the sky's clock stands still: no stroke is left half-laid
                if (repaintPeriod(prio) > 1e5) age = 1e3;   // (and the half that are never repainted were laid long ago: when the dream
                                                             // starts they must not all be dragged in afresh at once)
              }
              float r1 = sh, r2 = fract(sh * 7.13 + 0.31), r3 = fract(sh * 13.7 + 0.71), r4 = fract(sh * 29.3 + 0.17);
              float W = st.w * wmul * (0.82 + 0.3 * r3);
              // long, narrow strokes as in the painting (five to eight widths); a stroke only changes when it is repainted
              float Ls = W * (4.8 + 2.8 * r2);
              // Vincent's dark accents: short, narrow, near-black ultramarine dashes tucked between the
              // light strokes, thick in the sky, a few on the land
              float r5 = fract(sh * 53.7 + 0.29);
              bool darkDash = ii == 0 && r5 < 0.14 && lum(lc.rgb) < 0.42;   // in the sky only, and never across the moon or a star
              if (darkDash){ W *= 0.33; Ls *= 0.55; }
              if (ii == 3){ W *= 1.15; Ls *= 1.4; }             // the cypress: long strokes sweeping up its flames
              if (ii == 0) Ls *= 1.3;                           // the sky's run long, with the wind
              if (ii == 7) Ls *= 1.45;                          // the roofs in long stripes down their slopes, as painted
              // one fixed orientation per stroke: the smoothed field gives its line, the signed flow at its own
              // centre which way it runs, so every pixel of the stroke agrees and nothing flips
              vec2 dc = dirAt(C / uRes);
              if (dot(dc, texture(tFlow, C / uRes).xy) < 0.0) dc = -dc;
              vec2 dp = dot(d, dc) < 0.0 ? -d : d;
              float th = (r4 - 0.5) * 0.36;                      // no two strokes quite parallel
              dc = vec2(dc.x * cos(th) - dc.y * sin(th), dc.x * sin(th) + dc.y * cos(th));
              // The cypress's umber is drawn along its flames' edges, as lines: the strokes that lie on an edge
              // (the tree's own colour under them turns umber) are laid thinner and longer than the rest, so the
              // umber runs on in lines rather than gathering in patches.
              bool umberS = false;
              if (ii == 3){
                // (the tree is painted umber under every stroke that lies on a flame's edge)
                umberS = lc.r - lc.g > 0.04 || fract(sh * 8.91 + 0.47) < 0.01;
                if (umberS){ W *= 0.36; Ls *= 2.2; }   // (thin and long, so they join into lines; half its length still within the reach of the search)
              }
              vec2 v = P - C;
              float y = dot(v, dc), x = dot(v, vec2(-dc.y, dc.x));
              x -= y * (dc.x * dp.y - dc.y * dp.x) * 0.5;        // bend a little with the field
              // and each stroke has its own curve: some straight, some bowed like a comma
              float curv = (r4 - 0.5) * (ii == 1 ? 0.4 : 1.1) / Ls;   // (the land's and hills' nearly straight dashes, as painted)
              x -= y * y * curv;
              // the cypress's sway in an S, like the flames they draw
              if (ii == 3) x -= y * y * y * (r1 - 0.5) * 1.2 / (Ls * Ls);
              // the stroke: set down bluntly, dragged, narrowing and running dry where the brush lifted
              float g = clamp(y / Ls + 0.5, 0.0, 1.0);
              float pulled = r2 > 0.5 ? 1.0 : -1.0;              // which way the brush travelled
              float lift = pulled > 0.0 ? g : 1.0 - g;
              float rad = 0.5 * W * mix(1.0, 0.35 + 0.4 * r3, smoothstep(0.45, 1.0, lift)); // taper varies by stroke
              float halfL = max(0.0, 0.5 * Ls - rad);
              vec2 e = vec2(abs(x), max(abs(y) - halfL, 0.0)) / rad;
              bool atStart = y * pulled < 0.0;
              float en = atStart ? pow(pow(e.x, 4.0) + pow(e.y, 4.0), 0.25) : length(e);  // squarish start, round end
              float sd = (en - 1.0) * rad;
              float cov = 1.0 - smoothstep(-0.8, 0.8, sd);
              cov *= 1.0 - smoothstep(-0.06, 0.0, lift - clamp(age / 1.0, 0.0, 1.0));  // the brush still travelling, unhurried
              if (cov <= 0.002) continue;
              // relief, as a loaded brush moulds the paint: dragged across the canvas, the bristles plough the
              // middle of the stroke flat and furrowed and squeeze the paint out to its sides, so each stroke is
              // two low ridges along its edges with a trough between them (not a rounded tube, highest in the
              // middle); thickest where the loaded brush landed, thinning as it ran, with a small lip where it
              // lifted off. (The ridges fade on narrow strokes, where they would be finer than a pixel or two.)
              float inner = clamp(-sd / rad, 0.0, 1.0);
              float rimA = smoothstep(2.5, 5.0, rad);
              float rim = smoothstep(0.0, 0.2, inner) * (1.0 - smoothstep(0.2, 0.62, inner)) * rimA;
              float bed = smoothstep(0.0, 0.1, inner);
              float pile = (1.0 + 0.35 * smoothstep(0.3, 0.0, lift)) * (1.0 - 0.2 * smoothstep(0.4, 0.85, lift))
                         + 0.12 * smoothstep(0.8, 0.93, lift) * (1.0 - smoothstep(0.93, 1.0, lift));
              float nb = 5.0 + 4.0 * r3;
              float bx = x / W * nb + r1 * 7.0;
              // Bristle detail is kept within what the pixels can show. Each hair's step to the next is
              // eased over about a pixel, and furrows finer than about two pixels fade out. Unchecked,
              // they alias and the texture crawls inside the strokes whenever the paint moves.
              float bpx = W / nb;                                 // pixels per bristle
              float fine = smoothstep(1.8, 2.8, bpx);
              float fb = floor(bx), ease = smoothstep(1.0 - min(0.5, 1.0 / bpx), 1.0, bx - fb);
              float hair = mix(hash12(vec2(fb, sh * 91.0)), hash12(vec2(fb + 1.0, sh * 91.0)), ease);
              hair = mix(0.5, hair, fine);
              float bristle = (0.5 + 0.5 * sin(bx * 6.2832)) * (0.55 + 0.45 * hair);
              bristle = mix(0.55, bristle, smoothstep(0.25, 0.7, vnoise2(vec2((fb + ease) * 3.7 + sh * 50.0, y / W * 1.6))));
              bristle = mix(0.55, bristle, fine);
              bristle = mix(bristle, 0.6, smoothstep(0.82, 1.0, lift));
              float b2 = bx * 0.5, fs = floor(b2), ease2 = smoothstep(1.0 - min(0.5, 0.5 / bpx), 1.0, b2 - fs);
              float streak = mix(hash12(vec2(fs + 3.0, sh * 37.0)), hash12(vec2(fs + 4.0, sh * 37.0)), ease2);
              streak = mix(0.5, streak, smoothstep(0.9, 1.4, bpx));   // streaks are two hairs wide
              // dry brush: toward the lifted end some hairs have run out of paint
              float dry = smoothstep(0.78, 1.0, lift) * (1.0 - smoothstep(0.1, 0.35, hair + 0.3 * (1.0 - lift))) * 0.85;
              cov *= 1.0 - dry;
              if (cov <= 0.002) continue;
              float load = 0.6 + 0.4 * r3;
              float furrow = mix(0.12, 0.34, smoothstep(0.25, 0.7, inner));   // (the bristles' furrows deepest in the middle)
              float h = (0.42 + 0.14 * bed + 0.24 * rim) * pile * load * (1.0 - furrow + furrow * bristle); // a clear step at every edge
              if (ii == 1) h = 0.3 + (h - 0.3) * 0.8;          // the land's paint lies a little flatter
              // the stroke carries the colour found at its centre, with a little of what lies beneath
              vec3 base = mix(lc.rgb, c0.rgb, ii == 0 ? 0.0 : 0.08);  // a stroke is its own colour, with only a trace of what lies beneath
              // On the land, the trees and the cypress, as in the sky, Vincent's strokes lie side by side in
              // clearly different colours: a deep one, the middle tone, a lighter one and now and then a pale
              // one, each leaning toward a neighbouring hue (ultramarine or green, teal or yellow-green).
              if (ii >= 1 && ii <= 8 && ii != 5){
                float rv = fract(sh * 3.77 + 0.13), rh = fract(sh * 11.3 + 0.57);
                bool house = ii == 6 || ii == 7;
                float val = rv < 0.24 ? 0.6 : (rv < 0.6 ? 1.0 : (rv < 0.88 ? 1.32 : 1.7));
                if (house) val = mix(1.0, val, ii == 7 ? 0.7 - 0.45 * uNight : 0.35);   // (the roofs in a few clearly different strokes; by night their stripes are painted already)
                if (ii == 3) val = mix(1.0, val, 0.28);   // the cypress: dark greens close in value, its umber lines doing the drawing
                // the land and the trees closer in value too: with strokes a fifth lighter or darker than the
                // next, one that shifts as you move flashes, and the ground reads as gravel
                if (ii == 1 || ii == 2 || ii == 4) val = mix(1.0, val, 0.35);
                vec3 coolT = ii == 3 ? vec3(0.86, 1.0, 1.04) : vec3(0.72, 0.9, 1.35);   // (the cypress's cool strokes a dark blue-green, never slate)
                vec3 warmT = ii == 3 ? vec3(1.0, 1.15, 0.85) : (ii == 1 ? vec3(0.95, 1.15, 0.85) : vec3(0.85, 1.25, 0.85));
                vec3 tilt = mix(vec3(1.0), rh < 0.5 ? coolT : warmT, (house ? 0.25 : (ii == 3 ? 0.45 : 0.55)) * abs(rh - 0.5) * 2.0);
                base *= val * tilt;
              }
              // By night the cypress is painted stroke by stroke from the paints measured on MoMA's photograph
              // (k-means over the tree): a deep green #1d362f, a green #253f36, a dull grey #32352f, a grey
              // blue-green #344640, a near-black green #1c2824 and a light grey-green #4d564b, and umber, which
              // gathers along the flames' edges (where the tree's own colour turns brown): long strokes, each its
              // own paint, all one width. (No teal, no light olive: the painting's cypress has neither.)
              if (ii == 3){
                float rc = fract(sh * 5.37 + 0.21), ru = fract(sh * 17.9 + 0.33);
                vec3 pc = rc < 0.3 ? vec3(0.11, 0.185, 0.155) : (rc < 0.55 ? vec3(0.13, 0.21, 0.175) : (rc < 0.72 ? vec3(0.165, 0.17, 0.15)
                        : (rc < 0.86 ? vec3(0.165, 0.22, 0.205) : (rc < 0.93 ? vec3(0.11, 0.15, 0.13) : vec3(0.22, 0.26, 0.225)))));
                // (the lines a greyed umber, measured #39332b and #4e3c31: brown, not red)
                if (umberS) pc = ru < 0.4 ? vec3(0.31, 0.22, 0.15) : (ru < 0.75 ? vec3(0.36, 0.25, 0.16) : vec3(0.25, 0.2, 0.15));
                float lf = clamp(lum(lc.rgb) / 0.19, 0.8, 1.12);
                base = mix(base, pc * lf * (umberS ? 1.0 : 1.3), uNight);   // (its greens measured again: #27342d, a little lighter)
              }
              // (the cypress's greens by night close in value, as painted: its strokes vary half as much)
              vec4 A = vec4(mixPaint(base, r1, r2, streak, bristle, ii == 3 ? j * (1.0 - 0.5 * uNight) : j), h);
              if (darkDash) A.rgb = mix(vec3(0.12, 0.2, 0.46), vec3(0.1, 0.19, 0.33), uNight) * (0.85 + 0.3 * bristle);
              // the night sky's deep strokes are Prussian and cobalt blues, not grey (as measured: its darks a
              // fifth richer in green and blue than ours were)
              if (ii == 0) A.rgb = mix(A.rgb, A.rgb * vec3(0.92, 1.04, 1.32), uNight * (1.0 - smoothstep(0.2, 0.42, lum(A.rgb))));
              if (ord > p1){ p2 = p1; A2 = A1; k2 = k1; p1 = ord; A1 = A; k1 = cov; }
              else if (ord > p2){ p2 = ord; A2 = A; k2 = cov; }
            }
          }
          vec3 col = under; float h = 0.22;
          if (p2 > -1e8){ col = mix(col, A2.rgb, k2); h = mix(h, A2.a * 0.7, k2); }
          if (p1 > -1e8){ col = mix(col, A1.rgb, k1); h = mix(h, A1.a, k1); }
          gl_FragColor = vec4(max(col, 0.0), h);
        }`,
      depthTest: false, depthWrite: false,
    });

    this.brightMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: this.rtPaint.texture }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: VS,
      fragmentShader: /* glsl */ `
        uniform sampler2D tSrc; uniform vec2 uTexel; varying vec2 vUv;
        void main(){
          vec3 c = texture(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb
                 + texture(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
          c *= 0.25;
          float l = max(c.r, max(c.g, c.b));
          gl_FragColor = vec4(c * smoothstep(0.82, 1.25, l), 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.blurMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uDir: { value: new THREE.Vector2() } },
      vertexShader: VS,
      fragmentShader: /* glsl */ `
        uniform sampler2D tSrc; uniform vec2 uDir; varying vec2 vUv;
        void main(){
          vec3 c = texture(tSrc, vUv).rgb * 0.2;
          c += (texture(tSrc, vUv + uDir * 1.4).rgb + texture(tSrc, vUv - uDir * 1.4).rgb) * 0.17;
          c += (texture(tSrc, vUv + uDir * 3.3).rgb + texture(tSrc, vUv - uDir * 3.3).rgb) * 0.12;
          c += (texture(tSrc, vUv + uDir * 5.3).rgb + texture(tSrc, vUv - uDir * 5.3).rgb) * 0.07;
          c += (texture(tSrc, vUv + uDir * 7.5).rgb + texture(tSrc, vUv - uDir * 7.5).rgb) * 0.04;
          gl_FragColor = vec4(c, 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });

    this.finalMat = new THREE.ShaderMaterial({
      uniforms: {
        tPaint: { value: this.rtPaint.texture }, tColor: { value: this.rtScene.textures[0] }, tDepth: { value: this.rtScene.depthTexture },
        tBloom: { value: this.rtB1.texture }, tGlow: { value: this.rtGlow.texture },
        uRes: { value: new THREE.Vector2() }, uScreen: { value: new THREE.Vector2() },
        uNear: { value: 0.1 }, uFar: { value: 3000 }, uTime: S.uTime, uDream: S.uDream,
        uReveal: { value: 0 }, uPaintOn: { value: 1 }, uBloom: { value: 0.8 }, uRelief: { value: 2.0 },
        uSat: { value: 1.1 }, uContrast: { value: 1.05 }, uVignette: { value: 0.3 },
        uOutline: { value: new THREE.Color() }, uCanvas: { value: new THREE.Color() }, uLightView: { value: new THREE.Vector3(-0.6, 0.7, 0.3) },
        uCamRot: { value: new THREE.Matrix3() }, uTanFov: { value: new THREE.Vector3(1, 1, 0) },
      },
      vertexShader: VS,
      fragmentShader: COMMON + /* glsl */ `
        uniform sampler2D tPaint; uniform sampler2D tColor; uniform sampler2D tDepth; uniform sampler2D tBloom; uniform sampler2D tGlow;
        uniform vec2 uRes; uniform vec2 uScreen;
        uniform float uNear, uFar, uTime, uDream, uReveal, uPaintOn, uBloom, uRelief, uSat, uContrast, uVignette;
        uniform vec3 uOutline; uniform vec3 uCanvas; uniform vec3 uLightView;
        uniform mat3 uCamRot; uniform vec3 uTanFov;   // tangents of the half view, and the lens shift
        varying vec2 vUv;
        float linD(vec2 uv){ float d = texture(tDepth, uv).r; float z = d * 2.0 - 1.0; return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
        void main(){
          // In a dream the canvas breathes: the picture ripples in slow waves, most toward the sides of
          // the screen. Awake it holds still, as the painting does.
          vec2 cq = vUv - 0.5; cq.x *= uScreen.x / uScreen.y;
          float toSide = smoothstep(0.2, 0.85, length(cq));
          // The waves are laid on the world, not on the screen: their phase follows the direction each
          // pixel looks in, so when you turn they turn with the sky. Tied to the screen, the sky would
          // slide through them and its strokes would wobble whenever you move. (Whole multiples of the
          // azimuth keep the phase seamless all the way round.)
          vec3 vdir = normalize(uCamRot * vec3((vUv * 2.0 - 1.0 + vec2(0.0, uTanFov.z)) * uTanFov.xy, -1.0));
          float az = atan(vdir.x, vdir.z), el = asin(clamp(vdir.y, -1.0, 1.0));
          // the slow, broad waves of the first version: the picture sways rather than wiggles
          vec2 ripple = vec2(sin(el * 8.5 + 2.0 * az + uTime * 0.7), cos(5.0 * az + el * 1.5 + uTime * 0.6));
          float dMove = uDream <= 1.0 ? uDream : 1.0 + (uDream - 1.0) * 0.25;   // (see dreamMove in glsl.js: beyond the full dream the picture sways only a little further)
          float amp = 0.0046 * dMove * (0.6 + 0.7 * toSide);
          vec2 uv = vUv + ripple * amp;
          // In a dream the background flows around things: near the outline of anything standing nearer, what lies
          // behind is gently pushed away from it and swirled along it, slowly breathing. The object itself
          // stays still; only the world behind it bends, like air shimmering round a flame.
          vec2 pxs = 1.0 / uRes * (uRes.y / 1080.0);
          float dHere = linD(vUv);
          vec2 toward = vec2(0.0);
          float edgeR = 0.0;   // how near an outline this is, on either side of it (for the deep dream's wavering outlines)
          if (uDream > 0.0) for (int k = 0; k < 8; k++){
            float a = float(k) * 0.7854;
            vec2 dir = vec2(cos(a), sin(a));
            for (int j = 0; j < 3; j++){
              float rad = j == 0 ? 10.0 : (j == 1 ? 22.0 : 40.0);
              float dn = linD(vUv + dir * rad * pxs);
              float occ = smoothstep(0.06, 0.3, (dHere - dn) / dHere);   // a nearer thing lies that way
              toward += dir * occ * (j == 0 ? 0.5 : (j == 1 ? 0.33 : 0.2));
              edgeR = max(edgeR, smoothstep(0.06, 0.3, abs(dHere - dn) / min(dHere, dn)) * (j == 0 ? 1.0 : (j == 1 ? 0.6 : 0.25)));
            }
          }
          // Deeper than the full dream, the outlines themselves waver: round anything standing in front of
          // something farther off, on both sides of its edge, the picture ripples in quicker, finer waves,
          // as in the first version of the dream (taken out there because it made strokes near outlines
          // wobble; it comes back only when you dream deeper than the full dream, growing with it)
          float deep = clamp(uDream - 1.0, 0.0, 2.0);
          if (deep > 0.0 && edgeR > 0.0){
            vec2 wob = vec2(sin(el * 26.0 + 3.0 * az + uTime * 0.8), cos(el * 7.0 - 11.0 * az + uTime * 0.7));
            uv += wob * edgeR * deep * 2.0 * pxs;   // (at most 4 px at 1080p: at 12 it was too much)
          }
          float tl = length(toward);
          if (tl > 1e-3){
            vec2 nrmT = toward / tl, along = vec2(-nrmT.y, nrmT.x);
            float breathe = 0.65 + 0.35 * sin(uTime * 0.7 + dHere * 0.03);
            float swirl = sin(uTime * 0.45 + dHere * 0.02 + 2.0 * az);
            float strength = smoothstep(0.0, 1.2, tl) * 19.0 * dMove * breathe;
            uv += (-nrmT * 0.8 + along * swirl * 0.9) * strength * pxs;
          }
          vec2 px = 1.0 / uRes;
          vec4 P = texture(tPaint, uv);
          vec3 col = P.rgb;

          // impasto: each stroke's height is lit like thick oil paint under a raking gallery light
          float hC = P.a;
          // Slopes are measured across a few pixels, never one: a one-pixel slope re-rolls whenever the
          // view moves by part of a pixel, and the ridges' light shimmers as you turn or walk.
          float hL = texture(tPaint, uv - vec2(px.x * 1.5, 0.0)).a, hR = texture(tPaint, uv + vec2(px.x * 1.5, 0.0)).a;
          float hD = texture(tPaint, uv - vec2(0.0, px.y * 1.5)).a, hU = texture(tPaint, uv + vec2(0.0, px.y * 1.5)).a;
          // a wider baseline catches the body of each stroke, the narrower one its furrows
          float hL2 = texture(tPaint, uv - vec2(px.x * 3.0, 0.0)).a, hR2 = texture(tPaint, uv + vec2(px.x * 3.0, 0.0)).a;
          float hD2 = texture(tPaint, uv - vec2(0.0, px.y * 3.0)).a, hU2 = texture(tPaint, uv + vec2(0.0, px.y * 3.0)).a;
          float rel = uRelief * uRes.y / 720.0;
          vec2 grad = vec2(hL - hR, hD - hU) * 0.4 + vec2(hL2 - hR2, hD2 - hU2) * 0.2;
          vec3 nrm = normalize(vec3(grad * rel, 1.0));
          // The paint is lit by the scene's own light (the moon by night, the sun by day), seen from where
          // you stand: turn, and the ridges catch it differently and their shadows swing round.
          vec2 lxy = uLightView.xy; float lxl = length(lxy);
          vec2 ldir = normalize(mix(vec2(-0.66, 0.75), lxl > 1e-3 ? lxy / lxl : vec2(-0.66, 0.75), smoothstep(0.05, 0.3, lxl)));
          vec3 Ld = normalize(vec3(ldir * 0.8, 0.5 + 0.25 * max(uLightView.z, 0.0)));
          float diff = dot(nrm, Ld) - Ld.z;                 // 0 on flat paint, +/- on slopes
          vec3 Hh = normalize(Ld + vec3(0.0, 0.0, 1.0));
          float spec = pow(max(dot(nrm, Hh), 0.0), 14.0);   // broad, so a highlight is never a single pixel
          float cavity = smoothstep(0.02, 0.3, hC);         // valleys between strokes hold shadow
          float shade = (1.0 + max(diff, 0.0) * 0.7 + min(diff, 0.0) * 0.55) * mix(0.9, 1.0, cavity);
          col *= mix(1.0, shade, uPaintOn);
          // each stroke casts a short shadow onto the paint beneath it, on the side away from the light
          float shStep = uRes.y / 1080.0;
          float occ = 0.0;
          for (int k = 1; k <= 3; k++){
            float hs = texture(tPaint, uv + ldir * px * float(k) * 2.0 * shStep).a;
            occ = max(occ, hs - hC - float(k) * 0.06);
          }
          col *= 1.0 - smoothstep(0.04, 0.22, occ) * 0.24 * uPaintOn;
          // old oil paint: a soft, mostly matte sheen on the ridges that face the light
          col += spec * 0.1 * uPaintOn * (0.3 + lum(col)) * cavity * vec3(1.0, 0.98, 0.93);

          // contour lines where a nearer form meets a farther one
          // (the village's lines are drawn by hand: they waver a little, a bend every few dozen pixels, laid on
          // the directions you look in so they hold still as you turn)
          vec2 wob = (vec2(vnoise2(vec2(az, el) * 28.0), vnoise2(vec2(az, el) * 28.0 + 31.7)) - 0.5) * 3.2 * px * uRes.y / 1080.0;
          float idW = floor(texture(tColor, uv + wob).a);
          vec2 uvE = idW > 5.5 && idW < 7.5 ? uv + wob : uv;
          float d0 = linD(uvE); vec4 c0 = texture(tColor, uvE);
          float flag = fract(c0.a) < 0.25 ? 1.0 : 0.0;
          // The village is drawn round in thick dark blue, as in the painting: every house's outline, and
          // the line where its wall meets its roof
          float idE = floor(c0.a);
          bool houseE = idE > 5.5 && idE < 7.5;
          bool cypE = abs(idE - 3.0) < 0.5 || abs(idE - 14.0) < 0.5;   // (and its umber lines)
          // (the village's lines painted with a loaded brush, some five pixels wide and swelling and thinning along
          // their length, as in the painting)
          float lnz = vnoise2(vec2(az, el) * 24.0);
          float wpx = (houseE ? 4.2 + 2.4 * vnoise2(vec2(az, el) * 9.0 + 5.0) : (cypE ? 5.0 + 6.0 * vnoise2(vec2(az, el) * 14.0 + 2.0) : mix(1.2 + 1.4 * P.a, 3.4, abs(idE - 1.0) < 0.5 ? smoothstep(350.0, 480.0, d0) * smoothstep(-0.01, 0.02, el) : 0.0))) * uRes.y / 1080.0;   // (the cypress's flames bold, and the ranges of hills drawn round boldly, each against the one behind)
          // (each way looked three times, at the line's full width and nearer in, so the line's edge is
          // shaded over a pixel or two rather than cut: a hard edge would flicker as the view creeps)
          float edge = 0.0, skyline = 0.0;
          for (int k = 0; k < 12; k++){
            int kd = k - (k / 4) * 4;
            vec2 o = (kd == 0 ? vec2(1.0, 0.0) : kd == 1 ? vec2(-1.0, 0.0) : kd == 2 ? vec2(0.0, 1.0) : vec2(0.0, -1.0)) * px * wpx * (1.0 - 0.3 * float(k / 4));
            float d1 = linD(uvE + o);
            // (the cypress: every flame that stands in front of another drawn round, as Vincent drew them)
            // (the cypress has none: its umber is in its own strokes, laid along the flames' edges)
            float id1 = floor(texture(tColor, uvE + o).a);
            // (the cypress: drawn round where it stands against what lies behind it, in umber, as painted;
            // within, its own traced lines draw the flames)
            float e1 = cypE ? (abs(id1 - 3.0) < 0.5 || abs(id1 - 14.0) < 0.5 ? 0.0 : smoothstep(0.02, 0.08, (d1 - d0) / d0)) : smoothstep(0.05, 0.18, (d1 - d0) / d0);
            if (houseE && abs(id1 - idE) > 0.5 && abs(id1 - 9.0) > 0.5) e1 = 1.0;
            edge += e1 / 3.0;
            // land meeting the sky: a broader line, a few pixels thick like a loaded brush
            if (k < 4){
              float d2 = linD(uv + o * (2.6 + 1.5 * hash12(floor(vec2(az, el) * 50.0))));   // varies along the ridge, and stays with it
              if (d0 < 2500.0 && !cypE) skyline = max(skyline, max(step(2500.0, d1), step(2500.0, d2) * 0.85));
            }
          }
          edge = min(1.0, edge);
          // contours fade with distance, except the skyline: like Vincent's far hills, the ridge of the
          // mountains keeps a dark blue line against the sky (and you can watch it swell in a dream)
          // the village keeps its dark outlines even from afar; the cypress is drawn round in umber
          float fadeE = (idE > 5.5 && idE < 7.5) || abs(idE - 1.0) < 0.5 ? 1.0 : (1.0 - smoothstep(180.0, 650.0, d0) * 0.75);   // (and the hills')
          edge = max(edge * flag * fadeE, skyline * smoothstep(150.0, 350.0, d0) * 0.85);
          // the lines are never one black: blue-black, umber and deep blue by turns along them
          vec3 lineCol = lnz < 0.45 ? vec3(0.05, 0.07, 0.16) : (lnz < 0.7 ? vec3(0.18, 0.1, 0.06) : vec3(0.06, 0.11, 0.3));
          // the village's in deep Prussian and ultramarine blues, and a dark slate, not black (as in the painting)
          vec3 houseLine = lnz < 0.4 ? vec3(0.1, 0.16, 0.32) : (lnz < 0.75 ? vec3(0.09, 0.2, 0.3) : vec3(0.15, 0.16, 0.2));
          vec3 oc = abs(idE - 3.0) < 0.5 ? vec3(0.3, 0.21, 0.14) : (houseE ? houseLine : mix(uOutline, lineCol, 0.75));
          // (the cypress's lines a greyed umber, #4e3c31 as measured on the painting, not red, darker by turns,
          // and broken here and there where the brush was lifted)
          if (cypE) edge *= smoothstep(0.15, 0.3, vnoise2(vec2(az, el) * 11.0 + 9.0));
          vec3 cypLine = lnz < 0.3 ? vec3(0.19, 0.15, 0.11) : vec3(0.34, 0.25, 0.18) * (0.85 + 0.3 * lnz);
          col = mix(col, cypE ? cypLine : oc * (houseE ? 0.9 + 0.25 * lum(col) : 0.55 + 0.7 * lum(col)), edge * (cypE ? 0.92 : (houseE ? 0.92 : 0.8)) * uPaintOn);

          col += texture(tBloom, vUv).rgb * uBloom;
          col += texture(tGlow, vUv).rgb;                      // fireflies, glowing over the paint

          float l = lum(col);
          col = mix(vec3(l), col, uSat * (0.97 + 0.3 * uDream));   // a touch less saturated than before
          // acid drift: in a dream, hues wander in slow waves across the canvas (awake, colours hold true)
          float wave = sin(az + el * 1.6 + uTime * 0.13) + 0.6 * sin(-az + el * 2.9 - uTime * 0.09 + 2.0);
          float hr = (sin(uTime * 0.11) * 0.4 + wave * 0.33) * uDream;
          vec3 yiq = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312) * col;
          float ch = cos(hr), sh = sin(hr);
          yiq.yz = vec2(ch * yiq.y - sh * yiq.z, sh * yiq.y + ch * yiq.z);
          col = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703) * yiq;
          col = (col - 0.5) * uContrast + 0.5;

          vec2 fc = gl_FragCoord.xy;
          float weave = sin(fc.x * 1.9) * sin(fc.y * 1.9) * 0.5 + (vnoise2(fc * vec2(0.5, 0.05)) - 0.5) * 0.6;
          col *= 1.0 + weave * (0.03 + 0.14 * (1.0 - cavity)) * uPaintOn; // the canvas weave shows where paint is thin

          vec2 q = vUv - 0.5; q.x *= uScreen.x / uScreen.y;
          col *= mix(1.0, 1.0 - uVignette, smoothstep(0.35, 1.0, length(q)));

          // reveal: a primed canvas with a blue underdrawing, then paint arrives stroke by stroke
          float cov = P.a * 0.45 + vnoise2(vUv * uScreen / 26.0) * 0.4 + vnoise2(vUv * uScreen / 7.0) * 0.15;
          float vis = smoothstep(cov - 0.04, cov + 0.04, uReveal * 1.15 - 0.05);
          vec3 canvas = uCanvas * (1.0 + weave * 0.06);
          canvas *= 1.0 - (1.0 - lum(P.rgb)) * 0.12;
          canvas = mix(canvas, vec3(0.2, 0.24, 0.4), edge * 0.75);
          col = mix(canvas, col, vis);

          gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });

    // Temporal anti-aliasing. Each frame is drawn shifted by a different fraction of a pixel and blended
    // into the average of the frames before, followed to where they now lie on screen. The paint is full
    // of detail about a pixel wide (stroke edges, bristle furrows, the relief's highlights), and drawn
    // once per pixel such detail crawls and shimmers whenever the view moves by part of a pixel; averaged,
    // it holds still. The past is kept within the range of colours around each pixel now, so things that
    // move by themselves (swaying trees, birds) leave no trails.
    this.taaMat = new THREE.ShaderMaterial({
      uniforms: {
        tCur: { value: this.rtFinal.texture }, tHist: { value: null }, tDepth: { value: this.rtScene.depthTexture },
        uInvVP: { value: new THREE.Matrix4() }, uPrevVP: { value: new THREE.Matrix4() },
        uJit: { value: new THREE.Vector2() }, uTexel: { value: new THREE.Vector2() }, uBlend: { value: 1 }, uClamp: { value: 1 },
      },
      vertexShader: VS,
      fragmentShader: /* glsl */ `
        uniform sampler2D tCur, tHist, tDepth; uniform mat4 uInvVP, uPrevVP; uniform vec2 uJit, uTexel; uniform float uBlend, uClamp;
        varying vec2 vUv;
        vec3 toYCoCg(vec3 c){ return vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25))); }
        vec3 fromYCoCg(vec3 y){ return vec3(y.x + y.y - y.z, y.x + y.z, y.x - y.y - y.z); }
        // the past frame, sampled sharply (Catmull-Rom from five bilinear taps) so it does not blur as it moves
        vec3 history(vec2 uv){
          vec2 pos = uv / uTexel, c = floor(pos - 0.5) + 0.5, f = pos - c;
          vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
          vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
          vec2 w12 = w1 + w2, t0 = (c - 1.0) * uTexel, t3 = (c + 2.0) * uTexel, t12 = (c + w2 / w12) * uTexel;
          vec3 r = texture(tHist, vec2(t12.x, t0.y)).rgb * w12.x * w0.y
                 + texture(tHist, vec2(t0.x, t12.y)).rgb * w0.x * w12.y + texture(tHist, t12).rgb * w12.x * w12.y
                 + texture(tHist, vec2(t3.x, t12.y)).rgb * w3.x * w12.y + texture(tHist, vec2(t12.x, t3.y)).rgb * w12.x * w3.y;
          return r / (w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y);
        }
        void main(){
          vec3 cur = toYCoCg(texture(tCur, vUv).rgb);
          // the range of colours around this pixel now
          vec3 m1 = vec3(0.0), m2 = vec3(0.0), lo = vec3(1e9), hi = vec3(-1e9);
          for (int i = 0; i < 9; i++){
            vec3 c = toYCoCg(texture(tCur, vUv + vec2(float(i % 3 - 1), float(i / 3 - 1)) * uTexel).rgb);
            m1 += c; m2 += c * c; lo = min(lo, c); hi = max(hi, c);
          }
          m1 /= 9.0;
          vec3 sig = sqrt(max(m2 / 9.0 - m1 * m1, 0.0));
          lo = max(lo, m1 - 1.25 * sig); hi = min(hi, m1 + 1.25 * sig);
          // where this pixel's surface lay on screen last frame (the sky, at the far plane, turns with the view)
          float z = texture(tDepth, vUv).r * 2.0 - 1.0;
          vec4 wp = uInvVP * vec4(vUv * 2.0 - 1.0 - uJit, z, 1.0);
          vec4 pc = uPrevVP * vec4(wp.xyz / wp.w, 1.0);
          // The history is kept unjittered: the pixel's sample is its own centre this frame, nudged by the
          // jitter, so only the surface's own motion moves where the history is read. (Following the
          // jitter as well would resample the history at a new sub-pixel offset every frame: blurring it,
          // and flickering even when nothing moves.)
          vec2 puv = pc.xy / pc.w * 0.5 + 0.5 + uJit * 0.5;
          float a = uBlend;
          if (pc.w <= 0.0 || puv.x < 0.0 || puv.y < 0.0 || puv.x > 1.0 || puv.y > 1.0) a = 1.0;
          vec3 hist = toYCoCg(history(puv));
          hist = mix(hist, clamp(hist, lo, hi), uClamp);
          gl_FragColor = vec4(max(fromYCoCg(mix(hist, cur, a)), 0.0), 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
    // onto the screen, with the film grain (fresh every frame, so it is added after the averaging)
    this.presentMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uSeed: { value: 0 } },
      vertexShader: VS,
      fragmentShader: COMMON + /* glsl */ `
        uniform sampler2D tSrc; uniform float uSeed; varying vec2 vUv;
        void main(){
          vec3 col = texture(tSrc, vUv).rgb + (hash12(gl_FragCoord.xy + fract(uSeed) * 100.0) - 0.5) * 0.008;
          gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
  }

  setSize(w, h, sw, sh) {
    this.w = w; this.h = h;
    this.rtScene.setSize(w, h);
    this.rtLic.setSize(w, h);
    this.rtPaint.setSize(w, h);
    this.rtGlow.setSize(w, h);
    const bw = Math.max(1, Math.floor(w / 4)), bh = Math.max(1, Math.floor(h / 4));
    this.rtB1.setSize(bw, bh); this.rtB2.setSize(bw, bh);
    this.paintMat.uniforms.uRes.value.set(w, h);
    this.licMat.uniforms.uRes.value.set(w, h);
    this.finalMat.uniforms.uRes.value.set(w, h);
    this.finalMat.uniforms.uScreen.value.set(sw, sh);
    this.brightMat.uniforms.uTexel.value.set(1 / w, 1 / h);
    this.bw = bw; this.bh = bh;
    this.rtFinal.setSize(sw, sh);
    for (const t of this.rtHist) t.setSize(sw, sh);
    this.taaMat.uniforms.uTexel.value.set(1 / sw, 1 / sh);
    this.reset = true;
  }

  pass(mat, target) {
    this.quad.material = mat;
    this.r.setRenderTarget(target);
    this.r.render(this.fsScene, this.fsCam);
  }

  render(scene, camera, grade, opts) {
    const r = this.r;
    const F = this.finalMat.uniforms;
    F.uNear.value = camera.near; F.uFar.value = camera.far;
    F.uReveal.value = opts.reveal;
    F.uPaintOn.value = opts.paint ? 1 : 0;
    this.paintMat.uniforms.uPaintOn.value = opts.paint ? 1 : 0;
    this.licMat.uniforms.uPaintOn.value = opts.paint ? 1 : 0;
    F.uSat.value = grade.sat; F.uContrast.value = grade.contrast; F.uVignette.value = grade.vignette; F.uBloom.value = grade.bloom;
    F.uOutline.value.copy(grade.outline); F.uCanvas.value.copy(grade.canvas);
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    F.uLightView.value.copy(this.S.uLightDir.value).transformDirection(camera.matrixWorldInverse);
    F.uCamRot.value.setFromMatrix4(camera.matrixWorld);
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
    F.uTanFov.value.set(tanHalf * camera.aspect, tanHalf, camera.projectionMatrix.elements[9]);

    // this frame's place in the jitter pattern: a sub-pixel shift of the whole projection
    const pm = camera.projectionMatrix.elements, base8 = pm[8], base9 = pm[9];
    const T = this.taaMat.uniforms;
    T.uInvVP.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).invert();
    const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (camera.position.distanceTo(this.prevPos) > 4) this.reset = true;   // a jump (into the painting, say)
    if (this.taa) {
      this.frame = (this.frame + 1) % 16;
      const jx = halton(this.frame + 1, 2) - 0.5, jy = halton(this.frame + 1, 3) - 0.5;
      T.uJit.value.set((2 * jx) / this.w, (2 * jy) / this.h);
      pm[8] = base8 - T.uJit.value.x; pm[9] = base9 - T.uJit.value.y;
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    } else T.uJit.value.set(0, 0);
    T.uPrevVP.value.copy(this.prevVP);
    // Standing still and awake, nothing in the painting moves: the frames are simply averaged, ever more
    // of them, so the picture settles completely; and the history needs no guarding against motion. Once
    // anything moves, a short memory (a tenth) and the guard come back.
    const still = !this.reset && this.S.uDream.value === 0 && vp.equals(this.prevVP);
    this.stillFrames = still ? this.stillFrames + 1 : 0;
    T.uBlend.value = this.reset || !this.taa ? 1 : Math.max(1 / 24, 1 / (10 + this.stillFrames));
    T.uClamp.value = Math.max(0, 1 - this.stillFrames / 16);
    this.prevVP.copy(vp); this.prevPos.copy(camera.position); this.reset = false;

    r.setRenderTarget(this.rtScene);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, false);
    r.render(scene, camera);

    // the glowing overlay, tested against the scene's depth so it hides behind trees and hills
    this.overlay.traverse((o) => {
      const u = o.material && o.material.uniforms;
      if (u && u.tDepth) { u.tDepth.value = this.rtScene.depthTexture; u.uRes.value.set(this.w, this.h); u.uNear.value = camera.near; u.uFar.value = camera.far; }
    });
    r.setRenderTarget(this.rtGlow);
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);
    r.render(this.overlay, camera);

    this.pass(this.licMat, this.rtLic);
    this.pass(this.paintMat, this.rtPaint);
    this.pass(this.brightMat, this.rtB1);
    this.blurMat.uniforms.tSrc.value = this.rtB1.texture; this.blurMat.uniforms.uDir.value.set(1 / this.bw, 0);
    this.pass(this.blurMat, this.rtB2);
    this.blurMat.uniforms.tSrc.value = this.rtB2.texture; this.blurMat.uniforms.uDir.value.set(0, 1 / this.bh);
    this.pass(this.blurMat, this.rtB1);
    this.pass(this.finalMat, this.rtFinal);

    const [src, dst] = this.rtHist;
    T.tHist.value = src.texture;
    this.pass(this.taaMat, dst);
    this.rtHist.reverse();
    this.presentMat.uniforms.tSrc.value = dst.texture;
    this.presentMat.uniforms.uSeed.value = performance.now() * 0.001; // a faint dither, fresh each frame
    this.pass(this.presentMat, null);

    pm[8] = base8; pm[9] = base9;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }
}

// low-discrepancy sequence for the jitter: covers the pixel evenly in a few frames
function halton(i, b) {
  let f = 1, r = 0;
  for (; i > 0; i = Math.floor(i / b)) { f /= b; r += f * (i % b); }
  return r;
}
