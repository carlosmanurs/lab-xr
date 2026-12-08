// ============================================================================
// GESTO: "llevar la cabeza hacia atrás"
//
// Este archivo NO sabe de cámaras ni de 3D: recibe un número (cuántos grados
// mira tu cara hacia arriba) y responde "¡ahora!" o "todavía no". El "ahora" llega cuando vuelves al frente.
// Separado así
// se puede probar con movimientos inventados (simular.mjs), sin poner la cara.
// ============================================================================

export const AJUSTES_GESTO = {
  umbral: 15,        // grados hacia atrás (sobre tu posición normal) para disparar
  rearme: 6,         // hay que volver por debajo de esto antes del siguiente cambio
  sostener: 0.1,     // segundos pasado el umbral, para ignorar un salto de ruido
  calibrar: 0.6,     // segundos iniciales midiendo tu posición normal
  seguirBase: 2,     // segundos: qué tan lento se adapta la posición normal
  recalibrar: 3,     // si te quedas atrás este tiempo, esa pasa a ser la normal
  bajarCero: 1.5,    // si estás claramente por debajo de tu cero, este tiempo y se corrige
};

export function crearDetectorCabeza(ajustes = AJUSTES_GESTO) {
  let base, tiempoBase, armado, sostenido, trabado, debajo;
  let disparo; // ángulo en el que llegaste atrás; null = no hay gesto a medias

  // Volver a medir tu posición normal.
  function recalibrar() {
    base = 0; tiempoBase = 0; armado = true; sostenido = 0; trabado = 0; debajo = 0;
  }

  // Volver a empezar del todo (por ejemplo, cuando la cara sale del cuadro).
  function reiniciar() {
    recalibrar();
    disparo = null;
  }
  reiniciar();

  // Se llama una vez por vuelta del loop. Devuelve true SOLO en el instante
  // en que el gesto se completa: fuiste atrás y volviste.
  function actualizar(angulo, delta) {
    // Sin tiempo transcurrido no hay nada que medir. El primer fotograma llega
    // con delta = 0 y la calibración hacía 0 ÷ 0: el cero quedaba inválido
    // (NaN) y el gesto no respondía hasta que la cara salía del cuadro.
    if (!(delta > 0)) return false;
    if (llegoAtras(angulo, delta)) {
      disparo = angulo;
      return false;
    }
    // La vuelta se mide contra el ángulo al que llegaste, no contra el cero:
    // así sigue valiendo aunque el cero se recalibre mientras estás atrás.
    if (disparo !== null && angulo < disparo - (ajustes.umbral - ajustes.rearme)) {
      disparo = null;
      return true;
    }
    return false;
  }

  // La primera mitad del gesto: ¿acabas de pasar el umbral hacia atrás?
  function llegoAtras(angulo, delta) {
    // 1. CALIBRAR: cada quien sostiene el celular a distinta altura, así que
    //    primero promediamos "tu cero".
    if (tiempoBase < ajustes.calibrar) {
      tiempoBase += delta;
      base += (angulo - base) * Math.min(1, delta / tiempoBase);
      return false;
    }

    const relativo = angulo - base; // cuánto te moviste desde tu cero

    // El cero también tiene que poder BAJAR. Sin esto, si quedó medido con la
    // cabeza atrás, al volver al frente ningún gesto llegaba al umbral y la
    // experiencia parecía congelada.
    debajo = relativo < -ajustes.rearme ? debajo + delta : 0;
    if (debajo > ajustes.bajarCero) base += relativo * (1 - Math.exp(-delta * 4));

    // 2. DOS UMBRALES (como un gate de audio): uno alto para disparar y otro
    //    bajo para rearmar. Con uno solo, al temblar cerca del límite el color
    //    cambiaría muchas veces seguidas.
    if (!armado) {
      if (relativo < ajustes.rearme) { armado = true; trabado = 0; }
      else if ((trabado += delta) > ajustes.recalibrar) recalibrar();
      return false;
    }

    if (relativo > ajustes.umbral) {
      sostenido += delta;
      if (sostenido >= ajustes.sostener) {
        armado = false; sostenido = 0;
        return true; // ya estás atrás
      }
      return false;
    }
    sostenido = 0;

    // 3. Mientras estás quieto en tu posición, el cero se acomoda despacio.
    if (Math.abs(relativo) < ajustes.rearme) {
      base += relativo * (1 - Math.exp(-delta / ajustes.seguirBase));
    }
    return false;
  }

  return {
    actualizar,
    reiniciar,
    estado: (angulo) => ({
      relativo: angulo - base,
      calibrando: tiempoBase < ajustes.calibrar,
      armado,
    }),
  };
}
