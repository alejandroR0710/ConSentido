# Cobro pendiente de verificación — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** En Caja, Migao y Con Sentido, un cobro con parte por banco se deja "Listo para verificación" (guardado en el servidor sin registrar) y el servidor lo registra solo cuando llega el pago de Bancolombia que coincide; se quitan los 4 dígitos de la transferencia.

**Architecture:** Tabla `cobros_pendientes_banco` con el cuerpo exacto del registro. El emparejamiento existente (`emparejarYAvisar`, una corrida a la vez) primero empareja pendientes ↔ pagos libres; al encontrar uno, reclama el pendiente (`esperando`→`registrando`, pago apartado) en transacción, llama al MISMO servicio de registro del módulo con el usuario original, vincula los movimientos por banco resultantes al pago y marca `registrado` (o `revisar`). El frontend reemplaza el botón de registrar por "Listo para verificación" cuando el pago lleva banco y muestra los pendientes en la barra de abajo.

**Tech Stack:** Express + zod + pool MySQL propio (`$n`, `= ANY($1)`→IN), React + Vite + Tailwind, pruebas `tsx --test`.

**Spec:** `docs/superpowers/specs/2026-12-28-cobro-pendiente-verificacion-design.md` (construye sobre `2026-12-28-verificacion-pagos-bancolombia-design.md`, en producción).

## Global Constraints

- Costo cero; nada de procesos persistentes ni `setInterval` en el backend (el latido de Apps Script es el reloj).
- Migración a mano `database/mysql/migraciones/2026-12-29_cobros_pendientes_banco.sql`, idempotente (`IF NOT EXISTS` / patrón `information_schema` + `PREPARE`), importada en phpMyAdmin ANTES del push; replicar en `database/mysql/schema.sql`. `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs`.
- Estados exactos: `esperando`, `registrando`, `registrado`, `revisar`, `cancelado`.
- Tipos exactos: `caja_ingreso`, `migao_cerrar`, `migao_items`, `migao_abono`, `con_sentido_venta`. (El "cobrar también la mesa" de IngresoModal ya llama a `migaoApi.registrarAbono` → es `migao_abono`; no hay tipo propio.)
- Emparejamiento: monto exacto en centavos = `monto_banco`; fecha del pago entre 30 min antes y 10 min después de `creado_en`; automático solo si es único en las dos direcciones; pagos apartados por un pendiente no son libres para nadie más.
- Nunca dos registros por un pendiente: solo se registra desde `registrando` reclamado en transacción; un pendiente que quede en `registrando` nunca se reintenta solo (se muestra como revisar con "verificar en el historial si se registró").
- Migao: con un pendiente `esperando` o `registrando` sobre la orden, el servidor rechaza agregar/editar ítems, cargos para llevar, iniciar cobro, cancelar la orden y cualquier cobro directo, con el texto exacto `Esta cuenta está esperando una transferencia; cancela el pendiente para modificarla`. El ejecutor del pendiente sí puede cobrar (el cobro solo se bloquea con `esperando`).
- Acciones: aprobar a mano (motivo obligatorio) roles `Root`, `Super Root`, `Cajero`; cancelar: quien lo creó o esos roles. Elegir pago: esos roles o quien lo creó.
- Alarma única a los 15 min en `esperando`: push a `Root`, `Super Root`, `Cajero`: `Cobro por banco de $X esperando transferencia hace 15 min`.
- Registro diferido en el turno abierto en ese momento; sin turno abierto → `revisar`. Auditoría: acción a nombre de la cajera original con nota `registro automático al confirmar transferencia`.
- Textos de botón: `Listo para verificación`. Chips: `⏳ Esperando $30.200`, `🔀 Elegir pago $30.200`, `⚠️ Revisar $30.200`, `✅ Registrado $30.200` (se oculta a los 8 s).
- Sin Docker ni servidores locales. Verificación: `cd backend && npm test && npx tsc --noEmit`; `cd frontend && ./node_modules/.bin/tsc -b`. El usuario pidió minimizar pruebas: solo las pruebas de funciones puras que nombra este plan.

## Review Focus

0. Dos transferencias del mismo valor el mismo minuto: nunca se emparejan solas (ambiguo) y, si se amarró el pago equivocado, `Cambiar pago` lo corrige o intercambia (Task 4 ruta, Task 6 UI).

1. Doble clic / reintento de red en "Listo para verificación" → un solo pendiente (`clave_idempotencia UNIQUE` en Task 2; Task 4 devuelve la fila existente; Task 7 reusa la clave por formulario).
2. Dos pendientes de $30.200 y un pago de $30.200 → ninguno se registra solo; ambos quedan 🔀 (prueba pura en Task 3).
3. El servicio de registro lanza error (orden ya cerrada, sin turno) → pendiente `revisar`, pago sigue apartado, nada registrado (Task 4, revisión de código del bloque try/catch).
4. Un pago apartado no aparece en "Pagos sin vincular" ni como candidato de la verificación posterior (Task 3 prueba pura: `pagosLibres` excluye apartados; Task 4 SQL).
5. Pago mixto: el monto buscado es solo la parte por banco (Task 4 valida `montoBanco === payload.montoBanco` en mixto; Task 6 `montoBancoDe`, revisión de código).

---

### Task 1: Quitar los 4 dígitos de la transferencia

**Files:**
- Modify: `backend/src/shared/utils/pago-mixto.ts` (`referenciaBancoSchema` queda opcional sin regex obligatoria; `exigirReferenciaBanco` nunca lanza: devuelve la referencia si viene, si no `undefined`)
- Modify: `frontend/src/shared/components/SelectorMetodoPago.tsx` (quitar el campo de referencia, el texto de ayuda, el estado ámbar por referencia y `faltaReferenciaBanco` deja de exigirla: la parte banco está completa con solo monto)
- Modify: llamadores de `faltaReferenciaBanco` / `pedirReferenciaBanco` / `referenciaBancoPayload` en frontend (grep) para que compilen; `referenciaBancoPayload` puede quedarse devolviendo `{}`.

- [ ] **Step 1:** Aplicar los cambios; los cobros viejos conservan `referencia_banco` (no se toca la columna ni los listados que la muestran).
- [ ] **Step 2:** `cd backend && npx tsc --noEmit` y `cd frontend && ./node_modules/.bin/tsc -b` sin errores.
- [ ] **Step 3: Commit** `feat(caja): ya no se piden los 4 dígitos de la transferencia`.

### Task 2: Migración y repositorio de pendientes

**Files:**
- Create: `database/mysql/migraciones/2026-12-29_cobros_pendientes_banco.sql`; Modify: `database/mysql/schema.sql`
- Create: `backend/src/modules/general/verificacion_banco/pendientes.repository.ts`

**Interfaces:**
- Produces (tabla `cobros_pendientes_banco`): `id BIGINT AI PK`, `clave_idempotencia VARCHAR(64) UNIQUE NOT NULL`, `tipo VARCHAR(20)`, `referencia_id VARCHAR(64) NULL` (orden o parte de Migao), `payload JSON NOT NULL`, `monto_banco DECIMAL(12,2)`, `usuario_id` (mismo tipo/FK que `movimientos_caja.usuario_id`), `rol_ids JSON NOT NULL`, `creado_en DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6)`, `estado VARCHAR(12) DEFAULT 'esperando'`, `pago_id BIGINT NULL UNIQUE` (FK `pagos_bancolombia.id`), `error TEXT NULL`, `movimiento_ids JSON NULL`, `resuelto_por` (NULL, mismo tipo que usuario_id), `resuelto_en DATETIME(6) NULL`, `motivo TEXT NULL`, `alertado TINYINT(1) DEFAULT 0`, índice `(estado, creado_en)`, índice `(referencia_id, estado)`.
- Produces (repo, todas reciben `client` opcional como el repo existente):
  - `crearPendiente(p: NuevoPendiente): Promise<PendienteFila>` — `INSERT ... ON DUPLICATE KEY` por `clave_idempotencia` devuelve la fila existente.
  - `listarPendientes(filtro: { estados?: EstadoPendiente[]; desde?: Date }): Promise<PendienteFila[]>`
  - `obtenerPendienteBloqueado(client, id): Promise<PendienteFila | null>` (`FOR UPDATE`)
  - `actualizarPendiente(client, id, cambios: Partial<Pick<PendienteFila,'estado'|'pagoId'|'error'|'movimientoIds'|'resueltoPor'|'resueltoEn'|'motivo'|'alertado'>>)`
  - `pendienteActivoDeReferencia(referenciaId: string, estados: EstadoPendiente[]): Promise<PendienteFila | null>`
  - `idsPagosApartados(): Promise<number[]>` (pago_id de pendientes en `registrando`/`revisar`/`registrado`... cualquier `pago_id` no nulo de pendientes no `cancelado`)
  - Tipos exportados `EstadoPendiente`, `TipoPendiente`, `PendienteFila { id; clave; tipo; referenciaId; payload: unknown; montoBanco: number; usuarioId; rolIds: number[]; creadoEn: Date; estado; pagoId; error; movimientoIds: number[] | null; resueltoPor; resueltoEn; motivo; alertado: boolean }`.
- Modify: `verificacion_banco.repository.ts::listarPagosLibres` excluye `id IN idsPagosApartados` (subconsulta `NOT EXISTS` sobre `cobros_pendientes_banco` con `estado <> 'cancelado'`).

- [ ] **Step 1:** Escribir la migración (idempotente) y replicarla en `schema.sql`.
- [ ] **Step 2:** Implementar el repositorio; `payload`/`rol_ids`/`movimiento_ids` se leen con `JSON.parse` si el driver los devuelve como string.
- [ ] **Step 3:** `cd backend && npx tsc --noEmit` limpio.
- [ ] **Step 4: Commit** `feat(banco): tabla y repositorio de cobros pendientes de verificación`.

### Task 3: Emparejamiento de pendientes (funciones puras)

**Files:**
- Create: `backend/src/modules/general/verificacion_banco/pendientes.ts`
- Test: `backend/src/modules/general/verificacion_banco/pendientes.test.ts`

**Interfaces:**
- Consumes: `PagoLibre` del emparejamiento existente (`{ id; monto; fechaPago: Date }` — usar el tipo que ya exista en `emparejamiento.ts`).
- Produces:
  - `candidatosDePendiente(p: { montoBanco: number; creadoEn: Date }, pagos: PagoLibre[]): PagoLibre[]` — centavos exactos, ventana [creadoEn − 30 min, creadoEn + 10 min].
  - `emparejarPendientes(pendientes: {id:number; montoBanco:number; creadoEn:Date}[], pagos: PagoLibre[]): { pares: {pendienteId:number; pagoId:number}[]; ambiguos: number[] }` — par solo si el pendiente tiene exactamente 1 candidato y ese pago es candidato de exactamente 1 pendiente; `ambiguos` = pendientes con ≥1 candidato que no quedaron en pares.

- [ ] **Step 1: Pruebas (únicas de este plan en backend):**

```ts
test("un pendiente y un pago del mismo monto en ventana → par", () => {
  const r = emparejarPendientes([{ id: 1, montoBanco: 30200, creadoEn: t("11:58") }], [pago(7, 30200, "11:57")]);
  assert.deepEqual(r.pares, [{ pendienteId: 1, pagoId: 7 }]);
});
test("dos pendientes del mismo monto y un pago → ninguno, ambos ambiguos", () => {
  const r = emparejarPendientes([{ id: 1, montoBanco: 30200, creadoEn: t("11:58") }, { id: 2, montoBanco: 30200, creadoEn: t("11:59") }], [pago(7, 30200, "11:57")]);
  assert.deepEqual(r.pares, []); assert.deepEqual(r.ambiguos.sort(), [1, 2]);
});
test("pago 31 min antes queda fuera de la ventana", () => {
  assert.deepEqual(candidatosDePendiente({ montoBanco: 30200, creadoEn: t("12:00") }, [pago(7, 30200, "11:29")]), []);
});
```

- [ ] **Step 2:** `cd backend && npm test` → FAIL (no existe). **Step 3:** implementar. **Step 4:** `npm test` → PASS.
- [ ] **Step 5: Commit** `feat(banco): emparejamiento de cobros pendientes`.

### Task 4: Servicio, ejecutor y rutas de pendientes

**Files:**
- Create: `backend/src/modules/general/verificacion_banco/pendientes.service.ts`, `pendientes.routes.ts`, `pendientes.schema.ts`
- Modify: `verificacion_banco.service.ts` (`emparejarYAvisarUnaVez` llama primero a `procesarPendientes()`; `calcularEstado` agrega `pendientes: PendienteVista[]`), `backend/src/app.ts` (montar `/api/v1/caja/cobros-pendientes` antes de `/api/v1/caja`), repo existente: `movimientosBancoDeUsuarioDesde(usuarioId: string, desde: Date): Promise<FilaBanco[]>`.

**Interfaces:**
- `EJECUTORES: Record<TipoPendiente, { permiso: string; schema: ZodSchema; ejecutar(p: PendienteFila): Promise<unknown> }>`:
  - `caja_ingreso`: permiso `general.caja.registrar_ingreso`, `registrarIngresoSchema`, `cajaService.registrarIngreso(payload, usuarioId)`
  - `migao_cerrar`: `migao.ordenes.cerrar`, `cerrarOrdenSchema`, `migaoService.cerrarOrden(referenciaId, payload, usuarioId, rolIds)`
  - `migao_items`: `migao.ordenes.cerrar`, `pagarItemsSchema`, `migaoService.pagarItems(referenciaId, payload, usuarioId)`
  - `migao_abono`: `migao.ordenes.cerrar`, `registrarAbonoSchema`, `migaoService.registrarAbono(referenciaId /*parteId*/, payload, usuarioId)`
  - `con_sentido_venta`: `con_sentido.ventas.crear`, `registrarVentaSchema`, `conSentidoService.registrarVenta(payload, usuarioId)`
- `crearPendienteService(input: { tipo; referenciaId?; payload; montoBanco; clave }, auth: { usuarioId; rolIds; permisos }): Promise<PendienteVista>` — exige el permiso del tipo, valida `payload` con el schema del tipo, `montoBanco > 0` (en mixto debe ser igual a `payload.montoBanco`), para Migao rechaza si ya hay pendiente `esperando`/`registrando` sobre la misma `referenciaId` (u orden de la parte), crea (idempotente) y llama `revisarGmailAhora()` sin esperar errores.
- `procesarPendientes(): Promise<void>` — lista `esperando`, pagos libres (ya excluye apartados), `emparejarPendientes`, y por cada par `ejecutarPendiente(id, pagoId)`; luego alarma de 15 min (`alertado`).
- `ejecutarPendiente(id: number, pagoId: number, aprobacion?: { usuarioId; motivo }): Promise<void>` — transacción: bloquear pendiente; si no está en `esperando` (o `revisar` cuando es reintento) salir; si hay `pagoId`, bloquear pago y comprobar que sigue libre; marcar `registrando` + `pago_id`; COMMIT. Luego `desde = now()`; `await EJECUTORES[tipo].ejecutar(p)` en try/catch: error → `revisar` con `error = mensaje`. Éxito → `movimientosBancoDeUsuarioDesde(usuarioId, desde)`, agrupar con `agruparCobros` y tomar el cobro cuyo monto = `montoBanco`; crear vínculos al `pagoId` (o `marcarManual` si es aprobación) para esas filas; `registrado` con `movimiento_ids`; auditoría con la nota. Si no se encuentra el cobro → `registrado` igual, con `error = 'registrado; vincular a mano'` (no se reintenta).
- Rutas (`requireAuth`, permiso `general.caja.ver` para leer):
  - `POST /` crear (cuerpo `{ tipo, referenciaId?, payload, montoBanco, clave }`)
  - `POST /:id/elegir-pago` `{ pagoId }` → `ejecutarPendiente(id, pagoId)` si el pago es candidato (ventana) o del mismo monto en las últimas 24 h y libre
  - `POST /:id/aprobar` `{ motivo }` (roles Root/Super Root/Cajero vía permiso `general.caja.verificar_banco`) → `ejecutarPendiente(id, null, {usuarioId, motivo})` + `avisarVerificacionManual`
  - `POST /:id/reintentar` (solo desde `revisar`, reusa `pago_id`)
  - `POST /cambiar-pago` `{ movimientoId, pagoId }` (permiso `general.caja.verificar_banco`) — corrige qué pago quedó amarrado a un cobro ya registrado/confirmado (caso: dos transferencias del mismo valor el mismo minuto). `pagoId` debe tener el mismo monto en centavos que el cobro y fecha en las últimas 24 h. Si el pago está libre: en una transacción se quita el vínculo actual del cobro (todas sus filas, sin crear exclusión), se crea el nuevo, y el pago anterior queda libre. Si el pago está amarrado a OTRO cobro del mismo monto: se intercambian los dos vínculos en la misma transacción (`FOR UPDATE` sobre ambos pagos). Si el cobro venía de un pendiente, se actualiza `pago_id` del pendiente (y el del otro pendiente en el intercambio). Auditoría con el usuario y aviso a Root/Super Root (`Se cambió el pago de un cobro de $X: <pagador anterior> → <pagador nuevo>`).
  - `GET /pagos-mismo-monto?movimientoId=` → pagos de las últimas 24 h con el mismo monto que el cobro: `{ id, pagador, fechaPago, cobroVinculado: { movimientoIds, etiqueta } | null }`.
  - `POST /:id/cancelar` `{ motivo? }` (creador o `general.caja.verificar_banco`); desde `revisar` libera `pago_id` (lo pone NULL)
- `PendienteVista { id; tipo; referenciaId; montoBanco; creadoEn: string; estado; usuarioId; usuarioNombre; error; opciones: {id;pagador;fechaPago}[]; pago: {id;pagador;fechaPago} | null; etiqueta: string }` (etiqueta: `Ingreso`, `Mesa N`, `Venta Con Sentido`).

- [ ] **Step 1:** Implementar schema, servicio y rutas.
- [ ] **Step 2:** `cd backend && npm test && npx tsc --noEmit` limpio.
- [ ] **Step 3: Commit** `feat(banco): cobros pendientes que se registran al llegar la transferencia`.

### Task 5: Bloqueo de la cuenta de Migao mientras espera

**Files:**
- Modify: `backend/src/modules/migao/migao.service.ts`

**Interfaces:**
- Consumes: `pendienteActivoDeReferencia` (Task 2). Para partes, resolver la orden de la parte y buscar pendientes cuya `referencia_id` sea la orden o cualquiera de sus partes (helper en el repo: `pendienteActivoDeOrden(ordenId, estados)`).
- Produces: `asegurarSinPendiente(ordenId: string, estados: EstadoPendiente[]): Promise<void>` lanza `Errors.conflict("Esta cuenta está esperando una transferencia; cancela el pendiente para modificarla")` (o el error 409/400 que use el proyecto).

- [ ] **Step 1:** Llamar `asegurarSinPendiente(orden, ['esperando','registrando'])` al inicio de `agregarItem`, `agregarCargoParaLlevar`, `editarItem`, `cambiarMesaOrden`, `iniciarCobro`, `cancelarOrden`, `cerrarCobroAdministrativo`; y `asegurarSinPendiente(orden, ['esperando'])` en `cerrarOrden`, `pagarItems`, `registrarAbono` (el ejecutor corre con el pendiente ya en `registrando`).
- [ ] **Step 2:** `cd backend && npx tsc --noEmit` limpio.
- [ ] **Step 3: Commit** `feat(migao): la cuenta se bloquea mientras espera la transferencia`.

### Task 6: Frontend — api, chips en la barra y acciones

**Files:**
- Create: `frontend/src/modules/caja/verificacionBanco/pendientes.ts` (api + `montoBancoDe`), `frontend/src/modules/caja/verificacionBanco/AccionesPendienteModal.tsx`, `frontend/src/modules/caja/verificacionBanco/EstadoBancoContext.tsx` (sin pruebas: el frontend no tiene framework de pruebas).
- Modify: `tipos.ts` (`PendienteVista`, `EstadoVerificacion.pendientes`), `frontend/src/shared/layout/BarraMinimizados.tsx` (chips de pendientes del usuario actual; la barra existe también si solo hay pendientes; mantener el espacio reservado), `PanelVerificacionBanco.tsx` (comparte el estado: exponer un pequeño contexto `EstadoBancoContext` montado en AppShell que sondea `/estado` cada 30 s y al evento `verificacion-banco:revisar`, y que usan Panel, Barra, CajaPage y PagosSinVincularPage en lugar de sondear cada uno), `PagosSinVincularPage.tsx` (sección "Cobros pendientes de verificación" con todos los pendientes).

**Interfaces:**
- `crearPendiente(input: { tipo: TipoPendiente; referenciaId?: string; payload: unknown; montoBanco: number; clave: string }): Promise<PendienteVista>`; `elegirPagoPendiente(id, pagoId)`, `aprobarPendiente(id, motivo)`, `reintentarPendiente(id)`, `cancelarPendiente(id, motivo?)`; todas disparan `verificacion-banco:revisar` al terminar.
- `montoBancoDe(pago: MetodoPagoValor, total: number): number` — `mixto` → `pago.montoBanco`; `banco` → `total`; `efectivo` → 0.
- `cambiarPagoDeCobro(movimientoId, pagoId)`, `pagosMismoMonto(movimientoId)`; en `EstadoBancoIcono` (cobros ✅ confirmados y ✅ registrados desde pendiente) agregar la acción **Cambiar pago** (solo `puedeVerificarBanco`): lista los pagos del mismo monto con pagador y hora, marcando los que ya están en otro cobro ("intercambiar con <etiqueta>"), y confirma antes de aplicar.
- Chip: tocarlo abre `AccionesPendienteModal` (estado, error, opciones para elegir pago, aprobar a mano con motivo — solo `puedeVerificarBanco` —, reintentar si `revisar`, cancelar).

- [ ] **Step 1:** Implementar. **Step 2:** `cd frontend && ./node_modules/.bin/tsc -b` limpio.
- [ ] **Step 3: Commit** `feat(banco): cobros pendientes en la barra y en Pagos sin vincular`.

### Task 7: Frontend — botón "Listo para verificación" en los cobros

**Files:**
- Modify: `frontend/src/modules/caja/components/IngresoModal.tsx` (ingreso normal → `caja_ingreso` con el mismo cuerpo que `cajaApi.registrarIngreso`; "cobrar también la mesa" → `migao_abono` con `referenciaId = parteIdFinal` y el mismo cuerpo que `migaoApi.registrarAbono`; la vinculación previa de la mesa sigue igual)
- Modify: `frontend/src/modules/migao/pages/MigaoPage.tsx` (`cerrarOrden` → `migao_cerrar` con `referenciaId = ordenId`; `pagarItems` → `migao_items`; `registrarAbono` → `migao_abono` con `referenciaId = parte.id`; mostrar ⏳ "esperando transferencia" en la orden con pendiente y los mensajes de bloqueo del servidor)
- Modify: `frontend/src/modules/con_sentido/components/NuevaVentaModal.tsx` (`con_sentido_venta`)

**Interfaces:**
- Consumes: `crearPendiente`, `montoBancoDe` (Task 6).
- Regla en las tres pantallas: si `montoBancoDe(pago, total) > 0`, el botón principal dice `Listo para verificación` y llama `crearPendiente` con `clave = crypto.randomUUID?.() ?? fallback` generada una vez por formulario (reintentos reusan la misma clave); al responder bien se cierra el formulario sin marcarlo como registrado en la barra de minimizados (descartar su entrada minimizada) y se muestra `⏳ Esperando la transferencia de $30.200` en la barra. Solo efectivo → botón y flujo actuales.

- [ ] **Step 1:** Implementar. **Step 2:** `cd frontend && ./node_modules/.bin/tsc -b` limpio.
- [ ] **Step 3: Commit** `feat(caja): cobros por banco quedan listos para verificación`.

### Task 8: Puesta en marcha (con el dueño)

- [ ] Importar `2026-12-29_cobros_pendientes_banco.sql` en phpMyAdmin.
- [ ] Unir a main y subir; reiniciar el backend (procedimiento lsnode).
- [ ] Prueba real: un "Registrar ingreso" por banco de $1.000 → `Listo para verificación` → transferir → chip ✅ y el movimiento aparece en el historial del turno. Una mesa de Migao por banco de $1.100 igual. Cancelar un pendiente sin transferir.
