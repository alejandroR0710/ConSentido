import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { join } from "path";
import vm from "vm";

const ruta = join(__dirname, "../../../../../integraciones/gmail-bancolombia/Code.gs");
const ctx: any = {};
vm.runInNewContext(readFileSync(ruta, "utf8"), ctx);

const REAL =
  "Bancolombia: CON SENTIDO, recibiste un pago de ZULMA CYBEL SABOGAL BARRERO por $30,200.00 en tu cuenta *2082 conectado a la llave 0090622675 el 28/12/2026 a las 11:57. Inquietudes";

test("leerAlerta lee el correo real", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.leerAlerta(REAL))), {
    pagador: "ZULMA CYBEL SABOGAL BARRERO",
    monto: 30200,
    cuenta: "2082",
    fechaPago: "2026-12-28 11:57",
  });
});

test("leerAlerta: montos, saltos de línea y compras", () => {
  assert.equal(ctx.leerAlerta(REAL.replace("$30,200.00", "$30,200")).monto, 30200);
  assert.equal(ctx.leerAlerta(REAL.replace("$30,200.00", "$1,250,000.50")).monto, 1250000.5);
  const raro = REAL.replace(/ /g, "  ").replace("pago  de", "pago\n  de").replace("por  $", "por\n$");
  assert.equal(ctx.leerAlerta(raro).pagador, "ZULMA CYBEL SABOGAL BARRERO");
  assert.equal(ctx.leerAlerta("Bancolombia: Compraste $30,200.00 en TIENDA con tu tarjeta *2082"), null);
});

test("autenticidadOk", () => {
  const cab = (r: string) => `Delivered-To: x@gmail.com\r\nAuthentication-Results: mx.google.com;\r\n       ${r};\r\n       dmarc=fail header.from=otro.com\r\nSubject: hola\r\n\r\ncuerpo`;
  assert.equal(ctx.autenticidadOk(cab("dkim=pass header.i=@ayn.notificacionesbancolombia.com header.s=s1")), true);
  assert.equal(ctx.autenticidadOk(cab("dkim=fail header.i=@ayn.notificacionesbancolombia.com")), false);
  assert.equal(ctx.autenticidadOk(cab("dkim=pass header.i=@otrodominio.com")), false);
});

test("esIgnorable: compras sí, pago recibido no", () => {
  assert.equal(ctx.esIgnorable("Compraste $50.000 en TIENDA X"), true);
  assert.equal(ctx.esIgnorable(REAL), false);
});
