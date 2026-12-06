import { useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { useAuth } from "../../../shared/auth/useAuth";
import { Modal } from "../../../shared/components/Modal";
import { usuariosApi, type Rol, type TipoIdentificador } from "../api";

interface NuevoUsuarioModalProps {
  roles: Rol[];
  onCerrar: () => void;
  onCreado: () => Promise<void> | void;
}

const campoClase =
  "w-full rounded-lg border border-brand-vanilla-dark bg-brand-vanilla px-3 py-2.5 text-sm text-brand-ink outline-none transition focus:border-brand-green-600 focus:ring-2 focus:ring-brand-green-600/20 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla";
const etiquetaClase = "mb-1 block text-xs font-medium text-brand-ink/80 dark:text-brand-vanilla/80";
const seccionClase =
  "mb-3 rounded-xl border border-brand-green-100 bg-brand-green-50/60 p-3 dark:border-brand-green-700/50 dark:bg-brand-green-700/10";
const tituloSeccionClase =
  "mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-brand-green-700 dark:text-brand-vanilla/70";

/**
 * Alta de un usuario del equipo. Super Root nunca aparece como opción acá
 * (ni siquiera para quien ya es Super Root) — ese rol no se asigna desde
 * este formulario, el backend lo rechaza igual si se intenta forzar por
 * API. Root sí es asignable, pero solo si quien crea ya es Super Root.
 */
export function NuevoUsuarioModal({ roles, onCerrar, onCreado }: NuevoUsuarioModalProps) {
  const { usuario } = useAuth();
  const esSuperRoot = usuario?.roles.includes("Super Root") ?? false;
  const rolesDisponibles = roles.filter((r) => r.nombre !== "Super Root" && (r.nombre !== "Root" || esSuperRoot));

  const [nombre, setNombre] = useState("");
  const [tipoIdentificador, setTipoIdentificador] = useState<TipoIdentificador>("email");
  const [identificador, setIdentificador] = useState("");
  const [password, setPassword] = useState("");
  const [rolIds, setRolIds] = useState<number[]>([]);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function alternarRol(id: number) {
    setRolIds((actual) => (actual.includes(id) ? actual.filter((r) => r !== id) : [...actual, id]));
  }

  const identificadorValido =
    tipoIdentificador === "email" ? /\S+@\S+\.\S+/.test(identificador.trim()) : identificador.trim().length >= 3;
  const nombreValido = nombre.trim().length >= 2;
  const passwordValida = password.length >= 6;
  const rolValido = rolIds.length > 0;
  const puedeGuardar = nombreValido && identificadorValido && passwordValida && rolValido;

  const faltantes = [
    !nombreValido && "el nombre (mínimo 2 caracteres)",
    !identificadorValido &&
      (tipoIdentificador === "email" ? "un correo válido" : "un documento (mínimo 3 caracteres)"),
    !passwordValida && "una contraseña de mínimo 6 caracteres",
    !rolValido && (rolesDisponibles.length === 0 ? "un rol (no hay roles disponibles para asignar)" : "al menos un rol"),
  ].filter((f): f is string => Boolean(f));

  async function crear() {
    if (!puedeGuardar) return;
    setGuardando(true);
    setError(null);
    try {
      await usuariosApi.crear({
        nombre: nombre.trim(),
        tipoIdentificador,
        identificador: identificador.trim(),
        password,
        rolIds,
      });
      await onCreado();
      onCerrar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo crear el usuario");
    } finally {
      setGuardando(false);
    }
  }

  return (
    <Modal titulo="Nuevo usuario" onCerrar={onCerrar} maxWidth="sm:max-w-lg">
      <div className={seccionClase}>
        <p className={tituloSeccionClase}>
          <span aria-hidden>👤</span> Datos de acceso
        </p>
        <label className={etiquetaClase}>Nombre</label>
        <input
          autoFocus
          value={nombre}
          onChange={(e) => setNombre(e.target.value)}
          placeholder="Ej. María González"
          className={`${campoClase} mb-3`}
        />

        <label className={etiquetaClase}>Iniciar sesión con</label>
        <select
          value={tipoIdentificador}
          onChange={(e) => setTipoIdentificador(e.target.value as TipoIdentificador)}
          className={`${campoClase} mb-2`}
        >
          <option value="email">Correo</option>
          <option value="documento">Número de documento</option>
        </select>
        <input
          type={tipoIdentificador === "email" ? "email" : "text"}
          value={identificador}
          onChange={(e) => setIdentificador(e.target.value)}
          placeholder={tipoIdentificador === "email" ? "ejemplo@correo.com" : "Ej. 1020304050"}
          className={`${campoClase} mb-3`}
        />

        <label className={etiquetaClase}>Contraseña</label>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Mínimo 6 caracteres"
          className={campoClase}
        />
      </div>

      <div className={seccionClase}>
        <p className={tituloSeccionClase}>
          <span aria-hidden>🔑</span> Roles
        </p>
        <div className="flex flex-col gap-1.5">
          {rolesDisponibles.map((r) => (
            <label key={r.id} className="flex items-center gap-2 text-sm text-brand-ink dark:text-brand-vanilla">
              <input type="checkbox" checked={rolIds.includes(r.id)} onChange={() => alternarRol(r.id)} />
              {r.nombre}
            </label>
          ))}
        </div>
        {!esSuperRoot && (
          <p className="mt-2 text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
            Solo Super Root puede asignar el rol Root.
          </p>
        )}
        <p className="mt-2 text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
          El rol Super Root no se asigna desde este formulario.
        </p>
      </div>

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}

      <button
        onClick={crear}
        disabled={guardando || !puedeGuardar}
        className="w-full rounded-lg bg-brand-green-700 px-4 py-3 font-semibold text-brand-vanilla transition hover:bg-brand-green-600 disabled:opacity-60"
      >
        {guardando ? "Creando..." : "Crear usuario"}
      </button>
      {!puedeGuardar && !guardando && faltantes.length > 0 && (
        <p className="mt-2 text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
          Falta: {faltantes.join(", ")}.
        </p>
      )}
    </Modal>
  );
}
