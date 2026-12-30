export type TipoCobro = "mostrador" | "distancia";
export type EstadoCobro =
  | "confirmado"
  | "verificado_manual"
  | "wompi"
  | "esperando"
  | "ambiguo"
  | "sin_pago"
  | "sin_conexion";

export interface CobroVista {
  clave: string;
  movimientoIds: number[];
  monto: number;
  createdAt: string;
  tipo: TipoCobro;
  estado: EstadoCobro;
  usuarioId: string | null;
  pago: { id: number; pagador: string; fechaPago: string; monto: number } | null;
  opciones: { id: number; pagador: string; fechaPago: string }[];
  /** Venta del e-commerce pagada con Wompi: id de la transacción ('' si no vino); null si no. */
  wompi: string | null;
  /** Áreas del cobro, mesa (Migao), nota del cajero y quién lo registró. */
  detalle: { areas: string[]; mesa: string | null; motivo: string | null; usuario: string | null };
}

export interface EstadoVerificacion {
  activa: boolean;
  conexion: { ultimoLatido: string | null; ok: boolean };
  cobros: CobroVista[];
  /** Cobros con pago vinculado (o verificados a mano) de las últimas 24 h. */
  vinculados: CobroVista[];
  pagosSinVincular: {
    id: number;
    pagador: string;
    monto: number;
    saldo: number;
    cuenta: string;
    fechaPago: string;
  }[];
  noReconocidos: {
    gmailId: string;
    asunto: string;
    extracto: string;
    motivo: string;
    recibidoEn: string;
  }[];
  pendientes: PendienteVista[];
}

export type TipoPendiente = "caja_ingreso" | "migao_cerrar" | "migao_items" | "migao_abono" | "con_sentido_venta";
export type EstadoPendiente = "esperando" | "registrando" | "registrado" | "revisar" | "cancelado";

/** Cobro por banco guardado sin registrar, a la espera de la transferencia (ver pendientes.service.ts). */
export interface PendienteVista {
  id: number;
  tipo: TipoPendiente;
  referenciaId: string | null;
  montoBanco: number;
  creadoEn: string;
  estado: EstadoPendiente;
  usuarioId: string;
  usuarioNombre: string;
  error: string | null;
  opciones: { id: number; pagador: string; fechaPago: string }[];
  pago: { id: number; pagador: string; fechaPago: string } | null;
  etiqueta: string;
  payload: unknown;
  /** Orden de Migao (la propia o la de la parte); null en Caja y Con Sentido. */
  ordenId: string | null;
  /** Registrado con error (vincular/verificar a mano) cuyo cobro aún no tiene pago ni verificación. */
  sinVincular: boolean;
}

export interface PagoMismoMonto {
  id: number;
  pagador: string;
  fechaPago: string;
  cobroVinculado: { movimientoIds: number[]; etiqueta: string } | null;
}
