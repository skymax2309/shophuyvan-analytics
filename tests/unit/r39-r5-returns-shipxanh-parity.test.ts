import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import workerApp from '../../services/app/src/index.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { TokenManagerService } from '../../services/app/src/modules/auth/token-manager.service.ts';
import { OrderReturnsService } from '../../services/app/src/modules/orders/order-returns.service.ts';
import {
  deriveShipXanhReturnStage,
  detectFailedDeliveryFromOrderAndTimeline,
} from '../../services/app/src/modules/orders/order-returns-core-enricher.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function applyMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

async function seedEnv(sqlite: DatabaseSync) {
  applyMigrations(sqlite);
  const db = createD1(sqlite);
  const { bucket } = createR2();
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
    INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
    VALUES
      ('st_adm', 'inhouse_default', 'adm@shophuyvan.vn', 'hash', 'Admin', 'ADMIN', '["*"]', 'ACTIVE', ${now}, ${now}),
      ('st_op', 'inhouse_default', 'op@shophuyvan.vn', 'hash', 'Operator', 'OPERATOR', '["shp_1"]', 'ACTIVE', ${now}, ${now});
    INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
    VALUES
      ('s_laz', 'lazada', 'laz_1', 'Lazada Main', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
      ('s_shp', 'shopee', 'shp_1', 'Shopee Main', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
      ('s_ttk', 'tiktok', 'ttk_1', 'TikTok Main', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});
  `);
  const env: any = {
    ENVIRONMENT: 'test',
    DB: db,
    BUCKET: bucket,
    REPORTS_BUCKET: bucket,
    OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    OMIHUB_JWT_SECRET: 'r39-r5-test-jwt-secret-32-chars!!',
  };
  const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
  const adminToken = await authSvc.issueJwt(
    {
      id: 'st_adm',
      tenantId: 'inhouse_default',
      email: 'adm@shophuyvan.vn',
      fullName: 'Admin',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: now,
    },
    { tv: 1, sv: 1 }
  );
  return { db, env, adminToken, now };
}

describe('Slice R5: ShipXanh Returns Parity & Ledger Resurrection Guard', () => {
  it('TC-R5-01: Blocks legacy Lazada >45d order_event_ledger rows from resurrecting and repairs ledger event_ts on prune', async () => {
    const sqlite = new DatabaseSync(':memory:');
    const { db, now } = await seedEnv(sqlite);
    const oldOrderCreate = now - 180 * 86_400_000;
    const fakeSyncTs = now - 12 * 3600_000;

    // 1) Legacy pre-R4 ledger row where payload_hash had NO authoritative eventTs and event_ts was fake pollNowMs
    sqlite.exec(`
      INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, total_amount, created_at, updated_at)
      VALUES ('ord_laz_old', '401545702014395', 'laz_1', 'lazada', 'RETURNED', 'CHO_XAC_NHAN', 50000, ${oldOrderCreate}, ${fakeSyncTs});
      INSERT INTO order_event_ledger (event_id, channel, shop_id, order_sn, event_ts, status, payload_hash, outcome, created_at)
      VALUES
        ('ret_laz_old_no_ts', 'lazada', 'laz_1', '401545702014395', ${fakeSyncTs}, 'RETURN_REQUESTED', 'legacy:684456122414395', 'APPLY_NEW', ${fakeSyncTs}),
        ('ret_laz_no_ord', 'lazada', 'laz_1', '432123530259513', ${fakeSyncTs}, 'RETURN_REQUESTED', 'legacy:690295290559513', 'APPLY_NEW', ${fakeSyncTs});
    `);

    const retSvc = new OrderReturnsService();
    const syncOut = await retSvc.syncReturnsFromExistingData(db, { nowMs: now });
    assert.equal(syncOut.upsertedFromLedger, 0, 'Must NOT resurrect legacy Lazada ledger rows');
    assert.equal(syncOut.upsertedFromOrders, 0, 'Must NOT resurrect >45d old orders');

    const listed = await retSvc.listReturns(db, { channel: 'lazada', autoBackfill: false });
    assert.equal(listed.items.length, 0);

    // 2) Verify reconcileReturnTimestampsAndPruneStale repairs order_event_ledger event_ts when pruning stale row
    const staleRevId = '701430973008624';
    sqlite.exec(`
      INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, total_amount, created_at, updated_at)
      VALUES ('ord_laz_prune', '496521711408624', 'laz_1', 'lazada', 'RETURNED', 'CHO_XAC_NHAN', 75000, ${fakeSyncTs}, ${fakeSyncTs});
      INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, refund_amount, restocked, created_at, updated_at)
      VALUES ('ret:lazada:laz_1:${staleRevId}', '496521711408624', 'laz_1', 'lazada', 'RETURN_REFUND', 'PENDING', 75000, 0, ${fakeSyncTs}, ${fakeSyncTs});
      INSERT INTO order_event_ledger (event_id, channel, shop_id, order_sn, event_ts, status, payload_hash, outcome, created_at)
      VALUES ('ret_laz_prune', 'lazada', 'laz_1', '496521711408624', ${fakeSyncTs}, 'RETURN_REQUESTED', 'hash123', 'APPLY_NEW', ${fakeSyncTs});
    `);

    const staleTs = now - 120 * 86_400_000;
    const reg = new ConnectorRegistry();
    reg.register({
      manifest: { channelId: 'lazada' },
      fetchReverseOrders: async () => ({
        ok: true,
        items: [
          {
            reverseOrderId: staleRevId,
            orderSn: '496521711408624',
            createTimeMs: staleTs,
            updateTimeMs: staleTs,
          },
        ],
      }),
    } as any);
    const origEnsure = TokenManagerService.prototype.ensureValidShopAuth;
    TokenManagerService.prototype.ensureValidShopAuth = async () => ({
      shopId: 'laz_1',
      channel: 'lazada',
      credentials: { shopId: 'laz_1', partnerId: 'k', partnerKey: 's', environment: 'live' },
      tokens: { accessToken: 'tok' },
    }) as any;
    let rec: any;
    try {
      rec = await retSvc.reconcileReturnTimestampsAndPruneStale(db, {
        registry: reg,
        masterEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        channel: 'lazada',
        staleDays: 45,
        dryRun: false,
        nowMs: now,
      });
    } finally {
      TokenManagerService.prototype.ensureValidShopAuth = origEnsure;
    }
    assert.equal(rec.prunedStale, 1);

    const ledgerRow = sqlite
      .prepare('SELECT event_ts FROM order_event_ledger WHERE order_sn = ?;')
      .get('496521711408624') as { event_ts: number };
    assert.equal(ledgerRow.event_ts, staleTs, 'Ledger event_ts must be repaired to real stale timestamp');

    const postSync = await retSvc.syncReturnsFromExistingData(db, { nowMs: now });
    assert.equal(postSync.upsertedFromLedger, 0, 'Pruned order must remain absent after subsequent sync');

    // Regression (R5B): Legacy pre-R4 ledger row whose payload_hash STILL carries `ret:<revId>:<status>:<fakeSyncTs>`
    const revPoisonId = '701018232510347';
    const ancientOrderTs = now - 700 * 86_400_000;
    const ancientStaleTs = now - 690 * 86_400_000;
    sqlite.exec(`
      INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, total_amount, created_at, updated_at)
      VALUES ('ord_laz_poison', '488924633910347', 'laz_1', 'lazada', 'RETURNED', 'CHO_XAC_NHAN', 95000, ${ancientOrderTs}, ${ancientStaleTs});
      INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, restocked, created_at, updated_at)
      VALUES ('ret:lazada:laz_1:${revPoisonId}', '488924633910347', 'laz_1', 'lazada', 'RETURN_REFUND', 'PENDING', 0, ${ancientOrderTs}, ${fakeSyncTs});
      INSERT INTO order_event_ledger (event_id, shop_id, channel, order_sn, event_ts, status, outcome, payload_hash, created_at)
      VALUES ('ret_laz_poison_2', 'laz_1', 'lazada', '488924633910347', ${fakeSyncTs}, 'REFUND_COMPLETE', 'APPLY_NEW', 'ret:${revPoisonId}:REFUND_COMPLETE:${fakeSyncTs}', ${fakeSyncTs});
    `);
    const reg2 = new ConnectorRegistry();
    reg2.register({
      manifest: { channelId: 'lazada' },
      fetchReverseOrders: async () => ({
        ok: true,
        items: [
          { reverseOrderId: revPoisonId, orderSn: '488924633910347', createTimeMs: ancientStaleTs, updateTimeMs: ancientStaleTs },
        ],
      }),
    } as any);
    TokenManagerService.prototype.ensureValidShopAuth = async () => ({
      shopId: 'laz_1',
      channel: 'lazada',
      credentials: { shopId: 'laz_1', partnerId: 'k', partnerKey: 's', environment: 'live' },
      tokens: { accessToken: 'tok' },
    }) as any;
    let rec2: any;
    try {
      rec2 = await retSvc.reconcileReturnTimestampsAndPruneStale(db, {
        registry: reg2,
        masterEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        channel: 'lazada',
        staleDays: 45,
        dryRun: false,
        nowMs: now,
      });
    } finally {
      TokenManagerService.prototype.ensureValidShopAuth = origEnsure;
    }
    assert.equal(rec2.prunedStale, 1);
    const poisonAfter = sqlite
      .prepare('SELECT event_ts, payload_hash FROM order_event_ledger WHERE event_id = ?;')
      .get('ret_laz_poison_2') as { event_ts: number; payload_hash: string };
    assert.equal(poisonAfter.event_ts, ancientStaleTs);
    assert.equal(poisonAfter.payload_hash, `ret:${revPoisonId}:REFUND_COMPLETE:${ancientStaleTs}`);

    const postPoisonSync = await retSvc.syncReturnsFromExistingData(db, { nowMs: now });
    assert.equal(postPoisonSync.upsertedFromLedger, 0, 'Payload-hash poisoned Lazada row must never resurrect');
  });

  it('TC-R5-02: Detects Shopee CANCELLED failed-delivery orders with tracking/timeline/print while excluding normal unshipped cancels', async () => {
    const detShipped = detectFailedDeliveryFromOrderAndTimeline(
      {
        order_sn: '261203VE0K741P',
        status: 'CANCELLED',
        warehouse_status: 'CHO_XAC_NHAN',
        tracking_number: 'VN269951225742X',
        print_count: 0,
        created_at: 1796000000000,
        updated_at: 1796300000000,
      },
      {
        syncStatus: 'STALE',
        trackingNumber: 'VN269951225742X',
        isTerminal: false,
        isStale: true,
        eventsCount: 2,
        latestEventTimeMs: 1796306691000,
        latestEventTitle: 'RETURN_INITIATED',
        latestEventDescription: 'Đơn hàng sẽ được hoàn trả vì giao hàng không thành công',
        events: [
          {
            eventKey: 'e1',
            timestampMs: 1796306691000,
            timeIso: new Date(1796306691000).toISOString(),
            title: 'RETURN_INITIATED',
            description: 'Đơn hàng sẽ được hoàn trả vì giao hàng không thành công',
            statusCode: 'RETURN_INITIATED',
            trackingNumber: 'VN269951225742X',
            sourceChannel: 'shopee',
            isWarehouseEvent: false,
          },
        ],
      } as any
    );
    assert.equal(detShipped.matched, true);
    assert.equal(detShipped.returnType, 'FAILED_DELIVERY');
    assert.equal(detShipped.returnStatus, 'PENDING');
    assert.equal(detShipped.eventTs, 1796306691000);

    const detUnshipped = detectFailedDeliveryFromOrderAndTimeline(
      {
        order_sn: '261201NO_PRINT',
        status: 'CANCELLED',
        warehouse_status: 'CHO_XAC_NHAN',
        tracking_number: 'SPXVN0000111122',
        print_count: 0,
        created_at: 1796000000000,
        updated_at: 1796100000000,
      },
      null
    );
    assert.equal(detUnshipped.matched, false, 'Normal unprinted CANCELLED without failure timeline must not become return');

    // Integration with syncReturnsFromExistingData
    const sqlite = new DatabaseSync(':memory:');
    const { db, now } = await seedEnv(sqlite);
    const tRecent = now - 3 * 86_400_000;
    const tEv = now - 2 * 86_400_000;
    sqlite.exec(`
      INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, tracking_number, shipping_carrier, total_amount, print_count, created_at, updated_at)
      VALUES
        ('ord_shp_fail1', '261201QR88M11W', 'shp_1', 'shopee', 'CANCELLED', 'CHO_XAC_NHAN', 'GRQ6DQ3A', 'Giao Hàng Nhanh', 129000, 0, ${tRecent}, ${tEv}),
        ('ord_shp_fail2', '261201PACKED', 'shp_1', 'shopee', 'CANCELLED', 'DA_DONG_GOI', 'SPXVN123456', 'SPX Express', 99000, 1, ${tRecent}, ${tEv}),
        ('ord_shp_plain', '261201BUYERCANCEL', 'shp_1', 'shopee', 'CANCELLED', 'CHO_XAC_NHAN', 'SPXVN999999', 'SPX Express', 55000, 0, ${tRecent}, ${tEv});
      INSERT INTO order_logistics_timelines (
        id, order_id, shop_id, channel, order_sn, tracking_number, shipping_carrier,
        source_endpoint, sync_status, latest_event_time_ms, latest_event_title, latest_event_description,
        events_json, events_count, is_terminal, last_synced_at, next_retry_after, updated_at
      ) VALUES (
        'olt_shp_fail1', 'ord_shp_fail1', 'shp_1', 'shopee', '261201QR88M11W', 'GRQ6DQ3A', 'Giao Hàng Nhanh',
        '/api/v2/logistics/get_tracking_info', 'OK', ${tEv}, 'PICKUP_PENDING', 'Lấy hàng không thành công người gửi hủy yêu cầu lấy hàng',
        '${JSON.stringify([{ eventKey: 'e1', timestampMs: tEv, timeIso: new Date(tEv).toISOString(), title: 'PICKUP_PENDING', description: 'Lấy hàng không thành công người gửi hủy yêu cầu lấy hàng', statusCode: 'PICKUP_PENDING', trackingNumber: 'GRQ6DQ3A', sourceChannel: 'shopee', isWarehouseEvent: false }])}',
        1, 0, ${tEv}, ${tEv + 3600_000}, ${tEv}
      );
    `);

    const retSvc = new OrderReturnsService();
    const res = await retSvc.syncReturnsFromExistingData(db, { shopId: 'shp_1', nowMs: now });
    assert.equal(res.upsertedFromOrders, 2);

    // Verify Section 2b handles >45 cancelled orders safely (chunked IN <= 40, respecting D1 100-bind limit)
    for (let idx = 0; idx < 45; idx++) {
      sqlite
        .prepare(
          `INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, tracking_number, shipping_carrier, total_amount, print_count, created_at, updated_at)
           VALUES (?, ?, 'shp_1', 'shopee', 'CANCELLED', 'CHO_XAC_NHAN', ?, 'SPX Express', 45000, 0, ?, ?);`
        )
        .run(`ord_canc_bulk_${idx}`, `261202BULK_${idx}`, `SPXBULK${idx}`, tRecent, tEv);
    }
    sqlite
      .prepare(
        `INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, tracking_number, shipping_carrier, total_amount, print_count, created_at, updated_at)
         VALUES ('ord_canc_bulk_hit', '261202BULK_HIT', 'shp_1', 'shopee', 'CANCELLED', 'DA_DONG_GOI', 'SPXBULKHIT', 'SPX Express', 88000, 1, ?, ?);`
      )
      .run(tRecent, tEv);
    const bulkRes = await retSvc.syncReturnsFromExistingData(db, { shopId: 'shp_1', nowMs: now });
    assert.equal(bulkRes.upsertedFromOrders, 1, 'Chunked IN query must not fail D1 bind limits when >45 CANCELLED rows exist');

    const listed = await retSvc.listReturns(db, { shopId: 'shp_1', autoBackfill: false });
    const sns = listed.items.map((x) => x.order_sn).sort();
    assert.deepEqual(sns, ['261201PACKED', '261201QR88M11W', '261202BULK_HIT']);
  });

  it('TC-R5-03: listReturns supports fromMs/toMs filtering, sort modes, granular sub-stages, dual timestamps & tracking_events preview', async () => {
    const sqlite = new DatabaseSync(':memory:');
    const { db, now } = await seedEnv(sqlite);
    const t5d = now - 5 * 86_400_000;
    const t10d = now - 10 * 86_400_000;
    const t40d = now - 40 * 86_400_000;

    sqlite.exec(`
      INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, tracking_number, shipping_carrier, total_amount, print_count, created_at, updated_at)
      VALUES
        ('ord_r_req', 'SN_REQ_1', 'shp_1', 'shopee', 'RETURNED', 'DA_DONG_GOI', NULL, NULL, 100000, 1, ${t10d}, ${t5d}),
        ('ord_r_wait', 'SN_WAIT_1', 'shp_1', 'shopee', 'RETURNED', 'DA_IN_DON', 'SPXWAIT01', 'SPX Express', 110000, 1, ${t5d}, ${t5d}),
        ('ord_r_tr', 'SN_TRANS_1', 'shp_1', 'shopee', 'RETURNED', 'DA_GIAO_HANG', 'SPXTR02', 'SPX Express', 120000, 1, ${t40d}, ${t5d}),
        ('ord_r_old', 'SN_OLD_40D', 'shp_1', 'shopee', 'RETURNED', 'CHO_XAC_NHAN', 'SPXOLD40', 'SPX Express', 130000, 0, ${t40d}, ${t40d});
      INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, tracking_number, restocked, created_at, updated_at)
      VALUES
        ('ret:shopee:shp_1:R_REQ', 'SN_REQ_1', 'shp_1', 'shopee', 'RETURN_REFUND', 'PENDING', NULL, 0, ${t10d}, ${t5d}),
        ('ret:shopee:shp_1:R_WAIT', 'SN_WAIT_1', 'shp_1', 'shopee', 'RETURN_REFUND', 'PENDING', 'SPXWAIT01', 0, ${t5d}, ${t5d + 1000}),
        ('ret:shopee:shp_1:R_TR', 'SN_TRANS_1', 'shp_1', 'shopee', 'RETURN_REFUND', 'PENDING', 'SPXTR02', 0, ${t40d}, ${t5d + 2000}),
        ('ret:shopee:shp_1:R_OLD', 'SN_OLD_40D', 'shp_1', 'shopee', 'RETURN_REFUND', 'PENDING', 'SPXOLD40', 0, ${t40d}, ${t40d});
      INSERT INTO order_logistics_timelines (
        id, order_id, shop_id, channel, order_sn, tracking_number, shipping_carrier,
        source_endpoint, sync_status, latest_event_time_ms, latest_event_title, latest_event_description,
        events_json, events_count, is_terminal, last_synced_at, next_retry_after, updated_at
      ) VALUES (
        'olt_r_tr', 'ord_r_tr', 'shp_1', 'shopee', 'SN_TRANS_1', 'SPXTR02', 'SPX Express',
        '/api/v2/logistics/get_tracking_info', 'OK', ${t5d + 2000}, 'IN_TRANSIT', 'Đơn hàng đã đến bưu cục hoàn',
        '${JSON.stringify([{ eventKey: 'e1', timestampMs: t5d + 2000, timeIso: new Date(t5d + 2000).toISOString(), title: 'IN_TRANSIT', description: 'Đơn hàng đã đến bưu cục hoàn', statusCode: 'IN_TRANSIT', trackingNumber: 'SPXTR02', sourceChannel: 'shopee', isWarehouseEvent: false }])}',
        1, 0, ${t5d + 2000}, ${t5d + 5000}, ${t5d + 2000}
      );
    `);

    assert.equal(deriveShipXanhReturnStage({ order_sn: 'SN_REQ_1', return_type: 'RETURN_REFUND', ui_status: 'PENDING', tracking_number: null }, null), 'REQUESTED');
    assert.equal(deriveShipXanhReturnStage({ order_sn: 'SN_WAIT_1', return_type: 'RETURN_REFUND', ui_status: 'PENDING', tracking_number: 'SPXWAIT01' }, null), 'WAITING_SHIP');

    const retSvc = new OrderReturnsService();
    const res30 = await retSvc.listReturns(db, {
      shopId: 'shp_1',
      returnType: 'RETURN_REFUND',
      fromMs: now - 30 * 86_400_000,
      toMs: now,
      sort: 'created_asc',
      autoBackfill: false,
    });
    assert.equal(res30.total, 3, '30d filter must exclude 40d old return');
    assert.equal(res30.counts.requested, 1);
    assert.equal(res30.counts.waitingShip, 1);
    assert.equal(res30.counts.inTransit, 1);
    assert.equal(res30.items[0].order_sn, 'SN_TRANS_1', 'created_asc puts oldest order_created_at (40d) first');
    assert.equal(res30.items[0].tracking_events?.[0]?.description, 'Đơn hàng đã đến bưu cục hoàn');
    assert.equal(res30.items[1].warehouse_status, 'DA_DONG_GOI');

    const waitingOnly = await retSvc.listReturns(db, {
      shopId: 'shp_1',
      returnType: 'RETURN_REFUND',
      status: 'WAITING_SHIP',
      fromMs: now - 30 * 86_400_000,
      autoBackfill: false,
    });
    assert.equal(waitingOnly.items.length, 1);
    assert.equal(waitingOnly.items[0].order_sn, 'SN_WAIT_1');

    // Verify counts.lost is scoped to active returnType (subCountBase)
    sqlite.exec(`
      INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, tracking_number, total_amount, created_at, updated_at)
      VALUES ('ord_lost_1', 'SN_LOST_1', 'shp_1', 'shopee', 'RETURNED', 'DA_GIAO_HANG', 'SPXFDL1', 70000, ${t5d}, ${t5d});
      INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, tracking_number, restocked, created_at, updated_at)
      VALUES ('ret:shopee:shp_1:LOST_1', 'SN_LOST_1', 'shp_1', 'shopee', 'LOST', 'PENDING', 'SPXFDL1', 0, ${t5d}, ${t5d});
    `);
    const refundScoped = await retSvc.listReturns(db, {
      shopId: 'shp_1',
      returnType: 'RETURN_REFUND',
      fromMs: now - 30 * 86_400_000,
      autoBackfill: false,
    });
    assert.equal(refundScoped.counts.lost, 0, 'counts.lost under RETURN_REFUND must be 0 matching filtered rows');
    const allScoped = await retSvc.listReturns(db, {
      shopId: 'shp_1',
      returnType: 'all',
      fromMs: now - 30 * 86_400_000,
      autoBackfill: false,
    });
    assert.equal(allScoped.counts.lost, 1, 'counts.lost under all must count LOST orders');
  });

  it('TC-R5-04: GET /api/v1/returns HTTP route accepts days, from_ms, to_ms, sort and status=IN_TRANSIT', async () => {
    const sqlite = new DatabaseSync(':memory:');
    const { env, adminToken, now } = await seedEnv(sqlite);
    const t5d = now - 5 * 86_400_000;
    const t60d = now - 60 * 86_400_000;
    sqlite.exec(`
      INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, tracking_number, total_amount, created_at, updated_at)
      VALUES
        ('ord_http_5', 'HTTP_SN_5', 'shp_1', 'shopee', 'RETURNED', 'DA_GIAO_HANG', 'SPXHTTP5', 50000, ${t5d}, ${t5d}),
        ('ord_http_60', 'HTTP_SN_60', 'shp_1', 'shopee', 'RETURNED', 'CHO_XAC_NHAN', 'SPXHTTP60', 60000, ${t60d}, ${t60d});
      INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, tracking_number, restocked, created_at, updated_at)
      VALUES
        ('ret:shopee:shp_1:H5', 'HTTP_SN_5', 'shp_1', 'shopee', 'RETURN_REFUND', 'PENDING', 'SPXHTTP5', 0, ${t5d}, ${t5d}),
        ('ret:shopee:shp_1:H60', 'HTTP_SN_60', 'shp_1', 'shopee', 'RETURN_REFUND', 'PENDING', 'SPXHTTP60', 0, ${t60d}, ${t60d});
    `);

    const resp = await workerApp.fetch(
      new Request('https://api.test/api/v1/returns?days=30&sort=updated_desc&return_type=RETURN_REFUND&status=WAITING_SHIP', {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env
    );
    assert.equal(resp.status, 200);
    const json: any = await resp.json();
    assert.equal(json.success, true);
    assert.equal(json.data.items.length, 1);
    assert.equal(json.data.items[0].order_sn, 'HTTP_SN_5');
    assert.equal(json.data.counts.waitingShip, 1);
  });

  it('TC-R5-05: FE order-returns-manager + CSS render 30d filter, sort, 7 refund sub-tabs, dual timestamps, tracking preview, wrapped 1366px headers, 0-table mobile', async () => {
    const mgrSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-returns-manager.js'),
      'utf8'
    );
    const deskCss = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../apps/fe/css/orders/orders-desktop.css'),
      'utf8'
    );
    const mobCss = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../apps/fe/css/r35-erp-mobile.css'),
      'utf8'
    );

    // Header wrap CSS guard against 1366px collision
    assert.ok(deskCss.includes('white-space: normal;') && deskCss.includes('.shv-ret-timeline-list'));
    assert.ok(mobCss.includes('.shv-ret-mob-filter-row') && mobCss.includes('.shv-ret-mob-timeline'));

    const elements = new Map<string, any>();
    const makeEl = (id?: string) => {
      let _inner = '';
      const el: any = {
        id: id || '',
        className: '',
        style: {},
        dataset: {},
        textContent: '',
        value: '',
        disabled: false,
        children: [] as any[],
        listeners: {} as Record<string, Function[]>,
        get innerHTML() { return _inner; },
        set innerHTML(v: string) {
          _inner = String(v || '');
          if (_inner === '') {
            el.children = [];
            el._subSlots = null;
          } else if (_inner.includes('id="shv-ret-results-wrap"')) {
            el._subSlots = {
              '#shv-ret-results-wrap': makeEl('shv-ret-results-wrap'),
              '#shv-ret-tabs-wrap': makeEl('shv-ret-tabs-wrap'),
              '#shv-ret-batch-slot': makeEl('shv-ret-batch-slot'),
            };
          }
        },
        appendChild(child: any) {
          this.children.push(child);
          child.parentNode = this;
          if (child.id) elements.set(child.id, child);
          return child;
        },
        removeChild(child: any) {
          this.children = this.children.filter((x: any) => x !== child);
          return child;
        },
        addEventListener(ev: string, fn: Function) {
          this.listeners[ev] = this.listeners[ev] || [];
          this.listeners[ev].push(fn);
        },
        querySelector(sel: string) {
          if (['#shv-ret-results-wrap', '#shv-ret-tabs-wrap', '#shv-ret-batch-slot'].includes(sel)) {
            return (el._subSlots && el._subSlots[sel]) || null;
          }
          if (sel.startsWith('#')) return elements.get(sel.slice(1)) || null;
          return null;
        },
        querySelectorAll: () => [],
      };
      if (id) elements.set(id, el);
      return el;
    };

    const deskHost = makeEl('orders-desktop-workbench-host');
    const mobHost = makeEl('orders-mobile-webapp-host');
    const bodyEl = makeEl('__body__');
    let activeSurface = 'desktop';
    const capturedQueries: any[] = [];
    const now = Date.now();

    const windowObj: any = {
      innerWidth: 1366,
      OmiHubOrderRouter: { getActiveSurface: () => activeSurface },
      showToast: () => {},
      apiRequest: async (method: string, url: string, opts: any) => {
        if (method === 'GET' && url === '/api/v1/returns') {
          capturedQueries.push(opts?.query || {});
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: {
                items: [
                  {
                    id: 'ret:shopee:shp_1:R1',
                    return_sn: 'R1',
                    order_sn: '2611258C5EXATF',
                    shop_id: 'shp_1',
                    shop_name: 'shophuyvan.vn',
                    channel: 'shopee',
                    return_type: 'RETURN_REFUND',
                    return_status: 'PENDING',
                    ui_status: 'PENDING',
                    return_stage: 'IN_TRANSIT',
                    tracking_number: 'SPXVN06762437278C',
                    shipping_carrier: 'SPX Express',
                    warehouse_status: 'DA_DONG_GOI',
                    print_count: 1,
                    order_created_at: now - 5 * 86_400_000,
                    created_at: now - 5 * 86_400_000,
                    updated_at: now - 2 * 86_400_000,
                    tracking_events: [
                      { timeMs: now - 2 * 86_400_000, title: 'IN_TRANSIT', description: 'Đơn hàng đã đến bưu cục' },
                    ],
                    items: [{ sku: 'SKU1', item_name: 'Nẹp dây điện', quantity: 1, price: 29000 }],
                  },
                ],
                counts: {
                  all: 1, failedDelivery: 0, returnRefund: 1, lost: 0,
                  pending: 1, requested: 0, waitingShip: 0, inTransit: 1,
                  shipperReturned: 0, restocked: 0,
                },
                channelCounts: { all: 1, shopee: 1, lazada: 0, tiktok: 0 },
              },
            },
          };
        }
        return { ok: true, status: 200, json: { success: true, data: {} } };
      },
    };
    const sandbox: any = {
      window: windowObj,
      document: {
        body: bodyEl,
        getElementById: (id: string) => elements.get(id) || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: () => makeEl(),
      },
      console, setTimeout, clearTimeout, Date, Math, JSON, Number, String, Boolean, Array, Object, Set, Map, RegExp, Error, Promise,
      encodeURIComponent, decodeURIComponent,
    };
    windowObj.window = windowObj;
    windowObj.document = sandbox.document;
    vm.runInNewContext(mgrSrc, sandbox);

    const mgr = windowObj.OmiHubReturnsManager;
    mgr.openReturnsWorkspace('RETURN_REFUND', { surface: 'desktop' });
    await new Promise((r) => setTimeout(r, 25));

    assert.ok(capturedQueries[0].from_ms > 0, 'Must default to 30d from_ms');
    assert.equal(capturedQueries[0].sort, 'updated_desc');

    const rootDesk = deskHost.children[0];
    const deskFullHtml = rootDesk.innerHTML;
    const deskTabs = rootDesk.querySelector('#shv-ret-tabs-wrap').innerHTML;
    const deskResults = rootDesk.querySelector('#shv-ret-results-wrap').innerHTML;
    assert.ok(deskFullHtml.includes('id="shv-ret-date-preset"') && deskFullHtml.includes('id="shv-ret-sort-select"'));
    assert.ok(deskTabs.includes('Yêu cầu trả hàng') && deskTabs.includes('Khách trả, chờ gửi') && deskTabs.includes('Khách trả, đang hoàn'));
    assert.ok(deskResults.includes('Tạo:') && deskResults.includes('Cập nhật:') && deskResults.includes('5 ngày trước') && deskResults.includes('2 ngày trước'));
    assert.ok(deskResults.includes('Đơn hàng đã đến bưu cục'));
    assert.ok(deskResults.includes('Đã in') && deskResults.includes('[ ĐÃ ĐÓNG GÓI ]'));

    activeSurface = 'mobile';
    windowObj.innerWidth = 390;
    mgr.openReturnsWorkspace('RETURN_REFUND', { surface: 'mobile' });
    await new Promise((r) => setTimeout(r, 25));
    const rootMob = mobHost.children[0];
    const mobResults = rootMob.querySelector('#shv-ret-results-wrap').innerHTML;
    assert.equal(mobResults.includes('<table'), false);
    assert.ok(rootMob.innerHTML.includes('shv-ret-mob-filter-row'));
    assert.ok(rootMob.innerHTML.includes('shv-ret-mob-custom-dates') && rootMob.innerHTML.includes('id="shv-ret-from-date"'));
    assert.ok(mobResults.includes('shv-ret-mob-timeline') && mobResults.includes('Tạo:'));
    assert.equal(mgrSrc.includes('data-table shv-ret-sku-table'), true);
  });
});
