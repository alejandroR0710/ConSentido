import { test } from "node:test";
import assert from "node:assert/strict";
import {
  tipoDeModulo, agruparCobros, candidatos, emparejarAutomatico, estadoDe,
  type FilaBanco, type Cobro, type PagoLibre,
} from "./emparejamiento";

const T = new Date("2026-12-28T11:57:00-05:00");
const min = (m: number) => new Date(T.getTime() + m * 60000);

function fila(p: Partial<FilaBanco> & { id: number }): FilaBanco {
  return { monto: 1000, createdAt: T, moduloSlug: "migao", refEntidad: null, refId: null, usuarioId: null, pagoId: null, manual: false, ...p };
}
function cobro(p: Partial<Cobro> & { clave: string }): Cobro {
  return { filas: [], monto: 1000, createdAt: T, tipo: "mostrador", usuarioId: null, pagoId: null, manual: false, wompi: null, ...p };
}

test("tipoDeModulo", () => {
  for (const s of ["pedidos", "vales", "anticipos_talleres"]) assert.equal(tipoDeModulo(null, s), "distancia");
  for (const s of ["migao", "talleres", null]) assert.equal(tipoDeModulo(null, s), "mostrador");
});

test("tipoDeModulo: la entidad manda sobre el área", () => {
  for (const e of ["pedido_abonos", "vales_cobro", "reserva_taller"]) assert.equal(tipoDeModulo(e, "migao"), "distancia");
  assert.equal(tipoDeModulo("ventas", "migao"), "mostrador");
  assert.equal(agruparCobros([fila({ id: 1, moduloSlug: "con_sentido", refEntidad: "pedido_abonos", refId: "a1" })])[0].tipo, "distancia");
});

test("agruparCobros", () => {
  const f = [
    fila({ id: 1, monto: 20000, refEntidad: "con_sentido_venta", refId: "v1" }),
    fila({ id: 2, monto: 10200, refEntidad: "con_sentido_venta", refId: "v1" }),
  ];
  const r = agruparCobros(f);
  assert.equal(r.length, 1);
  assert.equal(r[0].monto, 30200);
  assert.equal(agruparCobros([fila({ id: 7 })])[0].clave, "mov:7");
});

test("emparejarAutomatico", () => {
  const c = cobro({ clave: "a", monto: 30200, createdAt: min(1) });
  assert.deepEqual(emparejarAutomatico([c], [{ id: 9, saldo: 30200, fechaPago: T }]), [{ cobroClave: "a", pagoId: 9 }]);
  assert.deepEqual(emparejarAutomatico([c], [{ id: 9, saldo: 30200, fechaPago: min(-37) }]), []);
  const d = cobro({ clave: "d", monto: 30200, tipo: "distancia", createdAt: min(2 * 24 * 60) });
  assert.equal(emparejarAutomatico([d], [{ id: 9, saldo: 30200, fechaPago: T }]).length, 1);
});

test("ambigüedad y orden", () => {
  const cs = [cobro({ clave: "a", monto: 20000, createdAt: T }), cobro({ clave: "b", monto: 20000, createdAt: min(1) })];
  const ps: PagoLibre[] = [{ id: 1, saldo: 20000, fechaPago: T }, { id: 2, saldo: 20000, fechaPago: T }];
  assert.deepEqual(emparejarAutomatico(cs, ps), []);
  assert.equal(candidatos(cs[0], ps).length, 2);
  assert.equal(candidatos(cs[1], ps).length, 2);
  assert.equal(estadoDe(cs[0], 2, min(1), min(0)), "ambiguo");
  const cs2 = [cobro({ clave: "a", monto: 5000, createdAt: min(1) }), cobro({ clave: "b", monto: 6000, createdAt: min(1) })];
  const ps2: PagoLibre[] = [{ id: 1, saldo: 5000, fechaPago: T }, { id: 2, saldo: 6000, fechaPago: T }];
  const norm = (x: { cobroClave: string; pagoId: number }[]) => [...x].sort((a, b) => a.cobroClave.localeCompare(b.cobroClave));
  assert.deepEqual(norm(emparejarAutomatico(cs2, ps2)), norm(emparejarAutomatico([...cs2].reverse(), [...ps2].reverse())));
  assert.equal(emparejarAutomatico(cs2, ps2).length, 2);
});

test("estadoDe mostrador", () => {
  const c = cobro({ clave: "a" });
  assert.equal(estadoDe(c, 0, min(5), min(4)), "esperando");
  assert.equal(estadoDe(c, 0, min(16), min(15)), "sin_pago");
  assert.equal(estadoDe(c, 0, min(16), min(7)), "sin_conexion");
  assert.equal(estadoDe(c, 0, min(16), null), "sin_conexion");
  assert.equal(estadoDe({ ...c, manual: true }, 0, min(16), null), "verificado_manual");
  assert.equal(estadoDe({ ...c, pagoId: 3 }, 0, min(16), null), "confirmado");
});

test("estadoDe distancia", () => {
  const c = cobro({ clave: "a", tipo: "distancia" });
  assert.equal(estadoDe(c, 0, min(60), min(59)), "esperando");
  assert.equal(estadoDe(c, 0, min(121), min(120)), "sin_pago");
});

test("pagoId heredado en repartos", () => {
  const f = [
    fila({ id: 1, refEntidad: "x", refId: "1", pagoId: 4 }),
    fila({ id: 2, refEntidad: "x", refId: "1", pagoId: null }),
  ];
  const [c] = agruparCobros(f);
  assert.equal(c.pagoId, 4);
  assert.equal(estadoDe(c, 0, min(20), null), "confirmado");
});

test("estadoDe vencido con una opción sin vincular es ambiguo, no sin_pago", () => {
  assert.equal(estadoDe(cobro({ clave: "a" }), 1, min(16), min(15)), "ambiguo");
});

test("e-commerce: Wompi queda verificado (no se busca en Bancolombia); transferencia directa es a distancia", () => {
  const filas = [
    fila({ id: 1, moduloSlug: "con_sentido", refEntidad: "ecommerce_ventas", refId: "v1", manual: true, wompi: "123-abc" }),
    fila({ id: 2, moduloSlug: "con_sentido", refEntidad: "ecommerce_ventas", refId: "v2", createdAt: min(1) }),
  ];
  const [wompi, directa] = agruparCobros(filas);
  assert.equal(wompi.wompi, "123-abc");
  assert.equal(wompi.tipo, "distancia");
  assert.equal(estadoDe(wompi, 0, min(600), min(599)), "wompi");
  assert.equal(directa.wompi, null);
  assert.equal(directa.tipo, "distancia");
  // Un pago de Bancolombia del mismo monto va a la directa, nunca a la de Wompi.
  const pagos: PagoLibre[] = [{ id: 9, saldo: 1000, fechaPago: T }];
  assert.deepEqual(emparejarAutomatico([wompi, directa], pagos), [{ cobroClave: directa.clave, pagoId: 9 }]);
});
