// Contrato de los avisos con el e-commerce — espejo de
// apps/api/src/modules/pos-sync/pos-sync.types.ts en el repo del e-commerce.
//
// Un ítem vendible se identifica por (productId, variantId) del e-commerce:
// producto sin variantes = un ítem (variantId null); con variantes = un ítem
// por variante. En la tabla `productos` eso es `ecommerce_item_key`
// ("productId:variantId", variantId vacío si no tiene).

export interface ItemEcommerce {
  productId: string;
  variantId: string | null;
  sku: string;
  name: string;
  price: number; // precio "de físico", ya sin la comisión de Wompi
  salePrice: number | null;
  // Precio mayorista neto ("de físico") desde `wholesaleMinQty` unidades, sumando las variantes del
  // mismo producto; null/ausente = sin mayorista.
  wholesalePrice?: number | null;
  wholesaleMinQty?: number | null;
  wholesaleNote?: string | null;
  // Imagen propia del ítem (opcional) — si falta, se usa snap.imageUrl (ver recepcion.ts).
  imageUrl?: string | null;
  stock: number;
}

export interface SnapshotProducto {
  productId: string;
  name: string;
  category: string | null;
  // Nombre de cada categoría asignada directamente al producto MÁS sus
  // ancestros (el e-commerce ya resolvió la cadena, el POS no arma ningún
  // árbol), deduplicado, orden no garantizado. Opcional: avisos en vuelo de
  // antes de este cambio solo traen `category`.
  categories?: string[];
  imageUrl: string | null;
  published: boolean;
  deleted: boolean;
  items: ItemEcommerce[];
  // true = carga inicial / resincronización: el stock del e-commerce
  // reemplaza el del POS. false = el stock solo se toca al crear un ítem nuevo.
  setStock: boolean;
  emittedAt: string;
}

export interface DeltaStockEcommerce {
  productId: string;
  variantId: string | null;
  sku: string;
  delta: number; // con signo
  newStock: number;
  movementType: string;
  reason: string | null;
  occurredAt: string;
}

// Venta pagada en la tienda (pedido o reserva de taller) — espejo de SaleRecordedPayload del
// e-commerce. Se registra como venta de Con Sentido + ingreso por banco del turno abierto, SIN
// mover inventario (ver ventas_ecommerce.ts).
export interface ItemVentaEcommerce {
  productId: string | null;
  variantId: string | null;
  sku: string | null;
  name: string;
  quantity: number;
  unitPrice: number;
}

export interface VentaEcommerce {
  source: "ORDER" | "BOOKING";
  sourceId: string;
  number: string;
  total: number;
  paidAt: string;
  paymentMethod: "WOMPI" | "MANUAL";
  wompiTransactionId: string | null;
  customerName: string | null;
  items: ItemVentaEcommerce[];
  shipping: number;
  discount: number;
}

export interface AnulacionVentaEcommerce {
  source: "ORDER" | "BOOKING";
  sourceId: string;
  number: string;
  reason: "CANCELLED" | "REFUNDED";
  occurredAt: string;
}

export type EventoEntrante =
  | { eventId: string; type: "PRODUCT_SNAPSHOT"; payload: SnapshotProducto; createdAt?: string }
  | { eventId: string; type: "STOCK_DELTA"; payload: DeltaStockEcommerce; createdAt?: string }
  | { eventId: string; type: "SALE_RECORDED"; payload: VentaEcommerce; createdAt?: string }
  | { eventId: string; type: "SALE_REVERSED"; payload: AnulacionVentaEcommerce; createdAt?: string };

// Lo que el POS le manda al e-commerce.
export interface DeltaStockPos {
  productId: string | null;
  variantId: string | null;
  sku: string;
  delta: number; // con signo: una venta de 2 = -2
  kind: "SALE" | "ADJUSTMENT" | "RETURN";
  reason?: string;
}

export function claveItem(productId: string, variantId: string | null): string {
  return `${productId}:${variantId ?? ""}`;
}

// Respuesta del endpoint de consulta de stock del e-commerce (pull a demanda,
// no un aviso encolado — ver integracion_ecommerce/consulta.ts). Mismo ítem
// (productId, variantId) que el resto del contrato.
export interface StockEcommerceItem {
  productId: string;
  variantId: string | null;
  sku: string;
  stock: number;
}
