import { useEffect, useRef, useState } from "react";
import { useAuth } from "../../../shared/auth/useAuth";
import { useCuentasMinimizadas } from "../../../shared/cuentasMinimizadas/CuentasMinimizadasContext";
import { useIngresosMinimizados } from "../../../shared/ingresosMinimizados/IngresosMinimizadosContext";
import { useEstadoBanco } from "./EstadoBancoContext";
import { formatoHora, formatoMonto } from "./formato";
import { ladrar } from "./ladrido";
import type { CobroVista } from "./tipos";

const CLAVE_CERRADOS = "verificacion-banco:cerrados";
// Avisos "llegó" ya mostrados: se quedan hasta cerrarlos a mano (también tras recargar la página).
const CLAVE_FIJADOS = "verificacion-banco:fijados";
const REVISAR_MS = 4_000;
const MAX_ESPERA_MS = 3 * 60_000;
const VIGENCIA_MS = 15 * 60_000;

function leerLista(clave: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(clave) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function guardarLista(clave: string, lista: string[]) {
  try {
    localStorage.setItem(clave, JSON.stringify(lista.slice(-200)));
  } catch {
    // localStorage no disponible: solo queda en memoria.
  }
}

const esOk = (c: CobroVista) => c.estado === "confirmado" || c.estado === "verificado_manual";

/** Detalle del aviso "llegó": de qué es el cobro y quién lo registró. */
function DetalleOk({ c }: { c: CobroVista }) {
  const d = c.detalle;
  const deQue = [d?.mesa, ...(d?.areas ?? [])].filter(Boolean).join(" · ");
  return (
    <div className="mt-1 flex flex-col gap-0.5 text-xs">
      {c.pago && (
        <span>
          Pagó <strong>{formatoMonto(c.pago.monto)}</strong> a las {formatoHora(c.pago.fechaPago)}
        </span>
      )}
      <span>
        Cobro de <strong>{formatoMonto(c.monto)}</strong>
        {deQue ? ` · ${deQue}` : ""}
      </span>
      {d?.motivo && <span className="italic">“{d.motivo}”</span>}
      <span className="opacity-80">
        Registró {d?.usuario ?? "—"} a las {formatoHora(c.createdAt)}
        {c.estado === "verificado_manual" ? " · verificado a mano" : ""}
      </span>
    </div>
  );
}

function textoCobro(c: CobroVista): { texto: string; clase: string } {
  switch (c.estado) {
    case "esperando":
      return { texto: `⏳ Verificando transferencia de ${formatoMonto(c.monto)}…`, clase: "bg-amber-100 text-amber-900" };
    case "confirmado":
    case "verificado_manual":
    case "wompi":
      return {
        texto: `✅ Llegó · ${c.pago?.pagador ?? "Pago verificado"}`,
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
  const { estado, chips: chipsPendientes, consultarSoloEstado } = useEstadoBanco();
  const hayBarra = minimizadas.length > 0 || minimizados.length > 0 || chipsPendientes.length > 0; // sube el panel por encima de la barra
  const [cerrados, setCerrados] = useState<string[]>(() => leerLista(CLAVE_CERRADOS));
  const [fijados, setFijados] = useState<string[]>(() => leerLista(CLAVE_FIJADOS));
  const [ahora, setAhora] = useState(() => Date.now());
  // Al abrir la página no ladra por los pagos que ya estaban; solo por los que se verifican después.
  const montadoEn = useRef(Date.now());

  // Reloj para la vigencia de los avisos.
  useEffect(() => {
    setAhora(Date.now());
    const id = setInterval(() => setAhora(Date.now()), 5_000);
    return () => clearInterval(id);
  }, [estado]);

  const propios = (estado?.activa ? estado.cobros : []).filter(
    (c) => c.tipo === "mostrador" && c.usuarioId === usuario?.id && !cerrados.includes(c.clave),
  );
  const visibles = propios.filter((c) => {
    if (esOk(c) && fijados.includes(c.clave)) return true; // se queda hasta cerrarlo
    if (c.estado === "sin_pago" || c.estado === "sin_conexion") return true;
    return ahora - new Date(c.createdAt).getTime() < VIGENCIA_MS;
  });

  const hayEsperando = visibles.some(
    (c) => c.estado === "esperando" && ahora - new Date(c.createdAt).getTime() < MAX_ESPERA_MS,
  );

  // Sondeo rápido mientras haya cobros esperando.
  useEffect(() => {
    if (!hayEsperando) return;
    const id = setInterval(() => consultarSoloEstado(true), REVISAR_MS);
    return () => clearInterval(id);
  }, [hayEsperando, consultarSoloEstado]);

  // Los "llegó" que se ven se fijan: no se ocultan solos, solo con la ×.
  const nuevosOk = visibles
    .filter((c) => esOk(c) && !fijados.includes(c.clave))
    .map((c) => c.clave)
    .join("|");
  useEffect(() => {
    if (!nuevosOk) return;
    if (Date.now() - montadoEn.current > 5_000) ladrar(); // 🐶 guau guau
    setFijados((prev) => {
      const lista = [...prev, ...nuevosOk.split("|").filter((k) => !prev.includes(k))];
      guardarLista(CLAVE_FIJADOS, lista);
      return lista;
    });
  }, [nuevosOk]);

  function cerrar(...claves: string[]) {
    const nuevos = [...cerrados, ...claves];
    setCerrados(nuevos);
    guardarLista(CLAVE_CERRADOS, nuevos);
  }

  const clavesOkVisibles = visibles.filter(esOk).map((c) => c.clave);

  if (visibles.length === 0) return null;

  return (
    <div
      className={`fixed ${hayBarra ? "bottom-20" : "bottom-4"} right-4 z-50 flex max-h-[70vh] w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 overflow-y-auto`}
    >
      {clavesOkVisibles.length > 1 && (
        <button
          onClick={() => cerrar(...clavesOkVisibles)}
          className="self-end rounded-md bg-white/90 px-2 py-0.5 text-xs text-gray-700 shadow hover:bg-white"
        >
          Cerrar todos los ✅
        </button>
      )}
      {visibles.map((c) => {
        const { texto, clase } = textoCobro(c);
        return (
          <div key={c.clave} role="status" className={`flex items-start gap-2 rounded-md px-3 py-2 text-sm shadow-lg ${clase}`}>
            <div className="flex-1">
              <span className={esOk(c) ? "font-semibold" : undefined}>{texto}</span>
              {esOk(c) && <DetalleOk c={c} />}
            </div>
            <button onClick={() => cerrar(c.clave)} aria-label="Cerrar aviso" className="font-bold leading-none">
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
