/* =========================================================
   DARPAN live demo: UI for darpan-core.js
   ========================================================= */
(() => {
  const root = document.getElementById('darpan-demo');
  const Core = window.DarpanCore;
  if (!root || !Core) return;

  const P = Core.P;
  const STORY = Core.STORY;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (id) => document.getElementById(id);
  const SEED = 7;
  const STEPS_PER_SEC = 8;
  const SPEEDS = [1, 2, 4];
  const WINDOW_STEPS = 132; // 11 hours on the charts
  // mid tones: they have to read on the light chart and on the dark panel (text on them is ink)
  const AD_COLORS = ['#9aa851', '#5fae92', '#7c9cbb', '#d47e5c', '#d6a849', '#c58c9a'];
  const INK = '#2b2620';

  const BEATS = [
    {
      at: 0, title: 'Normal day',
      text: 'Both copies keep the rooms at 21 °C. Nothing unexpected happens, so DARPAN does nothing.',
    },
    {
      at: 12, title: "Room 1's heater gets weak",
      text: "It now gives half the heat it is asked for. The frozen controller can't tell, so room 1 gets colder. DARPAN sees an error that the heater could fix. Once it has lasted 24 steps (2 hours), DARPAN opens adapter A1 and learns a small correction.",
    },
    {
      at: 66, title: 'A window opens in room 2',
      text: 'Room 2 loses heat faster than predicted, but no heater setting caused it, so the filter drops this error. DARPAN keeps using A1 and opens nothing new. The same rule fed with the raw error opens a new adapter here.',
    },
    {
      at: 114, title: 'A cold front arrives',
      text: 'Outside falls 8 °C below the forecast. The heaters did not cause this error either, so the filter drops it. The frozen controller already reacts to the outdoor temperature on its own.',
    },
    {
      at: 156, title: 'Heater 1 is repaired',
      text: "Now A1's extra heat is too much and room 1 runs warm. That error points the other way, a new pattern, so after 24 steps DARPAN opens adapter A2.",
    },
    {
      at: 204, title: 'Heater 1 gets weak again',
      text: "The error points the same way as A1's stored signature, so DARPAN switches straight back to A1. No 2-hour wait this time, and nothing to relearn.",
    },
  ];

  // ---------- state ----------
  let sim = Core.createSim(SEED);
  let speedIdx = 0;
  let userPaused = false;
  let visible = true;
  let running = false;
  let acc = 0;
  let last = 0;
  let holdUntil = 0;
  let beatIdx = -1;
  let libKey = '';

  // ---------- helpers ----------
  const fmtTime = (t) => {
    const mins = t * P.STEP_MIN;
    const day = Math.floor(mins / 1440) + 1;
    const hh = String(Math.floor((mins % 1440) / 60)).padStart(2, '0');
    const mm = String(mins % 60).padStart(2, '0');
    return { day, clock: `${hh}:${mm}` };
  };
  const signed = (v, d = 2) => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d);
  const outOfBand = (v) => Math.abs(v - P.T_SET) > P.BAND;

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

  // ---------- caption ----------
  function currentBeat() {
    let k = 0;
    BEATS.forEach((b, i) => { if (sim.t >= b.at) k = i; });
    return k;
  }
  function renderCaption() {
    const title = $('dm-title');
    const text = $('dm-text');
    const dots = [...$('dm-dots').children];
    if (holdUntil) {
      title.textContent = 'End of the day';
      text.textContent = 'Starting over in a moment. You can also break things yourself with the buttons below.';
      dots.forEach((d) => { d.className = 'done'; });
      beatIdx = -2;
      return;
    }
    if (sim.mode === 'free') {
      const parts = [];
      if (sim.cond.weak1) parts.push("Heater 1 is weak (a fault DARPAN should learn from).");
      if (sim.cond.window2) parts.push('Window 2 is open (outside the controller, should be filtered).');
      if (sim.frontTarget !== 0 || sim.frontActive) parts.push(sim.frontActive ? 'The outdoor temperature is moving away from the forecast.' : 'It is colder than forecast, but steady now.');
      if (!parts.length) parts.push('Everything is back to normal.');
      const t = 'Free play';
      if (title.textContent !== t) title.textContent = t;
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
      text.textContent = BEATS[k].text;
      dots.forEach((d, i) => { d.className = i < k ? 'done' : i === k ? 'now' : ''; });
    }
  }

  // ---------- house ----------
  function renderHouse() {
    const Tf = sim.T.frozen;
    const Td = sim.T.darpan;
    const setT = (id, v) => {
      const el = $(id);
      el.textContent = `${v.toFixed(1)}°`;
      el.classList.toggle('bad', outOfBand(v));
    };
    setT('dm-t1f', Tf[0]); setT('dm-t1d', Td[0]);
    setT('dm-t2f', Tf[1]); setT('dm-t2d', Td[1]);

    const weak = sim.cond.weak1;
    $('dm-h1').textContent = weak ? `heater ${Math.round(P.G_WEAK * 100)}%` : 'heater 100%';
    $('dm-h1').classList.toggle('weak', weak);
    $('dm-rad1').classList.toggle('weak', weak);

    // radiator glow = heat actually delivered (a weak heater delivers half)
    const a = sim.last ? sim.last.a : [0.3, 0.3];
    const glow = (v) => String(0.08 + 0.92 * Math.max(0, Math.min(1, v * 1.5)));
    $('dm-fill1').style.opacity = glow(a[0] * (weak ? P.G_WEAK : 1));
    $('dm-fill2').style.opacity = glow(a[1]);

    const open = sim.cond.window2;
    $('dm-win-open').style.display = open ? '' : 'none';
    $('dm-win-label').textContent = open ? 'window open' : 'window';
    $('dm-win-label').classList.toggle('alert', open);

    const Tout = sim.Tout;
    $('dm-tout').textContent = `${Tout.toFixed(1)} °C`;
    const merc = $('dm-merc');
    const hMerc = Math.max(6, Math.min(60, ((Tout + 10) / 25) * 56));
    merc.setAttribute('y', String(148 - hMerc));
    merc.setAttribute('height', String(hMerc));
    merc.classList.toggle('cold', Tout < 3);
    const dev = sim.frontDev;
    const below = dev < -0.5;
    $('dm-dev1').textContent = below ? `${(-dev).toFixed(1)}° colder` : 'as forecast';
    $('dm-dev2').textContent = below ? 'than forecast' : '';
    $('dm-dev').classList.toggle('alert', below);
    $('dm-out-m').innerHTML = `Outside ${Tout.toFixed(1)} °C · ${below ? `<b>${(-dev).toFixed(1)}° colder than forecast</b>` : 'as forecast'}${open ? ' · <b>window 2 open</b>' : ''}`;
    const cold = dev < -1;
    $('dm-cloud').style.display = cold ? '' : 'none';
    $('dm-sun').style.display = cold ? 'none' : '';
  }

  function layoutHouse() {
    const house = $('dm-house');
    const narrow = house.clientWidth < 470;
    root.classList.toggle('narrow', narrow);
    const vb = narrow ? '18 10 392 156' : '0 0 560 176';
    if (house.getAttribute('viewBox') !== vb) house.setAttribute('viewBox', vb);
  }

  // ---------- chart ----------
  const chart = $('dm-chart');
  function renderChart() {
    const { ctx, w, h } = sizeCanvas(chart);
    ctx.clearRect(0, 0, w, h);
    const padL = 54, padR = 10;
    const x0 = padL, x1 = w - padR;
    const tNow = sim.t;
    const tStart = tNow - WINDOW_STEPS;
    const X = (t) => x0 + ((x1 - x0) * (t - tStart)) / WINDOW_STEPS;
    const tr = sim.trace.filter((p) => p.t >= tStart);

    ctx.font = '500 10.5px "JetBrains Mono", ui-monospace, monospace';
    ctx.textBaseline = 'middle';

    // event lanes
    const lanes = [
      { y: 6, label: 'heater', items: [['weak1', '#b9573a']] },
      { y: 22, label: 'outside', items: [['window2', '#4b6d8c'], ['front', '#8fa3b8']] },
    ];
    lanes.forEach((ln) => {
      ctx.fillStyle = 'rgba(43, 38, 32,.06)';
      ctx.fillRect(x0, ln.y, x1 - x0, 11);
      ctx.fillStyle = '#6b6153';
      ctx.textAlign = 'right';
      ctx.fillText(ln.label, x0 - 8, ln.y + 6);
      ln.items.forEach(([key, col]) => {
        ctx.fillStyle = col;
        tr.forEach((p) => {
          if (p[key]) ctx.fillRect(X(p.t - 1), ln.y, Math.max(1, X(p.t) - X(p.t - 1)) + 0.5, 11);
        });
      });
    });

    // room charts
    const yMin = 18.9, yMax = 22.1;
    const rooms = [{ i: 0, y0: 46, hh: 92, name: 'Room 1' }, { i: 1, y0: 150, hh: 92, name: 'Room 2' }];
    rooms.forEach((rm) => {
      const Y = (v) => rm.y0 + (rm.hh * (yMax - v)) / (yMax - yMin);
      ctx.fillStyle = '#fdf9f1';
      ctx.fillRect(x0, rm.y0, x1 - x0, rm.hh);
      ctx.strokeStyle = 'rgba(43, 38, 32,.18)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x0 + 0.5, rm.y0 + 0.5, x1 - x0 - 1, rm.hh - 1);
      // comfort band and target
      ctx.fillStyle = 'rgba(62, 127, 105,.16)';
      ctx.fillRect(x0, Y(P.T_SET + P.BAND), x1 - x0, Y(P.T_SET - P.BAND) - Y(P.T_SET + P.BAND));
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = 'rgba(62, 127, 105,.9)';
      ctx.beginPath(); ctx.moveTo(x0, Y(P.T_SET)); ctx.lineTo(x1, Y(P.T_SET)); ctx.stroke();
      ctx.setLineDash([]);
      // y labels
      ctx.fillStyle = '#6b6153';
      ctx.textAlign = 'right';
      [19, 20, 21, 22].forEach((v) => ctx.fillText(`${v}°`, x0 - 8, Y(v)));
      // room name
      ctx.fillStyle = INK;
      ctx.textAlign = 'left';
      ctx.font = '700 12px "DM Sans", system-ui, sans-serif';
      ctx.fillText(rm.name, x0 + 8, rm.y0 + 11);
      ctx.font = '500 10.5px "JetBrains Mono", ui-monospace, monospace';

      // lines: frozen (dashed grey), DARPAN (grape)
      const drawLine = (key, color, width, dash) => {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, rm.y0, x1 - x0, rm.hh);
        ctx.clip();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.lineJoin = 'round';
        ctx.setLineDash(dash);
        ctx.beginPath();
        let started = false;
        if (tr.length && tr[0].t > tStart + 1 && tr[0].t <= 2) {
          // before the day started the rooms were sitting at the setpoint
          ctx.moveTo(x0, Y(P.T_SET));
          ctx.lineTo(X(0), Y(P.T_SET));
          started = true;
        }
        tr.forEach((p) => {
          const v = Math.max(yMin - 0.3, Math.min(yMax + 0.3, p[key][rm.i]));
          if (!started) { ctx.moveTo(X(p.t), Y(v)); started = true; } else ctx.lineTo(X(p.t), Y(v));
        });
        ctx.stroke();
        ctx.restore();
      };
      drawLine('Td', '#5c6b30', 2.6, []);
      drawLine('Tf', '#9a907e', 2, [6, 4]);

      // adapter events on room 1
      if (rm.i === 0) {
        sim.events.filter((ev) => ev.t >= tStart).forEach((ev) => {
          const x = X(ev.t);
          const col = AD_COLORS[ev.idx % AD_COLORS.length];
          ctx.strokeStyle = col;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([2, 3]);
          ctx.beginPath(); ctx.moveTo(x, rm.y0 + 16); ctx.lineTo(x, rm.y0 + rm.hh); ctx.stroke();
          ctx.setLineDash([]);
          const label = `A${ev.idx + 1} ${ev.type === 'create' ? 'new' : 'reused'}`;
          ctx.font = '700 10.5px "JetBrains Mono", ui-monospace, monospace';
          const tw = ctx.measureText(label).width + 10;
          const bx = Math.min(Math.max(x - tw / 2, x0 + 60), x1 - tw);
          ctx.fillStyle = col;
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(bx, rm.y0 + 3, tw, 15, 7); else ctx.rect(bx, rm.y0 + 3, tw, 15);
          ctx.fill();
          ctx.fillStyle = INK;
          ctx.textAlign = 'left';
          ctx.fillText(label, bx + 5, rm.y0 + 11);
          ctx.font = '500 10.5px "JetBrains Mono", ui-monospace, monospace';
        });
      }
    });

    // time axis
    ctx.fillStyle = '#6b6153';
    ctx.textAlign = 'center';
    const first = Math.ceil(Math.max(tStart, 0) / 24) * 24;
    for (let t = first; t <= tNow; t += 24) {
      const { clock } = fmtTime(t);
      ctx.fillText(clock, X(t), 254);
    }
  }

  // ---------- score ----------
  function renderScore() {
    const pf = sim.pen.frozen;
    const pd = sim.pen.darpan;
    const max = Math.max(pf, pd, 1);
    $('dm-pf').style.width = `${(pf / max) * 100}%`;
    $('dm-pd').style.width = `${(pd / max) * 100}%`;
    $('dm-pf-v').textContent = pf.toFixed(1);
    $('dm-pd-v').textContent = pd.toFixed(1);
    const rec = Core.recovery(sim);
    $('dm-rec').textContent = rec === null ? '–' : `${Math.round(rec)}%`;
  }

  // ---------- inside DARPAN ----------
  const resRows = [...root.querySelectorAll('.res-row[data-dim]')];
  const compass = $('dm-compass');

  function renderResiduals() {
    const L = sim.last;
    resRows.forEach((row) => {
      const i = +row.dataset.dim;
      const e = L ? L.e[i] : 0;
      const p = L ? L.p[i] : 0;
      const keep = L ? L.m[i] === 1 : false;
      const scale = i === 2 ? 0.45 : 0.3;
      const frac = Math.max(-1, Math.min(1, e / scale));
      const bar = row.querySelector('.dbar i');
      bar.style.left = `${50 + Math.min(0, frac) * 50}%`;
      bar.style.width = `${Math.abs(frac) * 50}%`;
      bar.classList.toggle('kept', keep);
      row.querySelector('.dbar em').textContent = `${signed(e)} °C`;
      const pill = row.querySelector('.fpill');
      pill.textContent = `${p.toFixed(2)} ${keep ? 'keep' : 'drop'}`;
      pill.classList.toggle('keep', keep);
    });
  }

  function drawArrow(ctx, x0, y0, x1, y1, color, width, head) {
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    const ang = Math.atan2(y1 - y0, x1 - x0);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - head * Math.cos(ang - 0.45), y1 - head * Math.sin(ang - 0.45));
    ctx.lineTo(x1 - head * Math.cos(ang + 0.45), y1 - head * Math.sin(ang + 0.45));
    ctx.closePath();
    ctx.fill();
  }

  function renderCompass() {
    const { ctx, w, h } = sizeCanvas(compass, compass.clientWidth);
    ctx.clearRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2, R = w * 0.38;
    const L = sim.last;
    const route = L ? L.route : { status: 'quiet', best: -1, sim: null };

    ctx.fillStyle = 'rgba(255, 250, 240,.05)';
    ctx.strokeStyle = 'rgba(255, 250, 240,.28)';
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.setLineDash([2, 4]);
    ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(233, 228, 212,.7)';
    ctx.font = '500 9.5px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('room 2 error ↑', cx, cy - R - 10);
    ctx.fillText('room 1 error →', cx, cy + R + 11);
    ctx.fillText('−', cx - R + 9, cy - 8);
    ctx.fillText('+', cx + R - 9, cy - 8);

    const dir = (z) => {
      const n = Math.hypot(z[0], z[1]) || 1;
      return [z[0] / n, -z[1] / n];
    };
    // cone around the closest adapter
    if (route.best >= 0 && route.status !== 'quiet' && sim.lib[route.best]) {
      const d = dir(sim.lib[route.best].z);
      const a = Math.atan2(d[1], d[0]);
      const half = Math.acos(P.TAU);
      ctx.fillStyle = route.status === 'match' ? 'rgba(62, 127, 105,.28)' : 'rgba(185, 87, 58,.18)';
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a - half, a + half); ctx.closePath(); ctx.fill();
    }
    // stored signatures
    sim.lib.forEach((ad, i) => {
      const d = dir(ad.z);
      const col = AD_COLORS[i % AD_COLORS.length];
      drawArrow(ctx, cx, cy, cx + d[0] * R, cy + d[1] * R, col, 2.4, 8);
      ctx.fillStyle = col;
      ctx.font = '700 11px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText(`A${i + 1}`, cx + d[0] * (R + 13), cy + d[1] * (R + 13));
    });
    // current signature
    const z = L ? L.z : [0, 0, 0];
    const mag = Math.hypot(z[0], z[1]);
    if (!L || mag < P.Z_MIN) {
      ctx.fillStyle = '#fffaf2';
      ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2); ctx.fill();
    } else {
      const d = dir(z);
      const len = R * Math.min(0.95, 0.35 + mag / 10);
      drawArrow(ctx, cx, cy, cx + d[0] * len, cy + d[1] * len, '#fffaf2', 3.2, 10);
    }
  }

  function renderSignature() {
    const L = sim.last;
    const st = $('dm-sig');
    const route = L ? L.route : { status: 'quiet' };
    const cur = sim.sel >= 0 ? `A${sim.sel + 1}` : 'no adapter (frozen controller only)';
    let html;
    if (!L || route.status === 'quiet') {
      html = `Nothing persistent. Keeping <b>${cur}</b>.`;
    } else if (route.status === 'match') {
      html = `Matches <b>A${route.best + 1}</b> (cos ${route.sim.toFixed(2)} ≥ ${P.TAU}). Using it.`;
    } else if (route.status === 'create') {
      html = `No match for 24 steps. <b>Opened A${sim.lib.length}</b>.`;
    } else if (sim.lib.length) {
      html = `No match. Closest is <b>A${route.best + 1}</b> at cos ${route.sim.toFixed(2)}, below ${P.TAU}.`;
    } else {
      html = 'A persistent error, and no adapter yet.';
    }
    if (st.innerHTML !== html) st.innerHTML = html;
    const n = sim.rt.noMatch;
    $('dm-create').style.width = `${(n / P.K_CREATE) * 100}%`;
    $('dm-create-t').textContent = n > 0 ? `${n} / ${P.K_CREATE} steps without a match` : `new adapter after ${P.K_CREATE} steps without a match`;
  }

  function renderLibrary() {
    const key = `${sim.lib.length}|${sim.sel}|${sim.lib.map((a) => a.uses).join(',')}`;
    if (key !== libKey) {
      libKey = key;
      const box = $('dm-lib');
      if (!sim.lib.length) {
        box.innerHTML = '<span class="lib-empty">empty, no adapters yet</span>';
      } else {
        box.innerHTML = sim.lib.map((ad, i) => {
          const col = AD_COLORS[i % AD_COLORS.length];
          const deg = (Math.atan2(-ad.z[1], ad.z[0]) * 180) / Math.PI;
          const made = fmtTime(ad.made).clock;
          return `<span class="ad${i === sim.sel ? ' on' : ''}" style="--c:${col}"><b class="ad-arrow" style="transform:rotate(${deg.toFixed(0)}deg)">➜</b>A${i + 1}<small>made ${made} · used ${ad.uses}×</small></span>`;
        }).join('');
      }
    }
    const L = sim.last;
    const fmt = (v) => v.toFixed(2);
    [0, 1].forEach((i) => {
      const el = $(`dm-act${i + 1}`);
      if (!L) return;
      const ab = L.ab[i], da = L.daUsed[i], a = L.a[i];
      el.innerHTML = `room ${i + 1} heater: ${fmt(ab)} frozen <span class="${Math.abs(da) > 0.005 ? 'hot' : ''}">${signed(da)} adapter</span> = ${fmt(a)}`;
    });
    const live = $('dm-learning');
    const st = L ? L.route.status : 'quiet';
    const liveText = sim.sel < 0 ? '✏️ no adapter yet'
      : st === 'nomatch' ? `⏸ A${sim.sel + 1} paused (no match)` : `✏️ A${sim.sel + 1} learning`;
    if (live.textContent !== liveText) live.textContent = liveText;
    $('dm-false-d').textContent = String(sim.falseCreates);
    $('dm-false-r').textContent = String(sim.raw.falseCreates);
  }

  function renderButtons() {
    const weak = $('dm-weak'), win = $('dm-window'), front = $('dm-front');
    weak.textContent = sim.cond.weak1 ? 'Repair heater 1' : 'Weaken heater 1';
    weak.setAttribute('aria-pressed', String(sim.cond.weak1));
    win.textContent = sim.cond.window2 ? 'Close window 2' : 'Open window 2';
    win.setAttribute('aria-pressed', String(sim.cond.window2));
    const frontOn = sim.mode === 'free' ? sim.frontTarget !== 0 : sim.frontDev < -P.FRONT_DROP / 2;
    front.textContent = frontOn ? 'End the cold front' : 'Cold front';
    front.setAttribute('aria-pressed', String(frontOn));
    $('dm-play').textContent = userPaused ? 'Play' : 'Pause';
    $('dm-speed').textContent = `Speed ${SPEEDS[speedIdx]}×`;
  }

  function renderClock() {
    const { day, clock } = fmtTime(sim.t);
    $('dm-clock').textContent = `Day ${day} · ${clock}`;
  }

  function render() {
    layoutHouse();
    renderClock();
    renderCaption();
    renderHouse();
    renderChart();
    renderScore();
    renderResiduals();
    renderCompass();
    renderSignature();
    renderLibrary();
    renderButtons();
  }

  // ---------- loop ----------
  function restart() {
    sim = Core.createSim(SEED);
    holdUntil = 0;
    beatIdx = -1;
    libKey = '';
    acc = 0;
  }

  function tick(now) {
    if (holdUntil) {
      if (now < holdUntil) return false;
      restart();
      return true;
    }
    Core.step(sim);
    if (sim.mode === 'story' && sim.t >= STORY.end) holdUntil = now + 2800;
    return true;
  }

  function frame(now) {
    if (!running) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    acc += dt * STEPS_PER_SEC * SPEEDS[speedIdx];
    let changed = false;
    let n = 0;
    while (acc >= 1 && n < 12) {
      changed = tick(now) || changed;
      acc -= 1;
      n += 1;
      if (holdUntil && now < holdUntil) { acc = 0; break; }
    }
    if (changed) render();
    else if (holdUntil) renderCaption();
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
  function toFree() {
    if (sim.mode === 'free') return;
    sim.mode = 'free';
    sim.frontTarget = sim.frontDev < -P.FRONT_DROP / 2 ? -P.FRONT_DROP : 0;
    holdUntil = 0;
  }
  $('dm-play').addEventListener('click', () => {
    userPaused = !userPaused;
    if (userPaused) stop(); else start();
    renderButtons();
  });
  $('dm-speed').addEventListener('click', () => {
    speedIdx = (speedIdx + 1) % SPEEDS.length;
    renderButtons();
  });
  $('dm-restart').addEventListener('click', () => {
    restart();
    render();
    if (!userPaused) start();
  });
  $('dm-weak').addEventListener('click', () => {
    toFree();
    sim.cond.weak1 = !sim.cond.weak1;
    render();
  });
  $('dm-window').addEventListener('click', () => {
    toFree();
    sim.cond.window2 = !sim.cond.window2;
    render();
  });
  $('dm-front').addEventListener('click', () => {
    toFree();
    sim.frontTarget = sim.frontTarget === 0 ? -P.FRONT_DROP : 0;
    render();
  });

  // ---------- start ----------
  if ('ResizeObserver' in window) {
    new ResizeObserver(() => { layoutHouse(); renderChart(); renderCompass(); }).observe(root);
  } else {
    window.addEventListener('resize', () => { layoutHouse(); renderChart(); renderCompass(); });
  }
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(([en]) => {
      visible = en.isIntersecting;
      if (visible) start(); else stop();
    }, { threshold: 0.15 });
    io.observe(root);
  }
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => render());

  if (reduceMotion) {
    // no autoplay: show a moment from the story (A1 is working, window 2 is open)
    while (sim.t < 96) Core.step(sim);
    userPaused = true;
    render();
  } else {
    render();
    start();
  }

  // small hook for testing in a headless browser
  window.__darpanDemo = {
    get sim() { return sim; },
    advance(n) { for (let i = 0; i < n; i++) { Core.step(sim); if (sim.mode === 'story' && sim.t >= STORY.end) break; } render(); },
    pause() { userPaused = true; stop(); renderButtons(); },
  };
})();
