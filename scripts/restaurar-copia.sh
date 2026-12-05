#!/usr/bin/env bash
# Restaura una copia hecha con copia-seguridad.sh.
#
#   ./scripts/restaurar-copia.sh mongo-AAAAMMDD-HHMM.archive.gz documentos-AAAAMMDD-HHMM.tgz
#
# Sustituye la base de datos y los documentos actuales por los de la copia, así que pide
# confirmación. Con BASE_DESTINO=favila_prueba restaura la base en otra base de datos para
# comprobar una copia sin tocar la real (en ese caso no se restauran los documentos).
set -euo pipefail

[ "$#" -eq 2 ] || { echo "Uso: $0 <copia-mongo.archive.gz> <copia-documentos.tgz>" >&2; exit 1; }
MONGO_ARCHIVO="$1"
DOCS_ARCHIVO="$2"
MONGO="${CONTENEDOR_MONGO:-favila-mongo}"
API="${CONTENEDOR_API:-favila-api}"
BASE="${BASE_DE_DATOS:-favila}"
BASE_DESTINO="${BASE_DESTINO:-$BASE}"

[ -f "$MONGO_ARCHIVO" ] && [ -f "$DOCS_ARCHIVO" ] || { echo "No encuentro los ficheros de la copia." >&2; exit 1; }
gzip -t "$MONGO_ARCHIVO"
tar tzf "$DOCS_ARCHIVO" > /dev/null

if [ "$BASE_DESTINO" = "$BASE" ]; then
  echo "Se va a SUSTITUIR la base de datos '$BASE' y los documentos por esta copia."
  read -r -p "Escribe 'restaurar' para continuar: " respuesta
  [ "$respuesta" = "restaurar" ] || { echo "Cancelado."; exit 1; }

  echo "→ Base de datos"
  docker exec -i "$MONGO" mongorestore --quiet --archive --gzip --drop --nsInclude="$BASE.*" < "$MONGO_ARCHIVO"
  echo "→ Documentos"
  docker exec -u root "$API" sh -c 'find /app/uploads -mindepth 1 -delete'
  docker exec -i -u root "$API" tar xzf - -C /app/uploads < "$DOCS_ARCHIVO"
  docker exec -u root "$API" chown -R node:node /app/uploads
else
  echo "→ Base de datos de prueba '$BASE_DESTINO' (no se tocan la base real ni los documentos)"
  docker exec -i "$MONGO" mongorestore --quiet --archive --gzip --drop \
    --nsFrom="$BASE.*" --nsTo="$BASE_DESTINO.*" < "$MONGO_ARCHIVO"
fi
echo "Restauración terminada."
