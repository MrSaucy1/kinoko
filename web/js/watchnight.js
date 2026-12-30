// Watch Night: the season picks a mood, the dice pick three films. The one festive screen of Kinoko.
import { api, h, icon, go, toast, act, mountLayer, calm, move } from './core.js';

// Seasonal particles are drawn as shapes (not emoji) so they look the same on every device.
const PARTICLE_COLORS = { snow: ['#ffffff', '#d9cfff'], leaves: ['#f59e0b', '#ea580c', '#b89cff'], hearts: ['#ff6fb5', '#ffb3d5'], bats: ['#ff7a1a', '#b266ff'], petals: ['#fbcfe8', '#d8b4fe'], fireflies: ['#fde68a', '#facc15'] };
function drawParticle(ctx, kind, s) {
  ctx.beginPath();
  if (kind === 'snow' || kind === 'fireflies') ctx.arc(0, 0, s * 0.22, 0, 6.283);
  else if (kind === 'hearts') { const r = s * 0.3; ctx.moveTo(0, r); ctx.bezierCurveTo(-r * 2, -r * 0.4, -r * 0.8, -r * 1.7, 0, -r * 0.6); ctx.bezierCurveTo(r * 0.8, -r * 1.7, r * 2, -r * 0.4, 0, r); }
  else if (kind === 'bats') { const r = s * 0.5; ctx.moveTo(0, -r * 0.2); ctx.quadraticCurveTo(r * 0.5, -r * 0.9, r, -r * 0.1); ctx.quadraticCurveTo(r * 0.6, 0, r * 0.4, r * 0.5); ctx.quadraticCurveTo(0, 0, -r * 0.4, r * 0.5); ctx.quadraticCurveTo(-r * 0.6, 0, -r, -r * 0.1); ctx.quadraticCurveTo(-r * 0.5, -r * 0.9, 0, -r * 0.2); }
  else { ctx.ellipse(0, 0, s * 0.42, s * 0.2, 0, 0, 6.283); } // leaves, petals
  ctx.fill();
}
function particleCanvas(kind) {
  const c = h('canvas', { 'aria-hidden': 'true' }), ctx = c.getContext('2d'), colors = PARTICLE_COLORS[kind] || PARTICLE_COLORS.snow, parts = [];
  let w, hgt, raf;
  const resize = () => { w = c.width = innerWidth; hgt = c.height = innerHeight; };
  resize(); window.addEventListener('resize', resize);
  for (let i = 0; i < 54; i++) parts.push({ x: Math.random(), y: Math.random(), s: 8 + Math.random() * 18, v: 0.0006 + Math.random() * 0.0016, d: Math.random() * 6.28, c: colors[i % colors.length], r: Math.random() * 6.28 });
  const rising = kind === 'fireflies' || kind === 'hearts';
  const tick = () => {
    ctx.clearRect(0, 0, w, hgt);
    for (const p of parts) {
      p.y += rising ? -p.v : p.v; p.d += 0.012; p.r += 0.012;
      if (p.y > 1.05) p.y = -0.05; if (p.y < -0.05) p.y = 1.05;
      ctx.save(); ctx.translate((p.x + Math.sin(p.d) * 0.02) * w, p.y * hgt); ctx.rotate(kind === 'hearts' ? Math.sin(p.r) * 0.3 : p.r);
      ctx.globalAlpha = kind === 'fireflies' ? 0.2 + Math.abs(Math.sin(p.d * 3)) * 0.6 : 0.4; ctx.fillStyle = p.c;
      drawParticle(ctx, kind, p.s); ctx.restore();
    }
    raf = requestAnimationFrame(tick);
  };
  tick();
  c.stop = () => { cancelAnimationFrame(raf); window.removeEventListener('resize', resize); };
  return c;
}

export async function openWatchNight() {
  let data; try { data = await api('/api/watchnight'); } catch (e) { toast(e.message, 'bad'); return; }
  if (!data.picks.length) { toast('Voeg eerst films toe om te kunnen dobbelen.'); return; }
  const canvas = calm() ? null : particleCanvas(data.theme.particle), cards = h('div.wn-cards');
  const rollBtn = h('button.btn.primary.lg', { onclick: () => roll(false) }, icon('dice'), 'Opnieuw dobbelen');
  const vote = h('button.btn.lg', { title: 'Open een kamer waarin iedereen op één van deze drie stemt', onclick: (e) => act(e.currentTarget, async () => { const r = await api('/api/watch/vote', { method: 'POST', body: { titleIds: data.picks.map((p) => p.id) } }); close(); go(r.path); }) }, icon('users'), 'Samen stemmen');
  const el = h('div.wn', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Watch Night' }, canvas, h('button.icon-btn', { 'aria-label': 'Watch Night sluiten', onclick: () => close() }, icon('x')),
    h('div.wn-in', h('h1.title', data.theme.name), h('p', data.theme.tagline), cards, h('div.row.wrap', { style: { justifyContent: 'center' } }, rollBtn, vote), h('p.muted.small', `Gekozen uit ${data.poolSize} films die bij dit moment passen.`)));
  const unmount = mountLayer(el), onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  let seen = [], closed = false;
  function close() { if (closed) return; closed = true; if (canvas) canvas.stop(); document.removeEventListener('keydown', onKey); unmount(); }

  async function roll(first) {
    rollBtn.disabled = true; rollBtn.classList.add('rolling');
    if (!first) { try { data = await api(`/api/watchnight?exclude=${seen.join(',')}`); } catch (e) { toast(e.message, 'bad'); } }
    seen = [...seen, ...data.picks.map((p) => p.id)].slice(-12);
    cards.replaceChildren();
    data.picks.forEach((p, i) => {
      // A strip of posters that slows down onto the pick.
      const strip = [...data.reel.filter((u) => u !== p.poster)].sort(() => Math.random() - 0.5).slice(0, 9);
      const reel = h('div.wn-reel', strip.map((u) => h('img', { src: u, alt: '' })), p.poster ? h('img', { src: p.poster, alt: '' }) : h('div.fallback.title', { style: { display: 'grid', placeItems: 'center', padding: '12px' } }, p.title));
      const slot = h('button.wn-slot', { 'aria-label': p.title, onclick: () => { close(); go(`/titel/${p.id}`); } }, reel), card = h('div.wn-card', slot, h('div.cap', h('b', p.title), h('span', [p.year, p.fit].filter(Boolean).join(', '))));
      cards.append(card);
      const land = () => { slot.classList.add('landed'); card.classList.add('show'); if (i === data.picks.length - 1) { rollBtn.disabled = false; rollBtn.classList.remove('rolling'); if (document.activeElement === document.body) rollBtn.focus({ preventScroll: true }); } };
      requestAnimationFrame(() => {
        const end = `translateY(-${slot.clientHeight * strip.length}px)`, a = move(reel, [{ transform: 'none' }, { transform: end }], 1500 + i * 650, 'ease', { easing: 'cubic-bezier(.12,.72,.18,1)', fill: 'forwards' });
        if (a) a.onfinish = land; else { reel.style.transform = end; land(); }
      });
    });
  }
  roll(true); rollBtn.focus({ preventScroll: true });
}
