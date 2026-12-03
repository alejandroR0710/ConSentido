import { useEffect, useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { Modal } from "../../../shared/components/Modal";
import { MoneyInput } from "../../../shared/components/MoneyInput";
import {
  SelectorMetodoPago,
  faltaReferenciaBanco,
  referenciaBancoPayload,
  type MetodoPagoValor,
} from "../../../shared/components/SelectorMetodoPago";
import { formatMoney } from "../../../shared/format/money";
import { hayTraslape } from "../cruces";
import { talleresApi, type PagoInput, type ReservaTaller } from "../api";

interface NuevaReservaTallerModalProps {
  onClose: () => void;
  onCreated: () => void;
}

function hoyISO() {
  // Fecha local (no UTC) en formato YYYY-MM-DD, igual que el <input
  // type="date"> espera y que el backend guarda.
  const hoy = new Date();
  const tz = new Date(hoy.getTime() - hoy.getTimezoneOffset() * 60000);
  return tz.toISOString().slice(0, 10);
}

/**
 * Formulario de nueva reserva de taller/experiencia, abierto desde el tercer
 * botón de IngresoModal (ver IngresoModal.tsx::onAbrirReservaTaller). Antes
 * de guardar, avisa si la fecha/horario elegidos se cruzan con una reserva
 * ya existente (hayTraslape, Tarea 7) — es solo una advertencia: nunca
 * deshabilita "Guardar", el responsable de Caja puede decidir igual seguir
 * (ej. dos talleres en salones distintos a la misma hora).
 */
export function NuevaReservaTallerModal({ onClose, onCreated }: NuevaReservaTallerModalProps) {
  const [fecha, setFecha] = useState(hoyISO());
  const [horaInicio, setHoraInicio] = useState("");
  const [horaFin, setHoraFin] = useState("");
  const [cantidadPersonas, setCantidadPersonas] = useState(1);
  const [responsable, setResponsable] = useState("");
  const [descripcion, setDescripcion] = useState("");
  const [participantes, setParticipantes] = useState<string[]>([]);
  const [nuevoParticipante, setNuevoParticipante] = useState("");
  const [montoTotal, setMontoTotal] = useState(0);
  const [montoAbono, setMontoAbono] = useState(0);
  const [pago, setPago] = useState<MetodoPagoValor>({ metodoPago: "efectivo" });

  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reservas del mismo día, para avisar de cruces — no bloquea nada, solo
  // informa (ver comentario de la función arriba).
  const [cruce, setCruce] = useState<ReservaTaller | null>(null);

  useEffect(() => {
    if (!fecha || !horaInicio || !horaFin || horaFin <= horaInicio) {
      setCruce(null);
      return;
    }
    let cancelado = false;
    talleresApi
      .listarReservas({ desde: fecha, hasta: fecha })
      .then((reservas) => {
        if (cancelado) return;
        // GET /talleres/reservas devuelve horaInicio/horaFin con segundos
        // ("HH:MM:SS"), pero el <input type="time"> del formulario solo da
        // "HH:MM" — comparar ambos formatos tal cual rompe el borde exacto
        // (ej. una reserva de 14-16 seguida de otra de 16-18: "16:00" queda
        // lexicográficamente MENOR que "16:00:00" aunque sean la misma hora,
        // así que hayTraslape los marcaría cruzados sin este recorte).
        // Una reserva cancelada liberó su horario — no debe avisar cruce.
        const normalizadas = reservas
          .filter((r) => r.estado !== "cancelado")
          .map((r) => ({ ...r, horaInicio: r.horaInicio.slice(0, 5), horaFin: r.horaFin.slice(0, 5) }));
        const cruzada = normalizadas.find((r) => hayTraslape({ fecha, horaInicio, horaFin }, r));
        setCruce(cruzada ?? null);
      })
      .catch(() => {
        // Sin bloquear el formulario por esto: si no se pudo consultar, el
        // cajero simplemente no ve la advertencia (no es una validación dura).
        if (!cancelado) setCruce(null);
      });
    return () => {
      cancelado = true;
    };
  }, [fecha, horaInicio, horaFin]);

  function agregarParticipante() {
    const nombre = nuevoParticipante.trim();
    if (!nombre) return;
    setParticipantes((prev) => [...prev, nombre]);
    setNuevoParticipante("");
  }

  function quitarParticipante(indice: number) {
    setParticipantes((prev) => prev.filter((_, i) => i !== indice));
  }

  const mixtoInvalido = pago.metodoPago === "mixto" && Math.abs(pago.montoEfectivo + pago.montoBanco - montoAbono) > 0.01;

  // Fix 1 (revisión final): el backend rechaza un abono mayor al total
  // (centavos exactos, sin tolerancia — ver talleres.service.ts::crearReserva)
  // — se replica acá para que el formulario ni siquiera intente guardarlo.
  // Redondeado a centavos para no marcar "excede" por un residuo de punto
  // flotante cuando en realidad son iguales (ej. 100.1 - 100.1).
  const excedeMontoTotal = Math.round(montoAbono * 100) > Math.round(montoTotal * 100);

  const puedeGuardar =
    Boolean(fecha) &&
    Boolean(horaInicio) &&
    Boolean(horaFin) &&
    horaFin > horaInicio &&
    cantidadPersonas > 0 &&
    responsable.trim().length > 0 &&
    montoTotal > 0 &&
    montoAbono > 0 &&
    !excedeMontoTotal &&
    !mixtoInvalido &&
    !faltaReferenciaBanco(pago);

  async function guardar() {
    if (!puedeGuardar) return;
    setGuardando(true);
    setError(null);
    try {
      const abono: PagoInput =
        pago.metodoPago === "mixto"
          ? { metodoPago: "mixto", montoEfectivo: pago.montoEfectivo, montoBanco: pago.montoBanco, ...referenciaBancoPayload(pago) }
          : { metodoPago: pago.metodoPago, monto: montoAbono, ...referenciaBancoPayload(pago) };
      await talleresApi.crearReserva({
        fecha,
        horaInicio,
        horaFin,
        cantidadPersonas,
        responsable: responsable.trim(),
        descripcion: descripcion.trim() || undefined,
        montoTotal,
        participantes,
        abono,
      });
      onCreated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo crear la reserva");
    } finally {
      setGuardando(false);
    }
  }

  return (
    <Modal titulo="Registrar taller o experiencia" onCerrar={onClose} ancho="sm:w-[60vw]">
      <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label className="mb-1 block text-xs font-medium">Fecha</label>
          <input
            type="date"
            autoFocus
            value={fecha}
            onChange={(e) => setFecha(e.target.value)}
            className="w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium">Hora inicio</label>
          <input
            type="time"
            value={horaInicio}
            onChange={(e) => setHoraInicio(e.target.value)}
            className="w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium">Hora fin</label>
          <input
            type="time"
            value={horaFin}
            onChange={(e) => setHoraFin(e.target.value)}
            className="w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
          />
        </div>
      </div>

      {horaInicio && horaFin && horaFin <= horaInicio && (
        <p className="mb-3 text-xs font-medium text-amber-700 dark:text-amber-400">
          La hora fin debe ser mayor que la hora inicio.
        </p>
      )}

      {cruce && (
        <p className="mb-3 rounded-md border-2 border-amber-400 bg-amber-50 p-2 text-xs font-medium text-amber-700 dark:border-amber-600 dark:bg-amber-950/20 dark:text-amber-400">
          ⚠️ Esto se cruza con la reserva de {cruce.responsable} de {cruce.horaInicio} a {cruce.horaFin}. Puedes
          guardar igual si es intencional (ej. otro salón).
        </p>
      )}

      <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-xs font-medium">Responsable</label>
          <input
            type="text"
            value={responsable}
            onChange={(e) => setResponsable(e.target.value)}
            placeholder="Nombre de quien reserva"
            className="w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium">Cantidad de personas</label>
          <input
            type="number"
            min={1}
            value={cantidadPersonas}
            onChange={(e) => setCantidadPersonas(Math.max(1, Number(e.target.value)))}
            className="w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
          />
        </div>
      </div>

      <label className="mb-1 block text-xs font-medium">Descripción (opcional)</label>
      <textarea
        value={descripcion}
        onChange={(e) => setDescripcion(e.target.value)}
        rows={2}
        className="mb-3 w-full resize-y rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
      />

      <label className="mb-1 block text-xs font-medium">Participantes (opcional)</label>
      <div className="mb-2 flex gap-2">
        <input
          type="text"
          value={nuevoParticipante}
          onChange={(e) => setNuevoParticipante(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              agregarParticipante();
            }
          }}
          placeholder="Nombre del participante"
          className="flex-1 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
        />
        <button
          type="button"
          onClick={agregarParticipante}
          disabled={!nuevoParticipante.trim()}
          className="shrink-0 rounded-md bg-brand-green-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-green-700 disabled:opacity-60"
        >
          Agregar
        </button>
      </div>
      {participantes.length > 0 && (
        <ul className="mb-3 flex flex-col gap-1">
          {participantes.map((nombre, i) => (
            <li
              key={`${nombre}-${i}`}
              className="flex items-center justify-between rounded-md bg-brand-vanilla-dark px-2 py-1 text-sm dark:bg-brand-green-700/40"
            >
              <span>{nombre}</span>
              <button
                type="button"
                onClick={() => quitarParticipante(i)}
                aria-label={`Quitar ${nombre}`}
                className="text-xs text-red-600 hover:underline dark:text-red-400"
              >
                Quitar
              </button>
            </li>
          ))}
        </ul>
      )}

      <label className="mb-1 block text-xs font-medium">Monto total del taller</label>
      <MoneyInput
        value={montoTotal}
        onChange={setMontoTotal}
        className="mb-3 w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
      />

      <label className="mb-1 block text-xs font-medium">Abono a cobrar ahora</label>
      <MoneyInput
        value={montoAbono}
        onChange={setMontoAbono}
        className="mb-3 w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
      />
      {excedeMontoTotal && (
        <p className="mb-3 text-xs font-medium text-red-600 dark:text-red-400">
          El abono no puede ser mayor al monto total del taller.
        </p>
      )}
      {!excedeMontoTotal && montoTotal > 0 && montoAbono > 0 && montoAbono < montoTotal && (
        <p className="mb-3 text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
          Saldo pendiente tras este abono: {formatMoney(montoTotal - montoAbono)}
        </p>
      )}

      <label className="mb-1 block text-xs font-medium">Método de pago del abono</label>
      <div className="mb-3">
        <SelectorMetodoPago value={pago} onChange={setPago} totalFijo={montoAbono} />
      </div>

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}

      <button
        onClick={guardar}
        disabled={guardando || !puedeGuardar}
        className="w-full rounded-md bg-brand-green-700 px-4 py-3 font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
      >
        {guardando ? "Guardando..." : "Registrar reserva"}
      </button>
    </Modal>
  );
}
