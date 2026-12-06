import { useEffect, useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { Modal } from "../../../shared/components/Modal";
import type { Rol, Usuario } from "../../general/api";
import {
  crearPlantilla,
  editarPlantilla,
  editarSoloEstaFecha,
  obtenerPlantilla,
  type PlantillaTarea,
} from "../api";

interface TareaFormModalProps {
  /** null = crear una tarea nueva para `fecha`; con valor = editar esa plantilla existente. */
  plantillaId: string | null;
  /** Día desde donde se abrió: precarga `fechaUnica` al crear, y es la fecha
   *  de referencia para "solo esta fecha" al editar una plantilla semanal. */
  fecha: string;
  roles: Rol[];
  usuarios: Usuario[];
  onCerrar: () => void;
  onGuardado: () => Promise<void> | void;
}

const DIAS_SEMANA: { valor: number; etiqueta: string }[] = [
  { valor: 1, etiqueta: "Lun" },
  { valor: 2, etiqueta: "Mar" },
  { valor: 3, etiqueta: "Mié" },
  { valor: 4, etiqueta: "Jue" },
  { valor: 5, etiqueta: "Vie" },
  { valor: 6, etiqueta: "Sáb" },
  { valor: 7, etiqueta: "Dom" },
];

/** 1=lunes..7=domingo, igual que `diasSemana` — para precargar el día de
 *  semana de `fecha` al crear una tarea "se repite cada semana". */
function diaDeLaSemana(fechaISO: string): number {
  const [anio, mes, dia] = fechaISO.split("-").map(Number);
  const js = new Date(anio, mes - 1, dia).getDay(); // 0=domingo..6=sábado
  return js === 0 ? 7 : js;
}

const campoClase =
  "w-full rounded-lg border border-brand-vanilla-dark bg-brand-vanilla px-3 py-2.5 text-sm text-brand-ink outline-none transition focus:border-brand-green-600 focus:ring-2 focus:ring-brand-green-600/20 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla";
const etiquetaClase = "mb-1 block text-xs font-medium text-brand-ink/80 dark:text-brand-vanilla/80";
const seccionClase =
  "mb-3 rounded-xl border border-brand-green-100 bg-brand-green-50/60 p-3 dark:border-brand-green-700/50 dark:bg-brand-green-700/10";
const tituloSeccionClase =
  "mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-brand-green-700 dark:text-brand-vanilla/70";

function claseOpcion(activa: boolean): string {
  return activa
    ? "rounded-md border border-brand-green-600 bg-brand-green-50 px-3 py-1.5 text-xs font-medium text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla"
    : "rounded-md border border-brand-vanilla-dark px-3 py-1.5 text-xs font-medium text-brand-ink/70 dark:border-brand-green-700 dark:text-brand-vanilla/70";
}

/**
 * Agregar una tarea nueva para `fecha`, o editar una existente. En creación
 * se puede elegir varios usuarios a la vez (crea una plantilla igual para
 * cada uno, como ya hacía `PlantillaForm`). En edición, si la plantilla es
 * semanal (recurrente), se pregunta "aplicar a: solo esta fecha / esta y las
 * próximas" antes de guardar — "esta y las próximas" edita la serie completa
 * (`PATCH /plantillas/:id`); "solo esta fecha" no toca la serie, crea una
 * excepción + una plantilla única aparte (`PATCH /plantillas/:id/ocurrencia`).
 * Una plantilla 'unica' no tiene ese dilema: editar es editar directo.
 */
export function TareaFormModal({ plantillaId, fecha, roles, usuarios, onCerrar, onGuardado }: TareaFormModalProps) {
  const esEdicion = plantillaId !== null;
  const [cargando, setCargando] = useState(esEdicion);
  const [plantillaOriginal, setPlantillaOriginal] = useState<PlantillaTarea | null>(null);

  const [titulo, setTitulo] = useState("");
  const [descripcion, setDescripcion] = useState("");
  const [destino, setDestino] = useState<"rol" | "usuario">("rol");
  const [rolId, setRolId] = useState<number | "">("");
  // En creación se puede elegir varios usuarios a la vez; en edición el
  // destino es un único usuario (o se deja como estaba).
  const [usuarioIds, setUsuarioIds] = useState<string[]>([]);
  const [tipoRecurrencia, setTipoRecurrencia] = useState<"semanal" | "unica">("unica");
  const [diasSemana, setDiasSemana] = useState<number[]>([]);
  const [aplicarA, setAplicarA] = useState<"solo_esta" | "esta_y_futuras">("esta_y_futuras");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!esEdicion || !plantillaId) return;
    obtenerPlantilla(plantillaId)
      .then((p) => {
        setPlantillaOriginal(p);
        setTitulo(p.titulo);
        setDescripcion(p.descripcion ?? "");
        setDestino(p.rolId !== null ? "rol" : "usuario");
        setRolId(p.rolId ?? "");
        setUsuarioIds(p.usuarioId ? [p.usuarioId] : []);
        setTipoRecurrencia(p.tipoRecurrencia);
        setDiasSemana(p.diasSemana ?? []);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "No se pudo cargar la tarea"))
      .finally(() => setCargando(false));
  }, [esEdicion, plantillaId]);

  const usuariosAsignables = usuarios.filter((u) => u.activo && !u.deleted_at);

  function toggleDia(dia: number) {
    setDiasSemana((actual) =>
      actual.includes(dia) ? actual.filter((d) => d !== dia) : [...actual, dia].sort((a, b) => a - b),
    );
  }

  function toggleUsuario(id: string) {
    setUsuarioIds((actual) => (actual.includes(id) ? actual.filter((u) => u !== id) : [...actual, id]));
  }

  function elegirTipoRecurrencia(tipo: "semanal" | "unica") {
    setTipoRecurrencia(tipo);
    if (tipo === "semanal" && diasSemana.length === 0) setDiasSemana([diaDeLaSemana(fecha)]);
  }

  const destinoValido = destino === "rol" ? rolId !== "" : usuarioIds.length > 0;
  const recurrenciaValida = tipoRecurrencia === "unica" || diasSemana.length > 0;
  const puedeGuardar = titulo.trim().length > 0 && destinoValido && recurrenciaValida;

  async function guardar() {
    if (!puedeGuardar) return;
    setGuardando(true);
    setError(null);
    try {
      if (esEdicion && plantillaId && plantillaOriginal) {
        const destinoCambios =
          destino === "rol" ? { rolId: Number(rolId), usuarioId: null } : { rolId: null, usuarioId: usuarioIds[0] };
        if (plantillaOriginal.tipoRecurrencia === "semanal" && aplicarA === "solo_esta") {
          await editarSoloEstaFecha(plantillaId, {
            fecha,
            titulo: titulo.trim(),
            descripcion: descripcion.trim() || null,
            ...destinoCambios,
          });
        } else {
          await editarPlantilla(plantillaId, {
            titulo: titulo.trim(),
            descripcion: descripcion.trim() || null,
            diasSemana: plantillaOriginal.tipoRecurrencia === "semanal" ? diasSemana : undefined,
            ...destinoCambios,
          });
        }
      } else if (destino === "rol") {
        await crearPlantilla({
          titulo: titulo.trim(),
          descripcion: descripcion.trim() || undefined,
          rolId: Number(rolId),
          usuarioId: undefined,
          tipoRecurrencia,
          diasSemana: tipoRecurrencia === "semanal" ? diasSemana : undefined,
          fechaUnica: tipoRecurrencia === "unica" ? fecha : undefined,
        });
      } else {
        // Una plantilla por cada usuario elegido — secuencial, así un fallo a
        // mitad de camino deja creadas las anteriores (mismo criterio que ya
        // usaba PlantillaForm).
        for (const id of usuarioIds) {
          try {
            await crearPlantilla({
              titulo: titulo.trim(),
              descripcion: descripcion.trim() || undefined,
              rolId: undefined,
              usuarioId: id,
              tipoRecurrencia,
              diasSemana: tipoRecurrencia === "semanal" ? diasSemana : undefined,
              fechaUnica: tipoRecurrencia === "unica" ? fecha : undefined,
            });
          } catch (err) {
            const nombre = usuariosAsignables.find((u) => u.id === id)?.nombre ?? id;
            const mensaje = err instanceof ApiError ? err.message : "error desconocido";
            throw new Error(`No se pudo crear para ${nombre} (${mensaje}). Los anteriores ya se crearon.`);
          }
        }
      }
      await onGuardado();
      onCerrar();
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : "No se pudo guardar la tarea");
    } finally {
      setGuardando(false);
    }
  }

  if (cargando) {
    return (
      <Modal titulo="Editar tarea" onCerrar={onCerrar} ancho="sm:w-[32rem]">
        <p className="text-center text-brand-ink/60 dark:text-brand-vanilla/60">Cargando...</p>
      </Modal>
    );
  }

  return (
    <Modal titulo={esEdicion ? "Editar tarea" : "Agregar tarea"} onCerrar={onCerrar} ancho="sm:w-[32rem]">
      <div className={seccionClase}>
        <p className={tituloSeccionClase}>
          <span aria-hidden>📋</span> Datos
        </p>
        <label className={etiquetaClase}>Título</label>
        <input
          autoFocus
          value={titulo}
          onChange={(e) => setTitulo(e.target.value)}
          placeholder="Ej. Limpiar vitrina"
          className={`${campoClase} mb-3`}
        />
        <label className={etiquetaClase}>Descripción (opcional)</label>
        <textarea
          value={descripcion}
          onChange={(e) => setDescripcion(e.target.value)}
          rows={2}
          placeholder="Detalle visible en la tarjeta de la tarea"
          className={campoClase}
        />
      </div>

      <div className={seccionClase}>
        <p className={tituloSeccionClase}>
          <span aria-hidden>🎯</span> Asignar a
        </p>
        <div className="mb-2 flex gap-2">
          <button type="button" onClick={() => setDestino("rol")} className={claseOpcion(destino === "rol")}>
            Rol completo
          </button>
          <button type="button" onClick={() => setDestino("usuario")} className={claseOpcion(destino === "usuario")}>
            {esEdicion ? "Usuario" : "Usuario puntual"}
          </button>
        </div>
        {destino === "rol" ? (
          <select
            value={rolId}
            onChange={(e) => setRolId(e.target.value ? Number(e.target.value) : "")}
            className={campoClase}
          >
            <option value="">Selecciona un rol...</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.nombre}
              </option>
            ))}
          </select>
        ) : esEdicion ? (
          <select value={usuarioIds[0] ?? ""} onChange={(e) => setUsuarioIds([e.target.value])} className={campoClase}>
            <option value="">Selecciona un usuario...</option>
            {usuariosAsignables.map((u) => (
              <option key={u.id} value={u.id}>
                {u.nombre}
              </option>
            ))}
          </select>
        ) : (
          <>
            <p className="mb-1 text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
              Puedes elegir varios — se crea una tarea igual para cada uno.
            </p>
            <div className="max-h-40 overflow-y-auto rounded-lg border border-brand-vanilla-dark dark:border-brand-green-700">
              {usuariosAsignables.map((u) => (
                <label
                  key={u.id}
                  className="flex items-center gap-2 border-b border-brand-vanilla-dark px-3 py-2 text-sm text-brand-ink last:border-b-0 dark:border-brand-green-700 dark:text-brand-vanilla"
                >
                  <input type="checkbox" checked={usuarioIds.includes(u.id)} onChange={() => toggleUsuario(u.id)} />
                  {u.nombre}
                </label>
              ))}
            </div>
          </>
        )}
      </div>

      <div className={seccionClase}>
        <p className={tituloSeccionClase}>
          <span aria-hidden>🔁</span> Recurrencia
        </p>
        {esEdicion ? (
          plantillaOriginal?.tipoRecurrencia === "unica" ? (
            <p className="text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
              Fecha única: {plantillaOriginal.fechaUnica} (no editable).
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {DIAS_SEMANA.map((d) => (
                <label key={d.valor} className={claseOpcion(diasSemana.includes(d.valor))}>
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={diasSemana.includes(d.valor)}
                    onChange={() => toggleDia(d.valor)}
                  />
                  {d.etiqueta}
                </label>
              ))}
            </div>
          )
        ) : (
          <>
            <div className="mb-2 flex gap-2">
              <button type="button" onClick={() => elegirTipoRecurrencia("unica")} className={claseOpcion(tipoRecurrencia === "unica")}>
                Solo este día ({fecha})
              </button>
              <button
                type="button"
                onClick={() => elegirTipoRecurrencia("semanal")}
                className={claseOpcion(tipoRecurrencia === "semanal")}
              >
                Se repite cada semana
              </button>
            </div>
            {tipoRecurrencia === "semanal" && (
              <div className="flex flex-wrap gap-2">
                {DIAS_SEMANA.map((d) => (
                  <label key={d.valor} className={claseOpcion(diasSemana.includes(d.valor))}>
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={diasSemana.includes(d.valor)}
                      onChange={() => toggleDia(d.valor)}
                    />
                    {d.etiqueta}
                  </label>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {esEdicion && plantillaOriginal?.tipoRecurrencia === "semanal" && (
        <div className={seccionClase}>
          <p className={tituloSeccionClase}>
            <span aria-hidden>📅</span> Aplicar cambios a
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setAplicarA("solo_esta")}
              className={claseOpcion(aplicarA === "solo_esta")}
            >
              Solo esta fecha ({fecha})
            </button>
            <button
              type="button"
              onClick={() => setAplicarA("esta_y_futuras")}
              className={claseOpcion(aplicarA === "esta_y_futuras")}
            >
              Esta y las próximas fechas
            </button>
          </div>
        </div>
      )}

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}

      <button
        onClick={guardar}
        disabled={guardando || !puedeGuardar}
        className="w-full rounded-lg bg-brand-green-700 px-4 py-3 font-semibold text-brand-vanilla transition hover:bg-brand-green-600 disabled:opacity-60"
      >
        {guardando ? "Guardando..." : esEdicion ? "Guardar cambios" : "Agregar tarea"}
      </button>
    </Modal>
  );
}
