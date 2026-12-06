/* =========================================================
   SolarSys live demo: UI for solarsys-core.js
   ========================================================= */
(() => {
  const root = document.getElementById('solarsys-demo');
  const Core = window.SolarSysCore;
  if (!root || !Core) return;

  const P = Core.P;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (id) => document.getElementById(id);
  const SEED = 3;
  const SPEEDS = [1, 2, 4];
  const INTRO_MS = 3400;
  const INK = '#2b2620';
  const MUTED = '#6b6153';
  const COL = {
    peer: '#3e7f69', mm: '#4b6d8c', gridIn: '#b9573a', gridOut: '#b98a1f',
    producer: '#d8a33f', prosumer: '#3e7f69', consumer: '#b9573a', neutral: '#cdc4b3',
    own: '#9a907e', ss: '#3e7f69',
  };
  const TINT = ['#e6e5d2', '#e0ebe2', '#eadfcb'];
  const LIAR_STORY = [70, 78];

  const BEATS = [
    {
      at: 0, title: 'Twelve homes, three clusters', pick: 'A1',
      text: 'Each home is labeled by its solar and its demand compared with the median: producer, prosumer, consumer or neutral (roof color). Homes are then dealt round-robin into clusters, so every cluster gets a mix.',
    },
    {
      at: 16, title: 'Night', pick: 'B3',
      text: 'No sun. Homes with batteries run on what they stored yesterday. B3, C3 and C4 have no solar and no battery, so they buy from the grid, just as they would on their own.',
    },
    {
      at: 32, title: 'The sun comes up', pick: 'A1',
      text: 'Solar homes now make more than they use, and they sell it to neighbors in the same cluster. With more supply than demand, each cluster\'s price drops toward the feed-in rate.',
    },
    {
      at: 44, title: 'Midday: batteries fill up', pick: 'A1',
      text: "Neighbors are covered and batteries charge. Once they are full, the rest goes to the grid at the 5¢ feed-in rate. Homes on their own send even more to the grid, because they can't sell it next door.",
    },
    {
      at: 64, title: 'The evening peak', pick: 'B1',
      text: 'Solar fades as people come home, and the grid price doubles. Batteries keep what their owners will need tonight and sell the rest to neighbors. Cluster C runs short first, so the Market Maker sends it energy from A and B.',
    },
    {
      at: LIAR_STORY[0], title: 'B3 lies about its demand', pick: 'B3',
      text: "B3 reports 3× the energy it really needs. That pushes up the price inside cluster B, but A and C never see B3's reports, so their prices don't move. In one big market, all 12 homes would pay more.",
    },
    {
      at: 82, title: 'End of the day', pick: 'A1', end: true,
      text: '',
    },
  ];

  // ---------- state ----------
  let sim = Core.createSim(SEED);
  let speedIdx = 0;
  let userPaused = false;
  let visible = !('IntersectionObserver' in window);
  let running = false;
  let acc = 0;
  let last = 0;
  let holdUntil = 0;
  let introStart = 0;
  let beatIdx = -1;
  let selected = labelToId('A1');
  let userPicked = false;
  let tableSize = 1000;
  let particles = [];
  let spawnAcc = {};
  let layout = null;
  let sceneW = 0;

  function labelToId(lbl) {
    const h = sim.homes.find((x) => x.label === lbl);
    return h ? h.id : 0;
  }

  // ---------- helpers ----------
  const fmtClock = (t) => {
    const mins = (t % P.STEPS) * P.STEP_H * 60;
    const hh = String(Math.floor(mins / 60)).padStart(2, '0');
    const mm = String(Math.round(mins % 60)).padStart(2, '0');
    return `${hh}:${mm}`;
  };
  const cents = (p) => `${Math.round(p * 100)}¢`;
  const kw = (kwh) => kwh / P.STEP_H;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, u) => a + (b - a) * u;
  const easeOut = (u) => 1 - (1 - u) ** 3;

  function sizeCanvas(cv, cssH) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = cv.clientWidth;
    const h = cssH || cv.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // ---------- story ----------
  function currentBeat() {
    let k = 0;
    BEATS.forEach((b, i) => { if (sim.t >= b.at) k = i; });
    return k;
  }
  function endText() {
    const s = Core.summary(sim);
    const cheaper = sim.homes.filter((h) => h.acc.costSS < h.acc.costOwn - 1e-9).length;
    return `Together the homes bought ${Math.round(s.saved * 100)}% less energy from the grid than they would have on their own, and ${cheaper} of 12 paid less. (The paper reports 27.5% less grid energy with 1,000 homes on real data.)`;
  }
  function renderCaption() {
    const title = $('ss-title');
    const text = $('ss-text');
    const dots = [...$('ss-dots').children];
    if (holdUntil) {
      title.textContent = 'End of the day';
      const t = endText() + ' Starting over in a moment.';
      if (text.textContent !== t) text.textContent = t;
      dots.forEach((d) => { d.className = 'done'; });
      beatIdx = -2;
      return;
    }
    if (sim.mode === 'free') {
      const parts = [];
      if (sim.cond.cloudy) parts.push('A cloudy day: solar is about a third of normal. There is less to share, batteries keep more for their owners, and everyone leans on the grid more.');
      if (sim.cond.liar) parts.push("B3 reports 3× its real demand. Watch cluster B's price compared with A and C.");
      if (!parts.length) parts.push('A normal sunny day.');
      const tt = 'Your day';
      if (title.textContent !== tt) title.textContent = tt;
      const txt = parts.join(' ') + ' Press "Restart the day" to watch the story again.';
      if (text.textContent !== txt) text.textContent = txt;
      dots.forEach((d) => { d.className = ''; });
      beatIdx = -1;
      return;
    }
    const k = currentBeat();
    if (k !== beatIdx) {
      beatIdx = k;
      title.textContent = BEATS[k].title;
      text.textContent = BEATS[k].end ? endText() : BEATS[k].text;
      dots.forEach((d, i) => { d.className = i < k ? 'done' : i === k ? 'now' : ''; });
      if (!userPicked && BEATS[k].pick) selected = labelToId(BEATS[k].pick);
    } else if (BEATS[k].end) {
      const t = endText();
      if (text.textContent !== t) text.textContent = t;
    }
  }

  // ---------- scene layout ----------
  function computeLayout(W, H) {
    const pad = 10;
    const gap = W < 520 ? 7 : 12;
    const y0 = 86;
    const y1 = H - 8;
    const cw = (W - 2 * pad - 2 * gap) / 3;
    const busY = 70;
    const hub = { x: W / 2, y: 30, w: Math.min(124, W * 0.36), h: 28 };
    const grid = { x: W - 26, y: 30 };
    const s = W < 520 ? clamp(cw * 0.25, 20, 30) : clamp(cw * 0.30, 22, 44);
    const clusters = sim.clusters.map((c, k) => {
      const x = pad + k * (cw + gap);
      return { x, y: y0, w: cw, h: y1 - y0, cx: x + cw / 2 };
    });
    const slots = {};
    sim.clusters.forEach((c, k) => {
      const b = clusters[k];
      c.homes.forEach((id, j) => {
        const col = j % 2;
        const row = Math.floor(j / 2);
        const cx = W < 520 ? (col ? 0.74 : 0.25) : (col ? 0.72 : 0.27);
        slots[id] = { x: b.x + b.w * cx, y: b.y + b.h * (row ? 0.8 : 0.43) };
      });
    });
    // line-up for the intro (category order)
    const order = [...sim.homes].sort((a, b) => a.dealOrder - b.dealOrder);
    const lineup = {};
    const step = (W - 2 * pad) / order.length;
    const sLine = Math.min(s, step * 0.62);
    order.forEach((h, k) => { lineup[h.id] = { x: pad + step * (k + 0.5), y: (y0 + y1) / 2 + 6 }; });
    return { W, H, pad, cw, busY, hub, grid, s, sLine, clusters, slots, lineup, y0, y1 };
  }

  function introProgress(now) {
    if (sim.mode !== 'story' || sim.t > 0 || !introStart) return 1;
    return clamp((now - introStart) / INTRO_MS, 0, 1);
  }
  function housePos(id, now) {
    const L = layout;
    const p = introProgress(now);
    if (p >= 1) return { ...L.slots[id], s: L.s };
    const k = sim.homes[id].dealOrder;
    const u = easeOut(clamp((p * INTRO_MS - 900 - k * 140) / 700, 0, 1));
    return {
      x: lerp(L.lineup[id].x, L.slots[id].x, u),
      y: lerp(L.lineup[id].y, L.slots[id].y, u),
      s: lerp(L.sLine, L.s, u),
    };
  }

  // ---------- particles ----------
  function pathLen(pts) {
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return d;
  }
  function pointAt(pts, u) {
    const total = pathLen(pts);
    let target = u * total;
    for (let i = 1; i < pts.length; i++) {
      const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (target <= seg || i === pts.length - 1) {
        const v = seg > 0 ? clamp(target / seg, 0, 1) : 0;
        return [lerp(pts[i - 1][0], pts[i][0], v), lerp(pts[i - 1][1], pts[i][1], v)];
      }
      target -= seg;
    }
    return pts[pts.length - 1];
  }
  function curve(a, b, lift) {
    const mx = (a[0] + b[0]) / 2;
    const my = (a[1] + b[1]) / 2 - lift;
    const pts = [];
    for (let i = 0; i <= 12; i++) {
      const u = i / 12;
      pts.push([(1 - u) ** 2 * a[0] + 2 * (1 - u) * u * mx + u * u * b[0], (1 - u) ** 2 * a[1] + 2 * (1 - u) * u * my + u * u * b[1]]);
    }
    return pts;
  }
  function flowPaths() {
    const L = layout;
    const Ls = sim.last;
    if (!L || !Ls) return [];
    const out = [];
    const anchor = (id) => { const p = L.slots[id]; return [p.x, p.y - L.s * 0.1]; };
    const top = (k) => [L.clusters[k].cx, L.y0];
    const bus = (k) => [L.clusters[k].cx, L.busY];
    const hubB = [L.hub.x, L.hub.y + L.hub.h / 2];
    const hubBus = [L.hub.x, L.busY];
    const gridB = [L.grid.x, L.grid.y + 18];
    const gridBus = [L.grid.x, L.busY];
    Ls.flows.peer.forEach((f) => out.push({ key: `p${f.from}-${f.to}`, kind: 'peer', kwh: f.kwh, pts: curve(anchor(f.from), anchor(f.to), 16) }));
    Ls.flows.mm.forEach((f) => out.push({ key: `m${f.from}-${f.to}`, kind: 'mm', kwh: f.kwh, pts: [top(f.from), bus(f.from), hubBus, hubB, hubBus, bus(f.to), top(f.to)] }));
    Ls.flows.gridIn.forEach((f) => {
      const k = sim.homes[f.to].cluster;
      out.push({ key: `gi${f.to}`, kind: 'gridIn', kwh: f.kwh, pts: [gridB, gridBus, bus(k), top(k), anchor(f.to)] });
    });
    Ls.flows.gridOut.forEach((f) => {
      const k = sim.homes[f.from].cluster;
      out.push({ key: `go${f.from}`, kind: 'gridOut', kwh: f.kwh, pts: [anchor(f.from), top(k), bus(k), gridBus, gridB] });
    });
    return out;
  }
  let activeFlows = [];
  function updateParticles(dt) {
    const rate = 7 * SPEEDS[speedIdx] ** 0.5;
    activeFlows.forEach((f) => {
      spawnAcc[f.key] = (spawnAcc[f.key] || 0) + dt * rate * Math.min(f.kwh, 1.2) * (f.kind === 'peer' ? 1.4 : 1);
      while (spawnAcc[f.key] >= 1) {
        spawnAcc[f.key] -= 1;
        if (particles.length < 280) {
          const len = pathLen(f.pts);
          particles.push({ pts: f.pts, kind: f.kind, u: 0, dur: clamp(len / 120, 0.45, 2.4) });
        }
      }
    });
    particles.forEach((p) => { p.u += dt / p.dur; });
    particles = particles.filter((p) => p.u < 1);
  }

  // ---------- scene drawing ----------
  function skyColor(h) {
    if (h < 5.5 || h >= 20.5) return '#ddd8cf';
    if (h < 7.5) return '#f2dfcf';
    if (h >= 18.5) return '#f0dccc';
    return '#e8ede4';
  }
  function drawTower(ctx, x, y) {
    ctx.save();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x - 8, y + 18); ctx.lineTo(x, y - 14); ctx.lineTo(x + 8, y + 18);
    ctx.moveTo(x - 6, y + 8); ctx.lineTo(x + 6, y + 8);
    ctx.moveTo(x - 4, y - 1); ctx.lineTo(x + 4, y - 1);
    ctx.moveTo(x - 12, y - 7); ctx.lineTo(x + 12, y - 7);
    ctx.moveTo(x - 6, y + 8); ctx.lineTo(x + 4, y - 1);
    ctx.moveTo(x + 6, y + 8); ctx.lineTo(x - 4, y - 1);
    ctx.stroke();
    ctx.restore();
  }
  function drawDial(ctx, x, y, h) {
    ctx.save();
    ctx.strokeStyle = 'rgba(43, 38, 32,.35)';
    ctx.setLineDash([2, 3]);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(x, y, 18, Math.PI, 0);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = INK;
    ctx.beginPath(); ctx.moveTo(x - 24, y); ctx.lineTo(x + 24, y); ctx.stroke();
    const day = h >= 6.25 && h <= 18.75;
    if (day) {
      const a = Math.PI + Math.PI * ((h - 6.25) / 12.5);
      const sx = x + 18 * Math.cos(a);
      const sy = y + 18 * Math.sin(a);
      ctx.fillStyle = sim.cond.cloudy ? '#ecd9a8' : '#d8a33f';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(sx, sy, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (sim.cond.cloudy) {
        ctx.fillStyle = '#f2f0ea';
        ctx.beginPath();
        ctx.arc(sx + 2, sy + 2, 5, 0, Math.PI * 2);
        ctx.arc(sx + 8, sy + 1, 4, 0, Math.PI * 2);
        ctx.arc(sx - 3, sy + 3, 4, 0, Math.PI * 2);
        ctx.fill(); ctx.stroke();
      }
    } else {
      ctx.fillStyle = '#f6ebc8';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(x, y - 9, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = skyColor(h);
      ctx.beginPath(); ctx.arc(x + 3, y - 11, 5, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }
  function drawHouse(ctx, home, pos, h, x0) {
    const { x, y, s } = pos;
    const night = h < 6.5 || h > 19.5;
    const st = x0;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = INK;
    // selection halo
    if (home.id === selected) {
      ctx.fillStyle = 'rgba(92, 107, 48,.16)';
      roundRect(ctx, x - s * 0.82, y - s * 0.86, s * 1.82, s * 1.5, 10);
      ctx.fill();
      ctx.strokeStyle = '#5c6b30';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
    }
    // body
    ctx.fillStyle = '#fdf8ef';
    ctx.fillRect(x - s / 2, y - s * 0.25, s, s * 0.55);
    ctx.strokeRect(x - s / 2, y - s * 0.25, s, s * 0.55);
    // roof
    ctx.fillStyle = COL[home.cat];
    ctx.beginPath();
    ctx.moveTo(x - s * 0.62, y - s * 0.25);
    ctx.lineTo(x, y - s * 0.7);
    ctx.lineTo(x + s * 0.62, y - s * 0.25);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
    // solar panel on the right slope
    if (home.kwp > 0) {
      const ax = x;
      const ay = y - s * 0.7;
      const ex = x + s * 0.62;
      const ey = y - s * 0.25;
      const p = (u) => [lerp(ax, ex, u), lerp(ay, ey, u)];
      const n = [-(ey - ay), ex - ax];
      const nl = Math.hypot(n[0], n[1]);
      const off = s * 0.15;
      const nx = (n[0] / nl) * off;
      const ny = (n[1] / nl) * off;
      const a = p(0.22);
      const b = p(0.86);
      const producing = st && st.s > 0.01;
      ctx.fillStyle = producing ? '#5f86a3' : '#3a4552';
      ctx.beginPath();
      ctx.moveTo(a[0] - nx * 0.1, a[1] - ny * 0.1);
      ctx.lineTo(b[0] - nx * 0.1, b[1] - ny * 0.1);
      ctx.lineTo(b[0] - nx, b[1] - ny);
      ctx.lineTo(a[0] - nx, a[1] - ny);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.stroke();
      if (producing) {
        ctx.strokeStyle = 'rgba(255, 250, 240,.85)';
        ctx.lineWidth = 1;
        const m = p(0.54);
        ctx.beginPath();
        ctx.moveTo(m[0] - nx * 0.15, m[1] - ny * 0.15);
        ctx.lineTo(m[0] - nx * 0.9, m[1] - ny * 0.9);
        ctx.stroke();
        ctx.strokeStyle = INK;
      }
      ctx.lineWidth = 1.6;
    }
    // window and door
    ctx.fillStyle = night ? '#f0cf7f' : '#e1e8ea';
    ctx.fillRect(x - s * 0.34, y - s * 0.13, s * 0.24, s * 0.2);
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x - s * 0.34, y - s * 0.13, s * 0.24, s * 0.2);
    ctx.fillStyle = '#ecd3b4';
    ctx.fillRect(x + s * 0.06, y + s * 0.02, s * 0.2, s * 0.28);
    ctx.strokeRect(x + s * 0.06, y + s * 0.02, s * 0.2, s * 0.28);
    // battery
    if (home.cap) {
      const bx = x + s * 0.58;
      const by = y - s * 0.12;
      const bw = Math.max(5, s * 0.15);
      const bh = s * 0.42;
      const soc = clamp(home.socSS, 0, 1);
      let fill = '#a9cdb9';
      if (st && st.ch > 0.005) fill = COL.peer;
      else if (st && st.disSelf + st.disBatt > 0.005) fill = '#d99a52';
      ctx.fillStyle = '#fffaf2';
      roundRect(ctx, bx, by, bw, bh, 2);
      ctx.fill();
      ctx.fillStyle = fill;
      ctx.fillRect(bx + 1, by + bh - (bh - 2) * soc - 1, bw - 2, (bh - 2) * soc);
      ctx.lineWidth = 1.2;
      roundRect(ctx, bx, by, bw, bh, 2);
      ctx.stroke();
      ctx.fillStyle = INK;
      ctx.fillRect(bx + bw * 0.3, by - 2, bw * 0.4, 2);
    }
    // label
    ctx.fillStyle = home.id === selected ? '#46531f' : MUTED;
    ctx.font = `${home.id === selected ? 700 : 500} ${s < 30 ? 9 : 10}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(home.label, x, y + s * 0.36);
    // the false report
    if (st && st.lying) {
      const tx = x - s * 0.62;
      const ty = y - s * 0.86;
      ctx.fillStyle = '#f1d9cd';
      ctx.strokeStyle = COL.gridIn;
      ctx.lineWidth = 1.6;
      roundRect(ctx, tx - 14, ty - 9, 28, 17, 8);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#9a3f25';
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.textBaseline = 'middle';
      ctx.fillText('×3', tx, ty);
    }
    ctx.restore();
  }

  function renderScene(now) {
    const cv = $('ss-scene');
    const W = cv.clientWidth;
    const H = W < 520 ? 282 : 300;
    cv.style.height = `${H}px`;
    const { ctx } = sizeCanvas(cv, H);
    if (!layout || sceneW !== W) { layout = computeLayout(W, H); sceneW = W; activeFlows = flowPaths(); particles = []; }
    const L = layout;
    const Ls = sim.last;
    const h = Ls ? Ls.h : 0;
    const intro = introProgress(now);
    ctx.clearRect(0, 0, W, H);
    // sky band
    const g = ctx.createLinearGradient(0, 0, 0, L.y0 + 10);
    g.addColorStop(0, skyColor(h));
    g.addColorStop(1, '#fffaf2');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, L.y0 + 10);
    drawDial(ctx, 30, 44, h);

    const clusterAlpha = sim.mode === 'story' && sim.t === 0 ? clamp((intro * INTRO_MS - 400) / 600, 0, 1) : 1;
    // wires
    ctx.save();
    ctx.globalAlpha = clusterAlpha;
    ctx.strokeStyle = 'rgba(43, 38, 32,.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(L.clusters[0].cx, L.busY);
    ctx.lineTo(L.grid.x, L.busY);
    ctx.moveTo(L.hub.x, L.hub.y + L.hub.h / 2);
    ctx.lineTo(L.hub.x, L.busY);
    ctx.moveTo(L.grid.x, L.grid.y + 18);
    ctx.lineTo(L.grid.x, L.busY);
    L.clusters.forEach((c) => { ctx.moveTo(c.cx, L.busY); ctx.lineTo(c.cx, L.y0); });
    ctx.stroke();
    ctx.restore();

    // Market Maker
    const mmOn = Ls && Ls.mm.matched > 0.01;
    ctx.save();
    ctx.globalAlpha = clusterAlpha;
    ctx.fillStyle = mmOn ? '#dbe3ea' : '#fffaf2';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    roundRect(ctx, L.hub.x - L.hub.w / 2, L.hub.y - L.hub.h / 2, L.hub.w, L.hub.h, 10);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = INK;
    ctx.font = `700 ${W < 420 ? 11 : 12}px "DM Sans", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Market Maker', L.hub.x, L.hub.y + 1);
    ctx.restore();

    // grid tower
    drawTower(ctx, L.grid.x, L.grid.y);
    ctx.save();
    ctx.fillStyle = INK;
    ctx.font = '700 11px "DM Sans", system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('grid', L.grid.x - 16, L.grid.y - 6);
    ctx.font = '500 10.5px "JetBrains Mono", monospace';
    ctx.fillStyle = Ls && Ls.peak ? '#9a3f25' : MUTED;
    ctx.fillText(Ls ? cents(Ls.pg) : cents(Core.gridPrice(0)), L.grid.x - 16, L.grid.y + 9);
    ctx.restore();

    // clusters
    L.clusters.forEach((c, k) => {
      ctx.save();
      ctx.globalAlpha = clusterAlpha;
      ctx.fillStyle = TINT[k];
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      roundRect(ctx, c.x, c.y, c.w, c.h, 14);
      ctx.fill(); ctx.stroke();
      ctx.setLineDash([]);
      // label
      ctx.fillStyle = INK;
      roundRect(ctx, c.x + 7, c.y + 7, 20, 18, 9);
      ctx.fill();
      ctx.fillStyle = '#fffaf2';
      ctx.font = '700 11px "DM Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(sim.clusters[k].name, c.x + 17, c.y + 16.5);
      // price tag
      if (Ls) {
        const pr = Ls.cl[k].price;
        const u = clamp((pr - P.P_FEED) / (Ls.pg - P.P_FEED), 0, 1);
        const txt = cents(pr);
        ctx.font = '700 10.5px "JetBrains Mono", monospace';
        const tw = ctx.measureText(txt).width + 12;
        const tx = c.x + c.w - tw - 7;
        ctx.fillStyle = u > 0.66 ? '#f1d9cd' : u > 0.33 ? '#f2e3b8' : '#d6e8de';
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.4;
        roundRect(ctx, tx, c.y + 7, tw, 18, 9);
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = INK;
        ctx.fillText(txt, tx + tw / 2, c.y + 16.5);
      }
      ctx.restore();
    });

    // houses
    sim.homes.forEach((home) => {
      const pos = housePos(home.id, now);
      drawHouse(ctx, home, pos, h, Ls ? Ls.st[home.id] : null);
    });

    // particles (or static lines if reduced motion)
    ctx.save();
    if (reduceMotion) {
      activeFlows.forEach((f) => {
        ctx.strokeStyle = COL[f.kind];
        ctx.globalAlpha = 0.75;
        ctx.lineWidth = clamp(f.kwh * 4, 1.2, 4);
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        f.pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
        ctx.stroke();
      });
    } else if (intro >= 1) {
      particles.forEach((p) => {
        const [x, y] = pointAt(p.pts, p.u);
        ctx.globalAlpha = p.u < 0.1 ? p.u / 0.1 : p.u > 0.9 ? (1 - p.u) / 0.1 : 1;
        ctx.fillStyle = COL[p.kind];
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(43, 38, 32,.55)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
      });
    }
    ctx.restore();

    // matched energy under the Market Maker
    if (mmOn) {
      ctx.save();
      ctx.font = '500 10px "JetBrains Mono", monospace';
      ctx.fillStyle = '#3d5f7d';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${kw(Ls.mm.matched).toFixed(1)} kW`, L.hub.x + 6, L.busY - 9);
      ctx.restore();
    }
  }

  // ---------- chart ----------
  function renderChart() {
    const cv = $('ss-chart');
    const { ctx, w, h } = sizeCanvas(cv);
    const padL = 34;
    const padR = 10;
    const padT = 10;
    const padB = 24;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    const hist = sim.hist;
    const maxY = Math.max(8, ...hist.map((r) => Math.max(r.impOwnKW, r.impSSKW))) * 1.12;
    const X = (hr) => padL + (hr / 24) * pw;
    const Y = (v) => padT + ph - (v / maxY) * ph;
    ctx.clearRect(0, 0, w, h);
    // sunlight and peak bands
    const sunStart = 6.25;
    const sunEnd = 18.75;
    ctx.fillStyle = sim.cond.cloudy ? 'rgba(200, 196, 184,.25)' : 'rgba(216, 163, 63,.14)';
    ctx.fillRect(X(sunStart), padT, X(sunEnd) - X(sunStart), ph);
    ctx.fillStyle = 'rgba(185, 87, 58,.10)';
    ctx.fillRect(X(P.PEAK[0]), padT, X(P.PEAK[1]) - X(P.PEAK[0]), ph);
    // grid lines
    ctx.strokeStyle = '#e8e1d4';
    ctx.lineWidth = 1;
    ctx.fillStyle = MUTED;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const stepY = maxY > 16 ? 5 : 4;
    for (let v = 0; v <= maxY; v += stepY) {
      ctx.beginPath(); ctx.moveTo(padL, Y(v)); ctx.lineTo(w - padR, Y(v)); ctx.stroke();
      ctx.fillText(String(v), padL - 6, Y(v));
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    [0, 6, 12, 18, 24].forEach((hr) => ctx.fillText(`${String(hr).padStart(2, '0')}:00`, clamp(X(hr), padL + 14, w - padR - 16), padT + ph + 6));
    ctx.save();
    ctx.translate(10, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('kW from the grid', 0, 0);
    ctx.restore();
    if (!hist.length) return;
    const pts = hist.map((r) => ({ x: X(r.h + P.STEP_H / 2), o: Y(r.impOwnKW), s: Y(r.impSSKW) }));
    // area between the lines
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const better = (a.s + b.s) / 2 >= (a.o + b.o) / 2;
      ctx.fillStyle = better ? 'rgba(62, 127, 105,.18)' : 'rgba(185, 87, 58,.16)';
      ctx.beginPath();
      ctx.moveTo(a.x, a.o); ctx.lineTo(b.x, b.o); ctx.lineTo(b.x, b.s); ctx.lineTo(a.x, a.s);
      ctx.closePath(); ctx.fill();
    }
    // own (dashed)
    ctx.strokeStyle = COL.own;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.o) : ctx.moveTo(p.x, p.o)));
    ctx.stroke();
    ctx.setLineDash([]);
    // SolarSys
    ctx.strokeStyle = COL.ss;
    ctx.lineWidth = 3;
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.s) : ctx.moveTo(p.x, p.s)));
    ctx.stroke();
    // now
    const nx = X(Math.min(24, (sim.t % P.STEPS) * P.STEP_H));
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(nx, padT); ctx.lineTo(nx, padT + ph); ctx.stroke();
    ctx.setLineDash([]);
    // liar window marker
    const lies = hist.filter((r) => r.liar);
    if (lies.length) {
      ctx.fillStyle = '#9a3f25';
      ctx.font = '700 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      const x0 = X(lies[0].h);
      ctx.fillRect(x0, padT, Math.max(2, X(lies[lies.length - 1].h + P.STEP_H) - x0), 3);
      if (x0 < w - 70) ctx.fillText('B3 lies', x0 + 2, padT + 5);
    }
  }

  // ---------- score ----------
  function renderScore() {
    const s = Core.summary(sim);
    const max = Math.max(1, s.impOwn, s.impSS);
    $('ss-bo').style.width = `${(100 * s.impOwn) / max}%`;
    $('ss-bs').style.width = `${(100 * s.impSS) / max}%`;
    $('ss-bo-v').textContent = s.impOwn.toFixed(0);
    $('ss-bs-v').textContent = s.impSS.toFixed(0);
    $('ss-saved').textContent = sim.t > 0 && s.impOwn > 0.5 ? `${Math.round(s.saved * 100)}%` : '–';
    $('ss-peer').textContent = s.peer.toFixed(0);
    $('ss-mm').textContent = s.mm.toFixed(1);
    const cheaper = sim.homes.filter((h) => h.acc.costSS < h.acc.costOwn - 1e-9).length;
    $('ss-cheaper').textContent = sim.t > 0 ? `${cheaper} of 12` : '–';
  }

  // ---------- inside SolarSys ----------
  const ACT_NAMES = ['sell to grid', 'buy from grid', 'sell to neighbors', 'buy from neighbors', 'charge battery', 'discharge battery'];
  const ACT_KIND = ['gridOut', 'gridIn', 'peer', 'peer', 'batt', 'batt'];
  function buildBrain() {
    $('ss-acts').innerHTML = ACT_NAMES.map((n, i) => `<div class="ssa-row"><span>a${i + 1} ${n}</span><span class="ssa-bar ssa-${ACT_KIND[i]}"><i></i></span><b>0.00</b></div>`).join('');
    $('ss-mmrows').innerHTML = sim.clusters.map((c) => `<div class="mm-row"><span class="mm-name">${c.name}</span><span class="mm-bar mm-exp"><i></i><em>export</em></span><span class="mm-bar mm-imp"><i></i><em>import</em></span></div>`).join('');
  }
  function renderInspector() {
    const home = sim.homes[selected];
    const Ls = sim.last;
    $('ss-who').textContent = home.label;
    const catName = home.cat;
    const kit = [home.kwp ? `${home.kwp} kW solar` : 'no solar', home.cap ? `${home.battName} ${home.cap} kWh` : 'no battery'].join(' · ');
    $('ss-kit').textContent = `${catName} · ${kit}`;
    const dl = $('ss-obs');
    if (!Ls) {
      dl.innerHTML = '<div class="obs-empty">The day has not started yet.</div>';
      [...$('ss-acts').children].forEach((r) => { r.querySelector('i').style.width = '0%'; r.querySelector('b').textContent = '0.00'; });
      return;
    }
    const x = Ls.st[home.id];
    const cl = sim.clusters[home.cluster];
    const others = cl.homes.filter((i) => i !== home.id);
    const peerD = others.reduce((a, i) => a + Ls.st[i].dRep, 0);
    const peerS = others.reduce((a, i) => a + Ls.st[i].s, 0);
    const rows = [
      ['demand', `${kw(x.d).toFixed(1)} kW${x.lying ? ` <span class="lie">(says ${kw(x.dRep).toFixed(1)})</span>` : ''}`],
      ['solar', `${kw(x.s).toFixed(1)} kW`],
      ['battery', home.cap ? `${Math.round(home.socSS * 100)}%` : '–1 (none)'],
      ['hour', `${Math.floor(Ls.h)}`],
      ['grid price', `${cents(Ls.pg)}/kWh`],
      ['peer price', `${cents(Ls.cl[home.cluster].price)}/kWh`],
      ['neighbors\' demand', `${kw(peerD).toFixed(1)} kW`],
      ['neighbors\' solar', `${kw(peerS).toFixed(1)} kW`],
    ];
    const html = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    if (dl.innerHTML !== html) dl.innerHTML = html;
    [...$('ss-acts').children].forEach((r, i) => {
      const v = x.actions[i];
      r.querySelector('i').style.width = `${Math.round(v * 100)}%`;
      r.querySelector('b').textContent = v.toFixed(2);
      r.classList.toggle('off', v < 0.005);
    });
  }

  function renderPrice() {
    const cv = $('ss-price');
    const { ctx, w, h } = sizeCanvas(cv, 168);
    const Ls = sim.last;
    const pg = Ls ? Ls.pg : Core.gridPrice(0);
    const pf = P.P_FEED;
    const padL = 8;
    const padR = 8;
    const padT = 20;
    const padB = 30;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    const XR = 3;
    const X = (v) => padL + ((clamp(v, -XR, XR) + XR) / (2 * XR)) * pw;
    const Y = (p) => padT + ph - ((p - pf) / (pg - pf)) * ph;
    ctx.clearRect(0, 0, w, h);
    // bounds
    ctx.strokeStyle = 'rgba(255, 250, 240,.35)';
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, Y(pg)); ctx.lineTo(w - padR, Y(pg));
    ctx.moveTo(padL, Y(pf)); ctx.lineTo(w - padR, Y(pf));
    ctx.moveTo(X(0), padT - 4); ctx.lineTo(X(0), padT + ph + 4);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#cdc4b3';
    ctx.font = '9.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`grid ${cents(pg)}`, padL, Y(pg) - 3);
    ctx.textBaseline = 'top';
    ctx.textAlign = 'right';
    ctx.fillText(`feed-in ${cents(pf)}`, w - padR, Y(pf) + 3);
    ctx.textAlign = 'left';
    ctx.fillText('← more supply', padL, h - 12);
    ctx.textAlign = 'right';
    ctx.fillText('more demand →', w - padR, h - 12);
    // curve
    ctx.strokeStyle = '#d8a33f';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    for (let i = 0; i <= 60; i++) {
      const v = -XR + (2 * XR * i) / 60;
      const p = pf + (pg - pf) / 2 + ((pg - pf) / Math.PI) * Math.atan(P.K * v);
      const px = X(v);
      const py = Y(p);
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    }
    ctx.stroke();
    if (!Ls) return;
    const dot = (k, D, S, ghost) => {
      const v = Math.log((D + P.EPS) / (S + P.EPS));
      const p = Core.peerPrice(D, S, pg);
      const px = X(v);
      const py = Y(p);
      return { px, py, ghost, k, off: Math.abs(v) > XR };
    };
    const dots = Ls.cl.map((c, k) => dot(k, c.Drep, c.S, false));
    // ghost (honest) positions when someone lies
    Ls.cl.forEach((c, k) => {
      if (Math.abs(c.Drep - c.D) > 1e-6) {
        const g = dot(k, c.D, c.S, true);
        ctx.strokeStyle = '#e39a7f';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([2, 2]);
        ctx.beginPath(); ctx.arc(g.px, g.py, 7, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(g.px, g.py); ctx.lineTo(dots[k].px, dots[k].py); ctx.stroke();
        ctx.setLineDash([]);
      }
    });
    // spread dots that sit on top of each other
    const placed = [];
    dots.forEach((d) => {
      let dy = 0;
      placed.forEach((q) => { if (Math.abs(q.px - d.px) < 14 && Math.abs(q.py + q.dy - d.py - dy) < 14) dy -= 15; });
      d.dy = dy;
      placed.push(d);
    });
    dots.forEach((d) => {
      ctx.fillStyle = TINT[d.k];
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(d.px, d.py + d.dy, 8, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fffaf2';
      ctx.stroke();
      ctx.fillStyle = INK;
      ctx.font = '700 10px "DM Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(sim.clusters[d.k].name, d.px, d.py + d.dy + 0.5);
    });
  }
  function renderPriceText() {
    const Ls = sim.last;
    const el = $('ss-price-t');
    if (!Ls) { el.innerHTML = 'Prices appear once the day starts.'; return; }
    const parts = Ls.cl.map((c, k) => `${sim.clusters[k].name} <b>${cents(c.price)}</b>`).join(' · ');
    let extra = '';
    const lied = Ls.cl.findIndex((c) => Math.abs(c.Drep - c.D) > 1e-6);
    if (lied >= 0) {
      extra = `<br><span class="lie">${sim.clusters[lied].name} would be ${cents(Ls.cl[lied].priceHonest)} without the false report.</span> In one big market, all 12 homes would go from ${cents(Ls.flat.honest)} to ${cents(Ls.flat.reported)}.`;
    }
    const html = parts + extra;
    if (el.innerHTML !== html) el.innerHTML = html;
  }

  function renderMM() {
    const Ls = sim.last;
    const rows = [...$('ss-mmrows').children];
    rows.forEach((r, k) => {
      const e = Ls ? Ls.mm.exportScore[k] : 0;
      const m = Ls ? Ls.mm.importScore[k] : 0;
      r.querySelector('.mm-exp i').style.width = `${Math.round(e * 100)}%`;
      r.querySelector('.mm-imp i').style.width = `${Math.round(m * 100)}%`;
    });
    const el = $('ss-mm-t');
    let txt = '';
    if (!Ls) txt = 'Waiting for the first step.';
    else if (Ls.mm.matched > 0.005) {
      const moves = Ls.flows.mm.filter((f) => f.kwh > 0.005).map((f) => `${sim.clusters[f.from].name} → ${sim.clusters[f.to].name} ${kw(f.kwh).toFixed(1)} kW`);
      txt = `matched ${kw(Ls.mm.matched).toFixed(1)} kW: ${moves.join(', ')}`;
    } else {
      const anyShort = Ls.cl.some((c) => c.LD > 0.005);
      const anySpare = Ls.cl.some((c) => c.LS > 0.005);
      if (anyShort && !anySpare) txt = 'every cluster is short: nothing to share between clusters';
      else if (anySpare && !anyShort) txt = 'nobody is short: spare energy goes to batteries, then the grid';
      else txt = 'nothing to move this step';
    }
    if (el.textContent !== txt) el.textContent = txt;
  }

  function fmtHours(x100s) {
    const sec = x100s * 100;
    const hrs = sec / 3600;
    return hrs < 1 ? `${Math.round(sec / 60)} min` : `${hrs.toFixed(hrs < 10 ? 1 : 0)} h`;
  }
  function renderTable() {
    const T = Core.TABLE1;
    const vals = T.data[tableSize];
    const max = Math.max(...vals);
    const html = T.methods.map((m, i) => `<div class="tb-row${m === 'SolarSys' ? ' me' : ''}"><span>${m}</span><span class="tb-bar"><i style="width:${(100 * vals[i]) / max}%"></i></span><b>${fmtHours(vals[i])}</b></div>`).join('');
    $('ss-bars').innerHTML = html;
    [...root.querySelectorAll('.ss-scale button')].forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.n) === tableSize)));
    const fastest = T.methods[vals.indexOf(Math.min(...vals))];
    const ss = vals[4];
    const mappo = vals[1];
    $('ss-bars-note').textContent = fastest === 'SolarSys'
      ? `SolarSys is the fastest here, ${(mappo / ss).toFixed(1)}× faster than MAPPO.`
      : `With ${tableSize} homes ${fastest} is slightly faster; from 100 homes on, SolarSys is the fastest.`;
  }

  function renderButtons() {
    $('ss-play').textContent = userPaused ? 'Play' : 'Pause';
    $('ss-speed').textContent = `Speed ${SPEEDS[speedIdx]}×`;
    $('ss-cloud').setAttribute('aria-pressed', String(sim.cond.cloudy));
    $('ss-liar').setAttribute('aria-pressed', String(sim.mode === 'free' && sim.cond.liar));
  }
  function renderClock() {
    $('ss-clock').textContent = `Day ${sim.day} · ${fmtClock(sim.t)}`;
  }

  function renderStep() {
    renderClock();
    renderCaption();
    renderChart();
    renderScore();
    renderInspector();
    renderPrice();
    renderPriceText();
    renderMM();
    renderButtons();
  }

  // ---------- loop ----------
  function restart(keepFree) {
    const cond = { ...sim.cond };
    const free = keepFree && sim.mode === 'free';
    sim = Core.createSim(SEED);
    if (free) { sim.mode = 'free'; sim.cond = cond; }
    holdUntil = 0;
    beatIdx = -1;
    acc = 0;
    particles = [];
    spawnAcc = {};
    activeFlows = [];
    layout = null;
    introStart = free ? 0 : performance.now();
    if (!userPicked) selected = labelToId('A1');
  }

  function stepsPerSec() {
    const h = Core.hourOf(sim.t);
    let r = 1.5;
    if (h < 6 || h >= 22) r = 4;
    else if (h >= 16 && h < 21) r = 1.1;
    return r * SPEEDS[speedIdx];
  }

  function tick(now) {
    if (holdUntil) {
      if (now < holdUntil) return false;
      restart(false);
      return true;
    }
    if (sim.mode === 'story' && sim.t === 0 && introStart && now - introStart < INTRO_MS) return false;
    if (sim.mode === 'story') sim.cond.liar = sim.t >= LIAR_STORY[0] && sim.t < LIAR_STORY[1];
    Core.step(sim);
    activeFlows = flowPaths();
    if (sim.t >= P.STEPS) {
      if (sim.mode === 'story') holdUntil = now + 4200;
      else { restart(true); }
    }
    return true;
  }

  function frame(now) {
    if (!running) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    acc += dt * stepsPerSec();
    // hold the clock while the grouping animation plays
    if (sim.mode === 'story' && sim.t === 0 && introStart && now - introStart < INTRO_MS) acc = 0;
    let changed = false;
    let n = 0;
    while (acc >= 1 && n < 8) {
      changed = tick(now) || changed;
      acc -= 1;
      n += 1;
      if (holdUntil && now < holdUntil) { acc = 0; break; }
    }
    if (changed) renderStep();
    else if (holdUntil) renderCaption();
    updateParticles(dt);
    renderScene(now);
    requestAnimationFrame(frame);
  }

  function start() {
    if (running || userPaused || !visible || document.hidden) return;
    running = true;
    last = performance.now();
    if (sim.mode === 'story' && sim.t === 0 && !introStart) introStart = last;
    requestAnimationFrame(frame);
  }
  function stop() { running = false; }

  // ---------- controls ----------
  function toFree() {
    if (sim.mode === 'free') return;
    sim.mode = 'free';
    if (sim.t === 0) introStart = 0;
    holdUntil = 0;
  }
  $('ss-play').addEventListener('click', () => {
    userPaused = !userPaused;
    if (userPaused) stop(); else start();
    renderButtons();
  });
  $('ss-speed').addEventListener('click', () => {
    speedIdx = (speedIdx + 1) % SPEEDS.length;
    renderButtons();
  });
  $('ss-restart').addEventListener('click', () => {
    sim.mode = 'story';
    restart(false);
    renderStep();
    renderScene(performance.now());
    if (!userPaused) start();
  });
  $('ss-cloud').addEventListener('click', () => {
    const wasStoryLiar = sim.mode === 'story';
    toFree();
    if (wasStoryLiar) sim.cond.liar = false;
    sim.cond.cloudy = !sim.cond.cloudy;
    renderStep();
    renderScene(performance.now());
  });
  $('ss-liar').addEventListener('click', () => {
    const was = sim.mode === 'free' ? sim.cond.liar : false;
    toFree();
    sim.cond.liar = !was;
    renderStep();
    renderScene(performance.now());
  });
  function pick(id, byUser) {
    selected = (id + sim.homes.length) % sim.homes.length;
    if (byUser) userPicked = true;
    renderInspector();
    renderScene(performance.now());
  }
  const byLabelOrder = () => [...sim.homes].sort((a, b) => a.label.localeCompare(b.label)).map((h) => h.id);
  $('ss-prev').addEventListener('click', () => { const o = byLabelOrder(); pick(o[(o.indexOf(selected) + o.length - 1) % o.length], true); });
  $('ss-next').addEventListener('click', () => { const o = byLabelOrder(); pick(o[(o.indexOf(selected) + 1) % o.length], true); });
  $('ss-scene').addEventListener('click', (ev) => {
    if (!layout) return;
    const r = ev.currentTarget.getBoundingClientRect();
    const x = ev.clientX - r.left;
    const y = ev.clientY - r.top;
    let best = -1;
    let bestD = Infinity;
    sim.homes.forEach((h) => {
      const p = layout.slots[h.id];
      const d = Math.hypot(p.x - x, p.y - layout.s * 0.2 - y);
      if (d < bestD) { bestD = d; best = h.id; }
    });
    if (best >= 0 && bestD < layout.s * 1.1) pick(best, true);
  });
  root.querySelectorAll('.ss-scale button').forEach((b) => b.addEventListener('click', () => {
    tableSize = Number(b.dataset.n);
    renderTable();
  }));

  // ---------- start ----------
  buildBrain();
  renderTable();
  // only a change in width needs a new layout (height changes come from text and are ignored)
  let lastRootW = -1;
  const onResize = () => {
    const w = root.clientWidth;
    if (w === lastRootW) return;
    lastRootW = w;
    layout = null;
    renderChart();
    renderPrice();
    renderScene(performance.now());
  };
  if ('ResizeObserver' in window) new ResizeObserver(onResize).observe(root);
  else window.addEventListener('resize', onResize);
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(([en]) => {
      const was = visible;
      visible = en.isIntersecting;
      // replay the grouping animation if the story is still at its first moment
      if (visible && !was && sim.mode === 'story' && sim.t === 0 && !reduceMotion) introStart = performance.now();
      if (visible) start(); else stop();
    }, { threshold: 0.12 });
    io.observe(root);
  }
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { renderStep(); renderScene(performance.now()); });

  if (reduceMotion) {
    // no autoplay: show the evening, with energy moving between clusters
    while (sim.t < 69) { sim.cond.liar = false; Core.step(sim); }
    activeFlows = flowPaths();
    introStart = 0;
    userPaused = true;
    renderStep();
    renderScene(performance.now());
  } else {
    renderStep();
    renderScene(performance.now());
    start();
  }

  // small hook for testing in a headless browser
  window.__solarsysDemo = {
    get sim() { return sim; },
    advance(n) {
      introStart = 0;
      for (let i = 0; i < n && sim.t < P.STEPS; i++) {
        if (sim.mode === 'story') sim.cond.liar = sim.t >= LIAR_STORY[0] && sim.t < LIAR_STORY[1];
        Core.step(sim);
      }
      activeFlows = flowPaths();
      for (let k = 0; k < 90; k++) updateParticles(1 / 30);
      renderStep();
      renderScene(performance.now());
    },
    pause() { userPaused = true; stop(); renderButtons(); },
    select(label) { pick(labelToId(label), true); },
    get debug() { return { particles: particles.length, flows: activeFlows.length, layout: !!layout, t: sim.t }; },
  };
})();
