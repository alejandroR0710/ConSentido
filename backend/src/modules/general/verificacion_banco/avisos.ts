import { enviarATodosDeRol, PayloadNotificacion } from "../notificaciones/notificaciones.service";
import * as repo from "./verificacion_banco.repository";

// Avisos push de la verificación de transferencias (los usan el emparejamiento y los cobros pendientes).

export const ZONA = "America/Bogota";
export const ROLES_TODOS = ["Root", "Super Root", "Cajero"];
export const ROLES_ADMIN = ["Root", "Super Root"];

export const pesos = (n: number) => "$" + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
export const hora = (d: Date) =>
  new Intl.DateTimeFormat("es-CO", { timeZone: ZONA, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

export function nombreCorto(n: string): string {
  const t = n.trim().split(/\s+/);
  return t.length >= 3 ? `${t[0]} ${t[2]}` : n.trim();
}

export async function avisar(roles: string[], payload: PayloadNotificacion): Promise<void> {
  for (const rol of roles) {
    try {
      await enviarATodosDeRol(rol, payload);
    } catch (err) {
      console.error("[verificacion_banco] push falló", rol, err);
    }
  }
}

/** Aviso de verificación manual (verificar a mano un cobro o aprobar a mano un pendiente). */
export async function avisarVerificacionManual(
  clave: string,
  usuario: string,
  monto: number,
  motivo: string,
): Promise<void> {
  if (!(await repo.marcarAlerta(`manual:${clave}`))) return;
  await avisar(ROLES_ADMIN, { titulo: "✋ Cobro verificado a mano", cuerpo: `${usuario} verificó ${pesos(monto)}: ${motivo}` });
}
