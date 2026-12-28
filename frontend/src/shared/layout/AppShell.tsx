import { useEffect, useState } from "react";
import { Link, Outlet } from "react-router-dom";
import { EdicionPendienteRouter } from "../../modules/caja/verificacionBanco/edicionPendiente";
import { EstadoBancoProvider } from "../../modules/caja/verificacionBanco/EstadoBancoContext";
import { PanelVerificacionBanco } from "../../modules/caja/verificacionBanco/PanelVerificacionBanco";
import { desbloquearAudio } from "../../modules/migao/beep";
import { ComponenteAlarmaPedidos } from "../../modules/pedidos/components/ComponenteAlarmaPedidos";
import { CuentasMinimizadasProvider } from "../cuentasMinimizadas/CuentasMinimizadasContext";
import { IngresosMinimizadosProvider } from "../ingresosMinimizados/IngresosMinimizadosContext";
import { useAuth } from "../auth/useAuth";
import { tieneAccesoTotal } from "../auth/roles";
import { Modal } from "../components/Modal";
import { BannerNotificaciones } from "../push/BannerNotificaciones";
import { RefrescoProvider, useRefrescoVista } from "../refresh/RefrescoContext";
import { useTheme } from "../theme/ThemeContext";
import { BarraMinimizados } from "./BarraMinimizados";
import { BotonLeadExterno } from "./BotonLeadExterno";
import { IndicadorTurnoCaja } from "./IndicadorTurnoCaja";
import { RoleNav } from "./RoleNav";

/** Botón único de "actualizar" para todas las vistas (ver RefrescoContext.tsx):
 *  ejecuta la función de carga que haya registrado la pantalla actual, sin
 *  recargar la página completa. */
function BotonRefrescar() {
  const { refrescar, refrescando } = useRefrescoVista();
  return (
    <button
      onClick={() => refrescar()}
      disabled={refrescando}
      aria-label="Actualizar vista"
      title="Actualizar vista"
      className="flex items-center justify-center rounded-md p-1.5 text-lg text-brand-green-700 hover:bg-brand-green-50 disabled:opacity-60 dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
    >
      <span className={refrescando ? "inline-block animate-spin" : ""}>⟳</span>
    </button>
  );
}

/** Botón de tema claro/oscuro — antes solo seguía la preferencia del
 *  sistema, sin forma de elegirlo desde la app (ver ThemeContext.tsx). */
function BotonTema() {
  const { tema, alternarTema } = useTheme();
  const esOscuro = tema === "dark";
  return (
    <button
      onClick={alternarTema}
      aria-label={esOscuro ? "Cambiar a modo claro" : "Cambiar a modo oscuro"}
      title={esOscuro ? "Modo claro" : "Modo oscuro"}
      className="flex items-center justify-center rounded-md p-1.5 text-lg text-brand-green-700 hover:bg-brand-green-50 dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
    >
      {esOscuro ? "☀️" : "🌙"}
    </button>
  );
}

/**
 * Layout responsive único para todos los roles: solo desde `lg` (≈1024px, ya
 * no `md`/768px — una tablet entraba ahí y perdía espacio de pantalla con el
 * sidebar fijo) se muestra un sidebar con navegación completa; por debajo de
 * eso (mobile y tablet) la navegación vive detrás de un botón hamburguesa
 * (menú deslizable) — un rol como Super Root ve más de 10 pantallas, y una
 * barra horizontal fija no alcanza a mostrarlas todas ni se puede hacer
 * scroll para ver el resto.
 */
export function AppShell() {
  const { usuario, logout } = useAuth();
  const [menuAbierto, setMenuAbierto] = useState(false);

  useEffect(() => {
    // Reactiva el audio en cada toque (no solo el primero): en móvil el
    // AudioContext se vuelve a suspender solo al bloquear pantalla o volver de
    // segundo plano, así que hay que darle oportunidad de reactivarse en cada
    // toque de la sesión, no nada más al arrancar (ver beep.ts).
    window.addEventListener("pointerdown", desbloquearAudio);
    return () => window.removeEventListener("pointerdown", desbloquearAudio);
  }, []);

  if (!usuario) return null;

  return (
    <RefrescoProvider>
      <EstadoBancoProvider>
      <EdicionPendienteRouter />
      <CuentasMinimizadasProvider>
        <IngresosMinimizadosProvider>
        {tieneAccesoTotal(usuario.roles) && <ComponenteAlarmaPedidos />}
        <div className="min-h-screen bg-brand-vanilla text-brand-ink dark:bg-brand-green-900 dark:text-brand-vanilla">
        <header className="flex items-center justify-between border-b border-brand-vanilla-dark px-4 py-3 dark:border-brand-green-700">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              onClick={() => setMenuAbierto(true)}
              aria-label="Abrir menú"
              className="-ml-1 rounded-md p-1.5 text-xl text-brand-green-700 hover:bg-brand-green-50 lg:hidden dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
            >
              ☰
            </button>
            <span className="min-w-0 flex-1 truncate text-base font-semibold text-brand-green-700 dark:text-brand-vanilla sm:text-lg">
              Con Sentido / El Rinconcito del Migao
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2 text-sm">
            <IndicadorTurnoCaja />
            <span className="hidden sm:inline">{usuario.nombre}</span>
            <BotonLeadExterno />
            <BotonTema />
            {tieneAccesoTotal(usuario.roles) && (
              <Link
                to="/vales"
                aria-label="Vales"
                title="Vales"
                className="flex items-center justify-center rounded-md p-1.5 text-lg text-brand-green-700 hover:bg-brand-green-50 dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
              >
                🧾
              </Link>
            )}
            <BotonRefrescar />
            <button
              onClick={() => logout()}
              className="rounded-md border border-brand-green-700 px-3 py-1 text-brand-green-700 hover:bg-brand-green-50 dark:border-brand-vanilla dark:text-brand-vanilla dark:hover:bg-brand-green-700"
            >
              Salir
            </button>
          </div>
        </header>

        <div className="mx-auto flex max-w-6xl">
          <aside className="sticky top-0 hidden h-[calc(100svh-57px)] w-56 shrink-0 border-r border-brand-vanilla-dark p-3 lg:block dark:border-brand-green-700">
            <RoleNav modulosPermitidos={usuario.modulos} roles={usuario.roles} />
          </aside>

          {/* min-w-0: sin esto un hijo flex no puede quedar más angosto que su
              contenido — una tabla ancha estiraba toda la página más allá del
              header en mobile y los overflow-x-auto de las tablas nunca se
              activaban. */}
          <main className="min-h-[calc(100svh-57px)] min-w-0 flex-1 p-4">
            {/* Global: antes solo vivía en Cocina/Mesero, así que Cajero,
                Administrador, Root y Super Root nunca veían cómo activar
                notificaciones — sus pushes de Pedidos se mandaban al vacío,
                sin ninguna suscripción que los recibiera. */}
            <div className="mb-4">
              <BannerNotificaciones />
            </div>
            <Outlet />
          </main>
        </div>

        {menuAbierto && (
          <Modal titulo="Menú" onCerrar={() => setMenuAbierto(false)} ancho="sm:w-72">
            {/* Ancho fijo a propósito: sin esto el menú se autoajusta al
                contenido de RoleNav, que cambia según qué acordeón esté
                abierto y qué ítems ve cada rol — un rol con pocas opciones
                cortas en el grupo abierto (ej. Cocina en el grupo Migao)
                hacía que el menú entero se achicara de ancho. */}
            <RoleNav
              modulosPermitidos={usuario.modulos}
              roles={usuario.roles}
              onNavigate={() => setMenuAbierto(false)}
            />
          </Modal>
        )}
        </div>
        <BarraMinimizados />
        <PanelVerificacionBanco />
        </IngresosMinimizadosProvider>
      </CuentasMinimizadasProvider>
      </EstadoBancoProvider>
    </RefrescoProvider>
  );
}
