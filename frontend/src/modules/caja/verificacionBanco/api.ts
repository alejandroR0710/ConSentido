import { apiFetch } from "../../../shared/api/client";
import type { EstadoVerificacion } from "./tipos";

const BASE = "/caja/verificacion-banco";

export const obtenerEstado = () => apiFetch<EstadoVerificacion>(`${BASE}/estado`);

export const revisarAhora = () => apiFetch<EstadoVerificacion>(`${BASE}/revisar`, { method: "POST" });

export const vincular = (pagoId: number, movimientoIds: number[]) =>
  apiFetch<unknown>(`${BASE}/vincular`, { method: "POST", body: { pagoId, movimientoIds } });

export const desvincular = (movimientoId: number) =>
  apiFetch<unknown>(`${BASE}/desvincular`, { method: "POST", body: { movimientoId } });

export const verificarManual = (movimientoId: number, motivo: string) =>
  apiFetch<unknown>(`${BASE}/manual`, { method: "POST", body: { movimientoId, motivo } });

export const descartarPago = (pagoId: number, motivo: string) =>
  apiFetch<unknown>(`${BASE}/descartar`, { method: "POST", body: { pagoId, motivo } });
