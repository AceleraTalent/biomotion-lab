// Detección de pose cuadro a cuadro con MediaPipe Pose Landmarker (corre en el navegador).
const VISION_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/vision_bundle.mjs';
const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm';
const MODELS = {
  lite: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
  full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
  heavy: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task',
};

let cache = { key: null, landmarker: null };

async function getLandmarker(model, onStatus) {
  if (cache.key === model && cache.landmarker) return cache.landmarker;
  onStatus?.('Cargando modelo de pose…');
  const { FilesetResolver, PoseLandmarker } = await import(VISION_URL);
  const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
  const make = (delegate) => PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODELS[model], delegate },
    runningMode: 'VIDEO', numPoses: 3,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  let lm;
  try { lm = await make('GPU'); } catch (e) { console.warn('GPU no disponible, uso CPU', e); lm = await make('CPU'); }
  cache.landmarker?.close?.();
  cache = { key: model, landmarker: lm };
  return lm;
}

function seek(video, t) {
  return new Promise((res) => {
    const done = () => { video.removeEventListener('seeked', done); res(); };
    video.addEventListener('seeked', done);
    video.currentTime = t;
  });
}

// Procesa todo el video. onFrame(i, total, lm) para mostrar progreso.
export async function extractPose(video, { model = 'full', fps = 30, onStatus, onFrame, signal } = {}) {
  const lm = await getLandmarker(model, onStatus);
  video.pause();
  const duration = video.duration;
  const total = Math.max(1, Math.floor(duration * fps));
  const frames = [];
  onStatus?.('Analizando movimiento…');
  for (let i = 0; i < total; i++) {
    if (signal?.aborted) throw new DOMException('cancelado', 'AbortError');
    const t = Math.min(duration - 0.001, i / fps);
    await seek(video, t);
    const r = lm.detectForVideo(video, Math.round(t * 1000) + 1);
    // hasta 3 personas por cuadro; luego se elige la que hace el ejercicio (selectSubject)
    const poses = (r.landmarks || []).map((p, k) => ({
      lm: p.map((q) => ({ x: q.x, y: q.y, z: q.z, v: q.visibility ?? 1 })),
      w: r.worldLandmarks?.[k]?.map((q) => ({ x: q.x, y: q.y, z: q.z })) || null,
    }));
    const f = { t, poses, lm: poses[0]?.lm || null, w: poses[0]?.w || null };
    frames.push(f);
    onFrame?.(i, total, f);
  }
  return { width: video.videoWidth, height: video.videoHeight, fps, duration, frames };
}
