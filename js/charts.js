// Gráficos SVG con tooltip. Colores por rol (variables CSS --series-N).
import { SERIES_LABELS, phaseCurve, EXERCISES } from './analysis.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
};
const niceTicks = (lo, hi, n = 4) => {
  const step0 = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || step0;
  const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
};
const seriesColor = (i) => `var(--series-${i + 1})`;

function legend(container, items) {
  const lg = document.createElement('div'); lg.className = 'legend';
  for (const it of items) {
    const s = document.createElement('span');
    s.innerHTML = `<i style="background:${it.color}${it.dash ? ';background:none;border-top:2px dashed ' + it.color + ';height:0' : ''}"></i>${it.label}`;
    lg.appendChild(s);
  }
  container.appendChild(lg);
}

function tooltip(container) {
  let tip = container.querySelector('.tip');
  if (!tip) { tip = document.createElement('div'); tip.className = 'tip'; container.appendChild(tip); }
  return tip;
}

// ---------- línea de tiempo de ángulos ----------
export function timelineChart(container, res, { onSeek } = {}) {
  container.innerHTML = '';
  const ex = EXERCISES[res.exercise];
  const keys = ex.chart;
  legend(container, keys.map((k, i) => ({ label: SERIES_LABELS[k], color: seriesColor(i) })));
  const wrap = document.createElement('div'); wrap.className = 'svgwrap'; container.appendChild(wrap);
  const W = wrap.clientWidth || 640, H = 220, m = { l: 40, r: 14, t: 10, b: 26 };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', height: H, role: 'img', 'aria-label': 'Ángulos articulares a lo largo del video' }, wrap);
  const t0 = res.t[0], t1 = res.t[res.n - 1];
  const allV = keys.flatMap((k) => res.series[k]).filter(Number.isFinite);
  const lo = Math.max(0, Math.floor(Math.min(...allV) / 10) * 10), hi = Math.min(180, Math.ceil(Math.max(...allV) / 10) * 10);
  const X = (t) => m.l + (t - t0) / (t1 - t0) * (W - m.l - m.r);
  const Y = (v) => H - m.b - (v - lo) / (hi - lo || 1) * (H - m.t - m.b);
  // bandas de repetición
  for (const r of res.reps) {
    el('rect', { x: X(r.t0), y: m.t, width: Math.max(1, X(r.t1) - X(r.t0)), height: H - m.t - m.b, class: 'repband' }, svg);
    // en pantallas angostas se rotulan solo algunas reps para que no se encimen
    const every = Math.ceil(22 / Math.max(1, (W - m.l - m.r) / res.reps.length));
    if ((r.n - 1) % every === 0) {
      const tx = el('text', { x: (X(r.t0) + X(r.t1)) / 2, y: m.t + 12, class: 'axis', 'text-anchor': 'middle' }, svg);
      tx.textContent = `R${r.n}`;
    }
  }
  for (const v of niceTicks(lo, hi, 4)) {
    el('line', { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v), class: 'grid' }, svg);
    el('text', { x: m.l - 6, y: Y(v) + 4, class: 'axis', 'text-anchor': 'end' }, svg).textContent = `${v}°`;
  }
  for (const v of niceTicks(t0, t1, 6)) {
    el('text', { x: X(v), y: H - 8, class: 'axis', 'text-anchor': 'middle' }, svg).textContent = `${v}s`;
  }
  keys.forEach((k, i) => {
    let d = '';
    res.series[k].forEach((v, j) => { if (Number.isFinite(v)) d += `${d ? 'L' : 'M'}${X(res.t[j]).toFixed(1)},${Y(v).toFixed(1)}`; });
    el('path', { d, fill: 'none', stroke: seriesColor(i), 'stroke-width': 2, 'stroke-linejoin': 'round' }, svg);
  });
  const play = el('line', { y1: m.t, y2: H - m.b, class: 'playhead' }, svg);
  const hov = el('line', { y1: m.t, y2: H - m.b, class: 'crosshair', visibility: 'hidden' }, svg);
  const dots = keys.map((_, i) => el('circle', { r: 4, fill: seriesColor(i), stroke: 'var(--surface-1)', 'stroke-width': 2, visibility: 'hidden' }, svg));
  const hit = el('rect', { x: m.l, y: 0, width: W - m.l - m.r, height: H, fill: 'transparent', style: 'cursor:crosshair' }, svg);
  const tip = tooltip(wrap);
  const toT = (ev) => { const b = svg.getBoundingClientRect(); const px = (ev.clientX - b.left) / b.width * W; return t0 + (px - m.l) / (W - m.l - m.r) * (t1 - t0); };
  hit.addEventListener('pointermove', (ev) => {
    const t = Math.max(t0, Math.min(t1, toT(ev)));
    const j = Math.round((t - t0) * res.fps);
    hov.setAttribute('x1', X(t)); hov.setAttribute('x2', X(t)); hov.setAttribute('visibility', 'visible');
    keys.forEach((k, i) => { dots[i].setAttribute('cx', X(res.t[j])); dots[i].setAttribute('cy', Y(res.series[k][j])); dots[i].setAttribute('visibility', 'visible'); });
    const rep = res.reps.find((r) => t >= r.t0 && t <= r.t1);
    tip.innerHTML = `<b>${t.toFixed(2)} s${rep ? ` · Rep ${rep.n}` : ''}</b>` + keys.map((k, i) => `<div><i style="background:${seriesColor(i)}"></i>${SERIES_LABELS[k]}<span>${Math.round(res.series[k][j])}°</span></div>`).join('');
    const b = svg.getBoundingClientRect(); const px = ev.clientX - b.left;
    tip.style.left = `${Math.min(px + 14, b.width - 200)}px`; tip.style.top = '8px'; tip.style.display = 'block';
  });
  hit.addEventListener('pointerleave', () => { tip.style.display = 'none'; hov.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); });
  hit.addEventListener('click', (ev) => onSeek?.(Math.max(t0, Math.min(t1, toT(ev)))));
  return { setTime(t) { play.setAttribute('x1', X(t)); play.setAttribute('x2', X(t)); } };
}

// ---------- comparación de reps por fase ----------
export function phaseChart(container, res, { highlight } = {}) {
  container.innerHTML = '';
  const ex = EXERCISES[res.exercise];
  const key = ex.signal;
  if (!res.reps.length) { container.innerHTML = '<p class="muted">Sin repeticiones detectadas.</p>'; return; }
  const reps = res.reps.slice(0, 8);
  legend(container, reps.map((r, i) => ({ label: `Rep ${r.n}${r.n === res.refRep ? ' (mejor)' : ''}`, color: seriesColor(i) })));
  const wrap = document.createElement('div'); wrap.className = 'svgwrap'; container.appendChild(wrap);
  const W = wrap.clientWidth || 400, H = 200, m = { l: 40, r: 12, t: 10, b: 26 };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', height: H, role: 'img', 'aria-label': `${SERIES_LABELS[key]} por fase de repetición` }, wrap);
  const curves = reps.map((r) => phaseCurve(res, r, key));
  const all = curves.flat().map((p) => p.v).filter(Number.isFinite);
  const lo = Math.floor(Math.min(...all) / 10) * 10, hi = Math.ceil(Math.max(...all) / 10) * 10;
  const X = (u) => m.l + u * (W - m.l - m.r), Y = (v) => H - m.b - (v - lo) / (hi - lo || 1) * (H - m.t - m.b);
  for (const v of niceTicks(lo, hi, 4)) {
    el('line', { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v), class: 'grid' }, svg);
    el('text', { x: m.l - 6, y: Y(v) + 4, class: 'axis', 'text-anchor': 'end' }, svg).textContent = `${v}°`;
  }
  for (const [u, lab] of [[0, 'Inicio'], [0.5, 'Fondo'], [1, 'Fin']]) {
    el('text', { x: X(u), y: H - 8, class: 'axis', 'text-anchor': u === 0 ? 'start' : u === 1 ? 'end' : 'middle' }, svg).textContent = lab;
  }
  el('line', { x1: X(0.5), x2: X(0.5), y1: m.t, y2: H - m.b, class: 'grid', 'stroke-dasharray': '3 4' }, svg);
  curves.forEach((c, i) => {
    const d = c.map((p, j) => `${j ? 'L' : 'M'}${X(p.u).toFixed(1)},${Y(p.v).toFixed(1)}`).join('');
    const isHi = highlight == null || highlight === reps[i].n;
    el('path', { d, fill: 'none', stroke: seriesColor(i), 'stroke-width': isHi ? 2.5 : 1.5, opacity: isHi ? 1 : 0.35 }, svg);
  });
  const hov = el('line', { y1: m.t, y2: H - m.b, class: 'crosshair', visibility: 'hidden' }, svg);
  const hit = el('rect', { x: m.l, y: 0, width: W - m.l - m.r, height: H, fill: 'transparent' }, svg);
  const tip = tooltip(wrap);
  hit.addEventListener('pointermove', (ev) => {
    const b = svg.getBoundingClientRect(); const px = (ev.clientX - b.left) / b.width * W;
    const u = Math.max(0, Math.min(1, (px - m.l) / (W - m.l - m.r)));
    const j = Math.round(u * (curves[0].length - 1));
    hov.setAttribute('x1', X(u)); hov.setAttribute('x2', X(u)); hov.setAttribute('visibility', 'visible');
    tip.innerHTML = `<b>${Math.round(u * 100)}% de la rep</b>` + curves.map((c, i) => `<div><i style="background:${seriesColor(i)}"></i>Rep ${reps[i].n}<span>${Math.round(c[j].v)}°</span></div>`).join('');
    tip.style.left = `${Math.min(ev.clientX - b.left + 14, b.width - 170)}px`; tip.style.top = '8px'; tip.style.display = 'block';
  });
  hit.addEventListener('pointerleave', () => { tip.style.display = 'none'; hov.setAttribute('visibility', 'hidden'); });
}

// ---------- barras por rep (una sola medida) ----------
export function barChart(container, res, { metric, label, unit, digits = 2, onPick }) {
  container.innerHTML = '';
  if (!res.reps.length) return;
  const wrap = document.createElement('div'); wrap.className = 'svgwrap'; container.appendChild(wrap);
  const W = wrap.clientWidth || 300, H = 170, m = { l: 36, r: 8, t: 22, b: 24 };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', height: H, role: 'img', 'aria-label': label }, wrap);
  const vals = res.reps.map((r) => r[metric]);
  const hi = Math.max(...vals.filter(Number.isFinite)) * 1.15 || 1;
  const n = vals.length, bw = Math.min(46, (W - m.l - m.r) / n - 2);
  const X = (i) => m.l + (i + 0.5) * (W - m.l - m.r) / n, Y = (v) => H - m.b - v / hi * (H - m.t - m.b);
  for (const v of niceTicks(0, hi, 3)) {
    el('line', { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v), class: 'grid' }, svg);
    el('text', { x: m.l - 6, y: Y(v) + 4, class: 'axis', 'text-anchor': 'end' }, svg).textContent = v;
  }
  const tip = tooltip(wrap);
  vals.forEach((v, i) => {
    if (!Number.isFinite(v)) return;
    const x = X(i) - bw / 2, y = Y(v), h = H - m.b - y;
    // barra con extremo superior redondeado (4px) anclada a la base
    const r = Math.min(4, h, bw / 2);
    const d = `M${x},${H - m.b}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${H - m.b}Z`;
    const bar = el('path', { d, fill: 'var(--series-1)', class: 'bar' }, svg);
    const slot = (W - m.l - m.r) / n, every = Math.ceil(24 / slot);
    if (slot >= 7 * (digits + 2)) el('text', { x: X(i), y: y - 6, class: 'val', 'text-anchor': 'middle' }, svg).textContent = v.toFixed(digits);
    if (i % every === 0) el('text', { x: X(i), y: H - 8, class: 'axis', 'text-anchor': 'middle' }, svg).textContent = `R${res.reps[i].n}`;
    const hit = el('rect', { x: X(i) - (W - m.l - m.r) / n / 2, y: m.t - 10, width: (W - m.l - m.r) / n, height: H - m.t - m.b + 10, fill: 'transparent', style: 'cursor:pointer' }, svg);
    hit.addEventListener('pointerenter', () => { bar.classList.add('hover'); tip.innerHTML = `<b>Rep ${res.reps[i].n}</b><div>${label}<span>${v.toFixed(digits)} ${unit}</span></div>`; tip.style.left = `${Math.min(X(i) / W * svg.getBoundingClientRect().width + 10, svg.getBoundingClientRect().width - 160)}px`; tip.style.top = '4px'; tip.style.display = 'block'; });
    hit.addEventListener('pointerleave', () => { bar.classList.remove('hover'); tip.style.display = 'none'; });
    hit.addEventListener('click', () => onPick?.(res.reps[i]));
  });
}
