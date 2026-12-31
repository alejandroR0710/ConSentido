export interface ModuloMeta {
  slug: string;
  label: string;
  path: string;
  icon: string; // emoji simple: se reemplaza fácilmente por un set de íconos real más adelante
  /**
   * Si se define, SOLO estos roles ven esta entrada (Super Root siempre la ve,
   * por su visión transversal). Necesario porque Mesero/Migao/Cocina comparten
   * el mismo slug "migao" pero son pantallas de sub-roles distintos: el acceso
   * a nivel de módulo no alcanza para saber cuál debe ver cada quién.
   */
  roles?: string[];
}

export const MODULES_META: ModuloMeta[] = [
  { slug: "migao", label: "Caja Migao", path: "/migao", icon: "🍽️", roles: ["Cajero"] },
  // Historial Migao ya no vive en el sidebar: Root/Super Root lo abren desde
  // el botón "Historial" en Caja Migao (ver MigaoPage.tsx); la ruta sigue
  // existiendo en App.tsx, solo cambia cómo se llega.
  // Cuentas con pago "administrativo" — no cuentan en Caja General, su propio
  // historial aparte (ver el guard en HistorialAdministrativoPage.tsx).
  {
    slug: "migao",
    label: "Historial Administrativo",
    path: "/migao/historial-administrativo",
    icon: "🗂️",
    roles: ["Super Root", "Root"],
  },
  // Órdenes canceladas: igual que Historial Migao, no vive en el sidebar —
  // se abre desde el botón "🚫 Órdenes canceladas" dentro de Historial
  // Migao (ver MigaoHistorialPage.tsx); la ruta sigue en App.tsx.
  { slug: "general", label: "Dashboard", path: "/", icon: "🏠" },
  { slug: "general", label: "Caja General", path: "/caja", icon: "💰", roles: ["Cajero"] },
  // Historial de Caja/Cocina/Mesero ya no viven en el sidebar: cada módulo
  // tiene su propio botón "Historial" arriba (CajaPage/CocinaPage/MeseroPage),
  // las rutas siguen existiendo en App.tsx, solo se llega por ese botón.
  { slug: "insumos", label: "Insumos", path: "/insumos", icon: "📦" },
  { slug: "con_sentido", label: "Caja Con Sentido", path: "/con-sentido", icon: "🛍️" },
  // Estimador de costo/precio de venta de velas — exclusivo de Root/Super Root.
  {
    slug: "con_sentido",
    label: "Costos de Velas",
    path: "/con-sentido/velas",
    icon: "🕯️",
    roles: ["Super Root", "Root"],
  },
  // Calculadora de precio de piezas de concreto (solo peso final → costo y
  // precio) — exclusivo de Root/Super Root, va justo debajo de la de velas.
  {
    slug: "con_sentido",
    label: "Precio de Concreto",
    path: "/con-sentido/concreto",
    icon: "🧱",
    roles: ["Super Root", "Root"],
  },
  { slug: "talleres", label: "Talleres", path: "/talleres", icon: "🎨" },
  { slug: "migao", label: "Mesero", path: "/mesero", icon: "📝", roles: ["Mesero"] },
  { slug: "migao", label: "Cocina", path: "/cocina", icon: "🍳", roles: ["Cocina"] },
  { slug: "migao", label: "Menú", path: "/menu", icon: "🗂️", roles: ["Administrador"] },
  // Administra stock (Root/Super Root/Cocina) — el Administrador no lo ve acá,
  // solo consulta el catálogo desde dentro del modal de producto del Menú.
  { slug: "migao", label: "Inventario", path: "/migao/inventario", icon: "📦", roles: ["Cocina"] },
  // Amasijos y bases preparadas — recomendación de preparación según disponibilidad.
  { slug: "migao", label: "Amasijos", path: "/migao/amasijos", icon: "🥐", roles: ["Super Root", "Root", "Cocina"] },
  // Editor del plano visual de mesas por área — exclusivo de Root/Super Root
  // (migao.mesas.administrar); Mesero/Cajero solo lo usan/ven, no lo editan.
  { slug: "migao", label: "Editor de mesas", path: "/migao/editor-mesas", icon: "🗺️", roles: ["Super Root", "Root"] },
  // Historial aparte de propinas (dinero del mesero, no cuenta en Caja
  // General) — exclusivo de Root/Super Root.
  { slug: "migao", label: "Historial de Propinas", path: "/migao/propinas", icon: "💵", roles: ["Super Root", "Root"] },
  // Presupuesto para un cliente, sin generar venta — lo usa quien atiende/cobra.
  {
    slug: "migao",
    label: "Cotizaciones",
    path: "/migao/cotizaciones",
    icon: "📄",
    roles: ["Super Root", "Root", "Cajero"],
  },
  { slug: "pedidos", label: "Pedidos", path: "/pedidos", icon: "📋" },
  // Recetario: Root/Super Root administran las recetas; Cocina (y también
  // Root/Super Root, para poder revisar cómo le queda) las navega en una
  // pantalla aparte, pensada para leerse mientras se cocina.
  { slug: "recetario", label: "Recetario", path: "/recetario", icon: "📖", roles: ["Super Root", "Root"] },
  { slug: "recetario", label: "Recetas", path: "/recetario/ver", icon: "🍲", roles: ["Super Root", "Root", "Cocina"] },
  // Tareas/Rutina diaria: sin filtro de roles, visible para los 6 roles —
  // Root/Super Root ven ahí mismo la vista de equipo con Agregar/Editar
  // (ya no hay una pantalla "Administrar" aparte, el backend sigue
  // validando el permiso tareas.gestionar en esos endpoints).
  { slug: "tareas", label: "Tareas", path: "/tareas", icon: "✅" },
  // Tablero compartido tipo Scrum — SUSPENDIDO a pedido del cliente
  // (2026-12-06): "olvidémonos de Tablero, quedémonos solo con Tareas". Se
  // deja comentado (no borrado) por si se quiere reactivar más adelante —
  // ver también la ruta comentada en App.tsx.
  // { slug: "tareas", label: "Tablero", path: "/tareas/tablero", icon: "🗒️" },
  // Gestor de usuarios: exclusivo de Root/Super Root, se ancla al final del
  // sidebar (ver MODULO_FINAL_PATH en RoleNav.tsx) en vez de mezclarse con el
  // resto de módulos operativos del día a día.
  { slug: "general", label: "Usuarios", path: "/usuarios", icon: "👥", roles: ["Super Root", "Root"] },
  // Pantalla propia y acotada del rol "Consulta financiera" (ver migración
  // 2026-12-31_rol_consulta_financiera.sql): solo ventas de Con Sentido/Migao
  // filtrables y exportables a Excel, sin nada más del Dashboard completo.
  { slug: "general", label: "Reportes Financieros", path: "/reportes-financieros", icon: "📊", roles: ["Consulta financiera"] },
];

/** Path que SIEMPRE se ancla al final del sidebar, después de los grupos en
 *  acordeón — no es "un módulo más" del negocio, es administración del propio
 *  sistema. Ver RoleNav.tsx. */
export const MODULO_FINAL_PATH = "/usuarios";

/**
 * No todos los roles necesitan una vista general: Mesero/Cocina/Cajero tienen
 * un único trabajo puntual y entran directo a su pantalla. Dashboard queda
 * reservado a roles con visión transversal del negocio. Estos mismos roles
 * también saltan el filtro por `roles` de MODULES_META (ven todo lo de su
 * módulo, no solo lo suyo). "Root" ve exactamente lo mismo que "Super Root"
 * (todas las vistas) — lo único que no tiene son los permisos de reinicio/
 * borrado de historial, que ya se filtran aparte a nivel de botón/backend.
 */
export const ROLES_CON_DASHBOARD = ["Super Root", "Root"];

/** A dónde aterriza cada rol al iniciar sesión, en vez del Dashboard genérico. */
export const ROLE_HOME: Record<string, string> = {
  Cajero: "/caja",
  Cocina: "/cocina",
  Mesero: "/mesero",
  Administrador: "/menu",
  "Consulta financiera": "/reportes-financieros",
};

export interface NavGroupMeta {
  slug: string;
  label: string;
  icon: string;
  /** Paths de MODULES_META que pertenecen a este grupo, en el orden a mostrar. */
  paths: string[];
}

/**
 * Agrupamiento puramente visual del sidebar (acordeón): no cambia el acceso
 * de nadie, solo cómo se organiza. MODULES_META se queda como array plano
 * (HomeRoute.tsx depende de esa forma para calcular a dónde aterriza cada
 * rol), este es un mapeo aparte que RoleNav usa para decidir qué items van
 * agrupados bajo un encabezado y cuáles quedan sueltos (Dashboard, Caja
 * General/Historial de Caja quedan sueltos por no estar en ningún grupo).
 */
export const NAV_GROUPS: NavGroupMeta[] = [
  {
    slug: "migao-grupo",
    label: "Migao",
    icon: "🍽️",
    paths: [
      "/migao",
      "/cocina",
      "/menu",
      "/mesero",
      "/migao/inventario",
      "/migao/amasijos",
      "/migao/editor-mesas",
      "/migao/historial-administrativo",
      "/migao/propinas",
      "/recetario",
      "/recetario/ver",
    ],
  },
  {
    slug: "con-sentido-grupo",
    label: "Con Sentido",
    icon: "🛍️",
    paths: ["/con-sentido", "/con-sentido/velas", "/con-sentido/concreto", "/pedidos", "/talleres"],
  },
  { slug: "insumos-grupo", label: "Insumos", icon: "📦", paths: ["/insumos"] },
];
