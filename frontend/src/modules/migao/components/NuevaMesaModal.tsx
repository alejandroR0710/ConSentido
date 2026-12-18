import { useState } from "react";
import { Modal } from "../../../shared/components/Modal";

interface NuevaMesaModalProps {
  onCerrar: () => void;
  onGuardar: (numero: string, capacidad: number, administrativa: boolean, esDomicilio: boolean) => Promise<void>;
}

/** Crea una mesa con un rectángulo por defecto en el área activa — Root la
 *  arrastra a su lugar y la redimensiona después, directo en el plano. */
export function NuevaMesaModal({ onCerrar, onGuardar }: NuevaMesaModalProps) {
  const [numero, setNumero] = useState("");
  const [capacidad, setCapacidad] = useState("4");
  const [administrativa, setAdministrativa] = useState(false);
  const [esDomicilio, setEsDomicilio] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function guardar() {
    if (!numero.trim()) return;
    setGuardando(true);
    setError(null);
    try {
      await onGuardar(numero.trim(), Number(capacidad) || 4, administrativa, esDomicilio);
      onCerrar();
    } catch {
      setError("No se pudo crear la mesa");
    } finally {
      setGuardando(false);
    }
  }

  return (
    <Modal titulo="Nueva mesa" onCerrar={onCerrar}>
      <label className="mb-1 block text-xs font-medium">Número o nombre de mesa</label>
      <input
        autoFocus
        maxLength={10}
        value={numero}
        onChange={(e) => setNumero(e.target.value)}
        className="mb-4 w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-3 py-2 text-lg text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
        placeholder='Ej. "7" o "Terraza"'
      />

      <label className="mb-1 block text-xs font-medium">Capacidad (comensales)</label>
      <input
        inputMode="numeric"
        value={capacidad}
        onChange={(e) => setCapacidad(e.target.value.replace(/\D/g, ""))}
        className="mb-4 w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-3 py-2 text-lg text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
      />

      <label className="mb-2 flex items-center gap-2 text-sm text-brand-ink dark:text-brand-vanilla">
        <input type="checkbox" checked={administrativa} onChange={(e) => setAdministrativa(e.target.checked)} />
        Mesa administrativa (solo Root/Super Root pueden abrir o mover una cuenta hacia ella)
      </label>

      <label className="mb-4 flex items-center gap-2 text-sm text-brand-ink dark:text-brand-vanilla">
        <input type="checkbox" checked={esDomicilio} onChange={(e) => setEsDomicilio(e.target.checked)} />
        Mesa para domicilios (al cobrarse no se cierra sola — queda pendiente de confirmar la entrega)
      </label>

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}

      <button
        onClick={guardar}
        disabled={guardando || !numero.trim()}
        className="w-full rounded-md bg-brand-green-700 px-4 py-3 font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
      >
        {guardando ? "Creando..." : "Crear mesa"}
      </button>
    </Modal>
  );
}
