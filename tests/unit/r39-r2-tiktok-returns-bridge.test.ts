import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import workerApp from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { OrderReturnsService } from '../../services/app/src/modules/orders/order-returns.service.ts';
import { AnalyticsService } from '../../services/app/src/modules/analytics/analytics.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import {
  parseSellerCenterReturnsPage,
  parseVndAmountString,
  sanitizeHttpsImageUrl,
  TIKTOK_REVERSE_BATCH_CAP,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-returns-readmodel.ts';
import { TikTokRemoteQueueService } from '../../services/app/src/modules/channels/tiktok/tiktok-remote-queue.service.ts';
import {
  buildSellerCenterEndpointAttestation,
  maskSellerCenterIdentity,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
import {
  createTikTokLocalLauncher,
  DEFAULT_ALLOWED_ORIGINS,
  PersistentProfileRegistry,
} from '../../services/app/src/modules/channels/tiktok/tiktok-local-launcher.mjs';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const JWT_SECRET = 'r39-r2-jwt-secret-must-be-32-chars!!';
const MASTER_KEY = 'r39-r2-master-key-must-be-32-chars!';
const BRIDGE_SECRET = 'r39-r2-bridge-secret-32-characters!!';
const CATALOG_SECRET = 'r39-r2-catalog-collector-secret-48chars-abcdef123456';
const SHOP_ID = '7494533412491856679';
const ALLOWED_ORIGIN = DEFAULT_ALLOWED_ORIGINS[0];

function applyMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

function buildReverseFixturePayload() {
  return {
    code: 0,
    message: 'success',
    data: {
      total_count: 261,
      search_next_cursor: 'cursor_page_2_token',
      cards: [
        {
          biz_data: {
            main_order_id: '586924202865362831',
            reverse_main_order_id: '4042960736920438671',
            return_price: '50.000₫',
            reverseType: 3,
          },
          card: {
            blocks: [
              {
                name: 'header_right_block',
                content: [
                  {
                    name: 'header_right_time',
                    text: {
                      dynamic_express: {
                        items: [{ params: { time: { kvs: { target_timestamp: '1793955861.095' } } } }],
                      },
                    },
                  },
                ],
              },
              {
                name: 'reason_block',
                title: {
                  starling_keys: ['reverse_order_cancel_type_return_refund'],
                  text: { content: 'Trả hàng và hoàn tiền' },
                },
                content: [
                  {
                    name: 'reason_name',
                    text_pair: { content: { content: 'Sản phẩm không khớp với mô tả' } },
                  },
                  {
                    name: 'reason_sub_name',
                    text_pair: { content: { content: 'Kích thước nhỏ hơn quảng cáo' } },
                  },
                ],
              },
              {
                name: 'status_block',
                title: {
                  text: {
                    dynamic_express: {
                      items: [{ message_content: 'Yêu cầu hoàn tiền đã hoàn tất' }],
                    },
                  },
                },
              },
              {
                name: 'fulfillment_block',
                content: [
                  {
                    name: 'fulfillment_return_button',
                    button: { text: { content: 'Đã giao' }, value: 7 },
                  },
                  {
                    name: 'fulfillment_return_time',
                    text: {
                      dynamic_express: {
                        items: [{ params: { time: { kvs: { target_timestamp: '1794291021' } } } }],
                      },
                    },
                  },
                ],
              },
              {
                name: 'amount_block',
                content: [
                  {
                    name: 'amount_refund',
                    text_pair: { content: '50.000₫' },
                  },
                ],
              },
            ],
          },
          linked_cards: [
            {
              name: 'product_detail_card',
              blocks: [
                {
                  content: [
                    {
                      skus: {
                        data: [
                          {
                            product_name: 'Kẹp nhựa cố định dây cáp điện H114',
                            sku_name: '10 cái Size 16mm Đen',
                            quantity: 2,
                            product_image: {
                              url_list: ['https://p16-oec-va.ibyteimg.com/tos-maliva-i-o3syd03w52-us/k114.jpeg~tplv-o3syd03w52-origin-jpeg.jpeg'],
                              thumb_url_list: ['https://p16-oec-va.ibyteimg.com/thumb-k114.jpeg'],
                            },
                            paid_unit_price: '25.000₫',
                            return_unit_price: '25.000₫',
                            sku_id: '1730464769110018855',
                            seller_sku: 'TTS-K114-16MM',
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
            {
              name: 'reason_detail_card',
              blocks: [
                {
                  content: [
                    {
                      name: 'customers_remarks',
                      text_pair: { content: { content: 'Khách đặt nhầm size 16mm' } },
                    },
                  ],
                },
              ],
            },
            {
              name: 'amount_refund_detail_card',
              blocks: [
                {
                  content: [
                    {
                      text_pair: { title: { content: 'Trạng thái hoàn tiền' }, content: { content: 'Thành công' } },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  };
}

function signCollectorHeaders(rawBody: string, secret = CATALOG_SECRET) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString('hex');
  const signature = createHmac('sha256', secret).update(`${timestamp}.${nonce}.${rawBody}`, 'utf8').digest('hex');
  return {
    'content-type': 'application/json',
    'x-omihub-bridge-timestamp': timestamp,
    'x-omihub-bridge-nonce': nonce,
    'x-omihub-bridge-signature': signature,
  };
}

function setupWorkerEnv(sqlite: DatabaseSync) {
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
    INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
    VALUES ('admin_1', 'inhouse_default', 'nghiemchihuy@gmail.com', 'hash', 'Admin', 'ADMIN', '["*"]', 'ACTIVE', ${now}, ${now});
    INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, app_category, environment, created_at, updated_at)
    VALUES ('shop_tts_1', '${SHOP_ID}', 'tiktok', 'Shop Huy Vân TikTok', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

    INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, cost_price, selling_price, updated_at)
    VALUES ('inv_k114', 'KHO-K114-16MM', 'Kẹp dây cáp H114 Đen 16mm', 307, 0, 9000, 25000, ${now});

    INSERT INTO inventory_products (id, sku, variant_name, status, unit_price, cost_price, updated_at)
    VALUES ('ip_k114', 'KHO-K114-16MM', '10 cái Size 16mm Đen', 'ACTIVE', 25000, 9000, ${now});

    INSERT INTO sku_channel_mappings (id, tenant_id, master_sku, shop_id, channel, external_item_id, external_sku, auto_sync_stock, ratio, updated_at)
    VALUES ('map_tts_k114', 'inhouse_default', 'KHO-K114-16MM', '${SHOP_ID}', 'tiktok', '1730464769110018855', 'TTS-K114-16MM', 1, 1, ${now});
  `);

  const db = createD1(sqlite);
  const { bucket } = createR2();
  const env = {
    DB: db,
    BUCKET: bucket,
    REPORTS_BUCKET: bucket,
    OMIHUB_JWT_SECRET: JWT_SECRET,
    OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
    TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
    TIKTOK_CATALOG_BRIDGE_SECRET: CATALOG_SECRET,
    ENVIRONMENT: 'test',
  } as any;
  return { db, bucket, env };
}

describe('Lát cắt R2: TikTok Seller Center Returns Core Bridge + 3-Channel Unification', () => {
  it('TC-R2-01: parseSellerCenterReturnsPage normalizes reverse_card_v3 payload, VND integers, HTTPS URLs, and rejects forbidden fields', () => {
    assert.equal(parseVndAmountString('50.000₫'), 50000);
    assert.equal(parseVndAmountString('1.250.000 đ'), 1250000);
    assert.equal(sanitizeHttpsImageUrl('https://p16-oec-va.ibyteimg.com/a.jpg'), 'https://p16-oec-va.ibyteimg.com/a.jpg');
    assert.equal(sanitizeHttpsImageUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeHttpsImageUrl('http://insecure.example.com/a.jpg'), null);

    const parsed = parseSellerCenterReturnsPage(buildReverseFixturePayload());
    assert.equal(parsed.totalCount, 261);
    assert.equal(parsed.nextCursor, 'cursor_page_2_token');
    assert.equal(parsed.hasMore, true);
    assert.equal(parsed.records.length, 1);

    const rec = parsed.records[0];
    assert.equal(rec.returnId, '4042960736920438671');
    assert.equal(rec.orderSn, '586924202865362831');
    assert.equal(rec.returnType, 'RETURN_REFUND');
    assert.equal(rec.canonicalRawStatus, 'REVERSE_COMPLETE');
    assert.equal(rec.refundAmountVnd, 50000);
    assert.equal(rec.paidAmountVnd, 50000);
    assert.equal(rec.reason, 'Sản phẩm không khớp với mô tả');
    assert.equal(rec.subReason, 'Kích thước nhỏ hơn quảng cáo');
    assert.equal(rec.buyerRemark, 'Khách đặt nhầm size 16mm');
    assert.equal(rec.createdAtMs, 1793955861095);
    assert.equal(rec.updatedAtMs, 1794291021000);
    assert.equal(rec.items.length, 1);
    assert.equal(rec.items[0].sku, 'TTS-K114-16MM');
    assert.equal(rec.items[0].marketplaceVariantId, '1730464769110018855');
    assert.equal(rec.items[0].quantity, 2);
    assert.equal(rec.items[0].priceVnd, 25000);
    assert.ok(rec.items[0].imageUrl?.startsWith('https://'));

    assert.throws(() => parseSellerCenterReturnsPage({ code: 500, data: {} }), /INVALID_TIKTOK_REVERSE_PAYLOAD/);
    assert.throws(
      () => parseSellerCenterReturnsPage({ code: 0, data: { cards: [], cookie: 'secret' } }),
      /BRIDGE_FORBIDDEN_SECRET_FIELD/
    );
  });

  it('TC-R2-02: POST /api/internal/tiktok-bridge/returns-batch verifies HMAC & replay, hydrates Order Core, and joins Product + Finance Core on GET /api/v1/returns', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const { db, env } = setupWorkerEnv(sqlite);
    const now = Date.now();
    const authSvc = new StaffAuthService(JWT_SECRET);
    const token = await authSvc.issueJwt(
      {
        id: 'admin_1',
        tenantId: 'inhouse_default',
        email: 'nghiemchihuy@gmail.com',
        fullName: 'Admin',
        role: 'ADMIN',
        allowedShopIds: ['*'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );

    // Reject oversized batch (> 50)
    const oversizedRecords = Array.from({ length: TIKTOK_REVERSE_BATCH_CAP + 1 }, (_, i) => ({
      returnId: `ret_${i}`,
      orderSn: `ord_${i}`,
      returnType: 'RETURN_REFUND',
      canonicalRawStatus: 'REVERSE_APPROVED',
      refundAmountVnd: 10000,
      paidAmountVnd: 10000,
      items: [],
    }));
    const overBody = JSON.stringify({ shopId: SHOP_ID, records: oversizedRecords });
    const overRes = await workerApp.fetch(
      new Request('https://omihub.test/api/internal/tiktok-bridge/returns-batch', {
        method: 'POST',
        headers: signCollectorHeaders(overBody),
        body: overBody,
      }),
      env
    );
    assert.equal(overRes.status, 400);

    // Valid authenticated rawPage batch
    const validBody = JSON.stringify({ shopId: SHOP_ID, rawPage: buildReverseFixturePayload() });
    const validHeaders = signCollectorHeaders(validBody);
    const okRes = await workerApp.fetch(
      new Request('https://omihub.test/api/internal/tiktok-bridge/returns-batch', {
        method: 'POST',
        headers: validHeaders,
        body: validBody,
      }),
      env
    );
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as any;
    assert.equal(okJson.data.syncedReturnsCount, 1);
    assert.equal(okJson.data.hydratedOrdersCount, 1);

    // Seed settled Finance Core ledger for this hydrated TikTok order
    const analytics = new AnalyticsService();
    await analytics.recordSourceSettlementEvent(db, {
      orderSn: '586924202865362831',
      shopId: SHOP_ID,
      channel: 'tiktok',
      sourceEventId: 'tts_evt_r2_1',
      sourceDigest: 'b'.repeat(64),
      eventKind: 'INITIAL_SETTLEMENT',
      occurredAt: now - 5000,
      amountVnd: 0,
      expectedRevision: 0,
      scopeShopIds: [SHOP_ID],
      sourceRef: 'tiktok_settlement:stmt_20261206',
      details: {
        fixedFee: -2000,
        serviceFee: -2500,
        totalFees: -4500,
        refund: 50000,
      },
    });

    // Replay with same nonce must fail with 401 CATALOG_COLLECTOR_REPLAY
    const replayRes = await workerApp.fetch(
      new Request('https://omihub.test/api/internal/tiktok-bridge/returns-batch', {
        method: 'POST',
        headers: validHeaders,
        body: validBody,
      }),
      env
    );
    assert.equal(replayRes.status, 401);

    // Read unified GET /api/v1/returns?channel=tiktok and assert Order Core + Product Core + Finance Core enrichment
    const listRes = await workerApp.fetch(
      new Request('https://omihub.test/api/v1/returns?channel=tiktok&status=all&limit=20', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env
    );
    const listJson = (await listRes.json()) as any;
    assert.equal(listRes.status, 200, JSON.stringify(listJson));
    assert.equal(listJson.data.items.length, 1);
    assert.equal(listJson.data.channelCounts.tiktok, 1);

    const row = listJson.data.items[0];
    assert.equal(row.channel, 'tiktok');
    assert.equal(row.order_sn, '586924202865362831');
    assert.equal(row.refund_amount, 50000);
    assert.ok(String(row.reason_vi).includes('Sản phẩm không khớp với mô tả'));
    assert.equal(row.items.length, 1);
    assert.equal(row.items[0].sku, 'TTS-K114-16MM');
    assert.equal(row.items[0].master_sku, 'KHO-K114-16MM');
    assert.equal(row.items[0].available_stock, 307);
    assert.equal(row.items[0].warehouse_linked, true);
    assert.ok(row.items[0].image_url?.startsWith('https://'));
    assert.equal(row.finance_summary?.settlement_status, 'VERIFIED_SETTLED');
    assert.equal(row.finance_summary?.pure_platform_fees_vnd, -4500);
    assert.equal(row.finance_summary?.fee_breakdown?.refund, 50000);
  });

  it('TC-R2-03: syncLiveReturns enqueues SYNC_RETURNS for active TikTok shop (deduplicating repeated calls) and syncReturnsFromExistingData backfills source_refund_vnd > 0', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const { db } = setupWorkerEnv(sqlite);

    // Seed an order_financials refund row without a return_orders entry yet
    const now = Date.now();
    sqlite.exec(`
      INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, total_amount, created_at, updated_at)
      VALUES ('ord_fin_backfill', '586924202899999999', '${SHOP_ID}', 'tiktok', 'COMPLETED', 'DA_XUAT', 85000, ${now - 10000}, ${now - 5000});
    `);
    const analytics = new AnalyticsService();
    await analytics.recordSourceSettlementEvent(db, {
      orderSn: '586924202899999999',
      shopId: SHOP_ID,
      channel: 'tiktok',
      sourceEventId: 'tts_evt_backfill_1',
      sourceDigest: 'c'.repeat(64),
      eventKind: 'INITIAL_SETTLEMENT',
      occurredAt: now - 3000,
      amountVnd: 0,
      expectedRevision: 0,
      scopeShopIds: [SHOP_ID],
      sourceRef: 'tiktok_settlement:backfill_20261206',
      details: {
        fixedFee: -2500,
        serviceFee: -2500,
        totalFees: -5000,
        refund: 85000,
      },
    });

    const svc = new OrderReturnsService();
    const res1 = await svc.syncLiveReturns(db, {
      registry: new ConnectorRegistry(),
      masterEncryptionKey: MASTER_KEY,
      allowedShopIds: [SHOP_ID],
    });
    assert.equal(res1.tiktokQueuedShops, 1);
    assert.equal(res1.errors.length, 0);
    assert.ok(res1.upsertedFromOrders >= 1);

    // Verify SYNC_RETURNS is queued once; calling again deduplicates without error
    const queue = new TikTokRemoteQueueService();
    const listed1 = await queue.listCommands(db, SHOP_ID);
    assert.equal(listed1.filter((c) => c.type === 'SYNC_RETURNS').length, 1);

    const res2 = await svc.syncLiveReturns(db, {
      registry: new ConnectorRegistry(),
      masterEncryptionKey: MASTER_KEY,
      allowedShopIds: [SHOP_ID],
    });
    assert.equal(res2.tiktokQueuedShops, 1);
    assert.equal(res2.errors.length, 0);
    const listed2 = await queue.listCommands(db, SHOP_ID);
    assert.equal(listed2.filter((c) => c.type === 'SYNC_RETURNS').length, 1);
  });

  it('TC-R2-04: local launcher POST /api/local/tiktok/returns/sync works with and without shopId and remote poller executes SYNC_RETURNS end-to-end', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const { db, env } = setupWorkerEnv(sqlite);
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shv-r2-tts-ret-'));
    let launcher: any = null;
    try {
      const profileReg = new PersistentProfileRegistry(tmpRoot);
      profileReg.ensureEntry(SHOP_ID);

      const parsedFixture = parseSellerCenterReturnsPage(buildReverseFixturePayload());
      let readCalls = 0;

      const workerFetcher = async (url: string, init: any) => {
        const u = new URL(String(url));
        return workerApp.fetch(
          new Request(`https://omihub.test${u.pathname}${u.search}`, {
            method: init?.method || 'GET',
            headers: init?.headers,
            body: init?.body,
          }),
          env
        );
      };

      const identityObj = { sellerId: SHOP_ID, region: 'VN', shopName: 'Shop Huy Vân', isVisible: true };
      launcher = createTikTokLocalLauncher({
        port: 0,
        profilesRoot: tmpRoot,
        apiBaseUrl: 'https://omihub.test',
        catalogCollectorKey: CATALOG_SECRET,
        noDefaultDpapi: true,
        enableRemotePoller: true,
        pollIntervalMs: 600_000,
        commandCompleteRetryDelayMs: 0,
        chromeController: {
          ensureShopChromeTab: async () => ({
            targetId: 'tab_r2_1',
            cdpUrl: 'http://127.0.0.1:19521',
            launched: false,
            tabCount: 1,
          }),
          focusShopTab: async () => {},
        },
        buildAttestation: async () => {
          const att = buildSellerCenterEndpointAttestation({
            identity: identityObj,
            page: { source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT', sellerId: SHOP_ID, totalCount: 0, pageCount: 0, hasMore: false, orders: [] },
            verifiedAtEpochMs: Date.now(),
            nonce: randomBytes(16).toString('hex'),
          });
          return {
            verified: true,
            sellerId: SHOP_ID,
            maskedAccountIdentity: maskSellerCenterIdentity(identityObj),
            attestation: att,
          };
        },
        readReturnsBounded: async ({ shopId }: any) => {
          readCalls++;
          assert.equal(shopId, SHOP_ID);
          return {
            identity: identityObj,
            pagesFetched: 1,
            totalCount: parsedFixture.totalCount,
            hasMore: parsedFixture.hasMore,
            records: parsedFixture.records,
            transport: 'ENDPOINT_FIRST',
          };
        },
        ordersFetcher: workerFetcher,
        catalogFetcher: workerFetcher,
      });

      const { port } = await launcher.listen();
      const base = `http://127.0.0.1:${port}`;

      // 1. Trigger without explicit shopId -> falls back to registered shops
      const resAll = await fetch(`${base}/api/local/tiktok/returns/sync`, {
        method: 'POST',
        headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(resAll.status, 200);
      const jsonAll = (await resAll.json()) as any;
      assert.equal(jsonAll.data.shopsSynced, 1);
      assert.equal(jsonAll.data.syncedReturnsCount, 1);
      assert.equal(jsonAll.data.hydratedOrdersCount, 1);
      assert.equal(readCalls, 1);

      // 2. Trigger remote command SYNC_RETURNS and run one remote poller tick
      const queue = new TikTokRemoteQueueService();
      const enqueued = await queue.enqueueCommand(db, {
        shopId: SHOP_ID,
        type: 'SYNC_RETURNS',
        mode: 'HEAD',
        maxPages: 2,
        limit: 40,
        requestedBy: 'unit-test',
        now: Date.now(),
      });
      await launcher.runRemotePollerTick();
      const completed = await queue.getCommand(db, SHOP_ID, enqueued.command.id, Date.now());
      assert.equal(completed?.status, 'COMPLETED');
      assert.equal(completed?.result?.totalReportedCount, 261);
      assert.equal(readCalls, 2);
    } finally {
      if (launcher) await launcher.close().catch(() => {});
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
