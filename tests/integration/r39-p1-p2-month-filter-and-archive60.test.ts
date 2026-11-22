import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import {
  VN_OFFSET_MS,
  getVietnamCurrentMonthKey,
  resolveVietnamMonthRange,
  resolveVietnamSixtyDayCutoffMs,
} from '../../services/app/src/modules/orders/order-period.util.ts';
import { OrderService, type WarehouseStatus } from '../../services/app/src/modules/orders/order.service.ts';
import {
  decryptAndVerifyPortableArchive,
  encryptPortableArchive,
  sha256HexBytes,
} from '../../services/app/src/modules/ops/portable-archive-crypto.ts';
import {
  uploadEncryptedArchiveToGoogleDrive,
  type FetchLike,
} from '../../services/app/src/modules/ops/google-drive-archive.adapter.ts';
import {
  runMonthlyClosedOrderArchive,
  verifyArchiveBatchRestore,
  type MonthlyArchiveBundle,
} from '../../services/app/src/modules/ops/monthly-archive.service.ts';
import { registerMonthlyArchiveRoutes } from '../../services/app/src/modules/ops/monthly-archive.routes.ts';
import { StaffAuthService, type StaffJwtClaims } from '../../services/app/src/modules/auth/staff-auth.service.ts';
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
  '0010_owner_access_and_archive.sql',
] as const;

const STAGE1_NO_0007_MIGRATIONS = [
  '0001_initial_schema.sql',
  '0002_saas_modules_schema.sql',
  '0003_schema_fixes.sql',
  '0004_oauth_sessions.sql',
  '0005_marketplace_apps.sql',
  '0006_packing_proof_index.sql',
  '0008_order_event_sequencing.sql',
  '0009_sales_inventory_tiktok_bridge.sql',
  '0010_owner_access_and_archive.sql',
] as const;

function buildSqlite(migrations: ReadonlyArray<string> = ALL_MIGRATIONS): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  for (const m of migrations) {
    sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, m), 'utf8'));
  }
  return sqlite;
}

function seedOrder(
  sqlite: DatabaseSync,
  spec: {
    id: string;
    shopId: string;
    orderSn: string;
    channel?: string;
    status: string;
    warehouseStatus: WarehouseStatus;
    trackingNumber?: string | null;
    labelR2Key?: string | null;
    packProofVideoKey?: string | null;
    r2PayloadKey?: string | null;
    createdAt: number;
    updatedAt?: number;
  }
): void {
  sqlite
    .prepare(
      `INSERT INTO orders (
        id, shop_id, order_sn, channel, status, warehouse_status,
        total_amount, currency, tracking_number, shipping_carrier,
        label_r2_key, pack_proof_video_key, r2_payload_key, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 150000, 'VND', ?, 'SPX', ?, ?, ?, ?, ?)`
    )
    .run(
      spec.id,
      spec.shopId,
      spec.orderSn,
      spec.channel ?? 'shopee',
      spec.status,
      spec.warehouseStatus,
      spec.trackingNumber ?? null,
      spec.labelR2Key ?? null,
      spec.packProofVideoKey ?? null,
      spec.r2PayloadKey ?? null,
      spec.createdAt,
      spec.updatedAt ?? spec.createdAt
    );
}

function seedOrderItem(
  sqlite: DatabaseSync,
  spec: {
    id: string;
    orderId: string;
    orderSn: string;
    sku: string;
    itemName?: string;
    quantity?: number;
    price?: number;
    createdAt: number;
  }
): void {
  sqlite
    .prepare(
      `INSERT INTO order_items (
        id, order_id, order_sn, sku, item_name, quantity, price, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      spec.id,
      spec.orderId,
      spec.orderSn,
      spec.sku,
      spec.itemName ?? `Item ${spec.sku}`,
      spec.quantity ?? 1,
      spec.price ?? 150000,
      spec.createdAt
    );
}

describe('R39 P1 + P2: VN Month/History Order Filter & 60-Day Monthly Portable Archive', () => {
  it('computes exact Asia/Ho_Chi_Minh month ranges, 60-day cutoffs across UTC midnight, and rejects invalid months', () => {
    assert.equal(VN_OFFSET_MS, 7 * 60 * 60 * 1000);

    const nov = resolveVietnamMonthRange('2026-11');
    assert.deepEqual(nov, {
      month: '2026-11',
      startMs: 1793466000000, // 2026-10-31T17:00:00.000Z == 2026-11-01T00:00:00.000+07:00
      endMs: 1796058000000,   // 2026-11-30T17:00:00.000Z == 2026-12-01T00:00:00.000+07:00
    });

    const dec = resolveVietnamMonthRange('2026-12');
    assert.equal(dec.startMs, 1796058000000);
    assert.equal(dec.endMs, Date.UTC(2027, 0, 1, 0, 0, 0, 0) - VN_OFFSET_MS);

    // UTC midnight boundaries for Vietnam month rollover
    assert.equal(getVietnamCurrentMonthKey(Date.parse('2026-10-31T16:59:59.999Z')), '2026-10');
    assert.equal(getVietnamCurrentMonthKey(Date.parse('2026-10-31T17:00:00.000Z')), '2026-11');
    assert.equal(getVietnamCurrentMonthKey(Date.parse('2026-11-30T16:59:59.999Z')), '2026-11');
    assert.equal(getVietnamCurrentMonthKey(Date.parse('2026-11-30T17:00:00.000Z')), '2026-12');

    // Invalid month keys fail closed with INVALID_ORDER_MONTH
    for (const bad of ['', '2026', '2026-00', '2026-13', '2026-11-01', '26-11', 'invalid']) {
      assert.throws(() => resolveVietnamMonthRange(bad), /INVALID_ORDER_MONTH/);
    }

    // 60-day calendar cutoff across UTC midnight (16:59Z = 23:59 VN Nov 22 vs 17:00Z = 00:00 VN Nov 23)
    const nov22LateUtc = Date.parse('2026-11-22T16:59:59.999Z');
    const nov23VnStartUtc = Date.parse('2026-11-22T17:00:00.000Z');
    assert.equal(
      resolveVietnamSixtyDayCutoffMs(nov22LateUtc),
      Date.parse('2026-09-23T00:00:00.000+07:00')
    );
    assert.equal(
      resolveVietnamSixtyDayCutoffMs(nov23VnStartUtc),
      Date.parse('2026-09-24T00:00:00.000+07:00')
    );
  });

  it('EXPLAIN QUERY PLAN proves zero full-table SCAN orders$ across period, summary, and archive queries (with and without 0007)', () => {
    for (const migrations of [ALL_MIGRATIONS, STAGE1_NO_0007_MIGRATIONS]) {
      const sqlite = buildSqlite(migrations);
      const explain = (sql: string): string => {
        const rows = sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>;
        return rows.map((r) => r.detail).join(' | ');
      };

      const queries = [
        "SELECT * FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND created_at >= ? AND created_at < ? ORDER BY created_at DESC LIMIT ? OFFSET ?;",
        "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND created_at >= ? AND created_at < ?;",
        "SELECT * FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND shop_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at DESC LIMIT ? OFFSET ?;",
        "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND shop_id = ? AND created_at >= ? AND created_at < ?;",
        "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND shop_id IN (?, ?) AND created_at >= ? AND created_at < ?;",
        "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND created_at < ?;",
        "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND created_at < ? AND warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI', 'CHO_GIAO_HANG');",
        "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND shop_id = ? AND created_at < ? AND warehouse_status = 'KHIEU_NAI';",
        'SELECT * FROM orders WHERE created_at < ? ORDER BY created_at ASC, id ASC;',
        'SELECT * FROM order_archive_batches ORDER BY created_at DESC LIMIT ?;',
      ];

      for (const sql of queries) {
        const eqp = explain(sql);
        assert.doesNotMatch(eqp, /SCAN orders$/, `Unexpected full table scan for SQL: ${sql} -> ${eqp}`);
        assert.doesNotMatch(eqp, /SCAN order_archive_batches$/, `Unexpected batch scan for SQL: ${sql} -> ${eqp}`);
      }

      const monthDataEqp = explain(queries[0]);
      assert.doesNotMatch(monthDataEqp, /USE TEMP B-TREE/, `Month data query should avoid temp B-tree: ${monthDataEqp}`);
      const shopMonthDataEqp = explain(queries[2]);
      assert.doesNotMatch(shopMonthDataEqp, /USE TEMP B-TREE/, `Shop+month data query should avoid temp B-tree: ${shopMonthDataEqp}`);

      sqlite.close();
    }
  });

  it('filters current_month, month, history, old_pending, old_complaints with exact VN boundaries, RBAC, and exact lookup bypass', async () => {
    const sqlite = buildSqlite();
    const db = createD1(sqlite);
    const service = new OrderService();

    const novStart = 1793466000000; // 2026-11-01 00:00:00 +07:00
    const novEnd = 1796058000000;   // 2026-12-01 00:00:00 +07:00
    const novMid = novStart + 10 * 24 * 60 * 60 * 1000;

    // Seed Oct (history) orders right before Nov boundary & earlier
    seedOrder(sqlite, {
      id: 'ord_oct_pend_1',
      shopId: 'shopA',
      orderSn: 'OCT-PEND-01',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      trackingNumber: 'TRK-OCT-P1',
      createdAt: novStart - 1, // 2026-10-31 23:59:59.999 +07:00
    });
    seedOrder(sqlite, {
      id: 'ord_oct_pend_2',
      shopId: 'shopB',
      orderSn: 'OCT-PEND-02',
      status: 'PROCESSED',
      warehouseStatus: 'CHO_GIAO_HANG',
      createdAt: novStart - 86_400_000,
    });
    seedOrder(sqlite, {
      id: 'ord_oct_comp_1',
      shopId: 'shopA',
      orderSn: 'OCT-COMP-01',
      status: 'SHIPPED',
      warehouseStatus: 'KHIEU_NAI',
      createdAt: novStart - 2 * 86_400_000,
    });
    seedOrder(sqlite, {
      id: 'ord_oct_comp_c',
      shopId: 'shopC',
      orderSn: 'OCT-COMP-C',
      status: 'SHIPPED',
      warehouseStatus: 'KHIEU_NAI',
      createdAt: novStart - 3 * 86_400_000,
    });
    seedOrder(sqlite, {
      id: 'ord_oct_done_1',
      shopId: 'shopB',
      orderSn: 'OCT-DONE-01',
      status: 'COMPLETED',
      warehouseStatus: 'DA_GIAO_HANG',
      labelR2Key: 'labels/shopB/OCT-DONE-01.pdf',
      packProofVideoKey: 'videos/shopB/OCT-DONE-01.webm',
      createdAt: novStart - 5 * 86_400_000,
    });

    // Seed Nov orders on exact start boundary & right before Dec boundary
    seedOrder(sqlite, {
      id: 'ord_nov_a1',
      shopId: 'shopA',
      orderSn: 'NOV-A-01',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      createdAt: novStart, // exact 2026-11-01 00:00:00 +07:00
    });
    seedOrder(sqlite, {
      id: 'ord_nov_b1',
      shopId: 'shopB',
      orderSn: 'NOV-B-01',
      status: 'COMPLETED',
      warehouseStatus: 'DA_GIAO_HANG',
      createdAt: novEnd - 1, // exact 2026-11-30 23:59:59.999 +07:00
    });
    seedOrder(sqlite, {
      id: 'ord_nov_c1',
      shopId: 'shopC',
      orderSn: 'NOV-C-01',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_IN_DON',
      createdAt: novMid,
    });

    // Seed Dec order on exact Dec start boundary (must be excluded from Nov)
    seedOrder(sqlite, {
      id: 'ord_dec_a1',
      shopId: 'shopA',
      orderSn: 'DEC-A-01',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      createdAt: novEnd, // exact 2026-12-01 00:00:00 +07:00
    });

    // Synthetic ping in Nov (always excluded)
    seedOrder(sqlite, {
      id: 'ord_syn_nov',
      shopId: 'shopA',
      orderSn: 'SHP_PING_NOV',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      createdAt: novMid,
    });

    seedOrderItem(sqlite, {
      id: 'itm_oct_1',
      orderId: 'ord_oct_pend_1',
      orderSn: 'OCT-PEND-01',
      sku: 'SKU-OCT',
      createdAt: novStart - 1,
    });
    seedOrderItem(sqlite, {
      id: 'itm_nov_1',
      orderId: 'ord_nov_a1',
      orderSn: 'NOV-A-01',
      sku: 'SKU-NOV',
      createdAt: novStart,
    });

    // Baseline omitted scope returns all 9 genuine orders without period field
    const baseline = await service.listOrders(db, { limit: 50 });
    assert.equal(baseline.total, 9);
    assert.equal('period' in baseline, false);

    // Current month (Nov 2026) -> 3 orders
    const curNov = await service.listOrders(db, {
      scope: 'current_month',
      referenceNowMs: novMid,
      limit: 2,
    });
    assert.equal(curNov.total, 3);
    assert.equal(curNov.orders.length, 2);
    assert.equal(curNov.period?.month, '2026-11');
    assert.equal(curNov.period?.startMs, novStart);
    assert.equal(curNov.period?.endMs, novEnd);

    // Explicit month '2026-12' -> 1 order
    const decRes = await service.listOrders(db, {
      scope: 'month',
      month: '2026-12',
      referenceNowMs: novMid,
    });
    assert.equal(decRes.total, 1);
    assert.equal(decRes.orders[0].order_sn, 'DEC-A-01');

    // History (< Nov start) -> 5 orders
    const histRes = await service.listOrders(db, {
      scope: 'history',
      referenceNowMs: novMid,
    });
    assert.equal(histRes.total, 5);

    // old_pending (< Nov start & pending warehouse status) -> 2 orders
    const oldPendingRes = await service.listOrders(db, {
      scope: 'old_pending',
      referenceNowMs: novMid,
    });
    assert.equal(oldPendingRes.total, 2);
    assert.deepEqual(
      oldPendingRes.orders.map((o) => o.order_sn).sort(),
      ['OCT-PEND-01', 'OCT-PEND-02']
    );

    // old_complaints (< Nov start & KHIEU_NAI) -> 2 orders
    const oldComplaintsRes = await service.listOrders(db, {
      scope: 'old_complaints',
      referenceNowMs: novMid,
    });
    assert.equal(oldComplaintsRes.total, 2);
    assert.deepEqual(
      oldComplaintsRes.orders.map((o) => o.order_sn).sort(),
      ['OCT-COMP-01', 'OCT-COMP-C']
    );

    // Exact lookup bypass: orderSn or search finds Oct order even when scope='current_month'
    const lookupBySn = await service.listOrders(db, {
      scope: 'current_month',
      referenceNowMs: novMid,
      orderSn: 'OCT-PEND-01',
    });
    assert.equal(lookupBySn.total, 1);
    assert.equal(lookupBySn.orders[0].items.length, 1);
    assert.equal(lookupBySn.orders[0].items[0].sku, 'SKU-OCT');

    const lookupBySearch = await service.listOrders(db, {
      scope: 'current_month',
      referenceNowMs: novMid,
      search: 'TRK-OCT-P1',
    });
    assert.equal(lookupBySearch.total, 1);
    assert.equal(lookupBySearch.orders[0].order_sn, 'OCT-PEND-01');

    // Multi-shop RBAC summary isolation
    const globalSummary = await service.getOrderPeriodSummary(db, { referenceNowMs: novMid });
    assert.deepEqual(globalSummary, {
      currentMonth: '2026-11',
      startMs: novStart,
      endMs: novEnd,
      currentMonthOrders: 3,
      historyOrders: 5,
      oldPendingCount: 2,
      oldComplaintsCount: 2,
    });

    const rbacSummary = await service.getOrderPeriodSummary(db, {
      allowedShopIds: ['shopA', 'shopB'],
      referenceNowMs: novMid,
    });
    assert.deepEqual(rbacSummary, {
      currentMonth: '2026-11',
      startMs: novStart,
      endMs: novEnd,
      currentMonthOrders: 2,
      historyOrders: 4,
      oldPendingCount: 2,
      oldComplaintsCount: 1,
    });

    const emptyRbacSummary = await service.getOrderPeriodSummary(db, {
      allowedShopIds: [],
      referenceNowMs: novMid,
    });
    assert.equal(emptyRbacSummary.currentMonthOrders, 0);
    assert.equal(emptyRbacSummary.historyOrders, 0);

    // Out-of-band direct SQL insert in Nov reflects immediately in summary & listOrders
    seedOrder(sqlite, {
      id: 'ord_nov_oob',
      shopId: 'shopA',
      orderSn: 'NOV-A-OOB',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      createdAt: novMid + 5000,
    });
    assert.equal(
      (await service.getOrderPeriodSummary(db, { shopId: 'shopA', referenceNowMs: novMid })).currentMonthOrders,
      2
    );

    sqlite.close();
  });

  it('encrypts portable archives without DPAPI and fails closed on wrong passphrase or tamper', async () => {
    const passphrase = 'Strong-OmiHub-Archive-Passphrase-2026!';
    const payload = { batch: '2026-11', orders: [{ id: 'o1', label_r2_key: 'labels/s1/o1.pdf' }] };

    await assert.rejects(() => encryptPortableArchive(payload, 'short'), /INVALID_ARCHIVE_PASSPHRASE/);

    const encryptedA = await encryptPortableArchive(payload, passphrase);
    const encryptedB = await encryptPortableArchive(payload, passphrase);
    const envA = JSON.parse(encryptedA);
    const envB = JSON.parse(encryptedB);

    assert.equal(envA.format, 'omihub-portable-archive-v1');
    assert.equal(envA.kdf, 'PBKDF2-SHA256');
    assert.equal(envA.iterations, 210_000);
    assert.equal(envA.cipher, 'AES-256-GCM');
    assert.notEqual(envA.saltB64, envB.saltB64);
    assert.notEqual(envA.ivB64, envB.ivB64);
    assert.equal(envA.plaintextSha256, envB.plaintextSha256);

    const decrypted = await decryptAndVerifyPortableArchive<typeof payload>(encryptedA, passphrase);
    assert.deepEqual(decrypted.payload, payload);
    assert.equal(decrypted.plaintextSha256, envA.plaintextSha256);

    // Wrong passphrase fails closed
    await assert.rejects(
      () => decryptAndVerifyPortableArchive(encryptedA, 'Wrong-Passphrase-123456!'),
      /ARCHIVE_DECRYPT_AUTH_FAILED/
    );

    // Tampered ciphertext fails closed
    const tamperedCipher = { ...envA, ciphertextB64: envB.ciphertextB64 };
    await assert.rejects(
      () => decryptAndVerifyPortableArchive(JSON.stringify(tamperedCipher), passphrase),
      /ARCHIVE_CIPHERTEXT_TAMPERED/
    );

    // Tampered plaintext digest fails closed
    const tamperedHash = { ...envA, plaintextSha256: '0'.repeat(64) };
    await assert.rejects(
      () => decryptAndVerifyPortableArchive(JSON.stringify(tamperedHash), passphrase),
      /ARCHIVE_PLAINTEXT_HASH_MISMATCH/
    );

    // KDF downgrade fails closed
    const downgraded = { ...envA, iterations: 1000 };
    await assert.rejects(
      () => decryptAndVerifyPortableArchive(JSON.stringify(downgraded), passphrase),
      /ARCHIVE_DECRYPT_INVALID_FORMAT/
    );
  });

  it('archives >60d closed orders idempotently, preserves R2 refs & non-closed orders, and handles Drive pending/verified/failure fail-closed', async () => {
    const sqlite = buildSqlite();
    const db = createD1(sqlite);
    const r2 = createR2();
    const passphrase = 'Owner-Portable-Key-2026-Secure!';

    // Reference time: 2026-11-22 17:30:00Z == 2026-11-23 00:30:00 +07:00
    // VN 60-day cutoff == 2026-09-24 00:00:00 +07:00
    const referenceNowMs = Date.parse('2026-11-22T17:30:00.000Z');
    const cutoffMs = resolveVietnamSixtyDayCutoffMs(referenceNowMs);
    assert.equal(cutoffMs, Date.parse('2026-09-24T00:00:00.000+07:00'));

    // 1. Eligible (>60d, DA_GIAO_HANG, COMPLETED, zero open returns, with R2 refs & items)
    seedOrder(sqlite, {
      id: 'arch_elig_1',
      shopId: 'shopA',
      orderSn: 'ELIG-60D-01',
      status: 'COMPLETED',
      warehouseStatus: 'DA_GIAO_HANG',
      labelR2Key: 'labels/shopA/ELIG-60D-01.pdf',
      packProofVideoKey: 'videos/shopA/2026-09-20/ELIG-60D-01.webm',
      r2PayloadKey: 'webhooks/shopee/ELIG-60D-01.json',
      createdAt: cutoffMs - 1, // exact 1ms before VN cutoff
    });
    seedOrderItem(sqlite, {
      id: 'itm_elig_1a',
      orderId: 'arch_elig_1',
      orderSn: 'ELIG-60D-01',
      sku: 'SKU-ELIG-A',
      createdAt: cutoffMs - 1,
    });
    seedOrderItem(sqlite, {
      id: 'itm_elig_1b',
      orderId: 'arch_elig_1',
      orderSn: 'ELIG-60D-01',
      sku: 'SKU-ELIG-B',
      createdAt: cutoffMs - 1,
    });

    // 2. Eligible cancelled closed order with already-closed RESTOCKED return
    seedOrder(sqlite, {
      id: 'arch_elig_2',
      shopId: 'shopB',
      orderSn: 'ELIG-60D-02',
      status: 'CANCELLED',
      warehouseStatus: 'DA_GIAO_HANG',
      labelR2Key: 'labels/shopB/ELIG-60D-02.pdf',
      createdAt: cutoffMs - 5 * 86_400_000,
    });
    sqlite
      .prepare(
        `INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, created_at, updated_at)
         VALUES ('ret_closed', 'ELIG-60D-02', 'shopB', 'shopee', 'FAILED_DELIVERY', 'RESTOCKED', ?, ?)`
      )
      .run(cutoffMs - 86_400_000, cutoffMs - 86_400_000);

    // 3. Exact boundary (created_at === cutoffMs) -> MUST NOT be scanned/archived
    seedOrder(sqlite, {
      id: 'arch_boundary_keep',
      shopId: 'shopA',
      orderSn: 'KEEP-BOUNDARY-60D',
      status: 'COMPLETED',
      warehouseStatus: 'DA_GIAO_HANG',
      createdAt: cutoffMs,
    });

    // 4. Old pending (>60d, CHO_XAC_NHAN & CHO_GIAO_HANG) -> skippedPendingCount = 2
    seedOrder(sqlite, {
      id: 'arch_skip_pend1',
      shopId: 'shopA',
      orderSn: 'SKIP-PEND-01',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      createdAt: cutoffMs - 10_000,
    });
    seedOrder(sqlite, {
      id: 'arch_skip_pend2',
      shopId: 'shopB',
      orderSn: 'SKIP-PEND-02',
      status: 'SHIPPED',
      warehouseStatus: 'CHO_GIAO_HANG',
      createdAt: cutoffMs - 20_000,
    });

    // 5. Old complaint / open return / non-closed status -> skippedComplaintCount = 3
    seedOrder(sqlite, {
      id: 'arch_skip_comp1',
      shopId: 'shopA',
      orderSn: 'SKIP-COMP-01',
      status: 'SHIPPED',
      warehouseStatus: 'KHIEU_NAI',
      createdAt: cutoffMs - 30_000,
    });
    seedOrder(sqlite, {
      id: 'arch_skip_open_ret',
      shopId: 'shopA',
      orderSn: 'SKIP-OPEN-RET',
      status: 'COMPLETED',
      warehouseStatus: 'DA_GIAO_HANG',
      createdAt: cutoffMs - 40_000,
    });
    sqlite
      .prepare(
        `INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, created_at, updated_at)
         VALUES ('ret_open_1', 'SKIP-OPEN-RET', 'shopA', 'shopee', 'RETURN_REFUND', 'PENDING', ?, ?)`
      )
      .run(cutoffMs - 35_000, cutoffMs - 35_000);
    seedOrder(sqlite, {
      id: 'arch_skip_nonclosed',
      shopId: 'shopB',
      orderSn: 'SKIP-NONCLOSED',
      status: 'SHIPPED',
      warehouseStatus: 'DA_GIAO_HANG',
      createdAt: cutoffMs - 50_000,
    });

    // A. Unconfigured Drive OAuth -> zero network calls, status DRIVE_PENDING_AUTH
    let networkCalls = 0;
    const neverFetch: FetchLike = async () => {
      networkCalls++;
      throw new Error('Should not call fetch when Drive OAuth is unconfigured');
    };

    const run1 = await runMonthlyClosedOrderArchive(db, r2.bucket, {
      passphrase,
      periodKey: '2026-11',
      referenceNowMs,
      driveConfig: { clientId: 'cid', clientSecret: '', refreshToken: 'rt', folderId: 'fid' },
      fetchImpl: neverFetch,
    });

    assert.equal(networkCalls, 0);
    assert.equal(run1.status, 'DRIVE_PENDING_AUTH');
    assert.equal(run1.idempotentReplay, false);
    assert.equal(run1.orderCount, 2);
    assert.equal(run1.itemCount, 2);
    assert.equal(run1.skippedPendingCount, 2);
    assert.equal(run1.skippedComplaintCount, 3);
    assert.equal(run1.driveFileId, null);

    // Verify encrypted bundle in R2 contains both orders, 2 items, and all R2 keys
    const r2Obj = await r2.bucket.get(run1.r2ArchiveKey);
    assert.ok(r2Obj);
    const decrypted = await decryptAndVerifyPortableArchive<MonthlyArchiveBundle>(
      await new Response(r2Obj.body).text(),
      passphrase
    );
    assert.deepEqual(
      decrypted.payload.orders.map((o) => o.order_sn),
      ['ELIG-60D-02', 'ELIG-60D-01']
    );
    assert.equal(decrypted.payload.r2References[1].labelR2Key, 'labels/shopA/ELIG-60D-01.pdf');
    assert.equal(
      decrypted.payload.r2References[1].packProofVideoKey,
      'videos/shopA/2026-09-20/ELIG-60D-01.webm'
    );
    assert.equal(decrypted.payload.r2References[1].r2PayloadKey, 'webhooks/shopee/ELIG-60D-01.json');

    // Verify ZERO D1 deletions occurred
    const orderTotalRow = sqlite.prepare('SELECT COUNT(*) as n FROM orders').get() as { n: number };
    assert.equal(orderTotalRow.n, 8);

    // B. Idempotent repeat run without Drive config returns same batch
    const replay1 = await runMonthlyClosedOrderArchive(db, r2.bucket, {
      passphrase,
      periodKey: '2026-11',
      referenceNowMs,
      fetchImpl: neverFetch,
    });
    assert.equal(replay1.idempotentReplay, true);
    assert.equal(replay1.batchId, run1.batchId);
    assert.equal(replay1.status, 'DRIVE_PENDING_AUTH');

    // C. Verify restore API helper
    const restoreRes = await verifyArchiveBatchRestore(db, r2.bucket, {
      batchId: run1.batchId,
      passphrase,
    });
    assert.equal(restoreRes.verified, true);
    assert.equal(restoreRes.orderCount, 2);
    assert.equal(restoreRes.itemCount, 2);
    assert.equal(restoreRes.archivedItemLedgerCount, 2);
    assert.equal(restoreRes.r2ReferencesCount, 2);

    // D. Direct Drive adapter test: corrupt readback SHA -> ARCHIVE_PENDING fail-closed
    const corruptDriveFetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'mock_access_tok_123' }), { status: 200 });
      }
      if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable')) {
        return new Response('', {
          status: 200,
          headers: { Location: 'https://upload.example.invalid/session/abc' },
        });
      }
      if (url === 'https://upload.example.invalid/session/abc' && init?.method === 'PUT') {
        return new Response(JSON.stringify({ id: 'drive_file_corrupt_1' }), { status: 200 });
      }
      if (url === 'https://www.googleapis.com/drive/v3/files/drive_file_corrupt_1?alt=media') {
        return new Response('CORRUPTED_BYTES', { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    };

    const badDriveUpload = await uploadEncryptedArchiveToGoogleDrive(
      {
        clientId: 'cid-1',
        clientSecret: 'secret-super-sensitive',
        refreshToken: 'refresh-super-sensitive',
        folderId: 'folder-1',
      },
      { fileName: 'test.enc.json', content: '{"hello":"world"}' },
      corruptDriveFetch
    );
    assert.equal(badDriveUpload.uploaded, false);
    assert.equal(badDriveUpload.verified, false);
    assert.equal(badDriveUpload.status, 'ARCHIVE_PENDING');
    assert.match(badDriveUpload.reason ?? '', /GOOGLE_DRIVE_READBACK_/);

    // E. Retry monthly batch '2026-11' with failing Drive -> ARCHIVE_PENDING, then healthy Drive -> DRIVE_UPLOADED_VERIFIED
    const runFailDrive = await runMonthlyClosedOrderArchive(db, r2.bucket, {
      passphrase,
      periodKey: '2026-11',
      referenceNowMs,
      driveConfig: {
        clientId: 'cid-1',
        clientSecret: 'csecret-1',
        refreshToken: 'rtoken-1',
        folderId: 'folder-1',
      },
      fetchImpl: corruptDriveFetch,
    });
    assert.equal(runFailDrive.batchId, run1.batchId);
    assert.equal(runFailDrive.status, 'ARCHIVE_PENDING');
    assert.equal((sqlite.prepare('SELECT COUNT(*) as n FROM orders').get() as { n: number }).n, 8);

    const driveStore = new Map<string, Uint8Array>();
    const contentRangesSeen: string[] = [];
    const healthyDriveFetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'mock_access_ok' }), { status: 200 });
      }
      if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable')) {
        return new Response('', {
          status: 200,
          headers: { Location: 'https://upload.example.invalid/session/ok' },
        });
      }
      if (url === 'https://upload.example.invalid/session/ok' && init?.method === 'PUT') {
        const headers = new Headers(init.headers);
        contentRangesSeen.push(headers.get('Content-Range') ?? '');
        const bodyBytes = new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer());
        driveStore.set('drive_file_ok_99', bodyBytes);
        return new Response(JSON.stringify({ id: 'drive_file_ok_99' }), { status: 200 });
      }
      if (url === 'https://www.googleapis.com/drive/v3/files/drive_file_ok_99?alt=media') {
        const bytes = driveStore.get('drive_file_ok_99');
        assert.ok(bytes);
        return new Response(new Uint8Array(bytes), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    };

    const runDriveSuccess = await runMonthlyClosedOrderArchive(db, r2.bucket, {
      passphrase,
      periodKey: '2026-11',
      referenceNowMs,
      driveConfig: {
        clientId: 'cid-1',
        clientSecret: 'csecret-1',
        refreshToken: 'rtoken-1',
        folderId: 'folder-1',
      },
      fetchImpl: healthyDriveFetch,
    });
    assert.equal(runDriveSuccess.batchId, run1.batchId);
    assert.equal(runDriveSuccess.status, 'DRIVE_UPLOADED_VERIFIED');
    assert.equal(runDriveSuccess.driveFileId, 'drive_file_ok_99');
    assert.equal(contentRangesSeen.length, 1);
    assert.match(contentRangesSeen[0], /^bytes 0-\d+\/\d+$/);

    const driveBytes = driveStore.get('drive_file_ok_99');
    assert.ok(driveBytes);
    const driveSha = await sha256HexBytes(driveBytes);
    const expectedR2RawBytes = new TextEncoder().encode(await new Response((await r2.bucket.get(run1.r2ArchiveKey))!.body).text());
    assert.equal(driveSha, await sha256HexBytes(expectedR2RawBytes));
    const restoredFromDrive = await decryptAndVerifyPortableArchive<MonthlyArchiveBundle>(
      new TextDecoder().decode(driveBytes),
      passphrase
    );
    assert.equal(restoredFromDrive.payload.orders.length, 2);
    assert.equal(restoredFromDrive.plaintextSha256, runDriveSuccess.manifestSha256);

    // D2. Multi-chunk resumable Drive upload (HTTP 308 -> 200 -> ?alt=media SHA-256 verification)
    const multiChunkStore = new Map<string, Uint8Array>();
    const multiRanges: string[] = [];
    let uploadedBuf = new Uint8Array(0);
    const multiChunkFetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'mock_multi_tok' }), { status: 200 });
      }
      if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable')) {
        return new Response('', {
          status: 200,
          headers: { Location: 'https://upload.example.invalid/session/multi' },
        });
      }
      if (url === 'https://upload.example.invalid/session/multi' && init?.method === 'PUT') {
        const headers = new Headers(init.headers);
        const contentRange = headers.get('Content-Range') ?? '';
        multiRanges.push(contentRange);
        const chunkBytes = new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer());
        const merged = new Uint8Array(uploadedBuf.length + chunkBytes.length);
        merged.set(uploadedBuf, 0);
        merged.set(chunkBytes, uploadedBuf.length);
        uploadedBuf = merged;
        const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange);
        assert.ok(m);
        const end = Number(m[2]);
        const total = Number(m[3]);
        if (end + 1 < total) {
          return new Response('', { status: 308, headers: { Range: `bytes=0-${end}` } });
        }
        multiChunkStore.set('drive_multi_1', uploadedBuf);
        return new Response(JSON.stringify({ id: 'drive_multi_1' }), { status: 200 });
      }
      if (url === 'https://www.googleapis.com/drive/v3/files/drive_multi_1?alt=media') {
        const bytes = multiChunkStore.get('drive_multi_1');
        assert.ok(bytes);
        return new Response(new Uint8Array(bytes), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    };
    const multiRes = await uploadEncryptedArchiveToGoogleDrive(
      {
        clientId: 'cid-1',
        clientSecret: 'csecret-1',
        refreshToken: 'rtoken-1',
        folderId: 'folder-1',
      },
      { fileName: 'multi.enc.json', content: expectedR2RawBytes, chunkSizeBytes: 512 },
      multiChunkFetch
    );
    assert.equal(multiRes.status, 'DRIVE_UPLOADED_VERIFIED');
    assert.equal(multiRes.uploaded, true);
    assert.equal(multiRes.verified, true);
    assert.ok(multiRanges.length > 1, 'Expected multiple chunks with 512B chunk size');

    // Repeat call when already DRIVE_UPLOADED_VERIFIED is strictly idempotent with 0 network calls
    const finalReplay = await runMonthlyClosedOrderArchive(db, r2.bucket, {
      passphrase,
      periodKey: '2026-11',
      referenceNowMs,
      driveConfig: {
        clientId: 'cid-1',
        clientSecret: 'csecret-1',
        refreshToken: 'rtoken-1',
        folderId: 'folder-1',
      },
      fetchImpl: neverFetch,
    });
    assert.equal(finalReplay.idempotentReplay, true);
    assert.equal(finalReplay.retried, false);
    assert.equal(finalReplay.status, 'DRIVE_UPLOADED_VERIFIED');

    // F. Hono routes RBAC & end-to-end HTTP verification
    const jwtSecret = 'r39-archive-test-jwt-secret-32chars!';
    const staffAuth = new StaffAuthService(jwtSecret);
    const adminToken = await staffAuth.issueJwt({
      id: 'owner_1',
      email: 'owner@shophuyvan.vn',
      fullName: 'Owner',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });
    const operatorToken = await staffAuth.issueJwt({
      id: 'op_1',
      email: 'op@shophuyvan.vn',
      fullName: 'Operator',
      role: 'OPERATOR',
      allowedShopIds: ['shopA'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });

    const testApp = new Hono<{ Bindings: any; Variables: { staffClaims?: StaffJwtClaims } }>();
    testApp.use('/api/v1/*', async (c, next) => {
      const auth = c.req.header('Authorization') || '';
      if (!auth.startsWith('Bearer ')) return next();
      const claims = await staffAuth.verifyJwt(auth.slice(7));
      c.set('staffClaims', claims);
      return next();
    });
    registerMonthlyArchiveRoutes(testApp, {
      enforceRbac: (c, opts) => {
        const claims = c.get('staffClaims');
        if (claims && opts.allowedRoles) {
          staffAuth.assertRoleAccess(claims, opts.allowedRoles);
        }
      },
    });

    const env = {
      DB: db,
      BUCKET: r2.bucket,
      REPORTS_BUCKET: r2.bucket,
    };

    // Unauthenticated -> 401
    const unauthRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/ops/archive/batches'),
      env
    );
    assert.equal(unauthRes.status, 401);

    // Non-admin OPERATOR -> 403
    const forbidRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/ops/archive/monthly-run', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${operatorToken}`,
        },
        body: JSON.stringify({ passphrase, periodKey: '2026-12', referenceNowMs }),
      }),
      env
    );
    assert.equal(forbidRes.status, 403);

    // ADMIN runs December batch via HTTP -> 200 DRIVE_PENDING_AUTH (since env has no Drive OAuth)
    const adminRunRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/ops/archive/monthly-run', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ passphrase, periodKey: '2026-12', referenceNowMs }),
      }),
      env
    );
    assert.equal(adminRunRes.status, 200);
    const adminRunJson = (await adminRunRes.json()) as { success: boolean; data: { batchId: string; status: string; orderCount: number } };
    assert.equal(adminRunJson.success, true);
    assert.equal(adminRunJson.data.status, 'DRIVE_PENDING_AUTH');
    assert.equal(adminRunJson.data.orderCount, 0); // already archived in 2026-11!

    // ADMIN lists batches -> 2 batches
    const listBatchesRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/ops/archive/batches', {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env
    );
    assert.equal(listBatchesRes.status, 200);
    const listBatchesJson = (await listBatchesRes.json()) as { success: boolean; data: Array<{ id: string }> };
    assert.equal(listBatchesJson.data.length, 2);

    // ADMIN verify-restore with wrong passphrase -> 400; right passphrase -> 200
    const badVerifyRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/ops/archive/verify-restore', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ batchId: run1.batchId, passphrase: 'wrong-passphrase-123' }),
      }),
      env
    );
    assert.equal(badVerifyRes.status, 400);

    const okVerifyRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/ops/archive/verify-restore', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ batchId: run1.batchId, passphrase }),
      }),
      env
    );
    assert.equal(okVerifyRes.status, 200);
    const okVerifyJson = (await okVerifyRes.json()) as { success: boolean; data: { verified: boolean; orderCount: number } };
    assert.equal(okVerifyJson.data.verified, true);
    assert.equal(okVerifyJson.data.orderCount, 2);

    sqlite.close();
  });
});
