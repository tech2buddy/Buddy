// Home hero motion: pointer parallax, scroll turn, R700 count-up and SVG (SMIL) pause control.
// Parallax writes individual translate/rotate/transform values straight onto each layer, so a
// frame costs a few compositor updates and never a style recalculation of the whole hero.
(() => {
  const hero = document.querySelector('.hero');
  const art = document.querySelector('.hero-art');
  if (!hero || !art) return;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
  const userPaused = () => document.body.classList.contains('motion-paused');
  const offScreen = () => art.classList.contains('art-out-of-view');

  // Orbit satellites and ring sheen are SVG animations, which CSS cannot pause.
  const animatedSvgs = [...art.querySelectorAll('.hero-orbits, .ring-sheen')];
  const syncSvg = () => {
    const stop = reduce.matches || userPaused() || offScreen();
    animatedSvgs.forEach(svg => { if (svg.pauseAnimations) stop ? svg.pauseAnimations() : svg.unpauseAnimations(); });
  };
  syncSvg();

  // Count the amount up once the card itself is mostly on screen, and not while paused.
  const count = art.querySelector('[data-count-to]');
  let countPending = Boolean(count) && !reduce.matches;
  let countCardVisible = false;
  const startCount = () => {
    if (!countPending || !countCardVisible || userPaused()) return;
    countPending = false;
    const target = Number(count.dataset.countTo);
    const start = performance.now() + 1150;
    const duration = 1400;
    const tick = now => {
      const t = Math.min(1, Math.max(0, (now - start) / duration));
      const eased = 1 - Math.pow(1 - t, 4);
      count.textContent = String(Math.round((eased * target) / 10) * 10);
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  if (countPending) {
    if ('IntersectionObserver' in window) {
      count.textContent = '0';
      const countObserver = new IntersectionObserver(entries => {
        countCardVisible = entries.some(entry => entry.isIntersecting);
        startCount();
        if (!countPending) countObserver.disconnect();
      }, { threshold: 0.6 });
      countObserver.observe(count.closest('.glass-note') || count);
    } else {
      countPending = false;
    }
  }

  // Layers and how far each one travels at full pointer offset (px). Opposite signs read as depth.
  const layer = selector => art.querySelector(selector);
  const glow = layer('.hero-glow');
  const orbits = layer('.hero-orbits');
  const shadow = layer('.hero-shadow');
  const ring = layer('.hero-ring');
  const topCard = layer('.label-top');
  const noteCard = layer('.glass-note');

  let targetX = 0, targetY = 0, x = 0, y = 0, scroll = 0, frame = 0;
  const scrollTarget = () => {
    if (reduce.matches || userPaused()) return 0;
    const bounds = hero.getBoundingClientRect();
    return Math.min(1, Math.max(0, -bounds.top / Math.max(1, bounds.height)));
  };
  const write = () => {
    if (glow) glow.style.translate = `${(x * 46).toFixed(1)}px ${(y * 34).toFixed(1)}px`;
    if (orbits) orbits.style.translate = `${(x * 8).toFixed(1)}px ${(y * 6).toFixed(1)}px`;
    if (shadow) shadow.style.translate = `${(x * 10).toFixed(1)}px 0px`;
    if (ring) {
      ring.style.translate = `${(x * 16).toFixed(1)}px ${(y * 12).toFixed(1)}px`;
      ring.style.rotate = `${(scroll * 16).toFixed(2)}deg`;
    }
    if (topCard) topCard.style.transform = `translate3d(${(x * -26).toFixed(1)}px, ${(y * -18).toFixed(1)}px, 0)`;
    if (noteCard) noteCard.style.transform = `translate3d(${(x * 30).toFixed(1)}px, ${(y * 22).toFixed(1)}px, 0)`;
  };
  const step = () => {
    const s = scrollTarget();
    x += (targetX - x) * 0.08;
    y += (targetY - y) * 0.08;
    scroll += (s - scroll) * 0.14;
    const moving = Math.abs(targetX - x) > 0.001 || Math.abs(targetY - y) > 0.001 || Math.abs(s - scroll) > 0.001;
    if (!moving) { x = targetX; y = targetY; scroll = s; }
    write();
    frame = moving ? requestAnimationFrame(step) : 0;
  };
  const kick = () => { if (!frame) frame = requestAnimationFrame(step); };

  // Read the art's position once per frame at most, not on every pointer event.
  let artBounds = null;
  const refreshBounds = () => { artBounds = null; };
  window.addEventListener('resize', refreshBounds, { passive: true });
  window.addEventListener('scroll', refreshBounds, { passive: true });

  hero.addEventListener('pointermove', event => {
    if (!finePointer.matches || reduce.matches || userPaused()) return;
    artBounds = artBounds || art.getBoundingClientRect();
    targetX = Math.max(-1, Math.min(1, (event.clientX - (artBounds.left + artBounds.width / 2)) / (artBounds.width / 2)));
    targetY = Math.max(-1, Math.min(1, (event.clientY - (artBounds.top + artBounds.height / 2)) / (artBounds.height / 2)));
    kick();
  });
  hero.addEventListener('pointerleave', () => { targetX = 0; targetY = 0; kick(); });
  window.addEventListener('scroll', () => { if (!offScreen() || scroll > 0) kick(); }, { passive: true });

  const settle = () => {
    syncSvg();
    startCount();
    if (userPaused()) { targetX = 0; targetY = 0; }
    kick();
  };
  new MutationObserver(settle).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  new MutationObserver(settle).observe(art, { attributes: true, attributeFilter: ['class'] });
  reduce.addEventListener('change', settle);
})();
