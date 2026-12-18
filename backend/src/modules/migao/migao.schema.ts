import { z } from "zod";
import { referenciaBancoSchema } from "../../shared/utils/pago-mixto";

export const crearProductoSchema = z.object({
  nombre: z.string().trim().min(2).max(150),
  precio: z.number().nonnegative(),
  costo: z.number().nonnegative().default(0),
  unidadMedida: z.string().trim().min(1).max(20).default("unidad"),
  categoriaId: z.number().int().positive().optional(),
  descripcion: z.string().trim().max(2000).optional(),
  // Cargo de "para llevar" (ej. envases): habilita que el Cajero pueda
  // agregarlo a una orden desde cobro (ver migao.ordenes.agregar_para_llevar).
  esParaLlevar: z.boolean().default(false),
  // Qué presentación de emplatado del recetario corresponde a este producto
  // (ver recetario_emplatados) — opcional, la mayoría de productos no la
  // necesitan.
  emplatadoId: z.string().uuid().nullable().optional(),
});
export type CrearProductoInput = z.infer<typeof crearProductoSchema>;

// Editar un producto: nombre/precio/costo/unidad/categoría/descripción, o
// desactivarlo ("eliminar" del menú sin borrarlo físicamente — puede estar
// referenciado por órdenes/ventas ya cerradas). Reactivar es el mismo endpoint
// con activo:true.
export const editarProductoSchema = z.object({
  nombre: z.string().trim().min(2).max(150).optional(),
  precio: z.number().nonnegative().optional(),
  costo: z.number().nonnegative().optional(),
  unidadMedida: z.string().trim().min(1).max(20).optional(),
  categoriaId: z.number().int().positive().optional(),
  descripcion: z.string().trim().max(2000).optional(),
  activo: z.boolean().optional(),
  esParaLlevar: z.boolean().optional(),
  emplatadoId: z.string().uuid().nullable().optional(),
});
export type EditarProductoInput = z.infer<typeof editarProductoSchema>;

export const crearCategoriaProductoSchema = z.object({
  nombre: z.string().trim().min(2).max(80),
});
export type CrearCategoriaProductoInput = z.infer<typeof crearCategoriaProductoSchema>;

export const agregarItemSchema = z.object({
  productoId: z.string().uuid(),
  cantidad: z.number().positive(),
  precioUnitario: z.number().nonnegative(),
  // Nota del mesero (ej. "sin azúcar"): solo visible para Cocina al empezar a preparar.
  observaciones: z.string().trim().max(300).optional(),
  // Ids de opciones_grupo elegidas (variantes y/o adicionales del producto).
  // El servidor recalcula el recargo real desde la base de datos a partir de
  // estos ids — nunca confía en un precio que mande el cliente para esta
  // parte (spec 2026-12-13).
  opcionesIds: z.array(z.string().uuid()).optional(),
});
export type AgregarItemInput = z.infer<typeof agregarItemSchema>;

// Un grupo reutilizable de variantes/adicionales (ej. "Sabores de helado",
// "Adicionales de queso") con sus opciones — se guarda completo (reemplaza)
// al editar, igual que la receta de ingredientes de un producto.
export const grupoOpcionSchema = z.object({
  nombre: z.string().trim().min(2).max(100),
  tipo: z.enum(["variante", "adicional"]),
  opciones: z
    .array(
      z.object({
        nombre: z.string().trim().min(1).max(100),
        // 0 es lo normal en una "variante" (no cambia el precio); en una
        // "adicional" lleva el recargo real.
        precioExtra: z.number().nonnegative().default(0),
      }),
    )
    .min(1, "Agrega al menos una opción"),
});
export type GrupoOpcionInput = z.infer<typeof grupoOpcionSchema>;

// Qué grupos (ya existentes en el catálogo) aplican a un producto — se
// guarda completo (reemplaza), igual que la receta de ingredientes.
export const asignarGruposProductoSchema = z.object({
  grupoIds: z.array(z.string().uuid()),
});
export type AsignarGruposProductoInput = z.infer<typeof asignarGruposProductoSchema>;

// El mesero arma todo el pedido antes de crear nada: mesa + productos se envían
// juntos, y recién ahí se crea la orden con sus ítems (una sola transacción).
// La mesa se resuelve/crea por número y el comensal_numero lo asigna la BD sola.
export const crearOrdenSchema = z.object({
  mesaNumero: z.string().trim().min(1).max(10),
  clienteId: z.string().uuid().optional(),
  numeroPersonas: z.number().int().positive().max(999).optional(),
  // 3 áreas por ahora: 1 = Salón 1, 2 = Salón 2, 3 = Jardín (ver frontend/areas.ts
  // para las etiquetas — acá solo se guarda el número, igual que antes).
  piso: z.number().int().min(1).max(3).default(1),
  items: z.array(agregarItemSchema).min(1, "Agrega al menos un producto antes de crear la orden"),
});
export type CrearOrdenInput = z.infer<typeof crearOrdenSchema>;

// "mixto" no es un método real en la base: es una comodidad de UI que se
// descompone en 1-2 líneas ya puras al cobrar (ver shared/utils/pago-mixto.ts).
const MENSAJE_MIXTO_VACIO = "El total del pago mixto debe ser mayor a 0";
// Cada parte se arma por UNIDADES de producto, no por ítem completo: un ítem
// con cantidad 2 (ej. "2x Americano") puede repartirse 1 unidad a cada
// persona. El backend valida que la suma de cantidades asignadas a un mismo
// itemId, entre todas las partes, sea exactamente igual a su cantidad real.
// z.coerce: orden_items.id es BIGSERIAL, que node-postgres devuelve como
// string — el frontend lo reenvía tal cual lo recibió, número o string.
const unidadesSchema = z
  .array(
    z.object({
      itemId: z.coerce.number().int().positive(),
      cantidad: z.number().positive(),
    }),
  )
  .min(1, "Cada parte necesita al menos un producto");

// Descuento (%) y método "administrativo" solo existen en el cobro SIMPLE (no
// dividido): dividir ya reparte por unidades entre varias personas, y sumarle
// descuento/administrativo por parte agrega demasiados casos borde para lo
// que se pidió.
const descuentoSchema = { descuentoPorcentaje: z.number().min(0).max(100).optional() };

// Propina opcional (5%/10%/valor voluntario) sobre el valor de la cuenta —
// a diferencia de descuento/administrativo, SÍ existe en las 3 ramas
// (incluida la dividida): se calcula una sola vez sobre el total y se
// reparte entre las personas solo en pantalla (ver migao.service.ts —
// nunca se fragmenta en la base de datos, ni entra en la validación de
// mixto ni en cajaService.registrarIngreso, porque es dinero del mesero,
// no de Caja General).
const propinaSchema = {
  propina: z.number().nonnegative().optional(),
  // NULL/ausente = valor voluntario/personalizado (no un 5%/10% fijo) — solo
  // se guarda para mostrarlo bonito en el historial de propinas.
  propinaPorcentaje: z.number().nullable().optional(),
  // En qué método se recibió la propina (efectivo/banco) — determina de qué
  // "pendiente por repartir" descuenta (ver migao.service.ts::repartirPropinas).
  propinaMetodoPago: z.enum(["efectivo", "banco"]).optional(),
};

// Cobro normal (un solo método, o mixto efectivo+banco) o dividido (varias
// partes, cada una con sus propias unidades de producto y su propio método
// de pago, también simple o mixto) — ej. dos comensales que pidieron junto en
// una sola orden pero quieren pagar cada uno lo suyo.
// Obligatorio cuando el cobro mueve efectivo (ver migao.service.ts, que valida
// que alcance para cubrir la parte en efectivo — acá solo se exige que venga
// un número): cuánto entregó el cliente en efectivo, para poder calcular y
// dejar registrado cuánto se le devolvió de vuelta.
// Los cobros llevan además `referenciaBanco` (últimos 4 del ID de la
// transferencia), obligatoria si algo va por banco — ver exigirReferenciaBanco.
const montoRecibidoEfectivoSchema = { montoRecibidoEfectivo: z.number().nonnegative().optional() };

export const cerrarOrdenSchema = z.union([
  z.object({
    dividir: z.literal(false),
    // "administrativo": exclusivo de Root/Super Root, validado en el service
    // (esta ruta también la usa el Cajero para cobrar normal, ver
    // migao.service.ts::cerrarOrden).
    metodoPago: z.enum(["efectivo", "banco", "administrativo"]),
    referencia: z.string().max(100).optional(),
    ...descuentoSchema,
    ...propinaSchema,
    ...montoRecibidoEfectivoSchema,
    ...referenciaBancoSchema,
  }),
  z
    .object({
      dividir: z.literal(false),
      metodoPago: z.literal("mixto"),
      montoEfectivo: z.number().nonnegative(),
      montoBanco: z.number().nonnegative(),
      referencia: z.string().max(100).optional(),
      ...descuentoSchema,
      ...propinaSchema,
      ...montoRecibidoEfectivoSchema,
      ...referenciaBancoSchema,
    })
    .refine((d) => d.montoEfectivo + d.montoBanco > 0, { message: MENSAJE_MIXTO_VACIO, path: ["montoEfectivo"] }),
  z.object({
    dividir: z.literal(true),
    partes: z
      .array(
        z.union([
          z.object({ metodoPago: z.enum(["efectivo", "banco"]), unidades: unidadesSchema, ...referenciaBancoSchema }),
          z
            .object({
              metodoPago: z.literal("mixto"),
              montoEfectivo: z.number().nonnegative(),
              montoBanco: z.number().nonnegative(),
              unidades: unidadesSchema,
              ...referenciaBancoSchema,
            })
            .refine((d) => d.montoEfectivo + d.montoBanco > 0, {
              message: MENSAJE_MIXTO_VACIO,
              path: ["montoEfectivo"],
            }),
        ]),
      )
      .min(2, "Divide la cuenta entre al menos 2 partes"),
    ...propinaSchema,
  }),
]);
export type CerrarOrdenInput = z.infer<typeof cerrarOrdenSchema>;

// Motor NUEVO y aparte de cerrarOrdenSchema de arriba: cobro con pagos
// parciales y/o cuenta dividida por igual (no solo por producto). Una cuenta
// sin dividir es, para este motor, una sola "parte" (numPartes/partes de
// longitud 1) — mismo código para los dos casos, ver
// migao.service.ts::iniciarCobro. El flujo simple de un solo clic
// (cerrarOrdenSchema de arriba) sigue existiendo tal cual, sin tocar.
const divisionSchema = z.union([
  z.object({ modo: z.literal("igual"), numPartes: z.number().int().min(1).max(20) }),
  z.object({
    modo: z.literal("producto"),
    partes: z.array(z.object({ unidades: unidadesSchema })).min(1),
  }),
]);
export const iniciarCobroSchema = z.object({
  division: divisionSchema,
  descuentoPorcentaje: z.number().min(0).max(100).optional(),
});
export type IniciarCobroInput = z.infer<typeof iniciarCobroSchema>;

// Propina opcional de ESTE abono puntual — a diferencia de propinaSchema de
// arriba (una sola vez, sobre toda la cuenta), acá cada abono puede traer la
// suya, tageada a la parte que lo registra (ver migao_propinas.parte_id).
const propinaAbonoSchema = z
  .object({
    monto: z.number().positive(),
    porcentaje: z.number().nullable().optional(),
  })
  .optional();

export const registrarAbonoSchema = z.union([
  z.object({
    metodoPago: z.enum(["efectivo", "banco"]),
    monto: z.number().positive(),
    propina: propinaAbonoSchema,
    ...montoRecibidoEfectivoSchema,
    ...referenciaBancoSchema,
  }),
  z
    .object({
      metodoPago: z.literal("mixto"),
      montoEfectivo: z.number().nonnegative(),
      montoBanco: z.number().nonnegative(),
      propina: propinaAbonoSchema,
      ...montoRecibidoEfectivoSchema,
      ...referenciaBancoSchema,
    })
    .refine((d) => d.montoEfectivo + d.montoBanco > 0, { message: MENSAJE_MIXTO_VACIO, path: ["montoEfectivo"] }),
]);
export type RegistrarAbonoInput = z.infer<typeof registrarAbonoSchema>;

// Cierre administrativo del cobro EN CURSO (motor de partes/abonos, incluidas
// mesas con productos de la tienda): liquida TODO lo pendiente de la mesa sin
// ingreso en Caja General. Lo ya pagado de verdad no se toca. Exclusivo de
// Root/Super Root (permiso migao.ordenes.pago_administrativo, validado en el
// service). La propina no tiene un pago real del que derivar el método: lo
// elige el cajero, igual que en el cobro simple administrativo.
export const cerrarCobroAdministrativoSchema = z.object({
  propina: z
    .object({
      monto: z.number().positive(),
      porcentaje: z.number().nullable().optional(),
      metodoPago: z.enum(["efectivo", "banco"]),
    })
    .optional(),
  referencia: z.string().max(100).optional(),
});
export type CerrarCobroAdministrativoInput = z.infer<typeof cerrarCobroAdministrativoSchema>;

// Cobra solo ALGUNOS productos de una cuenta que sigue abierta (el mesero
// puede seguir agregando productos nuevos mientras tanto) — genera su propia
// venta+factura independiente, aparte de cerrarOrden/iniciarCobro de arriba.
// Mismo shape que el cobro simple (método + propina opcional), sin
// descuento/administrativo (no tendría sentido para solo una parte de la cuenta).
// `unidades` (no `itemIds`): permite pedir solo PARTE de la cantidad de un
// ítem (ej. cobrar 1 de 3 limonadas) — si la cantidad pedida es menor a la
// del ítem, el service lo parte en dos filas (lo que se cobra ahora + lo que
// queda pendiente, ver migao.repository.ts::duplicarItemParaPago).
export const pagarItemsSchema = z.union([
  z.object({
    unidades: unidadesSchema,
    metodoPago: z.enum(["efectivo", "banco"]),
    ...propinaSchema,
    ...montoRecibidoEfectivoSchema,
    ...referenciaBancoSchema,
  }),
  z
    .object({
      unidades: unidadesSchema,
      metodoPago: z.literal("mixto"),
      montoEfectivo: z.number().nonnegative(),
      montoBanco: z.number().nonnegative(),
      ...propinaSchema,
      ...montoRecibidoEfectivoSchema,
      ...referenciaBancoSchema,
    })
    .refine((d) => d.montoEfectivo + d.montoBanco > 0, { message: MENSAJE_MIXTO_VACIO, path: ["montoEfectivo"] }),
]);
export type PagarItemsInput = z.infer<typeof pagarItemsSchema>;

// Repartir las propinas pendientes — un solo reparto cubre efectivo y banco
// a la vez, cada `entrega` elige su propio método de pago (en qué se le
// entrega a ESA persona, sin importar en qué método vino la propina
// original), ver migao.service.ts::repartirPropinas. `fechas` (YYYY-MM-DD,
// hora Colombia) deja elegir qué días concretos entran en el reparto — sin
// mandarlo, se reparte TODO lo pendiente (comportamiento original). La suma
// de las entregas en efectivo debe dar exactamente el pendiente en efectivo
// de los días elegidos, y lo mismo para banco (se valida en el service, no
// acá, porque esos totales dependen de una consulta a la BD).
const entregaPropinaSchema = z.object({
  nombrePersona: z.string().trim().min(1, "El nombre es obligatorio").max(120),
  metodoPago: z.enum(["efectivo", "banco"]),
  monto: z.number().positive("El monto debe ser mayor a 0"),
  fechaEntrega: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida").optional(),
  motivo: z.string().trim().max(300).optional(),
});
export const repartirPropinasSchema = z.object({
  fechas: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida")).optional(),
  nota: z.string().max(200).optional(),
  entregas: z.array(entregaPropinaSchema).min(1, "Debe registrar al menos una entrega"),
});
export type RepartirPropinasInput = z.infer<typeof repartirPropinasSchema>;

// Reset exclusivo de Super Root: exige escribir la frase exacta como segunda
// confirmación (además del permiso), igual que el reset de Caja.
export const resetearOrdenesSchema = z.object({
  confirmacion: z.literal("REINICIAR ORDENES"),
});
export type ResetearOrdenesInput = z.infer<typeof resetearOrdenesSchema>;

// Reinicio total exclusivo de Super Root: frase distinta a la de arriba a
// propósito, para que no se pueda confundir con el reset parcial de órdenes.
export const reiniciarTodoSchema = z.object({
  confirmacion: z.literal("REINICIAR TODO"),
});
export type ReiniciarTodoInput = z.infer<typeof reiniciarTodoSchema>;

// El mesero cambia la mesa de una orden ya abierta (ej. los comensales se
// cambiaron de mesa). La mesa se resuelve/crea por número, igual que al crear la orden.
export const cambiarMesaSchema = z.object({
  mesaNumero: z.string().trim().min(1).max(10),
  // Antes tope en 2: no dejaba cambiar la mesa de una orden a Jardín (piso 3),
  // aunque crearOrdenSchema sí lo permitía desde el inicio.
  piso: z.number().int().min(1).max(3).default(1),
  // Etiqueta libre para la cuenta (ej. "Cumpleaños de Juan") — si no viene,
  // se deja igual (ver actualizarMesaOrden en el repositorio).
  nombre: z.string().trim().max(120).optional(),
});
export type CambiarMesaInput = z.infer<typeof cambiarMesaSchema>;

// Endpoint aparte (no comparte permiso con cambiarMesaSchema): Caja Migao
// puede ponerle/cambiarle el nombre a una cuenta sin necesitar el permiso de
// cambiar mesa. "" sí borra el nombre acá (a diferencia de cambiarMesaOrden,
// que no puede borrarlo por venir junto con la mesa en un solo COALESCE).
export const editarNombreOrdenSchema = z.object({
  nombre: z.string().trim().max(120),
});
export type EditarNombreOrdenInput = z.infer<typeof editarNombreOrdenSchema>;

// Plano visual de mesas por área (editor, exclusivo de Root/Super Root vía
// migao.mesas.administrar). Posición/tamaño en % (0-100) del lienzo de esa
// área, para que el layout sea responsive sin depender de un tamaño de
// pantalla fijo.
const coordenadaMesaSchema = z.number().min(0).max(100);
const tamanoMesaSchema = z.number().min(4).max(100);

export const crearMesaSchema = z
  .object({
    numero: z.string().trim().min(1).max(10),
    piso: z.number().int().min(1).max(3),
    capacidad: z.number().int().positive().max(50).default(4),
    posX: coordenadaMesaSchema,
    posY: coordenadaMesaSchema,
    ancho: tamanoMesaSchema,
    alto: tamanoMesaSchema,
    // Solo Root/Super Root pueden abrir una orden o mover una existente hacia
    // esta mesa (migao.mesas.usar_administrativa) — ver crearOrden/cambiarMesaOrden.
    administrativa: z.boolean().default(false),
    // Un pedido de esta mesa, al cobrarse por completo, no cierra de una —
    // queda 'pendiente_entrega' hasta que Caja confirme la entrega (ver
    // cerrarOrdenEstado en el repositorio).
    esDomicilio: z.boolean().default(false),
  })
  .refine((d) => d.posX + d.ancho <= 100.01, { message: "La mesa se sale del plano horizontalmente", path: ["ancho"] })
  .refine((d) => d.posY + d.alto <= 100.01, { message: "La mesa se sale del plano verticalmente", path: ["alto"] });
export type CrearMesaInput = z.infer<typeof crearMesaSchema>;

export const posicionMesaSchema = z
  .object({
    posX: coordenadaMesaSchema,
    posY: coordenadaMesaSchema,
    ancho: tamanoMesaSchema,
    alto: tamanoMesaSchema,
  })
  .refine((d) => d.posX + d.ancho <= 100.01, { message: "La mesa se sale del plano horizontalmente", path: ["ancho"] })
  .refine((d) => d.posY + d.alto <= 100.01, { message: "La mesa se sale del plano verticalmente", path: ["alto"] });
export type PosicionMesaInput = z.infer<typeof posicionMesaSchema>;

// Renombrar/cambiar capacidad o área, y activar/desactivar ("eliminar" suave
// cuando ya tiene historial) — reactivar es el mismo endpoint con activo:true.
export const editarMesaSchema = z.object({
  numero: z.string().trim().min(1).max(10).optional(),
  piso: z.number().int().min(1).max(3).optional(),
  capacidad: z.number().int().positive().max(50).optional(),
  activo: z.boolean().optional(),
  administrativa: z.boolean().optional(),
  esDomicilio: z.boolean().optional(),
});
export type EditarMesaInput = z.infer<typeof editarMesaSchema>;

// Cocina marca/desmarca el check de un producto individual mientras la orden
// está en preparación. No cambia el estado del ítem, solo el check.
export const checkItemSchema = z.object({
  listoCocina: z.boolean(),
});
export type CheckItemInput = z.infer<typeof checkItemSchema>;

// El mesero corrige un ítem ya cargado: nueva cantidad, o cancelarlo.
// Cualquiera de los dos, nunca ninguno. La observación para cocina (ver
// agregarItemSchema) solo se fija al cargar el producto — un ítem ya
// cargado no admite agregarle/editarle la observación después (pedido
// explícito: evitar que se "cuele" una nota después de que cocina ya
// empezó a prepararlo).
export const editarItemSchema = z
  .object({
    cantidad: z.number().positive().optional(),
    cancelar: z.boolean().optional(),
  })
  .refine((data) => data.cantidad !== undefined || data.cancelar === true, {
    message: "Debes indicar una nueva cantidad o cancelar el ítem",
  });
export type EditarItemInput = z.infer<typeof editarItemSchema>;

// Cotización: presupuesto para un cliente ANTES de que exista una orden real.
// Los ítems son texto libre (sin FK a productos) para poder cotizar cosas que
// no están en el menú — el frontend puede autocompletar desde el catálogo de
// Migao como atajo, pero lo que se guarda siempre es una copia (nombre/precio
// congelados al momento de cotizar, no una referencia viva al producto).
export const crearCotizacionSchema = z.object({
  clienteNombre: z.string().trim().max(150).optional(),
  clienteTelefono: z.string().trim().max(30).optional(),
  nota: z.string().trim().max(300).optional(),
  items: z
    .array(
      z.object({
        nombre: z.string().trim().min(1).max(150),
        cantidad: z.number().positive(),
        precioUnitario: z.number().nonnegative(),
      }),
    )
    .min(1, "Agrega al menos un producto o servicio a la cotización"),
});
export type CrearCotizacionInput = z.infer<typeof crearCotizacionSchema>;

// Se llama justo después de registrar el ingreso en Caja General a partir de
// esta cotización (ver CotizacionesPage → IngresoModal precargado) — solo
// deja un rastro de qué venta salió de cuál cotización, nunca bloquea volver
// a facturarla si hiciera falta.
export const marcarCotizacionFacturadaSchema = z.object({
  ventaId: z.string().uuid(),
});
export type MarcarCotizacionFacturadaInput = z.infer<typeof marcarCotizacionFacturadaSchema>;
