/**
 * Single-Flight OAuth Token Manager & Atomic D1 Vault Rotation (Rule 10, Rule 22, Rule 28)
 * Prevents concurrent token refresh stampedes (Token Invalidation) when multiple requests
 * hit an expiring Shopee (4h) or Lazada (30d) access token simultaneously.
 */

import { encryptSecret, decryptSecret } from '../../core/crypto-vault.ts';
import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import type {
  ChannelAuthContext,
  ChannelTokenPair,
  ShopAppCredentials,
} from '../../../../packages/contracts/channel-connector.contract.ts';
import { ShopCredentialsService } from './shop-credentials.service.ts';
import {
  MarketplaceAppsService,
  type ShopAppAuthorizationRecord,
  type AppCategory,
} from './marketplace-apps.service.ts';

const DEFAULT_REFRESH_BUFFER_MS = 15 * 60 * 1000; // Refresh 15 minutes before expiry

export class TokenManagerService {
  private readonly masterKey: string;
  private readonly credentialsService: ShopCredentialsService;
  private readonly inFlightRefreshes = new Map<string, Promise<ChannelTokenPair>>();

  constructor(masterKey: string, historicalKeys: string[] = []) {
    this.masterKey = masterKey;
    this.credentialsService = new ShopCredentialsService(masterKey, historicalKeys);
  }

  /**
   * Checks whether an access token is missing or within the refresh buffer window.
   */
  isTokenExpiringSoon(tokens?: ChannelTokenPair, bufferMs: number = DEFAULT_REFRESH_BUFFER_MS): boolean {
    if (!tokens || !tokens.accessToken || !tokens.refreshToken) {
      return true;
    }
    if (!tokens.expireAtEpochMs || tokens.expireAtEpochMs <= 0) {
      return false;
    }
    return tokens.expireAtEpochMs - Date.now() <= bufferMs;
  }

  /**
   * Persists newly obtained or rotated tokens into Cloudflare D1 with AES-256-GCM encryption.
   * Uses optimistic compare-and-swap on `token_expire_at` when `expectedPreviousExpireAt` is provided.
   */
  async persistTokens(
    db: D1Database,
    params: {
      readonly channel: string;
      readonly shopId: string;
      readonly tokens: ChannelTokenPair;
      readonly expectedPreviousExpireAt?: number | null;
    }
  ): Promise<void> {
    const now = Date.now();
    const accessTokenEnc = await encryptSecret(params.tokens.accessToken, this.masterKey);
    const refreshTokenEnc = await encryptSecret(params.tokens.refreshToken, this.masterKey);

    if (params.expectedPreviousExpireAt !== undefined) {
      const sql = `
        UPDATE shops
        SET access_token = ?,
            refresh_token = ?,
            token_expire_at = ?,
            auth_status = 'ACTIVE',
            updated_at = ?
        WHERE channel = ?
          AND shop_id = ?
          AND (token_expire_at IS NULL OR token_expire_at = ?);
      `;
      const res = await db
        .prepare(sql)
        .bind(
          accessTokenEnc,
          refreshTokenEnc,
          params.tokens.expireAtEpochMs,
          now,
          params.channel,
          params.shopId,
          params.expectedPreviousExpireAt
        )
        .run();
      const changes = res?.meta?.changes;
      if (typeof changes !== 'number' || changes !== 1) {
        throw new Error(
          `PERSIST_FAILED: Expected exactly 1 row updated for shop ${params.channel}:${params.shopId} (optimistic lock mismatch or shop missing). Changes: ${changes}`
        );
      }
      const readback = await db.prepare(
        'SELECT auth_status, access_token, refresh_token, token_expire_at FROM shops WHERE channel = ? AND shop_id = ? LIMIT 1'
      ).bind(params.channel, params.shopId).first<{ auth_status: string; access_token: string | null; refresh_token: string | null; token_expire_at: number | null }>();
      if (!readback || readback.auth_status !== 'ACTIVE') {
        throw new Error(`PERSIST_VERIFICATION_FAILED: D1 readback failed or inactive for shop ${params.channel}:${params.shopId}`);
      }
      if (!readback.access_token || readback.access_token !== accessTokenEnc) {
        throw new Error(`PERSIST_VERIFICATION_FAILED: Stored access_token does not match newly encrypted token for shop ${params.channel}:${params.shopId}`);
      }
      if (!readback.refresh_token || readback.refresh_token !== refreshTokenEnc) {
        throw new Error(`PERSIST_VERIFICATION_FAILED: Stored refresh_token does not match newly encrypted token for shop ${params.channel}:${params.shopId}`);
      }
      if (readback.token_expire_at !== params.tokens.expireAtEpochMs) {
        throw new Error(`PERSIST_VERIFICATION_FAILED: Stored token_expire_at does not match expected expiry for shop ${params.channel}:${params.shopId}`);
      }
      return;
    }

    const res = await db
      .prepare(
        `
        UPDATE shops
        SET access_token = ?,
            refresh_token = ?,
            token_expire_at = ?,
            auth_status = 'ACTIVE',
            updated_at = ?
        WHERE channel = ? AND shop_id = ?;
      `
      )
      .bind(
        accessTokenEnc,
        refreshTokenEnc,
        params.tokens.expireAtEpochMs,
        now,
        params.channel,
        params.shopId
      )
      .run();
    const changes = res?.meta?.changes;
    if (typeof changes !== 'number' || changes !== 1) {
      throw new Error(
        `PERSIST_FAILED: Expected exactly 1 row updated for shop ${params.channel}:${params.shopId}. Changes: ${changes}`
      );
    }

    const readback = await db.prepare(
      'SELECT auth_status, access_token, refresh_token, token_expire_at FROM shops WHERE channel = ? AND shop_id = ? LIMIT 1'
    ).bind(params.channel, params.shopId).first<{ auth_status: string; access_token: string | null; refresh_token: string | null; token_expire_at: number | null }>();
    if (!readback || readback.auth_status !== 'ACTIVE') {
      throw new Error(`PERSIST_VERIFICATION_FAILED: D1 readback failed or inactive for shop ${params.channel}:${params.shopId}`);
    }
    if (!readback.access_token || readback.access_token !== accessTokenEnc) {
      throw new Error(`PERSIST_VERIFICATION_FAILED: Stored access_token does not match newly encrypted token for shop ${params.channel}:${params.shopId}`);
    }
    if (!readback.refresh_token || readback.refresh_token !== refreshTokenEnc) {
      throw new Error(`PERSIST_VERIFICATION_FAILED: Stored refresh_token does not match newly encrypted token for shop ${params.channel}:${params.shopId}`);
    }
    if (readback.token_expire_at !== params.tokens.expireAtEpochMs) {
      throw new Error(`PERSIST_VERIFICATION_FAILED: Stored token_expire_at does not match expected expiry for shop ${params.channel}:${params.shopId}`);
    }
  }

  /**
   * Exchanges OAuth callback authorization code via channel connector and stores encrypted tokens.
   * Supports new shop onboarding where shop record is created dynamically after OAuth callback.
   */
  async completeOAuthCallback(
    db: D1Database,
    registry: ConnectorRegistry,
    params: {
      readonly channel: string;
      readonly shopId: string;
      readonly code: string;
      readonly credentials?: ShopAppCredentials;
      readonly appCategory?: string;
    }
  ): Promise<ChannelTokenPair> {
    const decrypted = await this.credentialsService.getDecryptedShop(db, params.channel, params.shopId);
    let appCreds = params.credentials;
    if (!appCreds) {
      if (!decrypted) {
        throw new Error(`SHOP_NOT_FOUND: Cannot complete OAuth for unregistered shop ${params.channel}:${params.shopId}`);
      }
      appCreds = decrypted.credentials;
    }

    if (!appCreds.partnerKey || !appCreds.partnerId) {
      throw new Error(`APP_CREDENTIAL_MISSING: Shop ${params.channel}:${params.shopId} lacks partnerKey or partnerId in D1.`);
    }

    const connector = registry.resolve(params.channel);
    if (!connector.exchangeCodeForToken) {
      throw new Error(`OAUTH_EXCHANGE_UNSUPPORTED: Connector ${params.channel} does not implement exchangeCodeForToken.`);
    }

    const tokenPair = await connector.exchangeCodeForToken(appCreds, params.code);

    const isMainInHouse = !params.appCategory || params.appCategory === 'inhouse';

    if (!decrypted) {
      // Dynamic creation of shop record upon receiving first vendor callback
      // If In-House app is authorized first: initialize partner_id, partner_key, and main tokens
      // If Ads/Video app is authorized first: create canonical shop row with null partner credentials and null main tokens
      await this.credentialsService.upsertShop(db, {
        id: `${params.channel}_${params.shopId}`,
        channel: params.channel,
        shop_id: params.shopId,
        shop_name: `Gian hàng ${params.channel.toUpperCase()} ${params.shopId}`,
        app_category: 'inhouse',
        partner_id: isMainInHouse ? appCreds.partnerId : undefined,
        partner_key: isMainInHouse ? appCreds.partnerKey : undefined,
        redirect_url: isMainInHouse ? appCreds.redirectUrl : undefined,
        access_token: isMainInHouse ? tokenPair.accessToken : undefined,
        refresh_token: isMainInHouse ? tokenPair.refreshToken : undefined,
        token_expire_at: isMainInHouse ? tokenPair.expireAtEpochMs : undefined,
      });
    } else {
      // Shop row already exists in `shops` table
      if (isMainInHouse) {
        // If shop existed but lacked partner_id or partner_key (e.g. Video/Ads was created first),
        // or this is In-House authorization: update partner credentials and main tokens!
        if (!decrypted.credentials.partnerKey || !decrypted.credentials.partnerId) {
          await this.credentialsService.upsertShop(db, {
            id: `${params.channel}_${params.shopId}`,
            channel: params.channel,
            shop_id: params.shopId,
            shop_name: decrypted.shopRecord.shop_name || `Gian hàng ${params.channel.toUpperCase()} ${params.shopId}`,
            app_category: 'inhouse',
            partner_id: appCreds.partnerId,
            partner_key: appCreds.partnerKey,
            redirect_url: appCreds.redirectUrl,
            access_token: tokenPair.accessToken,
            refresh_token: tokenPair.refreshToken,
            token_expire_at: tokenPair.expireAtEpochMs,
          });
        } else {
          await this.persistTokens(db, {
            channel: params.channel,
            shopId: params.shopId,
            tokens: tokenPair,
          });
        }
      }
      // CRITICAL FOR F60: When isMainInHouse is FALSE (e.g. ads or video),
      // DO NOT CALL persistTokens()!
      // Do NOT modify shops.partner_id, shops.partner_key, shops.access_token, or shops.refresh_token!
    }

    return tokenPair;
  }

  /**
   * Single-Flight Token Refresh:
   * Coalesces concurrent refresh calls for the same `${channel}:${shopId}` into a single HTTP request,
   * then atomically rotates both access_token and refresh_token in D1.
   */
  async ensureValidShopAuth(
    db: D1Database,
    registry: ConnectorRegistry,
    params: {
      readonly channel: string;
      readonly shopId: string;
      readonly appCategory?: string;
      readonly appId?: string;
      readonly forceRefresh?: boolean;
      readonly bufferMs?: number;
    }
  ): Promise<ChannelAuthContext> {
    const isMainInHouse = !params.appCategory || params.appCategory === 'inhouse';

    if (!isMainInHouse) {
      // Secondary Marketplace App (e.g. Shopee Ads, Shopee Video) Token Management (F60)
      const appsService = new MarketplaceAppsService(this.masterKey);
      await appsService.ensureAppTables(db);
      const shopPk = `${params.channel}_${params.shopId}`;
      const appCat = params.appCategory as AppCategory;

      const row = await db.prepare(
        'SELECT * FROM shop_app_authorizations WHERE shop_pk = ? AND app_category = ? LIMIT 1'
      ).bind(shopPk, appCat).first<ShopAppAuthorizationRecord>();

      if (!row || !row.encrypted_refresh_token) {
        throw new Error(`MISSING_REFRESH_TOKEN: Grant for app ${appCat} on shop ${params.channel}:${params.shopId} not found or missing refresh token.`);
      }

      const appCred = await appsService.getDecryptedApp(db, row.app_id);
      if (!appCred) {
        throw new Error(`APP_CREDENTIAL_MISSING: Credentials for ${row.app_id} not found.`);
      }

      const currentAccessToken = row.encrypted_access_token ? await decryptSecret(row.encrypted_access_token, this.masterKey) : '';
      const currentRefreshToken = await decryptSecret(row.encrypted_refresh_token, this.masterKey);

      const currentTokens: ChannelTokenPair = {
        accessToken: currentAccessToken,
        refreshToken: currentRefreshToken,
        expireAtEpochMs: row.token_expire_at ?? undefined,
      };

      const shouldRefresh =
        Boolean(params.forceRefresh) || this.isTokenExpiringSoon(currentTokens, params.bufferMs);

      if (!shouldRefresh) {
        return {
          tenantId: 'inhouse_default',
          shopId: params.shopId,
          channelId: params.channel,
          credentials: {
            channelId: params.channel,
            shopId: params.shopId,
            partnerId: appCred.partnerId,
            partnerKey: appCred.partnerKey,
            adsPartnerId: appCat === 'ads' ? appCred.partnerId : undefined,
            adsPartnerKey: appCat === 'ads' ? appCred.partnerKey : undefined,
            environment: (appCred.environment as any) || 'live',
          },
          tokens: currentTokens,
        };
      }

      const flightKey = `${params.channel}:${params.shopId}:${appCat}`;
      let pending = this.inFlightRefreshes.get(flightKey);

      if (!pending) {
        pending = (async () => {
          const connector = registry.resolve(params.channel);
          if (!connector.refreshAccessToken) {
            throw new Error(
              `TOKEN_REFRESH_UNSUPPORTED: Connector ${params.channel} does not implement refreshAccessToken.`
            );
          }

          const rotated = await connector.refreshAccessToken(
            {
              channelId: params.channel,
              shopId: params.shopId,
              partnerId: appCred.partnerId,
              partnerKey: appCred.partnerKey,
              adsPartnerId: appCat === 'ads' ? appCred.partnerId : undefined,
              adsPartnerKey: appCat === 'ads' ? appCred.partnerKey : undefined,
              environment: (appCred.environment as any) || 'live',
            },
            currentRefreshToken
          );

          // Save rotated tokens ONLY in shop_app_authorizations row! (F60)
          await appsService.saveShopAppAuthorization(db, {
            shopPk,
            shopId: params.shopId,
            appId: row.app_id,
            appCategory: row.app_category,
            tokens: rotated,
          });

          // If Ads, update legacy ads columns for backward compatibility (NEVER touches main columns!)
          if (appCat === 'ads') {
            const encAdsAccess = await encryptSecret(rotated.accessToken, this.masterKey);
            const encAdsRefresh = await encryptSecret(rotated.refreshToken, this.masterKey);
            await db.prepare(`
              UPDATE shops
              SET ads_access_token = ?,
                  ads_refresh_token = ?,
                  updated_at = ?
              WHERE channel = ? AND shop_id = ?;
            `).bind(encAdsAccess, encAdsRefresh, Date.now(), params.channel, params.shopId).run();
          }

          return rotated;
        })().finally(() => {
          this.inFlightRefreshes.delete(flightKey);
        });

        this.inFlightRefreshes.set(flightKey, pending);
      }

      const freshTokens = await pending;

      return {
        tenantId: 'inhouse_default',
        shopId: params.shopId,
        channelId: params.channel,
        credentials: {
          channelId: params.channel,
          shopId: params.shopId,
          partnerId: appCred.partnerId,
          partnerKey: appCred.partnerKey,
          adsPartnerId: appCat === 'ads' ? appCred.partnerId : undefined,
          adsPartnerKey: appCat === 'ads' ? appCred.partnerKey : undefined,
          environment: (appCred.environment as any) || 'live',
        },
        tokens: freshTokens,
      };
    }

    // Default: Canonical In-House Shop Credentials & Tokens (Rule 21.9)
    const decrypted = await this.credentialsService.getDecryptedShop(db, params.channel, params.shopId);
    if (!decrypted) {
      throw new Error(`SHOP_NOT_FOUND: Shop ${params.channel}:${params.shopId} is not configured.`);
    }

    const currentTokens = decrypted.tokens;
    const shouldRefresh =
      Boolean(params.forceRefresh) || this.isTokenExpiringSoon(currentTokens, params.bufferMs);

    if (!shouldRefresh && currentTokens) {
      return {
        tenantId: 'inhouse_default',
        shopId: decrypted.shopRecord.shop_id,
        channelId: decrypted.shopRecord.channel,
        credentials: decrypted.credentials,
        tokens: currentTokens,
      };
    }

    if (!currentTokens?.refreshToken) {
      throw new Error(
        `MISSING_REFRESH_TOKEN: Shop ${params.channel}:${params.shopId} has no refresh token. Re-authorize via OAuth.`
      );
    }

    const flightKey = `${params.channel}:${params.shopId}:${params.appCategory || params.appId || 'inhouse'}`;
    let pending = this.inFlightRefreshes.get(flightKey);

    if (!pending) {
      pending = (async () => {
        const connector = registry.resolve(params.channel);
        if (!connector.refreshAccessToken) {
          throw new Error(
            `TOKEN_REFRESH_UNSUPPORTED: Connector ${params.channel} does not implement refreshAccessToken.`
          );
        }

        const rotated = await connector.refreshAccessToken(
          decrypted.credentials,
          currentTokens.refreshToken
        );

        await this.persistTokens(db, {
          channel: params.channel,
          shopId: params.shopId,
          tokens: rotated,
          expectedPreviousExpireAt: decrypted.shopRecord.token_expire_at ?? null,
        });

        return rotated;
      })().finally(() => {
        this.inFlightRefreshes.delete(flightKey);
      });

      this.inFlightRefreshes.set(flightKey, pending);
    }

    const freshTokens = await pending;

    return {
      tenantId: 'inhouse_default',
      shopId: decrypted.shopRecord.shop_id,
      channelId: decrypted.shopRecord.channel,
      credentials: decrypted.credentials,
      tokens: freshTokens,
    };
  }
}
