import { extractPose } from './pose.js';
import { analyze, BONES, EXERCISES, repAtTime, frameAtTime } from './analysis.js';
import { drawOverlay, COLORS } from './render.js';
import { timelineChart, phaseChart, barChart } from './charts.js';

const $ = (id) => document.getElementById(id);
const state = { file: null, url: null, pose: null, res: null, opts: {}, timeline: null, abort: null, loopRep: null, refRep: null };
window.BML = state; // gancho de depuración

// ---------- pantalla inicial ----------
const drop = $('drop'), fileIn = $('file');
drop.addEventListener('click', () => fileIn.click());
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) setFile(e.dataTransfer.files[0]); });
fileIn.addEventListener('change', () => fileIn.files[0] && setFile(fileIn.files[0]));

function setFile(f) {
  if (!f.type.startsWith('video/') && !/\.(mp4|mov|webm|mkv|m4v)$/i.test(f.name)) { alert('Ese archivo no parece un video.'); return; }
  state.file = f; state.demo = false;
  if (state.url) URL.revokeObjectURL(state.url);
  state.url = URL.createObjectURL(f);
  drop.classList.add('has');
  drop.innerHTML = `<video src="${state.url}" muted playsinline autoplay loop></video><div><div class="big" style="margin:0">${escapeHtml(f.name)}</div><div class="muted">${(f.size / 1048576).toFixed(1)} MB · haz clic para cambiar</div></div>`;
  drop.appendChild(fileIn);
  $('goBtn').disabled = false;
}
const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

$('goBtn').addEventListener('click', run);

// ---------- video de ejemplo (poses ya extraídas: carga instantánea) ----------
async function loadDemo(btnId, base, ext, label) {
  const btn = $(btnId); btn.disabled = true; btn.textContent = 'Cargando ejemplo…';
  try {
    const pose = await (await fetch(`sample/${base}.pose.json`)).json();
    if (state.url?.startsWith('blob:')) URL.revokeObjectURL(state.url);
    state.url = new URL(`sample/${base}.${ext}`, location.href).href;
    state.file = { name: `ejemplo-${base}.${ext}` }; state.demo = true;
    state.loadCached(pose, { heightM: 1.75 });
  } catch (e) { alert('No se pudo cargar el ejemplo: ' + e.message); }
  btn.disabled = false; btn.textContent = `Ver ejemplo: ${label}`;
}
$('demoBtn').addEventListener('click', () => loadDemo('demoBtn', 'sentadilla', 'webm', 'sentadilla'));
$('demoPullBtn').addEventListener('click', () => loadDemo('demoPullBtn', 'dominadas', 'mp4', 'dominadas'));
$('newBtn').addEventListener('click', () => location.reload());
$('cancelBtn').addEventListener('click', () => state.abort?.abort());

function show(id) {
  for (const s of ['intro', 'processing', 'results']) $(s).classList.toggle('hidden', s !== id);
  $('newBtn').classList.toggle('hidden', id === 'intro');
}

// ---------- procesamiento ----------
async function run() {
  state.opts = { exercise: $('optEx').value, view: $('optView').value, heightM: (+$('optH').value || 175) / 100, model: $('optModel').value };
  show('processing');
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto'; video.src = state.url;
  await new Promise((r, j) => { video.onloadeddata = r; video.onerror = () => j(new Error('No se pudo leer el video (formato no soportado por el navegador).')); });
  const pc = $('procCanvas'), px = pc.getContext('2d');
  pc.width = video.videoWidth; pc.height = video.videoHeight;
  state.abort = new AbortController();
  const t0 = performance.now();
  try {
    state.pose = await extractPose(video, {
      model: state.opts.model, fps: 30, signal: state.abort.signal,
      onStatus: (s) => { $('procText').textContent = s; },
      onFrame: (i, total, f) => {
        if (i % 2 === 0) {
          px.drawImage(video, 0, 0, pc.width, pc.height);
          if (f.lm) {
            px.strokeStyle = COLORS.ghost; px.lineWidth = Math.max(2, pc.width / 300); px.lineCap = 'round';
            for (const [a, b] of BONES) { px.beginPath(); px.moveTo(f.lm[a].x * pc.width, f.lm[a].y * pc.height); px.lineTo(f.lm[b].x * pc.width, f.lm[b].y * pc.height); px.stroke(); }
          }
        }
        const el = (performance.now() - t0) / 1000, eta = el / (i + 1) * (total - i - 1);
        $('procBar').style.width = `${((i + 1) / total * 100).toFixed(1)}%`;
        $('procText').textContent = `Analizando movimiento… cuadro ${i + 1} de ${total} · faltan ~${Math.ceil(eta)} s`;
      },
    });
  } catch (e) {
    if (e.name === 'AbortError') { show('intro'); return; }
    console.error(e); $('procText').textContent = `Error: ${e.message}`; return;
  }
  const det = state.pose.frames.filter((f) => f.lm).length / state.pose.frames.length;
  if (det < 0.3) { $('procText').textContent = 'No se detectó a una persona en la mayor parte del video. Prueba con el cuerpo completo en cuadro y mejor iluminación.'; return; }
  runAnalysis(state.opts);
  show('results');
  layoutStage();
  renderAll();
}

function runAnalysis(opts) {
  state.res = analyze(state.pose, opts);
  state.refRep = state.res.refRep;
  state.loopRep = null;
  $('resEx').value = state.res.exercise;
  $('resView').value = state.res.view;
}

$('resEx').addEventListener('change', () => { runAnalysis({ ...state.opts, exercise: $('resEx').value, view: $('resView').value }); renderAll(); });
$('resView').addEventListener('change', () => { runAnalysis({ ...state.opts, exercise: $('resEx').value, view: $('resView').value }); renderAll(); });

// ---------- reproductor ----------
const video = $('video'), overlay = $('overlay'), octx = overlay.getContext('2d');
function layoutStage() {
  if (video.src !== state.url) video.src = state.url;
  video.onloadedmetadata = () => { resizeOverlay(); draw(); };
  resizeOverlay();
}
function resizeOverlay() {
  const r = video.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  overlay.width = Math.round(r.width * dpr); overlay.height = Math.round(r.height * dpr);
}
new ResizeObserver(() => { resizeOverlay(); draw(); }).observe(video);

const drawOpts = () => ({ skeleton: $('tSkel').checked, angles: $('tAng').checked, ghost: $('tGhost').checked, trail: $('tTrail').checked, hud: true, refRep: state.refRep });
let lastRep = null;
function draw() {
  if (!state.res) return;
  const t = video.currentTime;
  drawOverlay(octx, state.res, t, drawOpts(), overlay.width, overlay.height);
  const d = video.duration || state.pose.duration;
  $('time').textContent = `${t.toFixed(2)} / ${d.toFixed(2)} s`;
  if (!scrubbing) $('scrub').value = Math.round(t / d * 1000);
  state.timeline?.setTime(t);
  const rep = repAtTime(state.res, t);
  if ((rep?.n ?? null) !== lastRep) {
    lastRep = rep?.n ?? null;
    document.querySelectorAll('.rep').forEach((e) => e.classList.toggle('active', +e.dataset.n === lastRep));
  }
}
function loop() {
  if (!video.paused && state.loopRep && $('tLoop').checked) {
    const r = state.res.reps.find((x) => x.n === state.loopRep);
    if (r && video.currentTime >= r.t1) video.currentTime = r.t0;
  }
  draw();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

const togglePlay = () => { if (video.paused) video.play(); else video.pause(); };
$('playBtn').addEventListener('click', togglePlay);
video.addEventListener('play', () => { $('playBtn').textContent = '❚❚'; });
video.addEventListener('pause', () => { $('playBtn').textContent = '▶'; });
const step = (d) => { video.pause(); video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + d / 30)); };
$('prevF').addEventListener('click', () => step(-1));
$('nextF').addEventListener('click', () => step(1));
$('speed').addEventListener('change', () => { video.playbackRate = +$('speed').value; });
let scrubbing = false;
$('scrub').addEventListener('input', () => { scrubbing = true; video.currentTime = $('scrub').value / 1000 * video.duration; });
$('scrub').addEventListener('change', () => { scrubbing = false; });
for (const id of ['tSkel', 'tAng', 'tGhost', 'tTrail']) $(id).addEventListener('change', draw);
document.addEventListener('keydown', (e) => {
  if ($('results').classList.contains('hidden') || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  if (e.code === 'ArrowLeft') step(-1);
  if (e.code === 'ArrowRight') step(1);
});
const seekTo = (t) => { video.currentTime = t; };

// ---------- paneles ----------
const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const fmtU = (v, d, u) => (Number.isFinite(v) ? v.toFixed(d) + u : '—');
const scoreClass = (s) => (s >= 85 ? 'ok' : s >= 70 ? 'warn' : 'bad');
const scoreColor = (s) => ({ ok: 'var(--good)', warn: 'var(--warning)', bad: 'var(--critical)' }[scoreClass(s)]);
const ICON = { ok: '✓', warn: '!', bad: '✕' };

let lastW = window.innerWidth, resizeT = null;
window.addEventListener('resize', () => {
  if (window.innerWidth === lastW) return; // la barra del navegador del celular cambia solo la altura
  lastW = window.innerWidth;
  clearTimeout(resizeT);
  resizeT = setTimeout(() => { if (state.res && !$('results').classList.contains('hidden')) renderAll(); }, 200);
});

function renderAll() {
  const res = state.res, ex = EXERCISES[res.exercise];
  $('resTitle').textContent = `${res.exerciseName} · ${res.reps.length} ${res.reps.length === 1 ? 'repetición' : 'repeticiones'}`;
  // anillo de puntaje
  const s = res.summary.avgScore, ring = $('ring');
  const C = 2 * Math.PI * 42, frac = Number.isFinite(s) ? s / 100 : 0;
  ring.innerHTML = `<circle cx="50" cy="50" r="42" fill="none" stroke="#2a2a2c" stroke-width="8"/>
    <circle cx="50" cy="50" r="42" fill="none" stroke="${Number.isFinite(s) ? scoreColor(s) : '#555'}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${C * frac} ${C}" transform="rotate(-90 50 50)"/>
    <text x="50" y="50" text-anchor="middle" font-size="28" font-weight="700" fill="#efefef" dominant-baseline="central">${Number.isFinite(s) ? Math.round(s) : '—'}</text>
    <text x="50" y="72" text-anchor="middle" font-size="9" fill="#9c9c9c">puntaje medio</text>`;
  const vl = res.velLoss;
  $('kpis').innerHTML = [
    ['Repeticiones', res.reps.length],
    ['Tempo medio', `${fmt(res.summary.avgDuration, 1)} s`],
    ['Vel. media conc.', `${fmt(res.summary.avgMcv)} m/s`],
    ['Pérdida de vel.', Number.isFinite(vl) ? `${Math.max(0, vl).toFixed(0)}%` : '—'],
  ].map(([l, v]) => `<div class="kpi"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('');

  // patrones
  const pat = $('patterns');
  if (!res.reps.length) {
    pat.innerHTML = `<p class="muted">No se detectaron repeticiones completas. Revisa que el ejercicio elegido sea el correcto (${res.exerciseName}) y que el video incluya el movimiento completo.</p>`;
  } else {
    const items = res.recurring.slice(0, 4).map((f) => {
      const all = f.count === res.reps.length;
      const cls = f.worst;
      const where = res.reps.length === 1 ? '' : all ? 'Se repite en todas las reps. ' : `Reps ${f.reps.join(', ')}. `;
      return `<div class="pattern"><span class="badge ${cls}">${ICON[cls]} ${f.count}/${res.reps.length}</span><div><b>${f.label}</b><div class="muted" style="font-size:13px">${where}${f.msg}</div></div></div>`;
    });
    if (Number.isFinite(vl) && vl > 20) items.push(`<div class="pattern"><span class="badge warn">! ${vl.toFixed(0)}%</span><div><b>Fatiga</b><div class="muted" style="font-size:13px">La velocidad cayó ${vl.toFixed(0)}% de la mejor rep a la última: estás cerca del fallo técnico.</div></div></div>`);
    pat.innerHTML = items.length ? items.join('') : '<div class="pattern"><span class="badge ok">✓</span><div><b>Técnica consistente</b><div class="muted" style="font-size:13px">No se detectaron errores en ninguna repetición.</div></div></div>';
  }

  // tarjetas de reps
  const best = res.refRep;
  $('reps').innerHTML = res.reps.map((r) => `
    <div class="rep${state.openRep === r.n ? ' open' : ''}" data-n="${r.n}">
      <div class="top"><span class="num">Rep ${r.n}</span>${r.n === state.refRep ? '<span class="badge ok" style="background:rgba(0,208,170,.15);color:var(--ghost)">fantasma</span>' : ''}${r.n === best ? '<span class="badge ok">mejor</span>' : ''}
        <span class="sc" style="color:${scoreColor(r.score)}">${Math.round(r.score)}</span></div>
      <div class="brief">${fmt(r.duration, 2)} s · ${fmt(r.mcv)} m/s${(() => { const f = r.checks.filter((c) => c.status !== 'ok').length; return f ? ` · <span class="${r.checks.some((c) => c.status === 'bad') ? 'bad' : 'warn'}">${f} ${f === 1 ? 'aviso' : 'avisos'}</span>` : ' · <span class="ok">todo bien</span>'; })()}<span class="chev">▾</span></div>
      <div class="meta">
        <div>Duración<b>${fmt(r.duration, 2)} s</b></div>
        <div>${ex.phases[0]}<b>${fmtU(r.phase1, 2, ' s')}</b></div>
        <div>${ex.phases[1]}<b>${fmtU(r.phase2, 2, ' s')}</b></div>
        <div>Vel. conc.<b>${fmt(r.mcv)} m/s</b></div>
        <div>Rango<b>${fmt(r.rom, 0)}°</b></div>
        <div>Mín.<b>${fmt(r.minPrimary, 0)}°</b></div>
        <div>Pico vel.<b>${fmt(r.pv)} m/s</b></div>
        <div>Desv. vs fantasma<b>${r.n === state.refRep ? '—' : fmt(r.ghostDev, 1) + '%'}</b></div>
      </div>
      <ul>${r.checks.map((c) => `<li class="${c.status}" data-f="${c.frame}"><span class="ic">${ICON[c.status]}</span><span>${c.msg}</span></li>`).join('')}</ul>
      ${r.n !== state.refRep ? `<button class="btn ghostbtn" data-ghost="${r.n}">Usar como fantasma</button>` : ''}
    </div>`).join('');
  document.querySelectorAll('.rep').forEach((card) => {
    card.addEventListener('click', (e) => {
      const n = +card.dataset.n, r = res.reps.find((x) => x.n === n);
      if (e.target.dataset.ghost) { state.refRep = +e.target.dataset.ghost; renderAll(); return; }
      // celular: la tarjeta se abre/cierra al tocar el encabezado
      if (e.target.closest('.top, .brief')) { state.openRep = state.openRep === n ? null : n; document.querySelectorAll('.rep').forEach((c) => c.classList.toggle('open', +c.dataset.n === state.openRep)); }
      const li = e.target.closest('li[data-f]');
      video.pause();
      if (li) { seekTo(res.t[+li.dataset.f]); return; }
      state.loopRep = n; seekTo(r.t0);
      phaseChart($('chPhase'), res, { highlight: n });
      // en celular el video queda arriba, fuera de vista: llévalo a pantalla
      const st = $('stage').getBoundingClientRect();
      if (st.bottom < 60 || st.top > window.innerHeight * 0.5) $('stage').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  // gráficos
  state.timeline = timelineChart($('chTimeline'), res, { onSeek: (t) => { video.pause(); seekTo(t); } });
  $('phaseTitle').textContent = `Comparación de reps · ${({ knee: 'rodilla', hip: 'cadera', elbow: 'codo' })[ex.signal]} por fase`;
  phaseChart($('chPhase'), res, {});
  barChart($('chVel'), res, { metric: 'mcv', label: 'Velocidad media concéntrica', unit: 'm/s', digits: 2, onPick: (r) => seekTo(r.t0) });
  barChart($('chDur'), res, { metric: 'duration', label: 'Duración', unit: 's', digits: 1, onPick: (r) => seekTo(r.t0) });

  // tabla
  $('repTable').innerHTML = res.reps.length ? `<div class="tablewrap"><table><thead><tr><th>Rep</th><th>Puntaje</th><th>Duración (s)</th><th>${ex.phases[0]} (s)</th><th>Pausa (s)</th><th>${ex.phases[1]} (s)</th><th>Rango (°)</th><th>Vel. media (m/s)</th><th>Pico (m/s)</th><th>Desv. fantasma</th></tr></thead><tbody>
    ${res.reps.map((r) => `<tr><td>${r.n}</td><td>${Math.round(r.score)}</td><td>${fmt(r.duration)}</td><td>${fmt(r.phase1)}</td><td>${fmt(r.pause)}</td><td>${fmt(r.phase2)}</td><td>${fmt(r.rom, 0)}</td><td>${fmt(r.mcv)}</td><td>${fmt(r.pv)}</td><td>${r.n === state.refRep ? '—' : fmt(r.ghostDev, 1) + '%'}</td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted">Sin repeticiones.</p>';
  $('scaleNote').textContent = `${res.viewNote ? res.viewNote + ' ' : ''}Vista ${res.view}, lado ${res.side === 'L' ? 'izquierdo' : 'derecho'}. Persona detectada en ${(res.detected * 100).toFixed(0)}% de los cuadros. Velocidades estimadas a partir de la longitud de ${res.scale.basis} y una estatura de ${Math.round(res.heightM * 100)} cm: úsalas para comparar reps entre sí, no como medición de laboratorio.`;
  if (state.demo && state.file.name.includes('sentadilla')) $('scaleNote').insertAdjacentHTML('beforeend', '<div class="credit">Video de ejemplo: «Kettlebell Goblet Squat», Taco fleur, Wikimedia Commons, CC BY-SA 4.0.</div>');
  draw();
}

// ---------- exportaciones ----------
function download(name, blob) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const baseName = () => (state.file?.name || 'video').replace(/\.[^.]+$/, '');

$('expCsv').addEventListener('click', () => {
  const res = state.res, keys = ['knee', 'hip', 'elbow', 'shoulder', 'ankle', 'trunk', 'bodyLine', 'kneeL', 'kneeR', 'valgus'];
  const rows = [['t', 'rep', ...keys, 'vel_m_s'].join(',')];
  for (let i = 0; i < res.n; i++) {
    const rep = repAtTime(res, res.t[i]);
    rows.push([res.t[i].toFixed(3), rep ? rep.n : '', ...keys.map((k) => (Number.isFinite(res.series[k][i]) ? res.series[k][i].toFixed(2) : '')), res.vel[i].toFixed(3)].join(','));
  }
  download(`${baseName()}-angulos.csv`, new Blob([rows.join('\n')], { type: 'text/csv' }));
});

$('expJson').addEventListener('click', () => {
  const res = state.res;
  const report = {
    archivo: state.file?.name, ejercicio: res.exerciseName, vista: res.view, estatura_m: res.heightM,
    resumen: res.summary, perdida_velocidad_pct: res.velLoss, rep_referencia: state.refRep,
    patrones: res.recurring,
    repeticiones: res.reps.map((r) => ({
      n: r.n, puntaje: r.score, inicio_s: r.t0, fin_s: r.t1, duracion_s: r.duration, fase1_s: r.phase1, pausa_s: r.pause, fase2_s: r.phase2,
      rango_grados: r.rom, vel_media_m_s: r.mcv, vel_pico_m_s: r.pv, desviacion_fantasma_pct: r.ghostDev,
      checks: r.checks.map(({ id, label, value, unit, status, penalty, msg }) => ({ id, label, value, unit, status, penalty, msg })),
    })),
  };
  download(`${baseName()}-reporte.json`, new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
});

$('expVideo').addEventListener('click', async () => {
  const btn = $('expVideo'); btn.disabled = true;
  const W = state.pose.width, H = state.pose.height;
  const c = document.createElement('canvas'); c.width = W; c.height = H; const cx = c.getContext('2d');
  const stream = c.captureStream(30);
  const mime = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8e6 });
  const chunks = []; rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise((r) => { rec.onstop = r; });
  video.pause(); video.playbackRate = 1; $('speed').value = '1'; video.currentTime = 0;
  await new Promise((r) => video.addEventListener('seeked', r, { once: true }));
  rec.start();
  const ovl = document.createElement('canvas'); ovl.width = W; ovl.height = H; const oc = ovl.getContext('2d');
  await video.play();
  await new Promise((resolve) => {
    const tick = () => {
      cx.drawImage(video, 0, 0, W, H);
      drawOverlay(oc, state.res, video.currentTime, drawOpts(), W, H);
      cx.drawImage(ovl, 0, 0);
      btn.textContent = `Grabando… ${Math.round(video.currentTime / video.duration * 100)}%`;
      if (video.ended || video.currentTime >= video.duration - 0.03) return resolve();
      requestAnimationFrame(tick);
    };
    tick();
  });
  rec.stop(); await done;
  download(`${baseName()}-analisis.${mime.includes('mp4') ? 'mp4' : 'webm'}`, new Blob(chunks, { type: mime }));
  btn.textContent = 'Exportar video anotado'; btn.disabled = false;
});

void frameAtTime;

// depuración: cargar poses ya extraídas (evita reprocesar el video)
state.loadCached = (pose, opts = {}) => {
  state.pose = pose;
  state.opts = { exercise: 'auto', view: 'auto', heightM: 1.75, ...opts };
  runAnalysis(state.opts); show('results'); layoutStage(); renderAll();
};
