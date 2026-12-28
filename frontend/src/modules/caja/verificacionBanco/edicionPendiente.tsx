import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { PendienteVista, TipoPendiente } from "./tipos";

// "Editar" un cobro en revisar (evento `cobro-pendiente:editar`, ver AccionesPendienteModal) puede
// dispararse desde cualquier pantalla: el pendiente queda en este buzón, se navega al formulario que
// corresponde y ese formulario lo toma al montarse (o al aviso `cobro-pendiente:abrir` si ya estaba abierto).
let buzon: PendienteVista | null = null;
let buzonDesde = 0;
const CADUCA_MS = 15_000;

const RUTAS: Record<TipoPendiente, string> = {
  caja_ingreso: "/caja",
  con_sentido_venta: "/con-sentido/ventas",
  migao_cerrar: "/migao",
  migao_items: "/migao",
  migao_abono: "/migao",
};

/** Montado una vez en el layout: lleva el pendiente a su formulario. */
export function EdicionPendienteRouter() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Si se navega a otra pantalla sin que el formulario lo tomara, el aviso se descarta.
  useEffect(() => {
    if (buzon && pathname !== RUTAS[buzon.tipo]) buzon = null;
  }, [pathname]);
  useEffect(() => {
    function alEditar(e: Event) {
      const p = (e as CustomEvent<PendienteVista>).detail;
      if (!p) return;
      buzon = p;
      buzonDesde = Date.now();
      navigate(RUTAS[p.tipo]);
      setTimeout(() => window.dispatchEvent(new Event("cobro-pendiente:abrir")), 0);
    }
    window.addEventListener("cobro-pendiente:editar", alEditar);
    return () => window.removeEventListener("cobro-pendiente:editar", alEditar);
  }, [navigate]);
  return null;
}

/** El formulario que atiende estos tipos recibe el pendiente a editar (una sola vez). */
export function useEdicionPendiente(tipos: TipoPendiente[], alEditar: (p: PendienteVista) => void) {
  const cb = useRef(alEditar);
  cb.current = alEditar;
  const tiposRef = useRef(tipos);
  useEffect(() => {
    function tomar() {
      if (buzon && Date.now() - buzonDesde > CADUCA_MS) buzon = null;
      if (!buzon || !tiposRef.current.includes(buzon.tipo)) return;
      const p = buzon;
      buzon = null;
      cb.current(p);
    }
    tomar();
    window.addEventListener("cobro-pendiente:abrir", tomar);
    return () => window.removeEventListener("cobro-pendiente:abrir", tomar);
  }, []);
}
