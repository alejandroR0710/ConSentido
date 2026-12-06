/** Helpers de fecha compartidos por TareasPage y TableroPage (mismo look
 *  Hoy/Semana en las dos). Todo en 'YYYY-MM-DD', armado con el constructor de
 *  3 argumentos para quedar en hora LOCAL (nunca `new Date(iso)` a secas, que
 *  se interpreta como medianoche UTC y corre un día hacia atrás en Colombia). */

export function fechaISOHoy(): string {
  const hoy = new Date();
  return `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, "0")}-${String(hoy.getDate()).padStart(2, "0")}`;
}

export function aFecha(fechaISO: string): Date {
  const [anio, mes, dia] = fechaISO.split("-").map(Number);
  return new Date(anio, mes - 1, dia);
}

export function aISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function sumarDias(fechaISO: string, n: number): string {
  const d = aFecha(fechaISO);
  d.setDate(d.getDate() + n);
  return aISO(d);
}

/** Lunes de la semana que contiene `fechaISO` — mismo criterio (lunes=inicio
 *  de semana) que CalendarioTalleres.tsx/CajaHistorialPage.tsx. */
export function lunesDeLaSemana(fechaISO: string): string {
  const d = aFecha(fechaISO);
  const offset = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - offset);
  return aISO(d);
}

const DIA_CORTO = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

export function diasDeLaSemana(fechaISO: string): { iso: string; etiqueta: string }[] {
  const lunes = lunesDeLaSemana(fechaISO);
  return Array.from({ length: 7 }, (_, i) => {
    const iso = sumarDias(lunes, i);
    return { iso, etiqueta: DIA_CORTO[aFecha(iso).getDay()] };
  });
}

export function formatearFechaLarga(fechaISO: string): string {
  return aFecha(fechaISO).toLocaleDateString("es", { weekday: "long", day: "2-digit", month: "long" });
}
