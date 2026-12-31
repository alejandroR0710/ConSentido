import { apiFetch } from "../../shared/api/client";

export interface AnalyticsMigao {
  pedidos: {
    cerradas: number;
    canceladas: number;
    comensales: number;
    clientesUnicos: number;
  };
  ganancias: {
    ingresos: number;
    // Desglose del mismo `ingresos` por método de pago (viene de los
    // movimientos reales de Caja General, ya con descuento aplicado).
    efectivo: number;
    banco: number;
    costos: number;
    ganancia: number;
    itemsVendidos: number;
  };
  meseros: {
    meseroId: string;
    meseroNombre: string;
    ordenes: number;
    totalVendido: number;
    tiempoPromedioMin: number | null;
    canceladas: number;
  }[];
  cocina: {
    itemsPreparados: number;
    tiempoPromedioMin: number | null;
  };
  entrega: {
    itemsEntregados: number;
    tiempoPromedioMin: number | null;
  };
  // Cuentas cerradas con pago "administrativo" — no cuentan en ganancias/
  // ingresos de arriba, se muestran aparte (ver Historial Administrativo).
  administrativo: {
    cuentas: number;
    total: number;
  };
}

export interface AnalyticsGeneral {
  resumenGeneral: {
    ingresos_totales: number;
    egresos_totales: number;
    saldo_neto: number;
  };
  porModulo: {
    modulo_id: number;
    modulo_nombre: string;
    ingresos: number;
    egresos: number;
    saldo_neto: number;
    // efectivo/banco: ingresos por método de pago.
    efectivo: number;
    banco: number;
    egresos_efectivo: number;
    egresos_banco: number;
  }[];
  // Movimientos de Bolsillo del rango — plata personal/del dueño, nunca
  // asociada a ningún área, así que no tiene modulo_nombre/modulo_id.
  bolsillo: {
    id: string;
    monto: number;
    metodo_pago: string;
    motivo: string;
    created_at: string;
    categoria_nombre: string;
    proveedor_nombre: string | null;
  }[];
}

export interface AnalyticsConSentido {
  ingresos: number;
  efectivo: number;
  banco: number;
  ventasCount: number;
  ventasPorCategoria: {
    categoria: string;
    cantidad: number;
    total: number;
  }[];
  productosTopVendidos: {
    productoNombre: string;
    cantidadVendida: number;
    ingresoTotal: number;
  }[];
  clientesFrecuentes: {
    clienteNombre: string;
    compras: number;
    totalGastado: number;
  }[];
}

export interface AnalyticsInsumos {
  ingresos: number;
  costos: number;
  ganancia: number;
  margenNeto: number;
  ventasCount: number;
  productosVendidos: {
    productoNombre: string;
    cantidadVendida: number;
    costo: number;
    precio: number;
    margen: number;
  }[];
}

// Talleres es deliberadamente más simple que Insumos: sin COGS/margen, sin
// top de productos, sin movimientos de inventario (ver backend analytics.types.ts).
export interface AnalyticsTalleres {
  ingresos: number;
  egresos: number;
  saldoNeto: number;
}

export interface AnalyticsPedidos {
  pedidosTotal: number;
  ingresoTotal: number;
  costoTotal: number;
  gananciaTotal: number;
  margenPromedio: number;
  porEstado: {
    estado: string;
    cantidad: number;
    ingresoEstimado: number;
  }[];
  proximas_entregas: any[];
}

// Step independiente de Bolsillo: el detalle completo del rango más los
// mismos montos ya agrupados por categoría y por proveedor (ver
// analytics.service.ts::obtenerAnalyticsBolsillo) — el frontend solo elige
// cuál de las dos agrupaciones mostrar, sin tener que calcularlas él mismo.
export interface AnalyticsBolsillo {
  total: number;
  detalle: {
    id: string;
    monto: number;
    metodo_pago: string;
    motivo: string;
    created_at: string;
    categoria_nombre: string;
    proveedor_nombre: string | null;
    usuario_nombre: string | null;
  }[];
  porCategoria: { etiqueta: string; cantidad: number; total: number }[];
  porProveedor: { etiqueta: string; cantidad: number; total: number }[];
}

export const analyticsApi = {
  obtenerGeneral: (desde: string, hasta: string) =>
    apiFetch<AnalyticsGeneral>(`/analytics/general?desde=${desde}&hasta=${hasta}`),
  obtenerMigao: (desde: string, hasta: string) =>
    apiFetch<AnalyticsMigao>(`/analytics/migao?desde=${desde}&hasta=${hasta}`),
  obtenerConSentido: (desde: string, hasta: string) =>
    apiFetch<AnalyticsConSentido>(`/analytics/con-sentido?desde=${desde}&hasta=${hasta}`),
  obtenerInsumos: (desde: string, hasta: string) =>
    apiFetch<AnalyticsInsumos>(`/analytics/insumos?desde=${desde}&hasta=${hasta}`),
  obtenerTalleres: (desde: string, hasta: string) =>
    apiFetch<AnalyticsTalleres>(`/analytics/talleres?desde=${desde}&hasta=${hasta}`),
  obtenerPedidos: (desde: string, hasta: string) =>
    apiFetch<AnalyticsPedidos>(`/analytics/pedidos?desde=${desde}&hasta=${hasta}`),
  obtenerBolsillo: (desde: string, hasta: string) =>
    apiFetch<AnalyticsBolsillo>(`/analytics/bolsillo?desde=${desde}&hasta=${hasta}`),
};

export interface Rol {
  id: number;
  nombre: string;
}

export interface Usuario {
  id: string;
  nombre: string;
  // Cada usuario tiene guardado uno u otro, nunca ambos (ver el CHECK en la
  // tabla usuarios) — el módulo de Usuarios elige cuál usar al crear/editar.
  email: string | null;
  numero_documento: string | null;
  // Un usuario puede tener varios roles a la vez (ej. Cajero + Mesero): sus
  // permisos/módulos son la unión de todos.
  roles: Rol[];
  activo: boolean;
  deleted_at: string | null;
  ultimo_login: string | null;
  created_at: string;
}

export type TipoIdentificador = "email" | "documento";

export const usuariosApi = {
  listar: () => apiFetch<Usuario[]>("/usuarios"),
  listarRoles: () => apiFetch<Rol[]>("/usuarios/roles"),
  crear: (input: {
    nombre: string;
    password: string;
    rolIds: number[];
    tipoIdentificador: TipoIdentificador;
    identificador: string;
  }) => apiFetch<Usuario>("/usuarios", { method: "POST", body: input }),
  editar: (
    id: string,
    input: {
      nombre?: string;
      password?: string;
      rolIds?: number[];
      activo?: boolean;
      tipoIdentificador?: TipoIdentificador;
      identificador?: string;
    },
  ) => apiFetch<Usuario>(`/usuarios/${id}`, { method: "PATCH", body: input }),
  eliminar: (id: string) =>
    apiFetch<{ eliminado: boolean; tipo: "fisico" | "suave" }>(`/usuarios/${id}`, { method: "DELETE" }),
};
