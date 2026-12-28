import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError } from "../../../shared/api/client";
import { obtenerEstado, revisarAhora } from "./api";
import { misPendientes } from "./pendientes";
import type { EstadoVerificacion, PendienteVista } from "./tipos";

const SONDEO_MS = 30_000;
const SONDEO_MIOS_ACTIVOS_MS = 5_000;
const OCULTAR_OK_MS = 30_000;

interface Valor {
  /** Estado de la verificación (null sin permiso general.caja.ver o antes de la primera carga). */
  estado: EstadoVerificacion | null;
  /** Pendientes del usuario actual para los chips (el ✅ ya se oculta solo a los 8 s). */
  chips: PendienteVista[];
  /** La verificación de transferencias está encendida (según /mios): si no, los cobros se registran normal. */
  verificacionActiva: boolean;
  /** Consulta ya: `revisar` además pide al servidor revisar el correo (POST /revisar). */
  consultar: (revisar?: boolean) => void;
  /** Solo /estado (con revisar del correo), sin tocar /mios: para el sondeo rápido del panel. */
  consultarSoloEstado: (revisar?: boolean) => void;
}

const Contexto = createContext<Valor>({ estado: null, chips: [], verificacionActiva: false, consultar: () => {}, consultarSoloEstado: () => {} });

export function useEstadoBanco(): Valor {
  return useContext(Contexto);
}

/**
 * Un único sondeo compartido de /estado (cada 30 s y al evento "verificacion-banco:revisar") y de
 * /mios (pendientes propios, también al evento). Lo usan el panel, la barra, Caja y Pagos sin vincular.
 */
export function EstadoBancoProvider({ children }: { children: ReactNode }) {
  const [estado, setEstado] = useState<EstadoVerificacion | null>(null);
  const [mios, setMios] = useState<PendienteVista[]>([]);
  const [activaMios, setActivaMios] = useState(false);
  const [ocultosOk, setOcultosOk] = useState<number[]>([]);
  const enVuelo = useRef(false);
  const pendiente = useRef(false);
  const prohibido = useRef(false);
  const timersOk = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const consultarEstado = useCallback(async (revisar: boolean) => {
    if (prohibido.current) return;
    if (enVuelo.current) {
      pendiente.current = true;
      return;
    }
    enVuelo.current = true;
    try {
      setEstado(await (revisar ? revisarAhora() : obtenerEstado()));
    } catch (err) {
      // Sin permiso: se limpia y se deja de sondear. Otro error: se conserva lo último.
      if (err instanceof ApiError && err.code === "FORBIDDEN") {
        prohibido.current = true;
        setEstado(null);
      }
    } finally {
      enVuelo.current = false;
      if (pendiente.current && !prohibido.current) {
        pendiente.current = false;
        void consultarEstado(true);
      }
    }
  }, []);

  const secMios = useRef(0);
  const revisandoMios = useRef(false);
  const consultarMios = useCallback(async (revisar = false) => {
    // Una sola revisión de Gmail en vuelo: si la anterior sigue, se salta este turno.
    if (revisar && revisandoMios.current) return;
    if (revisar) revisandoMios.current = true;
    const mi = ++secMios.current;
    try {
      const r = await misPendientes(revisar);
      // Una respuesta más vieja no pisa a una más nueva.
      if (mi === secMios.current) {
        setMios(r.pendientes);
        setActivaMios(r.activa);
      }
    } catch {
      // Se conserva lo último.
    } finally {
      if (revisar) revisandoMios.current = false;
    }
  }, []);

  const consultar = useCallback(
    (revisar = false) => {
      void consultarEstado(revisar);
      void consultarMios();
    },
    [consultarEstado, consultarMios],
  );

  const consultarSoloEstado = useCallback((revisar = false) => void consultarEstado(revisar), [consultarEstado]);

  useEffect(() => {
    consultar();
    const id = setInterval(() => consultar(), SONDEO_MS);
    const alEvento = () => consultar(true);
    window.addEventListener("verificacion-banco:revisar", alEvento);
    return () => {
      clearInterval(id);
      window.removeEventListener("verificacion-banco:revisar", alEvento);
    };
  }, [consultar]);

  // Mientras haya un cobro mío esperando o registrando, /mios se consulta cada 5 s y pide a Gmail
  // revisar ya (el servidor limita a una revisión cada 4 s), para que el pago se vea al instante.
  const hayActivos = mios.some((p) => p.estado === "esperando" || p.estado === "registrando");
  useEffect(() => {
    if (!hayActivos) return;
    const id = setInterval(() => void consultarMios(true), SONDEO_MIOS_ACTIVOS_MS);
    return () => clearInterval(id);
  }, [hayActivos, consultarMios]);

  // Los "✅ Registrado" se ocultan solos a los 8 s.
  const idsOk = mios.filter((p) => p.estado === "registrado").map((p) => p.id);
  const clavesOk = idsOk.join("|");
  // Un cobro recién registrado: se trae /estado ya para que el aviso verde del pago salga al instante.
  useEffect(() => {
    if (clavesOk) void consultarEstado(false);
  }, [clavesOk, consultarEstado]);
  useEffect(() => {
    for (const id of clavesOk ? clavesOk.split("|").map(Number) : []) {
      if (timersOk.current.has(id)) continue;
      timersOk.current.set(
        id,
        setTimeout(() => setOcultosOk((prev) => [...prev, id]), OCULTAR_OK_MS),
      );
    }
  }, [clavesOk]);

  useEffect(() => {
    const timers = timersOk.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  const chips = useMemo(
    () => mios.filter((p) => p.estado !== "cancelado" && !(p.estado === "registrado" && ocultosOk.includes(p.id))),
    [mios, ocultosOk],
  );

  const valor = useMemo(
    () => ({ estado, chips, verificacionActiva: activaMios, consultar, consultarSoloEstado }),
    [estado, chips, activaMios, consultar, consultarSoloEstado],
  );
  return <Contexto.Provider value={valor}>{children}</Contexto.Provider>;
}
