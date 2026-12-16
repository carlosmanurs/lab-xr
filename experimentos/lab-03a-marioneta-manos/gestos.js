// gestos.js · convierte la mano en órdenes para el muñeco
//   índice y medio caminando → correr
//   puño                     → detenerse (manda siempre)
//   abrir la mano            → saltar, una vez

const NUDILLOS = [5, 9, 13, 17];  // base de índice, medio, anular y meñique (la punta es +3)
const PASO_MINIMO = 22;   // grados que debe cambiar la diferencia índice–medio para contar un paso
const PASOS = 2;          // pasos en un segundo para empezar a correr
const SOSTENER = 0.12;    // segundos que debe durar una pose para creerle (filtra el temblor)
const PACIENCIA = 0.5;      // segundos que sigue corriendo si la cámara pierde la mano

// Cuánto se dobla un dedo, en grados: 0 = estirado, más de 100 = metido en el puño
function doblez(p, n) {
  const a = [p[n].x - p[0].x, p[n].y - p[0].y, p[n].z - p[0].z];
  const b = [p[n + 3].x - p[n].x, p[n + 3].y - p[n].y, p[n + 3].z - p[n].z];
  const coseno = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b) || 1);
  return Math.acos(Math.max(-1, Math.min(1, coseno))) * 180 / Math.PI;
}

// Qué forma tiene la mano en este fotograma
let estabaAbierta = false;
function formaDe(mano) {
  const [indice, medio, anular, menique] = NUDILLOS.map((n) => doblez(mano, n));
  const estirados = [indice, medio, anular, menique].filter((g) => g < 45).length;
  // Para abrirse hay que estirar la mano. Una vez abierta, sigue abierta mientras dobles
  // cualquier dedo: solo se cierra cuando doblas el anular Y el meñique (como al caminar o hacer puño)
  estabaAbierta = estabaAbierta ? anular < 75 || menique < 75 : indice < 45 && medio < 45 && estirados >= 3;
  if (estabaAbierta) return { forma: 'abierta' };
  if (indice > 92 && medio > 100) return { forma: 'puño' };
  return { forma: 'dedos', diferencia: indice - medio };
}

export function crearGestos() {
  let forma = null, desde = 0;   // la forma actual y desde cuándo se mantiene
  let extremo = null, sentido = 0, pasos = [];
  let corriendo = false;
  let listoParaSaltar = true;    // se apaga al saltar y se enciende al cerrar la mano
  let visto = -10;
  let pose = 'sin mano';

  function olvidarPasos() {
    pasos = [];
    extremo = null;
    sentido = 0;
  }

  // mano: los 21 puntos 3D o null · t: segundos
  function leer(mano, t) {
    if (!mano) {
      if (t - visto < PACIENCIA) return corriendo ? 'correr' : null;
      pose = 'sin mano';
      forma = null;
      olvidarPasos();
      if (!corriendo) return null;
      corriendo = false;
      return 'quieto';
    }
    visto = t;

    const ahora = formaDe(mano);
    if (ahora.forma !== forma) { forma = ahora.forma; desde = t; }
    const firme = t - desde >= SOSTENER;

    if (forma === 'puño') {
      olvidarPasos();              // con el puño no se cuentan pasos: el temblor no engaña
      pose = 'puño';
      if (!firme) return null;
      listoParaSaltar = true;
      corriendo = false;
      return 'quieto';
    }

    if (forma === 'abierta') {
      olvidarPasos();
      pose = 'abierta';
      if (!firme || !listoParaSaltar) return corriendo ? 'correr' : null;
      listoParaSaltar = false;
      corriendo = false;
      return 'saltar';
    }

    // Ni puño ni abierta: buscamos pasos (la diferencia índice–medio va y viene)
    if (firme) listoParaSaltar = true;
    const d = ahora.diferencia;
    if (extremo === null) extremo = d;
    const cambio = d - extremo;
    if (Math.abs(cambio) > PASO_MINIMO && Math.sign(cambio) !== sentido) {
      sentido = Math.sign(cambio);
      extremo = d;
      pasos.push(t);
    } else if (Math.sign(cambio) === sentido) {
      extremo = d;
    }
    pasos = pasos.filter((momento) => t - momento < 1);
    if (pasos.length >= PASOS) corriendo = true;

    pose = corriendo ? 'caminando' : 'dedos';
    return corriendo ? 'correr' : null;
  }

  return { leer, get pose() { return pose; } };
}