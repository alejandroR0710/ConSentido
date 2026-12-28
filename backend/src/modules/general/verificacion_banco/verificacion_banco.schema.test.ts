import assert from "node:assert/strict";
import { test } from "node:test";
import { entradaGmailSchema } from "./verificacion_banco.schema";

const pago = {
  gmailId: "g1",
  pagador: "ZULMA CYBEL SABOGAL BARRERO",
  monto: 30200,
  cuenta: "2082",
  fechaPago: "2026-12-28 11:57",
};

test("acepta el ejemplo real", () => {
  assert.ok(entradaGmailSchema.safeParse({ pagos: [pago], noReconocidos: [] }).success);
});
test("acepta latido vacío", () => {
  assert.ok(entradaGmailSchema.safeParse({ pagos: [], noReconocidos: [] }).success);
});
test("rechaza monto 0, cuenta con asterisco y fecha dd/mm/aaaa", () => {
  for (const mala of [{ monto: 0 }, { cuenta: "*2082" }, { fechaPago: "28/12/2026 11:57" }]) {
    assert.equal(entradaGmailSchema.safeParse({ pagos: [{ ...pago, ...mala }], noReconocidos: [] }).success, false);
  }
});
