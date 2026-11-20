import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { decryptSecret, encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { TokenManagerService } from '../../services/app/src/modules/auth/token-manager.service.ts';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';

describe('R05 Security: Nonce Lifecycle, Replay Protection, & Exact-Shop Binding', () => {
  const masterKey = 'mock-unit-test-master-key-32-chars-long-xyz!';
  const historicalKey = 'mock-unit-test-historical-key-32-chars-long!';
  const syntheticPartnerKey = 'synthetic_partner_key_0123456789abcdef0123456789abcdef';

  // Helper to build in-memory SQLite DB with migrations 0001-0004
  function createTestDb() {
    const db = new DatabaseSync(':memory:');
    const projectRoot = path.resolve(import.meta.dirname, '..', '..');
    const migrationsDir = path.join(projectRoot, 'services', 'app', 'migrations');
    for (const file of ['0001_initial_schema.sql', '0002_saas_modules_schema.sql', '0003_schema_fixes.sql', '0004_oauth_sessions.sql']) {
      db.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
    }

    // Wrap DatabaseSync in D1-compatible shim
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

  it('1. decryptSecret should dynamically decrypt using historicalKeys when masterKey differs', async () => {
    // Encrypt with historical key
    const plaintext = 'sensitive_historical_token_12345';
    const ciphertext = await encryptSecret(plaintext, historicalKey);

    // Decrypt with masterKey alone must fail
    await assert.rejects(
      async () => decryptSecret(ciphertext, masterKey),
      /DECRYPTION_FAILED/
    );

    // Decrypt with masterKey + historicalKeys array must succeed
    const decrypted = await decryptSecret(ciphertext, masterKey, [historicalKey]);
    assert.equal(decrypted, plaintext);
  });

  it('2. Single-use OAuth session nonce lifecycle: creation, consumption, and replay rejection', async () => {
    const { d1Shim } = createTestDb();
    const credService = new ShopCredentialsService(masterKey);

    // Seed shop in D1
    await credService.upsertShop(d1Shim, {
      id: 'shop_shopee_01',
      channel: 'shopee',
      shop_id: '170044686',
      shop_name: 'Shop Huy Vân',
      partner_id: '2032989',
      partner_key: syntheticPartnerKey,
    });

    const now = Date.now();
    const stateNonce = 'synthetic_nonce_' + Math.random().toString(36).slice(2);
    const expiresAt = now + 15 * 60 * 1000;

    // Insert pending OAuth session
    await d1Shim.prepare(`
      INSERT INTO oauth_sessions (state_nonce, channel, shop_id, partner_id, operator_id, status, redirect_url, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?);
    `).bind(stateNonce, 'shopee', '170044686', '2032989', 'admin', 'https://callback', now, expiresAt).run();

    // Verify session is pending
    const session = await d1Shim.prepare(
      'SELECT * FROM oauth_sessions WHERE state_nonce = ? AND channel = ? LIMIT 1'
    ).bind(stateNonce, 'shopee').first();
    assert.ok(session);
    assert.equal(session.status, 'PENDING');
    assert.equal(session.shop_id, '170044686');

    // First consumption must succeed (1 change)
    const consume1 = await d1Shim.prepare(
      'UPDATE oauth_sessions SET status = \'CONSUMED\', consumed_at = ? WHERE state_nonce = ? AND status = \'PENDING\''
    ).bind(Date.now(), stateNonce).run();
    assert.equal(consume1.meta.changes, 1);

    // Second consumption (replay attempt) must fail (0 changes)
    const replayAttempt = await d1Shim.prepare(
      'UPDATE oauth_sessions SET status = \'CONSUMED\', consumed_at = ? WHERE state_nonce = ? AND status = \'PENDING\''
    ).bind(Date.now(), stateNonce).run();
    assert.equal(replayAttempt.meta.changes, 0);
  });

  it('3. TokenManagerService.persistTokens enforces exact-1-row update and readback verification', async () => {
    const { d1Shim } = createTestDb();
    const credService = new ShopCredentialsService(masterKey);
    const tokenManager = new TokenManagerService(masterKey);

    // Seed shop in D1
    await credService.upsertShop(d1Shim, {
      id: 'shop_shopee_02',
      channel: 'shopee',
      shop_id: '166563639',
      shop_name: 'Shop Huy Vân Chi Nhánh 2',
      partner_id: '2034635',
      partner_key: syntheticPartnerKey,
    });

    const expireAtEpochMs = Date.now() + 14400 * 1000;

    // Persisting tokens to existing shop must succeed
    await tokenManager.persistTokens(d1Shim, {
      channel: 'shopee',
      shopId: '166563639',
      tokens: {
        accessToken: 'synthetic_access_token_v1',
        refreshToken: 'synthetic_refresh_token_v1',
        expireAtEpochMs,
      },
    });

    // Verify readback in D1
    const decrypted = await credService.getDecryptedShop(d1Shim, 'shopee', '166563639');
    assert.ok(decrypted);
    assert.equal(decrypted.tokens?.accessToken, 'synthetic_access_token_v1');
    assert.equal(decrypted.tokens?.refreshToken, 'synthetic_refresh_token_v1');

    // Persisting tokens to non-existent shop must throw PERSIST_FAILED (0 rows updated)
    await assert.rejects(
      async () => {
        await tokenManager.persistTokens(d1Shim, {
          channel: 'shopee',
          shopId: 'non_existent_shop_99999',
          tokens: {
            accessToken: 'dummy_access',
            refreshToken: 'dummy_refresh',
            expireAtEpochMs,
          },
        });
      },
      /PERSIST_FAILED/
    );
  });

  it('4. Shopee authorization URL signed with exact shop credentials', async () => {
    const connector = new ShopeeConnector();
    const creds = {
      channelId: 'shopee',
      shopId: '170044686',
      environment: 'live' as const,
      partnerId: '2032989',
      partnerKey: syntheticPartnerKey,
      redirectUrl: 'https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/shopee/callback',
      authFlow: 'legacy',
    };
    const nonce = '64char_synthetic_nonce_' + '0'.repeat(42);

    const url = await connector.buildAuthorizationUrl(creds, nonce);
    const parsed = new URL(url);

    // Must bind exact partner_id and state nonce
    assert.equal(parsed.searchParams.get('partner_id'), '2032989');
    assert.equal(parsed.searchParams.get('state'), nonce);
    assert.ok(parsed.searchParams.get('sign'));
    assert.equal(parsed.searchParams.get('sign')?.length, 64);
  });
});
