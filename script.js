/* =========================================================
   Anany Pratap Gupta — site interactions (no dependencies)
   1. nav  2. scroll reveal  3. figure tabs + lightbox
   4. stat count-up  5. hero "adaptive swarm" demo
   ========================================================= */
(() => {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- 1. NAV ---------- */
  const header = document.querySelector('.site-header');
  const toggle = document.querySelector('.nav-toggle');
  const nav = document.querySelector('.site-nav');
  const navLinks = [...document.querySelectorAll('.site-nav a[href^="#"]')];

  const closeNav = () => {
    toggle?.setAttribute('aria-expanded', 'false');
    nav?.classList.remove('open');
  };
  toggle?.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') === 'true';
    toggle.setAttribute('aria-expanded', String(!open));
    nav.classList.toggle('open', !open);
  });
  navLinks.forEach((a) => a.addEventListener('click', closeNav));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeNav(); });

  const onScroll = () => header?.classList.toggle('scrolled', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  if ('IntersectionObserver' in window) {
    const byId = new Map(navLinks.map((a) => [a.getAttribute('href').slice(1), a]));
    const spy = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (!en.isIntersecting) return;
        navLinks.forEach((a) => a.classList.remove('active'));
        byId.get(en.target.id)?.classList.add('active');
      });
    }, { rootMargin: '-40% 0px -55% 0px' });
    document.querySelectorAll('main section[id]').forEach((s) => spy.observe(s));
  }

  /* ---------- 2. SCROLL REVEAL ---------- */
  const reveals = document.querySelectorAll('.reveal');
  if (reduceMotion || !('IntersectionObserver' in window)) {
    reveals.forEach((el) => el.classList.add('in'));
  } else {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    reveals.forEach((el) => io.observe(el));
  }

  /* ---------- 3. FIGURE TABS + LIGHTBOX ---------- */
  document.querySelectorAll('.paper').forEach((paper) => {
    const img = paper.querySelector('.fig-open img');
    const cap = paper.querySelector('.fig-caption');
    const tabs = [...paper.querySelectorAll('.fig-tabs [role="tab"]')];
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        if (tab.getAttribute('aria-selected') === 'true') return;
        tabs.forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
        const swap = () => {
          img.src = tab.dataset.src;
          img.alt = tab.dataset.alt || '';
          if (tab.dataset.w) { img.width = +tab.dataset.w; img.height = +tab.dataset.h; }
          cap.textContent = tab.dataset.caption || '';
          img.classList.remove('swapping');
        };
        if (reduceMotion) { swap(); return; }
        img.classList.add('swapping');
        const pre = new Image();
        pre.src = tab.dataset.src;
        pre.decode().catch(() => {}).finally(() => setTimeout(swap, 120));
      });
    });
    // preload the other figures once the paper is near the viewport
    if ('IntersectionObserver' in window) {
      const pio = new IntersectionObserver((ents) => {
        if (ents.some((e) => e.isIntersecting)) {
          tabs.forEach((t) => { const i = new Image(); i.src = t.dataset.src; });
          pio.disconnect();
        }
      }, { rootMargin: '400px' });
      pio.observe(paper);
    }
  });

  const lb = document.getElementById('lightbox');
  if (lb && typeof lb.showModal === 'function') {
    const lbImg = lb.querySelector('img');
    const lbCap = lb.querySelector('.lb-caption');
    document.querySelectorAll('.fig-open').forEach((btn) => {
      btn.addEventListener('click', () => {
        const img = btn.querySelector('img');
        lbImg.src = img.src;
        lbImg.alt = img.alt;
        lbCap.textContent = btn.closest('.fig-stage')?.querySelector('.fig-caption')?.textContent || '';
        lb.showModal();
      });
    });
    lb.querySelector('.lb-close').addEventListener('click', () => lb.close());
    lb.addEventListener('click', (e) => { if (e.target === lb) lb.close(); });
  } else {
    // very old browsers: open the image in a new tab instead
    document.querySelectorAll('.fig-open').forEach((btn) => {
      btn.addEventListener('click', () => window.open(btn.querySelector('img').src, '_blank', 'noopener'));
    });
  }

  /* ---------- 4. STAT COUNT-UP ---------- */
  const counters = document.querySelectorAll('[data-count]');
  if (!reduceMotion && 'IntersectionObserver' in window) {
    const fmt = (n) => n.toLocaleString('en-US');
    const cio = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (!en.isIntersecting) return;
        const el = en.target;
        const end = +el.dataset.count;
        const t0 = performance.now();
        const dur = 1100;
        const step = (t) => {
          const k = Math.min(1, (t - t0) / dur);
          const eased = 1 - Math.pow(1 - k, 3);
          el.textContent = fmt(Math.round(end * eased));
          if (k < 1) requestAnimationFrame(step);
        };
        el.textContent = '0';
        requestAnimationFrame(step);
        cio.unobserve(el);
      });
    }, { threshold: 0.6 });
    counters.forEach((c) => cio.observe(c));
  }

  const year = document.getElementById('year');
  if (year) year.textContent = String(new Date().getFullYear());

  /* ---------- 5. ADAPTIVE SWARM DEMO ----------
     Each agent runs the same frozen PD controller toward its slot in a formation,
     against a constant "load" it was trained to cancel. A fault (weak actuator or
     sensor bias) breaks that; residuals (coral lines) grow; after a short matching
     phase an adapter is engaged and compensates. The cursor is an outside push. */
  const canvas = document.getElementById('swarm');
  if (!canvas) return;
  const stage = canvas.parentElement;
  const ctx = canvas.getContext('2d');
  const statusEl = document.getElementById('sim-status');
  const N = 56;
  const COLORS = ['#7b5cff', '#19b394', '#3d8bff', '#ff6b57', '#ffc53d', '#ff8cc6'];
  const INK = '#1d1b3a';

  /* shapes in normalized coords (-1..1), sampled along a path */
  const samplePath = (pts, n, closed = true) => {
    const segs = [];
    const P = closed ? [...pts, pts[0]] : pts;
    let total = 0;
    for (let i = 0; i < P.length - 1; i++) {
      const L = Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]);
      segs.push([P[i], P[i + 1], L]); total += L;
    }
    const out = [];
    for (let k = 0; k < n; k++) {
      let d = (k / (closed ? n : n - 1)) * total;
      for (const [a, b, L] of segs) {
        if (d <= L || segs[segs.length - 1][0] === a) {
          const t = L ? Math.min(1, d / L) : 0;
          out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
          break;
        }
        d -= L;
      }
    }
    return out;
  };
  const SHAPES = {
    lattice: () => {
      const out = []; const cols = 8; const rows = Math.ceil(N / cols);
      for (let i = 0; i < N; i++) {
        const c = i % cols, r = Math.floor(i / cols);
        out.push([-0.78 + (1.56 * c) / (cols - 1), -0.62 + (1.24 * r) / (rows - 1)]);
      }
      return out;
    },
    circle: () => Array.from({ length: N }, (_, i) => {
      const a = (i / N) * Math.PI * 2 - Math.PI / 2;
      return [Math.cos(a) * 0.8, Math.sin(a) * 0.8];
    }),
    house: () => samplePath([[-0.62, 0.78], [-0.62, -0.06], [-0.82, -0.06], [0, -0.82], [0.82, -0.06], [0.62, -0.06], [0.62, 0.78]], N),
    bolt: () => samplePath([[0.12, -0.9], [-0.5, 0.12], [-0.04, 0.12], [-0.16, 0.9], [0.5, -0.16], [0.04, -0.16]], N),
    wave: () => Array.from({ length: N }, (_, i) => {
      const half = N / 2; const row = i < half ? 0 : 1; const j = i % half;
      const x = -0.88 + (1.76 * j) / (half - 1);
      return [x, Math.sin(x * 3.4 + row * Math.PI) * 0.32 + (row ? 0.3 : -0.3)];
    }),
    robot: () => {
      const head = samplePath([[-0.36, -0.78], [0.36, -0.78], [0.36, -0.22], [-0.36, -0.22]], 18);
      const body = samplePath([[-0.56, -0.08], [0.56, -0.08], [0.56, 0.62], [-0.56, 0.62]], 26);
      const eyes = [[-0.14, -0.5], [0.14, -0.5]];
      const legs = [[-0.3, 0.74], [-0.3, 0.86], [0.3, 0.74], [0.3, 0.86]];
      const ant = [[0, -0.9], [0, -0.84]];
      const arms = [[-0.7, 0.05], [-0.8, 0.18], [0.7, 0.05], [0.8, 0.18]];
      return [...head, ...body, ...eyes, ...legs, ...ant, ...arms].slice(0, N);
    },
  };
  const ORDER = ['lattice', 'robot', 'circle', 'house', 'bolt', 'wave'];
  let shapeIdx = 0;
  let targets = SHAPES[ORDER[0]]();

  const FAULTS = [
    { key: 'weak', label: 'weak actuator', adapter: 'A1' },
    { key: 'bias', label: 'sensor bias', adapter: 'A2' },
    { key: 'both', label: 'compound fault', adapter: 'A3' },
  ];
  const KP = 10, KD = 6, LOAD = 70; // px/s² downward load, cancelled by learned feed-forward
  const sim = {
    w: 0, h: 0, scale: 1, cx: 0, cy: 0, dpr: 1,
    agents: [], mouse: null, t: 0,
    fault: null, phase: 'nominal', phaseT: 0, faultCount: 0,
    health: 1, bias: [0, 0], gHat: 1, bHat: [0, 0],
    nextShapeAt: 6, running: false, visible: true,
  };

  const toPx = ([x, y]) => [sim.cx + x * sim.scale, sim.cy + y * sim.scale];

  const resize = () => {
    const r = stage.getBoundingClientRect();
    sim.dpr = Math.min(window.devicePixelRatio || 1, 2);
    sim.w = r.width; sim.h = r.height;
    canvas.width = Math.round(r.width * sim.dpr);
    canvas.height = Math.round(r.height * sim.dpr);
    ctx.setTransform(sim.dpr, 0, 0, sim.dpr, 0, 0);
    sim.cx = sim.w / 2; sim.cy = sim.h / 2;
    sim.scale = Math.min(sim.w, sim.h) * 0.42;
  };

  const initAgents = () => {
    sim.agents = targets.map((tg, i) => {
      const [x, y] = toPx(tg);
      const jitter = reduceMotion ? 0 : 1;
      return {
        x: sim.cx + (Math.random() - 0.5) * sim.w * 0.9 * jitter + (reduceMotion ? x - sim.cx : 0),
        y: sim.cy + (Math.random() - 0.5) * sim.h * 0.9 * jitter + (reduceMotion ? y - sim.cy : 0),
        vx: 0, vy: 0, c: COLORS[i % COLORS.length], r: 4.5 + (i % 3) * 0.8,
      };
    });
  };

  const setStatus = (html) => { if (statusEl) statusEl.innerHTML = html; };
  const shapeName = () => ORDER[shapeIdx];
  const refreshStatus = () => {
    const f = sim.fault;
    if (sim.phase === 'nominal') setStatus(`formation: ${shapeName()} · status: <span class="ok">nominal</span>`);
    else if (sim.phase === 'drift') setStatus(`<span class="warn">⚠ fault: ${f.label}</span> · residual rising…`);
    else if (sim.phase === 'match') setStatus(`<span class="warn">fault: ${f.label}</span> · matching drift signature…`);
    else if (sim.phase === 'adapt') setStatus(`<span class="ok">✓ adapter ${f.adapter} engaged</span> · recovering ${shapeName()}`);
  };

  const nextShape = () => {
    shapeIdx = (shapeIdx + 1) % ORDER.length;
    targets = SHAPES[ORDER[shapeIdx]]();
    sim.nextShapeAt = sim.t + 7;
    refreshStatus();
  };

  const injectFault = () => {
    const f = FAULTS[sim.faultCount % FAULTS.length];
    sim.faultCount++;
    sim.fault = f; sim.phase = 'drift'; sim.phaseT = 0;
    sim.gHat = 1; sim.bHat = [0, 0];
    sim.health = (f.key === 'weak' || f.key === 'both') ? 0.22 : 1;
    const ang = Math.random() * Math.PI * 2;
    sim.bias = (f.key === 'bias' || f.key === 'both') ? [Math.cos(ang) * 34, Math.sin(ang) * 34] : [0, 0];
    sim.nextShapeAt = Math.max(sim.nextShapeAt, sim.t + 9);
    refreshStatus();
  };

  const step = (dt) => {
    sim.t += dt; sim.phaseT += dt;

    // fault lifecycle: drift (1.4s) → match (1.0s) → adapt (5s) → nominal
    if (sim.phase === 'drift' && sim.phaseT > 1.4) { sim.phase = 'match'; sim.phaseT = 0; refreshStatus(); }
    else if (sim.phase === 'match' && sim.phaseT > 1.0) { sim.phase = 'adapt'; sim.phaseT = 0; refreshStatus(); }
    else if (sim.phase === 'adapt' && sim.phaseT > 5) {
      sim.phase = 'nominal'; sim.phaseT = 0; sim.fault = null;
      sim.health = 1; sim.bias = [0, 0]; sim.gHat = 1; sim.bHat = [0, 0];
      refreshStatus();
    }
    if (sim.phase === 'adapt') { // adapter converges toward the true compensation
      const k = 1 - Math.exp(-dt * 2.2);
      sim.gHat += (1 / sim.health - sim.gHat) * k;
      sim.bHat[0] += (sim.bias[0] - sim.bHat[0]) * k;
      sim.bHat[1] += (sim.bias[1] - sim.bHat[1]) * k;
    }
    if (sim.phase === 'nominal' && sim.t > sim.nextShapeAt) nextShape();

    const m = sim.mouse;
    for (let i = 0; i < sim.agents.length; i++) {
      const a = sim.agents[i];
      const [tx, ty] = toPx(targets[i]);
      // what the controller *perceives* (sensor bias), minus the adapter's estimate
      const sx = a.x + sim.bias[0] - sim.bHat[0];
      const sy = a.y + sim.bias[1] - sim.bHat[1];
      // frozen policy: PD + learned feed-forward for the load
      let ux = KP * (tx - sx) - KD * a.vx;
      let uy = KP * (ty - sy) - KD * a.vy - LOAD;
      // actuator health scales what actually gets applied; adapter rescales the command
      ux *= sim.health * sim.gHat; uy *= sim.health * sim.gHat;
      let ax = ux, ay = uy + LOAD;
      // exogenous wiggle (not controllable — the controller shouldn't chase it)
      ax += Math.sin(sim.t * 1.3 + i) * 6; ay += Math.cos(sim.t * 1.1 + i * 0.7) * 6;
      // the cursor pushes agents away
      if (m) {
        const dx = a.x - m.x, dy = a.y - m.y; const d = Math.hypot(dx, dy) || 1;
        const R = 90;
        if (d < R) { const f = 2600 * (1 - d / R); ax += (dx / d) * f; ay += (dy / d) * f; }
      }
      a.vx += ax * dt; a.vy += ay * dt;
      const sp = Math.hypot(a.vx, a.vy); const vmax = 900;
      if (sp > vmax) { a.vx *= vmax / sp; a.vy *= vmax / sp; }
      a.x += a.vx * dt; a.y += a.vy * dt;
    }
  };

  const draw = () => {
    ctx.clearRect(0, 0, sim.w, sim.h);
    // targets (where the frozen model expects each agent to be)
    ctx.lineWidth = 1.2;
    for (let i = 0; i < sim.agents.length; i++) {
      const [tx, ty] = toPx(targets[i]);
      ctx.strokeStyle = 'rgba(29,27,58,.18)';
      ctx.beginPath(); ctx.arc(tx, ty, 6.5, 0, Math.PI * 2); ctx.stroke();
    }
    // residual lines
    for (let i = 0; i < sim.agents.length; i++) {
      const a = sim.agents[i]; const [tx, ty] = toPx(targets[i]);
      const e = Math.hypot(tx - a.x, ty - a.y);
      if (e > 4) {
        const alpha = Math.min(0.85, (e - 4) / 40);
        ctx.strokeStyle = `rgba(255,107,87,${alpha})`;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(tx, ty); ctx.stroke();
      }
    }
    // agents
    for (const a of sim.agents) {
      ctx.fillStyle = a.c; ctx.strokeStyle = INK; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    // cursor ring
    if (sim.mouse) {
      ctx.strokeStyle = 'rgba(123,92,255,.45)'; ctx.setLineDash([4, 5]); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(sim.mouse.x, sim.mouse.y, 90, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
    }
    // mean residual meter
    let sum = 0;
    for (let i = 0; i < sim.agents.length; i++) {
      const a = sim.agents[i]; const [tx, ty] = toPx(targets[i]);
      sum += Math.hypot(tx - a.x, ty - a.y);
    }
    const mean = sum / sim.agents.length;
    const bw = 110, bh = 8, bx = 14, by = 16;
    ctx.fillStyle = 'rgba(29,27,58,.75)';
    ctx.font = '500 11px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText('residual', bx, by - 4);
    ctx.fillStyle = 'rgba(29,27,58,.1)';
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = mean > 12 ? '#ff6b57' : '#19b394';
    ctx.fillRect(bx, by, Math.min(bw, (mean / 60) * bw), bh);
    ctx.strokeStyle = INK; ctx.lineWidth = 1.2; ctx.strokeRect(bx, by, bw, bh);
  };

  let last = 0;
  const loop = (t) => {
    if (!sim.running) return;
    const dt = Math.min(0.033, (t - last) / 1000 || 0.016);
    last = t;
    // two half-steps for stability
    step(dt / 2); step(dt / 2);
    draw();
    requestAnimationFrame(loop);
  };
  const start = () => {
    if (sim.running || reduceMotion || !sim.visible || document.hidden) return;
    sim.running = true; last = performance.now(); requestAnimationFrame(loop);
  };
  const stop = () => { sim.running = false; };

  resize();
  initAgents();
  refreshStatus();

  if (reduceMotion) {
    // static frame: agents sitting in formation
    sim.agents.forEach((a, i) => { const [x, y] = toPx(targets[i]); a.x = x; a.y = y; });
    draw();
  } else {
    start();
  }

  if ('ResizeObserver' in window) {
    new ResizeObserver(() => { resize(); if (!sim.running) draw(); }).observe(stage);
  } else {
    window.addEventListener('resize', resize);
  }
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([en]) => { sim.visible = en.isIntersecting; sim.visible ? start() : stop(); }).observe(canvas);
  }
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));

  const pointer = (e) => {
    const r = canvas.getBoundingClientRect();
    sim.mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
    stage.classList.add('touched');
  };
  canvas.addEventListener('pointermove', pointer);
  canvas.addEventListener('pointerdown', pointer);
  canvas.addEventListener('pointerleave', () => { sim.mouse = null; });
  canvas.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') sim.mouse = null; });

  document.getElementById('btn-drift')?.addEventListener('click', injectFault);
  document.getElementById('btn-shape')?.addEventListener('click', nextShape);
})();
