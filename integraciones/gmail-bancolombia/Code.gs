// Verificación de transferencias Bancolombia -> SistemaPOS (Google Apps Script, V8).
// Propiedades del script: POS_URL, POS_CLAVE, TOKEN_WEBAPP. Zona horaria del proyecto: America/Bogota.

var REMITENTE = 'alertasynotificaciones@ayn.notificacionesbancolombia.com';
var DOMINIO_BANCO = 'notificacionesbancolombia.com';
var BUSQUEDA = 'from:' + REMITENTE + ' newer_than:3d -label:pos-enviado -label:pos-no-reconocido -label:pos-sospechoso -label:pos-ignorado';
var MAX_LOTE = 200;

function sinAcentos_(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Lee un correo de "recibiste un pago". Devuelve null si no lo es.
function leerAlerta(texto) {
  var t = sinAcentos_(texto || '').replace(/\s+/g, ' ');
  var m = /recibiste un pago de (.+?) por \$\s?([\d.,]+) en tu cuenta \*?(\d+).*? el (\d{1,2})\/(\d{1,2})\/(\d{4}) a las (\d{1,2}):(\d{2})/i.exec(t);
  if (!m) return null;
  // Formato del banco: 30,200.00. Otro formato (p. ej. 30.200,00) va a no reconocidos, no se adivina.
  if (!/^\d{1,3}(,\d{3})*(\.\d{2})?$/.test(m[2])) return null;
  var monto = parseFloat(m[2].replace(/,/g, ''));
  if (!isFinite(monto) || monto <= 0 || monto >= 1e10) return null;
  var cuenta = m[3].slice(-4);
  if (!/^\d{4}$/.test(cuenta)) return null;
  var p = function (n) { return ('0' + n).slice(-2); };
  return {
    pagador: m[1].trim().slice(0, 160),
    monto: monto,
    cuenta: cuenta,
    fechaPago: m[6] + '-' + p(m[5]) + '-' + p(m[4]) + ' ' + p(m[7]) + ':' + m[8]
  };
}

function dominioDelBanco_(valor) {
  var d = String(valor || '').replace(/^@/, '').replace(/[>;"\s]+$/, '').toLowerCase();
  return d === DOMINIO_BANCO || d.slice(-(DOMINIO_BANCO.length + 1)) === '.' + DOMINIO_BANCO;
}

// Solo confía en el primer Authentication-Results agregado por mx.google.com.
function autenticidadOk(crudo) {
  var corte = String(crudo || '').split(/\r?\n\r?\n/)[0];
  var cab = corte.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
  var valor = null;
  for (var i = 0; i < cab.length; i++) {
    var m = /^authentication-results:\s*(.*)$/i.exec(cab[i]);
    if (m && /^mx\.google\.com\b/i.test(m[1].trim())) { valor = m[1]; break; }
  }
  if (valor === null) return false;
  var partes = valor.split(';');
  for (var j = 0; j < partes.length; j++) {
    var s = partes[j];
    if (/\bdkim=pass\b/i.test(s)) {
      var h = /header\.[id]=(\S+)/i.exec(s);
      if (h && dominioDelBanco_(h[1])) return true;
    }
    if (/\bdmarc=pass\b/i.test(s)) {
      var f = /header\.from=(\S+)/i.exec(s);
      if (f && dominioDelBanco_(f[1])) return true;
    }
  }
  return false;
}

function extracto_(cuerpo) {
  return String(cuerpo || '').replace(/\s+/g, ' ').replace(/llave\s+\S+/gi, 'llave ***').trim().slice(0, 400);
}

var ETIQUETAS = ['pos-enviado', 'pos-no-reconocido', 'pos-sospechoso', 'pos-ignorado'];
var FRASES_IGNORABLES = ['compraste', 'retiraste', 'transferiste', 'pagaste', 'enviaste'];

// Alertas conocidas que no son pagos recibidos (compras, retiros, envíos): no se reportan.
function esIgnorable(texto) {
  var t = sinAcentos_(texto || '').replace(/\s+/g, ' ').toLowerCase();
  if (/recibiste un pago de/.test(t)) return false;
  for (var i = 0; i < FRASES_IGNORABLES.length; i++) {
    if (t.indexOf(FRASES_IGNORABLES[i]) >= 0) return true;
  }
  return false;
}

// Ids de las etiquetas guardados en las propiedades del script (ahorra un Labels.list por minuto).
// forzar = true los vuelve a buscar/crear (si un id guardado dejó de servir).
function idsEtiquetas_(forzar) {
  var props = PropertiesService.getScriptProperties();
  if (!forzar) {
    try {
      var guardados = JSON.parse(props.getProperty('ETIQUETAS_IDS') || 'null');
      if (guardados && ETIQUETAS.every(function (n) { return guardados[n]; })) return guardados;
    } catch (err) { /* se recalculan */ }
  }
  var todas = {};
  var lista = Gmail.Users.Labels.list('me').labels || [];
  lista.forEach(function (l) { todas[l.name] = l.id; });
  var ids = {};
  ETIQUETAS.forEach(function (n) {
    ids[n] = todas[n] || Gmail.Users.Labels.create({ name: n }, 'me').id;
  });
  props.setProperty('ETIQUETAS_IDS', JSON.stringify(ids));
  return ids;
}

function asunto_(msg) {
  return String(msg.getSubject() || '').slice(0, 200);
}

function listarIds_() {
  var ids = [], token;
  do {
    var r = Gmail.Users.Messages.list('me', { q: BUSQUEDA, maxResults: MAX_LOTE, pageToken: token });
    (r.messages || []).forEach(function (m) { if (ids.length < MAX_LOTE) ids.push(m.id); });
    token = r.nextPageToken;
  } while (token && ids.length < MAX_LOTE);
  return ids;
}

function revisar() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { enviados: 0 };
  try {
    var props = PropertiesService.getScriptProperties();
    var url = props.getProperty('POS_URL');
    var clave = props.getProperty('POS_CLAVE');
    var etq = idsEtiquetas_();
    var ids = listarIds_();
    var limite = new Date().getTime() - 3 * 24 * 3600 * 1000;
    var pagos = [], noRec = [], marcas = []; // marcas: [idMensaje, nombreEtiqueta]
    for (var i = 0; i < ids.length; i++) {
      var msg = GmailApp.getMessageById(ids[i]);
      if (msg.getFrom().toLowerCase().indexOf(REMITENTE) < 0) continue;
      if (msg.getDate().getTime() < limite) continue;
      var id = ids[i];
      var cuerpo = msg.getPlainBody();
      if (!autenticidadOk(msg.getRawContent())) {
        noRec.push({ gmailId: id, asunto: asunto_(msg), extracto: extracto_(cuerpo), motivo: 'autenticacion' });
        marcas.push([id, 'pos-sospechoso']);
        continue;
      }
      var a = leerAlerta(cuerpo);
      if (a) {
        pagos.push({ gmailId: id, pagador: a.pagador, monto: a.monto, cuenta: a.cuenta, fechaPago: a.fechaPago });
        marcas.push([id, 'pos-enviado']);
      } else if (esIgnorable(cuerpo)) {
        marcas.push([id, 'pos-ignorado']);
      } else {
        noRec.push({ gmailId: id, asunto: asunto_(msg), extracto: extracto_(cuerpo), motivo: 'formato' });
        marcas.push([id, 'pos-no-reconocido']);
      }
    }
    // Siempre se hace el POST, aunque no haya nada (latido).
    var resp = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-bancolombia-key': clave },
      payload: JSON.stringify({ pagos: pagos, noReconocidos: noRec }),
      muteHttpExceptions: true
    });
    var codigo = resp.getResponseCode();
    if (codigo < 200 || codigo >= 300) {
      console.error('POS respondio ' + codigo);
      return { enviados: 0 };
    }
    // Etiqueta cada mensaje por separado: los que llegaron durante la ejecución no se tocan.
    var refrescadas = false;
    for (var e = 0; e < marcas.length; e++) {
      try {
        Gmail.Users.Messages.modify({ addLabelIds: [etq[marcas[e][1]]] }, 'me', marcas[e][0]);
      } catch (err) {
        if (refrescadas) throw err;
        // Id guardado inválido (etiqueta borrada o renombrada): se buscan de nuevo y se reintenta.
        refrescadas = true;
        etq = idsEtiquetas_(true);
        Gmail.Users.Messages.modify({ addLabelIds: [etq[marcas[e][1]]] }, 'me', marcas[e][0]);
      }
    }
    return { enviados: pagos.length };
  } finally {
    lock.releaseLock();
  }
}

function doPost(e) {
  var ok = false, enviados = 0;
  try {
    var cuerpo = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var esperado = PropertiesService.getScriptProperties().getProperty('TOKEN_WEBAPP');
    if (esperado && cuerpo.token === esperado) {
      enviados = revisar().enviados;
      ok = true;
    }
  } catch (err) {
    ok = false;
  }
  return ContentService.createTextOutput(JSON.stringify({ ok: ok, enviados: enviados }))
    .setMimeType(ContentService.MimeType.JSON);
}

function instalar() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('revisar').timeBased().everyMinutes(1).create();
  idsEtiquetas_(true);
}
