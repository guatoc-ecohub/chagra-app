/**
 * Contrato de observación, sin marcas. Un adaptador por equipo produce esto
 * y el resto del servicio no sabe de dónde vino.
 *
 * @typedef {'exterior' | 'interior' | `invernadero:${string}` | `lote:${string}`} Ambito
 * @typedef {{ id: string, canal: string, ambito: Ambito, altura_m: number, desde: string, hasta?: string | null, acomodo_min?: number | null }} Instalacion
 *   Un sensor puesto en un sitio. Moverlo o cambiarle el canal abre otra instalación.
 * @typedef {{ estado: 'ok' | 'sospechoso' | 'malo', reglas: string[] }} Calidad
 * @typedef {{ finca_id: string, serie: string, canal: string, ambito: Ambito | null, variable: string, valor: number,
 *   unidad: string, altura_m: number | null, observada_en: string, recibida_en: string, hora: 'sincronizada' | 'estimada',
 *   calidad: Calidad, fuente: string }} Observacion
 */

/** Unidad y rango físico de cada variable. Fuera de rango, el dato es malo. */
export const VARIABLES = Object.freeze({
  t_aire: { unidad: '°C', rango: [-40, 60] },
  hr_aire: { unidad: '%', rango: [0, 100] },
  punto_rocio: { unidad: '°C', rango: [-60, 60] },
  sensacion: { unidad: '°C', rango: [-60, 80] },
  dpv: { unidad: 'kPa', rango: [0, 20] },
  viento: { unidad: 'km/h', rango: [0, 250] },
  rafaga: { unidad: 'km/h', rango: [0, 250] },
  viento_max_dia: { unidad: 'km/h', rango: [0, 250] },
  viento_dir: { unidad: '°', rango: [0, 360] },
  viento_dir_10min: { unidad: '°', rango: [0, 360] },
  radiacion: { unidad: 'W/m²', rango: [0, 2000] },
  uv: { unidad: 'índice', rango: [0, 20] },
  presion: { unidad: 'hPa', rango: [500, 1100] },
  mojado_hoja: { unidad: '%', rango: [0, 100] },
  llueve: { unidad: 'sí/no', rango: [0, 1] },
  lluvia_evento: { unidad: 'mm', rango: [0, 10000] },
  lluvia_intensidad: { unidad: 'mm/h', rango: [0, 1000] },
  lluvia_24h: { unidad: 'mm', rango: [0, 2000] },
  lluvia_dia: { unidad: 'mm', rango: [0, 2000] },
  lluvia_semana: { unidad: 'mm', rango: [0, 10000] },
  lluvia_mes: { unidad: 'mm', rango: [0, 10000] },
  lluvia_anio: { unidad: 'mm', rango: [0, 30000] },
  lluvia_total: { unidad: 'mm', rango: [0, 1000000] },
});

const AMBITO = /^(exterior|interior|(invernadero|lote):[\w-]+)$/;

/** Falla temprano: una instalación mal escrita dañaría la historia. */
export function validarInstalaciones(instalaciones) {
  const ids = new Set();
  for (const i of instalaciones) {
    if (!i?.id || ids.has(i.id)) throw new Error('instalación sin id o con id repetido');
    ids.add(i.id);
    if (!i.canal || !AMBITO.test(i.ambito ?? '')) throw new Error(`instalación ${i.id}: canal o ámbito inválido`);
    if (!Number.isFinite(i.altura_m)) throw new Error(`instalación ${i.id}: falta la altura`);
    if (!Number.isFinite(Date.parse(i.desde))) throw new Error(`instalación ${i.id}: falta la fecha de inicio`);
    if (i.hasta != null && !(Date.parse(i.hasta) > Date.parse(i.desde))) throw new Error(`instalación ${i.id}: fechas al revés`);
  }
  const porCanal = agrupar(instalaciones);
  for (const grupo of porCanal.values()) {
    const orden = [...grupo].sort((a, b) => Date.parse(a.desde) - Date.parse(b.desde));
    for (let k = 1; k < orden.length; k += 1) {
      const fin = orden[k - 1].hasta;
      if (fin == null || Date.parse(fin) > Date.parse(orden[k].desde)) throw new Error(`canal ${orden[k].canal}: dos instalaciones a la vez`);
    }
  }
  return instalaciones;
}

function agrupar(lista) {
  const m = new Map();
  for (const i of lista) m.set(i.canal, [...(m.get(i.canal) ?? []), i]);
  return m;
}

/** La instalación vigente de un canal en ese instante, o null. */
export function instalacionVigente(instalaciones, canal, ms) {
  return instalaciones.find((i) => i.canal === canal && Date.parse(i.desde) <= ms && (i.hasta == null || ms < Date.parse(i.hasta))) ?? null;
}
