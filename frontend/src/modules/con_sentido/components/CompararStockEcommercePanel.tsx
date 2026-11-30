import { useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { conSentidoApi } from "../api";

type Diferencia = { id: string; nombre: string; sku: string | null; stockPos: number; stockEcommerce: number | null };

// Pull a demanda contra el e-commerce (a diferencia del aviso automático de
// cada venta, que una vez el POS llega a 0 deja de avisar — ver
// con_sentido.service.ts::compararStockEcommerce): detecta un desajuste ya
// existente sin esperar la próxima venta. "Corregir" reutiliza el PATCH de
// productos que ya le avisa el ajuste al e-commerce (con_sentido.service.ts::editarProducto).
export function CompararStockEcommercePanel() {
  const [estado, setEstado] = useState<"inicial" | "cargando" | "listo" | "error">("inicial");
  const [error, setError] = useState<string | null>(null);
  const [revisados, setRevisados] = useState(0);
  const [diferencias, setDiferencias] = useState<Diferencia[]>([]);
  const [corrigiendoId, setCorrigiendoId] = useState<string | null>(null);

  async function comparar() {
    setEstado("cargando");
    setError(null);
    try {
      const resultado = await conSentidoApi.compararStockEcommerce();
      setRevisados(resultado.revisados);
      setDiferencias(resultado.diferencias);
      setEstado("listo");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo comparar con el e-commerce");
      setEstado("error");
    }
  }

  async function corregir(dif: Diferencia) {
    if (dif.stockEcommerce === null) return;
    setCorrigiendoId(dif.id);
    try {
      await conSentidoApi.editarProducto(dif.id, { stock: dif.stockEcommerce });
      setDiferencias((prev) => prev.filter((d) => d.id !== dif.id));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo corregir el stock");
    } finally {
      setCorrigiendoId(null);
    }
  }

  return (
    <div className="rounded-lg border border-brand-vanilla-dark p-3 dark:border-brand-green-700 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium text-brand-green-700 dark:text-brand-vanilla sm:text-base">
            Comparar con el e-commerce
          </h3>
          <p className="text-[11px] text-brand-ink/50 dark:text-brand-vanilla/50">
            Pregunta en el momento el stock real de cada producto en consentidovelas.com — útil cuando una venta ya no
            avisó allá (el POS no vuelve a avisar una vez un producto llega a 0).
          </p>
        </div>
        <button
          onClick={comparar}
          disabled={estado === "cargando"}
          className="shrink-0 rounded-md bg-brand-green-700 px-3 py-1.5 text-xs font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
        >
          {estado === "cargando" ? "Comparando..." : "🔄 Comparar"}
        </button>
      </div>

      {error && (
        <p className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-950/30 dark:text-red-400">{error}</p>
      )}

      {estado === "listo" &&
        (diferencias.length === 0 ? (
          <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">
            Revisados {revisados} productos sincronizados — todos cuadran con el e-commerce.
          </p>
        ) : (
          <div className="space-y-1.5">
            <p className="text-[11px] text-brand-ink/50 dark:text-brand-vanilla/50">
              {diferencias.length} de {revisados} no cuadran:
            </p>
            {diferencias.map((d) => (
              <div
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-red-50 p-2 dark:bg-red-950/20"
              >
                <div className="min-w-0">
                  <span className="truncate text-sm font-medium text-brand-ink dark:text-brand-vanilla">{d.nombre}</span>
                  {d.sku && <span className="ml-2 text-xs text-brand-ink/50 dark:text-brand-vanilla/50">{d.sku}</span>}
                </div>
                <div className="flex shrink-0 items-center gap-3 text-xs">
                  <span className="text-brand-ink/70 dark:text-brand-vanilla/70">
                    POS: <strong>{d.stockPos}</strong>
                  </span>
                  <span className="text-brand-ink/70 dark:text-brand-vanilla/70">
                    E-commerce: <strong>{d.stockEcommerce ?? "no encontrado"}</strong>
                  </span>
                  {d.stockEcommerce !== null && (
                    <button
                      onClick={() => corregir(d)}
                      disabled={corrigiendoId === d.id}
                      className="rounded-md bg-brand-green-700 px-2 py-1 font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
                    >
                      {corrigiendoId === d.id ? "..." : "Corregir en el POS"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        ))}
    </div>
  );
}
