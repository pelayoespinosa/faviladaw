// Amplía fichajes.json con los fichajes posteriores a los ya generados, hasta una fecha
// final (por defecto el 7 de diciembre de 2026), siguiendo las mismas reglas que el resto de
// la demo: turnos semanales, ausencias y coberturas. Casi todos quedan cerrados.
// Además reparte un ejemplo de cada casuística de ubicación: sin confirmar, fuera de zona,
// cada tipo de sospecha, combinaciones, sin referencia con cada motivo, fichajes justificados,
// añadidos a mano, corregidos, anulados y abiertos.
// No necesita MongoDB. Si ya hay fichajes hasta la fecha final, no hace nada.
//
//   node bbdd-demo/generar-fichajes-recientes.js [AAAA-MM-DD]
//
// Para que un cliente aparezca sin coordenadas (caso cliente_sin_coordenadas) se le quitan las
// coordenadas a un cliente de la demo, como si su dirección se hubiera cambiado y estuviera
// pendiente de geocodificar. Los fichajes normales se evalúan sin historial por la misma razón
// que en anadir-validacion.js: el generador encadena turnos lejanos con huecos de pocos minutos.
process.env.TZ = 'Europe/Madrid';
const fs = require('fs');
const path = require('path');
const { validarUbicacion } = require('../src/utils/validacionUbicacion');
const { deteccionUbicacionFalsa } = require('../src/utils/deteccionUbicacionFalsa');
const { haversineKm } = require('../src/utils/geo');

const DIR = __dirname;
const leer = (n) => JSON.parse(fs.readFileSync(path.join(DIR, n), 'utf8'));
const escribir = (n, d) => fs.writeFileSync(path.join(DIR, n), JSON.stringify(d, null, 2) + '\n');

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20261117);
const entre = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const elige = (arr) => arr[Math.floor(rnd() * arr.length)];
const idDe = (x) => (x && x.$oid) || x;
const F = (d) => ({ $date: new Date(d).toISOString() });
const DIAS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const pad = (n) => String(n).padStart(2, '0');
const claveFecha = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
const sumaDias = (d, n) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; };
const minutos = (hhmm) => parseInt(hhmm.slice(0, 2), 10) * 60 + parseInt(hhmm.slice(3), 10);
const aFecha = (f, min) => new Date(f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate(), Math.floor(min / 60), Math.round(min % 60));
const M_POR_GRADO = 111000;

const FIN = process.argv[2] || '2026-12-07';
const fechaFin = new Date(`${FIN}T00:00:00Z`);

const empleados = leer('empleados.json');
const usuarios = leer('usuarios.json');
const clientes = leer('clientes.json');
const turnos = leer('turnos.json');
const ausencias = leer('ausencias.json');
const coberturas = leer('coberturas.json');
const fichajes = leer('fichajes.json');
const admin = usuarios.find((u) => u.rol === 'admin');
const clienteDe = Object.fromEntries(clientes.map((c) => [idDe(c._id), c]));

const ultimo = fichajes.map((f) => new Date(f.entrada.fecha_hora.$date)).sort((a, b) => b - a)[0];
const inicio = sumaDias(utc(ultimo.getUTCFullYear(), ultimo.getUTCMonth() + 1, ultimo.getUTCDate()), 1);
if (inicio > fechaFin) { console.log(`ya hay fichajes hasta ${FIN}: no se cambia nada`); process.exit(0); }

// ---- dispositivo e IP de cada empleado: se reutilizan los que ya tenía ----
const UA = [
  'Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 13; Redmi Note 12) AppleWebKit/537.36 Chrome/125.0 Mobile Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 12; moto g31) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36',
];
const confDe = {};
fichajes.forEach((f) => { const c = f.entrada.confirmacion; if (c && !confDe[idDe(f.empleado)]) confDe[idDe(f.empleado)] = c; });
const confirmacion = (id) => (confDe[id] ||= { dispositivo: elige(UA), ip: '203.0.113.' + entre(2, 250) });

// ---- ausencias y coberturas ----
const propias = {};
ausencias.forEach((a) => {
  const id = idDe(a.empleado);
  const ini = new Date(a.fecha_inicio.$date);
  const fin = a.fecha_fin && a.fecha_fin.$date ? new Date(a.fecha_fin.$date) : new Date('2099-01-01');
  (propias[id] ||= []).push({ ini, fin });
});
const ausente = (id, fecha) => (propias[id] || []).some((a) => fecha >= a.ini && fecha <= a.fin);
const cubreEn = {};
coberturas.forEach((c) => { (cubreEn[idDe(c.empleado_cubre)] ||= new Set()).add(c.fecha.$date.slice(0, 10)); });
const cobDe = {};
coberturas.forEach((c) => { cobDe[`${idDe(c.turno)}|${c.fecha.$date.slice(0, 10)}`] = c; });
const oficina = empleados.filter((e) => ['encargado', 'administrativo'].includes(e.rol));
const COCHERA = { lat: 43.3995, lng: -5.8285 };

// ---- un cliente pierde sus coordenadas (para el caso cliente_sin_coordenadas) ----
const turnosPorCliente = {};
turnos.filter((t) => t.frecuencia === 'semanal' && t.cliente && (t.dias_semana || []).length >= 2)
  .forEach((t) => { (turnosPorCliente[idDe(t.cliente)] ||= []).push(t); });
const sinCoordenadas = Object.keys(turnosPorCliente).sort()[Math.floor(Object.keys(turnosPorCliente).length / 3)];
const coordenadasOriginales = { lat: clienteDe[sinCoordenadas].lat, lng: clienteDe[sinCoordenadas].lng };

// ---- generación de los fichajes normales ----
// los identificadores nuevos continúan a partir del mayor que ya existe, para no pisar fichajes anteriores
let contador = Math.max(0x1700, ...fichajes.map((f) => parseInt(idDe(f._id).slice(2), 16)));
const oid = () => ({ $oid: 'f7' + (++contador).toString(16).padStart(22, '0') });
const punto = (lat, lng, fecha, maxM) => {
  const ang = rnd() * Math.PI * 2, dist = 8 + rnd() * maxM;
  return {
    fecha_hora: F(fecha),
    lat: +(lat + Math.sin(ang) * dist / M_POR_GRADO).toFixed(6),
    lng: +(lng + Math.cos(ang) * dist / M_POR_GRADO * 1.35).toFixed(6),
    precision: Math.round(6 + rnd() * 28),
  };
};

const nuevos = [];
const trabajos = [];
for (let f = new Date(inicio); f <= fechaFin; f = sumaDias(f, 1)) {
  const dia = DIAS[f.getUTCDay()];
  turnos.forEach((t) => {
    if (t.frecuencia !== 'semanal' || !t.cliente || !(t.dias_semana || []).includes(dia)) return;
    const titular = idDe(t.empleado);
    let quien = titular;
    if (ausente(titular, f)) {
      const cob = cobDe[`${idDe(t._id)}|${claveFecha(f)}`];
      if (!cob) return;
      quien = idDe(cob.empleado_cubre);
    }
    trabajos.push({ f, t, quien, cliente: clienteDe[idDe(t.cliente)] });
  });
  if (f.getUTCDay() !== 0 && f.getUTCDay() !== 6) {
    oficina.forEach((e) => {
      const id = idDe(e._id);
      if (ausente(id, f) || (cubreEn[id] || new Set()).has(claveFecha(f))) return;
      trabajos.push({ f, t: { tramos: [{ hora_llegada: '08:00', hora_salida: '16:12' }] }, quien: id, cliente: null });
    });
  }
}

for (const { f, t, quien, cliente } of trabajos) {
  const ini = minutos(t.tramos[0].hora_llegada), fin = minutos(t.tramos[0].hora_salida);
  const conf = confirmacion(quien);
  const base = cliente ? (idDe(cliente._id) === sinCoordenadas ? coordenadasOriginales : { lat: cliente.lat, lng: cliente.lng }) : COCHERA;
  const entradaMin = ini + entre(-7, 9), salidaMin = fin + entre(-6, 14);
  const doc = {
    _id: oid(), empleado: { $oid: quien },
    entrada: { ...punto(base.lat, base.lng, aFecha(f, entradaMin), 55), confirmacion: conf },
    salida: { ...punto(base.lat, base.lng, aFecha(f, salidaMin), 55), confirmacion: conf },
    estado: 'cerrado', modificaciones: [],
    createdAt: F(aFecha(f, entradaMin)), updatedAt: F(aFecha(f, salidaMin)), __v: 0,
  };
  Object.defineProperty(doc, '_cliente', { value: cliente && idDe(cliente._id) === sinCoordenadas ? { sinCoordenadas: true } : cliente, enumerable: false, writable: true });
  nuevos.push(doc);
}
console.log(`fichajes normales generados: ${nuevos.length} (${claveFecha(inicio)} a ${FIN})`);

// ---- casos de ejemplo: se reparten por días y empleados distintos ----
const fecha = (p) => new Date(p.fecha_hora.$date);
const ordenados = [...nuevos].sort((a, b) => fecha(a.entrada) - fecha(b.entrada));
const conCliente = ordenados.filter((d) => d._cliente && !d._cliente.sinCoordenadas);
const usados = new Set();
const empleadosUsados = new Set();
const dias = [...new Set(conCliente.map((d) => d.entrada.fecha_hora.$date.slice(0, 10)))];
let cursor = 0;
function tomar(filtro = () => true) {
  for (let i = 0; i < dias.length; i++) {
    const dia = dias[(cursor++ * 7 + 3) % dias.length];
    const d = conCliente.find((x) => x.entrada.fecha_hora.$date.startsWith(dia) && !usados.has(idDe(x._id))
      && !empleadosUsados.has(idDe(x.empleado)) && filtro(x));
    if (d) { usados.add(idDe(d._id)); empleadosUsados.add(idDe(d.empleado)); return d; }
  }
  throw new Error('no hay fichaje disponible para un caso de ejemplo');
}
const desplazar = (p, metros) => { p.lat = +(p.lat + metros / M_POR_GRADO).toFixed(6); };
const antes = (p, ms) => ({ $date: new Date(fecha(p).getTime() - ms).toISOString() });
const casos = [];
const caso = (nombre, d) => casos.push([nombre, d]);

// Sin confirmar: precisión mala y margen de precisión
[110, 160, 230, 380].forEach((pr) => { const d = tomar(); d.entrada.precision = pr; caso('dudoso · precision_baja', d); });
[[170, 60], [210, 90], [230, 100], [190, 45]].forEach(([m, pr]) => {
  const d = tomar(); d.entrada.precision = pr; d.entrada.lat = d._cliente.lat; d.entrada.lng = d._cliente.lng; desplazar(d.entrada, m); caso('dudoso · margen_precision', d);
});
// Fuera de zona
[450, 700, 1100, 2600].forEach((m) => { const d = tomar(); desplazar(d.entrada, m); caso('fuera · entrada', d); });
[{ s: 600 }, { s: 1500 }].forEach(({ s }) => { const d = tomar(); desplazar(d.salida, s); caso('fuera · solo la salida', d); });
{ const d = tomar(); desplazar(d.entrada, 800); desplazar(d.salida, -950); caso('fuera · entrada y salida', d); }
// Sospechas sueltas (baja)
for (let i = 0; i < 3; i++) { const d = tomar(); d.entrada.timestamp_posicion = antes(d.entrada, (4 + i * 3) * 60e3); caso('sospecha baja · posicion_antigua', d); }
for (let i = 0; i < 2; i++) { const d = tomar(); d.salida.timestamp_posicion = antes(d.salida, (9 + i * 20) * 60e3); caso('sospecha baja · posicion_antigua en la salida', d); }
for (let i = 0; i < 3; i++) { const d = tomar(); d.entrada.precision = i === 2 ? 1 : 0; caso('sospecha baja · precision_artificial (0 o 1 m)', d); }
{ const d = tomar(); d.salida.precision = 0; caso('sospecha baja · precision_artificial en la salida', d); }
// Coordenadas idénticas al punto anterior del empleado (mismo cliente, días seguidos)
const porEmpleado = {};
ordenados.forEach((d) => { (porEmpleado[idDe(d.empleado)] ||= []).push(d); });
function parConsecutivo() {
  for (const lista of Object.values(porEmpleado)) {
    for (let i = 1; i < lista.length; i++) {
      const a = lista[i - 1], b = lista[i];
      if (a._cliente && b._cliente && !a._cliente.sinCoordenadas && !b._cliente.sinCoordenadas && idDe(a._cliente._id) === idDe(b._cliente._id)
        && !usados.has(idDe(b._id)) && !usados.has(idDe(a._id)) && !empleadosUsados.has(idDe(b.empleado))) {
        usados.add(idDe(b._id)); usados.add(idDe(a._id)); empleadosUsados.add(idDe(b.empleado));
        return [a, b];
      }
    }
  }
  throw new Error('no hay pareja de fichajes consecutivos en el mismo cliente');
}
for (let i = 0; i < 3; i++) { const [a, b] = parConsecutivo(); b.entrada.lat = a.salida.lat; b.entrada.lng = a.salida.lng; caso('sospecha baja · coordenadas_identicas', b); }
// Precisión constante: el mismo valor exacto en los tres puntos anteriores y en este
{
  const lista = Object.values(porEmpleado).find((l) => l.length >= 4 && l.slice(-4).every((d) => !usados.has(idDe(d._id)) && d._cliente && !d._cliente.sinCoordenadas) && !empleadosUsados.has(idDe(l[0].empleado)));
  const c = lista.slice(-2);
  const ultimos = [lista[lista.length - 2].entrada, lista[lista.length - 2].salida, lista[lista.length - 1].entrada];
  ultimos.forEach((p) => { p.precision = 4; });
  const d = lista[lista.length - 1]; d.salida.precision = 4;
  c.forEach((x) => { usados.add(idDe(x._id)); }); empleadosUsados.add(idDe(d.empleado));
  caso('sospecha baja · precision_artificial (constante)', d);
}
// Viaje imposible: punto muy lejano poco después del punto anterior del empleado
function conPuntoPrevioCercano() {
  const cand = [];
  for (const lista of Object.values(porEmpleado)) {
    for (let i = 1; i < lista.length; i++) {
      const a = lista[i - 1], b = lista[i];
      const hueco = fecha(b.entrada) - fecha(a.salida);
      if (a._cliente && b._cliente && !b._cliente.sinCoordenadas && hueco > 20 * 60e3 && hueco < 90 * 60e3
        && !usados.has(idDe(b._id)) && !empleadosUsados.has(idDe(b.empleado))) cand.push(b);
    }
  }
  return cand;
}
const candidatosViaje = conPuntoPrevioCercano();
// Destinos a más de 250 km: con un hueco de menos de 90 minutos superan siempre los 150 km/h
const DESTINOS = [{ lat: 40.4168, lng: -3.7038 }, { lat: 43.2630, lng: -2.9350 }, { lat: 41.6488, lng: -0.8891 }, { lat: 41.6523, lng: -4.7245 }];
const viaje = (extra) => {
  const d = candidatosViaje.find((x) => !usados.has(idDe(x._id)) && !empleadosUsados.has(idDe(x.empleado)));
  if (!d) throw new Error('no hay candidatos para viaje imposible');
  usados.add(idDe(d._id)); empleadosUsados.add(idDe(d.empleado));
  const dest = DESTINOS[casos.length % DESTINOS.length];
  d.entrada.lat = dest.lat; d.entrada.lng = dest.lng;
  extra && extra(d);
  return d;
};
caso('sospecha alta · viaje_imposible (y fuera de zona)', viaje());
caso('sospecha alta · viaje_imposible (y fuera de zona)', viaje());
caso('sospecha alta · viaje_imposible + posicion_antigua', viaje((d) => { d.entrada.timestamp_posicion = antes(d.entrada, 7 * 60e3); }));
caso('sospecha alta · viaje_imposible + posicion_antigua + precision_artificial', viaje((d) => { d.entrada.timestamp_posicion = antes(d.entrada, 12 * 60e3); d.entrada.precision = 0; }));
// Combinaciones de dos o más señales sin viaje
{ const d = tomar(); d.entrada.precision = 0; d.entrada.timestamp_posicion = antes(d.entrada, 6 * 60e3); caso('sospecha alta · posicion_antigua + precision_artificial', d); }
{ const [a, b] = parConsecutivo(); b.entrada.lat = a.salida.lat; b.entrada.lng = a.salida.lng; b.entrada.timestamp_posicion = antes(b.entrada, 15 * 60e3); caso('sospecha alta · coordenadas_identicas + posicion_antigua', b); }
{ const [a, b] = parConsecutivo(); b.entrada.lat = a.salida.lat; b.entrada.lng = a.salida.lng; b.entrada.precision = 1; b.entrada.timestamp_posicion = antes(b.entrada, 5 * 60e3); caso('sospecha alta · coordenadas_identicas + posicion_antigua + precision_artificial', b); }
// Sospecha con la ubicación correcta y dudosa a la vez
{ const d = tomar(); d.entrada.precision = 140; d.entrada.timestamp_posicion = antes(d.entrada, 8 * 60e3); caso('dudoso + sospecha baja', d); }

// ---- sin referencia (conductor con la furgoneta) ----
const conductores = empleados.filter((e) => e.rol === 'conductor');
const sinReferenciaFurgoneta = [];
for (let k = 0; k < 3; k++) {
  const e = conductores[k % conductores.length];
  const dia = dias[(k * 11 + 5) % dias.length];
  const f = new Date(`${dia}T00:00:00Z`);
  if (ausente(idDe(e._id), f)) continue;
  const conf = confirmacion(idDe(e._id));
  const doc = {
    _id: oid(), empleado: { $oid: idDe(e._id) },
    entrada: { ...punto(COCHERA.lat, COCHERA.lng, aFecha(f, 7 * 60 + entre(0, 15)), 40), confirmacion: conf },
    salida: { ...punto(COCHERA.lat, COCHERA.lng, aFecha(f, 12 * 60 + 30 + entre(0, 20)), 40), confirmacion: conf },
    estado: 'cerrado', modificaciones: [], createdAt: F(aFecha(f, 7 * 60)), updatedAt: F(aFecha(f, 12 * 60 + 40)), __v: 0,
  };
  Object.defineProperty(doc, '_motivo', { value: 'turno_furgoneta', enumerable: false });
  Object.defineProperty(doc, '_cliente', { value: null, enumerable: false, writable: true });
  nuevos.push(doc); sinReferenciaFurgoneta.push(doc);
}

// ---- estados del fichaje: añadidos a mano, corregidos, anulados, abiertos, justificados ----
const libres = () => conCliente.filter((d) => !usados.has(idDe(d._id)) && d.salida && d.estado === 'cerrado');
const distribuidos = (n, ini = 0) => { const l = libres(); return Array.from({ length: n }, (_, i) => l[Math.floor((l.length * (i + 0.5 + ini)) / n) % l.length]); };

const anulados = distribuidos(4, 0.15);
anulados.forEach((d, i) => {
  usados.add(idDe(d._id)); d.estado = 'anulado';
  d.anulacion = { fecha: F(new Date(fecha(d.entrada).getTime() + 26 * 3600e3)), usuario: admin._id, motivo: ['Fichaje duplicado', 'Fichó en el turno equivocado', 'Fichaje de prueba', 'Fichó desde un cliente que no era el suyo'][i % 4] };
});
const manuales = distribuidos(4, 0.35);
manuales.forEach((d, i) => {
  usados.add(idDe(d._id));
  delete d.entrada.lat; delete d.entrada.lng; delete d.entrada.precision; delete d.entrada.confirmacion;
  delete d.salida.lat; delete d.salida.lng; delete d.salida.precision; delete d.salida.confirmacion;
  d.creado_manualmente = { fecha: F(new Date(fecha(d.entrada).getTime() + 24 * 3600e3)), usuario: admin._id, motivo: ['Sin batería en el móvil', 'No tenía cobertura en el sótano', 'Olvidó fichar, confirmado por la encargada', 'El móvil no daba la ubicación'][i % 4] };
});
const corregidos = distribuidos(3, 0.55);
corregidos.forEach((d) => { usados.add(idDe(d._id)); });

const abiertos = [];
{
  const l = libres();
  [0.1, 0.45, 0.8].forEach((x) => { const d = l[Math.floor(l.length * x)]; abiertos.push(d); usados.add(idDe(d._id)); });
  const ultimoDia = conCliente.filter((d) => d.entrada.fecha_hora.$date.startsWith(FIN) && !usados.has(idDe(d._id)));
  if (ultimoDia.length) { abiertos.push(ultimoDia[0]); usados.add(idDe(ultimoDia[0]._id)); }
}
abiertos.forEach((d) => { delete d.salida; d.estado = 'abierto'; d.updatedAt = d.createdAt; });

// ---- se cierran los fichajes que quedaron abiertos al generar la demo anterior (excepto dos) ----
const cerrados = [];
const modificados = new Set();
const abiertosViejos = fichajes.filter((f) => f.estado === 'abierto');
abiertosViejos.slice(0, -2).forEach((f) => {
  const ini = fecha(f.entrada);
  const base = { lat: f.entrada.lat, lng: f.entrada.lng };
  const salida = new Date(ini.getTime() + entre(170, 420) * 60e3);
  const conf = f.entrada.confirmacion;
  f.salida = { ...punto(base.lat, base.lng, salida, 55), confirmacion: conf };
  f.estado = 'cerrado'; f.updatedAt = F(salida);
  cerrados.push(f); modificados.add(idDe(f._id));
});

// ---- validación y sospecha de todos los puntos nuevos ----
const todos = [...nuevos].sort((a, b) => fecha(a.entrada) - fecha(b.entrada));
const idsConHistorial = new Set(casos.map(([, d]) => idDe(d._id)));
const historial = {};
// el historial de cada empleado incluye también sus fichajes anteriores de la demo
[...fichajes].filter((f) => f.entrada.lat != null && f.estado !== 'anulado' && !f.creado_manualmente)
  .sort((a, b) => fecha(a.entrada) - fecha(b.entrada)).forEach((f) => {
    const h = (historial[idDe(f.empleado)] ||= []);
    [f.entrada, f.salida].filter((p) => p && p.lat != null).forEach((p) => h.push({ lat: p.lat, lng: p.lng, precision: p.precision, fecha_hora: fecha(p) }));
  });

const cuentas = {};
function validar(d, nombre) {
  const p = d[nombre];
  if (!p || p.lat == null) return;
  const punto = { lat: p.lat, lng: p.lng, precision: p.precision, fecha_hora: fecha(p), timestamp_posicion: p.timestamp_posicion && new Date(p.timestamp_posicion.$date) };
  const cliente = d._cliente;
  const referencias = cliente && !cliente.sinCoordenadas ? [cliente] : [];
  const v = validarUbicacion({ posicion: punto, referencias });
  if (v.estado === 'sin_referencia') v.motivo = d._motivo || (cliente && cliente.sinCoordenadas ? 'cliente_sin_coordenadas' : 'sin_turno');
  const h = (historial[idDe(d.empleado)] ||= []);
  v.sospecha = deteccionUbicacionFalsa({ punto, anteriores: idsConHistorial.has(idDe(d._id)) ? [...h].reverse().slice(0, 3) : [] });
  p.validacion = v;
  h.push(punto);
  const clave = v.estado + (v.motivo && v.estado === 'sin_referencia' ? `(${v.motivo})` : '') + (v.sospecha.nivel !== 'ninguna' ? ` + sospecha ${v.sospecha.nivel}` : '');
  cuentas[clave] = (cuentas[clave] || 0) + 1;
}
for (const d of todos) {
  for (const nombre of ['entrada', 'salida']) {
    if (d[nombre] && d[nombre].lat != null && !d[nombre].timestamp_posicion) {
      d[nombre].timestamp_posicion = { $date: new Date(fecha(d[nombre]).getTime() - (1000 + Math.floor(rnd() * 3000))).toISOString() };
    }
    validar(d, nombre);
  }
}
// puntos de salida de los fichajes antiguos que se acaban de cerrar
cerrados.forEach((f) => {
  const c = clientes.filter((x) => x.lat != null).map((x) => ({ x, d: haversineKm(f.entrada, x) * 1000 })).sort((a, b) => a.d - b.d)[0];
  const ref = c && c.d <= 300 ? [c.x] : [];
  const p = { lat: f.salida.lat, lng: f.salida.lng, precision: f.salida.precision, fecha_hora: fecha(f.salida) };
  f.salida.timestamp_posicion = { $date: new Date(fecha(f.salida).getTime() - 2000).toISOString() };
  const v = validarUbicacion({ posicion: p, referencias: ref });
  if (v.estado === 'sin_referencia') v.motivo = 'sin_turno';
  v.sospecha = deteccionUbicacionFalsa({ punto: { ...p, timestamp_posicion: new Date(f.salida.timestamp_posicion.$date) }, anteriores: [] });
  f.salida.validacion = v;
});

// ---- correcciones (con la entrada anterior ya validada) y justificaciones ----
corregidos.forEach((d, i) => {
  const salidaOriginal = d.salida;
  d.modificaciones.push({
    fecha: F(new Date(fecha(salidaOriginal).getTime() + 20 * 3600e3)), usuario: admin._id,
    motivo: ['Olvidó fichar la salida; hora confirmada por el cliente', 'Fichó la entrada con retraso; hora confirmada por el cliente', 'Hora de salida corregida según el parte del cliente'][i % 3],
    entrada_anterior: JSON.parse(JSON.stringify(d.entrada)), estado_anterior: i === 0 ? 'abierto' : 'cerrado',
  });
});
const motivosJustificacion = [
  'Aparcó lejos del portal por obras en la calle; confirmado por la encargada',
  'Cubría una incidencia en otra sede por orden de la encargada',
  'El cliente le abrió desde la calle; el GPS del móvil falló dentro del edificio',
  'Móvil nuevo con la ubicación mal calibrada; revisado con el empleado',
  'Cambio de turno de última hora; la administración lo había autorizado',
];
const incidencia = (d) => ['entrada', 'salida'].some((n) => d[n] && d[n].validacion && (['fuera', 'dudoso'].includes(d[n].validacion.estado) || d[n].validacion.sospecha.nivel !== 'ninguna'));
const candidatasJustificar = casos.map(([, d]) => d).filter((d, i, a) => a.indexOf(d) === i && d.estado === 'cerrado' && incidencia(d));
let nJust = 0;
[1, 4, 8, 13, 17].forEach((i, k) => {
  const d = candidatasJustificar[i % candidatasJustificar.length];
  if (!d || d.justificacion) return;
  d.justificacion = { fecha: F(new Date(fecha(d.entrada).getTime() + 22 * 3600e3)), usuario: admin._id, motivo: motivosJustificacion[k % motivosJustificacion.length] };
  nJust++;
});

// ---- cliente sin coordenadas ----
const cs = clienteDe[sinCoordenadas];
cs.lat = null; cs.lng = null; cs.geocoded_at = null; cs.geocode_manual = false;
cs.geocode_error = 'Dirección modificada recientemente: pendiente de geocodificar';
cs.updatedAt = F(new Date(`${claveFecha(inicio)}T09:00:00Z`));

const todosFinal = [...fichajes, ...nuevos].sort((a, b) => fecha(a.entrada) - fecha(b.entrada));
escribir('fichajes.json', todosFinal);
escribir('clientes.json', clientes);

console.log('\ncasos de ejemplo:'); const resumen = {};
casos.forEach(([n]) => { resumen[n] = (resumen[n] || 0) + 1; });
Object.entries(resumen).forEach(([n, k]) => console.log(`  ${k} × ${n}`));
console.log(`  ${sinReferenciaFurgoneta.length} × sin_referencia · turno_furgoneta (conductor con la furgoneta)`);
console.log(`  ${justificacionesTexto(nJust)}`);
console.log(`  ${anulados.length} anulados · ${manuales.length} añadidos a mano · ${corregidos.length} corregidos · ${abiertos.length} abiertos nuevos · ${cerrados.length} fichajes antiguos cerrados`);
console.log('\npuntos nuevos por resultado:', cuentas);
console.log(`cliente sin coordenadas: ${cs.nombre} (${cs._id.$oid || cs._id})`);

// Con CAMBIOS=ruta se guardan solo los fichajes nuevos o modificados y el cliente,
// para actualizar una base de datos que ya tenga la demo cargada
if (process.env.CAMBIOS) {
  fs.writeFileSync(process.env.CAMBIOS, JSON.stringify({ fichajes: [...nuevos, ...cerrados], cliente: cs }));
  console.log('cambios para una base ya cargada escritos en', process.env.CAMBIOS);
}
function justificacionesTexto(n) { return `${n} fichajes con incidencia justificados`; }
