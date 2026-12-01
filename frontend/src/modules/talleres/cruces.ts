/**
 * Detecta si dos reservas de taller se cruzan en el calendario: mismo día y
 * algún minuto en común. Usan intervalos semiabiertos [horaInicio, horaFin) —
 * tocar los bordes (una termina justo cuando la otra empieza) NO cuenta como
 * cruce, igual que una agenda normal. Usado por el calendario (Tarea 9) y el
 * modal de nueva reserva (Tarea 10) para avisar de un choque de horario antes
 * de guardar.
 */
export function hayTraslape(
  a: { fecha: string; horaInicio: string; horaFin: string },
  b: { fecha: string; horaInicio: string; horaFin: string },
): boolean {
  if (a.fecha !== b.fecha) return false;
  return a.horaInicio < b.horaFin && b.horaInicio < a.horaFin;
}
