/* =========================================================
   Anany Pratap Gupta — site interactions (no dependencies)
   1. nav  2. scroll reveal  3. figure tabs + lightbox  4. stat count-up  5. demo switcher
   (the demos live in assets/js/darpan-*.js and assets/js/solarsys-*.js)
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

  /* ---------- 5. DEMO SWITCHER ---------- */
  const dTabs = [...document.querySelectorAll('.demo-switch [role="tab"]')];
  const showDemo = (name, focus) => {
    if (!dTabs.some((t) => t.dataset.pane === name)) return;
    dTabs.forEach((t) => {
      const on = t.dataset.pane === name;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const pane = document.getElementById(t.getAttribute('aria-controls'));
      if (pane) pane.hidden = !on;
      if (on && focus) t.focus();
    });
  };
  dTabs.forEach((t, i) => {
    t.addEventListener('click', () => showDemo(t.dataset.pane));
    t.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const next = dTabs[(i + (e.key === 'ArrowRight' ? 1 : dTabs.length - 1)) % dTabs.length];
      showDemo(next.dataset.pane, true);
    });
  });
  const demoFromHash = () => {
    const m = location.hash.match(/^#demo-(darpan|solarsys)$/);
    if (m) showDemo(m[1]);
  };
  demoFromHash();
  window.addEventListener('hashchange', demoFromHash);
  document.querySelectorAll('[data-demo]').forEach((a) => a.addEventListener('click', () => showDemo(a.dataset.demo)));

  const year = document.getElementById('year');
  if (year) year.textContent = String(new Date().getFullYear());

  /* ---------- 6. STICKY LINKEDIN BAR (phones) ---------- */
  const sticky = document.querySelector('.m-sticky');
  const mainCta = document.querySelector('.mc-linkedin');
  if (sticky && mainCta && 'IntersectionObserver' in window) {
    const links = sticky.querySelectorAll('a');
    new IntersectionObserver(([e]) => {
      const show = !e.isIntersecting && e.boundingClientRect.top < 0;
      sticky.classList.toggle('show', show);
      sticky.setAttribute('aria-hidden', String(!show));
      links.forEach((a) => (show ? a.removeAttribute('tabindex') : a.setAttribute('tabindex', '-1')));
    }).observe(mainCta);
  }
})();
