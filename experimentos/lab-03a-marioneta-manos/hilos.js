// hilos.js · hilos brillantes de los dedos al muñeco (solo se ven, no controlan nada)
import * as THREE from 'three';

const COLOR = '255, 204, 0'; // el amarillo de los puntos (rojo, verde, azul)
const GROSOR = 2;            // grosor del hilo, en píxeles
const BRILLO = 9;            // ancho del resplandor alrededor, en píxeles
const FLOJO = 0.85;          // cuánto cuelga la curva: 0 = hilo recto
const RIGIDEZ = 40;          // qué tan rápido vuelve la curva a su sitio
const FRENO = 2.5;           // qué tan rápido deja de mecerse

const PUNTAS = [4, 8, 12, 16, 20]; // pulgar, índice, medio, anular, meñique

// Un lienzo 2D transparente encima de todo, donde se dibujan los hilos
const lienzo = document.createElement('canvas');
lienzo.style.cssText = 'position:fixed; inset:0; width:100%; height:100%; pointer-events:none; z-index:5;';
document.body.appendChild(lienzo);
const g = lienzo.getContext('2d');

// Cada hilo recuerda su punta y el punto que le da la curva (con su velocidad, para que se meza)
const hilos = PUNTAS.map(() => ({ x: 0, y: 0, cx: 0, cy: 0, vx: 0, vy: 0 }));
let opacidad = 0;
const v = new THREE.Vector3();

export function dibujarHilos(puntos, personaje, camara, video, delta) {
  const W = lienzo.clientWidth, H = lienzo.clientHeight;
  const dpr = Math.min(window.devicePixelRatio, 2);
  if (lienzo.width !== Math.round(W * dpr) || lienzo.height !== Math.round(H * dpr)) {
    lienzo.width = Math.round(W * dpr);
    lienzo.height = Math.round(H * dpr);
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  if (!personaje || !(delta > 0)) return;

  // Aparecen y se desvanecen suave, como un fade en edición
  const recien = opacidad < 0.02;
  opacidad += ((puntos ? 1 : 0) - opacidad) * (1 - Math.exp(-10 * delta));
  if (opacidad < 0.02) return;

  // ¿En qué píxel de la pantalla está ahora una pieza del muñeco?
  const enPantalla = (nombre) => {
    personaje.grupo.getObjectByName(nombre).getWorldPosition(v).project(camara);
    return { x: (v.x + 1) / 2 * W, y: (1 - v.y) / 2 * H };
  };
  let manoA = enPantalla('mano-izq'), manoB = enPantalla('mano-der');
  let pieA = enPantalla('pie-izq'), pieB = enPantalla('pie-der');
  if (manoA.x > manoB.x) [manoA, manoB] = [manoB, manoA]; // A siempre es la de la izquierda
  if (pieA.x > pieB.x) [pieA, pieB] = [pieB, pieA];
  let destinos = [manoA, pieA, enPantalla('cabeza'), pieB, manoB];

  if (puntos) {
    // Mismo cálculo que los puntos amarillos: de 0–1 en el video a píxeles, en espejo
    const escala = Math.max(W / video.videoWidth, H / video.videoHeight);
    const ancho = video.videoWidth * escala, alto = video.videoHeight * escala;
    const sigue = recien ? 1 : 1 - Math.exp(-30 * delta);
    hilos.forEach((h, i) => {
      const p = puntos[PUNTAS[i]];
      h.x += (W - (p.x * ancho - (ancho - W) / 2) - h.x) * sigue;
      h.y += (p.y * alto - (alto - H) / 2 - h.y) * sigue;
    });
  }
  // Si el pulgar quedó a la derecha, se invierte el orden para que los hilos no se crucen
  if (hilos[0].x > hilos[4].x) destinos = destinos.reverse();

  g.lineCap = 'round';
  hilos.forEach((h, i) => {
    const d = destinos[i];
    const largo = Math.hypot(d.x - h.x, d.y - h.y);
    const metaX = (h.x + d.x) / 2, metaY = (h.y + d.y) / 2 + largo * FLOJO;
    if (recien) { h.cx = metaX; h.cy = metaY; h.vx = 0; h.vy = 0; }
    // Resorte: la curva persigue su sitio y se pasa un poco. De ahí sale el vaivén
    const dt = Math.min(delta, 1 / 30);
    h.vx += ((metaX - h.cx) * RIGIDEZ - h.vx * FRENO) * dt;
    h.vy += ((metaY - h.cy) * RIGIDEZ - h.vy * FRENO) * dt;
    h.cx += h.vx * dt;
    h.cy += h.vy * dt;

    g.beginPath();
    g.moveTo(h.x, h.y);
    g.quadraticCurveTo(h.cx, h.cy, d.x, d.y);
    // El brillo son dos pasadas: una ancha y transparente, y encima una fina
    g.strokeStyle = `rgba(${COLOR}, ${0.18 * opacidad})`;
    g.lineWidth = BRILLO;
    g.stroke();
    g.strokeStyle = `rgba(${COLOR}, ${0.95 * opacidad})`;
    g.lineWidth = GROSOR;
    g.stroke();
  });
}