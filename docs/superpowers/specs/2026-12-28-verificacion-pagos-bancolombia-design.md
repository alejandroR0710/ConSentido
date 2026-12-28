# Verificación de transferencias Bancolombia en Caja — diseño

Fecha: 2026-12-28 · Estado: listo para aprobación

## Intención

Comprobar, **en el mostrador y antes de entregar**, que cada transferencia que un cliente dice haber
hecho llegó de verdad a la cuenta Bancolombia de la tienda. Hoy el cajero ve un comprobante en el
celular del cliente (que puede ser falso o de una transferencia que no se completó) y registra un
ingreso por banco en Caja con los últimos 4 caracteres del ID. Nadie confirma contra el banco.

Bancolombia ya manda un correo a la cuenta Gmail de la tienda por cada pago recibido, segundos
después de la transferencia. La idea es leer esos correos sin costo y cruzarlos con los ingresos por
banco de Caja.

Éxito: el cajero registra el cobro, en ~5–10 s ve "✅ Llegó" (o "⚠️ No ha llegado" si no), y el dueño
recibe un aviso si algún ingreso por banco queda sin pago real.

## Metas

- Cada ingreso por banco (`movimientos_caja` con `tipo='ingreso'` y `metodo_pago='banco'`, de
  cualquier módulo: Caja, Migao, Con Sentido, vales, pedidos…) muestra su estado de verificación.
- Confirmación a los ~5–10 s de llegar el correo, mientras el cajero espera.
- Aviso push a Root, Super Root y Cajero cuando un cobro queda sin pago.
- Vista **"Pagos sin vincular"**: todo pago de Bancolombia que no está vinculado a ningún cobro
  (llegó y nadie lo registró, o su cobro se borró).
- Un pago se puede **repartir entre varios cobros** (p. ej. una parte al taller y otra a la mesa
  del salón de onces).
- Costo cero: sin tarjeta, sin servicios pagos.

## No metas

- No bloquear el cobro ni la venta: si Google o el correo fallan, la tienda debe seguir vendiendo.
  El estado es una señal para el cajero, no un candado.
- No verificar los 4 caracteres de referencia que escribe el cajero (el correo no los trae). Se
  siguen guardando como hoy.
- Otros bancos, Nequi, Daviplata. Pagos del e-commerce (Wompi ya los verifica).
- Que varias transferencias paguen un solo ingreso: se resuelve con la verificación manual.

## Anti-metas (fallaría aunque "funcione")

- **Falsas alarmas** que enseñen al equipo a ignorar el ⚠️ (por ejemplo, alertar cuando el problema
  es que Gmail no respondió). Por eso hay un estado de "sin conexión" separado del "sin pago".
- Que una verificación manual pase **sin dejar rastro**: el usuario pidió que el Cajero también
  pueda verificar a mano, así que cada verificación manual exige motivo, guarda quién la hizo y
  avisa a Root y Super Root.
- Guardar credenciales o permisos de acceso a Gmail en el servidor.
- Aceptar un correo falso que imite a Bancolombia.

## Restricciones

- Hosting compartido InterServer/DirectAdmin con CloudLinux: límite de procesos (NPROC). Nada de
  conexiones permanentes ni procesos extra (ver incidente del bot, 2026-09).
- Migraciones a mano: archivo en `database/mysql/migraciones/YYYY-MM-DD_*.sql` importado por
  phpMyAdmin ANTES del push, y actualizar `database/mysql/schema.sql`.
- El backend del POS no tiene tests automáticos: verificar con `npx tsc --noEmit` (backend) y
  `./node_modules/.bin/tsc -b` (frontend).
- Google Apps Script en cuenta Gmail personal: cuotas diarias (≈20 000 lecturas de Gmail, ≈20 000
  UrlFetch, 90 min/día de ejecución por activadores). Activador por tiempo mínimo: cada minuto.
- Zona horaria: los correos dan fecha y hora de Colombia al minuto (`28/12/2026 a las 11:57`).

## Enfoques considerados

1. **Apps Script, revisión a pedido + activador cada minuto (elegido).** Mientras haya un ingreso
   esperando, el backend del POS llama a una "aplicación web" de Apps Script que revisa Gmail en
   ese momento. Un activador cada minuto cubre lo demás. ~5–10 s, gratis, sin tarjeta, sin
   permisos de Gmail en el servidor.
2. **Gmail API + Pub/Sub (aviso instantáneo).** ~2–5 s, pero exige proyecto de Google Cloud con
   facturación (tarjeta), guardar un token OAuth en el servidor y renovar el `watch` cada 7 días.
3. **Reenvío a un buzón del hosting procesado por un script.** Casi instantáneo, pero depende de
   que InterServer permita ejecutar programas desde un buzón, y al reenviar se pierde la
   verificación de autenticidad de Gmail.

Descartado: conexión IMAP permanente desde el servidor (NPROC).
El usuario eligió el 1: la diferencia de ~5 s con el 2 no cambia nada en el mostrador.

## Formato del correo (ejemplo real)

- Remitente: `alertasynotificaciones@ayn.notificacionesbancolombia.com`
- Texto clave:
  `Bancolombia: CON SENTIDO, recibiste un pago de ZULMA CYBEL SABOGAL BARRERO por $30,200.00 en tu
  cuenta *2082 conectado a la llave 0090622675 el 28/12/2026 a las 11:57. ...`
- Datos: pagador, monto (miles con coma, decimales con punto), últimos 4 de la cuenta, llave,
  fecha y hora al minuto. **No trae ID ni referencia de la transferencia.**

Bancolombia tiene más plantillas (transferencias desde otras cuentas, Bre-B, etc.). Las que no
coincidan con el patrón no se descartan en silencio: ver "no reconocidos".

## Diseño

### 1. Programa en Gmail (Google Apps Script)

Vive en la cuenta Gmail que recibe las alertas; lo pega el usuario con una guía paso a paso.
El código queda versionado en el repo en `integraciones/gmail-bancolombia/Code.gs` con un
`README.md` de instalación.

- `revisar()`:
  - Busca `from:alertasynotificaciones@ayn.notificacionesbancolombia.com newer_than:3d -label:pos-enviado -label:pos-no-reconocido`.
  - **Autenticidad:** lee el mensaje crudo y exige, en el `Authentication-Results` que agrega
    `mx.google.com`, `dkim=pass` con dominio que termine en `notificacionesbancolombia.com` (o
    `dmarc=pass` de ese dominio). Si no pasa: etiqueta `pos-sospechoso` y se informa al POS como
    no reconocido con motivo "autenticación".
  - Solo procesa correos de **pago recibido** ("recibiste un pago de … por $… en tu cuenta *…
    el dd/mm/aaaa a las hh:mm"). Extrae pagador, monto, cuenta, fecha y hora.
  - Manda al POS, en un solo POST, los pagos reconocidos y los no reconocidos (asunto + primeros
    300 caracteres del texto, sin datos de la llave), con el ID del mensaje de Gmail como clave.
    Siempre hace el POST, aunque no haya nada nuevo: sirve de **latido** (ver §4).
  - Si el POS responde 2xx, etiqueta `pos-enviado` o `pos-no-reconocido`. Si falla, no etiqueta
    (se reintenta en la próxima revisión).
  - `LockService` para que dos ejecuciones no corran a la vez (la del minuto y la a pedido).
- Activador por tiempo: `revisar()` cada minuto.
- Aplicación web (`doPost`): exige un token en el cuerpo, ejecuta `revisar()` y responde cuántos
  pagos mandó. Publicada como "Ejecutar como: yo · Acceso: cualquiera" (necesario para que el
  servidor la llame sin OAuth); el token es lo que la protege.
- Configuración en Propiedades del script: `POS_URL`, `POS_CLAVE`, `TOKEN_WEBAPP`. Zona horaria
  del proyecto: `America/Bogota`.
- Las otras cuentas de Bancolombia que lleguen al mismo Gmail: se aceptan todas; el POS muestra
  los 4 últimos de la cuenta para distinguir.

### 2. Backend del POS: módulo `integracion_bancolombia`

**Tabla `pagos_bancolombia`**
- `id` BIGINT AUTO_INCREMENT
- `gmail_id` VARCHAR(64) UNIQUE — idempotencia (reenvíos no duplican)
- `pagador` VARCHAR(160), `monto` DECIMAL(12,2), `cuenta_ultimos4` CHAR(4)
- `fecha_pago` DATETIME (hora de Colombia, al minuto), `recibido_en` DATETIME(6)
- `descartado` TINYINT(1) DEFAULT 0, `motivo_descarte` VARCHAR(200) — p. ej. un pago que no es de
  una venta (abono de un proveedor, devolución)

**Tabla `pagos_bancolombia_vinculos`** — un pago puede repartirse entre varios cobros:
- `pago_id` FK a `pagos_bancolombia`, `movimiento_caja_id` BIGINT **UNIQUE** (cada ingreso tiene a
  lo sumo un pago), `monto` DECIMAL(12,2) (la parte del pago asignada a ese ingreso = monto de la
  fila de Caja), `creado_en`, `creado_por` CHAR(36) NULL (NULL = automático).
- FK a `movimientos_caja` con `ON DELETE CASCADE`: anular o borrar un cobro (hoy es un `DELETE`)
  borra el vínculo y ese monto del pago vuelve a quedar libre.
- Estado del pago derivado: **vinculado** (suma de vínculos = monto del pago), **parcial** (queda
  saldo libre), **sin vincular** (sin vínculos). Parcial y sin vincular aparecen en la vista
  "Pagos sin vincular" con su saldo libre.
- Antes del `DELETE`, el backend registra en `auditoria` qué pago estaba vinculado (el rastro no
  se pierde con la fila).

**Tabla `pagos_bancolombia_no_reconocidos`**: `gmail_id` UNIQUE, `asunto`, `extracto`, `motivo`,
`recibido_en`, `revisado` TINYINT.

**Tabla `verificacion_banco_manual`** (o columnas en una tabla nueva ligada a `movimientos_caja`,
a criterio del constructor): `movimiento_caja_id` UNIQUE, `usuario_id`, `motivo`, `creado_en` —
verificación manual (quién, motivo, cuándo).

**Fecha de inicio:** variable `BANCOLOMBIA_VERIFICAR_DESDE` (fecha/hora). Los ingresos anteriores
no se verifican ni se alertan (no inundar con históricos).

**Rutas**
- `POST /api/integraciones/bancolombia/pagos` — la llama Apps Script. Protegida con encabezado de
  clave (`BANCOLOMBIA_SYNC_KEY`, mismo patrón que `integracion_ecommerce/config.ts`). Guarda
  (ignorando duplicados por `gmail_id`), registra el latido, corre el emparejamiento y la revisión
  de vencidos.
- `POST /api/v1/caja/verificacion-banco/revisar` — la llama el frontend mientras hay algo
  esperando. El backend llama a la aplicación web de Apps Script (`BANCOLOMBIA_SCRIPT_URL` +
  token, siguiendo la redirección 302 de Google). **Una sola llamada a la vez para toda la tienda:**
  si ya hay una en curso, la petición espera esa misma; y no más de una cada ~4 s. Luego responde
  igual que `estado`.
- `GET /api/v1/caja/verificacion-banco/estado` — ingresos por banco del turno abierto (y los de las
  últimas 24 h no confirmados), cada uno con su estado y el pago emparejado; pagos sin registrar;
  coincidencias ambiguas; no reconocidos sin revisar; y el estado de conexión.
- `POST …/verificacion-banco/vincular` `{pagoId, movimientoIds[]}` — vincular un pago a uno o
  varios ingresos por banco (resolver ambigüedades, pagos a distancia, pagos repartidos). Rechaza
  si la suma supera el saldo libre del pago o si algún ingreso ya tiene pago.
- `POST …/verificacion-banco/desvincular` `{movimientoId}` — deshacer un vínculo hecho por error; el par (cobro, pago) queda en `pagos_bancolombia_exclusiones` para que el emparejamiento automático no lo vuelva a unir (vincular a mano sí puede, y borra la exclusión).
- `POST …/verificacion-banco/manual` `{movimientoId, motivo}` — verificación manual.
- `POST …/verificacion-banco/descartar` `{pagoId, motivo}` — el pago no corresponde a un cobro.
- Permiso nuevo `general.caja.verificar_banco` para vincular, desvincular, verificar a mano y
  descartar; la migración lo da a los roles **Root, Super Root y Cajero**.

**Unidad que se verifica: el cobro.** Las filas de `movimientos_caja` por banco con el mismo
`referencia_entidad` + `referencia_id` y el mismo `created_at` son un solo cobro (así quedan cuando
el sistema reparte un ingreso, p. ej. `cerrarTaller` → `insertMovimientoDerivado`). El monto del
cobro es la suma de esas filas; el emparejamiento automático crea un vínculo por fila. Si el
sistema reparte después un cobro ya vinculado, la fila nueva hereda el vínculo del mismo pago
(misma referencia y hora) y no hay falsa alarma. *(Decisión de Claude.)*

**Dos tipos de cobro** *(decisión del usuario: A con alarmas de B)*
- **Mostrador** (Caja, Migao, Con Sentido, talleres): verificación en vivo.
  Ventana: pago entre **30 min antes y 10 min después** del registro. Vence a los **15 min**.
- **A distancia** (abonos de pedidos y vales; por `modulo_origen`): sin espera en vivo. Ventana:
  pago entre **3 días antes y 10 min después** del registro. Vence a las **2 h** de registrado (da
  tiempo a vincularlo a mano) y entonces también alarma.
- Se excluyen los movimientos históricos cargados con fecha atrasada (`insertMovimientoHistorico`)
  y todo lo anterior a `BANCOLOMBIA_VERIFICAR_DESDE`.

**Emparejamiento automático (al recibir pagos y al registrar cobros)**
- Coinciden si el monto del cobro es **exactamente igual** al saldo libre del pago y la hora cae
  en la ventana de su tipo.
- Automático solo si la coincidencia es **única en las dos direcciones**. Si no, queda como
  "posibles coincidencias" para que alguien elija.
- Los pagos repartidos entre cobros de distinto origen (taller + mesa de onces) se vinculan **a
  mano** con `vincular`: el sistema no intenta adivinar combinaciones de montos. Como ayuda, al
  vincular a mano se sugieren los cobros por banco sin pago de los últimos 30 min.

**Estados de un ingreso por banco**
- `confirmado` — tiene pago emparejado.
- `verificado_manual` — un usuario con permiso lo verificó a mano, con motivo.
- `esperando` — sin pago y antes de vencer (15 min en mostrador, 2 h a distancia).
- `ambiguo` — hay varios pagos posibles; alguien debe elegir.
- `sin_pago` — vencido sin pago, y la conexión con Gmail estaba activa en ese tiempo.
- `sin_conexion` — sin pago, pero no hubo latido de Gmail en los últimos 5 min: no se acusa de
  "sin pago" algo que no se pudo revisar.

### 3. Frontend del POS

**Panel de verificación flotante (global).** Montado en el layout, visible en todos los módulos
(los ingresos por banco salen de Caja, Migao, Con Sentido, vales y pedidos). Muestra los ingresos
por banco del usuario actual de los últimos 15 min que no están confirmados.
- Mientras alguno está `esperando`, llama a `revisar` cada ~4 s (máximo 3 min) y se actualiza solo.
- Se abre solo cuando se registra un cobro con parte por banco (el panel detecta los nuevos al
  consultar `estado`; las pantallas de cobro no necesitan cambios, o solo disparar una consulta
  inmediata al guardar).
- Mensajes: "⏳ Verificando transferencia de $30.200…", "✅ Llegó · ZULMA SABOGAL · 11:57",
  "⚠️ No ha llegado el pago de Bancolombia. No entregues hasta confirmarlo.", "📡 Sin conexión con
  Gmail: verifica en la app del banco".
- El ✅ desaparece a los pocos segundos; el ⚠️ queda hasta que se resuelva o el cajero lo cierre
  (cerrarlo no cambia el estado).

**Caja (`CajaPage`).** Ícono de estado junto a cada ingreso por banco, con botón para vincular,
desvincular o verificar a mano (según permiso).

**Vista "Pagos sin vincular"** (nueva página dentro de Caja): pagos de Bancolombia sin vincular o
con saldo libre (pagador, monto, saldo, cuenta, hora); al tocar uno se eligen uno o varios cobros
por banco para repartirlo, o se descarta con motivo. Abajo: correos no reconocidos y posibles
coincidencias por resolver. También se ven los cobros en `sin_pago`.

**Cierre de turno.** El resumen muestra cuántos ingresos por banco quedaron sin pago o sin
verificar.

### 4. Avisos y latido

- Cada POST de Apps Script (al menos uno por minuto) actualiza "último contacto con Gmail" y corre
  la revisión de vencidos: los cobros que pasan a `sin_pago` envían **un** push a los roles Root,
  Super Root y Cajero (`notificaciones.service.enviarATodosDeRol`), una sola vez por cobro.
- Push a Root y Super Root cuando: se verifica un cobro a mano (quién y motivo), o se borra un cobro
  que tenía pago vinculado (cobrar, recibir y anular puede ser una forma de quedarse el dinero).
- Si no hay latido en más de 5 min: aviso visible en el panel y en Caja ("Sin conexión con Gmail").
  Un push a Root y Super Root si dura más de 15 min con un turno de caja abierto.
- No se usa `setInterval` en el backend: el latido de Apps Script hace de reloj.

## Decisiones del usuario

- Objetivo: comprobar que la transferencia llegó de verdad (anti-fraude).
- Verificar en el mostrador antes de entregar, con aviso a Root y Super Root de respaldo.
- Lo más rápido posible sin costo: enfoque 1.
- Banco: Bancolombia; los correos llegan al Gmail de la tienda.
- Cobros en mostrador verificados en vivo; pedidos y vales también verificados y con alarma,
  sin espera en vivo.
- Vista "Pagos sin vincular" para todo pago no vinculado; un cobro borrado devuelve su pago ahí.
- Un pago puede repartirse entre varios cobros.
- Alarmas y verificación manual: Root, Super Root y Cajero.

## Decisiones tomadas por Claude (para revisar)

- No bloquear el cobro; el estado es informativo.
- Ventanas: mostrador 30 min antes / 10 min después, vence a los 15 min; a distancia 3 días
  antes / 10 min después, vence a las 2 h.
- Verificación manual con motivo obligatorio y aviso a Root y Super Root.
- Aviso a Root y Super Root al borrar un cobro con pago vinculado.
- Pagos repartidos: solo a mano (sin adivinar combinaciones); las filas que el sistema reparte
  heredan el vínculo.
- Monto exacto; diferencias (p. ej. el cliente transfirió de más) se resuelven a mano.
- Código del Apps Script versionado en este repo.

## A criterio del constructor

- Nombres de archivos, estructura interna del módulo, forma exacta de las tablas auxiliares.
- Expresiones regulares de lectura (cubrir el ejemplo y variantes de espacios/acentos).
- Estilos del panel flotante, siguiendo los componentes existentes del POS.
