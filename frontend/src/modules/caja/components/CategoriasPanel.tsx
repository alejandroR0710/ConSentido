import { useEffect, useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { cajaApi, type CategoriaGasto, type ModuloOrigenSlug, type Proveedor } from "../api";
import { MODULOS_ORIGEN } from "../moduloOrigen";

interface CategoriasPanelProps {
  onActualizar: () => void;
}

export function CategoriasPanel({ onActualizar }: CategoriasPanelProps) {
  const [categorias, setCategorias] = useState<CategoriaGasto[]>([]);
  const [proveedores, setProveedores] = useState<Proveedor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nuevaCategoria, setNuevaCategoria] = useState("");
  const [nuevaArea, setNuevaArea] = useState<ModuloOrigenSlug | "">("");
  const [proveedorIdsAnclados, setProveedorIdsAnclados] = useState<string[]>([]);
  const [editando, setEditando] = useState<number | null>(null);
  const [formularioAbierto, setFormularioAbierto] = useState(false);
  const [guardando, setGuardando] = useState(false);

  // La categoría del módulo de Vales está anclada a ese módulo (ver
  // caja.service.ts::MODULO_PROTEGIDO_VALES) — el nombre ya se puede editar
  // libre (spec 2026-12-08), pero el área no: nunca se ofrece "vales" como
  // opción del selector, así que se mantiene aparte del estado `nuevaArea`.
  const categoriaEditando = editando ? categorias.find((c) => c.id === editando) ?? null : null;
  const esCategoriaVales = categoriaEditando?.modulo_origen_slug === "vales";

  useEffect(() => {
    cargarCategorias();
    cajaApi.listarProveedores().then(setProveedores).catch(() => {});
  }, []);

  async function cargarCategorias() {
    try {
      setLoading(true);
      const datos = await cajaApi.listarCategoriasGasto();
      setCategorias(datos);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudieron cargar las categorías");
    } finally {
      setLoading(false);
    }
  }

  function cancelar() {
    setEditando(null);
    setNuevaCategoria("");
    setNuevaArea("");
    setProveedorIdsAnclados([]);
    setFormularioAbierto(false);
  }

  function alternarProveedorAnclado(id: string) {
    setProveedorIdsAnclados((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  }

  async function editar(c: CategoriaGasto) {
    setEditando(c.id);
    setNuevaCategoria(c.nombre);
    setNuevaArea(c.modulo_origen_slug !== "vales" ? ((c.modulo_origen_slug as ModuloOrigenSlug | null) ?? "") : "");
    setFormularioAbierto(true);
    try {
      setProveedorIdsAnclados(await cajaApi.listarProveedoresDeCategoria(c.id));
    } catch {
      setProveedorIdsAnclados([]);
    }
  }

  async function eliminar(id: number) {
    if (!confirm("¿Eliminar esta categoría?")) return;
    setError(null);
    try {
      await cajaApi.desactivarCategoriaGasto(id);
      if (id === editando) cancelar();
      await cargarCategorias();
      onActualizar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo eliminar la categoría");
    }
  }

  async function guardarCategoria() {
    if (!nuevaCategoria.trim()) return;
    setGuardando(true);
    setError(null);
    try {
      const categoria = editando
        ? await cajaApi.actualizarCategoriaGasto(
            editando,
            nuevaCategoria.trim(),
            esCategoriaVales ? "vales" : nuevaArea || undefined,
          )
        : await cajaApi.crearCategoriaGasto(nuevaCategoria.trim(), nuevaArea || undefined);
      await cajaApi.anclarProveedoresACategoria(categoria.id, proveedorIdsAnclados);
      cancelar();
      await cargarCategorias();
      onActualizar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo guardar la categoría");
    } finally {
      setGuardando(false);
    }
  }

  return (
    <div className="rounded-lg border border-brand-vanilla-dark p-3 dark:border-brand-green-700 sm:p-4">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-medium text-brand-green-700 dark:text-brand-vanilla sm:text-base">Categorías de Gasto</h3>
        <div className="flex items-center gap-2">
          {categorias.length > 0 && (
            <span className="text-xs text-brand-ink/50 dark:text-brand-vanilla/50">{categorias.length}</span>
          )}
          {!formularioAbierto && (
            <button
              onClick={() => setFormularioAbierto(true)}
              className="rounded-md bg-brand-green-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-brand-green-700"
            >
              + Agregar
            </button>
          )}
        </div>
      </div>

      {error && (
        <p className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-950/30 dark:text-red-400">{error}</p>
      )}

      {/* Formulario crear/editar */}
      {formularioAbierto && (
        <div
          className={`mb-4 rounded-md border p-3 ${
            editando
              ? "border-brand-green-600 bg-brand-green-50/50 dark:border-brand-green-500 dark:bg-brand-green-700/10"
              : "border-brand-vanilla-dark dark:border-brand-green-700"
          }`}
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-brand-green-700 dark:text-brand-vanilla">
              {editando ? "✎ Editando categoría" : "Nueva categoría"}
            </span>
            <button
              type="button"
              onClick={cancelar}
              className="text-xs text-brand-ink/60 underline hover:text-brand-ink dark:text-brand-vanilla/60 dark:hover:text-brand-vanilla"
            >
              Cancelar
            </button>
          </div>

          <label className="mb-1 block text-[11px] font-medium text-brand-ink/70 dark:text-brand-vanilla/70">Nombre *</label>
          <div className="mb-2 flex gap-2">
            <input
              autoFocus
              type="text"
              placeholder="Ej. Servicios públicos"
              value={nuevaCategoria}
              onChange={(e) => setNuevaCategoria(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && guardarCategoria()}
              className="flex-1 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1.5 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
            />
            <button
              onClick={guardarCategoria}
              disabled={guardando || !nuevaCategoria.trim()}
              className="shrink-0 rounded-md bg-brand-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-green-700 disabled:opacity-60"
            >
              {guardando ? "Guardando..." : editando ? "Guardar" : "Agregar"}
            </button>
          </div>

          <label className="mb-1 block text-[11px] font-medium text-brand-ink/70 dark:text-brand-vanilla/70">
            Área por defecto (opcional)
          </label>
          {esCategoriaVales ? (
            <p className="w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1.5 text-sm text-brand-ink/60 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla/60">
              🔒 Módulo de Vales (de uso interno, no se puede reasignar)
            </p>
          ) : (
            <select
              value={nuevaArea}
              onChange={(e) => setNuevaArea(e.target.value as ModuloOrigenSlug | "")}
              className="w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1.5 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
            >
              <option value="">Sin área específica</option>
              {MODULOS_ORIGEN.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.icon} {m.label}
                </option>
              ))}
            </select>
          )}
          <p className="mt-1 text-[11px] text-brand-ink/50 dark:text-brand-vanilla/50">
            Todo egreso de esta categoría cuenta para esa área en el Dashboard, salvo que el egreso mismo elija otra.
          </p>

          <label className="mb-1 mt-3 block text-[11px] font-medium text-brand-ink/70 dark:text-brand-vanilla/70">
            Proveedores de esta categoría (opcional)
          </label>
          {proveedores.length === 0 ? (
            <p className="text-[11px] text-brand-ink/50 dark:text-brand-vanilla/50">Sin proveedores registrados aún.</p>
          ) : (
            <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-brand-vanilla-dark bg-brand-vanilla p-2 dark:border-brand-green-700 dark:bg-brand-green-900">
              {proveedores.map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-sm text-brand-ink dark:text-brand-vanilla">
                  <input
                    type="checkbox"
                    checked={proveedorIdsAnclados.includes(p.id)}
                    onChange={() => alternarProveedorAnclado(p.id)}
                  />
                  {p.nombre}
                </label>
              ))}
            </div>
          )}
          <p className="mt-1 text-[11px] text-brand-ink/50 dark:text-brand-vanilla/50">
            En "Registrar egreso", al elegir esta categoría solo se muestran estos proveedores (más los que no están
            anclados a ninguna categoría).
          </p>
        </div>
      )}

      {/* Lista */}
      {loading ? (
        <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">Cargando...</p>
      ) : categorias.length === 0 ? (
        <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">Sin categorías aún.</p>
      ) : (
        <div className="space-y-1.5">
          {categorias.map((c) => (
            <div
              key={c.id}
              className={`flex items-center justify-between gap-2 rounded-md p-2 ${
                c.id === editando
                  ? "bg-brand-green-100 dark:bg-brand-green-700/40"
                  : "bg-brand-green-50 dark:bg-brand-green-700/20"
              }`}
            >
              <div className="min-w-0 truncate">
                <span className="text-sm font-medium text-brand-green-700 dark:text-brand-vanilla">{c.nombre}</span>
                {c.modulo_nombre && (
                  <span className="ml-2 text-[11px] text-brand-ink/50 dark:text-brand-vanilla/50">
                    · {c.modulo_nombre}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 gap-1">
                <button
                  onClick={() => editar(c)}
                  aria-label="Editar categoría"
                  title="Editar"
                  className="rounded-md border border-brand-green-700 px-2 py-1 text-xs text-brand-green-700 hover:bg-brand-green-100 dark:border-brand-vanilla dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
                >
                  ✎
                </button>
                {c.modulo_origen_slug !== "vales" && (
                  <button
                    onClick={() => eliminar(c.id)}
                    aria-label="Eliminar categoría"
                    title="Eliminar"
                    className="rounded-md border border-red-300 px-2 py-1 text-xs text-red-600 hover:bg-red-50 dark:border-red-600 dark:text-red-400 dark:hover:bg-red-950/30"
                  >
                    🗑
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
