/**
 * Master SKU to Channel Mapping Service (Rule 24, Rule 28)
 * Links internal Master SKUs to external shop listings with combo ratio support.
 */

import { catalogImageUrl, type NormalizedProductPage } from '../../../../../packages/contracts/channel-connector.contract.ts';

const inventoryReadRevisionByDb = new WeakMap<object, number>();

/** Returns the current per-D1 read-cache revision without leaking across DB instances. */
export function getInventoryReadRevision(db: D1Database): number {
  if (!db || typeof db !== 'object') return 0;
  return inventoryReadRevisionByDb.get(db as unknown as object) ?? 0;
}

/** Increments the per-D1 read-cache revision on catalog, recipe, or inventory mutations. */
export function bumpInventoryReadRevision(db: D1Database): number {
  if (!db || typeof db !== 'object') return 0;
  const key = db as unknown as object;
  const next = (inventoryReadRevisionByDb.get(key) ?? 0) + 1;
  inventoryReadRevisionByDb.set(key, next);
  return next;
}

export interface SkuChannelMappingEntity {
  readonly id: string;
  readonly tenant_id: string;
  readonly master_sku: string;
  readonly shop_id: string;
  readonly channel: string;
  readonly external_item_id: string;
  readonly external_sku: string;
  readonly auto_sync_stock: number;
  readonly ratio: number;
  readonly updated_at: number;
}

export interface SkuChannelMappingInput {
  readonly id?: string;
  readonly tenantId: string;
  readonly masterSku: string;
  readonly shopId: string;
  readonly channel: string;
  readonly externalItemId: string;
  readonly externalSku: string;
  readonly autoSyncStock?: boolean;
  readonly ratio?: number;
}

export interface ListMappingsParams {
  readonly tenantId?: string;
  readonly shopId?: string;
  readonly channel?: string;
  readonly masterSku?: string;
  readonly limit?: number;
  readonly offset?: number;
}

/** One sellable variant is a recipe of physical master SKUs; no virtual stock row. */
export interface RecipeComponent {
  readonly masterSku: string;
  readonly quantity: number;
}

export type RecipePreviewState = 'READY' | 'PENDING_MAPPING' | 'INVALID_BALANCE';

export interface RecipePreviewComponent extends RecipeComponent {
  readonly requiredQuantity: number;
  readonly productName: string | null;
  readonly physical: number | null;
  readonly reserved: number | null;
  readonly available: number | null;
  readonly sellableSets: number | null;
  readonly state: RecipePreviewState;
}

export interface RecipePreview {
  readonly scope: 'TOTAL';
  readonly poolAware: false;
  readonly requestedSets: number;
  readonly state: RecipePreviewState;
  readonly components: ReadonlyArray<RecipePreviewComponent>;
  readonly sellableSets: number | null;
  readonly canFulfillFromTotal: boolean;
}

export class RecipeValidationError extends Error {
  readonly code: string;
  readonly httpStatus: 400 | 404 | 409 | 503;
  constructor(code: string, message: string, httpStatus: 400 | 404 | 409 | 503 = 400) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
    this.name = 'RecipeValidationError';
  }
}

// Bound one D1 IN query below the platform's parameter ceiling.
const MAX_RECIPE_COMPONENTS = 50;

function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new RecipeValidationError('INVALID_RECIPE_QUANTITY', field + ' must be a positive safe integer.');
  }
  return value;
}

function validBalance(physical: unknown, reserved: unknown): boolean {
  return typeof physical === 'number' && typeof reserved === 'number' &&
    Number.isSafeInteger(physical) && Number.isSafeInteger(reserved) &&
    physical >= 0 && reserved >= 0 && reserved <= physical;
}

export interface VariantRecipeKey {
  readonly channel: string;
  readonly shopId: string;
  readonly itemId: string;
  readonly variantId: string;
}

export interface VariantRecipeDraft extends VariantRecipeKey {
  readonly id: string;
  readonly version: number;
  readonly activationState: 'DRAFT';
  readonly components: ReadonlyArray<RecipeComponent>;
  readonly createdAt: number;
}

interface RecipeDraftRow {
  id: string;
  channel: string;
  shop_id: string;
  item_id: string;
  variant_id: string;
  version: number;
  created_at: number;
  master_sku: string | null;
  quantity: number | null;
}

function exactIdentifier(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.length || value !== value.trim() || value.length > 256 ||
      /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new RecipeValidationError('INVALID_RECIPE_IDENTITY', field + ' must be a nonempty exact identifier.');
  }
  return value;
}

function recipeKey(input: unknown): VariantRecipeKey {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RecipeValidationError('INVALID_RECIPE_IDENTITY', 'A variant identity is required.');
  }
  const raw = input as Record<string, unknown>;
  return {
    channel: exactIdentifier(raw.channel, 'channel'),
    shopId: exactIdentifier(raw.shopId, 'shopId'),
    itemId: exactIdentifier(raw.itemId, 'itemId'),
    variantId: exactIdentifier(raw.variantId, 'variantId'),
  };
}

function recipeKeyValues(key: VariantRecipeKey): string[] {
  return [key.channel, key.shopId, key.itemId, key.variantId];
}

function recipeStorageError(err: unknown): never {
  if (/no such table:\s*(?:main\.)?inventory_variant_recipe_(?:versions|components)\b/i.test(String(err))) {
    throw new RecipeValidationError('MIGRATION_0014_REQUIRED', 'Recipe storage is not ready.', 503);
  }
  throw err;
}


const STALE_MARKETPLACE_STATUSES = new Set([
  'DELETED',
  'REMOVED',
  'SELLER_DELETE',
  'SHOPEE_DELETE',
  'BANNED',
  'STOPPED',
  'SUSPENDED',
  'INACTIVE',
  'DEACTIVATED',
  'UNLISTED',
  'ARCHIVED',
  'RETIRED',
  'STALE',
]);

function isStaleMarketplaceStatus(status: unknown): boolean {
  if (typeof status !== 'string') return false;
  return STALE_MARKETPLACE_STATUSES.has(status.trim().toUpperCase());
}

function buildStaleCatalogStatusExclusionSql(alias: string): string {
  const list = Array.from(STALE_MARKETPLACE_STATUSES).map((s) => `'${s}'`).join(',');
  return `UPPER(TRIM(COALESCE(json_extract(${alias}.content_json, '$.status'), ''))) NOT IN (${list})`;
}

function catalogExternalSkuTrimSql(alias: string): string {
  return `CASE WHEN json_type(${alias}.content_json, '$.externalSku') = 'text' THEN NULLIF(TRIM(json_extract(${alias}.content_json, '$.externalSku')), '') ELSE NULL END`;
}

function catalogManualUnlinkSql(alias: string): string {
  return `json_extract(${alias}.content_json, '$.manualUnlinkAt') IS NOT NULL`;
}

export interface CatalogScanWindow {
  readonly channel: string;
  readonly shopId: string;
  readonly revision: number;
  readonly completed: boolean;
  readonly updatedAt: number | null;
  readonly scanStartRevision: number | null;
}

export class SkuMappingService {
  /** Internal trusted-adapter persistence. No public import endpoint; caller must authenticate source and shop. */
  async saveCatalogPage(db: D1Database, page: NormalizedProductPage,
    input: {operationId:string;expectedRevision:number;cursor:string|null}) {
    const channel=page?.channelId, shopId=exactIdentifier(page?.shopId,'shopId');
    const source=channel==='shopee'?'SHOPEE_AVAILABLE':channel==='lazada'?'LAZADA_REPORTED':
      channel==='tiktok'?'TIKTOK_SELLER_CENTER_REPORTED':null;
    const invalid=()=>{throw new RecipeValidationError('CATALOG_PAGE_INVALID','Invalid catalog page or checkpoint.');};
    if(!source||!input||!Array.isArray(page.products)||page.products.length>500||typeof page.hasMore!=='boolean')invalid();
    const operationId=exactIdentifier(input.operationId,'operationId'), revision=input.expectedRevision;
    if(!Number.isSafeInteger(revision)||revision<0||revision>=Number.MAX_SAFE_INTEGER)invalid();
    const cursor=input.cursor;
    const validCursor=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9][0-9]*)$/.test(v)&&Number.isSafeInteger(Number(v));
    if(cursor!==null&&(!validCursor(cursor)||Number(cursor)<1))invalid();
    const next=page.hasMore?page.nextCursor:null;
    if(page.hasMore&&(!validCursor(next)||Number(next)<=Number(cursor??(channel==='tiktok'?'1':'0'))||!page.products.length))invalid();
    if(!page.hasMore&&page.nextCursor!==undefined)invalid();
    const boundedText=(v:unknown,max:number,nullable:boolean):string|null=>{
      if(v===null&&nullable)return null;
      if(typeof v!=='string'||!v.trim()||v.length>max||/[\u0000-\u001f\u007f]/u.test(v))invalid();
      return v as string;
    };
    const number=(v:unknown,integer:boolean):number|null=>{
      if(v===null)return null;
      if(typeof v!=='number'||!Number.isFinite(v)||v<0||(integer&&!Number.isSafeInteger(v)))invalid();
      return v as number;
    };
    const seen=new Set<string>();
    const products=page.products.map(v=>{
      if(!v||v.stockSource!==source||typeof v.externalItemId!=='string'||typeof v.externalVariantId!=='string'||
        !/^\d{1,64}$/.test(v.externalItemId)||!/^\d{1,64}$/.test(v.externalVariantId))invalid();
      const key=v.externalItemId+':'+v.externalVariantId;
      if(seen.has(key))invalid();seen.add(key);
      let imageUrl:string|null=null;
      if(v.imageUrl!==undefined){
        imageUrl=catalogImageUrl(v.imageUrl)??null;
        if(!imageUrl)invalid();
      }
      let itemImageUrl:string|undefined=undefined;
      if(v.itemImageUrl!==undefined){
        itemImageUrl=catalogImageUrl(v.itemImageUrl);
        if(!itemImageUrl)invalid();
      }
      let stockSemantic:'NET_AVAILABLE'|'GROSS_REPORTED'|'UNKNOWN'|undefined=undefined;
      if(v.stockSemantic!==undefined){
        if(v.stockSemantic!=='NET_AVAILABLE'&&v.stockSemantic!=='GROSS_REPORTED'&&v.stockSemantic!=='UNKNOWN')invalid();
        stockSemantic=v.stockSemantic;
      }
      let stockField:string|undefined=undefined;
      if(v.stockField!==undefined){
        stockField=boundedText(v.stockField,64,false)??undefined;
      }
      return {externalItemId:v.externalItemId,externalVariantId:v.externalVariantId,
        externalSku:boundedText(v.externalSku,256,true),title:boundedText(v.title,1024,false),
        variantName:boundedText(v.variantName,1024,true),price:number(v.price,false),
        stockQuantity:number(v.stockQuantity,true),stockSource:source,
        ...(stockSemantic?{stockSemantic}:{}),
        ...(stockField?{stockField}:{}),
        status:boundedText(v.status,256,true),imageUrl,
        ...(itemImageUrl?{itemImageUrl}:{})};
    }).sort((a,b)=>a.externalItemId<b.externalItemId?-1:a.externalItemId>b.externalItemId?1:a.externalVariantId<b.externalVariantId?-1:a.externalVariantId>b.externalVariantId?1:0);
    const json=JSON.stringify(products);
    const bytes=new TextEncoder().encode(json);
    if(bytes.length>512000)invalid();
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(JSON.stringify({cursor,next,revision,products}))))).map(b=>b.toString(16).padStart(2,'0')).join('');
    const receipt=()=>db.prepare('SELECT revision,payload_sha256,next_cursor,completed,variant_count FROM inventory_catalog_page_receipts WHERE channel=? AND shop_id=? AND operation_id=?')
      .bind(channel,shopId,operationId).first<{revision:number;payload_sha256:string;next_cursor:string|null;completed:number;variant_count:number}>();
    const verify=(r:NonNullable<Awaited<ReturnType<typeof receipt>>>,replayed:boolean,diff?:{changedCount:number;skippedCount:number})=>{
      if(r.payload_sha256!==digest)throw new RecipeValidationError('CATALOG_OPERATION_CONFLICT','Operation already used for a different page.',409);
      const changedCount=replayed?0:(diff?diff.changedCount:r.variant_count);
      const skippedCount=replayed?r.variant_count:(diff?diff.skippedCount:0);
      return {channel,shopId,revision:r.revision,nextCursor:r.next_cursor,completed:r.completed===1,variantCount:r.variant_count,changedCount,skippedCount,replayed};
    };
    const checkpoint=()=>db.prepare('SELECT revision,next_cursor,completed FROM inventory_catalog_checkpoints WHERE channel=? AND shop_id=?')
      .bind(channel,shopId).first<{revision:number;next_cursor:string|null;completed:number}>();
    try{
      const prior=await receipt();if(prior)return verify(prior,true);
      if(!await db.prepare('SELECT id FROM shops WHERE channel=? AND shop_id=?').bind(channel,shopId).first())
        throw new RecipeValidationError('CATALOG_SHOP_NOT_FOUND','Canonical shop not found.',404);
      const current=await checkpoint();
      if((current?.revision??0)!==revision||(current?.next_cursor??null)!==cursor)
        throw new RecipeValidationError('CATALOG_CHECKPOINT_CONFLICT','Reload the shop catalog checkpoint.',409);
      const now=Date.now(), done=page.hasMore?0:1;
      const floorKey = `catalog_scan_floor::${channel}::${shopId}`;
      const seenKey = `catalog_scan_seen::${channel}::${shopId}`;
      let continuitySupported = true;
      let effectiveFloor = 0;
      let priorSeenKeys: string[] = [];

      try {
        if (cursor === null) {
          if (current?.completed === 1 && revision > 0) {
            const floorRow = await db
              .prepare('SELECT value FROM system_auth_settings WHERE key = ? LIMIT 1')
              .bind(floorKey)
              .first<{ value?: string }>();
            let parsedFloor: { completedRevision?: number; effectiveScanStartRevision?: number } | null = null;
            if (floorRow?.value) {
              try {
                parsedFloor = JSON.parse(floorRow.value);
              } catch {
                parsedFloor = null;
              }
            }
            if (
              parsedFloor &&
              Number.isSafeInteger(parsedFloor.completedRevision) &&
              parsedFloor.completedRevision === revision &&
              Number.isSafeInteger(parsedFloor.effectiveScanStartRevision) &&
              Number(parsedFloor.effectiveScanStartRevision) >= 1
            ) {
              effectiveFloor = Number(parsedFloor.effectiveScanStartRevision);
            } else {
              const prevCompRow = await db
                .prepare(
                  `SELECT MAX(revision) AS prev_rev
                   FROM inventory_catalog_page_receipts
                   WHERE channel = ? AND shop_id = ? AND completed = 1 AND revision < ?`
                )
                .bind(channel, shopId, revision)
                .first<{ prev_rev: number | null }>();
              effectiveFloor = Number(prevCompRow?.prev_rev ?? 0) + 1;
            }
          }
        } else {
          const seenRow = await db
            .prepare('SELECT value FROM system_auth_settings WHERE key = ? LIMIT 1')
            .bind(seenKey)
            .first<{ value?: string }>();
          if (seenRow?.value) {
            try {
              const parsedSeen = JSON.parse(seenRow.value) as { effectiveFloor?: number; seenKeys?: unknown };
              if (
                Number.isSafeInteger(parsedSeen?.effectiveFloor) &&
                Number(parsedSeen.effectiveFloor) >= 1 &&
                Array.isArray(parsedSeen?.seenKeys)
              ) {
                effectiveFloor = Number(parsedSeen.effectiveFloor);
                priorSeenKeys = parsedSeen.seenKeys.filter((x): x is string => typeof x === 'string');
              }
            } catch {
              effectiveFloor = 0;
            }
          }
        }
      } catch {
        continuitySupported = false;
        effectiveFloor = 0;
      }

      const existingByKey = new Map<string, { contentJson: string; retiredAt: number | null; lastSeenRevision: number | null }>();
      if (products.length > 0) {
        const existingRows = (
          await db
            .prepare(`
              SELECT c.item_id, c.variant_id, c.content_json, c.retired_at, c.last_seen_revision
              FROM json_each(?) j
              JOIN inventory_catalog_variants c
                ON c.channel = ? AND c.shop_id = ?
               AND c.item_id = json_extract(j.value, '$.externalItemId')
               AND c.variant_id = json_extract(j.value, '$.externalVariantId')
            `)
            .bind(json, channel, shopId)
            .all<{ item_id: string; variant_id: string; content_json: string; retired_at: number | null; last_seen_revision: number | null }>()
        ).results ?? [];
        for (const r of existingRows) {
          existingByKey.set(`${r.item_id}:${r.variant_id}`, {
            contentJson: r.content_json,
            retiredAt: r.retired_at ?? null,
            lastSeenRevision: r.last_seen_revision !== null && r.last_seen_revision !== undefined ? Number(r.last_seen_revision) : null,
          });
        }
      }
      let computedChangedCount = 0;
      const changedOrNewProducts: Array<(typeof products)[number]> = [];
      for (const p of products) {
        const key = `${p.externalItemId}:${p.externalVariantId}`;
        const prev = existingByKey.get(key);
        let isChanged = false;
        if (!prev || prev.retiredAt !== null) {
          isChanged = true;
        } else {
          try {
            const parsedPrev = JSON.parse(prev.contentJson) as Record<string, unknown>;
            const sameContent =
              parsedPrev &&
              parsedPrev.externalSku === p.externalSku &&
              parsedPrev.title === p.title &&
              parsedPrev.variantName === p.variantName &&
              parsedPrev.price === p.price &&
              parsedPrev.stockQuantity === p.stockQuantity &&
              parsedPrev.stockSource === p.stockSource &&
              (parsedPrev.stockSemantic ?? undefined) === p.stockSemantic &&
              (parsedPrev.stockField ?? undefined) === p.stockField &&
              parsedPrev.status === p.status &&
              (parsedPrev.imageUrl ?? null) === (p.imageUrl ?? null) &&
              parsedPrev.itemImageUrl === p.itemImageUrl;
            if (!sameContent) isChanged = true;
          } catch {
            isChanged = true;
          }
        }
        if (isChanged) computedChangedCount++;
        const isFreshUnderFloor =
          continuitySupported &&
          effectiveFloor >= 1 &&
          prev &&
          prev.retiredAt === null &&
          prev.lastSeenRevision !== null &&
          prev.lastSeenRevision >= effectiveFloor;
        if (isChanged || !isFreshUnderFloor) {
          changedOrNewProducts.push(p);
        }
      }

      const pageSeenKeys = products.map((p) => `${p.externalItemId}:${p.externalVariantId}`);
      const allSeenSet = new Set<string>([...priorSeenKeys, ...pageSeenKeys]);
      let seenPayloadJson: string | null = null;
      let seenOverflowed = false;
      if (continuitySupported && effectiveFloor >= 1 && done === 0) {
        const candidateJson = JSON.stringify({
          effectiveFloor,
          seenKeys: Array.from(allSeenSet),
        });
        if (candidateJson.length <= 128_000) {
          seenPayloadJson = candidateJson;
        } else {
          // Safe fallback on huge catalogs: promote any previously skipped priorSeenKeys and clear seenKey
          // so done=1 never computes missing variants from an incomplete seenKey.
          seenOverflowed = true;
          effectiveFloor = 0;
        }
      }

      let missingVariantKeys: string[] = [];
      let nextFloorJson: string | null = null;
      if (continuitySupported && done === 1) {
        if (effectiveFloor >= 1) {
          const activeRows = (
            await db
              .prepare(
                `SELECT item_id, variant_id
                 FROM inventory_catalog_variants
                 WHERE channel = ? AND shop_id = ? AND retired_at IS NULL AND last_seen_revision >= ?`
              )
              .bind(channel, shopId, effectiveFloor)
              .all<{ item_id: string; variant_id: string }>()
          ).results ?? [];
          for (const ar of activeRows) {
            const k = `${ar.item_id}:${ar.variant_id}`;
            if (!allSeenSet.has(k)) {
              missingVariantKeys.push(k);
            }
          }
          nextFloorJson = JSON.stringify({
            completedRevision: revision + 1,
            effectiveScanStartRevision: effectiveFloor,
          });
        } else {
          const prevCompRow = await db
            .prepare(
              `SELECT MAX(revision) AS prev_rev
               FROM inventory_catalog_page_receipts
               WHERE channel = ? AND shop_id = ? AND completed = 1 AND revision < ?`
            )
            .bind(channel, shopId, revision + 1)
            .first<{ prev_rev: number | null }>();
          const startRev = Number(prevCompRow?.prev_rev ?? 0) + 1;
          nextFloorJson = JSON.stringify({
            completedRevision: revision + 1,
            effectiveScanStartRevision: startRev,
          });
        }
      }

      const rowsToUpsert = continuitySupported && effectiveFloor >= 1 ? changedOrNewProducts : products;
      try{
        // CAS guard and upsert are in one D1 batch. NOT NULL forces rollback on a stale cursor.
        // Skip rewriting unchanged active variants whose last_seen_revision >= effectiveFloor while
        // preserving missing-variant detection via catalog_scan_seen & catalog_scan_floor.
        const batchStmts: D1PreparedStatement[] = [
          db.prepare(`INSERT INTO inventory_catalog_page_receipts(channel,shop_id,operation_id,revision,payload_sha256,next_cursor,completed,variant_count,created_at)
            VALUES(?,?,?,CASE WHEN EXISTS(SELECT 1 FROM shops WHERE channel=? AND shop_id=?)
              AND COALESCE((SELECT revision FROM inventory_catalog_checkpoints WHERE channel=? AND shop_id=?),0)=?
              AND (SELECT next_cursor FROM inventory_catalog_checkpoints WHERE channel=? AND shop_id=?) IS ?
              THEN ? ELSE NULL END,?,?,?,?,?)`)
            .bind(channel,shopId,operationId,channel,shopId,channel,shopId,revision,channel,shopId,cursor,revision+1,digest,next,done,products.length,now),
        ];
        if (rowsToUpsert.length > 0) {
          const upsertJson = rowsToUpsert.length === products.length ? json : JSON.stringify(rowsToUpsert);
          batchStmts.push(
            db.prepare(`INSERT INTO inventory_catalog_variants(channel,shop_id,item_id,variant_id,content_json,changed_at,last_seen_revision,retired_at)
              SELECT ?,?,json_extract(j.value,'$.externalItemId'),json_extract(j.value,'$.externalVariantId'),j.value,?,?,NULL
              FROM json_each(?) j WHERE 1
              ON CONFLICT(channel,shop_id,item_id,variant_id) DO UPDATE SET
                content_json=CASE
                  WHEN json_extract(inventory_catalog_variants.content_json, '$.manualUnlinkAt') IS NOT NULL
                  THEN json_set(excluded.content_json, '$.manualUnlinkAt', json_extract(inventory_catalog_variants.content_json, '$.manualUnlinkAt'))
                  ELSE excluded.content_json
                END,
                changed_at=CASE
                  WHEN inventory_catalog_variants.content_json <> CASE
                    WHEN json_extract(inventory_catalog_variants.content_json, '$.manualUnlinkAt') IS NOT NULL
                    THEN json_set(excluded.content_json, '$.manualUnlinkAt', json_extract(inventory_catalog_variants.content_json, '$.manualUnlinkAt'))
                    ELSE excluded.content_json
                  END
                  OR inventory_catalog_variants.retired_at IS NOT NULL
                  THEN excluded.changed_at
                  ELSE inventory_catalog_variants.changed_at
                END,
                last_seen_revision=excluded.last_seen_revision,
                retired_at=NULL`).bind(channel,shopId,now,revision+1,upsertJson)
          );
        }
        batchStmts.push(
          db.prepare(`INSERT INTO inventory_catalog_checkpoints(channel,shop_id,revision,next_cursor,completed,updated_at)
            VALUES(?,?,?,?,?,?) ON CONFLICT(channel,shop_id) DO UPDATE SET revision=excluded.revision,
            next_cursor=excluded.next_cursor,completed=excluded.completed,updated_at=excluded.updated_at`)
            .bind(channel,shopId,revision+1,next,done,now)
        );
        if (continuitySupported && seenOverflowed) {
          for (let i = 0; i < priorSeenKeys.length; i += 500) {
            const chunk = priorSeenKeys.slice(i, i + 500);
            batchStmts.push(
              db.prepare(
                `UPDATE inventory_catalog_variants
                 SET last_seen_revision = ?
                 WHERE channel = ? AND shop_id = ? AND retired_at IS NULL
                   AND (item_id || ':' || variant_id) IN (SELECT value FROM json_each(?))`
              ).bind(revision + 1, channel, shopId, JSON.stringify(chunk))
            );
          }
          batchStmts.push(
            db.prepare('DELETE FROM system_auth_settings WHERE key = ?').bind(seenKey)
          );
        } else if (continuitySupported && seenPayloadJson !== null) {
          batchStmts.push(
            db.prepare(
              `INSERT INTO system_auth_settings (key, value, updated_at)
               VALUES (?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
            ).bind(seenKey, seenPayloadJson, now)
          );
        }
        if (continuitySupported && done === 1) {
          if (missingVariantKeys.length > 0) {
            batchStmts.push(
              db.prepare(
                `UPDATE inventory_catalog_variants
                 SET last_seen_revision = 0
                 WHERE channel = ? AND shop_id = ?
                   AND (item_id || ':' || variant_id) IN (SELECT value FROM json_each(?))`
              ).bind(channel, shopId, JSON.stringify(missingVariantKeys))
            );
          }
          if (nextFloorJson !== null) {
            batchStmts.push(
              db.prepare(
                `INSERT INTO system_auth_settings (key, value, updated_at)
                 VALUES (?, ?, ?)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
              ).bind(floorKey, nextFloorJson, now)
            );
          }
          batchStmts.push(
            db.prepare('DELETE FROM system_auth_settings WHERE key = ?').bind(seenKey)
          );
        }
        await db.batch(batchStmts);
      }catch(err){
        const recovered=await receipt();if(recovered)return verify(recovered,true);
        const latest=await checkpoint();
        if((latest?.revision??0)!==revision||(latest?.next_cursor??null)!==cursor)
          throw new RecipeValidationError('CATALOG_CHECKPOINT_CONFLICT','Reload the shop catalog checkpoint.',409);
        throw err;
      }
      const changedCount = Math.max(0, Math.min(products.length, computedChangedCount));
      const skippedCount = Math.max(0, products.length - changedCount);
      const saved=await receipt();
      if(!saved)throw new RecipeValidationError('CATALOG_READBACK_FAILED','Catalog page commit could not be verified.',503);
      bumpInventoryReadRevision(db);
      return verify(saved,false,{changedCount,skippedCount});
    }catch(err){
      if(/no such table:.*inventory_catalog_/i.test(String(err)))throw new RecipeValidationError('MIGRATION_0016_REQUIRED','Catalog storage not ready.',503);
      throw err;
    }
  }

  /** Returns latest scan completion window & scanStartRevision per (channel, shopId). */
  async getLatestCompletedCatalogScanWindows(db: D1Database): Promise<Map<string, CatalogScanWindow>> {
    const out = new Map<string, CatalogScanWindow>();
    try {
      const cpRows = (
        await db
          .prepare('SELECT channel, shop_id, revision, completed, updated_at FROM inventory_catalog_checkpoints')
          .all<{ channel: string; shop_id: string; revision: number; completed: number; updated_at: number | null }>()
      ).results ?? [];
      if (cpRows.length === 0) return out;

      const receiptRows = (
        await db
          .prepare(
            `SELECT r.channel, r.shop_id, MAX(r.revision) AS prev_completed_revision
             FROM inventory_catalog_page_receipts r
             INNER JOIN inventory_catalog_checkpoints c
               ON c.channel = r.channel AND c.shop_id = r.shop_id
             WHERE r.completed = 1 AND r.revision < c.revision
             GROUP BY r.channel, r.shop_id`
          )
          .all<{ channel: string; shop_id: string; prev_completed_revision: number | null }>()
      ).results ?? [];

      const prevCompletedByShop = new Map<string, number>();
      for (const r of receiptRows) {
        const key = `${r.channel}\u0000${r.shop_id}`;
        prevCompletedByShop.set(key, Number(r.prev_completed_revision || 0));
      }

      const floorByShop = new Map<string, { completedRevision: number; effectiveScanStartRevision: number }>();
      try {
        const floorRows = (
          await db
            .prepare(
              `SELECT key, value FROM system_auth_settings
               WHERE key >= 'catalog_scan_floor::' AND key < 'catalog_scan_floor:;'`
            )
            .all<{ key: string; value: string }>()
        ).results ?? [];
        for (const fr of floorRows) {
          const parts = String(fr.key).split('::');
          if (parts.length !== 3) continue;
          const sKey = `${parts[1]}\u0000${parts[2]}`;
          try {
            const parsed = JSON.parse(fr.value) as { completedRevision?: number; effectiveScanStartRevision?: number };
            if (
              Number.isSafeInteger(parsed?.completedRevision) &&
              Number.isSafeInteger(parsed?.effectiveScanStartRevision) &&
              Number(parsed.effectiveScanStartRevision) >= 1
            ) {
              floorByShop.set(sKey, {
                completedRevision: Number(parsed.completedRevision),
                effectiveScanStartRevision: Number(parsed.effectiveScanStartRevision),
              });
            }
          } catch {
            // Ignore malformed continuity record cleanly and fall back to receipt calculation
          }
        }
      } catch {
        // Optional in minimal fixture DBs lacking system_auth_settings
      }

      for (const cp of cpRows) {
        const key = `${cp.channel}\u0000${cp.shop_id}`;
        const rev = Number(cp.revision || 0);
        const completed = Number(cp.completed || 0) === 1;
        const prevCompletedRev = prevCompletedByShop.get(key) ?? 0;
        const floor = floorByShop.get(key);
        const scanStartRevision =
          completed && rev > 0
            ? floor && floor.completedRevision === rev && floor.effectiveScanStartRevision <= rev
              ? floor.effectiveScanStartRevision
              : prevCompletedRev + 1
            : null;
        out.set(key, {
          channel: String(cp.channel),
          shopId: String(cp.shop_id),
          revision: rev,
          completed,
          updatedAt: cp.updated_at !== null && cp.updated_at !== undefined ? Number(cp.updated_at) : null,
          scanStartRevision,
        });
      }
      return out;
    } catch (err) {
      if (/no such table:.*inventory_catalog_/i.test(String(err))) return out;
      throw err;
    }
  }

  /** Read the exact resume cursor without fetching any provider page. */
  async getCatalogCheckpoint(db:D1Database,input:{channel:string;shopId:string}){
    const channel=exactIdentifier(input.channel,'channel'),shopId=exactIdentifier(input.shopId,'shopId');
    if(!['shopee','lazada','tiktok'].includes(channel))
      throw new RecipeValidationError('CATALOG_PAGE_INVALID','Unsupported catalog channel.');
    try{
      const row=await db.prepare(`SELECT s.id,c.revision,c.next_cursor,c.completed,c.updated_at
        FROM shops s LEFT JOIN inventory_catalog_checkpoints c ON c.channel=s.channel AND c.shop_id=s.shop_id
        WHERE s.channel=? AND s.shop_id=?`).bind(channel,shopId).first<{id:string;revision:number|null;next_cursor:string|null;completed:number|null;updated_at:number|null}>();
      if(!row)throw new RecipeValidationError('CATALOG_SHOP_NOT_FOUND','Canonical shop not found.',404);
      return {channel,shopId,revision:row.revision??0,nextCursor:row.next_cursor,completed:row.completed===1,updatedAt:row.updated_at};
    }catch(err){
      if(/no such table:.*inventory_catalog_/i.test(String(err)))throw new RecipeValidationError('MIGRATION_0016_REQUIRED','Catalog storage not ready.',503);
      throw err;
    }
  }

  /**
   * Resolves unique case-insensitive `inventory.sku` matches in one bounded covering scan per 80 keys.
   * Any lowercase key with >= 2 colliding SKUs in `inventory` is omitted (fail-closed).
   */
  private async resolveUniqueCaseInsensitiveSkus(
    db: D1Database,
    rawExternalSkus: ReadonlyArray<string>
  ): Promise<Map<string, string>> {
    const lowerTargets = Array.from(
      new Set(rawExternalSkus.map((s) => s.trim().toLowerCase()).filter(Boolean))
    );
    const resolved = new Map<string, string>();
    if (lowerTargets.length === 0) return resolved;

    const grouped = new Map<string, string[]>();
    for (let i = 0; i < lowerTargets.length; i += 80) {
      const chunk = lowerTargets.slice(i, i + 80);
      const ph = chunk.map(() => 'LOWER(?)').join(',');
      const rows = (await db.prepare(
        `SELECT sku FROM inventory WHERE LOWER(sku) IN (${ph})`
      ).bind(...chunk).all<{ sku: string }>()).results ?? [];
      for (const r of rows) {
        const lower = String(r.sku).toLowerCase();
        const list = grouped.get(lower) ?? [];
        if (list.length < 2) {
          list.push(r.sku);
          grouped.set(lower, list);
        }
      }
    }
    for (const [lower, list] of grouped.entries()) {
      if (list.length === 1) resolved.set(lower, list[0]);
    }
    return resolved;
  }

  private async clearManualUnlinkFlag(db: D1Database, key: VariantRecipeKey): Promise<void> {
    try {
      await db.prepare(`
        UPDATE inventory_catalog_variants
        SET content_json = json_remove(content_json, '$.manualUnlinkAt')
        WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?
          AND json_extract(content_json, '$.manualUnlinkAt') IS NOT NULL
      `).bind(...recipeKeyValues(key)).run();
    } catch (err) {
      if (!/no such table:\s*(?:main\.)?inventory_catalog_variants\b/i.test(String(err))) throw err;
    }
  }

  /** Bounded keyset read for the mapping UI. Surfaces DRAFT, ACTIVE, PENDING_MAPPING and STALE/RETIRED states. */
  async listCatalogVariants(db:D1Database,input:{channel:string;shopId:string;afterItemId?:string;afterVariantId?:string;limit?:number;includeStale?:boolean;search?:string;mappingState?:string}){
    const channel=exactIdentifier(input.channel,'channel'),shopId=exactIdentifier(input.shopId,'shopId');
    const item=input.afterItemId??'',variant=input.afterVariantId??'',limit=input.limit??50;
    const includeStale=input.includeStale!==false;
    const rawMappingState=input.mappingState===undefined||input.mappingState===null||input.mappingState===''
      ?'ALL':String(input.mappingState).trim().toUpperCase();
    const searchTrimmed=typeof input.search==='string'?input.search.trim().slice(0,120):'';
    if(!['shopee','lazada','tiktok'].includes(channel)||!Number.isSafeInteger(limit)||limit<1||limit>100||
      !['ALL','PENDING_MAPPING','DRAFT','ACTIVE','STALE'].includes(rawMappingState)||
      ((item===''||variant==='')?(item!==''||variant!==''):(!/^\d{1,64}$/.test(item)||!/^\d{1,64}$/.test(variant))))
      throw new RecipeValidationError('CATALOG_PAGE_INVALID','Invalid catalog list cursor.');
    try{
      const staleSqlExclusion = buildStaleCatalogStatusExclusionSql('c');
      const manualUnlinkSql = catalogManualUnlinkSql('c');
      const skuTrimSql = catalogExternalSkuTrimSql('c');
      const extraClauses: string[] = [];
      const extraBinds: unknown[] = [];
      if (!includeStale) extraClauses.push('c.retired_at IS NULL');
      if (rawMappingState === 'STALE') {
        extraClauses.push(`(c.retired_at IS NOT NULL OR COALESCE((${staleSqlExclusion}), 1) = 0)`);
      } else if (rawMappingState === 'ACTIVE') {
        extraClauses.push(`c.retired_at IS NULL AND COALESCE((${staleSqlExclusion}), 1) = 1 AND a.recipe_version_id IS NOT NULL`);
      } else if (rawMappingState === 'DRAFT') {
        extraClauses.push(`c.retired_at IS NULL AND COALESCE((${staleSqlExclusion}), 1) = 1 AND a.recipe_version_id IS NULL AND dr.id IS NOT NULL AND NOT (${manualUnlinkSql})`);
      } else if (rawMappingState === 'PENDING_MAPPING') {
        extraClauses.push(`c.retired_at IS NULL AND COALESCE((${staleSqlExclusion}), 1) = 1 AND a.recipe_version_id IS NULL AND (dr.id IS NULL OR (${manualUnlinkSql}))`);
      }
      if (searchTrimmed) {
        const likePattern = `%${searchTrimmed.replace(/[\\%_]/g, '\\$&')}%`;
        extraClauses.push(`(
          LOWER(COALESCE(json_extract(c.content_json, '$.title'), '')) LIKE LOWER(?) ESCAPE '\\'
          OR LOWER(COALESCE(json_extract(c.content_json, '$.variantName'), '')) LIKE LOWER(?) ESCAPE '\\'
          OR LOWER(COALESCE(json_extract(c.content_json, '$.externalSku'), '')) LIKE LOWER(?) ESCAPE '\\'
          OR LOWER(c.item_id) LIKE LOWER(?) ESCAPE '\\'
          OR LOWER(c.variant_id) LIKE LOWER(?) ESCAPE '\\'
          OR LOWER(COALESCE(mi.sku, '')) LIKE LOWER(?) ESCAPE '\\'
          OR LOWER(COALESCE(mi.product_name, '')) LIKE LOWER(?) ESCAPE '\\'
          OR EXISTS (
            SELECT 1 FROM inventory_variant_recipe_components rc
            LEFT JOIN inventory rci ON rci.sku = rc.master_sku
            WHERE (rc.recipe_version_id = a.recipe_version_id OR (NOT (${manualUnlinkSql}) AND rc.recipe_version_id = dr.id))
              AND (LOWER(rc.master_sku) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(rci.product_name, '')) LIKE LOWER(?) ESCAPE '\\')
          )
        )`);
        for (let k = 0; k < 9; k += 1) extraBinds.push(likePattern);
      }
      const extraFilter = extraClauses.length ? ` AND ${extraClauses.join(' AND ')}` : '';
      const rows=(await db.prepare(`
        SELECT c.item_id,c.variant_id,c.content_json,c.changed_at,c.retired_at,
         dr.id AS draft_recipe_version_id,
         dr.version AS draft_version,
         a.recipe_version_id AS active_recipe_version_id,
         ar.version AS active_version,
         mi.sku AS matched_master_sku
        FROM inventory_catalog_variants c
        LEFT JOIN inventory_active_recipe_versions a ON a.channel=c.channel AND a.shop_id=c.shop_id AND a.item_id=c.item_id AND a.variant_id=c.variant_id
        LEFT JOIN inventory_variant_recipe_versions ar ON ar.id=a.recipe_version_id
        LEFT JOIN inventory_variant_recipe_versions dr ON dr.channel=c.channel AND dr.shop_id=c.shop_id AND dr.item_id=c.item_id AND dr.variant_id=c.variant_id
          AND dr.version = (SELECT MAX(r2.version) FROM inventory_variant_recipe_versions r2 WHERE r2.channel=c.channel AND r2.shop_id=c.shop_id AND r2.item_id=c.item_id AND r2.variant_id=c.variant_id)
        LEFT JOIN inventory mi ON mi.sku = (${skuTrimSql})
        WHERE c.channel=? AND c.shop_id=? AND (c.item_id,c.variant_id)>(?,?)${extraFilter}
        ORDER BY c.item_id,c.variant_id LIMIT ?
      `).bind(channel,shopId,item,variant,...extraBinds,limit+1).all<{
        item_id:string;variant_id:string;content_json:string;changed_at:number;retired_at:number|null;
        draft_recipe_version_id:string|null;draft_version:number|null;active_recipe_version_id:string|null;active_version:number|null;
        matched_master_sku:string|null;
      }>()).results??[];
      const selected=rows.slice(0,limit),last=selected[selected.length-1];
      const recipeIdsToFetch=Array.from(new Set(
        selected.flatMap(r=>[r.active_recipe_version_id,r.draft_recipe_version_id]).filter((id):id is string=>Boolean(id))
      ));
      const componentsByRecipeId=new Map<string,Array<{masterSku:string;quantity:number}>>();
      if(recipeIdsToFetch.length>0){
        for(let i=0;i<recipeIdsToFetch.length;i+=80){
          const chunk=recipeIdsToFetch.slice(i,i+80);
          const ph=chunk.map(()=>'?').join(',');
          const compRows=(await db.prepare(
            `SELECT recipe_version_id,master_sku,quantity FROM inventory_variant_recipe_components WHERE recipe_version_id IN (${ph}) ORDER BY master_sku`
          ).bind(...chunk).all<{recipe_version_id:string;master_sku:string;quantity:number}>()).results??[];
          for(const cr of compRows){
            const list=componentsByRecipeId.get(cr.recipe_version_id)??[];
            list.push({masterSku:cr.master_sku,quantity:Number(cr.quantity)});
            componentsByRecipeId.set(cr.recipe_version_id,list);
          }
        }
      }
      const unresolvedExtSkus: string[] = [];
      for (const r of selected) {
        if (r.matched_master_sku) continue;
        const parsed = JSON.parse(r.content_json);
        const ext = typeof parsed?.externalSku === 'string' ? parsed.externalSku.trim() : '';
        if (ext) unresolvedExtSkus.push(ext);
      }
      const ciMatchedByLower = await this.resolveUniqueCaseInsensitiveSkus(db, unresolvedExtSkus);
      const resolvedMasterSkuByRow = selected.map((r) => {
        if (r.matched_master_sku) return r.matched_master_sku;
        const parsed = JSON.parse(r.content_json);
        const ext = typeof parsed?.externalSku === 'string' ? parsed.externalSku.trim() : '';
        return ext ? (ciMatchedByLower.get(ext.toLowerCase()) ?? null) : null;
      });
      const allMasterSkus=Array.from(new Set([
        ...Array.from(componentsByRecipeId.values()).flat().map(c=>c.masterSku),
        ...resolvedMasterSkuByRow.filter((s):s is string=>Boolean(s)),
      ]));
      const masterSkuMeta:Record<string,{productName:string;available:number|null}>={};
      for(let i=0;i<allMasterSkus.length;i+=80){
        const chunk=allMasterSkus.slice(i,i+80);
        const ph=chunk.map(()=>'?').join(',');
        const invRows=(await db.prepare(
          `SELECT sku,product_name,stock_quantity,reserved_quantity FROM inventory WHERE sku IN (${ph})`
        ).bind(...chunk).all<{sku:string;product_name:string|null;stock_quantity:number|null;reserved_quantity:number|null}>()).results??[];
        for(const ir of invRows){
          masterSkuMeta[ir.sku]={
            productName:String(ir.product_name??ir.sku),
            available:Number(ir.stock_quantity??0)-Number(ir.reserved_quantity??0),
          };
        }
      }
      return {channel,shopId,masterSkuMeta,items:selected.map((r, idx)=>{
        const parsed = JSON.parse(r.content_json);
        const matchedMasterSku = resolvedMasterSkuByRow[idx] ?? null;
        const isRetired = r.retired_at !== null && r.retired_at !== undefined;
        const isStaleStatus = isStaleMarketplaceStatus(parsed.status);
        const isStale = isRetired || isStaleStatus;
        const unlinkedAtRaw = parsed?.manualUnlinkAt;
        const unlinkedManually = !r.active_recipe_version_id && typeof unlinkedAtRaw === 'number' && Number.isFinite(unlinkedAtRaw);
        const recipeState = r.active_recipe_version_id
          ? 'ACTIVE'
          : unlinkedManually
            ? 'PENDING_MAPPING'
            : r.draft_version !== null
              ? 'DRAFT'
              : 'PENDING_MAPPING';
        const mappingState = isStale ? 'STALE' : recipeState;
        const listingState = isRetired ? 'RETIRED' : isStaleStatus ? 'STALE' : 'ACTIVE';
        return {
          ...parsed,
          changedAt:r.changed_at,
          retiredAt:r.retired_at ?? null,
          isStale,
          listingState,
          unlinkedManually,
          manualUnlinkAt: unlinkedManually ? unlinkedAtRaw : null,
          draftVersion:r.draft_version,
          activeVersion:r.active_version ?? null,
          activeRecipeVersionId:r.active_recipe_version_id ?? null,
          activeComponents:r.active_recipe_version_id?(componentsByRecipeId.get(r.active_recipe_version_id)??[]):[],
          draftComponents:(r.draft_recipe_version_id && !unlinkedManually)?(componentsByRecipeId.get(r.draft_recipe_version_id)??[]):[],
          matchedMasterSku,
          recipeState,
          mappingState,
        };
      }),
        nextCursor:rows.length>limit?{afterItemId:last.item_id,afterVariantId:last.variant_id}:null};
    }catch(err){
      if(/no such table:.*inventory_catalog_/i.test(String(err)))throw new RecipeValidationError('MIGRATION_0016_REQUIRED','Catalog storage not ready.',503);
      throw err;
    }
  }

  /**
   * Auto-matches synced marketplace variants 1:1 against existing physical `inventory.sku`
   * and atomically activates them into `inventory_active_recipe_versions` without creating
   * phantom physical SKUs or overwriting custom/combo drafts.
   */
  async autoActivateExactCatalogMappings(
    db: D1Database,
    input: unknown,
    operatorId: string
  ): Promise<{
    readonly channel: string | null;
    readonly shopId: string | null;
    readonly scannedCount: number;
    readonly activatedCount: number;
    readonly alreadyActiveCount: number;
    readonly unmatchedCount: number;
    readonly skippedDraftComboCount: number;
    readonly skippedManualUnlinkCount: number;
    readonly skippedStaleCount: number;
    readonly hasMore: boolean;
    readonly unmatchedSample: ReadonlyArray<{
      readonly channel: string;
      readonly shopId: string;
      readonly itemId: string;
      readonly variantId: string;
      readonly externalSku: string | null;
      readonly title: string;
    }>;
  }> {
    if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input))) {
      throw new RecipeValidationError('AUTO_ACTIVATE_INVALID', 'A JSON object is required.');
    }
    const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const allowedKeys = new Set(['channel', 'shopId', 'limit', 'variants', 'allowRelink']);
    for (const k of Object.keys(raw)) {
      if (!allowedKeys.has(k)) {
        throw new RecipeValidationError('AUTO_ACTIVATE_INVALID', `Unsupported field: ${k}`);
      }
    }
    const allowRelink = raw.allowRelink === true;
    const actor = exactIdentifier(operatorId, 'operatorId');
    const channel = raw.channel !== undefined && raw.channel !== null && raw.channel !== ''
      ? exactIdentifier(raw.channel, 'channel')
      : null;
    if (channel !== null && !['shopee', 'lazada', 'tiktok'].includes(channel)) {
      throw new RecipeValidationError('AUTO_ACTIVATE_INVALID', 'Unsupported catalog channel.');
    }
    const shopId = raw.shopId !== undefined && raw.shopId !== null && raw.shopId !== ''
      ? exactIdentifier(raw.shopId, 'shopId')
      : null;
    if (shopId !== null && channel === null) {
      throw new RecipeValidationError('AUTO_ACTIVATE_INVALID', 'channel is required when shopId is specified.');
    }
    let limit = 100;
    if (raw.limit !== undefined && raw.limit !== null) {
      if (typeof raw.limit !== 'number' || !Number.isSafeInteger(raw.limit) || raw.limit < 1 || raw.limit > 200) {
        throw new RecipeValidationError('AUTO_ACTIVATE_INVALID', 'limit must be an integer between 1 and 200.');
      }
      limit = raw.limit;
    }
    let explicitVariants: Array<{ itemId: string; variantId: string }> | null = null;
    if (raw.variants !== undefined && raw.variants !== null) {
      if (!channel || !shopId) {
        throw new RecipeValidationError('AUTO_ACTIVATE_INVALID', 'channel and shopId are required when variants are specified.');
      }
      if (!Array.isArray(raw.variants) || raw.variants.length === 0 || raw.variants.length > 200) {
        throw new RecipeValidationError('AUTO_ACTIVATE_INVALID', 'variants must be a non-empty array of at most 200 items.');
      }
      const seen = new Set<string>();
      explicitVariants = [];
      for (const entry of raw.variants) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new RecipeValidationError('AUTO_ACTIVATE_INVALID', 'Each variant must provide itemId and variantId.');
        }
        const e = entry as Record<string, unknown>;
        const itemId = exactIdentifier(e.itemId ?? e.externalItemId, 'itemId');
        const variantId = exactIdentifier(e.variantId ?? e.externalVariantId, 'variantId');
        const k = `${itemId}:${variantId}`;
        if (seen.has(k)) continue;
        seen.add(k);
        explicitVariants.push({ itemId, variantId });
      }
    }

    try {
      if (channel && shopId) {
        const shopRow = await db.prepare('SELECT id FROM shops WHERE channel = ? AND shop_id = ?')
          .bind(channel, shopId).first<{ id: string }>();
        if (!shopRow) {
          throw new RecipeValidationError('CATALOG_SHOP_NOT_FOUND', 'Canonical shop not found.', 404);
        }
      }

      const scopeClauses: string[] = ['c.retired_at IS NULL'];
      const scopeBinds: unknown[] = [];
      if (channel) {
        scopeClauses.push('c.channel = ?');
        scopeBinds.push(channel);
      }
      if (shopId) {
        scopeClauses.push('c.shop_id = ?');
        scopeBinds.push(shopId);
      }
      const scopeWhere = scopeClauses.join(' AND ');

      const staleSqlExclusion = buildStaleCatalogStatusExclusionSql('c');
      const scopeLabel = channel && shopId ? `${channel}:${shopId}` : (channel || 'ALL');
      const skuTrimSql = catalogExternalSkuTrimSql('c');
      const manualUnlinkSql = catalogManualUnlinkSql('c');
      const manualUnlinkGuard = allowRelink ? '' : ` AND NOT (${manualUnlinkSql})`;

      let unmatchedCount = 0;
      let skippedDraftComboCount = 0;
      let skippedManualUnlinkCount = 0;
      let skippedStaleCount = 0;
      const unmatchedSample: Array<{
        channel: string;
        shopId: string;
        itemId: string;
        variantId: string;
        externalSku: string | null;
        title: string;
      }> = [];

      if (explicitVariants) {
        const explicitRows = (await db.prepare(`
          SELECT c.channel, c.shop_id, c.item_id, c.variant_id, c.content_json, c.retired_at,
                 mi.sku AS matched_master_sku,
                 a.recipe_version_id AS active_recipe_version_id,
                 (SELECT MAX(r.version) FROM inventory_variant_recipe_versions r
                  WHERE r.channel = c.channel AND r.shop_id = c.shop_id AND r.item_id = c.item_id AND r.variant_id = c.variant_id) AS max_ver
          FROM json_each(?) j
          CROSS JOIN inventory_catalog_variants c
            ON c.channel = ? AND c.shop_id = ?
           AND c.item_id = json_extract(j.value, '$.itemId')
           AND c.variant_id = json_extract(j.value, '$.variantId')
          JOIN shops s ON s.channel = c.channel AND s.shop_id = c.shop_id
          LEFT JOIN inventory mi ON mi.sku = (${skuTrimSql})
          LEFT JOIN inventory_active_recipe_versions a
            ON a.channel = c.channel AND a.shop_id = c.shop_id AND a.item_id = c.item_id AND a.variant_id = c.variant_id
          ORDER BY c.item_id, c.variant_id
        `).bind(JSON.stringify(explicitVariants), channel, shopId).all<{
          channel: string; shop_id: string; item_id: string; variant_id: string; content_json: string; retired_at: number | null;
          matched_master_sku: string | null; active_recipe_version_id: string | null; max_ver: number | null;
        }>()).results ?? [];

        const unresolvedExtSkus: string[] = [];
        for (const r of explicitRows) {
          if (r.active_recipe_version_id || r.matched_master_sku) continue;
          const parsed = JSON.parse(r.content_json);
          const ext = typeof parsed?.externalSku === 'string' ? parsed.externalSku.trim() : '';
          if (ext) unresolvedExtSkus.push(ext);
        }
        if (unresolvedExtSkus.length > 0) {
          const ciMap = await this.resolveUniqueCaseInsensitiveSkus(db, unresolvedExtSkus);
          for (const r of explicitRows) {
            if (r.matched_master_sku) continue;
            const parsed = JSON.parse(r.content_json);
            const ext = typeof parsed?.externalSku === 'string' ? parsed.externalSku.trim() : '';
            if (ext) r.matched_master_sku = ciMap.get(ext.toLowerCase()) ?? null;
          }
        }

        const batchAlreadyActive = explicitRows.filter(
          (r) => Boolean(r.active_recipe_version_id) && (r.retired_at === null || r.retired_at === undefined)
        ).length;
        const actionRes = await this.executeExactMatchBatch(db, explicitRows, actor, scopeLabel, { allowRelink });
        return {
          channel,
          shopId,
          scannedCount: explicitRows.length,
          activatedCount: actionRes.activatedCount,
          alreadyActiveCount: batchAlreadyActive + actionRes.activatedCount,
          unmatchedCount: actionRes.unmatchedCount,
          skippedDraftComboCount: actionRes.skippedDraftComboCount,
          skippedManualUnlinkCount: actionRes.skippedManualUnlinkCount,
          skippedStaleCount: actionRes.skippedStaleCount,
          hasMore: false,
          unmatchedSample: actionRes.unmatchedSample,
        };
      }

      const matchedExpr = 'COALESCE(mi.sku, ui.sku)';
      const customDraftCondition = `EXISTS (
        SELECT 1
        FROM inventory_variant_recipe_versions rv
        JOIN inventory_variant_recipe_components rc ON rc.recipe_version_id = rv.id
        WHERE rv.channel = c.channel AND rv.shop_id = c.shop_id AND rv.item_id = c.item_id AND rv.variant_id = c.variant_id
          AND rv.version = (
            SELECT MAX(rv2.version) FROM inventory_variant_recipe_versions rv2
            WHERE rv2.channel = c.channel AND rv2.shop_id = c.shop_id AND rv2.item_id = c.item_id AND rv2.variant_id = c.variant_id
          )
        GROUP BY rv.id
        HAVING COUNT(*) <> 1 OR MAX(rc.quantity) <> 1 OR MAX(rc.master_sku) <> ${matchedExpr}
      )`;
      const uniqueInvCte = `
        WITH unique_inv AS (
          SELECT LOWER(sku) AS lsku, MIN(sku) AS sku
          FROM inventory
          GROUP BY LOWER(sku)
          HAVING COUNT(*) = 1
        )
      `;

      const summaryCountsRow = await db.prepare(`
        ${uniqueInvCte}
        SELECT
          COALESCE(SUM(CASE WHEN a.recipe_version_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS active_cnt,
          COALESCE(SUM(CASE WHEN a.recipe_version_id IS NULL AND NOT (${staleSqlExclusion}) THEN 1 ELSE 0 END), 0) AS stale_cnt,
          COALESCE(SUM(CASE WHEN s.shop_id IS NOT NULL AND a.recipe_version_id IS NULL AND ${staleSqlExclusion}${manualUnlinkGuard} AND ${matchedExpr} IS NULL THEN 1 ELSE 0 END), 0) AS unmatched_cnt,
          COALESCE(SUM(CASE WHEN s.shop_id IS NOT NULL AND a.recipe_version_id IS NULL AND ${staleSqlExclusion}${manualUnlinkGuard} AND ${matchedExpr} IS NOT NULL AND ${customDraftCondition} THEN 1 ELSE 0 END), 0) AS custom_draft_cnt,
          COALESCE(SUM(CASE WHEN s.shop_id IS NOT NULL AND a.recipe_version_id IS NULL AND ${staleSqlExclusion} AND (${manualUnlinkSql}) THEN 1 ELSE 0 END), 0) AS manual_unlink_cnt
        FROM inventory_catalog_variants c
        LEFT JOIN shops s ON s.channel = c.channel AND s.shop_id = c.shop_id
        LEFT JOIN inventory mi ON mi.sku = (${skuTrimSql})
        LEFT JOIN unique_inv ui ON mi.sku IS NULL AND ui.lsku = LOWER(${skuTrimSql})
        LEFT JOIN inventory_active_recipe_versions a
          ON a.channel = c.channel AND a.shop_id = c.shop_id AND a.item_id = c.item_id AND a.variant_id = c.variant_id
        WHERE ${scopeWhere}
      `).bind(...scopeBinds).first<{
        active_cnt: number;
        stale_cnt: number;
        unmatched_cnt: number;
        custom_draft_cnt: number;
        manual_unlink_cnt: number;
      }>();

      const baseAlreadyActiveCount = Number(summaryCountsRow?.active_cnt ?? 0);
      skippedStaleCount = Number(summaryCountsRow?.stale_cnt ?? 0);
      unmatchedCount = Number(summaryCountsRow?.unmatched_cnt ?? 0);
      skippedDraftComboCount = Number(summaryCountsRow?.custom_draft_cnt ?? 0);
      skippedManualUnlinkCount = allowRelink ? 0 : Number(summaryCountsRow?.manual_unlink_cnt ?? 0);

      if (unmatchedCount > 0) {
        const sampleUnmatched = (await db.prepare(`
          ${uniqueInvCte}
          SELECT c.channel, c.shop_id, c.item_id, c.variant_id, c.content_json
          FROM inventory_catalog_variants c
          JOIN shops s ON s.channel = c.channel AND s.shop_id = c.shop_id
          LEFT JOIN inventory mi ON mi.sku = (${skuTrimSql})
          LEFT JOIN unique_inv ui ON mi.sku IS NULL AND ui.lsku = LOWER(${skuTrimSql})
          LEFT JOIN inventory_active_recipe_versions a
            ON a.channel = c.channel AND a.shop_id = c.shop_id AND a.item_id = c.item_id AND a.variant_id = c.variant_id
          WHERE ${scopeWhere} AND a.recipe_version_id IS NULL AND ${staleSqlExclusion}${manualUnlinkGuard} AND ${matchedExpr} IS NULL
          ORDER BY c.channel, c.shop_id, c.item_id, c.variant_id
          LIMIT 20
        `).bind(...scopeBinds).all<{
          channel: string; shop_id: string; item_id: string; variant_id: string; content_json: string;
        }>()).results ?? [];
        for (const sr of sampleUnmatched) {
          const parsed = JSON.parse(sr.content_json);
          const extSku = typeof parsed.externalSku === 'string' && parsed.externalSku.trim() ? parsed.externalSku.trim() : null;
          unmatchedSample.push({
            channel: sr.channel,
            shopId: sr.shop_id,
            itemId: sr.item_id,
            variantId: sr.variant_id,
            externalSku: extSku,
            title: String(parsed.title || sr.item_id),
          });
        }
      }

      const actionableRows = (await db.prepare(`
        ${uniqueInvCte}
        SELECT c.channel, c.shop_id, c.item_id, c.variant_id, c.content_json, c.retired_at,
               ${matchedExpr} AS matched_master_sku,
               a.recipe_version_id AS active_recipe_version_id,
               (SELECT MAX(r.version) FROM inventory_variant_recipe_versions r
                WHERE r.channel = c.channel AND r.shop_id = c.shop_id AND r.item_id = c.item_id AND r.variant_id = c.variant_id) AS max_ver
        FROM inventory_catalog_variants c
        JOIN shops s ON s.channel = c.channel AND s.shop_id = c.shop_id
        LEFT JOIN inventory mi ON mi.sku = (${skuTrimSql})
        LEFT JOIN unique_inv ui ON mi.sku IS NULL AND ui.lsku = LOWER(${skuTrimSql})
        LEFT JOIN inventory_active_recipe_versions a
          ON a.channel = c.channel AND a.shop_id = c.shop_id AND a.item_id = c.item_id AND a.variant_id = c.variant_id
        WHERE ${scopeWhere}
          AND a.recipe_version_id IS NULL
          AND ${staleSqlExclusion}${manualUnlinkGuard}
          AND ${matchedExpr} IS NOT NULL
          AND NOT (${customDraftCondition})
        ORDER BY c.channel, c.shop_id, c.item_id, c.variant_id
        LIMIT ?
      `).bind(...scopeBinds, limit + 1).all<{
        channel: string; shop_id: string; item_id: string; variant_id: string; content_json: string; retired_at: number | null;
        matched_master_sku: string | null; active_recipe_version_id: string | null; max_ver: number | null;
      }>()).results ?? [];

      const hasMore = actionableRows.length > limit;
      const slice = actionableRows.slice(0, limit);
      const actionRes = await this.executeExactMatchBatch(db, slice, actor, scopeLabel, { allowRelink });

      return {
        channel,
        shopId,
        scannedCount: slice.length + unmatchedCount + skippedDraftComboCount + skippedManualUnlinkCount + skippedStaleCount,
        activatedCount: actionRes.activatedCount,
        alreadyActiveCount: baseAlreadyActiveCount + actionRes.activatedCount,
        unmatchedCount: unmatchedCount + actionRes.unmatchedCount,
        skippedDraftComboCount: skippedDraftComboCount + actionRes.skippedDraftComboCount,
        skippedManualUnlinkCount: skippedManualUnlinkCount + actionRes.skippedManualUnlinkCount,
        skippedStaleCount: skippedStaleCount + actionRes.skippedStaleCount,
        hasMore,
        unmatchedSample: unmatchedSample.length > 0 ? unmatchedSample : actionRes.unmatchedSample,
      };
    } catch (err) {
      if (err instanceof RecipeValidationError) throw err;
      if (/no such table:.*inventory_(?:catalog_|variant_recipe_|active_recipe_)/i.test(String(err))) {
        throw new RecipeValidationError('MIGRATION_0016_REQUIRED', 'Catalog storage not ready.', 503);
      }
      throw err;
    }
  }

  /**
   * Auto-activates all unlinked sellable catalog variants (Shopee/Lazada/TikTok)
   * matching a newly created or updated physical master SKU (exact or unique case-insensitive),
   * respecting manual unlinks (`manualUnlinkAt`) and custom/combo drafts.
   */
  async autoActivateForMasterSku(
    db: D1Database,
    rawMasterSku: string,
    operatorId: string
  ): Promise<{
    readonly masterSku: string;
    readonly activatedCount: number;
    readonly skippedDraftComboCount: number;
    readonly skippedManualUnlinkCount: number;
  }> {
    const cleanSku = String(rawMasterSku || '').trim();
    const actor = String(operatorId || 'system').trim() || 'system';
    if (!cleanSku) {
      return { masterSku: '', activatedCount: 0, skippedDraftComboCount: 0, skippedManualUnlinkCount: 0 };
    }

    const staleSqlExclusion = buildStaleCatalogStatusExclusionSql('c');
    const skuTrimSql = catalogExternalSkuTrimSql('c');
    const manualUnlinkSql = catalogManualUnlinkSql('c');
    const matchedExpr = 'COALESCE(mi.sku, ui.sku)';
    const customDraftCondition = `EXISTS (
      SELECT 1
      FROM inventory_variant_recipe_versions rv
      JOIN inventory_variant_recipe_components rc ON rc.recipe_version_id = rv.id
      WHERE rv.channel = c.channel AND rv.shop_id = c.shop_id AND rv.item_id = c.item_id AND rv.variant_id = c.variant_id
        AND rv.version = (
          SELECT MAX(rv2.version) FROM inventory_variant_recipe_versions rv2
          WHERE rv2.channel = c.channel AND rv2.shop_id = c.shop_id AND rv2.item_id = c.item_id AND rv2.variant_id = c.variant_id
        )
      GROUP BY rv.id
      HAVING COUNT(*) <> 1 OR MAX(rc.quantity) <> 1 OR MAX(rc.master_sku) <> ${matchedExpr}
    )`;

    let activatedCount = 0;
    let skippedDraftComboCount = 0;
    let skippedManualUnlinkCount = 0;
    const lowerTarget = cleanSku.toLowerCase();

    try {
      for (let round = 0; round < 5; round++) {
        const rows = (await db.prepare(`
          WITH unique_inv AS (
            SELECT LOWER(sku) AS lsku, MIN(sku) AS sku
            FROM inventory
            WHERE LOWER(sku) = ?
            GROUP BY LOWER(sku)
            HAVING COUNT(*) = 1
          )
          SELECT c.channel, c.shop_id, c.item_id, c.variant_id, c.content_json, c.retired_at,
                 ${matchedExpr} AS matched_master_sku,
                 a.recipe_version_id AS active_recipe_version_id,
                 (SELECT MAX(r.version) FROM inventory_variant_recipe_versions r
                  WHERE r.channel = c.channel AND r.shop_id = c.shop_id AND r.item_id = c.item_id AND r.variant_id = c.variant_id) AS max_ver
          FROM inventory_catalog_variants c
          JOIN shops s ON s.channel = c.channel AND s.shop_id = c.shop_id
          LEFT JOIN inventory mi ON mi.sku = (${skuTrimSql})
          LEFT JOIN unique_inv ui ON mi.sku IS NULL AND ui.lsku = LOWER(${skuTrimSql})
          LEFT JOIN inventory_active_recipe_versions a
            ON a.channel = c.channel AND a.shop_id = c.shop_id AND a.item_id = c.item_id AND a.variant_id = c.variant_id
          WHERE c.retired_at IS NULL
            AND a.recipe_version_id IS NULL
            AND ${staleSqlExclusion}
            AND NOT (${manualUnlinkSql})
            AND LOWER(COALESCE(${skuTrimSql}, '')) = ?
            AND ${matchedExpr} IS NOT NULL
            AND NOT (${customDraftCondition})
          ORDER BY c.channel, c.shop_id, c.item_id, c.variant_id
          LIMIT 200
        `).bind(lowerTarget, lowerTarget).all<{
          channel: string; shop_id: string; item_id: string; variant_id: string; content_json: string; retired_at: number | null;
          matched_master_sku: string | null; active_recipe_version_id: string | null; max_ver: number | null;
        }>()).results ?? [];

        if (rows.length === 0) break;
        const batchRes = await this.executeExactMatchBatch(db, rows, actor, `SKU:${cleanSku}`, { allowRelink: false });
        activatedCount += batchRes.activatedCount;
        skippedDraftComboCount += batchRes.skippedDraftComboCount;
        skippedManualUnlinkCount += batchRes.skippedManualUnlinkCount;
        if (rows.length < 200 || batchRes.activatedCount === 0) break;
      }
      return { masterSku: cleanSku, activatedCount, skippedDraftComboCount, skippedManualUnlinkCount };
    } catch (err) {
      if (/no such table:.*inventory_(?:catalog_|variant_recipe_|active_recipe_)/i.test(String(err))) {
        return { masterSku: cleanSku, activatedCount: 0, skippedDraftComboCount: 0, skippedManualUnlinkCount: 0 };
      }
      throw err;
    }
  }

  /**
   * Resolves canonical physical `inventory.sku` restock components for a returned marketplace SKU:
   * 1) Active Product Core recipe (`inventory_active_recipe_versions` + `inventory_variant_recipe_components`, supports combos & qty>1)
   * 2) Legacy `sku_channel_mappings` (exact, then unique case-insensitive within shop)
   * 3) Direct `inventory.sku` lookup (exact, then unique case-insensitive)
   * Returns `null` when unmapped or case-ambiguous so callers fail closed rather than faking restock.
   */
  async resolveReturnRestockComponents(
    db: D1Database,
    params: {
      readonly channel?: string;
      readonly shopId: string;
      readonly rawSku: string;
      readonly quantity: number;
    }
  ): Promise<ReadonlyArray<{ masterSku: string; quantity: number }> | null> {
    const cleanSku = String(params.rawSku || '').trim();
    const qty = Math.trunc(Number(params.quantity || 0));
    const shopId = String(params.shopId || '').trim();
    const channel = String(params.channel || '').trim().toLowerCase();
    if (!cleanSku || qty <= 0) return null;

    const resolveInvSku = async (candidate: string): Promise<string | null> => {
      const cleanCand = String(candidate || '').trim();
      if (!cleanCand) return null;
      const exact = await db
        .prepare('SELECT sku FROM inventory WHERE sku = ? LIMIT 1')
        .bind(cleanCand)
        .first<{ sku: string }>();
      if (exact?.sku) return exact.sku;
      const ciRows = (await db
        .prepare('SELECT sku FROM inventory WHERE LOWER(sku) = LOWER(?) LIMIT 2')
        .bind(cleanCand)
        .all<{ sku: string }>()).results ?? [];
      return ciRows.length === 1 && ciRows[0]?.sku ? ciRows[0].sku : null;
    };

    // Priority 1: Active Product Core recipe from inventory_catalog_variants + inventory_active_recipe_versions
    try {
      const skuTrimSql = catalogExternalSkuTrimSql('c');
      let recipeRows = (await db.prepare(`
        SELECT a.recipe_version_id
        FROM inventory_catalog_variants c
        JOIN inventory_active_recipe_versions a
          ON a.channel = c.channel AND a.shop_id = c.shop_id AND a.item_id = c.item_id AND a.variant_id = c.variant_id
        WHERE c.shop_id = ?
          AND (? = '' OR c.channel = ?)
          AND c.retired_at IS NULL
          AND ${skuTrimSql} = ?
        LIMIT 20
      `).bind(shopId, channel, channel, cleanSku).all<{ recipe_version_id: string }>()).results ?? [];

      if (recipeRows.length === 0) {
        recipeRows = (await db.prepare(`
          SELECT a.recipe_version_id
          FROM inventory_catalog_variants c
          JOIN inventory_active_recipe_versions a
            ON a.channel = c.channel AND a.shop_id = c.shop_id AND a.item_id = c.item_id AND a.variant_id = c.variant_id
          WHERE c.shop_id = ?
            AND (? = '' OR c.channel = ?)
            AND c.retired_at IS NULL
            AND LOWER(COALESCE(${skuTrimSql}, '')) = LOWER(?)
          LIMIT 20
        `).bind(shopId, channel, channel, cleanSku).all<{ recipe_version_id: string }>()).results ?? [];
      }

      const uniqueRecipeIds = Array.from(new Set(recipeRows.map((r) => r.recipe_version_id).filter(Boolean)));
      if (uniqueRecipeIds.length > 0) {
        const compSql = `SELECT recipe_version_id, master_sku, quantity FROM inventory_variant_recipe_components WHERE recipe_version_id IN (${uniqueRecipeIds.map(() => '?').join(',')}) ORDER BY master_sku`;
        const compRows = (await db.prepare(compSql).bind(...uniqueRecipeIds).all<{
          recipe_version_id: string;
          master_sku: string;
          quantity: number;
        }>()).results ?? [];

        const groupedByRecipe = new Map<string, Map<string, number>>();
        for (const cr of compRows) {
          let m = groupedByRecipe.get(cr.recipe_version_id);
          if (!m) {
            m = new Map<string, number>();
            groupedByRecipe.set(cr.recipe_version_id, m);
          }
          const cQty = Math.trunc(Number(cr.quantity || 0));
          if (cr.master_sku && cQty > 0) {
            m.set(cr.master_sku, (m.get(cr.master_sku) ?? 0) + cQty);
          }
        }

        // Require unambiguous component signature if multiple variants share the same externalSku
        const signatures = Array.from(groupedByRecipe.values()).filter((m) => m.size > 0);
        if (signatures.length > 0) {
          const canonicalSig = (m: Map<string, number>) =>
            Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}:${v}`).join('|');
          const firstSig = canonicalSig(signatures[0]);
          if (signatures.every((m) => canonicalSig(m) === firstSig)) {
            const expanded: Array<{ masterSku: string; quantity: number }> = [];
            let allValid = true;
            for (const [compSku, compQty] of signatures[0].entries()) {
              const invSku = await resolveInvSku(compSku);
              if (!invSku) {
                allValid = false;
                break;
              }
              expanded.push({ masterSku: invSku, quantity: qty * compQty });
            }
            if (allValid && expanded.length > 0) {
              return expanded;
            }
          }
        }
      }
    } catch (err) {
      if (!/no such table:.*inventory_(?:catalog_|variant_recipe_|active_recipe_)/i.test(String(err))) {
        throw err;
      }
    }

    // Priority 2: Legacy sku_channel_mappings (exact, then unique case-insensitive within shop)
    let legacyMapping = await this.findByExternalSku(db, shopId, cleanSku);
    if (!legacyMapping) {
      const ciLegacy = (await db
        .prepare('SELECT * FROM sku_channel_mappings WHERE shop_id = ? AND LOWER(TRIM(external_sku)) = LOWER(?) LIMIT 2')
        .bind(shopId, cleanSku)
        .all<SkuChannelMappingEntity>()).results ?? [];
      if (ciLegacy.length === 1) {
        legacyMapping = ciLegacy[0];
      }
    }
    if (legacyMapping?.master_sku) {
      const invSku = await resolveInvSku(legacyMapping.master_sku);
      if (invSku) {
        const ratio = Math.max(1, Math.trunc(Number(legacyMapping.ratio || 1)));
        return [{ masterSku: invSku, quantity: qty * ratio }];
      }
    }

    // Priority 3: Direct inventory.sku lookup (exact, then unique case-insensitive)
    const directSku = await resolveInvSku(cleanSku);
    if (directSku) {
      return [{ masterSku: directSku, quantity: qty }];
    }

    return null;
  }

  /**
   * Runs 1:1 auto-activation across a synced catalog page (up to 500 variants)
   * in chunks of at most 200 unique (itemId, variantId) pairs.
   */
  async autoActivateCatalogPageMappings(
    db: D1Database,
    channel: string,
    shopId: string,
    products: ReadonlyArray<{ externalItemId: string; externalVariantId: string }>,
    actor: string
  ) {
    const ch = exactIdentifier(channel, 'channel');
    const sid = exactIdentifier(shopId, 'shopId');
    const deduped: Array<{ itemId: string; variantId: string }> = [];
    const seen = new Set<string>();
    for (const p of Array.isArray(products) ? products : []) {
      const itemId = typeof p?.externalItemId === 'string' ? p.externalItemId.trim() : '';
      const variantId = typeof p?.externalVariantId === 'string' ? p.externalVariantId.trim() : '';
      if (!itemId || !variantId) continue;
      const k = `${itemId}\u0000${variantId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      deduped.push({ itemId, variantId });
    }
    if (deduped.length === 0) {
      return {
        channel: ch,
        shopId: sid,
        scannedCount: 0,
        activatedCount: 0,
        alreadyActiveCount: 0,
        unmatchedCount: 0,
        skippedDraftComboCount: 0,
        skippedManualUnlinkCount: 0,
        skippedStaleCount: 0,
        hasMore: false,
        unmatchedSample: [] as Array<{ channel: string; shopId: string; itemId: string; variantId: string; externalSku: string | null; title: string }>,
      };
    }

    let scannedCount = 0;
    let activatedCount = 0;
    let alreadyActiveCount = 0;
    let unmatchedCount = 0;
    let skippedDraftComboCount = 0;
    let skippedManualUnlinkCount = 0;
    let skippedStaleCount = 0;
    const unmatchedSample: Array<{ channel: string; shopId: string; itemId: string; variantId: string; externalSku: string | null; title: string }> = [];

    for (let offset = 0; offset < deduped.length; offset += 200) {
      const chunk = deduped.slice(offset, offset + 200);
      const res = await this.autoActivateExactCatalogMappings(
        db,
        { channel: ch, shopId: sid, variants: chunk },
        actor
      );
      scannedCount += res.scannedCount;
      activatedCount += res.activatedCount;
      alreadyActiveCount = res.alreadyActiveCount;
      unmatchedCount += res.unmatchedCount;
      skippedDraftComboCount += res.skippedDraftComboCount;
      skippedManualUnlinkCount += res.skippedManualUnlinkCount ?? 0;
      skippedStaleCount += res.skippedStaleCount;
      for (const s of res.unmatchedSample) {
        if (unmatchedSample.length >= 20) break;
        unmatchedSample.push(s);
      }
    }

    return {
      channel: ch,
      shopId: sid,
      scannedCount,
      activatedCount,
      alreadyActiveCount,
      unmatchedCount,
      skippedDraftComboCount,
      skippedManualUnlinkCount,
      skippedStaleCount,
      hasMore: false,
      unmatchedSample,
    };
  }

  private async executeExactMatchBatch(
    db: D1Database,
    rows: ReadonlyArray<{
      channel: string; shop_id: string; item_id: string; variant_id: string; content_json: string; retired_at?: number | null;
      matched_master_sku: string | null; active_recipe_version_id: string | null; max_ver: number | null;
    }>,
    actor: string,
    scopeLabel: string = 'ALL',
    options?: { readonly allowRelink?: boolean }
  ): Promise<{
    activatedCount: number;
    unmatchedCount: number;
    skippedDraftComboCount: number;
    skippedManualUnlinkCount: number;
    skippedStaleCount: number;
    unmatchedSample: Array<{ channel: string; shopId: string; itemId: string; variantId: string; externalSku: string | null; title: string }>;
  }> {
    const allowRelink = options?.allowRelink === true;
    let activatedCount = 0;
    let unmatchedCount = 0;
    let skippedDraftComboCount = 0;
    let skippedManualUnlinkCount = 0;
    let skippedStaleCount = 0;
    const unmatchedSample: Array<{ channel: string; shopId: string; itemId: string; variantId: string; externalSku: string | null; title: string }> = [];

    const candidateRows: Array<typeof rows[number]> = [];
    const variantUnits: Array<Array<{ stmt: D1PreparedStatement; tracksActivation: boolean }>> = [];
    const now = Date.now();
    const staleCatSqlExclusion = buildStaleCatalogStatusExclusionSql('cat');

    for (const row of rows) {
      const parsed = JSON.parse(row.content_json);
      const isRetired = row.retired_at !== null && row.retired_at !== undefined;
      if (isRetired || isStaleMarketplaceStatus(parsed.status)) {
        skippedStaleCount++;
        continue;
      }
      if (row.active_recipe_version_id) continue;
      if (!allowRelink && parsed?.manualUnlinkAt !== undefined && parsed?.manualUnlinkAt !== null) {
        skippedManualUnlinkCount++;
        continue;
      }
      const extSku = typeof parsed.externalSku === 'string' ? parsed.externalSku.trim() : '';
      if (!extSku || !row.matched_master_sku) {
        unmatchedCount++;
        if (unmatchedSample.length < 20) {
          unmatchedSample.push({
            channel: row.channel,
            shopId: row.shop_id,
            itemId: row.item_id,
            variantId: row.variant_id,
            externalSku: extSku || null,
            title: String(parsed.title || row.item_id),
          });
        }
        continue;
      }
      candidateRows.push(row);
    }

    const draftsByKey = new Map<string, { id: string; version: number; components: Array<{ masterSku: string; quantity: number }> }>();
    const rowsWithDraft = candidateRows.filter((r) => r.max_ver !== null);
    if (rowsWithDraft.length > 0) {
      const draftLookup = rowsWithDraft.map((r) => ({
        channel: r.channel,
        shopId: r.shop_id,
        itemId: r.item_id,
        variantId: r.variant_id,
        version: r.max_ver,
      }));
      const compRows = (await db.prepare(`
        SELECT rv.id AS recipe_version_id, rv.channel, rv.shop_id, rv.item_id, rv.variant_id, rv.version,
               rc.master_sku, rc.quantity
        FROM json_each(?) j
        JOIN inventory_variant_recipe_versions rv
          ON rv.channel = json_extract(j.value, '$.channel')
         AND rv.shop_id = json_extract(j.value, '$.shopId')
         AND rv.item_id = json_extract(j.value, '$.itemId')
         AND rv.variant_id = json_extract(j.value, '$.variantId')
         AND rv.version = CAST(json_extract(j.value, '$.version') AS INTEGER)
        LEFT JOIN inventory_variant_recipe_components rc ON rc.recipe_version_id = rv.id
      `).bind(JSON.stringify(draftLookup)).all<{
        recipe_version_id: string;
        channel: string;
        shop_id: string;
        item_id: string;
        variant_id: string;
        version: number;
        master_sku: string | null;
        quantity: number | null;
      }>()).results ?? [];
      for (const cr of compRows) {
        const k = `${cr.channel}\u0000${cr.shop_id}\u0000${cr.item_id}\u0000${cr.variant_id}`;
        let entry = draftsByKey.get(k);
        if (!entry) {
          entry = { id: cr.recipe_version_id, version: Number(cr.version), components: [] };
          draftsByKey.set(k, entry);
        }
        if (cr.master_sku !== null && cr.quantity !== null) {
          entry.components.push({ masterSku: cr.master_sku, quantity: Number(cr.quantity) });
        }
      }
    }

    for (const row of candidateRows) {
      if (row.max_ver !== null) {
        const k = `${row.channel}\u0000${row.shop_id}\u0000${row.item_id}\u0000${row.variant_id}`;
        const draft = draftsByKey.get(k);
        if (
          draft &&
          draft.components.length === 1 &&
          draft.components[0].masterSku === row.matched_master_sku &&
          draft.components[0].quantity === 1
        ) {
          const unit: Array<{ stmt: D1PreparedStatement; tracksActivation: boolean }> = [{
            tracksActivation: true,
            stmt: db.prepare(`
              INSERT OR IGNORE INTO inventory_active_recipe_versions (channel, shop_id, item_id, variant_id, recipe_version_id)
              SELECT r.channel, r.shop_id, r.item_id, r.variant_id, r.id
              FROM inventory_variant_recipe_versions r
              JOIN inventory_catalog_variants cat
                ON cat.channel = r.channel AND cat.shop_id = r.shop_id AND cat.item_id = r.item_id AND cat.variant_id = r.variant_id
              WHERE r.id = ?
                AND r.channel = ? AND r.shop_id = ? AND r.item_id = ? AND r.variant_id = ?
                AND cat.retired_at IS NULL
                AND ${staleCatSqlExclusion}
                AND r.version = (
                  SELECT MAX(r2.version) FROM inventory_variant_recipe_versions r2
                  WHERE r2.channel = r.channel AND r2.shop_id = r.shop_id AND r2.item_id = r.item_id AND r2.variant_id = r.variant_id
                )
                AND EXISTS (SELECT 1 FROM inventory_variant_recipe_components c JOIN inventory i ON i.sku = c.master_sku WHERE c.recipe_version_id = r.id)
            `).bind(draft.id, row.channel, row.shop_id, row.item_id, row.variant_id),
          }];
          if (allowRelink) {
            unit.push({
              tracksActivation: false,
              stmt: db.prepare(`
                UPDATE inventory_catalog_variants
                SET content_json = json_remove(content_json, '$.manualUnlinkAt')
                WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?
                  AND json_extract(content_json, '$.manualUnlinkAt') IS NOT NULL
                  AND EXISTS (
                    SELECT 1 FROM inventory_active_recipe_versions a
                    WHERE a.channel = inventory_catalog_variants.channel
                      AND a.shop_id = inventory_catalog_variants.shop_id
                      AND a.item_id = inventory_catalog_variants.item_id
                      AND a.variant_id = inventory_catalog_variants.variant_id
                  )
              `).bind(row.channel, row.shop_id, row.item_id, row.variant_id),
            });
          }
          variantUnits.push(unit);
        } else if (allowRelink && (() => {
          const p = JSON.parse(row.content_json);
          return p?.manualUnlinkAt !== undefined && p?.manualUnlinkAt !== null;
        })()) {
          const recipeId = crypto.randomUUID();
          const opId = `auto_relink_${crypto.randomUUID()}`;
          const prevVer = Number(row.max_ver);
          variantUnits.push([
            {
              tracksActivation: false,
              stmt: db.prepare(`
                INSERT INTO inventory_variant_recipe_versions
                  (id, channel, shop_id, item_id, variant_id, version, operation_id, created_by, created_at)
                SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
                WHERE COALESCE((SELECT MAX(r2.version) FROM inventory_variant_recipe_versions r2
                    WHERE r2.channel = ? AND r2.shop_id = ? AND r2.item_id = ? AND r2.variant_id = ?), 0) = ?
                  AND EXISTS (
                    SELECT 1 FROM inventory_catalog_variants cat
                    WHERE cat.channel = ? AND cat.shop_id = ? AND cat.item_id = ? AND cat.variant_id = ?
                      AND cat.retired_at IS NULL AND ${staleCatSqlExclusion}
                  )
                  AND EXISTS (SELECT 1 FROM inventory WHERE sku = ?)
              `).bind(
                recipeId, row.channel, row.shop_id, row.item_id, row.variant_id, prevVer + 1, opId, actor, now,
                row.channel, row.shop_id, row.item_id, row.variant_id, prevVer,
                row.channel, row.shop_id, row.item_id, row.variant_id,
                row.matched_master_sku
              ),
            },
            {
              tracksActivation: false,
              stmt: db.prepare(`
                INSERT INTO inventory_variant_recipe_components (recipe_version_id, master_sku, quantity)
                SELECT r.id, ?, 1
                FROM inventory_variant_recipe_versions r
                WHERE r.id = ? AND EXISTS (SELECT 1 FROM inventory WHERE sku = ?)
              `).bind(row.matched_master_sku, recipeId, row.matched_master_sku),
            },
            {
              tracksActivation: true,
              stmt: db.prepare(`
                INSERT INTO inventory_active_recipe_versions (channel, shop_id, item_id, variant_id, recipe_version_id)
                SELECT r.channel, r.shop_id, r.item_id, r.variant_id, r.id
                FROM inventory_variant_recipe_versions r
                WHERE r.id = ? AND EXISTS (SELECT 1 FROM inventory_variant_recipe_components c WHERE c.recipe_version_id = r.id)
                ON CONFLICT(channel, shop_id, item_id, variant_id) DO UPDATE SET
                  recipe_version_id = excluded.recipe_version_id
              `).bind(recipeId),
            },
            {
              tracksActivation: false,
              stmt: db.prepare(`
                UPDATE inventory_catalog_variants
                SET content_json = json_remove(content_json, '$.manualUnlinkAt')
                WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?
                  AND json_extract(content_json, '$.manualUnlinkAt') IS NOT NULL
                  AND EXISTS (
                    SELECT 1 FROM inventory_active_recipe_versions a
                    WHERE a.channel = inventory_catalog_variants.channel
                      AND a.shop_id = inventory_catalog_variants.shop_id
                      AND a.item_id = inventory_catalog_variants.item_id
                      AND a.variant_id = inventory_catalog_variants.variant_id
                  )
              `).bind(row.channel, row.shop_id, row.item_id, row.variant_id),
            },
          ]);
        } else {
          skippedDraftComboCount++;
        }
        continue;
      }

      const recipeId = crypto.randomUUID();
      const opId = `auto_exact_${crypto.randomUUID()}`;
      variantUnits.push([
        {
          tracksActivation: false,
          stmt: db.prepare(`
            INSERT INTO inventory_variant_recipe_versions
              (id, channel, shop_id, item_id, variant_id, version, operation_id, created_by, created_at)
            SELECT ?, ?, ?, ?, ?, 1, ?, ?, ?
            WHERE NOT EXISTS (
              SELECT 1 FROM inventory_variant_recipe_versions
              WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?
            )
            AND EXISTS (
              SELECT 1 FROM inventory_catalog_variants cat
              WHERE cat.channel = ? AND cat.shop_id = ? AND cat.item_id = ? AND cat.variant_id = ?
                AND cat.retired_at IS NULL AND ${staleCatSqlExclusion}
            )
            AND EXISTS (SELECT 1 FROM inventory WHERE sku = ?)
          `).bind(
            recipeId, row.channel, row.shop_id, row.item_id, row.variant_id, opId, actor, now,
            row.channel, row.shop_id, row.item_id, row.variant_id,
            row.channel, row.shop_id, row.item_id, row.variant_id,
            row.matched_master_sku
          ),
        },
        {
          tracksActivation: false,
          stmt: db.prepare(`
            INSERT INTO inventory_variant_recipe_components (recipe_version_id, master_sku, quantity)
            SELECT r.id, ?, 1
            FROM inventory_variant_recipe_versions r
            WHERE r.id = ? AND EXISTS (SELECT 1 FROM inventory WHERE sku = ?)
          `).bind(row.matched_master_sku, recipeId, row.matched_master_sku),
        },
        {
          tracksActivation: true,
          stmt: db.prepare(`
            INSERT OR IGNORE INTO inventory_active_recipe_versions (channel, shop_id, item_id, variant_id, recipe_version_id)
            SELECT r.channel, r.shop_id, r.item_id, r.variant_id, r.id
            FROM inventory_variant_recipe_versions r
            WHERE r.id = ? AND EXISTS (SELECT 1 FROM inventory_variant_recipe_components c WHERE c.recipe_version_id = r.id)
          `).bind(recipeId),
        },
        ...(allowRelink ? [{
          tracksActivation: false,
          stmt: db.prepare(`
            UPDATE inventory_catalog_variants
            SET content_json = json_remove(content_json, '$.manualUnlinkAt')
            WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?
              AND json_extract(content_json, '$.manualUnlinkAt') IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM inventory_active_recipe_versions a
                WHERE a.channel = inventory_catalog_variants.channel
                  AND a.shop_id = inventory_catalog_variants.shop_id
                  AND a.item_id = inventory_catalog_variants.item_id
                  AND a.variant_id = inventory_catalog_variants.variant_id
              )
          `).bind(row.channel, row.shop_id, row.item_id, row.variant_id),
        }] : []),
      ]);
    }

    const CHUNK_STMTS = 60;
    let pending: Array<{ stmt: D1PreparedStatement; tracksActivation: boolean }> = [];
    const flushPending = async () => {
      if (pending.length === 0) return;
      const results = await db.batch(pending.map((item) => item.stmt));
      for (let j = 0; j < pending.length; j++) {
        if (pending[j].tracksActivation) {
          activatedCount += Number((results[j] as any)?.meta?.changes ?? 0);
        }
      }
      pending = [];
    };
    for (const unit of variantUnits) {
      if (pending.length > 0 && pending.length + unit.length > CHUNK_STMTS) {
        await flushPending();
      }
      pending.push(...unit);
    }
    await flushPending();

    if (activatedCount > 0) {
      bumpInventoryReadRevision(db);
      await db.prepare(`
        INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
        VALUES (?, ?, 'RECIPE_AUTO_ACTIVATE_EXACT', 'INVENTORY_RECIPE', ?, ?, ?)
      `).bind(
        `aud_recipe_auto_${now}_${crypto.randomUUID().slice(0, 6)}`,
        actor,
        scopeLabel || 'ALL',
        `Auto-activated ${activatedCount} exact 1:1 SKU recipe(s)`,
        now
      ).run();
    }

    return { activatedCount, unmatchedCount, skippedDraftComboCount, skippedManualUnlinkCount, skippedStaleCount, unmatchedSample };
  }

  /**
   * Flags deleted/stale marketplace catalog variants as RETIRED/STALE without deleting
   * physical master inventory SKUs, recipe versions, active recipe snapshots, or order reservations.
   */
  async retireStaleCatalogVariants(
    db: D1Database,
    input: unknown,
    operatorId: string
  ): Promise<{
    readonly channel: string;
    readonly shopId: string;
    readonly retiredCount: number;
    readonly retiredVariants: ReadonlyArray<{ readonly itemId: string; readonly variantId: string }>;
  }> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new RecipeValidationError('CATALOG_RETIRE_INVALID', 'A JSON object is required.');
    }
    const raw = input as Record<string, unknown>;
    const channel = exactIdentifier(raw.channel, 'channel');
    const shopId = exactIdentifier(raw.shopId, 'shopId');
    const actor = exactIdentifier(operatorId, 'operatorId');
    if (!['shopee', 'lazada', 'tiktok'].includes(channel)) {
      throw new RecipeValidationError('CATALOG_RETIRE_INVALID', 'Unsupported catalog channel.');
    }
    const variantsInput = raw.variants;
    const olderThanMsRaw = raw.olderThanMs ?? raw.beforeChangedAt;
    const includeInactiveStatus = raw.includeInactiveStatus === true;
    const retireMissingFromCompletedScan = raw.retireMissingFromCompletedScan === true;

    let explicitVariants: Array<{ itemId: string; variantId: string }> | null = null;
    if (variantsInput !== undefined) {
      if (!Array.isArray(variantsInput) || variantsInput.length === 0 || variantsInput.length > 200) {
        throw new RecipeValidationError('CATALOG_RETIRE_INVALID', 'variants must be a non-empty array of at most 200 items.');
      }
      const seen = new Set<string>();
      explicitVariants = variantsInput.map((entry: unknown) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new RecipeValidationError('CATALOG_RETIRE_INVALID', 'Each variant must have itemId and variantId.');
        }
        const e = entry as Record<string, unknown>;
        const itemId = exactIdentifier(e.itemId ?? e.externalItemId, 'itemId');
        const variantId = exactIdentifier(e.variantId ?? e.externalVariantId, 'variantId');
        const k = `${itemId}:${variantId}`;
        if (seen.has(k)) throw new RecipeValidationError('CATALOG_RETIRE_INVALID', 'Duplicate variant in retire list.');
        seen.add(k);
        return { itemId, variantId };
      });
    }

    let olderThanMs: number | null = null;
    if (olderThanMsRaw !== undefined && olderThanMsRaw !== null) {
      if (typeof olderThanMsRaw !== 'number' || !Number.isSafeInteger(olderThanMsRaw) || olderThanMsRaw < 0) {
        throw new RecipeValidationError('CATALOG_RETIRE_INVALID', 'olderThanMs must be a nonnegative safe integer.');
      }
      olderThanMs = olderThanMsRaw;
    }

    const retireInactive = includeInactiveStatus || (explicitVariants === null && olderThanMs === null);

    try {
      if (!await db.prepare('SELECT id FROM shops WHERE channel=? AND shop_id=?').bind(channel, shopId).first()) {
        throw new RecipeValidationError('CATALOG_SHOP_NOT_FOUND', 'Canonical shop not found.', 404);
      }

      const toRetireMap = new Map<string, { itemId: string; variantId: string }>();

      if (explicitVariants) {
        const existingRows = (await db.prepare(`
          SELECT c.item_id, c.variant_id
          FROM json_each(?) j
          JOIN inventory_catalog_variants c
            ON c.channel = ? AND c.shop_id = ?
           AND c.item_id = json_extract(j.value, '$.itemId')
           AND c.variant_id = json_extract(j.value, '$.variantId')
          WHERE c.retired_at IS NULL
        `).bind(JSON.stringify(explicitVariants), channel, shopId).all<{ item_id: string; variant_id: string }>()).results ?? [];
        for (const r of existingRows) {
          toRetireMap.set(`${r.item_id}:${r.variant_id}`, { itemId: r.item_id, variantId: r.variant_id });
        }
      }

      if (olderThanMs !== null) {
        const oldRows = (await db.prepare(`
          SELECT item_id, variant_id
          FROM inventory_catalog_variants
          WHERE channel = ? AND shop_id = ? AND retired_at IS NULL AND changed_at < ?
          ORDER BY item_id, variant_id
          LIMIT 500
        `).bind(channel, shopId, olderThanMs).all<{ item_id: string; variant_id: string }>()).results ?? [];
        for (const r of oldRows) {
          toRetireMap.set(`${r.item_id}:${r.variant_id}`, { itemId: r.item_id, variantId: r.variant_id });
        }
      }

      if (retireMissingFromCompletedScan) {
        const windows = await this.getLatestCompletedCatalogScanWindows(db);
        const win = windows.get(`${channel}\u0000${shopId}`);
        if (win?.completed && win.scanStartRevision !== null) {
          const missedRows = (await db.prepare(`
            SELECT item_id, variant_id
            FROM inventory_catalog_variants
            WHERE channel = ? AND shop_id = ? AND retired_at IS NULL
              AND (last_seen_revision IS NULL OR last_seen_revision < ?)
            ORDER BY item_id, variant_id
            LIMIT 500
          `).bind(channel, shopId, win.scanStartRevision).all<{ item_id: string; variant_id: string }>()).results ?? [];
          for (const r of missedRows) {
            toRetireMap.set(`${r.item_id}:${r.variant_id}`, { itemId: r.item_id, variantId: r.variant_id });
          }
        }
      }

      if (retireInactive) {
        const activeRows = (await db.prepare(`
          SELECT item_id, variant_id, json_extract(content_json, '$.status') AS status
          FROM inventory_catalog_variants
          WHERE channel = ? AND shop_id = ? AND retired_at IS NULL
          ORDER BY item_id, variant_id
          LIMIT 500
        `).bind(channel, shopId).all<{ item_id: string; variant_id: string; status: string | null }>()).results ?? [];
        for (const r of activeRows) {
          if (isStaleMarketplaceStatus(r.status)) {
            toRetireMap.set(`${r.item_id}:${r.variant_id}`, { itemId: r.item_id, variantId: r.variant_id });
          }
        }
      }

      const targets = Array.from(toRetireMap.values());
      if (targets.length === 0) {
        return { channel, shopId, retiredCount: 0, retiredVariants: [] };
      }

      const now = Date.now();
      await db.batch([
        db.prepare(`
          UPDATE inventory_catalog_variants
          SET retired_at = ?
          WHERE channel = ? AND shop_id = ? AND retired_at IS NULL
            AND EXISTS (
              SELECT 1 FROM json_each(?) j
              WHERE json_extract(j.value, '$.itemId') = inventory_catalog_variants.item_id
                AND json_extract(j.value, '$.variantId') = inventory_catalog_variants.variant_id
            )
        `).bind(now, channel, shopId, JSON.stringify(targets)),
        db.prepare(`
          INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
          VALUES (?, ?, 'CATALOG_RETIRE_STALE', 'INVENTORY_CATALOG', ?, ?, ?)
        `).bind(
          `aud_cat_retire_${now}_${crypto.randomUUID().slice(0, 6)}`,
          actor,
          `${channel}:${shopId}`,
          `Retired ${targets.length} stale/inactive catalog variant(s)`,
          now
        ),
      ]);

      bumpInventoryReadRevision(db);
      return { channel, shopId, retiredCount: targets.length, retiredVariants: targets };
    } catch (err) {
      if (err instanceof RecipeValidationError) throw err;
      if (/no such table:.*inventory_catalog_/i.test(String(err))) {
        throw new RecipeValidationError('MIGRATION_0016_REQUIRED', 'Catalog storage not ready.', 503);
      }
      throw err;
    }
  }


  /** Read immutable versions of a variant draft; never falls back to seller SKU or another shop. */
  private async readDraft(db: D1Database, key: VariantRecipeKey,
    selector: { version?: number; operationId?: string } = {}): Promise<VariantRecipeDraft | null> {
    const clause = selector.operationId !== undefined ? ' AND operation_id = ?'
      : selector.version !== undefined ? ' AND version = ?' : '';
    const values: (string | number)[] = recipeKeyValues(key);
    if (selector.operationId !== undefined) values.push(selector.operationId);
    else if (selector.version !== undefined) values.push(selector.version);
    let rows: RecipeDraftRow[];
    try {
      const result = await db.prepare(`
        SELECT r.id, r.channel, r.shop_id, r.item_id, r.variant_id, r.version, r.created_at,
               c.master_sku, c.quantity
        FROM (
          SELECT id, channel, shop_id, item_id, variant_id, version, created_at
          FROM inventory_variant_recipe_versions
          WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?${clause}
          ORDER BY version DESC LIMIT 1
        ) r
        LEFT JOIN inventory_variant_recipe_components c ON c.recipe_version_id = r.id
        ORDER BY c.master_sku
      `).bind(...values).all<RecipeDraftRow>();
      rows = result.results ?? [];
    } catch (err) { return recipeStorageError(err); }
    if (!rows.length) return null;
    if (rows.some(row => row.master_sku === null || row.quantity === null)) {
      throw new RecipeValidationError('RECIPE_STORAGE_INCOMPLETE', 'Stored recipe is incomplete.', 503);
    }
    const components = [...this.normalizeRecipe(rows.map(row => ({masterSku: row.master_sku, quantity: row.quantity})))].sort((a,b) =>
      a.masterSku < b.masterSku ? -1 : a.masterSku > b.masterSku ? 1 : 0);
    return { ...key, id: rows[0].id, version: rows[0].version, createdAt: rows[0].created_at,
      activationState: 'DRAFT', components };
  }

  async getVariantRecipe(db: D1Database, identity: unknown, version?: number): Promise<VariantRecipeDraft | null> {
    const key = recipeKey(identity);
    if (version !== undefined) positiveInteger(version, 'version');
    return this.readDraft(db, key, {version});
  }

  /** Reads the currently active recipe pointer for an exact marketplace variant, if migration 0016 is applied. */
  async getActiveVariantRecipe(
    db: D1Database,
    identity: unknown
  ): Promise<{ readonly recipeVersionId: string; readonly version: number } | null> {
    const key = recipeKey(identity);
    try {
      const row = await db.prepare(`
        SELECT a.recipe_version_id, r.version
        FROM inventory_active_recipe_versions a
        JOIN inventory_variant_recipe_versions r ON r.id = a.recipe_version_id
        WHERE a.channel = ? AND a.shop_id = ? AND a.item_id = ? AND a.variant_id = ?
      `).bind(...recipeKeyValues(key)).first<{ recipe_version_id: string; version: number }>();
      return row ? { recipeVersionId: row.recipe_version_id, version: row.version } : null;
    } catch (err) {
      if (/no such table:\s*(?:main\.)?inventory_active_recipe_versions\b/i.test(String(err))) {
        return null;
      }
      throw err;
    }
  }

  /** Reads manual-unlink state and unique inventory SKU suggestion for one catalog variant. */
  async getCatalogVariantFlags(
    db: D1Database,
    identity: unknown
  ): Promise<{ readonly manualUnlinkAt: number | null; readonly matchedMasterSku: string | null }> {
    const key = recipeKey(identity);
    try {
      const skuTrimSql = catalogExternalSkuTrimSql('c');
      const row = await db.prepare(`
        SELECT json_extract(c.content_json, '$.manualUnlinkAt') AS manual_unlink_at,
               (${skuTrimSql}) AS ext_sku,
               i_ex.sku AS exact_sku
        FROM inventory_catalog_variants c
        LEFT JOIN inventory i_ex ON i_ex.sku = (${skuTrimSql})
        WHERE c.channel = ? AND c.shop_id = ? AND c.item_id = ? AND c.variant_id = ?
      `).bind(...recipeKeyValues(key)).first<{ manual_unlink_at: number | null; ext_sku: string | null; exact_sku: string | null }>();
      const rawAt = row?.manual_unlink_at;
      const manualUnlinkAt = typeof rawAt === 'number' && Number.isFinite(rawAt) ? rawAt : null;
      let matchedMasterSku: string | null = row?.exact_sku ?? null;
      if (!matchedMasterSku && row?.ext_sku) {
        const ciRows = (await db.prepare(
          'SELECT sku FROM inventory WHERE LOWER(sku) = LOWER(?) LIMIT 2'
        ).bind(row.ext_sku).all<{ sku: string }>()).results ?? [];
        if (ciRows.length === 1) matchedMasterSku = ciRows[0].sku;
      }
      return { manualUnlinkAt, matchedMasterSku };
    } catch (err) {
      if (/no such table:\s*(?:main\.)?inventory_catalog_variants\b/i.test(String(err))) {
        return { manualUnlinkAt: null, matchedMasterSku: null };
      }
      throw err;
    }
  }

  /**
   * Atomically promotes a saved DRAFT recipe into `inventory_active_recipe_versions`
   * for `{ channel, shopId, itemId, variantId }` after verifying all physical master SKUs exist.
   */
  async activateVariantRecipe(
    db: D1Database,
    input: unknown,
    operatorId: string
  ): Promise<{
    readonly recipe: Omit<VariantRecipeDraft, 'activationState'> & { readonly activationState: 'ACTIVE' };
    readonly activeRecipeVersionId: string;
    readonly activeVersion: number;
    readonly replayed: boolean;
  }> {
    const key = recipeKey(input);
    const raw = input as Record<string, unknown>;
    const actor = exactIdentifier(operatorId, 'operatorId');
    const explicitVersion = raw.version !== undefined && raw.version !== null
      ? positiveInteger(raw.version, 'version')
      : undefined;
    const explicitRecipeVersionId = raw.recipeVersionId !== undefined && raw.recipeVersionId !== null
      ? exactIdentifier(raw.recipeVersionId, 'recipeVersionId')
      : undefined;

    try {
      const shop = await db.prepare('SELECT id FROM shops WHERE channel = ? AND shop_id = ?')
        .bind(key.channel, key.shopId).first<{ id: string }>();
      if (!shop) {
        throw new RecipeValidationError('RECIPE_SHOP_NOT_FOUND', 'Canonical shop identity not found.', 404);
      }

      let targetDraft: VariantRecipeDraft | null = null;
      if (explicitRecipeVersionId !== undefined) {
        const versionRow = await db.prepare(
          'SELECT version FROM inventory_variant_recipe_versions WHERE id = ? AND channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?'
        ).bind(explicitRecipeVersionId, ...recipeKeyValues(key)).first<{ version: number }>();
        if (!versionRow) {
          throw new RecipeValidationError('RECIPE_NOT_FOUND', 'Saved draft recipe version not found for this exact variant.', 404);
        }
        targetDraft = await this.readDraft(db, key, { version: versionRow.version });
      } else {
        targetDraft = await this.readDraft(db, key, { version: explicitVersion });
      }
      if (!targetDraft) {
        throw new RecipeValidationError('RECIPE_NOT_FOUND', 'No saved draft recipe found for this exact variant.', 404);
      }

      // Verify all components exist in canonical inventory before activation
      const preview = await this.previewRecipe(db, targetDraft.components);
      if (preview.components.some((c) => c.state === 'PENDING_MAPPING')) {
        throw new RecipeValidationError('RECIPE_COMPONENT_NOT_FOUND', 'One or more physical master SKUs in this recipe do not exist in inventory.', 400);
      }

      const existingActive = await db.prepare(
        'SELECT recipe_version_id FROM inventory_active_recipe_versions WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?'
      ).bind(...recipeKeyValues(key)).first<{ recipe_version_id: string }>();

      if (existingActive && existingActive.recipe_version_id === targetDraft.id) {
        return {
          recipe: { ...targetDraft, activationState: 'ACTIVE' },
          activeRecipeVersionId: targetDraft.id,
          activeVersion: targetDraft.version,
          replayed: true,
        };
      }

      const now = Date.now();
      await db.batch([
        db.prepare(`
          INSERT INTO inventory_active_recipe_versions (channel, shop_id, item_id, variant_id, recipe_version_id)
          SELECT r.channel, r.shop_id, r.item_id, r.variant_id, r.id
          FROM inventory_variant_recipe_versions r
          WHERE r.id = ?
            AND r.channel = ? AND r.shop_id = ? AND r.item_id = ? AND r.variant_id = ?
            AND EXISTS (SELECT 1 FROM shops WHERE channel = r.channel AND shop_id = r.shop_id)
            AND EXISTS (SELECT 1 FROM inventory_variant_recipe_components c WHERE c.recipe_version_id = r.id)
            AND NOT EXISTS (
              SELECT 1 FROM inventory_variant_recipe_components c
              LEFT JOIN inventory i ON i.sku = c.master_sku
              WHERE c.recipe_version_id = r.id AND i.sku IS NULL
            )
          ON CONFLICT(channel, shop_id, item_id, variant_id) DO UPDATE SET
            recipe_version_id = excluded.recipe_version_id
        `).bind(targetDraft.id, ...recipeKeyValues(key)),
        db.prepare(`
          UPDATE inventory_catalog_variants
          SET content_json = json_remove(content_json, '$.manualUnlinkAt')
          WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?
            AND json_extract(content_json, '$.manualUnlinkAt') IS NOT NULL
        `).bind(...recipeKeyValues(key)),
        db.prepare(`
          INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
          VALUES (?, ?, 'RECIPE_ACTIVATE', 'INVENTORY_RECIPE', ?, ?, ?)
        `).bind(
          `aud_recipe_act_${now}_${crypto.randomUUID().slice(0, 6)}`,
          actor,
          `${key.channel}:${key.shopId}:${key.itemId}:${key.variantId}`,
          `Activated recipe v${targetDraft.version} (${targetDraft.id})`,
          now
        ),
      ]);

      const verified = await db.prepare(
        'SELECT recipe_version_id FROM inventory_active_recipe_versions WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?'
      ).bind(...recipeKeyValues(key)).first<{ recipe_version_id: string }>();

      if (!verified || verified.recipe_version_id !== targetDraft.id) {
        throw new RecipeValidationError('RECIPE_COMPONENT_NOT_FOUND', 'Recipe activation failed validation or component check.', 409);
      }

      bumpInventoryReadRevision(db);
      return {
        recipe: { ...targetDraft, activationState: 'ACTIVE' },
        activeRecipeVersionId: targetDraft.id,
        activeVersion: targetDraft.version,
        replayed: false,
      };
    } catch (err) {
      if (err instanceof RecipeValidationError) throw err;
      if (/no such table:\s*(?:main\.)?inventory_active_recipe_versions\b/i.test(String(err))) {
        throw new RecipeValidationError('MIGRATION_0016_REQUIRED', 'Active recipe storage is not ready.', 503);
      }
      return recipeStorageError(err);
    }
  }

  /**
   * Unlinks the active marketplace variant recipe without deleting immutable historical versions,
   * and stamps `$.manualUnlinkAt` so catalog resyncs never silently re-lock the variant.
   */
  async unlinkVariantRecipe(
    db: D1Database,
    input: unknown,
    operatorId: string
  ): Promise<{
    readonly unlinked: true;
    readonly removedActive: boolean;
    readonly latestVersion: number;
    readonly state: 'PENDING_MAPPING';
    readonly manualUnlinkAt: number;
  }> {
    const key = recipeKey(input);
    const actor = exactIdentifier(operatorId, 'operatorId');
    try {
      const shop = await db.prepare('SELECT id FROM shops WHERE channel = ? AND shop_id = ?')
        .bind(key.channel, key.shopId).first<{ id: string }>();
      if (!shop) {
        throw new RecipeValidationError('RECIPE_SHOP_NOT_FOUND', 'Canonical shop identity not found.', 404);
      }

      const now = Date.now();
      const results = await db.batch([
        db.prepare(
          'DELETE FROM inventory_active_recipe_versions WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?'
        ).bind(...recipeKeyValues(key)),
        db.prepare(`
          UPDATE inventory_catalog_variants
          SET content_json = json_set(content_json, '$.manualUnlinkAt', ?),
              changed_at = ?
          WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?
        `).bind(now, now, ...recipeKeyValues(key)),
        db.prepare(`
          INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
          VALUES (?, ?, 'RECIPE_UNLINK', 'INVENTORY_RECIPE', ?, ?, ?)
        `).bind(
          `aud_recipe_unlink_${now}_${crypto.randomUUID().slice(0, 6)}`,
          actor,
          `${key.channel}:${key.shopId}:${key.itemId}:${key.variantId}`,
          `Unlinked active recipe for variant ${key.itemId}/${key.variantId}`,
          now
        ),
      ]);

      const removedActive = Number((results?.[0] as any)?.meta?.changes ?? 0) > 0;
      const latestDraft = await this.readDraft(db, key).catch(() => null);
      bumpInventoryReadRevision(db);
      return {
        unlinked: true,
        removedActive,
        latestVersion: latestDraft?.version ?? 0,
        state: 'PENDING_MAPPING',
        manualUnlinkAt: now,
      };
    } catch (err) {
      if (err instanceof RecipeValidationError) throw err;
      if (/no such table:\s*(?:main\.)?inventory_active_recipe_versions\b/i.test(String(err))) {
        throw new RecipeValidationError('MIGRATION_0016_REQUIRED', 'Active recipe storage is not ready.', 503);
      }
      return recipeStorageError(err);
    }
  }

  /**
   * Save an immutable draft only. Order lifecycle must not consume it until catalog
   * attestation, pool migration and atomic reservation cutover are implemented.
   */
  async saveVariantRecipe(db: D1Database, input: unknown, operatorId: string):
      Promise<{ recipe: VariantRecipeDraft; replayed: boolean }> {
    const key = recipeKey(input);
    const raw = input as Record<string, unknown>;
    const expected = raw.expectedVersion;
    if (typeof expected !== 'number' || !Number.isSafeInteger(expected) ||
        expected < 0 || expected >= Number.MAX_SAFE_INTEGER) {
      throw new RecipeValidationError('INVALID_RECIPE_VERSION', 'expectedVersion must be a nonnegative safe integer below the maximum.');
    }
    const operationId = exactIdentifier(raw.operationId, 'operationId');
    const actor = exactIdentifier(operatorId, 'operatorId');
    const components = [...this.normalizeRecipe(raw.components)].sort((a,b) =>
      a.masterSku < b.masterSku ? -1 : a.masterSku > b.masterSku ? 1 : 0);
    const componentJson = JSON.stringify(components);
    const verifyReplay = (draft: VariantRecipeDraft) => {
      if (draft.version !== expected + 1 || JSON.stringify(draft.components) !== componentJson) {
        throw new RecipeValidationError('RECIPE_OPERATION_CONFLICT', 'Operation ID already used with a different recipe.', 409);
      }
      return { recipe: draft, replayed: true };
    };
    const replay = await this.readDraft(db, key, {operationId});
    if (replay) {
      const rep = verifyReplay(replay);
      await this.clearManualUnlinkFlag(db, key);
      return rep;
    }
    const current = await this.readDraft(db, key);
    if ((current?.version ?? 0) !== expected) {
      throw new RecipeValidationError('RECIPE_VERSION_CONFLICT', 'Recipe changed; reload before saving.', 409);
    }
    const shop = await db.prepare('SELECT id FROM shops WHERE channel = ? AND shop_id = ?')
      .bind(key.channel, key.shopId).first<{id: string}>();
    if (!shop) throw new RecipeValidationError('RECIPE_SHOP_NOT_FOUND', 'Canonical shop identity not found.', 404);
    const preview = await this.previewRecipe(db, components);
    if (preview.components.some(component => component.state === 'PENDING_MAPPING')) {
      throw new RecipeValidationError('RECIPE_COMPONENT_NOT_FOUND', 'A physical master SKU is missing.');
    }
    const id = crypto.randomUUID();
    const now = Date.now();
    try {
      // Both statements are one D1 transaction. NOT NULL constraints reject a stale
      // version/shop or a deleted component rather than leaving a partial recipe.
      await db.batch([
        db.prepare(`
          INSERT INTO inventory_variant_recipe_versions
            (id, channel, shop_id, item_id, variant_id, version, operation_id, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, (
            SELECT CASE WHEN EXISTS (SELECT 1 FROM shops WHERE channel = ? AND shop_id = ?)
              AND COALESCE((SELECT MAX(version) FROM inventory_variant_recipe_versions
                WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?), 0) = ?
              THEN ? ELSE NULL END
          ), ?, ?, ?)
        `).bind(id, ...recipeKeyValues(key), key.channel, key.shopId, ...recipeKeyValues(key),
          expected, expected + 1, operationId, actor, now),
        db.prepare(`
          INSERT INTO inventory_variant_recipe_components (recipe_version_id, master_sku, quantity)
          SELECT ?, CASE WHEN EXISTS (
            SELECT 1 FROM inventory i WHERE i.sku = json_extract(c.value, '$.masterSku')
          ) THEN json_extract(c.value, '$.masterSku') ELSE NULL END,
            json_extract(c.value, '$.quantity') FROM json_each(?) c
        `).bind(id, componentJson),
      ]);
    } catch (err) {
      // An ambiguous transport timeout can occur after commit: verify the exact
      // operation and payload before allowing a replay or reporting failure.
      const recovered = await this.readDraft(db, key, {operationId});
      if (recovered) {
        const rec = verifyReplay(recovered);
        await this.clearManualUnlinkFlag(db, key);
        return rec;
      }
      const latest = await this.readDraft(db, key);
      if ((latest?.version ?? 0) !== expected) {
        throw new RecipeValidationError('RECIPE_VERSION_CONFLICT', 'Recipe changed; reload before saving.', 409);
      }
      return recipeStorageError(err);
    }
    const saved = await this.readDraft(db, key, {operationId});
    if (!saved) throw new RecipeValidationError('RECIPE_READBACK_FAILED', 'Recipe save could not be verified.', 503);
    const verified = verifyReplay(saved);
    await this.clearManualUnlinkFlag(db, key);
    bumpInventoryReadRevision(db);
    return { recipe: verified.recipe, replayed: false };
  }


  /** Validate, combine identical physical SKUs, and keep exact case. */
  normalizeRecipe(input: unknown): ReadonlyArray<RecipeComponent> {
    if (!Array.isArray(input) || input.length === 0 || input.length > MAX_RECIPE_COMPONENTS) {
      throw new RecipeValidationError('INVALID_RECIPE_COMPONENTS', 'Provide between 1 and ' + MAX_RECIPE_COMPONENTS + ' recipe components.');
    }
    const grouped = new Map<string, number>();
    for (const raw of input) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
          typeof raw.masterSku !== 'string' || !raw.masterSku.trim() ||
          raw.masterSku !== raw.masterSku.trim() || raw.masterSku.length > 256) {
        throw new RecipeValidationError('INVALID_MASTER_SKU', 'Each component requires an exact physical master SKU.');
      }
      const quantity = positiveInteger(raw.quantity, 'quantity');
      grouped.set(raw.masterSku, positiveInteger((grouped.get(raw.masterSku) ?? 0) + quantity, 'combined quantity'));
    }
    return Array.from(grouped, ([masterSku, quantity]) => ({ masterSku, quantity }));
  }

  /**
   * Read-only preview from the canonical physical inventory.
   * TOTAL is not a pool allocation or reservation guarantee. Missing rows remain unknown.
   */
  async previewRecipe(db: D1Database, input: unknown, requestedSets: unknown = 1): Promise<RecipePreview> {
    const sets = positiveInteger(requestedSets, 'requestedSets');
    const normalized = this.normalizeRecipe(input);
    const expanded = normalized.map(component => ({
      ...component,
      requiredQuantity: positiveInteger(component.quantity * sets, 'required quantity'),
    }));
    const placeholders = expanded.map(() => '?').join(',');
    const result = await db.prepare(
      'SELECT sku, product_name, stock_quantity, reserved_quantity FROM inventory WHERE sku IN (' + placeholders + ')'
    ).bind(...expanded.map(component => component.masterSku)).all<{
      sku: string; product_name: string; stock_quantity: number; reserved_quantity: number;
    }>();
    const bySku = new Map((result.results ?? []).map(row => [row.sku, row]));
    const components: RecipePreviewComponent[] = expanded.map(component => {
      const row = bySku.get(component.masterSku);
      if (!row || !validBalance(row.stock_quantity, row.reserved_quantity)) {
        return {
          ...component,
          productName: row?.product_name ?? null,
          physical: row?.stock_quantity ?? null,
          reserved: row?.reserved_quantity ?? null,
          available: null,
          sellableSets: null,
          state: row ? 'INVALID_BALANCE' : 'PENDING_MAPPING',
        };
      }
      const available = row.stock_quantity - row.reserved_quantity;
      return {
        ...component,
        productName: row.product_name,
        physical: row.stock_quantity,
        reserved: row.reserved_quantity,
        available,
        sellableSets: Math.floor(available / component.quantity),
        state: 'READY',
      };
    });
    const state: RecipePreviewState = components.some(c => c.state === 'INVALID_BALANCE')
      ? 'INVALID_BALANCE' : components.some(c => c.state === 'PENDING_MAPPING') ? 'PENDING_MAPPING' : 'READY';
    const sellableSets = state === 'READY' ? Math.min(...components.map(c => c.sellableSets!)) : null;
    return { scope: 'TOTAL', poolAware: false, requestedSets: sets, state, components, sellableSets,
      canFulfillFromTotal: sellableSets !== null && sellableSets >= sets };
  }

  /**
   * Calculates channel available stock based on Master SKU stock and combo conversion ratio
   * e.g. 50 units in warehouse with ratio 24 = 2 cartons available on marketplace
   */
  calculateChannelStock(masterStockAvailable: number, ratio: number = 1): number {
    const safeRatio = Math.max(1, Math.floor(ratio));
    const safeStock = Math.max(0, Math.floor(masterStockAvailable));
    return Math.floor(safeStock / safeRatio);
  }

  /**
   * Upserts a channel SKU mapping linked to a Master SKU
   */
  async upsertMapping(db: D1Database, input: SkuChannelMappingInput): Promise<void> {
    const now = Date.now();
    const mappingId = input.id || `map_${input.shopId}_${input.externalSku}`;
    const autoSync = input.autoSyncStock === false ? 0 : 1;
    const ratio = Math.max(1, input.ratio ?? 1);

    const query = `
      INSERT INTO sku_channel_mappings (
        id, tenant_id, master_sku, shop_id, channel, external_item_id, external_sku, auto_sync_stock, ratio, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(shop_id, external_sku) DO UPDATE SET
        master_sku = excluded.master_sku,
        channel = excluded.channel,
        external_item_id = excluded.external_item_id,
        auto_sync_stock = excluded.auto_sync_stock,
        ratio = excluded.ratio,
        updated_at = excluded.updated_at;
    `;

    await db.prepare(query).bind(
      mappingId,
      input.tenantId,
      input.masterSku,
      input.shopId,
      input.channel,
      input.externalItemId,
      input.externalSku,
      autoSync,
      ratio,
      now
    ).run();
  }

  /**
   * Retrieves all active channel mappings for a Master SKU using Composite Index
   */
  async getMappingsByMasterSku(
    db: D1Database,
    masterSku: string,
    onlyAutoSync = true
  ): Promise<ReadonlyArray<SkuChannelMappingEntity>> {
    let query = 'SELECT * FROM sku_channel_mappings WHERE master_sku = ?';
    const bindArgs: any[] = [masterSku];

    if (onlyAutoSync) {
      query += ' AND auto_sync_stock = 1';
    }

    const res = await db.prepare(query).bind(...bindArgs).all<SkuChannelMappingEntity>();
    return res.results ?? [];
  }

  /**
   * Looks up internal Master SKU from an external marketplace SKU
   */
  async findByExternalSku(
    db: D1Database,
    shopId: string,
    externalSku: string
  ): Promise<SkuChannelMappingEntity | null> {
    const res = await db
      .prepare('SELECT * FROM sku_channel_mappings WHERE shop_id = ? AND external_sku = ? LIMIT 1')
      .bind(shopId, externalSku)
      .first<SkuChannelMappingEntity>();

    return res || null;
  }

  /**
   * Lists SKU channel mappings with optional filters and pagination
   */
  async listMappings(
    db: D1Database,
    params: ListMappingsParams = {}
  ): Promise<{ mappings: ReadonlyArray<SkuChannelMappingEntity>; total: number }> {
    const whereClauses: string[] = [];
    const binds: any[] = [];

    if (params.tenantId) {
      whereClauses.push('tenant_id = ?');
      binds.push(params.tenantId);
    }
    if (params.shopId) {
      whereClauses.push('shop_id = ?');
      binds.push(params.shopId);
    }
    if (params.channel) {
      whereClauses.push('channel = ?');
      binds.push(params.channel);
    }
    if (params.masterSku) {
      whereClauses.push('master_sku = ?');
      binds.push(params.masterSku);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const countRes = await db
      .prepare(`SELECT COUNT(*) as total FROM sku_channel_mappings ${whereSql}`)
      .bind(...binds)
      .first<{ total: number }>();
    const total = Number(countRes?.total || 0);

    const limit = Math.max(1, Math.min(params.limit || 50, 200));
    const offset = Math.max(0, params.offset || 0);

    const query = `SELECT * FROM sku_channel_mappings ${whereSql} ORDER BY updated_at DESC LIMIT ? OFFSET ?`;
    const res = await db.prepare(query).bind(...binds, limit, offset).all<SkuChannelMappingEntity>();

    return {
      mappings: res.results ?? [],
      total,
    };
  }

  /**
   * Deletes a channel SKU mapping by id
   */
  async deleteMapping(
    db: D1Database,
    id: string,
    tenantId?: string
  ): Promise<{ success: boolean; deleted: boolean }> {
    let query = 'DELETE FROM sku_channel_mappings WHERE id = ?';
    const binds: any[] = [id];
    if (tenantId) {
      query += ' AND tenant_id = ?';
      binds.push(tenantId);
    }
    const res = await db.prepare(query).bind(...binds).run();
    const changes = Number((res as any)?.meta?.changes ?? 0);
    return { success: true, deleted: changes > 0 };
  }
}
