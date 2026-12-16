// main.js · Lab 3A: un muñeco que se controla con gestos
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { crearPersonaje } from './personaje.js?v=3';
import { crearDetector, leerMano, leerMano3D } from './mano.js?v=1';
import { crearGestos } from './gestos.js?v=3';
import { dibujarHilos } from './hilos.js?v=3';
import { moverBrazo } from './menique.js?v=3';

const MIRADA = 0.5; // 0 = de frente · positivo = gira hacia la derecha · negativo = izquierda
const hud = document.getElementById('hud');
const contenedor = document.getElementById('escena');
const video = document.getElementById('video');

// ---- Escena 3D transparente, encima del video ----
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
contenedor.appendChild(renderer.domElement);

const escena = new THREE.Scene();
const camara = new THREE.PerspectiveCamera(45, 1, 0.1, 50);
escena.add(new THREE.HemisphereLight(0xffffff, 0x444455, 1.1));
const sol = new THREE.DirectionalLight(0xffffff, 2.0);
sol.position.set(3, 5, 4);
escena.add(sol);

// ---- Sombra de contacto: un degradado redondo bajo los pies (casi gratis) ----
function crearSombra() {
  const lienzo = document.createElement('canvas');
  lienzo.width = lienzo.height = 64;
  const g = lienzo.getContext('2d');
  const degradado = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  degradado.addColorStop(0, 'rgba(0,0,0,0.5)');
  degradado.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = degradado;
  g.fillRect(0, 0, 64, 64);
  const sombra = new THREE.Mesh(
    new THREE.PlaneGeometry(0.6, 0.3),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(lienzo), transparent: true, depthWrite: false }),
  );
  sombra.rotation.x = -Math.PI / 2; // acostada en el piso
  escena.add(sombra);
  return sombra;
}
const sombra = crearSombra();

// ---- El personaje ----
let personaje = null;
async function cargar() {
  const gltf = await new GLTFLoader().loadAsync('../../assets/marioneta/marioneta.glb?v=2');
  personaje = await crearPersonaje(escena, gltf.scene);
  personaje.grupo.position.y = -0.05;
  personaje.grupo.rotation.y = MIRADA;
  sombra.position.y = -0.06;
}
cargar().catch((e) => { console.error(e); alert('No cargó el personaje: ' + e.message); });

// Por ahora, teclas para probar las animaciones. En el paso 3 lo harán los gestos
const TECLAS = { Digit1: 'quieto', Digit2: 'correr', Digit3: 'saltar' };
window.addEventListener('keydown', (e) => { if (TECLAS[e.code]) personaje?.reproducir(TECLAS[e.code]); });
const gestos = crearGestos();
crearDetector().catch((e) => alert('No cargó el detector: ' + e.message));

// ---- Cámara del dispositivo ----
navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false })
  .then((flujo) => { video.srcObject = flujo; return video.play(); })
  .catch((e) => alert('No se pudo abrir la cámara: ' + e.message));

// ---- Tamaño de pantalla ----
function ajustarTamano() {
  const w = contenedor.clientWidth, h = contenedor.clientHeight;
  renderer.setSize(w, h);
  camara.aspect = w / h;
  camara.updateProjectionMatrix();
  const bajar = camara.aspect < 1 ? 0.6 : 0; // en vertical, el muñeco baja para no tapar la cara
  camara.position.set(0, 0.9 + bajar, Math.max(2.4, 1.6 / camara.aspect));
  camara.lookAt(0, 0.5 + bajar, 0);
}
window.addEventListener('resize', ajustarTamano);
ajustarTamano();

// ---- Loop ----
const reloj = new THREE.Clock();
let ultimoAviso = -1;
function loop() {
  requestAnimationFrame(loop);
  const delta = Math.min(reloj.getDelta(), 0.1);
  if (personaje) {
    leerMano(video); // analiza el fotograma nuevo
    const accion = gestos.leer(leerMano3D(), performance.now() / 1000);
    if (accion === 'saltar') personaje.reproducir('saltar');
    else if (accion && personaje.actual !== 'saltar') personaje.reproducir(accion); // no cortar el salto
    personaje.actualizar(delta);
  }
  renderer.render(escena, camara);
  dibujarHilos(leerMano(video), personaje, camara, video, delta);
  moverBrazo(personaje, gestos, video, delta);
  const medio = Math.floor(reloj.elapsedTime * 2);
  if (medio !== ultimoAviso && personaje) {
    ultimoAviso = medio;
    hud.textContent = `${(1 / Math.max(delta, 1e-4)).toFixed(0)} fps · ${personaje.actual}\nveo: ${gestos.pose}`;
  }
}
loop();