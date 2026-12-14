import { useState } from "react";
import { MoneyInput } from "../../../shared/components/MoneyInput";
import { formatMoney } from "../../../shared/format/money";
import type { GrupoOpciones } from "../api";

interface FilaOpcionNueva {
  nombre: string;
  precioExtra: number;
}

interface NuevoGrupoForm {
  nombre: string;
  tipo: "variante" | "adicional";
  opciones: FilaOpcionNueva[];
}

function formularioVacio(): NuevoGrupoForm {
  return { nombre: "", tipo: "variante", opciones: [{ nombre: "", precioExtra: 0 }] };
}

type InputGrupo = { nombre: string; tipo: "variante" | "adicional"; opciones: FilaOpcionNueva[] };

interface SelectorGruposOpcionesProps {
  catalogo: GrupoOpciones[];
  value: string[];
  onChange: (grupoIds: string[]) => void;
  onCrearGrupo: (input: InputGrupo) => Promise<void>;
  // Agregar una opción nueva a un grupo ya existente, corregir un nombre,
  // etc. — reemplaza nombre + opciones completas, igual que crearlo.
  onEditarGrupo: (id: string, input: InputGrupo) => Promise<void>;
  creando: boolean;
}

/**
 * Qué grupos de variantes/adicionales (ej. "Sabores de helado") aplican a
 * este producto — se eligen del catálogo reutilizable con checkboxes, se
 * crea uno nuevo ahí mismo, o se edita uno ya existente (ej. agregarle un
 * sabor nuevo más adelante). Se guarda al tiro en el catálogo, no al guardar
 * el producto, para poder reutilizarlo de inmediato en otro producto. Mismo
 * criterio que SelectorIngredientes: el producto solo guarda la LISTA de
 * grupos asignados, nunca copia sus opciones.
 */
export function SelectorGruposOpciones({ catalogo, value, onChange, onCrearGrupo, onEditarGrupo, creando }: SelectorGruposOpcionesProps) {
  const [creandoNuevo, setCreandoNuevo] = useState(false);
  const [editandoId, setEditandoId] = useState<string | null>(null);
  const [form, setForm] = useState<NuevoGrupoForm>(formularioVacio());
  const [error, setError] = useState<string | null>(null);

  function alternar(grupoId: string) {
    onChange(value.includes(grupoId) ? value.filter((id) => id !== grupoId) : [...value, grupoId]);
  }

  function comenzarEdicion(g: GrupoOpciones) {
    setForm({ nombre: g.nombre, tipo: g.tipo, opciones: g.opciones.map((o) => ({ nombre: o.nombre, precioExtra: Number(o.precioExtra) })) });
    setEditandoId(g.id);
    setCreandoNuevo(true);
    setError(null);
  }

  function cancelar() {
    setCreandoNuevo(false);
    setEditandoId(null);
    setForm(formularioVacio());
    setError(null);
  }

  function actualizarOpcion(idx: number, cambios: Partial<FilaOpcionNueva>) {
    setForm((f) => ({ ...f, opciones: f.opciones.map((o, i) => (i === idx ? { ...o, ...cambios } : o)) }));
  }

  function agregarFilaOpcion() {
    setForm((f) => ({ ...f, opciones: [...f.opciones, { nombre: "", precioExtra: 0 }] }));
  }

  function quitarFilaOpcion(idx: number) {
    setForm((f) => ({ ...f, opciones: f.opciones.filter((_, i) => i !== idx) }));
  }

  async function confirmarGrupo() {
    const opcionesValidas = form.opciones.filter((o) => o.nombre.trim());
    if (!form.nombre.trim() || opcionesValidas.length === 0) return;
    setError(null);
    try {
      const input = { nombre: form.nombre.trim(), tipo: form.tipo, opciones: opcionesValidas };
      if (editandoId) await onEditarGrupo(editandoId, input);
      else await onCrearGrupo(input);
      cancelar();
    } catch {
      setError(editandoId ? "No se pudo editar el grupo" : "No se pudo crear el grupo");
    }
  }

  return (
    <div className="mb-4">
      <label className="mb-1 block text-xs font-medium">Variantes y adicionales (opcional)</label>
      <p className="mb-2 text-[11px] text-brand-ink/50 dark:text-brand-vanilla/50">
        "Variante" = el mesero elige una opción del mismo producto (ej. sabor), sin cambiar el precio. "Adicional" =
        algo que se suma aparte, con su propio costo (ej. una porción de queso).
      </p>

      {catalogo.length === 0 ? (
        <p className="text-xs text-brand-ink/50 dark:text-brand-vanilla/50">Todavía no hay grupos en el catálogo.</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {catalogo.map((g) => (
            <div
              key={g.id}
              className="flex items-start gap-2 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1.5 text-sm text-brand-ink dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
            >
              <label className="flex flex-1 items-start gap-2">
                <input type="checkbox" checked={value.includes(g.id)} onChange={() => alternar(g.id)} className="mt-0.5 h-4 w-4" />
                <span>
                  <span className="font-medium">{g.nombre}</span>{" "}
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                      g.tipo === "variante"
                        ? "bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300"
                        : "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
                    }`}
                  >
                    {g.tipo === "variante" ? "Variante" : "Adicional"}
                  </span>
                  <span className="block text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
                    {g.opciones
                      .map((o) => (g.tipo === "adicional" && Number(o.precioExtra) > 0 ? `${o.nombre} (+${formatMoney(o.precioExtra)})` : o.nombre))
                      .join(", ")}
                  </span>
                </span>
              </label>
              <button
                type="button"
                onClick={() => comenzarEdicion(g)}
                aria-label={`Editar ${g.nombre}`}
                title="Editar grupo"
                className="shrink-0 rounded-md px-1.5 py-1 text-xs text-brand-ink/60 hover:bg-brand-green-50 dark:text-brand-vanilla/60 dark:hover:bg-brand-green-700/40"
              >
                ✎
              </button>
            </div>
          ))}
        </div>
      )}

      {creandoNuevo ? (
        <div className="mt-2 rounded-md border border-brand-green-600 bg-brand-green-50/50 p-2 dark:border-brand-green-500 dark:bg-brand-green-700/10">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-brand-green-700 dark:text-brand-vanilla">
            {editandoId ? "✎ Editando grupo" : "Nuevo grupo"}
          </p>
          <input
            autoFocus
            value={form.nombre}
            onChange={(e) => setForm((f) => ({ ...f, nombre: e.target.value }))}
            placeholder='Nombre del grupo, ej. "Sabores de helado"'
            className="mb-2 w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1.5 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
          />
          <div className="mb-2 flex gap-3 text-sm">
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                checked={form.tipo === "variante"}
                onChange={() =>
                  // Al pasar a variante se limpia el precio de las opciones —
                  // si no, el servidor seguiría sumando un recargo aunque la
                  // etiqueta ya diga "sin costo extra".
                  setForm((f) => ({ ...f, tipo: "variante", opciones: f.opciones.map((o) => ({ ...o, precioExtra: 0 })) }))
                }
              />
              Variante (sin costo extra)
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                checked={form.tipo === "adicional"}
                onChange={() => setForm((f) => ({ ...f, tipo: "adicional" }))}
              />
              Adicional (con costo)
            </label>
          </div>

          <div className="flex flex-col gap-1.5">
            {form.opciones.map((o, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <input
                  value={o.nombre}
                  onChange={(e) => actualizarOpcion(idx, { nombre: e.target.value })}
                  placeholder="Nombre de la opción"
                  className="flex-1 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1.5 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
                />
                {form.tipo === "adicional" && (
                  <MoneyInput
                    value={o.precioExtra}
                    onChange={(v) => actualizarOpcion(idx, { precioExtra: v })}
                    className="w-28 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1.5 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
                  />
                )}
                <button
                  type="button"
                  onClick={() => quitarFilaOpcion(idx)}
                  aria-label="Quitar opción"
                  className="shrink-0 rounded-md border border-brand-vanilla-dark px-2 py-1.5 text-xs text-brand-ink/60 hover:bg-red-50 hover:text-red-600 dark:border-brand-green-700 dark:text-brand-vanilla/60"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={agregarFilaOpcion}
            className="mt-2 rounded-md border border-brand-green-700 px-2 py-1 text-xs text-brand-green-700 hover:bg-brand-green-50 dark:border-brand-vanilla dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
          >
            + Agregar opción
          </button>

          {error && <p className="mt-2 text-xs text-red-600">{error}</p>}

          <div className="mt-3 flex gap-2">
            <button type="button" onClick={cancelar} className="flex-1 rounded-md border border-brand-vanilla-dark px-3 py-1.5 text-xs dark:border-brand-green-700">
              Cancelar
            </button>
            <button
              type="button"
              onClick={confirmarGrupo}
              disabled={creando || !form.nombre.trim() || form.opciones.every((o) => !o.nombre.trim())}
              className="flex-1 rounded-md bg-brand-green-700 px-3 py-1.5 text-xs font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
            >
              {creando ? "Guardando..." : editandoId ? "Guardar cambios" : "Crear grupo"}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setCreandoNuevo(true)}
          className="mt-2 rounded-md border border-brand-green-700 px-2 py-1 text-xs text-brand-green-700 hover:bg-brand-green-50 dark:border-brand-vanilla dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
        >
          + Crear grupo nuevo
        </button>
      )}
    </div>
  );
}
