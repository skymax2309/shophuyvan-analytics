/**
 * Per-Shop Credentials & Token Isolation Service (Rule 10, Rule 22 & Rule 28)
 * Manages encrypted storage and retrieval of per-shop credentials in Cloudflare D1.
 */

import { encryptSecret, decryptSecret, maskSensitiveKey } from '../../core/crypto-vault.ts';
import type { ShopAppCredentials, ChannelTokenPair } from '../../../../packages/contracts/channel-connector.contract.ts';

/**
 * Checks if a key/secret string is masked, redacted, or a placeholder
 * to prevent overwriting existing encrypted credentials in D1.
 */
export function isMaskedOrPlaceholderKey(val: string | undefined | null): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.includes('•') || trimmed.includes('*')) return true;
  const lower = trimmed.toLowerCase();
  if (lower.includes('redacted') || lower.includes('placeholder')) return true;
  return false;
}

export interface ShopRecord {
  readonly id: string;
  readonly channel: string;
  readonly shop_id: string;
  readonly shop_name: string;
  readonly auth_status: string;
  readonly app_category: string;
  readonly environment: string;
  readonly partner_id?: string | null;
  readonly partner_key?: string | null;
  readonly redirect_url?: string | null;
  readonly chat_app_key?: string | null;
  readonly chat_app_secret?: string | null;
  readonly chat_callback_url?: string | null;
  readonly ads_partner_id?: string | null;
  readonly ads_partner_key?: string | null;
  readonly ads_redirect_url?: string | null;
  readonly ads_access_token?: string | null;
  readonly ads_refresh_token?: string | null;
  readonly access_token?: string | null;
  readonly refresh_token?: string | null;
  readonly token_expire_at?: number | null;
  readonly sync_orders: number;
  readonly sync_inventory: number;
  readonly created_at: number;
  readonly updated_at: number;
}

export interface MaskedShopRecord extends Omit<ShopRecord, 'partner_key' | 'chat_app_secret' | 'ads_partner_key' | 'access_token' | 'refresh_token'> {
  readonly partner_key_masked: string;
  readonly chat_app_secret_masked: string;
  readonly ads_partner_key_masked: string;
  readonly has_partner_key: boolean;
  readonly has_access_token: boolean;
}

export interface DecryptedShopCredentials {
  readonly shopRecord: ShopRecord;
  readonly credentials: ShopAppCredentials;
  readonly tokens?: ChannelTokenPair;
}

export class ShopCredentialsService {
  private readonly masterKey: string;
  private readonly historicalKeys: string[];

  constructor(masterKey: string, historicalKeys: string[] = []) {
    this.masterKey = masterKey;
    this.historicalKeys = historicalKeys;
  }

  /**
   * Saves or updates shop credentials with AES-256-GCM encryption
   */
  async upsertShop(db: D1Database, shop: {
    readonly id: string;
    readonly channel: string;
    readonly shop_id: string;
    readonly shop_name: string;
    readonly app_category?: string;
    readonly environment?: 'live' | 'test';
    readonly partner_id?: string;
    readonly partner_key?: string;
    readonly redirect_url?: string;
    readonly chat_app_key?: string;
    readonly chat_app_secret?: string;
    readonly chat_callback_url?: string;
    readonly ads_partner_id?: string;
    readonly ads_partner_key?: string;
    readonly ads_redirect_url?: string;
    readonly access_token?: string;
    readonly refresh_token?: string;
    readonly token_expire_at?: number;
  }): Promise<void> {
    const now = Date.now();

    // Encrypt sensitive secrets only if provided and not masked/placeholder.
    // If masked or placeholder, pass null so COALESCE preserves the existing encrypted credential in D1.
    const partnerKeyEnc = (!isMaskedOrPlaceholderKey(shop.partner_key)) ? await encryptSecret(shop.partner_key!, this.masterKey) : null;
    const chatAppSecretEnc = (!isMaskedOrPlaceholderKey(shop.chat_app_secret)) ? await encryptSecret(shop.chat_app_secret!, this.masterKey) : null;
    const adsPartnerKeyEnc = (!isMaskedOrPlaceholderKey(shop.ads_partner_key)) ? await encryptSecret(shop.ads_partner_key!, this.masterKey) : null;
    const accessTokenEnc = (!isMaskedOrPlaceholderKey(shop.access_token)) ? await encryptSecret(shop.access_token!, this.masterKey) : null;
    const refreshTokenEnc = (!isMaskedOrPlaceholderKey(shop.refresh_token)) ? await encryptSecret(shop.refresh_token!, this.masterKey) : null;

    const initialAuthStatus = (!isMaskedOrPlaceholderKey(shop.access_token)) ? 'ACTIVE' : 'UNVERIFIED';

    const query = `
      INSERT INTO shops (
        id, channel, shop_id, shop_name, app_category, environment,
        partner_id, partner_key, redirect_url,
        chat_app_key, chat_app_secret, chat_callback_url,
        ads_partner_id, ads_partner_key, ads_redirect_url,
        access_token, refresh_token, token_expire_at,
        created_at, updated_at, auth_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(channel, shop_id) DO UPDATE SET
        shop_name = COALESCE(excluded.shop_name, shops.shop_name),
        auth_status = CASE WHEN excluded.access_token IS NOT NULL THEN 'ACTIVE' ELSE shops.auth_status END,
        app_category = excluded.app_category,
        environment = excluded.environment,
        partner_id = COALESCE(excluded.partner_id, shops.partner_id),
        partner_key = COALESCE(excluded.partner_key, shops.partner_key),
        redirect_url = COALESCE(excluded.redirect_url, shops.redirect_url),
        chat_app_key = COALESCE(excluded.chat_app_key, shops.chat_app_key),
        chat_app_secret = COALESCE(excluded.chat_app_secret, shops.chat_app_secret),
        chat_callback_url = COALESCE(excluded.chat_callback_url, shops.chat_callback_url),
        ads_partner_id = COALESCE(excluded.ads_partner_id, shops.ads_partner_id),
        ads_partner_key = COALESCE(excluded.ads_partner_key, shops.ads_partner_key),
        ads_redirect_url = COALESCE(excluded.ads_redirect_url, shops.ads_redirect_url),
        access_token = COALESCE(excluded.access_token, shops.access_token),
        refresh_token = COALESCE(excluded.refresh_token, shops.refresh_token),
        token_expire_at = COALESCE(excluded.token_expire_at, shops.token_expire_at),
        updated_at = excluded.updated_at;
    `;

    const res = await db.prepare(query).bind(
      shop.id,
      shop.channel,
      shop.shop_id,
      shop.shop_name,
      shop.app_category ?? 'inhouse',
      shop.environment ?? 'live',
      shop.partner_id ?? null,
      partnerKeyEnc,
      shop.redirect_url ?? null,
      shop.chat_app_key ?? null,
      chatAppSecretEnc,
      shop.chat_callback_url ?? null,
      shop.ads_partner_id ?? null,
      adsPartnerKeyEnc,
      shop.ads_redirect_url ?? null,
      accessTokenEnc,
      refreshTokenEnc,
      shop.token_expire_at ?? null,
      now,
      now,
      initialAuthStatus
    ).run();

    if (!res || !res.meta || typeof res.meta.changes !== 'number' || !Number.isFinite(res.meta.changes) || res.meta.changes < 1) {
      throw new Error(`D1_WRITE_FAILED: Failed to upsert shop ${shop.channel}:${shop.shop_id} (changes < 1 or invalid metadata)`);
    }

    const readback = await db.prepare('SELECT id, channel, shop_id, shop_name, auth_status FROM shops WHERE channel = ? AND shop_id = ? LIMIT 1')
      .bind(shop.channel, shop.shop_id)
      .first<{ id: string; channel: string; shop_id: string; shop_name: string; auth_status: string }>();

    if (!readback) {
      throw new Error(`PERSISTENCE_READBACK_FAILED: Shop ${shop.channel}:${shop.shop_id} not found after write.`);
    }

    if (readback.channel !== shop.channel || readback.shop_id !== shop.shop_id) {
      throw new Error(`PERSISTENCE_READBACK_FAILED: Shop ${shop.channel}:${shop.shop_id} readback attributes mismatch.`);
    }
  }

  /**
   * Retrieves and decrypts credentials for a specific shop
   */
  async getDecryptedShop(db: D1Database, channel: string, shopId: string): Promise<DecryptedShopCredentials | null> {
    const raw = await db.prepare('SELECT * FROM shops WHERE channel = ? AND (shop_id = ? OR id = ?) LIMIT 1')
      .bind(channel, shopId, shopId)
      .first<ShopRecord>();

    if (!raw) return null;

    const partnerKey = raw.partner_key ? await decryptSecret(raw.partner_key, this.masterKey, this.historicalKeys) : undefined;
    const chatAppSecret = raw.chat_app_secret ? await decryptSecret(raw.chat_app_secret, this.masterKey, this.historicalKeys) : undefined;
    const adsPartnerKey = raw.ads_partner_key ? await decryptSecret(raw.ads_partner_key, this.masterKey, this.historicalKeys) : undefined;
    const accessToken = raw.access_token ? await decryptSecret(raw.access_token, this.masterKey, this.historicalKeys) : undefined;
    const refreshToken = raw.refresh_token ? await decryptSecret(raw.refresh_token, this.masterKey, this.historicalKeys) : undefined;

    const credentials: ShopAppCredentials = {
      channelId: raw.channel,
      shopId: raw.shop_id,
      environment: raw.environment === 'test' ? 'test' : 'live',
      partnerId: raw.partner_id ?? undefined,
      partnerKey,
      redirectUrl: raw.redirect_url ?? undefined,
      chatAppKey: raw.chat_app_key ?? undefined,
      chatAppSecret,
      chatCallbackUrl: raw.chat_callback_url ?? undefined,
      adsPartnerId: raw.ads_partner_id ?? undefined,
      adsPartnerKey,
      adsRedirectUrl: raw.ads_redirect_url ?? undefined,
    };

    const tokens: ChannelTokenPair | undefined = accessToken && refreshToken && raw.token_expire_at ? {
      accessToken,
      refreshToken,
      expireAtEpochMs: raw.token_expire_at,
    } : undefined;

    return {
      shopRecord: raw,
      credentials,
      tokens,
    };
  }

  /**
   * Deletes a shop record by id or shop_id
   */
  async deleteShop(db: D1Database, shopIdOrId: string): Promise<boolean> {
    const res = await db.prepare('DELETE FROM shops WHERE id = ? OR shop_id = ?')
      .bind(shopIdOrId, shopIdOrId)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  /**
   * Lists shops with masked sensitive credentials for safe UI consumption
   */
  async listMaskedShops(db: D1Database): Promise<ReadonlyArray<MaskedShopRecord>> {
    const result = await db.prepare('SELECT * FROM shops ORDER BY created_at DESC').all<ShopRecord>();
    const rows = result.results ?? [];

    return rows.map((r) => {
      const { partner_key, chat_app_secret, ads_partner_key, access_token, refresh_token, ...rest } = r;
      return {
        ...rest,
        partner_key_masked: maskSensitiveKey(partner_key),
        chat_app_secret_masked: maskSensitiveKey(chat_app_secret),
        ads_partner_key_masked: maskSensitiveKey(ads_partner_key),
        has_partner_key: Boolean(partner_key),
        has_access_token: Boolean(access_token),
      };
    });
  }
}
