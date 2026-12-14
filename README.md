# BioMotion Lab

Análisis biomecánico de video para ejercicio y deporte, 100 % en el navegador (el video no se sube a ningún servidor).

## Cómo usarlo
```bash
./iniciar.sh        # luego abre http://localhost:8765 en Chrome
```
Sube un clip, elige ejercicio (o "Detectar automáticamente") y pulsa **Analizar video**.

## Qué hace
- **Pose cuadro a cuadro** con MediaPipe Pose Landmarker (33 puntos 2D + 3D), hasta 3 personas por cuadro. Se queda con la que más se mueve (descarta gente de fondo).
- **Ángulos articulares**: rodilla, cadera, codo, hombro, tobillo e inclinación del tronco. En vista lateral usa 2D; en frontal u oblicua, 3D.
- **Repeticiones** detectadas por prominencia sobre la altura del punto que se mueve (cadera, hombro o muñeca), así que funciona con cualquier ángulo de cámara.
- **Por rep**: duración, tiempo de cada fase y pausa, rango de movimiento, velocidad media y pico concéntrica, puntaje 0‑100 y checks técnicos con mensaje.
- **Fantasma**: superpone la mejor rep alineada por fase sobre las demás, y calcula la desviación (%) de cada rep respecto a ella.
- **Patrones**: errores que se repiten entre reps, y fatiga medida como pérdida de velocidad.
- **Gráficos**: línea de tiempo de ángulos (clic para ir a ese instante), comparación de reps por fase, velocidad y duración por rep, y tabla de datos.
- **Exportar**: video anotado (MP4/WebM), CSV cuadro a cuadro y reporte JSON.

Ejercicios: sentadilla, peso muerto, flexión de brazos, curl de bíceps, press militar y zancada, más los básicos de calistenia:

| Calistenia | Cómo cuenta las reps | Qué revisa |
|---|---|---|
| Dominadas (también a una mano) | Distancia hombro‑barra en troncos | Barbilla sobre la barra, extensión abajo, tirón parejo, impulso de piernas, bajada |
| Muscle up | De colgado a hombros sobre la barra (las manos deben seguir en la barra) | Altura sobre la barra, bloqueo arriba, transición pareja, impulso, bajada (o si se soltó arriba) |
| Fondos en paralelas | Hombros respecto a las manos | Profundidad (codo ≤ 90° de lado; hombro a la altura del codo de frente), bloqueo, inclinación o simetría, bajada |
| Elevación de piernas colgado | Tobillos respecto a la cadera | Piernas a 90°, balanceo, rodillas rectas (de lado), bajada |
| Remo australiano | Distancia pecho‑barra | Pecho a la barra, cuerpo recto, brazos extendidos, bajada |

En calistenia todo se mide en longitudes de tronco, cuadro a cuadro, así que aguanta una cámara en mano que se mueve o hace zoom. Se ignora lo que pasa al subirse o soltarse de la barra.

## Estructura
| Archivo | Rol |
|---|---|
| `js/pose.js` | Carga MediaPipe (CDN) y extrae landmarks recorriendo el video |
| `js/analysis.js` | Motor puro (sin DOM, probable en Node): limpieza, vista, ángulos, reps, checks, fantasma |
| `js/render.js` | Overlay en canvas: esqueleto, arcos de ángulo, trayectoria, fantasma, HUD |
| `js/charts.js` | Gráficos SVG con tooltip |
| `js/app.js` | UI y exportaciones. `window.BML.loadCached(pose)` carga poses guardadas (depuración) |

## Limitaciones conocidas
- La velocidad (m/s) se estima a partir de la estatura indicada: sirve para comparar reps entre sí, no como medición de laboratorio.
- Los ángulos 3D en vista frontal u oblicua son aproximados. Para ángulos precisos de rodilla, cadera y tronco conviene grabar de lado.
- Validado con videos reales de sentadilla (frontal y oblicua), peso muerto, press militar, dominadas (con cámara en mano), dominada a una mano y elevaciones de piernas colgado. Muscle up, fondos y remo australiano están validados solo con movimiento sintético: falta probarlos con video real. Flexiones, curl y zancada tampoco se han probado con un video adecuado.

## Demo en línea

https://aceleratalent.github.io/biomotion-lab/ — botón **«Ver ejemplo: sentadilla»** para ver un análisis ya hecho sin subir nada.

Botón **«Ver ejemplo: dominadas»**: 15 dominadas grabadas con el celular en mano (`sample/dominadas.mp4`, sin audio, con poses en `sample/dominadas.pose.json`).

Video de ejemplo (`sample/sentadilla.webm`): «Kettlebell Goblet Squat», de Taco fleur, Wikimedia Commons, licencia CC BY-SA 4.0. Las poses de ese video vienen precalculadas en `sample/sentadilla.pose.json` para que la carga sea instantánea.
