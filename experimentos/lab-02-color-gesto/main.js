// ============================================================================
// LAB 02 · CAMBIAR EL COLOR DE LOS LENTES CON LA CABEZA
//
// Parte del Lab 01 (face tracking). Lo nuevo:
//   1. Leer cuánto se inclina la cabeza hacia atrás  → gesto.js y sección 7
//   2. Cuatro combinaciones de color                 → sección 4d
//   3. Un segundo par que baja y encaja              → sección 4e
//
// Analogía con Blender: la cabeza es el padre; el par puesto es un hijo quieto
// y el par nuevo es otro hijo animado desde un offset hasta la misma posición.
// ============================================================================

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { crearDetectorCabeza, AJUSTES_GESTO } from './gesto.js?v=4';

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
// 3. LUCES + ENTORNO (lo que reflejan los metales)
// ---------------------------------------------------------------------------
// Los materiales del .glb (montura, luna, aro) son METÁLICOS: en glTF, si no
// se indica "metallic", vale 1. Un metal no tiene color propio: se ve por lo
// que REFLEJA. Sin nada alrededor, refleja negro (como un material metálico en
// Blender con el World en negro). En la fase 2, model-viewer ponía una luz de
// estudio (environment-image="neutral"); aquí hacemos lo mismo a mano.
//
// Hacemos un "domo de estudio" en código (no se descarga nada): una esfera
// vista desde dentro, clara arriba y gris abajo, como un HDRI de estudio
// neutro en el World de Blender. (Probamos RoomEnvironment, el estudio que
// trae Three.js, pero de frente la luna reflejaba sus paredes oscuras y se
// veía verde petróleo en vez de celeste.)
// PMREMGenerator convierte ese domo en un mapa de reflejos con versiones
// borrosas, para materiales más o menos rugosos.
const GRIS_DOMO = 0.55; // 0 = abajo negro (más contraste) · 1 = todo blanco (más plano)

// (v4) SOFTBOXES: el domo parejo dejaba los lentes "planos", sin brillos que
// marquen la forma. Pintamos zonas MÁS brillantes que el blanco (valores > 1,
// como un HDRI con luces reales) en tres lugares, igual que en un set de
// fotografía de producto:
//  - frente-arriba: la luz principal (key) → brillo largo en la luna
//  - techo: un panel cenital → brillo en el borde de arriba de la montura
//  - lado derecho: una franja (rim) → separa el perfil de la patilla
// Están en el mundo (no en la cabeza): al girar la cabeza, el brillo corre
// por la superficie, que es lo que hace que se lea como metal o vidrio real.
const SOFTBOX = { key: 1.8, techo: 1.5, rim: 1.2 };

function crearDomoEstudio() {
  const domo = new THREE.SphereGeometry(10, 64, 32); // más caras = bordes de softbox más limpios
  const pos = domo.attributes.position;
  const colores = [];
  for (let i = 0; i < pos.count; i++) {
    // Dirección del punto del domo (de -1 a 1 en cada eje). +Z = hacia la cámara.
    const x = pos.getX(i) / 10, y = pos.getY(i) / 10, z = pos.getZ(i) / 10;
    let v = GRIS_DOMO + (1 - GRIS_DOMO) * Math.max(0, y); // degradado base
    if (z > 0.75 && y > 0.0 && y < 0.4 && Math.abs(x) < 0.45) v += SOFTBOX.key;
    if (y > 0.85) v += SOFTBOX.techo;
    if (x > 0.8 && Math.abs(y) < 0.3) v += SOFTBOX.rim;
    colores.push(v, v, v);             // un color por vértice (como Vertex Paint)
  }
  domo.setAttribute('color', new THREE.Float32BufferAttribute(colores, 3));
  const estudio = new THREE.Scene();
  estudio.add(new THREE.Mesh(domo, new THREE.MeshBasicMaterial({
    side: THREE.BackSide,  // ver la esfera desde DENTRO (normales invertidas)
    vertexColors: true,
  })));
  return estudio;
}
const pmrem = new THREE.PMREMGenerator(renderer);
escena.environment = pmrem.fromScene(crearDomoEstudio(), 0.02).texture;
// Ojo: environment ilumina y da reflejos, pero NO se ve de fondo (el fondo
// sigue transparente porque no tocamos escena.background).

// (v4) SOMBRAS. El renderer necesita que se le active el "shadow map": una
// imagen que la luz "ve" para saber qué tapa a qué (como el Shadow de una
// lámpara Sun en Eevee). PCF + shadow.radius = bordes suaves.
//
// (v5) APAGADA por decisión de Carlos: la sombra cae sobre el elipsoide, que
// no tiene la forma de la cara (en los cachetes queda ~2 cm más hundido), así
// que aparecía corrida hacia abajo y despegada de los lentes. Bien hecha, la
// sombra debe caer sobre la malla real de la cara → se retoma en la fase 3
// (Lens Studio trae la malla de cara). Para volver a probarla: true.
// El volumen de la montura y la luna NO depende de esto: viene del sombreado
// de los materiales con el domo y los softboxes.
const SOMBRA_ACTIVA = false;
renderer.shadowMap.enabled = SOMBRA_ACTIVA;
renderer.shadowMap.type = THREE.PCFShadowMap;

// La luz que proyecta la sombra. La creamos en la sección 4, como HIJA de la
// cabeza: así la sombra cae siempre igual sobre la cara (arriba-adelante),
// como un aro de luz que viaja contigo, y su "cámara de sombra" encuadra
// siempre la cabeza.
let sol = null;

// ---------------------------------------------------------------------------
// 4. JERARQUÍA: cabeza (padre) → lentes (hijo)
// ---------------------------------------------------------------------------
// "cabeza" es un Group vacío, como un Empty de Blender. Cada fotograma le
// ponemos el transform que da MediaPipe. matrixAutoUpdate = false le dice a
// Three.js: "no calcules tú la matriz desde position/rotation; yo te la doy".
//
// (v2) Ahora SÍ dejamos que Three.js arme la matriz: en vez de pegar la de
// MediaPipe tal cual, la "suavizamos" (sección 7) y escribimos position,
// quaternion y scale, como keyframes que se acercan al objetivo.
const cabeza = new THREE.Group();
cabeza.visible = false; // oculta hasta que haya una cara
escena.add(cabeza);

// ---------------------------------------------------------------------------
// 4b. OCLUSOR: una cabeza invisible que tapa lo que queda detrás
// ---------------------------------------------------------------------------
// Problema: la cara del video es solo una imagen plana; Three.js no sabe que
// hay una cabeza ahí, así que dibuja las patillas "a través" de ella.
// Solución: un elipsoide (esfera estirada) del tamaño de una cabeza, hijo de
// `cabeza`, que NO pinta color (colorWrite: false) pero SÍ escribe profundidad.
// Resultado: es invisible, pero todo lo que quede detrás de él no se dibuja.
// Es el "Holdout" de Blender: un objeto que hace un hueco en el render.
//
// renderOrder = -1 → se dibuja ANTES que los lentes, para que su profundidad
// ya esté escrita cuando lleguen las patillas.
//
// Medidas en cm, en el espacio de la cara de MediaPipe (ojos en y≈2.7, z≈3.2;
// orejas en x≈±7.7). El frente del elipsoide queda en z≈3.5, detrás de la luna,
// para no comerse los lentes; los lados en x≈±7.3, por dentro de las patillas.
const OCLUSOR = { centro: [0, 2, -4.5], radios: [7.3, 11, 8] };

const oclusor = new THREE.Mesh(
  new THREE.SphereGeometry(1, 32, 16),            // esfera de radio 1 y 32x16 caras: barata
  new THREE.MeshBasicMaterial({ colorWrite: false }),
);
oclusor.position.fromArray(OCLUSOR.centro);
oclusor.scale.fromArray(OCLUSOR.radios);           // estirarla = escalar en X/Y/Z como en Blender
oclusor.renderOrder = -1;
cabeza.add(oclusor);

// ---------------------------------------------------------------------------
// 4c. SOMBRA DE LA MONTURA SOBRE LA CARA
// ---------------------------------------------------------------------------
// El oclusor es invisible, así que no puede "mostrar" una sombra. Usamos una
// copia apenas más grande (1 %) con ShadowMaterial: un material que es
// transparente EXCEPTO donde le cae sombra. Es el "Shadow Catcher" de Blender:
// un objeto invisible que solo muestra las sombras, para componer sobre video.
const SOMBRA = { opacidad: 0.3, tamanoMapa: 512 }; // 512 px: liviano para el celular

const atrapaSombra = new THREE.Mesh(
  oclusor.geometry,                                  // misma esfera (no duplica memoria)
  new THREE.ShadowMaterial({ opacity: SOMBRA.opacidad, depthWrite: false }),
);
atrapaSombra.position.copy(oclusor.position);
atrapaSombra.scale.copy(oclusor.scale).multiplyScalar(1.01); // 1 % afuera: evita parpadeo (z-fighting)
atrapaSombra.receiveShadow = true;
if (SOMBRA_ACTIVA) cabeza.add(atrapaSombra); // apagada: ni se agrega a la escena

// Luz direccional hija de la cabeza: arriba y un poco adelante de la frente.
sol = new THREE.DirectionalLight(0xffffff, 1.0);
sol.position.set(4, 14, 40); // casi de frente (~20° arriba): sombra pegada bajo la montura
sol.target.position.set(0, 2, 0);   // apunta al centro de la cara
cabeza.add(sol, sol.target);
sol.castShadow = SOMBRA_ACTIVA; // la luz sigue iluminando aunque no proyecte sombra
sol.shadow.mapSize.set(SOMBRA.tamanoMapa, SOMBRA.tamanoMapa);
// La "cámara de sombra" es ortográfica: un cubo alrededor de la cabeza (cm).
// Cuanto más chico, más definida la sombra con el mismo tamaño de mapa.
Object.assign(sol.shadow.camera, { left: -11, right: 11, top: 11, bottom: -11, near: 5, far: 70 });
sol.shadow.bias = -0.002;            // evita "acné" (rayitas de sombra sobre sí misma)
sol.shadow.radius = 4;               // suavidad del borde

// ---------------------------------------------------------------------------
// 4d. COLORES (tres fríos y un remate naranja)
// ---------------------------------------------------------------------------
// El .glb trae materiales con nombre: montura, aro (anillo de la cámara),
// vidrio y camara. Solo cambiamos el "Base Color" de los tres primeros; la
// rugosidad, el metal y la transparencia quedan como en Blender.
// El primero es el original del modelo.
// "etiqueta" = colores de la pestaña de la interfaz (propuesta C). Salen de la
// misma combinación, pero algo más oscuros o claros para que el texto se lea.
const COLORES = [
  { nombre: 'Grafito · Hielo',       montura: '#7A7D82', aro: '#9A9DA2', vidrio: '#9FD3E0',
    etiqueta: { fondo: '#4A4D52', letra: '#9FD3E0' } },
  { nombre: 'Blanco · Lila suave',   montura: '#E9EBF2', aro: '#C9CCD8', vidrio: '#B7A8E8',
    etiqueta: { fondo: '#FFFFFF', letra: '#6A52C4' } },
  { nombre: 'Azul noche · Turquesa', montura: '#26365F', aro: '#5C719F', vidrio: '#4DB6AC',
    etiqueta: { fondo: '#26365F', letra: '#5FD0C4' } },
  { nombre: 'Naranja · Azul',        montura: '#F07A2B', aro: '#F5A468', vidrio: '#2F66E0',
    etiqueta: { fondo: '#F07A2B', letra: '#0F1F4D' } },
];

function pintar(par, indice) {
  const color = COLORES[indice];
  for (const material of par.materiales) {
    if (color[material.name]) material.color.set(color[material.name]);
  }
}

// ---------------------------------------------------------------------------
// 4e. DOS PARES DE LENTES (el puesto y el que baja)
// ---------------------------------------------------------------------------
// clone() es como Alt+D en Blender: la MALLA se comparte (no gasta memoria
// extra), pero a cada par le damos sus propios MATERIALES para pintarlos aparte.
function crearPar(modeloBase, centroPuente) {
  const modelo = modeloBase.clone(true);
  const copias = new Map(); // un material copiado una sola vez por par
  modelo.traverse((o) => {
    if (!o.isMesh) return;
    if (!copias.has(o.material)) copias.set(o.material, o.material.clone());
    o.material = copias.get(o.material);
    o.castShadow = o.material.name !== 'vidrio';
  });
  modelo.position.sub(centroPuente); // el puente queda en (0,0,0), como Set Origin
  const grupo = new THREE.Group();
  grupo.add(modelo);
  cabeza.add(grupo);
  return { grupo, materiales: [...copias.values()] };
}

// La animación del cambio. "desde" es el offset inicial del par nuevo, en cm y
// en el espacio de la cabeza: arriba (y) y delante (z), un poco más grande.
const CAIDA = { duracion: 0.45, desdeY: 6, desdeZ: 4, desdeEscala: 1.12 };

let lentes = null;      // grupo del par puesto
let parPuesto = null;
let parNuevo = null;
let indiceColor = 0;
let avance = null;      // null = no hay cambio en curso; si no, va de 0 a 1

function cambiarColor() {
  if (!parPuesto || avance !== null) return;
  indiceColor = (indiceColor + 1) % COLORES.length;
  pintar(parNuevo, indiceColor);
  parNuevo.grupo.visible = true;
  avance = 0;
  alCambiarColor();
}

// Cambio DIRECTO, para el menú: se repinta el par puesto, sin caída.
function elegirColor(indice) {
  if (!parPuesto) return;
  // Si había una caída a medias, se cancela.
  avance = null;
  parNuevo.grupo.visible = false;
  parPuesto.grupo.visible = true;
  indiceColor = indice;
  pintar(parPuesto, indiceColor);
  alCambiarColor();
}

// Deja un par en la posición calibrada, más un offset (0 = encajado).
function colocar(grupo, extraY = 0, extraZ = 0, extraEscala = 1) {
  grupo.position.set(ANCLA.x, ANCLA.y + AJUSTE.y + extraY, ANCLA.z + AJUSTE.z + extraZ);
  grupo.rotation.x = THREE.MathUtils.degToRad(AJUSTE.inclinacion);
  grupo.scale.setScalar(AJUSTE.escala * extraEscala);
}

function animarLentes(delta) {
  if (!parPuesto) return;
  colocar(parPuesto.grupo);
  if (avance === null) return;

  avance = Math.min(1, avance + delta / CAIDA.duracion);
  // "resta" va de 1 a 0 frenando al final (un Ease Out del Graph Editor).
  const resta = Math.pow(1 - avance, 3);
  colocar(parNuevo.grupo,
    CAIDA.desdeY * resta,
    CAIDA.desdeZ * resta,
    1 + (CAIDA.desdeEscala - 1) * resta);

  // Casi encajado: se oculta el viejo para que no parpadeen uno dentro de otro.
  if (avance > 0.85) parPuesto.grupo.visible = false;

  if (avance === 1) {
    // El nuevo pasa a ser el puesto, y el viejo queda guardado para la próxima.
    [parPuesto, parNuevo] = [parNuevo, parPuesto];
    lentes = parPuesto.grupo;
    avance = null;
  }
}

new GLTFLoader().load(RUTA_LENTES, (gltf) => {
  const modelo = gltf.scene;

  // El .glb está en METROS (como Blender) y la cabeza en CENTÍMETROS.
  modelo.scale.setScalar(100);
  modelo.updateMatrixWorld(true);

  // Centro del "puente": el pivote que cae sobre el punto ANCLA.
  const puente = modelo.getObjectByName('puente') || modelo;
  const centroPuente = new THREE.Box3().setFromObject(puente).getCenter(new THREE.Vector3());

  parPuesto = crearPar(modelo, centroPuente);
  parNuevo = crearPar(modelo, centroPuente);
  parNuevo.grupo.visible = false;
  pintar(parPuesto, indiceColor);
  lentes = parPuesto.grupo;
  colocar(lentes);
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
// (v8) Si la cámara no abre, decimos qué hacer en palabras normales. El nombre
// técnico del error queda solo en la consola (F12).
const avisoError = document.getElementById('error');
const AVISOS_CAMARA = {
  NotAllowedError: 'Necesito tu cámara. Actívala en los permisos del navegador y reintenta.',
  NotFoundError: 'No encontré ninguna cámara en este equipo.',
};
const AVISO_GENERAL = 'No pude abrir la cámara. Cierra otras apps que la estén usando y reintenta.';

boton.addEventListener('click', async () => {
  boton.disabled = true;
  avisoError.hidden = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    video.srcObject = stream;
    await video.play();
    boton.remove();
    document.getElementById('portada').remove();
    aplicarModo(); // muestra el menú, el obturador y el mensaje
    ajustarTamano();
    loop();
  } catch (e) {
    boton.disabled = false;
    boton.textContent = 'Reintentar';
    hud.hidden = true; // la pista de "toca el botón" ya no aplica
    avisoError.textContent = AVISOS_CAMARA[e.name] || AVISO_GENERAL;
    avisoError.hidden = false;
    console.error(e);
  }
});

// ---------------------------------------------------------------------------
// 7. LOOP: detectar → copiar transform → dibujar
// ---------------------------------------------------------------------------
const reloj = new THREE.Clock();
let ultimoTiempoVideo = -1;

// SUAVIZADO. MediaPipe da una pose un poquito distinta en cada fotograma aunque
// no te muevas (ruido), y los lentes "tiemblan". En vez de saltar a la pose
// nueva, nos acercamos a ella una fracción en cada vuelta, como un keyframe con
// ease. Más SUAVIDAD = sigue más pegado pero tiembla más; menos = más suave
// pero con un poco de retraso al mover la cabeza rápido.
const SUAVIDAD = 45; // (v4) era 25: en Android los lentes quedaban atrás al mover rápido
// Objetos reutilizables (crearlos dentro del loop causa tirones: ver receta).
const matrizObjetivo = new THREE.Matrix4();
const posObjetivo = new THREE.Vector3();
const rotObjetivo = new THREE.Quaternion();
const escObjetivo = new THREE.Vector3();
let habiaCara = false;

// EL GESTO. La rotación de la cabeza dice hacia dónde apunta tu nariz: tomamos
// la flecha "adelante" de la cara (+Z) y la giramos igual que la cabeza. Cuánto
// sube esa flecha (su Y) es el ángulo que miras hacia arriba/atrás.
const detectorGesto = crearDetectorCabeza();
const adelante = new THREE.Vector3();
let angulo = 0;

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
      // decompose = separar el paquete en Location, Rotation y Scale.
      matrizObjetivo.fromArray(matrices[0].data);
      matrizObjetivo.decompose(posObjetivo, rotObjetivo, escObjetivo);
      adelante.set(0, 0, 1).applyQuaternion(rotObjetivo);
      angulo = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(adelante.y, -1, 1)));
      if (!habiaCara) {
        // La cara recién aparece: saltamos directo (si no, los lentes
        // "volarían" desde donde se quedaron la última vez).
        cabeza.position.copy(posObjetivo);
        cabeza.quaternion.copy(rotObjetivo);
        cabeza.scale.copy(escObjetivo);
      }
      habiaCara = true;
      cabeza.visible = true;
    } else {
      habiaCara = false;
      cabeza.visible = false; // sin cara → escondemos los lentes
      detectorGesto.reiniciar();
    }
  }

  // Acercarse al objetivo. k depende de delta: así suaviza igual a 25 o a 60 fps.
  // lerp = mezclar posiciones; slerp = mezclar rotaciones (como interpolar
  // keyframes de rotación en Blender, sin que el giro dé vueltas raras).
  if (habiaCara) {
    const k = 1 - Math.exp(-SUAVIDAD * delta);
    cabeza.position.lerp(posObjetivo, k);
    cabeza.quaternion.slerp(rotObjetivo, k);
    cabeza.scale.lerp(escObjetivo, k);
  }

  // (v8) Cuánto llevamos sin ver una cara. Si vuelve, el contador va a cero.
  tiempoSinCara = habiaCara ? 0 : tiempoSinCara + delta;
  actualizarMensaje();

  // ¿Se cumplió el gesto en esta vuelta? → empieza la bajada del par nuevo.
  // El detector avisa cuando ya fuiste atrás Y volviste: ahí cae el par nuevo,
  // justo cuando estás mirando la pantalla.
  if (habiaCara && detectorGesto.actualizar(angulo, delta)) cambiarColor();

  // Calibración + animación (offsets LOCALES respecto a la cabeza).
  animarLentes(delta);

  renderer.render(escena, camara);

  // El recuadro se refresca 8 veces por segundo para seguir el medidor.
  if (Math.floor(t * 8) !== loop.ultimo) {
    loop.ultimo = Math.floor(t * 8);
    const gesto = detectorGesto.estado(angulo);
    hud.textContent =
      `${(1 / Math.max(delta, 1e-4)).toFixed(0)} fps · ` +
      (cabeza.visible ? 'cara detectada' : 'buscando cara…') + '\n' +
      `atrás ${habiaCara ? gesto.relativo.toFixed(0) : '–'}° de ${AJUSTES_GESTO.umbral}° · ` +
      (gesto.calibrando ? 'midiendo tu posición…' : gesto.armado ? 'listo' : 'vuelve al frente') + '\n' +
      `color ${indiceColor + 1}/${COLORES.length}: ${COLORES[indiceColor].nombre}\n` +
      `Y ${AJUSTE.y.toFixed(1)} · Z ${AJUSTE.z.toFixed(1)} cm · incl ${AJUSTE.inclinacion}° · escala ${AJUSTE.escala.toFixed(2)}\n` +
      '↑↓ altura · Q/E adelante/atrás · R/F inclinar · +/− escala\n' +
      'ESPACIO cambiar color · T/G subir/bajar el ángulo del gesto';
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
    case 'o': case 'O': mostrarOclusor(); break; // ver el oclusor para revisarlo
    case ' ': e.preventDefault(); cambiarColor(); break; // probar sin hacer el gesto
    case 't': case 'T': AJUSTES_GESTO.umbral += 1; break;
    case 'g': case 'G': AJUSTES_GESTO.umbral = Math.max(AJUSTES_GESTO.rearme + 2, AJUSTES_GESTO.umbral - 1); break;
    default: return;
  }
  AJUSTE.y = +AJUSTE.y.toFixed(1); AJUSTE.z = +AJUSTE.z.toFixed(1); // evitar 0.30000004
  loop.ultimo = -1; // refrescar el HUD ya
});

// Tecla O: mostrar el oclusor como malla de alambre (wireframe) para ver si
// tapa lo que debe. Otra vez O: vuelve a ser invisible.
function mostrarOclusor() {
  const m = oclusor.material;
  m.colorWrite = !m.colorWrite;
  m.wireframe = m.colorWrite;
  m.color.set(0xff3366);
}

// ---------------------------------------------------------------------------
// 10. MENÚ DE COLORES, MENSAJE Y MODOS DE PANTALLA
// ---------------------------------------------------------------------------
// El menú son botones HTML encima del video (otra capa del compositor). Se
// crean a partir de COLORES: si agregas un color, aparece su círculo solo.
const obturador = document.getElementById('obturador');
const destello = document.getElementById('destello');
const menu = document.getElementById('menu');
const mensaje = document.getElementById('mensaje');

const circulos = COLORES.map((color, indice) => {
  const circulo = document.createElement('button');
  circulo.setAttribute('aria-label', color.nombre);
  circulo.style.background = color.vidrio;      // centro = luna
  circulo.style.borderColor = color.montura;    // aro = montura
  circulo.addEventListener('click', () => elegirColor(indice));
  menu.appendChild(circulo);
  return circulo;
});

let yaCambio = false; // el mensaje se muestra hasta tu primer cambio

function marcarCirculo() {
  circulos.forEach((c, i) => c.classList.toggle('activo', i === indiceColor));
  const { nombre, etiqueta } = COLORES[indiceColor];
  document.getElementById('nombre-color').textContent = nombre;
  const pestana = document.getElementById('etiqueta');
  pestana.textContent = nombre;
  pestana.style.setProperty('--fondo', etiqueta.fondo);
  pestana.style.setProperty('--letra', etiqueta.letra);
}
marcarCirculo();

// Lo llaman el gesto y el menú.
function alCambiarColor() {
  yaCambio = true;
  actualizarMensaje();
  marcarCirculo();
}

// (v8) Un toque suelto ya no hace nada. Dos modos:
//   normal → menú de colores + obturador (lo que ve cualquier persona)
//   limpio → no se ve nada (para grabar la pantalla). Se entra y se sale
//            MANTENIENDO PRESIONADO 1 segundo fuera de los botones.
// Los datos de calibración (para nosotros) solo salen si la dirección termina
// en ?debug
const DEPURAR = new URLSearchParams(location.search).has('debug');
const PRESION = { ms: 1000, margen: 12 }; // margen: píxeles que puede temblar el dedo
let limpio = false;
let presion = null; // presión en curso: { reloj, x, y }

// Qué dice el mensaje en cada momento (null = no mostrar nada).
const PISTA_GESTO = mensaje.textContent;
const PISTA_CARA = 'Pon tu cara frente a la cámara';
const ESPERA_SIN_CARA = 0.6; // segundos: que un fotograma perdido no lo haga parpadear
let tiempoSinCara = 0;       // segundos seguidos sin ver una cara (lo cuenta el loop)

// (v9) PROPUESTA C, solo con ?diseno=c. Los colores y el botón de foto se MUDAN
// dentro de la ficha (como reemparentar en Blender: el objeto es el mismo y
// conserva su función; solo cambia de padre).
const DISENO_C = new URLSearchParams(location.search).get('diseno') === 'c';
const ficha = document.getElementById('ficha');
const ajustes = document.getElementById('ajustes');
const botonesAjuste = [...ajustes.querySelectorAll('button')];

// Cambia la forma de la ficha: completa · compacta · flotante
function elegirFicha(tipo) {
  // "vidrio" es la compacta (mismas piezas) con fondo transparente.
  document.body.classList.toggle('compacta', tipo === 'compacta' || tipo === 'vidrio');
  document.body.classList.toggle('vidrio', tipo === 'vidrio');
  document.body.classList.toggle('flotante', tipo === 'flotante');
  botonesAjuste.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ficha === tipo)));
  medirFicha();
}

// La cámara ocupa lo que la ficha deja libre (en flotante, todo).
function medirFicha() {
  const encima = document.body.matches('.flotante, .vidrio'); // la ficha va sobre la cámara
  document.body.style.setProperty('--alto-ficha', (encima ? 0 : ficha.offsetHeight) + 'px');
}

if (DISENO_C) {
  document.body.classList.add('c');
  hud.hidden = true; // la portada ya explica qué hacer; sobra la pista de la esquina
  ficha.insertBefore(menu, ficha.querySelector('.pista'));
  ficha.insertBefore(obturador, ficha.querySelector('.pista'));
  botonesAjuste.forEach((b) => b.addEventListener('click', () => elegirFicha(b.dataset.ficha)));
  // Si cambia el tamaño de la ficha o de la cámara, se recalcula solo.
  new ResizeObserver(medirFicha).observe(ficha);
  new ResizeObserver(ajustarTamano).observe(contenedor);
  elegirFicha('vidrio'); // la elegida por Carlos (2026-12-14)
}

function actualizarMensaje() {
  let texto = null;
  if (!limpio) {
    if (tiempoSinCara > ESPERA_SIN_CARA) texto = PISTA_CARA;
    else if (!yaCambio && !DISENO_C) texto = PISTA_GESTO; // en C la pista va en la ficha
  }
  mensaje.hidden = texto === null;
  // Solo escribimos si cambió (así el lector de pantalla no lo repite).
  if (texto !== null && mensaje.textContent !== texto) mensaje.textContent = texto;
}

function aplicarModo() {
  hud.hidden = limpio || !DEPURAR;
  menu.hidden = limpio;
  obturador.hidden = limpio;
  ficha.hidden = !DISENO_C || limpio;
  ajustes.hidden = !DISENO_C || limpio;
  if (DISENO_C) medirFicha();
  actualizarMensaje();
}

function soltar() {
  if (presion) clearTimeout(presion.reloj);
  presion = null;
}

window.addEventListener('pointerdown', (e) => {
  soltar();
  if (boton.isConnected) return;                 // la cámara aún no arranca
  if (e.target.closest('button, #menu, #ficha')) return; // los botones tienen su propia función
  presion = {
    x: e.clientX,
    y: e.clientY,
    reloj: setTimeout(() => { limpio = !limpio; presion = null; aplicarModo(); }, PRESION.ms),
  };
});
// Si el dedo se levanta antes de tiempo o se arrastra, se cancela.
window.addEventListener('pointerup', soltar);
window.addEventListener('pointercancel', soltar);
window.addEventListener('pointermove', (e) => {
  if (presion && Math.hypot(e.clientX - presion.x, e.clientY - presion.y) > PRESION.margen) soltar();
});
window.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------------------------------------------------------------------------
// 11. FOTO: juntar las dos capas en una sola imagen
// ---------------------------------------------------------------------------
// En pantalla, video y lentes son dos capas separadas (como en un compositor).
// Para la foto hay que "aplanarlas": dibujar el video y encima el canvas 3D en
// un canvas 2D nuevo, igual que hacer un Merge/Flatten de capas.
obturador.addEventListener('click', tomarFoto);

function tomarFoto() {
  // El canvas de WebGL se borra apenas se muestra en pantalla, así que lo
  // volvemos a dibujar AHORA y lo copiamos en el mismo instante.
  renderer.render(escena, camara);
  const lienzo3D = renderer.domElement;
  const W = lienzo3D.width, H = lienzo3D.height; // píxeles reales (con pixelRatio)

  const foto = document.createElement('canvas');
  foto.width = W; foto.height = H;
  const ctx = foto.getContext('2d');

  // Espejo, igual que en pantalla: invertimos el eje X de todo el lienzo.
  ctx.translate(W, 0);
  ctx.scale(-1, 1);

  // El video se recorta como "object-fit: cover": escalar hasta cubrir y centrar.
  const escala = Math.max(W / video.videoWidth, H / video.videoHeight);
  const vw = video.videoWidth * escala, vh = video.videoHeight * escala;
  ctx.drawImage(video, (W - vw) / 2, (H - vh) / 2, vw, vh); // capa de abajo: cámara
  ctx.drawImage(lienzo3D, 0, 0, W, H);                       // capa de arriba: lentes

  // Destello: feedback de que se disparó.
  destello.style.transition = 'none'; destello.style.opacity = '0.8';
  requestAnimationFrame(() => { destello.style.transition = ''; destello.style.opacity = '0'; });

  // Convertir a archivo JPG (calidad 0.92). Lo hacemos sin esperas (sin await)
  // para que el iPhone siga considerando que viene del toque del usuario:
  // Safari solo abre el menú de compartir si es respuesta directa a un toque.
  const datos = foto.toDataURL('image/jpeg', 0.92);
  const bytes = Uint8Array.from(atob(datos.split(',')[1]), (c) => c.charCodeAt(0));
  const nombre = `lab02-lentes-${Date.now()}.jpg`;
  const archivo = new File([bytes], nombre, { type: 'image/jpeg' });

  // iPhone: menú de compartir → "Guardar imagen" la manda a Fotos.
  // Android y laptop: se descarga (en Android queda en Descargas / Galería).
  const esIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
  if (esIOS && navigator.canShare && navigator.canShare({ files: [archivo] })) {
    navigator.share({ files: [archivo] }).catch(() => {}); // cancelar no es error
  } else {
    const enlace = document.createElement('a');
    enlace.href = datos;
    enlace.download = nombre;
    enlace.click();
  }
}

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
window.lab = { escena, camara, cabeza, oclusor, renderer, cambiarColor, elegirColor, animarLentes, get lentes() { return lentes; } };
