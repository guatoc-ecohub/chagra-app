// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { abrirAlmacen } from '../src/almacen.js';
import { validarConfiguracion } from '../src/configuracion.js';
import { crearServicio, relojEnHora } from '../src/servicio.js';
import { crearApi } from '../src/api.js';

const muestra = JSON.parse(readFileSync(new URL('./fixtures/ecowitt-metrico.json', import.meta.url), 'utf8'));
const T0 = Date.parse('2026-06-01T12:00:00Z');
const sha = (t) => createHash('sha256').update(t).digest('hex');
const abiertos = [];
afterEach(async () => { for (const c of abiertos.splice(0).reverse()) await c(); });

const memoria = (o) => { const a = abrirAlmacen(':memory:', o); abiertos.push(() => a.cerrar()); return a; };
const obs = (min, valor, mas = {}) => {
  const t = new Date(T0 + min * 60_000).toISOString(); const variable = mas.variable ?? 't_aire';
  return { finca_id: 'f', serie: `e1/${variable}`, canal: 'estacion', ambito: 'exterior', variable, valor, unidad: '°C', altura_m: 2, observada_en: t, recibida_en: t, hora: 'sincronizada', calidad: { estado: 'ok', reglas: [] }, fuente: 'x', ...mas };
};
const s = (min) => T0 / 1000 + min * 60;
const base = { papel: 'finca', finca_id: 'f', base: ':memory:', pasarela: 'http://pasarela.local', hora_confiable: true, tanda_min: 5,
  instalaciones: [{ id: 'e1', canal: 'estacion', ambito: 'exterior', altura_m: 2, desde: '2026-01-01T00:00:00Z' }] };
const claves = [{ sha256: sha('lee-f'), finca_id: 'f', permiso: 'leer' }, { sha256: sha('lee-g'), finca_id: 'g', permiso: 'leer' }, { sha256: sha('envia-f'), finca_id: 'f', permiso: 'enviar' }];
const responde = (d, status = 200) => async () => new Response(JSON.stringify(d), { status });
async function escuchar(config, almacen, servicio, reloj) {
  const api = crearApi({ config, almacen, servicio, reloj });
  await new Promise((ok) => { api.listen(0, '127.0.0.1', ok); });
  abiertos.push(() => new Promise((ok) => { api.close(ok); api.closeAllConnections(); }));
  return `http://127.0.0.1:${api.address().port}`;
}
const pedirCon = (url, clave, o = {}) => fetch(url, { ...o, headers: clave ? { authorization: `Bearer ${clave}` } : {} });

describe('almacén', () => {
  it('repetir un dato no lo duplica ni cambia el resumen', () => {
    const a = memoria();
    expect([a.guardar([obs(0, 10), obs(1, 14)]), a.guardar([obs(0, 99), obs(1, 14)])]).toEqual([2, 0]);
    expect(a.historia({ finca: 'f', serie: 'e1/t_aire', desde: s(0), hasta: s(60), paso: 'hora' })).toEqual([{ t: '2026-06-01T12:00:00.000Z', n: 2, dudosos: 0, cobertura: 0.033, min: 10, max: 14, media: 12 }]);
  });

  it('lo dudoso se guarda y se cuenta, pero no fija mínimos', () => {
    const a = memoria(); const duda = { calidad: { estado: 'sospechoso', reglas: ['acomodo'] } };
    a.guardar([obs(0, 3, duda), obs(1, 14), obs(2, 40, duda)]);
    expect(a.historia({ finca: 'f', serie: 'e1/t_aire', desde: s(0), hasta: s(60), paso: 'hora' })[0]).toMatchObject({ n: 1, dudosos: 2, min: 14, max: 14 });
    expect(a.historia({ finca: 'f', serie: 'e1/t_aire', desde: s(0), hasta: s(60), paso: 'crudo' })).toHaveLength(3);
  });

  it('el día va con la hora local y las horas sin datos quedan como hueco', () => {
    const a = memoria();
    a.guardar([obs(16 * 60 + 59, 9), obs(17 * 60, 7), obs(20 * 60, 5)]); // 23:59, 0:00 y 3:00 en Colombia
    const pide = (paso) => a.historia({ finca: 'f', serie: 'e1/t_aire', desde: s(0), hasta: s(1500), paso });
    expect(pide('dia').map((x) => [x.t, x.min, x.max])).toEqual([['2026-06-01T05:00:00.000Z', 9, 9], ['2026-06-02T05:00:00.000Z', 5, 7]]);
    expect(pide('hora')).toHaveLength(3);
  });

  it('la dirección se promedia en círculo y sin las calmas', () => {
    const a = memoria(); const v = (m, x) => obs(m, x, { variable: 'viento', unidad: 'km/h' }); const d = (m, x) => obs(m, x, { variable: 'viento_dir', unidad: '°' });
    a.guardar([v(0, 5), d(0, 350), v(1, 5), d(1, 10), v(2, 0), d(2, 90)]);
    const p = a.historia({ finca: 'f', serie: 'e1/viento_dir', desde: s(0), hasta: s(60), paso: 'hora' })[0];
    expect(p.media).toBe(0); expect(p).not.toHaveProperty('min');
  });

  it('lluvia: parte de la lectura anterior y soporta el reinicio y el cambio de unidad', () => {
    const a = memoria(); const l = (m, x) => obs(m, x, { variable: 'lluvia_anio', unidad: 'mm' });
    a.guardar([l(0, 100), l(10, 102), l(20, 101.9), l(30, 0.5), l(40, 1)]);
    const pide = (desde, hasta) => a.lluvia({ finca: 'f', serie: 'e1/lluvia_anio', desde: s(desde), hasta: s(hasta) });
    expect(pide(5, 60)).toEqual({ mm: 3 });
    expect([pide(0, 5), pide(50, 60)]).toEqual([{ mm: null }, { mm: null }]);
  });

  it('lluvia por horas da lo mismo que sumar el dato crudo', () => {
    const a = memoria(); let x = 7; let total = 0; let v = 250; const lista = [];
    const azar = () => { x = (x * 16807) % 2147483647; return x / 2147483647; };
    for (let m = 0; m < 3000; m += 7) {
      const reinicio = m > 0 && azar() < 0.02; const cae = azar() < 0.3 ? Math.round(azar() * 20) / 10 : 0;
      const nuevo = reinicio ? cae : Math.round((v + cae) * 10) / 10;
      if (m > 0) total += cae;
      v = nuevo; lista.push(obs(m, v, { variable: 'lluvia_anio', unidad: 'mm' }));
    }
    a.guardar(lista);
    expect(a.lluvia({ finca: 'f', serie: 'e1/lluvia_anio', desde: s(0), hasta: s(3000) }).mm).toBeCloseTo(total, 5);
    const partes = [[0, 95], [95, 1000], [1000, 3000]].map(([p, u]) => a.lluvia({ finca: 'f', serie: 'e1/lluvia_anio', desde: s(p), hasta: s(u) }).mm);
    expect(partes.reduce((p, u) => p + u)).toBeCloseTo(total, 5);
  });

  it('lluvia: un reinicio dentro de la hora no se pierde', () => {
    const a = memoria(); const l = (m, x) => obs(m, x, { variable: 'lluvia_anio', unidad: 'mm' });
    a.guardar([l(0, 0), l(70, 5), l(80, 0), l(90, 1), l(130, 1), l(190, 1)]);
    expect(a.lluvia({ finca: 'f', serie: 'e1/lluvia_anio', desde: s(0), hasta: s(240) })).toEqual({ mm: 6 });
    const b = memoria(); b.guardar([l(0, 5), l(10, 0), l(20, 1), l(70, 1), l(130, 1)]); // en la primera hora, sin lectura anterior
    expect(b.lluvia({ finca: 'f', serie: 'e1/lluvia_anio', desde: s(0), hasta: s(180) })).toEqual({ mm: 1 });
    const c = memoria(); c.guardar([l(0, 0), l(70, 5), l(80, 0), l(90, 1)]); // en la última
    expect(c.lluvia({ finca: 'f', serie: 'e1/lluvia_anio', desde: s(0), hasta: s(120) })).toEqual({ mm: 6 });
  });

  it('un error a mitad de la tanda no deja nada a medias', () => {
    const a = memoria();
    expect(() => a.guardar([obs(0, 10), obs(1, null)])).toThrow();
    expect(a.ultimas('f')).toEqual([]);
    expect(a.guardar([obs(0, 10)])).toBe(1);
    expect(a.ultimas('f')[0].valor).toBe(10);
  });

  it('tras mover la estación, «ahora» muestra solo la instalación nueva', () => {
    const a = memoria();
    a.guardar([obs(0, 26), obs(5, 16, { serie: 'e2/t_aire' })]);
    expect(a.ultimas('f').map((o) => [o.serie, o.valor])).toEqual([['e2/t_aire', 16]]);
  });
});

describe('servicio en la finca', () => {
  const armar = (pedir, mas = {}) => {
    let ms = T0; const config = validarConfiguracion({ ...base, ...mas }); const almacen = memoria({ conEnvio: Boolean(mas.enviar) });
    const s1 = crearServicio({ config, almacen, claveEnvio: 'envia-f', pedir, reloj: () => new Date(ms) });
    return { config, almacen, servicio: s1, pasar: (min) => { ms += min * 60_000; }, reloj: () => new Date(ms) };
  };

  it('escribe por tandas, pero «ahora» ya lo ve', async () => {
    const x = armar(responde(muestra));
    await x.servicio.leer();
    expect(x.almacen.ultimas('f')).toEqual([]);
    expect(x.servicio.ahora('f').find((o) => o.variable === 't_aire' && o.canal === 'estacion').valor).toBe(14);
    expect(x.servicio.ahora('g')).toEqual([]);
    x.pasar(5); await x.servicio.leer();
    expect(x.almacen.ultimas('f').length).toBeGreaterThan(20);
  });

  it('pasarela caída: cuenta la falla, no inventa datos ni muestra su dirección', async () => {
    const x = armar(async () => { throw new Error('connect ECONNREFUSED pasarela.local'); });
    await x.servicio.leer(); await x.servicio.leer();
    const h = x.servicio.salud('f');
    expect([h.fallas_seguidas, h.error, h.ultima_lectura]).toEqual([2, 'la pasarela no responde', null]);
    expect(JSON.stringify(h)).not.toContain('pasarela.local');
    expect(x.servicio.ahora('f')).toEqual([]);
  });

  it('sin reloj en hora, el dato queda marcado', async () => {
    const config = validarConfiguracion(base); const v = crearServicio({ config, almacen: memoria(), pedir: responde(muestra), reloj: () => new Date(T0), enHora: () => false });
    await v.leer();
    expect(v.ahora('f')[0].hora).toBe('estimada');
  });

  it('el reloj solo es confiable si el sistema lo confirma', () => {
    expect([relojEnHora(() => 'yes\n'), relojEnHora(() => 'no\n'), relojEnHora(() => { throw new Error('no existe'); })]).toEqual([true, false, false]);
  });

  it('tras un corte de internet completa el historial del servidor sin duplicar', async () => {
    const central = memoria(); const cc = validarConfiguracion({ papel: 'central', base: ':memory:', claves });
    let ms = T0; const reloj = () => new Date(ms);
    const url = await escuchar(cc, central, crearServicio({ config: cc, almacen: central }), reloj);
    let red = true; let perderRespuesta = false;
    const pedir = async (u, o) => {
      if (String(u).includes('get_livedata')) return new Response(JSON.stringify(muestra));
      if (!red) throw new Error('sin red');
      const r = await fetch(u, o);
      if (perderRespuesta) { perderRespuesta = false; throw new Error('se cortó la respuesta'); }
      return r;
    };
    const config = validarConfiguracion({ ...base, tanda_min: 0, enviar: { url: `${url}/v1/lote`, clave_archivo: 'x' } });
    const local = memoria({ conEnvio: true }); const v = crearServicio({ config, almacen: local, claveEnvio: 'envia-f', pedir, reloj });
    const vuelta = async () => { await v.leer(); await v.enviar(); ms += 60_000; };
    await vuelta(); red = false; for (let i = 0; i < 5; i += 1) await vuelta();
    expect(v.salud('f').envio).toMatchObject({ error: 'sin conexión con el servidor' });
    expect(v.salud('f').envio.pendientes).toBeGreaterThan(100);
    red = true; perderRespuesta = true; ms += 20 * 60_000; await vuelta(); ms += 20 * 60_000; await vuelta();
    expect(v.salud('f').envio).toMatchObject({ error: null, pendientes: 0 });
    const cuenta = (a) => a.historia({ finca: 'f', serie: 'e1/t_aire', desde: s(-60), hasta: s(600), paso: 'crudo' }).length;
    expect([cuenta(central), cuenta(local)]).toEqual([8, 8]);
    expect(central.pilas('f').length).toBe(local.pilas('f').length);
  });
});

describe('API', () => {
  const armar = async (papel = 'finca') => {
    const config = validarConfiguracion(papel === 'finca' ? { ...base, claves } : { papel, base: ':memory:', claves }); const almacen = memoria(); const reloj = () => new Date(T0 + 16 * 60_000);
    almacen.guardar([obs(0, 16), obs(0, 9, { finca_id: 'g', serie: 'g1/t_aire' })]);
    return { url: await escuchar(config, almacen, crearServicio({ config, almacen, reloj }), reloj), almacen };
  };
  const tramo = 'desde=2026-06-01T00:00:00Z&hasta=2026-06-02T00:00:00Z';

  it('sin clave, con clave ajena o con otro permiso no entrega nada', async () => {
    const { url } = await armar('central');
    const c = async (r, k, o) => (await pedirCon(url + r, k, o)).status;
    expect([await c('/v1/ahora'), await c('/v1/ahora', 'otra'), await c('/v1/ahora', 'envia-f'), await c('/v1/lote', 'lee-f', { method: 'POST', body: '{}' })]).toEqual([401, 401, 403, 403]);
    expect([await c(`/v1/historia?serie=g1/t_aire&${tramo}`, 'lee-f'), await c(`/v1/historia?serie=g1/t_aire&${tramo}`, 'lee-g')]).toEqual([404, 200]);
    expect([await c('/v1/nada', 'lee-f'), await c('/v1/ahora', 'lee-f', { method: 'POST' }), await c('/vivo')]).toEqual([404, 405, 200]);
    const d = await (await pedirCon(`${url}/v1/ahora`, 'lee-f')).json();
    expect(d.observaciones.map((o) => [o.finca_id, o.valor, o.fresca])).toEqual([['f', 16, false]]); // 16 min: ya no es «ahora»
  });

  it('rechaza fechas y pasos errados', async () => {
    const { url } = await armar(); const c = async (r) => (await pedirCon(url + r, 'lee-f')).status;
    expect([await c('/v1/historia?serie=e1/t_aire'), await c(`/v1/historia?serie=e1/t_aire&paso=mes&${tramo}`), await c('/v1/historia?serie=e1/t_aire&paso=crudo&desde=2026-01-01&hasta=2026-06-01'), await c('/v1/historia?serie=e1/viento_dir&desde=2026-01-01&hasta=2026-06-01')]).toEqual([400, 400, 400, 400]);
    expect(await c('/v1/lote')).toBe(404); // solo el central recibe
  });

  it('al recibir, la finca la dice la clave y lo inválido se cuenta', async () => {
    const { url, almacen } = await armar('central');
    const envia = (b) => pedirCon(`${url}/v1/lote`, 'envia-f', { method: 'POST', body: typeof b === 'string' ? b : JSON.stringify(b) });
    const malas = [obs(3, '9'), obs(3, 9, { unidad: '°F' }), obs(3, 9, { variable: 'toString' }), obs(3, 9, { observada_en: '2030-01-01T00:00:00Z' }), null, obs(3, 9, { serie: 'e1/hr_aire' })];
    expect(await (await envia({ observaciones: [obs(2, 11, { finca_id: 'g' }), obs(4, 99), ...malas] })).json()).toEqual({ nuevas: 2, rechazadas: 6 });
    expect(almacen.ultimas('g')[0].valor).toBe(9);
    expect(almacen.ultimas('f')[0]).toMatchObject({ valor: 99, calidad: { estado: 'malo', reglas: ['rango'] } });
    expect([(await envia('{')).status, (await envia({})).status, (await envia('x'.repeat(2_100_000)).catch(() => ({ status: 413 }))).status]).toEqual([400, 400, 413]);
  });
});

describe('configuración', () => {
  it('no arranca con errores ni envía sin cifrar', () => {
    expect(() => validarConfiguracion(JSON.parse(readFileSync(new URL('../configuracion.ejemplo.json', import.meta.url), 'utf8')))).not.toThrow();
    for (const mal of [{ papel: 'x' }, { finca_id: '' }, { pasarela: 'ftp://a' }, { intervalo_s: 1 }, { instalaciones: undefined }, { claves: [{ sha256: 'clave-en-claro', finca_id: 'f', permiso: 'leer' }] },
      { enviar: { url: 'http://servidor.example/v1/lote', clave_archivo: 'x' } }, { enviar: { url: 'https://servidor.example/v1/lote' } }]) {
      expect(() => validarConfiguracion({ ...base, ...mal }), JSON.stringify(mal)).toThrow('configuración');
    }
  });
});
