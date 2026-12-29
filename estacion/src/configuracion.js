import { readFileSync } from 'node:fs';
import { validarInstalaciones } from './contrato.js';

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])$/;

/** Lee y revisa la configuración. Una errada no arranca: mejor eso que guardar mal. */
export function validarConfiguracion(c) {
  const falla = (m) => { throw new Error(`configuración: ${m}`); };
  if (!c || !['finca', 'central'].includes(c.papel)) falla('papel debe ser «finca» o «central»');
  if (typeof c.base !== 'string' || !c.base) falla('falta base, la ruta del archivo de datos');
  const r = { host: '127.0.0.1', puerto: 8095, intervalo_s: 60, tanda_min: 5, desfase_min: -300, fresco_min: 15, claves: [], ...c };
  for (const k of r.claves) {
    if (!/^[0-9a-f]{64}$/.test(k.sha256 ?? '') || !k.finca_id || !['leer', 'enviar'].includes(k.permiso)) falla('cada clave lleva sha256, finca_id y permiso «leer» o «enviar»');
  }
  if (r.papel === 'finca') {
    if (!c.finca_id) falla('falta finca_id');
    if (!(r.intervalo_s >= 10)) falla('intervalo_s mínimo: 10');
    if (!(r.tanda_min >= 0)) falla('tanda_min no puede ser negativo');
    if (!/^https?:$/.test(url(c.pasarela, falla).protocol)) falla('pasarela debe ser http o https');
    validarInstalaciones(r.instalaciones ?? falla('faltan instalaciones'));
    if (c.enviar) {
      const u = url(c.enviar.url, falla);
      if (u.protocol !== 'https:' && !LOCAL.test(u.hostname)) falla('el envío por internet exige https');
      if (!c.enviar.clave_archivo) falla('enviar.clave_archivo: la clave va en un archivo aparte');
    }
  }
  return r;
}

function url(texto, falla) {
  try { return new URL(texto); } catch { return falla('hay una dirección mal escrita'); }
}

export const leerConfiguracion = (ruta) => validarConfiguracion(JSON.parse(readFileSync(ruta, 'utf8')));
