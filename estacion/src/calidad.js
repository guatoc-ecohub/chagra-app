import { VARIABLES } from './contrato.js';

/** Pueden repetirse durante horas sin que el equipo falle: calma, noche o tiempo seco. */
const QUIETAS = /^(viento|rafaga|uv|radiacion|llueve|lluvia|mojado_hoja)/;

/** Calidad de una lectura suelta: rango, instalación y acomodo tras un cambio de sitio. */
export function evaluarLectura(variable, valor, instalacion, ms) {
  const reglas = [];
  const [min, max] = VARIABLES[variable].rango;
  const malo = valor < min || valor > max;
  if (malo) reglas.push('rango');
  if (!instalacion) reglas.push('instalacion');
  else if (instalacion.acomodo_min > 0 && ms - Date.parse(instalacion.desde) < instalacion.acomodo_min * 60_000) reglas.push('acomodo');
  return { estado: malo ? 'malo' : reglas.length ? 'sospechoso' : 'ok', reglas };
}

/**
 * ¿El sensor se quedó pegado? Repetir un valor no basta: otra variable del
 * mismo equipo tiene que haber cambiado en ese rato.
 * @param {number[]} valores lecturas seguidas de la variable
 * @param {number[]} testigo lecturas de otra variable del mismo equipo, en los mismos instantes
 * @param {number | null} minimo cuántas iguales hacen falta; sin número medido, no se evalúa
 */
export function congelado(variable, valores, testigo, minimo) {
  if (!Number.isInteger(minimo) || minimo < 2 || QUIETAS.test(variable) || valores.length < minimo) return false;
  const quieto = (v) => v.every((x) => x === v[0]);
  const t = testigo.slice(-minimo);
  return quieto(valores.slice(-minimo)) && t.length === minimo && !quieto(t);
}

/** ¿Cambió más de `maximo` por minuto? Sin número medido, no se evalúa. */
export function salto(antes, ahora, maximoPorMinuto) {
  if (!(maximoPorMinuto > 0) || !antes) return false;
  const minutos = (ahora.ms - antes.ms) / 60_000;
  return minutos > 0 && Math.abs(ahora.valor - antes.valor) / minutos > maximoPorMinuto;
}

export function atrasado(ultimaMs, ahoraMs, limiteMin) {
  return !Number.isFinite(ultimaMs) || ahoraMs - ultimaMs > limiteMin * 60_000;
}
