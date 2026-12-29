// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { direccionPromedio, dpv, incrementoLluvia, puntoRocio, vientoA2m } from '../src/calculos.js';
import { atrasado, congelado, evaluarLectura, salto } from '../src/calidad.js';

describe('cálculos', () => {
  it('rocío y DPV', () => {
    expect(puntoRocio(20, 100)).toBeCloseTo(20, 6);
    expect(puntoRocio(14, 82)).toBeCloseTo(10.98, 1);
    expect(dpv(14, 82)).toBeCloseTo(0.288, 3);
    expect([puntoRocio(14, 0), puntoRocio(null, 80), dpv(14, undefined)]).toEqual([null, null, null]);
  });
  it('viento a 2 m: el ejemplo de FAO-56', () => {
    expect(vientoA2m(3.2, 10)).toBeCloseTo(2.4, 1);
    expect([vientoA2m(3, 2), vientoA2m(3, 0)]).toEqual([3, null]);
  });
  it('dirección promedio circular', () => {
    const d = (...v) => direccionPromedio(v.map(([direccion, velocidad]) => ({ direccion, velocidad })));
    expect(d([350, 5], [10, 5])).toBe(0);
    expect(d([80, 5], [100, 5])).toBe(90);
    expect([d([90, 0]), d(), d([0, 5], [180, 5])]).toEqual([null, null, null]);
    expect(d([350, 5], [120, 0])).toBe(350);
  });
  it('lluvia: suma, corte, cambio de día y reinicio', () => {
    const total = (v) => v.slice(1).reduce((s, x, i) => s + incrementoLluvia(v[i], x), 0);
    expect(total([10, 10.2, 11])).toBeCloseTo(1);
    expect(total([10, 14])).toBe(4); // corte: lo caído mientras tanto no se pierde
    expect(total([4.8, 5, 0, 0.3])).toBeCloseTo(0.5); // medianoche
    expect(incrementoLluvia(254, 0.4)).toBe(0.4);
    expect([incrementoLluvia(null, 3), incrementoLluvia(3, null)]).toEqual([null, null]);
  });
});

describe('calidad', () => {
  const inst = { desde: '2026-01-01T00:00:00Z', acomodo_min: 30 };
  const t0 = Date.parse(inst.desde);
  it('rango y acomodo', () => {
    expect(evaluarLectura('t_aire', 99, inst, t0 + 9e6).estado).toBe('malo');
    expect(evaluarLectura('t_aire', 14, inst, t0 + 29 * 60_000)).toEqual({ estado: 'sospechoso', reglas: ['acomodo'] });
    expect(evaluarLectura('t_aire', 14, inst, t0 + 30 * 60_000).estado).toBe('ok');
  });
  it('dos horas de viento en 0 no son una falla', () => {
    const cero = Array(120).fill(0); const cambia = cero.map((_, i) => i);
    expect(congelado('viento', cero, cambia, 30)).toBe(false);
    expect(congelado('hr_aire', Array(120).fill(99), cambia, 30)).toBe(true);
    expect(congelado('hr_aire', Array(120).fill(99), Array(120).fill(14), 30)).toBe(false);
    expect(congelado('hr_aire', Array(120).fill(99), cambia, null)).toBe(false);
  });
  it('salto y atraso', () => {
    expect(salto({ ms: 0, valor: 10 }, { ms: 60_000, valor: 20 }, 5)).toBe(true);
    expect(salto({ ms: 0, valor: 10 }, { ms: 600_000, valor: 20 }, 5)).toBe(false);
    expect(salto(null, { ms: 0, valor: 1 }, 5)).toBe(false);
    expect([atrasado(0, 900_000, 15), atrasado(0, 900_001, 15), atrasado(NaN, 0, 15)]).toEqual([false, true, true]);
  });
});
