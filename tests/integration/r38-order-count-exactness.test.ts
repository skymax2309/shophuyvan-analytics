import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../../services/app/src/index.ts';
import {
  OrderService,
  type WarehouseStatus,
} from '../../services/app/src/modules/orders/order.service.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const ALL_MIGRATIONS = [
  '0001_initial_schema.sql',
  '0002_saas_modules_schema.sql',
  '0003_schema_fixes.sql',
  '0004_oauth_sessions.sql',
  '0005_marketplace_apps.sql',
  '0006_packing_proof_index.sql',
  '0007_d1_quota_indexes.sql',
  '0008_order_event_sequencing.sql',
  '0009_sales_inventory_tiktok_bridge.sql',
] as const;

function buildSqliteWithMigrations(
  migrations: ReadonlyArray<string> = ALL_MIGRATIONS,
  options?: { relaxUniqueOrderSn?: boolean }
): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  for (const m of migrations) {
    let sql = readFileSync(path.join(MIGRATIONS_DIR, m), 'utf8');
    if (m === '0001_initial_schema.sql' && options?.relaxUniqueOrderSn) {
      sql = sql.replace('order_sn TEXT NOT NULL UNIQUE,', 'order_sn TEXT NOT NULL,');
    }
    sqlite.exec(sql);
  }
  return sqlite;
}

interface SqlCounters {
  prepareCalls: number;
  executedReads: number;
  executedWrites: number;
  countQueries: number;
  watermarkQueries: number;
  sqliteMasterProbes: number;
  dataQueries: number;
  itemQueries: number;
  sqlLog: string[];
  reset(): void;
}

function createInstrumentedD1(
  sqlite: DatabaseSync,
  hooks?: {
    onBeforeCountQuery?: (sql: string) => Promise<void> | void;
    onAfterCountQuery?: (sql: string) => Promise<void> | void;
  }
): { db: D1Database; counters: SqlCounters } {
  const baseDb = createD1(sqlite);
  const counters: SqlCounters = {
    prepareCalls: 0,
    executedReads: 0,
    executedWrites: 0,
    countQueries: 0,
    watermarkQueries: 0,
    sqliteMasterProbes: 0,
    dataQueries: 0,
    itemQueries: 0,
    sqlLog: [],
    reset() {
      this.prepareCalls = 0;
      this.executedReads = 0;
      this.executedWrites = 0;
      this.countQueries = 0;
      this.watermarkQueries = 0;
      this.sqliteMasterProbes = 0;
      this.dataQueries = 0;
      this.itemQueries = 0;
      this.sqlLog.length = 0;
    },
  };

  const classifySql = (sql: string, mode: 'read' | 'write') => {
    counters.sqlLog.push(sql);
    if (mode === 'write') {
      counters.executedWrites++;
      return;
    }
    counters.executedReads++;
    if (sql.includes('SELECT COUNT(*) as total FROM orders')) {
      counters.countQueries++;
    } else if (sql.includes('MAX(rowid)') && sql.includes('max_updated_at')) {
      counters.watermarkQueries++;
    } else if (sql.includes('sqlite_master') && sql.includes('idx_orders_updated_at')) {
      counters.sqliteMasterProbes++;
    } else if (sql.includes('SELECT * FROM orders')) {
      counters.dataQueries++;
    } else if (sql.includes('FROM order_items')) {
      counters.itemQueries++;
    }
  };

  const wrapStmt = (stmt: any, sql: string): any => ({
    sql,
    bind(...args: unknown[]) {
      return wrapStmt(stmt.bind(...args), sql);
    },
    async first() {
      const isCount = sql.includes('SELECT COUNT(*) as total FROM orders');
      if (isCount && hooks?.onBeforeCountQuery) {
        await hooks.onBeforeCountQuery(sql);
      }
      classifySql(sql, 'read');
      const result = await stmt.first();
      if (isCount && hooks?.onAfterCountQuery) {
        await hooks.onAfterCountQuery(sql);
      }
      return result;
    },
    async all() {
      classifySql(sql, 'read');
      return stmt.all();
    },
    async run() {
      classifySql(sql, 'write');
      return stmt.run();
    },
  });

  const db = {
    prepare(sql: string) {
      counters.prepareCalls++;
      return wrapStmt(baseDb.prepare(sql), sql);
    },
    async batch(stmts: any[]) {
      for (const s of stmts) {
        classifySql(String(s?.sql ?? ''), 'write');
      }
      return baseDb.batch(stmts);
    },
  } as unknown as D1Database;

  return { db, counters };
}

interface SeedOrderSpec {
  id: string;
  shopId: string;
  orderSn: string;
  channel: 'shopee' | 'lazada' | 'tiktok';
  status: string;
  warehouseStatus: WarehouseStatus;
  trackingNumber?: string | null;
  shippingCarrier?: string | null;
  totalAmount?: number;
  createdAt: number;
  updatedAt: number;
}

function insertOrderRow(sqlite: DatabaseSync, spec: SeedOrderSpec): void {
  sqlite
    .prepare(
      `INSERT INTO orders (
        id, shop_id, order_sn, channel, status, warehouse_status,
        total_amount, currency, tracking_number, shipping_carrier, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'VND', ?, ?, ?, ?)`
    )
    .run(
      spec.id,
      spec.shopId,
      spec.orderSn,
      spec.channel,
      spec.status,
      spec.warehouseStatus,
      spec.totalAmount ?? 150000,
      spec.trackingNumber ?? null,
      spec.shippingCarrier ?? null,
      spec.createdAt,
      spec.updatedAt
    );
}

describe('R38/R39 Exact Order Count: Pagination Short-Circuit & Uncached Authoritative COUNT(*)', () => {
  it('EXPLAIN QUERY PLAN proves index usage and zero temp B-trees across COUNT(*) and data shapes', () => {
    const sqlite = buildSqliteWithMigrations();
    const explain = (sql: string): string => {
      const rows = sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>;
      return rows.map((r) => r.detail).join(' | ');
    };

    const countShapes: Array<{ name: string; sql: string; expected: RegExp }> = [
      {
        name: 'global count',
        sql: "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%');",
        expected: /USING COVERING INDEX idx_orders_updated_at/,
      },
      {
        name: 'shopId count',
        sql: "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND shop_id = ?;",
        expected: /USING COVERING INDEX idx_orders_shop_updated_at/,
      },
      {
        name: 'allowedShopIds IN count',
        sql: "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND shop_id IN (?, ?);",
        expected: /USING COVERING INDEX idx_orders_shop_updated_at/,
      },
      {
        name: 'warehouseStatus count',
        sql: "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND warehouse_status = ?;",
        expected: /USING COVERING INDEX idx_orders_wh_status_updated/,
      },
      {
        name: 'shopId + warehouseStatus count',
        sql: "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND shop_id = ? AND warehouse_status = ?;",
        expected: /USING INDEX idx_orders_warehouse_status/,
      },
      {
        name: 'status count',
        sql: "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND status = ?;",
        expected: /USING COVERING INDEX idx_orders_status_updated/,
      },
      {
        name: 'shopId + status count',
        sql: "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND shop_id = ? AND status = ?;",
        expected: /USING INDEX idx_orders_shop_status/,
      },
      {
        name: 'orderSn count',
        sql: "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND order_sn = ?;",
        expected: /USING COVERING INDEX sqlite_autoindex_orders_2/,
      },
      {
        name: 'channel count',
        sql: "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND channel = ?;",
        expected: /USING INDEX idx_orders_channel/,
      },
      {
        name: 'search OR count',
        sql: "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND (order_sn = ? OR tracking_number = ?);",
        expected: /MULTI-INDEX OR/,
      },
    ];

    for (const shape of countShapes) {
      const eqp = explain(shape.sql);
      assert.match(eqp, shape.expected, `${shape.name} EQP mismatch: ${eqp}`);
      assert.doesNotMatch(eqp, /SCAN orders$/, `${shape.name} must not full-table scan: ${eqp}`);
    }

    const dataGlobalEqp = explain(
      "SELECT * FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') ORDER BY updated_at DESC LIMIT ? OFFSET ?;"
    );
    assert.match(dataGlobalEqp, /USING INDEX idx_orders_updated_at/);
    assert.doesNotMatch(dataGlobalEqp, /USE TEMP B-TREE/);

    const dataShopEqp = explain(
      "SELECT * FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND shop_id = ? ORDER BY updated_at DESC LIMIT ? OFFSET ?;"
    );
    assert.match(dataShopEqp, /USING INDEX idx_orders_shop_updated_at/);
    assert.doesNotMatch(dataShopEqp, /USE TEMP B-TREE/);

    const dataShopWhEqp = explain(
      "SELECT * FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND shop_id = ? AND warehouse_status = ? ORDER BY updated_at DESC LIMIT ? OFFSET ?;"
    );
    assert.match(dataShopWhEqp, /USING INDEX idx_orders_warehouse_status/);
    assert.doesNotMatch(dataShopWhEqp, /USE TEMP B-TREE/);

    sqlite.close();
  });

  it('short-circuits exact counts (0 COUNT(*)) on orderSn/search/narrow/last-page, runs uncached COUNT(*) on full/out-of-range pages with 0 watermark/probe overhead', async () => {
    const sqlite = buildSqliteWithMigrations();
    const baseTs = 1732000000000;
    const shops = ['shopA', 'shopB'] as const;
    const channels = ['shopee', 'lazada', 'tiktok'] as const;

    // Seed 500 genuine orders + 5 synthetic ping orders
    for (let i = 0; i < 500; i++) {
      const wh: WarehouseStatus = i < 7 ? 'KHIEU_NAI' : i % 2 === 0 ? 'CHO_XAC_NHAN' : 'CHO_IN_DON';
      insertOrderRow(sqlite, {
        id: `ord_${i}`,
        shopId: shops[i % 2],
        orderSn: `SN-${String(i).padStart(4, '0')}`,
        channel: channels[i % 3],
        status: i % 5 === 0 ? 'SHIPPED' : 'READY_TO_SHIP',
        warehouseStatus: wh,
        trackingNumber: `TRK-${String(i).padStart(4, '0')}`,
        createdAt: baseTs + i,
        updatedAt: baseTs + i,
      });
    }
    for (let s = 0; s < 5; s++) {
      insertOrderRow(sqlite, {
        id: `syn_${s}`,
        shopId: 'shopA',
        orderSn: s % 2 === 0 ? `SHP_PING_${s}` : `LZD_PING_${s}`,
        channel: s % 2 === 0 ? 'shopee' : 'lazada',
        status: 'READY_TO_SHIP',
        warehouseStatus: 'CHO_XAC_NHAN',
        createdAt: baseTs + 1000 + s,
        updatedAt: baseTs + 1000 + s,
      });
    }

    const service = new OrderService();

    // 1. Short-circuit: orderSn lookup -> 0 COUNT(*), 0 watermark, 0 sqlite_master probe
    {
      const { db, counters } = createInstrumentedD1(sqlite);
      const res = await service.listOrders(db, { orderSn: 'SN-0042', limit: 20 });
      assert.equal(res.total, 1);
      assert.equal(res.orders.length, 1);
      assert.equal(counters.countQueries, 0);
      assert.equal(counters.watermarkQueries, 0);
      assert.equal(counters.sqliteMasterProbes, 0);
      assert.equal(counters.dataQueries, 1);
    }

    // 2. Short-circuit: search by tracking_number -> 0 COUNT(*)
    {
      const { db, counters } = createInstrumentedD1(sqlite);
      const res = await service.listOrders(db, { search: 'TRK-0123', limit: 20 });
      assert.equal(res.total, 1);
      assert.equal(res.orders[0].order_sn, 'SN-0123');
      assert.equal(counters.countQueries, 0);
      assert.equal(counters.watermarkQueries, 0);
    }

    // 3. Short-circuit: narrow warehouseStatus (7 rows < limit 20) -> 0 COUNT(*)
    {
      const { db, counters } = createInstrumentedD1(sqlite);
      const res = await service.listOrders(db, { warehouseStatus: 'KHIEU_NAI', limit: 20 });
      assert.equal(res.total, 7);
      assert.equal(res.orders.length, 7);
      assert.equal(counters.countQueries, 0);
      assert.equal(counters.watermarkQueries, 0);
    }

    // 4. Short-circuit: empty page 1 -> 0 COUNT(*)
    {
      const { db, counters } = createInstrumentedD1(sqlite);
      const res = await service.listOrders(db, { orderSn: 'NO_SUCH_ORDER', limit: 20 });
      assert.equal(res.total, 0);
      assert.equal(res.orders.length, 0);
      assert.equal(counters.countQueries, 0);
      assert.equal(counters.watermarkQueries, 0);
    }

    // 5. Short-circuit: last partial page (page > 1 && 0 < orders.length < limit) -> 0 COUNT(*)
    // shopA has 250 genuine orders -> page 3 at limit 100 returns 50 rows => exact total 200 + 50 = 250
    {
      const { db, counters } = createInstrumentedD1(sqlite);
      const res = await service.listOrders(db, { shopId: 'shopA', page: 3, limit: 100 });
      assert.equal(res.orders.length, 50);
      assert.equal(res.total, 250);
      assert.equal(counters.countQueries, 0);
      assert.equal(counters.watermarkQueries, 0);
    }

    // 6. Out-of-range page (page > 1 && orders.length === 0) MUST NOT guess offset; resolves exact total 250 with uncached COUNT(*)
    {
      const { db, counters } = createInstrumentedD1(sqlite);
      const res = await service.listOrders(db, { shopId: 'shopA', page: 4, limit: 100 });
      assert.equal(res.orders.length, 0);
      assert.equal(res.total, 250);
      assert.equal(counters.countQueries, 1);
      assert.equal(counters.watermarkQueries, 0);
      assert.equal(counters.sqliteMasterProbes, 0);
    }

    // 7. Full 5-page sweep at limit=100 across 500 total orders -> 5 exact uncached COUNT(*) calls (0 watermark/probe queries)
    {
      const { db, counters } = createInstrumentedD1(sqlite);
      for (let p = 1; p <= 5; p++) {
        const res = await service.listOrders(db, { page: p, limit: 100 });
        assert.equal(res.orders.length, 100);
        assert.equal(res.total, 500);
      }
      assert.equal(counters.countQueries, 5, 'Measured full-page tradeoff: 5 full pages execute 5 exact uncached COUNT(*)');
      assert.equal(counters.sqliteMasterProbes, 0, 'No sqlite_master watermark probe overhead');
      assert.equal(counters.watermarkQueries, 0, 'No unsafe global watermark queries');
      assert.equal(counters.dataQueries, 5);
    }

    // 8. 10 concurrent full-page requests -> each executes independent exact COUNT(*) (zero cross-request stale cache sharing)
    {
      let releaseGate!: () => void;
      const gatePromise = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      let countEntered = 0;
      const { db, counters } = createInstrumentedD1(sqlite, {
        onBeforeCountQuery: async () => {
          countEntered++;
          await gatePromise;
        },
      });

      const pending = Promise.all(
        Array.from({ length: 10 }, () => service.listOrders(db, { page: 1, limit: 100 }))
      );
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(countEntered, 10, 'All 10 concurrent full-page calls must issue independent COUNT(*)');
      releaseGate();

      const results = await pending;
      assert.equal(results.length, 10);
      for (const r of results) {
        assert.equal(r.total, 500);
        assert.equal(r.orders.length, 100);
      }
      assert.equal(counters.countQueries, 10);
      assert.equal(counters.watermarkQueries, 0);
      assert.equal(counters.sqliteMasterProbes, 0);
    }

    sqlite.close();
  });

  it('preserves exact totals across ALL filter combinations, isolates tenants/WeakMap DBs, and supports pre-0007 + mock DBs', async () => {
    const sqlite1 = buildSqliteWithMigrations();
    const sqlite2 = buildSqliteWithMigrations();
    const baseTs = 1732100000000;

    // Seed dataset 1 (18 genuine orders + 2 synthetic pings) across 3 shops, 3 channels, 3 warehouse_status, 3 statuses
    const specs: SeedOrderSpec[] = [
      { id: '1', shopId: 'shopA', orderSn: 'A-1', channel: 'shopee', status: 'READY_TO_SHIP', warehouseStatus: 'CHO_XAC_NHAN', trackingNumber: 'TA-1', createdAt: baseTs + 1, updatedAt: baseTs + 1 },
      { id: '2', shopId: 'shopA', orderSn: 'A-2', channel: 'shopee', status: 'READY_TO_SHIP', warehouseStatus: 'CHO_XAC_NHAN', trackingNumber: 'TA-2', createdAt: baseTs + 2, updatedAt: baseTs + 2 },
      { id: '3', shopId: 'shopA', orderSn: 'A-3', channel: 'lazada', status: 'PROCESSED', warehouseStatus: 'CHO_IN_DON', trackingNumber: 'TA-3', createdAt: baseTs + 3, updatedAt: baseTs + 3 },
      { id: '4', shopId: 'shopA', orderSn: 'A-4', channel: 'tiktok', status: 'SHIPPED', warehouseStatus: 'CHO_GIAO_HANG', trackingNumber: 'TA-4', createdAt: baseTs + 4, updatedAt: baseTs + 4 },
      { id: '5', shopId: 'shopA', orderSn: 'A-5', channel: 'shopee', status: 'SHIPPED', warehouseStatus: 'CHO_IN_DON', trackingNumber: 'TA-5', createdAt: baseTs + 5, updatedAt: baseTs + 5 },
      { id: '6', shopId: 'shopA', orderSn: 'A-6', channel: 'lazada', status: 'READY_TO_SHIP', warehouseStatus: 'CHO_XAC_NHAN', trackingNumber: 'TA-6', createdAt: baseTs + 6, updatedAt: baseTs + 6 },
      { id: '7', shopId: 'shopB', orderSn: 'B-1', channel: 'shopee', status: 'READY_TO_SHIP', warehouseStatus: 'CHO_XAC_NHAN', trackingNumber: 'TB-1', createdAt: baseTs + 7, updatedAt: baseTs + 7 },
      { id: '8', shopId: 'shopB', orderSn: 'B-2', channel: 'lazada', status: 'READY_TO_SHIP', warehouseStatus: 'CHO_IN_DON', trackingNumber: 'TB-2', createdAt: baseTs + 8, updatedAt: baseTs + 8 },
      { id: '9', shopId: 'shopB', orderSn: 'B-3', channel: 'tiktok', status: 'SHIPPED', warehouseStatus: 'CHO_GIAO_HANG', trackingNumber: 'TB-3', createdAt: baseTs + 9, updatedAt: baseTs + 9 },
      { id: '10', shopId: 'shopB', orderSn: 'B-4', channel: 'shopee', status: 'PROCESSED', warehouseStatus: 'CHO_XAC_NHAN', trackingNumber: 'TB-4', createdAt: baseTs + 10, updatedAt: baseTs + 10 },
      { id: '11', shopId: 'shopB', orderSn: 'B-5', channel: 'lazada', status: 'SHIPPED', warehouseStatus: 'CHO_IN_DON', trackingNumber: 'TB-5', createdAt: baseTs + 11, updatedAt: baseTs + 11 },
      { id: '12', shopId: 'shopC', orderSn: 'C-1', channel: 'tiktok', status: 'READY_TO_SHIP', warehouseStatus: 'CHO_XAC_NHAN', trackingNumber: 'TC-1', createdAt: baseTs + 12, updatedAt: baseTs + 12 },
      { id: '13', shopId: 'shopC', orderSn: 'C-2', channel: 'shopee', status: 'READY_TO_SHIP', warehouseStatus: 'CHO_XAC_NHAN', trackingNumber: 'TC-2', createdAt: baseTs + 13, updatedAt: baseTs + 13 },
      { id: '14', shopId: 'shopC', orderSn: 'C-3', channel: 'lazada', status: 'SHIPPED', warehouseStatus: 'CHO_GIAO_HANG', trackingNumber: 'TC-3', createdAt: baseTs + 14, updatedAt: baseTs + 14 },
      { id: '15', shopId: 'shopC', orderSn: 'C-4', channel: 'shopee', status: 'PROCESSED', warehouseStatus: 'CHO_IN_DON', trackingNumber: 'TC-4', createdAt: baseTs + 15, updatedAt: baseTs + 15 },
      { id: '16', shopId: 'shopC', orderSn: 'C-5', channel: 'tiktok', status: 'READY_TO_SHIP', warehouseStatus: 'CHO_XAC_NHAN', trackingNumber: 'TC-5', createdAt: baseTs + 16, updatedAt: baseTs + 16 },
      { id: '17', shopId: 'shopC', orderSn: 'C-6', channel: 'shopee', status: 'SHIPPED', warehouseStatus: 'CHO_IN_DON', trackingNumber: 'TC-6', createdAt: baseTs + 17, updatedAt: baseTs + 17 },
      { id: '18', shopId: 'shopC', orderSn: 'C-7', channel: 'lazada', status: 'READY_TO_SHIP', warehouseStatus: 'CHO_XAC_NHAN', trackingNumber: 'TC-7', createdAt: baseTs + 18, updatedAt: baseTs + 18 },
      // Synthetic pings (must ALWAYS be excluded)
      { id: 'syn1', shopId: 'shopA', orderSn: 'SHP_HEALTH_1', channel: 'shopee', status: 'READY_TO_SHIP', warehouseStatus: 'CHO_XAC_NHAN', createdAt: baseTs + 19, updatedAt: baseTs + 19 },
      { id: 'syn2', shopId: 'shopB', orderSn: 'LZD_HEALTH_2', channel: 'lazada', status: 'READY_TO_SHIP', warehouseStatus: 'CHO_XAC_NHAN', createdAt: baseTs + 20, updatedAt: baseTs + 20 },
    ];
    for (const s of specs) {
      insertOrderRow(sqlite1, s);
    }
    // Dataset 2 has only 3 orders in shopA
    for (let i = 0; i < 3; i++) {
      insertOrderRow(sqlite2, {
        id: `d2_${i}`,
        shopId: 'shopA',
        orderSn: `D2-${i}`,
        channel: 'shopee',
        status: 'READY_TO_SHIP',
        warehouseStatus: 'CHO_XAC_NHAN',
        createdAt: baseTs + i,
        updatedAt: baseTs + i,
      });
    }

    const service = new OrderService();
    const { db: db1, counters: c1 } = createInstrumentedD1(sqlite1);
    const { db: db2 } = createInstrumentedD1(sqlite2);

    const expectedCount = (pred: (s: SeedOrderSpec) => boolean): number =>
      specs.filter((s) => !s.orderSn.startsWith('SHP_') && !s.orderSn.startsWith('LZD_') && pred(s)).length;

    const cases: Array<{ label: string; filter: any; expected: number }> = [
      { label: 'unfiltered global', filter: { limit: 2 }, expected: expectedCount(() => true) },
      { label: 'shopA', filter: { shopId: 'shopA', limit: 2 }, expected: expectedCount((s) => s.shopId === 'shopA') },
      { label: 'shopB', filter: { shopId: 'shopB', limit: 2 }, expected: expectedCount((s) => s.shopId === 'shopB') },
      { label: 'shopC', filter: { shopId: 'shopC', limit: 2 }, expected: expectedCount((s) => s.shopId === 'shopC') },
      { label: 'allowedShopIds [shopA, shopB]', filter: { allowedShopIds: ['shopA', 'shopB'], limit: 2 }, expected: expectedCount((s) => s.shopId === 'shopA' || s.shopId === 'shopB') },
      { label: 'allowedShopIds wildcard [*]', filter: { allowedShopIds: ['*'], limit: 2 }, expected: expectedCount(() => true) },
      { label: 'warehouseStatus CHO_XAC_NHAN', filter: { warehouseStatus: 'CHO_XAC_NHAN', limit: 2 }, expected: expectedCount((s) => s.warehouseStatus === 'CHO_XAC_NHAN') },
      { label: 'shopA + warehouseStatus CHO_XAC_NHAN', filter: { shopId: 'shopA', warehouseStatus: 'CHO_XAC_NHAN', limit: 2 }, expected: expectedCount((s) => s.shopId === 'shopA' && s.warehouseStatus === 'CHO_XAC_NHAN') },
      { label: 'status READY_TO_SHIP', filter: { status: 'READY_TO_SHIP', limit: 2 }, expected: expectedCount((s) => s.status === 'READY_TO_SHIP') },
      { label: 'shopC + status READY_TO_SHIP', filter: { shopId: 'shopC', status: 'READY_TO_SHIP', limit: 2 }, expected: expectedCount((s) => s.shopId === 'shopC' && s.status === 'READY_TO_SHIP') },
      { label: 'warehouseStatus overrides status in SQL', filter: { warehouseStatus: 'CHO_IN_DON', status: 'READY_TO_SHIP', limit: 2 }, expected: expectedCount((s) => s.warehouseStatus === 'CHO_IN_DON') },
      { label: 'channel shopee', filter: { channel: 'shopee', limit: 2 }, expected: expectedCount((s) => s.channel === 'shopee') },
      { label: 'allowedShopIds + channel lazada', filter: { allowedShopIds: ['shopA', 'shopB'], channel: 'lazada', limit: 2 }, expected: expectedCount((s) => (s.shopId === 'shopA' || s.shopId === 'shopB') && s.channel === 'lazada') },
      { label: 'orderSn A-3', filter: { orderSn: 'A-3', limit: 2 }, expected: 1 },
      { label: 'orderSn cross-tenant mismatch (A-3 in shopB)', filter: { shopId: 'shopB', orderSn: 'A-3', limit: 2 }, expected: 0 },
      { label: 'search by trackingNumber TB-4', filter: { search: 'TB-4', limit: 2 }, expected: 1 },
      { label: 'synthetic SHP_HEALTH_1 excluded', filter: { orderSn: 'SHP_HEALTH_1', limit: 2 }, expected: 0 },
      { label: 'synthetic LZD_HEALTH_2 excluded', filter: { search: 'LZD_HEALTH_2', limit: 2 }, expected: 0 },
    ];

    for (const tc of cases) {
      const res = await service.listOrders(db1, tc.filter);
      assert.equal(res.total, tc.expected, `${tc.label}: expected total=${tc.expected}, got ${res.total}`);
      // Repeat on page 2 to verify cache consistency with zero bleed between filters
      const page2 = await service.listOrders(db1, { ...tc.filter, page: 2 });
      assert.equal(page2.total, tc.expected, `${tc.label} page 2: expected total=${tc.expected}, got ${page2.total}`);
    }

    // Verify unsorted/duplicate allowedShopIds returns exact uncached total with 0 watermark/probe overhead
    const countBeforeCanonical = c1.countQueries;
    const resCanonical = await service.listOrders(db1, { allowedShopIds: ['shopB', 'shopA', 'shopA'], limit: 2 });
    assert.equal(resCanonical.total, 11);
    assert.equal(c1.countQueries, countBeforeCanonical + 1);
    assert.equal(c1.watermarkQueries, 0);
    assert.equal(c1.sqliteMasterProbes, 0);

    // Verify WeakMap isolation: db2 returns 3 (never 6 from db1 shopA!)
    const db2Res = await service.listOrders(db2, { shopId: 'shopA', limit: 2 });
    assert.equal(db2Res.total, 3);

    // Verify LRU max=256 bound never breaks exactness when > 260 distinct filters are queried
    for (let k = 0; k < 270; k++) {
      const r = await service.listOrders(db1, { shopId: 'shopA', channel: k === 0 ? 'shopee' : `ch_${k}`, limit: 2 });
      assert.equal(r.total, k === 0 ? 3 : 0);
    }
    const afterEviction = await service.listOrders(db1, { shopId: 'shopA', channel: 'shopee', limit: 2 });
    assert.equal(afterEviction.total, 3);

    // Pre-0007 schema compatibility (no idx_orders_updated_at -> watermarkCapability='UNSUPPORTED')
    const pre0007Sqlite = buildSqliteWithMigrations(
      ['0001_initial_schema.sql', '0002_saas_modules_schema.sql', '0003_schema_fixes.sql', '0004_oauth_sessions.sql', '0005_marketplace_apps.sql', '0006_packing_proof_index.sql']
    );
    for (let i = 0; i < 4; i++) {
      insertOrderRow(pre0007Sqlite, {
        id: `p_${i}`,
        shopId: 'shopA',
        orderSn: `PRE-${i}`,
        channel: 'shopee',
        status: 'READY_TO_SHIP',
        warehouseStatus: 'CHO_XAC_NHAN',
        createdAt: baseTs + i,
        updatedAt: baseTs + i,
      });
    }
    const { db: preDb, counters: preCounters } = createInstrumentedD1(pre0007Sqlite);
    const preRes = await service.listOrders(preDb, { shopId: 'shopA', limit: 2 });
    assert.equal(preRes.total, 4);
    assert.equal(preCounters.watermarkQueries, 0, 'Pre-0007 DB must not execute watermark query');
    assert.equal(preCounters.countQueries, 1);

    // Non-SQL unit mock DB returning orders.length === limit -> falls back cleanly to COUNT(*)
    const mockOrders = Array.from({ length: 2 }, (_, idx) => ({
      id: `m_${idx}`,
      shop_id: 'shopM',
      order_sn: `MOCK-${idx}`,
      channel: 'shopee',
      status: 'READY_TO_SHIP',
      warehouse_status: 'CHO_XAC_NHAN',
      total_amount: 100000,
      currency: 'VND',
      created_at: baseTs,
      updated_at: baseTs,
    }));
    const mockDb = {
      prepare(sql: string) {
        if (sql.includes('sqlite_master')) {
          throw new Error('no sqlite_master in unit mock');
        }
        return {
          bind() {
            return {
              async first() {
                return { total: 42 };
              },
              async all() {
                return { results: mockOrders };
              },
            };
          },
        };
      },
    } as unknown as D1Database;
    const mockRes = await service.listOrders(mockDb, { shopId: 'shopM', limit: 2 });
    assert.equal(mockRes.total, 42);

    sqlite1.close();
    sqlite2.close();
    pre0007Sqlite.close();
  });

  it('guarantees immediate exactness after updateWarehouseStatus, batchArrangeShipment, WebhookIngestionService, out-of-band SQL, manual invalidation, and concurrent inFlight write races', async () => {
    const sqlite = buildSqliteWithMigrations();
    const r2 = createR2();
    const service = new OrderService();
    const ingestion = new WebhookIngestionService();
    const baseTs = 1732200000000;

    // Seed 25 orders in CHO_XAC_NHAN (20 in shopA, 5 in shopB)
    for (let i = 0; i < 25; i++) {
      insertOrderRow(sqlite, {
        id: `ord_mut_${i}`,
        shopId: i < 20 ? 'shopA' : 'shopB',
        orderSn: `MUT-${String(i).padStart(3, '0')}`,
        channel: 'shopee',
        status: 'READY_TO_SHIP',
        warehouseStatus: 'CHO_XAC_NHAN',
        createdAt: baseTs + i,
        updatedAt: baseTs + i,
      });
    }

    const { db, counters } = createInstrumentedD1(sqlite);

    // Warm cache for CHO_XAC_NHAN (total=25) and shopA CHO_XAC_NHAN (total=20)
    assert.equal((await service.listOrders(db, { warehouseStatus: 'CHO_XAC_NHAN', limit: 10 })).total, 25);
    assert.equal((await service.listOrders(db, { shopId: 'shopA', warehouseStatus: 'CHO_XAC_NHAN', limit: 10 })).total, 20);
    // Verify uncached full-page read on page 2 matches authoritative count 25 with 0 watermark queries
    const countAfterWarm = counters.countQueries;
    assert.equal((await service.listOrders(db, { warehouseStatus: 'CHO_XAC_NHAN', page: 2, limit: 10 })).total, 25);
    assert.equal(counters.countQueries, countAfterWarm + 1);
    assert.equal(counters.watermarkQueries, 0);

    // 1. updateWarehouseStatus (even with frozen same-ms Date.now) invalidates cache immediately
    const realDateNow = Date.now;
    Date.now = () => baseTs + 24; // Exact same ms as newest seeded order!
    try {
      const ok = await service.updateWarehouseStatus(db, {
        orderSn: 'MUT-000',
        shopId: 'shopA',
        channel: 'shopee',
        newStatus: 'CHO_IN_DON',
        operatorId: 'staff_1',
      });
      assert.equal(ok, true);
      assert.equal((await service.listOrders(db, { warehouseStatus: 'CHO_XAC_NHAN', limit: 10 })).total, 24);
      assert.equal((await service.listOrders(db, { shopId: 'shopA', warehouseStatus: 'CHO_XAC_NHAN', limit: 10 })).total, 19);
      assert.equal((await service.listOrders(db, { warehouseStatus: 'CHO_IN_DON', limit: 10 })).total, 1);

      // Failed updateWarehouseStatus (expectedCurrentStatus mismatch -> changes=0) keeps exact counts
      const noop = await service.updateWarehouseStatus(db, {
        orderSn: 'MUT-000',
        shopId: 'shopA',
        channel: 'shopee',
        expectedCurrentStatus: 'CHO_XAC_NHAN',
        newStatus: 'CHO_DONG_GOI',
        operatorId: 'staff_1',
      });
      assert.equal(noop, false);
      assert.equal((await service.listOrders(db, { warehouseStatus: 'CHO_IN_DON', limit: 10 })).total, 1);
    } finally {
      Date.now = realDateNow;
    }

    // 2. batchArrangeShipment invalidates cache after each CAS update
    const registry = new ConnectorRegistry();
    registry.register({
      manifest: {
        channelId: 'shopee',
        displayName: 'Shopee',
        version: '2.0.0',
        supportsWebhook: true,
        supportsPolling: true,
        supportsChat: false,
        supportsAds: true,
      },
      async arrangeShipment(_ctx: unknown, req: { orderSn: string }) {
        return { success: true, trackingNumber: `SPX-${req.orderSn}`, carrier: 'SPX Express' };
      },
    } as any);

    const arrangeRes = await service.batchArrangeShipment(db, registry, {
      shopId: 'shopA',
      channelId: 'shopee',
      orderSns: ['MUT-001', 'MUT-002'],
      authContext: {
        tenantId: 'inhouse_default',
        shopId: 'shopA',
        channelId: 'shopee',
        credentials: { channelId: 'shopee', shopId: 'shopA', environment: 'live', partnerId: '1', partnerKey: 'k' },
        tokens: { accessToken: 'a', refreshToken: 'r', expireAtEpochMs: Date.now() + 3600_000 },
      },
      operatorId: 'staff_1',
    });
    assert.equal(arrangeRes.succeeded.length, 2);
    assert.equal((await service.listOrders(db, { warehouseStatus: 'CHO_XAC_NHAN', limit: 10 })).total, 22);
    assert.equal((await service.listOrders(db, { warehouseStatus: 'CHO_IN_DON', limit: 10 })).total, 3);

    // 3. WebhookIngestionService insert + update immediately visible via watermark / invalidation
    const whPayload = {
      orderSn: 'MUT-WEBHOOK-NEW',
      channel: 'shopee',
      shopId: 'shopA',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      totalAmount: 299000,
      providerEventTimestamp: baseTs + 5000,
    };
    await ingestion.ingestOrderWebhook(r2.bucket, db, JSON.stringify(whPayload), whPayload);
    assert.equal((await service.listOrders(db, { warehouseStatus: 'CHO_XAC_NHAN', limit: 10 })).total, 23);
    assert.equal((await service.listOrders(db, { shopId: 'shopA', warehouseStatus: 'CHO_XAC_NHAN', limit: 10 })).total, 18);

    // 4. Out-of-band direct SQL INSERT (simulating another Worker isolate without in-memory invalidation)
    // Even with an OLDER updated_at, MAX(rowid) in watermark catches the new row immediately!
    insertOrderRow(sqlite, {
      id: 'ord_oob_insert',
      shopId: 'shopA',
      orderSn: 'MUT-OOB-OLD-TS',
      channel: 'shopee',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      createdAt: baseTs - 99999,
      updatedAt: baseTs - 99999,
    });
    assert.equal((await service.listOrders(db, { warehouseStatus: 'CHO_XAC_NHAN', limit: 10 })).total, 24);
    assert.equal((await service.listOrders(db, { shopId: 'shopA', warehouseStatus: 'CHO_XAC_NHAN', limit: 10 })).total, 19);

    // 5. Out-of-band direct SQL UPDATE on shopA's top row while shopB holds global max_updated_at:
    // Global watermark (shopB's newer row + unchanged MAX(rowid)) stays identical, yet page1Head catches shopA's change!
    // (Note: app source has zero `DELETE FROM orders` statements.)
    insertOrderRow(sqlite, {
      id: 'ord_shopb_newest',
      shopId: 'shopB',
      orderSn: 'MUT-SHOPB-GLOBAL-HEAD',
      channel: 'shopee',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_GIAO_HANG',
      createdAt: baseTs + 10000,
      updatedAt: baseTs + 10000,
    });
    const shopAWarm = await service.listOrders(db, { shopId: 'shopA', warehouseStatus: 'CHO_XAC_NHAN', page: 1, limit: 10 });
    assert.equal(shopAWarm.total, 19);
    const shopAHead = shopAWarm.orders[0];
    sqlite
      .prepare("UPDATE orders SET warehouse_status = 'CHO_IN_DON' WHERE id = ?")
      .run(shopAHead.id);
    assert.equal((await service.listOrders(db, { shopId: 'shopA', warehouseStatus: 'CHO_XAC_NHAN', page: 1, limit: 10 })).total, 18);

    // 6. Concurrent write race while COUNT(*) already read stale 18 and is suspended:
    // Mutation happens mid-COUNT(*) -> subsequent read must see exact post-mutation 17 (never stale 18).
    let pausedAfterStaleRead = false;
    let releaseRaceCount!: () => void;
    const raceGate = new Promise<void>((resolve) => {
      releaseRaceCount = resolve;
    });
    const { db: raceDb } = createInstrumentedD1(sqlite, {
      onAfterCountQuery: async () => {
        if (!pausedAfterStaleRead) {
          pausedAfterStaleRead = true;
          await raceGate;
        }
      },
    });

    const inFlightReq = service.listOrders(raceDb, { shopId: 'shopA', warehouseStatus: 'CHO_XAC_NHAN', page: 1, limit: 10 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(pausedAfterStaleRead, true);

    // Concurrent mutation completes while Request 1 is still holding pre-mutation snapshot 18
    const movedOk = await service.updateWarehouseStatus(raceDb, {
      orderSn: 'MUT-003',
      shopId: 'shopA',
      channel: 'shopee',
      newStatus: 'CHO_IN_DON',
      operatorId: 'staff_race',
    });
    assert.equal(movedOk, true);

    // Request 1 returns its snapshot total 18; next request MUST run fresh COUNT(*) and return exact 17
    releaseRaceCount();
    const staleInFlightRes = await inFlightReq;
    assert.equal(staleInFlightRes.total, 18);

    const afterRaceRes = await service.listOrders(raceDb, { shopId: 'shopA', warehouseStatus: 'CHO_XAC_NHAN', page: 1, limit: 10 });
    assert.equal(afterRaceRes.total, 17, 'Concurrent write during in-flight COUNT(*) must never poison subsequent reads');

    sqlite.close();
  });

  it('R38-IR-F01 fail-if-bug-persists: guarantees exact counts across non-head/off-page out-of-band UPDATE, DELETE, backdated INSERT, same-ms writes, boundary transitions, and simulated cross-isolate readers', async () => {
    const sqlite = buildSqliteWithMigrations();
    const sqlCount = (sqlWhere: string, ...args: any[]): number => {
      const rows = sqlite
        .prepare(
          `SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND ${sqlWhere}`
        )
        .all(...args) as Array<{ total: number }>;
      return Number(rows[0]?.total ?? 0);
    };

    // Part A: Exact R38-IR-F01 counterexample (20 orders in shopA, 15 CHO_XAC_NHAN, updated_at=1000..1019)
    for (let i = 0; i < 20; i++) {
      insertOrderRow(sqlite, {
        id: `row${i}`,
        shopId: 'shopA',
        orderSn: `R39-F01-${String(i).padStart(3, '0')}`,
        channel: 'shopee',
        status: 'READY_TO_SHIP',
        warehouseStatus: i < 15 ? 'CHO_XAC_NHAN' : 'CHO_IN_DON',
        createdAt: 1000 + i,
        updatedAt: 1000 + i,
      });
    }

    const isolateAService = new OrderService();
    const isolateBService = new OrderService();
    const { db: dbIsolateA } = createInstrumentedD1(sqlite);
    const { db: dbIsolateB, counters: countersB } = createInstrumentedD1(sqlite);

    const beforeA = await isolateAService.listOrders(dbIsolateA, {
      shopId: 'shopA',
      warehouseStatus: 'CHO_XAC_NHAN',
      page: 1,
      limit: 10,
    });
    assert.equal(beforeA.total, 15);
    assert.equal(beforeA.orders.length, 10);

    // Out-of-band non-head update on row0 (below global max updated_at=1019; MAX(rowid) & page1 head unchanged)
    sqlite
      .prepare('UPDATE orders SET warehouse_status = ?, updated_at = ? WHERE id = ?')
      .run('CHO_IN_DON', 1002, 'row0');

    const exactAfterUpdate = sqlCount('shop_id = ? AND warehouse_status = ?', 'shopA', 'CHO_XAC_NHAN');
    assert.equal(exactAfterUpdate, 14);
    const afterA = await isolateAService.listOrders(dbIsolateA, {
      shopId: 'shopA',
      warehouseStatus: 'CHO_XAC_NHAN',
      page: 1,
      limit: 10,
    });
    assert.equal(afterA.total, 14, 'Same isolate must immediately reflect off-page non-head SQL UPDATE');
    const afterB = await isolateBService.listOrders(dbIsolateB, {
      shopId: 'shopA',
      warehouseStatus: 'CHO_XAC_NHAN',
      page: 1,
      limit: 10,
    });
    assert.equal(afterB.total, 14, 'Second isolate must reflect off-page non-head SQL UPDATE');

    // Part B: Expand multi-shop dataset to exact 20 CHO_XAC_NHAN in shopA + 12 in shopB + newer global head in shopB
    for (let i = 20; i < 26; i++) {
      insertOrderRow(sqlite, {
        id: `rowA_extra_${i}`,
        shopId: 'shopA',
        orderSn: `R39-A-EX-${i}`,
        channel: i % 2 === 0 ? 'shopee' : 'lazada',
        status: 'READY_TO_SHIP',
        warehouseStatus: 'CHO_XAC_NHAN',
        createdAt: 2000 + i,
        updatedAt: 2000 + i,
      });
    }
    for (let i = 0; i < 12; i++) {
      insertOrderRow(sqlite, {
        id: `rowB_${i}`,
        shopId: 'shopB',
        orderSn: `R39-B-${String(i).padStart(3, '0')}`,
        channel: i % 2 === 0 ? 'shopee' : 'tiktok',
        status: 'READY_TO_SHIP',
        warehouseStatus: 'CHO_XAC_NHAN',
        createdAt: 3000 + i,
        updatedAt: 3000 + i,
      });
    }
    // Keep highest updated_at and max_rowid cleanly above any off-page mutations
    insertOrderRow(sqlite, {
      id: 'row_head_cap',
      shopId: 'shopB',
      orderSn: 'R39-HEAD-CAP',
      channel: 'tiktok',
      status: 'COMPLETED',
      warehouseStatus: 'DA_GIAO_HANG',
      createdAt: 999999,
      updatedAt: 999999,
    });

    // Exact full-page boundary: shopA CHO_XAC_NHAN has 20 rows (page 2 @ limit 10 is exact full page -> total 20)
    assert.equal(sqlCount('shop_id = ? AND warehouse_status = ?', 'shopA', 'CHO_XAC_NHAN'), 20);
    const exactFullP2 = await isolateAService.listOrders(dbIsolateA, {
      shopId: 'shopA',
      warehouseStatus: 'CHO_XAC_NHAN',
      page: 2,
      limit: 10,
    });
    assert.equal(exactFullP2.orders.length, 10);
    assert.equal(exactFullP2.total, 20);

    // Same-millisecond non-head status + warehouse_status update on middle shopA row (keeping updated_at unchanged)
    sqlite
      .prepare("UPDATE orders SET status = 'SHIPPED', warehouse_status = 'CHO_GIAO_HANG' WHERE id = ?")
      .run('row1');
    assert.equal(
      (await isolateAService.listOrders(dbIsolateA, { shopId: 'shopA', warehouseStatus: 'CHO_XAC_NHAN', page: 1, limit: 10 })).total,
      sqlCount('shop_id = ? AND warehouse_status = ?', 'shopA', 'CHO_XAC_NHAN')
    );
    assert.equal(
      (await isolateBService.listOrders(dbIsolateB, { shopId: 'shopA', status: 'READY_TO_SHIP', page: 1, limit: 10 })).total,
      sqlCount('shop_id = ? AND status = ?', 'shopA', 'READY_TO_SHIP')
    );

    // Shrunk from 20 -> 19: page 2 @ limit 10 now returns 9 rows -> partial short-circuit (0 COUNT(*)) exact total=19; page 3 uses 1 COUNT(*) exact total=19
    countersB.reset();
    const partialP2 = await isolateBService.listOrders(dbIsolateB, {
      shopId: 'shopA',
      warehouseStatus: 'CHO_XAC_NHAN',
      page: 2,
      limit: 10,
    });
    assert.equal(partialP2.orders.length, 9);
    assert.equal(partialP2.total, 19);
    assert.equal(countersB.countQueries, 0);
    assert.equal(countersB.watermarkQueries, 0);

    const outOfRangeP3 = await isolateBService.listOrders(dbIsolateB, {
      shopId: 'shopA',
      warehouseStatus: 'CHO_XAC_NHAN',
      page: 3,
      limit: 10,
    });
    assert.equal(outOfRangeP3.orders.length, 0);
    assert.equal(outOfRangeP3.total, 19);
    assert.equal(countersB.countQueries, 1);

    // Off-page non-head DELETE in shopA + off-page UPDATE in shopB + backdated INSERT in shopA (all keeping MAX(rowid) & max_updated_at untouched)
    sqlite.prepare('DELETE FROM orders WHERE id = ?').run('row2');
    sqlite.prepare("UPDATE orders SET warehouse_status = 'CHO_IN_DON' WHERE id = ?").run('rowB_0');
    insertOrderRow(sqlite, {
      id: 'rowA_backdated',
      shopId: 'shopA',
      orderSn: 'R39-BACKDATED-01',
      channel: 'lazada',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      createdAt: 500,
      updatedAt: 500,
    });

    const filtersToVerify = [
      { label: 'shopA CHO_XAC_NHAN', filter: { shopId: 'shopA', warehouseStatus: 'CHO_XAC_NHAN' as const, limit: 10 }, where: "shop_id = 'shopA' AND warehouse_status = 'CHO_XAC_NHAN'" },
      { label: 'shopB CHO_XAC_NHAN', filter: { shopId: 'shopB', warehouseStatus: 'CHO_XAC_NHAN' as const, limit: 10 }, where: "shop_id = 'shopB' AND warehouse_status = 'CHO_XAC_NHAN'" },
      { label: 'allowedShopIds [shopA, shopB] CHO_XAC_NHAN', filter: { allowedShopIds: ['shopA', 'shopB'], warehouseStatus: 'CHO_XAC_NHAN' as const, limit: 10 }, where: "shop_id IN ('shopA','shopB') AND warehouse_status = 'CHO_XAC_NHAN'" },
      { label: 'channel shopee CHO_XAC_NHAN', filter: { channel: 'shopee', warehouseStatus: 'CHO_XAC_NHAN' as const, limit: 10 }, where: "channel = 'shopee' AND warehouse_status = 'CHO_XAC_NHAN'" },
      { label: 'status READY_TO_SHIP', filter: { status: 'READY_TO_SHIP', limit: 10 }, where: "status = 'READY_TO_SHIP'" },
    ];
    for (const check of filtersToVerify) {
      const expected = sqlCount(check.where);
      const gotA = await isolateAService.listOrders(dbIsolateA, { ...check.filter, page: 1 });
      const gotB = await isolateBService.listOrders(dbIsolateB, { ...check.filter, page: 1 });
      assert.equal(gotA.total, expected, `Isolate A ${check.label} mismatch`);
      assert.equal(gotB.total, expected, `Isolate B ${check.label} mismatch`);
    }

    sqlite.close();
  });

  it('preserves exact Hono GET /api/v1/orders envelope { data, meta.pagination: { page, limit, total, totalPages, hasNext } } and RBAC parity', async () => {
    const sqlite = buildSqliteWithMigrations();
    const r2 = createR2();
    const baseTs = 1732300000000;

    // Seed 12 orders in shopA, 7 orders in shopB, 6 orders in shopC (25 genuine total) + 2 synthetic pings
    for (let i = 0; i < 12; i++) {
      insertOrderRow(sqlite, {
        id: `api_a_${i}`,
        shopId: 'shopA',
        orderSn: `API-A-${String(i).padStart(2, '0')}`,
        channel: i % 2 === 0 ? 'shopee' : 'lazada',
        status: 'READY_TO_SHIP',
        warehouseStatus: i < 8 ? 'CHO_XAC_NHAN' : 'CHO_IN_DON',
        trackingNumber: `TRK-A-${i}`,
        createdAt: baseTs + i,
        updatedAt: baseTs + i,
      });
    }
    for (let i = 0; i < 7; i++) {
      insertOrderRow(sqlite, {
        id: `api_b_${i}`,
        shopId: 'shopB',
        orderSn: `API-B-${String(i).padStart(2, '0')}`,
        channel: 'tiktok',
        status: 'SHIPPED',
        warehouseStatus: 'CHO_GIAO_HANG',
        trackingNumber: `TRK-B-${i}`,
        createdAt: baseTs + 100 + i,
        updatedAt: baseTs + 100 + i,
      });
    }
    for (let i = 0; i < 6; i++) {
      insertOrderRow(sqlite, {
        id: `api_c_${i}`,
        shopId: 'shopC',
        orderSn: `API-C-${String(i).padStart(2, '0')}`,
        channel: 'shopee',
        status: 'READY_TO_SHIP',
        warehouseStatus: 'CHO_XAC_NHAN',
        createdAt: baseTs + 200 + i,
        updatedAt: baseTs + 200 + i,
      });
    }
    insertOrderRow(sqlite, {
      id: 'api_syn',
      shopId: 'shopA',
      orderSn: 'SHP_SYNTH_API',
      channel: 'shopee',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      createdAt: baseTs + 500,
      updatedAt: baseTs + 500,
    });

    const jwtSecret = 'r38-order-count-jwt-secret-32-chars!!';
    const { db, counters } = createInstrumentedD1(sqlite);
    const env = {
      DB: db,
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_MASTER_ENCRYPTION_KEY: 'r38-order-count-master-key-32-ch!',
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production' as const,
    };

    const staffAuth = new StaffAuthService(jwtSecret);
    const adminToken = await staffAuth.issueJwt({
      id: 'admin_1',
      email: 'admin@omihub.vn',
      fullName: 'Admin',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });
    const restrictedToken = await staffAuth.issueJwt({
      id: 'staff_ab',
      email: 'ab@omihub.vn',
      fullName: 'Staff AB',
      role: 'OPERATOR',
      allowedShopIds: ['shopA', 'shopB'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });

    const callOrdersApi = async (query: string, token: string) => {
      const res = await app.fetch(
        new Request(`https://omihub.api/api/v1/orders${query}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
        }),
        env as any
      );
      assert.equal(res.status, 200);
      return (await res.json()) as {
        success: boolean;
        data: any[];
        meta: { pagination: { page: number; limit: number; total: number; totalPages: number; hasNext: boolean } };
      };
    };

    // Admin global pagination at limit=10 (25 total -> 3 pages)
    const p1 = await callOrdersApi('?page=1&limit=10', adminToken);
    assert.equal(p1.success, true);
    assert.equal(p1.data.length, 10);
    assert.deepEqual(p1.meta.pagination, { page: 1, limit: 10, total: 25, totalPages: 3, hasNext: true });

    const p2 = await callOrdersApi('?page=2&limit=10', adminToken);
    assert.equal(p2.data.length, 10);
    assert.deepEqual(p2.meta.pagination, { page: 2, limit: 10, total: 25, totalPages: 3, hasNext: true });

    const p3 = await callOrdersApi('?page=3&limit=10', adminToken);
    assert.equal(p3.data.length, 5);
    assert.deepEqual(p3.meta.pagination, { page: 3, limit: 10, total: 25, totalPages: 3, hasNext: false });

    const p4 = await callOrdersApi('?page=4&limit=10', adminToken);
    assert.equal(p4.data.length, 0);
    assert.deepEqual(p4.meta.pagination, { page: 4, limit: 10, total: 25, totalPages: 3, hasNext: false });

    // Restricted RBAC staff (shopA + shopB = 19 total -> never sees shopC's 6 orders)
    const rbacP1 = await callOrdersApi('?page=1&limit=10', restrictedToken);
    assert.equal(rbacP1.data.length, 10);
    assert.deepEqual(rbacP1.meta.pagination, { page: 1, limit: 10, total: 19, totalPages: 2, hasNext: true });

    const rbacP2 = await callOrdersApi('?page=2&limit=10', restrictedToken);
    assert.equal(rbacP2.data.length, 9);
    assert.deepEqual(rbacP2.meta.pagination, { page: 2, limit: 10, total: 19, totalPages: 2, hasNext: false });

    // Filtered API call (shop_id=shopA & warehouse_status=CHO_XAC_NHAN => 8 total, limit=5)
    const f1 = await callOrdersApi('?shop_id=shopA&warehouse_status=CHO_XAC_NHAN&page=1&limit=5', restrictedToken);
    assert.deepEqual(f1.meta.pagination, { page: 1, limit: 5, total: 8, totalPages: 2, hasNext: true });

    // Mutate one order in shopA from CHO_XAC_NHAN -> CHO_IN_DON and verify API metadata updates immediately
    const orderService = new OrderService();
    const updatedOk = await orderService.updateWarehouseStatus(db, {
      orderSn: 'API-A-00',
      shopId: 'shopA',
      channel: 'shopee',
      newStatus: 'CHO_IN_DON',
      operatorId: 'staff_ab',
    });
    assert.equal(updatedOk, true);
    const f1After = await callOrdersApi('?shop_id=shopA&warehouse_status=CHO_XAC_NHAN&page=1&limit=5', restrictedToken);
    assert.deepEqual(f1After.meta.pagination, { page: 1, limit: 5, total: 7, totalPages: 2, hasNext: true });

    // Off-page non-head direct SQL UPDATE on api_a_1 (oldest CHO_XAC_NHAN in shopA, below shopC head):
    // HTTP API pagination metadata must immediately drop from 7 -> 6 without any service invalidation call.
    sqlite
      .prepare("UPDATE orders SET warehouse_status = 'CHO_IN_DON', updated_at = ? WHERE id = ?")
      .run(baseTs + 1, 'api_a_1');
    const f1OffPageAfter = await callOrdersApi('?shop_id=shopA&warehouse_status=CHO_XAC_NHAN&page=1&limit=5', restrictedToken);
    assert.deepEqual(f1OffPageAfter.meta.pagination, { page: 1, limit: 5, total: 6, totalPages: 2, hasNext: true });

    // Off-page SQL DELETE on shopC row (api_c_0): restrictedToken total (shopA+shopB=19) stays invariant, admin drops 25 -> 24
    sqlite.prepare('DELETE FROM orders WHERE id = ?').run('api_c_0');
    const rbacAfterShopCDelete = await callOrdersApi('?page=1&limit=10', restrictedToken);
    assert.deepEqual(rbacAfterShopCDelete.meta.pagination, { page: 1, limit: 10, total: 19, totalPages: 2, hasNext: true });
    const adminAfterShopCDelete = await callOrdersApi('?page=1&limit=10', adminToken);
    assert.deepEqual(adminAfterShopCDelete.meta.pagination, { page: 1, limit: 10, total: 24, totalPages: 3, hasNext: true });

    // Security / RBAC error scoping: unauthenticated -> 401; restrictedToken querying unassigned shopC -> 403
    const unauthRes = await app.fetch(new Request('https://omihub.api/api/v1/orders?page=1&limit=10'), env as any);
    assert.equal(unauthRes.status, 401);
    const forbiddenShopRes = await app.fetch(
      new Request('https://omihub.api/api/v1/orders?shop_id=shopC&page=1&limit=10', {
        method: 'GET',
        headers: { Authorization: `Bearer ${restrictedToken}` },
      }),
      env as any
    );
    assert.equal(forbiddenShopRes.status, 403);

    // Narrow search via API returns exact total=1 with 0 COUNT(*) queries
    const countBeforeSearch = counters.countQueries;
    const searchRes = await callOrdersApi('?search=TRK-B-3&page=1&limit=20', restrictedToken);
    assert.equal(searchRes.data.length, 1);
    assert.deepEqual(searchRes.meta.pagination, { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false });
    assert.equal(counters.countQueries, countBeforeSearch);

    sqlite.close();
  });
});
