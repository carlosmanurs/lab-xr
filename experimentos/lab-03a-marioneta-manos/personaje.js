// personaje.js · tu muñeco copia los movimientos de un esqueleto invisible de Mixamo
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Un solo .glb con el esqueleto y sus tres animaciones
const ANIMACIONES = '../../assets/marioneta/animaciones.glb?v=1';

// Medidas de tu muñeco (las de Blender). Del esqueleto solo tomamos las DIRECCIONES,
// así las proporciones siguen siendo las tuyas (cabeza grande, brazos cortos).
const TORSO = 0.335, CABEZA = 0.335, BRAZO = 0.15, PIERNA = 0.17;
const GROSOR = 0.017;

const Y = new THREE.Vector3(0, 1, 0);
const ABAJO = new THREE.Vector3(0, -1, 0);

export async function crearPersonaje(escena, modelo) {
  const gltf = await new GLTFLoader().loadAsync(ANIMACIONES);
  const esqueleto = gltf.scene;
  const mixer = new THREE.AnimationMixer(esqueleto);
  const acciones = {};
  for (const nombre of ['quieto', 'correr', 'saltar']) {
    acciones[nombre] = mixer.clipAction(THREE.AnimationClip.findByName(gltf.animations, nombre));
  }
  acciones.saltar.setLoop(THREE.LoopOnce);
  acciones.saltar.clampWhenFinished = true;

  // Huesos por nombre, sin el prefijo "mixamorig"
  const huesos = {};
  esqueleto.traverse((o) => { huesos[o.name.replace(/^mixamorig\d*:?/, '')] ??= o; });
    let rumbo = 0;
  const posMundo = (n) => huesos[n].getWorldPosition(new THREE.Vector3());
  const pos = (n) => posMundo(n).applyAxisAngle(Y, -rumbo); // siempre mirando al frente
  const direccion = (a, b) => pos(b).sub(pos(a)).normalize();

  let actual = 'quieto';
  acciones.quieto.play();
  mixer.addEventListener('finished', () => reproducir('quieto'));

  function reproducir(nombre) {
    if (nombre === actual) return;
    acciones[nombre].reset().fadeIn(0.25).play();   // mezcla, como en el NLA
    acciones[actual].fadeOut(0.25);
    actual = nombre;
  }

  // Cuánto hay que achicar el esqueleto para que sus piernas midan como las tuyas
  mixer.update(0);
  esqueleto.updateMatrixWorld(true);
  const piernaHueso = pos('LeftUpLeg').distanceTo(pos('LeftLeg')) + pos('LeftLeg').distanceTo(pos('LeftFoot'));
  const escala = (PIERNA * 2) / piernaHueso;

  // ---- Las piezas de tu modelo + las líneas, todo dentro de un grupo ----
  const grupo = new THREE.Group();
  escena.add(grupo);
  const pieza = (n) => { const o = modelo.getObjectByName(n); grupo.add(o); return o; };
  const cabeza = pieza('cabeza'), torso = pieza('torso');

  const material = new THREE.MeshStandardMaterial({ color: 0x1c1c1f, roughness: 0.6 });
  const tubo = new THREE.CylinderGeometry(GROSOR, GROSOR, 1, 8, 1, true);
  const bola = new THREE.SphereGeometry(GROSOR, 8, 6);
  const malla = (g) => { const m = new THREE.Mesh(g, material); grupo.add(m); return m; };
  const linea = () => ({ tubos: [malla(tubo), malla(tubo)], bolas: [malla(bola), malla(bola), malla(bola)] });

  function colocar(m, a, b) {
    const d = b.clone().sub(a);
    const largo = d.length();
    m.position.copy(a).add(b).multiplyScalar(0.5);
    m.scale.y = largo;
    if (largo > 1e-6) m.quaternion.setFromUnitVectors(Y, d.divideScalar(largo));
  }
  function dibujar(l, a, b, c) {
    colocar(l.tubos[0], a, b);
    colocar(l.tubos[1], b, c);
    [a, b, c].forEach((p, i) => l.bolas[i].position.copy(p));
  }

  // Lo que está a la izquierda de tu pantalla es el lado derecho del personaje
  const lados = [
    { x: -1, hueso: 'Right', mano: pieza('mano-izq'), pie: pieza('pie-izq'), brazo: linea(), pierna: linea() },
    { x: 1, hueso: 'Left', mano: pieza('mano-der'), pie: pieza('pie-der'), brazo: linea(), pierna: linea() },
  ];

  const base = new THREE.Matrix4();
  // Orienta una pieza usando "hacia su izquierda" y "hacia arriba"
  function orientar(objeto, derecha, arriba) {
    const frente = new THREE.Vector3().crossVectors(derecha, arriba).normalize();
    const lado = new THREE.Vector3().crossVectors(arriba, frente).normalize();
    base.makeBasis(lado, arriba, frente);
    objeto.quaternion.setFromRotationMatrix(base);
  }

  function actualizar(delta) {
    mixer.update(delta);
    esqueleto.updateMatrixWorld(true);
        // Hacia dónde mira el esqueleto ahora, según su cadera (para anularlo)
    const eje = posMundo('LeftUpLeg').sub(posMundo('RightUpLeg'));
    rumbo = Math.atan2(-eje.z, eje.x);

    const cadera = pos('Hips').multiplyScalar(escala);
    const arribaTorso = direccion('Hips', 'Neck');
    const cuello = cadera.clone().addScaledVector(arribaTorso, TORSO);
    const hombros = direccion('RightArm', 'LeftArm');

    torso.position.copy(cuello);
    orientar(torso, hombros, arribaTorso);

    const arribaCabeza = huesos.HeadTop_End ? direccion('Head', 'HeadTop_End') : direccion('Neck', 'Head');
    arribaCabeza.lerp(Y, 0.6).normalize();   // la cabeza es grande: que se incline menos y se vea la cara
    const ladeo = grupo.userData.cabeza?.v ?? 0; // tu dedo medio
    arribaCabeza.applyAxisAngle(new THREE.Vector3(0, 0, 1), -ladeo * 0.55);    cabeza.position.copy(cuello).addScaledVector(arribaCabeza, CABEZA);
    orientar(cabeza, hombros, arribaCabeza);

    // Punto del torso (medido desde el cuello) llevado a su posición actual
    const enTorso = (x, y) => new THREE.Vector3(x, y, 0).applyQuaternion(torso.quaternion).add(cuello);

    for (const l of lados) {
      const h = l.hueso;
      const hombro = enTorso(l.x * 0.128, -0.075);
      let brazo = direccion(h + 'Arm', h + 'ForeArm');
      let antebrazo = direccion(h + 'ForeArm', h + 'Hand');
      const sube = grupo.userData.brazos?.[l.x] ?? 0; // 0 = manda Mixamo, 1 = manda tu meñique
      if (sube > 0.001) {
        const levantar = (d, x, y) => d.applyQuaternion(new THREE.Quaternion().slerp(
          new THREE.Quaternion().setFromUnitVectors(d, new THREE.Vector3(x, y, 0).normalize()), sube));
        brazo = levantar(brazo, l.x * 0.8, 0.6);
        antebrazo = levantar(antebrazo, l.x * 0.2, 1);
      }
      const codo = hombro.clone().addScaledVector(brazo, BRAZO);
      const muneca = codo.clone().addScaledVector(antebrazo, BRAZO);
      dibujar(l.brazo, hombro, codo, muneca);
      l.mano.position.copy(muneca);
      l.mano.quaternion.setFromUnitVectors(ABAJO, antebrazo);

      const ingle = enTorso(l.x * 0.062, -TORSO);
      let muslo = direccion(h + 'UpLeg', h + 'Leg');
      let canilla = direccion(h + 'Leg', h + 'Foot');
      const patea = grupo.userData.piernas?.[l.x] ?? 0; // tu índice o tu anular
      if (patea > 0.001) {
        const levantar = (d, x, y) => d.applyQuaternion(new THREE.Quaternion().slerp(
          new THREE.Quaternion().setFromUnitVectors(d, new THREE.Vector3(x, y, 0).normalize()), patea));
        muslo = levantar(muslo, l.x * 0.9, -0.3);
        canilla = levantar(canilla, l.x * 0.15, -1);
      }
      const rodilla = ingle.clone().addScaledVector(muslo, PIERNA);
      const tobillo = rodilla.clone().addScaledVector(canilla, PIERNA);
      dibujar(l.pierna, ingle, rodilla, tobillo);
      l.pie.position.copy(tobillo);
      // El pie mira hacia la punta del pie, un poco abierto para que se lea de frente
      const punta = direccion(h + 'Foot', h + 'ToeBase');
      punta.x += l.x * 0.8;
      l.pie.quaternion.setFromUnitVectors(new THREE.Vector3(l.x, 0, 0), punta.normalize());
    }
  }

  return { grupo, actualizar, reproducir, get actual() { return actual; } };
}