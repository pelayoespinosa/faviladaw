#!/usr/bin/env bash
# Copia de seguridad de Favila: la base de datos (MongoDB) y los documentos subidos.
# Se ejecuta en el servidor donde corren los contenedores:
#
#   DESTINO=/ruta/copias ./scripts/copia-seguridad.sh
#
# Genera dos ficheros con la misma marca de fecha, comprueba que se pueden leer y borra
# las copias con más de RETENCION_DIAS días. No para ningún contenedor.
set -euo pipefail

DESTINO="${DESTINO:-./copias}"
RETENCION_DIAS="${RETENCION_DIAS:-14}"
MONGO="${CONTENEDOR_MONGO:-favila-mongo}"
API="${CONTENEDOR_API:-favila-api}"
BASE="${BASE_DE_DATOS:-favila}"
MARCA="$(date +%Y%m%d-%H%M)"

mkdir -p "$DESTINO"
umask 077   # las copias contienen datos personales: solo las lee su propietario

MONGO_ARCHIVO="$DESTINO/mongo-$MARCA.archive.gz"
DOCS_ARCHIVO="$DESTINO/documentos-$MARCA.tgz"

echo "→ Base de datos ($BASE) → $MONGO_ARCHIVO"
docker exec "$MONGO" mongodump --quiet --db "$BASE" --archive --gzip > "$MONGO_ARCHIVO"

echo "→ Documentos subidos → $DOCS_ARCHIVO"
docker exec "$API" tar czf - -C /app/uploads . > "$DOCS_ARCHIVO"

# Comprobación: los dos ficheros deben existir, no estar vacíos y poder leerse
gzip -t "$MONGO_ARCHIVO"
tar tzf "$DOCS_ARCHIVO" > /dev/null
[ -s "$MONGO_ARCHIVO" ] && [ -s "$DOCS_ARCHIVO" ]

# Retención: se conservan las copias de los últimos RETENCION_DIAS días
find "$DESTINO" -maxdepth 1 \( -name 'mongo-*.archive.gz' -o -name 'documentos-*.tgz' \) -mtime "+$RETENCION_DIAS" -delete

echo "Copia correcta: $(du -h "$MONGO_ARCHIVO" | cut -f1) de base de datos y $(du -h "$DOCS_ARCHIVO" | cut -f1) de documentos."
