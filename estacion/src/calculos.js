/** Cálculos sobre datos crudos. Todos devuelven null si falta un dato. */

const hay = (...v) => v.every((x) => typeof x === 'number' && Number.isFinite(x));

/** Presión de vapor de saturación en kPa. FAO-56, ec. 11. */
const saturacion = (t) => 0.6108 * Math.exp((17.27 * t) / (t + 237.3));

export function puntoRocio(t, hr) {
  if (!hay(t, hr) || hr <= 0 || hr > 100) return null;
  const a = Math.log((saturacion(t) * hr) / 100 / 0.6108);
  return (237.3 * a) / (17.27 - a);
}

export function dpv(t, hr) {
  if (!hay(t, hr) || hr < 0 || hr > 100) return null;
  return saturacion(t) * (1 - hr / 100);
}

/** Viento a 2 m desde otra altura, sobre pasto corto y terreno abierto. FAO-56, ec. 47. */
export function vientoA2m(velocidad, altura_m) {
  if (!hay(velocidad, altura_m) || altura_m < 0.5) return null;
  return altura_m === 2 ? velocidad : (velocidad * 4.87) / Math.log(67.8 * altura_m - 5.42);
}

/**
 * Dirección promedio, pesada por la velocidad: 350° y 10° dan 0°, no 180°.
 * En calma, o si las direcciones se anulan, no hay dirección.
 * @param {{ direccion: number, velocidad: number }[]} lecturas
 */
export function direccionPromedio(lecturas) {
  let x = 0; let y = 0; let peso = 0;
  for (const { direccion, velocidad } of lecturas) {
    if (!hay(direccion, velocidad) || velocidad <= 0) continue;
    const r = (direccion * Math.PI) / 180;
    x += Math.cos(r) * velocidad; y += Math.sin(r) * velocidad; peso += velocidad;
  }
  if (peso === 0 || Math.hypot(x, y) / peso < 1e-6) return null;
  const g = (Math.atan2(y, x) * 180) / Math.PI;
  return Math.round(((g + 360) % 360) * 10) / 10 % 360;
}

/**
 * Lluvia caída entre dos lecturas de un mismo acumulado. Si bajó, el contador
 * se reinició y lo caído es lo que marca ahora. La primera lectura no suma:
 * no se sabe cuándo cayó.
 */
export function incrementoLluvia(antes, ahora) {
  if (!hay(antes, ahora) || antes < 0 || ahora < 0) return null;
  // Una bajada mínima es redondeo (la pasarela pasó de pulgadas a milímetros), no un reinicio.
  if (ahora < antes && antes - ahora <= 0.3) return 0;
  return Math.round((ahora >= antes ? ahora - antes : ahora) * 1000) / 1000;
}
