import { execFileSync } from 'node:child_process';
import { leerEcowitt } from './ecowitt.js';

const MAX_ESPERA_MS = 15 * 60_000;
/** ¿El sistema ya puso el reloj en hora? Vale con chrony o timesyncd. Si no se puede saber, no se da por bueno. */
export function relojEnHora(ejecutar = execFileSync) {
  try {
    return ejecutar('timedatectl', ['show', '-p', 'NTPSynchronized', '--value'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'yes';
  } catch { return false; }
}

/** Lee la pasarela, guarda por tandas y envía lo pendiente. Los relojes los pone quien lo arranca. */
export function crearServicio({ config, almacen, claveEnvio = null, pedir = fetch, reloj = () => new Date(), enHora = config.hora_confiable ? () => true : () => relojEnHora() }) {
  let espera = []; let pilas = []; let ultimaTanda = reloj().getTime();
  const estado = { ultima_lectura: null, fallas_seguidas: 0, error: null, ignorados: {}, envio: { ultimo: null, error: null, fallas_seguidas: 0, proximo_ms: 0 } };

  const volcar = () => {
    if (espera.length || pilas.length) almacen.guardar(espera, pilas, config.finca_id);
    espera = []; pilas = []; ultimaTanda = reloj().getTime();
  };

  return {
    volcar,

    async leer() {
      const ahora = reloj();
      try {
        const r = await pedir(new URL('/get_livedata_info', config.pasarela), { signal: AbortSignal.timeout(8000), redirect: 'error' });
        if (!r.ok) throw new Error(`respuesta ${r.status}`);
        const leido = leerEcowitt(await r.json(), { finca_id: config.finca_id, instalaciones: config.instalaciones, ahora, hora: enHora() ? 'sincronizada' : 'estimada' });
        if (!leido.observaciones.length) throw new Error('respuesta sin datos');
        espera.push(...leido.observaciones);
        pilas = leido.pilas.map((p) => ({ ...p, observada_en: ahora.toISOString() }));
        Object.assign(estado, { ultima_lectura: ahora.toISOString(), fallas_seguidas: 0, error: null, ignorados: leido.ignorados });
      } catch (e) {
        // Sin la dirección de la pasarela: esto sale por la API.
        estado.fallas_seguidas += 1;
        estado.error = /^respuesta/.test(e.message) ? e.message : 'la pasarela no responde';
      }
      if (ahora.getTime() - ultimaTanda >= config.tanda_min * 60_000) volcar();
    },

    /** Envía lo pendiente. Si falla, espera el doble cada vez, hasta 15 minutos. */
    async enviar() {
      const e = estado.envio;
      if (!config.enviar || reloj().getTime() < e.proximo_ms) return;
      try {
        for (;;) {
          const lote = almacen.porEnviar(1000);
          if (!lote.length) break;
          const r = await pedir(config.enviar.url, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
            headers: { 'content-type': 'application/json', authorization: `Bearer ${claveEnvio}` },
            body: JSON.stringify({ observaciones: lote, pilas: almacen.pilas(config.finca_id) }),
          });
          if (!r.ok) throw new Error(`respuesta ${r.status}`);
          almacen.marcarEnviadas(lote);
          e.ultimo = reloj().toISOString();
        }
        Object.assign(e, { error: null, fallas_seguidas: 0, proximo_ms: 0 });
      } catch (x) {
        e.fallas_seguidas += 1;
        e.error = /^respuesta/.test(x.message) ? x.message : 'sin conexión con el servidor';
        e.proximo_ms = reloj().getTime() + Math.min(MAX_ESPERA_MS, 30_000 * 2 ** (e.fallas_seguidas - 1));
      }
    },

    /** Lo último de cada variable, contando lo que aún no se ha escrito en disco. */
    ahora(finca) {
      const m = new Map(almacen.ultimas(finca).map((o) => [`${o.canal}/${o.variable}`, o]));
      for (const o of espera) if (o.finca_id === finca) m.set(`${o.canal}/${o.variable}`, o);
      return [...m.values()];
    },

    salud(finca) {
      const comun = { papel: config.papel, pilas: almacen.pilas(finca) };
      if (config.papel === 'central') return comun;
      const { proximo_ms: _, ...envio } = estado.envio;
      return { ...comun, ...estado, envio: config.enviar ? { ...envio, pendientes: almacen.cuantasPorEnviar() } : null };
    },
  };
}
