Proyecto 2ºDAW 
FAVILA - Gestor de empleados, clientes y fichajes por geolocalizacion.

## Origen y autorización

Favila es el Trabajo Fin de Grado de Pelayo Espinosa Tavira (DAW, curso 2026/2027).
Parte del portal de empleados que el autor desarrolló para Limpiezas Loló S.L.; en la
memoria del proyecto se detalla qué módulos son previos, cuáles se han modificado y
cuáles son nuevos.

La empresa autoriza el uso y la publicación de este código con fines académicos, con
la condición de que no se comercialice. Por eso el repositorio se distribuye con una
licencia no comercial (ver `LICENSE`).

## Despliegue con Docker

El servidor se compone de dos contenedores (`api` y `mongo`) definidos en
`docker-compose.yml`. El `Dockerfile` compila el cliente dentro de la propia imagen, así que
no hace falta Node en el servidor. MongoDB solo está en una red interna, sin puertos
publicados, y la API se publica a través de un proxy inverso (nginx-proxy) con la ruta
`/faviladaw`.

### Requisitos

- Un servidor Linux con 1 CPU, 1 GB de RAM y 5 GB de disco libre. Con la demo cargada
  (6.600 fichajes) los contenedores usan unos 60 MB (API) y 240 MB (MongoDB) de memoria;
  las imágenes ocupan unos 1,7 GB y los datos, unos 0,5 GB.
- Docker con el plugin Compose.
- Un dominio apuntando al servidor y los puertos 80 y 443 abiertos.
- nginx-proxy en marcha y una red Docker compartida con él. Por defecto se llama `proxy`
  (`docker network create proxy` si todavía no existe); si la tuya se llama de otra forma,
  indícala en `RED_PROXY`.
- HTTPS: el certificado lo gestiona acme-companion. Si ya lo pide otro contenedor del mismo
  dominio, no hay que hacer nada; si no, descomenta `LETSENCRYPT_HOST` en `docker-compose.yml`.

### Pasos

1. Copiar `.env.example` a `.env` y rellenar, como mínimo:
   - `JWT_SECRET`: una cadena larga y aleatoria.
   - `DOMINIO`: el dominio público; admite varios separados por comas
     (por ejemplo `pelayoespinosa.com,www.pelayoespinosa.com`).
   - `RED_PROXY`: el nombre de la red del proxy, si no es `proxy`.
2. Construir y levantar los contenedores:
   ```bash
   docker compose up -d --build
   ```
3. (Opcional) Cargar los datos de demostración, que ya van dentro de la imagen.
   **Borra** las colecciones que carga, así que solo en una base de pruebas:
   ```bash
   docker compose run --rm api node bbdd-demo/importar.js
   ```

La aplicación queda en `https://<DOMINIO>/faviladaw`. Los documentos subidos se guardan en
el volumen `uploads` y la base de datos en el volumen `mongo-datos`. La imagen incluye un
comprobador de salud (`docker compose ps` muestra `healthy` cuando responde).

## Copias de seguridad y restauración

Lo que no se puede volver a generar son la base de datos y los documentos subidos. Los dos
scripts de `scripts/` se ejecutan en el servidor, sin parar los contenedores:

```bash
DESTINO=/ruta/copias ./scripts/copia-seguridad.sh
```

Crea `mongo-AAAAMMDD-HHMM.archive.gz` (volcado de MongoDB) y `documentos-AAAAMMDD-HHMM.tgz`
(carpeta de documentos), comprueba que se pueden leer y borra las copias de más de
`RETENCION_DIAS` días (14 por defecto). Los ficheros solo los puede leer su propietario,
porque contienen datos personales. Para hacerla cada día a las 4:00:

```cron
0 4 * * * cd /ruta/favila && DESTINO=/ruta/copias ./scripts/copia-seguridad.sh >> /ruta/copias/copia.log 2>&1
```

Conviene guardar también una copia fuera del servidor (otro disco o equipo).

Para restaurar una copia:

```bash
./scripts/restaurar-copia.sh copias/mongo-AAAAMMDD-HHMM.archive.gz copias/documentos-AAAAMMDD-HHMM.tgz
```

Sustituye la base de datos y los documentos actuales, así que pide escribir `restaurar`.
Para comprobar una copia sin tocar nada, `BASE_DESTINO=favila_prueba` restaura solo la base
de datos en otra base (bórrala después con `db.dropDatabase()` desde `mongosh`).

Si el servidor se pierde por completo: instalar Docker, copiar el proyecto y su `.env`,
`docker compose up -d --build`, y restaurar la última copia con el script anterior.

## Datos de demostración

Los datos de `bbdd-demo/` son **ficticios**: empleados, DNI, NIF, teléfonos, correos,
direcciones, clientes, fichajes, ubicaciones, documentos y direcciones IP (rango de
documentación `203.0.113.x`) están inventados. Nada procede de la base de datos real de
Limpiezas Loló S.L.; solo se reutiliza la estructura de los modelos. Las contraseñas de las
cuentas de demostración son públicas (están en `bbdd-demo/README.md`): no deben usarse en
un servidor accesible desde Internet con datos reales. Los fichajes de demostración
incluyen unos pocos casos de ejemplo de ubicación sin confirmar, fuera de zona y con
sospecha de ubicación falsa, para poder ver cómo se muestran.

## Validación de la ubicación del fichaje

Al fichar entrada o salida, el servidor compara la ubicación del empleado con la del
cliente donde le toca trabajar hoy y guarda el resultado en el propio fichaje
(`validacion`). **Nunca bloquea el fichaje**: lo marca para que una persona lo revise
(registro de jornada, art. 34.9 del Estatuto de los Trabajadores; geolocalización laboral,
art. 90 de la LOPDGDD; sin decisiones automatizadas, art. 22 del RGPD).

### Estados

| Estado | Cuándo |
|---|---|
| `dentro` | La distancia al cliente es menor o igual que su radio. |
| `dudoso` | No se puede afirmar ni negar: la precisión del GPS es mala (más de 100 m, ausente o no válida) o la distancia cae dentro del margen de error (radio + precisión). |
| `fuera` | La distancia supera el radio más la precisión. |
| `sin_referencia` | No hay con qué comparar: no hay turno hoy, el turno es de furgoneta o el cliente no tiene coordenadas. El motivo queda guardado. |

El radio por defecto es de 150 m. Cada cliente puede tener el suyo (`radio_validacion_m`,
entre 20 y 1000 m), que solo edita un administrador desde la gestión de clientes.

### Qué turnos cuentan

- «Hoy» se calcula en hora de Madrid (`Europe/Madrid`), no en la del servidor.
- Se usan los turnos de hoy del empleado, incluidos los de otra persona a la que cubre ese
  día (coberturas). Si hay varios clientes, se toma el más favorable (dentro, luego
  dudoso, luego fuera).
- Un cliente sin coordenadas no se puede validar. La gestión de clientes lo avisa y permite
  filtrarlos.

### Sospecha de ubicación falsa

Una web no puede saber si el móvil usa una ubicación simulada, así que solo hay indicios.
Cada fichaje guarda además un nivel (`ninguna`, `baja` o `alta`) y sus motivos:

| Señal | Se activa cuando |
|---|---|
| `viaje_imposible` | Entre el fichaje anterior y este habría que ir a más de 150 km/h (restando la precisión de ambos puntos y solo si hay más de 1 km). Siempre es sospecha alta. |
| `posicion_antigua` | La marca de tiempo de la posición difiere más de 60 s de la hora del servidor. |
| `coordenadas_identicas` | Las mismas coordenadas, a seis decimales, que en alguno de los 3 puntos anteriores, con precisión inferior a 100 m. |
| `precision_artificial` | Precisión de 0 o 1 m, o exactamente la misma (menos de 10 m) en los 3 puntos anteriores y en este. |

Una señal da sospecha baja; dos o más, o un viaje imposible, sospecha alta.

### Quién ve qué

- El empleado ve en «Fichar» y en «Mis fichajes» el estado de su ubicación. **No ve la
  sospecha**: el servidor la quita de sus respuestas.
- Administración, encargados y gestoría ven la sospecha, pueden filtrar los fichajes fuera
  de zona o sospechosos y consultar un resumen mensual en la ficha del empleado.
- Administración y encargados pueden **justificar** una incidencia con un motivo. El fichaje
  no se modifica: la incidencia sigue constando y se añade la justificación.

### Pruebas

```bash
npm test
```

Ejecuta los tests con el ejecutor integrado de Node (`node:test`), sin dependencias
adicionales ni base de datos: las rutas se prueban con Express y modelos simulados.
