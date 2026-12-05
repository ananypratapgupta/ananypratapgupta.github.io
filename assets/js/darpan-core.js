/* =========================================================
   DARPAN toy simulation (no DOM). Used by darpan-demo.js.

   A two-room building. Three copies run side by side with the same
   weather, window and noise:
     frozen - the frozen base policy alone
     darpan - the same frozen policy + DARPAN adapters
     ref - frozen policy with no heater fault (clean reference)

   DARPAN follows the NeurIPS 2026 paper (Sec. 3, Table 9):
     residual e = x(t+1) - F(x(t), a_base) (frozen predictor F)
     filter keep dim i if p_i > c_filter (here p_i comes straight
                from the simulator's counterfactuals; the paper trains a
                small network on the same kind of counterfactuals)
     signature z = mean of the last H filtered residuals
     routing cosine similarity to stored signatures; reuse the closest,
                create a new adapter only after K_create steps with
                similarity < tau to every stored signature
     action a = clip(a_base + A_j(x))
     update target y = x_hat - alpha*e, loss on kept dims through F,
                plus lambda*|da|^2, minibatches from the adapter's buffer
   ========================================================= */
(function (root) {
  'use strict';

  const P = {
    // DARPAN deployment settings (paper, Table 9)
    H: 12, TAU: 0.91, K_CREATE: 24, ALPHA: 0.8, LAMBDA: 1e-3, C_FILTER: 0.5, M_MAX: 40,
    // toy building
    T_SET: 21, BAND: 0.5,
    K_OUT: 0.018, // heat loss to outside, per 5-min step
    K_MIX: 0.006, // heat flow between the two rooms
    HEAT: 1.0, // degC per step at full heating (action = 1)
    KP: 0.2, // frozen policy gain
    G_WEAK: 0.5, // weak heater delivers 50 % of the commanded heat
    K_WIN: 0.012, // extra heat loss with the window open
    FRONT_DROP: 8, FRONT_STEPS: 42,
    NOISE_T: 0.012, NOISE_OUT: 0.02,
    // signature scaling (residual units per state dim) and "nothing persistent" floor
    SCALE: [0.05, 0.05, 0.08], Z_MIN: 0.6,
    // adapter training
    BUF_CAP: 240, UPDATE_EVERY: 3, BATCH: 16, ETA: 0.25, DA_MAX: 0.6,
    STEP_MIN: 5,
  };

  // Story: one simulated day, 12 steps per hour.
  const STORY = {
    end: 264, // 22:00
    weak: [[12, 156], [204, 264]], // 01:00-13:00, 17:00-22:00
    window: [[66, 108]], // 05:30-09:00
    front: 114, // 09:30, drop over FRONT_STEPS steps
    beats: [0, 12, 66, 114, 156, 204],
  };

  // ---------- helpers ----------
  const clip = (v, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, v));
  const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
  const norm = (a) => Math.sqrt(dot(a, a));
  const smooth = (u) => { const x = clip(u, 0, 1); return x * x * (3 - 2 * x); };
  const hours = (t) => (t * P.STEP_MIN) / 60;
  const forecast = (t) => 5 + 3 * Math.sin((2 * Math.PI * (hours(t) - 9)) / 24);

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gauss(r) {
    let u = 0, v = 0;
    while (u === 0) u = r();
    while (v === 0) v = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  // ---------- models ----------
  // Frozen base policy (stands in for the pretrained Decision Transformer):
  // feed-forward for the current outdoor temperature + proportional feedback.
  function policy(T, Tout) {
    const ff = (P.K_OUT * (P.T_SET - Tout)) / P.HEAT;
    return [clip(ff + P.KP * (P.T_SET - T[0])), clip(ff + P.KP * (P.T_SET - T[1]))];
  }
  // Frozen one-step predictor F (nominal building, no faults, no window).
  function predict(x, a, dfc) {
    return [
      x[0] + P.K_OUT * (x[2] - x[0]) + P.K_MIX * (x[1] - x[0]) + P.HEAT * clip(a[0]),
      x[1] + P.K_OUT * (x[2] - x[1]) + P.K_MIX * (x[0] - x[1]) + P.HEAT * clip(a[1]),
      x[2] + dfc,
    ];
  }
  // True building.
  function plantNext(T, Tout, u, g, windowOpen, nz) {
    return [
      T[0] + P.K_OUT * (Tout - T[0]) + P.K_MIX * (T[1] - T[0]) + P.HEAT * g[0] * u[0] + nz[0],
      T[1] + P.K_OUT * (Tout - T[1]) + P.K_MIX * (T[0] - T[1]) + P.HEAT * g[1] * u[1]
        - (windowOpen ? P.K_WIN * (T[1] - Tout) : 0) + nz[1],
    ];
  }
  // Adapter: one small linear head per room (2 weights each = 4 parameters;
  // the paper's adapters are 8-unit MLPs with 142 parameters). Inputs are the
  // room's distance from the setpoint and the outdoor temperature.
  const feats = (x, i) => [(P.T_SET - x[i]) / 2, (P.T_SET - x[2]) / 20];
  const adapterOut = (th, x) => [0, 1].map((i) => clip(dot(th[i], feats(x, i)), -P.DA_MAX, P.DA_MAX));

  // Routing rule shared by DARPAN and the raw-residual comparison.
  function route(lib, z, st) {
    const nz = norm(z);
    if (nz < P.Z_MIN) { st.noMatch = 0; return { status: 'quiet', best: -1, sim: null }; }
    let best = -1, bs = -2;
    lib.forEach((ad, i) => {
      const c = dot(z, ad.z) / (nz * (norm(ad.z) || 1));
      if (c > bs) { bs = c; best = i; }
    });
    if (best >= 0 && bs >= P.TAU) { st.noMatch = 0; return { status: 'match', best, sim: bs }; }
    st.noMatch += 1;
    if (st.noMatch >= P.K_CREATE && lib.length < P.M_MAX) {
      st.noMatch = 0;
      return { status: 'create', best, sim: best >= 0 ? bs : null };
    }
    return { status: 'nomatch', best, sim: best >= 0 ? bs : null };
  }

  function train(ad, r) {
    const n = Math.min(P.BATCH, ad.buf.length);
    for (let k = 0; k < n; k++) {
      const tr = ad.buf[Math.floor(r() * ad.buf.length)];
      const xh = predict(tr.x, tr.ab, tr.dfc);
      for (let i = 0; i < 2; i++) {
        if (!tr.m[i]) continue; // learn only on kept dims
        const e = tr.x1[i] - xh[i];
        const y = xh[i] - P.ALPHA * e; // corrective target
        const phi = feats(tr.x, i);
        const da = dot(ad.th[i], phi);
        const raw = tr.ab[i] + da;
        const xd = xh[i] + P.HEAT * (clip(raw) - clip(tr.ab[i]));
        const res = y - xd;
        const sat = raw > 1 || raw < -1 ? 0 : 1;
        const g = res * P.HEAT * sat - P.LAMBDA * da;
        const nn = dot(phi, phi) * P.HEAT * P.HEAT + 1e-6;
        for (let j = 0; j < phi.length; j++) ad.th[i][j] += (P.ETA * g * phi[j]) / nn;
      }
    }
  }

  // ---------- simulation ----------
  function createSim(seed = 7) {
    const s = {
      t: 0, mode: 'story', r: mulberry32(seed),
      cond: { weak1: false, window2: false },
      frontDev: 0, frontTarget: 0, frontActive: false, rw: 0, Tout: forecast(0),
      T: { frozen: [P.T_SET, P.T_SET], darpan: [P.T_SET, P.T_SET], ref: [P.T_SET, P.T_SET] },
      pen: { frozen: 0, darpan: 0, ref: 0 },
      lib: [], sel: -1, hist: [], rt: { noMatch: 0 },
      raw: { lib: [], hist: [], rt: { noMatch: 0 }, creates: 0, falseCreates: 0 },
      falseCreates: 0, events: [], trace: [], last: null,
    };
    return s;
  }

  function storyConditions(s, t) {
    const inside = (ranges) => ranges.some(([a, b]) => t >= a && t < b);
    s.cond.weak1 = inside(STORY.weak);
    s.cond.window2 = inside(STORY.window);
  }
  const storyFrontDev = (t) => (t >= STORY.front ? -P.FRONT_DROP * smooth((t - STORY.front) / P.FRONT_STEPS) : 0);

  function step(s) {
    const t = s.t;
    if (s.mode === 'story') storyConditions(s, t);

    // outdoor temperature now and next step (forecast + cold front + small wander)
    let devNext;
    if (s.mode === 'story') {
      devNext = storyFrontDev(t + 1);
      s.frontActive = t >= STORY.front && t < STORY.front + P.FRONT_STEPS;
    } else {
      const d = s.frontTarget - s.frontDev;
      const stepSize = P.FRONT_DROP / P.FRONT_STEPS;
      devNext = Math.abs(d) <= stepSize ? s.frontTarget : s.frontDev + Math.sign(d) * stepSize;
      s.frontActive = Math.abs(d) > 1e-9;
    }
    const rwNext = 0.97 * s.rw + P.NOISE_OUT * gauss(s.r);
    const Tout = s.Tout;
    const Tout1 = forecast(t + 1) + devNext + rwNext;
    const dfc = forecast(t + 1) - forecast(t);
    const nz = [P.NOISE_T * gauss(s.r), P.NOISE_T * gauss(s.r)];
    const g = [s.cond.weak1 ? P.G_WEAK : 1, 1];
    const outsideEvent = s.cond.window2 || s.frontActive;

    // frozen alone
    const af = policy(s.T.frozen, Tout);
    const Tf1 = plantNext(s.T.frozen, Tout, af, g, s.cond.window2, nz);
    // clean reference (no heater fault)
    const ar = policy(s.T.ref, Tout);
    const Tr1 = plantNext(s.T.ref, Tout, ar, [1, 1], s.cond.window2, nz);

    // DARPAN
    const x = [s.T.darpan[0], s.T.darpan[1], Tout];
    const ab = policy(s.T.darpan, Tout);
    const da = s.sel >= 0 ? adapterOut(s.lib[s.sel].th, x) : [0, 0];
    const a = [clip(ab[0] + da[0]), clip(ab[1] + da[1])];
    const Td1 = plantNext(s.T.darpan, Tout, a, g, s.cond.window2, nz);
    const x1 = [Td1[0], Td1[1], Tout1];
    const xh = predict(x, ab, dfc);
    const e = [x1[0] - xh[0], x1[1] - xh[1], x1[2] - xh[2]];

    // controllability scores from the simulator's counterfactuals:
    // the part of the error that runs through the heater vs. everything else
    const p = [0, 0, 0.04];
    for (let i = 0; i < 2; i++) {
      const cAct = P.HEAT * (g[i] * a[i] - ab[i]);
      const cExt = e[i] - cAct;
      p[i] = Math.abs(cAct) / (Math.abs(cAct) + Math.abs(cExt) + 0.01);
    }
    const m = p.map((v) => (v > P.C_FILTER ? 1 : 0));
    const ef = e.map((v, i) => v * m[i]);

    // drift signature over the last H filtered residuals
    s.hist.push(ef.map((v, i) => v / P.SCALE[i]));
    if (s.hist.length > P.H) s.hist.shift();
    const z = [0, 1, 2].map((i) => s.hist.reduce((acc, h) => acc + h[i], 0) / s.hist.length);

    const prevSel = s.sel;
    const rres = route(s.lib, z, s.rt);
    let event = null;
    if (rres.status === 'create') {
      s.lib.push({ z: z.slice(), th: [[0, 0], [0, 0]], buf: [], made: t + 1, uses: 1 });
      s.sel = s.lib.length - 1;
      event = { t: t + 1, type: 'create', idx: s.sel, outside: outsideEvent };
      if (outsideEvent) s.falseCreates += 1;
    } else if (rres.status === 'match' || rres.status === 'nomatch') {
      if (rres.best >= 0) s.sel = rres.best;
    }
    if (s.sel !== prevSel && event === null && s.sel >= 0) {
      s.lib[s.sel].uses += 1;
      event = { t: t + 1, type: 'reuse', idx: s.sel, outside: outsideEvent };
    }
    if (event) s.events.push(event);

    // store the transition in the selected adapter's buffer and update it periodically,
    // but only while the signature matches that adapter (or nothing persistent is going on):
    // an adapter is never trained on a drift pattern that belongs to a different adapter
    if (s.sel >= 0 && rres.status !== 'nomatch') {
      const ad = s.lib[s.sel];
      ad.buf.push({ x, ab, x1, m, dfc });
      if (ad.buf.length > P.BUF_CAP) ad.buf.shift();
      if ((t + 1) % P.UPDATE_EVERY === 0) train(ad, s.r);
    }

    // same routing rule fed with the unfiltered residual (for comparison only)
    s.raw.hist.push(e.map((v, i) => v / P.SCALE[i]));
    if (s.raw.hist.length > P.H) s.raw.hist.shift();
    const zr = [0, 1, 2].map((i) => s.raw.hist.reduce((acc, h) => acc + h[i], 0) / s.raw.hist.length);
    const rr = route(s.raw.lib, zr, s.raw.rt);
    if (rr.status === 'create') {
      s.raw.lib.push({ z: zr.slice() });
      s.raw.creates += 1;
      if (outsideEvent) s.raw.falseCreates += 1;
    }

    // comfort penalty (degC-hours outside the band), true temperatures
    const pen = (T) => T.reduce((acc, v) => acc + Math.max(0, Math.abs(v - P.T_SET) - P.BAND), 0) * (P.STEP_MIN / 60);
    s.pen.frozen += pen(Tf1);
    s.pen.darpan += pen(Td1);
    s.pen.ref += pen(Tr1);

    // advance
    s.T.frozen = Tf1; s.T.darpan = Td1; s.T.ref = Tr1;
    s.Tout = Tout1; s.rw = rwNext; s.frontDev = devNext;
    s.t = t + 1;
    s.last = {
      e, p, m, ab, da: s.sel >= 0 ? adapterOut(s.lib[s.sel].th, [Td1[0], Td1[1], Tout1]) : [0, 0],
      daUsed: da, a, z, route: rres, prevSel, outsideEvent,
    };
    s.trace.push({
      t: s.t, Tf: Tf1, Td: Td1, weak1: s.cond.weak1, window2: s.cond.window2,
      front: s.frontActive, sel: s.sel, event,
    });
    if (s.trace.length > 200) s.trace.shift();
    return s;
  }

  function recovery(s) {
    const gap = s.pen.frozen - s.pen.ref;
    if (gap < 0.1) return null;
    return Math.max(-99, Math.min(100, (100 * (s.pen.frozen - s.pen.darpan)) / gap));
  }

  const api = { P, STORY, createSim, step, recovery, forecast, hours };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.DarpanCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
