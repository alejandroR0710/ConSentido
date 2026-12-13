import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, resolveImageUrl } from "../../../shared/api/client";
import { Modal } from "../../../shared/components/Modal";
import { VisorImagenZoom } from "../../../shared/components/VisorImagenZoom";
import { formatearTextoBasico } from "../../../shared/format/texto";
import { agruparPorOrden } from "../agruparTickets";
import { migaoApi, type ItemCocina } from "../api";
import { labelArea } from "../areas";
import { audioDesbloqueado, desbloquearAudio, reproducirAlerta, reproducirPedidoNuevo } from "../beep";
import { useRegistrarRefresco } from "../../../shared/refresh/RefrescoContext";
import { formatCantidad } from "../format";

const REFRESCO_MS = 5000;
const MINUTOS_ALERTA = 12;
// Mientras una orden siga en espera (sin que Cocina la empiece a preparar), la
// alerta se repite cada este número de minutos en vez de sonar una sola vez.
const MINUTOS_REPETICION_ALERTA = 2;

function formatearHora(fechaIso: string) {
  return new Date(fechaIso).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
}

export function CocinaPage() {
  const [items, setItems] = useState<ItemCocina[]>([]);
  // Producto cuyo "Ver emplatado" está abierto — el preview se arma con lo
  // que ya trajo la cola de Cocina (sin navegar ni pedir nada aparte).
  const [itemEmplatadoAbierto, setItemEmplatadoAbierto] = useState<ItemCocina | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [procesandoId, setProcesandoId] = useState<string | null>(null);
  // Aviso NO bloqueante de stock bajo/negativo al descontar del inventario los
  // productos que salieron de cocina como "orden lista" — nunca bloquea.
  const [alertaInventario, setAlertaInventario] = useState<string | null>(null);
  // Si nadie tocó la pantalla en toda la sesión (tablet que solo se mira),
  // el AudioContext nunca se desbloquea con el toque global de AppShell — se
  // ofrece este botón explícito para no depender de eso.
  const [audioActivo, setAudioActivo] = useState(false);

  // null = todavía no hubo ninguna carga; evita el falso "pedido nuevo" del primer render.
  const idsConocidosRef = useRef<Set<number> | null>(null);
  // Última vez (epoch ms) que sonó la alerta de cada orden todavía en espera;
  // permite repetirla cada MINUTOS_REPETICION_ALERTA en vez de solo una vez, y
  // se olvida en cuanto la orden se empieza a preparar (deja de estar "en espera").
  const ultimaAlertaRef = useRef<Map<string, number>>(new Map());
  // Cuántas mutaciones (empezar a preparar / check / marcar listo) siguen en
  // curso ahora mismo — atrapa el caso en que YA había una en marcha cuando
  // el poll salió (pudo no haber terminado de comitear cuando el servidor
  // respondió el poll).
  const mutacionesEnCursoRef = useRef(0);
  // Sube en 1 cada vez que ARRANCA una mutación — a diferencia del contador
  // de arriba, ESTE nunca baja. Hace falta además del contador porque un
  // "¿hay algo en curso AHORA?" mirado solo antes y después del poll se le
  // escapa el caso más común del bug reportado: una mutación que arranca
  // DESPUÉS de que el poll ya salió y TERMINA POR COMPLETO antes de que el
  // poll responda — el contador vale 0 en los dos instantes en que se mira,
  // así que "parecía" que no hubo solape, y el poll aplicaba datos viejos
  // (de antes de la mutación) encima de los ya actualizados: el parpadeo que
  // se veía en pantalla. Con una versión que solo sube, cualquier mutación
  // que haya arrancado en algún punto DURANTE el viaje de un poll concreto
  // cambia el número, sin importar si ya terminó — y ese poll se descarta.
  const versionMutacionRef = useRef(0);

  async function cargar() {
    setAudioActivo(audioDesbloqueado());
    const habiaMutacionEnCurso = mutacionesEnCursoRef.current > 0;
    const versionAlPedir = versionMutacionRef.current;
    try {
      const cola = await migaoApi.listarColaCocina();
      if (habiaMutacionEnCurso || versionMutacionRef.current !== versionAlPedir) return;

      if (idsConocidosRef.current) {
        const hayPedidoNuevo = cola.some((item) => !idsConocidosRef.current!.has(item.id));
        if (hayPedidoNuevo) reproducirPedidoNuevo();
      }
      idsConocidosRef.current = new Set(cola.map((item) => item.id));

      const ahora = Date.now();
      for (const ticket of agruparPorOrden(cola)) {
        const pendientes = ticket.items.filter((i) => i.estado === "pendiente");
        if (pendientes.length === 0) {
          // Ya se empezó a preparar (o no tiene nada pendiente): deja de estar
          // "en espera", se olvida para que si vuelve a esperar algún día empiece de cero.
          ultimaAlertaRef.current.delete(ticket.ordenId);
          continue;
        }
        const inicioEspera = Math.min(...pendientes.map((i) => new Date(i.created_at).getTime()));
        const minutosEsperando = (ahora - inicioEspera) / 60000;
        if (minutosEsperando < MINUTOS_ALERTA) continue;

        const ultimaAlerta = ultimaAlertaRef.current.get(ticket.ordenId);
        if (ultimaAlerta === undefined || ahora - ultimaAlerta >= MINUTOS_REPETICION_ALERTA * 60000) {
          ultimaAlertaRef.current.set(ticket.ordenId, ahora);
          reproducirAlerta();
        }
      }

      setItems(cola);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cargar la cola de cocina");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    cargar();
    const intervalo = setInterval(cargar, REFRESCO_MS);
    return () => clearInterval(intervalo);
  }, []);

  useRegistrarRefresco(cargar);

  const tickets = useMemo(() => agruparPorOrden(items), [items]);

  /** Aplica al estado local los ítems que el backend acaba de devolver ya
   *  actualizados, en vez de esperar el próximo poll o pedir de nuevo la cola
   *  completa — evita un viaje de red extra por acción, que es justo lo que se
   *  siente como demora en un plan gratuito de Render/Supabase.
   *  Merge superficial (no reemplazo completo): estas mutaciones devuelven las
   *  columnas crudas de orden_items (RETURNING *), sin los JOIN de producto/mesa/
   *  mesero que trae listItemsCocina — reemplazar el objeto entero los borraría. */
  function aplicarActualizacion(actualizados: ItemCocina[]) {
    setItems((actual) => {
      const porId = new Map(actualizados.map((i) => [i.id, i]));
      return actual.map((i) => {
        const nuevo = porId.get(i.id);
        return nuevo ? { ...i, ...nuevo } : i;
      });
    });
  }

  async function empezarPreparar(ordenId: string) {
    mutacionesEnCursoRef.current++;
    versionMutacionRef.current++;
    setProcesandoId(ordenId);
    try {
      const actualizados = await migaoApi.empezarPreparar(ordenId);
      aplicarActualizacion(actualizados);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo empezar a preparar la orden");
    } finally {
      mutacionesEnCursoRef.current--;
      setProcesandoId(null);
    }
  }

  async function toggleCheck(item: ItemCocina) {
    mutacionesEnCursoRef.current++;
    versionMutacionRef.current++;
    // Optimista: se marca al instante en pantalla, sin esperar la ida y vuelta
    // al servidor (que en el plan gratuito de Render puede tardar segundos) —
    // si falla, se revierte al valor original.
    const nuevoValor = !item.listo_cocina;
    aplicarActualizacion([{ ...item, listo_cocina: nuevoValor }]);
    try {
      const actualizado = await migaoApi.marcarCheckItem(item.id, nuevoValor);
      aplicarActualizacion([actualizado]);
    } catch (err) {
      aplicarActualizacion([item]);
      setError(err instanceof ApiError ? err.message : "No se pudo marcar el producto");
    } finally {
      mutacionesEnCursoRef.current--;
    }
  }

  /** Chuleado masivo: marca (o desmarca) de una vez todos los productos ya en
   *  preparación de un ticket, para no tener que tocar uno por uno cuando ya
   *  está todo listo. Si alguno queda sin marcar, el próximo toque marca
   *  todos; si ya están todos marcados, el próximo toque los desmarca todos. */
  async function toggleCheckTodos(itemsPreparando: ItemCocina[]) {
    if (itemsPreparando.length === 0) return;
    mutacionesEnCursoRef.current++;
    versionMutacionRef.current++;
    const nuevoValor = !itemsPreparando.every((i) => i.listo_cocina);
    const originales = itemsPreparando.map((i) => ({ ...i }));
    aplicarActualizacion(itemsPreparando.map((i) => ({ ...i, listo_cocina: nuevoValor })));
    try {
      const actualizados = await Promise.all(
        itemsPreparando.map((i) => migaoApi.marcarCheckItem(i.id, nuevoValor)),
      );
      aplicarActualizacion(actualizados);
    } catch (err) {
      aplicarActualizacion(originales);
      setError(err instanceof ApiError ? err.message : "No se pudieron marcar los productos");
    } finally {
      mutacionesEnCursoRef.current--;
    }
  }

  async function marcarOrdenLista(ordenId: string) {
    mutacionesEnCursoRef.current++;
    versionMutacionRef.current++;
    setProcesandoId(ordenId);
    // Optimista: la orden sale de la cola de Cocina al instante, sin esperar
    // la ida y vuelta al servidor — si falla, se restauran sus ítems.
    const itemsDeLaOrden = items.filter((i) => i.orden_id === ordenId);
    setItems((actual) => actual.filter((i) => i.orden_id !== ordenId));
    try {
      const { alertasInventario } = await migaoApi.marcarOrdenLista(ordenId);
      setAlertaInventario(alertasInventario.length > 0 ? alertasInventario.join(" ") : null);
    } catch (err) {
      setItems((actual) => [...actual, ...itemsDeLaOrden]);
      setError(err instanceof ApiError ? err.message : "No se pudo marcar la orden como lista");
    } finally {
      mutacionesEnCursoRef.current--;
      setProcesandoId(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold text-brand-green-700 dark:text-brand-vanilla">Cocina</h1>
          <Link
            to="/cocina/historial"
            className="rounded-md border border-brand-vanilla-dark px-2 py-1 text-xs font-medium text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
          >
            🧾 Historial
          </Link>
        </div>
        <p className="text-sm text-brand-ink/70 dark:text-brand-vanilla/70">
          Un ticket por orden. "Empezar a preparar" mueve todo el ticket; el check es por producto. Se actualiza
          solo cada {REFRESCO_MS / 1000}s.
        </p>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {alertaInventario && (
        <p className="rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:border-amber-600 dark:bg-amber-950/20 dark:text-amber-400">
          {alertaInventario}
        </p>
      )}

      {!audioActivo && (
        <button
          onClick={() => {
            desbloquearAudio();
            reproducirPedidoNuevo();
            setAudioActivo(true);
          }}
          className="w-full rounded-lg border-2 border-dashed border-amber-500 bg-amber-50 px-4 py-3 text-left font-medium text-amber-700 hover:bg-amber-100 dark:border-amber-600 dark:bg-amber-950/20 dark:text-amber-400"
        >
          🔇 Toca aquí para activar el sonido de avisos de esta pantalla
        </button>
      )}

      {loading ? (
        <p className="text-brand-ink/60">Cargando...</p>
      ) : tickets.length === 0 ? (
        <p className="rounded-lg border border-brand-vanilla-dark p-8 text-center text-lg text-brand-ink/60 dark:border-brand-green-700">
          No hay pedidos pendientes. 🎉
        </p>
      ) : (
        // auto-fill en vez de puntos de quiebre fijos (sm/min-[480px]): el
        // ancho lógico CSS de la tablet de cocina (Lenovo TB-7305X) no se
        // pudo predecir con un breakpoint — depende del nivel de zoom del
        // navegador y del DPR reportado, que ya hicieron fallar dos ajustes
        // de punto de quiebre distintos. Con auto-fill, el navegador mismo
        // calcula cuántas columnas de al menos 300px caben en el ancho real
        // disponible, sin tener que adivinar ningún número de píxeles.
        <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">
          {tickets.map((ticket) => {
            const pendientes = ticket.items.filter((i) => i.estado === "pendiente");
            const preparando = ticket.items.filter((i) => i.estado === "preparando");
            const puedeMarcarListo =
              preparando.length > 0 && pendientes.length === 0 && preparando.every((i) => i.listo_cocina);
            const todosListos = preparando.length > 0 && preparando.every((i) => i.listo_cocina);
            const procesando = procesandoId === ticket.ordenId;
            const inicioEspera =
              pendientes.length > 0 ? Math.min(...pendientes.map((i) => new Date(i.created_at).getTime())) : null;
            const minutosEsperando = inicioEspera !== null ? (Date.now() - inicioEspera) / 60000 : 0;
            const vencido = pendientes.length > 0 && minutosEsperando >= MINUTOS_ALERTA;

            return (
              <div
                key={ticket.ordenId}
                className={`flex flex-col gap-3 rounded-xl p-4 shadow-sm dark:bg-brand-green-900 ${
                  vencido
                    ? "animate-pulse border-4 border-orange-600 bg-orange-50 dark:border-orange-500"
                    : "border-2 border-brand-green-600 bg-brand-vanilla dark:border-brand-green-700"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-3xl font-extrabold text-brand-green-700 dark:text-brand-vanilla">
                    Mesa {ticket.mesaNumero}
                    {ticket.mesaPiso && <span className="text-lg font-semibold"> ({labelArea(ticket.mesaPiso)})</span>}
                    {vencido && (
                      <span className="rounded-full bg-orange-600 px-2 py-0.5 text-xs font-bold text-white">
                        +{MINUTOS_ALERTA} min
                      </span>
                    )}
                  </span>
                  <div className="flex flex-col items-end gap-1">
                    <span className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">
                      {formatearHora(ticket.items[0].created_at)}
                    </span>
                    {preparando.length > 0 && (
                      <button
                        type="button"
                        onClick={() => toggleCheckTodos(preparando)}
                        aria-label="Marcar (o desmarcar) de una vez todos los productos de esta mesa"
                        title="Marcar (o desmarcar) de una vez todos los productos de esta mesa"
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded border-2 text-sm ${
                          todosListos
                            ? "border-brand-green-600 bg-brand-green-600 text-brand-vanilla"
                            : "border-brand-ink/40 dark:border-brand-vanilla/40"
                        }`}
                      >
                        {todosListos ? "✓" : ""}
                      </button>
                    )}
                  </div>
                </div>
                {ticket.meseroNombre && (
                  <div className="-mt-2 text-xs text-brand-ink/50 dark:text-brand-vanilla/50">
                    Mesero: {ticket.meseroNombre}
                  </div>
                )}

                {pendientes.length > 0 && (
                  <>
                    <ul className="flex flex-col gap-1">
                      {pendientes.map((item) => (
                        <li
                          key={item.id}
                          className="rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-lg font-semibold text-brand-ink dark:bg-amber-950/30 dark:text-brand-vanilla"
                        >
                          {formatCantidad(item.cantidad)}× {item.producto_nombre}
                          {(item.opciones_elegidas ?? []).map((o, i) =>
                            o.tipo === "adicional" ? (
                              <span
                                key={i}
                                className="mt-1 ml-1 inline-block rounded bg-amber-400 px-1.5 py-0.5 text-xs font-bold text-brand-ink dark:bg-amber-600 dark:text-brand-vanilla"
                              >
                                + {o.opcionNombre}
                              </span>
                            ) : (
                              <span key={i} className="mt-1 block text-sm font-normal text-brand-ink dark:text-brand-vanilla">
                                {o.opcionNombre}
                              </span>
                            ),
                          )}
                          {item.observaciones && (
                            <span className="mt-1 block w-fit rounded bg-amber-400 px-1.5 py-0.5 text-xs font-bold text-brand-ink dark:bg-amber-600 dark:text-brand-vanilla">
                              ⚠ {item.observaciones}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                    <button
                      onClick={() => empezarPreparar(ticket.ordenId)}
                      disabled={procesando}
                      className="w-full rounded-md border-2 border-amber-900 bg-amber-700 px-4 py-3 text-lg font-bold text-white hover:bg-amber-800 disabled:opacity-60"
                    >
                      {procesando
                        ? "Procesando..."
                        : preparando.length > 0
                          ? `Empezar a preparar (${pendientes.length} nuevo${pendientes.length > 1 ? "s" : ""})`
                          : "Empezar a preparar"}
                    </button>
                  </>
                )}

                {preparando.length > 0 && (
                  <ul className="flex flex-col gap-2">
                    {preparando.map((item) => (
                      <li key={item.id} className="flex gap-2">
                        <button
                          onClick={() => toggleCheck(item)}
                          className={`flex min-h-16 flex-1 items-center gap-3 rounded-md border-2 px-3 py-3 text-left ${
                            item.listo_cocina
                              ? "border-brand-green-600 bg-brand-green-50 dark:bg-brand-green-700/30"
                              : "border-brand-vanilla-dark dark:border-brand-green-700"
                          }`}
                        >
                          <span
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md border-2 text-xl ${
                              item.listo_cocina
                                ? "border-brand-green-600 bg-brand-green-600 text-brand-vanilla"
                                : "border-brand-ink/40 dark:border-brand-vanilla/40"
                            }`}
                          >
                            {item.listo_cocina ? "✓" : ""}
                          </span>
                          <span className="flex-1">
                            <span className="block text-lg font-semibold text-brand-ink dark:text-brand-vanilla">
                              {formatCantidad(item.cantidad)}× {item.producto_nombre}
                            </span>
                            {(item.opciones_elegidas ?? []).map((o, i) =>
                              o.tipo === "adicional" ? (
                                <span
                                  key={i}
                                  className="mt-1 ml-1 inline-block rounded bg-amber-400 px-1.5 py-0.5 text-xs font-bold text-brand-ink dark:bg-amber-600 dark:text-brand-vanilla"
                                >
                                  + {o.opcionNombre}
                                </span>
                              ) : (
                                <span key={i} className="mt-1 block text-sm font-normal text-brand-ink dark:text-brand-vanilla">
                                  {o.opcionNombre}
                                </span>
                              ),
                            )}
                            {item.observaciones && (
                              <span className="mt-1 block w-fit rounded bg-amber-400 px-1.5 py-0.5 text-xs font-bold text-brand-ink dark:bg-amber-600 dark:text-brand-vanilla">
                                ⚠ {item.observaciones}
                              </span>
                            )}
                          </span>
                        </button>
                        {item.receta_id && (
                          <button
                            onClick={() => setItemEmplatadoAbierto(item)}
                            title="Ver cómo se emplata este producto"
                            className="flex shrink-0 items-center gap-1 self-stretch rounded-md border-2 border-brand-green-600 bg-brand-green-50 px-2 text-[11px] font-semibold text-brand-green-700 hover:bg-brand-green-100 dark:bg-brand-green-700/30 dark:text-brand-vanilla dark:hover:bg-brand-green-700/50"
                          >
                            <span aria-hidden>📖</span>
                            Ver
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}

                {preparando.length > 0 && (
                  <button
                    onClick={() => marcarOrdenLista(ticket.ordenId)}
                    disabled={!puedeMarcarListo || procesando}
                    className="w-full rounded-md bg-brand-green-700 px-4 py-3 text-lg font-bold text-brand-vanilla hover:bg-brand-green-600 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {puedeMarcarListo ? "Marcar orden lista" : "Falta marcar todos los productos"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {itemEmplatadoAbierto &&
        (itemEmplatadoAbierto.emplatado_imagen_url ? (
          <VisorImagenZoom
            src={resolveImageUrl(itemEmplatadoAbierto.emplatado_imagen_url)!}
            alt={itemEmplatadoAbierto.emplatado_nombre ?? itemEmplatadoAbierto.producto_nombre}
            onCerrar={() => setItemEmplatadoAbierto(null)}
            encabezado={
              <>
                <p className="font-semibold">{itemEmplatadoAbierto.producto_nombre}</p>
                {itemEmplatadoAbierto.emplatado_guia && (
                  <p
                    className="mt-1 max-h-24 overflow-y-auto text-xs opacity-90"
                    dangerouslySetInnerHTML={{ __html: formatearTextoBasico(itemEmplatadoAbierto.emplatado_guia) }}
                  />
                )}
              </>
            }
          />
        ) : (
          <Modal
            titulo={itemEmplatadoAbierto.emplatado_nombre ?? "Emplatado"}
            onCerrar={() => setItemEmplatadoAbierto(null)}
          >
            {itemEmplatadoAbierto.emplatado_guia ? (
              <p
                className="whitespace-pre-wrap text-sm text-brand-ink dark:text-brand-vanilla"
                dangerouslySetInnerHTML={{ __html: formatearTextoBasico(itemEmplatadoAbierto.emplatado_guia) }}
              />
            ) : (
              <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">
                Esta presentación todavía no tiene foto ni guía.
              </p>
            )}
          </Modal>
        ))}
    </div>
  );
}
