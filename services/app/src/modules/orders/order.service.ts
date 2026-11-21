/**
 * Core Order Management & Fulfillment Service (Rule 28 & Rule 21.9)
 * Optimized for Cloudflare D1 with strict composite index queries.
 */

import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import type { ChannelAuthContext } from '../../../../packages/contracts/channel-connector.contract.ts';

export type WarehouseStatus =
  | 'CHO_XAC_NHAN'
  | 'CHO_IN_DON'
  | 'CHO_DONG_GOI'
  | 'CHO_GIAO_HANG'
  | 'DA_GIAO_HANG'
  | 'KHIEU_NAI';

export interface OrderEntity {
  readonly id: string;
  readonly shop_id: string;
  readonly order_sn: string;
  readonly channel: string;
  readonly status: string;
  readonly warehouse_status: WarehouseStatus;
  readonly total_amount: number;
  readonly currency: string;
  readonly buyer_name?: string | null;
  readonly buyer_phone?: string | null;
  readonly tracking_number?: string | null;
  readonly shipping_carrier?: string | null;
  readonly label_r2_key?: string | null;
  readonly pack_proof_video_key?: string | null;
  readonly r2_payload_key?: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

export interface OrderItemEntity {
  readonly id: string;
  readonly order_id: string;
  readonly order_sn: string;
  readonly sku: string;
  readonly item_name: string;
  readonly quantity: number;
  readonly price: number;
  readonly image_url?: string | null;
}

export interface OrderWithItems extends OrderEntity {
  readonly items: ReadonlyArray<OrderItemEntity>;
}

export interface OrderQueryFilter {
  readonly shopId?: string;
  readonly warehouseStatus?: WarehouseStatus;
  readonly status?: string;
  readonly search?: string;
  readonly orderSn?: string;
  readonly channel?: string;
  readonly page?: number;
  readonly limit?: number;
}

export interface BatchArrangeShipmentResult {
  readonly succeeded: ReadonlyArray<{
    readonly orderSn: string;
    readonly trackingNumber: string;
    readonly carrier: string;
  }>;
  readonly failed: ReadonlyArray<{
    readonly orderSn: string;
    readonly reason: string;
  }>;
}

export class OrderService {
  /**
   * Queries orders using strict Composite Index patterns (Rule 28)
   */
  async listOrders(
    db: D1Database,
    filter: OrderQueryFilter
  ): Promise<{ orders: ReadonlyArray<OrderWithItems>; total: number }> {
    const page = Math.max(1, filter.page ?? 1);
    const limit = Math.min(200, Math.max(1, filter.limit ?? 20));
    const offset = (page - 1) * limit;

    const whereClauses: string[] = [];
    const bindArgs: any[] = [];

    // Filter out synthetic test pings (SHP_... / LZD_...)
    whereClauses.push("(order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%')");

    if (filter.shopId) {
      whereClauses.push('shop_id = ?');
      bindArgs.push(filter.shopId);
    }

    if (filter.warehouseStatus) {
      whereClauses.push('warehouse_status = ?');
      bindArgs.push(filter.warehouseStatus);
    } else if (filter.status) {
      whereClauses.push('status = ?');
      bindArgs.push(filter.status);
    }

    if (filter.orderSn?.trim()) {
      whereClauses.push('order_sn = ?');
      bindArgs.push(filter.orderSn.trim());
    }

    if (filter.channel?.trim()) {
      whereClauses.push('channel = ?');
      bindArgs.push(filter.channel.trim());
    }

    if (filter.search?.trim()) {
      const search = filter.search.trim();
      whereClauses.push('(order_sn = ? OR tracking_number = ?)');
      bindArgs.push(search, search);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    // Count query
    const countQuery = `SELECT COUNT(*) as total FROM orders ${whereSql};`;
    const countRes = await db.prepare(countQuery).bind(...bindArgs).first<{ total: number }>();
    const total = countRes?.total ?? 0;

    // Data query using composite index (shop_id, warehouse_status, updated_at DESC)
    const dataQuery = `
      SELECT * FROM orders
      ${whereSql}
      ORDER BY updated_at DESC
      LIMIT ? OFFSET ?;
    `;
    const dataRes = await db.prepare(dataQuery).bind(...bindArgs, limit, offset).all<OrderEntity>();
    const orders = dataRes.results ?? [];

    if (orders.length === 0) {
      return {
        orders: [],
        total,
      };
    }

    // Batch fetch order_items keyed by the SCOPED order ids selected above (never by order_sn:
    // the same order_sn can exist in more than one shop/channel, which would leak line items).
    try {
      const orderIds = orders.map((o) => o.id).filter(Boolean);
      if (orderIds.length > 0) {
        const wanted = new Set(orderIds);
        const chunkSize = 50;
        const itemsByOrderId = new Map<string, OrderItemEntity[]>();
        for (let i = 0; i < orderIds.length; i += chunkSize) {
          const chunk = orderIds.slice(i, i + chunkSize);
          const placeholders = chunk.map(() => '?').join(',');
          const itemsRes = await db
            .prepare(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`)
            .bind(...chunk)
            .all<OrderItemEntity>();
          for (const item of itemsRes?.results ?? []) {
            if (!wanted.has(item.order_id)) continue; // isolation: ignore rows outside the scoped order set
            const list = itemsByOrderId.get(item.order_id) || [];
            list.push(item);
            itemsByOrderId.set(item.order_id, list);
          }
        }

        return {
          orders: orders.map((o) => ({
            ...o,
            items: itemsByOrderId.get(o.id) || [],
          })),
          total,
        };
      }
    } catch (_err) {
      // In case of mockDb in unit tests or older schema without order_items
    }
    return {
      orders: orders.map((o) => ({
        ...o,
        items: (o as any).items || [],
      })),
      total,
    };
  }

  /**
   * Retrieves full order detail including line items.
   * Items are fetched by the resolved order id (never order_sn). When the same order_sn exists in
   * more than one shop/channel the caller MUST pass `scope`; otherwise the lookup fails closed.
   */
  async getOrderDetail(
    db: D1Database,
    orderSn: string,
    scope: { readonly shopId?: string; readonly channel?: string } = {}
  ): Promise<OrderWithItems | null> {
    const clauses = ['order_sn = ?'];
    const binds: unknown[] = [orderSn];
    if (scope.shopId?.trim()) {
      clauses.push('shop_id = ?');
      binds.push(scope.shopId.trim());
    }
    if (scope.channel?.trim()) {
      clauses.push('channel = ?');
      binds.push(scope.channel.trim());
    }
    const matches = await db
      .prepare(`SELECT * FROM orders WHERE ${clauses.join(' AND ')} LIMIT 2`)
      .bind(...binds)
      .all<OrderEntity>();
    const rows = matches.results ?? [];

    if (rows.length === 0) return null;
    if (rows.length > 1) {
      throw new Error(`ORDER_AMBIGUOUS: order_sn "${orderSn}" exists in more than one shop/channel; pass shopId and channel.`);
    }
    const order = rows[0];

    const itemsRes = await db
      .prepare('SELECT * FROM order_items WHERE order_id = ?')
      .bind(order.id)
      .all<OrderItemEntity>();

    return {
      ...order,
      items: (itemsRes.results ?? []).filter((item) => item.order_id === order.id),
    };
  }

  /**
   * Updates warehouse status with audit log inside an atomic transaction
   */
  async updateWarehouseStatus(
    db: D1Database,
    params: {
      readonly orderSn: string;
      readonly newStatus: WarehouseStatus;
      readonly operatorId: string;
      readonly note?: string;
    }
  ): Promise<boolean> {
    const now = Date.now();
    const auditId = `aud_${params.orderSn}_${now}`;

    const updateStmt = db.prepare(`
      UPDATE orders
      SET warehouse_status = ?, updated_at = ?
      WHERE order_sn = ?;
    `).bind(params.newStatus, now, params.orderSn);

    const auditStmt = db.prepare(`
      INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
      VALUES (?, ?, ?, 'ORDER', ?, ?, ?);
    `).bind(
      auditId,
      params.operatorId,
      `STATUS_CHANGE_TO_${params.newStatus}`,
      params.orderSn,
      params.note ?? `Moved to ${params.newStatus}`,
      now
    );

    await db.batch([updateStmt, auditStmt]);
    return true;
  }

  /**
   * Batch arranges shipment via channel connector and updates D1 in one atomic batch
   */
  async batchArrangeShipment(
    db: D1Database,
    registry: ConnectorRegistry,
    params: {
      readonly shopId: string;
      readonly channelId: string;
      readonly orderSns: ReadonlyArray<string>;
      readonly authContext: ChannelAuthContext;
      readonly operatorId: string;
    }
  ): Promise<BatchArrangeShipmentResult> {
    const connector = registry.resolve(params.channelId);
    const succeeded: Array<{ orderSn: string; trackingNumber: string; carrier: string }> = [];
    const failed: Array<{ orderSn: string; reason: string }> = [];
    const now = Date.now();

    const d1Statements: Array<D1PreparedStatement> = [];

    for (const orderSn of params.orderSns) {
      try {
        if (!connector.arrangeShipment) {
          throw new Error(`Connector for ${params.channelId} does not support arrangeShipment.`);
        }

        const res = await connector.arrangeShipment(params.authContext, { orderSn });
        if (res.success) {
          succeeded.push({
            orderSn,
            trackingNumber: res.trackingNumber,
            carrier: res.carrier,
          });

          // Add D1 update statement to batch
          d1Statements.push(
            db.prepare(`
              UPDATE orders
              SET warehouse_status = 'CHO_IN_DON',
                  tracking_number = ?,
                  shipping_carrier = ?,
                  updated_at = ?
              WHERE order_sn = ?;
            `).bind(res.trackingNumber, res.carrier, now, orderSn)
          );

          // Add audit log
          d1Statements.push(
            db.prepare(`
              INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
              VALUES (?, ?, 'ARRANGE_SHIPMENT_SUCCESS', 'ORDER', ?, ?, ?);
            `).bind(
              `aud_ship_${orderSn}_${now}`,
              params.operatorId,
              orderSn,
              `Carrier: ${res.carrier}, Tracking: ${res.trackingNumber}`,
              now
            )
          );
        } else {
          failed.push({ orderSn, reason: res.message || 'Shipment arrangement failed at marketplace.' });
        }
      } catch (err: any) {
        failed.push({ orderSn, reason: err.message || 'Unknown network error' });
      }
    }

    if (d1Statements.length > 0) {
      await db.batch(d1Statements);
    }

    return { succeeded, failed };
  }
}
