# Reservas de Talleres y Experiencias — Plan de Implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Construir el módulo de Talleres: registrar reservas con anticipo, vincular una mesa de Migao a cada reserva para su consumo, liquidar automáticamente ese consumo contra el total del taller al cerrarlo (repartiendo el dinero ya cobrado entre Talleres y Migao sin crear movimientos fantasma), y un calendario interno para evitar cruces de horario.

**Architecture:** Nuevo módulo backend `talleres` (schema/service/repository/controller/routes, mismo patrón que `con_sentido`) que orquesta tres piezas ya existentes: Caja (`registrarIngreso` con `referenciaEntidad`, y el precedente de editar un turno ya cerrado), Migao (mesas y órdenes, para el consumo), y una nueva vista de calendario en el frontend (componente propio, sin librería nueva).

**Tech Stack:** Igual que el resto del repo — Node/Express/TypeScript + MySQL (`mysql2`, SQL en sintaxis Postgres traducida) en el backend; React/TypeScript + Tailwind en el frontend, sin librerías nuevas.

**Spec:** `docs/superpowers/specs/2026-11-30-talleres-reservas-calendario-design.md`

## Global Constraints

- El proyecto **no tiene framework de pruebas automatizadas** (sin jest/vitest/mocha, sin archivos `*.test.*`, sin script `test` en `package.json`, confirmado en ambos `package.json`). La verificación de cada tarea usa `npm run typecheck` (backend y frontend), `npm run build` (backend), y una verificación manual/runtime de la función nueva (igual que se hizo para la función "Comparar con el e-commerce" en esta misma sesión) — **no se introduce un framework de pruebas nuevo como efecto secundario de este plan**. Donde el paso dice "verificar en runtime", es un script de un solo uso con `tsx` contra la base de datos de desarrollo (en el scratchpad, no se commitea) o una prueba manual vía `curl`/UI.
- MySQL vía `mysql2`. El SQL dentro de los repositorios `.ts` (ejecutado vía `pool.query()`) se escribe en sintaxis Postgres (`$1`, `RETURNING`, `ON CONFLICT ... DO UPDATE`, `now()`) y se traduce en runtime (`backend/src/shared/db/pool.ts::traducir()`) — seguir ese estilo ahí. Los **archivos de migración** (`.sql` en `database/mysql/migraciones/`) son distintos: se corren directo contra MySQL (phpMyAdmin/cliente mysql), sin pasar por `pool.ts`, así que van en sintaxis MySQL normal (confirmado contra `2026-11-06_mesas_administrativas.sql` y lo ya aplicado en la Tarea 1) — no Postgres-style ahí.
- `mesas.id` es `INT AUTO_INCREMENT`, no UUID (confirmado en la Tarea 1) — cualquier `mesaId`/`mesa_id` en este plan es `number`/`INT`, nunca `string`/`UUID`.
- Toda migración nueva es un archivo independiente en `database/mysql/migraciones/` (NO editar `database/mysql/schema.sql` directamente), re-ejecutable sin duplicar filas (usar `WHERE NOT EXISTS` para los `INSERT` de catálogo, igual que `database/mysql/migraciones/2026-11-06_mesas_administrativas.sql`). Un `ALTER TABLE ... ADD COLUMN` no es re-ejecutable por naturaleza en MySQL (no existe `ADD COLUMN IF NOT EXISTS`); guardarlo con `information_schema` + `PREPARE` si el archivo necesita poder correrse más de una vez (como ya se hizo en la Tarea 1), o documentar "correr una sola vez" si no.
- `movimientos_caja.monto` tiene `CHECK (monto > 0)` — nunca actualizar un movimiento a `monto = 0`; si una reasignación deja el remanente en cero, el movimiento original se elimina (con su auditoría en `movimientos_caja_ediciones` insertada ANTES del `DELETE`, mismo orden que `anularMovimientosPorReferencia` en `caja.service.ts`), no se actualiza a cero.
- Cualquier recálculo de cierre de turno (`caja.service.ts::recalcularCierresSiEstanCerrados`) se llama **después** del COMMIT de la transacción que originó el cambio, nunca dentro de ella (mismo cuidado que el resto del código ya documenta).
- Nuevos permisos bajo el namespace `talleres.*`, módulo `talleres` (ya existe en `modulos`), otorgados a los mismos roles que ya tienen `general.caja.registrar_ingreso` (consulta dinámica, nunca nombres de rol hardcodeados) — esto no es un panel solo-admin.
- Convención de archivos por módulo backend: `talleres.schema.ts`, `talleres.service.ts`, `talleres.repository.ts`, `talleres.controller.ts`, `talleres.routes.ts` (igual que `con_sentido`). Frontend: `frontend/src/modules/talleres/api.ts` + `pages/` + `components/`.
- No se toca la opción directa de área "Talleres" dentro de "Monto único"/"Agregar productos" del `IngresoModal` existente — se deja abierta, por decisión explícita del dueño del producto.

## Review Focus

- Consumo de mesa mayor que el total pagado por el taller: debe rechazar el cierre con un error claro, nunca repartir un número negativo ni dejar el cierre a medias (prueba en Tarea 6).
- Traslape de horario en el límite exacto (un taller termina a las 14:00, otro empieza a las 14:00): no debe contar como cruce — intervalos semiabiertos (prueba en Tarea 7).
- Cerrar un taller ya cerrado (doble clic, doble request): debe rechazarse sin repartir el dinero dos veces (prueba en Tarea 6).
- Reasignar un movimiento cuyo remanente para Talleres queda en exactamente cero: debe eliminar el movimiento original (con auditoría), nunca actualizarlo a `monto = 0` (prueba en Tarea 6).
- El abono y el saldo pueden caer en turnos ya cerrados en días distintos: cada turno afectado debe recalcular su propio cierre de forma independiente, y un turno que sigue abierto no debe recalcularse (prueba en Tarea 6).

---

## Task 1: Migración de esquema

**Files:**
- Create: `database/mysql/migraciones/2026-11-30_talleres_reservas.sql`
- Modify: `backend/src/modules/general/caja/caja.schema.ts:5` (agregar `"anticipos_talleres"` a `MODULO_ORIGEN_VALUES`)

**Interfaces:**
- Produces: tablas `talleres_reservas`, `talleres_reserva_participantes`; columna `mesas.es_taller`; fila en `modulos` con slug `anticipos_talleres`; permisos `talleres.reservas.ver`, `talleres.reservas.crear`, `talleres.reservas.cobrar_saldo`, `talleres.reservas.cerrar`. Todas las tareas siguientes dependen de estos nombres exactos.

- [ ] **Step 1: Escribir la migración**

> **Nota post-implementación (Task 1 ya ejecutada):** `mesas.id` resultó ser
> `INT AUTO_INCREMENT`, no UUID — así que `mesa_id` abajo es `INT`, no
> `UUID`. Cualquier interfaz posterior del plan que diga `mesaId: string`
> debe leerse como `mesaId: number`. Además, los archivos de migración de
> este proyecto están en sintaxis MySQL directa (no Postgres-traducida) —
> solo el SQL dentro de los repositorios `.ts` (ejecutado vía `pool.query()`)
> sigue el estilo Postgres que traduce `pool.ts::traducir()`.

```sql
-- database/mysql/migraciones/2026-11-30_talleres_reservas.sql
-- Re-ejecutable: los INSERT de catálogo usan WHERE NOT EXISTS.

ALTER TABLE mesas ADD COLUMN es_taller BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS talleres_reservas (
  id CHAR(36) PRIMARY KEY DEFAULT (UUID()), -- mismo mecanismo que `ordenes.id`/`usuarios.id`.
  mesa_id INT NOT NULL REFERENCES mesas(id),
  fecha DATE NOT NULL,
  hora_inicio TIME NOT NULL,
  hora_fin TIME NOT NULL,
  cantidad_personas INT NOT NULL CHECK (cantidad_personas > 0),
  responsable VARCHAR(150) NOT NULL,
  descripcion TEXT,
  monto_total DECIMAL(12,2) NOT NULL CHECK (monto_total > 0),
  estado VARCHAR(20) NOT NULL DEFAULT 'reservado' CHECK (estado IN ('reservado', 'pagado', 'cerrado')),
  usuario_id UUID NOT NULL REFERENCES usuarios(id),
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  closed_at TIMESTAMP,
  CHECK (hora_fin > hora_inicio)
);

CREATE TABLE IF NOT EXISTS talleres_reserva_participantes (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  reserva_id UUID NOT NULL REFERENCES talleres_reservas(id) ON DELETE CASCADE,
  nombre VARCHAR(150) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

INSERT INTO modulos (slug, nombre)
SELECT 'anticipos_talleres', 'Anticipos de Talleres'
WHERE NOT EXISTS (SELECT 1 FROM modulos WHERE slug = 'anticipos_talleres');

INSERT INTO permisos (modulo_id, accion, codigo)
SELECT m.id, v.accion, v.codigo
FROM modulos m
CROSS JOIN (
  SELECT 'ver' AS accion, 'talleres.reservas.ver' AS codigo
  UNION ALL SELECT 'crear', 'talleres.reservas.crear'
  UNION ALL SELECT 'cobrar_saldo', 'talleres.reservas.cobrar_saldo'
  UNION ALL SELECT 'cerrar', 'talleres.reservas.cerrar'
) v
WHERE m.slug = 'talleres'
  AND NOT EXISTS (SELECT 1 FROM permisos WHERE codigo = v.codigo);

INSERT INTO roles_permisos (rol_id, permiso_id)
SELECT rp.rol_id, p.id
FROM roles_permisos rp
JOIN permisos base ON base.id = rp.permiso_id AND base.codigo = 'general.caja.registrar_ingreso'
JOIN permisos p ON p.codigo IN (
  'talleres.reservas.ver', 'talleres.reservas.crear',
  'talleres.reservas.cobrar_saldo', 'talleres.reservas.cerrar'
)
WHERE NOT EXISTS (
  SELECT 1 FROM roles_permisos rp2 WHERE rp2.rol_id = rp.rol_id AND rp2.permiso_id = p.id
);
```

- [ ] **Step 2: Aplicar la migración en la base de desarrollo local y verificar**

Aplicar el archivo (phpMyAdmin o el cliente mysql, igual que las migraciones anteriores de este proyecto). Verificar con consultas directas: `DESCRIBE talleres_reservas`, `DESCRIBE talleres_reserva_participantes`, `SELECT * FROM modulos WHERE slug='anticipos_talleres'`, `SELECT codigo FROM permisos WHERE codigo LIKE 'talleres.reservas.%'` (deben verse las 4 filas), y `SELECT rp.* FROM roles_permisos rp JOIN permisos p ON p.id=rp.permiso_id WHERE p.codigo LIKE 'talleres.reservas.%'` (debe haber al menos una fila por cada rol que ya tenía `general.caja.registrar_ingreso`).
Expected: todas las tablas/columnas/filas existen tal como se definieron.

- [ ] **Step 3: Verificar que la migración es re-ejecutable**

Correr el mismo archivo una segunda vez.
Expected: no falla y no duplica filas en `permisos`/`roles_permisos`/`modulos` (volver a correr las consultas del Step 2 y confirmar los mismos conteos).

- [ ] **Step 4: Agregar el nuevo valor al enum del backend**

En `backend/src/modules/general/caja/caja.schema.ts:5`, agregar `"anticipos_talleres"` al arreglo `MODULO_ORIGEN_VALUES`.

- [ ] **Step 5: Typecheck y commit**

Run: `cd backend && npm run typecheck`
Expected: sin errores.

```bash
git add database/mysql/migraciones/2026-11-30_talleres_reservas.sql backend/src/modules/general/caja/caja.schema.ts
git commit -m "feat(talleres): esquema de reservas, mesa de taller y permisos"
```

---

## Task 2: Soporte en Migao — mesa de taller, cierre sin cobro, cálculo de consumo

**Files:**
- Modify: `backend/src/modules/migao/migao.repository.ts` (agregar `crearMesaTaller`)
- Modify: `backend/src/modules/migao/migao.service.ts` (agregar `crearMesaParaReservaTaller`, `cerrarOrdenSinCobro`, exportar/agregar `calcularTotalConsumoOrden`)
- Modify: `frontend/src/modules/migao/pages/MeseroPage.tsx:483-493,704` (excluir mesas `es_taller` del plano normal)
- Modify: `frontend/src/modules/migao/pages/EditorMesasPage.tsx` (revisar si lista todas las mesas para dibujar/posicionar; si lo hace, excluir `es_taller` igual que arriba)
- Modify: `frontend/src/modules/migao/api.ts` (agregar `es_taller: boolean` a la interfaz `Mesa`, líneas 28-43)

**Interfaces:**
- Consumes: columna `mesas.es_taller` (Tarea 1); `migao.repository.ts::getItemsPorOrden(ordenId, executor?)` y `migao.service.ts::calcularItemsConSubtotal<T>(items)` (ya existen, línea ~867 y ~661) para calcular el consumo; `migao.repository.ts::cerrarOrdenEstado(client, ordenId)` (ya existe) para cerrar la orden; `migao.service.ts::aplicarConsumoFaltanteAlCerrar` (ya existe, se llama igual que en `cerrarOrden`) para el descuento de inventario.
- Produces: `migao.service.ts::crearMesaParaReservaTaller(params: { numero: string; capacidad: number }, client: PoolClient): Promise<Mesa>`, `migao.service.ts::cerrarOrdenSinCobro(ordenId: string, usuarioId: string, client: PoolClient): Promise<void>` (el `usuarioId` lo exige `aplicarConsumoFaltanteAlCerrar` para la auditoría de inventario), `migao.service.ts::calcularTotalConsumoOrden(ordenId: string, executor?: PoolClient): Promise<number>`, y `migao.service.ts::obtenerOrdenActivaDeMesa(mesaId: number, executor?: Pool | PoolClient): Promise<{ id: string } | null>` — usadas por el módulo `talleres` en las Tareas 4, 6 y 10 (la mesa de un taller nunca aparece en el flujo normal de mesero — ver Step 7 — así que `talleres` necesita su propia forma de encontrar/saber si ya existe una orden abierta sobre su mesa).

- [ ] **Step 1: `migao.repository.ts::crearMesaTaller`**

```ts
export async function crearMesaTaller(
  params: { numero: string; capacidad: number },
  client: PoolClient,
): Promise<Mesa> {
  // INSERT INTO mesas (numero, piso, capacidad, estado, activo, administrativa, es_taller)
  // VALUES ($1, 1, $2, 'libre', true, false, true) RETURNING *
  // zona_id, pos_x, pos_y, ancho, alto se dejan NULL/sin valor — no aparece en el plano.
}
```

- [ ] **Step 2: Verificar en runtime**

Script de un solo uso (`tsx` en el scratchpad) que llame `crearMesaTaller({ numero: "TLR-TEST01", capacidad: 4 }, pool)` y luego lea la fila con un `SELECT * FROM mesas WHERE numero='TLR-TEST01'`.
Expected: fila creada con `es_taller = true`, `zona_id IS NULL`. Borrar la fila de prueba al terminar.

- [ ] **Step 3: `migao.service.ts::crearMesaParaReservaTaller`**

```ts
export async function crearMesaParaReservaTaller(
  params: { numero: string; capacidad: number },
  client: PoolClient,
): Promise<Mesa> {
  return repo.crearMesaTaller(params, client);
}
```

(Envoltorio delgado — el módulo `talleres` no debe importar `migao.repository` directamente, solo `migao.service`, igual que otros módulos cruzados en este proyecto.)

- [ ] **Step 4: `migao.service.ts::obtenerOrdenActivaDeMesa`**

Revisar primero si ya existe algo equivalente (ej. lo que use `combinarMesasConOrdenes` en el frontend para saber qué mesas tienen orden abierta) antes de escribir uno nuevo.

```ts
export async function obtenerOrdenActivaDeMesa(
  mesaId: number,
  executor: Pool | PoolClient = pool,
): Promise<{ id: string; estado: string } | null> {
  // SELECT id, estado FROM ordenes WHERE mesa_id = $1 AND estado NOT IN ('cerrada', 'cancelada')
  // ORDER BY created_at DESC LIMIT 1
}
```

- [ ] **Step 5: `migao.service.ts::calcularTotalConsumoOrden`**

```ts
export async function calcularTotalConsumoOrden(
  ordenId: string,
  executor: Pool | PoolClient = pool,
): Promise<number> {
  const itemsRaw = await repo.getItemsPorOrden(ordenId, executor);
  const items = calcularItemsConSubtotal(itemsRaw).filter(
    (i) => i.estado !== "cancelado" && !i.venta_id,
  );
  return items.reduce((acc, i) => acc + i.subtotal, 0);
}
```

(Mismo filtro que usa `cerrarOrden` internamente — ítems cancelados o ya pagados aparte no cuentan.)

- [ ] **Step 6: `migao.service.ts::cerrarOrdenSinCobro`**

```ts
export async function cerrarOrdenSinCobro(ordenId: string, usuarioId: string, client: PoolClient): Promise<void> {
  // 1. Cargar la orden; si estado ya es 'cerrada' o 'cancelada', lanzar Errors.conflict.
  // 2. await aplicarConsumoFaltanteAlCerrar(client, items, usuarioId) — mismo paso que cerrarOrden,
  //    para que el inventario quede correcto aunque no haya cobro (usuarioId es obligatorio:
  //    lo exige la auditoría del movimiento de inventario, sin valor placeholder seguro).
  // 3. await repo.cerrarOrdenEstado(client, ordenId).
  // Nunca llama cajaService.registrarIngreso ni crea filas en `pagos`.
}
```

- [ ] **Step 7: Verificar en runtime**

Script de un solo uso: crear una orden de prueba sobre una mesa de prueba, agregarle un ítem (reutilizando el endpoint existente de agregar ítems), llamar `cerrarOrdenSinCobro`, y verificar con `SELECT estado, closed_at FROM ordenes WHERE id = $1` que quedó `'cerrada'` con `closed_at` no nulo, y con `SELECT * FROM pagos WHERE orden_id = $1` que no se creó ninguna fila.
Expected: orden cerrada, cero filas en `pagos`.

- [ ] **Step 8: Excluir mesas `es_taller` del plano normal de Migao**

En `frontend/src/modules/migao/pages/MeseroPage.tsx`, en las dos líneas que ya filtran `administrativa` (~483 y ~704), agregar `!m.es_taller` a la condición (ej. `mesasLayout.filter((m) => m.piso === borradorPiso && m.activo && !m.es_taller && (puedeVerAdministrativas || !m.administrativa))`). Revisar `EditorMesasPage.tsx`: si tiene una lista similar de mesas para dibujar/posicionar, aplicar el mismo filtro allí. Esto es solo una red de seguridad visual — el flujo real para abrir/usar la mesa de un taller vive en el módulo `talleres` (Tarea 10), no en `MeseroPage`.

- [ ] **Step 9: Typecheck y verificación visual**

Run: `cd backend && npm run typecheck && cd ../frontend && npx tsc -b --noEmit`
Expected: sin errores. Abrir `/mesero` en el navegador con una mesa de prueba marcada `es_taller=true` en la base de dev y confirmar que no aparece en el plano (borrar la mesa de prueba al terminar).

- [ ] **Step 10: Commit**

```bash
git add backend/src/modules/migao/migao.repository.ts backend/src/modules/migao/migao.service.ts frontend/src/modules/migao/pages/MeseroPage.tsx frontend/src/modules/migao/pages/EditorMesasPage.tsx frontend/src/modules/migao/api.ts
git commit -m "feat(migao): mesa de taller, cierre sin cobro y cálculo de consumo para reservas de Talleres"
```

---

## Task 3: Módulo Talleres — crear reserva (con mesa, abono y participantes)

**Files:**
- Create: `backend/src/modules/talleres/talleres.schema.ts`
- Create: `backend/src/modules/talleres/talleres.repository.ts`
- Create: `backend/src/modules/talleres/talleres.service.ts`
- Create: `backend/src/modules/talleres/talleres.controller.ts`
- Create: `backend/src/modules/talleres/talleres.routes.ts`
- Modify: `backend/src/app.ts` (o donde se registren los routers — seguir el mismo patrón que `conSentidoRouter`)

**Interfaces:**
- Consumes: `cajaService.registrarIngreso(input, usuarioId, executor)` (ya existe, `caja.service.ts:124`) pasando `referenciaEntidad: "reserva_taller"`, `referenciaId: <reserva.id>`, `moduloOrigenSlug: "anticipos_talleres"`, y el mismo `client` de la transacción; `migaoService.crearMesaParaReservaTaller` (Tarea 2).
- Produces: `talleres.repository.ts::crearReserva(input, usuarioId, client): Promise<ReservaTaller>`, `talleres.repository.ts::agregarParticipante(reservaId, nombre, client)`, `talleres.service.ts::crearReserva(input: CrearReservaInput, usuarioId: string): Promise<ReservaTaller>` — usado por el controller y por el frontend vía `POST /talleres/reservas`.

- [ ] **Step 1: `talleres.schema.ts`**

```ts
export const crearReservaSchema = z.object({
  fecha: z.string(), // "YYYY-MM-DD"
  horaInicio: z.string(), // "HH:MM"
  horaFin: z.string(),
  cantidadPersonas: z.number().int().positive(),
  responsable: z.string().min(1).max(150),
  descripcion: z.string().max(2000).optional(),
  montoTotal: z.number().positive(),
  participantes: z.array(z.string().min(1).max(150)).default([]),
  abono: z.object({
    metodoPago: z.enum(["efectivo", "banco"]),
    monto: z.number().positive(),
  }).or(z.object({
    metodoPago: z.literal("mixto"),
    montoEfectivo: z.number().nonnegative(),
    montoBanco: z.number().nonnegative(),
  })),
}).refine((v) => v.horaFin > v.horaInicio, { message: "horaFin debe ser mayor que horaInicio" });
```

- [ ] **Step 2: `talleres.repository.ts` — `crearReserva` y `agregarParticipante`**

```ts
export async function crearReserva(
  input: { mesaId: number; fecha: string; horaInicio: string; horaFin: string; cantidadPersonas: number; responsable: string; descripcion?: string; montoTotal: number; usuarioId: string },
  client: PoolClient,
): Promise<ReservaTaller> {
  // INSERT INTO talleres_reservas (mesa_id, fecha, hora_inicio, hora_fin, cantidad_personas,
  //   responsable, descripcion, monto_total, estado, usuario_id)
  // VALUES (..., 'reservado', ...) RETURNING *
}

export async function agregarParticipante(reservaId: string, nombre: string, client: PoolClient): Promise<void> {
  // INSERT INTO talleres_reserva_participantes (reserva_id, nombre) VALUES ($1, $2)
}
```

- [ ] **Step 3: `talleres.service.ts::crearReserva`**

```ts
export async function crearReserva(input: CrearReservaInput, usuarioId: string): Promise<ReservaTaller> {
  return withTransaction(async (client) => {
    const mesa = await migaoService.crearMesaParaReservaTaller(
      { numero: `TLR-${crypto.randomUUID().slice(0, 6).toUpperCase()}`, capacidad: input.cantidadPersonas }, // 6 hex, no 8: `mesas.numero` es VARCHAR(10) y "TLR-" ya ocupa 4.
      client,
    );
    const reserva = await repo.crearReserva({ mesaId: mesa.id, ...input, usuarioId }, client);
    for (const nombre of input.participantes) {
      await repo.agregarParticipante(reserva.id, nombre, client);
    }
    await cajaService.registrarIngreso(
      {
        moduloOrigenSlug: "anticipos_talleres",
        referenciaEntidad: "reserva_taller",
        referenciaId: reserva.id,
        motivo: `Abono taller: ${input.responsable}`,
        ...input.abono,
      },
      usuarioId,
      client,
    );
    return reserva;
  });
}
```

(Usar el helper de transacción que ya use este proyecto para operaciones multi-tabla — revisar cómo `con_sentido.service.ts::registrarVenta` abre su transacción y copiar ese mismo patrón exacto en vez de `withTransaction` si el nombre real es otro.)

- [ ] **Step 4: `talleres.controller.ts` y `talleres.routes.ts`**

```ts
export async function crearReservaController(req: Request, res: Response) {
  const data = crearReservaSchema.parse(req.body);
  const reserva = await service.crearReserva(data, req.auth!.usuarioId);
  return created(res, reserva);
}
```
```ts
talleresRouter.post("/reservas", requirePermission("talleres.reservas.crear"), asyncHandler(crearReservaController));
```

- [ ] **Step 5: Registrar el router**

En el archivo donde se montan los demás routers (donde está `app.use("/con-sentido", conSentidoRouter)`), agregar `app.use("/talleres", talleresRouter)`.

- [ ] **Step 6: Typecheck**

Run: `cd backend && npm run typecheck`
Expected: sin errores.

- [ ] **Step 7: Verificar en runtime**

Con el servidor en dev y un turno abierto, hacer `POST /talleres/reservas` con `curl` (cuerpo de ejemplo con los campos de arriba) y verificar: la fila en `talleres_reservas`, las filas en `talleres_reserva_participantes`, la mesa nueva en `mesas` con `es_taller=true`, y el movimiento nuevo en `movimientos_caja` con `referencia_entidad='reserva_taller'` y `modulo_origen_id` apuntando a `anticipos_talleres`.
Expected: las 4 verificaciones correctas.

- [ ] **Step 8: Commit**

```bash
git add backend/src/modules/talleres/ backend/src/app.ts
git commit -m "feat(talleres): crear reserva con mesa, participantes y abono inicial"
```

---

## Task 4: Módulo Talleres — listar reservas, calendario y detalle (lectura)

**Files:**
- Modify: `backend/src/modules/talleres/talleres.repository.ts` (agregar `listReservas`, `getReservaById`, `listParticipantes`)
- Modify: `backend/src/modules/talleres/talleres.service.ts` (agregar `listarReservas`, `obtenerReserva`)
- Modify: `backend/src/modules/talleres/talleres.controller.ts`
- Modify: `backend/src/modules/talleres/talleres.routes.ts`

**Interfaces:**
- Consumes: `caja.repository.ts::listMovimientosPorReferencia("reserva_taller", reservaId)` (ya existe) para calcular el saldo pagado hasta ahora; `migaoService.obtenerOrdenActivaDeMesa` y `migaoService.calcularTotalConsumoOrden` (Tarea 2) para saber si la mesa ya tiene una orden abierta y cuánto consumo lleva.
- Produces: `talleres.service.ts::listarReservas(rango?: { desde: string; hasta: string }): Promise<ReservaTallerResumen[]>` y `talleres.service.ts::obtenerReserva(id: string): Promise<ReservaTallerDetalle>` — el frontend (Tareas 7-10) consume ambos vía `GET /talleres/reservas` y `GET /talleres/reservas/:id`.

- [ ] **Step 1: `talleres.repository.ts::listReservas` y `getReservaById`**

```ts
export async function listReservas(rango?: { desde: string; hasta: string }): Promise<ReservaTallerRow[]> {
  // SELECT r.*, m.numero AS mesa_numero FROM talleres_reservas r JOIN mesas m ON m.id = r.mesa_id
  // [WHERE r.fecha BETWEEN $1 AND $2] ORDER BY r.fecha ASC, r.hora_inicio ASC
}

export async function getReservaById(id: string): Promise<ReservaTallerRow | null> {
  // SELECT r.*, m.id AS mesa_id, m.numero AS mesa_numero, m.piso AS mesa_piso FROM talleres_reservas r
  // JOIN mesas m ON m.id = r.mesa_id WHERE r.id = $1
}

export async function listParticipantes(reservaId: string): Promise<{ id: number; nombre: string }[]> {
  // SELECT id, nombre FROM talleres_reserva_participantes WHERE reserva_id = $1 ORDER BY created_at ASC
}
```

- [ ] **Step 2: `talleres.service.ts::listarReservas` y `obtenerReserva`**

`listarReservas` mapea cada fila a `{ id, fecha, horaInicio, horaFin, responsable, cantidadPersonas, montoTotal, estado }` (lo que necesita el calendario/tabla). `obtenerReserva` además junta `participantes` (vía `listParticipantes`), `saldoPagado` (suma de `listMovimientosPorReferencia` para esa reserva — importar desde `caja.repository.ts`, no desde `caja.service.ts`, para no reabrir la lógica de turno), `saldoPendiente = montoTotal - saldoPagado`, y el resultado de `migaoService.obtenerOrdenActivaDeMesa(mesa_id)`: si devuelve una orden, incluye `ordenId` y `consumoActual` (vía `calcularTotalConsumoOrden`); si devuelve `null`, ambos quedan `null` (le dice al frontend que debe mostrar "Abrir mesa" en vez del consumo — Tarea 10). El objeto que devuelve `obtenerReserva` a nivel de servicio conserva también `mesaId` (lo necesita `cerrarTaller`, Tarea 6) aunque el controller no lo exponga en la respuesta HTTP si el frontend no lo usa.

- [ ] **Step 3: Rutas de lectura**

```ts
talleresRouter.get("/reservas", requirePermission("talleres.reservas.ver"), asyncHandler(listarReservasController));
talleresRouter.get("/reservas/:id", requirePermission("talleres.reservas.ver"), asyncHandler(obtenerReservaController));
```

- [ ] **Step 4: Typecheck y verificación en runtime**

Run: `cd backend && npm run typecheck`
Con `curl`, verificar `GET /talleres/reservas` devuelve la reserva creada en la Tarea 3, y `GET /talleres/reservas/:id` devuelve también sus participantes y el saldo correcto (`saldoPagado` = monto del abono, `saldoPendiente = montoTotal - abono`).
Expected: ambos cuerpos correctos.

- [ ] **Step 5: Commit**

```bash
git add backend/src/modules/talleres/
git commit -m "feat(talleres): listar reservas y ver detalle con saldo pendiente"
```

---

## Task 5: Módulo Talleres — cobrar saldo final

**Files:**
- Modify: `backend/src/modules/talleres/talleres.schema.ts` (agregar `cobrarSaldoSchema`)
- Modify: `backend/src/modules/talleres/talleres.repository.ts` (agregar `actualizarEstado`)
- Modify: `backend/src/modules/talleres/talleres.service.ts` (agregar `cobrarSaldo`)
- Modify: `backend/src/modules/talleres/talleres.controller.ts`
- Modify: `backend/src/modules/talleres/talleres.routes.ts`

**Interfaces:**
- Consumes: `cajaService.registrarIngreso` (igual que Tarea 3, mismo `referenciaEntidad`/`referenciaId`); `talleres.service.ts::obtenerReserva` (Tarea 4) para calcular el saldo pendiente antes de aceptar el pago.
- Produces: `talleres.service.ts::cobrarSaldo(reservaId: string, input: CobrarSaldoInput, usuarioId: string): Promise<void>` vía `POST /talleres/reservas/:id/cobrar-saldo`.

- [ ] **Step 1: `talleres.schema.ts::cobrarSaldoSchema`**

Mismo shape que la parte `abono` de `crearReservaSchema` (unión efectivo/banco/mixto) — extraer ese fragmento a una constante compartida `pagoSchema` reutilizada en ambos esquemas.

- [ ] **Step 2: `talleres.repository.ts::actualizarEstado`**

```ts
export async function actualizarEstado(reservaId: string, estado: "reservado" | "pagado" | "cerrado", client: PoolClient): Promise<void> {
  // UPDATE talleres_reservas SET estado = $2 WHERE id = $1
}
```

- [ ] **Step 3: `talleres.service.ts::cobrarSaldo`**

```ts
export async function cobrarSaldo(reservaId: string, input: PagoInput, usuarioId: string): Promise<void> {
  const reserva = await obtenerReserva(reservaId);
  if (reserva.estado === "cerrado") throw Errors.conflict("Este taller ya está cerrado");
  const montoPago = input.metodoPago === "mixto" ? input.montoEfectivo + input.montoBanco : input.monto;
  if (montoPago > reserva.saldoPendiente + 0.01) {
    throw Errors.badRequest(`El saldo pendiente es ${reserva.saldoPendiente}, no ${montoPago}`);
  }
  return withTransaction(async (client) => {
    await cajaService.registrarIngreso(
      { moduloOrigenSlug: "anticipos_talleres", referenciaEntidad: "reserva_taller", referenciaId: reservaId, motivo: "Saldo final taller", ...input },
      usuarioId,
      client,
    );
    const quedaCompleto = montoPago >= reserva.saldoPendiente - 0.01;
    if (quedaCompleto) await repo.actualizarEstado(reservaId, "pagado", client);
  });
}
```

- [ ] **Step 4: Ruta**

```ts
talleresRouter.post("/reservas/:id/cobrar-saldo", requirePermission("talleres.reservas.cobrar_saldo"), asyncHandler(cobrarSaldoController));
```

- [ ] **Step 5: Typecheck y verificación en runtime**

Run: `cd backend && npm run typecheck`
Con `curl`: cobrar un saldo mayor al pendiente (debe fallar con el mensaje del Step 3); luego cobrar el saldo exacto (debe pasar `estado` a `'pagado'` y crear el movimiento correspondiente).
Expected: ambos casos correctos.

- [ ] **Step 6: Commit**

```bash
git add backend/src/modules/talleres/
git commit -m "feat(talleres): cobrar saldo final de la reserva"
```

---

## Task 6: Módulo Talleres — cerrar taller (liquidación)

Esta es la tarea de mayor riesgo del plan — toca turnos ya cerrados. Seguir exactamente el algoritmo descrito, sin atajos.

**Files:**
- Modify: `backend/src/modules/talleres/talleres.service.ts` (agregar `cerrarTaller`)
- Modify: `backend/src/modules/talleres/talleres.controller.ts`
- Modify: `backend/src/modules/talleres/talleres.routes.ts`
- Modify: `backend/src/modules/general/caja/caja.repository.ts` (agregar `actualizarMovimiento`, si no existe ya una función equivalente — revisar antes de crear una nueva)

**Interfaces:**
- Consumes: `migaoService.calcularTotalConsumoOrden` y `migaoService.cerrarOrdenSinCobro` (Tarea 2); `caja.repository.ts::listMovimientosPorReferencia`, `insertEdicionHistorial`, `borrarMovimientosPorReferencia` (ya existen); `caja.service.ts::recalcularCierresSiEstanCerrados` (ya existe, exportarla si no lo está ya).
- Produces: `talleres.service.ts::cerrarTaller(reservaId: string, usuarioId: string): Promise<void>` vía `POST /talleres/reservas/:id/cerrar`.

- [ ] **Step 1: `caja.repository.ts::actualizarMovimiento`** (si no existe ya algo equivalente — revisar `caja.repository.ts` primero)

```ts
export async function actualizarMovimiento(
  movimientoId: number,
  cambios: { monto?: number; moduloOrigenSlug?: string },
  client: PoolClient,
): Promise<MovimientoCaja> {
  // UPDATE movimientos_caja SET monto = COALESCE($2, monto), modulo_origen_id = ... WHERE id = $1 RETURNING *
}
```

- [ ] **Step 2: `talleres.service.ts::cerrarTaller` — validar antes de tocar nada**

```ts
export async function cerrarTaller(reservaId: string, usuarioId: string): Promise<void> {
  const reserva = await obtenerReserva(reservaId); // Tarea 4
  if (reserva.estado === "cerrado") throw Errors.conflict("Este taller ya está cerrado");
  if (reserva.estado !== "pagado") throw Errors.conflict("El saldo debe estar pagado por completo antes de cerrar");

  const orden = await migaoService.obtenerOrdenActivaDeMesa(reserva.mesaId);
  const consumo = orden ? await migaoService.calcularTotalConsumoOrden(orden.id) : 0;
  const movimientos = await cajaRepo.listMovimientosPorReferencia("reserva_taller", reservaId);
  const totalPagado = movimientos.reduce((acc, m) => acc + Number(m.monto), 0);
  // Sin tolerancia aquí (a diferencia de cobrarSaldo): estamos repartiendo
  // centavos reales entre áreas, no comparando un pago humano contra un
  // saldo — un margen de 0.01 puede perder o inventar un centavo real.
  if (consumo > totalPagado) {
    throw Errors.conflict(
      `El consumo de la mesa ($${consumo}) supera lo pagado por el taller ($${totalPagado}). Cobra la diferencia antes de cerrar.`,
    );
  }
  // ... continúa en el Step 3, dentro de la misma transacción.
}
```

- [ ] **Step 3: Algoritmo de reparto (dentro de una transacción)**

Ordenar `movimientos` por `created_at` **descendente** (el más reciente primero — el saldo final antes que el abono). Mantener `restante = consumo`. Para cada movimiento, en ese orden:

1. Si `restante <= 0`: el movimiento entero queda como estaba, solo reclasificar su `modulo_origen_id` de `anticipos_talleres` a `talleres` (ya no es anticipo, es reconocido) — `UPDATE`, sin tocar `monto`.
2. Si `restante > 0`:
   - `deducible = min(restante, movimiento.monto)`.
   - `leftoverTalleres = movimiento.monto - deducible`.
   - Si `leftoverTalleres > 0` (exacto, sin tolerancia — ver nota arriba): `actualizarMovimiento(movimiento.id, { monto: leftoverTalleres, moduloOrigenSlug: "talleres" }, client)`.
   - Si `leftoverTalleres === 0` (consumido por completo): insertar la auditoría de "anulado" (`insertEdicionHistorial`, con `datosAntes = movimiento`) **antes** de eliminarlo, luego `DELETE FROM movimientos_caja WHERE id = movimiento.id` (vía una función de repositorio existente o nueva, siguiendo exactamente el mismo orden que `anularMovimientosPorReferencia`).
   - Insertar un movimiento nuevo con `monto = deducible`, `modulo_origen_id = migao`, mismo `turno_id`, mismo `metodo_pago`, `created_at = movimiento.created_at` (preserva la fecha real), `referencia_entidad: "reserva_taller"`, `referencia_id: reservaId`, `motivo: "Consumo de mesa — taller " + reserva.responsable`.
   - Insertar la auditoría correspondiente ("editado" o "creado", según el caso) en `movimientos_caja_ediciones` para cada fila tocada.
   - `restante -= deducible`.

Acumular en un `Set<string>` cada `turno_id` tocado.

- [ ] **Step 4: Cerrar la orden, actualizar la reserva, recalcular cierres**

Dentro de la misma transacción: `migaoService.cerrarOrdenSinCobro(ordenId, usuarioId, client)`; `repo.actualizarEstado(reservaId, "cerrado", client)` + marcar `closed_at`. Después del `COMMIT` (fuera de la transacción, nunca dentro): `await cajaService.recalcularCierresSiEstanCerrados([...turnoIdsTocados])`.

- [ ] **Step 5: Ruta**

```ts
talleresRouter.post("/reservas/:id/cerrar", requirePermission("talleres.reservas.cerrar"), asyncHandler(cerrarTallerController));
```

- [ ] **Step 6: Typecheck**

Run: `cd backend && npm run typecheck`
Expected: sin errores.

- [ ] **Step 7: Verificar en runtime — caso simple (sin consumo)**

Crear una reserva de prueba, pagar el saldo completo, cerrarla sin haber abierto ninguna orden en su mesa (consumo = 0). Verificar: el/los movimiento(s) de `anticipos_talleres` quedan reclasificados a `talleres` con el mismo `monto`; no se crea ningún movimiento de `migao`; `talleres_reservas.estado = 'cerrado'`.

- [ ] **Step 8: Verificar en runtime — consumo menor al saldo final**

Repetir con una orden que consuma menos que el movimiento más reciente. Verificar: ese movimiento queda con `monto` reducido y área `talleres`; aparece un movimiento nuevo de `migao` por el consumo, con la fecha del movimiento original (no la de hoy); la suma total de movimientos de ese turno no cambió.

- [ ] **Step 9: Verificar en runtime — consumo que exige tocar el abono (dos movimientos, posiblemente dos turnos distintos, uno ya cerrado)**

Crear una reserva donde el abono se registre un día (cerrando ese turno manualmente si el flujo del proyecto lo permite) y el saldo otro día; hacer que el consumo supere el saldo final. Verificar: el movimiento del saldo queda en 0 restante y se elimina (ver su fila en `movimientos_caja_ediciones` con `accion='anulado'`); el movimiento del abono (en su propio turno, posiblemente ya cerrado) se reduce o se reparte igual que el Step 8. Importante — qué esperar de `monto_final_calculado_efectivo`/`banco` de ese turno: **deben quedar exactamente iguales a como estaban antes**, no cambiar. El reparto nunca mueve dinero fuera del turno ni cambia el total (solo reclasifica el área); si `recalcularCierreTurno` produjera un total distinto al de antes, eso sería la señal de un bug (dinero fantasma), no el resultado esperado. Lo que sí hay que confirmar es que `recalcularCierresSiEstanCerrados` realmente se ejecutó (y no falló) para ese turno si estaba cerrado, y que NO se llamó/no hizo nada si seguía abierto.

- [ ] **Step 10: Verificar en runtime — consumo mayor a todo lo pagado**

Repetir con un consumo mayor a la suma de abono + saldo. Verificar: `cerrarTaller` lanza el error del Step 2, NINGÚN movimiento se modificó (revisar que la transacción no dejó cambios parciales), la reserva sigue en `estado='pagado'`.

- [ ] **Step 11: Verificar en runtime — cierre doble**

Intentar cerrar la misma reserva del Step 7 una segunda vez. Verificar: falla con el error de "ya está cerrado" del Step 2, sin volver a tocar ningún movimiento.

- [ ] **Step 12: Verificar en runtime — remanente exactamente en cero**

Caso donde `leftoverTalleres` da exactamente 0 en un movimiento intermedio (no el último): confirmar que ese movimiento se elimina (con su auditoría) en vez de quedar con `monto=0` guardado (lo cual violaría el `CHECK` y debería fallar la escritura si el código estuviera mal).

- [ ] **Step 13: Commit**

```bash
git add backend/src/modules/talleres/ backend/src/modules/general/caja/caja.repository.ts
git commit -m "feat(talleres): liquidar el taller repartiendo el anticipo entre Talleres y Migao"
```

---

## Task 7: Frontend — cliente API y utilidad de cruces de horario

**Files:**
- Create: `frontend/src/modules/talleres/api.ts`
- Create: `frontend/src/modules/talleres/cruces.ts`

**Interfaces:**
- Produces: `talleresApi.{crearReserva, listarReservas, obtenerReserva, cobrarSaldo, cerrarTaller}` — usados por las Tareas 8-10; `hayTraslape(a: { fecha: string; horaInicio: string; horaFin: string }, b: { fecha: string; horaInicio: string; horaFin: string }): boolean` — función pura, usada por las Tareas 9 y 10.

- [ ] **Step 1: `cruces.ts::hayTraslape`**

```ts
export function hayTraslape(
  a: { fecha: string; horaInicio: string; horaFin: string },
  b: { fecha: string; horaInicio: string; horaFin: string },
): boolean {
  if (a.fecha !== b.fecha) return false;
  return a.horaInicio < b.horaFin && b.horaInicio < a.horaFin; // intervalos semiabiertos: tocar los bordes no cuenta
}
```

- [ ] **Step 2: Verificar en runtime**

Script rápido (o la consola del navegador) probando: mismo horario exacto → `true`; `14:00-16:00` vs `16:00-18:00` (bordes tocándose) → `false`; traslape parcial (`14:00-16:00` vs `15:00-17:00`) → `true`; fechas distintas → `false`.
Expected: los cuatro casos correctos.

- [ ] **Step 3: `api.ts`**

```ts
export interface ReservaTaller { id: string; fecha: string; horaInicio: string; horaFin: string; responsable: string; cantidadPersonas: number; montoTotal: number; estado: "reservado" | "pagado" | "cerrado"; }
export interface ReservaTallerDetalle extends ReservaTaller { descripcion: string | null; participantes: { id: number; nombre: string }[]; saldoPagado: number; saldoPendiente: number; ordenId: string | null; consumoActual: number | null; mesaNumero: string; mesaPiso: number; }

export const talleresApi = {
  crearReserva: (input: CrearReservaInput) => apiFetch<ReservaTaller>("/talleres/reservas", { method: "POST", body: input }),
  listarReservas: (rango?: { desde: string; hasta: string }) => { /* query string igual que otros listados del proyecto */ },
  obtenerReserva: (id: string) => apiFetch<ReservaTallerDetalle>(`/talleres/reservas/${id}`),
  cobrarSaldo: (id: string, input: PagoInput) => apiFetch<void>(`/talleres/reservas/${id}/cobrar-saldo`, { method: "POST", body: input }),
  cerrarTaller: (id: string) => apiFetch<void>(`/talleres/reservas/${id}/cerrar`, { method: "POST" }),
};
```

- [ ] **Step 4: Typecheck y commit**

Run: `cd frontend && npx tsc -b --noEmit`
Expected: sin errores.

```bash
git add frontend/src/modules/talleres/
git commit -m "feat(talleres): cliente API y detección de cruces de horario"
```

---

## Task 8: Frontend — modal de nueva reserva + botón en IngresoModal

**Files:**
- Create: `frontend/src/modules/talleres/components/NuevaReservaTallerModal.tsx`
- Modify: `frontend/src/modules/caja/components/IngresoModal.tsx:776-795` (agregar el tercer botón)

**Interfaces:**
- Consumes: `talleresApi.crearReserva`, `talleresApi.listarReservas` + `hayTraslape` (Tarea 7, para advertir cruces antes de guardar).
- Produces: `NuevaReservaTallerModal` exportado, recibe `{ onClose: () => void; onCreated: () => void }` — el tercer botón de `IngresoModal` lo monta en vez de cambiar `modoMonto`.

- [ ] **Step 1: Agregar el tercer botón en `IngresoModal.tsx`**

Junto a los dos botones existentes (línea ~776-795), agregar un tercero ("Registrar taller o experiencia") que, al hacer clic, cierra `IngresoModal` (llama su `onClose`) y abre `NuevaReservaTallerModal` (estado nuevo en el componente padre que renderiza `IngresoModal`, mismo patrón que ya use ese padre para mostrar/ocultar modales). No agregar un tercer valor a `modoMonto` ni lógica de taller dentro de `IngresoModal.tsx` — mantiene ese archivo sin crecer más.

- [ ] **Step 2: `NuevaReservaTallerModal.tsx`**

Formulario con: fecha, horaInicio, horaFin, cantidadPersonas, responsable, descripcion, lista editable de participantes (agregar/quitar nombres), montoTotal, y los campos de pago del abono (reutilizar `SelectorMetodoPago`, igual que `IngresoModal`). Antes de habilitar "Guardar", llamar `talleresApi.listarReservas({ desde: fecha, hasta: fecha })` y, si algún resultado hace `hayTraslape(...)` true con los datos del formulario, mostrar una advertencia no bloqueante (ej. "Esto se cruza con la reserva de [responsable] de [horaInicio] a [horaFin]") sin deshabilitar el botón de guardar. Al guardar, llama `talleresApi.crearReserva` y luego `onCreated()`.

- [ ] **Step 3: Typecheck**

Run: `cd frontend && npx tsc -b --noEmit`
Expected: sin errores.

- [ ] **Step 4: Verificar en el navegador**

Abrir "Registrar ingreso" en Caja, hacer clic en el tercer botón, llenar el formulario con una fecha/horario que se cruce con una reserva ya creada en pruebas anteriores, confirmar que aparece la advertencia, y guardar igual. Confirmar que la reserva se crea (`GET /talleres/reservas` la muestra).

- [ ] **Step 5: Commit**

```bash
git add frontend/src/modules/talleres/components/NuevaReservaTallerModal.tsx frontend/src/modules/caja/components/IngresoModal.tsx
git commit -m "feat(talleres): modal de nueva reserva, con aviso de cruces, desde Registrar ingreso"
```

---

## Task 9: Frontend — página de Talleres (calendario propio + tabla de saldos pendientes)

**Files:**
- Create: `frontend/src/modules/talleres/pages/TalleresPage.tsx`
- Create: `frontend/src/modules/talleres/components/CalendarioTalleres.tsx`
- Modify: `frontend/src/App.tsx` (agregar `<Route path="/talleres" element={<TalleresPage />} />` entre las líneas 64 y 65, junto a `/con-sentido/concreto`)

**Interfaces:**
- Consumes: `talleresApi.listarReservas`, `hayTraslape` (Tarea 7).
- Produces: `TalleresPage` montada en `/talleres` (la entrada del sidebar en `modules-meta.ts:56` ya existe y ya apunta ahí — no se toca ese archivo).

- [ ] **Step 1: `CalendarioTalleres.tsx`**

Vista de mes propia (sin librería nueva, consistente con que el proyecto no usa ninguna librería de fechas): una grilla de días del mes recibido por prop, cada celda muestra las reservas de ese día (hora + responsable), y si dos reservas del mismo día hacen `hayTraslape(...)` true entre sí, ambas se resaltan (ej. borde rojo) como aviso visual. Props: `{ mes: number; anio: number; reservas: ReservaTaller[]; onSeleccionar: (id: string) => void }`.

- [ ] **Step 2: `TalleresPage.tsx`**

Carga `talleresApi.listarReservas` para el mes visible, renderiza `CalendarioTalleres` y, debajo, una tabla con las reservas cuyo `estado !== 'cerrado'` (saldo pendiente de cobrar o de cerrar), ordenadas por fecha. Cada fila/celda al hacer clic navega al detalle (Tarea 10).

- [ ] **Step 3: Ruta**

Agregar la línea de `<Route>` en `App.tsx` como se indica en Files.

- [ ] **Step 4: Typecheck y verificación visual**

Run: `cd frontend && npx tsc -b --noEmit`
Abrir `/talleres` en el navegador (ya enlazado desde el sidebar) y confirmar que se ve el calendario del mes con las reservas de prueba y la tabla de pendientes.
Expected: sin errores, vista correcta.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/modules/talleres/pages/TalleresPage.tsx frontend/src/modules/talleres/components/CalendarioTalleres.tsx frontend/src/App.tsx
git commit -m "feat(talleres): página con calendario y tabla de reservas pendientes"
```

---

## Task 10: Frontend — detalle de reserva (participantes, mesa, cobrar saldo, cerrar taller)

**Files:**
- Create: `frontend/src/modules/talleres/pages/DetalleReservaPage.tsx`
- Modify: `frontend/src/App.tsx` (agregar `<Route path="/talleres/:id" element={<DetalleReservaPage />} />`, junto a la ruta de la Tarea 9)

**Interfaces:**
- Consumes: `talleresApi.{obtenerReserva, cobrarSaldo, cerrarTaller}` (Tarea 7); `migaoApi` — endpoint existente de Migao para crear una orden (el mismo que usa `MeseroPage` al abrir una mesa, revisar su nombre exacto en `frontend/src/modules/migao/api.ts`) y el endpoint existente para agregar ítems a una orden abierta (revisar su nombre exacto en `MeseroPage.tsx`/`migao/api.ts` — es el mismo que usa cualquier mesero para pedir un producto).

- [ ] **Step 1: `DetalleReservaPage.tsx` — datos, participantes y saldo**

Muestra los datos de la reserva (`talleresApi.obtenerReserva`), la lista de participantes (editable — agregar nombre nuevo llama un endpoint de participantes; si ese endpoint no se construyó en una tarea anterior, agregarlo aquí mismo en `talleres.repository.ts`/`service.ts`/`routes.ts` siguiendo el mismo patrón que `agregarParticipante` de la Tarea 3), y el saldo pendiente. Botón "Cobrar saldo" (abre un formulario de pago, llama `talleresApi.cobrarSaldo`) visible mientras `saldoPendiente > 0`.

- [ ] **Step 2: La mesa del taller — abrir y agregar consumo**

La mesa de un taller **no aparece en el plano normal de mesero** (Tarea 2, Step 8) — todo el manejo de su consumo vive aquí:
- Si `ordenId` es `null` (ninguna orden abierta todavía): mostrar un botón "Abrir mesa" que llama el endpoint existente de Migao para crear una orden, pasándole `mesaNumero: mesaNumero` y `piso: mesaPiso` (ambos ya vienen en `ReservaTallerDetalle`) y `numeroPersonas: cantidadPersonas` — exactamente el mismo endpoint que usa un mesero al abrir cualquier mesa, solo que llamado desde aquí en vez de desde el plano. Después de crear la orden, recargar `obtenerReserva` (ya debe traer `ordenId`).
- Si `ordenId` no es `null`: mostrar el consumo actual (`consumoActual`) y un formulario simple para agregar productos a esa orden, reutilizando el mismo endpoint de "agregar ítem a una orden" que ya usa Migao (buscar su catálogo de productos con el selector que ya exista en ese módulo, no construir uno nuevo).

- [ ] **Step 3: Botón "Cerrar taller"**

Llama `talleresApi.cerrarTaller`, con una confirmación explícita antes de enviar (el cierre reparte dinero histórico, no es reversible desde la UI). Visible solo cuando `estado === 'pagado'`.

- [ ] **Step 4: Ruta**

Agregar la línea de `<Route>` en `App.tsx`.

- [ ] **Step 5: Typecheck**

Run: `cd frontend && npx tsc -b --noEmit`
Expected: sin errores.

- [ ] **Step 6: Verificar en el navegador — flujo completo**

Desde cero: crear una reserva (Tarea 8), ver su detalle, cobrar el saldo, abrir la mesa desde el botón "Abrir mesa" del detalle (Step 2) y agregarle consumo desde ahí mismo (nunca desde `/mesero`, donde no aparece), cerrar el taller desde el detalle, y confirmar en Caja/Historial que el movimiento quedó repartido entre Talleres y Migao en la fecha correcta (no en la de hoy, si el pago fue otro día).
Expected: el flujo completo funciona de punta a punta sin errores.

- [ ] **Step 7: Commit**

```bash
git add frontend/src/modules/talleres/pages/DetalleReservaPage.tsx frontend/src/App.tsx
git commit -m "feat(talleres): detalle de reserva con participantes, cobro de saldo y cierre"
```
