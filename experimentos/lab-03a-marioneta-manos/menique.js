// menique.js · cada dedo, doblado solo, mueve la parte del muñeco que tiene amarrada
import { leerMano, leerMano3D } from './mano.js?v=1';

// Calibrado con tu mano. entra = cuándo toma el control · suelta = cuándo lo devuelve
// desde/hasta = los grados donde la parte empieza a moverse y donde llega al tope
const DEDOS = {
  indice:  { entra: 58, suelta: 50, desde: 48, hasta: 88 },
  medio:   { entra: 62, suelta: 54, desde: 52, hasta: 90 },
  anular:  { entra: 62, suelta: 54, desde: 50, hasta: 85 },
  menique: { entra: 54, suelta: 42, desde: 38, hasta: 70 },
};
// El pulgar no se mide en grados, sino en qué tan cerca está su punta del meñique
const PULGAR = { entra: 1.42, suelta: 1.50, desde: 1.52, hasta: 1.20 };
const VENTAJA = 8; // grados que le debe sacar al segundo dedo más doblado para ganar
const SUAVE = 12;  // qué tan rápido sigue la parte al dedo: menos = más lento

const NUDILLOS = { indice: 5, medio: 9, anular: 13, menique: 17 };

function doblez(p, n) {
  const a = [p[n].x - p[0].x, p[n].y - p[0].y, p[n].z - p[0].z];
  const b = [p[n + 3].x - p[n].x, p[n + 3].y - p[n].y, p[n + 3].z - p[n].z];
  const coseno = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b) || 1);
  return Math.acos(Math.max(-1, Math.min(1, coseno))) * 180 / Math.PI;
}
const distancia = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const rango = (v, c) => Math.min(1, Math.max(0, (v - c.desde) / (c.hasta - c.desde)));

let dueno = null; // el dedo que tiene el control ahora (el candado)
let flojo = 0;    // segundos que lleva estirado el dedo que manda
let libre = true; // después de soltar, nadie toma el control hasta que la mano vuelva a estirarse

export function moverBrazo(personaje, gestos, video, delta) {
  if (!personaje) return;
  const puntos = leerMano(video), mano = leerMano3D();
  const meta = { brazos: { '1': 0, '-1': 0 }, piernas: { '1': 0, '-1': 0 }, cabeza: { v: 0 } };

  if (puntos && mano && gestos.pose === 'abierta' && personaje.actual === 'quieto') {
    const g = {};
    for (const d in NUDILLOS) g[d] = doblez(mano, NUDILLOS[d]);
    const pulgar = distancia(mano[4], mano[17]) / distancia(mano[5], mano[17]);

    // ¿El que mandaba ya se estiró? Suelta el control (si dura: un fotograma mal leído no cuenta)
    const estirado = dueno === 'pulgar' ? pulgar > PULGAR.suelta : dueno && g[dueno] < DEDOS[dueno].suelta;
    flojo = estirado ? flojo + delta : 0;
    if (flojo > 0.2) dueno = null;

    if (!dueno && Math.max(...Object.values(g)) < 55) libre = true;

    // Si nadie manda, gana el dedo más doblado, siempre que le saque ventaja al segundo
    if (!dueno && libre) {
      const [primero, segundo] = Object.keys(g).sort((a, b) => g[b] - g[a]);
      if (g[primero] > DEDOS[primero].entra && g[primero] - g[segundo] > VENTAJA) dueno = primero;
      else if (pulgar < PULGAR.entra && g[primero] < 50) dueno = 'pulgar';
      if (dueno) libre = false;
    }

    // De qué lado está el meñique en la pantalla (el video está en espejo)
    const lado = puntos[20].x < puntos[4].x ? 1 : -1;
    if (dueno === 'pulgar') meta.brazos[-lado] = rango(pulgar, PULGAR);
    if (dueno === 'menique') meta.brazos[lado] = rango(g.menique, DEDOS.menique);
    if (dueno === 'indice') meta.piernas[-lado] = rango(g.indice, DEDOS.indice);
    if (dueno === 'anular') meta.piernas[lado] = rango(g.anular, DEDOS.anular);
    if (dueno === 'medio') meta.cabeza.v = rango(g.medio, DEDOS.medio);
  } else {
    dueno = null;
    libre = true;
  }

  // personaje.js lee estos números para saber cuánto mover cada parte
  const datos = personaje.grupo.userData;
  const sigue = 1 - Math.exp(-SUAVE * delta);
  for (const parte in meta) {
    const actual = datos[parte] ??= { ...meta[parte] };
    for (const k in actual) actual[k] += (meta[parte][k] - actual[k]) * sigue;
  }
}