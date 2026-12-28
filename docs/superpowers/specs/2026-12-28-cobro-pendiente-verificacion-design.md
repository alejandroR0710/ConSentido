# Cobro pendiente de verificación (verificar la transferencia ANTES de registrar)

Fecha: 2026-12-28 · Aprobado en conversación con el dueño (enfoque A).
Construye sobre: `2026-12-28-verificacion-pagos-bancolombia-design.md` (ya en producción).

## Intención

Hoy la verificación de Bancolombia mira el pago **después** de registrar la venta. El dueño quiere que la cajera
**no registre** un cobro por banco hasta que el correo de Bancolombia confirme que el dinero llegó, sin frenar la
caja: el cobro queda "pendiente de verificación", la cajera sigue atendiendo, y el cobro **se registra solo** cuando
llega el pago. Los últimos 4 dígitos de la transferencia ya no se piden: el correo del banco es la prueba.

## Metas

1. En los cobros de mostrador, un botón **"Listo para verificación"** en lugar de registrar de una vez cuando el
   pago lleva parte por banco.
2. El cobro pendiente se guarda **en el servidor** (sobrevive a cerrar el navegador; lo ven todas las cajeras).
3. Cuando llega un pago de Bancolombia que coincide (monto exacto de la parte por banco, ventana de mostrador),
   el **servidor registra el cobro** con los datos guardados, a nombre de la cajera que lo dejó listo, y lo amarra
   a ese pago (vínculo confirmado).
4. Si el pago no llega: la cajera lo **cancela**, o Root / Super Root / Cajero lo **aprueban a mano** con motivo
   (se registra y queda "verificado a mano", con el aviso a Root/Super Root que ya existe).
5. Se quita el campo de los **4 dígitos** en todas las pantallas (deja de pedirse y de validarse).

## No metas

- La factura/recibo **no** se imprime en el momento del registro automático; se imprime después desde el historial
  de movimientos del turno (ya existe).
- Pedidos (abonos), vales y reservas de taller (cobros a distancia) **siguen como hoy**: se registran y se verifican
  después. Solo pierden el campo de 4 dígitos.
- No se cambian los totales de caja, el cierre de turno ni el stock: un pendiente **no es** un movimiento de caja.
- Los cobros viejos conservan su `referencia_banco`; no se borra la columna.

## Anti-metas (sería un fracaso aunque "funcione")

- Que un pago de Bancolombia se use para dos cobros pendientes distintos.
- Que un pendiente se registre dos veces (doble venta / doble stock).
- Que la caja quede frenada si Gmail se cae (siempre existe cancelar o aprobar a mano).
- Que se pierda lo que la cajera llenó.

## Enfoques considerados

- **A. Pendiente en el servidor (elegido).** Se guarda el formulario completo en una tabla; el servidor ejecuta el
  mismo servicio de registro cuando llega el pago. Robusto y compartido; más trabajo, y el registro diferido puede
  fallar si algo cambió (stock, mesa) → queda en "revisar".
- B. Pendiente en el navegador (como la barra de minimizados). Rápido de hacer, pero si el navegador se cierra
  nadie registra y otras cajeras no lo ven. Descartado.
- C. Registrar ya con estado "pendiente de pago". Obliga a tocar totales, cierre, reportes y stock. Descartado.

## Alcance de pantallas

| Pantalla | Acción hoy | Con este cambio |
|---|---|---|
| Caja → Registrar ingreso (incluye "cobrar también la mesa", `pagarAhora`) | `registrarIngreso` | "Listo para verificación" si lleva banco |
| Migao → cobro de cuenta (cerrar orden, pagar ítems sueltos, abono de una parte de la cuenta dividida) | `cerrarOrden` / `pagarItems` / `registrarAbono` | "Listo para verificación" si lleva banco |
| Con Sentido → Nueva venta | `registrarVentaService` | "Listo para verificación" si lleva banco |
| Pedidos / vales / talleres | sin cambio de flujo | solo se quita el campo de 4 dígitos |

Pago **solo en efectivo**: se registra de una vez, como hoy. Pago **mixto**: el monto que se espera en el correo es
la parte por banco; todo el cobro (efectivo + banco) se registra junto cuando llega.

## Cómo funciona

### Estados de un cobro pendiente

`esperando` → (`registrado` | `revisar` | `cancelado`)

- `esperando`: guardado, sin pago todavía. Se muestra ⏳ con el monto por banco y el tiempo que lleva.
- `registrado`: llegó el pago (o se aprobó a mano) y el servicio de registro corrió bien. Guarda el/los id de
  movimiento resultantes y el pago vinculado (o el motivo de aprobación manual).
- `revisar`: llegó el pago pero el registro falló (p. ej. stock, la mesa ya se cerró, turno cerrado). El pago
  queda **apartado** para ese pendiente; se muestra el error y las opciones: reintentar, editar y reintentar
  (abre el formulario con los datos guardados), o cancelar (libera el pago a "Pagos sin vincular").
- `cancelado`: lo canceló alguien (queda quién y cuándo). No registra nada.

### Emparejamiento

- Candidatos: pagos libres (sin vínculo, no descartados, no apartados por otro pendiente) con **monto exacto**
  (centavos) igual a la parte por banco, con fecha de pago entre **30 min antes** y **10 min después** del momento
  en que se dejó listo (misma ventana de mostrador que ya existe).
- Automático solo si la coincidencia es **única en las dos direcciones** (un pago ↔ un pendiente), igual que hoy.
  Si hay varios pagos posibles o varios pendientes del mismo monto, el pendiente muestra 🔀 y la cajera elige el
  pago en la pantalla (lista de opciones con pagador y hora).
- Corre en el mismo punto que hoy (al recibir de Gmail y en cada consulta de estado), con la misma garantía de
  una sola corrida a la vez. El apartado del pago y el paso a `registrado` son atómicos (transacción con
  `FOR UPDATE` sobre el pendiente y el pago) para que nunca haya doble registro.
- "Revisar al instante": al dejar listo un pendiente se dispara la misma consulta inmediata a Gmail que ya existe.

### Registro diferido

- El servidor llama al **mismo servicio** que habría llamado el botón normal, con el cuerpo guardado y el usuario
  que lo dejó listo (y sus roles, para Migao). No se duplica lógica de negocio.
- Después de registrar, crea el vínculo pago ↔ movimiento(s) por banco resultantes (confirmado), de modo que la
  verificación existente lo vea como `confirmado` y no dispare alarmas.
- Turno: se registra en el turno abierto en el momento del registro. Si no hay turno abierto → `revisar`.
- Auditoría: el registro diferido queda en auditoría como hecho por la cajera original, con nota "registro
  automático al confirmar transferencia".

### Mientras está pendiente

- **Migao:** la mesa sigue abierta y se ve en la lista con un distintivo ⏳ "esperando transferencia". No se puede
  dejar otro pendiente sobre la misma orden/parte mientras haya uno `esperando` (el servidor lo rechaza).
  **Decidido por el dueño:** la orden queda **bloqueada** mientras tenga un pendiente `esperando`/`registrando`:
  el servidor rechaza agregar, quitar o cancelar ítems y cambiar la división (mensaje: "Esta cuenta está esperando
  una transferencia; cancela el pendiente para modificarla"). Para cambiar algo se cancela el pendiente, se edita y
  se vuelve a dejar listo con el nuevo total.
- **Caja / Con Sentido:** no hay entidad abierta; el pendiente es solo el formulario guardado.
- **Dónde se ven:** en la barra de abajo (junto a los minimizados), un chip por pendiente del usuario: ⏳ esperando,
  🔀 elegir pago, ⚠️ revisar, ✅ registrado (este último se ve unos segundos y desaparece). Además, una lista
  "Cobros pendientes de verificación" en la página Pagos sin vincular, con todos los pendientes de todas las
  cajeras, para Root / Super Root / Cajero.
- **Acciones sobre un pendiente** (`esperando`, 🔀 o `revisar`): elegir pago (si hay opciones), aprobar a mano con
  motivo (Root / Super Root / Cajero), cancelar (la cajera que lo creó, o Root / Super Root / Cajero).
- **Alarma:** si un pendiente lleva más de **15 min** en `esperando`, se avisa por push a Root / Super Root / Cajero
  una vez ("Cobro por banco de $X esperando transferencia hace 15 min"). No se cancela solo.

### Quitar los 4 dígitos

- Frontend: se quita el campo y su validación de `SelectorMetodoPago` (lo usan todas las pantallas).
- Backend: `referenciaBanco` pasa a opcional y deja de exigirse (`exigirReferenciaBanco` ya no rechaza). Se sigue
  guardando si llega (compatibilidad), pero el frontend ya no la manda.

## Datos

Tabla nueva `cobros_pendientes_banco` (InnoDB, utf8mb4_0900_as_cs), migración a mano en phpMyAdmin antes del push:

- `id`, `tipo` (`caja_ingreso` | `migao_cerrar` | `migao_items` | `migao_abono` | `con_sentido_venta`),
  `referencia_id` (orden/parte de Migao cuando aplica), `payload` (JSON con el cuerpo exacto del registro),
  `monto_banco` (DECIMAL), `usuario_id`, `creado_en`, `estado`, `pago_id` (NULL; único entre pendientes
  activos/registrados), `error` (texto, para `revisar`), `movimiento_ids` (JSON, al registrar),
  `resuelto_por`, `resuelto_en`, `motivo` (aprobación manual o cancelación).
- Un pago apartado por un pendiente no aparece como libre en "Pagos sin vincular" ni como candidato de la
  verificación posterior.

## Restricciones

- Costo cero; sin procesos persistentes ni `setInterval` en el backend (el latido de Apps Script es el reloj).
- Migración idempotente, replicada en `database/mysql/schema.sql`.
- Sin Docker ni servidores locales: chequeos estáticos (`tsc`) y pruebas unitarias rápidas de funciones puras.
- Nunca dos registros por un pendiente; nunca un pago para dos cobros.

## Decidido por el dueño

- Enfoque A (servidor). Alcance: Caja, Migao, Con Sentido; pedidos/vales/talleres sin cambio de flujo.
- Se registra solo al llegar el pago; la factura se imprime después desde el historial.
- Si no llega: cancelar, o aprobar a mano (Root / Super Root / Cajero, con motivo).
- Se quitan los 4 dígitos.
- Migao: la cuenta queda bloqueada mientras espera la transferencia.

## Decisiones del implementador (propuestas, el dueño puede corregir)

- Alarma de pendiente a los 15 min, una sola vez, sin auto-cancelar.
- Una orden/parte de Migao no admite dos pendientes `esperando` a la vez.
- Registro diferido en el turno abierto al momento de registrar; sin turno → `revisar`.

## Aclaraciones tras la revisión de constructor (decisiones del implementador)

- **Stock:** no se reserva. El stock del POS ya admite quedar negativo con observación, así que el registro diferido
  rara vez falla por stock; si falla por cualquier causa, pasa a `revisar`.
- **Un solo tipo de banco:** el POS solo tiene `efectivo` / `banco` / `mixto`; toda la parte `banco` es a la cuenta
  Bancolombia (misma suposición que la verificación ya en producción). `monto_banco` = parte por banco del cobro
  (en mixto, `montoBanco`; en banco puro, el total a pagar).
- **Atomicidad y doble registro:** el emparejamiento "reclama" el pendiente en una transacción (`FOR UPDATE`):
  `esperando` → `registrando` con `pago_id` apartado; luego llama al servicio de registro; luego marca
  `registrado` con `movimiento_ids` (o `revisar` con el error y el pago sigue apartado). Un pendiente que quede en
  `registrando` (caída a mitad) se muestra como ⚠️ revisar con el texto "verificar en el historial si se registró"
  y nunca se reintenta solo. Así es imposible el doble registro automático.
- **Elección manual (🔀):** se elige entre los candidatos de la ventana; además se puede ver "otros pagos del mismo
  monto (últimas 24 h)" para el caso de reloj desfasado.
- **Turno:** el turno abierto en ese momento (el POS trabaja con un turno abierto a la vez). Si la cajera original
  ya no está activa, se registra igual a su nombre.
- **Doble clic:** el cliente manda una clave de idempotencia (uuid) al crear el pendiente; el servidor ignora
  duplicados.
- **pagarAhora (ingreso + mesa):** hoy ese botón vincula la mesa y luego hace un abono de Migao sobre la parte; el
  pendiente es de tipo `migao_abono` sobre esa parte (la vinculación ocurre antes, igual que hoy).
- **Registrado no se revierte** desde el pendiente: se usan los flujos normales de anular.
- **Refresco:** el frontend consulta cada 30 s y al instante tras cada acción (mismo evento que el panel actual).
  Los pendientes `registrado`/`cancelado` de más de 30 días se pueden ignorar en las vistas; no se borran.

## Lo que queda al constructor

- Cómo envolver cada servicio de registro para llamarlo desde el emparejamiento (firma, roles de Migao).
- Forma exacta de los chips en la barra y de la lista en Pagos sin vincular, siguiendo los estilos existentes.
- Cómo encaja el pendiente en el flujo de `pagarAhora` (ingreso + mesa juntos) de IngresoModal.
