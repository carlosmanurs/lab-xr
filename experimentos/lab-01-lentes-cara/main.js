// ============================================================================
// LAB 01 · LENTES PEGADOS A LA CARA (face tracking en web)
//
// Idea en una línea: la cámara ve tu cara → MediaPipe calcula dónde está tu
// cabeza y cómo está girada → los lentes copian ese transform cada fotograma.
//
// Analogía con Blender: es un constraint "Child Of". La cabeza es el padre
// (se mueve sola, la mueve MediaPipe) y los lentes son el hijo: heredan su
// posición y rotación, más un pequeño offset para quedar sobre la nariz.
// ============================================================================

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';

// ---------------------------------------------------------------------------
// 0. CONFIGURACIÓN
// ---------------------------------------------------------------------------
const RUTA_LENTES = '../../assets/lentes/lentes.glb?v=1'; // subir ?v= si cambia el .glb

// MediaPipe necesita dos cosas que baja de internet la primera vez:
//  - el "motor" (WASM ≈ 14 MB): código compilado que corre rápido en el navegador
//  - el "modelo" (.task ≈ 3.7 MB): la red neuronal ya entrenada que reconoce caras
// El navegador los guarda en caché; la segunda vez carga mucho más rápido.
const URL_WASM   = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm';
const URL_MODELO = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

// Dónde van los lentes dentro del "espacio de la cara" de MediaPipe.
// MediaPipe trabaja con una cara promedio en CENTÍMETROS. El punto 168 de esa
// cara (entre los ojos, sobre el puente de la nariz) está en (0, 3.27, 5.24).
// Ahí colocamos el puente de los lentes, un poco adelante (+Z) para que no se
// hundan en la piel. Estos números se afinan el viernes.
const ANCLA = new THREE.Vector3(0, 3.27, 5.24 + 0.6);

// AJUSTE fino sobre el ANCLA (se calibra en vivo con el teclado, ver sección 9).
// Calibrado por Carlos en su cara (2026-12-03): el puente en el punto 168
// dejaba la luna ~1.1 cm sobre los ojos → 1.5 cm abajo y 0.7 cm atrás.
// Escala 1.05 (≈15.2 cm de ancho en vez de 14.5): a 1.00 se veía pegado al
// cachete y las patillas quedaban cortas antes de la oreja.
//  - y: subir/bajar (cm) · z: adelante/atrás (cm)
//  - inclinacion: grados, gira sobre el puente (como la "Rotation X" de Blender)
//  - escala: 1 = tamaño real del .glb
const AJUSTE = { y: -1.5, z: -0.7, inclinacion: 0, escala: 1.05 };

// FOV vertical que MediaPipe asume para su cámara virtual (63°). Si nuestra
// cámara de Three.js usa el mismo, lo que MediaPipe calcula calza con el video.
const FOV_MEDIAPIPE = 63;

const hud = document.getElementById('hud');
const boton = document.getElementById('iniciar');
const video = document.getElementById('video');
const contenedor = document.getElementById('escena');

// ---------------------------------------------------------------------------
// 1. RENDERER con fondo TRANSPARENTE
// ---------------------------------------------------------------------------
// alpha: true = el canvas no pinta fondo, así se ve el video debajo.
// Es como renderizar en Blender con "Film → Transparent" y componer encima.
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
contenedor.appendChild(renderer.domElement);

const escena = new THREE.Scene(); // sin background: transparente

// ---------------------------------------------------------------------------
// 2. CÁMARA quieta en el origen
// ---------------------------------------------------------------------------
// En este experimento la cámara NO se mueve: está en (0,0,0) mirando hacia -Z,
// igual que la cámara virtual de MediaPipe. Lo que se mueve es la cabeza.
// Unidades: centímetros (las de MediaPipe), por eso near=1 cm y far=10 m.
const camara = new THREE.PerspectiveCamera(FOV_MEDIAPIPE, 1, 1, 1000);

// ---------------------------------------------------------------------------
// 3. LUCES (suaves, de frente, para que la montura no se vea negra)
// ---------------------------------------------------------------------------
escena.add(new THREE.HemisphereLight(0xffffff, 0x445566, 2.0));
const sol = new THREE.DirectionalLight(0xffffff, 1.5);
sol.position.set(20, 40, 60); // arriba y adelante de la cara (en cm)
escena.add(sol);

// ---------------------------------------------------------------------------
// 4. JERARQUÍA: cabeza (padre) → lentes (hijo)
// ---------------------------------------------------------------------------
// "cabeza" es un Group vacío, como un Empty de Blender. Cada fotograma le
// ponemos el transform que da MediaPipe. matrixAutoUpdate = false le dice a
// Three.js: "no calcules tú la matriz desde position/rotation; yo te la doy".
const cabeza = new THREE.Group();
cabeza.matrixAutoUpdate = false;
cabeza.visible = false; // oculta hasta que haya una cara
escena.add(cabeza);

let lentes = null;
new GLTFLoader().load(RUTA_LENTES, (gltf) => {
  const modelo = gltf.scene;

  // El .glb está en METROS (como Blender) y la cabeza en CENTÍMETROS:
  // escala 100 para que mida lo mismo en el mundo de MediaPipe.
  modelo.scale.setScalar(100);
  modelo.updateMatrixWorld(true);

  // Buscamos el centro del "puente" de los lentes para usarlo como pivote,
  // igual que poner el origen de un objeto en Blender (Set Origin) donde
  // quieres que gire. Así el puente cae justo sobre el punto ANCLA.
  const puente = modelo.getObjectByName('puente') || modelo;
  const centroPuente = new THREE.Box3().setFromObject(puente).getCenter(new THREE.Vector3());

  // Un Group intermedio: lentes = "envoltorio" con el pivote en el puente.
  lentes = new THREE.Group();
  modelo.position.sub(centroPuente); // corre el modelo para que el puente quede en (0,0,0)
  lentes.add(modelo);
  lentes.position.copy(ANCLA);       // y pone ese puente sobre el punto entre los ojos
  cabeza.add(lentes);

  console.log('Lentes cargados. Centro del puente (cm):', centroPuente);
}, undefined, (e) => { hud.textContent = 'No cargó lentes.glb (ver consola)'; console.error(e); });

// ---------------------------------------------------------------------------
// 5. MEDIAPIPE: preparar el detector de caras
// ---------------------------------------------------------------------------
let detector = null;

async function prepararDetector() {
  const archivos = await FilesetResolver.forVisionTasks(URL_WASM);
  detector = await FaceLandmarker.createFromOptions(archivos, {
    baseOptions: { modelAssetPath: URL_MODELO, delegate: 'GPU' }, // GPU: usa la gráfica si puede
    runningMode: 'VIDEO',                     // vamos a pasarle fotogramas de video seguidos
    numFaces: 1,                              // una sola cara (más barato)
    outputFacialTransformationMatrixes: true, // ← lo importante: la matriz de la cabeza
  });
}

prepararDetector()
  .then(() => { boton.disabled = false; boton.textContent = 'Encender cámara'; })
  .catch((e) => { boton.textContent = 'Error al cargar MediaPipe'; console.error(e); });

// ---------------------------------------------------------------------------
// 6. CÁMARA DEL CELULAR / WEBCAM
// ---------------------------------------------------------------------------
// getUserMedia pide permiso para usar la cámara. El navegador SOLO lo permite
// en HTTPS (o en localhost): por eso para el celular hay que publicar.
// facingMode 'user' = cámara frontal (la de las selfies).
boton.addEventListener('click', async () => {
  boton.disabled = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    video.srcObject = stream;
    await video.play();
    boton.remove();
    ajustarTamano();
    loop();
  } catch (e) {
    boton.disabled = false;
    boton.textContent = 'Reintentar';
    hud.textContent = 'Sin cámara: ' + e.name + '\n(¿diste permiso? ¿es https?)';
    console.error(e);
  }
});

// ---------------------------------------------------------------------------
// 7. LOOP: detectar → copiar transform → dibujar
// ---------------------------------------------------------------------------
const reloj = new THREE.Clock();
let ultimoTiempoVideo = -1;

function loop() {
  requestAnimationFrame(loop);
  const delta = reloj.getDelta();
  const t = reloj.elapsedTime;

  // Solo analizamos cuando el video tiene un fotograma NUEVO (la cámara suele
  // ir a 30 fps y la pantalla a 60: no tiene sentido analizar dos veces el mismo).
  if (detector && video.currentTime !== ultimoTiempoVideo) {
    ultimoTiempoVideo = video.currentTime;
    const resultado = detector.detectForVideo(video, performance.now());

    const matrices = resultado.facialTransformationMatrixes;
    if (matrices && matrices.length > 0) {
      // La matriz 4x4 trae posición + rotación (+ escala) de la cabeza en un
      // solo paquete: son los 16 números que Blender te muestra en el panel N
      // como Location/Rotation/Scale, pero empaquetados. fromArray los copia.
      cabeza.matrix.fromArray(matrices[0].data);
      cabeza.visible = true;
    } else {
      cabeza.visible = false; // sin cara → escondemos los lentes
    }
  }

  // Aplicar la calibración a los lentes (hijos de la cabeza): offset LOCAL,
  // o sea "1 cm abajo de la cara", no "1 cm abajo de la pantalla".
  if (lentes) {
    lentes.position.set(ANCLA.x, ANCLA.y + AJUSTE.y, ANCLA.z + AJUSTE.z);
    lentes.rotation.x = THREE.MathUtils.degToRad(AJUSTE.inclinacion);
    lentes.scale.setScalar(AJUSTE.escala);
  }

  renderer.render(escena, camara);

  if (Math.floor(t * 2) !== loop.ultimo) {
    loop.ultimo = Math.floor(t * 2);
    hud.textContent =
      `${(1 / Math.max(delta, 1e-4)).toFixed(0)} fps · ` +
      (cabeza.visible ? 'cara detectada' : 'buscando cara…') + '\n' +
      `Y ${AJUSTE.y.toFixed(1)} · Z ${AJUSTE.z.toFixed(1)} cm · incl ${AJUSTE.inclinacion}° · escala ${AJUSTE.escala.toFixed(2)}\n` +
      '↑↓ altura · Q/E adelante/atrás · R/F inclinar · +/− escala';
  }
}

// ---------------------------------------------------------------------------
// 9. CALIBRACIÓN CON TECLADO (solo para afinar en la laptop)
// ---------------------------------------------------------------------------
// Cada tecla mueve un poquito el AJUSTE y el HUD muestra los valores. Cuando
// calcen bien, esos números se copian arriba, en `const AJUSTE`, y quedan fijos.
window.addEventListener('keydown', (e) => {
  const paso = e.shiftKey ? 1 : 0.2; // con Shift, pasos más grandes
  switch (e.key) {
    case 'ArrowUp':   AJUSTE.y += paso; break;
    case 'ArrowDown': AJUSTE.y -= paso; break;
    case 'q': case 'Q': AJUSTE.z += paso; break;           // hacia adelante (fuera de la cara)
    case 'e': case 'E': AJUSTE.z -= paso; break;           // hacia atrás (hacia las orejas)
    case 'r': case 'R': AJUSTE.inclinacion += 1; break;
    case 'f': case 'F': AJUSTE.inclinacion -= 1; break;
    case '+': AJUSTE.escala += 0.01; break;
    case '-': AJUSTE.escala -= 0.01; break;
    default: return;
  }
  AJUSTE.y = +AJUSTE.y.toFixed(1); AJUSTE.z = +AJUSTE.z.toFixed(1); // evitar 0.30000004
  loop.ultimo = -1; // refrescar el HUD ya
});

// ---------------------------------------------------------------------------
// 8. TAMAÑO: que lo 3D se recorte igual que el video
// ---------------------------------------------------------------------------
// El video se muestra con "object-fit: cover": llena la pantalla y recorta lo
// que sobra. Si la pantalla es más ANCHA que el video, se recorta arriba y
// abajo, y el campo de visión vertical que vemos se achica. Hay que achicar el
// FOV de la cámara de Three.js en la misma proporción, o los lentes quedarían
// más arriba/abajo que la cara. (Si la pantalla es más angosta, como un
// celular vertical, se recorta a los lados y el FOV vertical no cambia.)
function ajustarTamano() {
  const w = contenedor.clientWidth, h = contenedor.clientHeight;
  renderer.setSize(w, h);
  camara.aspect = w / h;

  const aspectoVideo = (video.videoWidth / video.videoHeight) || camara.aspect;
  if (camara.aspect > aspectoVideo) {
    const mitad = THREE.MathUtils.degToRad(FOV_MEDIAPIPE / 2);
    const fraccionVisible = aspectoVideo / camara.aspect;
    camara.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(mitad) * fraccionVisible));
  } else {
    camara.fov = FOV_MEDIAPIPE;
  }
  camara.updateProjectionMatrix();
}
window.addEventListener('resize', ajustarTamano);
ajustarTamano();

// Para depurar desde la consola (F12): lab.lentes.position.z += 0.5, etc.
window.lab = { escena, camara, cabeza, get lentes() { return lentes; } };
