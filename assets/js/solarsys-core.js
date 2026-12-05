/* =========================================================
   SolarSys live demo: simulation core (no DOM)

   A small neighborhood of 12 homes over one day, in 15-minute steps.
   Each step is computed twice:
     - "own":  every home on its own (own solar, own battery, the grid)
     - "ss":   SolarSys-style trading (peers inside a cluster, then the
               Market Maker between clusters, then batteries, then the grid)

   Taken from the paper (BuildSys 2026):
     - clustering: label each home by solar and demand vs. the median,
       then deal homes round-robin by category into clusters
     - peer price, Eq. (1): p = p_bal + (2 p_con / pi) * atan(k * ln((D+eps)/(S+eps))),
       which always stays between the feed-in tariff and the grid price
     - battery efficiencies 0.95 (charge) / 0.90 (discharge), 0.05 $/kWh wear
     - Market Maker: normalize export/import scores, scale by M_max,
       clip to what is physically there, match min(sum exports, sum imports),
       and split the matched energy in proportion
     - Byzantine attack: one home reports alpha x its demand
   Simplified: a hand-written rule stands in for the trained MAPPO
   (household) and mean-field (cluster) policies. It uses the same inputs
   and produces the same six household outputs.
   ========================================================= */
(() => {
  const P = {
    STEP_H: 0.25,          // 15-minute steps
    STEPS: 96,             // one day
    P_FEED: 0.05,          // $/kWh paid for energy sent to the grid
    K: 1.2,                // price sensitivity k in Eq. (1)
    EPS: 0.01,             // epsilon in Eq. (1)
    ETA_C: 0.95,           // charge efficiency
    ETA_D: 0.90,           // discharge efficiency
    WEAR: 0.05,            // battery degradation cost, $/kWh
    SOC_MIN: 0.10,
    SOC_START: 0.50,
    M_MAX: 1.6,            // Market Maker transfer budget per step (kWh)
    LIAR_ALPHA: 3,         // the false report: alpha x real demand
    CLOUD: 0.35,           // solar on the cloudy day, as a share of a clear day
    PEAK: [16, 21],
  };

  const BATTERIES = {
    tesla: { name: 'Tesla Powerwall', cap: 13.5, rate: 5.0 },
    enphase: { name: 'Enphase', cap: 5.0, rate: 2.0 },
    franklin: { name: 'Franklin', cap: 15.0, rate: 6.0 },
  };

  // kwp: rooftop solar (kW peak); batt: battery model (solar homes only);
  // base / am / pm / mid: demand shape in kW (base load, morning, evening, afternoon cooling)
  const HOMES = [
    { kwp: 7.0, batt: 'franklin', base: 0.30, am: 0.45, pm: 0.90, mid: 0.10 },
    { kwp: 6.5, batt: 'tesla',    base: 0.32, am: 0.40, pm: 0.95, mid: 0.15 },
    { kwp: 6.0, batt: 'enphase',  base: 0.30, am: 0.50, pm: 0.85, mid: 0.10 },
    { kwp: 5.8, batt: 'tesla',    base: 0.55, am: 0.90, pm: 1.70, mid: 0.90 },
    { kwp: 5.5, batt: 'franklin', base: 0.60, am: 0.80, pm: 1.80, mid: 0.80 },
    { kwp: 5.2, batt: 'enphase',  base: 0.58, am: 0.85, pm: 1.75, mid: 1.00 },
    { kwp: 2.5, batt: 'enphase',  base: 0.65, am: 0.90, pm: 1.90, mid: 1.10 },
    { kwp: 0,   batt: null,       base: 0.62, am: 0.85, pm: 1.80, mid: 1.00 },
    { kwp: 0,   batt: null,       base: 0.75, am: 1.00, pm: 2.10, mid: 1.40 },
    { kwp: 3.0, batt: 'enphase',  base: 0.28, am: 0.35, pm: 0.80, mid: 0.10 },
    { kwp: 2.0, batt: 'enphase',  base: 0.30, am: 0.40, pm: 0.85, mid: 0.15 },
    { kwp: 0,   batt: null,       base: 0.30, am: 0.40, pm: 0.80, mid: 0.10 },
  ];

  const CATS = ['producer', 'prosumer', 'consumer', 'neutral'];
  const CLUSTERS = ['A', 'B', 'C'];

  // ---------- helpers ----------
  function mulberry32(a) {
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const hourOf = (t) => (t % P.STEPS) * P.STEP_H;
  const gauss = (h, mu, sig) => Math.exp(-0.5 * ((h - mu) / sig) ** 2);

  function gridPrice(h) {
    if (h < 7) return 0.12;
    if (h < P.PEAK[0]) return 0.18;
    if (h < P.PEAK[1]) return 0.36;
    return 0.18;
  }
  const isPeak = (h) => h >= P.PEAK[0] && h < P.PEAK[1];

  // Eq. (1) of the paper
  function peerPrice(D, S, pg) {
    const pf = P.P_FEED;
    const bal = (pg + pf) / 2;
    const con = (pg - pf) / 2;
    return bal + (2 * con / Math.PI) * Math.atan(P.K * Math.log((D + P.EPS) / (S + P.EPS)));
  }

  const clearSky = (h) => Math.max(0, Math.sin(Math.PI * (h - 6.25) / 12.5)) ** 1.3;
  function solarKW(home, h, cloudy) { return home.kwp * clearSky(h) * (cloudy ? P.CLOUD : 1); }
  function demandKW(home, h, t) {
    const d = home.base + home.am * gauss(h, 7.5, 1.0) + home.pm * gauss(h, 19.2, 1.8) + home.mid * gauss(h, 14.5, 2.2);
    return d * (1 + home.noise[t % P.STEPS]);
  }

  // Jain's fairness index
  function jain(xs) {
    const s = xs.reduce((a, b) => a + b, 0);
    const s2 = xs.reduce((a, b) => a + b * b, 0);
    return s2 > 0 ? (s * s) / (xs.length * s2) : 1;
  }

  // ---------- clustering (Section 5.2) ----------
  function median(xs) {
    const a = [...xs].sort((x, y) => x - y);
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  function assignClusters(homes) {
    const meanS = homes.map((h) => { let s = 0; for (let t = 0; t < P.STEPS; t++) s += solarKW(h, hourOf(t), false); return s / P.STEPS; });
    const meanD = homes.map((h) => { let s = 0; for (let t = 0; t < P.STEPS; t++) s += demandKW(h, hourOf(t), t); return s / P.STEPS; });
    const mS = median(meanS);
    const mD = median(meanD);
    homes.forEach((h, i) => {
      const hiS = meanS[i] >= mS;
      const hiD = meanD[i] >= mD;
      if (h.kwp === 0) h.cat = hiD ? 'consumer' : 'neutral'; // homes without solar: by consumption only
      else if (hiS && !hiD) h.cat = 'producer';
      else if (!hiS && hiD) h.cat = 'consumer';
      else if (hiS && hiD) h.cat = 'prosumer';
      else h.cat = 'neutral';
    });
    // deal round-robin by category
    const order = [...homes].sort((a, b) => CATS.indexOf(a.cat) - CATS.indexOf(b.cat) || a.id - b.id);
    const clusters = CLUSTERS.map((name, c) => ({ id: c, name, homes: [] }));
    order.forEach((h, k) => {
      const c = k % CLUSTERS.length;
      h.cluster = c;
      h.dealOrder = k;
      clusters[c].homes.push(h.id);
    });
    clusters.forEach((cl) => cl.homes.forEach((id, j) => { homes[id].label = cl.name + (j + 1); }));
    return { clusters, medS: mS, medD: mD };
  }

  // ---------- sim ----------
  function createSim(seed = 3) {
    const rnd = mulberry32(seed);
    const homes = HOMES.map((spec, id) => {
      const b = spec.batt ? BATTERIES[spec.batt] : null;
      return {
        ...spec, id,
        battName: b ? b.name : null,
        cap: b ? b.cap : 0,
        rate: b ? b.rate : 0,
        noise: Array.from({ length: P.STEPS }, () => (rnd() - 0.5) * 0.16),
        socOwn: b ? P.SOC_START : 0,
        socSS: b ? P.SOC_START : 0,
        acc: { impOwn: 0, expOwn: 0, costOwn: 0, impSS: 0, expSS: 0, buy: 0, sell: 0, costSS: 0 },
        last: null,
      };
    });
    const { clusters, medS, medD } = assignClusters(homes);
    // the home that lies in the attack: the first consumer without solar
    const liar = homes.filter((h) => h.cat === 'consumer' && h.kwp === 0).sort((a, b) => a.dealOrder - b.dealOrder)[0].id;
    return {
      t: 0,
      day: 1,
      mode: 'story',
      cond: { cloudy: false, liar: false },
      homes, clusters, medS, medD, liar,
      tot: { impOwn: 0, impSS: 0, expOwn: 0, expSS: 0, solar: 0, demand: 0, peer: 0, mm: 0, dayImpOwn: 0, dayImpSS: 0, daySolar: 0, daySolarLocal: 0, daySolarLocalOwn: 0 },
      hist: [],
      last: null,
    };
  }

  // "own": a home on its own (self-consumption battery, then the grid)
  function stepOwn(h, s, d, pg) {
    const dt = P.STEP_H;
    const u = Math.min(s, d);
    let sur = s - u;
    let sh = d - u;
    let ch = 0;
    let dis = 0;
    if (h.cap) {
      const room = (1 - h.socOwn) * h.cap;
      ch = Math.min(sur, h.rate * dt, room / P.ETA_C);
      h.socOwn += (ch * P.ETA_C) / h.cap;
      sur -= ch;
      const avail = Math.max(0, h.socOwn - P.SOC_MIN) * h.cap * P.ETA_D;
      dis = Math.min(sh, h.rate * dt * P.ETA_D, avail);
      h.socOwn -= dis / P.ETA_D / h.cap;
      sh -= dis;
    }
    const cost = sh * pg - sur * P.P_FEED + P.WEAR * (ch + dis / P.ETA_D);
    return { imp: sh, exp: sur, cost, localSolar: u + ch };
  }

  function step(sim) {
    const dt = P.STEP_H;
    const t = sim.t;
    const h = hourOf(t);
    const pg = gridPrice(h);
    const cloudy = sim.cond.cloudy;
    const peak = isPeak(h);
    const homes = sim.homes;

    // ---- per home: measure, use own solar, decide what to offer / ask for ----
    const st = homes.map((home) => {
      const s = solarKW(home, h, cloudy) * dt;          // kWh this step
      const d = demandKW(home, h, t) * dt;
      const lying = sim.cond.liar && home.id === sim.liar;
      const dRep = lying ? d * P.LIAR_ALPHA : d;
      const u = Math.min(s, d);
      const surRaw = s - u;
      let sh = d - u;
      const shRep = Math.max(0, dRep - u);
      // store first, unless the battery would fill up later today anyway
      let chFirst = 0;
      if (home.cap && surRaw > 0) {
        const room = ((1 - home.socSS) * home.cap) / P.ETA_C;
        let later = 0;
        for (let k = (t % P.STEPS) + 1; k < P.STEPS; k++) {
          const hk = hourOf(k);
          later += Math.max(0, solarKW(home, hk, cloudy) - demandKW(home, hk, k)) * dt;
        }
        if (later < room) {
          chFirst = Math.min(surRaw, home.rate * dt, room);
          home.socSS += (chFirst * P.ETA_C) / home.cap;
        }
      }
      const sur = surRaw - chFirst;
      let disSelf = 0;
      if (home.cap && sh > 0) {
        const avail = Math.max(0, home.socSS - P.SOC_MIN) * home.cap * P.ETA_D;
        disSelf = Math.min(sh, home.rate * dt * P.ETA_D, avail);
        home.socSS -= disSelf / P.ETA_D / home.cap;
        sh -= disSelf;
      }
      // in the evening peak, a battery home that covers itself can spare what it
      // won't need itself tonight (until about 07:00 the next morning)
      let battSpare = 0;
      if (home.cap && peak && sh <= 1e-9) {
        let need = 0;
        for (let k = (t % P.STEPS) + 1; k < P.STEPS + 28; k++) need += demandKW(home, hourOf(k), k) * dt;
        const stored = Math.max(0, home.socSS - P.SOC_MIN) * home.cap * P.ETA_D;
        const rateLeft = home.rate * dt * P.ETA_D - disSelf;
        battSpare = Math.max(0, Math.min(rateLeft, stored - need));
      }
      const req = sh;
      const reqRep = sh + (shRep - (d - u)); // the liar's extra shows up only in what it reports
      return {
        s, d, dRep, u, sur, surRaw, chFirst, sh0: d - u, disSelf, battSpare, battOffer: 0, offer: sur, req, reqRep: Math.max(0, reqRep),
        soldPeer: 0, boughtPeer: 0, soldMM: 0, boughtMM: 0, priceBuy: 0, priceSell: 0, valueBuy: 0, valueSell: 0,
        ch: 0, disBatt: 0, imp: 0, exp: 0, lying,
      };
    });

    // ---- inside each cluster: peer market ----
    const peerFlows = [];
    const cl = sim.clusters.map((c) => {
      const ids = c.homes;
      const Ssur = ids.reduce((a, i) => a + st[i].sur, 0);
      const D = ids.reduce((a, i) => a + st[i].req, 0);
      const Drep = ids.reduce((a, i) => a + st[i].reqRep, 0);
      const spare = ids.reduce((a, i) => a + st[i].battSpare, 0);
      const Ssolar = ids.reduce((a, i) => a + st[i].s, 0);
      const Dall = ids.reduce((a, i) => a + st[i].d, 0);
      const DallRep = ids.reduce((a, i) => a + st[i].dRep, 0);
      // battery homes cover the shortage their neighbors report, up to what they can spare
      const battUse = Math.min(spare, Math.max(0, Drep - Ssur));
      ids.forEach((i) => {
        st[i].battOffer = spare > 0 ? (battUse * st[i].battSpare) / spare : 0;
        st[i].offer = st[i].sur + st[i].battOffer;
      });
      const S = Ssur + battUse;
      const price = peerPrice(Drep, S, pg);
      const priceHonest = peerPrice(D, Ssur + Math.min(spare, Math.max(0, D - Ssur)), pg);
      const M = Math.min(S, D);
      ids.forEach((i) => {
        if (S > 0 && st[i].offer > 0) st[i].soldPeer = (M * st[i].offer) / S;
        if (D > 0 && st[i].req > 0) st[i].boughtPeer = (M * st[i].req) / D;
        st[i].priceSell = price;
        st[i].priceBuy = price;
        st[i].valueSell += st[i].soldPeer * price;
        st[i].valueBuy += st[i].boughtPeer * price;
      });
      if (M > 1e-6) {
        ids.forEach((i) => ids.forEach((j) => {
          if (st[i].soldPeer > 0 && st[j].boughtPeer > 0) peerFlows.push({ from: i, to: j, kwh: (st[i].soldPeer * st[j].boughtPeer) / M });
        }));
      }
      const LS = S - M + (spare - battUse); // what is left, including stored energy not offered yet
      const LD = D - M;
      const LDrep = Math.max(0, Drep - M);
      return { id: c.id, S, D, Drep, Ssur, spare, battUse, Ssolar, Dall, DallRep, price, priceHonest, M, LS, LD, LDrep };
    });

    // ---- between clusters: scores -> Market Maker ----
    const exportScore = cl.map((c) => c.LS / (c.LS + c.LDrep + 0.05));
    const importScore = cl.map((c) => c.LDrep / (c.LS + c.LDrep + 0.05));
    const sumE = exportScore.reduce((a, b) => a + b, 0);
    const sumI = importScore.reduce((a, b) => a + b, 0);
    const oExp = cl.map((c, k) => (sumE > 1e-9 ? Math.min(c.LS, (P.M_MAX * exportScore[k]) / sumE) : 0));
    const oImp = cl.map((c, k) => (sumI > 1e-9 ? Math.min(c.LD, (P.M_MAX * importScore[k]) / sumI) : 0));
    const sumOE = oExp.reduce((a, b) => a + b, 0);
    const sumOI = oImp.reduce((a, b) => a + b, 0);
    const matched = Math.min(sumOE, sumOI);
    const Texp = cl.map((c, k) => (sumOE > 1e-9 ? (matched * oExp[k]) / sumOE : 0));
    const Timp = cl.map((c, k) => (sumOI > 1e-9 ? (matched * oImp[k]) / sumOI : 0));
    const mmFlows = [];
    if (matched > 1e-6) {
      cl.forEach((a, i) => cl.forEach((b, j) => {
        if (Texp[i] > 0 && Timp[j] > 0) mmFlows.push({ from: i, to: j, kwh: (Texp[i] * Timp[j]) / matched });
      }));
    }
    // hand the transfers down to homes, in proportion to what each still has / needs
    sim.clusters.forEach((c, k) => {
      const ids = c.homes;
      const priceIn = cl[k].price;
      if (Texp[k] > 0) {
        const lo = (i) => st[i].offer - st[i].soldPeer + (st[i].battSpare - st[i].battOffer);
        const left = ids.reduce((a, i) => a + lo(i), 0);
        ids.forEach((i) => {
          st[i].soldMM = left > 0 ? (Texp[k] * lo(i)) / left : 0;
        });
      }
      if (Timp[k] > 0) {
        const left = ids.reduce((a, i) => a + (st[i].req - st[i].boughtPeer), 0);
        ids.forEach((i) => {
          const share = left > 0 ? (Timp[k] * (st[i].req - st[i].boughtPeer)) / left : 0;
          st[i].boughtMM = share;
          st[i].valueBuy += share * priceIn;
        });
      }
    });
    // sellers across clusters are paid the importing clusters' price (weighted)
    const mmPrice = matched > 1e-6 ? cl.reduce((a, c, k) => a + Timp[k] * c.price, 0) / matched : 0;
    st.forEach((x) => { x.valueSell += x.soldMM * mmPrice; });

    // ---- batteries, then the grid ----
    const flowsGridIn = [];
    const flowsGridOut = [];
    homes.forEach((home, i) => {
      const x = st[i];
      const sold = x.soldPeer + x.soldMM;
      // what was sold comes from solar surplus first, then from the battery offer
      const fromSolar = Math.min(sold, x.sur);
      const fromBatt = Math.max(0, sold - fromSolar);
      let leftSur = x.sur - fromSolar;
      if (home.cap) {
        if (fromBatt > 0) {
          home.socSS -= fromBatt / P.ETA_D / home.cap;
          x.disBatt = fromBatt;
        }
        const room = (1 - home.socSS) * home.cap;
        const more = Math.max(0, Math.min(leftSur, home.rate * dt - x.chFirst, room / P.ETA_C));
        home.socSS += (more * P.ETA_C) / home.cap;
        leftSur -= more;
        x.ch = x.chFirst + more;
      }
      x.exp = leftSur;
      x.imp = Math.max(0, x.req - x.boughtPeer - x.boughtMM);
      if (x.imp > 1e-6) flowsGridIn.push({ to: i, kwh: x.imp });
      if (x.exp > 1e-6) flowsGridOut.push({ from: i, kwh: x.exp });
      home.socSS = Math.min(1, Math.max(0, home.socSS));

      const wear = P.WEAR * (x.ch + (x.disSelf + x.disBatt) / P.ETA_D);
      const costSS = x.imp * pg - x.exp * P.P_FEED + x.valueBuy - x.valueSell + wear;
      const own = stepOwn(home, x.s, x.d, pg);

      home.acc.impOwn += own.imp; home.acc.expOwn += own.exp; home.acc.costOwn += own.cost;
      home.acc.impSS += x.imp; home.acc.expSS += x.exp; home.acc.costSS += costSS;
      home.acc.buy += x.boughtPeer + x.boughtMM; home.acc.sell += sold;

      // the six household outputs (Section 5.3.1), as fractions of this step's surplus / shortfall
      const surBase = x.surRaw + fromBatt;
      const shBase = x.sh0;
      const step = home.rate * dt || 1;
      x.actions = [
        surBase > 1e-6 ? x.exp / surBase : 0,                            // a1 surplus -> grid
        shBase > 1e-6 ? x.imp / shBase : 0,                              // a2 shortfall <- grid
        surBase > 1e-6 ? sold / surBase : 0,                             // a3 surplus -> peers
        shBase > 1e-6 ? (x.boughtPeer + x.boughtMM) / shBase : 0,        // a4 shortfall <- peers
        home.cap ? x.ch / step : 0,                                      // a5 charge rate
        home.cap ? (x.disSelf + x.disBatt) / (step * P.ETA_D) : 0,       // a6 discharge rate
      ].map((v) => Math.max(0, Math.min(1, v)));
      x.own = own;
      home.last = x;
    });

    // ---- what a single flat market would have priced (for the attack comparison) ----
    const S_all = st.reduce((a, x) => a + x.offer, 0);
    const D_all = st.reduce((a, x) => a + x.req, 0);
    const Drep_all = st.reduce((a, x) => a + x.reqRep, 0);
    const flat = { honest: peerPrice(D_all, S_all, pg), reported: peerPrice(Drep_all, S_all, pg) };

    // ---- totals ----
    const sum = (f) => st.reduce((a, x) => a + f(x), 0);
    const impOwn = sum((x) => x.own.imp);
    const impSS = sum((x) => x.imp);
    const solar = sum((x) => x.s);
    const demand = sum((x) => x.d);
    const peerE = cl.reduce((a, c) => a + c.M, 0);
    const T = sim.tot;
    T.impOwn += impOwn; T.impSS += impSS;
    T.expOwn += sum((x) => x.own.exp); T.expSS += sum((x) => x.exp);
    T.solar += solar; T.demand += demand; T.peer += peerE; T.mm += matched;
    T.daySolar += solar;
    T.daySolarLocal += Math.max(0, solar - sum((x) => x.exp));
    T.daySolarLocalOwn += Math.max(0, solar - sum((x) => x.own.exp));

    sim.last = {
      t, h, pg, peak, st, cl, flat,
      mm: { exportScore, importScore, oExp, oImp, matched, Texp, Timp, price: mmPrice },
      flows: { peer: peerFlows, mm: mmFlows, gridIn: flowsGridIn, gridOut: flowsGridOut },
    };
    sim.hist.push({
      t, h,
      solarKW: solar / dt, demandKW: demand / dt,
      impOwnKW: impOwn / dt, impSSKW: impSS / dt,
      prices: cl.map((c) => c.price), pg,
      liar: sim.cond.liar, cloudy: cloudy,
      soc: homes.map((x) => x.socSS), socOwn: homes.map((x) => x.socOwn),
    });
    sim.t += 1;
    return sim.last;
  }

  // per-home relative cost savings and their Jain index
  function fairness(sim) {
    const sav = sim.homes.map((h) => {
      const base = h.acc.costOwn;
      return (base - h.acc.costSS) / Math.max(Math.abs(base), 0.25);
    });
    return { savings: sav, jfi: jain(sav.map((v) => Math.max(0, v))) };
  }

  function summary(sim) {
    const T = sim.tot;
    const saved = T.impOwn > 1e-6 ? 1 - T.impSS / T.impOwn : 0;
    const f = fairness(sim);
    return {
      impOwn: T.impOwn, impSS: T.impSS, saved,
      peer: T.peer, mm: T.mm,
      solarLocal: T.daySolar > 1e-6 ? T.daySolarLocal / T.daySolar : 0,
      solarLocalOwn: T.daySolar > 1e-6 ? T.daySolarLocalOwn / T.daySolar : 0,
      jfi: f.jfi, savings: f.savings,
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

  window.SolarSysCore = { P, BATTERIES, CATS, CLUSTERS, TABLE1, createSim, step, gridPrice, peerPrice, isPeak, hourOf, summary, fairness, jain };
})();
