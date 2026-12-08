import { Request, Response, Router } from "express";
import { z } from "zod";
import { pool } from "../../shared/db/pool";
import { authMiddleware } from "../../shared/middlewares/auth.middleware";
import { requirePermission, tienePermiso } from "../../shared/middlewares/rbac.middleware";
import { asyncHandler } from "../../shared/utils/async-handler";
import { created, ok } from "../../shared/utils/response";
import * as service from "./tareas.service";

const FECHA_REGEX = /^\d{4}-\d{2}-\d{2}$/;

// `?fecha=` vacío (query present pero sin valor) llega a Zod como "" — se
// normaliza a `undefined` ANTES de validar el formato, así resolverFecha lo
// trata igual que "no vino" (resuelve "hoy"), en vez de que el regex de abajo
// lo rechace con un 400 por un valor que el caller nunca quiso mandar.
const fechaOpcionalSchema = z.preprocess(
  (valor) => (valor === "" ? undefined : valor),
  z.string().regex(FECHA_REGEX, "Formato de fecha inválido (YYYY-MM-DD)").optional(),
);

const diasSemanaSchema = z.array(z.number().int().min(1).max(7)).nullable();

const miasQuerySchema = z.object({ fecha: fechaOpcionalSchema });

const equipoQuerySchema = z.object({ fecha: fechaOpcionalSchema });

const cambiarEstadoSchema = z.object({
  estado: z.enum(["pendiente", "en_progreso", "completada", "omitida"]),
});

// Combinación rol/usuario y tipo/días-o-fecha NO se valida acá (eso es regla
// de negocio, no de forma): `tareas.service.ts::validarDestino` y
// `validarRecurrencia` ya la chequean y devuelven un 400 entendible — este
// esquema solo valida tipos/formato de cada campo suelto.
const crearPlantillaSchema = z.object({
  titulo: z.string().min(1).max(150),
  descripcion: z.string().nullable().optional(),
  rolId: z.number().int().positive().nullable().optional(),
  usuarioId: z.string().min(1).nullable().optional(),
  tipoRecurrencia: z.enum(["semanal", "unica"]),
  diasSemana: diasSemanaSchema.optional(),
  fechaUnica: z.string().regex(FECHA_REGEX, "Formato de fecha inválido (YYYY-MM-DD)").nullable().optional(),
  orden: z.number().int().optional(),
});

// `tipoRecurrencia` deliberadamente ausente — no es editable. rolId/usuarioId
// sí lo son (reasignar responsable) — exactamente uno de los dos cuando se
// manda alguno, lo valida tareas.service.ts::editarPlantilla (validarDestino).
const editarPlantillaSchema = z.object({
  titulo: z.string().min(1).max(150).optional(),
  descripcion: z.string().nullable().optional(),
  rolId: z.number().int().positive().nullable().optional(),
  usuarioId: z.string().min(1).nullable().optional(),
  orden: z.number().int().optional(),
  activo: z.boolean().optional(),
  diasSemana: diasSemanaSchema.optional(),
  fechaUnica: z.string().regex(FECHA_REGEX, "Formato de fecha inválido (YYYY-MM-DD)").nullable().optional(),
});

// Body de PATCH /plantillas/:id/ocurrencia ("solo esta fecha").
const editarOcurrenciaSchema = z.object({
  fecha: z.string().regex(FECHA_REGEX, "Formato de fecha inválido (YYYY-MM-DD)"),
  titulo: z.string().min(1).max(150).optional(),
  descripcion: z.string().nullable().optional(),
  rolId: z.number().int().positive().nullable().optional(),
  usuarioId: z.string().min(1).nullable().optional(),
});

const scrumQuerySchema = z.object({ fecha: fechaOpcionalSchema });

// "No vacío" real (tras trim) lo revalida tareas.service.ts::crearTareaScrum
// — acá solo se valida tipo/forma, igual que crearPlantillaSchema arriba.
const crearTareaScrumSchema = z.object({
  titulo: z.string().min(1).max(150),
  area: z.string().min(1).max(80),
  descripcion: z.string().nullable().optional(),
  fecha: fechaOpcionalSchema,
});

// Estados del tablero compartido — distinto del `cambiarEstadoSchema` de
// arriba (rutina diaria, 4 valores): acá son solo 3 y 'cerrada' es terminal.
const cambiarEstadoScrumSchema = z.object({
  estado: z.enum(["abierta", "en_progreso", "cerrada"]),
});

/**
 * "Hoy" para `GET /mias` y `GET /vista` cuando `fecha` no vino: se resuelve
 * contra la sesión MySQL (fija en -05:00, ver pool.ts), nunca con
 * `new Date()` de Node (que puede correr en otra zona horaria según el host).
 */
async function resolverFecha(fecha: string | undefined): Promise<string> {
  if (fecha) return fecha;
  const resultado = await pool.query<{ hoy: string }>("SELECT CURDATE() AS hoy");
  return resultado.rows[0].hoy;
}

export const tareasRouter = Router();
tareasRouter.use(authMiddleware);

tareasRouter.get(
  "/mias",
  requirePermission("tareas.ver_propias"),
  asyncHandler(async (req: Request, res: Response) => {
    const { fecha } = miasQuerySchema.parse(req.query);
    const fechaResuelta = await resolverFecha(fecha);
    const instancias = await service.obtenerTareasDelDia(req.auth!.usuarioId, req.auth!.rolIds, fechaResuelta);
    return ok(res, instancias);
  }),
);

tareasRouter.patch(
  "/instancias/:id/estado",
  requirePermission("tareas.ver_propias"),
  asyncHandler(async (req: Request, res: Response) => {
    const { estado } = cambiarEstadoSchema.parse(req.body);
    // Calculado acá (no reimplementado): el service solo recibe el booleano
    // ya resuelto y decide con él si puede tocar la tarea de otro usuario.
    const llamadorPuedeGestionar = await tienePermiso(req.auth!.rolIds, "tareas.gestionar");
    const instancia = await service.cambiarEstado({
      instanciaId: req.params.id,
      estado,
      llamadorId: req.auth!.usuarioId,
      llamadorPuedeGestionar,
    });
    return ok(res, instancia);
  }),
);

tareasRouter.get(
  "/plantillas/:id",
  requirePermission("tareas.gestionar"),
  asyncHandler(async (req: Request, res: Response) => {
    const plantilla = await service.obtenerPlantilla(req.params.id);
    return ok(res, plantilla);
  }),
);

tareasRouter.post(
  "/plantillas",
  requirePermission("tareas.gestionar"),
  asyncHandler(async (req: Request, res: Response) => {
    const datos = crearPlantillaSchema.parse(req.body);
    const plantilla = await service.crearPlantilla(
      {
        titulo: datos.titulo,
        descripcion: datos.descripcion ?? null,
        rolId: datos.rolId ?? null,
        usuarioId: datos.usuarioId ?? null,
        tipoRecurrencia: datos.tipoRecurrencia,
        diasSemana: datos.diasSemana ?? null,
        fechaUnica: datos.fechaUnica ?? null,
        orden: datos.orden ?? 0,
      },
      req.auth!.usuarioId,
    );
    return created(res, plantilla);
  }),
);

tareasRouter.patch(
  "/plantillas/:id",
  requirePermission("tareas.gestionar"),
  asyncHandler(async (req: Request, res: Response) => {
    const cambios = editarPlantillaSchema.parse(req.body);
    const plantilla = await service.editarPlantilla(req.params.id, cambios);
    return ok(res, plantilla);
  }),
);

// "Solo esta fecha" al editar una ocurrencia de una plantilla semanal — ver
// tareas.service.ts::editarSoloEstaFecha. "Esta y las próximas fechas" usa
// el PATCH de arriba directo (edita la serie completa).
tareasRouter.patch(
  "/plantillas/:id/ocurrencia",
  requirePermission("tareas.gestionar"),
  asyncHandler(async (req: Request, res: Response) => {
    const { fecha, ...cambios } = editarOcurrenciaSchema.parse(req.body);
    const plantilla = await service.editarSoloEstaFecha(req.params.id, fecha, cambios, req.auth!.usuarioId);
    return created(res, plantilla);
  }),
);

// Borrado lógico (activo = false) — ver tareas.service.ts::eliminarPlantilla.
tareasRouter.delete(
  "/plantillas/:id",
  requirePermission("tareas.gestionar"),
  asyncHandler(async (req: Request, res: Response) => {
    await service.eliminarPlantilla(req.params.id);
    return ok(res, { ok: true });
  }),
);

// Vista de equipo de Root/Super Root: el día completo de todo el mundo,
// colapsado por plantilla — ver tareas.service.ts::obtenerTareasDelDiaEquipo.
tareasRouter.get(
  "/equipo",
  requirePermission("tareas.gestionar"),
  asyncHandler(async (req: Request, res: Response) => {
    const { fecha } = equipoQuerySchema.parse(req.query);
    const fechaResuelta = await resolverFecha(fecha);
    const equipo = await service.obtenerTareasDelDiaEquipo(fechaResuelta);
    return ok(res, equipo);
  }),
);

// ---------------------------------------------------------------------------
// Tablero compartido por área (tipo Scrum).
// ---------------------------------------------------------------------------

tareasRouter.get(
  "/scrum",
  requirePermission("tareas.ver_propias"),
  asyncHandler(async (req: Request, res: Response) => {
    const { fecha } = scrumQuerySchema.parse(req.query);
    const fechaResuelta = await resolverFecha(fecha);
    const tablero = await service.listarTableroDelDia(fechaResuelta, req.auth!.usuarioId);
    return ok(res, tablero);
  }),
);

tareasRouter.post(
  "/scrum",
  requirePermission("tareas.gestionar"),
  asyncHandler(async (req: Request, res: Response) => {
    const datos = crearTareaScrumSchema.parse(req.body);
    const fechaResuelta = await resolverFecha(datos.fecha);
    const tarea = await service.crearTareaScrum(
      {
        titulo: datos.titulo,
        area: datos.area,
        descripcion: datos.descripcion ?? null,
        fecha: fechaResuelta,
      },
      req.auth!.usuarioId,
    );
    return created(res, tarea);
  }),
);

tareasRouter.post(
  "/scrum/:id/unirse",
  requirePermission("tareas.ver_propias"),
  asyncHandler(async (req: Request, res: Response) => {
    await service.unirseATareaScrum(req.params.id, req.auth!.usuarioId);
    return ok(res, { ok: true });
  }),
);

tareasRouter.post(
  "/scrum/:id/salir",
  requirePermission("tareas.ver_propias"),
  asyncHandler(async (req: Request, res: Response) => {
    await service.salirDeTareaScrum(req.params.id, req.auth!.usuarioId);
    return ok(res, { ok: true });
  }),
);

tareasRouter.patch(
  "/scrum/:id/estado",
  requirePermission("tareas.ver_propias"),
  asyncHandler(async (req: Request, res: Response) => {
    const { estado } = cambiarEstadoScrumSchema.parse(req.body);
    // Calculado acá (no reimplementado): mismo patrón que
    // PATCH /instancias/:id/estado arriba — el service solo recibe el
    // booleano ya resuelto y decide con él si puede cambiarle el estado a
    // la tarea de otro (no solo para cerrarla).
    const llamadorPuedeGestionar = await tienePermiso(req.auth!.rolIds, "tareas.gestionar");
    const tarea = await service.cambiarEstadoTareaScrum({
      tareaId: req.params.id,
      estado,
      llamadorId: req.auth!.usuarioId,
      llamadorPuedeGestionar,
    });
    return ok(res, tarea);
  }),
);
