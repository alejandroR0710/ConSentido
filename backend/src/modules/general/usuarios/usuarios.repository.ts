import { pool } from "../../../shared/db/pool";

export interface Rol {
  id: number;
  nombre: string;
}

export interface UsuarioListado {
  id: string;
  nombre: string;
  email: string | null;
  numero_documento: string | null;
  roles: Rol[];
  activo: boolean;
  deleted_at: string | null;
  ultimo_login: string | null;
  created_at: string;
}

/** Roles de varios usuarios en un solo viaje a la DB (evita N+1 al listar). */
async function obtenerRolesPorUsuarios(usuarioIds: string[]): Promise<Map<string, Rol[]>> {
  const mapa = new Map<string, Rol[]>();
  if (usuarioIds.length === 0) return mapa;
  const result = await pool.query(
    `SELECT ur.usuario_id, r.id, r.nombre
       FROM usuarios_roles ur
       JOIN roles r ON r.id = ur.rol_id
      WHERE ur.usuario_id = ANY($1)
      ORDER BY r.id ASC`,
    [usuarioIds],
  );
  for (const row of result.rows) {
    const lista = mapa.get(row.usuario_id) ?? [];
    lista.push({ id: row.id, nombre: row.nombre });
    mapa.set(row.usuario_id, lista);
  }
  return mapa;
}

export async function listUsuarios(): Promise<UsuarioListado[]> {
  const result = await pool.query(
    `SELECT u.id, u.nombre, u.email, u.numero_documento, u.activo, u.deleted_at, u.ultimo_login, u.created_at
       FROM usuarios u
      ORDER BY (u.deleted_at IS NOT NULL) ASC, u.nombre ASC`,
  );
  const rolesPorUsuario = await obtenerRolesPorUsuarios(result.rows.map((u) => u.id));
  return result.rows.map((u) => ({ ...u, roles: rolesPorUsuario.get(u.id) ?? [] }));
}

export async function getUsuarioById(id: string): Promise<UsuarioListado | null> {
  const result = await pool.query(
    `SELECT u.id, u.nombre, u.email, u.numero_documento, u.activo, u.deleted_at, u.ultimo_login, u.created_at
       FROM usuarios u
      WHERE u.id = $1`,
    [id],
  );
  if (!result.rowCount) return null;
  const roles = (await obtenerRolesPorUsuarios([id])).get(id) ?? [];
  return { ...result.rows[0], roles };
}

export async function getRolById(id: number): Promise<Rol | null> {
  const result = await pool.query(`SELECT id, nombre FROM roles WHERE id = $1`, [id]);
  return result.rowCount ? result.rows[0] : null;
}

export async function getRolesByIds(ids: number[]): Promise<Rol[]> {
  const result = await pool.query(`SELECT id, nombre FROM roles WHERE id = ANY($1)`, [ids]);
  return result.rows;
}

export async function listRoles(): Promise<Rol[]> {
  const result = await pool.query(`SELECT id, nombre FROM roles ORDER BY id ASC`);
  return result.rows;
}

/** Usuarios activos (ni inactivos ni borrados) que tienen `rolId` entre sus
 *  roles — para expandir una plantilla de rol a las personas afectadas
 *  (ver tareas.service.ts). */
export async function listUsuariosActivosConRol(rolId: number): Promise<{ id: string; nombre: string }[]> {
  const result = await pool.query(
    `SELECT u.id, u.nombre
       FROM usuarios u
       JOIN usuarios_roles ur ON ur.usuario_id = u.id
      WHERE ur.rol_id = $1 AND u.activo = true AND u.deleted_at IS NULL
      ORDER BY u.nombre ASC`,
    [rolId],
  );
  return result.rows;
}

/** `rolIds[0]` queda como `usuarios.rol_id` (compatibilidad), pero el
 *  conjunto completo (sin duplicados) se guarda en `usuarios_roles`, la
 *  fuente de verdad real para permisos/módulos/navegación. */
export async function crearUsuario(params: {
  nombre: string;
  email: string | null;
  numeroDocumento: string | null;
  passwordHash: string;
  rolIds: number[];
}): Promise<UsuarioListado> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `INSERT INTO usuarios (nombre, email, numero_documento, password_hash, rol_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, nombre, email, numero_documento, activo, deleted_at, ultimo_login, created_at`,
      [params.nombre, params.email, params.numeroDocumento, params.passwordHash, params.rolIds[0]],
    );
    const usuarioId = result.rows[0].id;
    for (const rolId of new Set(params.rolIds)) {
      await client.query(`INSERT INTO usuarios_roles (usuario_id, rol_id) VALUES ($1, $2)`, [usuarioId, rolId]);
    }
    await client.query("COMMIT");
    const roles = await getRolesByIds(params.rolIds);
    return { ...result.rows[0], roles };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * SET dinámico: nombre/password/rol/activo son independientes (COALESCE de
 * toda la vida), pero el identificador es un par atado — cambiarlo significa
 * llenar UNA columna y limpiar la otra a la vez, algo que COALESCE no puede
 * expresar (nunca podría poner algo en null a propósito).
 */
export async function actualizarUsuario(
  id: string,
  params: {
    nombre?: string;
    passwordHash?: string;
    rolIds?: number[];
    activo?: boolean;
    identificador?: { tipo: "email" | "documento"; valor: string };
  },
): Promise<UsuarioListado | null> {
  const sets: string[] = [];
  const values: unknown[] = [id];

  function agregar(columna: string, valor: unknown) {
    values.push(valor);
    sets.push(`${columna} = $${values.length}`);
  }

  if (params.nombre !== undefined) agregar("nombre", params.nombre);
  if (params.passwordHash !== undefined) agregar("password_hash", params.passwordHash);
  if (params.rolIds !== undefined) agregar("rol_id", params.rolIds[0]);
  if (params.activo !== undefined) {
    agregar("activo", params.activo);
    // Reactivar una cuenta marcada como eliminada (deleted_at) la saca de
    // ese estado — no tendría sentido quedar "activa" y "eliminada" a la vez.
    if (params.activo === true) agregar("deleted_at", null);
  }
  if (params.identificador) {
    agregar("email", params.identificador.tipo === "email" ? params.identificador.valor : null);
    agregar("numero_documento", params.identificador.tipo === "documento" ? params.identificador.valor : null);
  }

  if (sets.length === 0) return getUsuarioById(id);

  // Sin cambio de roles: un solo UPDATE, como antes.
  if (params.rolIds === undefined) {
    const result = await pool.query(`UPDATE usuarios SET ${sets.join(", ")} WHERE id = $1 RETURNING id`, values);
    if (!result.rowCount) return null;
    return getUsuarioById(id);
  }

  // Con cambio de roles: reemplaza TODO el conjunto en usuarios_roles dentro
  // de la misma transacción que el UPDATE de usuarios.rol_id.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(`UPDATE usuarios SET ${sets.join(", ")} WHERE id = $1 RETURNING id`, values);
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query(`DELETE FROM usuarios_roles WHERE usuario_id = $1`, [id]);
    for (const rolId of new Set(params.rolIds)) {
      await client.query(`INSERT INTO usuarios_roles (usuario_id, rol_id) VALUES ($1, $2)`, [id, rolId]);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  return getUsuarioById(id);
}

/** Borrado físico — solo tiene éxito si el usuario nunca tuvo actividad (las FK
 *  sin ON DELETE CASCADE lo impiden con un 23503). Si falla por eso, el
 *  service cae a eliminarUsuarioSuave en su lugar. */
export async function eliminarUsuario(id: string): Promise<boolean> {
  const result = await pool.query(`DELETE FROM usuarios WHERE id = $1`, [id]);
  return (result.rowCount ?? 0) > 0;
}

/** Borrado suave: el usuario sigue existiendo (todo su historial sigue
 *  apuntando a su id sin tocar ninguna otra tabla), pero queda marcado como
 *  eliminado — también se desactiva, así los mismos checks de login que ya
 *  existen (auth.service.ts) le bloquean el acceso sin cambios ahí. */
export async function eliminarUsuarioSuave(id: string): Promise<boolean> {
  const result = await pool.query(
    `UPDATE usuarios SET deleted_at = NOW(), activo = false WHERE id = $1 AND deleted_at IS NULL`,
    [id],
  );
  return (result.rowCount ?? 0) > 0;
}
