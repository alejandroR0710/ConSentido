import { Modal } from "../../../shared/components/Modal";

interface TareaDescripcionModalProps {
  titulo: string;
  descripcion: string;
  onCerrar: () => void;
}

/**
 * Vista de detalle de una tarea: solo la descripción completa, en letra más
 * grande y de tono bien oscuro para que sea fácil de leer (pedido explícito,
 * 2026-12-08 — la lista ya no la muestra en línea). El botón "Volver" regresa
 * a la lista, donde sigue estando la casilla para marcarla.
 */
export function TareaDescripcionModal({ titulo, descripcion, onCerrar }: TareaDescripcionModalProps) {
  return (
    <Modal titulo={titulo} onCerrar={onCerrar} maxWidth="sm:max-w-lg">
      <p className="whitespace-pre-wrap p-2 text-xl leading-relaxed text-brand-ink dark:text-brand-vanilla">
        {descripcion}
      </p>
      <button
        type="button"
        onClick={onCerrar}
        className="mt-5 w-full rounded-md border border-brand-vanilla-dark px-4 py-3 text-sm font-medium text-brand-ink dark:border-brand-green-700 dark:text-brand-vanilla"
      >
        ← Volver
      </button>
    </Modal>
  );
}
