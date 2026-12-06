import { useEffect, useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { tieneAccesoTotal } from "../../../shared/auth/roles";
import { useAuth } from "../../../shared/auth/useAuth";
import { Modal } from "../../../shared/components/Modal";
import {
  cambiarEstadoTareaScrum,
  listarTablero,
  salirDeTarea,
  unirseATarea,
  type TareaScrumConParticipantes,
} from "../api";
import { HoySemanaToggle } from "../components/HoySemanaToggle";
import { NuevaTareaScrumModal } from "../components/NuevaTareaScrumModal";
import { TareaScrumCard } from "../components/TareaScrumCard";
import { fechaISOHoy, formatearFechaLarga } from "../fechas";

/**
 * "Tablero": tareas compartidas del día (tipo Scrum) — mismo look Hoy/Semana
 * + Pendientes/Completadas que TareasPage (acoplado a pedido del cliente,
 * 2026-12-06), en vez de las 3 columnas por área que tenía antes. Sigue
 * siendo su propio modelo (área + participantes que se unen/salen), no se
 * fusiona con la rutina diaria de TareasPage.
 */
export function TableroPage() {
  const { usuario } = useAuth();
  // El backend ya deja a Root/Super Root cerrar cualquier tarea sin estar
  // unidos (tareas.gestionar, ver tareas.service.ts::cambiarEstadoTareaScrum) —
  // esto es lo que le da a esa capacidad una forma de usarse desde la pantalla.
  const puedeGestionar = tieneAccesoTotal(usuario?.roles);
  const hoy = fechaISOHoy();

  const [vista, setVista] = useState<"hoy" | "semana">("hoy");
  const [fechaSemana, setFechaSemana] = useState(hoy);
  const fechaActiva = vista === "hoy" ? hoy : fechaSemana;

  const [tareas, setTareas] = useState<TareaScrumConParticipantes[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // id de la tarea con una acción (unirse/salir/cerrar) en vuelo — solo esa
  // tarjeta se deshabilita, el resto del tablero sigue siendo interactivo.
  const [guardandoId, setGuardandoId] = useState<string | null>(null);
  const [mostrarNuevaTarea, setMostrarNuevaTarea] = useState(false);
  // id de la tarea pendiente de confirmar el cierre — null = ningún modal de
  // confirmación abierto.
  const [confirmandoCerrarId, setConfirmandoCerrarId] = useState<string | null>(null);

  async function cargar() {
    try {
      setTareas(await listarTablero(fechaActiva));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cargar el tablero");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setLoading(true);
    cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fechaActiva]);

  async function onUnirse(id: string) {
    setGuardandoId(id);
    try {
      await unirseATarea(id);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo unir a la tarea");
    } finally {
      // Siempre, también si falló (ej. otro usuario ya cerró esta tarea
      // mientras tanto) — si no, la tarjeta se queda mostrando un estado
      // viejo hasta que algo más la recargue.
      await cargar();
      setGuardandoId(null);
    }
  }

  async function onSalir(id: string) {
    setGuardandoId(id);
    try {
      await salirDeTarea(id);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo salir de la tarea");
    } finally {
      await cargar();
      setGuardandoId(null);
    }
  }

  // Cerrar es compartido e irreversible desde esta pantalla (no hay botón
  // para reabrir) — se confirma con un modal propio (no el confirm() nativo
  // del navegador) antes de llamar a la API, un toque de más no debería
  // cerrarla por accidente.
  async function confirmarCerrar() {
    const id = confirmandoCerrarId;
    if (!id) return;
    setConfirmandoCerrarId(null);
    setGuardandoId(id);
    try {
      await cambiarEstadoTareaScrum(id, "cerrada");
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cerrar la tarea");
    } finally {
      await cargar();
      setGuardandoId(null);
    }
  }

  const pendientes = tareas.filter((t) => t.estado !== "cerrada");
  const completadas = tareas.filter((t) => t.estado === "cerrada");
  const areasSugeridas = Array.from(new Set(tareas.map((t) => t.area))).sort((a, b) => a.localeCompare(b));

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold text-brand-green-700 dark:text-brand-vanilla">Tablero</h1>
        <p className="text-sm text-brand-ink/70 dark:text-brand-vanilla/70">
          Tareas compartidas del día por área: únete, sal o márcalas cuando terminen.
        </p>
      </div>

      <HoySemanaToggle
        vista={vista}
        onCambiarVista={setVista}
        fechaSemana={fechaSemana}
        onCambiarFechaSemana={setFechaSemana}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold capitalize text-brand-green-700 dark:text-brand-vanilla">
          {formatearFechaLarga(fechaActiva)}
        </h2>
        {puedeGestionar && (
          <button
            type="button"
            onClick={() => setMostrarNuevaTarea(true)}
            className="rounded-md bg-brand-green-700 px-4 py-2 text-sm font-semibold text-brand-vanilla hover:bg-brand-green-600"
          >
            + Nueva tarea
          </button>
        )}
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      {loading ? (
        <p className="text-center text-brand-ink/60 dark:text-brand-vanilla/60">Cargando...</p>
      ) : tareas.length === 0 ? (
        <p className="rounded-lg border border-brand-vanilla-dark p-8 text-center text-brand-ink/60 dark:border-brand-green-700 dark:text-brand-vanilla/60">
          No hay tareas en el tablero para este día.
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
                {pendientes.map((tarea) => (
                  <TareaScrumCard
                    key={tarea.id}
                    tarea={tarea}
                    guardando={guardandoId === tarea.id}
                    puedeGestionar={puedeGestionar}
                    onUnirse={() => onUnirse(tarea.id)}
                    onSalir={() => onSalir(tarea.id)}
                    onCerrar={() => setConfirmandoCerrarId(tarea.id)}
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
                {completadas.map((tarea) => (
                  <TareaScrumCard
                    key={tarea.id}
                    tarea={tarea}
                    guardando={guardandoId === tarea.id}
                    puedeGestionar={puedeGestionar}
                    onUnirse={() => onUnirse(tarea.id)}
                    onSalir={() => onSalir(tarea.id)}
                    onCerrar={() => setConfirmandoCerrarId(tarea.id)}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {mostrarNuevaTarea && (
        <NuevaTareaScrumModal
          areasSugeridas={areasSugeridas}
          fechaInicial={fechaActiva}
          onCerrar={() => setMostrarNuevaTarea(false)}
          onCreada={cargar}
        />
      )}

      {confirmandoCerrarId && (
        <Modal
          titulo="Cerrar tarea"
          onCerrar={() => setConfirmandoCerrarId(null)}
          tono="advertencia"
          maxWidth="sm:max-w-sm"
        >
          <p className="mb-4 text-sm text-brand-ink dark:text-brand-vanilla">
            ¿Cerrar esta tarea? Quedará cerrada para todos los que participan, no se puede deshacer.
          </p>
          <div className="flex gap-2">
            <button
              onClick={() => setConfirmandoCerrarId(null)}
              className="flex-1 rounded-md border border-brand-vanilla-dark px-4 py-3 font-medium dark:border-brand-green-700"
            >
              Cancelar
            </button>
            <button
              onClick={confirmarCerrar}
              className="flex-1 rounded-md bg-brand-green-700 px-4 py-3 font-semibold text-brand-vanilla hover:bg-brand-green-600"
            >
              Sí, cerrar
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
