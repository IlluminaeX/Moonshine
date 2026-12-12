// Hover tips in Moonshine's own look, in place of the plain Windows boxes. Any element with a title shows one:
// the title is held back while the tip is up (so Windows doesn't draw its own too) and put back afterwards.
(() => {
  const tip = document.createElement('div');
  tip.id = 'tip';
  tip.className = 'tip hidden';
  tip.setAttribute('role', 'tooltip');
  document.body.append(tip);

  let owner = null;
  let timer = 0;

  function hide() {
    clearTimeout(timer);
    tip.classList.add('hidden');
    if (owner) {
      if (owner.dataset.tip !== undefined && !owner.hasAttribute('title')) owner.setAttribute('title', owner.dataset.tip);
      delete owner.dataset.tip;
      owner = null;
    }
  }

  function show() {
    if (!owner) return;
    tip.textContent = owner.dataset.tip;
    tip.classList.remove('hidden');
    const r = owner.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    const below = r.bottom + 8 + h <= window.innerHeight;
    tip.style.left = `${left}px`;
    tip.style.top = `${below ? r.bottom + 8 : Math.max(8, r.top - h - 8)}px`;
  }

  document.addEventListener('mouseover', (e) => {
    const target = e.target instanceof Element ? e.target.closest('[title], [data-tip]') : null;
    if (target === owner) return;
    hide();
    if (!target) return;
    const text = target.getAttribute('title');
    if (text === null && target.dataset.tip === undefined) return;
    if (text !== null) {
      target.dataset.tip = text;
      target.removeAttribute('title');
    }
    if (!target.dataset.tip) { owner = target; return hide(); }
    owner = target;
    timer = setTimeout(show, 350);
  });
  document.addEventListener('mouseout', (e) => { if (!e.relatedTarget || !owner || !owner.contains(e.relatedTarget)) hide(); });
  for (const type of ['mousedown', 'keydown', 'wheel', 'blur']) window.addEventListener(type, hide, true);
})();
