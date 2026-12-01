# Reservas de Talleres y Experiencias — Diseño

## Intención y por qué

Hoy "Talleres" no existe como módulo operativo: es solo una etiqueta de área
usada dentro de Caja y un tab de analíticas de solo lectura
(`TalleresAnalyticsSection.tsx`), sin reservas, sin catálogo, sin calendario.
El negocio quiere poder cobrar anticipos por talleres/experiencias futuras,
que ese dinero se cuente correctamente en el cuadre de caja del día en que
realmente entra (no el día del evento), vincular automáticamente una mesa de
Migao al taller para que el consumo del día del evento se descuente del
precio del taller en vez de cobrarse aparte, y ver todas las reservas en un
calendario interno para no cruzar fechas/horarios.

Esto se construye sobre una base de Caja/Migao ya existente y madura — el
diseño reutiliza mecanismos que el código ya tiene (ver "Restricciones"
abajo) en lugar de inventar nuevos.

## Alcance

### Metas

1. Una tercera opción en "Registrar ingreso" (junto a "Monto único" y
   "Agregar productos"): **"Registrar taller o experiencia"**, que crea una
   reserva y registra el dinero como **anticipo de talleres** (no como venta
   de Talleres ya reconocida).
2. Un módulo de Talleres (reutilizando la entrada de navegación `/talleres`
   que ya existe en el sidebar pero hoy no tiene ruta) con:
   - Un **calendario** que muestre todas las reservas por fecha/horario, para
     detectar cruces.
   - Una **tabla/lista** de reservas con saldo pendiente de cobro.
   - Un formulario de reserva que capture: fecha, horario (inicio y fin),
     cantidad de personas, responsable, descripción/notas, participantes
     (nombres) y el monto total del taller.
3. Una **mesa de taller** creada junto con la reserva, en una sección
   separada de las mesas normales de Migao (no aparece en el plano de piso
   normal), inactiva hasta el día de la reserva. A partir de ese día funciona
   como cualquier mesa de Migao: se le pueden abrir cuentas/órdenes y
   agregar consumo.
4. Una acción **"Cerrar taller"** que:
   - Toma el consumo total de la mesa.
   - Lo descuenta del monto total del taller.
   - Lo que queda se atribuye a Talleres; el consumo se atribuye a Migao.
   - Esa repartición se aplica editando el/los movimiento(s) de caja que ya
     registraron el abono/pago final, en su turno y fecha **originales**
     (nunca crea un movimiento con fecha de hoy si el pago fue otro día), y
     recalcula el cierre de ese turno si ya estaba cerrado.
5. Advertencia de cruce en el calendario: cualquier traslape de horario entre
   dos reservas se señala como advertencia (no bloqueante) al guardar.

### No-metas (fuera de alcance esta iteración)

- Catálogo de tipos de taller con precio/duración fija — todo se escribe a
  mano cada vez.
- Más de dos pagos por reserva (abono inicial + saldo final únicamente) — no
  se reutiliza el motor de abonos múltiples que ya existe en Migao
  (`iniciarCobro`/`registrarAbono`).
- Flujo de cancelación/reembolso de anticipos — si una reserva nunca se
  realiza, qué pasa con ese dinero queda para una iteración futura.
- Responsable ligado a una cuenta de usuario o verificación de su
  disponibilidad — es un campo de texto libre.
- Validar "cantidad de personas" contra la lista real de participantes — es
  un estimado de planeación, no una regla dura.

### Anti-metas (qué haría esto un fracaso aunque "funcione")

- Que el cuadre de un turno histórico quede descuadrado o inconsistente
  después de cerrar un taller — la plata física contada ese día no puede
  cambiar, solo su repartición por área.
- Que se duplique dinero "fantasma": la suma de los movimientos de un turno
  nunca debe aumentar por culpa de esta función — solo redistribuirse.
- Que el calendario deje pasar un cruce obvio sin que nadie lo note (la
  advertencia debe ser visible antes de guardar, no solo después).
- Que cerrar un taller con saldo pendiente sin pagar termine registrando
  dinero que nunca entró.

## Restricciones (confirmadas revisando el código actual)

- Backend en MySQL (`mysql2`), con SQL escrito en sintaxis estilo Postgres
  que se traduce en tiempo de ejecución
  (`backend/src/shared/db/pool.ts::traducir()`).
- `movimientos_caja` pertenece a un `turno_id`; los turnos se cierran
  (`estado = 'cerrado'`) diariamente. **Ya existe precedente para tocar un
  turno cerrado**: `caja.service.ts::agregarMovimientoHistorico` (inserta un
  movimiento en un turno ya cerrado) y
  `recalcularCierreTurno`/`recalcularCierresSiEstanCerrados` (recalculan los
  totales del cierre después de un cambio histórico), con auditoría vía
  `insertEdicionHistorial`. La liquidación de "Cerrar taller" debe reutilizar
  este mismo patrón, no inventar uno nuevo.
- `movimientos_caja` ya tiene columnas genéricas `referencia_entidad` /
  `referencia_id` para vincular un movimiento a una entidad externa (ya se
  usan para otros flujos, p. ej. Migao). El movimiento del abono/saldo de una
  reserva puede usar estas mismas columnas (`referencia_entidad =
  'reserva_taller'`) para que "Cerrar taller" sepa exactamente qué
  movimiento(s) editar — no se necesita una columna nueva para esto.
- El área/módulo (`moduloOrigenSlug` a nivel de ítem: `insumos | talleres |
  con_sentido`; a nivel de `movimientos_caja.modulo_origen_id`: esos tres más
  `migao | pedidos | general | vales`) necesita un valor nuevo para la bolsa
  de "anticipo de talleres", de forma que ese dinero cuente para el cuadre de
  caja pero NO se sume como venta reconocida de Talleres hasta que el taller
  cierre. 🔹 El mecanismo exacto (un nuevo `modulos`/área, o una bandera
  sobre el movimiento existente) queda a criterio del implementador.
- Las mesas de Migao (`mesas`) ya tienen una bandera `administrativa` que
  restringe quién puede abrir órdenes en una mesa — es el precedente más
  cercano a "una mesa especial". El esquema también tiene un estado
  `reservada` sin usar hoy. 🔹 El mecanismo exacto para que la mesa del
  taller quede excluida del plano/flujo normal de meseros hasta su fecha
  (columna nueva, estado `reservada`, tabla aparte, etc.) queda a criterio
  del implementador — pero debe integrarse con el mecanismo YA existente de
  `ordenes`/`orden_items`/`pagos` para registrar consumo; no reinventar la
  toma de pedidos.
- **Ojo con un atajo tentador pero incorrecto**: Migao ya tiene un camino de
  cierre "sin que entre a Caja" (`metodoPago: "administrativo"` en
  `cerrarOrden`/`cerrarCobroAdministrativo`, `migao.service.ts`), pero está
  restringido a Root/Super Root (`migao.ordenes.pago_administrativo`) porque
  es una condonación/ajuste administrativo. El cierre de la mesa de un
  taller NO es eso — es trabajo rutinario de cualquier cajero, y el dinero
  ya está cubierto por el anticipo, no se está condonando nada. **No
  reutilizar ese camino tal cual**: construir un cierre de orden propio para
  mesas de taller, bajo los permisos nuevos `talleres.*`, que tampoco
  dispare `cajaService.registrarIngreso` (no debe entrar dinero nuevo a
  Caja), pero sin la restricción de rol.
- No existe ninguna librería de calendario/agenda en el frontend hoy
  (revisado `frontend/package.json`: solo `recharts` como librería de
  visualización). Habrá que agregar una librería ligera y bien mantenida
  para la vista de calendario, o construir una vista propia simple —
  decisión del implementador/siguiente paso de diseño.
- `IngresoModal.tsx` ya tiene un selector de dos modos (`modoMonto:
  "productos" | "unico"`); se vuelve de tres, agregando el modo de reserva de
  taller con sus propios campos en vez de líneas de producto o un monto
  único.
- RBAC: seguir la convención existente de un permiso por acción (ej.
  `con_sentido.productos.ver`) bajo un namespace `talleres.*`
  (ver/crear/editar/cerrar reservas) — este no es un panel solo-admin como
  los de Root/Super Root; es trabajo operativo diario de cualquier cajero.

## Decisiones ya tomadas (confirmadas con el usuario, no reabrir sin consultar)

1. **Dinero**: modelo de bolsa de anticipo, redistribuido al cerrar el taller
   editando el movimiento histórico de la fecha real de pago (ver
   Restricciones). Confirmado explícitamente.
2. **Catálogo de talleres**: manual, sin catálogo — "por el momento
   dejémoslo manual". Confirmado explícitamente.
3. **Responsable**: texto libre. Confirmado explícitamente.
4. **Cruces de calendario**: cualquier traslape de horario, sin importar el
   responsable (se asume un solo espacio físico para talleres). Confirmado
   explícitamente.
5. **Pagos**: solo abono inicial + saldo final. Confirmado explícitamente.
6. **Consumo de mesa vs. total pagado**: el consumo se descuenta del total
   del taller y lo que queda va a Talleres — no existe excedente en el caso
   normal. Confirmado explícitamente. 🔹 Que el sistema avise (en vez de
   guardar un número negativo silencioso) si algún día el consumo supera lo
   pagado es una adición del diseño para ese caso raro, no una regla de
   negocio explícita.
7. **Participantes**: solo nombres, editables en cualquier momento antes o
   durante el taller. Confirmado explícitamente.
8. **Advertencia de cruce no bloqueante**: se puede guardar una reserva
   aunque se cruce con otra, mostrando advertencia. Propuesto durante el
   resumen final y aprobado junto con el resto del diseño.
9. **La opción directa de área "Talleres" en "Monto único"/"Agregar
   productos" se queda abierta por ahora** — no se restringe ni se cierra al
   introducir el flujo de reservas. Confirmado explícitamente ("por el
   momento abierta"). 🔹 Implica que, por ahora, un cajero puede seguir
   registrando dinero de Talleres sin reserva/mesa/anticipo si la situación
   no amerita una reserva formal — es una puerta consciente, no un olvido.
10. 🔹 **Algoritmo de reparto cuando el consumo no cabe en un solo
    movimiento**: "Cerrar taller" descuenta primero del movimiento del
    **saldo final** (el más reciente). Si el consumo de la mesa supera ese
    monto, sigue descontando del movimiento del **abono inicial** — aunque
    esté en un turno/fecha distinto, editándolo de la misma forma
    (recalculando el cierre de ESE turno también, si ya estaba cerrado). Si
    el consumo supera la suma de ambos pagos, se dispara la advertencia ya
    acordada (caso raro) en vez de dejar un número negativo.
11. 🔹 **Cerrar el taller bloquea la mesa**: la orden de la mesa pasa a un
    estado cerrado (igual que cualquier cierre normal de Migao) y no admite
    más ítems ni un segundo cierre — mismo comportamiento que ya tiene el
    resto del sistema para una orden cerrada, para que el consumo nunca siga
    creciendo después de haber hecho el reparto.
12. 🔹 **Reservas que se cruzan pueden tener su mesa activa al mismo
    tiempo** — no hay exclusión mutua técnica. Es la consecuencia directa de
    que el cruce sea solo una advertencia (decisión 8), no un bloqueo: si el
    personal decide seguir adelante con el cruce, ambas mesas deben poder
    operar con normalidad.
13. 🔹 **Eventos de un solo día**: una reserva tiene una fecha y un horario
    (inicio/fin) — se asume que ningún taller dura más de un día. No se
    contempla un taller multi-día en esta iteración.
14. 🔹 **Dónde se cobra el saldo final**: no se reabre el `IngresoModal`
    genérico (que hoy no tiene forma de ligarse a una reserva existente) —
    el cobro del saldo es una acción dentro del detalle de la reserva, en el
    módulo de Talleres.

## Qué queda para quien lo construya

- Esquema exacto de las tablas nuevas (reserva de taller, participantes) y
  sus migraciones MySQL, siguiendo el estilo de
  `database/mysql/migraciones/*.sql` ya usado en este proyecto.
- Elección concreta de librería de calendario (o vista propia) para el
  frontend.
- Nombre y mecanismo exacto del área "anticipo de talleres" y de la bandera
  de la mesa de taller (ver 🔹 en Restricciones).
- Diseño de permisos RBAC concretos bajo `talleres.*`.
- Detalle visual/de confirmación del botón "Cerrar taller" (el algoritmo de
  reparto y el bloqueo de la mesa ya quedaron definidos en "Decisiones ya
  tomadas"); y qué hacer si se intenta cerrar con el saldo aún sin pagar
  (bloquear el cierre hasta que esté pagado es el default razonable, salvo
  que el implementador vea una razón de negocio para permitirlo).
