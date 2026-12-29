// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { leerEcowitt } from '../src/ecowitt.js';
import { validarInstalaciones } from '../src/contrato.js';
import { crearPasarela } from '../simulador/pasarela.js';

const muestra = (u) => JSON.parse(readFileSync(new URL(`./fixtures/ecowitt-${u}.json`, import.meta.url), 'utf8'));
const desde = '2026-01-01T00:00:00Z';
const instalaciones = [
  { id: 'e1', canal: 'estacion', ambito: 'exterior', altura_m: 2, desde },
  { id: 'p1', canal: 'pasarela', ambito: 'exterior', altura_m: 1, desde }, // mal puesto a propósito
  { id: 'a1', canal: 'aire:1', ambito: 'invernadero:a', altura_m: 1.2, desde },
  { id: 'h1', canal: 'hoja:1', ambito: 'invernadero:a', altura_m: 0.6, desde },
];
const op = { finca_id: 'f', instalaciones, ahora: new Date('2026-06-01T12:00:00Z') };
const leer = (d, o = {}) => leerEcowitt(d, { ...op, ...o });
const valor = (r, serie) => r.observaciones.find((x) => x.serie === serie)?.valor;

describe('lector Ecowitt', () => {
  it('lee todas las variables de la estación, con su unidad', () => {
    const r = leer(muestra('metrico'));
    const e = Object.fromEntries(r.observaciones.filter((x) => x.canal === 'estacion').map((x) => [x.variable, [x.valor, x.unidad]]));
    expect(e).toEqual({
      t_aire: [14, '°C'], hr_aire: [82, '%'], sensacion: [14, '°C'], dpv: [0.288, 'kPa'], punto_rocio: [11, '°C'],
      viento: [8, 'km/h'], rafaga: [15, 'km/h'], viento_max_dia: [24, 'km/h'], radiacion: [310.5, 'W/m²'], uv: [3, 'índice'],
      viento_dir: [350, '°'], viento_dir_10min: [10, '°'], llueve: [1, 'sí/no'], lluvia_evento: [5.1, 'mm'],
      lluvia_intensidad: [2.5, 'mm/h'], lluvia_24h: [7.6, 'mm'], lluvia_dia: [5.1, 'mm'], lluvia_semana: [12.7, 'mm'],
      lluvia_mes: [50.8, 'mm'], lluvia_anio: [254, 'mm'],
    });
    expect(r.ignorados).toEqual({});
  });

  it('da lo mismo en unidades métricas o imperiales, salvo el redondeo de origen', () => {
    const m = leer(muestra('metrico')).observaciones; const i = leer(muestra('imperial')).observaciones;
    expect(i.map((x) => x.serie)).toEqual(m.map((x) => x.serie));
    i.forEach((x, k) => expect(Math.abs(x.valor - m[k].valor), x.serie).toBeLessThanOrEqual(x.unidad === 'hPa' ? 0.2 : 0.06));
  });

  it('un campo sin dato no se guarda, y no aparece como 0', () => {
    expect(leer(muestra('metrico')).observaciones.filter((x) => x.canal === 'aire:2')).toEqual([]);
  });

  it('cuenta lo desconocido sin tumbar la lectura', () => {
    const d = muestra('metrico');
    d.common_list.push({ id: '0xFF', val: '1' }, { id: 'toString', val: '1' }); d.ch_nuevo = []; d.common_list[0].unit = 'K';
    const r = leer(d);
    expect(r.ignorados).toEqual({ 'codigo:common_list:0xFF': 1, 'codigo:common_list:toString': 1, 'bloque:ch_nuevo': 1, 'unidad:t_aire:k': 1 });
    expect(valor(r, 'e1/t_aire')).toBeUndefined();
    expect(valor(r, 'e1/hr_aire')).toBe(82);
  });

  it.each([null, 'x', [], {}, { common_list: 'x', wh25: [null] }])('soporta una respuesta dañada: %j', (d) => {
    expect(leer(d).observaciones).toEqual([]);
  });

  it('el aire de la pasarela y del invernadero nunca queda como exterior', () => {
    const fuera = leer(muestra('metrico')).observaciones.filter((x) => x.ambito === 'exterior' && x.variable === 't_aire');
    expect(fuera.map((x) => x.valor)).toEqual([14]);
  });

  it('mover un sensor abre otra serie', () => {
    const dos = [{ ...instalaciones[2], hasta: '2026-05-01T00:00:00Z' }, { ...instalaciones[2], id: 'a2', ambito: 'lote:x', desde: '2026-05-01T00:00:00Z' }];
    const en = (f) => leer(muestra('metrico'), { instalaciones: dos, ahora: new Date(f) }).observaciones.find((x) => x.canal === 'aire:1').serie;
    expect([en('2026-04-30T23:59:00Z'), en('2026-05-01T00:00:00Z')]).toEqual(['a1/t_aire', 'a2/t_aire']);
  });

  it('sin instalación declarada, el dato queda sospechoso', () => {
    const o = leer(muestra('metrico'), { instalaciones: [] }).observaciones[0];
    expect([o.calidad, o.ambito, o.serie]).toEqual([{ estado: 'sospechoso', reglas: ['instalacion'] }, null, 'sin-instalar:estacion/t_aire']);
  });

  it('la pila 0 del sensor de aire es normal', () => {
    const p = leer(muestra('metrico')).pilas;
    expect(p.map((x) => [x.canal, x.nivel, x.baja])).toEqual([['estacion', 5, null], ['aire:1', 0, false], ['aire:2', 1, true], ['hoja:1', 5, null]]);
  });

  it('rechaza instalaciones mal escritas o encimadas', () => {
    expect(() => validarInstalaciones(instalaciones)).not.toThrow();
    for (const mal of [{ altura_m: undefined }, { ambito: 'techo' }, { desde: 'ayer' }, { hasta: '2025-01-01T00:00:00Z' }]) {
      expect(() => validarInstalaciones([{ ...instalaciones[0], ...mal }])).toThrow();
    }
    expect(() => validarInstalaciones([instalaciones[0], { ...instalaciones[0], id: 'e2', desde: '2026-02-01T00:00:00Z' }])).toThrow('dos instalaciones');
  });
});

describe('pasarela simulada', () => {
  let servidor;
  afterAll(() => servidor?.close());
  it('responde la lectura y nada más', async () => {
    servidor = await crearPasarela('imperial');
    await new Promise((ok) => { servidor.listen(0, '127.0.0.1', ok); });
    const base = `http://127.0.0.1:${servidor.address().port}`;
    expect(leer(await (await fetch(`${base}/get_livedata_info`)).json()).observaciones.length).toBeGreaterThan(20);
    expect((await fetch(`${base}/get_network_info`)).status).toBe(404);
  });
});
