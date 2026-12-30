import { apiFetch } from "../../shared/api/client";

export type MetodoPago = "efectivo" | "banco";
export type ModuloOrigenSlug = "insumos" | "talleres" | "con_sentido" | "migao" | "pedidos" | "general";

// "mixto" no es un método real (ver backend shared/utils/pago-mixto.ts): el
// backend lo descompone en 1-2 movimientos ya con método puro.
// montoRecibidoEfectivo: obligatorio en un INGRESO cuando hay efectivo de por
// medio (ver caja.service.ts::exigirMontoRecibidoEfectivo) — cuánto entregó
// el cliente, para calcular y dejar registrada la vuelta. No aplica a egresos
// (el campo va en el tipo compartido, pero el backend lo ignora ahí).
export type PagoInput =
  | { metodoPago: "efectivo" | "banco"; monto: number; montoRecibidoEfectivo?: number; referenciaBanco?: string }
  | { metodoPago: "mixto"; montoEfectivo: number; montoBanco: number; montoRecibidoEfectivo?: number; referenciaBanco?: string };

// Ítem libre (modo "Agregar productos" del ingreso manual) — nombre en vez
// de producto_id, no hay catálogo detrás (ver caja_ingreso_items en schema.sql).
// `productoId` es opcional: solo viaja cuando el ítem se eligió del
// autocompletar de productos de Con Sentido — ahí el backend descuenta su
// stock y, si está sincronizado, avisa al e-commerce (ver caja.service.ts::
// registrarIngresoManual). Un texto libre no lo manda y no toca inventario.
export interface ItemIngresoInput {
  nombre: string;
  cantidad: number;
  precioUnitario: number;
  productoId?: string;
  // Obligatoria si el producto queda en stock negativo.
  observacionInventario?: string;
  // De qué área es ESTE ítem — IngresoModal.tsx manda uno por línea (ya no un
  // solo moduloOrigenSlug para todo el ingreso); el backend rechaza el
  // registro si `items` viene no vacío y a algún ítem le falta (ver
  // registrarIngresoSchema en el backend). Acotado a las tres áreas que puede
  // tener un producto (ver ProductoConSentido.areaDefecto) — mismo tipo que
  // LineaIngreso.moduloOrigenSlug — aunque el backend acepta el enum completo
  // para otros llamados internos sin desglose por línea.
  moduloOrigenSlug?: "insumos" | "talleres" | "con_sentido";
}

// Igual que PagoInput pero sin `monto`: al corregir un movimiento ya existente
// el total no cambia, solo cómo se reparte entre los dos métodos.
// `moduloOrigenSlug` es independiente del método: corrige de qué área viene
// el ingreso (el backend la rechaza si el movimiento no es un ingreso).
export type EditarPagoInput = (
  | { metodoPago: "efectivo" | "banco" }
  | { metodoPago: "mixto"; montoEfectivo: number; montoBanco: number }
) & { moduloOrigenSlug?: ModuloOrigenSlug; referenciaBanco?: string };

export interface TurnoCaja {
  id: string;
  cajeroId: string;
  montoInicialEfectivo: string;
  montoInicialBanco: string;
  montoFinalDeclaradoEfectivo: string | null;
  montoFinalCalculadoEfectivo: string | null;
  diferenciaEfectivo: string | null;
  montoFinalCalculadoBanco: string | null;
  estado: "abierto" | "cerrado";
  abiertoEn: string;
  cerradoEn: string | null;
}

export interface Proveedor {
  id: string;
  nombre: string;
  contacto?: string | null;
  telefono?: string | null;
  email?: string | null;
  // Categorías de gasto a las que este proveedor está anclado (ver
  // caja.repository.ts::listProveedores). Vacío = sin anclar: aparece en
  // Registrar egreso sin importar la categoría elegida.
  categoria_ids: number[];
}

export interface MovimientoCaja {
  id: number;
  turno_id: string;
  tipo: "ingreso" | "egreso";
  modulo_origen_id: number | null;
  categoria_gasto_id: number | null;
  referencia_entidad: string | null;
  referencia_id: string | null;
  monto: string;
  // Si hubo descuento, estas dos vienen pobladas (si no, null): `monto` ya es
  // el valor real cobrado/sumado, estas son solo para mostrar el detalle.
  monto_sin_descuento: string | null;
  descuento_porcentaje: string | null;
  metodo_pago: MetodoPago;
  // true en LAS DOS líneas (efectivo + banco) de un pago mixto — nunca en un
  // pago puro. metodo_pago sigue siendo puro, esto es solo para mostrar
  // "Mixta · efectivo"/"Mixta · banco" en vez de solo el método.
  es_pago_mixto: boolean;
  // Últimos 4 del ID de la transferencia — solo en ingresos por banco
  // registrados desde que se empezó a exigir (los anteriores vienen null).
  referencia_banco?: string | null;
  motivo: string | null;
  usuario_id: string | null;
  created_at: string;
  modulo_origen_slug: string | null;
  categoria_gasto_nombre: string | null;
  proveedor_id?: string | null;
  proveedor_nombre?: string | null;
  // Quién registró el movimiento — no se captura en ningún modal (sale solo
  // de la sesión), se muestra en el comprobante como información extra.
  usuario_nombre?: string | null;
  // De la venta que originó este ingreso, si la hay — se genera solo al
  // cobrar, no al imprimir (ver migao.service.ts::cerrarOrden).
  numero_factura?: string | null;
  // "Bolsillo" (plata personal/del dueño): egreso del turno activo que NO
  // cuenta para su cuadre de efectivo/banco, solo resta del Acumulado
  // Total. Se muestra en morado en Movimientos del turno, y se excluye de
  // los desgloses por área/categoría (ver moduloOrigen.ts).
  es_bolsillo: boolean;
  // Pago de Bancolombia vinculado (verificación de transferencias); null si no tiene.
  banco_pagador?: string | null;
  banco_pago_monto?: string | number | null;
  banco_fecha_pago?: string | null;
  banco_cuenta?: string | null;
  banco_verificado_manual?: number | boolean | null;
  // Venta del e-commerce pagada con Wompi: id de la transacción ('' si no vino); null si no.
  banco_wompi?: string | null;
}

export interface IngresoPorArea {
  slug: string;
  nombre: string;
  total: number;
}

export interface ResumenTurno {
  turno: TurnoCaja;
  movimientos: MovimientoCaja[];
  saldos: { efectivo: number; banco: number; general: number };
  ingresosPorArea: IngresoPorArea[];
  ingresosEfectivo: number;
  egresosEfectivo: number;
  ingresosBanco: number;
  egresosBanco: number;
  verificacionBanco: { sinPago: number; sinVerificar: number };
}

export interface CategoriaGasto {
  id: number;
  nombre: string;
  activo: boolean;
  // Área por defecto de esta categoría (opcional) — normalmente una de
  // ModuloOrigenSlug, pero la categoría del módulo de Vales usa este mismo
  // campo con el slug fijo "vales" (no una "área" elegible desde el
  // selector) — ver caja.repository.ts::crearCategoriaGasto y
  // CategoriasPanel.tsx::esCategoriaVales. Por eso `string`, no ModuloOrigenSlug.
  modulo_origen_slug?: string | null;
  modulo_nombre?: string | null;
}

/** Egreso contra el ACUMULADO TOTAL histórico — no un turno ni un día. */
export interface EgresoAcumulado {
  id: string;
  monto: string;
  metodo_pago: "efectivo" | "banco";
  motivo: string;
  categoria_nombre: string;
  proveedor_nombre: string | null;
  usuario_nombre: string | null;
  created_at: string;
  // "acumulado" = registrado por "Egreso del acumulado" (caja_egresos_acumulado);
  // "bolsillo" = un egreso de Bolsillo (ver EgresoModal/BolsilloModal) — ambos
  // restan del mismo Acumulado Total, solo se distinguen para mostrarlos claro.
  origen: "acumulado" | "bolsillo";
}

export interface AcumuladoTotal {
  ingresosEfectivo: number;
  ingresosBanco: number;
  egresosEfectivo: number;
  egresosBanco: number;
  efectivo: number;
  banco: number;
  egresos: EgresoAcumulado[];
}

export interface DiaHistorialCaja {
  fecha: string;
  ingresos: number;
  egresos: number;
  neto: number;
  movimientos: number;
}

export interface ResetearCajaResultado {
  turnoCerrado: TurnoCaja | null;
  egresosBorrados: number;
}

// Ajustar historial de un día ya cerrado: agregar un movimiento retroactivo,
// o corregir uno existente. Exclusivo de Root/Super Root, ver
// general.caja.editar_movimiento.
export type AgregarMovimientoHistoricoInput =
  | {
      tipo: "ingreso";
      moduloOrigenSlug: ModuloOrigenSlug;
      monto: number;
      metodoPago: MetodoPago;
      motivo?: string;
      nota: string;
      confirmacion: "AJUSTAR HISTORIAL";
    }
  | {
      tipo: "egreso";
      categoriaGastoId: number;
      proveedorId?: string;
      moduloOrigenSlug?: ModuloOrigenSlug;
      monto: number;
      metodoPago: MetodoPago;
      motivo: string;
      nota: string;
      confirmacion: "AJUSTAR HISTORIAL";
    };

export interface EditarMovimientoHistoricoInput {
  monto?: number;
  metodoPago?: MetodoPago;
  motivo?: string;
  moduloOrigenSlug?: ModuloOrigenSlug;
  categoriaGastoId?: number;
  proveedorId?: string;
  nota: string;
  confirmacion: "AJUSTAR HISTORIAL";
}

// `datosAntes`/`datosDespues` son una foto cruda de la fila de movimientos_caja
// en el momento del ajuste (columnas snake_case de la tabla, sin los JOIN de
// módulo/categoría) — se muestran tal cual en el historial de cambios, no se
// tipan de forma estricta.
export interface EdicionHistorialCaja {
  id: number;
  movimientoId: number | null;
  fecha: string;
  accion: "creado" | "editado";
  datosAntes: Record<string, unknown> | null;
  datosDespues: Record<string, unknown>;
  nota: string;
  usuarioId: string;
  usuarioNombre: string | null;
  createdAt: string;
}

// Todo ingreso manual registrado desde Caja General genera su propia venta +
// factura con folio consecutivo (ver caja.service.ts::registrarIngresoManual)
// — a diferencia de un ingreso que ya viene de otro módulo (Migao, Con
// Sentido), que sigue solo como movimientos_caja sin pasar por acá.
export interface RegistrarIngresoResultado {
  movimientos: MovimientoCaja[];
  venta: { id: string };
  factura: { numero: string };
}

export interface FacturaVentaManual {
  numeroFactura: string;
  fecha: string;
  moduloOrigenSlug: string | null;
  usuarioNombre: string | null;
  // Lo que se escribió en "Motivo" al registrar el ingreso.
  motivo: string | null;
  items: { nombre: string; sku: string | null; cantidad: number; precioUnitario: number; subtotal: number }[];
  subtotal: number;
  descuentoPorcentaje: number;
  descuentoMonto: number;
  total: number;
  pagos: { metodoPago: string; monto: number; referencia: string | null }[];
}

export const cajaApi = {
  obtenerTurnoActual: () => apiFetch<TurnoCaja | null>("/caja/turno-actual"),
  abrirTurno: (montoInicialEfectivo?: number, montoInicialBanco?: number) =>
    apiFetch<TurnoCaja>("/caja/turnos", {
      method: "POST",
      body: { montoInicialEfectivo, montoInicialBanco },
    }),
  cerrarTurno: (turnoId: string, montoFinalDeclaradoEfectivo: number) =>
    apiFetch<TurnoCaja>(`/caja/turnos/${turnoId}/cerrar`, {
      method: "PATCH",
      body: { montoFinalDeclaradoEfectivo },
    }),
  obtenerResumenTurno: (turnoId: string) => apiFetch<ResumenTurno>(`/caja/turnos/${turnoId}/resumen`),
  // Todo ingreso registrado desde acá (sin referenciaEntidad: eso es exclusivo
  // de otros módulos llamando internamente) genera su propia venta+factura —
  // ver RegistrarIngresoResultado. `moduloOrigenSlug` top-level es opcional y
  // ya no lo manda IngresoModal.tsx (cada item en `items` trae el suyo) —
  // solo lo siguen usando otros llamados internos sin desglose por línea.
  registrarIngreso: (
    input: {
      moduloOrigenSlug?: ModuloOrigenSlug;
      motivo?: string;
      descuentoPorcentaje?: number;
      items?: ItemIngresoInput[];
    } & PagoInput,
  ) => apiFetch<RegistrarIngresoResultado>("/caja/ingresos", { method: "POST", body: input }),
  obtenerFacturaVenta: (ventaId: string) => apiFetch<FacturaVentaManual>(`/caja/ventas/${ventaId}/factura`),
  registrarEgreso: (
    input: {
      categoriaGastoId: number;
      motivo: string;
      proveedorId?: string;
      moduloOrigenSlug: ModuloOrigenSlug;
    } & PagoInput,
  ) => apiFetch<MovimientoCaja[]>("/caja/egresos", { method: "POST", body: input }),
  // Egreso contra el ACUMULADO TOTAL histórico — no un turno ni un día, y no
  // requiere turno abierto (a diferencia de registrarEgreso de arriba).
  registrarEgresoAcumulado: (input: {
    categoriaGastoId: number;
    motivo: string;
    proveedorId?: string;
    metodoPago: "efectivo" | "banco";
    monto: number;
  }) => apiFetch<EgresoAcumulado>("/caja/egresos-acumulado", { method: "POST", body: input }),
  obtenerAcumuladoTotal: () => apiFetch<AcumuladoTotal>("/caja/acumulado"),
  // "Bolsillo": egreso del turno activo que no afecta su cuadre de
  // efectivo/banco, solo el Acumulado Total — sin moduloOrigenSlug a
  // propósito (no aplica área). Exclusivo de Root/Super Root.
  registrarBolsillo: (
    input: {
      categoriaGastoId: number;
      motivo: string;
      proveedorId?: string;
    } & PagoInput,
  ) => apiFetch<MovimientoCaja[]>("/caja/bolsillo", { method: "POST", body: input }),
  listarProveedores: () => apiFetch<Proveedor[]>("/caja/proveedores"),
  // Solo id+nombre de quienes tienen rol "Cajero" — para "Entrega de turno
  // y caja" (varias personas comparten esa cuenta). No requiere el permiso
  // de administrar usuarios, a diferencia de usuariosApi.listar().
  listarCajeros: () => apiFetch<{ id: string; nombre: string }[]>("/caja/cajeros"),
  crearProveedor: (nombre: string, contacto?: string, telefono?: string, email?: string) =>
    apiFetch<Proveedor>("/caja/proveedores", {
      method: "POST",
      body: { nombre, contacto, telefono, email },
    }),
  actualizarProveedor: (id: string, nombre?: string, contacto?: string, telefono?: string, email?: string) =>
    apiFetch<Proveedor>(`/caja/proveedores/${id}`, {
      method: "PATCH",
      body: { nombre, contacto, telefono, email },
    }),
  desactivarProveedor: (id: string) =>
    apiFetch<Proveedor>(`/caja/proveedores/${id}`, {
      method: "DELETE",
    }),
  editarMetodoPagoMovimiento: (movimientoId: number | string, input: EditarPagoInput) =>
    apiFetch<MovimientoCaja[]>(`/caja/movimientos/${movimientoId}/metodo-pago`, {
      method: "PATCH",
      body: input,
    }),
  listarCategoriasGasto: () => apiFetch<CategoriaGasto[]>("/caja/categorias-gasto"),
  crearCategoriaGasto: (nombre: string, moduloOrigenSlug?: ModuloOrigenSlug) =>
    apiFetch<CategoriaGasto>("/caja/categorias-gasto", { method: "POST", body: { nombre, moduloOrigenSlug } }),
  // "vales" (fuera de ModuloOrigenSlug, no es una "área" elegible) solo lo
  // manda CategoriasPanel.tsx al editar la categoría del módulo de Vales,
  // para conservar ese anclaje — nunca se puede elegir a mano en el selector.
  actualizarCategoriaGasto: (id: number, nombre: string, moduloOrigenSlug?: ModuloOrigenSlug | "vales") =>
    apiFetch<CategoriaGasto>(`/caja/categorias-gasto/${id}`, {
      method: "PATCH",
      body: { nombre, moduloOrigenSlug },
    }),
  /** Desactiva (no borra físico) — la categoría "Vales" no se puede desactivar. */
  desactivarCategoriaGasto: (id: number) =>
    apiFetch<CategoriaGasto>(`/caja/categorias-gasto/${id}`, { method: "DELETE" }),
  listarProveedoresDeCategoria: (id: number) => apiFetch<string[]>(`/caja/categorias-gasto/${id}/proveedores`),
  /** Reemplazo completo del set de proveedores anclados a esta categoría. */
  anclarProveedoresACategoria: (id: number, proveedorIds: string[]) =>
    apiFetch<{ proveedorIds: string[] }>(`/caja/categorias-gasto/${id}/proveedores`, {
      method: "PUT",
      body: { proveedorIds },
    }),
  obtenerHistorialAnual: (anio: number) => apiFetch<DiaHistorialCaja[]>(`/caja/historial?anio=${anio}`),
  resetear: () =>
    apiFetch<ResetearCajaResultado>("/caja/reset", {
      method: "POST",
      body: { confirmacion: "REINICIAR CAJA" },
    }),
  listarTurnosPorFecha: (fecha: string) => apiFetch<TurnoCaja[]>(`/caja/turnos-por-fecha?fecha=${fecha}`),
  listarMovimientosPorFecha: (fecha: string) =>
    apiFetch<MovimientoCaja[]>(`/caja/movimientos-por-fecha?fecha=${fecha}`),
  // Borrados permanentes, exclusivos de Super Root: a diferencia de resetear(),
  // estos sí borran datos y no se pueden deshacer.
  borrarHistorialDia: (fecha: string) =>
    apiFetch<{ movimientosBorrados: number }>("/caja/historial/borrar-dia", {
      method: "POST",
      body: { fecha, confirmacion: "BORRAR HISTORIAL DEL DIA" },
    }),
  borrarTurno: (turnoId: string) =>
    apiFetch<{ movimientosBorrados: number }>(`/caja/turnos/${turnoId}`, {
      method: "DELETE",
      body: { confirmacion: "BORRAR TURNO" },
    }),
  agregarMovimientoHistorico: (fecha: string, input: AgregarMovimientoHistoricoInput) =>
    apiFetch<MovimientoCaja>(`/caja/historial/${fecha}/movimientos`, { method: "POST", body: input }),
  editarMovimientoHistorico: (movimientoId: number | string, input: EditarMovimientoHistoricoInput) =>
    apiFetch<MovimientoCaja>(`/caja/movimientos/${movimientoId}/historico`, { method: "PATCH", body: input }),
  listarEdicionesDelDia: (fecha: string) =>
    apiFetch<EdicionHistorialCaja[]>(`/caja/historial/${fecha}/ediciones`),
  // Anula una venta (Migao o Con Sentido) desde cualquier día del historial —
  // Root o Super Root. Nunca borra la venta de verdad, solo sus
  // pagos/movimientos de Caja (ver caja.service.ts::anularVenta).
  anularVenta: (movimientoId: number | string, nota: string) =>
    apiFetch<{ movimientosAnulados: number }>(`/caja/movimientos/${movimientoId}/anular-venta`, {
      method: "POST",
      body: { nota, confirmacion: "ANULAR VENTA" },
    }),
};
