import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { useAuth } from "../../../shared/auth/useAuth";
import { useCuentasMinimizadas } from "../../../shared/cuentasMinimizadas/CuentasMinimizadasContext";
import { useIngresosMinimizados } from "../../../shared/ingresosMinimizados/IngresosMinimizadosContext";
import { obtenerEstado, revisarAhora } from "./api";
import { formatoHora, formatoMonto } from "./formato";
import type { CobroVista, EstadoVerificacion } from "./tipos";

const CLAVE_CERRADOS = "verificacion-banco:cerrados";
const SONDEO_MS = 30_000;
const REVISAR_MS = 4_000;
const MAX_ESPERA_MS = 3 * 60_000;
const VIGENCIA_MS = 15 * 60_000;
const OCULTAR_OK_MS = 8_000;

function leerCerrados(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(CLAVE_CERRADOS) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function textoCobro(c: CobroVista): { texto: string; clase: string } {
  switch (c.estado) {
    case "esperando":
      return { texto: `⏳ Verificando transferencia de ${formatoMonto(c.monto)}…`, clase: "bg-amber-100 text-amber-900" };
    case "confirmado":
    case "verificado_manual":
      return {
        texto: `✅ Llegó · ${c.pago?.pagador ?? "Pago verificado"}${c.pago ? ` · ${formatoHora(c.pago.fechaPago)}` : ""}`,
        clase: "bg-green-100 text-green-900",
      };
    case "sin_pago":
      return { texto: "⚠️ No ha llegado el pago de Bancolombia. No entregues hasta confirmarlo.", clase: "bg-red-100 text-red-900" };
    case "ambiguo":
      return { texto: "🔀 Hay varios pagos posibles: elige en Caja", clase: "bg-amber-100 text-amber-900" };
    case "sin_conexion":
      return { texto: "📡 Sin conexión con Gmail: verifica en la app del banco", clase: "bg-gray-200 text-gray-900" };
  }
}

export function PanelVerificacionBanco() {
  const { usuario } = useAuth();
  const { minimizadas } = useCuentasMinimizadas();
  const { minimizados } = useIngresosMinimizados();
  const hayBarra = minimizadas.length > 0 || minimizados.length > 0; // sube el panel por encima de la barra
  const [estado, setEstado] = useState<EstadoVerificacion | null>(null);
  const [cerrados, setCerrados] = useState<string[]>(leerCerrados);
  const [ocultosOk, setOcultosOk] = useState<string[]>([]);
  const [ahora, setAhora] = useState(() => Date.now());
  const enVuelo = useRef(false);
  const pendiente = useRef(false);
  const prohibido = useRef(false);
  const timersOk = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const consultar = useCallback(async (fn: () => Promise<EstadoVerificacion>) => {
    if (prohibido.current) return;
    if (enVuelo.current) {
      pendiente.current = true;
      return;
    }
    enVuelo.current = true;
    try {
      setEstado(await fn());
    } catch (err) {
      // Sin permiso: se limpia y se deja de sondear. Otro error: se conserva lo último.
      if (err instanceof ApiError && err.code === "FORBIDDEN") {
        prohibido.current = true;
        setEstado(null);
      }
    } finally {
      enVuelo.current = false;
      setAhora(Date.now());
      if (pendiente.current && !prohibido.current) {
        pendiente.current = false;
        void consultar(revisarAhora);
      }
    }
  }, []);

  // Sondeo lento + evento para consulta inmediata.
  useEffect(() => {
    void consultar(obtenerEstado);
    const id = setInterval(() => void consultar(obtenerEstado), SONDEO_MS);
    const alEvento = () => void consultar(revisarAhora);
    window.addEventListener("verificacion-banco:revisar", alEvento);
    return () => {
      clearInterval(id);
      window.removeEventListener("verificacion-banco:revisar", alEvento);
    };
  }, [consultar]);

  const propios = (estado?.activa ? estado.cobros : []).filter(
    (c) => c.tipo === "mostrador" && c.usuarioId === usuario?.id && !cerrados.includes(c.clave),
  );
  const visibles = propios.filter((c) => {
    if (ocultosOk.includes(c.clave)) return false;
    if (c.estado === "sin_pago" || c.estado === "sin_conexion") return true;
    return ahora - new Date(c.createdAt).getTime() < VIGENCIA_MS;
  });

  const hayEsperando = visibles.some(
    (c) => c.estado === "esperando" && ahora - new Date(c.createdAt).getTime() < MAX_ESPERA_MS,
  );

  // Sondeo rápido mientras haya cobros esperando.
  useEffect(() => {
    if (!hayEsperando) return;
    const id = setInterval(() => void consultar(revisarAhora), REVISAR_MS);
    return () => clearInterval(id);
  }, [hayEsperando, consultar]);

  // Los "llegó" se ocultan solos a los 8 s.
  const clavesOk = visibles
    .filter((c) => c.estado === "confirmado" || c.estado === "verificado_manual")
    .map((c) => c.clave)
    .join("|");
  useEffect(() => {
    for (const clave of clavesOk ? clavesOk.split("|") : []) {
      if (timersOk.current.has(clave)) continue;
      timersOk.current.set(
        clave,
        setTimeout(() => setOcultosOk((prev) => [...prev, clave]), OCULTAR_OK_MS),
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

  function cerrar(clave: string) {
    const nuevos = [...cerrados, clave];
    setCerrados(nuevos);
    try {
      localStorage.setItem(CLAVE_CERRADOS, JSON.stringify(nuevos.slice(-200)));
    } catch {
      // localStorage no disponible: solo se oculta en memoria.
    }
  }

  if (visibles.length === 0) return null;

  return (
    <div className={`fixed ${hayBarra ? "bottom-20" : "bottom-4"} right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2`}>
      {visibles.map((c) => {
        const { texto, clase } = textoCobro(c);
        return (
          <div key={c.clave} role="status" className={`flex items-start gap-2 rounded-md px-3 py-2 text-sm shadow-lg ${clase}`}>
            <span className="flex-1">{texto}</span>
            <button onClick={() => cerrar(c.clave)} aria-label="Cerrar aviso" className="font-bold leading-none">
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
