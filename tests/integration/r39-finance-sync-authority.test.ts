/**
 * =========================================================================
 * R39 Finance Authority & Channel Sync Integration Suite
 *
 * Verifies:
 * 1. GET /api/v1/analytics/finance-authority:
 *    - 401 UNAUTHORIZED when session is missing
 *    - VIEW_ROLES can read authority summary without probe (probeExecuted=false)
 *    - Shop scope isolation: non-ADMIN staff sees only allowed shops
 *    - RBAC: non-ADMIN staff requesting ?probe=1 is rejected with 403 FORBIDDEN
 *    - ADMIN ?probe=1 live probe: TikTok -> READY_LOCAL_BRIDGE (SESSION_PROBE, granted iff CONNECTED_VERIFIED),
 *      Lazada test env -> TEST_ENV_UNVERIFIED
 * 2. POST /api/v1/analytics/sync-finance:
 *    - 401 UNAUTHORIZED when unauthenticated
 *    - 403 FORBIDDEN for non-ADMIN roles
 *    - Cross-shop rejection: SHOP_ACCESS_DENIED when scopeShopIds excludes target shop
 *    - 404 NOT_FOUND for non-existent shop
 *    - TikTok: returns USE_LOCAL_BRIDGE with zero mutations
 *    - Pre-0017 fail-closed: returns 503 MIGRATION_0017_REQUIRED when table is missing
 *    - Shopee bounded sync: signed VND fee deductions, buyer observation, skips missing D1 order,
 *      deterministic SHA-256 replay idempotency, and fail-closed permission denial
 *    - Lazada bounded sync: initial settlement + subsequent negative refund/adjustment + replay idempotency
 * 3. POST /api/v1/channels/tiktok/bridge/ingest-finance:
 *    - Staff authenticated (ADMIN/OPERATOR) + cross-shop rejection (403)
 *    - Rejects secret/cookie/msToken fields (400 BRIDGE_FORBIDDEN_SECRET_FIELD)
 *    - Ingests verified settlement + negative adjustment + suppresses unsettled status=1 placeholder 0
 *    - Records buyer payment observation (tiktok_order:<orderSn>)
 * 4. POST /api/internal/tiktok-bridge/finance:
 *    - Requires HMAC signature with timestamp and nonce
 *    - Rejects missing, invalid, or stale signatures
 *    - Replay protection: re-using the same nonce is rejected (409/401)
 * 5. Local launcher (:19510) POST /api/local/tiktok/finance/sync:
 *    - dryRun preview mode (zero Core post, bounded <= 20, zero secrets)
 *    - live mode signs HMAC payload and posts cleanly to Core /api/internal/tiktok-bridge/finance
 * =========================================================================
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';
import { signBridgeRequest } from '../helpers/tiktok-bridge-test-helpers.mjs';
import { AnalyticsService } from '../../services/app/src/modules/analytics/analytics.service.ts';
import { FinanceSyncService } from '../../services/app/src/modules/channels/finance-sync.service.ts';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import { TikTokBridgeService } from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.service.ts';
import { createTikTokLocalLauncher } from '../../services/app/src/modules/channels/tiktok/tiktok-local-launcher.mjs';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import { CronReconcilerService } from '../../services/app/src/modules/ops/cron-reconciler.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { OrderEventCursorService } from '../../services/app/src/modules/channels/order-event-cursor.service.ts';
import { TikTokRemoteQueueService } from '../../services/app/src/modules/channels/tiktok/tiktok-remote-queue.service.ts';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';
import { SkuMappingService } from '../../services/app/src/modules/inventory/sku-mapping.service.ts';
import { getVietnamCurrentMonthKey, resolveVietnamMonthRange } from '../../services/app/src/modules/orders/order-period.util.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const JWT_SECRET = 'r39-fin-jwt-secret-at-least-32-chars-long!!';
const MASTER_KEY = 'r39-fin-master-key-at-least-32-chars-long!';
const BRIDGE_SECRET = 'r39-fin-bridge-secret-32-chars-long!!';

function buildTestDb(maxMigrationPrefix?: string): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && (!maxMigrationPrefix || f <= maxMigrationPrefix))
    .sort();
  for (const f of files) {
    db.exec(readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
  return db;
}

function buildProductionNo0007Db(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && !f.startsWith('0007_'))
    .sort();
  for (const f of files) {
    db.exec(readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
  return db;
}

async function issueToken(
  role: 'ADMIN' | 'WAREHOUSE_LEAD' | 'OPERATOR' | 'CSKH' | 'PACKER',
  allowedShopIds: string[] = ['*'],
  sub = 'staff_r39_fin'
): Promise<string> {
  const auth = new StaffAuthService(JWT_SECRET);
  return auth.issueJwt({
    id: sub,
    email: `${sub}@omihub.local`,
    fullName: `Test ${role}`,
    role,
    allowedShopIds,
    status: 'ACTIVE',
    createdAt: Date.now(),
  });
}

describe('R39 Finance Authority & Channel Sync Integration Suite', () => {
  // -------------------------------------------------------------------------
  // 1. GET /api/v1/analytics/finance-authority
  // -------------------------------------------------------------------------
  describe('1. GET /api/v1/analytics/finance-authority', () => {
    it('rejects unauthenticated requests with 401 UNAUTHORIZED', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const d1 = createD1(rawDb);
        const res = await app.request('/api/v1/analytics/finance-authority', {
          headers: {},
        }, {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        });
        assert.equal(res.status, 401);
      } finally {
        rawDb.close();
      }
    });

    it('allows VIEW_ROLES without probe, returning shops within staff scope', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, environment, created_at, updated_at) VALUES
            ('shop_sp_1', 'shop_sp_1', 'shopee', 'Shopee Store 1', 'ACTIVE', 'live', ${now}, ${now}),
            ('shop_lzd_1', 'shop_lzd_1', 'lazada', 'Lazada Test', 'ACTIVE', 'test', ${now}, ${now}),
            ('shop_tt_1', 'shop_tt_1', 'tiktok', 'TikTok VN', 'ACTIVE', 'live', ${now}, ${now});
        `);

        const d1 = createD1(rawDb);

        // Operator with restricted scope to shop_sp_1 only
        const operatorToken = await issueToken('OPERATOR', ['shop_sp_1'], 'op_sp_only');
        const resScoped = await app.request('/api/v1/analytics/finance-authority', {
          headers: { Authorization: `Bearer ${operatorToken}` },
        }, {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        });

        assert.equal(resScoped.status, 200);
        const jsonScoped = (await resScoped.json() as any).data;
        assert.equal(jsonScoped.probeExecuted, false);
        assert.equal(jsonScoped.shops.length, 1);
        assert.equal(jsonScoped.shops[0].shopId, 'shop_sp_1');
        assert.equal(jsonScoped.shops[0].authorityStatus, 'UNPROBED');

        // Admin sees all shops
        const adminToken = await issueToken('ADMIN', ['*'], 'admin_all');
        const resAdmin = await app.request('/api/v1/analytics/finance-authority', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        });

        assert.equal(resAdmin.status, 200);
        const jsonAdmin = (await resAdmin.json() as any).data;
        assert.equal(jsonAdmin.probeExecuted, false);
        assert.equal(jsonAdmin.shops.length, 3);
      } finally {
        rawDb.close();
      }
    });

    it('rejects ?probe=1 for non-ADMIN staff with 403 FORBIDDEN', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const d1 = createD1(rawDb);
        const operatorToken = await issueToken('OPERATOR', ['*'], 'op_probe_attempt');
        const res = await app.request('/api/v1/analytics/finance-authority?probe=1', {
          headers: { Authorization: `Bearer ${operatorToken}` },
        }, {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        });

        assert.equal(res.status, 403);
      } finally {
        rawDb.close();
      }
    });

    it('executes live probe for ADMIN: Lazada test is TEST_ENV_UNVERIFIED and TikTok honors bridge session state', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, environment, created_at, updated_at) VALUES
            ('shop_lzd_test', 'shop_lzd_test', 'lazada', 'Lazada Test Env', 'ACTIVE', 'test', ${now}, ${now}),
            ('shop_tt_unconnected', 'shop_tt_unconnected', 'tiktok', 'TikTok Unconnected', 'ACTIVE', 'live', ${now}, ${now}),
            ('shop_tt_connected', 'shop_tt_connected', 'tiktok', 'TikTok Connected', 'ACTIVE', 'live', ${now}, ${now});
          INSERT INTO tiktok_bridge_sessions
            (shop_id, profile_key, status, host_label, last_heartbeat_at, last_success_at, updated_at)
          VALUES
            ('shop_tt_connected', 'prof_tt_connected', 'CONNECTED_VERIFIED', 'HOST-PC', ${now}, ${now}, ${now});
        `);

        const d1 = createD1(rawDb);
        const adminToken = await issueToken('ADMIN', ['*'], 'admin_probe');
        const res = await app.request('/api/v1/analytics/finance-authority?probe=1', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        });

        assert.equal(res.status, 200);
        const json = (await res.json() as any).data;
        assert.equal(json.probeExecuted, true);

        const lzd = json.shops.find((s: any) => s.shopId === 'shop_lzd_test');
        assert.ok(lzd);
        assert.equal(lzd.authorityStatus, 'TEST_ENV_UNVERIFIED');
        assert.equal(lzd.granted, false);

        const ttUnconnected = json.shops.find((s: any) => s.shopId === 'shop_tt_unconnected');
        assert.ok(ttUnconnected);
        assert.equal(ttUnconnected.authorityStatus, 'READY_LOCAL_BRIDGE');
        assert.equal(ttUnconnected.probeMethod, 'SESSION_PROBE');
        assert.equal(ttUnconnected.granted, false);
        assert.equal(ttUnconnected.blockerCode, 'BRIDGE_NOT_CONNECTED');

        const ttConnected = json.shops.find((s: any) => s.shopId === 'shop_tt_connected');
        assert.ok(ttConnected);
        assert.equal(ttConnected.authorityStatus, 'READY_LOCAL_BRIDGE');
        assert.equal(ttConnected.probeMethod, 'SESSION_PROBE');
        assert.equal(ttConnected.granted, true);
      } finally {
        rawDb.close();
      }
    });
  });

  // -------------------------------------------------------------------------
  // 2. POST /api/v1/analytics/sync-finance
  // -------------------------------------------------------------------------
  describe('2. POST /api/v1/analytics/sync-finance', () => {
    it('rejects unauthenticated requests with 401 UNAUTHORIZED', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const d1 = createD1(rawDb);
        const res = await app.request('/api/v1/analytics/sync-finance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: 'shop_sp_1' }),
        }, {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        });
        assert.equal(res.status, 401);
      } finally {
        rawDb.close();
      }
    });

    it('rejects non-ADMIN staff with 403 FORBIDDEN', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const d1 = createD1(rawDb);
        const opToken = await issueToken('OPERATOR', ['*'], 'op_sync_attempt');
        const res = await app.request('/api/v1/analytics/sync-finance', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${opToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ shopId: 'shop_sp_1' }),
        }, {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        });
        assert.equal(res.status, 403);
      } finally {
        rawDb.close();
      }
    });

    it('enforces cross-shop rejection (SHOP_ACCESS_DENIED) when scopeShopIds excludes target shop', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES
            ('shop_sp_1', 'shop_sp_1', 'shopee', 'Store 1', 'ACTIVE', ${now}, ${now}),
            ('shop_sp_2', 'shop_sp_2', 'shopee', 'Store 2', 'ACTIVE', ${now}, ${now});
        `);

        const d1 = createD1(rawDb);
        const svc = new FinanceSyncService();
        await assert.rejects(
          () => svc.syncShopFinance(d1, { shopId: 'shop_sp_2', scopeShopIds: ['shop_sp_1'] }),
          /Access denied for shop 'shop_sp_2'/
        );
      } finally {
        rawDb.close();
      }
    });

    it('returns 404 NOT_FOUND when shopId does not exist in shops table', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const d1 = createD1(rawDb);
        const adminToken = await issueToken('ADMIN', ['*'], 'admin_404');
        const res = await app.request('/api/v1/analytics/sync-finance', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ shopId: 'non_existent_shop' }),
        }, {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        });
        assert.equal(res.status, 404);
      } finally {
        rawDb.close();
      }
    });

    it('returns USE_LOCAL_BRIDGE for TikTok shop without remote API calls', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES
            ('shop_tt_bridge', 'shop_tt_bridge', 'tiktok', 'TikTok Test', 'ACTIVE', ${now}, ${now});
        `);

        const d1 = createD1(rawDb);
        const adminToken = await issueToken('ADMIN', ['*'], 'admin_tt_sync');
        const res = await app.request('/api/v1/analytics/sync-finance', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ shopId: 'shop_tt_bridge' }),
        }, {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        });

        assert.equal(res.status, 200);
        const json = (await res.json() as any).data;
        assert.equal(json.syncStatus, 'USE_LOCAL_BRIDGE');
        assert.equal(json.authority, 'READY_LOCAL_BRIDGE');
        assert.equal(json.syncedCount, 0);
        assert.equal(json.replayedCount, 0);
        assert.ok(json.blockers.some((b: any) => b.code === 'USE_LOCAL_BRIDGE'));
      } finally {
        rawDb.close();
      }
    });

    it('fails closed with 503 MIGRATION_0017_REQUIRED when finance_source_events table is missing', async () => {
      const rawDb = buildTestDb('0016_inventory_order_reservations.sql');
      try {
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES
            ('shop_sp_pre0017', 'shop_sp_pre0017', 'shopee', 'Shopee Pre', 'ACTIVE', ${now}, ${now});
        `);

        const d1 = createD1(rawDb);
        const adminToken = await issueToken('ADMIN', ['*'], 'admin_pre0017');
        const res = await app.request('/api/v1/analytics/sync-finance', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ shopId: 'shop_sp_pre0017' }),
        }, {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        });

        assert.equal(res.status, 503);
        const errJson = await res.json() as any;
        assert.equal(errJson.error.code, 'MIGRATION_0017_REQUIRED');
      } finally {
        rawDb.close();
      }
    });

    it('performs bounded Shopee sync: writes signed VND source events, buyer observation, skips missing D1 order, replays idempotently, and fails closed on permission error', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        const encryptedKey = await encryptSecret('mock_partner_key_123', MASTER_KEY);
        const encryptedToken = await encryptSecret('mock_access_token_456', MASTER_KEY);
        const encryptedRefresh = await encryptSecret('mock_refresh_token_789', MASTER_KEY);

        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, partner_id, partner_key, access_token, refresh_token, token_expire_at, created_at, updated_at) VALUES
            ('shop_sp_sync', 'shop_sp_sync', 'shopee', 'Shopee Test', 'ACTIVE', '123456', '${encryptedKey}', '${encryptedToken}', '${encryptedRefresh}', ${now + 86400000}, ${now}, ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_1', 'shop_sp_sync', 'SP_ORD_001', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 250000, 'VND', ${now}, ${now});
        `);

        const d1 = createD1(rawDb);
        const credService = new ShopCredentialsService(MASTER_KEY);
        const analyticsService = new AnalyticsService();
        const tiktokBridgeService = new TikTokBridgeService();

        // 1. Fail-closed permission denial test
        const deniedFetcher: typeof fetch = async () =>
          new Response(JSON.stringify({
            error: 'error_permission',
            message: 'Partner does not have permission for payment API',
          }), { status: 403, headers: { 'Content-Type': 'application/json' } });

        const deniedSyncSvc = new FinanceSyncService({
          analyticsService,
          shopeeConnector: new ShopeeConnector(deniedFetcher),
          tiktokBridgeService,
          credentialsService: credService,
        });
        const deniedRes = await deniedSyncSvc.syncShopFinance(d1, {
          shopId: 'shop_sp_sync',
          sampleOrderSns: ['SP_ORD_001'],
          scopeShopIds: ['shop_sp_sync'],
          credentialsService: credService,
        });
        assert.equal(deniedRes.syncStatus, 'PERMISSION_BLOCKED');
        assert.equal(deniedRes.authority, 'PERMISSION_MISSING');
        assert.equal(deniedRes.syncedCount, 0);
        assert.equal(rawDb.prepare('SELECT COUNT(*) AS n FROM finance_source_events').get()?.n, 0);

        // 2. Successful bounded sync + buyer observation + missing order skip + replay
        const mockFetcher: typeof fetch = async (url) => {
          const urlStr = url.toString();
          if (urlStr.includes('/api/v2/payment/get_escrow_detail')) {
            return new Response(JSON.stringify({
              error: '',
              message: '',
              response: {
                order_income: {
                  escrow_amount: 230000,
                  buyer_total_amount: 250000,
                  escrow_release_time: 1732600000,
                  commission_fee: 10000,
                  service_fee: 5000,
                  seller_transaction_fee: 5000,
                  withholding_vat_tax: 0,
                  withholding_pit_tax: 0,
                },
              },
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          return new Response(JSON.stringify({
            error: '',
            message: '',
            response: { escrow_list: [{ order_sn: 'SP_ORD_001' }, { order_sn: 'SP_ORD_MISSING_IN_D1' }] },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        };

        const financeSyncService = new FinanceSyncService({
          analyticsService,
          shopeeConnector: new ShopeeConnector(mockFetcher),
          tiktokBridgeService,
          credentialsService: credService,
        });

        const syncResult = await financeSyncService.syncShopFinance(d1, {
          shopId: 'shop_sp_sync',
          sampleOrderSns: ['SP_ORD_001', 'SP_ORD_MISSING_IN_D1'],
          scopeShopIds: ['shop_sp_sync'],
          credentialsService: credService,
        });

        assert.equal(syncResult.syncStatus, 'OK');
        assert.equal(syncResult.syncedCount, 1);
        assert.equal(syncResult.replayedCount, 0);
        assert.equal(syncResult.observationCount, 1);
        assert.equal(syncResult.skippedMissingOrderCount, 1);
        assert.ok(syncResult.blockers.some((b) => b.code === 'ORDER_NOT_FOUND' && b.orderSn === 'SP_ORD_MISSING_IN_D1'));

        // Verify D1 order_financials 0017 projection
        const finRow = rawDb.prepare(
          'SELECT actual_income_vnd, finance_revision, source_fixed_fee_vnd, source_total_fees_vnd, source_affiliate_fee_vnd FROM order_financials WHERE shop_id = ? AND order_sn = ?'
        ).get('shop_sp_sync', 'SP_ORD_001') as any;
        assert.ok(finRow);
        assert.equal(finRow.actual_income_vnd, 230000);
        assert.equal(finRow.finance_revision, 1);
        assert.equal(finRow.source_fixed_fee_vnd, -10000, 'Shopee deductions must be signed negative from seller perspective');
        assert.equal(finRow.source_total_fees_vnd, -20000);
        assert.equal(finRow.source_affiliate_fee_vnd, null, 'Unreported fields must remain null, not 0');

        // Verify buyer observation was recorded
        const obsRow = rawDb.prepare(
          "SELECT amount_vnd, source_ref FROM finance_order_observations WHERE channel = 'shopee' AND shop_id = ? AND order_sn = ? AND observation_kind = 'BUYER_PAYMENT'"
        ).get('shop_sp_sync', 'SP_ORD_001') as any;
        assert.equal(obsRow.amount_vnd, 250000);
        assert.equal(obsRow.source_ref, 'shopee_order:SP_ORD_001');

        // REPLAY IDEMPOTENCY TEST: Re-run sync on the same order
        const replayResult = await financeSyncService.syncShopFinance(d1, {
          shopId: 'shop_sp_sync',
          sampleOrderSns: ['SP_ORD_001'],
          scopeShopIds: ['shop_sp_sync'],
          credentialsService: credService,
        });

        assert.equal(replayResult.syncedCount, 0);
        assert.equal(replayResult.replayedCount, 1);
        assert.equal(replayResult.syncStatus, 'OK');

        // Revision must stay 1 on exact replay
        const finRowReplay = rawDb.prepare(
          'SELECT finance_revision FROM order_financials WHERE shop_id = ? AND order_sn = ?'
        ).get('shop_sp_sync', 'SP_ORD_001') as any;
        assert.equal(finRowReplay.finance_revision, 1);
      } finally {
        rawDb.close();
      }
    });

    it('performs bounded Lazada sync: initial settlement + negative adjustment + replay idempotency', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        const encryptedKey = await encryptSecret('lzd_secret_key_123456', MASTER_KEY);
        const encryptedToken = await encryptSecret('lzd_access_token_456', MASTER_KEY);
        const encryptedRefresh = await encryptSecret('lzd_refresh_token_789', MASTER_KEY);

        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, environment, partner_id, partner_key, access_token, refresh_token, token_expire_at, created_at, updated_at) VALUES
            ('shop_lzd_live', 'shop_lzd_live', 'lazada', 'Lazada Live', 'ACTIVE', 'live', '135731', '${encryptedKey}', '${encryptedToken}', '${encryptedRefresh}', ${now + 86400000}, ${now}, ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_lzd_1', 'shop_lzd_live', 'LZD_ORD_100', 'lazada', 'COMPLETED', 'DA_GIAO_HANG', 200000, 'VND', ${now}, ${now});
        `);

        const d1 = createD1(rawDb);
        const credService = new ShopCredentialsService(MASTER_KEY);
        const mockFetcher: typeof fetch = async (url) => {
          const u = url.toString();
          if (u.includes('/finance/payout/status/get')) {
            return new Response(JSON.stringify({ code: '0', data: [{ statement_number: 'STMT_1' }] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({
            code: '0',
            data: [
              {
                trade_order_id: 'LZD_ORD_100',
                transaction_number: 'TX_LZD_001',
                amount: '185000',
                fees_total: '-15000',
                VAT_in_amount: '-1500',
                WHT_amount: '-500',
                transaction_date: '2026-11-20T10:00:00Z',
              },
              {
                trade_order_id: 'LZD_ORD_100',
                transaction_number: 'TX_LZD_002_ADJ',
                amount: '-25000',
                fees_total: '0',
                VAT_in_amount: '0',
                WHT_amount: '0',
                transaction_date: '2026-11-21T10:00:00Z',
              },
            ],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        };

        const svc = new FinanceSyncService({
          analyticsService: new AnalyticsService(),
          lazadaConnector: new LazadaOmsConnector(mockFetcher),
          credentialsService: credService,
        });

        const firstRun = await svc.syncShopFinance(d1, {
          shopId: 'shop_lzd_live',
          scopeShopIds: ['shop_lzd_live'],
          credentialsService: credService,
        });
        assert.equal(firstRun.syncStatus, 'OK');
        assert.equal(firstRun.syncedCount, 2);
        assert.equal(firstRun.replayedCount, 0);

        const finRow = rawDb.prepare(
          'SELECT actual_income_vnd, finance_revision, source_total_fees_vnd, source_tax_withheld_vnd FROM order_financials WHERE shop_id = ? AND order_sn = ?'
        ).get('shop_lzd_live', 'LZD_ORD_100') as any;
        assert.equal(finRow.actual_income_vnd, 160000);
        assert.equal(finRow.finance_revision, 2);
        assert.equal(finRow.source_total_fees_vnd, -15000);
        assert.equal(finRow.source_tax_withheld_vnd, -2000);

        // Replay must be idempotent (0 applied, 2 replayed, revision stays 2)
        const replayRun = await svc.syncShopFinance(d1, {
          shopId: 'shop_lzd_live',
          scopeShopIds: ['shop_lzd_live'],
          credentialsService: credService,
        });
        assert.equal(replayRun.syncedCount, 0);
        assert.equal(replayRun.replayedCount, 2);
        const finRowAfter = rawDb.prepare(
          'SELECT actual_income_vnd, finance_revision FROM order_financials WHERE shop_id = ? AND order_sn = ?'
        ).get('shop_lzd_live', 'LZD_ORD_100') as any;
        assert.equal(finRowAfter.actual_income_vnd, 160000);
        assert.equal(finRowAfter.finance_revision, 2);
      } finally {
        rawDb.close();
      }
    });
  });

  // -------------------------------------------------------------------------
  // 3. POST /api/v1/channels/tiktok/bridge/ingest-finance
  // -------------------------------------------------------------------------
  describe('3. POST /api/v1/channels/tiktok/bridge/ingest-finance', () => {
    it('rejects secret fields like cookies or msToken with 400 BRIDGE_FORBIDDEN_SECRET_FIELD', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const d1 = createD1(rawDb);
        const opToken = await issueToken('OPERATOR', ['*'], 'op_ingest_secrets');
        const res = await app.request('/api/v1/channels/tiktok/bridge/ingest-finance', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${opToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            shopId: 'shop_tt_1',
            cookies: 'session_cookie=abc',
          }),
        }, {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        });

        assert.equal(res.status, 400);
        const json = await res.json() as any;
        assert.equal(json.error.code, 'BRIDGE_FORBIDDEN_SECRET_FIELD');
      } finally {
        rawDb.close();
      }
    });

    it('enforces cross-shop RBAC rejection (403) when OPERATOR posts for an unauthorized shop', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES
            ('shop_tt_a', 'shop_tt_a', 'tiktok', 'TikTok A', 'ACTIVE', ${now}, ${now}),
            ('shop_tt_b', 'shop_tt_b', 'tiktok', 'TikTok B', 'ACTIVE', ${now}, ${now});
        `);
        const d1 = createD1(rawDb);
        const opToken = await issueToken('OPERATOR', ['shop_tt_a'], 'op_scoped_tt');
        const res = await app.request('/api/v1/channels/tiktok/bridge/ingest-finance', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${opToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ shopId: 'shop_tt_b', parsedTransactions: [] }),
        }, {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        });
        assert.equal(res.status, 403);
      } finally {
        rawDb.close();
      }
    });

    it('ingests verified TikTok settlement + adjustment, suppresses unsettled status=1 zero, and records buyer observation', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES
            ('shop_tt_ingest', 'shop_tt_ingest', 'tiktok', 'TikTok Test', 'ACTIVE', ${now}, ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_tt_1', 'shop_tt_ingest', 'TT_ORD_101', 'tiktok', 'COMPLETED', 'DA_GIAO_HANG', 300000, 'VND', ${now}, ${now}),
            ('ord_tt_unsettled', 'shop_tt_ingest', 'TT_ORD_PENDING', 'tiktok', 'SHIPPED', 'DANG_GIAO', 180000, 'VND', ${now}, ${now});
        `);

        const d1 = createD1(rawDb);
        const opToken = await issueToken('OPERATOR', ['shop_tt_ingest'], 'op_ingest_valid');
        const res = await app.request('/api/v1/channels/tiktok/bridge/ingest-finance', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${opToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            shopId: 'shop_tt_ingest',
            parsedTransactions: [
              {
                orderSn: 'TT_ORD_101',
                statementDetailId: 'stmt_det_101',
                settlementStatus: 2,
                settlementAmountVnd: 275000,
                occurredAt: 1732600000000,
                details: {
                  fixedFee: -15000,
                  serviceFee: -5000,
                  paymentFee: -5000,
                  totalFees: -25000,
                },
                feeTree: [
                  { id: 'root_fixed', parentId: null, sourceCode: 'platform_commission', amountVnd: -15000 },
                ],
              },
              {
                orderSn: 'TT_ORD_101',
                statementDetailId: 'stmt_det_101_adj',
                settlementStatus: 2,
                settlementAmountVnd: -10000,
                occurredAt: 1732600005000,
                details: { fixedFee: 0, serviceFee: 0, paymentFee: 0, totalFees: 0, refund: -10000 },
                feeTree: [],
              },
              {
                orderSn: 'TT_ORD_PENDING',
                statementDetailId: 'stmt_det_pending_zero',
                settlementStatus: 1,
                settlementAmountVnd: 0,
                occurredAt: 1732600001000,
              },
            ],
            buyerObservations: [
              {
                orderSn: 'TT_ORD_101',
                grandTotalVnd: 300000,
                observedAt: 1732600000000,
              },
            ],
          }),
        }, {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        });

        assert.equal(res.status, 200);
        const data = (await res.json() as any).data;
        assert.equal(data.syncedCount, 2);
        assert.equal(data.skippedUnsettledCount, 1);
        assert.equal(data.observationCount, 1);

        // Verify order_financials 0017 projection (275000 - 10000 = 265000, revision 2)
        const finRow = rawDb.prepare(
          'SELECT actual_income_vnd, finance_revision, source_fixed_fee_vnd, source_refund_vnd FROM order_financials WHERE shop_id = ? AND order_sn = ?'
        ).get('shop_tt_ingest', 'TT_ORD_101') as any;
        assert.equal(finRow.actual_income_vnd, 265000);
        assert.equal(finRow.finance_revision, 2);
        assert.equal(finRow.source_fixed_fee_vnd, -15000);

        // Verify unsettled order has ZERO finance_source_events (never emitted bogus 0)
        const pendingEvCount = rawDb.prepare(
          "SELECT COUNT(*) AS n FROM finance_source_events WHERE shop_id = 'shop_tt_ingest' AND order_sn = 'TT_ORD_PENDING'"
        ).get() as any;
        assert.equal(pendingEvCount.n, 0);

        // Verify finance_order_observations table
        const obsRow = rawDb.prepare(
          'SELECT amount_vnd, observation_kind, source_ref FROM finance_order_observations WHERE shop_id = ? AND order_sn = ?'
        ).get('shop_tt_ingest', 'TT_ORD_101') as any;
        assert.equal(obsRow.amount_vnd, 300000);
        assert.equal(obsRow.observation_kind, 'BUYER_PAYMENT');
        assert.equal(obsRow.source_ref, 'tiktok_order:TT_ORD_101');
      } finally {
        rawDb.close();
      }
    });
  });

  // -------------------------------------------------------------------------
  // 4. POST /api/internal/tiktok-bridge/finance
  // -------------------------------------------------------------------------
  describe('4. POST /api/internal/tiktok-bridge/finance', () => {
    it('rejects requests missing HMAC signature headers with 401 UNAUTHORIZED', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const d1 = createD1(rawDb);
        const res = await app.request('/api/internal/tiktok-bridge/finance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: 'shop_tt_internal' }),
        }, {
          DB: d1,
          TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
        });
        assert.equal(res.status, 401);
      } finally {
        rawDb.close();
      }
    });

    it('rejects invalid or tampered HMAC signature with 401 UNAUTHORIZED', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const d1 = createD1(rawDb);
        const rawBody = JSON.stringify({ shopId: 'shop_tt_internal' });
        const timestamp = String(Math.floor(Date.now() / 1000));
        const nonce = 'nonce_tamper_001';
        const signature = signBridgeRequest({
          secret: 'wrong_secret_key_32_chars_long!!',
          timestamp,
          nonce,
          rawBody,
        });

        const res = await app.request('/api/internal/tiktok-bridge/finance', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-OmiHub-Bridge-Timestamp': timestamp,
            'X-OmiHub-Bridge-Nonce': nonce,
            'X-OmiHub-Bridge-Signature': signature,
          },
          body: rawBody,
        }, {
          DB: d1,
          TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
        });

        assert.equal(res.status, 401);
      } finally {
        rawDb.close();
      }
    });

    it('accepts valid HMAC signature, projects into D1, and rejects nonce replay with 409 / 401', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES
            ('shop_tt_int', 'shop_tt_int', 'tiktok', 'TikTok Internal', 'ACTIVE', ${now}, ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_tt_int', 'shop_tt_int', 'TT_INT_001', 'tiktok', 'COMPLETED', 'DA_GIAO_HANG', 150000, 'VND', ${now}, ${now});
        `);

        const d1 = createD1(rawDb);
        const payload = {
          shopId: 'shop_tt_int',
          parsedTransactions: [
            {
              orderSn: 'TT_INT_001',
              statementDetailId: 'stmt_int_001',
              settlementStatus: 2,
              settlementAmountVnd: 140000,
              occurredAt: 1732600000000,
              details: { fixedFee: -10000 },
              feeTree: [],
            },
          ],
        };

        const rawBody = JSON.stringify(payload);
        const timestamp = String(Math.floor(Date.now() / 1000));
        const nonce = 'nonce_single_use_finance_999';
        const signature = signBridgeRequest({
          secret: BRIDGE_SECRET,
          timestamp,
          nonce,
          rawBody,
        });

        // First attempt: succeeds
        const resFirst = await app.request('/api/internal/tiktok-bridge/finance', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-OmiHub-Bridge-Timestamp': timestamp,
            'X-OmiHub-Bridge-Nonce': nonce,
            'X-OmiHub-Bridge-Signature': signature,
          },
          body: rawBody,
        }, {
          DB: d1,
          TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
        });

        assert.equal(resFirst.status, 200);
        const dataFirst = (await resFirst.json() as any).data;
        assert.equal(dataFirst.syncedCount, 1);

        const finRow = rawDb.prepare(
          'SELECT actual_income_vnd, finance_revision FROM order_financials WHERE shop_id = ? AND order_sn = ?'
        ).get('shop_tt_int', 'TT_INT_001') as any;
        assert.equal(finRow.actual_income_vnd, 140000);
        assert.equal(finRow.finance_revision, 1);

        // Second attempt with SAME nonce: must be rejected (replay attack prevention)
        const resReplay = await app.request('/api/internal/tiktok-bridge/finance', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-OmiHub-Bridge-Timestamp': timestamp,
            'X-OmiHub-Bridge-Nonce': nonce,
            'X-OmiHub-Bridge-Signature': signature,
          },
          body: rawBody,
        }, {
          DB: d1,
          TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
        });

        assert.ok([401, 409].includes(resReplay.status), `Replay must return 401 or 409, got ${resReplay.status}`);
      } finally {
        rawDb.close();
      }
    });
  });

  // -------------------------------------------------------------------------
  // 5. Local Launcher (:19510) POST /api/local/tiktok/finance/sync
  // -------------------------------------------------------------------------
  describe('5. Local Launcher POST /api/local/tiktok/finance/sync', () => {
    it('supports dryRun preview without Core post, and live HMAC-signed post into Core', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      const tmpProfilesRoot = mkdtempSync(path.join(os.tmpdir(), 'omihub-tt-fin-launcher-'));
      let launcher: any = null;
      try {
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES
            ('74990123456', '74990123456', 'tiktok', 'TikTok Local', 'ACTIVE', ${now}, ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_loc_1', '74990123456', 'TT_LOCAL_001', 'tiktok', 'COMPLETED', 'DA_GIAO_HANG', 120000, 'VND', ${now}, ${now});
        `);
        const d1 = createD1(rawDb);
        let corePostCalls = 0;

        const mockReadFinance = async ({ shopId }: any) => ({
          identity: { sellerId: shopId, region: 'VN' },
          statementVersion: 0,
          scannedRecords: 2,
          settledCount: 1,
          unsettledSkippedCount: 1,
          buyerObservationsCount: 1,
          feeTreesCount: 1,
          parsedTransactions: [
            {
              orderSn: 'TT_LOCAL_001',
              statementDetailId: 'stmt_local_001',
              settlementStatus: 2,
              settlementAmountVnd: 105000,
              occurredAt: 1732600000000,
              details: { fixedFee: -10000, paymentFee: -5000, totalFees: -15000 },
              feeTree: [{ id: 'n1', parentId: null, sourceCode: 'platform_commission', amountVnd: -10000 }],
            },
          ],
          buyerObservations: [
            { orderSn: 'TT_LOCAL_001', grandTotalVnd: 120000, observedAt: 1732600000000 },
          ],
        });

        const coreBridgeFetcher: typeof fetch = async (url, init) => {
          corePostCalls++;
          const u = new URL(url.toString());
          return app.request(u.pathname, init as any, {
            DB: d1,
            TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
          });
        };

        launcher = createTikTokLocalLauncher({
          host: '127.0.0.1',
          port: 0,
          profilesRoot: tmpProfilesRoot,
          allowedOrigins: ['http://127.0.0.1:5173'],
          apiBaseUrl: 'https://omihub.local.test',
          financeBridgeSecret: BRIDGE_SECRET,
          readFinanceViaCdp: mockReadFinance,
          financeFetcher: coreBridgeFetcher,
        });
        const addr = await launcher.listen();
        const baseUrl = `http://127.0.0.1:${addr.port}`;

        // 1. dryRun mode: zero Core post
        const dryRes = await fetch(`${baseUrl}/api/local/tiktok/finance/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' },
          body: JSON.stringify({ shopId: '74990123456', limit: 20, dryRun: true }),
        });
        assert.equal(dryRes.status, 200);
        const dryJson = await dryRes.json() as any;
        assert.equal(dryJson.ok, true);
        assert.equal(dryJson.data.dryRun, true);
        assert.equal(dryJson.data.settledCount, 1);
        assert.equal(dryJson.data.unsettledSkippedCount, 1);
        assert.equal(dryJson.data.syncedCount, 0);
        assert.equal(corePostCalls, 0);

        // 2. live mode: posts HMAC-signed payload to Core /api/internal/tiktok-bridge/finance
        const liveRes = await fetch(`${baseUrl}/api/local/tiktok/finance/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' },
          body: JSON.stringify({ shopId: '74990123456', limit: 20, dryRun: false }),
        });
        assert.equal(liveRes.status, 200);
        const liveJson = await liveRes.json() as any;
        assert.equal(liveJson.ok, true);
        assert.equal(liveJson.data.dryRun, false);
        assert.equal(liveJson.data.syncedCount, 1);
        assert.equal(liveJson.data.replayedCount, 0);
        assert.equal(corePostCalls, 1);

        const finRow = rawDb.prepare(
          "SELECT actual_income_vnd, finance_revision FROM order_financials WHERE shop_id = '74990123456' AND order_sn = 'TT_LOCAL_001'"
        ).get() as any;
        assert.equal(finRow.actual_income_vnd, 105000);
        assert.equal(finRow.finance_revision, 1);
      } finally {
        if (launcher) await launcher.close().catch(() => {});
        rmSync(tmpProfilesRoot, { recursive: true, force: true });
        rawDb.close();
      }
    });
  });

  // -------------------------------------------------------------------------
  // 6. P0/P1 Remediation Regressions (0017 NULL Preservation, Status=2, Secret Split, Shopee Adj)
  // -------------------------------------------------------------------------
  describe('6. P0/P1 Finance Core Integrity & Adapter Regressions', () => {
    it('P0-1 (Option A): 0017 ADJUSTMENT preserves columns with explicit 0 delta and marks omitted detail columns unknown (null)', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES
            ('shop_0017_adj', 'shop_0017_adj', 'shopee', 'Shop 0017 Adj', 'ACTIVE', ${now}, ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_0017_1', 'shop_0017_adj', 'SP_ADJ_PARTIAL', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 250000, 'VND', ${now}, ${now});
        `);
        const d1 = createD1(rawDb);
        const svc = new AnalyticsService();

        await svc.recordSourceSettlementEvent(d1, {
          channel: 'shopee',
          shopId: 'shop_0017_adj',
          orderSn: 'SP_ADJ_PARTIAL',
          sourceEventId: 'ev_init_partial',
          sourceDigest: 'a'.repeat(64),
          sourceRef: 'shopee_payout:SP_ADJ_PARTIAL',
          eventKind: 'INITIAL_SETTLEMENT',
          amountVnd: 220000,
          occurredAt: 1732600000000,
          expectedRevision: 0,
          scopeShopIds: ['shop_0017_adj'],
          details: { fixedFee: -12000, serviceFee: -8000, totalFees: -20000, vat: 0 },
        });

        // Explicit 0 deltas preserve fixedFee and serviceFee while accumulating totalFees and vat
        await svc.recordSourceSettlementEvent(d1, {
          channel: 'shopee',
          shopId: 'shop_0017_adj',
          orderSn: 'SP_ADJ_PARTIAL',
          sourceEventId: 'ev_adj_explicit',
          sourceDigest: 'b'.repeat(64),
          sourceRef: 'shopee_payout:SP_ADJ_PARTIAL',
          eventKind: 'ADJUSTMENT',
          amountVnd: -2000,
          occurredAt: 1732600100000,
          expectedRevision: 1,
          scopeShopIds: ['shop_0017_adj'],
          details: { fixedFee: 0, serviceFee: 0, totalFees: -2000, vat: -500 },
        });

        const rowRev2 = rawDb.prepare(
          `SELECT actual_income_vnd, finance_revision, source_fixed_fee_vnd, source_service_fee_vnd, source_total_fees_vnd, source_vat_vnd, source_affiliate_fee_vnd
             FROM order_financials WHERE shop_id = 'shop_0017_adj' AND order_sn = 'SP_ADJ_PARTIAL'`
        ).get() as any;

        assert.equal(rowRev2.actual_income_vnd, 218000);
        assert.equal(rowRev2.finance_revision, 2);
        assert.equal(rowRev2.source_fixed_fee_vnd, -12000, 'Explicit 0 delta preserves populated fixedFee');
        assert.equal(rowRev2.source_service_fee_vnd, -8000, 'Explicit 0 delta preserves populated serviceFee');
        assert.equal(rowRev2.source_total_fees_vnd, -22000, 'Supplied non-NULL delta accumulates');
        assert.equal(rowRev2.source_vat_vnd, -500, 'Previously explicit 0 accumulates delta cleanly');
        assert.equal(rowRev2.source_affiliate_fee_vnd, null, 'Unsupplied previously NULL column remains NULL');

        // Omitted detail bucket on ADJUSTMENT must transition to NULL ("missing adjustment is not known zero")
        await svc.recordSourceSettlementEvent(d1, {
          channel: 'shopee',
          shopId: 'shop_0017_adj',
          orderSn: 'SP_ADJ_PARTIAL',
          sourceEventId: 'ev_adj_omitted_bucket',
          sourceDigest: 'c'.repeat(64),
          sourceRef: 'shopee_payout:SP_ADJ_PARTIAL',
          eventKind: 'ADJUSTMENT',
          amountVnd: -1000,
          occurredAt: 1732600200000,
          expectedRevision: 2,
          scopeShopIds: ['shop_0017_adj'],
          details: { totalFees: -1000 },
        });
        const rowRev3 = rawDb.prepare(
          `SELECT actual_income_vnd, finance_revision, source_fixed_fee_vnd, source_total_fees_vnd
             FROM order_financials WHERE shop_id = 'shop_0017_adj' AND order_sn = 'SP_ADJ_PARTIAL'`
        ).get() as any;
        assert.equal(rowRev3.actual_income_vnd, 217000);
        assert.equal(rowRev3.finance_revision, 3);
        assert.equal(rowRev3.source_total_fees_vnd, -23000);
        assert.equal(rowRev3.source_fixed_fee_vnd, null, 'Omitted adjustment column must be NULL rather than fabricated 0');
      } finally {
        rawDb.close();
      }
    });

    it('P0-2 & P1-2: TikTok finance routes enforce settlementStatus === 2, real occurredAt, reject catalog secret fallback, and return 400 on invalid shopId', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES
            ('74990123999', '74990123999', 'tiktok', 'TikTok Strict', 'ACTIVE', ${now}, ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_tt_s1', '74990123999', 'TT_STRICT_UNSETTLED', 'tiktok', 'COMPLETED', 'DA_GIAO_HANG', 100000, 'VND', ${now}, ${now}),
            ('ord_tt_s2', '74990123999', 'TT_STRICT_NOTS', 'tiktok', 'COMPLETED', 'DA_GIAO_HANG', 100000, 'VND', ${now}, ${now});
        `);
        const d1 = createD1(rawDb);

        // Catalog secret MUST NOT authorize /api/internal/tiktok-bridge/finance when TIKTOK_BRIDGE_SECRET is unset
        const catBody = JSON.stringify({ shopId: '74990123999', parsedTransactions: [] });
        const ts1 = String(Math.floor(Date.now() / 1000));
        const catSig = signBridgeRequest({ secret: 'catalog_secret_32_chars_minimum!!', timestamp: ts1, nonce: 'n_cat_reject_01', rawBody: catBody });
        const catRes = await app.request('/api/internal/tiktok-bridge/finance', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-OmiHub-Bridge-Timestamp': ts1,
            'X-OmiHub-Bridge-Nonce': 'n_cat_reject_01',
            'X-OmiHub-Bridge-Signature': catSig,
          },
          body: catBody,
        }, { DB: d1, TIKTOK_CATALOG_BRIDGE_SECRET: 'catalog_secret_32_chars_minimum!!' });
        assert.equal(catRes.status, 503);

        // Invalid path-traversal shopId returns HTTP 400 INVALID_SHOP_ID instead of 500
        const badShopBody = JSON.stringify({ shopId: '../bad', parsedTransactions: [] });
        const ts2 = String(Math.floor(Date.now() / 1000));
        const badShopSig = signBridgeRequest({ secret: BRIDGE_SECRET, timestamp: ts2, nonce: 'n_bad_shop_001', rawBody: badShopBody });
        const badShopRes = await app.request('/api/internal/tiktok-bridge/finance', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-OmiHub-Bridge-Timestamp': ts2,
            'X-OmiHub-Bridge-Nonce': 'n_bad_shop_001',
            'X-OmiHub-Bridge-Signature': badShopSig,
          },
          body: badShopBody,
        }, { DB: d1, TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET });
        assert.equal(badShopRes.status, 400);
        assert.equal((await badShopRes.json() as any).error.code, 'INVALID_SHOP_ID');

        // Unknown valid shopId returns HTTP 404 SHOP_NOT_FOUND cleanly
        const unknownShopBody = JSON.stringify({ shopId: 'shop_unknown_999', parsedTransactions: [] });
        const ts2b = String(Math.floor(Date.now() / 1000));
        const unknownShopSig = signBridgeRequest({ secret: BRIDGE_SECRET, timestamp: ts2b, nonce: 'n_unknown_shop_01', rawBody: unknownShopBody });
        const unknownShopRes = await app.request('/api/internal/tiktok-bridge/finance', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-OmiHub-Bridge-Timestamp': ts2b,
            'X-OmiHub-Bridge-Nonce': 'n_unknown_shop_01',
            'X-OmiHub-Bridge-Signature': unknownShopSig,
          },
          body: unknownShopBody,
        }, { DB: d1, TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET });
        assert.equal(unknownShopRes.status, 404);
        assert.equal((await unknownShopRes.json() as any).error.code, 'SHOP_NOT_FOUND');

        // Unsettled status=0 / missing status / status=2 without occurredAt are rejected fail-closed
        const strictBody = JSON.stringify({
          shopId: '74990123999',
          parsedTransactions: [
            { orderSn: 'TT_STRICT_UNSETTLED', statementDetailId: 'st0', settlementStatus: 0, settlementAmountVnd: 50000, occurredAt: 1732600000000 },
            { orderSn: 'TT_STRICT_UNSETTLED', statementDetailId: 'st_null', settlementAmountVnd: 50000, occurredAt: 1732600000000 },
            { orderSn: 'TT_STRICT_NOTS', statementDetailId: 'st_nots', settlementStatus: 2, settlementAmountVnd: 90000 },
          ],
        });
        const ts3 = String(Math.floor(Date.now() / 1000));
        const strictSig = signBridgeRequest({ secret: BRIDGE_SECRET, timestamp: ts3, nonce: 'n_strict_001', rawBody: strictBody });
        const strictRes = await app.request('/api/internal/tiktok-bridge/finance', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-OmiHub-Bridge-Timestamp': ts3,
            'X-OmiHub-Bridge-Nonce': 'n_strict_001',
            'X-OmiHub-Bridge-Signature': strictSig,
          },
          body: strictBody,
        }, { DB: d1, TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET });
        assert.equal(strictRes.status, 200);
        const strictData = (await strictRes.json() as any).data;
        assert.equal(strictData.syncedCount, 0);
        assert.equal(strictData.skippedUnsettledCount, 3);
        assert.ok(strictData.blockers.some((b: any) => b.code === 'MISSING_SOURCE_TIMESTAMP'));
      } finally {
        rawDb.close();
      }
    });

    it('P1-3: Shopee revised escrow emits ADJUSTMENT delta cleanly without 409 conflict and skips missing timestamps fail-closed', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        const encryptedKey = await encryptSecret('sp_secret_adj_123456', MASTER_KEY);
        const encryptedToken = await encryptSecret('sp_token_adj_456', MASTER_KEY);
        const encryptedRefresh = await encryptSecret('sp_ref_adj_789', MASTER_KEY);
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, partner_id, partner_key, access_token, refresh_token, token_expire_at, created_at, updated_at) VALUES
            ('shop_sp_adj', 'shop_sp_adj', 'shopee', 'Shopee Adj', 'ACTIVE', '123456', '${encryptedKey}', '${encryptedToken}', '${encryptedRefresh}', ${now + 86400000}, ${now}, ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_sp_a1', 'shop_sp_adj', 'SP_ADJ_ORD', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 250000, 'VND', ${now}, ${now}),
            ('ord_sp_a2', 'shop_sp_adj', 'SP_NOTS_ORD', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 150000, 'VND', ${now}, ${now});
        `);
        const d1 = createD1(rawDb);
        const credService = new ShopCredentialsService(MASTER_KEY);
        let phase: 'initial' | 'adjusted' | 'missing_ts' = 'initial';

        const mockFetcher: typeof fetch = async (url) => {
          const urlStr = url.toString();
          if (urlStr.includes('/api/v2/payment/get_escrow_detail')) {
            if (phase === 'missing_ts') {
              return new Response(JSON.stringify({
                error: '',
                response: { order_income: { escrow_amount: 140000 } },
              }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            const amount = phase === 'initial' ? 230000 : 215000;
            const comm = phase === 'initial' ? 10000 : 25000;
            return new Response(JSON.stringify({
              error: '',
              response: {
                order_income: {
                  escrow_amount: amount,
                  escrow_release_time: phase === 'initial' ? 1732600000 : 1732650000,
                  commission_fee: comm,
                  service_fee: 10000,
                },
              },
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          return new Response(JSON.stringify({
            error: '',
            response: { escrow_list: [] },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        };

        const svc = new FinanceSyncService({
          analyticsService: new AnalyticsService(),
          shopeeConnector: new ShopeeConnector(mockFetcher),
          credentialsService: credService,
        });

        const initRes = await svc.syncShopFinance(d1, {
          shopId: 'shop_sp_adj',
          sampleOrderSns: ['SP_ADJ_ORD'],
          scopeShopIds: ['shop_sp_adj'],
          credentialsService: credService,
        });
        assert.equal(initRes.syncedCount, 1);

        phase = 'adjusted';
        const adjRes = await svc.syncShopFinance(d1, {
          shopId: 'shop_sp_adj',
          sampleOrderSns: ['SP_ADJ_ORD'],
          scopeShopIds: ['shop_sp_adj'],
          credentialsService: credService,
        });
        assert.equal(adjRes.syncedCount, 1);
        assert.equal(adjRes.blockers.length, 0);

        const row = rawDb.prepare(
          'SELECT actual_income_vnd, finance_revision, source_fixed_fee_vnd, source_service_fee_vnd, source_total_fees_vnd FROM order_financials WHERE shop_id = ? AND order_sn = ?'
        ).get('shop_sp_adj', 'SP_ADJ_ORD') as any;
        assert.equal(row.actual_income_vnd, 215000);
        assert.equal(row.finance_revision, 2);
        assert.equal(row.source_fixed_fee_vnd, -25000);
        assert.equal(row.source_service_fee_vnd, -10000);
        assert.equal(row.source_total_fees_vnd, -35000);

        // Exact repeat after adjustment is idempotently replayed
        const repeatRes = await svc.syncShopFinance(d1, {
          shopId: 'shop_sp_adj',
          sampleOrderSns: ['SP_ADJ_ORD'],
          scopeShopIds: ['shop_sp_adj'],
          credentialsService: credService,
        });
        assert.equal(repeatRes.syncedCount, 0);
        assert.equal(repeatRes.replayedCount, 1);

        // Missing timestamp fails closed with MISSING_SOURCE_TIMESTAMP
        phase = 'missing_ts';
        const noTsRes = await svc.syncShopFinance(d1, {
          shopId: 'shop_sp_adj',
          sampleOrderSns: ['SP_NOTS_ORD'],
          scopeShopIds: ['shop_sp_adj'],
          credentialsService: credService,
        });
        assert.equal(noTsRes.syncedCount, 0);
        assert.equal(noTsRes.skippedUnsettledCount, 1);
        assert.ok(noTsRes.blockers.some((b) => b.code === 'MISSING_SOURCE_TIMESTAMP'));
      } finally {
        rawDb.close();
      }
    });

    it('Finance Slice TC-1: chunks Shopee 30d window into <=14d windows, paginates via nextCursor, and skips already-settled orders without detail refetches', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        const encryptedKey = await encryptSecret('sp_secret_pag_123456', MASTER_KEY);
        const encryptedToken = await encryptSecret('sp_token_pag_456', MASTER_KEY);
        const encryptedRefresh = await encryptSecret('sp_ref_pag_789', MASTER_KEY);
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, environment, partner_id, partner_key, access_token, refresh_token, token_expire_at, created_at, updated_at) VALUES
            ('shop_sp_pag', 'shop_sp_pag', 'shopee', 'Shopee Paginated', 'ACTIVE', 'live', '123456', '${encryptedKey}', '${encryptedToken}', '${encryptedRefresh}', ${now + 86400000}, ${now}, ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_p1', 'shop_sp_pag', 'SP_PAG_1', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 150000, 'VND', ${now}, ${now}),
            ('ord_p2', 'shop_sp_pag', 'SP_PAG_2', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 180000, 'VND', ${now}, ${now}),
            ('ord_p3', 'shop_sp_pag', 'SP_PAG_3', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 210000, 'VND', ${now}, ${now});
        `);
        const d1 = createD1(rawDb);
        const credService = new ShopCredentialsService(MASTER_KEY);
        const observedWindows: Array<{ from: number; to: number; pageSize: string | null; pageNo: string | null }> = [];
        const detailCalls: string[] = [];

        const newestFromSec = Math.floor(now / 1000) - 14 * 86400;
        const mockFetcher: typeof fetch = async (url) => {
          const u = new URL(url.toString());
          if (u.pathname.includes('/api/v2/payment/get_escrow_list')) {
            const pSize = u.searchParams.get('page_size');
            if (pSize === '1') {
              return new Response(JSON.stringify({ error: '', response: { escrow_list: [] } }), { status: 200 });
            }
            const rFrom = Number(u.searchParams.get('release_time_from'));
            const rTo = Number(u.searchParams.get('release_time_to'));
            const pNo = Number(u.searchParams.get('page_no') || '1');
            observedWindows.push({ from: rFrom, to: rTo, pageSize: pSize, pageNo: String(pNo) });
            assert.ok(rTo - rFrom <= 14 * 86400, `Shopee escrow window ${rTo - rFrom}s must not exceed 14d (${14 * 86400}s)`);
            if (rFrom >= newestFromSec - 86400) {
              return new Response(JSON.stringify({
                error: '',
                response: {
                  more: false,
                  escrow_list: [
                    { order_sn: 'SP_PAG_1', escrow_release_time: 1795900000 },
                    { order_sn: 'SP_PAG_2', escrow_release_time: 1795900100 },
                    { order_sn: 'SP_PAG_3', escrow_release_time: 1795900200 },
                  ],
                },
              }), { status: 200 });
            }
            return new Response(JSON.stringify({ error: '', response: { more: false, escrow_list: [] } }), { status: 200 });
          }
          if (u.pathname.includes('/api/v2/payment/get_escrow_detail')) {
            const sn = u.searchParams.get('order_sn') || '';
            detailCalls.push(sn);
            return new Response(JSON.stringify({
              error: '',
              response: {
                order_income: {
                  escrow_amount: 140000,
                  buyer_total_amount: 150000,
                  escrow_release_time: 1795900000,
                  commission_fee: 5000,
                  service_fee: 5000,
                },
              },
            }), { status: 200 });
          }
          throw new Error(`Unexpected Shopee URL: ${u.toString()}`);
        };

        const svc = new FinanceSyncService({
          analyticsService: new AnalyticsService(),
          shopeeConnector: new ShopeeConnector(mockFetcher),
          credentialsService: credService,
        });

        // Batch 1 (limit=2): syncs SP_PAG_1 & SP_PAG_2, returns nextCursor at offsetInPage=2
        const batch1 = await svc.syncShopFinance(d1, {
          shopId: 'shop_sp_pag',
          preset: '30d',
          limit: 2,
          scopeShopIds: ['shop_sp_pag'],
          credentialsService: credService,
        });
        assert.equal(batch1.syncedCount, 2);
        assert.equal(batch1.windowsTotal, 3, '30d range should split into three <=14d windows');
        assert.equal(batch1.hasMore, true);
        assert.deepEqual(batch1.nextCursor, { windowIndex: 0, pageNo: 1, offsetInPage: 2 });

        // Batch 2 (continuation with cursor): resumes at offsetInPage=2 -> finishes SP_PAG_3 across remaining windows
        const batch2 = await svc.syncShopFinance(d1, {
          shopId: 'shop_sp_pag',
          preset: '30d',
          limit: 2,
          cursor: batch1.nextCursor,
          scopeShopIds: ['shop_sp_pag'],
          credentialsService: credService,
        });
        assert.equal(batch2.syncedCount, 1);
        assert.equal(batch2.hasMore, false);
        assert.equal(batch2.nextCursor, null);
        assert.deepEqual(detailCalls, ['SP_PAG_1', 'SP_PAG_2', 'SP_PAG_3']);

        // Batch 3 (re-run 30d with skipExistingSettled=true): fetches escrow list only, skips all 3, 0 detail HTTP calls!
        detailCalls.length = 0;
        const batch3 = await svc.syncShopFinance(d1, {
          shopId: 'shop_sp_pag',
          preset: '30d',
          limit: 20,
          skipExistingSettled: true,
          scopeShopIds: ['shop_sp_pag'],
          credentialsService: credService,
        });
        assert.equal(batch3.syncedCount, 0);
        assert.equal(batch3.skippedAlreadySettledCount, 3);
        assert.equal(batch3.detailFetchedCount, 0);
        assert.equal(detailCalls.length, 0, 'Already-settled orders must not trigger extra get_escrow_detail calls');
      } finally {
        rawDb.close();
      }
    });

    it('Finance Slice TC-1: TikTok SYNC_FINANCE RBAC + /finance-batch requires active RUNNING SYNC_FINANCE command and CATALOG_BRIDGE_SECRET', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, environment, created_at, updated_at) VALUES
            ('74990123888', '74990123888', 'tiktok', 'TikTok Queue Finance', 'ACTIVE', 'live', ${now}, ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_tt_qf1', '74990123888', 'TT_QF_001', 'tiktok', 'COMPLETED', 'DA_GIAO_HANG', 120000, 'VND', ${now}, ${now});
        `);
        const d1 = createD1(rawDb);
        const opToken = await issueToken('OPERATOR', ['74990123888'], 'op_tt_fin');
        const adminToken = await issueToken('ADMIN', ['*'], 'admin_tt_fin');
        const CATALOG_SECRET = 'catalog_fin_secret_at_least_32_chars!!';
        const env = {
          DB: d1,
          OMIHUB_JWT_SECRET: JWT_SECRET,
          OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
          TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
          TIKTOK_CATALOG_BRIDGE_SECRET: CATALOG_SECRET,
        };

        // Non-ADMIN staff cannot enqueue SYNC_FINANCE
        const opCmdRes = await app.request('/api/v1/channels/tiktok/bridge/commands', {
          method: 'POST',
          headers: { Authorization: `Bearer ${opToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: '74990123888', type: 'SYNC_FINANCE', limit: 25 }),
        }, env);
        assert.equal(opCmdRes.status, 403);

        // ADMIN enqueues SYNC_FINANCE
        const admCmdRes = await app.request('/api/v1/channels/tiktok/bridge/commands', {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: '74990123888', type: 'SYNC_FINANCE', limit: 25 }),
        }, env);
        assert.equal(admCmdRes.status, 201);
        const queued = (await admCmdRes.json() as any).data.command;
        assert.equal(queued.type, 'SYNC_FINANCE');
        assert.equal(queued.status, 'QUEUED');
        assert.equal(queued.limit, 25);

        // Unauthenticated /finance-batch is rejected (401)
        const unauthBatch = await app.request('/api/internal/tiktok-bridge/finance-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: '74990123888', commandId: queued.id }),
        }, env);
        assert.equal(unauthBatch.status, 401);

        // Calling /finance-batch while command is still QUEUED (not RUNNING) fails 409 COMMAND_NOT_RUNNING
        const queuedBody = JSON.stringify({
          shopId: '74990123888',
          commandId: queued.id,
          parsedTransactions: [{ orderSn: 'TT_QF_001', statementDetailId: 'st_qf1', settlementStatus: 2, settlementAmountVnd: 108000, occurredAt: now }],
        });
        const tsQ = String(Math.floor(Date.now() / 1000));
        const sigQ = signBridgeRequest({ secret: CATALOG_SECRET, timestamp: tsQ, nonce: 'abcdef1234567890abcdef1234567890', rawBody: queuedBody });
        const notRunningRes = await app.request('/api/internal/tiktok-bridge/finance-batch', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-OmiHub-Bridge-Timestamp': tsQ,
            'X-OmiHub-Bridge-Nonce': 'abcdef1234567890abcdef1234567890',
            'X-OmiHub-Bridge-Signature': sigQ,
          },
          body: queuedBody,
        }, env);
        assert.equal(notRunningRes.status, 409);
        assert.equal((await notRunningRes.json() as any).error.code, 'COMMAND_NOT_RUNNING');

        // Bridge polls -> claims command -> RUNNING
        const pollBody = JSON.stringify({ shopId: '74990123888', hostLabel: 'TEST_PC' });
        const tsP = String(Math.floor(Date.now() / 1000));
        const nonceP = '1234567890abcdef1234567890abcdef';
        const sigP = signBridgeRequest({ secret: CATALOG_SECRET, timestamp: tsP, nonce: nonceP, rawBody: pollBody });
        const pollRes = await app.request('/api/internal/tiktok-bridge/commands/poll', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-OmiHub-Bridge-Timestamp': tsP,
            'X-OmiHub-Bridge-Nonce': nonceP,
            'X-OmiHub-Bridge-Signature': sigP,
          },
          body: pollBody,
        }, env);
        assert.equal(pollRes.status, 200);
        const claimed = (await pollRes.json() as any).data.command;
        assert.equal(claimed.id, queued.id);
        assert.equal(claimed.status, 'RUNNING');

        // Now /finance-batch with CATALOG_SECRET writes into D1 cleanly
        const okTs = String(Math.floor(Date.now() / 1000));
        const okNonce = 'fedcba9876543210fedcba9876543210';
        const okSig = signBridgeRequest({ secret: CATALOG_SECRET, timestamp: okTs, nonce: okNonce, rawBody: queuedBody });
        const batchOk = await app.request('/api/internal/tiktok-bridge/finance-batch', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-OmiHub-Bridge-Timestamp': okTs,
            'X-OmiHub-Bridge-Nonce': okNonce,
            'X-OmiHub-Bridge-Signature': okSig,
          },
          body: queuedBody,
        }, env);
        assert.equal(batchOk.status, 200);
        assert.equal((await batchOk.json() as any).data.syncedCount, 1);

        const row = rawDb.prepare('SELECT actual_income_vnd FROM order_financials WHERE shop_id = ? AND order_sn = ?').get('74990123888', 'TT_QF_001') as any;
        assert.equal(row.actual_income_vnd, 108000);
      } finally {
        rawDb.close();
      }
    });

    it('Finance Slice TC-2A: overview computes catalog COGS (direct + mapped ratio), combinedIncome, estimatedNetProfit, lastAutoSyncAt & /order-settlements paginates', async () => {
      const rawDb = buildTestDb();
      try {
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, environment, created_at, updated_at) VALUES
            ('shop_tc2a', 'shop_tc2a', 'shopee', 'Shop TC2A', 'ACTIVE', 'live', ${now}, ${now}),
            ('shop_tc2a_other', 'shop_tc2a_other', 'shopee', 'Other Shop', 'ACTIVE', 'live', ${now}, ${now});
          INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at) VALUES
            ('inv_tc1', 'SKU_A', NULL, 'San pham A', 'A1', 50, 0, 5, 45000, 100000, ${now}),
            ('inv_tc2', 'SKU_B', NULL, 'San pham B', 'A2', 50, 0, 5, 25000, 70000, ${now});
          INSERT INTO sku_channel_mappings (id, tenant_id, master_sku, shop_id, channel, external_item_id, external_sku, auto_sync_stock, ratio, updated_at) VALUES
            ('map_tc1', 'default', 'SKU_B', 'shop_tc2a', 'shopee', 'item_ext_b', 'EXT_B_2X', 1, 2, ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_tc_s1', 'shop_tc2a', 'SP_SETTLED_1', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 200000, 'VND', ${now - 3000}, ${now - 3000}),
            ('ord_tc_e1', 'shop_tc2a', 'SP_EST_1', 'shopee', 'IN_TRANSIT', 'DA_GUI_HANG', 140000, 'VND', ${now - 2000}, ${now - 2000}),
            ('ord_tc_c1', 'shop_tc2a', 'SP_CAN_1', 'shopee', 'CANCELLED', 'HUY', 90000, 'VND', ${now - 1000}, ${now - 1000});
          INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES
            ('oi_tc1', 'ord_tc_s1', 'SP_SETTLED_1', 'SKU_A', 'San pham A', 2, 100000, ${now - 3000}),
            ('oi_tc2', 'ord_tc_e1', 'SP_EST_1', 'EXT_B_2X', 'Combo 2x B', 1, 140000, ${now - 2000});
          INSERT INTO system_auth_settings (key, value, updated_at) VALUES
            ('finance_auto_sync_last', '${now}', ${now});
        `);
        const d1 = createD1(rawDb);
        const analyticsSvc = new AnalyticsService();
        await analyticsSvc.recordSourceSettlementEvent(d1, {
          channel: 'shopee',
          shopId: 'shop_tc2a',
          orderSn: 'SP_SETTLED_1',
          sourceEventId: 'ev_tc_s1',
          sourceDigest: 'a'.repeat(64),
          sourceRef: 'shopee_payout:sp_settled_1',
          eventKind: 'INITIAL_SETTLEMENT',
          amountVnd: 180000,
          occurredAt: now - 1000,
          expectedRevision: 0,
          scopeShopIds: ['shop_tc2a'],
          details: { fixedFee: -12000, totalFees: -12000 },
        });
        await analyticsSvc.recordSourceFinanceObservation(d1, {
          channel: 'shopee',
          shopId: 'shop_tc2a',
          orderSn: 'SP_EST_1',
          observationKind: 'SELLER_ESTIMATE',
          sourceEventId: 'obs_tc_e1',
          sourceDigest: 'b'.repeat(64),
          sourceRef: 'shopee_estimate:SP_EST_1',
          amountVnd: 120000,
          observedAt: now - 500,
          expectedRevision: 0,
          scopeShopIds: ['shop_tc2a'],
        });

        const adminToken = await issueToken('ADMIN', ['*'], 'adm_tc2a');
        const scopedToken = await issueToken('OPERATOR', ['shop_tc2a_other'], 'op_tc2a_other');
        const env = { DB: d1, OMIHUB_JWT_SECRET: JWT_SECRET, OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY };

        const ovRes = await app.request('/api/v1/analytics/overview?preset=7d&shopId=shop_tc2a', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(ovRes.status, 200);
        const ovSummary = (await ovRes.json() as any).data.summary;
        assert.equal(ovSummary.cogsSubtotal, null, 'Strict snapshot COGS must remain null without fulfillment cost snapshots');
        assert.equal(ovSummary.netProfit, null, 'Strict netProfit must remain null without fulfillment cost snapshots');
        assert.equal(ovSummary.catalogCogsSubtotal, 140000);
        assert.equal(ovSummary.catalogCogsCount, 2);
        assert.equal(ovSummary.activeNonCancelledOrdersCount, 2);
        assert.equal(ovSummary.missingCatalogCogsCount, 0);
        assert.equal(ovSummary.combinedIncomeSubtotal, 300000);
        assert.equal(ovSummary.estimatedNetProfitSubtotal, 160000);
        assert.equal(ovSummary.lastAutoSyncAt, now);

        const listPage1 = await app.request('/api/v1/analytics/order-settlements?preset=7d&shopId=shop_tc2a&limit=2&offset=0', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(listPage1.status, 200);
        const p1Json = (await listPage1.json() as any).data;
        assert.equal(p1Json.total, 3);
        assert.equal(p1Json.items.length, 2);
        assert.equal(p1Json.hasMore, true);
        assert.equal(p1Json.nextOffset, 2);

        const listPage2 = await app.request('/api/v1/analytics/order-settlements?preset=7d&shopId=shop_tc2a&limit=2&offset=2', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(listPage2.status, 200);
        const p2Json = (await listPage2.json() as any).data;
        assert.equal(p2Json.items.length, 1);
        assert.equal(p2Json.hasMore, false);
        assert.equal(p2Json.nextOffset, null);

        const searchRes = await app.request('/api/v1/analytics/order-settlements?preset=7d&shopId=shop_tc2a&search=SP_EST_1', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(searchRes.status, 200);
        const sJson = (await searchRes.json() as any).data;
        assert.equal(sJson.items.length, 1);
        assert.equal(sJson.items[0].settlementState, 'ESTIMATED');
        assert.equal(sJson.items[0].catalogCogs, 50000);
        assert.equal(sJson.items[0].estimatedProfit, 70000);

        const settledRes = await app.request('/api/v1/analytics/order-settlements?preset=7d&shopId=shop_tc2a&tab=SETTLED', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(settledRes.status, 200);
        const stJson = (await settledRes.json() as any).data;
        assert.equal(stJson.items.length, 1);
        assert.equal(stJson.items[0].orderSn, 'SP_SETTLED_1');

        const forbiddenRes = await app.request('/api/v1/analytics/order-settlements?preset=7d&shopId=shop_tc2a', {
          headers: { Authorization: `Bearer ${scopedToken}` },
        }, env);
        assert.equal(forbiddenRes.status, 403);
      } finally {
        rawDb.close();
      }
    });

    it('Finance Slice TC-2A: Shopee includePendingEstimates + productDiscount/otherFees + syncSingleShopeeOrderFinance + CronReconcilerService auto-sync', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        const encryptedKey = await encryptSecret('sp_secret_tc2a_12345', MASTER_KEY);
        const encryptedToken = await encryptSecret('sp_token_tc2a_456', MASTER_KEY);
        const encryptedRefresh = await encryptSecret('sp_ref_tc2a_789', MASTER_KEY);
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, environment, partner_id, partner_key, access_token, refresh_token, token_expire_at, created_at, updated_at) VALUES
            ('shop_sp_live', 'shop_sp_live', 'shopee', 'Shopee Live TC2A', 'ACTIVE', 'live', '123456', '${encryptedKey}', '${encryptedToken}', '${encryptedRefresh}', ${now + 86400000}, ${now}, ${now}),
            ('shop_laz_test', 'shop_laz_test', 'lazada', 'Lazada Test TC2A', 'ACTIVE', 'test', '999', '${encryptedKey}', '${encryptedToken}', '${encryptedRefresh}', ${now + 86400000}, ${now}, ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_d2', 'shop_sp_live', 'SP_DONE_2', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 220000, 'VND', ${now - 2000}, ${now - 2000}),
            ('ord_w2', 'shop_sp_live', 'SP_WAIT_2', 'shopee', 'IN_TRANSIT', 'DA_GUI_HANG', 110000, 'VND', ${now - 1000}, ${now - 1000}),
            ('ord_c2', 'shop_sp_live', 'SP_CAN_2', 'shopee', 'CANCELLED', 'HUY', 80000, 'VND', ${now - 1000}, ${now - 1000});
        `);
        const d1 = createD1(rawDb);
        const { bucket } = createR2();
        const credService = new ShopCredentialsService(MASTER_KEY);
        const detailFetches: string[] = [];
        let waitEstimateVnd = 95000;

        const mockFetcher: typeof fetch = async (url) => {
          const u = new URL(url.toString());
          if (u.pathname.includes('/api/v2/payment/get_escrow_list')) {
            const relFrom = Number(u.searchParams.get('release_time_from'));
            if (relFrom >= Math.floor(now / 1000) - 14 * 86400) {
              return new Response(JSON.stringify({
                error: '',
                response: { more: false, escrow_list: [{ order_sn: 'SP_DONE_2', escrow_release_time: Math.floor(now / 1000) }] },
              }), { status: 200 });
            }
            return new Response(JSON.stringify({ error: '', response: { more: false, escrow_list: [] } }), { status: 200 });
          }
          if (u.pathname.includes('/api/v2/payment/get_escrow_detail')) {
            const sn = u.searchParams.get('order_sn') || '';
            detailFetches.push(sn);
            if (sn === 'SP_DONE_2') {
              return new Response(JSON.stringify({
                error: '',
                response: {
                  order_income: {
                    escrow_amount: 190000,
                    escrow_release_time: Math.floor(now / 1000),
                    commission_fee: 10000,
                    seller_discount: 5000,
                    reverse_shipping_fee: 3000,
                    seller_coin_cash_back: 1000,
                    buyer_total_amount: 215000,
                  },
                },
              }), { status: 200 });
            }
            if (sn === 'SP_WAIT_2') {
              return new Response(JSON.stringify({
                error: '',
                response: {
                  order_income: {
                    escrow_amount: waitEstimateVnd,
                    buyer_total_amount: 105000,
                  },
                },
              }), { status: 200 });
            }
          }
          return new Response(JSON.stringify({ error: '', response: {} }), { status: 200 });
        };

        const finSvc = new FinanceSyncService({
          analyticsService: new AnalyticsService(),
          shopeeConnector: new ShopeeConnector(mockFetcher),
          credentialsService: credService,
        });

        const syncRes = await finSvc.syncShopFinance(d1, {
          shopId: 'shop_sp_live',
          channel: 'shopee',
          preset: '7d',
          limit: 15,
          skipExistingSettled: true,
          skipPermissionProbe: true,
          includePendingEstimates: true,
          scopeShopIds: ['shop_sp_live'],
          credentialsService: credService,
        });
        assert.equal(syncRes.syncedCount, 1);
        assert.equal(syncRes.estimatedSyncedCount, 1);

        const doneFin = rawDb.prepare(
          'SELECT actual_income_vnd, source_product_discount_vnd, source_other_fees_vnd FROM order_financials WHERE shop_id = ? AND order_sn = ?'
        ).get('shop_sp_live', 'SP_DONE_2') as any;
        assert.equal(doneFin.actual_income_vnd, 190000);
        assert.equal(doneFin.source_product_discount_vnd, -5000);
        assert.equal(doneFin.source_other_fees_vnd, -4000);

        const waitEst = rawDb.prepare(
          "SELECT amount_vnd FROM finance_order_observations WHERE shop_id = ? AND order_sn = ? AND observation_kind = 'SELLER_ESTIMATE'"
        ).get('shop_sp_live', 'SP_WAIT_2') as any;
        assert.equal(waitEst.amount_vnd, 95000);

        // Webhook helper skips cancelled & already-settled, updates changed estimate cleanly
        const canHook = await finSvc.syncSingleShopeeOrderFinance(d1, 'shop_sp_live', 'SP_CAN_2', credService);
        assert.equal(canHook.skipped, true);
        const settledHook = await finSvc.syncSingleShopeeOrderFinance(d1, 'shop_sp_live', 'SP_DONE_2', credService);
        assert.equal(settledHook.skipped, true);

        waitEstimateVnd = 97000;
        const waitHook = await finSvc.syncSingleShopeeOrderFinance(d1, 'shop_sp_live', 'SP_WAIT_2', credService);
        assert.equal(waitHook.estimated, true);
        const updatedEst = rawDb.prepare(
          "SELECT amount_vnd, expected_revision FROM finance_order_observations WHERE shop_id = ? AND order_sn = ? AND observation_kind = 'SELLER_ESTIMATE' ORDER BY expected_revision DESC LIMIT 1"
        ).get('shop_sp_live', 'SP_WAIT_2') as any;
        assert.equal(updatedEst.amount_vnd, 97000);
        assert.equal(updatedEst.expected_revision, 1);

        // CronReconcilerService syncs live Shopee shop, skips Lazada test shop, updates finance_auto_sync_last
        const registry = new ConnectorRegistry();
        for (const ch of ['shopee', 'lazada'] as const) {
          registry.register({
            manifest: { channelId: ch, displayName: ch, category: 'marketplace', supportsWebhook: true, supportsInventoryPush: true, enabledByDefault: true },
            async fetchOrders() { return { orders: [], hasMore: false }; },
            async arrangeShipment() { return { success: true, orderSn: 'x', trackingNumber: '', carrier: '', labelAvailable: false }; },
            async pushInventory() { return { successCount: 0, failedCount: 0 }; },
            async healthCheck() { return { channelId: ch, healthy: true, checkedAtIso: new Date().toISOString() }; },
          } as any);
        }
        waitEstimateVnd = 98000;
        rawDb.exec(`UPDATE orders SET updated_at = ${Date.now() + 120_000} WHERE order_sn = 'SP_WAIT_2'`);
        const cron = new CronReconcilerService();
        const cronReport = await cron.runCycle({
          db: d1,
          bucket,
          registry,
          masterEncryptionKey: MASTER_KEY,
          financeSyncService: finSvc,
          credentialsService: credService,
        });
        assert.equal(cronReport.errorCount, 0);
        const shopeeOutcome = cronReport.outcomes.find((o) => o.shopId === 'shop_sp_live');
        assert.equal(shopeeOutcome?.financeEstimatesCount, 1);
        const cronAutoLast = rawDb.prepare("SELECT value FROM system_auth_settings WHERE key = 'finance_auto_sync_last'").get() as any;
        assert.ok(Number(cronAutoLast?.value) > 0, 'Cron reconciler must persist finance_auto_sync_last');
      } finally {
        rawDb.close();
      }
    });

    it('D1 Read Quota Optimization: EXPLAIN QUERY PLAN, getTopProducts CTE totals, ensureSchema & TikTok shop WeakMap cache', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const cronDetails = rawDb
          .prepare(
            `EXPLAIN QUERY PLAN
             SELECT order_sn, tracking_number FROM orders
             WHERE shop_id = 'shop_sp_1' AND created_at >= 1700000000000 AND (+channel) = 'shopee'
               AND tracking_number IS NOT NULL AND TRIM(tracking_number) != ''
               AND UPPER(TRIM(tracking_number)) NOT LIKE 'OFG%'
             ORDER BY created_at DESC LIMIT 200`
          )
          .all()
          .map((r: any) => String(r.detail || ''))
          .join(' | ');
        assert.match(cronDetails, /idx_orders_shop_created_amount/i);
        assert.match(cronDetails, /created_at>/i);
        assert.doesNotMatch(cronDetails, /USE TEMP B-TREE FOR ORDER BY/i);

        const topProductsPlan = (shopClause: string) =>
          rawDb
            .prepare(
              `EXPLAIN QUERY PLAN
               WITH scoped_orders AS MATERIALIZED (
                 SELECT o.id, o.order_sn FROM orders o
                 WHERE o.created_at >= 1 AND o.created_at < 2 AND (+o.status) IN ('DELIVERED','COMPLETED')${shopClause}
               )
               SELECT sku, item_name, SUM(quantity) as total_qty, SUM(price * quantity) as total_gmv FROM (
                 SELECT oi.sku AS sku, oi.item_name AS item_name, oi.quantity AS quantity, oi.price AS price
                 FROM scoped_orders o CROSS JOIN order_items oi ON oi.order_id = o.id
                 UNION ALL
                 SELECT oi.sku AS sku, oi.item_name AS item_name, oi.quantity AS quantity, oi.price AS price
                 FROM scoped_orders o CROSS JOIN order_items oi ON oi.order_sn = o.order_sn
                 WHERE (oi.order_id IS NULL OR oi.order_id = '' OR (oi.order_id != o.id AND NOT EXISTS (SELECT 1 FROM orders o_owner WHERE o_owner.id = oi.order_id)))
               ) GROUP BY sku, item_name ORDER BY total_qty DESC LIMIT 10`
            )
            .all()
            .map((r: any) => String(r.detail || ''));

        const globalPlan = topProductsPlan('');
        assert.ok(globalPlan.some((d) => d.includes('idx_orders_created_amount')));
        assert.ok(globalPlan.some((d) => d.includes('idx_order_items_order')));
        assert.ok(globalPlan.some((d) => d.includes('idx_order_items_order_sn')));
        assert.equal(globalPlan.some((d) => d.includes('idx_orders_status_updated')), false);
        assert.equal(globalPlan.some((d) => /^SCAN oi\b/i.test(d)), false);

        const shopPlan = topProductsPlan(" AND o.shop_id = 'shop_sp_1'");
        assert.ok(shopPlan.some((d) => d.includes('idx_orders_shop_created_amount')));

        const finSyncPlan = rawDb
          .prepare(
            `EXPLAIN QUERY PLAN
             SELECT o.order_sn
             FROM json_each('["A","B"]') AS j
             CROSS JOIN orders o ON o.order_sn = j.value
             WHERE o.channel = 'shopee' AND o.shop_id = 'shop_sp_1' AND o.currency = 'VND'`
          )
          .all()
          .map((r: any) => String(r.detail || ''))
          .join(' | ');
        assert.match(finSyncPlan, /idx_orders_scope_identity/i);

        // Verify getTopProducts CTE totals across modern order_id + legacy order_sn-only fallback rows
        const now = Date.now();
        rawDb.exec('PRAGMA foreign_keys = OFF;');
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, environment, created_at, updated_at) VALUES
            ('shop_opt_sp', 'shop_opt_sp', 'shopee', 'Shopee Opt', 'ACTIVE', 'live', ${now}, ${now}),
            ('shop_opt_tt', 'shop_opt_tt', 'tiktok', 'TikTok Opt', 'ACTIVE', 'live', ${now}, ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_top_1', 'shop_opt_sp', 'SN_TOP_1', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 200000, 'VND', ${now - 60000}, ${now - 60000}),
            ('ord_top_2', 'shop_opt_tt', 'SN_TOP_2', 'tiktok', 'DELIVERED', 'DA_GIAO_HANG', 100000, 'VND', ${now - 30000}, ${now - 30000});
          INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES
            ('oi_1', 'ord_top_1', 'SN_TOP_1', 'SKU_OPT', 'Bang Keo Opt', 2, 100000, ${now - 60000}),
            ('oi_2', '', 'SN_TOP_2', 'SKU_OPT', 'Bang Keo Opt', 1, 100000, ${now - 30000});
        `);

        const d1 = createD1(rawDb);
        const analyticsSvc = new AnalyticsService();
        const topRows = await analyticsSvc.getTopProducts(d1, { scopeShopIds: null, tab: 'DELIVERED', preset: '30d', now });
        assert.equal(topRows.length, 1);
        assert.equal(topRows[0].sku, 'SKU_OPT');
        assert.equal(topRows[0].totalQty, 3);
        assert.equal(topRows[0].totalGmv, 300000);

        // Verify ensureSchema & assertTikTokShopExists cache per D1 instance
        let sqliteMasterHits = 0;
        let shopLookupHits = 0;
        const origPrepare = d1.prepare.bind(d1);
        const spiedDb: any = {
          prepare(sql: string) {
            if (sql.includes('sqlite_master')) sqliteMasterHits++;
            if (sql.includes('SELECT channel FROM shops WHERE shop_id = ?')) shopLookupHits++;
            return origPrepare(sql);
          },
          ...(typeof (d1 as any).batch === 'function' ? { batch: (d1 as any).batch.bind(d1) } : {}),
          ...(typeof (d1 as any).exec === 'function' ? { exec: (d1 as any).exec.bind(d1) } : {}),
        };

        const cursorSvc = new OrderEventCursorService();
        assert.equal(await cursorSvc.ensureSchema(spiedDb), true);
        assert.equal(await cursorSvc.ensureSchema(spiedDb), true);
        assert.equal(sqliteMasterHits, 1, 'OrderEventCursorService.ensureSchema must query sqlite_master at most once per DB instance');

        const queueSvc = new TikTokRemoteQueueService();
        await queueSvc.enqueueCommand(spiedDb, {
          shopId: 'shop_opt_tt',
          type: 'VERIFY_SESSION',
          requestedBy: 'staff_opt',
          now,
        });
        await queueSvc.enqueueCommand(spiedDb, {
          shopId: 'shop_opt_tt',
          type: 'SYNC_FINANCE',
          requestedBy: 'staff_opt',
          now: now + 1000,
        });
        assert.equal(shopLookupHits, 1, 'assertTikTokShopExists must cache verified TikTok shop channel across repeated calls');
      } finally {
        rawDb.close();
      }
    });

    it('D1 Read Quota Optimization Phase 2 (no-0007 production parity): dashboard stats, top products, cron, period summary loose index & catalog aggregate', async () => {
      const no0007Db = buildProductionNo0007Db();
      try {
        const refNow = 1795500000000;
        const monthKey = getVietnamCurrentMonthKey(refNow);
        const monthRange = resolveVietnamMonthRange(monthKey);

        // Intentionally leave `shops` empty initially for orders tests to prove loose index scan works without `shops` rows,
        // and seed 520 skewed orders across multiple statuses and shops before ANALYZE.
        no0007Db.exec('PRAGMA foreign_keys = OFF;');
        no0007Db.exec('BEGIN');
        const insOrder = no0007Db.prepare(`
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'VND', ?, ?)
        `);
        const insItem = no0007Db.prepare(`
          INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);

        // 500 historical delivered/completed orders
        for (let i = 0; i < 500; i++) {
          const shop = `shop_p2_${i % 4}`;
          const ts = monthRange.startMs - (i + 1) * 60_000;
          insOrder.run(`hist_${i}`, shop, `SN_HIST_${i}`, 'shopee', 'DELIVERED', 'DA_GIAO_HANG', 120000, ts, ts);
          insItem.run(`hi_${i}`, `hist_${i}`, `SN_HIST_${i}`, `SKU_HIST_${i % 10}`, `Hist ${i % 10}`, 1, 120000, ts);
        }
        // Historical pending, shipping (CHO_GIAO_HANG — counted in oldPendingCount, excluded from dashboard pending_count), and KHIEU_NAI
        insOrder.run('old_p1', 'shop_p2_0', 'SN_OP1', 'shopee', 'READY_TO_SHIP', 'CHO_XAC_NHAN', 150000, monthRange.startMs - 5_000, monthRange.startMs - 5_000);
        insOrder.run('old_p2', 'shop_p2_1', 'SN_OP2', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 150000, monthRange.startMs - 4_000, monthRange.startMs - 4_000);
        insOrder.run('old_p3', 'shop_p2_2', 'SN_OP3', 'tiktok', 'READY_TO_SHIP', 'CHO_DONG_GOI', 150000, monthRange.startMs - 3_000, monthRange.startMs - 3_000);
        insOrder.run('old_ship', 'shop_p2_3', 'SN_OSHIP', 'tiktok', 'SHIPPED', 'CHO_GIAO_HANG', 150000, monthRange.startMs - 2_000, monthRange.startMs - 2_000);
        insOrder.run('old_cmp1', 'shop_p2_0', 'SN_OC1', 'shopee', 'RETURNED', 'KHIEU_NAI', 100000, monthRange.startMs - 1_500, monthRange.startMs - 1_500);
        insOrder.run('old_cmp2', 'shop_p2_2', 'SN_OC2', 'tiktok', 'RETURNED', 'KHIEU_NAI', 100000, monthRange.startMs - 1_000, monthRange.startMs - 1_000);
        // Synthetic placeholder rows must be filtered by (SHP_/LZD_ NOT LIKE)
        insOrder.run('old_syn', 'shop_p2_0', 'SHP_SYN_1', 'shopee', 'RETURNED', 'KHIEU_NAI', 50000, monthRange.startMs - 900, monthRange.startMs - 900);

        // Current month orders (today = refNow inside monthRange)
        insOrder.run('cur_1', 'shop_p2_0', 'SN_CUR1', 'shopee', 'DELIVERED', 'DA_GIAO_HANG', 250000, refNow - 10_000, refNow - 10_000);
        insItem.run('ci_1', 'cur_1', 'SN_CUR1', 'SKU_P2_A', 'San Pham P2 A', 3, 250000, refNow - 10_000);
        insOrder.run('cur_2', 'shop_p2_1', 'SN_CUR2', 'tiktok', 'COMPLETED', 'CHO_XAC_NHAN', 300000, refNow - 5_000, refNow - 5_000);
        insItem.run('ci_2', 'cur_2', 'SN_CUR2', 'SKU_P2_A', 'San Pham P2 A', 2, 150000, refNow - 5_000);
        no0007Db.exec('COMMIT; ANALYZE;');

        // 1. Cron query plan on no-0007 uses idx_orders_shop_created_amount with zero TEMP B-TREE
        const no0007CronPlan = no0007Db
          .prepare(
            `EXPLAIN QUERY PLAN
             SELECT order_sn, tracking_number FROM orders
             WHERE shop_id = 'shop_p2_0' AND created_at >= 1700000000000 AND (+channel) = 'shopee'
               AND tracking_number IS NOT NULL AND TRIM(tracking_number) != ''
               AND UPPER(TRIM(tracking_number)) NOT LIKE 'OFG%'
             ORDER BY created_at DESC LIMIT 200`
          )
          .all()
          .map((r: any) => String(r.detail || ''))
          .join(' | ');
        assert.match(no0007CronPlan, /idx_orders_shop_created_amount/i);
        assert.doesNotMatch(no0007CronPlan, /USE TEMP B-TREE FOR ORDER BY/i);

        // Spy executed SQL on no0007Db
        const rawD1 = createD1(no0007Db);
        const capturedSql: string[] = [];
        const wrapStmt = (stmt: any, sql: string): any => ({
          bind(...args: unknown[]) {
            return wrapStmt(stmt.bind(...args), sql);
          },
          async first() {
            capturedSql.push(sql);
            return stmt.first();
          },
          async all() {
            capturedSql.push(sql);
            return stmt.all();
          },
          async run() {
            capturedSql.push(sql);
            return stmt.run();
          },
        });
        const spiedD1: any = {
          prepare(sql: string) {
            return wrapStmt(rawD1.prepare(sql), sql);
          },
          ...(typeof (rawD1 as any).batch === 'function' ? { batch: (rawD1 as any).batch.bind(rawD1) } : {}),
          ...(typeof (rawD1 as any).exec === 'function' ? { exec: (rawD1 as any).exec.bind(rawD1) } : {}),
        };

        const analyticsSvc = new AnalyticsService();

        // 2. getDashboardStats global pending_count uses covering partial index idx_orders_wh_created and excludes CHO_GIAO_HANG
        capturedSql.length = 0;
        const dashSnap = await analyticsSvc.getDashboardStats(spiedD1);
        assert.equal(dashSnap.pendingFulfillment, 4, 'Must count 3 historical + 1 current (CHO_XAC_NHAN/CHO_IN_DON/CHO_DONG_GOI) and exclude CHO_GIAO_HANG & DA_GIAO_HANG');
        const globalPendingSql = capturedSql.find((q) => q.includes('as pending_count'));
        assert.ok(globalPendingSql);
        const pendingPlan = no0007Db
          .prepare(`EXPLAIN QUERY PLAN ${globalPendingSql}`)
          .all()
          .map((r: any) => String(r.detail || ''))
          .join(' | ');
        assert.match(pendingPlan, /USING COVERING INDEX idx_orders_wh_created/i, `no-0007 pending plan: ${pendingPlan}`);

        // 3. getTopProducts on no-0007 probes idx_order_items_order_sn once and skips AUTOMATIC partial index scan
        capturedSql.length = 0;
        const topP2Today = await analyticsSvc.getTopProducts(spiedD1, { scopeShopIds: null, tab: 'DELIVERED', preset: 'today', now: refNow });
        assert.equal(topP2Today.length, 1);
        assert.equal(topP2Today[0].sku, 'SKU_P2_A');
        assert.equal(topP2Today[0].totalQty, 5);
        assert.equal(topP2Today[0].totalGmv, 1050000);

        const topSql = capturedSql.find((q) => q.includes('WITH scoped_orders AS MATERIALIZED'));
        assert.ok(topSql);
        const topBindCount = (topSql.match(/\?/g) || []).length;
        const topPlan = no0007Db
          .prepare(`EXPLAIN QUERY PLAN ${topSql}`)
          .all(...Array(topBindCount).fill(1))
          .map((r: any) => String(r.detail || ''))
          .join(' | ');
        assert.match(topPlan, /idx_order_items_order/i, `no-0007 getTopProducts plan: ${topPlan}`);
        assert.doesNotMatch(topPlan, /AUTOMATIC/i, `Must NOT trigger AUTOMATIC partial covering index scan: ${topPlan}`);
        assert.doesNotMatch(topPlan, /SCAN oi\b/i, `Must NOT scan order_items: ${topPlan}`);
        assert.doesNotMatch(topPlan, /idx_orders_status_updated/i);

        // Second call with different preset must reuse WeakMap index probe (0 extra sqlite_master probes)
        await analyticsSvc.getTopProducts(spiedD1, { scopeShopIds: null, tab: 'DELIVERED', preset: '7d', now: refNow });
        const idxProbeCount = capturedSql.filter((q) => q.includes("name = 'idx_order_items_order_sn'")).length;
        assert.equal(idxProbeCount, 1, 'idx_order_items_order_sn check must be cached per DB instance');

        // 4. OrderService.getOrderPeriodSummary on no-0007 uses loose index scan -> idx_orders_shop_wh_created for KHIEU_NAI + single-flight
        const orderSvc = new OrderService();
        let resolveFirstFirstCall!: () => void;
        let pauseSummaryBarrier = false;
        const barrierPromise = new Promise<void>((resolve) => {
          resolveFirstFirstCall = resolve;
        });
        const barrierD1: any = {
          prepare(sql: string) {
            const inner = spiedD1.prepare(sql);
            return {
              bind(...args: unknown[]) {
                const bound = inner.bind(...args);
                return {
                  async first() {
                    if (pauseSummaryBarrier && sql.includes('SELECT COUNT(*) as total FROM orders')) {
                      pauseSummaryBarrier = false;
                      setTimeout(() => resolveFirstFirstCall(), 20);
                      await barrierPromise;
                    }
                    return bound.first();
                  },
                  all: () => bound.all(),
                  run: () => bound.run(),
                };
              },
            };
          },
          ...(typeof (rawD1 as any).batch === 'function' ? { batch: (rawD1 as any).batch.bind(rawD1) } : {}),
          ...(typeof (rawD1 as any).exec === 'function' ? { exec: (rawD1 as any).exec.bind(rawD1) } : {}),
        };

        capturedSql.length = 0;
        pauseSummaryBarrier = true;
        const [sum1, sum2] = await Promise.all([
          orderSvc.getOrderPeriodSummary(barrierD1, { referenceNowMs: refNow, summaryCacheTtlMs: 120_000 }),
          orderSvc.getOrderPeriodSummary(barrierD1, { referenceNowMs: refNow, summaryCacheTtlMs: 120_000 }),
        ]);
        assert.deepEqual(sum1, sum2);
        assert.deepEqual(sum1, {
          currentMonth: monthKey,
          startMs: monthRange.startMs,
          endMs: monthRange.endMs,
          currentMonthOrders: 2,
          historyOrders: 506,
          oldPendingCount: 4,
          oldComplaintsCount: 2,
        });
        const periodSqlExecuted = capturedSql.filter((q) => q.includes('SELECT COUNT(*) as total FROM orders'));
        assert.equal(periodSqlExecuted.length, 4, 'Concurrent identical getOrderPeriodSummary calls must coalesce via single-flight to 4 SQL queries');

        const complaintsSql = periodSqlExecuted.find((q) => q.includes("warehouse_status = 'KHIEU_NAI'"));
        assert.ok(complaintsSql);
        const cmpBindCount = (complaintsSql.match(/\?/g) || []).length;
        const cmpPlan = no0007Db
          .prepare(`EXPLAIN QUERY PLAN ${complaintsSql}`)
          .all(...Array(cmpBindCount).fill(1))
          .map((r: any) => String(r.detail || ''));
        const cmpJoined = cmpPlan.join(' | ');
        assert.match(cmpJoined, /idx_orders_shop_wh_created/i, `no-0007 Q6 KHIEU_NAI plan: ${cmpJoined}`);
        assert.equal(cmpPlan.some((d) => /^SCAN orders\b/i.test(d)), false, `Must NOT table-scan orders: ${cmpJoined}`);

        // 5. SkuMappingService.autoActivateExactCatalogMappings single-pass aggregate parity + 1 summary query
        no0007Db.exec(`
          INSERT INTO shops(id, channel, shop_id, shop_name, created_at, updated_at)
          VALUES ('s_p2', 'tiktok', 'tt-p2', 'TikTok P2', 1, 1);
          INSERT INTO inventory(id, sku, product_name, stock_quantity, reserved_quantity, updated_at)
          VALUES ('i_p2_1', 'SKU_P2_MATCH', 'Khop P2', 15, 0, 1), ('i_p2_2', 'SKU_P2_COMBO', 'Combo P2', 30, 0, 1), ('i_p2_3', 'SKU_P2_DRAFT', 'Nhap P2', 20, 0, 1);
        `);
        const skuMapSvc = new SkuMappingService();
        await skuMapSvc.saveCatalogPage(rawD1, {
          channelId: 'tiktok',
          shopId: 'tt-p2',
          hasMore: false,
          products: [
            { externalItemId: '2001', externalVariantId: '1', externalSku: 'SKU_P2_MATCH', title: 'P2 Match', variantName: null, price: 45000, stockQuantity: 10, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED', status: 'NORMAL' },
            { externalItemId: '2002', externalVariantId: '2', externalSku: 'SKU_P2_DRAFT', title: 'P2 Draft 1:1', variantName: null, price: 50000, stockQuantity: 5, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED', status: 'NORMAL' },
            { externalItemId: '2003', externalVariantId: '3', externalSku: 'SKU_P2_MATCH', title: 'P2 Combo', variantName: null, price: 99000, stockQuantity: 2, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED', status: 'NORMAL' },
            { externalItemId: '2004', externalVariantId: '4', externalSku: 'SKU_P2_MISSING', title: 'P2 Unmatched', variantName: null, price: 30000, stockQuantity: 1, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED', status: 'NORMAL' },
            { externalItemId: '2005', externalVariantId: '5', externalSku: 'SKU_P2_MATCH', title: 'P2 Stale', variantName: null, price: 10000, stockQuantity: 0, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED', status: 'SELLER_DELETE' },
          ],
        }, { operationId: 'p2-seed', expectedRevision: 0, cursor: null });
        await skuMapSvc.saveVariantRecipe(rawD1, {
          channel: 'tiktok', shopId: 'tt-p2', itemId: '2002', variantId: '2',
          expectedVersion: 0, operationId: 'p2-draft-1', components: [{ masterSku: 'SKU_P2_DRAFT', quantity: 1 }],
        }, 'admin');
        await skuMapSvc.saveVariantRecipe(rawD1, {
          channel: 'tiktok', shopId: 'tt-p2', itemId: '2003', variantId: '3',
          expectedVersion: 0, operationId: 'p2-draft-c', components: [{ masterSku: 'SKU_P2_COMBO', quantity: 2 }],
        }, 'admin');

        capturedSql.length = 0;
        const autoRes = await skuMapSvc.autoActivateExactCatalogMappings(spiedD1, { channel: 'tiktok', shopId: 'tt-p2' }, 'owner-p2');
        assert.equal(autoRes.activatedCount, 2);
        assert.equal(autoRes.alreadyActiveCount, 2);
        assert.equal(autoRes.unmatchedCount, 1);
        assert.equal(autoRes.skippedDraftComboCount, 1);
        assert.equal(autoRes.skippedStaleCount, 1);
        const aggregateCountQueries = capturedSql.filter((q) => q.includes('AS active_cnt') && q.includes('AS custom_draft_cnt')).length;
        const legacySeparateCounts = capturedSql.filter((q) => q.includes('SELECT COUNT(*) AS cnt')).length;
        assert.equal(aggregateCountQueries, 1, 'Expected 1 consolidated catalog aggregate count query');
        assert.equal(legacySeparateCounts, 0, 'Expected 0 legacy separate COUNT(*) queries');
      } finally {
        no0007Db.close();
      }
    });
  });

  // -------------------------------------------------------------------------
  // 6. TC-3: Missing-COGS SKU Cost Entry & Operating Cost Settings
  // -------------------------------------------------------------------------
  describe('6. TC-3: Missing-COGS SKU Cost Entry & Operating Cost Settings', () => {
    it('enforces RBAC (401/403), strict integer validation (400), and shop scope across TC-3 routes', async () => {
      const rawDb = buildProductionNo0007Db();
      try {
        const d1 = createD1(rawDb);
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops(id, shop_id, channel, shop_name, auth_status, environment, created_at, updated_at) VALUES
            ('sp_tc3_a', 'sp_tc3_a', 'shopee', 'Shop A', 'ACTIVE', 'live', ${now}, ${now}),
            ('sp_tc3_b', 'sp_tc3_b', 'shopee', 'Shop B', 'ACTIVE', 'live', ${now}, ${now});
          INSERT INTO orders(id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('o_tc3_a', 'sp_tc3_a', 'SN_TC3_A', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 200000, 'VND', ${now}, ${now}),
            ('o_tc3_b', 'sp_tc3_b', 'SN_TC3_B', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 300000, 'VND', ${now}, ${now});
          INSERT INTO order_items(id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES
            ('oi_a', 'o_tc3_a', 'SN_TC3_A', 'SKU_SCOPE_A', 'Item A', 1, 200000, ${now}),
            ('oi_b', 'o_tc3_b', 'SN_TC3_B', 'SKU_SCOPE_B', 'Item B', 1, 300000, ${now});
        `);

        const opToken = await issueToken('OPERATOR', ['sp_tc3_a'], 'op_tc3');
        const adminToken = await issueToken('ADMIN', ['*'], 'admin_tc3');
        const env = { DB: d1, OMIHUB_JWT_SECRET: JWT_SECRET, OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY };

        // 401 unauthenticated
        for (const [method, url] of [
          ['GET', '/api/v1/analytics/operating-costs'],
          ['PUT', '/api/v1/analytics/operating-costs'],
          ['GET', '/api/v1/analytics/missing-cogs-skus?preset=7d'],
          ['PUT', '/api/v1/analytics/sku-costs'],
        ] as const) {
          const r = await app.request(url, { method }, env);
          assert.equal(r.status, 401, `${method} ${url} must require auth`);
        }

        // OPERATOR can read GET routes within allowedShopIds, but PUT routes return 403
        const opGetOps = await app.request('/api/v1/analytics/operating-costs', {
          headers: { Authorization: `Bearer ${opToken}` },
        }, env);
        assert.equal(opGetOps.status, 200);

        const opMissing = await app.request('/api/v1/analytics/missing-cogs-skus?preset=7d', {
          headers: { Authorization: `Bearer ${opToken}` },
        }, env);
        assert.equal(opMissing.status, 200);
        const opMissingSkus = ((await opMissing.json()) as any).data.items.map((x: any) => x.targetSku);
        assert.deepEqual(opMissingSkus, ['SKU_SCOPE_A'], 'OPERATOR must see only allowed shop SKUs');

        const opPutOps = await app.request('/api/v1/analytics/operating-costs', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${opToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ packagingPerOrderVnd: 5000 }),
        }, env);
        assert.equal(opPutOps.status, 403);

        const opPutSku = await app.request('/api/v1/analytics/sku-costs', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${opToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: [{ sku: 'SKU_SCOPE_A', costPrice: 10000 }] }),
        }, env);
        assert.equal(opPutSku.status, 403);

        // ADMIN validation checks (malformed JSON, negative/float, empty/duplicate items)
        const badJson = await app.request('/api/v1/analytics/operating-costs', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: '{bad',
        }, env);
        assert.equal(badJson.status, 400);

        const negOp = await app.request('/api/v1/analytics/operating-costs', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ packagingPerOrderVnd: -500 }),
        }, env);
        assert.equal(negOp.status, 400);

        const floatOp = await app.request('/api/v1/analytics/operating-costs', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ monthlyFixedCostVnd: 1234.5 }),
        }, env);
        assert.equal(floatOp.status, 400);

        const emptySkus = await app.request('/api/v1/analytics/sku-costs', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: [] }),
        }, env);
        assert.equal(emptySkus.status, 400);

        const dupSkus = await app.request('/api/v1/analytics/sku-costs', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: [
              { sku: 'sku_dup', costPrice: 1000 },
              { sku: 'SKU_DUP', costPrice: 2000 },
            ],
          }),
        }, env);
        assert.equal(dupSkus.status, 400);
      } finally {
        rawDb.close();
      }
    });

    it('persists operating costs, deducts prorated operating total from estimatedNetProfitSubtotal, and preserves 0017 source strictness', async () => {
      const rawDb = buildProductionNo0007Db();
      try {
        const d1 = createD1(rawDb);
        const now = Date.now();
        rawDb.exec(`
          INSERT INTO shops(id, shop_id, channel, shop_name, auth_status, environment, created_at, updated_at)
          VALUES ('sp_ops_1', 'sp_ops_1', 'shopee', 'Shop Ops', 'ACTIVE', 'live', ${now}, ${now});
          INSERT INTO inventory(id, sku, product_name, stock_quantity, reserved_quantity, cost_price, selling_price, updated_at)
          VALUES ('inv_ops_1', 'SKU_OPS_1', 'San pham Ops 1', 20, 0, 50000, 300000, ${now});
          INSERT INTO orders(id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
          VALUES ('ord_ops_1', 'sp_ops_1', 'SN_OPS_1', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 300000, 'VND', ${now}, ${now});
          INSERT INTO order_items(id, order_id, order_sn, sku, item_name, quantity, price, created_at)
          VALUES ('oi_ops_1', 'ord_ops_1', 'SN_OPS_1', 'SKU_OPS_1', 'San pham Ops 1', 1, 300000, ${now});
        `);

        const analyticsSvc = new AnalyticsService();
        await analyticsSvc.recordSourceFinanceObservation(d1, {
          channel: 'shopee',
          shopId: 'sp_ops_1',
          orderSn: 'SN_OPS_1',
          observationKind: 'SELLER_ESTIMATE',
          sourceEventId: 'est_ops_1',
          sourceDigest: 'c'.repeat(64),
          sourceRef: 'shopee_estimate:sn_ops_1',
          amountVnd: 250000,
          observedAt: now,
          expectedRevision: 0,
          scopeShopIds: ['sp_ops_1'],
        });

        const adminToken = await issueToken('ADMIN', ['*'], 'owner_ops');
        const env = { DB: d1, OMIHUB_JWT_SECRET: JWT_SECRET, OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY };

        // Baseline before configuring operating costs: estimatedNetProfitSubtotal = 250,000 - 50,000 = 200,000
        const ovBeforeRes = await app.request('/api/v1/analytics/overview?preset=7d', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(ovBeforeRes.status, 200);
        const ovBefore = ((await ovBeforeRes.json()) as any).data;
        assert.equal(ovBefore.estimatedNetProfitSubtotal, 200000);
        assert.equal(ovBefore.configuredOperatingCostsSubtotal, null);
        assert.equal(ovBefore.effectiveOperatingCostsSubtotal, null);
        assert.equal(ovBefore.operatingCosts, null);

        // Save configured operating costs via PUT
        const putRes = await app.request('/api/v1/analytics/operating-costs', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            packagingPerOrderVnd: 5000,
            handlingPerOrderVnd: 3000,
            monthlyFixedCostVnd: 3000000,
            monthlyAdsBudgetVnd: 1500000,
            otherDailyCostVnd: 20000,
          }),
        }, env);
        assert.equal(putRes.status, 200);
        const putData = ((await putRes.json()) as any).data;
        assert.equal(putData.packagingPerOrderVnd, 5000);
        assert.equal(putData.monthlyFixedCostVnd, 3000000);
        assert.equal(putData.updatedBy, 'owner_ops');

        // Confirm audit_logs entry
        const auditRow = rawDb
          .prepare("SELECT action, operator_id FROM audit_logs WHERE action = 'FINANCE_OPERATING_COSTS_UPDATED' LIMIT 1")
          .get() as any;
        assert.ok(auditRow);
        assert.equal(auditRow.operator_id, 'owner_ops');

        // Readback GET /operating-costs
        const getOpsRes = await app.request('/api/v1/analytics/operating-costs', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(getOpsRes.status, 200);
        const getOps = ((await getOpsRes.json()) as any).data;
        assert.equal(getOps.handlingPerOrderVnd, 3000);
        assert.equal(getOps.monthlyAdsBudgetVnd, 1500000);
        assert.equal(getOps.otherDailyCostVnd, 20000);

        // Overview + Cashflow reflect identical prorated 7d calculation:
        // perOrder = (5000+3000)*1 = 8,000; fixed = round((4,500,000*7)/30) = 1,050,000; daily = 20,000*7 = 140,000; total = 1,198,000
        const [ovAfterRes, cfAfterRes] = await Promise.all([
          app.request('/api/v1/analytics/overview?preset=7d', { headers: { Authorization: `Bearer ${adminToken}` } }, env),
          app.request('/api/v1/analytics/cashflow-breakdown?preset=7d', { headers: { Authorization: `Bearer ${adminToken}` } }, env),
        ]);
        assert.equal(ovAfterRes.status, 200);
        assert.equal(cfAfterRes.status, 200);
        const ovAfter = ((await ovAfterRes.json()) as any).data;
        const cfAfter = ((await cfAfterRes.json()) as any).data;
        for (const payload of [ovAfter, cfAfter]) {
          assert.equal(payload.configuredOperatingCosts.periodDays, 7);
          assert.equal(payload.configuredOperatingCosts.activeOrdersCount, 1);
          assert.equal(payload.configuredOperatingCosts.perOrderVnd, 8000);
          assert.equal(payload.configuredOperatingCosts.fixedAllocatedVnd, 1050000);
          assert.equal(payload.configuredOperatingCosts.dailyOtherVnd, 140000);
          assert.equal(payload.configuredOperatingCostsSubtotal, 1198000);
          assert.equal(payload.effectiveOperatingCostsSubtotal, 1198000);
          assert.equal(payload.estimatedNetProfitSubtotal, 200000 - 1198000);
          // Strict 0017 source fields untouched
          assert.equal(payload.operatingCosts, null);
          assert.equal(payload.operatingCostsSubtotal, null);
          assert.equal(payload.actualProfitSubtotal, null);
          assert.equal(payload.netProfit, null);
        }
      } finally {
        rawDb.close();
      }
    });

    it('no-0007 missing-cogs-skus uses idx_order_items_order, resolves mappings, and PUT /sku-costs updates only cost_price without phantom SKUs or stock mutations', async () => {
      const no0007Db = buildProductionNo0007Db();
      try {
        const now = Date.now();
        no0007Db.exec(`
          INSERT INTO shops(id, shop_id, channel, shop_name, auth_status, environment, created_at, updated_at) VALUES
            ('sp_c1', 'sp_c1', 'shopee', 'Shopee C1', 'ACTIVE', 'live', ${now}, ${now}),
            ('tt_c1', 'tt_c1', 'tiktok', 'TikTok C1', 'ACTIVE', 'live', ${now}, ${now});
          INSERT INTO inventory(id, sku, product_name, stock_quantity, reserved_quantity, cost_price, selling_price, updated_at) VALUES
            ('inv_c_mapped', 'MASTER_COST_0', 'Hop dung my pham', 55, 4, 0, 120000, ${now - 10000}),
            ('inv_c_direct', 'SKU_ZERO_COST', 'Chao chong dinh', 32, 2, 0, 220000, ${now - 10000}),
            ('inv_c_priced', 'SKU_HAS_COST', 'Ke de do', 10, 0, 35000, 90000, ${now - 10000});
          INSERT INTO inventory_products(id, sku, variant_name, status, unit_price, cost_price, updated_at) VALUES
            ('ip_mapped', 'MASTER_COST_0', 'Hop dung my pham', 'ACTIVE', 120000, 0, ${now - 10000}),
            ('ip_direct', 'SKU_ZERO_COST', 'Chao chong dinh', 'ACTIVE', 220000, 0, ${now - 10000});
          INSERT INTO sku_channel_mappings(id, tenant_id, master_sku, shop_id, channel, external_item_id, external_sku, auto_sync_stock, ratio, updated_at)
          VALUES ('map_tt_1', 'default', 'MASTER_COST_0', 'tt_c1', 'tiktok', 'item_tt_1', 'EXT_TT_MAPPED', 1, 1, ${now});
          INSERT INTO orders(id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('o_m1', 'tt_c1', 'TT_M1', 'tiktok', 'COMPLETED', 'DA_GIAO_HANG', 240000, 'VND', ${now}, ${now}),
            ('o_m2', 'tt_c1', 'TT_M2', 'tiktok', 'READY_TO_SHIP', 'CHO_DONG_GOI', 120000, 'VND', ${now}, ${now}),
            ('o_d1', 'sp_c1', 'SP_D1', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 220000, 'VND', ${now}, ${now}),
            ('o_p1', 'sp_c1', 'SP_P1', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 90000, 'VND', ${now}, ${now}),
            ('o_u1', 'sp_c1', 'SP_U1', 'shopee', 'READY_TO_SHIP', 'CHO_DONG_GOI', 150000, 'VND', ${now}, ${now});
          INSERT INTO order_items(id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES
            ('oi_m1', 'o_m1', 'TT_M1', 'EXT_TT_MAPPED', 'Hop My Pham TT', 2, 120000, ${now}),
            ('oi_m2', 'o_m2', 'TT_M2', 'EXT_TT_MAPPED', 'Hop My Pham TT', 1, 120000, ${now}),
            ('oi_d1', 'o_d1', 'SP_D1', 'SKU_ZERO_COST', 'Chao SP', 1, 220000, ${now}),
            ('oi_p1', 'o_p1', 'SP_P1', 'SKU_HAS_COST', 'Ke SP', 1, 90000, ${now}),
            ('oi_u1', 'o_u1', 'SP_U1', 'SKU_UNLINKED_EXT', 'Chua lien ket kho', 4, 37500, ${now});
        `);
        no0007Db.exec('ANALYZE;');

        const rawD1 = createD1(no0007Db);
        const capturedSql: string[] = [];
        const wrapStmt = (stmt: any, sql: string): any => ({
          bind(...args: unknown[]) {
            return wrapStmt(stmt.bind(...args), sql);
          },
          first: () => {
            capturedSql.push(sql);
            return stmt.first();
          },
          all: () => {
            capturedSql.push(sql);
            return stmt.all();
          },
          run: () => {
            capturedSql.push(sql);
            return stmt.run();
          },
        });
        const spiedD1: any = {
          prepare: (sql: string) => wrapStmt(rawD1.prepare(sql), sql),
          batch: (rawD1 as any).batch.bind(rawD1),
        };

        const adminToken = await issueToken('ADMIN', ['*'], 'owner_sku_costs');
        const env = { DB: spiedD1, OMIHUB_JWT_SECRET: JWT_SECRET, OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY };

        // 1. Missing COGS list resolves mapping + ranks in-inventory missing SKUs by orderCount DESC
        const missRes = await app.request('/api/v1/analytics/missing-cogs-skus?preset=7d', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(missRes.status, 200);
        const missData = ((await missRes.json()) as any).data;
        assert.equal(missData.summary.totalDistinctSkus, 4);
        assert.equal(missData.summary.missingCostSkusCount, 3);
        assert.equal(missData.summary.inInventoryMissingCount, 2);
        assert.equal(missData.summary.unlinkedOrderSkusCount, 1);
        assert.deepEqual(
          missData.items.map((x: any) => x.targetSku),
          ['MASTER_COST_0', 'SKU_ZERO_COST', 'SKU_UNLINKED_EXT']
        );
        assert.equal(missData.items[0].orderCount, 2);
        assert.equal(missData.items[0].totalQty, 3);
        assert.equal(missData.items[0].inventoryExists, true);
        assert.equal(missData.items[2].inventoryExists, false);

        // Verify EXPLAIN QUERY PLAN on no-0007 DB uses idx_order_items_order with zero SCAN oi / AUTOMATIC
        const missSql = capturedSql.find((q) => q.includes('WITH scoped_orders AS MATERIALIZED'));
        assert.ok(missSql);
        const bindCount = (missSql.match(/\?/g) || []).length;
        const planText = no0007Db
          .prepare(`EXPLAIN QUERY PLAN ${missSql}`)
          .all(...Array(bindCount).fill(1))
          .map((r: any) => String(r.detail || ''))
          .join(' | ');
        assert.match(planText, /idx_order_items_order/i, `no-0007 missing-cogs plan: ${planText}`);
        assert.doesNotMatch(planText, /SCAN oi\b/i, `Must NOT scan order_items: ${planText}`);
        assert.doesNotMatch(planText, /AUTOMATIC/i, `Must NOT trigger AUTOMATIC partial index: ${planText}`);

        // 2. Batch update cost_price via PUT /sku-costs (includes 1 phantom SKU to verify no phantom creation)
        const putSkuRes = await app.request('/api/v1/analytics/sku-costs', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: [
              { sku: 'master_cost_0', costPrice: 40000 },
              { sku: 'SKU_ZERO_COST', costPrice: 110000 },
              { sku: 'SKU_UNLINKED_EXT', costPrice: 15000 },
            ],
          }),
        }, env);
        assert.equal(putSkuRes.status, 200);
        const putSkuData = ((await putSkuRes.json()) as any).data;
        assert.equal(putSkuData.updatedCount, 2);
        assert.deepEqual(putSkuData.skippedNotInInventory, ['SKU_UNLINKED_EXT']);

        // Stock/reserved MUST stay intact; phantom SKU MUST NOT exist; cost_price synced to inventory & inventory_products
        const invCount = (no0007Db.prepare('SELECT COUNT(*) AS cnt FROM inventory').get() as any).cnt;
        assert.equal(invCount, 3, 'PUT /sku-costs must never insert phantom inventory SKUs');
        const invMapped = no0007Db
          .prepare("SELECT cost_price, stock_quantity, reserved_quantity FROM inventory WHERE sku = 'MASTER_COST_0'")
          .get() as any;
        assert.equal(invMapped.cost_price, 40000);
        assert.equal(invMapped.stock_quantity, 55);
        assert.equal(invMapped.reserved_quantity, 4);
        const ipMapped = no0007Db
          .prepare("SELECT cost_price FROM inventory_products WHERE sku = 'MASTER_COST_0'")
          .get() as any;
        assert.equal(ipMapped.cost_price, 40000);

        // 3. Re-querying missing-cogs-skus & overview reflects newly saved catalog COGS immediately
        const missAfter = ((await (await app.request('/api/v1/analytics/missing-cogs-skus?preset=7d', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env)).json()) as any).data;
        assert.equal(missAfter.summary.missingCostSkusCount, 1);
        assert.equal(missAfter.summary.inInventoryMissingCount, 0);
        assert.deepEqual(missAfter.items.map((x: any) => x.targetSku), ['SKU_UNLINKED_EXT']);

        const ovRes = await app.request('/api/v1/analytics/overview?preset=7d', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(ovRes.status, 200);
        const ovData = ((await ovRes.json()) as any).data;
        // 3*40,000 + 1*110,000 + 1*35,000 = 265,000 across 4 of 5 orders
        assert.equal(ovData.catalogCogsSubtotal, 265000);
        assert.equal(ovData.catalogCogsCount, 4);
        assert.equal(ovData.missingCatalogCogsCount, 1);
      } finally {
        no0007Db.close();
      }
    });

    it('Finance Slice 2 (DH-3B): records pre-settlement 14-field breakdown without 0017 trigger collisions, computes catalog COGS + ops + combined breakdown, upgrades on settlement, and backfills existing unsettled estimates', async () => {
      const rawDb = buildTestDb();
      try {
        const now = Date.now();
        const encKey = await encryptSecret('sp_s2_key_secret_123', MASTER_KEY);
        const encTok = await encryptSecret('sp_s2_tok_secret_456', MASTER_KEY);
        const encRef = await encryptSecret('sp_s2_ref_secret_789', MASTER_KEY);
        const opCfgJson = JSON.stringify({
          packagingPerOrderVnd: 3000,
          handlingPerOrderVnd: 2000,
          monthlyFixedCostVnd: 0,
          monthlyAdsBudgetVnd: 0,
          otherDailyCostVnd: 0,
        }).replace(/'/g, "''");

        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, environment, partner_id, partner_key, access_token, refresh_token, token_expire_at, created_at, updated_at) VALUES
            ('shop_sp_s2', 'shop_sp_s2', 'shopee', 'Shopee Slice 2', 'ACTIVE', 'live', '123456', '${encKey}', '${encTok}', '${encRef}', ${now + 86400000}, ${now}, ${now});
          INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at) VALUES
            ('inv_s2_a', 'SKU_S2_A', NULL, 'San pham S2 A', 'A1', 50, 0, 5, 40000, 90000, ${now}),
            ('inv_s2_b', 'SKU_S2_B', NULL, 'San pham S2 B', 'A2', 50, 0, 5, 15000, 60000, ${now});
          INSERT INTO sku_channel_mappings (id, tenant_id, master_sku, shop_id, channel, external_item_id, external_sku, auto_sync_stock, ratio, updated_at) VALUES
            ('map_s2_b', 'default', 'SKU_S2_B', 'shop_sp_s2', 'shopee', 'item_s2_b', 'EXT_S2_B_2X', 1, 2, ${now});
          INSERT INTO system_auth_settings (key, value, updated_at) VALUES
            ('finance_operating_costs_config_v1', '${opCfgJson}', ${now});
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_s2_1', 'shop_sp_s2', 'SP_S2_EST_1', 'shopee', 'IN_TRANSIT', 'DA_GUI_HANG', 180000, 'VND', ${now - 60_000}, ${now - 60_000}),
            ('ord_s2_2', 'shop_sp_s2', 'SP_S2_BACKFILL', 'shopee', 'READY_TO_SHIP', 'CHO_DONG_GOI', 120000, 'VND', ${now - 50_000}, ${now - 50_000});
          INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES
            ('oi_s2_1', 'ord_s2_1', 'SP_S2_EST_1', 'SKU_S2_A', 'San pham S2 A', 2, 90000, ${now - 60_000}),
            ('oi_s2_2', 'ord_s2_2', 'SP_S2_BACKFILL', 'EXT_S2_B_2X', 'Combo 2x S2 B', 1, 120000, ${now - 50_000});
        `);
        const d1 = createD1(rawDb);
        const analyticsSvc = new AnalyticsService();

        // Pre-seed legacy SELLER_ESTIMATE observation WITHOUT est_breakdown_v1: in order_financials to test backfill
        await analyticsSvc.recordSourceFinanceObservation(d1, {
          channel: 'shopee',
          shopId: 'shop_sp_s2',
          orderSn: 'SP_S2_BACKFILL',
          observationKind: 'SELLER_ESTIMATE',
          sourceEventId: 'shopee_est_SP_S2_BACKFILL_r0',
          sourceDigest: 'e'.repeat(64),
          sourceRef: 'shopee_estimate:SP_S2_BACKFILL',
          amountVnd: 102000,
          observedAt: now - 5_000,
          expectedRevision: 0,
          scopeShopIds: ['shop_sp_s2'],
        });

        const mockFetcher: typeof fetch = async (url) => {
          const u = new URL(url.toString());
          if (u.pathname.includes('/api/v2/payment/get_escrow_list')) {
            return new Response(JSON.stringify({ error: '', response: { more: false, escrow_list: [] } }), { status: 200 });
          }
          if (u.pathname.includes('/api/v2/payment/get_escrow_detail')) {
            const sn = u.searchParams.get('order_sn') || '';
            if (sn === 'SP_S2_EST_1') {
              return new Response(JSON.stringify({
                error: '',
                response: {
                  order_income: {
                    escrow_amount: 145000,
                    buyer_total_amount: 165000,
                    commission_fee: 8000,
                    service_fee: 7000,
                    seller_transaction_fee: 5000,
                    order_ams_commission_fee: 2000,
                    withholding_vat_tax: 1500,
                    withholding_pit_tax: 750,
                    final_shipping_fee: -1000,
                    voucher_from_seller: 5000,
                    voucher_from_shopee: 10000,
                    seller_discount: 4000,
                    reverse_shipping_fee: 500,
                    seller_coin_cash_back: 250,
                  },
                },
              }), { status: 200 });
            }
            if (sn === 'SP_S2_BACKFILL') {
              return new Response(JSON.stringify({
                error: '',
                response: {
                  order_income: {
                    escrow_amount: 102000,
                    buyer_total_amount: 120000,
                    commission_fee: 6000,
                    service_fee: 4000,
                    seller_transaction_fee: 2000,
                  },
                },
              }), { status: 200 });
            }
          }
          return new Response(JSON.stringify({ error: '', response: {} }), { status: 200 });
        };

        const finSvc = new FinanceSyncService({
          analyticsService: analyticsSvc,
          shopeeConnector: new ShopeeConnector(mockFetcher),
          credentialsService: new ShopCredentialsService(MASTER_KEY),
        });

        const syncRes = await finSvc.syncShopFinance(d1, {
          shopId: 'shop_sp_s2',
          channel: 'shopee',
          preset: '7d',
          limit: 20,
          skipExistingSettled: true,
          skipPermissionProbe: true,
          includePendingEstimates: true,
          scopeShopIds: ['shop_sp_s2'],
        });
        assert.equal(syncRes.syncedCount, 0);
        assert.equal(syncRes.estimatedSyncedCount, 2, 'Both new estimate & legacy SELLER_ESTIMATE row missing est_breakdown_v1 must be populated');

        const rawEstRow = rawDb
          .prepare('SELECT finance_revision, actual_income_vnd, fixed_fee, source_ref FROM order_financials WHERE shop_id = ? AND order_sn = ?')
          .get('shop_sp_s2', 'SP_S2_EST_1') as any;
        assert.equal(rawEstRow.finance_revision, 0);
        assert.equal(rawEstRow.actual_income_vnd, null);
        assert.equal(rawEstRow.fixed_fee, -8000);
        assert.ok(String(rawEstRow.source_ref || '').startsWith('est_breakdown_v1:'));

        const reUpdate = await analyticsSvc.recordEstimatedOrderBreakdown(d1, {
          channel: 'shopee',
          shopId: 'shop_sp_s2',
          orderSn: 'SP_S2_EST_1',
          estimatedIncomeVnd: 145000,
          details: { fixedFee: -8000, serviceFee: -7000, paymentFee: -5000, affiliateFee: -2000, vat: -1500, pit: -750, taxWithheld: -2250, shipping: -1000, shopVoucher: -5000, platformVoucher: 10000, productDiscount: -4000, otherFees: -750, totalFees: -26000 },
          observedAt: now + 1000,
          scopeShopIds: ['shop_sp_s2'],
        });
        assert.equal(reUpdate.updated, true, 'Updating unsettled row at finance_revision=0 must succeed without 0017 trigger abort');

        const adminToken = await issueToken('ADMIN', ['*'], 'adm_s2');
        const env = { DB: d1, OMIHUB_JWT_SECRET: JWT_SECRET, OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY };

        const cfAllRes = await app.request('/api/v1/analytics/cashflow-breakdown?preset=7d&shopId=shop_sp_s2&tab=ALL', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(cfAllRes.status, 200);
        const cfAll = ((await cfAllRes.json()) as any).data;
        assert.equal(cfAll.sourceBreakdown.fixedFee.subtotal, null);
        assert.equal(cfAll.sourceBreakdown.fixedFee.knownOrders, 0);
        assert.equal(cfAll.estimatedBreakdown.fixedFee.subtotal, -14000);
        assert.equal(cfAll.estimatedBreakdown.fixedFee.knownOrders, 2);
        assert.equal(cfAll.combinedBreakdown.fixedFee.subtotal, -14000);
        assert.equal(cfAll.combinedBreakdown.fixedFee.settledOrders, 0);
        assert.equal(cfAll.combinedBreakdown.fixedFee.estimatedOrders, 2);

        const cfSettledRes = await app.request('/api/v1/analytics/cashflow-breakdown?preset=7d&shopId=shop_sp_s2&tab=SETTLED', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(cfSettledRes.status, 200);
        const cfSettled = ((await cfSettledRes.json()) as any).data;
        assert.equal(cfSettled.totalOrders, 0);
        assert.equal(cfSettled.combinedBreakdown.fixedFee.subtotal, null);

        const detRes = await app.request('/api/v1/analytics/order-finance-detail?channel=shopee&shopId=shop_sp_s2&orderSn=SP_S2_EST_1', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(detRes.status, 200);
        const det = ((await detRes.json()) as any).data;
        assert.equal(det.actualIncome, null);
        assert.equal(det.cogsSnapshot, null);
        assert.equal(det.netProfit, null);
        assert.equal(det.estimatedIncome, 145000);
        assert.equal(det.estimatedDetails.fixedFee, -8000);
        assert.equal(det.estimatedDetails.serviceFee, -7000);
        assert.equal(det.estimatedDetails.totalFees, -26000);
        assert.equal(det.estimatedDetails.platformVoucher, 10000);
        assert.equal(det.catalogCogs.source, 'CATALOG');
        assert.equal(det.catalogCogs.amountVnd, 80000);
        assert.equal(det.catalogCogs.components.length, 1);
        assert.equal(det.configuredOperatingCost.totalPerOrderVnd, 5000);
        assert.equal(det.effectiveCogs, 80000);
        assert.equal(det.effectiveOperatingCost, 5000);
        assert.equal(det.effectiveEstimatedProfit, 60000);

        // Upgrade SP_S2_EST_1 cleanly via INITIAL_SETTLEMENT
        const settleRes = await analyticsSvc.recordSourceSettlementEvent(d1, {
          channel: 'shopee',
          shopId: 'shop_sp_s2',
          orderSn: 'SP_S2_EST_1',
          sourceEventId: 'ev_s2_init_1',
          sourceDigest: 'f'.repeat(64),
          sourceRef: 'shopee_payout:SP_S2_EST_1',
          eventKind: 'INITIAL_SETTLEMENT',
          amountVnd: 145000,
          occurredAt: now + 2000,
          expectedRevision: 0,
          scopeShopIds: ['shop_sp_s2'],
          details: { fixedFee: -8000, serviceFee: -7000, totalFees: -15000 },
        });
        assert.equal(settleRes.applied, true);

        const afterSettleSkip = await analyticsSvc.recordEstimatedOrderBreakdown(d1, {
          channel: 'shopee',
          shopId: 'shop_sp_s2',
          orderSn: 'SP_S2_EST_1',
          estimatedIncomeVnd: 145000,
          details: { fixedFee: -8000 },
          observedAt: now + 3000,
          scopeShopIds: ['shop_sp_s2'],
        });
        assert.equal(afterSettleSkip.updated, false, 'Settled order (finance_revision>0) must skip before INSERT without trigger abort');

        const detSettled = ((await (await app.request('/api/v1/analytics/order-finance-detail?channel=shopee&shopId=shop_sp_s2&orderSn=SP_S2_EST_1', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env)).json()) as any).data;
        assert.equal(detSettled.actualIncome, 145000);
        assert.equal(detSettled.details.fixedFee, -8000);
        assert.equal(detSettled.estimatedDetails, null);

        const cfMixed = ((await (await app.request('/api/v1/analytics/cashflow-breakdown?preset=7d&shopId=shop_sp_s2&tab=ALL', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env)).json()) as any).data;
        assert.equal(cfMixed.sourceBreakdown.fixedFee.subtotal, -8000);
        assert.equal(cfMixed.sourceBreakdown.fixedFee.knownOrders, 1);
        assert.equal(cfMixed.estimatedBreakdown.fixedFee.subtotal, -6000);
        assert.equal(cfMixed.estimatedBreakdown.fixedFee.knownOrders, 1);
        assert.equal(cfMixed.combinedBreakdown.fixedFee.subtotal, -14000);
        assert.equal(cfMixed.combinedBreakdown.fixedFee.settledOrders, 1);
        assert.equal(cfMixed.combinedBreakdown.fixedFee.estimatedOrders, 1);
      } finally {
        rawDb.close();
      }
    });

    it('Slice 1 Report Parity: separates Shopee pureTotalFees/purePlatformFees from tax/shipping, excludes cancelled from activeGmv, and resolves multi-component combo recipes', async () => {
      const rawDb = buildTestDb();
      try {
        const now = Date.now();
        const encKey = await encryptSecret('sp_s1_key_secret_123', MASTER_KEY);
        const encTok = await encryptSecret('sp_s1_tok_secret_456', MASTER_KEY);
        const encRef = await encryptSecret('sp_s1_ref_secret_789', MASTER_KEY);
        rawDb.exec(`
          INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, environment, partner_id, partner_key, access_token, refresh_token, token_expire_at, created_at, updated_at) VALUES
            ('sh_s1_sp', 'shop_s1_sp', 'shopee', 'Shopee S1', 'ACTIVE', 'live', '2001001', '${encKey}', '${encTok}', '${encRef}', ${now + 86400000}, ${now}, ${now});
          INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at) VALUES
            ('inv_s1_a', 'COMP_A', NULL, 'Loi loc A', 'A1', 50, 0, 5, 10000, 30000, ${now}),
            ('inv_s1_b', 'COMP_B', NULL, 'Loi loc B', 'A2', 50, 0, 5, 15000, 40000, ${now}),
            ('inv_s1_c', 'COMP_C_NOCOST', NULL, 'Phu kien chua gia von', 'A3', 50, 0, 5, 0, 20000, ${now});
          INSERT INTO inventory_catalog_variants (channel, shop_id, item_id, variant_id, content_json, changed_at, last_seen_revision, retired_at) VALUES
            ('shopee', 'shop_s1_sp', 'combo_item_1', 'v_combo_1', '{"externalSku":"COMBO_EXT_1"}', ${now}, 1, NULL),
            ('shopee', 'shop_s1_sp', 'combo_item_2', 'v_combo_2', '{"externalSku":"COMBO_MISSING"}', ${now}, 1, NULL);
          INSERT INTO inventory_variant_recipe_versions (id, channel, shop_id, item_id, variant_id, version, operation_id, created_by, created_at) VALUES
            ('rv_1', 'shopee', 'shop_s1_sp', 'combo_item_1', 'v_combo_1', 1, 'op_rv_1', 'adm', ${now}),
            ('rv_2', 'shopee', 'shop_s1_sp', 'combo_item_2', 'v_combo_2', 1, 'op_rv_2', 'adm', ${now});
          INSERT INTO inventory_active_recipe_versions (channel, shop_id, item_id, variant_id, recipe_version_id) VALUES
            ('shopee', 'shop_s1_sp', 'combo_item_1', 'v_combo_1', 'rv_1'),
            ('shopee', 'shop_s1_sp', 'combo_item_2', 'v_combo_2', 'rv_2');
          INSERT INTO inventory_variant_recipe_components (recipe_version_id, master_sku, quantity) VALUES
            ('rv_1', 'COMP_A', 2),
            ('rv_1', 'COMP_B', 1),
            ('rv_2', 'COMP_A', 1),
            ('rv_2', 'COMP_C_NOCOST', 1);
          INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES
            ('ord_s1_1', 'shop_s1_sp', 'SP_S1_SETTLED', 'shopee', 'COMPLETED', 'DA_GIAO', 120000, 'VND', ${now - 90_000}, ${now - 90_000}),
            ('ord_s1_2', 'shop_s1_sp', 'SP_S1_EST', 'shopee', 'IN_TRANSIT', 'DA_GUI_HANG', 80000, 'VND', ${now - 60_000}, ${now - 60_000}),
            ('ord_s1_3', 'shop_s1_sp', 'SP_S1_CANCEL', 'shopee', 'CANCELLED', 'HUY', 500000, 'VND', ${now - 30_000}, ${now - 30_000});
          INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES
            ('oi_s1_1', 'ord_s1_1', 'SP_S1_SETTLED', 'COMBO_EXT_1', 'Combo Bo 2+1', 1, 120000, ${now - 90_000}),
            ('oi_s1_2', 'ord_s1_2', 'SP_S1_EST', 'COMBO_MISSING', 'Combo Thieu Von', 1, 80000, ${now - 60_000}),
            ('oi_s1_3', 'ord_s1_3', 'SP_S1_CANCEL', 'COMP_A', 'Don huy', 5, 100000, ${now - 30_000});
        `);
        const d1Compat = createD1(rawDb);
        const analyticsSvc = new AnalyticsService();

        // Pre-seed SP_S1_SETTLED with legacy double-counted source_total_fees_vnd (-17500 = fees -15000 + tax -1500 + ship -1000)
        await analyticsSvc.recordSourceSettlementEvent(d1Compat, {
          channel: 'shopee',
          shopId: 'shop_s1_sp',
          orderSn: 'SP_S1_SETTLED',
          sourceEventId: 'ev_s1_legacy_1',
          sourceDigest: 'd'.repeat(64),
          sourceRef: 'shopee_payout:SP_S1_SETTLED',
          eventKind: 'INITIAL_SETTLEMENT',
          amountVnd: 102500,
          occurredAt: now - 10_000,
          expectedRevision: 0,
          scopeShopIds: ['shop_s1_sp'],
          details: { fixedFee: -6000, serviceFee: -5000, paymentFee: -4000, vat: -1000, pit: -500, taxWithheld: -1500, shipping: -1000, totalFees: -17500 },
        });

        // Sync SP_S1_EST via Shopee escrow breakdown — extractShopeeEscrowBreakdown must separate tax & shipping out of totalFees
        const mockFetcher: typeof fetch = async (url) => {
          const u = new URL(url.toString());
          if (u.pathname.includes('/api/v2/payment/get_escrow_list')) {
            return new Response(JSON.stringify({ error: '', response: { more: false, escrow_list: [] } }), { status: 200 });
          }
          if (u.pathname.includes('/api/v2/payment/get_escrow_detail')) {
            return new Response(JSON.stringify({
              error: '',
              response: {
                order_income: {
                  escrow_amount: 64000,
                  buyer_total_amount: 80000,
                  commission_fee: 4000,
                  service_fee: 3000,
                  seller_transaction_fee: 2000,
                  withholding_vat_tax: 800,
                  withholding_pit_tax: 400,
                  final_shipping_fee: -1000,
                },
              },
            }), { status: 200 });
          }
          return new Response(JSON.stringify({ error: '', response: {} }), { status: 200 });
        };

        const finSvc = new FinanceSyncService({
          analyticsService: analyticsSvc,
          shopeeConnector: new ShopeeConnector(mockFetcher),
          credentialsService: new ShopCredentialsService(MASTER_KEY),
        });
        const syncRes = await finSvc.syncShopFinance(d1Compat, {
          shopId: 'shop_s1_sp',
          channel: 'shopee',
          preset: '7d',
          limit: 20,
          skipExistingSettled: true,
          skipPermissionProbe: true,
          includePendingEstimates: true,
          scopeShopIds: ['shop_s1_sp'],
        });
        assert.equal(syncRes.estimatedSyncedCount, 1);

        const adminToken = await issueToken('ADMIN', ['*'], 'adm_s1');
        const env = { DB: d1Compat, OMIHUB_JWT_SECRET: JWT_SECRET, OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY };

        const ovRes = await app.request('/api/v1/analytics/overview?preset=7d&shopId=shop_s1_sp&tab=ALL', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(ovRes.status, 200);
        const ov = ((await ovRes.json()) as any).data;
        assert.equal(ov.netRevenue, null);
        assert.equal(ov.totalGmv, 700000);
        assert.equal(ov.activeGmv, 200000, 'activeGmv must exclude cancelled order (500,000)');
        assert.equal(ov.cancelledGmv, 500000);
        assert.equal(ov.soldOrdersCount, 2);
        assert.equal(ov.cancelledOrders, 1);
        assert.equal(ov.catalogCogsSubtotal, 35000, 'Combo 2x10,000 + 1x15,000 must resolve 35,000');
        assert.equal(ov.catalogCogsCount, 1);
        assert.equal(ov.estimatedNetProfitSubtotal, 67500, 'Settled income 102,500 - Combo COGS 35,000');
        assert.equal(ov.estimatedNetProfitMissingCogsIncomeSubtotal, 64000, 'Unresolved combo income (64,000) reported transparently');
        assert.equal(ov.estimatedNetProfitMissingCogsCount, 1);

        const cfRes = await app.request('/api/v1/analytics/cashflow-breakdown?preset=7d&shopId=shop_s1_sp&tab=ALL', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(cfRes.status, 200);
        const cf = ((await cfRes.json()) as any).data;
        assert.equal(cf.activeGmv, 200000);
        assert.equal(cf.purePlatformFees.settledSubtotal, -15000, 'Legacy settled totalFees (-17500) must normalize to pure fees (-15000)');
        assert.equal(cf.purePlatformFees.estimatedSubtotal, -9000, 'Fresh Shopee estimate totalFees (-9000) must exclude tax (-1200) and shipping (-1000)');
        assert.equal(cf.purePlatformFees.subtotal, -24000);
        assert.equal(cf.estimatedBreakdown.taxWithheld.subtotal, -1200);
        assert.equal(cf.estimatedBreakdown.shipping.subtotal, -1000);

        const detSettled = ((await (await app.request('/api/v1/analytics/order-finance-detail?channel=shopee&shopId=shop_s1_sp&orderSn=SP_S1_SETTLED', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env)).json()) as any).data;
        assert.equal(detSettled.pureTotalFees, -15000);
        assert.equal(detSettled.catalogCogs.amountVnd, 35000);
        assert.equal(detSettled.catalogCogs.components.length, 2);

        const detEst = ((await (await app.request('/api/v1/analytics/order-finance-detail?channel=shopee&shopId=shop_s1_sp&orderSn=SP_S1_EST', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env)).json()) as any).data;
        assert.equal(detEst.estimatedDetails.totalFees, -9000, 'extractShopeeEscrowBreakdown must keep pure fees (-9000)');
        assert.equal(detEst.pureTotalFees, -9000);

        const missRes = await app.request('/api/v1/analytics/missing-cogs-skus?preset=7d&shopId=shop_s1_sp', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }, env);
        assert.equal(missRes.status, 200);
        const miss = ((await missRes.json()) as any).data;
        const missingSkus = (miss.items || []).map((x: any) => x.targetSku);
        assert.ok(missingSkus.includes('COMP_C_NOCOST'), 'Missing combo component physical SKU COMP_C_NOCOST must surface');
        assert.equal(missingSkus.includes('COMBO_EXT_1'), false, 'Fully costed combo must NOT appear in missing-cogs list');
        assert.equal(missingSkus.includes('COMBO_MISSING'), false, 'Partially costed combo must expand to missing component SKU');
      } finally {
        rawDb.close();
      }
    });

    it('Self-heals reportInFlight & inFlight when an earlier request promise ends or rejects with Cloudflare cross-request resolution error', async () => {
      const rawDb = buildTestDb();
      try {
        const d1Compat = createD1(rawDb);
        const svc = new AnalyticsService(0);
        const now = Date.now();
        const ovKey = (svc as any).buildReportCacheKey('sales_overview', { preset: 'today', from: '2026-12-02', to: '2026-12-02' }, { scopeShopIds: null }, 'ALL');
        const cfKey = (svc as any).buildReportCacheKey('cashflow_breakdown', { preset: 'today', from: '2026-12-02', to: '2026-12-02' }, { scopeShopIds: null }, 'ALL');
        const deadPromise = Promise.reject(new Error('This promise was created by a request that has since ended, so it can never settle.'));
        deadPromise.catch(() => {});
        // Inject dead promise matching exact cache key built internally via deterministic now
        const fixedNow = now;
        const origKey = (svc as any).buildReportCacheKey('sales_overview', {
          preset: 'today',
          from: new Date(fixedNow + 7 * 3600_000).toISOString().slice(0, 10),
          to: new Date(fixedNow + 7 * 3600_000).toISOString().slice(0, 10),
        }, { scopeShopIds: null }, 'ALL');
        const origCfKey = (svc as any).buildReportCacheKey('cashflow_breakdown', {
          preset: 'today',
          from: new Date(fixedNow + 7 * 3600_000).toISOString().slice(0, 10),
          to: new Date(fixedNow + 7 * 3600_000).toISOString().slice(0, 10),
        }, { scopeShopIds: null }, 'ALL');
        void ovKey; void cfKey;
        (svc as any).reportInFlight.set(origKey, { promise: deadPromise, createdAt: fixedNow });
        (svc as any).reportInFlight.set(origCfKey, { promise: deadPromise, createdAt: fixedNow });

        const ov = await svc.getSalesOverview(d1Compat, { preset: 'today', tab: 'ALL', scopeShopIds: null, now: fixedNow });
        assert.equal(ov.totalOrders, 0);
        assert.equal((svc as any).reportInFlight.has(origKey), false);

        const cf = await svc.getCashflowBreakdown(d1Compat, { preset: 'today', tab: 'ALL', scopeShopIds: null, now: fixedNow });
        assert.equal(cf.totalOrders, 0);
        assert.equal((svc as any).reportInFlight.has(origCfKey), false);

        // Also verify stale > 15s entry in reportInFlight is evicted without awaiting
        const neverSettles = new Promise(() => {});
        (svc as any).reportInFlight.set(origKey, { promise: neverSettles, createdAt: fixedNow - 20_000 });
        (svc as any).reportCache.clear();
        const ov2 = await svc.getSalesOverview(d1Compat, { preset: 'today', tab: 'ALL', scopeShopIds: null, now: fixedNow });
        assert.equal(ov2.totalOrders, 0);

        // Also verify getDashboardStats recovers from poisoned inFlight promise
        const statsKey = svc.buildCacheKey('all');
        (svc as any).inFlight.set(statsKey, { promise: deadPromise, createdAt: Date.now() });
        const stats = await svc.getDashboardStats(d1Compat);
        assert.equal(stats.todayOrders, 0);
        assert.equal((svc as any).inFlight.has(statsKey), false);
      } finally {
        rawDb.close();
      }
    });

    it('Slice 2: Lazada multi-line settlement grouping + unpaid pre-settlement estimate + CronReconciler Lazada auto-finance + Shopee multi-page pagination', async () => {
      const rawDb = buildTestDb('0017_finance_evidence_and_events.sql');
      try {
        const now = Date.now();
        const encryptedKey = await encryptSecret('lzd_sp_secret_slice2', MASTER_KEY);
        const encryptedToken = await encryptSecret('lzd_sp_token_slice2', MASTER_KEY);
        const encryptedRefresh = await encryptSecret('lzd_sp_refresh_slice2', MASTER_KEY);
        rawDb.exec([
          "INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, environment, partner_id, partner_key, access_token, refresh_token, token_expire_at, created_at, updated_at) VALUES",
          "('shop_lzd_s2', '200166591213', 'lazada', 'Lazada Live S2', 'ACTIVE', 'live', '135731', '" + encryptedKey + "', '" + encryptedToken + "', '" + encryptedRefresh + "', " + (now + 86400000) + ", " + now + ", " + now + "),",
          "('shop_sp_s2', '166563639', 'shopee', 'Shopee Live S2', 'ACTIVE', 'live', '2034635', '" + encryptedKey + "', '" + encryptedToken + "', '" + encryptedRefresh + "', " + (now + 86400000) + ", " + now + ", " + now + ");",
          "INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES",
          "('ord_lzd_paid', '200166591213', '534527179408256', 'lazada', 'COMPLETED', 'DA_GIAO_HANG', 33000, 'VND', " + (now - 86400000) + ", " + (now - 3600000) + "),",
          "('ord_lzd_unpaid', '200166591213', '534696529344798', 'lazada', 'DELIVERED', 'DANG_GIAO', 90000, 'VND', " + (now - 3600000) + ", " + (now - 1000) + ");"
        ].join('\n'));
        const d1 = createD1(rawDb);
        const { bucket } = createR2();
        const credService = new ShopCredentialsService(MASTER_KEY);
        const shopeePages: Array<string> = [];

        const mockLzdFetcher: typeof fetch = async (url) => {
          const u = url.toString();
          if (u.includes('/orders/get')) {
            return new Response(JSON.stringify({ code: '0', data: { countTotal: 0, orders: [] } }), { status: 200 });
          }
          if (u.includes('/finance/transaction/details/get')) {
            if (u.includes('trade_order_id=534696529344798')) {
              return new Response(
                JSON.stringify({
                  code: '0',
                  data: [
                    { order_no: '534696529344798', transaction_number: 'TX_UNPAID_1', fee_type: '13', transaction_type: 'Orders-Sales', fee_name: 'Item Price Credit', amount: '90,000.00', paid_status: 'unpaid', transaction_date: '02 Dec 2026' },
                    { order_no: '534696529344798', transaction_number: 'TX_UNPAID_1', fee_type: '16', transaction_type: 'Orders-Lazada Fees', fee_name: 'Commission', amount: '-9,720.00', paid_status: 'unpaid', VAT_in_amount: '720.00', transaction_date: '02 Dec 2026' },
                    { order_no: '534696529344798', transaction_number: 'TX_UNPAID_1', fee_type: '3', transaction_type: 'Orders-Lazada Fees', fee_name: 'Payment Fee', amount: '-5,276.00', paid_status: 'unpaid', VAT_in_amount: '391.00', transaction_date: '02 Dec 2026' },
                    { order_no: '534696529344798', transaction_number: 'TX_UNPAID_TAX', fee_type: '5250', transaction_type: 'Orders-Withholding Taxes', fee_name: 'Withholding tax - VAT', amount: '-900.00', paid_status: 'unpaid', transaction_date: '02 Dec 2026' },
                    { order_no: '534696529344798', transaction_number: 'TX_UNPAID_TAX', fee_type: '5252', transaction_type: 'Orders-Withholding Taxes', fee_name: 'Withholding tax - PIT', amount: '-450.00', paid_status: 'unpaid', transaction_date: '02 Dec 2026' },
                  ],
                }),
                { status: 200 }
              );
            }
            return new Response(
              JSON.stringify({
                code: '0',
                data: [
                  { order_no: '534527179408256', transaction_number: '534527179508256', fee_type: '16', transaction_type: 'Orders-Lazada Fees', fee_name: 'Commission', amount: '-3,564.00', paid_status: 'paid', VAT_in_amount: '264.00', statement: '01 Dec 2026 - 01 Dec 2026', transaction_date: '01 Dec 2026' },
                  { order_no: '534527179408256', transaction_number: '534527179508256', fee_type: '3', transaction_type: 'Orders-Lazada Fees', fee_name: 'Payment Fee', amount: '-2,550.00', paid_status: 'paid', VAT_in_amount: '189.00', statement: '01 Dec 2026 - 01 Dec 2026', transaction_date: '01 Dec 2026' },
                  { order_no: '534527179408256', transaction_number: '534527179508256', fee_type: '13', transaction_type: 'Orders-Sales', fee_name: 'Item Price Credit', amount: '33,000.00', paid_status: 'paid', VAT_in_amount: '0.00', statement: '01 Dec 2026 - 01 Dec 2026', transaction_date: '01 Dec 2026' },
                  { order_no: '534527179408256', transaction_number: '3439370291213', fee_type: '5250', transaction_type: 'Orders-Withholding Taxes', fee_name: 'Withholding tax - VAT', amount: '-330.00', paid_status: 'paid', statement: '01 Dec 2026 - 01 Dec 2026', transaction_date: '01 Dec 2026' },
                  { order_no: '534527179408256', transaction_number: '3439370291213', fee_type: '5252', transaction_type: 'Orders-Withholding Taxes', fee_name: 'Withholding tax - PIT', amount: '-165.00', paid_status: 'paid', statement: '01 Dec 2026 - 01 Dec 2026', transaction_date: '01 Dec 2026' },
                ],
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ code: '0', data: [] }), { status: 200 });
        };

        const mockShopeeFetcher: typeof fetch = async (url) => {
          const u = new URL(url.toString());
          if (u.pathname.includes('/api/v2/order/get_order_list')) {
            const cur = u.searchParams.get('cursor') || '';
            shopeePages.push(cur || 'page1');
            if (!cur) {
              return new Response(JSON.stringify({ error: '', response: { more: true, next_cursor: 'p2', order_list: [{ order_sn: 'SP_PAGE_1' }] } }), { status: 200 });
            }
            return new Response(JSON.stringify({ error: '', response: { more: false, next_cursor: '', order_list: [{ order_sn: 'SP_PAGE_2' }] } }), { status: 200 });
          }
          if (u.pathname.includes('/api/v2/order/get_order_detail')) {
            const sns = (u.searchParams.get('order_sn_list') || '').split(',').filter(Boolean);
            return new Response(
              JSON.stringify({
                error: '',
                response: {
                  order_list: sns.map((sn) => ({
                    order_sn: sn,
                    order_status: 'READY_TO_SHIP',
                    currency: 'VND',
                    total_amount: 120000,
                    create_time: Math.floor(now / 1000) - 60,
                    update_time: Math.floor(now / 1000) - 30,
                    item_list: [],
                  })),
                },
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ error: '', response: { more: false, escrow_list: [], order_income: { escrow_amount: 100000, commission_fee: 10000, buyer_total_amount: 120000 } } }), { status: 200 });
        };

        const analyticsSvc = new AnalyticsService();
        const shopeeConn = new ShopeeConnector(mockShopeeFetcher);
        const lazadaConn = new LazadaOmsConnector(mockLzdFetcher);
        const finSvc = new FinanceSyncService({
          analyticsService: analyticsSvc,
          shopeeConnector: shopeeConn,
          lazadaConnector: lazadaConn,
          credentialsService: credService,
        });
        const registry = new ConnectorRegistry();
        registry.register(shopeeConn);
        registry.register(lazadaConn);

        const cron = new CronReconcilerService();
        const cronReport = await cron.runCycle({
          db: d1,
          bucket,
          registry,
          masterEncryptionKey: MASTER_KEY,
          financeSyncService: finSvc,
          credentialsService: credService,
        });
        assert.equal(cronReport.errorCount, 0);
        assert.deepEqual(shopeePages, ['page1', 'p2'], 'CronReconciler must follow Shopee cursor pagination when more=true');
        assert.ok(rawDb.prepare("SELECT order_sn FROM orders WHERE order_sn = 'SP_PAGE_1'").get());
        assert.ok(rawDb.prepare("SELECT order_sn FROM orders WHERE order_sn = 'SP_PAGE_2'").get());

        const lzdOutcome = cronReport.outcomes.find((o) => o.shopId === '200166591213');
        assert.equal(lzdOutcome?.financeSyncedCount, 1);
        assert.equal(lzdOutcome?.financeEstimatesCount, 1);

        const paidFin = rawDb
          .prepare('SELECT actual_income_vnd, source_fixed_fee_vnd, source_payment_fee_vnd, source_vat_vnd, source_pit_vnd, source_tax_withheld_vnd, source_total_fees_vnd FROM order_financials WHERE shop_id = ? AND order_sn = ?')
          .get('200166591213', '534527179408256') as any;
        assert.equal(paidFin.actual_income_vnd, 26391);
        assert.equal(paidFin.source_fixed_fee_vnd, -3564);
        assert.equal(paidFin.source_payment_fee_vnd, -2550);
        assert.equal(paidFin.source_vat_vnd, -330);
        assert.equal(paidFin.source_pit_vnd, -165);
        assert.equal(paidFin.source_tax_withheld_vnd, -495);
        assert.equal(paidFin.source_total_fees_vnd, -6609);

        const unpaidFin = rawDb
          .prepare('SELECT actual_income_vnd, settlement_status, fixed_fee, payment_fee, tax_withheld, source_ref FROM order_financials WHERE shop_id = ? AND order_sn = ?')
          .get('200166591213', '534696529344798') as any;
        assert.equal(unpaidFin.actual_income_vnd, null);
        assert.equal(unpaidFin.settlement_status, 'ESTIMATED');
        assert.equal(unpaidFin.fixed_fee, -9720);
        assert.equal(unpaidFin.payment_fee, -5276);
        assert.equal(unpaidFin.tax_withheld, -1350);
        assert.ok(String(unpaidFin.source_ref || '').startsWith('est_breakdown_v1:'));

        const lzdCf = await analyticsSvc.getCashflowBreakdown(d1, {
          preset: '7d',
          channel: 'lazada',
          tab: 'ALL',
          scopeShopIds: ['200166591213'],
        });
        assert.equal(lzdCf.purePlatformFees?.subtotal, -21110);
        assert.equal(lzdCf.purePlatformFees?.knownOrders, 2);

        // Edge case 1: Unpaid Lazada order with ONLY negative fee rows -> suppresses negative SELLER_ESTIMATE while still writing est_breakdown_v1
        rawDb.exec(
          "INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES ('ord_lzd_neg_est', '200166591213', '534999999000111', 'lazada', 'DELIVERED', 'DANG_GIAO', 50000, 'VND', " + (now - 2000) + ", " + (now - 1000) + ");"
        );
        // Edge case 2: Pre-Slice-2 broken legacy lazada_stmt_<txNo> row (-6500, VAT_in_amount=481) self-heals actual_income_vnd via ADJUSTMENT
        rawDb.exec(
          "INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES ('ord_lzd_heal', '200166591213', '531049871840483', 'lazada', 'COMPLETED', 'DA_GIAO_HANG', 115000, 'VND', " + (now - 90000) + ", " + (now - 5000) + ");"
        );
        await analyticsSvc.recordSourceSettlementEvent(d1, {
          channel: 'lazada',
          shopId: '200166591213',
          orderSn: '531049871840483',
          sourceEventId: 'lazada_stmt_531049872040483',
          sourceDigest: 'a'.repeat(64),
          sourceRef: 'lazada_statement:531049872040483',
          eventKind: 'INITIAL_SETTLEMENT',
          amountVnd: -6500,
          occurredAt: new Date('2026-11-28').getTime(),
          expectedRevision: 0,
          scopeShopIds: ['200166591213'],
          details: { vat: 481, pit: 0, taxWithheld: 481 },
        });
        // Seed test-env Lazada shop -> CronReconcilerService MUST skip finance sync on test env
        rawDb.exec(
          "INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, environment, partner_id, partner_key, access_token, refresh_token, token_expire_at, created_at, updated_at) VALUES ('shop_lzd_test_env', '999999999999', 'lazada', 'Lazada Test Skip', 'ACTIVE', 'test', '135731', '" + encryptedKey + "', '" + encryptedToken + "', '" + encryptedRefresh + "', " + (now + 86400000) + ", " + now + ", " + now + ");"
        );

        let sameStmtCalls = 0;
        const edgeLzdConn = new LazadaOmsConnector(async (url) => {
          const u = url.toString();
          if (u.includes('/orders/get')) return new Response(JSON.stringify({ code: '0', data: { countTotal: 0, orders: [] } }), { status: 200 });
          if (u.includes('trade_order_id=534999999000111')) {
            return new Response(
              JSON.stringify({
                code: '0',
                data: [
                  { order_no: '534999999000111', transaction_number: 'TX_NEG_UNPAID', fee_type: '16', transaction_type: 'Orders-Lazada Fees', fee_name: 'Commission', amount: '-3,000.00', paid_status: 'unpaid', transaction_date: '02 Dec 2026' },
                ],
              }),
              { status: 200 }
            );
          }
          if (u.includes('/finance/transaction/details/get') && !u.includes('trade_order_id=')) {
            sameStmtCalls++;
            const lateVatRow = sameStmtCalls >= 2
              ? [{ order_no: '534527179408256', transaction_number: '3439370299999', fee_type: '16', transaction_type: 'Orders-Lazada Fees', fee_name: 'Commission', amount: '-1,000.00', paid_status: 'paid', statement: '01 Dec 2026 - 01 Dec 2026', transaction_date: '01 Dec 2026' }]
              : [];
            return new Response(
              JSON.stringify({
                code: '0',
                data: [
                  { order_no: '534527179408256', transaction_number: '534527179508256', fee_type: '16', transaction_type: 'Orders-Lazada Fees', fee_name: 'Commission', amount: '-3,564.00', paid_status: 'paid', statement: '01 Dec 2026 - 01 Dec 2026', transaction_date: '01 Dec 2026' },
                  { order_no: '534527179408256', transaction_number: '534527179508256', fee_type: '3', transaction_type: 'Orders-Lazada Fees', fee_name: 'Payment Fee', amount: '-2,550.00', paid_status: 'paid', statement: '01 Dec 2026 - 01 Dec 2026', transaction_date: '01 Dec 2026' },
                  { order_no: '534527179408256', transaction_number: '534527179508256', fee_type: '13', transaction_type: 'Orders-Sales', fee_name: 'Item Price Credit', amount: '33,000.00', paid_status: 'paid', statement: '01 Dec 2026 - 01 Dec 2026', transaction_date: '01 Dec 2026' },
                  { order_no: '534527179408256', transaction_number: '3439370291213', fee_type: '5250', transaction_type: 'Orders-Withholding Taxes', fee_name: 'Withholding tax - VAT', amount: '-330.00', paid_status: 'paid', statement: '01 Dec 2026 - 01 Dec 2026', transaction_date: '01 Dec 2026' },
                  { order_no: '534527179408256', transaction_number: '3439370291213', fee_type: '5252', transaction_type: 'Orders-Withholding Taxes', fee_name: 'Withholding tax - PIT', amount: '-165.00', paid_status: 'paid', statement: '01 Dec 2026 - 01 Dec 2026', transaction_date: '01 Dec 2026' },
                  ...lateVatRow,
                  { order_no: '531049871840483', transaction_number: '531049872040483', fee_type: '16', transaction_type: 'Orders-Lazada Fees', fee_name: 'Commission', amount: '-6,500.00', paid_status: 'paid', VAT_in_amount: '481.00', statement: '28 Nov 2026 - 28 Nov 2026', transaction_date: '28 Nov 2026' },
                  { order_no: '531049871840483', transaction_number: '531049872040483', fee_type: '13', transaction_type: 'Orders-Sales', fee_name: 'Item Price Credit', amount: '115,000.00', paid_status: 'paid', statement: '28 Nov 2026 - 28 Nov 2026', transaction_date: '28 Nov 2026' },
                  { order_no: '531049871840483', transaction_number: '3440000001213', fee_type: '5250', transaction_type: 'Orders-Withholding Taxes', fee_name: 'Withholding tax - VAT', amount: '-1,150.00', paid_status: 'paid', statement: '28 Nov 2026 - 28 Nov 2026', transaction_date: '28 Nov 2026' },
                ],
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ code: '0', data: [] }), { status: 200 });
        });

        const edgeFinSvc = new FinanceSyncService({
          analyticsService: analyticsSvc,
          shopeeConnector: shopeeConn,
          lazadaConnector: edgeLzdConn,
          credentialsService: credService,
        });
        const edgeReg = new ConnectorRegistry();
        edgeReg.register(shopeeConn);
        edgeReg.register(edgeLzdConn);

        const r1 = await edgeFinSvc.syncShopFinance(d1, {
          shopId: '200166591213',
          channel: 'lazada',
          preset: '7d',
          includePendingEstimates: true,
          skipPermissionProbe: true,
          scopeShopIds: ['200166591213'],
          credentialsService: credService,
        });
        assert.equal(r1.syncStatus, 'OK');

        // Verify negative unpaid suppressed SELLER_ESTIMATE while still setting est_breakdown_v1 fixed_fee=-3000
        const negObs = rawDb.prepare("SELECT amount_vnd FROM finance_order_observations WHERE shop_id = '200166591213' AND order_sn = '534999999000111' AND observation_kind = 'SELLER_ESTIMATE'").get();
        assert.equal(negObs, undefined, 'Must suppress spurious negative SELLER_ESTIMATE on fee-only unpaid rows');
        const negProj = rawDb.prepare("SELECT actual_income_vnd, fixed_fee, source_ref FROM order_financials WHERE shop_id = '200166591213' AND order_sn = '534999999000111'").get() as any;
        assert.equal(negProj.actual_income_vnd, null);
        assert.equal(negProj.fixed_fee, -3000);
        assert.ok(String(negProj.source_ref || '').startsWith('est_breakdown_v1:'));

        // Verify pre-Slice-2 broken order healed from -6500 to 107350 (115000 - 6500 - 1150) & tax_withheld=-1150
        const healed = rawDb.prepare("SELECT actual_income_vnd, finance_revision, source_tax_withheld_vnd FROM order_financials WHERE shop_id = '200166591213' AND order_sn = '531049871840483'").get() as any;
        assert.equal(healed.actual_income_vnd, 107350);
        assert.equal(healed.finance_revision, 2);
        assert.equal(healed.source_tax_withheld_vnd, -1150);

        // Re-running sync-finance on self-healed orders must replay cleanly with 0 FINANCE_EVENT_CONFLICT blockers
        const replayCheck = await edgeFinSvc.syncShopFinance(d1, {
          shopId: '200166591213',
          from: '2026-11-30',
          to: '2026-12-01',
          includePendingEstimates: true,
          skipPermissionProbe: true,
          scopeShopIds: ['200166591213'],
          credentialsService: credService,
        });
        assert.equal(replayCheck.blockers.filter((b) => b.code === 'FINANCE_EVENT_CONFLICT').length, 0);
        assert.ok(replayCheck.replayedCount >= 1);

        // Same-statement late line arrival: Cron runs again with 1 extra -1000 line in '01 Dec 2026 - 01 Dec 2026'
        const cronEdge = await new CronReconcilerService().runCycle({
          db: d1,
          bucket,
          registry: edgeReg,
          masterEncryptionKey: MASTER_KEY,
          financeSyncService: edgeFinSvc,
          credentialsService: credService,
        });
        assert.equal(cronEdge.errorCount, 0);
        const testOutcome = cronEdge.outcomes.find((o) => o.shopId === '999999999999');
        assert.equal(testOutcome?.financeSyncedCount, 0, 'Test-environment Lazada shop must never run finance sync');

        const afterLate = rawDb.prepare("SELECT actual_income_vnd, source_fixed_fee_vnd FROM order_financials WHERE shop_id = '200166591213' AND order_sn = '534527179408256'").get() as any;
        assert.equal(afterLate.actual_income_vnd, 25391, 'Same-statement late line must apply -1000 delta only (26391 - 1000 = 25391), zero double-counting');
        assert.equal(afterLate.source_fixed_fee_vnd, -4564);

        // Verify CronReconcilerService self-heals poisoned/stale cross-request activeCyclePromise
        const cronSelfHeal = new CronReconcilerService();
        const deadCronPromise = Promise.reject(new Error('This promise was created by a request that has since ended, so it can never settle.'));
        deadCronPromise.catch(() => {});
        (cronSelfHeal as any).activeCyclePromise = { promise: deadCronPromise, createdAt: Date.now() };
        const healReport = await cronSelfHeal.runCycle({
          db: d1,
          bucket,
          registry: edgeReg,
          masterEncryptionKey: MASTER_KEY,
        });
        assert.equal(healReport.errorCount, 0);
        assert.equal((cronSelfHeal as any).activeCyclePromise, null);
      } finally {
        rawDb.close();
      }
    });
  });
});
