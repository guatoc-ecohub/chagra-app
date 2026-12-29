/**
 * Adaptador de las pasarelas Ecowitt por su API local (`/get_livedata_info`).
 * Códigos según la librería oficial `wittiot` 1.0.46 (MIT). Solo traduce: no
 * pide nada a la red. No use `/get_network_info`: entrega la clave del Wi-Fi.
 */
import { VARIABLES, instalacionVigente } from './contrato.js';
import { convertir, leerCantidad } from './unidades.js';
import { evaluarLectura } from './calidad.js';

const AIRE = {
  '0x02': 't_aire', '0x07': 'hr_aire', '0x03': 'punto_rocio', 3: 'sensacion', 5: 'dpv',
  '0x0B': 'viento', '0x0C': 'rafaga', '0x19': 'viento_max_dia', '0x0A': 'viento_dir', '0x6D': 'viento_dir_10min',
  '0x15': 'radiacion', '0x17': 'uv',
};
const LLUVIA = {
  '0x0D': 'lluvia_evento', '0x0E': 'lluvia_intensidad', '0x7C': 'lluvia_24h', '0x10': 'lluvia_dia',
  '0x11': 'lluvia_semana', '0x12': 'lluvia_mes', '0x13': 'lluvia_anio', '0x14': 'lluvia_total', srain_piezo: 'llueve',
};
const BLOQUES = new Set(['common_list', 'piezoRain', 'rain', 'wh25', 'ch_aisle', 'ch_leaf']);

const objeto = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const filas = (v) => (Array.isArray(v) ? v.filter(objeto) : []);

/**
 * @param {unknown} respuesta
 * @param {{ finca_id: string, instalaciones: import('./contrato.js').Instalacion[], ahora?: Date, hora?: 'sincronizada' | 'estimada' }} opciones
 * @returns {{ observaciones: import('./contrato.js').Observacion[], ignorados: Record<string, number>,
 *   pilas: { canal: string, nivel: number, escala: '0-1' | '0-5', baja: boolean | null, voltios: number | null }[] }}
 */
export function leerEcowitt(respuesta, { finca_id, instalaciones, ahora = new Date(), hora = 'sincronizada' }) {
  const datos = objeto(respuesta) ?? {};
  const ms = ahora.getTime();
  const instante = ahora.toISOString();
  const observaciones = []; const pilas = []; const ignorados = {};
  const ignorar = (que) => { ignorados[que] = (ignorados[que] ?? 0) + 1; };

  const emitir = (canal, variable, crudo, unidadAparte) => {
    const cantidad = leerCantidad(crudo, unidadAparte);
    if (!cantidad) return; // sin dato: no se guarda nada, nunca un 0
    const { unidad } = VARIABLES[variable];
    const valor = convertir(cantidad, unidad);
    if (valor == null) { ignorar(`unidad:${variable}:${cantidad.unidad}`); return; }
    const inst = instalacionVigente(instalaciones, canal, ms);
    // La pasarela vive dentro de la casa: su aire nunca es el clima, diga lo que diga la configuración.
    const adentro = canal === 'pasarela' && variable !== 'presion';
    observaciones.push({
      finca_id, serie: `${inst ? inst.id : `sin-instalar:${canal}`}/${variable}`, canal,
      ambito: adentro ? 'interior' : inst?.ambito ?? null, variable, valor, unidad, altura_m: inst?.altura_m ?? null,
      observada_en: instante, recibida_en: instante, hora, calidad: evaluarLectura(variable, valor, inst, ms), fuente: 'ecowitt-local',
    });
  };
  const pila = (canal, fila, escala) => {
    const nivel = leerCantidad(fila.battery)?.n;
    if (nivel == null) return;
    // En la escala 0-1, 0 es normal. En la 0-5 no hay un umbral confirmado: se informa el nivel.
    pilas.push({ canal, nivel, escala, baja: escala === '0-1' ? nivel === 1 : null, voltios: leerCantidad(fila.voltage)?.n ?? null });
  };

  const porCodigo = (lista, tabla, canal, bloque) => {
    for (const fila of filas(lista)) {
      const variable = Object.hasOwn(tabla, String(fila.id)) ? tabla[fila.id] : null;
      if (variable) emitir(canal, variable, fila.val, fila.unit);
      else ignorar(`codigo:${bloque}:${fila.id}`);
      if (fila.battery != null) pila(canal, fila, '0-5');
    }
  };
  porCodigo(datos.common_list, AIRE, 'estacion', 'common_list');
  porCodigo(datos.piezoRain, LLUVIA, 'estacion', 'piezoRain');
  porCodigo(datos.rain, LLUVIA, 'pluviometro', 'rain');
  for (const f of filas(datos.wh25)) {
    emitir('pasarela', 't_aire', f.intemp, f.unit);
    emitir('pasarela', 'hr_aire', f.inhumi);
    emitir('pasarela', 'presion', f.abs);
  }
  for (const f of filas(datos.ch_aisle)) {
    const canal = `aire:${f.channel}`;
    emitir(canal, 't_aire', f.temp, f.unit); emitir(canal, 'hr_aire', f.humidity); pila(canal, f, '0-1');
  }
  for (const f of filas(datos.ch_leaf)) {
    const canal = `hoja:${f.channel}`;
    emitir(canal, 'mojado_hoja', f.humidity); pila(canal, f, '0-5');
  }
  for (const b of Object.keys(datos)) if (!BLOQUES.has(b)) ignorar(`bloque:${b}`);
  return { observaciones, ignorados, pilas };
}
