export type TipoCobro = "mostrador" | "distancia";
export type EstadoCobro =
  | "confirmado"
  | "verificado_manual"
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
  pago: { id: number; pagador: string; fechaPago: string } | null;
  opciones: { id: number; pagador: string; fechaPago: string }[];
}

export interface EstadoVerificacion {
  activa: boolean;
  conexion: { ultimoLatido: string | null; ok: boolean };
  cobros: CobroVista[];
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
}
