import { Navigate, Route, Routes } from "react-router-dom";
import { CajaHistorialPage } from "./modules/caja/pages/CajaHistorialPage";
import { CajaPage } from "./modules/caja/pages/CajaPage";
import { PagosSinVincularPage } from "./modules/caja/pages/PagosSinVincularPage";
import { CalculadoraConcretoPage } from "./modules/concreto/pages/CalculadoraConcretoPage";
import { ClientesPage } from "./modules/con_sentido/pages/ClientesPage";
import { ConSentidoPage } from "./modules/con_sentido/pages/ConSentidoPage";
import { InventarioConSentidoPage } from "./modules/con_sentido/pages/InventarioPage";
import { VentasPage } from "./modules/con_sentido/pages/VentasPage";
import { HistorialEgresosAcumuladoPage } from "./modules/caja/pages/HistorialEgresosAcumuladoPage";
import { HomeRoute } from "./modules/general/pages/HomeRoute";
import { LoginPage } from "./modules/general/pages/LoginPage";
import { InsumosListPage } from "./modules/insumos/pages/InsumosListPage";
import { AmasijosPage } from "./modules/migao/pages/AmasijosPage";
import { CocinaHistorialPage } from "./modules/migao/pages/CocinaHistorialPage";
import { CocinaPage } from "./modules/migao/pages/CocinaPage";
import { CotizacionesPage } from "./modules/migao/pages/CotizacionesPage";
import { EditorMesasPage } from "./modules/migao/pages/EditorMesasPage";
import { HistorialAdministrativoPage } from "./modules/migao/pages/HistorialAdministrativoPage";
import { HistorialCanceladosPage } from "./modules/migao/pages/HistorialCanceladosPage";
import { HistorialPropinasPage } from "./modules/migao/pages/HistorialPropinasPage";
import { InventarioPage } from "./modules/migao/pages/InventarioPage";
import { MenuPage } from "./modules/migao/pages/MenuPage";
import { MeseroHistorialPage } from "./modules/migao/pages/MeseroHistorialPage";
import { MeseroPage } from "./modules/migao/pages/MeseroPage";
import { MigaoHistorialPage } from "./modules/migao/pages/MigaoHistorialPage";
import { MigaoPage } from "./modules/migao/pages/MigaoPage";
import { DetallePedidoPage } from "./modules/pedidos/pages/DetallePedidoPage";
import { PedidosPage } from "./modules/pedidos/pages/PedidosPage";
import { RotulosPage } from "./modules/pedidos/pages/RotulosPage";
import { ReportesFinancierosPage } from "./modules/reportes_financieros/pages/ReportesFinancierosPage";
import { UsuariosPage } from "./modules/general/pages/UsuariosPage";
// Tablero (Scrum) SUSPENDIDO a pedido del cliente (2026-12-06) — ver también
// la entrada de menú comentada en modules-meta.ts y la ruta más abajo.
// import { TableroPage } from "./modules/tareas/pages/TableroPage";
import { TareasPage } from "./modules/tareas/pages/TareasPage";
import { RecetaDetallePage } from "./modules/recetario/pages/RecetaDetallePage";
import { RecetarioAdminPage } from "./modules/recetario/pages/RecetarioAdminPage";
import { RecetarioVerPage } from "./modules/recetario/pages/RecetarioVerPage";
import { DetalleValePage } from "./modules/vales/pages/DetalleValePage";
import { ValesPage } from "./modules/vales/pages/ValesPage";
import { CalculadoraVelasPage } from "./modules/velas/pages/CalculadoraVelasPage";
import { DetalleReservaPage } from "./modules/talleres/pages/DetalleReservaPage";
import { TalleresPage } from "./modules/talleres/pages/TalleresPage";
import { RequireAuth } from "./shared/auth/RequireAuth";
import { AppShell } from "./shared/layout/AppShell";

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />

      <Route
        element={
          <RequireAuth>
            <AppShell />
          </RequireAuth>
        }
      >
        <Route path="/" element={<HomeRoute />} />
        <Route path="/caja" element={<CajaPage />} />
        <Route path="/caja/pagos-banco" element={<PagosSinVincularPage />} />
        <Route path="/caja/historial" element={<CajaHistorialPage />} />
        <Route path="/caja/historial/egresos-acumulado" element={<HistorialEgresosAcumuladoPage />} />
        <Route path="/con-sentido" element={<ConSentidoPage />} />
        <Route path="/con-sentido/ventas" element={<VentasPage />} />
        <Route path="/con-sentido/clientes" element={<ClientesPage />} />
        <Route path="/con-sentido/inventario" element={<InventarioConSentidoPage />} />
        <Route path="/con-sentido/velas" element={<CalculadoraVelasPage />} />
        <Route path="/con-sentido/concreto" element={<CalculadoraConcretoPage />} />
        <Route path="/talleres" element={<TalleresPage />} />
        <Route path="/talleres/:id" element={<DetalleReservaPage />} />
        <Route path="/insumos" element={<InsumosListPage />} />
        <Route path="/mesero" element={<MeseroPage />} />
        <Route path="/mesero/historial" element={<MeseroHistorialPage />} />
        <Route path="/migao" element={<MigaoPage />} />
        <Route path="/migao/historial" element={<MigaoHistorialPage />} />
        <Route path="/migao/historial-administrativo" element={<HistorialAdministrativoPage />} />
        <Route path="/migao/historial-cancelado" element={<HistorialCanceladosPage />} />
        <Route path="/migao/propinas" element={<HistorialPropinasPage />} />
        <Route path="/migao/inventario" element={<InventarioPage />} />
        <Route path="/migao/amasijos" element={<AmasijosPage />} />
        <Route path="/migao/editor-mesas" element={<EditorMesasPage />} />
        <Route path="/migao/cotizaciones" element={<CotizacionesPage />} />
        <Route path="/cocina" element={<CocinaPage />} />
        <Route path="/cocina/historial" element={<CocinaHistorialPage />} />
        <Route path="/pedidos" element={<PedidosPage />} />
        <Route path="/pedidos/rotulos" element={<RotulosPage />} />
        <Route path="/pedidos/:id" element={<DetallePedidoPage />} />
        <Route path="/vales" element={<ValesPage />} />
        <Route path="/vales/:id" element={<DetalleValePage />} />
        <Route path="/recetario" element={<RecetarioAdminPage />} />
        <Route path="/recetario/ver" element={<RecetarioVerPage />} />
        <Route path="/recetario/ver/:id" element={<RecetaDetallePage />} />
        <Route path="/menu" element={<MenuPage />} />
        <Route path="/tareas" element={<TareasPage />} />
        {/* <Route path="/tareas/tablero" element={<TableroPage />} /> */}
        <Route path="/usuarios" element={<UsuariosPage />} />
        <Route path="/reportes-financieros" element={<ReportesFinancierosPage />} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
