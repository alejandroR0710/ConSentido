import { configBancolombia } from "./config";

const LAPSO_MS = 4000;

/** Una sola llamada en vuelo y no más de una cada 4 s (dentro del lapso devuelve la promesa anterior). */
export function crearLlamador(
  llamar: () => Promise<void>,
  ahora: () => number = Date.now,
): () => Promise<void> {
  let ultima: Promise<void> | null = null;
  let inicio = 0;
  let enVuelo = false;
  return () => {
    const t = ahora();
    if (ultima && (enVuelo || t - inicio <= LAPSO_MS)) return ultima;
    inicio = t;
    enVuelo = true;
    const p = llamar();
    ultima = p;
    p.then(
      () => { if (ultima === p) enVuelo = false; },
      () => { if (ultima === p) enVuelo = false; },
    );
    return p;
  };
}

async function pedirRevision(): Promise<void> {
  const { scriptUrl, scriptToken } = configBancolombia();
  if (!scriptUrl || !scriptToken) return;
  try {
    const r = await fetch(scriptUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: scriptToken }),
      redirect: "follow",
      signal: AbortSignal.timeout(20000),
    });
    const j = (await r.json().catch(() => null)) as { ok?: boolean } | null;
    if (!j?.ok) console.warn("[verificacion_banco] el script de Gmail no confirmó la revisión", r.status, j);
  } catch (err) {
    console.error("[verificacion_banco] no se pudo avisar al script de Gmail", err);
  }
}

/** Pide al Apps Script revisar Gmail ya. Nunca lanza: si falla, el estado mostrará sin_conexion. */
export const revisarGmailAhora = crearLlamador(pedirRevision);
