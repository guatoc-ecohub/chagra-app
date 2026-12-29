/**
 * Historial en un archivo SQLite. Único módulo que conoce la base: `node:sqlite`
 * viene con Node 22 y no se compila nada, pero aún figura como experimental.
 * Se guarda todo. El resumen por hora es una copia derivada, para consultar rápido.
 */
import { DatabaseSync } from 'node:sqlite';
import { direccionPromedio, incrementoLluvia } from './calculos.js';

const ESTADOS = ['ok', 'sospechoso', 'malo'];
const HORA = 3600;
const seg = (iso) => Math.floor(Date.parse(iso) / 1000);
const iso = (s) => new Date(s * 1000).toISOString();
const redondo = (n) => Math.round(n * 1000) / 1000;

const ESQUEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS serie (
  id INTEGER PRIMARY KEY, finca TEXT NOT NULL, clave TEXT NOT NULL, canal TEXT NOT NULL, ambito TEXT,
  variable TEXT NOT NULL, unidad TEXT NOT NULL, altura REAL, fuente TEXT NOT NULL, UNIQUE (finca, clave));
CREATE TABLE IF NOT EXISTS obs (
  serie INTEGER NOT NULL, t INTEGER NOT NULL, v REAL NOT NULL, estado INTEGER NOT NULL, reglas TEXT,
  estimada INTEGER NOT NULL, demora INTEGER NOT NULL, PRIMARY KEY (serie, t)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS hora (
  serie INTEGER NOT NULL, h INTEGER NOT NULL, n INTEGER NOT NULL, dudosos INTEGER NOT NULL,
  min REAL, max REAL, suma REAL NOT NULL, PRIMARY KEY (serie, h)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS pila (
  finca TEXT NOT NULL, canal TEXT NOT NULL, t INTEGER NOT NULL, nivel REAL NOT NULL, escala TEXT NOT NULL,
  baja INTEGER, voltios REAL, PRIMARY KEY (finca, canal)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS pendiente (serie INTEGER NOT NULL, t INTEGER NOT NULL, PRIMARY KEY (serie, t)) WITHOUT ROWID;
`;

/** @param {string} ruta archivo de la base, o ':memory:' */
export function abrirAlmacen(ruta, { conEnvio = false } = {}) {
  const db = new DatabaseSync(ruta);
  db.exec(ESQUEMA);
  const q = Object.fromEntries(Object.entries({
    serie: 'SELECT * FROM serie WHERE finca = ? AND clave = ?',
    series: 'SELECT * FROM serie WHERE finca = ? ORDER BY id',
    crearSerie: 'INSERT INTO serie (finca, clave, canal, ambito, variable, unidad, altura, fuente) VALUES (?,?,?,?,?,?,?,?) RETURNING *',
    obs: 'INSERT INTO obs VALUES (?,?,?,?,?,?,?) ON CONFLICT (serie, t) DO NOTHING',
    hora: `INSERT INTO hora VALUES (?,?,?,?,?,?,?) ON CONFLICT (serie, h) DO UPDATE SET n = n + excluded.n,
      dudosos = dudosos + excluded.dudosos, suma = suma + excluded.suma,
      min = min(ifnull(min, excluded.min), ifnull(excluded.min, min)), max = max(ifnull(max, excluded.max), ifnull(excluded.max, max))`,
    ultima: 'SELECT * FROM obs WHERE serie = ? ORDER BY t DESC LIMIT 1',
    crudo: 'SELECT * FROM obs WHERE serie = ? AND t >= ? AND t < ? ORDER BY t LIMIT ?',
    base: 'SELECT v FROM obs WHERE serie = ? AND t < ? AND estado = 0 ORDER BY t DESC LIMIT 1',
    buenas: 'SELECT t, v FROM obs WHERE serie = ? AND t >= ? AND t < ? AND estado = 0 ORDER BY t',
    horas: 'SELECT * FROM hora WHERE serie = ? AND h >= ? AND h < ? ORDER BY h',
    pila: `INSERT INTO pila VALUES (?,?,?,?,?,?,?) ON CONFLICT (finca, canal) DO UPDATE SET t = excluded.t, nivel = excluded.nivel,
      escala = excluded.escala, baja = excluded.baja, voltios = excluded.voltios WHERE excluded.t >= t`,
    pilas: 'SELECT * FROM pila WHERE finca = ? ORDER BY canal',
    encolar: 'INSERT OR IGNORE INTO pendiente VALUES (?,?)',
    porEnviar: 'SELECT s.*, o.* FROM pendiente p JOIN obs o USING (serie, t) JOIN serie s ON s.id = p.serie ORDER BY p.t LIMIT ?',
    cuantas: 'SELECT count(*) n FROM pendiente',
    enviada: 'DELETE FROM pendiente WHERE serie = ? AND t = ?',
  }).map(([k, sql]) => [k, db.prepare(sql)]));

  const conocidas = new Map();
  const serieDe = (o) => {
    const llave = `${o.finca_id}\n${o.serie}`;
    let s = conocidas.get(llave) ?? q.serie.get(o.finca_id, o.serie);
    s ??= q.crearSerie.get(o.finca_id, o.serie, o.canal, o.ambito, o.variable, o.unidad, o.altura_m, o.fuente);
    conocidas.set(llave, s);
    return s;
  };
  const transaccion = (hacer) => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = hacer(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); conocidas.clear(); throw e; }
  };
  const observacion = (s, o) => ({
    finca_id: s.finca, serie: s.clave, canal: s.canal, ambito: s.ambito, variable: s.variable, valor: o.v, unidad: s.unidad, altura_m: s.altura,
    observada_en: iso(o.t), recibida_en: iso(o.t + o.demora), hora: o.estimada ? 'estimada' : 'sincronizada',
    calidad: { estado: ESTADOS[o.estado], reglas: o.reglas ? o.reglas.split(',') : [] }, fuente: s.fuente,
  });

  return {
    /** Repetir una observación no la duplica: manda la primera. @returns {number} cuántas eran nuevas */
    guardar(observaciones, pilas = [], finca = null) {
      return transaccion(() => {
        let nuevas = 0;
        for (const o of observaciones) {
          const s = serieDe(o); const t = seg(o.observada_en); const estado = ESTADOS.indexOf(o.calidad.estado);
          const r = q.obs.run(s.id, t, o.valor, estado, o.calidad.reglas.join(',') || null, o.hora === 'estimada' ? 1 : 0, Math.max(0, seg(o.recibida_en) - t));
          if (r.changes === 0) continue;
          nuevas += 1;
          const ok = estado === 0; // lo dudoso se guarda, pero no fija mínimos ni medias
          q.hora.run(s.id, t - (t % HORA), ok ? 1 : 0, ok ? 0 : 1, ok ? o.valor : null, ok ? o.valor : null, ok ? o.valor : 0);
          if (conEnvio) q.encolar.run(s.id, t);
        }
        for (const p of pilas) q.pila.run(finca, p.canal, seg(p.observada_en), p.nivel, p.escala, p.baja == null ? null : Number(p.baja), p.voltios);
        return nuevas;
      });
    },

    /** La lectura más reciente de cada canal y variable. */
    ultimas(finca) {
      const porCanal = new Map();
      for (const s of q.series.all(finca)) {
        const o = q.ultima.get(s.id); const k = `${s.canal}/${s.variable}`;
        if (o && !(porCanal.get(k)?.t > o.t)) porCanal.set(k, { t: o.t, dato: observacion(s, o) });
      }
      return [...porCanal.values()].map((x) => x.dato);
    },

    series: (finca) => q.series.all(finca).map((s) => ({ serie: s.clave, canal: s.canal, ambito: s.ambito, variable: s.variable, unidad: s.unidad, altura_m: s.altura })),
    pilas: (finca) => q.pilas.all(finca).map((p) => ({ canal: p.canal, nivel: p.nivel, escala: p.escala, baja: p.baja == null ? null : p.baja === 1, voltios: p.voltios, observada_en: iso(p.t) })),

    /**
     * @param {{ finca: string, serie: string, desde: number, hasta: number, paso: 'crudo' | 'hora' | 'dia', desfase_min?: number, intervalo_s?: number }} c
     *   desde y hasta en segundos; desfase_min es la hora local (Colombia: -300).
     * @returns {null | object[]} null si la serie no es de esa finca. Un tramo sin datos no aparece: es un hueco.
     */
    historia({ finca, serie, desde, hasta, paso, desfase_min = -300, intervalo_s = 60 }) {
      const s = q.serie.get(finca, serie);
      if (!s) return null;
      if (paso === 'crudo') return q.crudo.all(s.id, desde, hasta, 50_000).map((o) => ({ t: iso(o.t), valor: o.v, estado: ESTADOS[o.estado], reglas: o.reglas?.split(',') ?? [] }));
      const largo = paso === 'dia' ? 86_400 : HORA; const corre = desfase_min * 60;
      const inicio = (t) => Math.floor((t + corre) / largo) * largo - corre;
      const tramos = new Map();
      for (const f of q.horas.all(s.id, inicio(desde), hasta)) {
        const k = inicio(f.h); const a = tramos.get(k);
        if (!a) tramos.set(k, { ...f });
        else {
          a.n += f.n; a.dudosos += f.dudosos; a.suma += f.suma;
          if (f.min != null) { a.min = Math.min(a.min ?? f.min, f.min); a.max = Math.max(a.max ?? f.max, f.max); }
        }
      }
      const rumbo = s.variable.startsWith('viento_dir') ? rumbos(s, inicio, inicio(desde), hasta) : null;
      return [...tramos].map(([k, a]) => ({
        t: iso(k), n: a.n, dudosos: a.dudosos, cobertura: Math.min(1, redondo((a.n * intervalo_s) / largo)),
        // Una dirección no tiene mínimo ni media común: 350° y 10° no promedian 180°.
        ...(rumbo ? { media: rumbo.get(k) ?? null } : { min: a.min, max: a.max, media: a.n ? redondo(a.suma / a.n) : null }),
      }));
    },

    /** Lluvia caída entre dos instantes, desde un acumulado. null si no hay con qué comparar. */
    lluvia({ finca, serie, desde, hasta }) {
      const s = q.serie.get(finca, serie);
      if (!s) return null;
      let antes = q.base.get(s.id, desde)?.v ?? null; let mm = null;
      const sumar = (v) => {
        const inc = incrementoLluvia(antes, v);
        if (inc != null) mm = (mm ?? 0) + inc;
        antes = v;
      };
      // Una hora sin reinicio se resuelve con su mínimo y su máximo. El dato crudo solo
      // se lee en las puntas, en la primera y la última hora, y donde el contador bajó.
      const horas = q.horas.all(s.id, desde - (desde % HORA), hasta).filter((f) => f.n > 0);
      horas.forEach((f, i) => {
        const entera = f.h >= desde && f.h + HORA <= hasta && i + 1 < horas.length;
        if (entera && antes != null && f.min >= antes) { sumar(f.min); sumar(f.max); return; }
        for (const { v } of q.buenas.iterate(s.id, Math.max(desde, f.h), Math.min(hasta, f.h + HORA))) sumar(v);
      });
      return { mm: mm == null ? null : redondo(mm) };
    },

    porEnviar: (limite) => q.porEnviar.all(limite).map((f) => observacion(f, f)),
    cuantasPorEnviar: () => q.cuantas.get().n,
    marcarEnviadas: (observaciones) => transaccion(() => { for (const o of observaciones) q.enviada.run(serieDe(o).id, seg(o.observada_en)); }),
    cerrar: () => db.close(),
  };

  function rumbos(s, inicio, desde, hasta) {
    const viento = q.serie.get(s.finca, s.clave.replace(/\/[^/]+$/, '/viento'));
    const grupos = new Map();
    if (!viento) return grupos;
    const velocidad = new Map(q.buenas.all(viento.id, desde, hasta).map((o) => [o.t, o.v]));
    for (const { t, v } of q.buenas.iterate(s.id, desde, hasta)) {
      const k = inicio(t);
      if (!grupos.has(k)) grupos.set(k, []);
      grupos.get(k).push({ direccion: v, velocidad: velocidad.get(t) });
    }
    return new Map([...grupos].map(([k, l]) => [k, direccionPromedio(l)]));
  }
}
