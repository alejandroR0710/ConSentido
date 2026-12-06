import { pool } from "../../../shared/db/pool";

export interface RolAuth {
  id: number;
  nombre: string;
}

export interface UsuarioAuth {
  id: string;
  nombre: string;
  email: string | null;
  numeroDocumento: string | null;
  passwordHash: string;
  roles: RolAuth[];
  activo: boolean;
}

async function obtenerRolesDeUsuario(usuarioId: string): Promise<RolAuth[]> {
  const result = await pool.query(
    `SELECT r.id, r.nombre
       FROM usuarios_roles ur
       JOIN roles r ON r.id = ur.rol_id
      WHERE ur.usuario_id = $1
      ORDER BY r.id ASC`,
    [usuarioId],
  );
  return result.rows;
}

/** Busca por correo O número de documento — cada usuario solo tiene uno de
 *  los dos guardado (ver el CHECK en la tabla), así que un único valor
 *  comparado contra ambas columnas identifica a lo sumo una fila. */
export async function findUsuarioByIdentificador(identificador: string): Promise<UsuarioAuth | null> {
  const result = await pool.query(
    `SELECT u.id, u.nombre, u.email, u.numero_documento, u.password_hash, u.activo
       FROM usuarios u
      WHERE u.email = $1 OR u.numero_documento = $1`,
    [identificador],
  );
  if (result.rowCount === 0) return null;
  const row = result.rows[0];
  return {
    id: row.id,
    nombre: row.nombre,
    email: row.email,
    numeroDocumento: row.numero_documento,
    passwordHash: row.password_hash,
    roles: await obtenerRolesDeUsuario(row.id),
    activo: row.activo,
  };
}

export async function findUsuarioById(id: string): Promise<UsuarioAuth | null> {
  const result = await pool.query(
    `SELECT u.id, u.nombre, u.email, u.numero_documento, u.password_hash, u.activo
       FROM usuarios u
      WHERE u.id = $1`,
    [id],
  );
  if (result.rowCount === 0) return null;
  const row = result.rows[0];
  return {
    id: row.id,
    nombre: row.nombre,
    email: row.email,
    numeroDocumento: row.numero_documento,
    passwordHash: row.password_hash,
    roles: await obtenerRolesDeUsuario(row.id),
    activo: row.activo,
  };
}

/** Módulos accesibles: unión de acceso explícito (usuarios_modulos) con los
 *  permisos de CUALQUIERA de los roles del usuario. */
export async function findModulosPermitidos(usuarioId: string, rolIds: number[]): Promise<string[]> {
  const result = await pool.query(
    `SELECT DISTINCT m.slug
       FROM modulos m
       LEFT JOIN usuarios_modulos um ON um.modulo_id = m.id AND um.usuario_id = $1
       LEFT JOIN permisos p ON p.modulo_id = m.id
       LEFT JOIN roles_permisos rp ON rp.permiso_id = p.id AND rp.rol_id = ANY($2)
      WHERE um.usuario_id IS NOT NULL OR rp.rol_id IS NOT NULL`,
    [usuarioId, rolIds],
  );
  return result.rows.map((r) => r.slug as string);
}

export async function updateUltimoLogin(usuarioId: string): Promise<void> {
  await pool.query(`UPDATE usuarios SET ultimo_login = now() WHERE id = $1`, [usuarioId]);
}
