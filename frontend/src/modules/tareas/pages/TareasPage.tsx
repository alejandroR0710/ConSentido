import { useEffect, useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { useAuth } from "../../../shared/auth/useAuth";
import { tieneAccesoTotal } from "../../../shared/auth/roles";
import { useRegistrarRefresco } from "../../../shared/refresh/RefrescoContext";
import { usuariosApi, type Rol, type Usuario } from "../../general/api";
import {
  cambiarEstadoTarea,
  obtenerMisTareas,
  obtenerTareasDelDiaEquipo,
  type InstanciaTarea,
  type TareaEquipoDia,
} from "../api";
import { TareaFilaCheckbox, type FilaTarea } from "../components/TareaFilaCheckbox";
import { TareaFormModal } from "../components/TareaFormModal";

function fechaISOHoy(): string {
  const hoy = new Date();
  return `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, "0")}-${String(hoy.getDate()).padStart(2, "0")}`;
}

/** `fecha` es un DATE puro ('YYYY-MM-DD'): se arma con el constructor de 3
 *  argumentos para que quede en hora LOCAL (mismo criterio que otras
 *  pantallas del proyecto, ver TalleresPage.tsx::formatearFecha). */
function aFecha(fechaISO: string): Date {
  const [anio, mes, dia] = fechaISO.split("-").map(Number);
  return new Date(anio, mes - 1, dia);
}

function aISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function sumarDias(fechaISO: string, n: number): string {
  const d = aFecha(fechaISO);
  d.setDate(d.getDate() + n);
  return aISO(d);
}

/** Lunes de la semana que contiene `fechaISO` — mismo criterio (lunes=inicio
 *  de semana) que CalendarioTalleres.tsx/CajaHistorialPage.tsx. */
function lunesDeLaSemana(fechaISO: string): string {
  const d = aFecha(fechaISO);
  const offset = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - offset);
  return aISO(d);
}

const DIA_CORTO = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

function diasDeLaSemana(fechaISO: string): { iso: string; etiqueta: string }[] {
  const lunes = lunesDeLaSemana(fechaISO);
  return Array.from({ length: 7 }, (_, i) => {
    const iso = sumarDias(lunes, i);
    return { iso, etiqueta: DIA_CORTO[aFecha(iso).getDay()] };
  });
}

function formatearFechaLarga(fechaISO: string): string {
  return aFecha(fechaISO).toLocaleDateString("es", { weekday: "long", day: "2-digit", month: "long" });
}

function claseToggle(activo: boolean): string {
  return activo
    ? "flex-1 rounded-md bg-brand-green-700 px-4 py-2 text-sm font-semibold text-brand-vanilla"
    : "flex-1 rounded-md border border-brand-vanilla-dark px-4 py-2 text-sm font-medium text-brand-ink dark:border-brand-green-700 dark:text-brand-vanilla";
}

function clasePill(activo: boolean): string {
  return activo
    ? "shrink-0 rounded-md bg-brand-green-700 px-3 py-2 text-xs font-semibold text-brand-vanilla"
    : "shrink-0 rounded-md border border-brand-vanilla-dark px-3 py-2 text-xs font-medium text-brand-ink dark:border-brand-green-700 dark:text-brand-vanilla";
}

interface FilaConPlantilla extends FilaTarea {
  plantillaId: string;
}

/**
 * Tareas / Rutina diaria: lista vertical de pendientes/completadas con
 * casilla grande, como el chat de WhatsApp que usaba el equipo. Un empleado
 * normal ve sus tareas personales + las compartidas de cualquier rol que
 * tenga (y solo puede marcar las de HOY); Root/Super Root ven el día
 * completo de todo el equipo, con "+ Agregar tarea" y "Editar" por fila —
 * mismo componente, esta página reemplaza a la antigua TareasAdminPage
 * (tabla aparte) y al kanban de 3 columnas que tenía esta pantalla.
 */
export function TareasPage() {
  const { usuario } = useAuth();
  const esAdmin = tieneAccesoTotal(usuario?.roles);
  const hoy = fechaISOHoy();

  const [vista, setVista] = useState<"hoy" | "semana">("hoy");
  const [fechaSemana, setFechaSemana] = useState(hoy);
  const fechaActiva = vista === "hoy" ? hoy : fechaSemana;

  const [tareasPersonales, setTareasPersonales] = useState<InstanciaTarea[]>([]);
  const [tareasEquipo, setTareasEquipo] = useState<TareaEquipoDia[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [guardandoId, setGuardandoId] = useState<string | null>(null);

  const [roles, setRoles] = useState<Rol[]>([]);
  const [usuarios, setUsuarios] = useState<Usuario[]>([]);
  const [formularioAbierto, setFormularioAbierto] = useState(false);
  const [plantillaEditandoId, setPlantillaEditandoId] = useState<string | null>(null);

  async function cargar() {
    try {
      if (esAdmin) setTareasEquipo(await obtenerTareasDelDiaEquipo(fechaActiva));
      else setTareasPersonales(await obtenerMisTareas(fechaActiva));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudieron cargar las tareas");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setLoading(true);
    cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fechaActiva, esAdmin]);

  useEffect(() => {
    if (!esAdmin) return;
    Promise.all([usuariosApi.listarRoles(), usuariosApi.listar()]).then(([r, u]) => {
      setRoles(r);
      setUsuarios(u);
    });
  }, [esAdmin]);

  useRegistrarRefresco(cargar);

  const filas: FilaConPlantilla[] = esAdmin
    ? tareasEquipo.map((t) => ({
        instanciaId: t.instanciaId,
        titulo: t.titulo,
        descripcion: t.descripcion,
        responsable: t.responsable,
        estado: t.estado,
        completadoPorNombre: t.completadoPorNombre,
        completadoEn: t.completadoEn,
        vistaPrevia: t.vistaPrevia,
        plantillaId: t.plantillaId,
      }))
    : tareasPersonales.map((i) => ({
        instanciaId: i.vistaPrevia ? null : i.id,
        titulo: i.titulo,
        descripcion: i.descripcion,
        responsable: i.responsable ?? "—",
        estado: i.estado === "completada" ? "completada" : "pendiente",
        completadoPorNombre: i.actualizadoPorNombre,
        completadoEn: i.actualizadoEn,
        vistaPrevia: !!i.vistaPrevia,
        plantillaId: i.plantillaId,
      }));

  const pendientes = filas.filter((f) => f.estado !== "completada");
  const completadas = filas.filter((f) => f.estado === "completada");

  function puedeMarcar(f: FilaConPlantilla): boolean {
    if (f.vistaPrevia || f.instanciaId === null) return false;
    return esAdmin || fechaActiva === hoy;
  }

  async function onCambiar(f: FilaConPlantilla, completar: boolean) {
    if (!f.instanciaId) return;
    setGuardandoId(f.instanciaId);
    try {
      await cambiarEstadoTarea(f.instanciaId, completar ? "completada" : "pendiente");
      await cargar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo actualizar la tarea");
    } finally {
      setGuardandoId(null);
    }
  }

  function abrirCrear() {
    setPlantillaEditandoId(null);
    setFormularioAbierto(true);
  }

  function abrirEditar(f: FilaConPlantilla) {
    setPlantillaEditandoId(f.plantillaId);
    setFormularioAbierto(true);
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold text-brand-green-700 dark:text-brand-vanilla">Tareas</h1>
        <p className="text-sm text-brand-ink/70 dark:text-brand-vanilla/70">Rutina diaria del equipo.</p>
      </div>

      <div className="flex gap-2">
        <button type="button" onClick={() => setVista("hoy")} className={claseToggle(vista === "hoy")}>
          Hoy
        </button>
        <button type="button" onClick={() => setVista("semana")} className={claseToggle(vista === "semana")}>
          Semana
        </button>
      </div>

      {vista === "semana" && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFechaSemana((f) => sumarDias(f, -7))}
            className="shrink-0 rounded-md border border-brand-vanilla-dark px-2 py-1.5 text-sm dark:border-brand-green-700"
          >
            ←
          </button>
          <div className="flex flex-1 gap-1 overflow-x-auto">
            {diasDeLaSemana(fechaSemana).map((d) => (
              <button
                key={d.iso}
                type="button"
                onClick={() => setFechaSemana(d.iso)}
                className={clasePill(d.iso === fechaSemana)}
              >
                {d.etiqueta}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setFechaSemana((f) => sumarDias(f, 7))}
            className="shrink-0 rounded-md border border-brand-vanilla-dark px-2 py-1.5 text-sm dark:border-brand-green-700"
          >
            →
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold capitalize text-brand-green-700 dark:text-brand-vanilla">
          {formatearFechaLarga(fechaActiva)}
        </h2>
        {esAdmin && (
          <button
            type="button"
            onClick={abrirCrear}
            className="rounded-md bg-brand-green-700 px-4 py-2 text-sm font-semibold text-brand-vanilla hover:bg-brand-green-600"
          >
            + Agregar tarea
          </button>
        )}
      </div>

      {!esAdmin && fechaActiva !== hoy && (
        <p className="text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
          Solo puedes marcar las tareas del día de hoy — este día es para consultar nada más.
        </p>
      )}

      {error && <p className="text-sm text-red-600">{error}</p>}

      {loading ? (
        <p className="text-center text-brand-ink/60 dark:text-brand-vanilla/60">Cargando...</p>
      ) : filas.length === 0 ? (
        <p className="rounded-lg border border-brand-vanilla-dark p-8 text-center text-brand-ink/60 dark:border-brand-green-700 dark:text-brand-vanilla/60">
          No hay tareas para este día.
        </p>
      ) : (
        <div className="flex flex-col gap-5">
          <section className="flex flex-col gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-brand-ink/60 dark:text-brand-vanilla/60">
              Pendientes ({pendientes.length})
            </h3>
            {pendientes.length === 0 ? (
              <p className="rounded-lg border border-dashed border-brand-vanilla-dark p-4 text-center text-xs text-brand-ink/50 dark:border-brand-green-700 dark:text-brand-vanilla/50">
                Nada pendiente 🎉
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {pendientes.map((f) => (
                  <TareaFilaCheckbox
                    key={f.instanciaId ?? `${f.plantillaId}-pendiente`}
                    fila={f}
                    puedeMarcar={puedeMarcar(f)}
                    guardando={guardandoId === f.instanciaId}
                    onCambiar={(completar) => onCambiar(f, completar)}
                    onEditar={esAdmin ? () => abrirEditar(f) : undefined}
                  />
                ))}
              </div>
            )}
          </section>

          {completadas.length > 0 && (
            <section className="flex flex-col gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-brand-ink/60 dark:text-brand-vanilla/60">
                Completadas ({completadas.length})
              </h3>
              <div className="flex flex-col gap-2">
                {completadas.map((f) => (
                  <TareaFilaCheckbox
                    key={f.instanciaId ?? `${f.plantillaId}-completada`}
                    fila={f}
                    puedeMarcar={puedeMarcar(f)}
                    guardando={guardandoId === f.instanciaId}
                    onCambiar={(completar) => onCambiar(f, completar)}
                    onEditar={esAdmin ? () => abrirEditar(f) : undefined}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {formularioAbierto && (
        <TareaFormModal
          plantillaId={plantillaEditandoId}
          fecha={fechaActiva}
          roles={roles}
          usuarios={usuarios}
          onCerrar={() => setFormularioAbierto(false)}
          onGuardado={async () => {
            setFormularioAbierto(false);
            await cargar();
          }}
        />
      )}
    </div>
  );
}
