/** Lectura de cantidades con su unidad. Sin unidad reconocida no hay dato: nunca se supone. */

/** @returns {{ n: number, unidad: string } | null} */
export function leerCantidad(crudo, unidadAparte) {
  if (typeof crudo !== 'string' && typeof crudo !== 'number') return null;
  const m = String(crudo).trim().match(/^(-?\d+(?:\.\d+)?)\s*(.*)$/);
  if (!m) return null; // «--», «--.-», «None»
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const unidad = m[2] || (typeof unidadAparte === 'string' ? unidadAparte : '');
  return { n, unidad: unidad.trim().toLowerCase().replace('°', '').replace('²', '2') };
}

const por = (k) => (n) => n * k;
const igual = (n) => n;

const CONVERSIONES = {
  '°C': { c: igual, f: (n) => ((n - 32) * 5) / 9 },
  '%': { '%': igual },
  'km/h': { 'km/h': igual, kmh: igual, mph: por(1.609344), 'm/s': por(3.6), knots: por(1.852), kn: por(1.852) },
  mm: { mm: igual, in: por(25.4) },
  'mm/h': { 'mm/h': igual, 'mm/hr': igual, 'in/h': por(25.4), 'in/hr': por(25.4) },
  hPa: { hpa: igual, mbar: igual, mb: igual, inhg: por(33.8638866667), mmhg: por(1.33322387415) },
  kPa: { kpa: igual, hpa: por(0.1), inhg: por(3.38638866667), mmhg: por(0.133322387415) },
  // Lux no se convierte a W/m²: el factor depende del cielo.
  'W/m²': { 'w/m2': igual },
  '°': { '': igual },
  índice: { '': igual },
  'sí/no': { '': igual },
};

/** @returns {number | null} el valor en la unidad del contrato, o null si la unidad no se reconoce */
export function convertir({ n, unidad }, destino) {
  const f = CONVERSIONES[destino]?.[unidad];
  return f ? Math.round(f(n) * 1000) / 1000 : null;
}
