// mano.js · detecta una mano y dibuja un punto amarillo en cada dedo
import { HandLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';

const URL_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm';
const URL_MODELO = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

let detector = null;
let ultimoTiempo = -1;
let puntos = null;      // 21 puntos sobre la imagen (para dibujar)
let puntos3D = null;    // los mismos puntos en 3D (para medir los dedos)

// ---- Los puntos amarillos: cinco círculos que flotan sobre el video ----
const PUNTAS = [4, 8, 12, 16, 20]; // pulgar, índice, medio, anular, meñique
const circulos = PUNTAS.map(() => {
  const c = document.createElement('div');
  c.style.cssText = 'position:fixed; left:0; top:0; width:18px; height:18px; border-radius:50%;'
    + 'background:#ffcc00; pointer-events:none; z-index:10; display:none;';
  document.body.appendChild(c);
  return c;
});

function dibujarPuntos(video) {
  const W = video.clientWidth, H = video.clientHeight;
  // El video llena la pantalla y se recorta: hay que hacer la misma cuenta con los puntos
  const escala = Math.max(W / video.videoWidth, H / video.videoHeight);
  const ancho = video.videoWidth * escala, alto = video.videoHeight * escala;
  circulos.forEach((c, i) => {
    c.style.display = puntos ? 'block' : 'none';
    if (!puntos) return;
    const p = puntos[PUNTAS[i]];
    const x = W - (p.x * ancho - (ancho - W) / 2); // "W -" porque el video está en espejo
    const y = p.y * alto - (alto - H) / 2;
    c.style.transform = `translate(${x - 9}px, ${y - 9}px)`; // -9 = medio círculo
  });
}

export async function crearDetector() {
  const archivos = await FilesetResolver.forVisionTasks(URL_WASM);
  detector = await HandLandmarker.createFromOptions(archivos, {
    baseOptions: { modelAssetPath: URL_MODELO, delegate: 'GPU' },
    runningMode: 'VIDEO',
    numHands: 1,
    minHandDetectionConfidence: 0.4, // qué tan seguro debe estar para encontrar una mano (por defecto 0.5)
    minHandPresenceConfidence: 0.3,  // qué tan seguro para creer que la mano sigue ahí
    minTrackingConfidence: 0.3,      // qué tan seguro para seguirla de un fotograma al otro
  });
}

export function leerMano(video) {
  // Solo analiza cuando llega un fotograma nuevo de la cámara
  if (detector && video.readyState >= 2 && video.currentTime !== ultimoTiempo) {
    ultimoTiempo = video.currentTime;
    const resultado = detector.detectForVideo(video, performance.now());
    puntos = resultado.landmarks[0] ?? null;          // null = no hay mano
    puntos3D = resultado.worldLandmarks[0] ?? null;
    dibujarPuntos(video);
  }
  return puntos;
}

export function leerMano3D() {
  return puntos3D;
}