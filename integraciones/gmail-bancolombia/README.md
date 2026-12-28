# Programa de Gmail para las alertas de Bancolombia

Este programa vive en la cuenta de Gmail que recibe las alertas de Bancolombia. Cada minuto
revisa los correos de "recibiste un pago" y se los avisa al SistemaPOS, para que Caja compruebe
que cada transferencia llegó de verdad.

## Lo que necesita tener a mano

- La cuenta de Gmail donde llegan las alertas de Bancolombia.
- **POS_URL:** `https://sistemapos.consentidovelas.com/api/integraciones/bancolombia/pagos`
- **POS_CLAVE:** la clave que está configurada en el servidor como `BANCOLOMBIA_SYNC_KEY`.
- **TOKEN_WEBAPP:** una contraseña larga que usted inventa (mínimo 24 caracteres, letras y números).
  La misma debe ir en el servidor como `BANCOLOMBIA_SCRIPT_TOKEN`.

## Instalación paso a paso

1. Entre a https://script.google.com con la cuenta de Gmail que recibe las alertas.
2. Pulse **Nuevo proyecto**. Póngale de nombre "POS Bancolombia".
3. Borre el texto que aparece en `Código.gs` y pegue todo el contenido del archivo `Code.gs` de esta carpeta. Pulse **Guardar**.
4. Pulse la rueda dentada **Configuración del proyecto**:
   - En **Zona horaria** elija `(GMT-05:00) Bogotá` (America/Bogota).
   - En **Propiedades de la secuencia de comandos** añada tres propiedades: `POS_URL`, `POS_CLAVE` y `TOKEN_WEBAPP`, cada una con su valor. Guarde.
5. En el menú de la izquierda, junto a **Servicios**, pulse **+**, elija **Gmail API** y pulse **Añadir**. (Es gratis; permite marcar cada correo por separado.)
6. Vuelva al **Editor**, elija la función `instalar` en la lista de arriba y pulse **Ejecutar**.
   Google pedirá permisos (Gmail y conexión externa): pulse **Revisar permisos**, elija su cuenta,
   **Configuración avanzada** y **Ir a POS Bancolombia (no seguro)**, y luego **Permitir**. Esto es
   normal porque el programa es suyo.
7. Pulse **Implementar** > **Nueva implementación** > tipo **Aplicación web**:
   - **Ejecutar como:** Yo
   - **Quién tiene acceso:** Cualquier persona
   Pulse **Implementar** y copie la **URL de la aplicación web**.
8. En el servidor del POS, ponga esa URL en `BANCOLOMBIA_SCRIPT_URL` y reinicie el servidor.

## Cómo comprobar que funciona

1. En el editor elija la función `revisar` y pulse **Ejecutar**. En **Registro de ejecución** no debe haber errores.
2. En Gmail aparecerán las etiquetas `pos-enviado`, `pos-no-reconocido`, `pos-sospechoso` y `pos-ignorado`. Los correos de pago ya enviados al POS quedan con `pos-enviado`.
3. En el POS, en Caja, la verificación de banco debe mostrar la conexión activa (el programa avisa cada minuto aunque no haya pagos nuevos).
4. En **Activadores** (reloj de la izquierda) debe haber uno que ejecuta `revisar` cada minuto.
5. Al día siguiente de instalarlo, entre a **Ejecuciones** (menú de la izquierda) y mire que las
   ejecuciones de `revisar` salgan como **Completada**. Si muchas salen con error o como
   "límite excedido", avise antes de seguir confiando en la verificación.

## Recomendado: que las alertas nunca caigan en spam

En Gmail, busque `from:alertasynotificaciones@ayn.notificacionesbancolombia.com`, pulse el ícono de
opciones de búsqueda > **Crear filtro** y marque **No enviar nunca a Spam**. Así ninguna alerta de
pago se pierde en la carpeta de spam.

## Qué significan las etiquetas

- `pos-enviado`: pago leído y enviado al POS.
- `pos-no-reconocido`: correo de Bancolombia con un formato que el programa no entiende; el POS lo muestra para revisarlo a mano.
- `pos-ignorado`: alertas de Bancolombia que no son pagos recibidos (compras, retiros, envíos); no se reportan.
- `pos-sospechoso`: el correo no pasó la verificación de que viene de Bancolombia; no se toma como pago.

## Si cambia algo

- Si cambia el código, pegue el nuevo y haga **Implementar** > **Administrar implementaciones** > editar > **Nueva versión**.
- Si cambia `TOKEN_WEBAPP`, cámbielo también en el servidor (`BANCOLOMBIA_SCRIPT_TOKEN`).
