/**
 * Canonical Order / Product / Finance Core Enricher for Return Orders (R1 & R2)
 * Single source of truth connecting `return_orders` with:
 * - Order Core (`orders` + `order_items`)
 * - Product Core (`sku_channel_mappings`, `inventory_catalog_variants`, `inventory`, `inventory_products`, active recipes)
 * - Finance Core (`batchEnrichOrderReadModels` -> `order_financials`, `finance_order_observations`)
 */

import { catalogImageUrl } from '../../../../../packages/contracts/channel-connector.contract.ts';
import { isGenuineCarrierTracking } from './order-metadata.util.ts';
import {
  batchEnrichOrderReadModels,
  type OrderFinanceSummary,
} from './order-read-model.service.ts';
import type { OrderLogisticsTimelineSummary } from './order-logistics-timeline.service.ts';

export type ShipXanhReturnStage =
  | 'REQUESTED'
  | 'WAITING_SHIP'
  | 'IN_TRANSIT'
  | 'SHIPPER_RETURNED'
  | 'RESTOCKED'
  | 'DAMAGED'
  | 'LOST';

export interface ReturnOrderItemPreview {
  readonly sku: string;
  readonly item_name: string;
  readonly quantity: number;
  readonly price: number;
  readonly image_url?: string | null;
  readonly variant_name?: string | null;
  readonly master_sku?: string | null;
  readonly warehouse_product_name?: string | null;
  readonly available_stock?: number | null;
  readonly warehouse_linked?: boolean;
}

export interface HydrateReturnOrderInput {
  readonly channel: string;
  readonly shopId: string;
  readonly orderSn: string;
  readonly status?: string | null;
  readonly totalAmount?: number | null;
  readonly buyerName?: string | null;
  readonly trackingNumber?: string | null;
  readonly shippingCarrier?: string | null;
  readonly paymentMethod?: string | null;
  readonly createdAtMs?: number | null;
  readonly updatedAtMs?: number | null;
  readonly repairTimestamps?: boolean;
  readonly items?: ReadonlyArray<{
    readonly sku: string;
    readonly itemName: string;
    readonly quantity: number;
    readonly price: number;
    readonly imageUrl?: string | null;
    readonly marketplaceItemId?: string | null;
    readonly marketplaceVariantId?: string | null;
  }>;
}

export interface RawOrderRowForReturns {
  readonly id: string;
  readonly order_sn: string;
  readonly shop_id: string;
  readonly channel: string;
  readonly status: string;
  readonly warehouse_status: string | null;
  readonly tracking_number: string | null;
  readonly shipping_carrier: string | null;
  readonly buyer_name: string | null;
  readonly total_amount: number;
  readonly created_at?: number | null;
  readonly updated_at?: number | null;
  readonly payment_method?: string | null;
  readonly payment_status?: string | null;
  readonly print_count?: number | null;
  readonly printed_at?: number | null;
}

export interface RawOrderItemRowForReturns {
  readonly id: string;
  readonly order_id: string;
  readonly order_sn: string;
  readonly sku: string;
  readonly item_name: string;
  readonly quantity: number;
  readonly price: number;
  readonly image_url: string | null;
  readonly marketplace_item_id?: string | null;
  readonly marketplace_variant_id?: string | null;
}

const REASON_VI_MAP: Record<string, string> = {
  DIFFERENT_DESCRIPTION: 'Sản phẩm khác với mô tả',
  NOT_AS_DESCRIBED: 'Sản phẩm không giống mô tả',
  WRONG_ITEM: 'Giao sai sản phẩm',
  DAMAGED: 'Hàng bể vỡ / hư hỏng',
  PHYSICAL_DAMAGE: 'Hàng bị bể vỡ / biến dạng',
  DAMAGED_BY_3PL: 'Hư hỏng trong quá trình vận chuyển',
  LOST_BY_3PL: 'Thất lạc trong quá trình vận chuyển',
  FUNCTIONAL_DAMAGE: 'Sản phẩm lỗi kỹ thuật / không hoạt động',
  DEFECTIVE: 'Sản phẩm bị lỗi',
  FAULTY: 'Sản phẩm bị lỗi / không hoạt động',
  MISSING_ITEM: 'Giao thiếu sản phẩm / phụ kiện',
  INCOMPLETE: 'Giao thiếu hàng / không đủ phụ kiện',
  NON_RECEIPT: 'Khách báo chưa nhận được hàng',
  NOT_RECEIPT: 'Khách báo chưa nhận được hàng',
  PARCEL_NOT_RECEIVED: 'Khách chưa nhận được kiện hàng',
  CHANGE_MIND: 'Khách đổi ý không muốn mua nữa',
  NO_LONGER_NEED: 'Khách không còn nhu cầu',
  BUYER_REMORSE: 'Khách đổi ý',
  COUNTERFEIT: 'Nghi ngờ hàng giả / hàng nhái',
  EXPIRED: 'Sản phẩm hết hạn sử dụng',
  SIZE_NOT_FIT: 'Kích thước / phân loại không vừa',
  FAILED_DELIVERY: 'Giao hàng không thành công',
  DELIVERY_FAILED: 'Giao hàng không thành công',
};

const PRESERVED_WAREHOUSE_STATUSES = new Set([
  'CHO_IN_DON',
  'DA_IN_DON',
  'CHO_DONG_GOI',
  'DA_DONG_GOI',
  'CHO_GIAO_HANG',
  'DA_GIAO_HANG',
  'KHIEU_NAI',
]);

export function normalizeReturnReasonVi(rawReason?: string | null, textReason?: string | null): string | null {
  const codeOrRaw = String(rawReason || '').trim();
  const detailText = String(textReason || '').trim();
  if (!codeOrRaw && !detailText) return null;

  const upperKey = codeOrRaw.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  const mapped = REASON_VI_MAP[upperKey];
  if (mapped) {
    if (detailText && detailText.toLowerCase() !== mapped.toLowerCase() && detailText.toUpperCase() !== upperKey) {
      return `${mapped} — ${detailText}`.slice(0, 500);
    }
    return mapped;
  }

  if (detailText && detailText !== codeOrRaw) {
    return (codeOrRaw ? `${codeOrRaw} — ${detailText}` : detailText).slice(0, 500);
  }
  return (codeOrRaw || detailText).slice(0, 500);
}

const orderItemsColsCache = new WeakMap<object, boolean>();

async function hasOrderItemsMarketplaceColsSafe(db: D1Database): Promise<boolean> {
  const cached = orderItemsColsCache.get(db as object);
  if (cached !== undefined) return cached;
  try {
    const res = await db.prepare('PRAGMA table_info(order_items);').all<{ name: string }>();
    const names = new Set((res.results ?? []).map((r) => String(r.name || '').trim().toLowerCase()));
    const hasBoth = names.has('marketplace_item_id') && names.has('marketplace_variant_id');
    orderItemsColsCache.set(db as object, hasBoth);
    return hasBoth;
  } catch {
    orderItemsColsCache.set(db as object, false);
    return false;
  }
}

export async function hydrateReturnOrderIntoOrderCore(
  db: D1Database,
  input: HydrateReturnOrderInput
): Promise<{ readonly orderId: string; readonly hydratedItems: number; readonly orderCreated: boolean }> {
  const cleanChannel = String(input.channel || '').trim().toLowerCase();
  const cleanShopId = String(input.shopId || '').trim();
  const cleanOrderSn = String(input.orderSn || '').trim();
  if (!cleanChannel || !cleanShopId || !cleanOrderSn) {
    return { orderId: '', hydratedItems: 0, orderCreated: false };
  }

  const nowMs = Date.now();
  const existing = await db
    .prepare(
      `SELECT id, status, warehouse_status, total_amount, buyer_name, tracking_number, shipping_carrier, created_at
         FROM orders
        WHERE shop_id = ? AND order_sn = ?
        LIMIT 1;`
    )
    .bind(cleanShopId, cleanOrderSn)
    .first<any>();

  let orderId = existing?.id ? String(existing.id) : `ord_${cleanChannel}_${cleanShopId}_${cleanOrderSn}`;
  const cleanStatus = String(input.status || '').trim().toUpperCase() || String(existing?.status || 'RETURNED');
  const nextWarehouseStatus =
    existing?.warehouse_status && PRESERVED_WAREHOUSE_STATUSES.has(String(existing.warehouse_status).toUpperCase())
      ? String(existing.warehouse_status)
      : 'CHO_XAC_NHAN';
  const cleanTracking =
    input.trackingNumber && isGenuineCarrierTracking(input.trackingNumber, cleanOrderSn)
      ? String(input.trackingNumber).trim()
      : null;
  const cleanCarrier =
    typeof input.shippingCarrier === 'string' && input.shippingCarrier.trim() ? input.shippingCarrier.trim() : null;
  const cleanBuyer = typeof input.buyerName === 'string' && input.buyerName.trim() ? input.buyerName.trim() : null;
  const amountVal =
    Number.isFinite(Number(input.totalAmount)) && Number(input.totalAmount) > 0
      ? Math.round(Number(input.totalAmount))
      : 0;
  const incomingCreatedTs =
    Number.isFinite(Number(input.createdAtMs)) && Number(input.createdAtMs) > 0
      ? Math.trunc(Number(input.createdAtMs))
      : 0;
  const incomingUpdatedTs =
    Number.isFinite(Number(input.updatedAtMs)) && Number(input.updatedAtMs) > 0
      ? Math.trunc(Number(input.updatedAtMs))
      : incomingCreatedTs;
  const createdTs =
    input.repairTimestamps && incomingCreatedTs > 0
      ? incomingCreatedTs
      : Number(existing?.created_at || 0) > 0
        ? Number(existing.created_at)
        : incomingCreatedTs > 0
          ? incomingCreatedTs
          : incomingUpdatedTs;
  const updatedTs = incomingUpdatedTs;
  void nowMs;

  let orderCreated = false;
  if (!existing) {
    await db
      .prepare(
        `INSERT INTO orders (
           id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency,
           buyer_name, tracking_number, shipping_carrier, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'VND', ?, ?, ?, ?, ?)
         ON CONFLICT(order_sn) DO UPDATE SET
           buyer_name = COALESCE(NULLIF(TRIM(orders.buyer_name), ''), excluded.buyer_name),
           tracking_number = COALESCE(NULLIF(TRIM(orders.tracking_number), ''), excluded.tracking_number),
           shipping_carrier = COALESCE(NULLIF(TRIM(orders.shipping_carrier), ''), excluded.shipping_carrier),
           total_amount = CASE WHEN orders.total_amount > 0 THEN orders.total_amount ELSE excluded.total_amount END,
           created_at = CASE WHEN orders.created_at <= 0 AND excluded.created_at > 0 THEN excluded.created_at ELSE orders.created_at END,
           updated_at = CASE WHEN excluded.updated_at > 0 THEN MAX(orders.updated_at, excluded.updated_at) ELSE orders.updated_at END
         WHERE orders.shop_id = excluded.shop_id;`
      )
      .bind(
        orderId,
        cleanShopId,
        cleanOrderSn,
        cleanChannel,
        cleanStatus,
        nextWarehouseStatus,
        amountVal,
        cleanBuyer,
        cleanTracking,
        cleanCarrier,
        createdTs,
        updatedTs
      )
      .run();

    const persisted = await db
      .prepare('SELECT id FROM orders WHERE shop_id = ? AND order_sn = ? LIMIT 1;')
      .bind(cleanShopId, cleanOrderSn)
      .first<{ id: string }>();
    if (!persisted?.id) {
      return { orderId: '', hydratedItems: 0, orderCreated: false };
    }
    orderId = String(persisted.id);
    orderCreated = orderId === `ord_${cleanChannel}_${cleanShopId}_${cleanOrderSn}`;
  } else {
    const useRepair = Boolean(input.repairTimestamps && incomingCreatedTs > 0);
    await db
      .prepare(
        useRepair
          ? `UPDATE orders
                SET buyer_name = COALESCE(NULLIF(TRIM(buyer_name), ''), ?),
                    tracking_number = COALESCE(NULLIF(TRIM(tracking_number), ''), ?),
                    shipping_carrier = COALESCE(NULLIF(TRIM(shipping_carrier), ''), ?),
                    total_amount = CASE WHEN total_amount > 0 THEN total_amount ELSE ? END,
                    created_at = ?,
                    updated_at = MAX(updated_at, ?)
              WHERE id = ? AND shop_id = ?;`
          : `UPDATE orders
                SET buyer_name = COALESCE(NULLIF(TRIM(buyer_name), ''), ?),
                    tracking_number = COALESCE(NULLIF(TRIM(tracking_number), ''), ?),
                    shipping_carrier = COALESCE(NULLIF(TRIM(shipping_carrier), ''), ?),
                    total_amount = CASE WHEN total_amount > 0 THEN total_amount ELSE ? END,
                    created_at = CASE WHEN created_at <= 0 AND ? > 0 THEN ? ELSE created_at END,
                    updated_at = CASE WHEN ? > 0 THEN MAX(updated_at, ?) ELSE updated_at END
              WHERE id = ? AND shop_id = ?;`
      )
      .bind(
        ...(useRepair
          ? [cleanBuyer, cleanTracking, cleanCarrier, amountVal, incomingCreatedTs, updatedTs || incomingCreatedTs, orderId, cleanShopId]
          : [cleanBuyer, cleanTracking, cleanCarrier, amountVal, incomingCreatedTs, incomingCreatedTs, updatedTs, updatedTs, orderId, cleanShopId])
      )
      .run();
  }

  let hydratedItems = 0;
  const incomingItems = Array.isArray(input.items) ? input.items.filter((x) => x && (x.sku || x.itemName)) : [];
  if (incomingItems.length > 0) {
    const existingItemsRes = await db
      .prepare('SELECT id, image_url, price FROM order_items WHERE order_id = ?;')
      .bind(orderId)
      .all<{ id: string; image_url: string | null; price: number }>();
    const existingItems = existingItemsRes.results ?? [];
    const existingNeedsEnrich =
      existingItems.length === 0 ||
      existingItems.every((it) => !it.image_url && Number(it.price || 0) <= 0);

    if (existingNeedsEnrich) {
      const hasIdentityCols = await hasOrderItemsMarketplaceColsSafe(db);
      const stmts: D1PreparedStatement[] = [
        db.prepare('DELETE FROM order_items WHERE order_id = ?;').bind(orderId),
      ];
      for (let idx = 0; idx < incomingItems.length; idx++) {
        const it = incomingItems[idx];
        const skuVal = String(it.sku || it.itemName || 'NOSKU').trim();
        const nameVal = String(it.itemName || skuVal).trim();
        const qtyVal = Math.max(1, Math.trunc(Number(it.quantity || 1) || 1));
        const priceVal = Number.isFinite(Number(it.price)) && Number(it.price) > 0 ? Math.round(Number(it.price)) : 0;
        const imgVal = typeof it.imageUrl === 'string' && it.imageUrl.trim() ? it.imageUrl.trim() : null;
        const itemRowId = `item_${orderId}_${idx}`;

        if (hasIdentityCols) {
          stmts.push(
            db
              .prepare(
                `INSERT INTO order_items (
                   id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at, marketplace_item_id, marketplace_variant_id
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
              )
              .bind(
                itemRowId,
                orderId,
                cleanOrderSn,
                skuVal,
                nameVal,
                qtyVal,
                priceVal,
                imgVal,
                createdTs,
                it.marketplaceItemId ? String(it.marketplaceItemId).trim() : null,
                it.marketplaceVariantId ? String(it.marketplaceVariantId).trim() : null
              )
          );
        } else {
          stmts.push(
            db
              .prepare(
                `INSERT INTO order_items (
                   id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`
              )
              .bind(itemRowId, orderId, cleanOrderSn, skuVal, nameVal, qtyVal, priceVal, imgVal, createdTs)
          );
        }
        hydratedItems++;
      }
      await db.batch(stmts);
    }
  }

  return { orderId, hydratedItems, orderCreated };
}

export async function loadScopedOrdersMap(
  db: D1Database,
  pairs: ReadonlyArray<{ readonly shop_id: string; readonly order_sn: string }>
): Promise<Map<string, RawOrderRowForReturns>> {
  const map = new Map<string, RawOrderRowForReturns>();
  const cleanSns = Array.from(new Set(pairs.map((p) => String(p.order_sn || '').trim()).filter(Boolean)));
  const wantedPairs = new Set(pairs.map((p) => `${String(p.shop_id || '').trim()}\0${String(p.order_sn || '').trim()}`));
  if (cleanSns.length === 0) return map;

  let hasPrintCols = false;
  try {
    const pragma = await db.prepare('PRAGMA table_info(orders);').all<{ name: string }>();
    const names = new Set((pragma.results ?? []).map((r) => String(r.name || '').toLowerCase()));
    hasPrintCols = names.has('print_count') && names.has('printed_at') && names.has('payment_method');
  } catch {
    hasPrintCols = false;
  }

  const extraCols = hasPrintCols ? ', payment_method, payment_status, print_count, printed_at' : '';
  for (let i = 0; i < cleanSns.length; i += 30) {
    const chunk = cleanSns.slice(i, i + 30);
    const ph = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT id, order_sn, shop_id, channel, status, warehouse_status, tracking_number, shipping_carrier, buyer_name, total_amount, created_at, updated_at${extraCols}
           FROM orders
          WHERE order_sn IN (${ph});`
      )
      .bind(...chunk)
      .all<RawOrderRowForReturns>();
    for (const r of res.results ?? []) {
      const pairKey = `${String(r.shop_id || '').trim()}\0${String(r.order_sn || '').trim()}`;
      if (wantedPairs.has(pairKey)) {
        map.set(pairKey, r);
      }
    }
  }
  return map;
}

export async function loadOrderItemsByOrderId(
  db: D1Database,
  orderIds: ReadonlyArray<string>
): Promise<Map<string, RawOrderItemRowForReturns[]>> {
  const map = new Map<string, RawOrderItemRowForReturns[]>();
  const unique = Array.from(new Set(orderIds.filter(Boolean)));
  if (unique.length === 0) return map;

  const hasIdCols = await hasOrderItemsMarketplaceColsSafe(db);
  const extraCols = hasIdCols ? ', marketplace_item_id, marketplace_variant_id' : '';

  for (let i = 0; i < unique.length; i += 30) {
    const chunk = unique.slice(i, i + 30);
    const ph = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT id, order_id, order_sn, sku, item_name, quantity, price, image_url${extraCols}
           FROM order_items
          WHERE order_id IN (${ph});`
      )
      .bind(...chunk)
      .all<RawOrderItemRowForReturns>();
    for (const r of res.results ?? []) {
      const list = map.get(r.order_id) ?? [];
      list.push(r);
      map.set(r.order_id, list);
    }
  }
  return map;
}

export async function batchEnrichReturnItemsWithProductCore(
  db: D1Database,
  returnRows: ReadonlyArray<{ readonly shop_id: string; readonly channel: string; readonly order_sn: string }>,
  ordersMap: ReadonlyMap<string, RawOrderRowForReturns>,
  itemsByOrderId: ReadonlyMap<string, ReadonlyArray<RawOrderItemRowForReturns>>
): Promise<Map<string, ReadonlyArray<ReturnOrderItemPreview>>> {
  const result = new Map<string, ReturnOrderItemPreview[]>();
  const shopIds = Array.from(new Set(returnRows.map((r) => String(r.shop_id || '').trim()).filter(Boolean)));

  const extSkus = new Set<string>();
  const itemIds = new Set<string>();
  for (const r of returnRows) {
    const ord = ordersMap.get(`${r.shop_id}\0${r.order_sn}`);
    if (!ord) continue;
    for (const it of itemsByOrderId.get(ord.id) ?? []) {
      if (it.sku) extSkus.add(String(it.sku).trim());
      if (it.marketplace_item_id) itemIds.add(String(it.marketplace_item_id).trim());
    }
  }

  // 1. Catalog variants + active recipes (0016 / 0014 optional in minimal unit mocks)
  const catalogByItemVar = new Map<string, any>();
  const catalogByShopSku = new Map<string, any>();
  const masterSkuByRecipeKey = new Map<string, string>();
  if (shopIds.length > 0 && (itemIds.size > 0 || extSkus.size > 0)) {
    try {
      const shopPh = shopIds.map(() => '?').join(', ');
      const catRes = await db
        .prepare(
          `SELECT c.channel, c.shop_id, c.item_id, c.variant_id, c.content_json, comp.master_sku
             FROM inventory_catalog_variants c
             LEFT JOIN inventory_active_recipe_versions a
               ON a.channel = c.channel AND a.shop_id = c.shop_id AND a.item_id = c.item_id AND a.variant_id = c.variant_id
             LEFT JOIN inventory_variant_recipe_components comp
               ON comp.recipe_version_id = a.recipe_version_id
            WHERE c.shop_id IN (${shopPh}) AND c.retired_at IS NULL
            LIMIT 1000;`
        )
        .bind(...shopIds)
        .all<any>();
      for (const cr of catRes.results ?? []) {
        let parsed: any = null;
        try {
          parsed = JSON.parse(String(cr.content_json || '{}'));
        } catch {
          parsed = null;
        }
        if (!parsed) continue;
        const ivKey = `${cr.shop_id}\0${cr.item_id}\0${cr.variant_id}`;
        catalogByItemVar.set(ivKey, parsed);
        const extSku = String(parsed.externalSku || '').trim();
        if (extSku) {
          catalogByShopSku.set(`${cr.shop_id}\0${extSku.toLowerCase()}`, parsed);
        }
        if (cr.master_sku) {
          masterSkuByRecipeKey.set(ivKey, String(cr.master_sku).trim());
          if (extSku) {
            masterSkuByRecipeKey.set(`${cr.shop_id}\0sku\0${extSku.toLowerCase()}`, String(cr.master_sku).trim());
          }
        }
      }
    } catch {
      // Optional tables absent in older mocks
    }
  }

  // 2. `sku_channel_mappings` fallback by (shop_id, external_sku)
  const mappedMasterByShopSku = new Map<string, string>();
  if (shopIds.length > 0 && extSkus.size > 0) {
    try {
      const shopPh = shopIds.map(() => '?').join(', ');
      const skuList = Array.from(extSkus);
      for (let i = 0; i < skuList.length; i += 40) {
        const chunk = skuList.slice(i, i + 40);
        const skuPh = chunk.map(() => '?').join(', ');
        const mapRes = await db
          .prepare(
            `SELECT shop_id, external_sku, master_sku
               FROM sku_channel_mappings
              WHERE shop_id IN (${shopPh}) AND external_sku IN (${skuPh});`
          )
          .bind(...shopIds, ...chunk)
          .all<{ shop_id: string; external_sku: string; master_sku: string }>();
        for (const mr of mapRes.results ?? []) {
          mappedMasterByShopSku.set(
            `${mr.shop_id}\0${String(mr.external_sku || '').trim().toLowerCase()}`,
            String(mr.master_sku || '').trim()
          );
        }
      }
    } catch {
      // Optional mapping table
    }
  }

  // 3. Load master `inventory` + `inventory_products` records
  const masterCandidates = new Set<string>([
    ...Array.from(masterSkuByRecipeKey.values()),
    ...Array.from(mappedMasterByShopSku.values()),
    ...Array.from(extSkus),
  ]);
  const invBySkuLower = new Map<string, any>();
  const masterList = Array.from(masterCandidates).filter(Boolean);
  for (let i = 0; i < masterList.length; i += 40) {
    const chunk = masterList.slice(i, i + 40);
    const ph = chunk.map(() => '?').join(', ');
    try {
      const invRes = await db
        .prepare(
          `SELECT i.sku, i.product_name, i.stock_quantity, i.reserved_quantity, i.selling_price,
                  p.variant_name, p.unit_price, p.owner_image_url
             FROM inventory i
             LEFT JOIN inventory_products p ON p.sku = i.sku
            WHERE i.sku IN (${ph});`
        )
        .bind(...chunk)
        .all<any>();
      for (const ir of invRes.results ?? []) {
        invBySkuLower.set(String(ir.sku || '').trim().toLowerCase(), ir);
      }
      const unresolved = chunk.filter((s) => !invBySkuLower.has(s.toLowerCase()));
      if (unresolved.length > 0 && unresolved.length <= 20) {
        const invCiRes = await db
          .prepare(
            `SELECT i.sku, i.product_name, i.stock_quantity, i.reserved_quantity, i.selling_price,
                    p.variant_name, p.unit_price, p.owner_image_url
               FROM inventory i
               LEFT JOIN inventory_products p ON p.sku = i.sku
              WHERE LOWER(i.sku) IN (${unresolved.map(() => 'LOWER(?)').join(', ')});`
          )
          .bind(...unresolved)
          .all<any>();
        for (const ir of invCiRes.results ?? []) {
          invBySkuLower.set(String(ir.sku || '').trim().toLowerCase(), ir);
        }
      }
    } catch {
      try {
        const invBasicRes = await db
          .prepare(
            `SELECT sku, product_name, stock_quantity, reserved_quantity, selling_price
               FROM inventory
              WHERE sku IN (${ph});`
          )
          .bind(...chunk)
          .all<any>();
        for (const ir of invBasicRes.results ?? []) {
          invBySkuLower.set(String(ir.sku || '').trim().toLowerCase(), ir);
        }
      } catch {
        // Minimal fixture without inventory table
      }
    }
  }

  for (const r of returnRows) {
    const pairKey = `${r.shop_id}\0${r.order_sn}`;
    const ord = ordersMap.get(pairKey);
    if (!ord) {
      result.set(pairKey, []);
      continue;
    }
    const rawItems = itemsByOrderId.get(ord.id) ?? [];
    const enrichedItems: ReturnOrderItemPreview[] = rawItems.map((it) => {
      const cleanSku = String(it.sku || '').trim();
      const lowerSku = cleanSku.toLowerCase();
      const ivKey =
        it.marketplace_item_id && it.marketplace_variant_id
          ? `${r.shop_id}\0${it.marketplace_item_id}\0${it.marketplace_variant_id}`
          : '';
      const cat = (ivKey ? catalogByItemVar.get(ivKey) : null) || catalogByShopSku.get(`${r.shop_id}\0${lowerSku}`) || null;

      let resolvedMaster =
        (ivKey ? masterSkuByRecipeKey.get(ivKey) : null) ||
        masterSkuByRecipeKey.get(`${r.shop_id}\0sku\0${lowerSku}`) ||
        mappedMasterByShopSku.get(`${r.shop_id}\0${lowerSku}`) ||
        null;

      let inv = resolvedMaster ? invBySkuLower.get(resolvedMaster.toLowerCase()) : null;
      if (!inv && lowerSku) {
        const directInv = invBySkuLower.get(lowerSku);
        if (directInv) {
          inv = directInv;
          resolvedMaster = String(directInv.sku);
        }
      }

      const safeOwnerImg =
        typeof inv?.owner_image_url === 'string' && /^\/?assets\/[A-Za-z0-9._\-\/]+$/.test(inv.owner_image_url.trim())
          ? inv.owner_image_url.trim()
          : catalogImageUrl(inv?.owner_image_url);
      const resolvedImg =
        catalogImageUrl(it.image_url) ||
        safeOwnerImg ||
        catalogImageUrl(cat?.imageUrl) ||
        catalogImageUrl(cat?.itemImageUrl) ||
        null;

      const priceNum = Number(it.price || 0);
      const resolvedPrice =
        priceNum > 0
          ? Math.round(priceNum)
          : Math.round(Number(cat?.price || inv?.selling_price || inv?.unit_price || 0) || 0);

      const availableStock =
        inv && Number.isFinite(Number(inv.stock_quantity))
          ? Math.max(0, Number(inv.stock_quantity) - Number(inv.reserved_quantity || 0))
          : null;

      return {
        sku: cleanSku,
        item_name: String(it.item_name || cleanSku || ''),
        quantity: Number(it.quantity || 1),
        price: resolvedPrice,
        image_url: resolvedImg,
        variant_name: (inv?.variant_name || cat?.variantName || null) as string | null,
        master_sku: resolvedMaster,
        warehouse_product_name: inv?.product_name ? String(inv.product_name) : null,
        available_stock: availableStock,
        warehouse_linked: Boolean(resolvedMaster),
      };
    });
    result.set(pairKey, enrichedItems);
  }

  return result;
}

export async function batchLoadFinanceCoreForReturns(
  db: D1Database,
  bucket: R2Bucket | undefined,
  ordersMap: ReadonlyMap<string, RawOrderRowForReturns>,
  fallbackRows: ReadonlyArray<{ readonly shop_id: string; readonly order_sn: string; readonly channel: string; readonly total_amount?: number }>
): Promise<Map<string, OrderFinanceSummary>> {
  const inputs: Array<{
    readonly shop_id: string;
    readonly order_sn: string;
    readonly channel: string;
    readonly status?: string | null;
    readonly total_amount?: number | null;
    readonly tracking_number?: string | null;
    readonly shipping_carrier?: string | null;
    readonly payment_method?: string | null;
    readonly payment_status?: string | null;
    readonly print_count?: number | null;
    readonly printed_at?: number | null;
  }> = [];

  for (const fb of fallbackRows) {
    const key = `${fb.shop_id}\0${fb.order_sn}`;
    const ord = ordersMap.get(key);
    inputs.push({
      shop_id: fb.shop_id,
      order_sn: fb.order_sn,
      channel: ord?.channel || fb.channel,
      status: ord?.status || 'RETURNED',
      total_amount: ord?.total_amount ?? fb.total_amount ?? 0,
      tracking_number: ord?.tracking_number ?? null,
      shipping_carrier: ord?.shipping_carrier ?? null,
      payment_method: ord?.payment_method ?? null,
      payment_status: ord?.payment_status ?? null,
      print_count: ord?.print_count ?? 0,
      printed_at: ord?.printed_at ?? null,
    });
  }

  const enriched = await batchEnrichOrderReadModels(db, bucket, inputs);
  const out = new Map<string, OrderFinanceSummary>();
  for (const inp of inputs) {
    const tupleKey = `${String(inp.channel || '').trim().toLowerCase()}\0${inp.shop_id}\0${inp.order_sn}`;
    const found = enriched.get(tupleKey);
    if (found) {
      out.set(`${inp.shop_id}\0${inp.order_sn}`, found.finance);
    }
  }
  return out;
}

const WAREHOUSE_ACTIVE_RETURN_STATUSES = new Set([
  'DA_IN_DON',
  'DA_DONG_GOI',
  'CHO_GIAO_HANG',
  'DA_GIAO_HANG',
]);

const TIMELINE_FAILED_DELIVERY_SIGNAL_RE =
  /RETURN_INITIATED|RETURN_DELIVERED|DELIVERY_FAILED|FAILED_DELIVERY|PICKUP_FAILED|LOST_BY_3PL|DAMAGED_BY_3PL|trả hàng|hoàn trả|hoàn hàng|không thành công|giao thất bại|thất lạc|hủy yêu cầu lấy hàng/i;

const TIMELINE_RETURNED_TO_SELLER_RE =
  /RETURN_DELIVERED|SELLER_RECEIVED|REVERSE_COMPLETE|trả hàng thành công|hoàn hàng thành công|hoàn về người bán thành công|giao trả thành công/i;

const TIMELINE_LOST_RE = /LOST_BY_3PL|DAMAGED_BY_3PL|\bLOST\b|thất lạc|hư hỏng trong quá trình vận chuyển/i;

/**
 * Classifies whether a `CANCELLED` marketplace order actually shipped or entered
 * carrier failed-delivery/return flow (matching ShipXanh's `GIAO KHÔNG THÀNH CÔNG` bucket).
 */
export function detectFailedDeliveryFromOrderAndTimeline(
  order: {
    readonly order_sn: string;
    readonly status?: string | null;
    readonly warehouse_status?: string | null;
    readonly tracking_number?: string | null;
    readonly print_count?: number | null;
    readonly created_at?: number | null;
    readonly updated_at?: number | null;
  },
  timeline?: OrderLogisticsTimelineSummary | null
): {
  readonly matched: boolean;
  readonly returnType: 'FAILED_DELIVERY' | 'LOST';
  readonly returnStatus: 'PENDING' | 'SHIPPER_RETURNED';
  readonly eventTs: number;
  readonly reason: string | null;
} {
  if (!isGenuineCarrierTracking(order.tracking_number, order.order_sn)) {
    return { matched: false, returnType: 'FAILED_DELIVERY', returnStatus: 'PENDING', eventTs: 0, reason: null };
  }

  const events = Array.isArray(timeline?.events) ? timeline!.events : [];
  const headlineParts = [timeline?.latestEventTitle, timeline?.latestEventDescription]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  const signalTextList: string[] = [
    ...headlineParts,
    ...events.flatMap((ev) => [ev.statusCode || '', ev.title || '', ev.description || '']),
  ];
  const combinedSignals = signalTextList.join('\n');
  const hasTimelineSignal = TIMELINE_FAILED_DELIVERY_SIGNAL_RE.test(combinedSignals);

  const whStatus = String(order.warehouse_status || '').trim().toUpperCase();
  const hasWarehouseFulfillment =
    Number(order.print_count || 0) > 0 || WAREHOUSE_ACTIVE_RETURN_STATUSES.has(whStatus);

  if (!hasTimelineSignal && !hasWarehouseFulfillment) {
    return { matched: false, returnType: 'FAILED_DELIVERY', returnStatus: 'PENDING', eventTs: 0, reason: null };
  }

  const isLost = TIMELINE_LOST_RE.test(combinedSignals);
  const isShipperReturned = !isLost && TIMELINE_RETURNED_TO_SELLER_RE.test(combinedSignals);
  const matchingEv = events.find((ev) =>
    TIMELINE_FAILED_DELIVERY_SIGNAL_RE.test(`${ev.statusCode || ''} ${ev.title || ''} ${ev.description || ''}`)
  );
  const reason =
    matchingEv?.description?.trim() ||
    matchingEv?.title?.trim() ||
    timeline?.latestEventDescription?.trim() ||
    null;

  const rawEventTs =
    Number(timeline?.latestEventTimeMs || 0) ||
    Number(order.updated_at || 0) ||
    Number(order.created_at || 0) ||
    0;

  return {
    matched: true,
    returnType: isLost ? 'LOST' : 'FAILED_DELIVERY',
    returnStatus: isShipperReturned ? 'SHIPPER_RETURNED' : 'PENDING',
    eventTs: rawEventTs > 0 ? Math.trunc(rawEventTs) : 0,
    reason,
  };
}

/**
 * Maps stored return row + carrier timeline into ShipXanh's granular workflow stage.
 */
export function deriveShipXanhReturnStage(
  row: {
    readonly order_sn: string;
    readonly return_type: string;
    readonly ui_status: string;
    readonly tracking_number?: string | null;
  },
  timeline?: OrderLogisticsTimelineSummary | null
): ShipXanhReturnStage {
  if (row.ui_status === 'RESTOCKED') return 'RESTOCKED';
  if (row.ui_status === 'DAMAGED') return 'DAMAGED';
  if (row.ui_status === 'LOST' || row.return_type === 'LOST') return 'LOST';
  if (row.ui_status === 'SHIPPER_RETURNED') return 'SHIPPER_RETURNED';

  if (row.return_type === 'FAILED_DELIVERY') {
    return 'IN_TRANSIT';
  }
  if (timeline && Number(timeline.eventsCount || 0) > 0) {
    return 'IN_TRANSIT';
  }
  if (row.tracking_number && isGenuineCarrierTracking(row.tracking_number, row.order_sn)) {
    return 'WAITING_SHIP';
  }
  return 'REQUESTED';
}
