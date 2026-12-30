/** Sin tildes y en minúsculas, para comparar lo que se escribe con nombres y categorías. */
export function normalizar(texto: string): string {
  return texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/**
 * Filtra productos por lo que se escribe: coincide por nombre/SKU o por categoría. Los que coinciden
 * por nombre/SKU van primero; después, los que solo coinciden por su categoría (así escribir
 * "velas" lista también todos los productos de la categoría Velas). `ordenar = false` conserva el
 * orden original (para listas agrupadas por categoría).
 */
export function buscarProductos<T>(
  productos: T[],
  texto: string,
  campos: (p: T) => { nombre: (string | null | undefined)[]; categorias: (string | null | undefined)[] },
  ordenar = true,
): T[] {
  const termino = normalizar(texto.trim());
  if (!termino) return productos;
  const contiene = (vs: (string | null | undefined)[]) => vs.some((v) => !!v && normalizar(v).includes(termino));
  const porNombre: T[] = [];
  const porCategoria: T[] = [];
  const todos: T[] = [];
  for (const p of productos) {
    const c = campos(p);
    if (contiene(c.nombre)) {
      porNombre.push(p);
      todos.push(p);
    } else if (contiene(c.categorias)) {
      porCategoria.push(p);
      todos.push(p);
    }
  }
  return ordenar ? [...porNombre, ...porCategoria] : todos;
}

/** "Velas, Aromas" → ["Velas", "Aromas"]. */
export const separarCategorias = (s: string | null | undefined) => (s ? s.split(",").map((x) => x.trim()) : []);
