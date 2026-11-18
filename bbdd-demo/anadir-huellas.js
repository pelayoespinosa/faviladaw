// Añade a documentos.json la huella SHA-256 de cada PDF y la registra en cada confirmación
// completa (recibido y conforme), como hace la aplicación al subir y al confirmar un documento.
// Calcula la huella del archivo real de bbdd-demo/documentos. Se puede ejecutar varias veces.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = __dirname;
const ruta = path.join(DIR, 'documentos.json');
const documentos = JSON.parse(fs.readFileSync(ruta, 'utf8'));
const huella = (archivo) => crypto.createHash('sha256').update(fs.readFileSync(path.join(DIR, 'documentos', archivo))).digest('hex');

let confirmaciones = 0;
for (const d of documentos) {
  d.huella_sha256 = huella(d.nombre_archivo_storage);
  for (const c of d.confirmaciones) {
    if (c.recibido && c.conforme) { c.huella_sha256 = d.huella_sha256; confirmaciones++; }
  }
  console.log(`${d.nombre_archivo_storage}  ${d.huella_sha256.slice(0, 16)}…  confirmaciones con huella: ${d.confirmaciones.filter((c) => c.huella_sha256).length}`);
}
fs.writeFileSync(ruta, JSON.stringify(documentos, null, 2) + '\n');
console.log(`\n${documentos.length} documentos con huella y ${confirmaciones} confirmaciones con huella`);
