/** Pasarela simulada, para probar sin equipo: `node estacion/simulador/pasarela.js [puerto] [metrico|imperial]`. */
import process from 'node:process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export async function crearPasarela(unidades = 'imperial') {
  if (!['metrico', 'imperial'].includes(unidades)) throw new Error('unidades: metrico o imperial');
  const cuerpo = await readFile(new URL(`../tests/fixtures/ecowitt-${unidades}.json`, import.meta.url), 'utf8');
  return createServer((req, res) => {
    const ok = req.method === 'GET' && req.url === '/get_livedata_info';
    res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' });
    res.end(ok ? cuerpo : '{}');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const puerto = Number(process.argv[2] ?? 8090);
  (await crearPasarela(process.argv[3])).listen(puerto, '127.0.0.1', () => process.stdout.write(`Pasarela simulada en http://127.0.0.1:${puerto}/get_livedata_info\n`));
}
