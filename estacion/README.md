# Estación meteorológica

Lector de estaciones de clima propias, sin depender de una marca. **En construcción:** por ahora traduce lo que entrega una pasarela Ecowitt y revisa su calidad. Todavía no guarda datos ni tiene pantalla, y la aplicación no lo usa.

- `src/contrato.js`: qué es una observación y qué es una instalación.
- `src/ecowitt.js`: traduce la respuesta local de la pasarela, incluida la WS90.
- `src/unidades.js`: convierte según la unidad que llega. Si no la reconoce, no guarda el dato.
- `src/calidad.js`: rango, instalación, acomodo, congelado, salto y atraso.
- `src/calculos.js`: rocío, déficit de presión de vapor, viento a 2 m, dirección promedio y lluvia caída.

Para probar sin equipo (las cifras son inventadas):

```sh
node estacion/simulador/pasarela.js 8090 imperial
npx vitest run estacion
```

Una **instalación** es un sensor puesto en un sitio, con altura y fecha. Si lo mueve o le cambia el canal, cierre esa instalación y abra otra: así no se mezclan dos sitios en una misma historia.

Los umbrales de «congelado», «salto» y «acomodo» se configuran. No traen un número de fábrica porque aún no se han medido.

Los códigos de Ecowitt se tomaron de [wittiot](https://pypi.org/project/wittiot/) (MIT). Las fórmulas son de [FAO-56](https://www.fao.org/4/x0490e/x0490e07.htm).
