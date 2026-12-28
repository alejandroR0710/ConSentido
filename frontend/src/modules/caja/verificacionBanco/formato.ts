export function formatoMonto(n: number): string {
  const [ent, dec] = n.toFixed(2).split(".");
  const miles = ent.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `$${miles}${dec === "00" ? "" : "," + dec}`;
}

export function formatoHora(iso: string): string {
  return new Date(iso).toLocaleTimeString("es-CO", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "America/Bogota",
  });
}

export function formatoFechaHora(iso: string): string {
  return new Date(iso).toLocaleString("es-CO", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "America/Bogota",
  });
}

const ROLES_VERIFICAR_BANCO = ["Root", "Super Root", "Cajero"];

export function puedeVerificarBanco(roles: string[] | undefined): boolean {
  return roles?.some((r) => ROLES_VERIFICAR_BANCO.includes(r)) ?? false;
}
