import { test } from "node:test";
import assert from "node:assert/strict";
import { crearLlamador } from "./script_gmail";

function armar(falla = false) {
  let t = 0;
  let n = 0;
  const llamar = async () => {
    n++;
    if (falla && n === 1) throw new Error("x");
  };
  return { f: crearLlamador(llamar, () => t), avanzar: (ms: number) => (t = ms), llamadas: () => n };
}

test("dos llamadas simultáneas ejecutan una vez; a 1000 ms reutiliza; a 4001 ms ejecuta de nuevo", async () => {
  const c = armar();
  await Promise.all([c.f(), c.f()]);
  assert.equal(c.llamadas(), 1);
  c.avanzar(1000);
  await c.f();
  assert.equal(c.llamadas(), 1);
  c.avanzar(4001);
  await c.f();
  assert.equal(c.llamadas(), 2);
});

test("si llamar rechaza, la siguiente llamada tras 4000 ms vuelve a intentar", async () => {
  const c = armar(true);
  await assert.rejects(c.f());
  c.avanzar(4001);
  await c.f();
  assert.equal(c.llamadas(), 2);
});
