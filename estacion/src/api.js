/** API HTTP. Cada clave abre una sola finca y sirve para leer o para enviar, no para ambas. */
import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { VARIABLES } from './contrato.js';

const MAX_CUERPO = 2_000_000;
const FUTURO_MS = 10 * 60_000;
const TEXTO = /^[\p{L}\p{N}:_/.-]{1,120}$/u;
const AMBITO = /^(exterior|interior|(invernadero|lote):[\w-]+)$/;
const ESTADO = new Set(['ok', 'sospechoso', 'malo']);

class ErrorHttp extends Error {
  constructor(codigo, mensaje) { super(mensaje); this.codigo = codigo; }
}

export function crearApi({ config, almacen, servicio, reloj = () => new Date() }) {
  const quien = (req) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    if (!m) throw new ErrorHttp(401, 'falta la clave');
    const h = createHash('sha256').update(m[1]).digest();
    const k = config.claves.find((c) => timingSafeEqual(Buffer.from(c.sha256, 'hex'), h));
    if (!k) throw new ErrorHttp(401, 'clave desconocida');
    return k;
  };

  const rango = (p) => {
    const desde = Math.floor(Date.parse(p.get('desde')) / 1000); const hasta = Math.floor(Date.parse(p.get('hasta')) / 1000);
    if (!Number.isFinite(desde) || !Number.isFinite(hasta) || hasta <= desde) throw new ErrorHttp(400, 'desde y hasta deben ser fechas en orden');
    return { desde, hasta };
  };
  const o404 = (x) => { if (x == null) throw new ErrorHttp(404, 'esa serie no existe'); return x; };

  const LEER = {
    '/v1/ahora': (finca) => {
      const ms = reloj().getTime();
      return { fresco_min: config.fresco_min, observaciones: servicio.ahora(finca).map((o) => ({ ...o, fresca: ms - Date.parse(o.observada_en) <= config.fresco_min * 60_000 })) };
    },
    '/v1/series': (finca) => { servicio.volcar(); return { series: almacen.series(finca) }; },
    '/v1/historia': (finca, p) => {
      const paso = p.get('paso') ?? 'hora'; const r = rango(p);
      if (!['crudo', 'hora', 'dia'].includes(paso)) throw new ErrorHttp(400, 'paso: crudo, hora o dia');
      if (paso === 'crudo' && r.hasta - r.desde > 31 * 86_400) throw new ErrorHttp(400, 'crudo: máximo 31 días por consulta');
      if (/\/viento_dir/.test(p.get('serie')) && r.hasta - r.desde > 31 * 86_400) throw new ErrorHttp(400, 'dirección del viento: máximo 31 días por consulta');
      servicio.volcar();
      return { paso, puntos: o404(almacen.historia({ finca, serie: p.get('serie') ?? '', paso, ...r, desfase_min: config.desfase_min, intervalo_s: config.intervalo_s })) };
    },
    '/v1/lluvia': (finca, p) => { const r = rango(p); servicio.volcar(); return o404(almacen.lluvia({ finca, serie: p.get('serie') ?? '', ...r })); },
    '/v1/salud': (finca) => servicio.salud(finca),
  };

  const recibir = async (req, finca) => {
    const cuerpo = await leerCuerpo(req);
    if (!Array.isArray(cuerpo?.observaciones) || cuerpo.observaciones.length > 5000) throw new ErrorHttp(400, 'observaciones: lista de hasta 5000');
    const ahora = reloj();
    // La finca la dice la clave, nunca el cuerpo. Lo inválido se cuenta y no traba la cola de quien envía.
    const buenas = cuerpo.observaciones.map((o) => sanear(o, finca, ahora)).filter(Boolean);
    const pilas = (Array.isArray(cuerpo.pilas) ? cuerpo.pilas : []).slice(0, 100).filter((p) => p && TEXTO.test(p.canal) && Number.isFinite(p.nivel)
      && ['0-1', '0-5'].includes(p.escala) && Date.parse(p.observada_en) <= ahora.getTime() + FUTURO_MS)
      .map((p) => ({ canal: p.canal, nivel: p.nivel, escala: p.escala, baja: typeof p.baja === 'boolean' ? p.baja : null, voltios: Number.isFinite(p.voltios) ? p.voltios : null, observada_en: p.observada_en }));
    return { nuevas: almacen.guardar(buenas, pilas, finca), rechazadas: cuerpo.observaciones.length - buenas.length };
  };

  return createServer(async (req, res) => {
    const responder = (codigo, dato) => {
      res.writeHead(codigo, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(dato));
    };
    try {
      const u = new URL(req.url, 'http://x');
      if (req.method === 'GET' && u.pathname === '/vivo') { responder(200, { ok: true }); return; }
      const k = quien(req);
      const leer = Object.hasOwn(LEER, u.pathname) ? LEER[u.pathname] : null;
      const permiso = leer ? 'leer' : u.pathname === '/v1/lote' && config.papel === 'central' ? 'enviar' : null;
      if (!permiso) throw new ErrorHttp(404, 'no existe');
      if (req.method !== (leer ? 'GET' : 'POST')) throw new ErrorHttp(405, 'método no permitido');
      if (k.permiso !== permiso) throw new ErrorHttp(403, `esa clave no sirve para ${permiso}`);
      responder(200, leer ? leer(k.finca_id, u.searchParams) : await recibir(req, k.finca_id));
    } catch (e) {
      if (!(e instanceof ErrorHttp)) console.error('estación:', e.message);
      responder(e.codigo ?? 500, { error: e instanceof ErrorHttp ? e.message : 'falla interna' });
    }
  });
}

async function leerCuerpo(req) {
  const partes = []; let largo = 0;
  for await (const p of req) {
    largo += p.length;
    if (largo > MAX_CUERPO) throw new ErrorHttp(413, 'envío demasiado grande');
    partes.push(p);
  }
  try { return JSON.parse(Buffer.concat(partes).toString('utf8')); } catch { throw new ErrorHttp(400, 'el cuerpo no es JSON'); }
}

function sanear(o, finca, ahora) {
  const v = o && typeof o === 'object' && Object.hasOwn(VARIABLES, String(o.variable)) ? VARIABLES[o.variable] : null;
  const ms = Date.parse(o?.observada_en);
  if (!v || o.unidad !== v.unidad || typeof o.valor !== 'number' || !Number.isFinite(o.valor) || !Number.isFinite(ms) || ms > ahora.getTime() + FUTURO_MS) return null;
  if (!TEXTO.test(o.serie) || !o.serie.endsWith(`/${o.variable}`) || !TEXTO.test(o.canal) || !TEXTO.test(o.fuente) || !ESTADO.has(o.calidad?.estado)) return null;
  const reglas = (Array.isArray(o.calidad.reglas) ? o.calidad.reglas : []).filter((r) => /^[a-z]{1,20}$/.test(r)).slice(0, 10);
  const fuera = o.valor < v.rango[0] || o.valor > v.rango[1];
  return {
    finca_id: finca, serie: o.serie, canal: o.canal, ambito: AMBITO.test(o.ambito ?? '') ? o.ambito : null, variable: o.variable, valor: o.valor, unidad: v.unidad,
    altura_m: Number.isFinite(o.altura_m) ? o.altura_m : null, observada_en: new Date(ms).toISOString(), recibida_en: ahora.toISOString(),
    hora: o.hora === 'sincronizada' ? 'sincronizada' : 'estimada', fuente: o.fuente,
    calidad: fuera ? { estado: 'malo', reglas: [...new Set([...reglas, 'rango'])] } : { estado: o.calidad.estado, reglas },
  };
}
