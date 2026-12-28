import { test } from "node:test";
import assert from "node:assert/strict";
import { candidatosDePendiente, emparejarPendientes, filasDelRegistro } from "./pendientes";
import type { FilaBanco, PagoLibre } from "./emparejamiento";

// Día fijo, hora local de Colombia (-05:00).
const t = (hora: string) => new Date(`2026-12-28T${hora}:00-05:00`);
const pago = (id: number, monto: number, hora: string): PagoLibre => ({ id, saldo: monto, fechaPago: t(hora) });

test("un pendiente y un pago del mismo monto en ventana → par", () => {
  const r = emparejarPendientes([{ id: 1, montoBanco: 30200, creadoEn: t("11:58") }], [pago(7, 30200, "11:57")]);
  assert.deepEqual(r.pares, [{ pendienteId: 1, pagoId: 7 }]);
});
test("dos pendientes del mismo monto y un pago → ninguno, ambos ambiguos", () => {
  const r = emparejarPendientes([{ id: 1, montoBanco: 30200, creadoEn: t("11:58") }, { id: 2, montoBanco: 30200, creadoEn: t("11:59") }], [pago(7, 30200, "11:57")]);
  assert.deepEqual(r.pares, []); assert.deepEqual(r.ambiguos.sort(), [1, 2]);
});
test("un pendiente y dos pagos iguales el mismo minuto → ninguno, ambiguo", () => {
  const r = emparejarPendientes([{ id: 1, montoBanco: 30200, creadoEn: t("11:58") }], [pago(7, 30200, "11:57"), pago(8, 30200, "11:57")]);
  assert.deepEqual(r.pares, []); assert.deepEqual(r.ambiguos, [1]);
});
test("pago 31 min antes queda fuera de la ventana", () => {
  assert.deepEqual(candidatosDePendiente({ montoBanco: 30200, creadoEn: t("12:00") }, [pago(7, 30200, "11:29")]), []);
});
test("un monto con centavos casa con el pago en pesos enteros (25712.5 → 25713)", () => {
  const c = candidatosDePendiente({ montoBanco: 25712.5, creadoEn: t("12:00") }, [pago(7, 25713, "11:59"), pago(8, 25712, "11:59")]);
  assert.deepEqual(c.map((x) => x.id), [7]);
});
test("con pago apartado, filas por debajo del monto (propina aparte) se aceptan; por encima, no", () => {
  const fila = (id: number, monto: number): FilaBanco => ({
    id, monto, createdAt: t("12:00"), moduloSlug: "migao", refEntidad: "ventas", refId: "v1",
    usuarioId: "u1", pagoId: null, manual: false,
  });
  assert.deepEqual(filasDelRegistro([fila(1, 30000)], 33000, { tope: 33000 })?.map((f) => f.id), [1]);
  assert.equal(filasDelRegistro([fila(1, 34000)], 33000, { tope: 33000 }), null);
  assert.equal(filasDelRegistro([fila(1, 30000)], 33000), null);
});
