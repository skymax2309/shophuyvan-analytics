import type { OrderPeriodSummary } from './order.service.ts';

export const ORDER_READ_CACHE_MAX_ENTRIES = 256;

export type OrderCursorMode = 'created_at' | 'updated_at';

export interface OrderCursorPayload {
  readonly m: OrderCursorMode;
  readonly ts: number;
  readonly id: string;
}

export interface OrderReadCacheScopeInput {
  readonly tenantId?: string;
  readonly role?: string;
  readonly shopId?: string;
  readonly allowedShopIds?: ReadonlyArray<string>;
}

interface ResolvedOrderReadScope {
  readonly scopePrefix: string;
  readonly kind: 'ADMIN_ALL' | 'SHOP' | 'SHOPS' | 'FORBIDDEN';
  readonly shopId?: string;
  readonly shopIds?: ReadonlySet<string>;
}

interface TimedCacheEntry<T> {
  readonly value: T;
  readonly expiresAt: number;
  readonly scope: ResolvedOrderReadScope;
}

const orderCountCacheByDb = new WeakMap<object, Map<string, TimedCacheEntry<number>>>();
const orderPeriodSummaryCacheByDb = new WeakMap<
  object,
  Map<string, TimedCacheEntry<OrderPeriodSummary>>
>();
const mutationEpochByDb = new WeakMap<object, number>();

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const MAX_CURSOR_LENGTH = 1024;

function resolveOrderReadScope(scope: OrderReadCacheScopeInput): ResolvedOrderReadScope {
  const cleanTenant = typeof scope.tenantId === 'string' && scope.tenantId.trim() ? scope.tenantId.trim() : 'default';
  const cleanRole = typeof scope.role === 'string' && scope.role.trim() ? scope.role.trim().toUpperCase() : 'UNSPECIFIED';
  const authPrefix = `t:${cleanTenant}|r:${cleanRole}|`;
  const cleanShopId = typeof scope.shopId === 'string' ? scope.shopId.trim() : '';

  const hasRestrictedAllowed =
    scope.allowedShopIds !== undefined && !scope.allowedShopIds.includes('*');
  const uniqueSorted = hasRestrictedAllowed
    ? Array.from(
        new Set(
          (scope.allowedShopIds || [])
            .map((id) => (typeof id === 'string' ? id.trim() : String(id ?? '').trim()))
            .filter(Boolean)
        )
      ).sort()
    : [];
  const allowedSet = hasRestrictedAllowed ? new Set(uniqueSorted) : undefined;

  if (hasRestrictedAllowed && uniqueSorted.length === 0) {
    return {
      scopePrefix: `${authPrefix}forbidden`,
      kind: 'FORBIDDEN',
    };
  }

  if (cleanShopId) {
    if (allowedSet && !allowedSet.has(cleanShopId)) {
      return {
        scopePrefix: `${authPrefix}forbidden`,
        kind: 'FORBIDDEN',
      };
    }
    return {
      scopePrefix: `${authPrefix}shop:${cleanShopId}`,
      kind: 'SHOP',
      shopId: cleanShopId,
    };
  }

  if (hasRestrictedAllowed) {
    return {
      scopePrefix: `${authPrefix}shops:${uniqueSorted.join(',')}`,
      kind: 'SHOPS',
      shopIds: allowedSet,
    };
  }

  return {
    scopePrefix: `${authPrefix}ADMIN_ALL`,
    kind: 'ADMIN_ALL',
  };
}

/**
 * Builds canonical RBAC scope prefix for order read caches.
 * Never collapses restricted `allowedShopIds` into `ADMIN_ALL`.
 */
export function buildOrderReadCacheScopePrefix(scope: OrderReadCacheScopeInput): string {
  return resolveOrderReadScope(scope).scopePrefix;
}

export function getOrderReadCacheMutationEpoch(db?: object): number {
  if (!db || typeof db !== 'object') {
    return 0;
  }
  return mutationEpochByDb.get(db) ?? 0;
}

function getOrCreateCacheMap<T>(
  cache: WeakMap<object, Map<string, TimedCacheEntry<T>>>,
  db: object
): Map<string, TimedCacheEntry<T>> {
  let map = cache.get(db);
  if (!map) {
    map = new Map<string, TimedCacheEntry<T>>();
    cache.set(db, map);
  }
  return map;
}

function readTimedEntry<T>(
  cache: WeakMap<object, Map<string, TimedCacheEntry<T>>>,
  db: object | undefined,
  key: string,
  nowMs: number = Date.now()
): T | undefined {
  if (!db || typeof db !== 'object') {
    return undefined;
  }
  const map = cache.get(db);
  if (!map) {
    return undefined;
  }
  const entry = map.get(key);
  if (!entry) {
    return undefined;
  }
  if (!(entry.expiresAt > nowMs)) {
    map.delete(key);
    return undefined;
  }
  return entry.value;
}

function writeTimedEntry<T>(
  cache: WeakMap<object, Map<string, TimedCacheEntry<T>>>,
  db: object | undefined,
  scope: OrderReadCacheScopeInput,
  key: string,
  value: T,
  ttlMs: number,
  expectedEpoch?: number,
  nowMs: number = Date.now()
): void {
  if (!db || typeof db !== 'object') {
    return;
  }
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    return;
  }
  if (expectedEpoch !== undefined && expectedEpoch !== getOrderReadCacheMutationEpoch(db)) {
    return;
  }

  const map = getOrCreateCacheMap(cache, db);
  if (map.has(key)) {
    map.delete(key);
  }

  if (map.size >= ORDER_READ_CACHE_MAX_ENTRIES) {
    for (const [entryKey, entryVal] of map) {
      if (!(entryVal.expiresAt > nowMs)) {
        map.delete(entryKey);
      }
    }
  }

  while (map.size >= ORDER_READ_CACHE_MAX_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    map.delete(oldestKey);
  }

  map.set(key, {
    value,
    expiresAt: nowMs + ttlMs,
    scope: resolveOrderReadScope(scope),
  });
}

function shouldInvalidateScope(scope: ResolvedOrderReadScope, targetShopId: string): boolean {
  if (scope.kind === 'FORBIDDEN') {
    return false;
  }
  if (scope.kind === 'ADMIN_ALL') {
    return true;
  }
  if (scope.kind === 'SHOP') {
    return scope.shopId === targetShopId;
  }
  return Boolean(scope.shopIds?.has(targetShopId));
}

function invalidateMapForShop<T>(
  cache: WeakMap<object, Map<string, TimedCacheEntry<T>>>,
  db: object,
  targetShopId?: string
): void {
  const map = cache.get(db);
  if (!map) {
    return;
  }
  if (!targetShopId) {
    map.clear();
    return;
  }
  for (const [key, entry] of map) {
    if (shouldInvalidateScope(entry.scope, targetShopId)) {
      map.delete(key);
    }
  }
}

export function getCachedOrderCount(
  db: object | undefined,
  key: string,
  nowMs: number = Date.now()
): number | undefined {
  return readTimedEntry(orderCountCacheByDb, db, key, nowMs);
}

export function setCachedOrderCount(
  db: object | undefined,
  scope: OrderReadCacheScopeInput,
  key: string,
  total: number,
  ttlMs: number,
  expectedEpoch?: number,
  nowMs: number = Date.now()
): void {
  writeTimedEntry(orderCountCacheByDb, db, scope, key, total, ttlMs, expectedEpoch, nowMs);
}

export function getCachedOrderPeriodSummary(
  db: object | undefined,
  key: string,
  nowMs: number = Date.now()
): OrderPeriodSummary | undefined {
  return readTimedEntry(orderPeriodSummaryCacheByDb, db, key, nowMs);
}

export function setCachedOrderPeriodSummary(
  db: object | undefined,
  scope: OrderReadCacheScopeInput,
  key: string,
  summary: OrderPeriodSummary,
  ttlMs: number,
  expectedEpoch?: number,
  nowMs: number = Date.now()
): void {
  writeTimedEntry(
    orderPeriodSummaryCacheByDb,
    db,
    scope,
    key,
    summary,
    ttlMs,
    expectedEpoch,
    nowMs
  );
}

/**
 * Invalidates scoped order read caches (`COUNT(*)` & `OrderPeriodSummary`) for a specific `db`.
 * When `shopId` is provided, evicts `ADMIN_ALL`, `shop:<shopId>`, and `shops:...` entries containing `<shopId>`.
 * When `shopId` is omitted, clears both maps for `db` without leaking across DB instances.
 */
export function invalidateOrderReadCache(db?: object, shopId?: string): void {
  if (!db || typeof db !== 'object') {
    return;
  }
  const nextEpoch = (mutationEpochByDb.get(db) ?? 0) + 1;
  mutationEpochByDb.set(db, nextEpoch);

  const cleanShopId = typeof shopId === 'string' ? shopId.trim() : '';
  invalidateMapForShop(orderCountCacheByDb, db, cleanShopId || undefined);
  invalidateMapForShop(orderPeriodSummaryCacheByDb, db, cleanShopId || undefined);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(raw: string): Uint8Array {
  const paddedLength = raw.length + ((4 - (raw.length % 4)) % 4);
  const base64 = raw.replace(/-/g, '+').replace(/_/g, '/').padEnd(paddedLength, '=');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeOrderCursor(payload: OrderCursorPayload): string {
  if (!payload || typeof payload !== 'object') {
    throw new Error('INVALID_ORDER_CURSOR: Cursor payload must be an object.');
  }
  if (payload.m !== 'created_at' && payload.m !== 'updated_at') {
    throw new Error('INVALID_ORDER_CURSOR: Cursor mode must be "created_at" or "updated_at".');
  }
  if (typeof payload.ts !== 'number' || !Number.isFinite(payload.ts) || !Number.isInteger(payload.ts)) {
    throw new Error('INVALID_ORDER_CURSOR: Cursor timestamp must be a finite integer.');
  }
  if (typeof payload.id !== 'string' || payload.id.trim().length === 0) {
    throw new Error('INVALID_ORDER_CURSOR: Cursor id must be a non-empty string.');
  }

  const serialized = JSON.stringify({
    m: payload.m,
    ts: payload.ts,
    id: payload.id,
  });
  return bytesToBase64Url(new TextEncoder().encode(serialized));
}

export function decodeOrderCursor(raw: string): OrderCursorPayload {
  if (typeof raw !== 'string') {
    throw new Error('INVALID_ORDER_CURSOR: Cursor must be a string.');
  }
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_CURSOR_LENGTH ||
    trimmed.length % 4 === 1 ||
    !BASE64URL_RE.test(trimmed)
  ) {
    throw new Error('INVALID_ORDER_CURSOR: Malformed base64url cursor token.');
  }

  let parsed: unknown;
  try {
    const bytes = base64UrlToBytes(trimmed);
    const jsonText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('INVALID_ORDER_CURSOR: Failed to decode cursor JSON payload.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('INVALID_ORDER_CURSOR: Cursor payload must decode to a JSON object.');
  }

  const obj = parsed as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== 3 || !('m' in obj) || !('ts' in obj) || !('id' in obj)) {
    throw new Error('INVALID_ORDER_CURSOR: Cursor payload contains unexpected or missing fields.');
  }

  const { m, ts, id } = obj;
  if (m !== 'created_at' && m !== 'updated_at') {
    throw new Error('INVALID_ORDER_CURSOR: Invalid cursor mode.');
  }
  if (typeof ts !== 'number' || !Number.isFinite(ts) || !Number.isInteger(ts)) {
    throw new Error('INVALID_ORDER_CURSOR: Invalid cursor timestamp.');
  }
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new Error('INVALID_ORDER_CURSOR: Invalid cursor id.');
  }

  return { m, ts, id };
}
