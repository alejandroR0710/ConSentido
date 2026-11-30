import { AppError } from "../../shared/utils/app-error";
import { configConsultaStock } from "./config";
import type { StockEcommerceItem } from "./tipos";

// Pull a demanda del stock del e-commerce — a diferencia de salida.ts (avisos
// encolados que se entregan solos), esto lo dispara un admin desde Inventario
// para comparar contra el stock del POS (ver con_sentido.service.ts::
// compararStockEcommerce). Requiere que el e-commerce tenga este endpoint:
// GET, header x-sync-key, responde { items: [{ productId, variantId, sku,
// stock }, ...] } de TODO su catálogo (publicado o no).
const TIMEOUT_MS = 15 * 1000;

export async function consultarStockEcommerce(): Promise<StockEcommerceItem[]> {
  const config = configConsultaStock();
  if (!config) {
    throw new AppError(400, "ECOMMERCE_STOCK_NO_CONFIGURADO", "Falta configurar ECOMMERCE_STOCK_URL para poder comparar el stock.");
  }

  let respuesta: Response;
  try {
    respuesta = await fetch(config.url, {
      headers: { "x-sync-key": config.clave },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new AppError(502, "ECOMMERCE_NO_RESPONDE", `No se pudo contactar al e-commerce: ${(err as Error).message || err}`);
  }
  const cuerpo = await respuesta.text().catch(() => "");
  if (!respuesta.ok) {
    throw new AppError(502, "ECOMMERCE_ERROR", `El e-commerce respondió con error (HTTP ${respuesta.status}).`);
  }

  let json: unknown;
  try {
    json = JSON.parse(cuerpo);
  } catch {
    throw new AppError(502, "ECOMMERCE_RESPUESTA_INVALIDA", "El e-commerce no respondió JSON válido.");
  }
  const items = (json as { items?: unknown })?.items;
  if (!Array.isArray(items)) {
    throw new AppError(502, "ECOMMERCE_RESPUESTA_INVALIDA", "La respuesta del e-commerce no trae 'items'.");
  }
  return items as StockEcommerceItem[];
}
