/* =========================================================
   SolarSys live demo: simulation core (no DOM)

   12 homes, one 15-minute step at a time, over several days.
   Follows the paper (BuildSys 2026) and its released code
   (huggingface.co/SolarSys2026/EnergyTrading):

   - clusters (form_clusters): label each home by its solar and its grid
     import without trading, against the medians; list producers, consumers,
     prosumers, neutrals; deal round-robin into ceil(N / size) clusters
   - peer price: from the cluster's raw shortfall and surplus,
       ratio = (shortfall + eps) / (surplus + eps), L = ln(ratio)
       p = 0.8 grid + 0.2 FIT + 2 pi * (grid - FIT) / (1.5 pi) * atan(sign(L) |L|^1.5)
     clipped to [FIT, grid]
   - tariffs: the code's Colorado, Oklahoma and Pennsylvania schedules
   - batteries: Tesla Powerwall 13.5 kWh / 5 kW, Enphase 5 kWh / 2 kW,
     Franklin 15 kWh / 6 kW; 0.95 in, 0.90 out; start between 30% and 70%
   - each step, in the code's order: discharge, charge, trade with peers in
     the cluster (net = buyPeers - sellPeers), Market Maker transfers between
     clusters, then the grid (any shortfall left is imported)
   - six household actions: sellGrid, buyGrid, sellPeers, buyPeers, charge, discharge
   - Market Maker: softmax over the clusters' export and import scores, scaled
     by a transfer budget, clipped to what each cluster can send or take,
     matched = min(total export, total import), split in proportion;
     energy between clusters is tracked, not priced (as in the code)
   - baseline (the paper's): the same homes with no trading and no batteries
   - reward, Eq. 2 with the paper's weights
   - fairness: Jain's index over each home's positive dollar savings
   Demo choices: hand-written rules stand in for the trained MAPPO household
   policies and the mean-field cluster policy (same inputs, same outputs);
   the Market Maker has a per-step budget (the code's is unlimited) and moves
   only what each cluster has left after serving itself; energy sold to
   neighbors comes from solar first, then the battery (the code takes the
   battery first); panels are derated to 80% of their rating.
   ========================================================= */
(() => {
  const P = {
    STEP_H: 0.25,
    STEPS: 96,
    ETA_C: 0.95,
    ETA_D: 0.90,
    K: 1.5,                // exponent on the log ratio (code)
    EPS: 1e-6,
    WEAR: 0.05,            // battery degradation cost in the reward, $/kWh (paper)
    W: { w1: 0.2, w2: 0.5, w3: 0.5, w4: 0.3, w5: 0.05, w6: 0.4, w7: 1.0 }, // Eq. 2 (paper)
    CLUSTER_SIZE: 4,
    M_MAX: 2.5,            // Market Maker budget per step, kWh (a demo choice; the code uses 1e6)
    LIAR_ALPHA: 3,
    CLOUD: 0.35,
    DERATE: 0.8,           // panels give about 80% of their rating at a summer noon
  };

  const TARIFFS = {
    colorado: {
      name: 'Colorado', fit: 0.055, max: 0.32,
      price: (h) => (h >= 15 && h < 19 ? 0.32 : h >= 13 && h < 15 ? 0.22 : 0.12),
      bands: [[13, 15, 0.5], [15, 19, 1]],
    },
    oklahoma: {
      name: 'Oklahoma', fit: 0.04, max: 0.2112,
      price: (h) => (h >= 14 && h < 19 ? 0.2112 : 0.0434),
      bands: [[14, 19, 1]],
    },
    pennsylvania: {
      name: 'Pennsylvania', fit: 0.06, max: 0.5505,
      price: (h) => (h >= 13 && h < 21 ? 0.125048 : (h >= 23 || h < 6) ? 0.057014 : 0.079085),
      bands: [[13, 21, 1]],
    },
  };

  // the highest price in each schedule (the code's max_grid_price is only used to scale the reward)
  Object.values(TARIFFS).forEach((T) => { T.peak = Math.max(...Array.from({ length: 96 }, (_, k) => T.price(k / 4))); });

  const BATTERIES = {
    tesla: { name: 'Tesla Powerwall', cap: 13.5, rate: 5.0 },
    enphase: { name: 'Enphase', cap: 5.0, rate: 2.0 },
    franklin: { name: 'Franklin', cap: 15.0, rate: 6.0 },
  };

  // kwp: rooftop solar (kW peak); batt: battery (solar homes only)
  // base / am / pm / mid: demand shape in kW (base load, morning, evening, afternoon cooling)
  const HOMES = [
    { kwp: 7.0, batt: 'franklin', base: 0.30, am: 0.45, pm: 0.90, mid: 0.10 },
    { kwp: 6.5, batt: 'tesla',    base: 0.32, am: 0.40, pm: 0.95, mid: 0.15 },
    { kwp: 6.0, batt: 'enphase',  base: 0.30, am: 0.50, pm: 0.85, mid: 0.10 },
    { kwp: 5.8, batt: 'tesla',    base: 0.62, am: 0.95, pm: 1.90, mid: 1.00 },
    { kwp: 5.5, batt: 'franklin', base: 0.66, am: 0.90, pm: 2.00, mid: 0.95 },
    { kwp: 5.2, batt: 'enphase',  base: 0.64, am: 0.90, pm: 1.95, mid: 1.10 },
    { kwp: 2.5, batt: 'enphase',  base: 0.60, am: 0.85, pm: 1.80, mid: 1.10 },
    { kwp: 0,   batt: null,       base: 0.62, am: 0.85, pm: 1.80, mid: 1.00 },
    { kwp: 0,   batt: null,       base: 0.75, am: 1.00, pm: 2.10, mid: 1.40 },
    { kwp: 3.0, batt: 'enphase',  base: 0.26, am: 0.30, pm: 0.70, mid: 0.08 },
    { kwp: 2.0, batt: 'enphase',  base: 0.24, am: 0.30, pm: 0.65, mid: 0.10 },
    { kwp: 0,   batt: null,       base: 0.22, am: 0.30, pm: 0.60, mid: 0.08 },
  ];

  const CAT_ORDER = ['producer', 'consumer', 'prosumer', 'neutral']; // the code's listing order

  // ---------- helpers ----------
  function mulberry32(a) {
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const hourOf = (t) => (t % P.STEPS) * P.STEP_H;
  const gauss = (h, mu, sig) => Math.exp(-0.5 * ((h - mu) / sig) ** 2);
  const clearSky = (h) => Math.max(0, Math.sin(Math.PI * (h - 6.25) / 12.5)) ** 1.3;
  const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0);

  function peerPrice(shortfall, surplus, pg, fit) {
    const L = Math.log((shortfall + P.EPS) / (surplus + P.EPS));
    const pw = L < 0 ? -Math.pow(-L, P.K) : Math.pow(L, P.K);
    const bal = 0.8 * pg + 0.2 * fit;
    const con = (pg - fit) / (1.5 * Math.PI);
    return clamp(bal + 2 * Math.PI * con * Math.atan(pw), fit, pg);
  }

  // Jain's index: (sum x)^2 / (n * sum x^2)
  function jain(xs) {
    const s = xs.reduce((a, b) => a + b, 0);
    const s2 = xs.reduce((a, b) => a + b * b, 0);
    return xs.length ? (s * s) / (xs.length * s2 + 1e-8) : 0;
  }

  // ---------- homes, days, clusters ----------
  function solarKW(home, h, cloud) { return home.kwp * P.DERATE * clearSky(h) * cloud; }
  function demandKW(home, h, noise) {
    return (home.base + home.am * gauss(h, 7.5, 1.0) + home.pm * gauss(h, 19.2, 1.8) + home.mid * gauss(h, 14.5, 2.2)) * (1 + noise);
  }
  function median(xs) {
    const a = [...xs].sort((x, y) => x - y);
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  function formClusters(homes) {
    // consumption = grid import with no trading and no battery; solar = total solar (one clear day)
    const cons = homes.map((h) => { let c = 0; for (let t = 0; t < P.STEPS; t++) c += Math.max(0, demandKW(h, hourOf(t), 0) - solarKW(h, hourOf(t), 1)); return c * P.STEP_H; });
    const sol = homes.map((h) => { let c = 0; for (let t = 0; t < P.STEPS; t++) c += solarKW(h, hourOf(t), 1); return c * P.STEP_H; });
    const mC = median(cons);
    const mS = median(sol);
    homes.forEach((h, i) => {
      const hiS = sol[i] >= mS;
      const hiC = cons[i] >= mC;
      h.cat = hiS && !hiC ? 'producer' : !hiS && hiC ? 'consumer' : hiS && hiC ? 'prosumer' : 'neutral';
      h.consumption = cons[i];
      h.solarDay = sol[i];
    });
    const order = [...homes].sort((a, b) => CAT_ORDER.indexOf(a.cat) - CAT_ORDER.indexOf(b.cat) || a.id - b.id);
    const nC = Math.ceil(homes.length / P.CLUSTER_SIZE);
    const clusters = Array.from({ length: nC }, (_, c) => ({ id: c, name: String.fromCharCode(65 + c), homes: [] }));
    order.forEach((h, k) => {
      h.cluster = k % nC;
      h.dealOrder = k;
      clusters[h.cluster].homes.push(h.id);
    });
    clusters.forEach((cl) => cl.homes.forEach((id, j) => { homes[id].label = cl.name + (j + 1); }));
    return { clusters, medCons: mC, medSolar: mS };
  }

  function newDay(sim) {
    const rnd = mulberry32(sim.seed * 1000 + sim.day);
    sim.noise = sim.homes.map(() => Array.from({ length: P.STEPS }, () => (rnd() - 0.5) * 0.16));
    sim.daily = {
      imp0: 0, imp1: 0, impSS: 0, peak0: 0, peakSS: 0,
      solarDay: 0, localDay0: 0, localDay1: 0, localDaySS: 0,
      cost0: 0, costSS: 0, peer: 0, mm: 0, curtail: 0,
    };
    sim.homes.forEach((h) => { h.dayAcc = { cost0: 0, cost1: 0, costSS: 0, imp0: 0, impSS: 0, bought: 0, sold: 0, reward: 0 }; });
    sim.hist = [];
  }

  function createSim(seed = 7) {
    const rnd = mulberry32(seed);
    const homes = HOMES.map((spec, id) => {
      const b = spec.batt ? BATTERIES[spec.batt] : null;
      const soc0 = b ? b.cap * (0.3 + 0.4 * rnd()) : 0; // code: uniform 30-70% of capacity
      return { ...spec, id, battName: b ? b.name : null, cap: b ? b.cap : 0, rate: b ? b.rate : 0, soc: soc0, socB: soc0, last: null };
    });
    const { clusters, medCons, medSolar } = formClusters(homes);
    const liar = homes.filter((h) => h.cat === 'consumer' && h.kwp === 0).sort((a, b) => a.dealOrder - b.dealOrder)[0].id;
    const sim = {
      seed, t: 0, day: 1,
      mode: 'story',
      cond: { cloudy: false, liar: false, tariff: 'colorado' },
      homes, clusters, medCons, medSolar, liar,
      days: [],
      total: { imp0: 0, impSS: 0, cost0: 0, costSS: 0 },
      last: null,
    };
    newDay(sim);
    return sim;
  }

  // ---------- the stand-in policies ----------
  // energy a home will need beyond its own solar, from the next step up to step `until` (may run past midnight)
  function needUntil(sim, home, t, until) {
    let need = 0;
    const cloud = sim.cond.cloudy ? P.CLOUD : 1;
    for (let k = (t % P.STEPS) + 1; k < until; k++) {
      const h = hourOf(k);
      need += Math.max(0, demandKW(home, h, 0) - (k < P.STEPS ? solarKW(home, h, cloud) : 0));
    }
    return need * P.STEP_H;
  }
  // what a home keeps in its battery for itself: its needs through the end of today's expensive hours,
  // or until tomorrow morning once they are over (after the peak, cheap grid energy can refill the gap)
  function keepFor(sim, home, t) {
    const T = TARIFFS[sim.cond.tariff];
    const peakEnd = Math.round(T.bands[T.bands.length - 1][1] / P.STEP_H);
    return needUntil(sim, home, t, (t % P.STEPS) < peakEnd ? peakEnd : P.STEPS + 28);
  }
  function surplusLaterToday(sim, home, t) {
    let s = 0;
    for (let k = (t % P.STEPS) + 1; k < P.STEPS; k++) {
      const h = hourOf(k);
      s += Math.max(0, solarKW(home, h, sim.cond.cloudy ? P.CLOUD : 1) - demandKW(home, h, 0));
    }
    return s * P.STEP_H;
  }
  // household: observation (8 numbers) -> 6 actions in [0, 1]
  function householdPolicy(sim, home, o, T) {
    const dt = P.STEP_H;
    const a = [0, 0, 0, 0, 0, 0]; // sellGrid, buyGrid, sellPeers, buyPeers, charge, discharge
    const h = o.hour;
    const short = o.d - o.s;
    const peakAhead = h >= 12 && o.pg < 0.99 * T.peak && h < T.bands[T.bands.length - 1][1];
    const reserveFrac = peakAhead ? 0.5 : 0.02;
    const nbShort = Math.max(0, o.Do - o.So); // roughly what the neighbors are missing
    const maxOut = home.cap ? home.rate * dt * P.ETA_D : 0;
    if (short > 1e-9) {
      // cover my own shortfall from the battery, except for a reserve kept for the peak
      if (home.cap && o.soc > reserveFrac) a[5] = 1;
      const fromBatt = a[5] ? Math.min(home.soc * P.ETA_D, maxOut, short) : 0;
      const left = short - fromBatt;
      if (left > 1e-9) { a[3] = 1; a[1] = 1; } // ask neighbors, then the grid
      else if (home.cap) {
        // the battery covers me: offer neighbors what it can spare beyond what I keep for myself
        const socAfter = home.soc - fromBatt / P.ETA_D;
        const offerEnv = Math.max(0, Math.min(socAfter * P.ETA_D, maxOut - fromBatt));
        const spare = Math.max(0, Math.min(offerEnv, socAfter * P.ETA_D - keepFor(sim, home, sim.t)));
        if (spare > 1e-6 && offerEnv > 1e-6) a[2] = Math.min(1, spare / offerEnv);
      }
    } else {
      const sur = -short;
      let ch = 0;
      if (home.cap) {
        const room = (home.cap - home.soc) / P.ETA_C;
        const maxIn = home.rate * dt;
        const willFill = surplusLaterToday(sim, home, sim.t) >= room;
        const hasSpare = home.soc * P.ETA_D > keepFor(sim, home, sim.t);
        // if the battery will fill later anyway, or already holds more than I need, serve short
        // neighbors first and store slowly; otherwise store everything I can
        const want = willFill || hasSpare ? Math.min(0.3 * maxIn, Math.max(0, sur - nbShort)) : sur;
        a[4] = clamp(want / maxIn, 0, 1);
        ch = Math.min(a[4] * maxIn, room, sur);
      }
      const surLeft = sur - ch;
      const battOffer = home.cap ? Math.min((home.soc + ch * P.ETA_C) * P.ETA_D, maxOut) : 0;
      // stored energy is offered only by a battery that is not charging this step
      const spare = home.cap && ch <= 1e-9 ? Math.max(0, Math.min(battOffer, home.soc * P.ETA_D - keepFor(sim, home, sim.t))) : 0;
      if (surLeft + spare > 1e-9) {
        // offer the surplus (and any spare stored energy) to neighbors; export what is left
        a[2] = Math.min(1, (surLeft + spare) / (surLeft + battOffer));
        a[0] = 1;
      }
    }
    return a;
  }

  // cluster level: 7 numbers per cluster -> export and import scores
  function clusterPolicy(c) {
    const x = (c.expCap - c.impCap) / (c.expCap + c.impCap + 0.25);
    return [3 * x, -3 * x];
  }
  function softmax(xs) {
    const m = Math.max(...xs);
    const e = xs.map((v) => Math.exp(v - m));
    const s = e.reduce((a, b) => a + b, 0);
    return e.map((v) => v / s);
  }

  // a home on its own with a battery (self-consumption, no trading)
  function stepBatteryOnly(home, s, d) {
    const dt = P.STEP_H;
    let sur = Math.max(0, s - d);
    let sh = Math.max(0, d - s);
    if (home.cap) {
      const dis = Math.min(sh, home.rate * dt * P.ETA_D, home.socB * P.ETA_D);
      home.socB -= dis / P.ETA_D; sh -= dis;
      const ch = Math.min(sur, home.rate * dt, (home.cap - home.socB) / P.ETA_C);
      home.socB += ch * P.ETA_C; sur -= ch;
    }
    return { imp: sh, exp: sur };
  }

  // ---------- one 15-minute step ----------
  function step(sim) {
    const dt = P.STEP_H;
    const t = sim.t;
    const h = hourOf(t);
    const T = TARIFFS[sim.cond.tariff];
    const pg = T.price(h);
    const fit = T.fit;
    const cloud = sim.cond.cloudy ? P.CLOUD : 1;
    const homes = sim.homes;
    const N = homes.length;

    // 1. measure
    const st = homes.map((home, i) => {
      const s = solarKW(home, h, cloud) * dt;
      const d = demandKW(home, h, sim.noise[i][t]) * dt;
      const lying = sim.cond.liar && home.id === sim.liar;
      const dRep = lying ? d * P.LIAR_ALPHA : d;
      return { s, d, dRep, lying, surplus: Math.max(0, s - d), shortfall: Math.max(0, d - s) };
    });

    // 2. each cluster's price, from its raw shortfall and surplus (as reported)
    const cl = sim.clusters.map((c) => {
      const ids = c.homes;
      const shortRep = sum(ids, (i) => Math.max(0, st[i].dRep - st[i].s));
      const surRep = sum(ids, (i) => Math.max(0, st[i].s - st[i].dRep));
      const shortTrue = sum(ids, (i) => st[i].shortfall);
      const surTrue = sum(ids, (i) => st[i].surplus);
      return {
        id: c.id, ids, shortRep, surRep, shortTrue, surTrue,
        price: peerPrice(shortRep, surRep, pg, fit),
        priceHonest: peerPrice(shortTrue, surTrue, pg, fit),
      };
    });

    // 3. observations and household actions
    homes.forEach((home, i) => {
      const c = cl[home.cluster];
      const others = c.ids.filter((j) => j !== i);
      const o = {
        d: st[i].d, s: st[i].s,
        soc: home.cap ? home.soc / home.cap : -1,
        pg, pp: c.price,
        Do: sum(others, (j) => st[j].dRep), So: sum(others, (j) => st[j].s),
        hour: h,
      };
      st[i].obs = o;
      st[i].a = householdPolicy(sim, home, o, T);
    });

    // 4. discharge, then charge (code order)
    homes.forEach((home, i) => {
      const x = st[i];
      const a = x.a;
      x.dis = 0; x.ch = 0; x.fromBatt = 0;
      if (home.cap) {
        x.dis = Math.min(a[5] * home.rate * dt * P.ETA_D, home.soc * P.ETA_D, x.shortfall);
        home.soc -= x.dis / P.ETA_D;
        x.shortfall -= x.dis;
        x.ch = Math.min(a[4] * home.rate * dt, (home.cap - home.soc) / P.ETA_C, x.surplus);
        home.soc += x.ch * P.ETA_C;
        x.surplus -= x.ch;
      }
    });

    // 5. trade with peers inside each cluster: net = buyPeers - sellPeers
    const peerFlows = [];
    cl.forEach((c) => {
      const ids = c.ids;
      ids.forEach((i) => {
        const x = st[i];
        const home = homes[i];
        const battOffer = home.cap ? Math.max(0, Math.min(home.soc * P.ETA_D, home.rate * dt * P.ETA_D - x.dis)) : 0;
        const net = x.a[3] - x.a[2];
        x.req = Math.max(net, 0) * x.shortfall;
        x.offer = Math.max(-net, 0) * (x.surplus + battOffer);
        x.sold = 0; x.bought = 0;
      });
      const S = sum(ids, (i) => st[i].offer);
      const D = sum(ids, (i) => st[i].req);
      const M = Math.min(S, D);
      c.S = S; c.D = D; c.M = M;
      if (M > 1e-9) {
        ids.forEach((i) => {
          const x = st[i];
          if (x.offer > 0) x.sold = (M * x.offer) / S;
          if (x.req > 0) x.bought = (M * x.req) / D;
        });
        ids.forEach((i) => ids.forEach((j) => {
          if (st[i].sold > 0 && st[j].bought > 0) peerFlows.push({ from: i, to: j, kwh: (st[i].sold * st[j].bought) / M });
        }));
      }
      ids.forEach((i) => {
        const x = st[i];
        const home = homes[i];
        const fromSolar = Math.min(x.sold, x.surplus);
        const fromBatt = x.sold - fromSolar;
        x.surplus -= fromSolar;
        if (home.cap && fromBatt > 0) { home.soc = Math.max(0, home.soc - fromBatt / P.ETA_D); x.fromBatt = fromBatt; }
        x.shortfall -= x.bought;
      });
    });

    // 6. between clusters: cluster agent scores -> Market Maker
    cl.forEach((c) => {
      // what each cluster can send (surplus left, plus stored energy its homes can spare tonight)
      // and take (shortfall left, plus battery room its homes' own solar won't fill today)
      c.ids.forEach((i) => {
        const x = st[i];
        const home = homes[i];
        x.spare = 0; x.room = 0;
        if (home.cap) {
          // a battery that charged this step does not also send, and one that discharged does not also take
          const powerLeft = Math.max(0, home.rate * dt * P.ETA_D - x.dis - x.fromBatt);
          if (x.ch <= 1e-9) x.spare = Math.max(0, Math.min(powerLeft, home.soc * P.ETA_D - keepFor(sim, home, t)));
          // room its own solar will not fill later today (filling the rest would only displace that solar)
          const unfilled = (home.cap - home.soc) / P.ETA_C - surplusLaterToday(sim, home, t);
          if (x.dis + x.fromBatt <= 1e-9) x.room = Math.max(0, Math.min(home.rate * dt - x.ch, unfilled));
        }
      });
      c.S = sum(c.ids, (i) => st[i].surplus);
      c.B = sum(c.ids, (i) => st[i].spare);
      c.Dl = sum(c.ids, (i) => st[i].shortfall);
      c.R = sum(c.ids, (i) => st[i].room);
    });
    // A cluster serves its own homes first and offers only what is left. While some cluster still has
    // solar to give away, clusters send solar only, and battery room can take it; otherwise stored
    // energy that homes can spare covers other clusters' shortfalls (battery-to-battery moves are skipped).
    const solarLeft = cl.some((c) => c.S - c.Dl > 1e-6);
    cl.forEach((c) => {
      c.expCap = solarLeft ? Math.max(0, c.S - c.Dl) : Math.max(0, c.S + c.B - c.Dl);
      c.impCap = Math.max(0, c.Dl - c.S - c.B) + (solarLeft && c.S <= 1e-6 ? c.R : 0);
      c.obs = [
        sum(c.ids, (i) => homes[i].cap),
        sum(c.ids, (i) => (homes[i].cap ? homes[i].soc / homes[i].cap : 0)) / Math.max(1, c.ids.filter((i) => homes[i].cap).length),
        sum(c.ids, (i) => st[i].dRep),
        sum(c.ids, (i) => st[i].s),
        sum(c.ids, (i) => homes[i].soc),
        pg,
        h / 24,
      ];
      c.scores = clusterPolicy(c);
    });
    const wE = softmax(cl.map((c) => c.scores[0]));
    const wI = softmax(cl.map((c) => c.scores[1]));
    const pe = cl.map((c, k) => Math.min(wE[k] * P.M_MAX, c.expCap));
    const pi = cl.map((c, k) => Math.min(wI[k] * P.M_MAX, c.impCap));
    const sumE = pe.reduce((a, b) => a + b, 0);
    const sumI = pi.reduce((a, b) => a + b, 0);
    const matched = Math.min(sumE, sumI);
    const Texp = pe.map((v) => (sumE > 1e-9 ? (matched * v) / sumE : 0));
    const Timp = pi.map((v) => (sumI > 1e-9 ? (matched * v) / sumI : 0));
    const net = cl.map((c, k) => Timp[k] - Texp[k]); // > 0 receives
    const mmFlows = [];
    const senders = net.map((v, k) => ({ k, v: -v })).filter((x) => x.v > 1e-6);
    const receivers = net.map((v, k) => ({ k, v })).filter((x) => x.v > 1e-6);
    const moved = senders.reduce((a, x) => a + x.v, 0);
    senders.forEach((sx) => receivers.forEach((rx) => mmFlows.push({ from: sx.k, to: rx.k, kwh: (sx.v * rx.v) / moved })));
    cl.forEach((c, k) => {
      const ids = c.ids;
      if (net[k] < -1e-9) {
        // send: surplus first, then stored energy that can be spared
        let need = -net[k];
        const surTot = sum(ids, (i) => st[i].surplus);
        const takeSur = Math.min(need, surTot);
        ids.forEach((i) => { const x = st[i]; const v = surTot > 0 ? (takeSur * x.surplus) / surTot : 0; x.surplus -= v; x.sentMM = v; });
        need -= takeSur;
        const spareTot = sum(ids, (i) => st[i].spare);
        const takeB = Math.min(need, spareTot);
        ids.forEach((i) => {
          const x = st[i];
          const v = spareTot > 0 ? (takeB * x.spare) / spareTot : 0;
          if (v > 0) { homes[i].soc = Math.max(0, homes[i].soc - v / P.ETA_D); x.sentMM = (x.sentMM || 0) + v; x.fromBatt += v; }
        });
      } else if (net[k] > 1e-9) {
        // receive: cover shortfall first, then store in batteries
        let got = net[k];
        const shTot = sum(ids, (i) => st[i].shortfall);
        const cover = Math.min(got, shTot);
        ids.forEach((i) => { const x = st[i]; const v = shTot > 0 ? (cover * x.shortfall) / shTot : 0; x.shortfall -= v; x.gotMM = v; });
        got -= cover;
        const roomTot = sum(ids, (i) => st[i].room);
        const store = Math.min(got, roomTot);
        ids.forEach((i) => {
          const x = st[i];
          const v = roomTot > 0 ? (store * x.room) / roomTot : 0;
          if (v > 0) { homes[i].soc = Math.min(homes[i].cap, homes[i].soc + v * P.ETA_C); x.gotMM = (x.gotMM || 0) + v; x.ch += v; }
        });
      }
    });

    // 7. the grid: any shortfall left is imported; surplus is exported if the home asked to sell
    const gridIn = [];
    const gridOut = [];
    homes.forEach((home, i) => {
      const x = st[i];
      x.imp = x.shortfall;
      const sellNet = Math.max(x.a[0] - x.a[1], 0);
      x.exp = sellNet * x.surplus;
      x.curtail = x.surplus - x.exp;
      if (x.imp > 1e-6) gridIn.push({ to: i, kwh: x.imp });
      if (x.exp > 1e-6) gridOut.push({ from: i, kwh: x.exp });
      const pp = cl[home.cluster].price;
      x.cost = x.imp * pg - x.exp * fit + x.bought * pp - x.sold * pp;
      // baselines
      x.imp0 = Math.max(0, x.d - x.s);
      x.cost0 = x.imp0 * pg;
      const own = stepBatteryOnly(home, x.s, x.d);
      x.imp1 = own.imp;
      x.cost1 = own.imp * pg - own.exp * fit;
    });

    // 8. reward, Eq. 2 (Jain's index over this cluster's trades this step)
    const W = P.W;
    cl.forEach((c) => {
      const tr = c.ids.map((i) => st[i].bought + st[i].sold);
      c.jfi = tr.some((v) => v > 1e-9) ? jain(tr) : 0;
      c.ids.forEach((i) => {
        const x = st[i];
        const home = homes[i];
        const pp = c.price;
        const terms = {
          cost: -W.w7 * x.cost,
          grid: -W.w1 * x.imp * (pg / T.max),
          sell: W.w2 * x.sold * (pp / T.max),
          buy: pp < pg ? W.w3 * x.bought * ((pg - pp) / T.max) : 0,
          soc: home.cap ? -W.w4 * (home.soc / home.cap - 0.5) ** 2 : 0,
          wear: -W.w5 * (x.ch + x.dis + x.fromBatt) * P.WEAR,
          fair: W.w6 * c.jfi,
        };
        x.reward = terms;
        x.rewardTotal = Object.values(terms).reduce((a, b) => a + b, 0);
      });
    });

    // 9. bookkeeping
    const D = sim.daily;
    const peak = pg >= 0.99 * T.peak;
    homes.forEach((home, i) => {
      const x = st[i];
      home.last = x;
      const A = home.dayAcc;
      A.cost0 += x.cost0; A.cost1 += x.cost1; A.costSS += x.cost; A.imp0 += x.imp0; A.impSS += x.imp;
      A.bought += x.bought + (x.gotMM || 0); A.sold += x.sold + (x.sentMM || 0); A.reward += x.rewardTotal;
    });
    const solar = sum(st, (x) => x.s);
    const sumImp0 = sum(st, (x) => x.imp0);
    const sumImp1 = sum(st, (x) => x.imp1);
    const sumImp = sum(st, (x) => x.imp);
    D.imp0 += sumImp0; D.imp1 += sumImp1; D.impSS += sumImp;
    if (peak) { D.peak0 += sumImp0; D.peakSS += sumImp; }
    D.cost0 += sum(st, (x) => x.cost0); D.costSS += sum(st, (x) => x.cost);
    D.peer += cl.reduce((a, c) => a + c.M, 0);
    D.mm += moved;
    D.curtail += sum(st, (x) => x.curtail);
    if (solar > 1e-9) {
      D.solarDay += solar;
      D.localDay0 += sum(st, (x) => Math.min(x.s, x.d));
      D.localDaySS += solar - sum(st, (x) => x.exp + x.curtail);
    }
    sim.total.imp0 += sumImp0; sim.total.impSS += sumImp;
    sim.total.cost0 += sum(st, (x) => x.cost0); sim.total.costSS += sum(st, (x) => x.cost);

    sim.last = {
      t, h, day: sim.day, pg, fit, peak, tariff: T, st, cl,
      mm: { wE, wI, pe, pi, matched, Texp, Timp, net },
      flows: { peer: peerFlows, mm: mmFlows, gridIn, gridOut },
    };
    sim.hist.push({
      t, h, solarKW: solar / dt,
      imp0KW: sumImp0 / dt, imp1KW: sumImp1 / dt, impSSKW: sumImp / dt,
      prices: cl.map((c) => c.price), pg, liar: sim.cond.liar, cloudy: sim.cond.cloudy,
    });
    sim.t += 1;
    return sim.last;
  }

  // end the day: store its summary, start the next one (batteries carry over)
  function endDay(sim) {
    const s = daySummary(sim);
    sim.days.push(s);
    sim.day += 1;
    sim.t = 0;
    newDay(sim);
    return s;
  }

  function fairness(homes) {
    const sav = homes.map((h) => h.dayAcc.cost0 - h.dayAcc.costSS);
    const pos = sav.filter((v) => v > 0);
    return { savings: sav, jfi: pos.length >= 2 ? jain(pos) : 0 };
  }

  function daySummary(sim) {
    const D = sim.daily;
    const f = fairness(sim.homes);
    return {
      day: sim.day,
      cloudy: sim.cond.cloudy,
      liar: sim.hist.some((r) => r.liar),
      tariff: sim.cond.tariff,
      imp0: D.imp0, imp1: D.imp1, impSS: D.impSS,
      saved: D.imp0 > 1e-6 ? 1 - D.impSS / D.imp0 : 0,
      savedBatteryOnly: D.imp0 > 1e-6 ? 1 - D.imp1 / D.imp0 : 0,
      peak0: D.peak0,
      peakSaved: D.peak0 > 1e-6 ? 1 - D.peakSS / D.peak0 : 0,
      solarLocal: D.solarDay > 1e-6 ? D.localDaySS / D.solarDay : 0,
      solarLocal0: D.solarDay > 1e-6 ? D.localDay0 / D.solarDay : 0,
      dollars: D.cost0 - D.costSS,
      costSaved: D.cost0 > 1e-6 ? 1 - D.costSS / D.cost0 : 0,
      jfi: f.jfi,
      cheaper: f.savings.filter((v) => v > 0).length,
      peer: D.peer, mm: D.mm, curtail: D.curtail,
    };
  }

  // Table 1 of the paper: training time (x10^2 s) for 10,000 episodes
  const TABLE1 = {
    sizes: [25, 100, 500, 1000],
    methods: ['MADDPG', 'MAPPO', 'Mean-field', 'HC-MAPPO', 'SolarSys'],
    data: {
      25: [64.53, 18.70, 18.15, 23.51, 19.40],
      100: [200.54, 82.78, 131.46, 76.97, 58.83],
      500: [1289.75, 527.46, 687.30, 406.93, 306.67],
      1000: [3557.87, 1582.38, 1434.60, 845.23, 620.44],
    },
  };

  window.SolarSysCore = { P, TARIFFS, BATTERIES, TABLE1, CAT_ORDER, createSim, step, endDay, daySummary, peerPrice, hourOf, jain, fairness };
})();
