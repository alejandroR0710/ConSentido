# Verificación de transferencias Bancolombia en Caja — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que cada ingreso por banco de Caja muestre, a los ~5–10 s, si la transferencia llegó de verdad a Bancolombia (leída del Gmail de la tienda), con alarmas y una vista de pagos sin vincular.

**Architecture:** Un Google Apps Script en la cuenta Gmail lee las alertas "recibiste un pago", verifica DKIM y las manda a una ruta del POS protegida con clave (cada minuto, y a pedido del POS mientras algo espera). El backend guarda los pagos, empareja con los cobros por banco con una función pura (monto exacto + ventana de hora) y expone estado/vincular/manual/descartar. El frontend muestra un panel flotante global y una página "Pagos sin vincular".

**Tech Stack:** Express + zod + capa `pool` MySQL (backend, CommonJS, TS strict), React + Vite (frontend), Google Apps Script (V8), `node:test` vía `tsx --test` para las pruebas nuevas (sin dependencias nuevas).

**Spec:** `docs/superpowers/specs/2026-12-28-verificacion-pagos-bancolombia-design.md`

## Global Constraints

- Costo cero: ni dependencias pagas ni servicios con tarjeta.
- Nada de procesos persistentes ni `setInterval` en el backend (NPROC del hosting); el latido de Apps Script es el reloj.
- Migración a mano: `database/mysql/migraciones/2026-12-28_verificacion_banco.sql` (idempotente, `IF NOT EXISTS`/`NOT EXISTS`), importada en phpMyAdmin ANTES del push; replicar en `database/mysql/schema.sql`. Tablas `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs`.
- Remitente aceptado: `alertasynotificaciones@ayn.notificacionesbancolombia.com`; DKIM/DMARC `pass` de `notificacionesbancolombia.com`.
- Ventanas: mostrador = pago entre 30 min antes y 10 min después del registro, vence a los 15 min; a distancia = 3 días antes y 10 min después, vence a las 2 h.
- Sin conexión = sin latido de Gmail en más de 5 min. Push de sin conexión a Root/Super Root si dura más de 15 min con turno abierto.
- Monto exacto (centavos). Automático solo si la coincidencia es única en las dos direcciones.
- Roles con permiso `general.caja.verificar_banco` y destinatarios de alarmas de `sin_pago`: `Root`, `Super Root`, `Cajero`. Avisos de verificación manual, cobro borrado y sin conexión: `Root`, `Super Root`.
- Variables de entorno nuevas: `BANCOLOMBIA_SYNC_KEY`, `BANCOLOMBIA_SCRIPT_URL`, `BANCOLOMBIA_SCRIPT_TOKEN`, `BANCOLOMBIA_VERIFICAR_DESDE` (ISO, hora Colombia). Sin `BANCOLOMBIA_SYNC_KEY` la ruta de entrada rechaza todo (fail-closed); sin `BANCOLOMBIA_VERIFICAR_DESDE` la función queda apagada (estado vacío, sin alarmas).
- No se bloquea ningún cobro: todo es informativo.
- Verificación: `cd backend && npm test && npx tsc --noEmit`; `cd frontend && ./node_modules/.bin/tsc -b`.

## Decisiones del plan (fuera del spec, para que el usuario las vea)

- **Anticipos de reservas de talleres (`anticipos_talleres`) se tratan como "a distancia"**, igual que `pedidos` y `vales`: la reserva se suele pagar desde la casa. El resto de talleres (`talleres`, cierre en el local) es mostrador.
- Cobro borrado: el vínculo usa `ON DELETE SET NULL` y guarda una copia (entidad, id, monto); el latido detecta vínculos huérfanos, avisa y los borra. Así no hay que tocar las 4 rutas de borrado de Caja.

## Review Focus

1. Dos cobros con el mismo monto en el mismo minuto (dos clientes pagan $20.000): ninguno se empareja solo; los dos quedan `ambiguo` con los dos pagos como opción. → test en Task 2.
2. Correo con plantilla distinta o monto sin decimales (`$30,200`): no se pierde, queda en no reconocidos o se lee bien. → test en Task 6.
3. Pago que llega ANTES de que el cajero registre el cobro (lo normal): el emparejamiento debe correr también al consultar estado, no solo al recibir el pago. → test en Task 2 (orden indiferente) y paso en Task 4.
4. Gmail caído o Apps Script sin cuota: nada pasa a `sin_pago` ni manda alarma; se muestra `sin_conexion`. → test en Task 2.
5. Cobro repartido por el sistema después de vinculado (`cerrarTaller`): sigue `confirmado`, sin alarma. → test en Task 2.

---

### Task 1: Migración, schema y comando de pruebas

**Files:**
- Create: `database/mysql/migraciones/2026-12-28_verificacion_banco.sql`
- Modify: `database/mysql/schema.sql` (al final de las tablas, antes de los INSERT semilla)
- Modify: `backend/package.json` (script `"test": "tsx --test \"src/**/*.test.ts\""`)
- Modify: `backend/tsconfig.json` (`"exclude": ["src/**/*.test.ts"]`)

**Interfaces:**
- Produces: tablas `pagos_bancolombia`, `pagos_bancolombia_vinculos`, `pagos_bancolombia_no_reconocidos`, `verificacion_banco_manual`, `verificacion_banco_alertas`, `verificacion_banco_estado`; permiso `general.caja.verificar_banco`.

- [ ] **Step 1: Escribir la migración** con exactamente estas tablas:
  - `pagos_bancolombia`: `id BIGINT AUTO_INCREMENT PK`, `gmail_id VARCHAR(64) NOT NULL UNIQUE`, `pagador VARCHAR(160) NOT NULL`, `monto DECIMAL(12,2) NOT NULL CHECK (monto > 0)`, `cuenta_ultimos4 CHAR(4) NOT NULL`, `fecha_pago DATETIME NOT NULL`, `recibido_en DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)`, `descartado TINYINT(1) NOT NULL DEFAULT 0`, `motivo_descarte VARCHAR(200)`, `descartado_por CHAR(36)`, `INDEX (fecha_pago)`.
  - `pagos_bancolombia_vinculos`: `id BIGINT AUTO_INCREMENT PK`, `pago_id BIGINT NOT NULL` FK → `pagos_bancolombia(id)`, `movimiento_caja_id BIGINT NULL UNIQUE` FK → `movimientos_caja(id)` **ON DELETE SET NULL**, `monto DECIMAL(12,2) NOT NULL`, `ref_entidad VARCHAR(80)`, `ref_id VARCHAR(64)`, `creado_en DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6)`, `creado_por CHAR(36) NULL`.
  - `pagos_bancolombia_no_reconocidos`: `gmail_id VARCHAR(64) PK`, `asunto VARCHAR(200)`, `extracto VARCHAR(400)`, `motivo VARCHAR(40) NOT NULL`, `recibido_en DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6)`, `revisado TINYINT(1) NOT NULL DEFAULT 0`.
  - `verificacion_banco_manual`: `movimiento_caja_id BIGINT PK` FK **ON DELETE CASCADE**, `usuario_id CHAR(36) NOT NULL`, `motivo VARCHAR(200) NOT NULL`, `creado_en DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6)`.
  - `verificacion_banco_alertas`: `clave VARCHAR(191) PK` (clave de cobro + `:sin_pago`, o `sin_conexion:<fecha-hora del corte>`), `creado_en DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6)`.
  - `verificacion_banco_estado`: `id TINYINT PK` (fila única `1`), `ultimo_latido DATETIME(6) NULL`; `INSERT IGNORE` de la fila 1.
  - Permiso `general.caja.verificar_banco` (módulo `general`, acción `verificar_banco`) con el patrón `INSERT … SELECT … WHERE NOT EXISTS` de `2026-12-03_talleres_cancelar_reserva.sql`, otorgado a los roles con `nombre IN ('Root','Super Root','Cajero')`.
- [ ] **Step 2: Copiar las mismas definiciones a `schema.sql`** (el permiso en la sección de semillas de permisos).
- [ ] **Step 3: Agregar el script `test` y el `exclude`**, crear `backend/src/smoke.test.ts` temporal con `test('ok', () => assert.ok(true))` y correr `cd backend && npm test` → `# pass 1`. Borrar el smoke test.
- [ ] **Step 4: Commit** `feat(banco): migración y comando de pruebas para verificación Bancolombia`.

---

### Task 2: Emparejamiento y estados (lógica pura)

**Files:**
- Create: `backend/src/modules/general/verificacion_banco/emparejamiento.ts`
- Test: `backend/src/modules/general/verificacion_banco/emparejamiento.test.ts`

**Interfaces:**
- Produces (todo exportado, sin acceso a BD):
  ```ts
  export type TipoCobro = "mostrador" | "distancia";
  export type EstadoCobro = "confirmado" | "verificado_manual" | "esperando" | "ambiguo" | "sin_pago" | "sin_conexion";
  export interface FilaBanco { id: number; monto: number; createdAt: Date; moduloSlug: string | null; refEntidad: string | null; refId: string | null; usuarioId: string | null; pagoId: number | null; manual: boolean; }
  export interface Cobro { clave: string; filas: FilaBanco[]; monto: number; createdAt: Date; tipo: TipoCobro; usuarioId: string | null; pagoId: number | null; manual: boolean; }
  export interface PagoLibre { id: number; saldo: number; fechaPago: Date; }
  export const REGLAS: Record<TipoCobro, { antesMin: number; despuesMin: number; venceMin: number }>; // mostrador 30/10/15, distancia 4320/10/120
  export const SIN_CONEXION_MIN = 5;
  export function tipoDeModulo(slug: string | null): TipoCobro; // 'pedidos' | 'vales' | 'anticipos_talleres' → distancia
  export function agruparCobros(filas: FilaBanco[]): Cobro[]; // misma refEntidad+refId+createdAt → un cobro; sin referencia → clave `mov:<id>`; clave = `${refEntidad}:${refId}:${createdAt.toISOString()}`
  export function candidatos(cobro: Cobro, pagos: PagoLibre[]): PagoLibre[]; // saldo === monto y fechaPago en la ventana
  export function emparejarAutomatico(cobros: Cobro[], pagos: PagoLibre[]): { cobroClave: string; pagoId: number }[]; // solo únicos en ambas direcciones
  export function estadoDe(cobro: Cobro, opciones: number, ahora: Date, ultimoLatido: Date | null): EstadoCobro;
  ```
  `pagoId` de un cobro = el de cualquiera de sus filas vinculadas (herencia en repartos). Un cobro sin pago con `opciones > 1` es `ambiguo`. Vencido sin pago: `sin_conexion` si `ultimoLatido` es null o tiene más de `SIN_CONEXION_MIN` min respecto a `ahora`; si no, `sin_pago`.

- [ ] **Step 1: Escribir las pruebas** (`node:test` + `assert/strict`), con `T = new Date('2026-12-28T11:57:00-05:00')`:
  - `tipoDeModulo`: `'pedidos'`, `'vales'`, `'anticipos_talleres'` → `distancia`; `'migao'`, `'talleres'`, `null` → `mostrador`.
  - `agruparCobros`: dos filas `con_sentido_venta:v1` con el mismo `createdAt` (20 000 y 10 200) → un cobro de 30 200; una fila con `refEntidad=null` → clave `mov:7`.
  - `emparejarAutomatico`: cobro de 30 200 registrado a las 11:58 + pago de 30 200 a las 11:57 → `[{ pagoId }]`; mismo par con el pago a las 11:20 (38 min antes, mostrador) → `[]`; con cobro de pedidos registrado 2 días después del pago → empareja.
  - **Review Focus 1:** dos cobros de 20 000 a las 11:57 y 11:58 y dos pagos de 20 000 a las 11:57 → `[]`, y `candidatos` de cada cobro tiene largo 2 → `estadoDe(...) === 'ambiguo'`.
  - **Review Focus 3:** el resultado no depende del orden de los arreglos (invertir cobros y pagos da el mismo emparejamiento).
  - `estadoDe` mostrador: sin pago a los 5 min → `esperando`; a los 16 min con latido hace 1 min → `sin_pago`; **Review Focus 4:** a los 16 min con latido hace 9 min → `sin_conexion`, y con latido `null` → `sin_conexion`; con `manual=true` → `verificado_manual`; con `pagoId` → `confirmado`.
  - `estadoDe` distancia: sin pago a los 60 min → `esperando`; a los 121 min con latido reciente → `sin_pago`.
  - **Review Focus 5:** cobro de dos filas donde solo la fila original tiene `pagoId=4` → `pagoId` del cobro es 4 y `estadoDe` es `confirmado`.
- [ ] **Step 2:** `cd backend && npm test` → FAIL (módulo no existe).
- [ ] **Step 3: Implementar** `emparejamiento.ts` con las firmas de arriba.
- [ ] **Step 4:** `npm test` → todas PASS; `npx tsc --noEmit` sin errores.
- [ ] **Step 5: Commit** `feat(banco): emparejamiento de pagos Bancolombia con cobros por banco`.

---

### Task 3: Repositorio

**Files:**
- Create: `backend/src/modules/general/verificacion_banco/verificacion_banco.repository.ts`

**Interfaces:**
- Consumes: `pool`, `PoolClient` de `shared/db/pool`; tipos de Task 2.
- Produces:
  ```ts
  guardarPagos(pagos: { gmailId: string; pagador: string; monto: number; cuenta: string; fechaPago: string }[]): Promise<number>; // INSERT IGNORE por gmail_id, devuelve insertados
  guardarNoReconocidos(items: { gmailId: string; asunto: string; extracto: string; motivo: string }[]): Promise<void>;
  registrarLatido(): Promise<void>; obtenerUltimoLatido(): Promise<Date | null>;
  listarFilasBanco(desde: Date): Promise<FilaBanco[]>; // movimientos_caja tipo='ingreso' AND metodo_pago='banco' AND created_at >= desde, con slug del módulo, pago_id del vínculo y si tiene manual; excluye los creados por insertMovimientoHistorico (usar el mismo criterio que ese insert deja: revisar la función y filtrar por él)
  listarPagosLibres(desde: Date): Promise<(PagoLibre & { pagador: string; cuenta: string })[]>; // no descartados, saldo = monto - SUM(vínculos con movimiento no null) > 0
  crearVinculos(client: PoolClient, pagoId: number, filas: { movimientoId: number; monto: number; refEntidad: string | null; refId: string | null }[], usuarioId: string | null): Promise<void>;
  borrarVinculoDeCobro(client: PoolClient, movimientoIds: number[]): Promise<void>;
  vinculosHuerfanos(): Promise<{ id: number; pagoId: number; monto: number; refEntidad: string | null; refId: string | null }[]>; borrarVinculos(ids: number[]): Promise<void>;
  marcarManual(client: PoolClient, movimientoIds: number[], usuarioId: string, motivo: string): Promise<void>;
  descartarPago(pagoId: number, usuarioId: string, motivo: string): Promise<void>;
  listarNoReconocidos(): Promise<{ gmailId: string; asunto: string; extracto: string; motivo: string; recibidoEn: Date }[]>; // revisado = 0
  marcarAlerta(clave: string): Promise<boolean>; // INSERT IGNORE, true si era nueva (avisar una sola vez)
  ```
- [ ] **Step 1: Implementar** con `pool.query` y placeholders `$n` (la capa los traduce). `fecha_pago` se guarda tal cual llega (hora Colombia); la BD está en −05:00.
- [ ] **Step 2:** `npx tsc --noEmit` sin errores.
- [ ] **Step 3: Commit** `feat(banco): repositorio de verificación Bancolombia`.

---

### Task 4: Servicio, ruta de entrada y avisos

**Files:**
- Create: `backend/src/modules/general/verificacion_banco/config.ts`, `verificacion_banco.service.ts`, `verificacion_banco.schema.ts`, `entrada.routes.ts`
- Modify: `backend/src/app.ts` (montar `app.use("/api/integraciones/bancolombia", entradaBancolombiaRouter)` junto a la de e-commerce)
- Test: `backend/src/modules/general/verificacion_banco/verificacion_banco.schema.test.ts`

**Interfaces:**
- Consumes: Task 2, Task 3, `notificaciones.service.enviarATodosDeRol(rol, payload)`.
- Produces:
  ```ts
  // config.ts
  configBancolombia(): { clave: string | null; scriptUrl: string | null; scriptToken: string | null; desde: Date | null };
  // service
  recibirDeGmail(body: EntradaGmail): Promise<{ guardados: number }>; // guarda, latido, emparejarYAvisar()
  emparejarYAvisar(): Promise<void>; // huérfanos → push + borrar; emparejamiento automático; vencidos → push una vez
  calcularEstado(): Promise<EstadoVerificacion>;
  export interface CobroVista { clave: string; movimientoIds: number[]; monto: number; createdAt: string; tipo: TipoCobro; estado: EstadoCobro; usuarioId: string | null; pago: { id: number; pagador: string; fechaPago: string } | null; opciones: { id: number; pagador: string; fechaPago: string }[]; }
  export interface EstadoVerificacion { activa: boolean; conexion: { ultimoLatido: string | null; ok: boolean }; cobros: CobroVista[]; pagosSinVincular: { id: number; pagador: string; monto: number; saldo: number; cuenta: string; fechaPago: string }[]; noReconocidos: { gmailId: string; asunto: string; extracto: string; motivo: string; recibidoEn: string }[]; }
  ```
  `cobros` incluye los del turno abierto y los de las últimas 24 h no confirmados. `EntradaGmail` (zod): `{ pagos: { gmailId, pagador, monto: number>0, cuenta: /^\d{4}$/, fechaPago: 'YYYY-MM-DD HH:mm' }[] (max 200), noReconocidos: { gmailId, asunto, extracto (max 400), motivo }[] (max 200) }`.

- [ ] **Step 1: Pruebas del schema** (`node:test`): acepta el ejemplo real (`pagador 'ZULMA CYBEL SABOGAL BARRERO'`, `monto 30200`, `cuenta '2082'`, `fechaPago '2026-12-28 11:57'`) y `{pagos:[],noReconocidos:[]}` (latido vacío); rechaza `monto 0`, `cuenta '*2082'` y `fechaPago '28/12/2026 11:57'`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3: Implementar** schema, config, servicio y `entrada.routes.ts` (`POST /pagos`, encabezado `x-bancolombia-key`, comparación con `timingSafeEqual` como `integracion_ecommerce.routes.ts`, fail-closed). `emparejarYAvisar` corre también dentro de `calcularEstado` (Review Focus 3). Textos de push:
  - sin_pago → Root, Super Root, Cajero: título `⚠️ Transferencia sin confirmar`, cuerpo `$30.200 registrado a las 11:58 no ha llegado a Bancolombia.`
  - cobro borrado → Root, Super Root: `🗑️ Se borró un cobro con pago confirmado`, `Pago de ZULMA SABOGAL por $30.200 quedó sin vincular.`
  - sin conexión (>15 min, turno abierto) → Root, Super Root: `📡 Sin conexión con Gmail`, `La verificación de transferencias no recibe datos desde las 14:05.`
  - manual (lo usa Task 5) → Root, Super Root: `✋ Cobro verificado a mano`, `<usuario> verificó $30.200: <motivo>`.
  Cada aviso pasa por `marcarAlerta(clave)` y solo se envía si devuelve `true`.
- [ ] **Step 4:** `npm test` PASS; `npx tsc --noEmit` sin errores.
- [ ] **Step 5: Commit** `feat(banco): entrada desde Gmail, emparejamiento y avisos`.

---

### Task 5: Rutas de Caja (revisar, estado, vincular, manual, descartar)

**Files:**
- Create: `backend/src/modules/general/verificacion_banco/verificacion_banco.routes.ts`, `script_gmail.ts`
- Modify: `backend/src/app.ts` (`app.use("/api/v1/caja/verificacion-banco", verificacionBancoRouter)` ANTES de `/api/v1/caja`)
- Test: `backend/src/modules/general/verificacion_banco/script_gmail.test.ts`

**Interfaces:**
- Consumes: Task 4.
- Produces:
  ```ts
  // script_gmail.ts
  crearLlamador(llamar: () => Promise<void>, ahora?: () => number): () => Promise<void>; // una sola llamada en vuelo; no más de una cada 4000 ms (dentro de ese lapso devuelve la promesa anterior)
  revisarGmailAhora(): Promise<void>; // = crearLlamador(fetch POST a BANCOLOMBIA_SCRIPT_URL con { token }, redirect 'follow', timeout 20 s); si falla, no lanza (el estado mostrará sin_conexion)
  // rutas (authMiddleware + requirePermission)
  GET  /estado      → EstadoVerificacion           (general.caja.ver)
  POST /revisar     → revisarGmailAhora() y luego EstadoVerificacion (general.caja.ver)
  POST /vincular    { pagoId, movimientoIds[] }      (general.caja.verificar_banco)
  POST /desvincular { movimientoId }                 (general.caja.verificar_banco)
  POST /manual      { movimientoId, motivo(3..200) } (general.caja.verificar_banco) → marca todas las filas del cobro + aviso
  POST /descartar   { pagoId, motivo(3..200) }       (general.caja.verificar_banco)
  ```
  `vincular` usa transacción, toma todas las filas de los cobros elegidos, y rechaza con 400 si la suma > saldo del pago (`"El monto supera lo que queda libre de este pago"`) o si alguna fila ya tiene pago (`"Ese cobro ya tiene un pago vinculado"`).
- [ ] **Step 1: Pruebas de `crearLlamador`** con un reloj falso: dos llamadas simultáneas ejecutan `llamar` una vez; otra a los 1000 ms reutiliza; a los 4001 ms ejecuta de nuevo; si `llamar` rechaza, la siguiente llamada (pasados 4000 ms) vuelve a intentar.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3: Implementar** `script_gmail.ts` y las rutas.
- [ ] **Step 4:** `npm test` PASS; `npx tsc --noEmit` sin errores.
- [ ] **Step 5: Commit** `feat(banco): rutas de verificación de banco en Caja`.

---

### Task 6: Programa de Gmail (Apps Script) y guía

**Files:**
- Create: `integraciones/gmail-bancolombia/Code.gs`, `integraciones/gmail-bancolombia/README.md`
- Test: `backend/src/modules/general/verificacion_banco/gmail_script.test.ts` (carga `Code.gs` con `vm` y prueba sus funciones puras)

**Interfaces:**
- Consumes: ruta `POST /api/integraciones/bancolombia/pagos` (Task 4), formato `EntradaGmail`.
- Produces (en `Code.gs`):
  ```js
  function leerAlerta(texto) // → { pagador, monto, cuenta, fechaPago: 'YYYY-MM-DD HH:mm' } | null
  function autenticidadOk(crudo) // → boolean: Authentication-Results de mx.google.com con dkim=pass o dmarc=pass para notificacionesbancolombia.com
  function revisar()         // LockService; busca, verifica, lee, POST con encabezado x-bancolombia-key (siempre, latido); los que no pasan autenticidadOk van en noReconocidos con motivo 'autenticacion' y etiqueta pos-sospechoso; los que leerAlerta no entiende, motivo 'formato' y etiqueta pos-no-reconocido; los demás pos-enviado
  function doPost(e)         // exige e.postData JSON { token } === TOKEN_WEBAPP; corre revisar(); responde JSON { ok, enviados }
  function instalar()        // crea el activador de revisar() cada 1 minuto (borra los anteriores) y las etiquetas
  ```
  Búsqueda: `from:alertasynotificaciones@ayn.notificacionesbancolombia.com newer_than:3d -label:pos-enviado -label:pos-no-reconocido -label:pos-sospechoso`. Propiedades: `POS_URL`, `POS_CLAVE`, `TOKEN_WEBAPP`. Zona horaria del proyecto `America/Bogota`.
- [ ] **Step 1: Pruebas** con el texto real del ejemplo del spec: `leerAlerta` → `{ pagador: 'ZULMA CYBEL SABOGAL BARRERO', monto: 30200, cuenta: '2082', fechaPago: '2026-12-28 11:57' }`. **Review Focus 2:** `por $30,200 en tu cuenta` (sin decimales) → `monto 30200`; `$1,250,000.50` → `1250000.5`; texto con saltos de línea y espacios dobles entre palabras → se lee igual; un correo de compra ("Compraste …") → `null`. `autenticidadOk`: encabezado con `dkim=pass header.i=@ayn.notificacionesbancolombia.com` → `true`; con `dkim=fail` → `false`; con `dkim=pass header.i=@otrodominio.com` → `false`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3: Implementar `Code.gs`** y el `README.md` paso a paso en español para el usuario (crear proyecto en script.google.com con la cuenta que recibe las alertas, pegar el código, zona horaria, propiedades, ejecutar `instalar()` y aceptar permisos, Implementar → Aplicación web "Ejecutar como: yo · Acceso: cualquiera", copiar la URL a `BANCOLOMBIA_SCRIPT_URL`, y cómo comprobar que funciona).
- [ ] **Step 4:** `npm test` PASS.
- [ ] **Step 5: Commit** `feat(banco): programa de Gmail para alertas de Bancolombia`.

---

### Task 7: Panel flotante de verificación (frontend)

**Files:**
- Create: `frontend/src/modules/caja/verificacionBanco/api.ts`, `frontend/src/modules/caja/verificacionBanco/PanelVerificacionBanco.tsx`, `frontend/src/modules/caja/verificacionBanco/tipos.ts`
- Modify: `frontend/src/shared/layout/AppShell.tsx` (montar el panel dentro del layout autenticado)

**Interfaces:**
- Consumes: rutas de Task 5 vía `apiFetch`; tipos `EstadoVerificacion`/`CobroVista` copiados en `tipos.ts` (mismos nombres y campos que Task 4).
- Produces: `obtenerEstado()`, `revisarAhora()`, `vincular(pagoId, movimientoIds)`, `desvincular(movimientoId)`, `verificarManual(movimientoId, motivo)`, `descartarPago(pagoId, motivo)` en `api.ts`; evento de ventana `"verificacion-banco:revisar"` que cualquier pantalla puede disparar para forzar una consulta inmediata.
- [ ] **Step 1: Implementar el panel**: consulta `estado` cada 30 s (y al recibir el evento); muestra los cobros de `tipo === 'mostrador'` del usuario actual con menos de 15 min o en `sin_pago`/`sin_conexion` sin cerrar. Mientras alguno esté `esperando`, llama `revisar` cada 4 s, máximo 3 min por cobro. Textos exactos: `⏳ Verificando transferencia de $30.200…`, `✅ Llegó · ZULMA SABOGAL · 11:57` (se oculta a los 8 s), `⚠️ No ha llegado el pago de Bancolombia. No entregues hasta confirmarlo.`, `🔀 Hay varios pagos posibles: elige en Caja`, `📡 Sin conexión con Gmail: verifica en la app del banco`. Cerrar un aviso solo lo oculta en este navegador. Si `activa === false`, no muestra nada.
- [ ] **Step 2:** disparar `window.dispatchEvent(new Event("verificacion-banco:revisar"))` después de guardar un ingreso con parte por banco en `IngresoModal` (y en los cobros de Migao/Con Sentido si el implementador encuentra un punto común; si no, el sondeo de 30 s los detecta).
- [ ] **Step 3:** `cd frontend && ./node_modules/.bin/tsc -b` sin errores.
- [ ] **Step 4: Commit** `feat(banco): panel flotante de verificación de transferencias`.

---

### Task 8: Íconos en Caja, página "Pagos sin vincular" y cierre de turno

**Files:**
- Create: `frontend/src/modules/caja/pages/PagosSinVincularPage.tsx`, `frontend/src/modules/caja/verificacionBanco/EstadoBancoIcono.tsx`, `frontend/src/modules/caja/verificacionBanco/VincularPagoModal.tsx`
- Modify: `frontend/src/App.tsx` (ruta `/caja/pagos-banco`), `frontend/src/modules/caja/pages/CajaPage.tsx` (ícono por ingreso por banco + enlace a la página con contador), `backend/src/modules/general/caja/caja.service.ts` (`obtenerResumenTurno`: agregar `verificacionBanco: { sinPago: number; sinVerificar: number }`), `frontend/src/modules/caja/components/CerrarTurnoModal.tsx` (mostrarlo)

**Interfaces:**
- Consumes: `api.ts` de Task 7; `calcularEstado` de Task 4 (para el resumen del turno).
- [ ] **Step 1: Ícono** (`EstadoBancoIcono`, recibe `estado`): ✅ confirmado, ✋ verificado a mano, ⏳ esperando, 🔀 ambiguo, ⚠️ sin pago, 📡 sin conexión; con `title` descriptivo. Al tocarlo, si el usuario tiene rol Root, Super Root o Cajero: opciones Vincular pago / Desvincular / Verificar a mano (pide motivo).
- [ ] **Step 2: Página "Pagos sin vincular"**: tabla de `pagosSinVincular` (pagador, monto, saldo libre, cuenta, fecha); "Vincular" abre `VincularPagoModal` con casillas de los cobros por banco sin pago de las últimas 24 h (los de los últimos 30 min arriba) y la suma elegida vs. el saldo; "Descartar" pide motivo. Debajo: cobros `ambiguo` (con sus opciones), cobros `sin_pago`, y correos no reconocidos.
- [ ] **Step 3: Resumen de cierre** con los dos contadores.
- [ ] **Step 4:** `cd backend && npx tsc --noEmit` y `cd frontend && ./node_modules/.bin/tsc -b` sin errores.
- [ ] **Step 5: Commit** `feat(banco): estado en Caja, pagos sin vincular y resumen de cierre`.

---

### Task 9: Puesta en marcha (con el usuario)

No es código: lista para hacer con el usuario y verificar en producción.

- [ ] Importar `2026-12-28_verificacion_banco.sql` en phpMyAdmin (BD del POS) y comprobar las 6 tablas y el permiso en los 3 roles.
- [ ] Variables en el panel de Node.js de SistemaPOS: `BANCOLOMBIA_SYNC_KEY` (32+ caracteres aleatorios), `BANCOLOMBIA_SCRIPT_TOKEN` (otro), `BANCOLOMBIA_VERIFICAR_DESDE` (hora de la puesta en marcha). Push a `main`; confirmar el reinicio real del backend (ver gotcha `lsnode` en la memoria de SistemaPOS) con `curl -X POST …/api/integraciones/bancolombia/pagos` sin clave → 401.
- [ ] Guiar al usuario por el `README.md` de Task 6; poner la URL en `BANCOLOMBIA_SCRIPT_URL` y reiniciar.
- [ ] Prueba real: una transferencia pequeña al QR de la tienda + registrar el ingreso en Caja → el panel pasa de ⏳ a ✅ en ≤ 15 s; el latido aparece en `estado`.
