import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { OrderService, type OrderEntity } from '../../services/app/src/modules/orders/order.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { createD1 } from '../helpers/d1-r2-fixtures.ts';

const migration0001Path = fileURLToPath(new URL('../../services/app/migrations/0001_initial_schema.sql', import.meta.url));

describe('Phase 3 Unit: Order Fulfillment Engine & Status Transitions', () => {
  const sampleOrders: OrderEntity[] = [
    {
      id: 'ord_1',
      shop_id: 'shop_001',
      order_sn: '241119ORDER01',
      channel: 'shopee',
      status: 'READY_TO_SHIP',
      warehouse_status: 'CHO_XAC_NHAN',
      total_amount: 350000,
      currency: 'VND',
      buyer_name: 'Nguyen Van A',
      buyer_phone: '0911222333',
      tracking_number: null,
      shipping_carrier: null,
      created_at: 1732000000000,
      updated_at: 1732000000000,
    },
    {
      id: 'ord_2',
      shop_id: 'shop_001',
      order_sn: '241119ORDER02',
      channel: 'shopee',
      status: 'READY_TO_SHIP',
      warehouse_status: 'CHO_IN_DON',
      total_amount: 820000,
      currency: 'VND',
      buyer_name: 'Tran Thi B',
      buyer_phone: '0988777666',
      tracking_number: 'SPXVN998877',
      shipping_carrier: 'Shopee Xpress',
      created_at: 1732000100000,
      updated_at: 1732000100000,
    },
  ];

  it('should list orders filtering by shopId and warehouseStatus', async () => {
    const orderService = new OrderService();

    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async first() {
                return { total: 1 };
              },
              async all() {
                const filtered = sampleOrders.filter(
                  (o) => o.shop_id === args[0] && o.warehouse_status === args[1]
                );
                return { results: filtered };
              },
            };
          },
        };
      },
    } as any;

    const res = await orderService.listOrders(mockDb, {
      shopId: 'shop_001',
      warehouseStatus: 'CHO_XAC_NHAN',
    });

    assert.equal(res.total, 1);
    assert.equal(res.orders.length, 1);
    assert.equal(res.orders[0].order_sn, '241119ORDER01');
    assert.equal(res.orders[0].warehouse_status, 'CHO_XAC_NHAN');
  });

  it('should update warehouse status and record audit log inside atomic batch', async () => {
    const orderService = new OrderService();
    const sqlite = new DatabaseSync(':memory:');
    const initialSql = readFileSync(migration0001Path, 'utf8');
    sqlite.exec(initialSql);
    const db = createD1(sqlite);

    // Seed test order
    sqlite
      .prepare(
        'INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run('ord_1', 'shop_001', '241119ORDER01', 'shopee', 'READY_TO_SHIP', 'CHO_XAC_NHAN', 350000, 'VND', 1732000000000, 1732000000000);

    const ok = await orderService.updateWarehouseStatus(db, {
      shopId: 'shop_001',
      channel: 'shopee',
      orderSn: '241119ORDER01',
      newStatus: 'CHO_DONG_GOI',
      operatorId: 'operator_lead_01',
      note: 'Verified pick and ready for packing',
    });

    assert.equal(ok, true);

    // Verify order state in D1
    const updated = sqlite.prepare('SELECT warehouse_status FROM orders WHERE order_sn = ?').get('241119ORDER01') as any;
    assert.equal(updated?.warehouse_status, 'CHO_DONG_GOI');

    // Verify audit log
    const audit = sqlite.prepare('SELECT * FROM audit_logs WHERE target_id = ?').get('241119ORDER01') as any;
    assert.ok(audit);
    assert.equal(audit.operator_id, 'operator_lead_01');
    assert.equal(audit.action, 'STATUS_CHANGE_TO_CHO_DONG_GOI');
    sqlite.close();
  });

  it('should batch arrange shipment via channel connector and produce D1 batch statements', async () => {
    const orderService = new OrderService();
    const registry = new ConnectorRegistry();

    const mockShopeeFetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/v2/logistics/ship_order')) {
        return new Response(JSON.stringify({ error: '', message: '', request_id: 'req_ship_01' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/v2/logistics/get_tracking_number')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: { tracking_number: 'SPXVN241119ORDER01' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'UNEXPECTED_URL', message: url }), { status: 400 });
    };

    registry.register(new ShopeeConnector(mockShopeeFetcher));

    const sqlite = new DatabaseSync(':memory:');
    const initialSql = readFileSync(migration0001Path, 'utf8');
    sqlite.exec(initialSql);
    const db = createD1(sqlite);

    // Seed test order
    sqlite
      .prepare(
        'INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run('ord_1', 'shop_001', '241119ORDER01', 'shopee', 'READY_TO_SHIP', 'CHO_XAC_NHAN', 350000, 'VND', 1732000000000, 1732000000000);

    const authContext = {
      tenantId: 'inhouse_default',
      shopId: 'shop_001',
      channelId: 'shopee',
      credentials: {
        channelId: 'shopee',
        shopId: 'shop_001',
        environment: 'live' as const,
        partnerId: '2032909',
        partnerKey: 'dummy_key',
      },
      tokens: {
        accessToken: 'shopee_live_access_token_01',
        refreshToken: 'shopee_live_refresh_token_01',
        expireAtEpochMs: Date.now() + 4 * 3600 * 1000,
      },
    };

    const res = await orderService.batchArrangeShipment(db, registry, {
      shopId: 'shop_001',
      channelId: 'shopee',
      orderSns: ['241119ORDER01'],
      authContext,
      operatorId: 'lead_01',
    });

    assert.equal(res.succeeded.length, 1);
    assert.equal(res.failed.length, 0);
    assert.equal(res.succeeded[0].orderSn, '241119ORDER01');
    assert.equal(res.succeeded[0].trackingNumber, 'SPXVN241119ORDER01');

    // Verify D1 CAS update took effect
    const updated = sqlite.prepare('SELECT warehouse_status, tracking_number FROM orders WHERE order_sn = ?').get('241119ORDER01') as any;
    assert.equal(updated?.warehouse_status, 'CHO_IN_DON');
    assert.equal(updated?.tracking_number, 'SPXVN241119ORDER01');
    sqlite.close();
  });
});
