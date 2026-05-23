/**
 * Particle Field — Sci-Fi / Starfield / Data Network
 *
 * Architecture:
 *   Layer 0  deep background (#010108)
 *   Layer 1  nebula blobs  — 4 large soft radial gradients, static OffscreenCanvas
 *   Layer 2  micro-stars   — 200 tiny fixed dots, static OffscreenCanvas
 *   Layer 3  network nodes — 90 drifting particles with glow sprites
 *   Layer 4  connections   — batched lines, alpha by distance
 *   Layer 5  hover corona  — radial highlight that follows cursor (lerp 0.08)
 *
 * Performance budget (1080p, DPR 1.5, integrated GPU):
 *   - Zero ctx.filter per frame
 *   - All blurs pre-baked into OffscreenCanvas sprites
 *   - Lines batched: one stroke() per alpha-bucket (≤ 16 draw calls)
 *   - Spatial grid O(n) neighbour lookup
 *   - Tab-hidden auto-pause
 */

/* ═══════════════════════════════════════════════════════════
   PALETTE
═══════════════════════════════════════════════════════════ */

const P = {
  bg:     '#010108',
  cyan:   [0,   230, 255],
  violet: [160, 20,  255],
  pink:   [255, 30,  120],
  white:  [200, 220, 255],
};

// Weighted pick: cyan 45 / violet 30 / pink 15 / white 10
function pickIdx() {
  const r = Math.random();
  return r < 0.45 ? 0 : r < 0.75 ? 1 : r < 0.90 ? 2 : 3;
}
const PALETTE = [P.cyan, P.violet, P.pink, P.white];

function rgb(c, a) { return `rgba(${c[0]},${c[1]},${c[2]},${a})`; }

/* ═══════════════════════════════════════════════════════════
   SPRITE FACTORY  (pre-baked glow, no per-frame filter)
═══════════════════════════════════════════════════════════ */

const _sprites = new Map();

function makeSprite(ci, r) {
  const key = ci * 1000 + Math.round(r * 4);
  if (_sprites.has(key)) return _sprites.get(key);

  const c = PALETTE[ci];
  const glow = r * 6;          // tight halo radius
  const sz   = Math.ceil(glow * 2 + 2);
  const cx   = sz / 2;

  const oc  = new OffscreenCanvas(sz, sz);
  const ctx = oc.getContext('2d');

  // outer soft halo
  const g1 = ctx.createRadialGradient(cx, cx, 0, cx, cx, glow);
  g1.addColorStop(0,    rgb(c, 0.00));
  g1.addColorStop(0.35, rgb(c, 0.00));
  g1.addColorStop(0.60, rgb(c, 0.12));
  g1.addColorStop(0.85, rgb(c, 0.06));
  g1.addColorStop(1,    rgb(c, 0.00));
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, sz, sz);

  // inner bright core
  const coreR = r * 1.4;
  const g2 = ctx.createRadialGradient(cx, cx, 0, cx, cx, coreR);
  g2.addColorStop(0,   rgb(c, 1.0));
  g2.addColorStop(0.4, rgb(c, 0.8));
  g2.addColorStop(0.8, rgb(c, 0.3));
  g2.addColorStop(1,   rgb(c, 0.0));
  ctx.fillStyle = g2;
  ctx.fillRect(0, 0, sz, sz);

  const entry = { oc, half: sz / 2 };
  _sprites.set(key, entry);
  return entry;
}

/* ═══════════════════════════════════════════════════════════
   NEBULA LAYER  (static OffscreenCanvas, rebuilt on resize)
═══════════════════════════════════════════════════════════ */

function buildNebula(w, h) {
  const oc  = new OffscreenCanvas(w, h);
  const ctx = oc.getContext('2d');

  const blobs = [
    { x: w * 0.15, y: h * 0.20, r: w * 0.28, ci: 0, a: 0.055 },
    { x: w * 0.80, y: h * 0.18, r: w * 0.22, ci: 1, a: 0.045 },
    { x: w * 0.50, y: h * 0.50, r: w * 0.26, ci: 2, a: 0.038 },
    { x: w * 0.10, y: h * 0.72, r: w * 0.24, ci: 1, a: 0.042 },
    { x: w * 0.85, y: h * 0.65, r: w * 0.22, ci: 0, a: 0.040 },
    { x: w * 0.40, y: h * 0.88, r: w * 0.20, ci: 2, a: 0.035 },
  ];

  for (const b of blobs) {
    const c = PALETTE[b.ci];
    const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
    g.addColorStop(0,   rgb(c, b.a));
    g.addColorStop(0.5, rgb(c, b.a * 0.4));
    g.addColorStop(1,   rgb(c, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    ctx.fill();
  }
  return oc;
}

/* ═══════════════════════════════════════════════════════════
   MICRO-STAR LAYER  (static, tiny fixed dots)
═══════════════════════════════════════════════════════════ */

function buildStarfield(w, h) {
  const oc  = new OffscreenCanvas(w, h);
  const ctx = oc.getContext('2d');

  for (let i = 0; i < 480; i++) {
    const x = Math.random() * w;
    const y = Math.random() * h;
    const r = 0.4 + Math.random() * 0.9;
    const a = 0.08 + Math.random() * 0.22;
    const c = PALETTE[pickIdx()];
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = rgb(c, a);
    ctx.fill();
  }
  return oc;
}

/* ═══════════════════════════════════════════════════════════
   HOVER CORONA  (cursor glow, drawn each frame — cheap radial)
═══════════════════════════════════════════════════════════ */

function drawCorona(ctx, x, y, w, h) {
  const r = Math.min(w, h) * 0.22;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0,   rgb(P.cyan, 0.06));
  g.addColorStop(0.5, rgb(P.cyan, 0.02));
  g.addColorStop(1,   rgb(P.cyan, 0.00));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/* ═══════════════════════════════════════════════════════════
   PARTICLE
═══════════════════════════════════════════════════════════ */

// Simplex-like 1D smooth noise for organic drift
function smoothNoise(t) {
  const i = Math.floor(t);
  const f = t - i;
  const u = f * f * (3 - 2 * f);
  const a = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  const b = Math.sin((i + 1) * 127.1 + 311.7) * 43758.5453;
  return (a - Math.floor(a)) * (1 - u) + (b - Math.floor(b)) * u;
}

class Node {
  constructor(w, h, idx) {
    this._idx = idx;
    this.reset(w, h);
  }

  reset(w, h) {
    this.x  = Math.random() * w;
    this.y  = Math.random() * h;
    this.ci = pickIdx();
    // radius 1.5–4px  (2–6px visual with glow)
    this.r  = 1.5 + Math.random() * 2.5;
    // drift: very slow, 8–15s to cross the screen
    const period = 8000 + Math.random() * 7000;   // ms
    this.spd = 1000 / period;                      // fraction of screen per second
    // noise seed offsets for x/y independently
    this.nx = Math.random() * 100;
    this.ny = Math.random() * 100 + 50;
    // twinkle
    this.tp  = Math.random() * Math.PI * 2;
    this.tsp = 0.006 + Math.random() * 0.010;
    // hover spring
    this.ox = 0; this.oy = 0;
    this.vx = 0; this.vy = 0;
    this._spr = null;
  }

  get sprite() {
    if (!this._spr) this._spr = makeSprite(this.ci, this.r);
    return this._spr;
  }

  update(dt, w, h, hx, hy, hovering) {
    // Organic drift via smooth noise
    const t = performance.now() * 0.0001;
    const nx = smoothNoise(this.nx + t * this.spd * 3.0);
    const ny = smoothNoise(this.ny + t * this.spd * 3.0);
    this.x += (nx - 0.5) * this.spd * w * dt * 0.06;
    this.y += (ny - 0.5) * this.spd * h * dt * 0.06;

    // Hover repel spring
    if (hovering) {
      const ex = this.x - hx, ey = this.y - hy;
      const d2 = ex * ex + ey * ey;
      const R  = 160;
      if (d2 < R * R && d2 > 0.01) {
        const d = Math.sqrt(d2);
        const f = (1 - d / R) * 3.5;
        this.vx += (ex / d) * f;
        this.vy += (ey / d) * f;
      }
    }
    // Spring back
    this.vx += -this.ox * 0.05;
    this.vy += -this.oy * 0.05;
    this.vx *= 0.84;
    this.vy *= 0.84;
    this.ox += this.vx;
    this.oy += this.vy;

    // Wrap
    if (this.x < -30) this.x = w + 30;
    else if (this.x > w + 30) this.x = -30;
    if (this.y < -30) this.y = h + 30;
    else if (this.y > h + 30) this.y = -30;

    this.tp += this.tsp;
  }

  get px() { return this.x + this.ox; }
  get py() { return this.y + this.oy; }
  // Transparency ladder 0.1–0.6
  get alpha() {
    const base = 0.25 + (this.ci === 3 ? 0.15 : 0);   // white slightly brighter
    return base + 0.35 * (0.5 + 0.5 * Math.sin(this.tp));
  }
}

/* ═══════════════════════════════════════════════════════════
   SPATIAL GRID
═══════════════════════════════════════════════════════════ */

class Grid {
  constructor(cs) { this.cs = cs; this.m = new Map(); }
  clear() { this.m.clear(); }
  _k(cx, cy) { return cx * 65536 + cy; }
  add(p) {
    const k = this._k(Math.floor(p.px / this.cs), Math.floor(p.py / this.cs));
    let c = this.m.get(k); if (!c) { c = []; this.m.set(k, c); } c.push(p);
  }
  near(p) {
    const cx = Math.floor(p.px / this.cs), cy = Math.floor(p.py / this.cs);
    const out = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const c = this.m.get(this._k(cx + dx, cy + dy));
        if (c) for (const q of c) if (q !== p) out.push(q);
      }
    return out;
  }
}

/* ═══════════════════════════════════════════════════════════
   LINE BATCH  (alpha-bucketed to cap draw calls ≤ 16)
═══════════════════════════════════════════════════════════ */

const LINE_DIST  = 145;
const LINE_DIST2 = LINE_DIST * LINE_DIST;
const BUCKETS    = 8;

// Pre-build line color strings once
const _lineColors = (() => {
  const out = [];
  for (let b = 0; b < BUCKETS; b++) {
    const t    = (b + 0.5) / BUCKETS;
    const a    = (0.05 + t * t * 0.30).toFixed(3);
    // Cyan-tinted lines
    out.push(`rgba(80,200,255,${a})`);
  }
  return out;
})();

/* ═══════════════════════════════════════════════════════════
   MAIN
═══════════════════════════════════════════════════════════ */

export function initThreeScene() {
  const canvas = document.getElementById('bg-canvas');
  if (!canvas) return;

  const ctx = canvas.getContext('2d', { alpha: true });

  let W = 0, H = 0, PH = 0, dpr = 1;  // H = viewport height, PH = page height
  let nodes = [];
  let nebula = null, stars = null;
  let paused = false, raf = null;

  // Lerped cursor
  let hx = 0, hy = 0, thx = 0, thy = 0, hovering = false;

  const grid = new Grid(LINE_DIST);
  const batches = new Array(BUCKETS).fill(null).map(() => []);

  let lastT = 0;

  /* ── resize ── */
  function resize() {
    const mobile = window.innerWidth < 768;
    dpr = Math.min(window.devicePixelRatio, mobile ? 1.0 : 1.5);
    W  = window.innerWidth;
    H  = window.innerHeight;
    // 用 body.scrollHeight 避免 canvas 自身撑高 scrollHeight
    PH = Math.max(document.body.scrollHeight, H);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    canvas.width  = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width  = W + 'px';
    canvas.style.height = H + 'px';
    if (dpr !== 1) ctx.scale(dpr, dpr);
  }

  /* ── build ── */
  function build() {
    nodes  = Array.from({ length: 180 }, (_, i) => new Node(W, PH, i));
    nebula = buildNebula(W, PH);
    stars  = buildStarfield(W, PH);
  }

  /* ── draw lines ── */
  function drawLines() {
    grid.clear();
    for (const n of nodes) grid.add(n);

    for (const b of batches) b.length = 0;

    for (const a of nodes) {
      for (const b of grid.near(a)) {
        if (b._idx <= a._idx) continue;
        const dx = a.px - b.px, dy = a.py - b.py;
        const d2 = dx * dx + dy * dy;
        if (d2 > LINE_DIST2) continue;
        const t      = 1 - Math.sqrt(d2) / LINE_DIST;
        const bucket = Math.min(BUCKETS - 1, Math.floor(t * t * BUCKETS));
        const arr    = batches[bucket];
        arr.push(a.px, a.py, b.px, b.py);
      }
    }

    ctx.lineWidth = 0.75;
    for (let b = 0; b < BUCKETS; b++) {
      const arr = batches[b];
      if (!arr.length) continue;
      ctx.beginPath();
      for (let i = 0; i < arr.length; i += 4) {
        ctx.moveTo(arr[i], arr[i + 1]);
        ctx.lineTo(arr[i + 2], arr[i + 3]);
      }
      ctx.strokeStyle = _lineColors[b];
      ctx.stroke();
    }
  }

  /* ── draw nodes ── */
  function drawNodes() {
    for (const n of nodes) {
      const { oc, half } = n.sprite;
      ctx.globalAlpha = n.alpha;
      ctx.drawImage(oc, n.px - half, n.py - half);
    }
    ctx.globalAlpha = 1;
  }

  /* ── frame ── */
  function frame(ts) {
    if (paused) return;
    const dt = Math.min((ts - lastT) / 16.67, 3);   // normalised to 60fps
    lastT = ts;

    // Lerp cursor (coefficient 0.08)
    hx += (thx - hx) * 0.08;
    hy += (thy - hy) * 0.08;

    // ── Layer 0: deep background (dark mode only)
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const scrollY = window.scrollY || 0;
    if (isLight) {
      ctx.clearRect(0, 0, W, H);
    } else {
      ctx.fillStyle = P.bg;
      ctx.fillRect(0, 0, W, H);
    }

    // 将整个场景平移，使页面坐标系中的粒子正确映射到视口
    ctx.save();
    ctx.translate(0, -scrollY);

    // ── Layer 1: nebula (static, 页面坐标)
    if (nebula) {
      ctx.globalAlpha = isLight ? 0.25 : 1;
      ctx.drawImage(nebula, 0, 0);
    }

    // ── Layer 2: micro-stars (static, 页面坐标)
    if (stars) {
      ctx.globalAlpha = isLight ? 0.30 : 1;
      ctx.drawImage(stars, 0, 0);
    }

    ctx.globalAlpha = 1;
    ctx.restore();

    // ── Layer 3: hover corona (视口坐标，不受 translate 影响)
    if (hovering) drawCorona(ctx, hx, hy - scrollY, W, H);

    // ── Update nodes (页面坐标系)
    ctx.save();
    ctx.translate(0, -scrollY);
    for (const n of nodes) n.update(dt, W, PH, hx, hy, hovering);

    // ── Layer 4: connections
    drawLines();

    // ── Layer 5: nodes
    drawNodes();

    ctx.restore();

    raf = requestAnimationFrame(frame);
  }

  /* ── events ── */
  window.addEventListener('mousemove', e => {
    hovering = true; thx = e.clientX; thy = e.clientY + window.scrollY;
  }, { passive: true });

  window.addEventListener('mouseleave', () => { hovering = false; });

  window.addEventListener('touchmove', e => {
    if (e.touches.length) {
      hovering = true;
      thx = e.touches[0].clientX;
      thy = e.touches[0].clientY + window.scrollY;
    }
  }, { passive: true });

  window.addEventListener('touchend', () => { hovering = false; });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      paused = true;
      if (raf) cancelAnimationFrame(raf);
    } else {
      paused = false;
      lastT  = performance.now();
      requestAnimationFrame(frame);
    }
  });

  // Perf: debounce resize — rebuilding 90 nodes + 2 OffscreenCanvas on every pixel is wasteful
  let _resizeTimer = null;
  window.addEventListener('resize', () => {
    resize();                          // canvas dimensions update immediately (no layout read)
    clearTimeout(_resizeTimer);
    _resizeTimer = setTimeout(build, 150);   // defer heavy rebuild until resize settles
  }, { passive: true });

  // Public API
  window.__bgPause  = () => { paused = true;  if (raf) cancelAnimationFrame(raf); };
  window.__bgResume = () => {
    if (!paused) return;
    paused = false; lastT = performance.now(); requestAnimationFrame(frame);
  };

  /* ── init ── */
  resize();
  build();
  lastT = performance.now();
  requestAnimationFrame(frame);
  // 延迟再次 resize，确保页面完整渲染后读取正确高度
  setTimeout(() => { resize(); build(); }, 300);
  setTimeout(() => canvas.classList.add('visible'), 80);
}
