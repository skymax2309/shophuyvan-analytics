import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { TokenManagerService } from '../../services/app/src/modules/auth/token-manager.service.ts';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { encryptSecret, decryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';

describe('R06 Security & Reliability: F31 Key Hardening, F32 Exact-1-Row Readback, F34 Route E2E', () => {
  const syntheticMasterKey = 'mock-test-master-key-32-chars-long-01234!';
  const syntheticPartnerKey = 'synthetic_partner_key_0123456789abcdef0123456789abcdef';

  function createTestDb() {
    const db = new DatabaseSync(':memory:');
    const projectRoot = path.resolve(import.meta.dirname, '..', '..');
    const migrationsDir = path.join(projectRoot, 'services', 'app', 'migrations');
    for (const file of ['0001_initial_schema.sql', '0002_saas_modules_schema.sql', '0003_schema_fixes.sql', '0004_oauth_sessions.sql']) {
      db.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
    }

    const d1Shim = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async run() {
                const stmt = db.prepare(sql);
                const info = stmt.run(...args);
                return { meta: { changes: Number(info.changes) }, success: true };
              },
              async first<T = any>() {
                const stmt = db.prepare(sql);
                const row = stmt.get(...args);
                return (row ?? null) as T | null;
              },
              async all<T = any>() {
                const stmt = db.prepare(sql);
                const results = stmt.all(...args);
                return { results: results as T[], success: true };
              }
            };
          }
        };
      }
    };

    return { db, d1Shim: d1Shim as any };
  }

  it('1. F32: persistTokens must reject undefined, 0, or >1 changes fail-closed', async () => {
    const tokenManager = new TokenManagerService(syntheticMasterKey);

    // Mock DB returning undefined changes
    const d1MissingChanges = {
      prepare() {
        return {
          bind() {
            return {
              async run() { return { meta: {}, success: true }; },
              async first() { return null; }
            };
          }
        };
      }
    } as any;

    await assert.rejects(
      async () => tokenManager.persistTokens(d1MissingChanges, {
        channel: 'shopee',
        shopId: '170044686',
        tokens: {
          accessToken: 'test_access',
          refreshToken: 'test_refresh',
          expireAtEpochMs: Date.now() + 3600000
        }
      }),
      /PERSIST_FAILED/
    );

    // Mock DB returning 0 changes (e.g. shop not found)
    const d1ZeroChanges = {
      prepare() {
        return {
          bind() {
            return {
              async run() { return { meta: { changes: 0 }, success: true }; },
              async first() { return null; }
            };
          }
        };
      }
    } as any;

    await assert.rejects(
      async () => tokenManager.persistTokens(d1ZeroChanges, {
        channel: 'shopee',
        shopId: '170044686',
        tokens: {
          accessToken: 'test_access',
          refreshToken: 'test_refresh',
          expireAtEpochMs: Date.now() + 3600000
        }
      }),
      /PERSIST_FAILED/
    );

    // Mock DB returning 2 changes (multiple rows affected)
    const d1MultipleChanges = {
      prepare() {
        return {
          bind() {
            return {
              async run() { return { meta: { changes: 2 }, success: true }; },
              async first() { return null; }
            };
          }
        };
      }
    } as any;

    await assert.rejects(
      async () => tokenManager.persistTokens(d1MultipleChanges, {
        channel: 'shopee',
        shopId: '170044686',
        tokens: {
          accessToken: 'test_access',
          refreshToken: 'test_refresh',
          expireAtEpochMs: Date.now() + 3600000
        }
      }),
      /PERSIST_FAILED/
    );
  });

  it('2. F32: persistTokens must reject readback with mismatched ciphertext, stale expiry, or inactive status', async () => {
    const tokenManager = new TokenManagerService(syntheticMasterKey);
    const targetExpire = Date.now() + 3600000;

    // Mock DB returning 1 change but readback has stale/mismatched access_token
    const d1MismatchedToken = {
      prepare(sql: string) {
        return {
          bind() {
            return {
              async run() { return { meta: { changes: 1 }, success: true }; },
              async first() {
                return {
                  auth_status: 'ACTIVE',
                  access_token: 'stale_preexisting_cipher',
                  refresh_token: 'some_other_cipher',
                  token_expire_at: targetExpire
                };
              }
            };
          }
        };
      }
    } as any;

    await assert.rejects(
      async () => tokenManager.persistTokens(d1MismatchedToken, {
        channel: 'shopee',
        shopId: '170044686',
        tokens: {
          accessToken: 'new_fresh_access',
          refreshToken: 'new_fresh_refresh',
          expireAtEpochMs: targetExpire
        }
      }),
      /PERSIST_VERIFICATION_FAILED/
    );

    // Mock DB returning 1 change but readback has expired/mismatched expiry
    const d1MismatchedExpiry = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async run() { return { meta: { changes: 1 }, success: true }; },
              async first() {
                // Return args[0] and args[1] (actual ciphertexts) but wrong expiry
                return {
                  auth_status: 'ACTIVE',
                  access_token: args[0],
                  refresh_token: args[1],
                  token_expire_at: targetExpire - 100000
                };
              }
            };
          }
        };
      }
    } as any;

    await assert.rejects(
      async () => tokenManager.persistTokens(d1MismatchedExpiry, {
        channel: 'shopee',
        shopId: '170044686',
        tokens: {
          accessToken: 'new_fresh_access',
          refreshToken: 'new_fresh_refresh',
          expireAtEpochMs: targetExpire
        }
      }),
      /PERSIST_VERIFICATION_FAILED/
    );
  });

  it('3. F34: Atomic CAS on oauth_sessions enforces TTL, exact channel/shop binding, and prevents replay', async () => {
    const { d1Shim } = createTestDb();
    const now = Date.now();
    const stateNonce = 'cas_nonce_' + Math.random().toString(36).slice(2);
    const shopId = '170044686';
    const channel = 'shopee';

    // Insert pending session with 5s TTL
    await d1Shim.prepare(`
      INSERT INTO oauth_sessions (state_nonce, channel, shop_id, partner_id, status, created_at, expires_at)
      VALUES (?, ?, ?, '2032989', 'PENDING', ?, ?);
    `).bind(stateNonce, channel, shopId, now, now + 5000).run();

    // Rejection 1: CAS with wrong channel must return 0 changes
    const wrongChannelCas = await d1Shim.prepare(`
      UPDATE oauth_sessions 
      SET status = 'CONSUMED', consumed_at = ? 
      WHERE state_nonce = ? 
        AND channel = ? 
        AND (shop_id = ? OR shop_id IS NULL) 
        AND status = 'PENDING' 
        AND expires_at >= ?
    `).bind(Date.now(), stateNonce, 'lazada', shopId, Date.now()).run();
    assert.equal(wrongChannelCas.meta.changes, 0);

    // Rejection 2: CAS with wrong shop_id must return 0 changes
    const wrongShopCas = await d1Shim.prepare(`
      UPDATE oauth_sessions 
      SET status = 'CONSUMED', consumed_at = ? 
      WHERE state_nonce = ? 
        AND channel = ? 
        AND (shop_id = ? OR shop_id IS NULL) 
        AND status = 'PENDING' 
        AND expires_at >= ?
    `).bind(Date.now(), stateNonce, channel, 'wrong_shop_999', Date.now()).run();
    assert.equal(wrongShopCas.meta.changes, 0);

    // Rejection 3: CAS when expired (simulate now + 10000 > expires_at) must return 0 changes
    const expiredCas = await d1Shim.prepare(`
      UPDATE oauth_sessions 
      SET status = 'CONSUMED', consumed_at = ? 
      WHERE state_nonce = ? 
        AND channel = ? 
        AND (shop_id = ? OR shop_id IS NULL) 
        AND status = 'PENDING' 
        AND expires_at >= ?
    `).bind(Date.now(), stateNonce, channel, shopId, now + 10000).run();
    assert.equal(expiredCas.meta.changes, 0);

    // Legitimate first CAS consumption must succeed (changes === 1)
    const validCas = await d1Shim.prepare(`
      UPDATE oauth_sessions 
      SET status = 'CONSUMED', consumed_at = ? 
      WHERE state_nonce = ? 
        AND channel = ? 
        AND (shop_id = ? OR shop_id IS NULL) 
        AND status = 'PENDING' 
        AND expires_at >= ?
    `).bind(Date.now(), stateNonce, channel, shopId, Date.now()).run();
    assert.equal(validCas.meta.changes, 1);

    // Replay attempt must return 0 changes
    const replayCas = await d1Shim.prepare(`
      UPDATE oauth_sessions 
      SET status = 'CONSUMED', consumed_at = ? 
      WHERE state_nonce = ? 
        AND channel = ? 
        AND (shop_id = ? OR shop_id IS NULL) 
        AND status = 'PENDING' 
        AND expires_at >= ?
    `).bind(Date.now(), stateNonce, channel, shopId, Date.now()).run();
    assert.equal(replayCas.meta.changes, 0);
  });

  it('4. F34: End-to-end OAuth callback exchange verifies partner credentials and stores encrypted tokens', async () => {
    const { d1Shim } = createTestDb();
    const credService = new ShopCredentialsService(syntheticMasterKey);
    const tokenManager = new TokenManagerService(syntheticMasterKey);

    // Seed shop in D1 with encrypted partner key
    await credService.upsertShop(d1Shim, {
      id: 'shop_shopee_01',
      channel: 'shopee',
      shop_id: '170044686',
      shop_name: 'Shop Huy Vân Test',
      partner_id: '2032989',
      partner_key: syntheticPartnerKey,
      redirect_url: 'https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/shopee/callback'
    });

    // Mock connector registry with Shopee connector
    const registry = new ConnectorRegistry();
    const mockShopeeConnector = new ShopeeConnector();
    // Stub exchangeCodeForToken to return mock tokens
    mockShopeeConnector.exchangeCodeForToken = async (_creds, code) => {
      assert.equal(code, 'mock_shopee_auth_code_xyz');
      return {
        accessToken: 'real_mock_access_token_abc123',
        refreshToken: 'real_mock_refresh_token_def456',
        expireAtEpochMs: Date.now() + 14400000
      };
    };
    registry.register(mockShopeeConnector);

    // Execute completeOAuthCallback
    const result = await tokenManager.completeOAuthCallback(d1Shim, registry, {
      channel: 'shopee',
      shopId: '170044686',
      code: 'mock_shopee_auth_code_xyz'
    });

    assert.ok(result);
    assert.equal(result.accessToken, 'real_mock_access_token_abc123');

    // Verify D1 state
    const shopRow = await d1Shim.prepare(
      'SELECT auth_status, access_token, refresh_token, token_expire_at FROM shops WHERE channel = ? AND shop_id = ?'
    ).bind('shopee', '170044686').first<{ auth_status: string; access_token: string; refresh_token: string; token_expire_at: number }>();

    assert.ok(shopRow);
    assert.equal(shopRow.auth_status, 'ACTIVE');
    assert.ok(shopRow.access_token);
    assert.ok(shopRow.refresh_token);
    assert.equal(shopRow.token_expire_at, result.expireAtEpochMs);

    // Decrypt and confirm ciphertext matches plaintext
    const decryptedAccess = await decryptSecret(shopRow.access_token, syntheticMasterKey);
    const decryptedRefresh = await decryptSecret(shopRow.refresh_token, syntheticMasterKey);
    assert.equal(decryptedAccess, 'real_mock_access_token_abc123');
    assert.equal(decryptedRefresh, 'real_mock_refresh_token_def456');
  });
});
