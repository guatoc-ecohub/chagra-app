# Estación meteorológica

Lector de estaciones de clima propias, sin depender de una marca. **En construcción:** lee una pasarela Ecowitt, guarda el historial y lo entrega por una API. Todavía no tiene pantalla y la aplicación no lo usa.

- `src/contrato.js`: qué es una observación y qué es una instalación.
- `src/ecowitt.js`: traduce la respuesta local de la pasarela, incluida la WS90.
- `src/unidades.js`: convierte según la unidad que llega. Si no la reconoce, no guarda el dato.
- `src/calidad.js`: rango, instalación, acomodo, congelado, salto y atraso.
- `src/calculos.js`: rocío, déficit de presión de vapor, viento a 2 m, dirección promedio y lluvia caída.
- `src/almacen.js`: historial en SQLite. Se guarda todo.
- `src/servicio.js`: lee cada minuto, escribe por tandas y envía lo pendiente.
- `src/api.js`: la API, con una clave por finca.

## Ponerlo a andar

Necesita Node 22, sin instalar nada más. Usa `node:sqlite`, que en esa versión aún figura como experimental.

```sh
cp estacion/configuracion.ejemplo.json mi-estacion.json   # ponga la dirección de su pasarela
node estacion/servidor.js mi-estacion.json
```

El mismo programa tiene dos papeles. **Finca** lee la pasarela, guarda y responde. **Central** recibe lo que envían las fincas. Para enviar, agregue `"enviar": { "url": "https://…/v1/lote", "clave_archivo": "…" }`; por internet solo acepta https. Si se cae la conexión, guarda y completa al volver, sin duplicar.

Cree cada clave al azar y ponga en `claves` solo su huella SHA-256, la finca y el permiso, `leer` o `enviar`:

```sh
openssl rand -hex 32 | tee mi-clave | tr -d '\n' | sha256sum
```

| Ruta | Entrega |
|---|---|
| `GET /v1/ahora` | Lo último de cada variable, y si está fresco |
| `GET /v1/series` | Las series guardadas |
| `GET /v1/historia?serie=&desde=&hasta=&paso=crudo\|hora\|dia` | El historial, con cobertura. Un tramo que falta es un hueco |
| `GET /v1/lluvia?serie=&desde=&hasta=` | Milímetros caídos |
| `GET /v1/salud` | Fallas, pilas y pendientes de envío |
| `POST /v1/lote` | Solo en el central: recibe datos |

Escucha solo en el mismo equipo mientras no cambie `host`. Si lo abre a la red, póngale https por delante.

Si se va la luz, se pueden perder los últimos `tanda_min` minutos (5, si no lo cambia). Quedan como hueco.

## Probar

Para probar sin equipo (las cifras son inventadas):

```sh
node estacion/simulador/pasarela.js 8090 imperial
npx vitest run estacion
```

Una **instalación** es un sensor puesto en un sitio, con altura y fecha. Si lo mueve o le cambia el canal, cierre esa instalación y abra otra: así no se mezclan dos sitios en una misma historia.

Los umbrales de «congelado», «salto» y «acomodo» se configuran. No traen un número de fábrica porque aún no se han medido.

Los códigos de Ecowitt se tomaron de [wittiot](https://pypi.org/project/wittiot/) (MIT). Las fórmulas son de [FAO-56](https://www.fao.org/4/x0490e/x0490e07.htm).
