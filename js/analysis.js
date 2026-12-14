// Motor de análisis biomecánico. Sin DOM: se puede probar en Node.
// Entrada: poseData = { width, height, fps, frames: [{ t, lm: [{x,y,z,v}] | null }] }
// (lm en coordenadas normalizadas de imagen, 33 puntos BlazePose)

export const L = {
  nose: 0, lEar: 7, rEar: 8,
  lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16,
  lHip: 23, rHip: 24, lKn: 25, rKn: 26, lAn: 27, rAn: 28,
  lHeel: 29, rHeel: 30, lFoot: 31, rFoot: 32,
};

export const BONES = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28],
  [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32],
];

// ---------- utilidades numéricas ----------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
export function percentile(arr, p) {
  const a = arr.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const i = clamp((a.length - 1) * p, 0, a.length - 1);
  const lo = Math.floor(i), hi = Math.ceil(i);
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
}
const median = (a) => percentile(a, 0.5);

function interpolateGaps(arr) {
  const out = arr.slice();
  const n = out.length;
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(out[i])) {
      if (last >= 0 && i - last > 1) {
        for (let k = last + 1; k < i; k++) out[k] = out[last] + (out[i] - out[last]) * (k - last) / (i - last);
      } else if (last < 0) {
        for (let k = 0; k < i; k++) out[k] = out[i];
      }
      last = i;
    }
  }
  if (last >= 0) for (let k = last + 1; k < n; k++) out[k] = out[last];
  return out;
}

export function gaussianSmooth(arr, sigma) {
  if (sigma <= 0.3) return arr.slice();
  const r = Math.ceil(sigma * 3);
  const w = [];
  for (let k = -r; k <= r; k++) w.push(Math.exp(-(k * k) / (2 * sigma * sigma)));
  const n = arr.length, out = new Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, ws = 0;
    for (let k = -r; k <= r; k++) {
      const j = i + k;
      if (j < 0 || j >= n || !Number.isFinite(arr[j])) continue;
      s += arr[j] * w[k + r]; ws += w[k + r];
    }
    out[i] = ws ? s / ws : NaN;
  }
  return out;
}

// mediana móvil: elimina saltos de pocos cuadros (detecciones erróneas) sin redondear los extremos reales
export function medianFilter(arr, half) {
  if (half < 1) return arr.slice();
  return arr.map((_, i) => median(arr.slice(Math.max(0, i - half), i + half + 1)));
}

function derivative(arr, dt) {
  const n = arr.length, out = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const a = arr[Math.max(0, i - 1)], b = arr[Math.min(n - 1, i + 1)];
    const span = (Math.min(n - 1, i + 1) - Math.max(0, i - 1)) * dt;
    out[i] = span ? (b - a) / span : 0;
  }
  return out;
}

// ángulo ABC en grados (puntos en píxeles)
export function angle3(a, b, c) {
  const v1x = a.x - b.x, v1y = a.y - b.y, v2x = c.x - b.x, v2y = c.y - b.y;
  const d = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
  if (!d) return NaN;
  return Math.acos(clamp((v1x * v2x + v1y * v2y) / d, -1, 1)) * 180 / Math.PI;
}
export function angle3D(a, b, c) {
  const v1 = [a.x - b.x, a.y - b.y, a.z - b.z], v2 = [c.x - b.x, c.y - b.y, c.z - b.z];
  const d = Math.hypot(...v1) * Math.hypot(...v2);
  if (!d) return NaN;
  return Math.acos(clamp((v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]) / d, -1, 1)) * 180 / Math.PI;
}
function inclination3D(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const len = Math.hypot(dx, dy, dz);
  return len ? Math.acos(clamp(-dy / len, -1, 1)) * 180 / Math.PI : NaN;
}
const mid3 = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });
// inclinación del segmento a→b respecto a la vertical (0 = vertical)
function inclination(a, b) {
  const dx = b.x - a.x, dy = a.y - b.y; // y de imagen invertida
  return Math.abs(Math.atan2(dx, dy) * 180 / Math.PI);
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const hipT0 = (p) => mid(p[L.lHip], p[L.rHip]);

// ---------- 0. selección de la persona que hace el ejercicio ----------
// Con varias personas en cuadro, enlaza detecciones entre cuadros por cercanía y elige la pista
// con más movimiento articular (normalizado por tamaño) × cobertura.
export function selectSubject(poseData) {
  const frames = poseData.frames;
  if (!frames.some((f) => f.poses && f.poses.length > 1)) return poseData;
  const center = (lm) => ({ x: (lm[23].x + lm[24].x + lm[11].x + lm[12].x) / 4, y: (lm[23].y + lm[24].y + lm[11].y + lm[12].y) / 4 });
  const size = (lm) => Math.hypot((lm[11].x + lm[12].x - lm[23].x - lm[24].x) / 2, (lm[11].y + lm[12].y - lm[23].y - lm[24].y) / 2) || 0.01;
  const tracks = []; // { last: {c, i}, items: Map(frame → pose) }
  frames.forEach((f, i) => {
    const used = new Set();
    for (const p of f.poses || []) {
      const c = center(p.lm), sz = size(p.lm);
      let best = null, bd = Infinity;
      for (const tr of tracks) {
        if (used.has(tr) || i - tr.last.i > 15) continue;
        const d = Math.hypot(c.x - tr.last.c.x, c.y - tr.last.c.y) / sz;
        if (d < bd) { bd = d; best = tr; }
      }
      if (!best || bd > 1.2) { best = { items: new Map(), last: null }; tracks.push(best); }
      best.items.set(i, p); best.last = { c, i }; used.add(best);
    }
  });
  const KEY = [13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
  let pick = null, bestScore = -1;
  for (const tr of tracks) {
    let motion = 0, prev = null;
    for (const [, p] of [...tr.items.entries()].sort((a, b) => a[0] - b[0])) {
      if (prev) { const sz = size(p.lm); for (const j of KEY) motion += Math.hypot(p.lm[j].x - prev.lm[j].x, p.lm[j].y - prev.lm[j].y) / sz; }
      prev = p;
    }
    const coverage = tr.items.size / frames.length;
    const score = motion * coverage;
    if (coverage > 0.3 && score > bestScore) { bestScore = score; pick = tr; }
  }
  if (!pick) return poseData;
  return { ...poseData, frames: frames.map((f, i) => { const p = pick.items.get(i); return { t: f.t, lm: p ? p.lm : null, w: p ? p.w : null }; }) };
}

// ---------- 1. limpieza y suavizado de landmarks ----------
export function cleanPose(poseData) {
  const { frames, width: W, height: H, fps } = poseData;
  const n = frames.length;
  const sigma = Math.max(0.8, fps * 0.045);
  const pts = []; // pts[frame][landmark] = {x,y,v} en píxeles
  for (let i = 0; i < n; i++) pts.push(new Array(33));
  const visMean = new Array(33).fill(0);
  for (let j = 0; j < 33; j++) {
    const xs = [], ys = [], vs = [];
    // umbral de visibilidad adaptativo: si el punto casi nunca supera 0.25 (p. ej. muñecas tapadas
    // por la barra), se usa igual la estimación del modelo en vez de descartarlo
    const visOk = frames.filter((f) => f.lm && (f.lm[j].v ?? 1) > 0.25).length;
    const thr = visOk >= 0.3 * frames.filter((f) => f.lm).length ? 0.25 : -1;
    for (let i = 0; i < n; i++) {
      const p = frames[i].lm && frames[i].lm[j];
      const ok = p && (p.v ?? 1) > thr;
      xs.push(ok ? p.x * W : NaN);
      ys.push(ok ? p.y * H : NaN);
      vs.push(p ? (p.v ?? 1) : 0);
    }
    const sx = gaussianSmooth(interpolateGaps(xs), sigma);
    const sy = gaussianSmooth(interpolateGaps(ys), sigma);
    for (let i = 0; i < n; i++) pts[i][j] = { x: sx[i], y: sy[i], v: vs[i] };
    visMean[j] = mean(vs);
  }
  // landmarks 3D (metros, origen en la cadera) para ángulos independientes de la vista
  let pts3 = null;
  if (frames.some((f) => f.w)) {
    pts3 = [];
    for (let i = 0; i < n; i++) pts3.push(new Array(33));
    for (let j = 0; j < 33; j++) {
      const c = ['x', 'y', 'z'].map((ax) => gaussianSmooth(interpolateGaps(frames.map((f) => (f.w ? f.w[j][ax] : NaN))), sigma * 1.3));
      for (let i = 0; i < n; i++) pts3[i][j] = { x: c[0][i], y: c[1][i], z: c[2][i] };
    }
  }
  const detected = frames.filter((f) => f.lm).length / Math.max(1, n);
  return { pts, pts3, t: frames.map((f) => f.t), W, H, fps, n, visMean, detected };
}

// ---------- 2. vista, lado y escala ----------
function detectView(clean) {
  const { pts, n } = clean;
  const r = [];
  for (let i = 0; i < n; i += 2) {
    const p = pts[i];
    const shW = Math.abs(p[L.lSh].x - p[L.rSh].x);
    const torso = dist(mid(p[L.lSh], p[L.rSh]), mid(p[L.lHip], p[L.rHip]));
    if (torso > 0) r.push(shW / torso);
  }
  const m = median(r);
  return m >= 0.57 ? 'frontal' : m >= 0.36 ? 'oblicua' : 'lateral';
}

function pickSide(clean) {
  const v = clean.visMean;
  const left = v[L.lSh] + v[L.lHip] + v[L.lKn] + v[L.lAn] + v[L.lEl] + v[L.lWr];
  const right = v[L.rSh] + v[L.rHip] + v[L.rKn] + v[L.rAn] + v[L.rEl] + v[L.rWr];
  return left >= right ? 'L' : 'R';
}

// metros por píxel a partir de la longitud de pierna (muslo + pierna ≈ 0.491·estatura)
function estimateScale(clean, side, heightM) {
  const { pts, n, visMean } = clean;
  const s = side === 'L' ? { h: L.lHip, k: L.lKn, a: L.lAn, sh: L.lSh } : { h: L.rHip, k: L.rKn, a: L.rAn, sh: L.rSh };
  const legVisible = visMean[s.k] > 0.5 && visMean[s.a] > 0.5;
  const vals = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    vals.push(legVisible ? dist(p[s.h], p[s.k]) + dist(p[s.k], p[s.a]) : dist(p[s.sh], p[s.h]));
  }
  const px = percentile(vals, 0.9);
  const ratio = legVisible ? 0.491 : 0.288;
  return { mPerPx: (heightM * ratio) / px, refPx: px, basis: legVisible ? 'pierna' : 'tronco' };
}

// ---------- 3. series de ángulos ----------
function sideIdx(side) {
  const l = side === 'L';
  return {
    sh: l ? L.lSh : L.rSh, el: l ? L.lEl : L.rEl, wr: l ? L.lWr : L.rWr,
    hip: l ? L.lHip : L.rHip, kn: l ? L.lKn : L.rKn, an: l ? L.lAn : L.rAn,
    heel: l ? L.lHeel : L.rHeel, foot: l ? L.lFoot : L.rFoot, ear: l ? L.lEar : L.rEar,
  };
}

function computeSeries(clean, side, view) {
  const { pts, n } = clean;
  const S = sideIdx(side);
  const O = sideIdx(side === 'L' ? 'R' : 'L');
  const keys = ['knee', 'hip', 'elbow', 'shoulder', 'ankle', 'trunk', 'shin', 'bodyLine', 'kneeL', 'kneeR', 'hipL', 'hipR', 'elbowL', 'elbowR', 'valgus', 'hipShift', 'knee2d', 'hipKnee', 'elbow2dL', 'elbow2dR'];
  const out = Object.fromEntries(keys.map((k) => [k, new Array(n)]));
  const track = { hipY: [], hipX: [], wrY: [], wrX: [], shY: [], footX: [], heelY: [], wrLY: [], wrRY: [], wrLX: [], wrRX: [], torso: [], pullRaw: [], noseBar: [], pull: [], oneArm: [], muRaw: [], dipRaw: [], legRaw: [], rowRaw: [], shWr: [], wrMY: [] };
  const FR = view !== 'lateral';
  const use3D = FR && clean.pts3;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const q = use3D ? clean.pts3[i] : p;
    const A = use3D ? angle3D : angle3;
    const kneeAng = (s) => A(q[s.hip], q[s.kn], q[s.an]);
    const hipAng = (s) => A(q[s.sh], q[s.hip], q[s.kn]);
    const elbAng = (s) => A(q[s.sh], q[s.el], q[s.wr]);
    out.kneeL[i] = kneeAng(sideIdx('L')); out.kneeR[i] = kneeAng(sideIdx('R'));
    out.hipL[i] = hipAng(sideIdx('L')); out.hipR[i] = hipAng(sideIdx('R'));
    out.elbowL[i] = elbAng(sideIdx('L')); out.elbowR[i] = elbAng(sideIdx('R'));
    if (FR) {
      out.knee[i] = (out.kneeL[i] + out.kneeR[i]) / 2;
      out.hip[i] = (out.hipL[i] + out.hipR[i]) / 2;
      out.elbow[i] = (out.elbowL[i] + out.elbowR[i]) / 2;
    } else {
      out.knee[i] = kneeAng(S); out.hip[i] = hipAng(S); out.elbow[i] = elbAng(S);
    }
    out.shoulder[i] = A(q[S.hip], q[S.sh], q[S.el]);
    out.ankle[i] = A(q[S.kn], q[S.an], q[S.foot]);
    const shM = FR ? mid(p[L.lSh], p[L.rSh]) : p[S.sh];
    const hipM = FR ? mid(p[L.lHip], p[L.rHip]) : p[S.hip];
    out.trunk[i] = use3D ? inclination3D(mid3(q[L.lHip], q[L.rHip]), mid3(q[L.lSh], q[L.rSh])) : inclination(hipM, shM);
    out.shin[i] = use3D ? inclination3D(q[S.an], q[S.kn]) : inclination(p[S.an], p[S.kn]);
    out.bodyLine[i] = A(q[S.sh], q[S.hip], q[S.an]);
    // valgo (vista frontal): distancia entre rodillas / distancia entre tobillos
    const kd = Math.abs(p[L.lKn].x - p[L.rKn].x), ad = Math.abs(p[L.lAn].x - p[L.rAn].x);
    out.valgus[i] = ad > 1 ? kd / ad : NaN;
    // ángulo de rodilla 2D (vista frontal: promedio; sirve para extensión completa)
    out.knee2d[i] = FR
      ? (angle3(p[L.lHip], p[L.lKn], p[L.lAn]) + angle3(p[L.rHip], p[L.rKn], p[L.rAn])) / 2
      : angle3(p[S.hip], p[S.kn], p[S.an]);
    // altura de la cadera sobre la rodilla (px, + = cadera por encima)
    out.hipKnee[i] = FR
      ? (p[L.lKn].y + p[L.rKn].y) / 2 - (p[L.lHip].y + p[L.rHip].y) / 2
      : p[S.kn].y - p[S.hip].y;
    const anM = mid(p[L.lAn], p[L.rAn]);
    out.hipShift[i] = mid(p[L.lHip], p[L.rHip]).x - anM.x;
    const hipT = FR ? mid(p[L.lHip], p[L.rHip]) : p[S.hip];
    const wrT = FR ? mid(p[L.lWr], p[L.rWr]) : p[S.wr];
    track.hipY.push(hipT.y); track.hipX.push(hipT.x);
    track.wrY.push(wrT.y); track.wrX.push(wrT.x);
    track.wrLY.push(p[L.lWr].y); track.wrRY.push(p[L.rWr].y); track.wrLX.push(p[L.lWr].x); track.wrRX.push(p[L.rWr].x);
    track.shY.push(shM.y);
    // barra: muñecas sobre los hombros. Con una sola mano arriba (dominada a una mano) se usa esa muñeca
    const torsoPx = dist(mid(p[L.lSh], p[L.rSh]), mid(p[L.lHip], p[L.rHip]));
    const wrM = mid(p[L.lWr], p[L.rWr]);
    const upL = p[L.lWr].y < shM.y, upR = p[L.rWr].y < shM.y;
    const barW = upL && upR ? wrM : upL ? p[L.lWr] : upR ? p[L.rWr] : wrM;
    track.torso.push(torsoPx);
    track.oneArm.push(upL !== upR);
    track.pullRaw.push(torsoPx > 0 && (upL || upR) ? (shM.y - barW.y) : NaN);
    track.noseBar.push(p[L.nose].y - barW.y);
    track.muRaw.push(shM.y - wrM.y);                       // muscle up: + colgado, − hombros sobre la barra
    track.dipRaw.push(wrM.y - shM.y);                      // fondos: + brazos extendidos arriba
    track.legRaw.push(mid(p[L.lAn], p[L.rAn]).y - hipT0(p).y); // piernas: + colgando, ~0 a la altura de la cadera
    track.rowRaw.push(dist(shM, wrM));                     // remo: distancia pecho‑barra
    track.shWr.push(shM.y - wrM.y); track.wrMY.push(wrM.y);
    out.elbow2dL[i] = angle3(p[L.lSh], p[L.lEl], p[L.lWr]); out.elbow2dR[i] = angle3(p[L.rSh], p[L.rEl], p[L.rWr]);
    track.footX.push(FR ? anM.x : (p[S.an].x + p[S.foot].x) / 2);
    track.heelY.push(FR ? (p[L.lHeel].y + p[L.rHeel].y) / 2 : p[S.heel].y);
  }
  void O;
  // tronco suavizado (~0.5 s) para normalizar sin meter ruido; colgado = manos sobre los hombros
  const torsoS = gaussianSmooth(track.torso, Math.max(1, clean.fps * 0.5));
  track.torsoS = torsoS;
  const pullN = track.pullRaw.map((v, i) => v / torsoS[i]);
  const rest = percentile(pullN, 0.9);
  track.hanging = pullN.map(Number.isFinite);
  track.pull = pullN.map((v) => (Number.isFinite(v) ? v : rest));
  const norm = (a) => a.map((v, i) => v / torsoS[i]);
  track.mu = norm(track.muRaw); track.dip = norm(track.dipRaw); track.legr = norm(track.legRaw); track.row = norm(track.rowRaw);
  return { series: out, track };
}

// ---------- 4. ejercicios ----------
// signal: ángulo principal (rango de movimiento y comparación por fase).
// rep: [punto, signo] señal de repetición = signo · y(punto) / tamaño corporal; la posición de reposo es el valor ALTO.
// phases: nombres de [fase 1, fase 2]; concentric: índice de la fase concéntrica.
// trackPoint: punto cuya velocidad vertical se mide en la fase concéntrica.
export const EXERCISES = {
  squat: { name: 'Sentadilla', signal: 'knee', rep: ['hip', -1], minRange: 0.16, phases: ['Bajada', 'Subida'], concentric: 1, trackPoint: 'hip', chart: ['knee', 'hip', 'trunk'], joints: ['kn', 'hip'] },
  deadlift: { name: 'Peso muerto', signal: 'hip', rep: ['sh', 1], minRange: 0.16, phases: ['Tirón', 'Descenso'], concentric: 0, trackPoint: 'wr', chart: ['hip', 'knee', 'trunk'], joints: ['hip', 'kn'] },
  pushup: { name: 'Flexión de brazos', signal: 'elbow', rep: ['sh', -1], minRange: 0.1, phases: ['Bajada', 'Empuje'], concentric: 1, trackPoint: 'sh', chart: ['elbow', 'bodyLine', 'hip'], joints: ['el', 'hip'] },
  curl: { name: 'Curl de bíceps', signal: 'elbow', rep: ['wr', 1], minRange: 0.12, phases: ['Flexión', 'Extensión'], concentric: 0, trackPoint: 'wr', chart: ['elbow', 'shoulder', 'trunk'], joints: ['el', 'sh'] },
  press: { name: 'Press militar', signal: 'elbow', rep: ['wr', 1], minRange: 0.15, phases: ['Empuje', 'Bajada'], concentric: 0, trackPoint: 'wr', chart: ['elbow', 'shoulder', 'trunk'], joints: ['el', 'sh'] },
  lunge: { name: 'Zancada', signal: 'knee', rep: ['hip', -1], minRange: 0.12, phases: ['Bajada', 'Subida'], concentric: 1, trackPoint: 'hip', chart: ['knee', 'hip', 'trunk'], joints: ['kn', 'hip'] },
  // dominadas: la señal es la distancia hombro‑muñeca (barra) medida en troncos, cuadro a cuadro,
  // así funciona aunque la cámara se mueva o haga zoom
  pullup: { name: 'Dominadas', signal: 'elbow', rep: ['pull', 1], minRange: 0.25, phases: ['Subida', 'Bajada'], concentric: 0, trackPoint: 'pull', chart: ['elbow', 'shoulder', 'knee'], joints: ['el', 'sh'], unit: 'torso', anchor: 'hands' },
  // calistenia: todas se miden en troncos (cuadro a cuadro) y el fantasma se ancla en las manos
  muscleup: { name: 'Muscle up', signal: 'elbow', rep: ['mu', 1], minRange: 0.6, phases: ['Subida', 'Bajada'], concentric: 0, trackPoint: 'mu', chart: ['elbow', 'shoulder', 'hip'], joints: ['el', 'sh'], unit: 'torso', anchor: 'hands' },
  dip: { name: 'Fondos en paralelas', signal: 'elbow', rep: ['dip', 1], minRange: 0.2, phases: ['Bajada', 'Empuje'], concentric: 1, trackPoint: 'dip', chart: ['elbow', 'shoulder', 'trunk'], joints: ['el', 'sh'], unit: 'torso', anchor: 'hands' },
  legraise: { name: 'Elevación de piernas colgado', signal: 'hip', rep: ['legr', 1], minRange: 0.45, phases: ['Subida', 'Bajada'], concentric: 0, trackPoint: 'legr', trail: 'an', chart: ['hip', 'knee', 'elbow'], joints: ['hip', 'kn'], unit: 'torso', anchor: 'hands' },
  row: { name: 'Remo australiano', signal: 'elbow', rep: ['row', 1], minRange: 0.25, phases: ['Tirón', 'Bajada'], concentric: 0, trackPoint: 'row', chart: ['elbow', 'bodyLine', 'hip'], joints: ['el', 'hip'], unit: 'torso', anchor: 'hands' },
};

export const SERIES_LABELS = {
  knee: 'Rodilla', hip: 'Cadera', elbow: 'Codo', shoulder: 'Hombro', ankle: 'Tobillo',
  trunk: 'Inclinación del tronco', shin: 'Inclinación de la tibia', bodyLine: 'Alineación hombro‑cadera‑tobillo',
};

export function autoDetectExercise(clean) {
  const view = detectView(clean);
  const side = pickSide(clean);
  const { series, track } = computeSeries(clean, side, view);
  const ref = estimateScale(clean, side, 1).refPx;
  const rng = (a) => (percentile(a, 0.95) - percentile(a, 0.05)) / ref;
  const { pts, n } = clean;
  // relativo a los talones: inmune a movimientos de cámara
  const feetOk = clean.visMean[L.lHeel] > 0.5 || clean.visMean[L.rHeel] > 0.5;
  const ground = feetOk ? track.heelY : track.heelY.map(() => 0);
  const hipR = rng(track.hipY.map((y, i) => y - ground[i])), shR = rng(track.shY.map((y, i) => y - ground[i]));
  const wrRel = Math.max(rng(track.wrLY.map((y, i) => y - track.shY[i])), rng(track.wrRY.map((y, i) => y - track.shY[i])));
  let overhead = 0;
  for (let i = 0; i < n; i++) { const p = pts[i]; if (Math.min(p[L.lWr].y, p[L.rWr].y) < p[L.nose].y) overhead++; }
  const scores = { hipR, shR, wrRel, overhead: overhead / n, trunk: median(series.trunk) };
  let ex = 'squat';
  // calistenia (medidas en troncos, inmunes a una cámara que se mueve)
  const tr = (a) => percentile(a, 0.95) - percentile(a, 0.05);
  const hang = track.hanging.filter(Boolean).length / n;
  if (hang > 0.35 && scores.trunk < 35) { // colgado de la barra con el cuerpo vertical
    const muSig = gaussianSmooth(track.mu, Math.max(1, clean.fps * 0.06));
    if (detectMuscleUps(muSig, clean.t, clean.fps, track).reps.length) return 'muscleup';
    if (tr(track.pull.map((v, i) => (track.hanging[i] ? v : NaN))) > 0.25 && scores.overhead > 0.35) return 'pullup';
    if (tr(track.legr) > 0.45) return 'legraise';
  }
  const tor = median(track.torso);
  const below = track.shWr.filter((v) => v < 0).length / n; // muñecas bajo los hombros
  const shMove = tr(track.shY) / tor, wrMove = Math.min(tr(track.wrLY), tr(track.wrRY)) / tor;
  if (below > 0.6 && scores.trunk < 40 && tr(track.dip) > 0.2 && shMove > 0.25 && wrMove < shMove * 0.5) return 'dip';
  if (view === 'lateral' && scores.trunk > 35 && below < 0.4 && tr(track.row) > 0.25) return 'row';
  if (view === 'lateral' && scores.trunk > 55 && shR > 0.08) ex = 'pushup';
  else if (hipR > 0.15 || shR > 0.2) ex = shR > hipR * 1.6 ? 'deadlift' : 'squat';
  else if (wrRel > 0.15) ex = scores.overhead > 0.15 ? 'press' : 'curl';
  return ex;
}

// ---------- 5. detección de repeticiones ----------
// nearestPeak: la rep empieza y termina en el pico más cercano al valle, no en el máximo del tramo
// (dominadas: el rato que se cuelga antes de la primera rep no cuenta como subida)
export function detectReps(sig, t, minRom, openEnd = false, nearestPeak = false) {
  const n = sig.length;
  const lo = percentile(sig, 0.03), hi = percentile(sig, 0.97);
  const R = hi - lo;
  if (!(R >= minRom)) return { reps: [], range: R };
  const minProm = Math.max(minRom * 0.6, 0.35 * R);
  // mínimos locales (con mesetas)
  let valleys = [];
  for (let i = 1; i < n - 1; i++) {
    if (sig[i] <= sig[i - 1] && sig[i] < sig[i + 1]) valleys.push(i);
  }
  if (openEnd && n > 2 && sig[n - 1] <= sig[n - 2]) valleys.push(n - 1); // el video termina en la fase activa
  const promOf = (vs, k) => {
    const a = k > 0 ? vs[k - 1] : 0, b = k < vs.length - 1 ? vs[k + 1] : n - 1;
    let lm = -Infinity, rm = -Infinity;
    for (let i = a; i < vs[k]; i++) lm = Math.max(lm, sig[i]);
    for (let i = vs[k] + 1; i <= b; i++) rm = Math.max(rm, sig[i]);
    // último valle con final abierto: basta con el pico previo
    if (openEnd && k === vs.length - 1) return lm - sig[vs[k]];
    return Math.min(lm, rm) - sig[vs[k]];
  };
  // elimina iterativamente el valle menos prominente (o el más alto de un par sin pico entre medio)
  while (valleys.length) {
    let worst = -1, wp = Infinity;
    for (let k = 0; k < valleys.length; k++) { const p = promOf(valleys, k); if (p < wp) { wp = p; worst = k; } }
    if (wp >= minProm) break;
    valleys.splice(worst, 1);
  }
  const reps = [];
  const tol = 0.07 * R;
  for (let k = 0; k < valleys.length; k++) {
    const v = valleys[k];
    const a = k > 0 ? valleys[k - 1] : 0, b = k < valleys.length - 1 ? valleys[k + 1] : n - 1;
    let iA = a, iB = b;
    for (let i = a; i < v; i++) if (sig[i] > sig[iA]) iA = i;
    iB = Math.min(v + 1, n - 1); for (let i = v + 1; i <= b; i++) if (sig[i] > sig[iB]) iB = i;
    // inicio: último punto de la meseta superior previa; fin: primer punto de la meseta posterior
    let s0 = v, e0 = v;
    if (nearestPeak) {
      // sube desde el valle hasta que la señal deja de crecer (con margen para ruido)
      const climb = (i, step, lim) => { let best = i; while (i !== lim) { i += step; if (sig[i] > sig[best]) best = i; else if (sig[best] - sig[i] > 2 * tol) break; } return best; };
      iA = climb(v, -1, a); iB = climb(v, 1, b);
      // recorta las mesetas: la rep empieza/termina al llegar cerca de ese pico (no cuenta el descanso colgado)
      s0 = v; while (s0 > iA && sig[s0] < sig[iA] - tol) s0--;
      e0 = v; while (e0 < iB && sig[e0] < sig[iB] - tol) e0++;
    } else {
      while (s0 > a && sig[s0] < sig[iA] - tol) s0--;
      while (e0 < b && sig[e0] < sig[iB] - tol) e0++;
    }
    const minV = sig[v];
    let b0 = v; while (b0 > s0 && sig[b0 - 1] <= minV + 0.05 * R) b0--;
    let b1 = v; while (b1 < e0 && sig[b1 + 1] <= minV + 0.05 * R) b1++;
    // la rep debe partir y terminar cerca de la posición de reposo
    if (sig[iA] - minV < minProm) continue;
    if (v === n - 1 || sig[iB] - minV < minProm) {
      // última rep sin regreso: se acepta si la fase activa se sostuvo (≥ 0.4 s) hasta el final
      if (!(openEnd && k === valleys.length - 1 && t[b1] - t[b0] >= 0.4)) continue;
      reps.push({ i0: s0, iBot0: b0, iBot1: b1, iBot: v, i1: b1, t0: t[s0], t1: t[b1], tBot0: t[b0], tBot1: t[b1], partial: true });
      continue;
    }
    if (e0 - s0 < 4) continue;
    reps.push({ i0: s0, iBot0: b0, iBot1: b1, iBot: v, i1: e0, t0: t[s0], t1: t[e0], tBot0: t[b0], tBot1: t[b1] });
  }
  return { reps, range: R };
}

// muscle up: colgado (señal alta) → hombros por encima de la barra (señal negativa).
// Solo cuenta si de verdad pasa sobre la barra; si se suelta arriba en vez de bajar, la rep queda sin bajada.
export function detectMuscleUps(sig, t, fps, track) {
  const n = sig.length, R = percentile(sig, 0.97) - percentile(sig, 0.03);
  const HANG = 0.35, TOP = -0.25, reps = []; // arriba = hombros al menos ¼ de tronco sobre las manos
  let lastHang = -1, i = 0;
  while (i < n) {
    if (sig[i] > HANG) { lastHang = i; i++; continue; }
    if (sig[i] < TOP && lastHang >= 0) {
      // tramo arriba de la barra
      let j = i; while (j < n - 1 && sig[j + 1] < TOP) j++;
      let v = i; for (let k = i; k <= j; k++) if (sig[k] < sig[v]) v = k;
      // las manos siguen en la barra (si bajan mucho, se soltó: no es un muscle up)
      if (Math.abs(track.wrMY[v] - track.wrMY[lastHang]) / track.torsoS[v] > 0.45) { lastHang = -1; i = j + 1; continue; }
      // inicio: pico más cercano antes (desde el último cuelgue)
      let s0 = lastHang; for (let k = lastHang; k < i; k++) if (sig[k] >= sig[s0]) s0 = k;
      const tol = 0.07 * R;
      let b0 = v; while (b0 > i && sig[b0 - 1] <= sig[v] + 0.12 * R) b0--;
      let b1 = v; while (b1 < j && sig[b1 + 1] <= sig[v] + 0.12 * R) b1++;
      // regreso: vuelve a colgar antes del siguiente intento
      let e = j + 1; while (e < n && sig[e] <= HANG) { if (sig[e] < TOP) break; e++; }
      if (e < n && sig[e] > HANG) {
        let e1 = e; while (e1 < n - 1 && sig[e1 + 1] > sig[e1] + tol * 0.1) e1++;
        reps.push({ i0: s0, iBot0: b0, iBot1: b1, iBot: v, i1: e1, t0: t[s0], t1: t[e1], tBot0: t[b0], tBot1: t[b1] });
        i = e1; lastHang = e1; continue;
      }
      // se soltó desde arriba: el apoyo dura como mucho 2 s más
      const end = Math.min(b1, n - 1, b0 + Math.round(fps * 2));
      reps.push({ i0: s0, iBot0: b0, iBot1: end, iBot: v, i1: end, t0: t[s0], t1: t[end], tBot0: t[b0], tBot1: t[end], partial: true });
      lastHang = -1; i = j + 1; continue;
    }
    i++;
  }
  return { reps, range: R };
}

// ---------- 6. checks por ejercicio ----------
function seg(arr, a, b) { return arr.slice(a, b + 1); }
function argExt(arr, a, b, fn) { let best = a; for (let i = a; i <= b; i++) if (fn(arr[i], arr[best])) best = i; return best; }
const maxI = (arr, a, b) => argExt(arr, a, b, (x, y) => x > y);
const minI = (arr, a, b) => argExt(arr, a, b, (x, y) => x < y);

function check(id, label, value, unit, status, penalty, msg, frame) {
  return { id, label, value, unit, status, penalty, msg, frame };
}
// rampa de penalización: 0 en `ok`, `max` en `bad`
function ramp(v, ok, bad, max) {
  const u = (v - ok) / (bad - ok);
  return Math.round(clamp(u, 0, 1) * max);
}
const statusOf = (pen, max) => (pen === 0 ? 'ok' : pen < max * 0.5 ? 'warn' : 'bad');

// valor máximo de una serie cerca de los extremos de la rep (±0.3 s): el bloqueo suele quedar justo fuera del límite
function endMax(arr, r, fps, n) {
  const w = Math.round(fps * 0.3), idx = [];
  for (const c of r.partial ? [r.i0] : [r.i0, r.i1]) for (let i = Math.max(0, c - w); i <= Math.min(n - 1, c + w); i++) idx.push(i);
  return idx.reduce((b, i) => (arr[i] > arr[b] ? i : b), idx[0]);
}

function checksFor(exKey, ctx, r) {
  const { series: S, track, view, legPx } = ctx;
  const out = [];
  const add = (c) => out.push(c);
  const tolLock = view === 'lateral' ? 0 : 8; // los ángulos 3D subestiman la extensión completa
  const ecc = (EXERCISES[exKey].concentric === 1) ? [r.i0, r.iBot1] : [r.iBot0, r.i1];
  const eccDur = ctx.t[ecc[1]] - ctx.t[ecc[0]];
  const tempoCheck = (minEcc) => {
    if (r.partial) return;
    const p = ramp(-eccDur, -minEcc, -minEcc * 0.4, 8);
    add(check('tempo', 'Control excéntrico', eccDur, 's', statusOf(p, 8), p,
      p ? `Fase excéntrica rápida (${eccDur.toFixed(2)} s): controla la bajada` : 'Bajada controlada', ecc[0]));
  };

  if (exKey === 'squat' || exKey === 'lunge') {
    if (view !== 'lateral') {
      // profundidad por altura relativa cadera‑rodilla (robusta en 2D frontal/trasera)
      const iB = minI(S.hipKnee, r.i0, r.i1);
      const rel = S.hipKnee[iB] / legPx * 100; // % de la longitud de pierna
      const okLim = exKey === 'squat' ? 12 : 16;
      const pDepth = ramp(rel, okLim, okLim + 22, 25);
      add(check('depth', 'Profundidad', rel, '%', statusOf(pDepth, 25), pDepth,
        pDepth ? `Faltó profundidad: la cadera quedó ${Math.round(rel)}% por encima de la rodilla` : 'Buena profundidad: cadera a la altura de la rodilla', iB));
    } else {
      const iB = minI(S.knee, r.i0, r.i1);
      const minKnee = S.knee[iB];
      const target = exKey === 'squat' ? 95 : 100;
      const pDepth = ramp(minKnee, target, target + 35, 25);
      add(check('depth', 'Profundidad', minKnee, '°', statusOf(pDepth, 25), pDepth,
        pDepth ? `Faltó profundidad: la rodilla llegó a ${Math.round(minKnee)}° (objetivo ≤ ${target}°)` : `Buena profundidad (${Math.round(minKnee)}°)`, iB));
      const iT = maxI(S.trunk, r.i0, r.i1);
      const maxTrunk = S.trunk[iT];
      const lim = exKey === 'squat' ? 45 : 25;
      const pTrunk = ramp(maxTrunk, lim, lim + 25, 20);
      add(check('trunk', 'Inclinación del tronco', maxTrunk, '°', statusOf(pTrunk, 20), pTrunk,
        pTrunk ? `El tronco se inclinó ${Math.round(maxTrunk)}° (máx. recomendado ${lim}°)` : 'Tronco estable', iT));
    }
    const lockout = Math.max(S.knee2d[r.i0], S.knee2d[r.i1]);
    const pLock = ramp(-lockout, -165, -145, 10);
    add(check('lockout', 'Extensión final', lockout, '°', statusOf(pLock, 10), pLock,
      pLock ? 'No completa la extensión de rodilla arriba' : 'Extensión completa', r.i1));
    if (view === 'oblicua') {
      // vista diagonal: valgo y desplazamiento lateral no se pueden medir con fiabilidad
    } else if (view === 'frontal') {
      const iV = minI(S.valgus, r.iBot0, r.iBot1);
      const v = S.valgus[iV];
      const pV = ramp(-v, -0.9, -0.65, 20);
      add(check('valgus', 'Valgo de rodilla', v, '×', statusOf(pV, 20), pV,
        pV ? 'Las rodillas se van hacia adentro en la parte baja' : 'Rodillas alineadas con los pies', iV));
      // desplazamiento lateral de la cadera respecto al centro de los pies
      const base = S.hipShift[r.i0];
      let shift = 0, iS = r.i0;
      for (let i = r.i0; i <= r.i1; i++) { const d = Math.abs(S.hipShift[i] - base); if (d > shift) { shift = d; iS = i; } }
      const rel = shift / legPx * 100;
      const pS = ramp(rel, 8, 18, 12);
      add(check('shift', 'Cadera centrada', rel, '%', statusOf(pS, 12), pS,
        pS ? `La cadera se desplaza hacia un lado (${Math.round(rel)}%): cargas más una pierna` : 'Peso repartido entre ambas piernas', iS));
    } else {
      const heel0 = track.heelY[r.i0];
      let lift = 0, iH = r.i0;
      for (let i = r.i0; i <= r.i1; i++) { const d = heel0 - track.heelY[i]; if (d > lift) { lift = d; iH = i; } }
      const liftRel = lift / legPx;
      const pH = ramp(liftRel, 0.03, 0.08, 10);
      add(check('heel', 'Talones apoyados', liftRel * 100, '%', statusOf(pH, 10), pH,
        pH ? 'Se levantan los talones: falta de movilidad de tobillo o peso adelante' : 'Talones firmes', iH));
    }
    tempoCheck(0.8);
  } else if (exKey === 'deadlift') {
    const lock = S.hip[maxI(S.hip, r.i0, r.i1)];
    const pLock = ramp(-lock, -168 + tolLock, -150 + tolLock, 15);
    add(check('lockout', 'Bloqueo de cadera', lock, '°', statusOf(pLock, 15), pLock,
      pLock ? 'No llega al bloqueo completo de cadera arriba' : 'Bloqueo completo', r.iBot));
    // "cadera que se dispara": en la primera mitad del tirón la rodilla se extiende mucho más que la cadera
    const a = r.i0, mIdx = Math.round(r.i0 + (r.iBot0 - r.i0) * 0.45);
    const dKnee = S.knee[mIdx] - S.knee[a], dHip = S.hip[mIdx] - S.hip[a];
    const ratio = dHip > 2 ? dKnee / dHip : dKnee > 10 ? 4 : 1;
    const pShoot = ramp(ratio, 1.6, 3.5, 20);
    add(check('hipshoot', 'Sincronía cadera‑rodilla', ratio, '×', statusOf(pShoot, 20), pShoot,
      pShoot ? 'La cadera sube antes que el pecho: las rodillas se extienden primero' : 'Cadera y hombros suben juntos', mIdx));
    // trayectoria de la barra (muñeca) vs. mediopié: solo medible en vista lateral
    if (view === 'lateral') {
      let dev = 0, iD = r.i0;
      for (let i = r.i0; i <= r.i1; i++) { const d = Math.abs(track.wrX[i] - track.footX[i]); if (d > dev) { dev = d; iD = i; } }
      const devRel = dev / legPx;
      const pBar = ramp(devRel, 0.15, 0.32, 15);
      add(check('barpath', 'Trayectoria de la barra', devRel * 100, '%', statusOf(pBar, 15), pBar,
        pBar ? 'La barra se aleja del mediopié: mantenla pegada al cuerpo' : 'Barra cerca del cuerpo', iD));
    }
    const startTrunk = S.trunk[r.i0];
    const pT = ramp(startTrunk, 70, 88, 10);
    add(check('setup', 'Ángulo de espalda al inicio', startTrunk, '°', statusOf(pT, 10), pT,
      pT ? 'Espalda demasiado horizontal al despegar' : 'Buena posición inicial', r.i0));
    tempoCheck(0.6);
  } else if (exKey === 'pushup') {
    const iB = minI(S.elbow, r.i0, r.i1);
    const minE = S.elbow[iB];
    const pD = ramp(minE, 95, 130, 25);
    add(check('depth', 'Profundidad', minE, '°', statusOf(pD, 25), pD,
      pD ? `Bajada corta: el codo llegó a ${Math.round(minE)}° (objetivo ≤ 95°)` : 'Rango completo', iB));
    const iL = minI(S.bodyLine, r.i0, r.i1);
    const dev = 180 - S.bodyLine[iL];
    const pL = ramp(dev, 15, 35, 25);
    add(check('line', 'Cuerpo alineado', dev, '°', statusOf(pL, 25), pL,
      pL ? `El cuerpo pierde la línea (${Math.round(dev)}° de quiebre en la cadera)` : 'Cuerpo recto como tabla', iL));
    const lock = Math.max(S.elbow[r.i0], S.elbow[r.i1]);
    const pK = ramp(-lock, -160 + tolLock, -140 + tolLock, 10);
    add(check('lockout', 'Extensión de brazos', lock, '°', statusOf(pK, 10), pK,
      pK ? 'No extiende los brazos por completo arriba' : 'Extensión completa', r.i1));
    tempoCheck(0.6);
  } else if (exKey === 'curl') {
    const minE = S.elbow[minI(S.elbow, r.i0, r.i1)];
    const pT = ramp(minE, 55, 85, 15);
    add(check('top', 'Flexión completa', minE, '°', statusOf(pT, 15), pT,
      pT ? 'No sube del todo: le falta rango arriba' : 'Rango completo arriba', r.iBot));
    const maxE = Math.max(S.elbow[r.i0], S.elbow[r.i1]);
    const pB = ramp(-maxE, -150, -125, 15);
    add(check('bottom', 'Extensión completa', maxE, '°', statusOf(pB, 15), pB,
      pB ? 'No extiende el brazo abajo: medias repeticiones' : 'Extiende completo', r.i1));
    const shR = Math.max(...seg(S.shoulder, r.i0, r.i1)) - Math.min(...seg(S.shoulder, r.i0, r.i1));
    const pS = ramp(shR, 20, 45, 20);
    add(check('swing', 'Codo fijo', shR, '°', statusOf(pS, 20), pS,
      pS ? `El codo se adelanta ${Math.round(shR)}°: el hombro está ayudando` : 'Codo pegado al cuerpo', maxI(S.shoulder, r.i0, r.i1)));
    const trR = Math.max(...seg(S.trunk, r.i0, r.i1)) - Math.min(...seg(S.trunk, r.i0, r.i1));
    const pTr = ramp(trR, 6, 18, 15);
    add(check('cheat', 'Sin balanceo', trR, '°', statusOf(pTr, 15), pTr,
      pTr ? 'Balancea el tronco para subir el peso' : 'Tronco quieto', maxI(S.trunk, r.i0, r.i1)));
    tempoCheck(0.8);
  } else if (exKey === 'pullup') {
    const tor = (i) => track.torsoS[i];
    // altura: barbilla sobre la barra ≈ nariz a la altura de las muñecas o más arriba
    const iT = minI(track.pull, r.i0, r.i1);
    const nb = track.noseBar[iT] / tor(iT) * 100; // % de tronco; negativo = nariz sobre las muñecas
    const pTop = ramp(nb, 0, 35, 25);
    add(check('top', 'Barbilla sobre la barra', nb, '%', statusOf(pTop, 25), pTop,
      pTop ? `Le faltó altura: la nariz quedó ${Math.round(nb)}% de tronco por debajo de las manos` : 'Llega con la barbilla a la barra', iT));
    // extensión abajo (codos casi rectos al colgar)
    const e2 = (i) => (S.elbow2dL[i] + S.elbow2dR[i]) / 2;
    const e2s = ctx.t.map((_, i) => e2(i));
    const iE = endMax(e2s, r, ctx.fps, ctx.t.length);
    const pB = ramp(-e2(iE), -155, -125, 20);
    add(check('bottom', 'Extensión abajo', e2(iE), '°', statusOf(pB, 20), pB,
      pB ? `No baja del todo: el codo queda en ${Math.round(e2(iE))}° (medias reps)` : 'Baja hasta brazos extendidos', iE));
    // simetría: diferencia entre codos durante la subida (vista frontal o trasera); no aplica a una mano
    const oneArm = seg(track.oneArm, r.i0, r.i1).filter(Boolean).length > 0.5 * (r.i1 - r.i0 + 1);
    if (view !== 'lateral' && !oneArm) {
      // percentil 80 de la diferencia: ignora cuadros sueltos con un brazo mal detectado
      const diffs = [];
      for (let i = r.i0; i <= r.iBot0; i++) diffs.push(Math.abs(S.elbow2dL[i] - S.elbow2dR[i]));
      const dmax = percentile(diffs, 0.8);
      const iD = r.i0 + diffs.reduce((b, d, k) => (Math.abs(d - dmax) < Math.abs(diffs[b] - dmax) ? k : b), 0);
      const pS = ramp(dmax, 20, 45, 15);
      add(check('sym', 'Tirón parejo', dmax, '°', statusOf(pS, 15), pS,
        pS ? `Un brazo tira más que el otro (${Math.round(dmax)}° de diferencia entre codos)` : 'Ambos brazos tiran parejo', iD));
    }
    // balanceo/kipping: las rodillas se doblan o patean durante la rep
    const kn = seg(S.knee2d, r.i0, r.i1);
    const kR = Math.max(...kn) - Math.min(...kn);
    const pK = ramp(kR, 25, 60, 15);
    add(check('kip', 'Sin impulso de piernas', kR, '°', statusOf(pK, 15), pK,
      pK ? `Las piernas patean o se recogen (${Math.round(kR)}°): usa solo la espalda y los brazos` : 'Piernas quietas', minI(S.knee2d, r.i0, r.i1)));
    tempoCheck(0.7);
  } else if (exKey === 'muscleup') {
    const e2 = (i) => (S.elbow2dL[i] + S.elbow2dR[i]) / 2;
    const tor = (i) => track.torsoS[i];
    // altura sobre la barra: cuánto suben los hombros por encima de las manos
    const h = -track.mu[r.iBot] * 100;
    const pH = ramp(-h, -35, -5, 20);
    add(check('over', 'Pasa sobre la barra', h, '%', statusOf(pH, 20), pH,
      pH ? `Queda bajo sobre la barra (hombros ${Math.round(h)}% de tronco por encima): empuja más arriba` : 'Sube con el pecho bien por encima de la barra', r.iBot));
    // bloqueo arriba
    let iK = r.iBot0; for (let i = r.iBot0; i <= r.iBot1; i++) if (e2(i) > e2(iK)) iK = i;
    const pK = ramp(-e2(iK), -160, -130, 20);
    add(check('lockout', 'Bloqueo arriba', e2(iK), '°', statusOf(pK, 20), pK,
      pK ? `No extiende los brazos arriba (codo en ${Math.round(e2(iK))}°)` : 'Brazos bloqueados arriba', iK));
    // transición pareja: un hombro sube antes (chicken wing)
    if (view !== 'lateral') {
      const tilt = [];
      for (let i = r.i0; i <= r.iBot0; i++) tilt.push(Math.abs(ctx.pts[i][L.lSh].y - ctx.pts[i][L.rSh].y) / tor(i) * 100);
      const tl = percentile(tilt, 0.85);
      const pS = ramp(tl, 18, 40, 15);
      add(check('sym', 'Transición pareja', tl, '%', statusOf(pS, 15), pS,
        pS ? 'Un brazo pasa antes que el otro: busca que los dos codos giren a la vez' : 'Los dos brazos pasan a la vez', r.i0 + tilt.indexOf(Math.max(...tilt))));
    }
    // impulso de piernas (normal en muscle up con kip, pero estricto es mejor)
    const kn = seg(S.knee2d, r.i0, r.iBot0);
    const kR = Math.max(...kn) - Math.min(...kn);
    const pKip = ramp(kR, 35, 80, 10);
    add(check('kip', 'Impulso controlado', kR, '°', statusOf(pKip, 10), pKip,
      pKip ? `Mucho impulso de piernas (${Math.round(kR)}°): intenta un tirón más estricto` : 'Poco impulso de piernas', minI(S.knee2d, r.i0, r.iBot0)));
    if (r.partial) add(check('down', 'Bajada', 0, '', 'warn', 0, 'Se soltó desde arriba: sin bajada controlada', r.i1));
    else tempoCheck(0.8);
  } else if (exKey === 'dip') {
    // profundidad: hombro a la altura del codo (≈ codo a 90°)
    const iB = minI(track.dip, r.i0, r.i1);
    if (view === 'lateral') {
      // de lado el ángulo del codo 2D es fiable: objetivo ≤ 90°
      const iM = minI(S.elbow, r.i0, r.i1), eMin = S.elbow[iM];
      const pD = ramp(eMin, 95, 125, 25);
      add(check('depth', 'Profundidad', eMin, '°', statusOf(pD, 25), pD,
        pD ? `Bajada corta: el codo llegó a ${Math.round(eMin)}° (objetivo ≤ 90°)` : `Buena profundidad (${Math.round(eMin)}°)`, iM));
    } else {
      // de frente: el hombro debe bajar hasta la altura del codo
      const shEl = (i) => ((ctx.pts[i][L.lEl].y + ctx.pts[i][L.rEl].y) / 2 - (ctx.pts[i][L.lSh].y + ctx.pts[i][L.rSh].y) / 2) / track.torsoS[i] * 100;
      const d = shEl(iB);
      const pD = ramp(d, 8, 30, 25);
      add(check('depth', 'Profundidad', d, '%', statusOf(pD, 25), pD,
        pD ? `Bajada corta: el hombro quedó ${Math.round(d)}% de tronco sobre el codo (baja hasta tenerlos a la par)` : 'Buena profundidad: hombro a la altura del codo', iB));
    }
    const e2 = (i) => (S.elbow2dL[i] + S.elbow2dR[i]) / 2;
    const e2s = ctx.t.map((_, i) => e2(i));
    const iE = endMax(e2s, r, ctx.fps, ctx.t.length);
    const pK = ramp(-e2(iE), -160, -135, 20);
    add(check('lockout', 'Extensión arriba', e2(iE), '°', statusOf(pK, 20), pK,
      pK ? `No bloquea los codos arriba (${Math.round(e2(iE))}°)` : 'Bloqueo completo arriba', iE));
    if (view === 'lateral') {
      const lean = S.trunk[iB];
      const pL = ramp(lean, 40, 60, 10);
      add(check('lean', 'Inclinación del tronco', lean, '°', statusOf(pL, 10), pL,
        pL ? `Mucha inclinación al bajar (${Math.round(lean)}°): carga de más el hombro` : 'Inclinación controlada', iB));
    } else {
      const diffs = []; for (let i = r.i0; i <= r.i1; i++) diffs.push(Math.abs(S.elbow2dL[i] - S.elbow2dR[i]));
      const dm = percentile(diffs, 0.8);
      const pS = ramp(dm, 20, 45, 15);
      add(check('sym', 'Empuje parejo', dm, '°', statusOf(pS, 15), pS,
        pS ? `Un brazo trabaja más que el otro (${Math.round(dm)}° de diferencia)` : 'Ambos brazos empujan parejo', r.iBot));
    }
    tempoCheck(0.8);
  } else if (exKey === 'legraise') {
    // altura: tobillos respecto a la cadera (0 % = a la altura de la cadera = piernas a 90°)
    const iT = minI(track.legr, r.i0, r.i1);
    const hgt = track.legr[iT] * 100;
    const pH = ramp(hgt, 10, 60, 25);
    add(check('height', 'Altura de piernas', hgt, '%', statusOf(pH, 25), pH,
      pH ? `Las piernas no llegan a 90°: tobillos ${Math.round(hgt)}% de tronco bajo la cadera` : 'Piernas a 90° o más', iT));
    // balanceo: el cuerpo se mueve adelante/atrás bajo la barra
    const sw = []; for (let i = r.i0; i <= r.i1; i++) sw.push((track.hipX[i] - (track.wrLX[i] + track.wrRX[i]) / 2) / track.torsoS[i]);
    const swing = (Math.max(...sw) - Math.min(...sw)) * 100;
    const pSw = ramp(swing, 25, 60, 20);
    add(check('swing', 'Sin balanceo', swing, '%', statusOf(pSw, 20), pSw,
      pSw ? `El cuerpo se balancea (${Math.round(swing)}% de tronco): sube con el abdomen, no con impulso` : 'Cuerpo quieto bajo la barra', maxI(track.hipX, r.i0, r.i1)));
    if (view === 'lateral') {
      const kMin = Math.min(...seg(S.knee2d, r.iBot0, r.iBot1));
      const pKn = ramp(-kMin, -150, -110, 10);
      add(check('knees', 'Piernas rectas', kMin, '°', statusOf(pKn, 10), pKn,
        pKn ? `Dobla las rodillas (${Math.round(kMin)}°): más fácil, pero menos trabajo de abdomen` : 'Piernas rectas', r.iBot));
    }
    tempoCheck(0.8);
  } else if (exKey === 'row') {
    const iT = minI(track.row, r.i0, r.i1);
    const top = track.row[iT] * 100;
    const pT = ramp(top, 35, 65, 25);
    add(check('top', 'Pecho a la barra', top, '%', statusOf(pT, 25), pT,
      pT ? `No acerca el pecho a la barra (queda a ${Math.round(top)}% de tronco)` : 'Lleva el pecho a la barra', iT));
    const iL = minI(S.bodyLine, r.i0, r.i1);
    const dev = 180 - S.bodyLine[iL];
    const pL = ramp(dev, 15, 35, 20);
    add(check('line', 'Cuerpo recto', dev, '°', statusOf(pL, 20), pL,
      pL ? `La cadera se cae (${Math.round(dev)}° de quiebre): aprieta glúteos y abdomen` : 'Cuerpo recto como tabla', iL));
    const e2 = (i) => (S.elbow2dL[i] + S.elbow2dR[i]) / 2;
    const e2s = ctx.t.map((_, i) => e2(i));
    const iE = endMax(e2s, r, ctx.fps, ctx.t.length);
    const pK = ramp(-e2(iE), -155, -130, 15);
    add(check('bottom', 'Brazos extendidos abajo', e2(iE), '°', statusOf(pK, 15), pK,
      pK ? 'No extiende los brazos abajo' : 'Extiende completo abajo', iE));
    tempoCheck(0.7);
  } else if (exKey === 'press') {
    const iK = maxI(S.elbow, r.i0, r.i1);
    const lock = S.elbow[iK];
    const pK = ramp(-lock, -165 + tolLock, -145 + tolLock, 20);
    add(check('lockout', 'Bloqueo arriba', lock, '°', statusOf(pK, 20), pK,
      pK ? 'No bloquea los codos arriba' : 'Bloqueo completo', iK));
    const trR = Math.max(...seg(S.trunk, r.i0, r.i1)) - S.trunk[r.i0];
    const pTr = ramp(trR, 8, 20, 20);
    add(check('lean', 'Tronco neutro', trR, '°', statusOf(pTr, 20), pTr,
      pTr ? 'Se arquea la espalda al empujar: aprieta abdomen y glúteos' : 'Tronco estable', maxI(S.trunk, r.i0, r.i1)));
    tempoCheck(0.6);
  }
  return out;
}

// ---------- 7. análisis completo ----------
export function analyze(poseData, opts = {}) {
  const clean = cleanPose(selectSubject(poseData));
  const exKey = opts.exercise && opts.exercise !== 'auto' ? opts.exercise : autoDetectExercise(clean);
  const ex = EXERCISES[exKey];
  let view = opts.view && opts.view !== 'auto' ? opts.view : detectView(clean);
  const side = pickSide(clean);
  const heightM = opts.heightM || 1.75;
  const scale = estimateScale(clean, side, heightM);
  const { series, track } = computeSeries(clean, side, view);
  const ctx0 = { legPx: scale.refPx };
  const dt = 1 / clean.fps;
  // vista no lateral: seguir la muñeca que más se mueve (curl/press a una mano)
  if (view !== 'lateral') {
    const sd = (a) => percentile(a, 0.95) - percentile(a, 0.05);
    const l = sd(track.wrLY), r = sd(track.wrRY);
    if (Math.max(l, r) > 1.6 * Math.min(l, r)) {
      track.wrY = l > r ? track.wrLY : track.wrRY; track.wrX = l > r ? track.wrLX : track.wrRX;
    }
  }
  // dominadas: la cámara suele moverse, así que se mide en troncos y se pasa a metros con la estatura
  // (track.pull ya está en troncos: su "metro por unidad" es la longitud del tronco)
  if (ex.unit === 'torso') { scale.refPx = median(track.torso); scale.mPerPx = heightM * 0.288; scale.basis = 'tronco (por cuadro)'; ctx0.legPx = scale.refPx; }
  const tpOf = (k) => (k === 'hip' ? track.hipY : k === 'wr' ? track.wrY : track[k] && k !== 'sh' ? track[k] : track.shY);
  const sigRef = ex.unit === 'torso' ? 1 : scale.refPx;
  const sig = tpOf(ex.rep[0]).map((y) => ex.rep[1] * y / sigRef);
  // calistenia (cámara en mano, contraluz): primero se quitan los saltos sueltos de detección
  const sigM = ex.unit === 'torso' ? medianFilter(sig, Math.round(clean.fps * 0.15)) : sig;
  const sigS = gaussianSmooth(sigM, Math.max(1, clean.fps * 0.06));
  let { reps: raw, range } = exKey === 'muscleup'
    ? detectMuscleUps(sigS, clean.t, clean.fps, track)
    : detectReps(sigS, clean.t, ex.minRange, ex.concentric === 0, ex.unit === 'torso');
  if (exKey === 'pullup' || exKey === 'legraise') {
    // descarta lo que pasa al subirse o soltarse de la barra (manos fuera de la barra cerca de la rep)
    const pad = Math.round(clean.fps * 0.2);
    raw = raw.filter((r) => { for (let i = Math.max(0, r.i0 - pad); i <= Math.min(clean.n - 1, r.i1 + pad); i++) if (!track.hanging[i]) return false; return true; });
  }
  if (ex.unit === 'torso') {
    // sin movimiento real de la articulación principal (p. ej. el codo) no es una rep: es un salto o un error de detección
    const prim = series[ex.signal];
    raw = raw.filter((r) => { const v = prim.slice(r.i0, r.i1 + 1).filter(Number.isFinite); return v.length && Math.max(...v) - Math.min(...v) >= 25; });
  }
  let viewNote = null;
  if (view === 'frontal' && !(opts.view && opts.view !== 'auto') && raw.length && ['squat', 'lunge', 'deadlift'].includes(exKey)) {
    const ratio = median(raw.map((r) => Math.abs(track.hipX[r.iBot] - track.hipX[r.i0]) / Math.max(1, Math.abs(track.hipY[r.iBot] - track.hipY[r.i0]))));
    if (ratio > 0.2) { view = 'oblicua'; viewNote = 'La cadera se mueve en diagonal: se trató como vista oblicua.'; }
  }

  const tp = tpOf(ex.trackPoint);
  const vel = derivative(gaussianSmooth(tp, Math.max(1, clean.fps * 0.05)), dt).map((v) => -v * scale.mPerPx); // + = hacia arriba (m/s)
  const ctx = { series, track, view, legPx: ctx0.legPx, t: clean.t, pts: clean.pts, fps: clean.fps };

  const reps = raw.map((r, k) => {
    const conA = ex.concentric === 1 ? r.iBot1 : r.i0;
    const conB = ex.concentric === 1 ? r.i1 : r.iBot0;
    const conDur = clean.t[conB] - clean.t[conA];
    const disp = Math.abs(tp[conB] - tp[conA]) * scale.mPerPx;
    const conVel = seg(vel, conA, conB).map(Math.abs);
    const checks = checksFor(exKey, ctx, r);
    const score = clamp(100 - checks.reduce((s, c) => s + c.penalty, 0), 0, 100);
    const prim = seg(series[ex.signal], r.i0, r.i1);
    return {
      n: k + 1, ...r,
      duration: r.t1 - r.t0,
      phase1: r.tBot0 - r.t0, pause: r.partial ? NaN : r.tBot1 - r.tBot0, phase2: r.partial ? NaN : r.t1 - r.tBot1,
      rom: Math.max(...prim) - Math.min(...prim),
      minPrimary: Math.min(...prim), maxPrimary: Math.max(...prim),
      mcv: conDur > 0 ? disp / conDur : NaN,
      pv: conVel.length ? Math.max(...conVel) : NaN,
      displacement: disp,
      checks, score,
    };
  });

  // fatiga / pérdida de velocidad
  let velLoss = NaN;
  if (reps.length >= 2) {
    const best = Math.max(...reps.slice(0, 2).map((r) => r.mcv));
    velLoss = (best - reps[reps.length - 1].mcv) / best * 100;
  }
  // repetición de referencia (fantasma): mayor puntaje, la primera en caso de empate
  const pool = reps.some((r) => !r.partial) ? reps.filter((r) => !r.partial) : reps;
  let refRep = pool.length ? pool.reduce((b, r) => (r.score > b.score ? r : b), pool[0]).n : null;

  // errores recurrentes
  const faultCounts = {};
  for (const r of reps) for (const c of r.checks) if (c.status !== 'ok') {
    faultCounts[c.id] = faultCounts[c.id] || { label: c.label, count: 0, reps: [], msg: c.msg, worst: 'warn' };
    faultCounts[c.id].count++; faultCounts[c.id].reps.push(r.n);
    if (c.status === 'bad') faultCounts[c.id].worst = 'bad';
  }
  const recurring = Object.values(faultCounts).sort((a, b) => b.count - a.count);

  const result = {
    exercise: exKey, exerciseName: ex.name, view, viewNote, side, heightM, scale,
    fps: clean.fps, t: clean.t, n: clean.n, W: clean.W, H: clean.H,
    pts: clean.pts, detected: clean.detected,
    series, track, vel, signalRange: range,
    reps, refRep, velLoss, recurring,
    summary: {
      reps: reps.length,
      avgScore: reps.length ? mean(reps.map((r) => r.score)) : NaN,
      avgDuration: reps.length ? mean(reps.map((r) => r.duration)) : NaN,
      avgMcv: reps.length ? mean(reps.map((r) => r.mcv)) : NaN,
      avgRom: reps.length ? mean(reps.map((r) => r.rom)) : NaN,
    },
  };
  for (const r of reps) r.ghostDev = repDeviation(result, r.n);
  return result;
}

// ---------- 8. fantasma: alineación de fases entre repeticiones ----------
// fase normalizada u ∈ [0,1]: 0–0.45 fase 1, 0.45–0.55 pausa, 0.55–1 fase 2
export function phaseAt(rep, t) {
  if (t <= rep.t0) return 0;
  if (t >= rep.t1) return 1;
  if (t < rep.tBot0) return 0.45 * (t - rep.t0) / Math.max(1e-6, rep.tBot0 - rep.t0);
  if (t <= rep.tBot1) return 0.45 + 0.1 * (t - rep.tBot0) / Math.max(1e-6, rep.tBot1 - rep.tBot0);
  return 0.55 + 0.45 * (t - rep.tBot1) / Math.max(1e-6, rep.t1 - rep.tBot1);
}
export function timeAtPhase(rep, u) {
  if (u <= 0.45) return rep.t0 + (u / 0.45) * (rep.tBot0 - rep.t0);
  if (u <= 0.55) return rep.tBot0 + ((u - 0.45) / 0.1) * (rep.tBot1 - rep.tBot0);
  return rep.tBot1 + ((u - 0.55) / 0.45) * (rep.t1 - rep.tBot1);
}
export function frameAtTime(res, t) {
  const i = Math.round((t - res.t[0]) * res.fps);
  return clamp(i, 0, res.n - 1);
}
export function repAtTime(res, t) {
  return res.reps.find((r) => t >= r.t0 && t <= r.t1) || null;
}

// puntos del fantasma para el instante t, alineados al cuerpo actual (anclados en tobillos)
export function ghostPoints(res, t, refN) {
  const cur = repAtTime(res, t);
  const ref = res.reps.find((r) => r.n === refN);
  if (!cur || !ref || cur.n === ref.n) return null;
  const u = phaseAt(cur, t);
  const tr = timeAtPhase(ref, u);
  const fi = (tr - res.t[0]) * res.fps;
  const a = clamp(Math.floor(fi), 0, res.n - 1), b = clamp(a + 1, 0, res.n - 1), w = fi - a;
  const P = res.pts[a].map((p, j) => ({ x: p.x + (res.pts[b][j].x - p.x) * w, y: p.y + (res.pts[b][j].y - p.y) * w }));
  const C = res.pts[frameAtTime(res, t)];
  const anchor = (Q) => mid(Q[L.lAn], Q[L.rAn]);
  const ex = EXERCISES[res.exercise];
  if (EXERCISES[res.exercise].anchor === 'hands') {
    const tor = (Q) => dist(mid(Q[L.lSh], Q[L.rSh]), mid(Q[L.lHip], Q[L.rHip])) || 1;
    const aP = mid(P[L.lWr], P[L.rWr]), aC = mid(C[L.lWr], C[L.rWr]), k = tor(C) / tor(P);
    return P.map((p) => ({ x: (p.x - aP.x) * k + aC.x, y: (p.y - aP.y) * k + aC.y }));
  }
  const useHands = ex.trackPoint === 'wr' && res.exercise !== 'deadlift';
  const aP = useHands ? mid(P[L.lHip], P[L.rHip]) : anchor(P);
  const aC = useHands ? mid(C[L.lHip], C[L.rHip]) : anchor(C);
  return P.map((p) => ({ x: p.x - aP.x + aC.x, y: p.y - aP.y + aC.y }));
}

// desviación media (en % de la longitud de pierna) entre una rep y la de referencia
export function repDeviation(res, n) {
  const ref = res.refRep;
  if (!ref || n === ref) return 0;
  const rep = res.reps.find((r) => r.n === n);
  const joints = [L.lSh, L.rSh, L.lEl, L.rEl, L.lWr, L.rWr, L.lHip, L.rHip, L.lKn, L.rKn];
  let s = 0, c = 0;
  for (let i = rep.i0; i <= rep.i1; i += 2) {
    const g = ghostPoints(res, res.t[i], ref);
    if (!g) continue;
    for (const j of joints) { s += dist(g[j], res.pts[i][j]); c++; }
  }
  return c ? (s / c) / res.scale.refPx * 100 : 0;
}

// curva de la señal principal remuestreada por fase (para comparar reps)
export function phaseCurve(res, rep, key, samples = 60) {
  const out = [];
  for (let k = 0; k <= samples; k++) {
    const u = k / samples;
    if (rep.partial && u > 0.5) break; // rep sin regreso: solo la primera fase
    const i = frameAtTime(res, timeAtPhase(rep, u));
    out.push({ u, v: res.series[key][i] });
  }
  return out;
}
