import { Navigate } from "react-router-dom";
import { useAuth } from "../../../shared/auth/useAuth";
import { MODULES_META, ROLE_HOME, ROLES_CON_DASHBOARD } from "../../../shared/layout/modules-meta";
import { DashboardPage } from "./DashboardPage";

/**
 * "/" no siempre es el Dashboard: solo los roles con visión transversal del
 * negocio lo necesitan (ver ROLES_CON_DASHBOARD). El resto entra directo a su
 * pantalla de trabajo (ROLE_HOME), sin pasar por una vista genérica que no usan.
 */
export function HomeRoute() {
  const { usuario } = useAuth();
  if (!usuario) return null;

  if (usuario.roles.some((r) => ROLES_CON_DASHBOARD.includes(r))) {
    return <DashboardPage />;
  }

  // Varios roles pueden tener cada uno su propia home (ej. Cajero + Mesero) —
  // se usa la del primero que tenga una definida.
  const homeDeAlgunRol = usuario.roles.map((r) => ROLE_HOME[r]).find((h) => h !== undefined);

  const destino =
    homeDeAlgunRol ??
    MODULES_META.find(
      (m) =>
        m.slug !== "general" &&
        usuario.modulos.includes(m.slug) &&
        (!m.roles || m.roles.some((r) => usuario.roles.includes(r))),
    )?.path ??
    "/login";

  return <Navigate to={destino} replace />;
}
