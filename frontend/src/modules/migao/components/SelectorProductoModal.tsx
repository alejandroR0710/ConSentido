import { useRef, useState } from "react";
import { Modal } from "../../../shared/components/Modal";
import { formatMoney } from "../../../shared/format/money";
import { buscarProductos } from "../../../shared/format/buscarProducto";
import type { GrupoOpciones, Producto } from "../api";

interface SelectorProductoModalProps {
  productos: Producto[];
  onCerrar: () => void;
  onSeleccionar: (producto: Producto, cantidad: number, observaciones?: string, opcionesIds?: string[]) => void;
  agregandoId: string | null;
}

const DURACION_CONFIRMACION_MS = 900;

// Una "variante" guarda como mucho 1 opción elegida (es un radio, no un
// checkbox); una "adicional" puede guardar varias. Mismo Record para ambas
// por simplicidad, la UI decide cómo tocarlo según `grupo.tipo`.
type OpcionesPorGrupo = Record<string, string[]>;

function faltaElegirVariante(grupos: GrupoOpciones[], opciones: OpcionesPorGrupo): boolean {
  return grupos.some((g) => g.tipo === "variante" && (opciones[g.id] ?? []).length === 0);
}

function sumaRecargo(grupos: GrupoOpciones[], opciones: OpcionesPorGrupo): number {
  let total = 0;
  for (const g of grupos) {
    for (const opcionId of opciones[g.id] ?? []) {
      const opcion = g.opciones.find((o) => o.id === opcionId);
      if (opcion) total += Number(opcion.precioExtra);
    }
  }
  return total;
}

/**
 * Buscador de menú: tocar un producto abre un selector de cantidad en línea
 * (-/+  y "Agregar") en esa misma fila, para no tener que tocar N veces el
 * mismo producto cuando el mesero necesita más de 1 unidad. El checkbox de
 * observaciones es opcional y arranca destildado para no frenar el flujo
 * rápido cuando el pedido no necesita ninguna nota. Si el producto tiene
 * grupos de variantes/adicionales asignados (spec 2026-12-13), aparecen
 * justo encima: la variante es obligatoria (hay que elegir una, es la
 * versión del producto que se va a servir), la adicional es opcional y
 * puede marcarse más de una.
 */
export function SelectorProductoModal({ productos, onCerrar, onSeleccionar, agregandoId }: SelectorProductoModalProps) {
  const [busqueda, setBusqueda] = useState("");
  const [agregadoId, setAgregadoId] = useState<string | null>(null);
  const [eligiendo, setEligiendo] = useState<{
    producto: Producto;
    cantidad: number;
    conObservacion: boolean;
    observacion: string;
    opciones: OpcionesPorGrupo;
  } | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputBusquedaRef = useRef<HTMLInputElement | null>(null);

  // Por nombre o por categoría; sin reordenar, la lista va agrupada por categoría.
  const filtrados = buscarProductos(
    productos,
    busqueda,
    (p) => ({ nombre: [p.nombre], categorias: [p.categoria_nombre] }),
    false,
  );

  function abrirCantidad(p: Producto) {
    setEligiendo((actual) =>
      actual?.producto.id === p.id
        ? null
        : { producto: p, cantidad: 1, conObservacion: false, observacion: "", opciones: {} },
    );
  }

  function elegirVariante(grupoId: string, opcionId: string) {
    setEligiendo((actual) => (actual ? { ...actual, opciones: { ...actual.opciones, [grupoId]: [opcionId] } } : actual));
  }

  function alternarAdicional(grupoId: string, opcionId: string) {
    setEligiendo((actual) => {
      if (!actual) return actual;
      const actuales = actual.opciones[grupoId] ?? [];
      const nuevas = actuales.includes(opcionId) ? actuales.filter((id) => id !== opcionId) : [...actuales, opcionId];
      return { ...actual, opciones: { ...actual.opciones, [grupoId]: nuevas } };
    });
  }

  function confirmar() {
    if (!eligiendo) return;
    const { producto, cantidad, conObservacion, observacion, opciones } = eligiendo;
    if (faltaElegirVariante(producto.grupos_opciones, opciones)) return;
    const observacionFinal = conObservacion ? observacion.trim() : "";
    const opcionesIds = Object.values(opciones).flat();
    onSeleccionar(producto, cantidad, observacionFinal || undefined, opcionesIds.length > 0 ? opcionesIds : undefined);
    setEligiendo(null);
    setBusqueda("");
    // `autoFocus` solo actúa al montar el input, no en cada re-render — como el
    // modal se queda abierto entre un producto y otro, hay que reenfocar a mano
    // para que el mesero pueda seguir buscando el siguiente sin tocar el campo.
    // Se llama en el mismo gesto de tap del botón (no en un callback async),
    // que es lo que los navegadores de celular exigen para reabrir el teclado.
    inputBusquedaRef.current?.focus();
    // Confirmación visual inmediata ("✓ Agregado") aunque el guardado real (API
    // o borrador local) siga su curso aparte — el mesero necesita saber YA que
    // el toque registró, sin esperar la respuesta del servidor.
    setAgregadoId(producto.id);
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => setAgregadoId(null), DURACION_CONFIRMACION_MS);
  }

  return (
    <Modal titulo="Agregar producto" onCerrar={onCerrar}>
      <input
        ref={inputBusquedaRef}
        autoFocus
        value={busqueda}
        onChange={(e) => setBusqueda(e.target.value)}
        placeholder="Buscar producto..."
        className="mb-3 w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-3 py-3 text-base text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
      />

      {/* Alto fijo: que haya 1 resultado o 20 no debe cambiar el tamaño del popup
          (si no, el buscador "salta" cada vez que la búsqueda reduce la lista). */}
      <div className="h-[55vh] overflow-y-auto sm:h-96">
        {filtrados.length === 0 ? (
          <p className="py-6 text-center text-sm text-brand-ink/60 dark:text-brand-vanilla/60">
            Sin resultados para "{busqueda}".
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {filtrados.map((p, idx) => {
              const categoria = p.categoria_nombre ?? "Sin categoría";
              const cambioDeCategoria =
                idx === 0 || (filtrados[idx - 1].categoria_nombre ?? "Sin categoría") !== categoria;
              const recienAgregado = agregadoId === p.id;
              const eligiendoEste = eligiendo?.producto.id === p.id;
              return (
                <li key={p.id}>
                  {cambioDeCategoria && (
                    <div className="mb-1 mt-2 px-3 text-xs font-bold uppercase tracking-wide text-brand-green-700 first:mt-0 dark:text-brand-vanilla">
                      {categoria}
                    </div>
                  )}
                  {eligiendoEste ? (
                    <div className="flex flex-col gap-2 rounded-lg bg-brand-green-100 px-3 py-3 dark:bg-brand-green-700/50">
                      <div className="flex items-center justify-between">
                        <span className="text-base font-medium text-brand-ink dark:text-brand-vanilla">{p.nombre}</span>
                        <span className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">{formatMoney(p.precio)}</span>
                      </div>
                      {(p.sin_stock || p.bajo_stock) && (
                        <div
                          className={`self-start rounded-md px-2 py-1 text-xs font-semibold ${
                            p.sin_stock
                              ? "bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400"
                              : "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400"
                          }`}
                        >
                          <div>{p.sin_stock ? "⚠ Sin stock de insumo(s):" : "⚠ Stock bajo de insumo(s):"}</div>
                          {/* Un producto puede tener varios ingredientes en su
                              receta — se dice cuál específicamente es el
                              problema, no solo "sin stock" a secas (si no, el
                              mesero revisa el insumo equivocado). */}
                          {(p.ingredientes_limitantes ?? []).map((ing) => (
                            <div key={ing.nombre} className="font-normal">
                              {ing.nombre}: quedan {ing.stockUnidades} {ing.unidadMedida}
                            </div>
                          ))}
                        </div>
                      )}

                      {p.grupos_opciones.map((g) => (
                        <div key={g.id} className="flex flex-col gap-1">
                          <span className="text-xs font-semibold uppercase tracking-wide text-brand-green-700 dark:text-brand-vanilla">
                            {g.nombre} {g.tipo === "variante" && <span className="text-red-600">*</span>}
                          </span>
                          {/* Una fila por opción (no chips en línea) — en el
                              celular del mesero, botones pegados uno al lado
                              del otro son fáciles de tocar por error. */}
                          <div className="flex flex-col gap-1.5">
                            {g.opciones.map((o) => {
                              const seleccionada = (eligiendo.opciones[g.id] ?? []).includes(o.id);
                              const precioExtra = Number(o.precioExtra);
                              return (
                                <button
                                  key={o.id}
                                  type="button"
                                  onClick={() =>
                                    g.tipo === "variante" ? elegirVariante(g.id, o.id) : alternarAdicional(g.id, o.id)
                                  }
                                  className={`flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2.5 text-sm font-medium ${
                                    seleccionada
                                      ? "border-brand-green-700 bg-brand-green-700 text-brand-vanilla"
                                      : "border-brand-vanilla-dark bg-brand-vanilla text-brand-ink dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
                                  }`}
                                >
                                  <span>
                                    {o.nombre}
                                    {precioExtra > 0 && ` (+${formatMoney(precioExtra)})`}
                                  </span>
                                  {seleccionada && <span>✓</span>}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))}

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEligiendo({ ...eligiendo, cantidad: Math.max(1, eligiendo.cantidad - 1) })}
                          className="flex h-11 w-11 items-center justify-center rounded-md border border-brand-green-700 text-xl font-bold text-brand-green-700 dark:border-brand-vanilla dark:text-brand-vanilla"
                        >
                          −
                        </button>
                        <span className="w-10 text-center text-lg font-semibold text-brand-ink dark:text-brand-vanilla">
                          {eligiendo.cantidad}
                        </span>
                        <button
                          type="button"
                          onClick={() => setEligiendo({ ...eligiendo, cantidad: eligiendo.cantidad + 1 })}
                          className="flex h-11 w-11 items-center justify-center rounded-md border border-brand-green-700 text-xl font-bold text-brand-green-700 dark:border-brand-vanilla dark:text-brand-vanilla"
                        >
                          +
                        </button>
                        <button
                          type="button"
                          onClick={confirmar}
                          disabled={agregandoId === p.id || faltaElegirVariante(p.grupos_opciones, eligiendo.opciones)}
                          className="ml-auto flex-1 rounded-md bg-brand-green-700 px-3 py-2.5 text-sm font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
                        >
                          {agregandoId === p.id
                            ? "Agregando..."
                            : `Agregar · ${formatMoney((Number(p.precio) + sumaRecargo(p.grupos_opciones, eligiendo.opciones)) * eligiendo.cantidad)}`}
                        </button>
                      </div>
                      {faltaElegirVariante(p.grupos_opciones, eligiendo.opciones) && (
                        <p className="text-xs text-red-600">Elige una opción de cada variante antes de agregar.</p>
                      )}

                      <label className="flex items-center gap-2 text-sm text-brand-ink dark:text-brand-vanilla">
                        <input
                          type="checkbox"
                          checked={eligiendo.conObservacion}
                          onChange={(e) => setEligiendo({ ...eligiendo, conObservacion: e.target.checked })}
                          className="h-4 w-4"
                        />
                        Observaciones
                      </label>
                      {eligiendo.conObservacion && (
                        <textarea
                          autoFocus
                          value={eligiendo.observacion}
                          onChange={(e) => setEligiendo({ ...eligiendo, observacion: e.target.value })}
                          placeholder='Ej. "sin azúcar"'
                          rows={2}
                          className="w-full resize-none rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1.5 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
                        />
                      )}
                    </div>
                  ) : (
                    <button
                      onClick={() => abrirCantidad(p)}
                      disabled={agregandoId === p.id}
                      className={`flex w-full items-center justify-between rounded-lg px-3 py-3 text-left transition-colors disabled:opacity-60 ${
                        recienAgregado
                          ? "bg-brand-green-100 dark:bg-brand-green-700/50"
                          : "hover:bg-brand-green-50 dark:hover:bg-brand-green-700/30"
                      }`}
                    >
                      <span className="flex items-center gap-2 text-base font-medium text-brand-ink dark:text-brand-vanilla">
                        {p.nombre}
                        {p.sin_stock && (
                          <span
                            title={`Sin stock: ${(p.ingredientes_limitantes ?? []).map((i) => i.nombre).join(", ")}`}
                            aria-label="Sin stock del insumo"
                            className="h-2 w-2 shrink-0 rounded-full bg-red-500"
                          />
                        )}
                        {!p.sin_stock && p.bajo_stock && (
                          <span
                            title={`Stock bajo: ${(p.ingredientes_limitantes ?? []).map((i) => i.nombre).join(", ")}`}
                            aria-label="Stock bajo del insumo"
                            className="h-2 w-2 shrink-0 rounded-full bg-amber-500"
                          />
                        )}
                      </span>
                      <span
                        className={`text-sm ${
                          recienAgregado
                            ? "font-semibold text-brand-green-700 dark:text-brand-vanilla"
                            : "text-brand-ink/60 dark:text-brand-vanilla/60"
                        }`}
                      >
                        {recienAgregado ? "✓ Agregado" : formatMoney(p.precio)}
                      </span>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}
