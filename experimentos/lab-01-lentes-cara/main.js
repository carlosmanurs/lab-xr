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

  // (v4) Qué piezas proyectan sombra: todas menos la luna. La luna es vidrio
  // teñido; con sombra "llena" oscurecería los ojos como si fuera opaca.
  modelo.traverse((o) => {
    if (o.isMesh) o.castShadow = o.material.name !== 'vidrio';
  });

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
    case 'o': case 'O': mostrarOclusor(); break; // ver el oclusor para revisarlo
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
// 10. TOQUE EN LA PANTALLA: cambiar de "modo" (para grabar y sacar fotos)
// ---------------------------------------------------------------------------
// (v6) Cada toque pasa al siguiente modo, en ciclo:
//   1. recuadro  → se ve el texto con fps y calibración
//   2. foto      → se ve solo el obturador
//   3. limpio    → no se ve nada (para grabar la pantalla del celular)
const obturador = document.getElementById('obturador');
const destello = document.getElementById('destello');
let modo = 0; // 0 recuadro · 1 foto · 2 limpio

window.addEventListener('pointerup', (e) => {
  if (boton.isConnected) return;       // la cámara aún no arranca: el texto de ayuda se queda
  if (e.target === obturador) return;  // tocar el obturador saca foto, no cambia de modo
  modo = (modo + 1) % 3;
  hud.hidden = modo !== 0;
  obturador.hidden = modo !== 1;
});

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
  const nombre = `lab01-lentes-${Date.now()}.jpg`;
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
window.lab = { escena, camara, cabeza, oclusor, renderer, get lentes() { return lentes; } };
