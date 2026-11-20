/**
-- ==============================================================================
-- Marketplace Apps & Multi-App Shop Authorizations Service (Rule 10, Rule 22, Rule 28)
-- WorkId: SHV-OMIHUB-FULL-SOURCE-REPLACEMENT-20261119 R08 (F46, F47, F48)
-- Supports 1 Shop having multiple independent Open Platform app grants:
-- 1. In-House System (2032989): Orders, Products, Logistics, Fulfillment
-- 2. Shopee Ads Service (2034206): Ads Management & Optimization
-- 3. Shopee Video (2034160): Video & Content Management
-- ==============================================================================
 */

import { encryptSecret, decryptSecret, maskSensitiveKey } from '../../core/crypto-vault.ts';
import type { ChannelTokenPair } from '../../../../packages/contracts/channel-connector.contract.ts';

export type AppCategory = 'inhouse' | 'ads' | 'video';

export interface MarketplaceAppRecord {
  readonly app_id: string;
  readonly channel: string;
  readonly app_category: AppCategory;
  readonly app_name: string | null;
  readonly partner_id: string;
  readonly encrypted_partner_key: string;
  readonly environment: string;
  readonly redirect_uri: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

export interface MaskedMarketplaceApp {
  readonly appId: string;
  readonly channel: string;
  readonly appCategory: AppCategory;
  readonly appName: string;
  readonly partnerId: string;
  readonly partnerKeyMasked: string;
  readonly environment: string;
  readonly redirectUri: string | null;
  readonly createdAt: number;
}

export interface DecryptedMarketplaceApp {
  readonly appId: string;
  readonly channel: string;
  readonly appCategory: AppCategory;
  readonly appName: string | null;
  readonly partnerId: string;
  readonly partnerKey: string;
  readonly environment: string;
  readonly redirectUri: string | null;
}

export interface ShopAppAuthorizationRecord {
  readonly id: string;
  readonly shop_pk: string;
  readonly shop_id: string;
  readonly app_id: string;
  readonly app_category: AppCategory;
  readonly encrypted_access_token: string | null;
  readonly encrypted_refresh_token: string | null;
  readonly token_expire_at: number | null;
  readonly auth_status: string;
  readonly scope: string | null;
  readonly verified_at: number | null;
  readonly created_at: number;
  readonly updated_at: number;
}

export interface MaskedShopAppAuthorization {
  readonly id: string;
  readonly appId: string;
  readonly appCategory: AppCategory;
  readonly appName: string;
  readonly partnerId: string;
  readonly authStatus: string;
  readonly tokenExpireAt: number | null;
  readonly verifiedAt: number | null;
  readonly isExpired: boolean;
}

export class MarketplaceAppsService {
  private readonly masterKey: string;
  private readonly historicalKeys: string[];

  constructor(masterKey: string, historicalKeys: string[] = []) {
    this.masterKey = masterKey;
    this.historicalKeys = historicalKeys;
  }

  /**
   * Idempotently ensures required tables exist in D1 at runtime.
   */
  async ensureAppTables(db: D1Database): Promise<void> {
    if (typeof (db as any)?.exec === 'function') {
      try {
        await (db as any).exec(`
          CREATE TABLE IF NOT EXISTS marketplace_app_credentials (
            app_id TEXT PRIMARY KEY,
            channel TEXT NOT NULL,
            app_category TEXT NOT NULL,
            app_name TEXT,
            partner_id TEXT NOT NULL,
            encrypted_partner_key TEXT NOT NULL,
            environment TEXT NOT NULL DEFAULT 'live',
            redirect_uri TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            UNIQUE(channel, partner_id, environment)
          );
          CREATE INDEX IF NOT EXISTS idx_marketplace_apps_channel_cat ON marketplace_app_credentials(channel, app_category);
          CREATE INDEX IF NOT EXISTS idx_marketplace_apps_partner_id ON marketplace_app_credentials(partner_id);

          CREATE TABLE IF NOT EXISTS shop_app_authorizations (
            id TEXT PRIMARY KEY,
            shop_pk TEXT NOT NULL,
            shop_id TEXT NOT NULL,
            app_id TEXT NOT NULL,
            app_category TEXT NOT NULL,
            encrypted_access_token TEXT,
            encrypted_refresh_token TEXT,
            token_expire_at INTEGER,
            auth_status TEXT NOT NULL DEFAULT 'ACTIVE',
            scope TEXT,
            verified_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            UNIQUE(shop_pk, app_id)
          );
          CREATE INDEX IF NOT EXISTS idx_shop_app_auth_shop_pk ON shop_app_authorizations(shop_pk);
          CREATE INDEX IF NOT EXISTS idx_shop_app_auth_shop_id ON shop_app_authorizations(shop_id);
        `);
      } catch {
        // Table or index might already exist or DDL execution unsupported on mock
      }
    }
  }

  /**
   * Registers or updates Open Platform app credentials with AES-256-GCM encryption.
   */
  async registerApp(
    db: D1Database,
    params: {
      readonly channel: string;
      readonly appCategory: AppCategory;
      readonly partnerId: string;
      readonly partnerKey: string;
      readonly appName?: string;
      readonly environment?: 'live' | 'test';
      readonly redirectUri?: string;
    }
  ): Promise<string> {
    const channel = params.channel.trim().toLowerCase();
    const partnerId = params.partnerId.trim();
    const partnerKey = params.partnerKey.trim();
    const appCategory = params.appCategory;
    const environment = params.environment || 'live';

    if (!partnerId || !/^\d+$/.test(partnerId)) {
      throw new Error('INVALID_PARTNER_ID: Partner ID must be non-empty numeric string.');
    }
    if (!partnerKey || partnerKey.length < 16) {
      throw new Error('INVALID_PARTNER_KEY: Partner Key must be at least 16 characters.');
    }

    const appId = `${channel}_${appCategory}_${partnerId}`;
    const encryptedKey = await encryptSecret(partnerKey, this.masterKey);
    const now = Date.now();

    await this.ensureAppTables(db);

    const defaultNames: Record<AppCategory, string> = {
      inhouse: 'Bán hàng / Đơn hàng (In-House)',
      ads: 'Quảng cáo (Shopee Ads)',
      video: 'Shopee Video Management',
    };
    const appName = params.appName?.trim() || defaultNames[appCategory] || `App ${partnerId}`;

    await db.prepare(`
      INSERT INTO marketplace_app_credentials (
        app_id, channel, app_category, app_name, partner_id, encrypted_partner_key, environment, redirect_uri, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(app_id) DO UPDATE SET
        app_name = COALESCE(excluded.app_name, marketplace_app_credentials.app_name),
        encrypted_partner_key = excluded.encrypted_partner_key,
        redirect_uri = COALESCE(excluded.redirect_uri, marketplace_app_credentials.redirect_uri),
        updated_at = excluded.updated_at;
    `).bind(
      appId,
      channel,
      appCategory,
      appName,
      partnerId,
      encryptedKey,
      environment,
      params.redirectUri || null,
      now,
      now
    ).run();

    return appId;
  }

  /**
   * Retrieves and decrypts app credentials by appId.
   */
  async getDecryptedApp(db: D1Database, appId: string): Promise<DecryptedMarketplaceApp | null> {
    await this.ensureAppTables(db);
    const row = await db.prepare(
      'SELECT * FROM marketplace_app_credentials WHERE app_id = ? LIMIT 1'
    ).bind(appId).first<MarketplaceAppRecord>();

    if (!row) return null;
    const partnerKey = await decryptSecret(row.encrypted_partner_key, this.masterKey, this.historicalKeys);

    return {
      appId: row.app_id,
      channel: row.channel,
      appCategory: row.app_category,
      appName: row.app_name,
      partnerId: row.partner_id,
      partnerKey,
      environment: row.environment,
      redirectUri: row.redirect_uri,
    };
  }

  /**
   * Retrieves and decrypts app credentials by channel and partnerId.
   */
  async getDecryptedAppByPartnerId(db: D1Database, channel: string, partnerId: string): Promise<DecryptedMarketplaceApp | null> {
    await this.ensureAppTables(db);
    const row = await db.prepare(
      'SELECT * FROM marketplace_app_credentials WHERE channel = ? AND partner_id = ? LIMIT 1'
    ).bind(channel, partnerId).first<MarketplaceAppRecord>();

    if (!row) return null;
    const partnerKey = await decryptSecret(row.encrypted_partner_key, this.masterKey, this.historicalKeys);

    return {
      appId: row.app_id,
      channel: row.channel,
      appCategory: row.app_category,
      appName: row.app_name,
      partnerId: row.partner_id,
      partnerKey,
      environment: row.environment,
      redirectUri: row.redirect_uri,
    };
  }

  /**
   * Lists registered marketplace apps with masked keys for safe UI inspection.
   */
  async listMaskedApps(db: D1Database, channel?: string): Promise<ReadonlyArray<MaskedMarketplaceApp>> {
    await this.ensureAppTables(db);
    const query = channel
      ? 'SELECT * FROM marketplace_app_credentials WHERE channel = ? ORDER BY created_at ASC'
      : 'SELECT * FROM marketplace_app_credentials ORDER BY created_at ASC';
    const stmt = channel ? db.prepare(query).bind(channel) : db.prepare(query);
    const rows = (await stmt.all<MarketplaceAppRecord>()).results || [];

    return rows.map(r => ({
      appId: r.app_id,
      channel: r.channel,
      appCategory: r.app_category,
      appName: r.app_name || `App ${r.partner_id}`,
      partnerId: r.partner_id,
      partnerKeyMasked: maskSensitiveKey(r.encrypted_partner_key),
      environment: r.environment,
      redirectUri: r.redirect_uri,
      createdAt: r.created_at,
    }));
  }

  /**
   * Attaches or updates an authorized app grant to a shop.
   * Guarantees that multiple apps (In-House, Ads, Video) belong to ONE canonical shop record.
   * Enforces row change verification, ciphertext readback, and authentic verification status (F61, F62).
   */
  async saveShopAppAuthorization(
    db: D1Database,
    params: {
      readonly shopPk: string;
      readonly shopId: string;
      readonly appId: string;
      readonly appCategory: AppCategory;
      readonly tokens: ChannelTokenPair;
      readonly scope?: string;
      readonly authStatus?: string;
      readonly verifiedAt?: number | null;
    }
  ): Promise<void> {
    await this.ensureAppTables(db);
    const authId = `${params.shopPk}_${params.appId}`;
    const encAccessToken = await encryptSecret(params.tokens.accessToken, this.masterKey);
    const encRefreshToken = await encryptSecret(params.tokens.refreshToken, this.masterKey);
    const now = Date.now();
    const effectiveStatus = params.authStatus || (params.verifiedAt ? 'VERIFIED' : 'TOKEN_STORED');
    const effectiveVerifiedAt = params.verifiedAt !== undefined ? params.verifiedAt : null;

    const res = await db.prepare(`
      INSERT INTO shop_app_authorizations (
        id, shop_pk, shop_id, app_id, app_category,
        encrypted_access_token, encrypted_refresh_token, token_expire_at,
        auth_status, scope, verified_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(shop_pk, app_id) DO UPDATE SET
        encrypted_access_token = excluded.encrypted_access_token,
        encrypted_refresh_token = excluded.encrypted_refresh_token,
        token_expire_at = excluded.token_expire_at,
        auth_status = excluded.auth_status,
        scope = COALESCE(excluded.scope, shop_app_authorizations.scope),
        verified_at = COALESCE(excluded.verified_at, shop_app_authorizations.verified_at),
        updated_at = excluded.updated_at;
    `).bind(
      authId,
      params.shopPk,
      params.shopId,
      params.appId,
      params.appCategory,
      encAccessToken,
      encRefreshToken,
      params.tokens.expireAtEpochMs || null,
      effectiveStatus,
      params.scope || null,
      effectiveVerifiedAt,
      now,
      now
    ).run();

    const changes = Number(res?.meta?.changes ?? 0);
    if (changes < 1) {
      throw new Error(`PERSIST_APP_GRANT_FAILED: Expected row write for grant ${authId}, got changes: ${changes}`);
    }

    // Readback verification for data consistency and anti-tamper (Rule 10, Rule 29)
    const readback = await db.prepare(
      'SELECT id, encrypted_access_token, encrypted_refresh_token, auth_status, verified_at FROM shop_app_authorizations WHERE id = ? LIMIT 1'
    ).bind(authId).first<{
      id: string;
      encrypted_access_token: string | null;
      encrypted_refresh_token: string | null;
      auth_status: string;
      verified_at: number | null;
    }>();

    if (!readback) {
      throw new Error(`PERSIST_VERIFICATION_FAILED: Readback failed for grant ${authId} in D1.`);
    }
    if (readback.encrypted_access_token !== encAccessToken) {
      throw new Error(`PERSIST_VERIFICATION_FAILED: Stored access_token mismatch for grant ${authId}.`);
    }
    if (readback.encrypted_refresh_token !== encRefreshToken) {
      throw new Error(`PERSIST_VERIFICATION_FAILED: Stored refresh_token mismatch for grant ${authId}.`);
    }
    if (readback.auth_status !== effectiveStatus) {
      throw new Error(`PERSIST_VERIFICATION_FAILED: Stored auth_status ${readback.auth_status} does not match expected ${effectiveStatus}.`);
    }
  }

  /**
   * Lists all app authorizations attached to a shop with status and expiration check.
   */
  async getShopAppAuthorizations(
    db: D1Database,
    shopPk: string
  ): Promise<ReadonlyArray<MaskedShopAppAuthorization>> {
    await this.ensureAppTables(db);
    const rows = (await db.prepare(`
      SELECT 
        a.id, a.app_id, a.app_category, a.token_expire_at, a.auth_status, a.verified_at,
        c.app_name, c.partner_id
      FROM shop_app_authorizations a
      LEFT JOIN marketplace_app_credentials c ON a.app_id = c.app_id
      WHERE a.shop_pk = ?
      ORDER BY a.created_at ASC
    `).bind(shopPk).all<{
      id: string;
      app_id: string;
      app_category: AppCategory;
      token_expire_at: number | null;
      auth_status: string;
      verified_at: number | null;
      app_name: string | null;
      partner_id: string | null;
    }>()).results || [];

    const now = Date.now();
    return rows.map(r => ({
      id: r.id,
      appId: r.app_id,
      appCategory: r.app_category,
      appName: r.app_name || r.app_id,
      partnerId: r.partner_id || '',
      authStatus: r.auth_status,
      tokenExpireAt: r.token_expire_at,
      verifiedAt: r.verified_at,
      isExpired: Boolean(r.token_expire_at && r.token_expire_at < now),
    }));
  }
}
