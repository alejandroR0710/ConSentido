export interface UsuarioSesion {
  id: string;
  nombre: string;
  // Cada usuario tiene guardado uno u otro, nunca ambos (ver el CHECK en la
  // tabla usuarios) — cuál se usó para iniciar sesión depende de con qué se
  // creó la cuenta.
  email: string | null;
  numeroDocumento: string | null;
  // Un usuario puede tener varios roles a la vez (ej. Cajero + Mesero): sus
  // permisos, módulos y navegación son la UNIÓN de todos.
  roles: string[]; // nombres de rol: "Super Root", "Cajero", "Cocina", "Mesero"...
  modulos: string[]; // slugs de módulos permitidos: insumos, talleres, con_sentido, migao, pedidos, general
}

export interface AuthState {
  usuario: UsuarioSesion | null;
  accessToken: string | null;
  loading: boolean;
}
