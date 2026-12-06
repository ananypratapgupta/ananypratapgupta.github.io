/* =========================================================
   SolarSys live demo: UI for solarsys-core.js
   A three-day story (sunny, cloudy, sunny with a false-demand attack),
   then free play with the tariff, weather and attack controls.
   ========================================================= */
(() => {
  const root = document.getElementById('solarsys-demo');
  const Core = window.SolarSysCore;
  if (!root || !Core) return;

  const P = Core.P;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (id) => document.getElementById(id);
  const SEED = 7;
  const SPEEDS = [1, 2, 4];
  const INTRO_MS = 3400;
  const DAY_HOLD_MS = 5000;
  const FINAL_HOLD_MS = 9000;
  const INK = '#2b2620';
  const MUTED = '#6b6153';
  const COL = {
    peer: '#3e7f69', mm: '#4b6d8c', gridIn: '#b9573a', gridOut: '#b98a1f',
    producer: '#d8a33f', consumer: '#b9573a', prosumer: '#3e7f69', neutral: '#cdc4b3',
    base: '#9a907e', batt: '#b39a5c', ss: '#3e7f69',
  };
  const TINT = ['#e6e5d2', '#e0ebe2', '#eadfcb', '#e2e4c9'];
  const LIE = [58, 67]; // day 3, 14:30 to 16:45

  // ---------- helpers ----------
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, u) => a + (b - a) * u;
  const easeOut = (u) => 1 - (1 - u) ** 3;
  const kw = (kwh) => kwh / P.STEP_H;
  const pct = (v) => `${Math.round(v * 100)}%`;
  const cents = (p) => {
    const c = p * 100;
    return `${c < 10 ? c.toFixed(1).replace(/\.0$/, '') : Math.round(c)}¢`;
  };
  const money = (v) => `${v < 0 ? '−' : ''}$${Math.abs(v).toFixed(2)}`;
  const fmtClock = (t) => {
    const mins = (t % P.STEPS) * P.STEP_H * 60;
    return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(Math.round(mins % 60)).padStart(2, '0')}`;
  };
  const listLabels = (hs) => {
    const l = hs.map((h) => h.label);
    return l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}` : l[0] || '';
  };

  // ---------- state ----------
  let sim = Core.createSim(SEED);
  let storyDay = 0;
  let speedIdx = 0;
  let userPaused = false;
  let visible = !('IntersectionObserver' in window);
  let running = false;
  let acc = 0;
  let last = 0;
  let holdUntil = 0;
  let holdAction = null;
  let introStart = 0;
  let beatKey = '';
  let capCache = { title: '', text: '' };
  let honestDay3 = null;
  let selected = 0;
  let userPicked = false;
  let tableSize = 1000;
  let particles = [];
  let spawnAcc = {};
  let layout = null;
  let sceneW = 0;
  let activeFlows = [];

  const tariff = () => Core.TARIFFS[sim.cond.tariff];
  const byLabel = (lbl) => sim.homes.find((h) => h.label === lbl);
  const labelToId = (lbl) => (byLabel(lbl) ? byLabel(lbl).id : 0);
  const sorted = (hs) => [...hs].sort((a, b) => a.label.localeCompare(b.label));
  const noSolar = () => sorted(sim.homes.filter((h) => h.kwp === 0));
  const noSolarIn = (name) => noSolar().filter((h) => sim.clusters[h.cluster].name === name);
  const liarLabel = () => sim.homes[sim.liar].label;
  const liarCluster = () => sim.clusters[sim.homes[sim.liar].cluster].name;
  selected = labelToId('A1');

  // ---------- the story ----------
  function summaryOf(day) { return sim.days.find((d) => d.day === day) || Core.daySummary(sim); }
  function billPhrase(s) {
    return s.costSaved >= 0.995 ? 'they earned more selling energy than they paid for it' : `their bills fell ${pct(s.costSaved)}`;
  }
  function dayText(day) {
    const s = summaryOf(day);
    let t = `Compared with no trading and no batteries, the 12 homes bought ${pct(s.saved)} less energy from the grid`;
    if (s.peak0 > 0.5) t += ` (${pct(s.peakSaved)} less at the peak price)`;
    t += `, and ${billPhrase(s)}. Batteries alone would have saved ${pct(s.savedBatteryOnly)}.`;
    if (day === 1) t += ' The paper reports 27.5% for 1,000 homes on real data; one made-up sunny day isn\'t comparable.';
    if (day === 2) t += ' With little sun, there is little to share.';
    return t;
  }
  function finalText() {
    const ds = sim.days.length >= 3 ? sim.days.slice(-3) : [...sim.days, Core.daySummary(sim)].slice(-3);
    let t = `Grid energy saved: ${pct(ds[0].saved)} on the sunny day, ${pct(ds[1].saved)} on the cloudy one, ${pct(ds[2].saved)} on the day with the lie.`;
    if (honestDay3 && sim.days.length >= 3) {
      t += ` Without the lie, day 3 would have saved ${pct(honestDay3.saved)}, and its savings would have been shared more fairly: Jain's index ${honestDay3.jfi.toFixed(2)} instead of ${ds[2].jfi.toFixed(2)}.`;
    }
    t += ' The story starts over in a moment, or try your own day below.';
    return t;
  }

  const STORY = [
    {
      cloudy: false, liar: null,
      beats: [
        { at: 0, pick: 'A1', title: () => 'Twelve homes, three clusters',
          text: () => 'Each roof color is a home\'s type, set by its solar and its demand against the median. As in the released code, homes are listed by type and dealt round-robin into clusters of four, so each cluster gets one of each.' },
        { at: 16, pick: () => noSolar()[0].label, title: () => 'Night',
          text: () => {
            const empty = sorted(sim.homes.filter((h) => h.cap && h.soc / h.cap < 0.03));
            return `No sun, so every cluster is short and its price sits at the grid price. Batteries cover their homes${empty.length ? `, though ${listLabels(empty)} ${empty.length > 1 ? 'are' : 'is'} already empty` : ''}. ${listLabels(noSolar())} have no solar and no battery, so they buy from the grid.`;
          } },
        { at: 32, pick: () => noSolar()[0].label, title: () => 'The sun comes up',
          text: () => `Homes with panels now make more than they use and sell it to neighbors who are short, like ${listLabels(noSolar())}. A cluster's price falls as its surplus grows, down to the feed-in rate once the surplus is about twice the shortfall.` },
        { at: 42, pick: 'C1', title: () => 'Midday: plenty for everyone',
          text: () => 'All three prices sit at the feed-in rate. Batteries that will fill before evening anyway charge slowly, so neighbors are served first. No cluster needs anything from another, so the Market Maker is idle and the extra solar goes to the grid.' },
        { at: 54, pick: 'A2', title: () => 'The price steps up',
          text: () => 'Colorado\'s grid price rises to 22¢ at 13:00 and 32¢ at 15:00. From noon until the peak, a home only uses its battery while it is more than half full, saving the rest for the evening.' },
        { at: 64, pick: () => (noSolarIn('C')[0] || byLabel('C1')).label, title: () => 'C runs short first',
          text: () => `Solar is fading. ${listLabels(noSolarIn('C'))} have no panels, so cluster C's demand catches up with its supply first and its price climbs toward the grid price, while A's is still at the feed-in rate. Each cluster sets its own price.` },
        { at: 72, pick: 'B1', title: () => 'The evening peak',
          text: () => 'Every cluster is short and prices sit at the grid price. Batteries discharge, and homes that hold more than they need before the peak ends sell the rest to neighbors. What A and B can spare goes through the Market Maker to C.' },
        { at: 78, pick: 'A2', title: () => 'After the peak',
          text: () => 'At 19:00 the price drops back to 12¢. Most batteries have spent what they could spare on the expensive hours, so homes buy from the grid again, at the cheaper price.' },
        { at: 90, pick: 'A1', live: true, title: () => 'End of day 1', text: () => dayText(1) },
      ],
    },
    {
      cloudy: true, liar: null,
      beats: [
        { at: 0, pick: 'A1', title: () => 'Day 2: clouds all day',
          text: () => 'Clouds cut solar to about a third. The batteries start almost empty, after covering yesterday\'s peak.' },
        { at: 44, pick: 'C1', title: () => 'Keeping it for themselves',
          text: () => 'Batteries won\'t fill today, so most homes store everything they make. Prices in A and B still drop toward the feed-in rate, since they are set from what homes make and use, but little changes hands.' },
        { at: 72, pick: () => noSolar()[0].label, title: () => 'A long evening',
          text: () => 'The batteries run out early and nobody has energy to spare, so most of the evening comes from the grid at 32¢. On days like this, trading adds little to what the batteries do alone.' },
        { at: 90, pick: 'A1', live: true, title: () => 'End of day 2', text: () => dayText(2) },
      ],
    },
    {
      cloudy: false, liar: LIE,
      beats: [
        { at: 0, pick: 'A1', title: () => 'Day 3: sunny again',
          text: () => `The batteries start low after the cloudy day. This afternoon, ${liarLabel()} will start lying about how much energy it needs.` },
        { at: LIE[0], pick: liarLabel, title: () => `${liarLabel()} lies about its demand`,
          text: () => `${liarLabel()} reports 3× the energy it really needs. Cluster ${liarCluster()}'s price jumps from the feed-in rate toward the grid price, so every home buying there pays more and its sellers earn more. The other clusters never see ${liarLabel()}'s reports, so their prices don't move.` },
        { at: LIE[1], pick: liarLabel, title: () => 'The lie stops',
          text: () => 'In the paper, some homes report false demand. With up to 20% of homes lying, SolarSys keeps more of its savings and stays fairer than MAPPO, and than SolarSys without its fairness term, though at 20% all of them lose their savings.' },
        { at: 90, pick: 'A1', live: true, title: () => 'Three days', text: () => finalText() },
      ],
    },
  ];
  const storyLiar = (t) => { const w = STORY[storyDay].liar; return !!w && t >= w[0] && t < w[1]; };
  // the step whose state is on screen (-1 before the first step of the day)
  const lastStep = () => (sim.last && sim.last.day === sim.day ? sim.last : null);
  const shownT = () => (lastStep() ? sim.last.t : -1);

  // ---------- caption, dots and day chips ----------
  function buildDots() {
    $('ss-dots').innerHTML = STORY.map((d, di) => `<li class="day-sep" aria-hidden="true">${di + 1}</li>${d.beats.map(() => '<li></li>').join('')}`).join('');
  }
  function renderCaption() {
    const dots = [...$('ss-dots').querySelectorAll('li:not(.day-sep)')];
    let key;
    if (sim.mode === 'free') {
      key = `free-${sim.cond.tariff}-${sim.cond.cloudy}-${sim.cond.liar}`;
      if (key !== beatKey) {
        const parts = [`${tariff().name} tariff, ${sim.cond.cloudy ? 'a cloudy day' : 'a sunny day'}.`];
        if (sim.cond.liar) parts.push(`${liarLabel()} reports 3× its real demand: compare cluster ${liarCluster()}'s price with the others.`);
        parts.push('Days keep going with these settings. "Restart the story" plays the three days again.');
        capCache = { title: 'Your day', text: parts.join(' ') };
      }
      dots.forEach((d) => { d.className = ''; });
    } else {
      const beats = STORY[storyDay].beats;
      let k = 0;
      const st = shownT();
      beats.forEach((b, i) => { if (st >= b.at) k = i; });
      const b = beats[k];
      key = `${storyDay}-${k}`;
      if (key !== beatKey) {
        if (!userPicked && b.pick) selected = labelToId(typeof b.pick === 'function' ? b.pick() : b.pick);
        capCache = { title: b.title(), text: b.text() };
      } else if (b.live) {
        capCache.text = b.text();
      }
      let n = 0;
      STORY.forEach((d, di) => d.beats.forEach((_, bi) => {
        const dot = dots[n++];
        if (!dot) return;
        dot.className = di < storyDay || (di === storyDay && bi < k) ? 'done' : di === storyDay && bi === k ? 'now' : '';
      }));
    }
    beatKey = key;
    if ($('ss-title').textContent !== capCache.title) $('ss-title').textContent = capCache.title;
    if ($('ss-text').textContent !== capCache.text) $('ss-text').textContent = capCache.text;
  }
  function renderDays() {
    const chips = sim.days.slice(-3).map((s) => {
      const warn = s.liar ? ' <span class="dc-lie">+ lie</span>' : '';
      return `<li><span class="dc-day mono">Day ${s.day} ${s.cloudy ? '☁' : '☀'}${warn}</span><b>${pct(s.saved)}</b><span class="dc-l">less grid energy</span></li>`;
    });
    const html = chips.join('') || '<li class="dc-empty">Finished days show up here.</li>';
    if ($('ss-days').innerHTML !== html) $('ss-days').innerHTML = html;
  }

  // ---------- scene layout ----------
  function computeLayout(W, H) {
    const pad = 10;
    const nC = sim.clusters.length;
    const gap = W < 520 ? 7 : 12;
    const y0 = 88;
    const y1 = H - 8;
    const cw = (W - 2 * pad - (nC - 1) * gap) / nC;
    const busY = 72;
    const hub = { x: W / 2, y: 32, w: Math.min(124, W * 0.36), h: 28 };
    const grid = { x: W - 26, y: 32 };
    const s = W < 520 ? clamp(cw * 0.25, 20, 30) : clamp(cw * 0.31, 22, 48);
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
        const cx = W < 520 ? (col ? 0.74 : 0.25) : (col ? 0.72 : 0.28);
        slots[id] = { x: b.x + b.w * cx, y: b.y + b.h * (row ? 0.8 : 0.43) };
      });
    });
    const order = [...sim.homes].sort((a, b) => a.dealOrder - b.dealOrder);
    const lineup = {};
    const stepX = (W - 2 * pad) / order.length;
    const sLine = Math.min(s, stepX * 0.62);
    order.forEach((h, k) => { lineup[h.id] = { x: pad + stepX * (k + 0.5), y: (y0 + y1) / 2 + 6 }; });
    return { W, H, pad, busY, hub, grid, s, sLine, clusters, slots, lineup, y0, y1 };
  }
  const inIntro = () => sim.mode === 'story' && storyDay === 0 && sim.t === 0 && introStart > 0;
  function introProgress(now) {
    if (!inIntro()) return 1;
    return clamp((now - introStart) / INTRO_MS, 0, 1);
  }
  function housePos(id, now) {
    const L = layout;
    const p = introProgress(now);
    if (p >= 1) return { ...L.slots[id], s: L.s };
    const k = sim.homes[id].dealOrder;
    const u = easeOut(clamp((p * INTRO_MS - 900 - k * 140) / 700, 0, 1));
    return { x: lerp(L.lineup[id].x, L.slots[id].x, u), y: lerp(L.lineup[id].y, L.slots[id].y, u), s: lerp(L.sLine, L.s, u) };
  }

  // ---------- particles ----------
  function pathLen(pts) {
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return d;
  }
  function pointAt(pts, u) {
    let target = u * pathLen(pts);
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
    const Ls = lastStep();
    if (!L || !Ls) return [];
    const out = [];
    const anchor = (id) => { const p = L.slots[id]; return [p.x, p.y - L.s * 0.1]; };
    const top = (k) => [L.clusters[k].cx, L.y0];
    const bus = (k) => [L.clusters[k].cx, L.busY];
    const hubB = [L.hub.x, L.hub.y + L.hub.h / 2];
    const hubBus = [L.hub.x, L.busY];
    const gridB = [L.grid.x, L.grid.y + 18];
    const gridBus = [L.grid.x, L.busY];
    const min = 0.004;
    Ls.flows.peer.filter((f) => f.kwh > min).forEach((f) => out.push({ key: `p${f.from}-${f.to}`, kind: 'peer', kwh: f.kwh, pts: curve(anchor(f.from), anchor(f.to), 16) }));
    Ls.flows.mm.filter((f) => f.kwh > min).forEach((f) => out.push({ key: `m${f.from}-${f.to}`, kind: 'mm', kwh: f.kwh, pts: [top(f.from), bus(f.from), hubBus, hubB, hubBus, bus(f.to), top(f.to)] }));
    Ls.flows.gridIn.filter((f) => f.kwh > min).forEach((f) => {
      const k = sim.homes[f.to].cluster;
      out.push({ key: `gi${f.to}`, kind: 'gridIn', kwh: f.kwh, pts: [gridB, gridBus, bus(k), top(k), anchor(f.to)] });
    });
    Ls.flows.gridOut.filter((f) => f.kwh > min).forEach((f) => {
      const k = sim.homes[f.from].cluster;
      out.push({ key: `go${f.from}`, kind: 'gridOut', kwh: f.kwh, pts: [anchor(f.from), top(k), bus(k), gridBus, gridB] });
    });
    return out;
  }
  function updateParticles(dt) {
    const rate = 7 * SPEEDS[speedIdx] ** 0.5;
    activeFlows.forEach((f) => {
      spawnAcc[f.key] = (spawnAcc[f.key] || 0) + dt * rate * Math.min(f.kwh, 1.2) * (f.kind === 'peer' ? 1.4 : 1);
      while (spawnAcc[f.key] >= 1) {
        spawnAcc[f.key] -= 1;
        if (particles.length < 320) particles.push({ pts: f.pts, kind: f.kind, u: 0, dur: clamp(pathLen(f.pts) / 120, 0.45, 2.4) });
      }
    });
    particles.forEach((p) => { p.u += dt / p.dur; });
    particles = particles.filter((p) => p.u < 1);
  }

  // ---------- scene drawing ----------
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
  function skyColor(h, cloudy) {
    if (h < 5.5 || h >= 20.5) return '#ddd8cf';
    if (cloudy) return '#e6e3dc';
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
    ctx.strokeStyle = 'rgba(43,38,32,.35)';
    ctx.setLineDash([2, 3]);
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(x, y, 18, Math.PI, 0); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = INK;
    ctx.beginPath(); ctx.moveTo(x - 24, y); ctx.lineTo(x + 24, y); ctx.stroke();
    if (h >= 6.25 && h <= 18.75) {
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
      ctx.fillStyle = skyColor(h, false);
      ctx.beginPath(); ctx.arc(x + 3, y - 11, 5, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }
  function drawHouse(ctx, home, pos, h, x0) {
    const { x, y, s } = pos;
    const night = h < 6.5 || h > 19.5;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = INK;
    if (home.id === selected) {
      ctx.fillStyle = 'rgba(92,107,48,.16)';
      roundRect(ctx, x - s * 0.82, y - s * 0.86, s * 1.82, s * 1.5, 10);
      ctx.fill();
      ctx.strokeStyle = '#5c6b30';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
    }
    ctx.fillStyle = '#fdf8ef';
    ctx.fillRect(x - s / 2, y - s * 0.25, s, s * 0.55);
    ctx.strokeRect(x - s / 2, y - s * 0.25, s, s * 0.55);
    ctx.fillStyle = COL[home.cat];
    ctx.beginPath();
    ctx.moveTo(x - s * 0.62, y - s * 0.25);
    ctx.lineTo(x, y - s * 0.7);
    ctx.lineTo(x + s * 0.62, y - s * 0.25);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
    if (home.kwp > 0) {
      const ax = x;
      const ay = y - s * 0.7;
      const ex = x + s * 0.62;
      const ey = y - s * 0.25;
      const p = (u) => [lerp(ax, ex, u), lerp(ay, ey, u)];
      const n = [-(ey - ay), ex - ax];
      const nl = Math.hypot(n[0], n[1]);
      const nx = (n[0] / nl) * s * 0.15;
      const ny = (n[1] / nl) * s * 0.15;
      const a = p(0.22);
      const b = p(0.86);
      const producing = x0 && x0.s > 0.01;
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
        ctx.strokeStyle = 'rgba(255,250,240,.85)';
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
    ctx.fillStyle = night ? '#f0cf7f' : '#e1e8ea';
    ctx.fillRect(x - s * 0.34, y - s * 0.13, s * 0.24, s * 0.2);
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x - s * 0.34, y - s * 0.13, s * 0.24, s * 0.2);
    ctx.fillStyle = '#ecd3b4';
    ctx.fillRect(x + s * 0.06, y + s * 0.02, s * 0.2, s * 0.28);
    ctx.strokeRect(x + s * 0.06, y + s * 0.02, s * 0.2, s * 0.28);
    if (home.cap) {
      const bx = x + s * 0.58;
      const by = y - s * 0.12;
      const bw = Math.max(5, s * 0.15);
      const bh = s * 0.42;
      const soc = clamp(home.soc / home.cap, 0, 1);
      let fill = '#a9cdb9';
      if (x0 && x0.ch > 0.005) fill = COL.peer;
      else if (x0 && x0.dis + x0.fromBatt > 0.005) fill = '#d99a52';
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
    ctx.fillStyle = home.id === selected ? '#46531f' : MUTED;
    ctx.font = `${home.id === selected ? 700 : 500} ${s < 30 ? 9 : 10}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(home.label, x, y + s * 0.36);
    if (x0 && x0.lying) {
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
    const H = W < 520 ? 282 : 320;
    if (cv.style.height !== `${H}px`) cv.style.height = `${H}px`;
    const { ctx } = sizeCanvas(cv, H);
    if (!layout || sceneW !== W) { layout = computeLayout(W, H); sceneW = W; activeFlows = flowPaths(); particles = []; }
    const L = layout;
    const Ls = lastStep();
    const h = Ls ? Ls.h : 0;
    const intro = introProgress(now);
    ctx.clearRect(0, 0, W, H);
    const g = ctx.createLinearGradient(0, 0, 0, L.y0 + 10);
    g.addColorStop(0, skyColor(h, sim.cond.cloudy));
    g.addColorStop(1, '#fffaf2');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, L.y0 + 10);
    drawDial(ctx, 30, 46, h);

    const alpha = inIntro() ? clamp((intro * INTRO_MS - 400) / 600, 0, 1) : 1;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = 'rgba(43,38,32,.45)';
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
    const mmOn = Ls && Ls.mm.matched > 0.004;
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

    drawTower(ctx, L.grid.x, L.grid.y);
    ctx.save();
    ctx.fillStyle = INK;
    ctx.font = '700 11px "DM Sans", system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('grid', L.grid.x - 16, L.grid.y - 6);
    ctx.font = '500 10.5px "JetBrains Mono", monospace';
    ctx.fillStyle = Ls && Ls.peak ? '#9a3f25' : MUTED;
    ctx.fillText(cents(Ls ? Ls.pg : tariff().price(0)), L.grid.x - 16, L.grid.y + 9);
    ctx.restore();

    L.clusters.forEach((c, k) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = TINT[k % TINT.length];
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      roundRect(ctx, c.x, c.y, c.w, c.h, 14);
      ctx.fill(); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = INK;
      roundRect(ctx, c.x + 7, c.y + 7, 20, 18, 9);
      ctx.fill();
      ctx.fillStyle = '#fffaf2';
      ctx.font = '700 11px "DM Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(sim.clusters[k].name, c.x + 17, c.y + 16.5);
      if (Ls) {
        const pr = Ls.cl[k].price;
        const u = clamp((pr - Ls.fit) / (Ls.pg - Ls.fit + 1e-9), 0, 1);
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

    sim.homes.forEach((home) => drawHouse(ctx, home, housePos(home.id, now), h, Ls ? Ls.st[home.id] : null));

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
        ctx.strokeStyle = 'rgba(43,38,32,.55)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
      });
    }
    ctx.restore();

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
    const maxY = Math.max(8, ...hist.map((r) => Math.max(r.imp0KW, r.impSSKW, r.imp1KW))) * 1.1;
    const X = (hr) => padL + (hr / 24) * pw;
    const Y = (v) => padT + ph - (v / maxY) * ph;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = sim.cond.cloudy ? 'rgba(200,196,184,.25)' : 'rgba(216,163,63,.13)';
    ctx.fillRect(X(6.25), padT, X(18.75) - X(6.25), ph);
    tariff().bands.forEach(([a, b, lvl]) => {
      ctx.fillStyle = `rgba(185,87,58,${lvl >= 1 ? 0.13 : 0.06})`;
      ctx.fillRect(X(a), padT, X(b) - X(a), ph);
    });
    ctx.strokeStyle = '#e8e1d4';
    ctx.lineWidth = 1;
    ctx.fillStyle = MUTED;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const stepY = maxY > 24 ? 10 : maxY > 16 ? 5 : 4;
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
    const pts = hist.map((r) => ({ x: X(r.h + P.STEP_H / 2), b: Y(r.imp0KW), o: Y(r.imp1KW), s: Y(r.impSSKW) }));
    ctx.fillStyle = 'rgba(62,127,105,.16)';
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.b) : ctx.moveTo(p.x, p.b)));
    for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(pts[i].x, pts[i].s);
    ctx.closePath();
    ctx.fill();
    const line = (key, color, width, dash) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p[key]) : ctx.moveTo(p.x, p[key])));
      ctx.stroke();
      ctx.setLineDash([]);
    };
    line('b', COL.base, 2, [5, 4]);
    line('o', COL.batt, 2, [2, 3]);
    line('s', COL.ss, 3, []);
    const nx = X(Math.min(24, sim.t * P.STEP_H));
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(nx, padT); ctx.lineTo(nx, padT + ph); ctx.stroke();
    ctx.setLineDash([]);
    const lies = hist.filter((r) => r.liar);
    if (lies.length) {
      const x0 = X(lies[0].h);
      ctx.fillStyle = '#9a3f25';
      ctx.fillRect(x0, padT, Math.max(2, X(lies[lies.length - 1].h + P.STEP_H) - x0), 3);
      ctx.font = '700 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      if (x0 < w - 80) ctx.fillText(`${liarLabel()} lies`, x0 + 2, padT + 5);
    }
  }

  // ---------- score ----------
  function renderScore() {
    const s = Core.daySummary(sim);
    const max = Math.max(1, s.imp0, s.imp1, s.impSS);
    [['ss-b0', s.imp0], ['ss-b1', s.imp1], ['ss-b2', s.impSS]].forEach(([id, v]) => {
      $(id).style.width = `${(100 * v) / max}%`;
      $(`${id}-v`).textContent = v.toFixed(0);
    });
    const started = sim.t > 0 && s.imp0 > 0.5;
    $('ss-m-saved').textContent = started ? pct(s.saved) : '–';
    $('ss-m-peak').textContent = started && s.peak0 > 0.5 ? `${pct(s.peakSaved)} less at the peak price` : '';
    $('ss-m-solar').textContent = s.solarLocal ? pct(s.solarLocal) : '–';
    $('ss-m-solar0').textContent = s.solarLocal ? `${pct(s.solarLocal0)} with no trading or batteries` : '';
    $('ss-m-jfi').textContent = started && s.jfi ? s.jfi.toFixed(2) : '–';
    $('ss-m-cheaper').textContent = started ? `${s.cheaper} of 12 homes saved money` : '';
    $('ss-m-bill').textContent = started ? money(s.dollars) : '–';
    $('ss-m-bill2').textContent = !started ? '' : s.costSaved >= 0.995 ? 'more than the whole baseline bill' : `${pct(s.costSaved)} of the baseline bill`;
    $('ss-m-peer').textContent = s.peer.toFixed(0);
    $('ss-m-mm').textContent = s.mm.toFixed(0);
  }

  // ---------- inside SolarSys ----------
  const ACT_NAMES = ['sell to grid', 'buy from grid', 'sell to neighbors', 'buy from neighbors', 'charge', 'discharge'];
  const ACT_KIND = ['gridOut', 'gridIn', 'peer', 'peer', 'batt', 'batt'];
  const REWARD = [
    ['cost', 'bill this step', 'w7'],
    ['grid', 'grid import', 'w1'],
    ['sell', 'selling to neighbors', 'w2'],
    ['buy', 'buying below grid price', 'w3'],
    ['soc', 'battery far from half', 'w4'],
    ['wear', 'battery wear', 'w5'],
    ['fair', 'fair sharing in the cluster', 'w6'],
  ];
  function buildBrain() {
    $('ss-acts').innerHTML = ACT_NAMES.map((n, i) => `<div class="ssa-row"><span>a${i + 1} ${n}</span><span class="ssa-bar ssa-${ACT_KIND[i]}"><i></i></span><b>0.00</b></div>`).join('');
    $('ss-rew').innerHTML = REWARD.map(([k, n, w]) => `<div class="rw-row" data-k="${k}"><span>${n} <em>${w}&nbsp;${P.W[w]}</em></span><span class="rw-bar"><i></i></span><b>0.000</b></div>`).join('')
      + '<div class="rw-row rw-total"><span>reward</span><span></span><b id="ss-rew-total">0.000</b></div>';
    $('ss-mmrows').innerHTML = sim.clusters.map((c) => `<div class="mm-row"><span class="mm-name">${c.name}</span><span class="mm-bar mm-exp"><i></i><em>send</em></span><span class="mm-bar mm-imp"><i></i><em>take</em></span><b class="mm-net mono"></b></div>`).join('');
  }
  function renderInspector() {
    const home = sim.homes[selected];
    const Ls = lastStep();
    $('ss-who').textContent = home.label;
    const kit = [home.kwp ? `${home.kwp} kW solar` : 'no solar', home.cap ? `${home.battName} ${home.cap} kWh` : 'no battery'].join(' · ');
    $('ss-kit').textContent = `${home.cat} · ${kit}`;
    const dl = $('ss-obs');
    if (!Ls) {
      if (!dl.querySelector('.obs-empty')) dl.innerHTML = '<div class="obs-empty">The day has not started yet.</div>';
      [...$('ss-acts').children].forEach((r) => { r.querySelector('i').style.width = '0%'; r.querySelector('b').textContent = '0.00'; r.classList.add('off'); });
      [...$('ss-rew').querySelectorAll('.rw-row[data-k]')].forEach((r) => { r.querySelector('i').style.width = '0%'; r.querySelector('b').textContent = '0.000'; r.classList.add('off'); });
      $('ss-rew-total').textContent = '0.000';
      $('ss-flows').textContent = '';
      return;
    }
    const x = Ls.st[home.id];
    const o = x.obs;
    const rows = [
      ['demand', `${kw(x.d).toFixed(1)} kW${x.lying ? ` <span class="lie">says ${kw(x.dRep).toFixed(1)}</span>` : ''}`],
      ['solar', `${kw(o.s).toFixed(1)} kW`],
      ['battery', home.cap ? `${Math.round(o.soc * 100)}%` : '–1 (none)'],
      ['grid price', `${cents(o.pg)}/kWh`],
      ['peer price', `${cents(o.pp)}/kWh`],
      ['neighbors\' demand', `${kw(o.Do).toFixed(1)} kW`],
      ['neighbors\' solar', `${kw(o.So).toFixed(1)} kW`],
      ['hour', o.hour.toFixed(2)],
    ];
    const html = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    if (dl.innerHTML !== html) dl.innerHTML = html;
    [...$('ss-acts').children].forEach((r, i) => {
      const v = x.a[i];
      r.querySelector('i').style.width = `${Math.round(v * 100)}%`;
      r.querySelector('b').textContent = v.toFixed(2);
      r.classList.toggle('off', v < 0.005);
    });
    const flows = [];
    if (x.dis > 0.005) flows.push(`battery → home ${kw(x.dis).toFixed(1)}`);
    if (x.ch > 0.005) flows.push(`into battery ${kw(x.ch).toFixed(1)}`);
    if (x.sold > 0.005) flows.push(`sold ${kw(x.sold).toFixed(1)}`);
    if (x.bought > 0.005) flows.push(`bought ${kw(x.bought).toFixed(1)}`);
    if ((x.sentMM || 0) > 0.005) flows.push(`to other clusters ${kw(x.sentMM).toFixed(1)}`);
    if ((x.gotMM || 0) > 0.005) flows.push(`from other clusters ${kw(x.gotMM).toFixed(1)}`);
    if (x.imp > 0.005) flows.push(`grid → ${kw(x.imp).toFixed(1)}`);
    if (x.exp > 0.005) flows.push(`→ grid ${kw(x.exp).toFixed(1)}`);
    const ft = flows.length ? `this step, kW: ${flows.join(' · ')}` : 'this step: nothing to move';
    if ($('ss-flows').textContent !== ft) $('ss-flows').textContent = ft;
    const terms = x.reward;
    const scale = Math.max(0.15, ...Object.values(terms).map((v) => Math.abs(v)));
    [...$('ss-rew').querySelectorAll('.rw-row[data-k]')].forEach((r) => {
      const v = terms[r.dataset.k];
      const i = r.querySelector('i');
      const wpc = (50 * Math.abs(v)) / scale;
      i.style.width = `${wpc}%`;
      i.style.left = v >= 0 ? '50%' : `${50 - wpc}%`;
      i.className = v >= 0 ? 'pos' : 'neg';
      r.querySelector('b').textContent = (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(3);
      r.classList.toggle('off', Math.abs(v) < 5e-4);
    });
    $('ss-rew-total').textContent = (x.rewardTotal >= 0 ? '+' : '−') + Math.abs(x.rewardTotal).toFixed(3);
  }

  function priceCurve(L, pg, fit) {
    const pw = L < 0 ? -Math.pow(-L, P.K) : Math.pow(L, P.K);
    return clamp(0.8 * pg + 0.2 * fit + (4 / 3) * (pg - fit) * Math.atan(pw), fit, pg);
  }
  function renderPrice() {
    const cv = $('ss-price');
    const { ctx, w, h } = sizeCanvas(cv, 168);
    const Ls = lastStep();
    const pg = Ls ? Ls.pg : tariff().price(0);
    const fit = Ls ? Ls.fit : tariff().fit;
    const padL = 8;
    const padR = 8;
    const padT = 20;
    const padB = 30;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    const XR = 2;
    const X = (v) => padL + ((clamp(v, -XR, XR) + XR) / (2 * XR)) * pw;
    const Y = (p) => padT + ph - ((p - fit) / (pg - fit + 1e-9)) * ph;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(255,250,240,.35)';
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, Y(pg)); ctx.lineTo(w - padR, Y(pg));
    ctx.moveTo(padL, Y(fit)); ctx.lineTo(w - padR, Y(fit));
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
    ctx.fillText(`feed-in ${cents(fit)}`, w - padR, Y(fit) + 3);
    ctx.textAlign = 'left';
    ctx.fillText('← more surplus', padL, h - 12);
    ctx.textAlign = 'right';
    ctx.fillText('more shortfall →', w - padR, h - 12);
    ctx.strokeStyle = '#d8a33f';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    for (let i = 0; i <= 80; i++) {
      const v = -XR + (2 * XR * i) / 80;
      const px = X(v);
      const py = Y(priceCurve(v, pg, fit));
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    }
    ctx.stroke();
    if (!Ls) return;
    const pos = (shortV, surV) => {
      const v = Math.log((shortV + P.EPS) / (surV + P.EPS));
      return { px: X(v), py: Y(Core.peerPrice(shortV, surV, pg, fit)) };
    };
    const dots = Ls.cl.map((c, k) => ({ ...pos(c.shortRep, c.surRep), k }));
    // dots that land on top of each other slide sideways along the flat part of the curve
    const placed = [];
    dots.forEach((d) => {
      const dir = d.px > w / 2 ? -1 : 1;
      let x = d.px;
      for (let guard = 0; guard < 6 && placed.some((q) => Math.abs(q.x - x) < 16 && Math.abs(q.py - d.py) < 14); guard++) x += 17 * dir;
      d.x = x;
      placed.push(d);
    });
    Ls.cl.forEach((c, k) => {
      if (Math.abs(c.price - c.priceHonest) > 1e-6) {
        const g = pos(c.shortTrue, c.surTrue);
        ctx.strokeStyle = '#e39a7f';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([2, 2]);
        ctx.beginPath(); ctx.arc(g.px, g.py, 7, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(g.px, g.py); ctx.lineTo(dots[k].x, dots[k].py); ctx.stroke();
        ctx.setLineDash([]);
      }
    });
    dots.forEach((d) => {
      ctx.fillStyle = TINT[d.k % TINT.length];
      ctx.strokeStyle = '#fffaf2';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(d.x, d.py, 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = INK;
      ctx.font = '700 10px "DM Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(sim.clusters[d.k].name, d.x, d.py + 0.5);
    });
  }
  function renderPriceText() {
    const Ls = lastStep();
    const el = $('ss-price-t');
    if (!Ls) { if (el.textContent !== 'Prices appear once the day starts.') el.textContent = 'Prices appear once the day starts.'; return; }
    let html = Ls.cl.map((c, k) => `${sim.clusters[k].name} <b>${cents(c.price)}</b>`).join(' · ');
    const lied = Ls.cl.findIndex((c) => Math.abs(c.price - c.priceHonest) > 1e-6);
    if (lied >= 0) {
      const sum = (f) => Ls.cl.reduce((a, c) => a + f(c), 0);
      const fh = Core.peerPrice(sum((c) => c.shortTrue), sum((c) => c.surTrue), Ls.pg, Ls.fit);
      const fr = Core.peerPrice(sum((c) => c.shortRep), sum((c) => c.surRep), Ls.pg, Ls.fit);
      html += `<br><span class="lie">${sim.clusters[lied].name} would be ${cents(Ls.cl[lied].priceHonest)} without the false report.</span> `;
      html += Math.abs(fr - fh) < 0.0005
        ? `In one market of all 12 homes, the price would stay at ${cents(fh)}.`
        : `In one market of all 12 homes, the same lie would move everyone's price from ${cents(fh)} to ${cents(fr)}.`;
    }
    if (el.innerHTML !== html) el.innerHTML = html;
  }
  function renderMM() {
    const Ls = lastStep();
    [...$('ss-mmrows').children].forEach((r, k) => {
      const e = Ls ? Ls.mm.pe[k] : 0;
      const m = Ls ? Ls.mm.pi[k] : 0;
      r.querySelector('.mm-exp i').style.width = `${Math.round((100 * e) / P.M_MAX)}%`;
      r.querySelector('.mm-imp i').style.width = `${Math.round((100 * m) / P.M_MAX)}%`;
      const n = Ls ? Ls.mm.net[k] : 0;
      r.querySelector('.mm-net').textContent = Math.abs(n) > 0.004 ? `${n > 0 ? '+' : '−'}${kw(Math.abs(n)).toFixed(1)}` : '';
    });
    const el = $('ss-mm-t');
    let txt;
    if (!Ls) txt = 'Waiting for the first step.';
    else {
      const moves = Ls.flows.mm.filter((f) => f.kwh > 0.004).map((f) => `${sim.clusters[f.from].name} → ${sim.clusters[f.to].name} ${kw(f.kwh).toFixed(1)} kW`);
      if (moves.length) txt = `moved ${moves.join(', ')}`;
      else if (!Ls.cl.some((c) => c.expCap > 0.004)) txt = 'no cluster has anything left over to send';
      else if (!Ls.cl.some((c) => c.impCap > 0.004)) txt = 'every cluster has what it needs: leftover solar goes to the grid';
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
    $('ss-bars').innerHTML = T.methods.map((m, i) => `<div class="tb-row${m === 'SolarSys' ? ' me' : ''}"><span>${m}</span><span class="tb-bar"><i style="width:${(100 * vals[i]) / max}%"></i></span><b>${fmtHours(vals[i])}</b></div>`).join('');
    [...root.querySelectorAll('.ss-scale button')].forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.n) === tableSize)));
    const fastest = T.methods[vals.indexOf(Math.min(...vals))];
    $('ss-bars-note').textContent = fastest === 'SolarSys'
      ? `SolarSys is the fastest here, ${(vals[1] / vals[4]).toFixed(1)}× faster than MAPPO.`
      : `With ${tableSize} homes ${fastest} is slightly faster; from 100 homes on, SolarSys is the fastest.`;
  }
  function renderButtons() {
    $('ss-play').textContent = userPaused ? 'Play' : 'Pause';
    $('ss-speed').textContent = `Speed ${SPEEDS[speedIdx]}×`;
    $('ss-cloud').setAttribute('aria-pressed', String(sim.cond.cloudy));
    $('ss-liar').setAttribute('aria-pressed', String(sim.cond.liar));
    $('ss-liar').textContent = `${liarLabel()} lies about its demand`;
    root.querySelectorAll('.ss-tariff button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.t === sim.cond.tariff)));
  }
  function renderClock() {
    const T = tariff();
    const pg = lastStep() ? sim.last.pg : T.price(0);
    $('ss-clock').textContent = `Day ${sim.day} · ${fmtClock(Math.max(0, shownT()))}`;
    $('ss-cond').textContent = `${sim.cond.cloudy ? '☁ cloudy' : '☀ sunny'} · ${T.name} · grid ${cents(pg)}`;
  }
  function renderStep() {
    renderClock();
    renderCaption();
    renderDays();
    renderChart();
    renderScore();
    renderInspector();
    renderPrice();
    renderPriceText();
    renderMM();
    renderButtons();
  }

  // ---------- running the days ----------
  function applyStoryDay() {
    const d = STORY[storyDay];
    sim.cond.cloudy = d.cloudy;
    sim.cond.tariff = 'colorado';
    sim.cond.liar = storyLiar(sim.t);
  }
  function computeShadow() {
    // the same day 3, from the same start, with no lie (for the closing numbers)
    honestDay3 = null;
    try {
      const sh = JSON.parse(JSON.stringify({ ...sim, last: null }));
      sh.cond = { ...sim.cond, liar: false };
      for (let k = 0; k < P.STEPS; k++) Core.step(sh);
      honestDay3 = Core.daySummary(sh);
    } catch (e) { honestDay3 = null; }
  }
  function restart() {
    sim = Core.createSim(SEED);
    sim.mode = 'story';
    storyDay = 0;
    applyStoryDay();
    holdUntil = 0;
    holdAction = null;
    beatKey = '';
    honestDay3 = null;
    acc = 0;
    particles = [];
    spawnAcc = {};
    activeFlows = [];
    layout = null;
    introStart = reduceMotion ? 0 : performance.now();
    userPicked = false;
    selected = labelToId('A1');
    buildBrain();
  }
  function nextDay() {
    if (sim.days.length && sim.days[sim.days.length - 1].day === sim.day) sim.days.pop();
    Core.endDay(sim);
    if (sim.mode === 'story' && storyDay < STORY.length - 1) {
      storyDay += 1;
      applyStoryDay();
      if (storyDay === STORY.length - 1) computeShadow();
    }
    beatKey = '';
    activeFlows = flowPaths();
  }
  function finishDay(now) {
    if (sim.mode === 'story') {
      if (holdUntil) return;
      sim.days.push(Core.daySummary(sim)); // shown while the day's last beat holds
      const final = storyDay === STORY.length - 1;
      holdUntil = now + (final ? FINAL_HOLD_MS : DAY_HOLD_MS);
      holdAction = final ? 'restart' : 'next';
    } else {
      nextDay();
    }
  }
  function endHold() {
    const act = holdAction;
    holdUntil = 0;
    holdAction = null;
    if (act === 'restart') restart(); else nextDay();
  }
  function stepOnce() {
    if (sim.mode === 'story') sim.cond.liar = storyLiar(sim.t);
    Core.step(sim);
  }
  function stepsPerSec() {
    const h = Core.hourOf(sim.t);
    let r = 1.5;
    if (h < 6 || h >= 22) r = 4;
    else if (h >= 15 && h < 21) r = 1.1;
    if (sim.mode === 'story') {
      if (storyDay === 1) r *= 1.8;
      if (storyDay === 2 && (sim.t < LIE[0] - 6 || sim.t > LIE[1] + 6)) r *= 1.8;
    }
    return r * SPEEDS[speedIdx];
  }
  function tick(now) {
    if (holdUntil) {
      if (now < holdUntil) return false;
      endHold();
      return true;
    }
    if (inIntro() && now - introStart < INTRO_MS) return false;
    stepOnce();
    activeFlows = flowPaths();
    if (sim.t >= P.STEPS) finishDay(now);
    return true;
  }
  function frame(now) {
    if (!running) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    acc += dt * stepsPerSec();
    if (inIntro() && now - introStart < INTRO_MS) acc = 0;
    let changed = false;
    let n = 0;
    while (acc >= 1 && n < 8) {
      changed = tick(now) || changed;
      acc -= 1;
      n += 1;
      if (holdUntil && now < holdUntil) { acc = 0; break; }
    }
    if (changed) renderStep();
    updateParticles(dt);
    renderScene(now);
    requestAnimationFrame(frame);
  }
  function start() {
    if (running || userPaused || !visible || document.hidden) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(frame);
  }
  function stop() { running = false; }

  // ---------- controls ----------
  function redraw() { renderStep(); renderScene(performance.now()); }
  function toFree() {
    introStart = 0;
    if (sim.mode === 'free') return;
    sim.mode = 'free';
    if (holdUntil) { holdUntil = 0; holdAction = null; nextDay(); }
  }
  $('ss-play').addEventListener('click', () => {
    userPaused = !userPaused;
    if (userPaused) stop(); else start();
    renderButtons();
  });
  $('ss-speed').addEventListener('click', () => { speedIdx = (speedIdx + 1) % SPEEDS.length; renderButtons(); });
  $('ss-restart').addEventListener('click', () => { restart(); redraw(); if (!userPaused) start(); });
  $('ss-skip').addEventListener('click', () => {
    if (holdUntil) {
      endHold();
    } else {
      introStart = 0;
      // run until the next beat's step is on screen (or to the end of the day)
      let target = P.STEPS;
      if (sim.mode === 'story') {
        const st = shownT();
        const nb = STORY[storyDay].beats.find((b) => b.at > st);
        target = nb ? nb.at + 1 : P.STEPS;
      }
      while (sim.t < Math.min(target, P.STEPS)) stepOnce();
      if (sim.t >= P.STEPS) finishDay(performance.now());
    }
    activeFlows = flowPaths();
    particles = [];
    acc = 0;
    redraw();
  });
  $('ss-cloud').addEventListener('click', () => {
    const was = sim.cond.cloudy;
    toFree();
    sim.cond.cloudy = !was;
    redraw();
  });
  $('ss-liar').addEventListener('click', () => {
    const was = sim.cond.liar;
    toFree();
    sim.cond.liar = !was;
    redraw();
  });
  root.querySelectorAll('.ss-tariff button').forEach((b) => b.addEventListener('click', () => {
    toFree();
    sim.cond.tariff = b.dataset.t;
    redraw();
  }));
  function pick(id, byUser) {
    selected = id;
    if (byUser) userPicked = true;
    renderInspector();
    renderScene(performance.now());
  }
  const labelOrder = () => sorted(sim.homes).map((h) => h.id);
  $('ss-prev').addEventListener('click', () => { const o = labelOrder(); pick(o[(o.indexOf(selected) + o.length - 1) % o.length], true); });
  $('ss-next').addEventListener('click', () => { const o = labelOrder(); pick(o[(o.indexOf(selected) + 1) % o.length], true); });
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
  root.querySelectorAll('.ss-scale button').forEach((b) => b.addEventListener('click', () => { tableSize = Number(b.dataset.n); renderTable(); }));

  // ---------- start ----------
  buildDots();
  buildBrain();
  renderTable();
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
    // the demo is taller than most screens, so "visible" means enough of it on screen, not a share of it
    const io = new IntersectionObserver(([en]) => {
      const was = visible;
      visible = en.isIntersecting && en.intersectionRect.height >= Math.min(160, window.innerHeight * 0.2);
      if (visible && !was && sim.mode === 'story' && storyDay === 0 && sim.t === 0 && !reduceMotion) introStart = performance.now();
      if (visible) start(); else stop();
    }, { threshold: [0, 0.01, 0.02, 0.04, 0.06, 0.08, 0.1, 0.15, 0.2, 0.3] });
    io.observe(root);
  }
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => redraw());

  applyStoryDay();
  if (reduceMotion) {
    while (sim.t <= 72) stepOnce();
    activeFlows = flowPaths();
    userPaused = true;
    redraw();
  } else {
    introStart = visible ? performance.now() : 0;
    redraw();
    start();
  }

  // small hook for testing in a headless browser
  window.__solarsysDemo = {
    get sim() { return sim; },
    get storyDay() { return storyDay; },
    get honestDay3() { return honestDay3; },
    advance(n) {
      introStart = 0;
      for (let i = 0; i < n; i++) {
        if (holdUntil) break;
        stepOnce();
        if (sim.t >= P.STEPS) {
          if (sim.mode === 'story' && storyDay === STORY.length - 1) { finishDay(performance.now()); break; }
          nextDay();
        }
      }
      activeFlows = flowPaths();
      for (let k = 0; k < 90; k++) updateParticles(1 / 30);
      redraw();
    },
    pause() { userPaused = true; stop(); renderButtons(); },
    select(label) { pick(labelToId(label), true); },
    get debug() { return { particles: particles.length, flows: activeFlows.length, layout: !!layout, t: sim.t, day: sim.day, hold: !!holdUntil, running, visible, userPaused, holdLeft: holdUntil ? Math.round(holdUntil - performance.now()) : 0 }; },
  };
})();
