// Dibujo del overlay sobre el video: esqueleto, arcos de ángulo, trayectoria y fantasma.
import { BONES, L, EXERCISES, frameAtTime, repAtTime, ghostPoints, phaseAt } from './analysis.js';

export const COLORS = {
  bone: 'rgba(255,255,255,0.92)',
  joint: '#ffffff',
  ghost: '#00d0aa',
  trail: '#338ced',
  ok: '#0aac23', warn: '#fbb315', bad: '#dc3c3d',
};

const JOINT_DEFS = {
  kn: (s) => [s.hip, s.kn, s.an], hip: (s) => [s.sh, s.hip, s.kn],
  el: (s) => [s.sh, s.el, s.wr], sh: (s) => [s.hip, s.sh, s.el],
};
const SIDE = {
  L: { sh: L.lSh, el: L.lEl, wr: L.lWr, hip: L.lHip, kn: L.lKn, an: L.lAn },
  R: { sh: L.rSh, el: L.rEl, wr: L.rWr, hip: L.rHip, kn: L.rKn, an: L.rAn },
};

function angleAt(a, b, c) {
  const a1 = Math.atan2(a.y - b.y, a.x - b.x), a2 = Math.atan2(c.y - b.y, c.x - b.x);
  let d = a2 - a1; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
  return { a1, d, deg: Math.abs(d) * 180 / Math.PI };
}

function pill(ctx, x, y, text, color, k) {
  ctx.font = `600 ${Math.round(13 * k)}px Inter, system-ui, sans-serif`;
  const w = ctx.measureText(text).width + 14 * k, h = 22 * k;
  ctx.fillStyle = 'rgba(12,12,14,0.82)';
  ctx.beginPath(); ctx.roundRect(x, y - h / 2, w, h, 6 * k); ctx.fill();
  ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x + 7 * k, y, 3.5 * k, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#f2f2f2'; ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 14 * k, y + 0.5);
}

function drawSkeleton(ctx, P, sx, sy, k, color, width, alpha = 1, dashed = false) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color; ctx.lineWidth = width * k; ctx.lineCap = 'round';
  if (dashed) ctx.setLineDash([6 * k, 5 * k]);
  for (const [a, b] of BONES) {
    ctx.beginPath(); ctx.moveTo(P[a].x * sx, P[a].y * sy); ctx.lineTo(P[b].x * sx, P[b].y * sy); ctx.stroke();
  }
  ctx.setLineDash([]);
  // cabeza
  const hd = { x: (P[L.lEar].x + P[L.rEar].x) / 2, y: (P[L.lEar].y + P[L.rEar].y) / 2 };
  const rr = Math.max(8, Math.hypot(P[L.lSh].x - P[L.rSh].x, P[L.lSh].y - P[L.rSh].y) * 0.28, Math.hypot(P[L.nose].x - hd.x, P[L.nose].y - hd.y) * 1.2);
  ctx.beginPath(); ctx.arc(hd.x * sx, hd.y * sy, rr * Math.min(sx, sy), 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

// Estado de la rep en el instante actual → color del ángulo
function liveStatus(res, rep, frame) {
  if (!rep) return {};
  const st = {};
  for (const c of rep.checks) if (c.status !== 'ok' && Math.abs(c.frame - frame) <= res.fps * 0.25) st[c.id] = c.status;
  return st;
}

export function drawOverlay(ctx, res, t, opts, cw, ch) {
  ctx.clearRect(0, 0, cw, ch);
  if (!res) return;
  const sx = cw / res.W, sy = ch / res.H;
  const k = Math.max(0.7, Math.min(1.8, cw / 900));
  const fi = frameAtTime(res, t);
  const P = res.pts[fi];
  const rep = repAtTime(res, t);
  const ex = EXERCISES[res.exercise];
  const S = SIDE[res.side];

  // trayectoria del punto seguido durante la rep actual
  if (opts.trail) {
    const key = ex.trail || (ex.trackPoint === 'hip' ? 'hip' : ex.trackPoint === 'wr' ? 'wr' : 'sh');
    const from = rep ? rep.i0 : Math.max(0, fi - Math.round(res.fps * 2));
    ctx.save(); ctx.lineWidth = 3 * k; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = from; i <= fi; i++) {
      const Q = res.pts[i];
      const p = res.view !== 'lateral'
        ? { x: (Q[SIDE.L[key]].x + Q[SIDE.R[key]].x) / 2, y: (Q[SIDE.L[key]].y + Q[SIDE.R[key]].y) / 2 }
        : Q[S[key]];
      if (i === from) ctx.moveTo(p.x * sx, p.y * sy); else ctx.lineTo(p.x * sx, p.y * sy);
    }
    ctx.strokeStyle = COLORS.trail; ctx.globalAlpha = 0.95; ctx.stroke();
    ctx.restore();
    // línea vertical de referencia (mediopié) para peso muerto / sentadilla en vista lateral
    if (res.view === 'lateral' && (res.exercise === 'deadlift' || res.exercise === 'squat')) {
      const fx = res.track.footX[fi] * sx;
      ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.setLineDash([4 * k, 6 * k]); ctx.lineWidth = 1.5 * k;
      ctx.beginPath(); ctx.moveTo(fx, 0); ctx.lineTo(fx, ch); ctx.stroke(); ctx.restore();
    }
  }

  // fantasma de la mejor repetición
  if (opts.ghost && rep && res.refRep && rep.n !== res.refRep) {
    const G = ghostPoints(res, t, opts.refRep || res.refRep);
    if (G) drawSkeleton(ctx, G, sx, sy, k, COLORS.ghost, 5, 0.75);
  }

  if (opts.skeleton) {
    drawSkeleton(ctx, P, sx, sy, k, COLORS.bone, 3.5);
    ctx.fillStyle = COLORS.joint;
    for (const [a, b] of BONES) for (const j of [a, b]) { ctx.beginPath(); ctx.arc(P[j].x * sx, P[j].y * sy, 3.2 * k, 0, Math.PI * 2); ctx.fill(); }
  }

  // arcos y etiquetas de ángulo
  if (opts.angles) {
    const live = liveStatus(res, rep, fi);
    const jointStatus = { kn: live.depth || live.valgus || live.lockout, hip: live.trunk || live.hipshoot || live.line || live.lockout, el: live.depth || live.lockout || live.top || live.bottom, sh: live.swing || live.lean };
    const sides = res.view !== 'lateral' ? ['L', 'R'] : [res.side];
    for (const side of sides) {
      for (const j of ex.joints) {
        const [ia, ib, ic] = JOINT_DEFS[j](SIDE[side]);
        const a = { x: P[ia].x * sx, y: P[ia].y * sy }, b = { x: P[ib].x * sx, y: P[ib].y * sy }, c = { x: P[ic].x * sx, y: P[ic].y * sy };
        const { a1, d, deg } = angleAt(a, b, c);
        const color = COLORS[jointStatus[j] || 'ok'];
        const r = 30 * k;
        ctx.save();
        ctx.fillStyle = color; ctx.globalAlpha = 0.22;
        ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.arc(b.x, b.y, r, a1, a1 + d, d < 0); ctx.closePath(); ctx.fill();
        ctx.globalAlpha = 1; ctx.strokeStyle = color; ctx.lineWidth = 2.5 * k;
        ctx.beginPath(); ctx.arc(b.x, b.y, r, a1, a1 + d, d < 0); ctx.stroke();
        ctx.restore();
        if (res.view !== 'lateral') continue; // en frontal/oblicua se etiqueta un solo valor promedio (abajo)
        const key = { kn: 'knee', hip: 'hip', el: 'elbow', sh: 'shoulder' }[j];
        const val = res.series[key]?.[fi];
        const shown = Number.isFinite(val) ? val : deg;
        // etiqueta del lado opuesto a la apertura del ángulo
        const bis = a1 + d / 2;
        const outward = Math.cos(bis) > 0 ? -1 : 1;
        const w = 52 * k;
        pill(ctx, outward < 0 ? b.x - r - w - 4 * k : b.x + r + 4 * k, b.y, `${Math.round(shown)}°`, color, k);
      }
    }
    if (res.view !== 'lateral') {
      // un valor por articulación (promedio 3D de ambos lados), a la derecha del cuerpo
      const xs = P.map((p) => p.x * sx).filter(Number.isFinite);
      const right = Math.max(...xs) + 14 * k;
      const names = { kn: 'Rodillas', hip: 'Caderas', el: 'Codos', sh: 'Hombros' };
      const labels = ex.joints.map((j) => {
        const key = { kn: 'knee', hip: 'hip', el: 'elbow', sh: 'shoulder' }[j];
        const y = { kn: (P[L.lKn].y + P[L.rKn].y) / 2, hip: (P[L.lHip].y + P[L.rHip].y) / 2, el: (P[L.lEl].y + P[L.rEl].y) / 2, sh: (P[L.lSh].y + P[L.rSh].y) / 2 }[j] * sy;
        return { y, text: `${names[j]} ≈ ${Math.round(res.series[key][fi])}°`, color: COLORS[jointStatus[j] || 'ok'] };
      }).sort((a, b) => a.y - b.y);
      // separa etiquetas que se superponen
      for (let i = 1; i < labels.length; i++) labels[i].y = Math.max(labels[i].y, labels[i - 1].y + 27 * k);
      for (const lb of labels) pill(ctx, right, lb.y, lb.text, lb.color, k);
      // guías de alineación rodilla‑pie (solo frontal)
      if (res.view === 'frontal' && ex.joints.includes('kn')) {
        ctx.save(); ctx.setLineDash([4 * k, 5 * k]); ctx.lineWidth = 1.5 * k;
        ctx.strokeStyle = live.valgus ? COLORS[live.valgus] : 'rgba(255,255,255,0.45)';
        for (const [an, hp] of [[L.lAn, L.lHip], [L.rAn, L.rHip]]) {
          ctx.beginPath(); ctx.moveTo(P[an].x * sx, P[an].y * sy); ctx.lineTo(P[an].x * sx, P[hp].y * sy); ctx.stroke();
        }
        ctx.restore();
      }
    }
    // inclinación del tronco
    if (res.view === 'lateral' && ex.chart.includes('trunk')) {
      const hp = { x: P[S.hip].x * sx, y: P[S.hip].y * sy };
      const len = 70 * k;
      ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.setLineDash([3 * k, 4 * k]); ctx.lineWidth = 1.5 * k;
      ctx.beginPath(); ctx.moveTo(hp.x, hp.y); ctx.lineTo(hp.x, hp.y - len); ctx.stroke(); ctx.restore();
      const trunkC = COLORS[live.trunk || live.lean || 'ok'];
      pill(ctx, hp.x - 84 * k, hp.y - len * 0.6, `Tronco ${Math.round(res.series.trunk[fi])}°`, trunkC, k);
    }
  }

  // HUD
  if (opts.hud) {
    ctx.save();
    const x = 14 * k, y = 14 * k, w = 210 * k, h = rep ? 84 * k : 46 * k;
    ctx.fillStyle = 'rgba(12,12,14,0.78)'; ctx.beginPath(); ctx.roundRect(x, y, w, h, 10 * k); ctx.fill();
    ctx.fillStyle = '#9c9c9c'; ctx.font = `500 ${Math.round(11 * k)}px Inter, system-ui, sans-serif`; ctx.textBaseline = 'top';
    ctx.fillText(res.exerciseName.toUpperCase(), x + 12 * k, y + 10 * k);
    ctx.fillStyle = '#efefef'; ctx.font = `700 ${Math.round(16 * k)}px Inter, system-ui, sans-serif`;
    if (rep) {
      ctx.fillText(`Rep ${rep.n}/${res.reps.length}`, x + 12 * k, y + 26 * k);
      const sc = rep.score, col = sc >= 85 ? COLORS.ok : sc >= 70 ? COLORS.warn : COLORS.bad;
      ctx.fillStyle = col; ctx.textAlign = 'right'; ctx.fillText(`${Math.round(sc)}`, x + w - 12 * k, y + 26 * k);
      ctx.textAlign = 'left';
      const u = phaseAt(rep, t);
      const phase = u < 0.45 ? ex.phases[0] : u <= 0.55 ? 'Pausa' : ex.phases[1];
      ctx.fillStyle = '#9c9c9c'; ctx.font = `500 ${Math.round(12 * k)}px Inter, system-ui, sans-serif`;
      ctx.fillText(`${phase} · ${Math.abs(res.vel[fi]).toFixed(2)} m/s`, x + 12 * k, y + 50 * k);
      // barra de fase
      ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fillRect(x + 12 * k, y + 70 * k, w - 24 * k, 4 * k);
      ctx.fillStyle = COLORS.trail; ctx.fillRect(x + 12 * k, y + 70 * k, (w - 24 * k) * u, 4 * k);
    } else {
      ctx.fillStyle = '#9c9c9c'; ctx.font = `500 ${Math.round(12 * k)}px Inter, system-ui, sans-serif`;
      ctx.fillText('Fuera de repetición', x + 12 * k, y + 26 * k);
    }
    ctx.restore();
    if (opts.ghost && rep && res.refRep && rep.n !== res.refRep) {
      pill(ctx, x, y + h + 18 * k, `Fantasma: rep ${opts.refRep || res.refRep}`, COLORS.ghost, k);
    }
  }
}
