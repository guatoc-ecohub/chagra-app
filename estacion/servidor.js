/** Arranque: `node estacion/servidor.js <configuracion.json>` */
import process from 'node:process';
import { readFileSync } from 'node:fs';
import { leerConfiguracion } from './src/configuracion.js';
import { abrirAlmacen } from './src/almacen.js';
import { crearServicio } from './src/servicio.js';
import { crearApi } from './src/api.js';

const config = leerConfiguracion(process.argv[2] ?? process.env.ESTACION_CONFIG);
const almacen = abrirAlmacen(config.base, { conEnvio: Boolean(config.enviar) });
const claveEnvio = config.enviar ? readFileSync(config.enviar.clave_archivo, 'utf8').trim() : null;
const servicio = crearServicio({ config, almacen, claveEnvio });
const api = crearApi({ config, almacen, servicio });
let reloj; let parando = false;

async function ciclo() {
  const inicio = Date.now();
  try { await servicio.leer(); await servicio.enviar(); } catch (e) { console.error('estación:', e.message); }
  if (!parando) reloj = setTimeout(ciclo, Math.max(1000, config.intervalo_s * 1000 - (Date.now() - inicio)));
}

function parar() {
  if (parando) return;
  parando = true;
  clearTimeout(reloj);
  servicio.volcar(); // lo que aún estaba en memoria
  api.close(() => { almacen.cerrar(); process.exit(0); });
  api.closeAllConnections();
}
process.on('SIGTERM', parar);
process.on('SIGINT', parar);

api.listen(config.puerto, config.host, () => process.stdout.write(`Estación (${config.papel}) en el puerto ${config.puerto}\n`));
if (config.papel === 'finca') ciclo();
