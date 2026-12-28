// Verificación de transferencias Bancolombia -> SistemaPOS (Google Apps Script, V8).
// Propiedades del script: POS_URL, POS_CLAVE, TOKEN_WEBAPP. Zona horaria del proyecto: America/Bogota.

var REMITENTE = 'alertasynotificaciones@ayn.notificacionesbancolombia.com';
var DOMINIO_BANCO = 'notificacionesbancolombia.com';
var BUSQUEDA = 'from:' + REMITENTE + ' newer_than:3d -label:pos-enviado -label:pos-no-reconocido -label:pos-sospechoso';
var MAX_LOTE = 200;

function sinAcentos_(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Lee un correo de "recibiste un pago". Devuelve null si no lo es.
function leerAlerta(texto) {
  var t = sinAcentos_(texto || '').replace(/\s+/g, ' ');
  var m = /recibiste un pago de (.+?) por \$\s?([\d.,]+) en tu cuenta \*?(\d+).*? el (\d{1,2})\/(\d{1,2})\/(\d{4}) a las (\d{1,2}):(\d{2})/i.exec(t);
  if (!m) return null;
  var monto = parseFloat(m[2].replace(/,/g, ''));
  if (!isFinite(monto)) return null;
  var p = function (n) { return ('0' + n).slice(-2); };
  return {
    pagador: m[1].trim(),
    monto: monto,
    cuenta: m[3].slice(-4),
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
  return String(cuerpo || '').replace(/\s+/g, ' ').replace(/llave\s+\S+/gi, 'llave ***').trim().slice(0, 300);
}

function revisar() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { enviados: 0 };
  try {
    var props = PropertiesService.getScriptProperties();
    var url = props.getProperty('POS_URL');
    var clave = props.getProperty('POS_CLAVE');
    var hilos = GmailApp.search(BUSQUEDA, 0, 100);
    var pagos = [], noRec = [], etiquetas = []; // etiquetas: [hilo, nombre]
    var lbl = {
      enviado: GmailApp.getUserLabelByName('pos-enviado') || GmailApp.createLabel('pos-enviado'),
      noRec: GmailApp.getUserLabelByName('pos-no-reconocido') || GmailApp.createLabel('pos-no-reconocido'),
      sosp: GmailApp.getUserLabelByName('pos-sospechoso') || GmailApp.createLabel('pos-sospechoso')
    };
    for (var i = 0; i < hilos.length; i++) {
      var msgs = hilos[i].getMessages();
      var hiloOk = true, destino = lbl.enviado;
      for (var k = 0; k < msgs.length; k++) {
        var msg = msgs[k];
        if (msg.getFrom().toLowerCase().indexOf(REMITENTE) < 0) continue;
        if (pagos.length >= MAX_LOTE || noRec.length >= MAX_LOTE) { hiloOk = false; break; }
        var id = msg.getId();
        var cuerpo = msg.getPlainBody();
        if (!autenticidadOk(msg.getRawContent())) {
          noRec.push({ gmailId: id, asunto: msg.getSubject(), extracto: extracto_(cuerpo), motivo: 'autenticacion' });
          destino = lbl.sosp;
          continue;
        }
        var a = leerAlerta(cuerpo);
        if (a) {
          pagos.push({ gmailId: id, pagador: a.pagador, monto: a.monto, cuenta: a.cuenta, fechaPago: a.fechaPago });
        } else {
          noRec.push({ gmailId: id, asunto: msg.getSubject(), extracto: extracto_(cuerpo), motivo: 'formato' });
          if (destino !== lbl.sosp) destino = lbl.noRec;
        }
      }
      if (hiloOk) etiquetas.push([hilos[i], destino]);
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
      console.error('POS respondió ' + codigo);
      return { enviados: 0 };
    }
    for (var e = 0; e < etiquetas.length; e++) etiquetas[e][0].addLabel(etiquetas[e][1]);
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
  ['pos-enviado', 'pos-no-reconocido', 'pos-sospechoso'].forEach(function (n) {
    if (!GmailApp.getUserLabelByName(n)) GmailApp.createLabel(n);
  });
}
