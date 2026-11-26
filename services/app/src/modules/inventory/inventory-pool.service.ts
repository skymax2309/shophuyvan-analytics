/**
 * Draft inventory pool configuration. Physical totals and reservations remain in inventory.
 * These allocations are not active order stock until the ledger cutover is implemented.
 */
import { InventoryLedgerError } from './inventory-ledger.service.ts';
import { SkuMappingService } from './sku-mapping.service.ts';

const MAX_ALLOCATIONS_PER_SKU = 100;
const MAX_PAGE_SIZE = 100;
const DRAFT = 'DRAFT' as const;

function error(code: string, status: 400 | 404 | 409 | 503, message: string): never {
  throw new InventoryLedgerError(code, status, message);
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) error('INVALID_POOL_INPUT',400,'An object is required.');
  return value as Record<string, unknown>;
}
function identifier(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.length || value !== value.trim() ||
      value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) error('INVALID_POOL_INPUT',400,field+' must be an exact identifier.');
  return value;
}
function poolId(value: unknown, field: string): string | null {
  return value === null ? null : identifier(value,field);
}
function integer(value: unknown, field: string, min = 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) error('INVALID_POOL_INPUT',400,field+' must be a safe integer.');
  return value;
}
function storageError(err: unknown): never {
  if (err instanceof InventoryLedgerError) throw err;
  const message = String(err);
  if (/no such table:\s*(?:main\.)?inventory_(?:pools|pool_draft_balances|shop_pool_drafts|pool_draft_transfers)\b/i.test(message))
    error('MIGRATION_0015_REQUIRED',503,'Pool configuration storage is not ready.');
  for (const [code,description] of [
    ['POOL_INVALID_CANONICAL_BALANCE','Canonical inventory is missing or invalid.'],
    ['POOL_ALLOCATION_STALE','Canonical stock changed; allocations must be reconciled.'],
    ['POOL_INSUFFICIENT_SOURCE','Not enough unreserved stock in the source.'],
    ['POOL_ALLOCATION_LIMIT','Too many allocations for this SKU.'],
    ['POOL_ARCHIVED','Archived pool cannot be modified or used for new allocations.'],
  ] as const) {
    if (message.includes(code)) error(code,409,description);
  }
  if (message.includes('POOL_NOT_FOUND')) error('POOL_NOT_FOUND',404,'Pool does not exist.');
  throw err;
}

interface PoolRow { id: string; name: string; operation_id: string; created_at: number; archived_at?: number | null; }
interface AllocationRow { stock_quantity: number; reserved_quantity: number; pool_id: string | null; quantity: number | null; }
interface TransferRow { operation_id: string; master_sku: string; from_pool_id: string | null; to_pool_id: string | null; quantity: number; created_at: number; }
interface AssignmentRow { channel: string; shop_id: string; pool_id: string | null; version: number; operation_id: string; updated_at: number; }

function poolView(row: PoolRow) {
  const archivedAt = row.archived_at ?? null;
  return {id:row.id,name:row.name,createdAt:row.created_at,archivedAt,archived:archivedAt!==null,activationState:DRAFT};
}
function transferView(row: TransferRow) { return {operationId:row.operation_id,masterSku:row.master_sku,fromPoolId:row.from_pool_id,toPoolId:row.to_pool_id,quantity:row.quantity,createdAt:row.created_at,activationState:DRAFT}; }
function assignmentView(row: AssignmentRow) { return {channel:row.channel,shopId:row.shop_id,poolId:row.pool_id,version:row.version,operationId:row.operation_id,updatedAt:row.updated_at,activationState:DRAFT}; }

export interface PoolActivationShopKey {
  readonly channel: string;
  readonly shopId: string;
}

export interface PoolActivationVariantKey {
  readonly channel: string;
  readonly shopId: string;
  readonly itemId: string;
  readonly variantId: string;
}

export interface PoolActivationPolicy {
  readonly allowSharedResidual?: boolean;
  readonly sharedResidualApprovedShops?: ReadonlyArray<PoolActivationShopKey>;
  readonly intentionallyDisabledVariants?: ReadonlyArray<PoolActivationVariantKey>;
  readonly acknowledgedCaseCollisionKeys?: ReadonlyArray<string>;
}

export interface NormalizedPoolActivationPolicy {
  readonly allowSharedResidual: boolean | null;
  readonly sharedResidualApprovedShops: ReadonlyArray<PoolActivationShopKey>;
  readonly intentionallyDisabledVariants: ReadonlyArray<PoolActivationVariantKey>;
  readonly acknowledgedCaseCollisionKeys: ReadonlyArray<string>;
}

export interface PoolCaseCollisionGroup {
  readonly normalizedKey: string;
  readonly skus: ReadonlyArray<string>;
  readonly acknowledged: boolean;
}

export interface PoolActivationBlocker {
  readonly code: string;
  readonly message: string;
  readonly count?: number;
  readonly skus?: ReadonlyArray<string>;
  readonly shops?: ReadonlyArray<PoolActivationShopKey>;
  readonly variants?: ReadonlyArray<PoolActivationVariantKey>;
}

export interface PoolRuntimeActivationCoverage {
  readonly operationalShopsCount: number;
  readonly poolAssignedShopsCount: number;
  readonly sharedResidualShopsCount: number;
  readonly unassignedShopsCount: number;
  readonly invalidShopAssignmentsCount: number;
  readonly openOrderItemsTotal: number;
  readonly openOrderItemsMapped: number;
  readonly unmappedOrderVariantsCount: number;
  readonly sellableCatalogVariantsTotal: number;
  readonly sellableCatalogVariantsMapped: number;
  readonly disabledCatalogVariantsCount: number;
  readonly unmappedCatalogVariantsCount: number;
  readonly invalidActiveRecipesCount: number;
  readonly unresolvedCaseCollisionsCount: number;
}

export interface PoolRuntimeActivationReadiness {
  readonly ready: boolean;
  readonly runtimeEnabled: boolean;
  readonly revision: number;
  readonly readinessDigest: string;
  readonly policy: NormalizedPoolActivationPolicy;
  readonly blockers: ReadonlyArray<PoolActivationBlocker>;
  readonly caseCollisionGroups: ReadonlyArray<PoolCaseCollisionGroup>;
  readonly coverage: PoolRuntimeActivationCoverage;
  readonly summary: {
    readonly totalSkus: number;
    readonly totalPhysical: number;
    readonly totalReserved: number;
    readonly totalAllocated: number;
    readonly totalUnallocatedPhysical: number;
    readonly activePoolsCount: number;
    readonly archivedPoolsCount: number;
    readonly assignedShopsCount: number;
    readonly activeRecipesCount: number;
    readonly openPoolReservationsCount: number;
    readonly invalidBalanceSkusCount: number;
    readonly overAllocatedSkusCount: number;
    readonly legacyReservedUnits: number;
    readonly legacyOpenReservedOrdersCount: number;
    readonly staleWriteScopeCount: number;
  };
}

export interface PoolRuntimeActivationRecord {
  readonly id: string;
  readonly operationId: string;
  readonly readinessDigest: string;
  readonly expectedRevision: number;
  readonly policy: NormalizedPoolActivationPolicy;
  readonly approvedBy: string;
  readonly approvalRef: string;
  readonly activatedAt: number;
}

export interface ActivatePoolRuntimeResult {
  readonly activated: true;
  readonly replayed: boolean;
  readonly runtimeEnabled: boolean;
  readonly revision: number;
  readonly activation: PoolRuntimeActivationRecord;
}

const REQUIRED_0016_TABLES = [
  'inventory',
  'stock_movements_ledger',
  'orders',
  'order_items',
  'shops',
  'audit_logs',
  'inventory_pools',
  'inventory_pool_draft_balances',
  'inventory_shop_pool_drafts',
  'inventory_pool_runtime',
  'inventory_pool_write_scope',
  'inventory_order_reservations',
  'inventory_order_reservation_components',
  'inventory_active_recipe_versions',
  'inventory_variant_recipe_versions',
  'inventory_variant_recipe_components',
  'inventory_catalog_variants',
] as const;

const REQUIRED_0018_TABLES = [
  'inventory_pool_activation_scope',
  'inventory_pool_runtime_activations',
  'inventory_pool_runtime_state',
] as const;

const ACTIVATION_TRIGGER_BLOCKER_CODES = new Set([
  'POOL_ACTIVATION_GATE_REQUIRED',
  'STALE_WRITE_SCOPE',
  'INVALID_CANONICAL_BALANCE',
  'POOL_OVER_ALLOCATED',
  'LEGACY_OPEN_RESERVED_ORDERS_PRESENT',
  'LEGACY_RESERVED_UNITS_UNRECONCILED',
  'NO_OPERATIONAL_SHOPS',
  'UNASSIGNED_OPERATIONAL_SHOPS',
  'INVALID_SHOP_POOL_ASSIGNMENT',
  'INVALID_ACTIVE_RECIPE_COMPONENTS',
  'UNMAPPED_OPERATIONAL_ORDER_VARIANTS',
  'UNMAPPED_SELLABLE_CATALOG_VARIANTS',
  'SKU_CASE_COLLISION_UNRESOLVED',
]);

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256DigestInput(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    error('INVALID_POOL_INPUT', 400, field + ' must be a 64-character lowercase SHA-256 hex digest.');
  }
  return value;
}

async function computeSha256Hex(payload: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function normalizePoolActivationPolicy(policyInput?: unknown): NormalizedPoolActivationPolicy {
  if (policyInput === undefined || policyInput === null) {
    return {
      allowSharedResidual: null,
      sharedResidualApprovedShops: [],
      intentionallyDisabledVariants: [],
      acknowledgedCaseCollisionKeys: [],
    };
  }
  const raw = object(policyInput);
  const allowedKeys = new Set([
    'allowSharedResidual',
    'sharedResidualApprovedShops',
    'intentionallyDisabledVariants',
    'acknowledgedCaseCollisionKeys',
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      error('INVALID_POOL_INPUT', 400, `Unsupported activation policy field: ${key}.`);
    }
  }
  let allowSharedResidual: boolean | null = null;
  if (raw.allowSharedResidual !== undefined && raw.allowSharedResidual !== null) {
    if (typeof raw.allowSharedResidual !== 'boolean') {
      error('INVALID_POOL_INPUT', 400, 'policy.allowSharedResidual must be a boolean.');
    }
    allowSharedResidual = raw.allowSharedResidual;
  }

  const shopMap = new Map<string, PoolActivationShopKey>();
  if (raw.sharedResidualApprovedShops !== undefined) {
    if (!Array.isArray(raw.sharedResidualApprovedShops)) {
      error('INVALID_POOL_INPUT', 400, 'policy.sharedResidualApprovedShops must be an array.');
    }
    for (const entry of raw.sharedResidualApprovedShops) {
      const obj = object(entry);
      if (Object.keys(obj).some((k) => k !== 'channel' && k !== 'shopId')) {
        error('INVALID_POOL_INPUT', 400, 'sharedResidualApprovedShops entries may only contain channel and shopId.');
      }
      const channel = identifier(obj.channel, 'sharedResidualApprovedShops.channel');
      const shopId = identifier(obj.shopId, 'sharedResidualApprovedShops.shopId');
      shopMap.set(`${channel}\0${shopId}`, { channel, shopId });
    }
  }

  const variantMap = new Map<string, PoolActivationVariantKey>();
  if (raw.intentionallyDisabledVariants !== undefined) {
    if (!Array.isArray(raw.intentionallyDisabledVariants)) {
      error('INVALID_POOL_INPUT', 400, 'policy.intentionallyDisabledVariants must be an array.');
    }
    for (const entry of raw.intentionallyDisabledVariants) {
      const obj = object(entry);
      if (Object.keys(obj).some((k) => k !== 'channel' && k !== 'shopId' && k !== 'itemId' && k !== 'variantId')) {
        error('INVALID_POOL_INPUT', 400, 'intentionallyDisabledVariants entries must contain channel, shopId, itemId, variantId.');
      }
      const channel = identifier(obj.channel, 'intentionallyDisabledVariants.channel');
      const shopId = identifier(obj.shopId, 'intentionallyDisabledVariants.shopId');
      const itemId = identifier(obj.itemId, 'intentionallyDisabledVariants.itemId');
      const variantId = identifier(obj.variantId, 'intentionallyDisabledVariants.variantId');
      variantMap.set(`${channel}\0${shopId}\0${itemId}\0${variantId}`, { channel, shopId, itemId, variantId });
    }
  }

  const collisionKeySet = new Set<string>();
  if (raw.acknowledgedCaseCollisionKeys !== undefined) {
    if (!Array.isArray(raw.acknowledgedCaseCollisionKeys)) {
      error('INVALID_POOL_INPUT', 400, 'policy.acknowledgedCaseCollisionKeys must be an array.');
    }
    for (const entry of raw.acknowledgedCaseCollisionKeys) {
      if (typeof entry !== 'string') {
        error('INVALID_POOL_INPUT', 400, 'policy.acknowledgedCaseCollisionKeys entries must be strings.');
      }
      const normalized = entry.trim().toLowerCase();
      if (!normalized || normalized.length > 256 || /[\u0000-\u001f\u007f]/u.test(normalized)) {
        error('INVALID_POOL_INPUT', 400, 'policy.acknowledgedCaseCollisionKeys entries must be valid non-empty keys.');
      }
      collisionKeySet.add(normalized);
    }
  }

  return {
    allowSharedResidual,
    sharedResidualApprovedShops: Array.from(shopMap.values()).sort(
      (a, b) => compareLex(a.channel, b.channel) || compareLex(a.shopId, b.shopId)
    ),
    intentionallyDisabledVariants: Array.from(variantMap.values()).sort(
      (a, b) =>
        compareLex(a.channel, b.channel) ||
        compareLex(a.shopId, b.shopId) ||
        compareLex(a.itemId, b.itemId) ||
        compareLex(a.variantId, b.variantId)
    ),
    acknowledgedCaseCollisionKeys: Array.from(collisionKeySet).sort(compareLex),
  };
}

export interface ReconcilePreExistingReservationsResult {
  readonly reconciled: boolean;
  readonly dryRun: boolean;
  readonly requiresManualIntervention: boolean;
  readonly adjustedAllocationsCount: number;
  readonly adjustedSkus: ReadonlyArray<{
    readonly sku: string;
    readonly excessTrimmed: number;
    readonly physical: number;
    readonly reserved: number;
    readonly allocatedBefore: number;
    readonly allocatedAfter: number;
  }>;
  readonly invalidBalanceSkus: ReadonlyArray<{
    readonly sku: string;
    readonly physical: number;
    readonly reserved: number;
  }>;
  readonly legacyReservedOrders: ReadonlyArray<{
    readonly orderId: string;
    readonly orderSn: string;
    readonly shopId: string;
    readonly channel: string;
    readonly assignedToSharedResidual: true;
  }>;
  readonly verification: {
    readonly preTotalPhysical: number;
    readonly postTotalPhysical: number;
    readonly preTotalReserved: number;
    readonly postTotalReserved: number;
    readonly ledgerCountBefore: number;
    readonly ledgerCountAfter: number;
    readonly totalsPreserved: boolean;
  };
  readonly auditLogId: string | null;
}

async function checkPoolMigrationReadiness(db: D1Database): Promise<{
  readonly ok: boolean;
  readonly blockerCode?: 'MIGRATION_0016_REQUIRED' | 'MIGRATION_0018_REQUIRED';
  readonly message?: string;
}> {
  const allRequired = [...REQUIRED_0016_TABLES, ...REQUIRED_0018_TABLES];
  const tableRows = (
    await db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name IN (${allRequired.map(() => '?').join(',')})`)
      .bind(...allRequired)
      .all<{ name: string }>()
  ).results ?? [];
  const existingTables = new Set(tableRows.map((r) => r.name));
  const missing0016 = REQUIRED_0016_TABLES.filter((t) => !existingTables.has(t));
  if (missing0016.length > 0) {
    return {
      ok: false,
      blockerCode: 'MIGRATION_0016_REQUIRED',
      message: `Missing required tables: ${missing0016.join(', ')}`,
    };
  }
  const ledgerCols = new Set(
    ((await db.prepare('PRAGMA table_info(stock_movements_ledger)').all<{ name: string }>()).results ?? []).map((c) => c.name)
  );
  const itemCols = new Set(
    ((await db.prepare('PRAGMA table_info(order_items)').all<{ name: string }>()).results ?? []).map((c) => c.name)
  );
  if (!ledgerCols.has('pool_id') || !itemCols.has('marketplace_item_id') || !itemCols.has('marketplace_variant_id')) {
    return {
      ok: false,
      blockerCode: 'MIGRATION_0016_REQUIRED',
      message: 'Required 0016 columns (stock_movements_ledger.pool_id, order_items.marketplace_item_id/variant_id) are missing.',
    };
  }
  const missing0018 = REQUIRED_0018_TABLES.filter((t) => !existingTables.has(t));
  if (missing0018.length > 0) {
    return {
      ok: false,
      blockerCode: 'MIGRATION_0018_REQUIRED',
      message: `Missing required 0018 activation gate tables: ${missing0018.join(', ')}`,
    };
  }
  return { ok: true };
}

export async function checkPoolRuntimeActivationReadiness(
  db: D1Database,
  policyInput?: PoolActivationPolicy
): Promise<PoolRuntimeActivationReadiness> {
  const policy = normalizePoolActivationPolicy(policyInput);
  const emptyCoverage: PoolRuntimeActivationCoverage = {
    operationalShopsCount: 0,
    poolAssignedShopsCount: 0,
    sharedResidualShopsCount: 0,
    unassignedShopsCount: 0,
    invalidShopAssignmentsCount: 0,
    openOrderItemsTotal: 0,
    openOrderItemsMapped: 0,
    unmappedOrderVariantsCount: 0,
    sellableCatalogVariantsTotal: 0,
    sellableCatalogVariantsMapped: 0,
    disabledCatalogVariantsCount: 0,
    unmappedCatalogVariantsCount: 0,
    invalidActiveRecipesCount: 0,
    unresolvedCaseCollisionsCount: 0,
  };
  const emptySummary = {
    totalSkus: 0,
    totalPhysical: 0,
    totalReserved: 0,
    totalAllocated: 0,
    totalUnallocatedPhysical: 0,
    activePoolsCount: 0,
    archivedPoolsCount: 0,
    assignedShopsCount: 0,
    activeRecipesCount: 0,
    openPoolReservationsCount: 0,
    invalidBalanceSkusCount: 0,
    overAllocatedSkusCount: 0,
    legacyReservedUnits: 0,
    legacyOpenReservedOrdersCount: 0,
    staleWriteScopeCount: 0,
  };

  const mig = await checkPoolMigrationReadiness(db);
  if (!mig.ok) {
    let runtimeEnabled = false;
    try {
      const rt = await db.prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton=1').first<{ enabled?: number }>();
      runtimeEnabled = Number(rt?.enabled ?? 0) === 1;
    } catch {}
    const blockers: PoolActivationBlocker[] = [
      { code: mig.blockerCode!, message: mig.message! },
    ];
    const readinessDigest = await computeSha256Hex({
      schema: 'POOL_ACTIVATION_READINESS_V1',
      runtimeEnabled,
      revision: 0,
      policy,
      blockers,
    });
    return {
      ready: false,
      runtimeEnabled,
      revision: 0,
      readinessDigest,
      policy,
      blockers,
      caseCollisionGroups: [],
      coverage: emptyCoverage,
      summary: emptySummary,
    };
  }

  const runtimeRow = await db.prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton=1').first<{ enabled: number }>();
  const runtimeEnabled = Number(runtimeRow?.enabled ?? 0) === 1;
  const stateRow = await db.prepare('SELECT revision FROM inventory_pool_runtime_state WHERE singleton=1').first<{ revision: number }>();
  const revision = Number(stateRow?.revision ?? 0);
  const scopeRow = await db.prepare('SELECT COUNT(*) AS cnt FROM inventory_pool_write_scope').first<{ cnt: number }>();
  const staleWriteScopeCount = Number(scopeRow?.cnt ?? 0);

  const poolStats = await db.prepare(`
    SELECT
      SUM(CASE WHEN archived_at IS NULL THEN 1 ELSE 0 END) AS active_cnt,
      SUM(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END) AS archived_cnt
    FROM inventory_pools
  `).first<{ active_cnt: number | null; archived_cnt: number | null }>();
  const shopStats = await db.prepare('SELECT COUNT(*) AS cnt FROM inventory_shop_pool_drafts WHERE pool_id IS NOT NULL').first<{ cnt: number }>();
  const recipeStats = await db.prepare('SELECT COUNT(*) AS cnt FROM inventory_active_recipe_versions').first<{ cnt: number }>();
  const openResStats = await db.prepare("SELECT COUNT(*) AS cnt FROM inventory_order_reservations WHERE state='RESERVED'").first<{ cnt: number }>();

  const shopTableCols = new Set(
    ((await db.prepare('PRAGMA table_info(shops)').all<{ name: string }>()).results ?? []).map((c) => c.name)
  );
  const shopStatusExpr =
    shopTableCols.has('status') && shopTableCols.has('auth_status')
      ? "COALESCE(NULLIF(UPPER(TRIM(s.status)),''), UPPER(TRIM(s.auth_status)), 'ACTIVE')"
      : shopTableCols.has('auth_status')
        ? "COALESCE(UPPER(TRIM(s.auth_status)), 'ACTIVE')"
        : shopTableCols.has('status')
          ? "COALESCE(UPPER(TRIM(s.status)), 'ACTIVE')"
          : "'ACTIVE'";

  const opShopRows = (
    await db
      .prepare(`
        SELECT s.channel, s.shop_id, ${shopStatusExpr} AS effective_status,
               d.channel AS has_assignment, d.pool_id, d.version AS assignment_version,
               p.id AS pool_exists_id, p.archived_at AS pool_archived_at
        FROM shops s
        LEFT JOIN inventory_shop_pool_drafts d ON d.channel = s.channel AND d.shop_id = s.shop_id
        LEFT JOIN inventory_pools p ON p.id = d.pool_id
        WHERE ${shopStatusExpr} NOT IN ('DISCONNECTED', 'DISABLED', 'ARCHIVED', 'DELETED')
        ORDER BY s.channel, s.shop_id
      `)
      .all<{
        channel: string;
        shop_id: string;
        effective_status: string;
        has_assignment: string | null;
        pool_id: string | null;
        assignment_version: number | null;
        pool_exists_id: string | null;
        pool_archived_at: number | null;
      }>()
  ).results ?? [];

  const approvedSharedShopSet = new Set(
    policy.sharedResidualApprovedShops.map((s) => `${s.channel}\0${s.shopId}`)
  );
  const unassignedShops: PoolActivationShopKey[] = [];
  const invalidShopAssignments: PoolActivationShopKey[] = [];
  let poolAssignedShopsCount = 0;
  let sharedResidualShopsCount = 0;
  const shopFingerprint: Array<{
    channel: string;
    shopId: string;
    status: string;
    poolId: string | null;
    assignmentVersion: number;
    assignmentState: string;
  }> = [];

  for (const row of opShopRows) {
    let assignmentState = 'UNASSIGNED';
    if (row.has_assignment !== null) {
      if (row.pool_id !== null) {
        if (!row.pool_exists_id || row.pool_archived_at !== null) {
          assignmentState = 'INVALID_POOL';
          invalidShopAssignments.push({ channel: row.channel, shopId: row.shop_id });
        } else {
          assignmentState = 'POOL';
          poolAssignedShopsCount++;
        }
      } else if (policy.allowSharedResidual === false) {
        assignmentState = 'SHARED_RESIDUAL_DISALLOWED';
        invalidShopAssignments.push({ channel: row.channel, shopId: row.shop_id });
      } else {
        assignmentState = 'SHARED_RESIDUAL_DB';
        sharedResidualShopsCount++;
      }
    } else if (policy.allowSharedResidual === true && approvedSharedShopSet.has(`${row.channel}\0${row.shop_id}`)) {
      assignmentState = 'SHARED_RESIDUAL_POLICY';
      sharedResidualShopsCount++;
    } else {
      unassignedShops.push({ channel: row.channel, shopId: row.shop_id });
    }
    shopFingerprint.push({
      channel: row.channel,
      shopId: row.shop_id,
      status: row.effective_status,
      poolId: row.pool_id ?? null,
      assignmentVersion: Number(row.assignment_version ?? 0),
      assignmentState,
    });
  }

  const invRows = (await db.prepare(`
    SELECT i.sku, i.stock_quantity, i.reserved_quantity,
      COALESCE((SELECT SUM(b.quantity) FROM inventory_pool_draft_balances b WHERE b.master_sku = i.sku), 0) AS allocated,
      COALESCE((
        SELECT SUM(c.quantity) FROM inventory_order_reservation_components c
        JOIN inventory_order_reservations r ON r.id = c.reservation_id
        WHERE c.master_sku = i.sku AND r.state = 'RESERVED'
      ), 0) AS pool_reserved
    FROM inventory i
    ORDER BY i.sku
  `).all<{ sku: string; stock_quantity: number; reserved_quantity: number; allocated: number; pool_reserved: number }>()).results ?? [];

  let totalPhysical = 0;
  let totalReserved = 0;
  let totalAllocated = 0;
  let legacyReservedUnits = 0;
  const invalidSkus: string[] = [];
  const overAllocatedSkus: string[] = [];
  const collisionBuckets = new Map<string, string[]>();

  for (const r of invRows) {
    const physical = Number(r.stock_quantity);
    const reserved = Number(r.reserved_quantity);
    const allocated = Number(r.allocated);
    const poolReserved = Number(r.pool_reserved);
    totalPhysical += Number.isFinite(physical) ? physical : 0;
    totalReserved += Number.isFinite(reserved) ? reserved : 0;
    totalAllocated += Number.isFinite(allocated) ? allocated : 0;

    const normKey = r.sku.trim().toLowerCase();
    const bucket = collisionBuckets.get(normKey);
    if (bucket) {
      bucket.push(r.sku);
    } else {
      collisionBuckets.set(normKey, [r.sku]);
    }

    const valid = Number.isSafeInteger(physical) && Number.isSafeInteger(reserved) &&
      physical >= 0 && reserved >= 0 && reserved <= physical;
    if (!valid) {
      invalidSkus.push(r.sku);
      continue;
    }
    if (allocated > physical - reserved) {
      overAllocatedSkus.push(r.sku);
    }
    if (reserved > poolReserved) {
      legacyReservedUnits += (reserved - poolReserved);
    }
  }

  const acknowledgedCollisionSet = new Set(policy.acknowledgedCaseCollisionKeys);
  const caseCollisionGroups: PoolCaseCollisionGroup[] = [];
  const unresolvedCollisionSkus: string[] = [];
  for (const [normalizedKey, skus] of Array.from(collisionBuckets.entries()).sort((a, b) => compareLex(a[0], b[0]))) {
    const uniqueExact = Array.from(new Set(skus)).sort(compareLex);
    if (uniqueExact.length >= 2) {
      const acknowledged = acknowledgedCollisionSet.has(normalizedKey);
      caseCollisionGroups.push({ normalizedKey, skus: uniqueExact, acknowledged });
      if (!acknowledged) {
        unresolvedCollisionSkus.push(...uniqueExact);
      }
    }
  }

  const activeRecipeRows = (
    await db
      .prepare(`
        SELECT a.channel, a.shop_id, a.item_id, a.variant_id, a.recipe_version_id,
               r.id AS version_exists_id,
               COUNT(c.master_sku) AS total_comp_cnt,
               SUM(CASE WHEN c.master_sku IS NOT NULL AND i.sku IS NULL THEN 1 ELSE 0 END) AS missing_sku_cnt
        FROM inventory_active_recipe_versions a
        LEFT JOIN inventory_variant_recipe_versions r
          ON r.id = a.recipe_version_id
         AND r.channel = a.channel AND r.shop_id = a.shop_id
         AND r.item_id = a.item_id AND r.variant_id = a.variant_id
        LEFT JOIN inventory_variant_recipe_components c ON c.recipe_version_id = r.id
        LEFT JOIN inventory i ON i.sku = c.master_sku
        GROUP BY a.channel, a.shop_id, a.item_id, a.variant_id, a.recipe_version_id, r.id
        ORDER BY a.channel, a.shop_id, a.item_id, a.variant_id
      `)
      .all<{
        channel: string;
        shop_id: string;
        item_id: string;
        variant_id: string;
        recipe_version_id: string;
        version_exists_id: string | null;
        total_comp_cnt: number;
        missing_sku_cnt: number;
      }>()
  ).results ?? [];

  const invalidActiveRecipeVariants: PoolActivationVariantKey[] = [];
  const validActiveRecipeMap = new Map<string, string>();
  for (const r of activeRecipeRows) {
    const valid =
      r.version_exists_id !== null &&
      Number(r.total_comp_cnt ?? 0) > 0 &&
      Number(r.missing_sku_cnt ?? 0) === 0;
    if (!valid) {
      invalidActiveRecipeVariants.push({
        channel: r.channel,
        shopId: r.shop_id,
        itemId: r.item_id,
        variantId: r.variant_id,
      });
    } else {
      validActiveRecipeMap.set(`${r.channel}\0${r.shop_id}\0${r.item_id}\0${r.variant_id}`, r.recipe_version_id);
    }
  }

  const openOrderItemRows = (
    await db
      .prepare(`
        SELECT o.id AS order_id, o.channel, o.shop_id,
               oi.id AS order_item_id, oi.marketplace_item_id, oi.marketplace_variant_id
        FROM orders o
        JOIN order_items oi ON oi.order_id = o.id
        WHERE o.status IN ('READY_TO_SHIP', 'PROCESSED')
          AND o.warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI')
        ORDER BY o.channel, o.shop_id, o.id, oi.id
      `)
      .all<{
        order_id: string;
        channel: string;
        shop_id: string;
        order_item_id: string;
        marketplace_item_id: string | null;
        marketplace_variant_id: string | null;
      }>()
  ).results ?? [];

  const unmappedOrderVariantsMap = new Map<string, PoolActivationVariantKey>();
  let openOrderItemsMapped = 0;
  for (const row of openOrderItemRows) {
    const itemId = typeof row.marketplace_item_id === 'string' ? row.marketplace_item_id : '';
    const variantId = typeof row.marketplace_variant_id === 'string' ? row.marketplace_variant_id : '';
    const keyStr = `${row.channel}\0${row.shop_id}\0${itemId}\0${variantId}`;
    if (itemId.length > 0 && variantId.length > 0 && validActiveRecipeMap.has(keyStr)) {
      openOrderItemsMapped++;
    } else {
      unmappedOrderVariantsMap.set(keyStr, {
        channel: row.channel,
        shopId: row.shop_id,
        itemId,
        variantId,
      });
    }
  }

  const catalogVariantRows = (
    await db
      .prepare(`
        SELECT c.channel, c.shop_id, c.item_id, c.variant_id, c.changed_at
        FROM inventory_catalog_variants c
        JOIN shops s ON s.channel = c.channel AND s.shop_id = c.shop_id
        WHERE c.retired_at IS NULL
          AND ${shopStatusExpr} NOT IN ('DISCONNECTED', 'DISABLED', 'ARCHIVED', 'DELETED')
        ORDER BY c.channel, c.shop_id, c.item_id, c.variant_id
      `)
      .all<{
        channel: string;
        shop_id: string;
        item_id: string;
        variant_id: string;
        changed_at: number;
      }>()
  ).results ?? [];

  const disabledVariantSet = new Set(
    policy.intentionallyDisabledVariants.map((v) => `${v.channel}\0${v.shopId}\0${v.itemId}\0${v.variantId}`)
  );
  const unmappedCatalogVariants: PoolActivationVariantKey[] = [];
  let sellableCatalogVariantsMapped = 0;
  let disabledCatalogVariantsCount = 0;
  for (const row of catalogVariantRows) {
    const keyStr = `${row.channel}\0${row.shop_id}\0${row.item_id}\0${row.variant_id}`;
    if (disabledVariantSet.has(keyStr)) {
      disabledCatalogVariantsCount++;
      continue;
    }
    if (validActiveRecipeMap.has(keyStr)) {
      sellableCatalogVariantsMapped++;
    } else {
      unmappedCatalogVariants.push({
        channel: row.channel,
        shopId: row.shop_id,
        itemId: row.item_id,
        variantId: row.variant_id,
      });
    }
  }

  const legacyOrderRows = (await db.prepare(`
    SELECT DISTINCT o.id
    FROM orders o
    JOIN stock_movements_ledger l ON l.shop_id = o.shop_id AND l.order_sn = o.order_sn AND l.order_sn IS NOT NULL
    LEFT JOIN inventory_order_reservations r ON r.order_id = o.id
    WHERE o.status IN ('READY_TO_SHIP','PROCESSED')
      AND o.warehouse_status IN ('CHO_XAC_NHAN','CHO_IN_DON','CHO_DONG_GOI')
      AND l.movement_type = 'RESERVE'
      AND r.id IS NULL
    ORDER BY o.id
  `).all<{ id: string }>()).results ?? [];
  const legacyOpenReservedOrdersCount = legacyOrderRows.length;

  const blockers: PoolActivationBlocker[] = [];
  if (staleWriteScopeCount > 0) {
    blockers.push({
      code: 'STALE_WRITE_SCOPE',
      message: 'Orphan inventory_pool_write_scope lock row detected.',
      count: staleWriteScopeCount,
    });
  }
  if (opShopRows.length === 0) {
    blockers.push({
      code: 'NO_OPERATIONAL_SHOPS',
      message: 'At least one operational shop must exist before activating pool runtime.',
      count: 0,
    });
  }
  if (invalidShopAssignments.length > 0) {
    blockers.push({
      code: 'INVALID_SHOP_POOL_ASSIGNMENT',
      message: 'One or more operational shops reference a missing, archived, or policy-disallowed pool assignment.',
      count: invalidShopAssignments.length,
      shops: invalidShopAssignments.slice(0, 20),
    });
  }
  if (unassignedShops.length > 0) {
    blockers.push({
      code: 'UNASSIGNED_OPERATIONAL_SHOPS',
      message: 'Every operational shop must be assigned to an active pool or explicitly approved for Shared Residual.',
      count: unassignedShops.length,
      shops: unassignedShops.slice(0, 20),
    });
  }
  if (invalidSkus.length > 0) {
    blockers.push({
      code: 'INVALID_CANONICAL_BALANCE',
      message: 'One or more SKUs have negative stock or reserved_quantity exceeding stock_quantity.',
      count: invalidSkus.length,
      skus: invalidSkus.slice(0, 20),
    });
  }
  if (overAllocatedSkus.length > 0) {
    blockers.push({
      code: 'POOL_OVER_ALLOCATED',
      message: 'Allocated pool balances exceed canonical available stock (physical - reserved); run reconcilePreExistingReservations first.',
      count: overAllocatedSkus.length,
      skus: overAllocatedSkus.slice(0, 20),
    });
  }
  if (legacyOpenReservedOrdersCount > 0) {
    blockers.push({
      code: 'LEGACY_OPEN_RESERVED_ORDERS_PRESENT',
      message: 'Open reservable orders with legacy RESERVE ledger rows must be reconciled before pool runtime activation.',
      count: legacyOpenReservedOrdersCount,
    });
  }
  if (legacyReservedUnits > 0) {
    blockers.push({
      code: 'LEGACY_RESERVED_UNITS_UNRECONCILED',
      message: 'Canonical inventory.reserved_quantity includes units not backed by pool order reservations.',
      count: legacyReservedUnits,
    });
  }
  if (invalidActiveRecipeVariants.length > 0) {
    blockers.push({
      code: 'INVALID_ACTIVE_RECIPE_COMPONENTS',
      message: 'One or more active recipes reference a missing version, empty components, or non-existent inventory SKU.',
      count: invalidActiveRecipeVariants.length,
      variants: invalidActiveRecipeVariants.slice(0, 20),
    });
  }
  const unmappedOrderVariants = Array.from(unmappedOrderVariantsMap.values());
  if (unmappedOrderVariants.length > 0) {
    blockers.push({
      code: 'UNMAPPED_OPERATIONAL_ORDER_VARIANTS',
      message: 'All open reservable order items must map to valid active recipes.',
      count: unmappedOrderVariants.length,
      variants: unmappedOrderVariants.slice(0, 20),
    });
  }
  if (unmappedCatalogVariants.length > 0) {
    blockers.push({
      code: 'UNMAPPED_SELLABLE_CATALOG_VARIANTS',
      message: 'All non-retired sellable catalog variants on operational shops must map to active recipes or be explicitly disabled.',
      count: unmappedCatalogVariants.length,
      variants: unmappedCatalogVariants.slice(0, 20),
    });
  }
  if (unresolvedCollisionSkus.length > 0) {
    const unresolvedCount = caseCollisionGroups.filter((g) => !g.acknowledged).length;
    blockers.push({
      code: 'SKU_CASE_COLLISION_UNRESOLVED',
      message: 'Case-insensitive SKU collisions detected in inventory; acknowledge explicitly after stocktake before activating.',
      count: unresolvedCount,
      skus: unresolvedCollisionSkus.slice(0, 20),
    });
  }

  const coverage: PoolRuntimeActivationCoverage = {
    operationalShopsCount: opShopRows.length,
    poolAssignedShopsCount,
    sharedResidualShopsCount,
    unassignedShopsCount: unassignedShops.length,
    invalidShopAssignmentsCount: invalidShopAssignments.length,
    openOrderItemsTotal: openOrderItemRows.length,
    openOrderItemsMapped,
    unmappedOrderVariantsCount: unmappedOrderVariants.length,
    sellableCatalogVariantsTotal: catalogVariantRows.length - disabledCatalogVariantsCount,
    sellableCatalogVariantsMapped,
    disabledCatalogVariantsCount,
    unmappedCatalogVariantsCount: unmappedCatalogVariants.length,
    invalidActiveRecipesCount: invalidActiveRecipeVariants.length,
    unresolvedCaseCollisionsCount: caseCollisionGroups.filter((g) => !g.acknowledged).length,
  };

  const readinessDigest = await computeSha256Hex({
    schema: 'POOL_ACTIVATION_READINESS_V1',
    runtimeEnabled,
    revision,
    policy,
    shops: shopFingerprint,
    inventory: invRows.map((r) => ({
      sku: r.sku,
      physical: r.stock_quantity,
      reserved: r.reserved_quantity,
      allocated: r.allocated,
      poolReserved: r.pool_reserved,
    })),
    activeRecipes: activeRecipeRows.map((r) => ({
      channel: r.channel,
      shopId: r.shop_id,
      itemId: r.item_id,
      variantId: r.variant_id,
      recipeVersionId: r.recipe_version_id,
    })),
    openOrderItems: openOrderItemRows.map((r) => ({
      orderId: r.order_id,
      orderItemId: r.order_item_id,
      channel: r.channel,
      shopId: r.shop_id,
      itemId: r.marketplace_item_id,
      variantId: r.marketplace_variant_id,
    })),
    catalogVariants: catalogVariantRows.map((r) => ({
      channel: r.channel,
      shopId: r.shop_id,
      itemId: r.item_id,
      variantId: r.variant_id,
      changedAt: r.changed_at,
    })),
    legacyOpenOrderIds: legacyOrderRows.map((r) => r.id),
    staleWriteScopeCount,
    blockers: blockers.map((b) => ({ code: b.code, count: b.count ?? 0 })),
    caseCollisionGroups,
  });

  return {
    ready: blockers.length === 0,
    runtimeEnabled,
    revision,
    readinessDigest,
    policy,
    blockers,
    caseCollisionGroups,
    coverage,
    summary: {
      totalSkus: invRows.length,
      totalPhysical,
      totalReserved,
      totalAllocated,
      totalUnallocatedPhysical: totalPhysical - totalAllocated,
      activePoolsCount: Number(poolStats?.active_cnt ?? 0),
      archivedPoolsCount: Number(poolStats?.archived_cnt ?? 0),
      assignedShopsCount: Number(shopStats?.cnt ?? 0),
      activeRecipesCount: Number(recipeStats?.cnt ?? 0),
      openPoolReservationsCount: Number(openResStats?.cnt ?? 0),
      invalidBalanceSkusCount: invalidSkus.length,
      overAllocatedSkusCount: overAllocatedSkus.length,
      legacyReservedUnits,
      legacyOpenReservedOrdersCount,
      staleWriteScopeCount,
    },
  };
}

interface ActivationSqlRow {
  id: string;
  operation_id: string;
  readiness_digest: string;
  expected_revision: number;
  policy_json: string;
  approved_by: string;
  approval_ref: string;
  activated_at: number;
}

function activationRecordView(row: ActivationSqlRow): PoolRuntimeActivationRecord {
  return {
    id: row.id,
    operationId: row.operation_id,
    readinessDigest: row.readiness_digest,
    expectedRevision: row.expected_revision,
    policy: JSON.parse(row.policy_json) as NormalizedPoolActivationPolicy,
    approvedBy: row.approved_by,
    approvalRef: row.approval_ref,
    activatedAt: row.activated_at,
  };
}

export async function activatePoolRuntime(
  db: D1Database,
  input: unknown,
  operatorId: string
): Promise<ActivatePoolRuntimeResult> {
  const raw = object(input);
  const actor = identifier(operatorId, 'operatorId');
  if (raw.confirmed !== true) {
    error('CONFIRMATION_REQUIRED', 400, 'Pool runtime activation requires explicit confirmation (confirmed: true).');
  }
  const operationId = identifier(raw.operationId, 'operationId');
  const approvalRef = identifier(raw.approvalRef, 'approvalRef');
  const expectedRevision = integer(raw.expectedRevision, 'expectedRevision', 0);
  if (expectedRevision >= Number.MAX_SAFE_INTEGER) {
    error('INVALID_POOL_INPUT', 400, 'expectedRevision overflow.');
  }
  const expectedReadinessDigest = sha256DigestInput(raw.expectedReadinessDigest, 'expectedReadinessDigest');
  const normalizedPolicy = normalizePoolActivationPolicy(raw.policy);
  const policyJson = JSON.stringify(normalizedPolicy);

  const mig = await checkPoolMigrationReadiness(db);
  if (!mig.ok) {
    error(mig.blockerCode!, 503, mig.message!);
  }

  const readByOp = () =>
    db
      .prepare('SELECT * FROM inventory_pool_runtime_activations WHERE operation_id = ?')
      .bind(operationId)
      .first<ActivationSqlRow>();

  const readRuntimeState = async () => {
    const rt = await db.prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton=1').first<{ enabled: number }>();
    const st = await db.prepare('SELECT revision FROM inventory_pool_runtime_state WHERE singleton=1').first<{ revision: number }>();
    return {
      runtimeEnabled: Number(rt?.enabled ?? 0) === 1,
      revision: Number(st?.revision ?? 0),
    };
  };

  const verifyReplay = async (row: ActivationSqlRow): Promise<ActivatePoolRuntimeResult> => {
    if (
      row.readiness_digest !== expectedReadinessDigest ||
      row.expected_revision !== expectedRevision ||
      row.policy_json !== policyJson ||
      row.approval_ref !== approvalRef
    ) {
      error('POOL_OPERATION_CONFLICT', 409, 'Operation ID already used with a different activation request.');
    }
    const state = await readRuntimeState();
    return {
      activated: true,
      replayed: true,
      runtimeEnabled: state.runtimeEnabled,
      revision: state.revision,
      activation: activationRecordView(row),
    };
  };

  const prior = await readByOp();
  if (prior) {
    return verifyReplay(prior);
  }

  const readiness = await checkPoolRuntimeActivationReadiness(db, raw.policy as PoolActivationPolicy | undefined);
  if (readiness.blockers.some((b) => b.code === 'MIGRATION_0016_REQUIRED')) {
    error('MIGRATION_0016_REQUIRED', 503, 'Pool runtime activation tables from migration 0016 are missing.');
  }
  if (readiness.blockers.some((b) => b.code === 'MIGRATION_0018_REQUIRED')) {
    error('MIGRATION_0018_REQUIRED', 503, 'Pool runtime activation gate tables from migration 0018 are missing.');
  }
  if (readiness.runtimeEnabled || readiness.revision !== expectedRevision || readiness.readinessDigest !== expectedReadinessDigest) {
    error('POOL_ACTIVATION_STALE', 409, 'Pool activation readiness or revision changed; reload readiness before activating.');
  }
  if (!readiness.ready || readiness.blockers.length > 0) {
    error(
      'POOL_ACTIVATION_BLOCKED',
      409,
      `Pool runtime activation blocked: ${readiness.blockers.map((b) => b.code).join(', ')}`
    );
  }

  const activationId = crypto.randomUUID();
  const now = Date.now();
  const auditId = `aud_pool_act_${now}_${crypto.randomUUID().slice(0, 6)}`;

  try {
    await db.batch([
      db.prepare(`
        INSERT INTO inventory_pool_activation_scope(singleton, activation_id)
        SELECT 1, CASE
          WHEN COALESCE((SELECT enabled FROM inventory_pool_runtime WHERE singleton=1), 0) = 0
           AND COALESCE((SELECT revision FROM inventory_pool_runtime_state WHERE singleton=1), 0) = ?
          THEN ?
          ELSE NULL
        END
      `).bind(expectedRevision, activationId),
      db.prepare(`
        INSERT INTO inventory_pool_runtime_activations
          (id, operation_id, readiness_digest, expected_revision, policy_json, approved_by, approval_ref, activated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        activationId,
        operationId,
        expectedReadinessDigest,
        expectedRevision,
        policyJson,
        actor,
        approvalRef,
        now
      ),
      db.prepare('UPDATE inventory_pool_runtime SET enabled = 1 WHERE singleton = 1 AND enabled = 0'),
      db.prepare(`
        UPDATE inventory_pool_runtime_state
        SET revision = revision + 1,
            last_activation_id = ?,
            updated_at = ?
        WHERE singleton = 1 AND revision = ?
      `).bind(activationId, now, expectedRevision),
      db.prepare(`
        INSERT INTO inventory_pool_activation_scope(singleton, activation_id)
        SELECT 1, CASE
          WHEN (SELECT last_activation_id FROM inventory_pool_runtime_state WHERE singleton=1) = ?
           AND (SELECT enabled FROM inventory_pool_runtime WHERE singleton=1) = 1
          THEN ?
          ELSE NULL
        END
        ON CONFLICT(singleton) DO UPDATE SET activation_id = excluded.activation_id
      `).bind(activationId, activationId),
      db.prepare(`
        INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
        VALUES (?, ?, 'POOL_RUNTIME_ACTIVATE', 'INVENTORY_POOL_RUNTIME', 'singleton', ?, ?)
      `).bind(
        auditId,
        actor,
        JSON.stringify({
          activationId,
          operationId,
          approvalRef,
          expectedRevision,
          readinessDigest: expectedReadinessDigest,
        }),
        now
      ),
      db.prepare('DELETE FROM inventory_pool_activation_scope WHERE singleton = 1'),
    ]);
  } catch (err) {
    const recovered = await readByOp();
    if (recovered) {
      return verifyReplay(recovered);
    }
    const msg = String(err);
    const currentState = await readRuntimeState();
    if (
      /NOT NULL constraint failed:\s*inventory_pool_activation_scope\.activation_id/i.test(msg) ||
      currentState.runtimeEnabled ||
      currentState.revision !== expectedRevision
    ) {
      error('POOL_ACTIVATION_STALE', 409, 'Pool runtime activation state changed concurrently; reload readiness.');
    }
    for (const blockerCode of ACTIVATION_TRIGGER_BLOCKER_CODES) {
      if (msg.includes(blockerCode)) {
        error('POOL_ACTIVATION_BLOCKED', 409, `Pool runtime activation blocked by invariant: ${blockerCode}.`);
      }
    }
    return storageError(err);
  }

  const saved = await readByOp();
  const state = await readRuntimeState();
  if (!saved || !state.runtimeEnabled) {
    error('POOL_READBACK_FAILED', 503, 'Pool activation commit could not be verified.');
  }
  return {
    activated: true,
    replayed: false,
    runtimeEnabled: state.runtimeEnabled,
    revision: state.revision,
    activation: activationRecordView(saved),
  };
}

export async function reconcilePreExistingReservations(
  db: D1Database,
  options: { readonly operatorId?: string; readonly dryRun?: boolean } = {}
): Promise<ReconcilePreExistingReservationsResult> {
  const dryRun = options.dryRun === true;
  const actor = typeof options.operatorId === 'string' && options.operatorId.trim()
    ? options.operatorId.trim()
    : 'system_reconciler';

  const ledgerBeforeRow = await db.prepare('SELECT COUNT(*) AS cnt FROM stock_movements_ledger').first<{ cnt: number }>();
  const ledgerCountBefore = Number(ledgerBeforeRow?.cnt ?? 0);

  const invRows = (await db.prepare(`
    SELECT i.sku, i.stock_quantity, i.reserved_quantity,
      COALESCE((SELECT SUM(b.quantity) FROM inventory_pool_draft_balances b WHERE b.master_sku = i.sku), 0) AS allocated
    FROM inventory i
    ORDER BY i.sku
  `).all<{ sku: string; stock_quantity: number; reserved_quantity: number; allocated: number }>()).results ?? [];

  let preTotalPhysical = 0;
  let preTotalReserved = 0;
  const invalidBalanceSkus: Array<{ sku: string; physical: number; reserved: number }> = [];
  const overAllocatedRows: Array<{ sku: string; physical: number; reserved: number; allocated: number; excess: number }> = [];

  for (const r of invRows) {
    const physical = Number(r.stock_quantity);
    const reserved = Number(r.reserved_quantity);
    const allocated = Number(r.allocated);
    preTotalPhysical += Number.isFinite(physical) ? physical : 0;
    preTotalReserved += Number.isFinite(reserved) ? reserved : 0;
    const valid = Number.isSafeInteger(physical) && Number.isSafeInteger(reserved) &&
      physical >= 0 && reserved >= 0 && reserved <= physical;
    if (!valid) {
      invalidBalanceSkus.push({ sku: r.sku, physical, reserved });
      continue;
    }
    const maxAllocatable = physical - reserved;
    if (allocated > maxAllocatable) {
      overAllocatedRows.push({
        sku: r.sku,
        physical,
        reserved,
        allocated,
        excess: allocated - maxAllocatable,
      });
    }
  }

  const legacyOrderRows = (await db.prepare(`
    SELECT DISTINCT o.id, o.order_sn, o.shop_id, o.channel
    FROM orders o
    JOIN stock_movements_ledger l ON l.shop_id = o.shop_id AND l.order_sn = o.order_sn AND l.order_sn IS NOT NULL
    LEFT JOIN inventory_order_reservations r ON r.order_id = o.id
    WHERE o.status IN ('READY_TO_SHIP','PROCESSED')
      AND o.warehouse_status IN ('CHO_XAC_NHAN','CHO_IN_DON','CHO_DONG_GOI')
      AND l.movement_type = 'RESERVE'
      AND r.id IS NULL
    ORDER BY o.id
  `).all<{ id: string; order_sn: string; shop_id: string; channel: string }>()).results ?? [];

  const legacyReservedOrders = legacyOrderRows.map(o => ({
    orderId: o.id,
    orderSn: o.order_sn,
    shopId: o.shop_id,
    channel: o.channel,
    assignedToSharedResidual: true as const,
  }));

  if (invalidBalanceSkus.length > 0) {
    return {
      reconciled: false,
      dryRun,
      requiresManualIntervention: true,
      adjustedAllocationsCount: 0,
      adjustedSkus: [],
      invalidBalanceSkus,
      legacyReservedOrders,
      verification: {
        preTotalPhysical,
        postTotalPhysical: preTotalPhysical,
        preTotalReserved,
        postTotalReserved: preTotalReserved,
        ledgerCountBefore,
        ledgerCountAfter: ledgerCountBefore,
        totalsPreserved: true,
      },
      auditLogId: null,
    };
  }

  const adjustedSkus: Array<{
    sku: string;
    excessTrimmed: number;
    physical: number;
    reserved: number;
    allocatedBefore: number;
    allocatedAfter: number;
  }> = [];
  const stmts: D1PreparedStatement[] = [];
  let adjustedAllocationsCount = 0;

  for (const row of overAllocatedRows) {
    const balances = (await db.prepare(
      'SELECT pool_id, quantity FROM inventory_pool_draft_balances WHERE master_sku = ? ORDER BY quantity DESC, pool_id ASC'
    ).bind(row.sku).all<{ pool_id: string; quantity: number }>()).results ?? [];

    let remaining = row.excess;
    for (const b of balances) {
      if (remaining <= 0) break;
      const trim = Math.min(b.quantity, remaining);
      remaining -= trim;
      adjustedAllocationsCount++;
      if (!dryRun) {
        if (trim === b.quantity) {
          stmts.push(
            db.prepare('DELETE FROM inventory_pool_draft_balances WHERE pool_id = ? AND master_sku = ? AND quantity = ?')
              .bind(b.pool_id, row.sku, b.quantity)
          );
        } else {
          stmts.push(
            db.prepare('UPDATE inventory_pool_draft_balances SET quantity = quantity - ? WHERE pool_id = ? AND master_sku = ? AND quantity = ?')
              .bind(trim, b.pool_id, row.sku, b.quantity)
          );
        }
      }
    }
    adjustedSkus.push({
      sku: row.sku,
      excessTrimmed: row.excess - remaining,
      physical: row.physical,
      reserved: row.reserved,
      allocatedBefore: row.allocated,
      allocatedAfter: row.allocated - (row.excess - remaining),
    });
  }

  let auditLogId: string | null = null;
  if (!dryRun && stmts.length > 0) {
    const now = Date.now();
    auditLogId = `aud_pool_reconcile_${now}_${crypto.randomUUID().slice(0, 8)}`;
    stmts.push(
      db.prepare(`
        INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
        VALUES (?, ?, 'POOL_PREEXISTING_RESERVATION_RECONCILE', 'INVENTORY_POOL', 'RUNTIME_CUTOVER', ?, ?)
      `).bind(
        auditLogId,
        actor,
        JSON.stringify({
          adjustedSkusCount: adjustedSkus.length,
          adjustedAllocationsCount,
          legacyReservedOrdersCount: legacyReservedOrders.length,
        }),
        now
      )
    );
    await db.batch(stmts);
  }

  const postTotals = await db.prepare('SELECT COALESCE(SUM(stock_quantity),0) AS p, COALESCE(SUM(reserved_quantity),0) AS r FROM inventory')
    .first<{ p: number; r: number }>();
  const ledgerAfterRow = await db.prepare('SELECT COUNT(*) AS cnt FROM stock_movements_ledger').first<{ cnt: number }>();
  const postTotalPhysical = Number(postTotals?.p ?? 0);
  const postTotalReserved = Number(postTotals?.r ?? 0);
  const ledgerCountAfter = Number(ledgerAfterRow?.cnt ?? 0);

  return {
    reconciled: true,
    dryRun,
    requiresManualIntervention: false,
    adjustedAllocationsCount,
    adjustedSkus,
    invalidBalanceSkus: [],
    legacyReservedOrders,
    verification: {
      preTotalPhysical,
      postTotalPhysical,
      preTotalReserved,
      postTotalReserved,
      ledgerCountBefore,
      ledgerCountAfter,
      totalsPreserved:
        preTotalPhysical === postTotalPhysical &&
        preTotalReserved === postTotalReserved &&
        ledgerCountBefore === ledgerCountAfter,
    },
    auditLogId,
  };
}

export class InventoryPoolService {
  async checkActivationReadiness(db: D1Database, policy?: PoolActivationPolicy) {
    return checkPoolRuntimeActivationReadiness(db, policy);
  }

  async activatePoolRuntime(db: D1Database, input: unknown, operatorId: string) {
    return activatePoolRuntime(db, input, operatorId);
  }

  async reconcilePreExistingReservations(db: D1Database, options?: { readonly operatorId?: string; readonly dryRun?: boolean }) {
    return reconcilePreExistingReservations(db, options);
  }

  async listPools(db: D1Database, input: unknown) {
    const q=object(input);
    const after=q.after===undefined?'':identifier(q.after,'after');
    const limit=q.limit===undefined?50:integer(q.limit,'limit');
    const includeArchived=q.includeArchived===true;
    if(limit>MAX_PAGE_SIZE) error('INVALID_POOL_INPUT',400,'Page size exceeds limit.');
    try {
      const sql = includeArchived
        ? 'SELECT id,name,operation_id,created_at,archived_at FROM inventory_pools WHERE id > ? ORDER BY id LIMIT ?'
        : 'SELECT id,name,operation_id,created_at,archived_at FROM inventory_pools WHERE archived_at IS NULL AND id > ? ORDER BY id LIMIT ?';
      const rows=(await db.prepare(sql).bind(after,limit+1).all<PoolRow>()).results??[];
      const items=rows.slice(0,limit).map(poolView);
      return {items,nextCursor:rows.length>limit?items[items.length-1].id:null,activationState:DRAFT};
    } catch(err){ return storageError(err); }
  }

  async createPool(db:D1Database,input:unknown,operatorId:string) {
    const raw=object(input),name=identifier(raw.name,'name'),op=identifier(raw.operationId,'operationId'),actor=identifier(operatorId,'operatorId');
    const read=()=>db.prepare('SELECT id,name,operation_id,created_at,archived_at FROM inventory_pools WHERE operation_id = ?').bind(op).first<PoolRow>();
    try {
      let row=await read();
      if(row) {
        if(row.name!==name) error('POOL_OPERATION_CONFLICT',409,'Operation ID already used.');
        return {pool:poolView(row),replayed:true};
      }
      const id=crypto.randomUUID();
      try {
        await db.prepare('INSERT INTO inventory_pools(id,name,operation_id,created_by,created_at,archived_at) VALUES (?,?,?,?,?,NULL)').bind(id,name,op,actor,Date.now()).run();
      } catch(err) {
        row=await read();
        if(row) {
          if(row.name!==name) error('POOL_OPERATION_CONFLICT',409,'Operation ID already used.');
          return {pool:poolView(row),replayed:true};
        }
        if(/UNIQUE constraint failed: inventory_pools\.name/i.test(String(err))) error('POOL_NAME_CONFLICT',409,'Pool name already exists.');
        throw err;
      }
      row=await read();
      if(!row) error('POOL_READBACK_FAILED',503,'Pool creation could not be verified.');
      return {pool:poolView(row),replayed:false};
    } catch(err){ return storageError(err); }
  }

  async renamePool(db:D1Database,poolIdInput:unknown,input:unknown,operatorId:string) {
    const id=identifier(poolIdInput,'poolId'),raw=object(input),name=identifier(raw.name,'name'),actor=identifier(operatorId,'operatorId');
    try {
      const existing=await db.prepare('SELECT id,name,operation_id,created_at,archived_at FROM inventory_pools WHERE id = ?').bind(id).first<PoolRow>();
      if(!existing) error('POOL_NOT_FOUND',404,'Pool does not exist.');
      if(existing.archived_at!==null&&existing.archived_at!==undefined) error('POOL_ARCHIVED',409,'Archived pool cannot be renamed.');
      if(existing.name===name) return {pool:poolView(existing),previousName:existing.name,replayed:true};
      const now=Date.now();
      try {
        await db.batch([
          db.prepare('UPDATE inventory_pools SET name = ? WHERE id = ? AND archived_at IS NULL').bind(name,id),
          db.prepare("INSERT INTO audit_logs(id,operator_id,action,target_type,target_id,description,created_at) VALUES(?,?,'INVENTORY_POOL_RENAME','INVENTORY_POOL',?,?,?)")
            .bind(`aud_pool_rename_${id}_${now}_${crypto.randomUUID().slice(0,6)}`,actor,id,`Renamed pool "${existing.name}" -> "${name}"`,now),
        ]);
      } catch(err) {
        if(/UNIQUE constraint failed: inventory_pools\.name/i.test(String(err))) error('POOL_NAME_CONFLICT',409,'Pool name already exists.');
        throw err;
      }
      const updated=await db.prepare('SELECT id,name,operation_id,created_at,archived_at FROM inventory_pools WHERE id = ?').bind(id).first<PoolRow>();
      if(!updated) error('POOL_READBACK_FAILED',503,'Pool rename could not be verified.');
      if(updated.archived_at!==null&&updated.archived_at!==undefined) error('POOL_ARCHIVED',409,'Archived pool cannot be renamed.');
      return {pool:poolView(updated),previousName:existing.name,replayed:false};
    } catch(err){ return storageError(err); }
  }

  async archivePool(db:D1Database,poolIdInput:unknown,operatorId:string) {
    const id=identifier(poolIdInput,'poolId'),actor=identifier(operatorId,'operatorId');
    try {
      const existing=await db.prepare('SELECT id,name,operation_id,created_at,archived_at FROM inventory_pools WHERE id = ?').bind(id).first<PoolRow>();
      if(!existing) error('POOL_NOT_FOUND',404,'Pool does not exist.');
      if(existing.archived_at!==null&&existing.archived_at!==undefined) {
        return {pool:poolView(existing),archived:true,replayed:true};
      }
      const hasBalance=await db.prepare('SELECT 1 AS hit FROM inventory_pool_draft_balances WHERE pool_id = ? AND quantity > 0 LIMIT 1').bind(id).first<{hit:number}>();
      if(hasBalance) error('POOL_IN_USE',409,'Cannot archive pool with positive allocated stock balance.');
      const hasAssignedShop=await db.prepare('SELECT 1 AS hit FROM inventory_shop_pool_drafts WHERE pool_id = ? LIMIT 1').bind(id).first<{hit:number}>();
      if(hasAssignedShop) error('POOL_IN_USE',409,'Cannot archive pool while one or more shops are assigned to it.');
      const resTableExists=Boolean(await db.prepare("SELECT 1 AS hit FROM sqlite_master WHERE type='table' AND name='inventory_order_reservations'").first<{hit:number}>());
      if(resTableExists) {
        const hasOpenRes=await db.prepare("SELECT 1 AS hit FROM inventory_order_reservations WHERE pool_id = ? AND state = 'RESERVED' LIMIT 1").bind(id).first<{hit:number}>();
        if(hasOpenRes) error('POOL_IN_USE',409,'Cannot archive pool with open order reservations.');
      }
      const now=Date.now();
      const archiveSql = resTableExists
        ? `UPDATE inventory_pools SET archived_at = ? WHERE id = ? AND archived_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM inventory_pool_draft_balances WHERE pool_id = ? AND quantity > 0)
            AND NOT EXISTS (SELECT 1 FROM inventory_shop_pool_drafts WHERE pool_id = ?)
            AND NOT EXISTS (SELECT 1 FROM inventory_order_reservations WHERE pool_id = ? AND state = 'RESERVED')
            RETURNING id,name,operation_id,created_at,archived_at`
        : `UPDATE inventory_pools SET archived_at = ? WHERE id = ? AND archived_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM inventory_pool_draft_balances WHERE pool_id = ? AND quantity > 0)
            AND NOT EXISTS (SELECT 1 FROM inventory_shop_pool_drafts WHERE pool_id = ?)
            RETURNING id,name,operation_id,created_at,archived_at`;
      const binds = resTableExists ? [now,id,id,id,id] : [now,id,id,id];
      const updated=await db.prepare(archiveSql).bind(...binds).first<PoolRow>();
      if(!updated) {
        const reread=await db.prepare('SELECT id,name,operation_id,created_at,archived_at FROM inventory_pools WHERE id = ?').bind(id).first<PoolRow>();
        if(reread&&reread.archived_at!==null&&reread.archived_at!==undefined) {
          return {pool:poolView(reread),archived:true,replayed:true};
        }
        error('POOL_IN_USE',409,'Pool is currently in use and cannot be archived.');
      }
      await db.prepare("INSERT INTO audit_logs(id,operator_id,action,target_type,target_id,description,created_at) VALUES(?,?,'INVENTORY_POOL_ARCHIVE','INVENTORY_POOL',?,?,?)")
        .bind(`aud_pool_archive_${id}_${now}_${crypto.randomUUID().slice(0,6)}`,actor,id,`Archived pool "${existing.name}"`,now).run();
      return {pool:poolView(updated),archived:true,replayed:false};
    } catch(err){ return storageError(err); }
  }

  async previewRecipeForPool(db:D1Database,input:unknown) {
    const raw=object(input);
    const sets=raw.requestedSets===undefined?1:integer(raw.requestedSets,'requestedSets');
    const components=new SkuMappingService().normalizeRecipe(raw.components);
    const byShop=raw.channel!==undefined||raw.shopId!==undefined;
    if(byShop&&raw.poolId!==undefined) error('INVALID_POOL_INPUT',400,'Select a shop or a pool, not both.');
    const channel=byShop?identifier(raw.channel,'channel'):null;
    const shopId=byShop?identifier(raw.shopId,'shopId'):null;
    const selected=byShop?null:poolId(raw.poolId,'poolId');
    const expanded=components.map(c=>({...c,requiredQuantity:integer(c.quantity*sets,'requiredQuantity')}));
    try {
      // One statement gives a consistent view of assignment, physical inventory and allocations.
      const rows=(await db.prepare(`
        WITH selection AS (
          SELECT CASE WHEN ?=1 THEN a.pool_id ELSE ? END AS pool_id,
                 CASE WHEN ?=1 AND s.id IS NULL THEN 0 ELSE 1 END AS shop_exists,
                 COALESCE(a.version,0) AS assignment_version
          FROM (SELECT 1) x LEFT JOIN shops s ON s.channel=? AND s.shop_id=?
          LEFT JOIN inventory_shop_pool_drafts a ON a.channel=s.channel AND a.shop_id=s.shop_id
        ), requested AS (
          SELECT json_extract(value,'$.masterSku') AS sku FROM json_each(?)
        )
        SELECT r.sku,i.sku AS actual_sku,i.product_name,i.stock_quantity,i.reserved_quantity,i.min_stock_alert,
          sel.pool_id,sel.shop_exists,sel.assignment_version,
          CASE WHEN sel.pool_id IS NULL OR p.id IS NOT NULL THEN 1 ELSE 0 END AS pool_exists,
          COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku=r.sku),0) AS allocated,
          COALESCE((SELECT quantity FROM inventory_pool_draft_balances WHERE master_sku=r.sku AND pool_id=sel.pool_id),0) AS selected_quantity
        FROM requested r CROSS JOIN selection sel
        LEFT JOIN inventory i ON i.sku=r.sku LEFT JOIN inventory_pools p ON p.id=sel.pool_id
      `).bind(byShop?1:0,selected,byShop?1:0,channel,shopId,JSON.stringify(expanded)).all<{
        sku:string;actual_sku:string|null;product_name:string|null;stock_quantity:number|null;reserved_quantity:number|null;
        min_stock_alert:number|null;pool_id:string|null;shop_exists:number;pool_exists:number;assignment_version:number;
        allocated:number;selected_quantity:number;
      }>()).results??[];
      if(!rows.length) error('POOL_READBACK_FAILED',503,'Pool preview could not be verified.');
      if(!rows[0].shop_exists) error('SHOP_NOT_FOUND',404,'Canonical shop does not exist.');
      if(!rows[0].pool_exists) error('POOL_NOT_FOUND',404,'Pool does not exist.');
      const resolved=rows[0].pool_id;
      const bySku=new Map(rows.map(r=>[r.sku,r]));
      const details=expanded.map(c=>{
        const r=bySku.get(c.masterSku);
        const missing=!r||r.actual_sku===null;
        const physical=r?.stock_quantity??null,reserved=r?.reserved_quantity??null,allocated=r?.allocated??null;
        const valid=!missing&&typeof physical==='number'&&typeof reserved==='number'&&typeof allocated==='number'&&
          Number.isSafeInteger(physical)&&Number.isSafeInteger(reserved)&&Number.isSafeInteger(allocated)&&
          physical>=0&&reserved>=0&&allocated>=0&&reserved<=physical&&allocated<=physical-reserved&&
          Number.isSafeInteger(r.selected_quantity)&&r.selected_quantity>=0&&r.selected_quantity<=allocated;
        const available=valid?(resolved===null?physical-reserved-allocated:r.selected_quantity):null;
        return {...c,productName:r?.product_name??null,available,
          sellableSets:available===null?null:Math.floor(available/c.quantity),
          state:missing?'PENDING_MAPPING':valid?'READY':'RECONCILIATION_REQUIRED'};
      });
      const state=details.some(c=>c.state==='RECONCILIATION_REQUIRED')?'RECONCILIATION_REQUIRED':
        details.some(c=>c.state==='PENDING_MAPPING')?'PENDING_MAPPING':'READY';
      const sellableSets=state==='READY'?Math.min(...details.map(c=>c.sellableSets!)):null;
      return {scope:'POOL',activationState:DRAFT,poolId:resolved,channel,shopId,assignmentVersion:byShop?rows[0].assignment_version:null,
        requestedSets:sets,state,components:details,sellableSets,canFulfillInDraft:sellableSets!==null&&sellableSets>=sets};
    } catch(err){ return storageError(err); }
  }


  async getAllocation(db:D1Database,skuInput:unknown) {
    const sku=identifier(skuInput,'masterSku');
    try {
      const rows=(await db.prepare(`
        SELECT i.stock_quantity,i.reserved_quantity,b.pool_id,b.quantity
        FROM inventory i LEFT JOIN inventory_pool_draft_balances b ON b.master_sku=i.sku
        WHERE i.sku=? ORDER BY b.pool_id LIMIT ?
      `).bind(sku,MAX_ALLOCATIONS_PER_SKU+1).all<AllocationRow>()).results??[];
      if(!rows.length) error('SKU_NOT_FOUND',404,'Physical SKU not found.');
      if(rows.length>MAX_ALLOCATIONS_PER_SKU) error('POOL_ALLOCATION_LIMIT',503,'Allocation reconciliation required.');
      const physical=rows[0].stock_quantity,reserved=rows[0].reserved_quantity;
      const reservedByPool=new Map<string,number>();
      let runtimeEnabled=false;
      try {
        const rt=await db.prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton=1').first<{enabled?:number}>();
        runtimeEnabled=Number(rt?.enabled??0)===1;
      } catch {}
      if (runtimeEnabled) {
        try {
          const resRows=(await db.prepare(`
            SELECT r.pool_id,COALESCE(SUM(c.quantity),0) AS qty
            FROM inventory_order_reservations r
            JOIN inventory_order_reservation_components c ON c.reservation_id=r.id
            WHERE r.state='RESERVED' AND c.master_sku=?
            GROUP BY r.pool_id
          `).bind(sku).all<{pool_id:string|null;qty:number}>()).results??[];
          for (const rr of resRows) {
            if (rr.pool_id) reservedByPool.set(rr.pool_id, Math.max(0, Number(rr.qty ?? 0)));
          }
        } catch {}
      }
      let allocatedReserved=0;
      const byPoolFree=new Map<string,number>();
      for(const r of rows){
        if(r.pool_id!==null) byPoolFree.set(r.pool_id,r.quantity!);
      }
      const allPoolIds=runtimeEnabled
        ? Array.from(new Set([...byPoolFree.keys(),...reservedByPool.keys()])).sort()
        : Array.from(byPoolFree.keys());
      const allocations=allPoolIds.map(pid=>{
        const freeQty=byPoolFree.get(pid)??0;
        const poolReserved=reservedByPool.get(pid)??0;
        allocatedReserved+=poolReserved;
        const poolPhysical=freeQty+poolReserved;
        return {
          poolId:pid,
          quantity:poolPhysical,
          ...(runtimeEnabled ? {reserved:poolReserved,available:freeQty} : {}),
        };
      });
      const freeAllocated=rows.filter(r=>r.pool_id!==null).reduce((sum,r)=>sum+r.quantity!,0);
      const allocated=freeAllocated+allocatedReserved;
      const unallocatedReserved=Math.max(0,(reserved??0)-allocatedReserved);
      const valid=Number.isSafeInteger(physical)&&Number.isSafeInteger(reserved)&&physical>=0&&reserved>=0&&reserved<=physical&&
        allocations.every(r=>{
          const fq=byPoolFree.get(r.poolId)??0;
          const pr=reservedByPool.get(r.poolId)??0;
          return Number.isSafeInteger(r.quantity)&&r.quantity>0&&fq>=0&&pr>=0;
        })&&
        Number.isSafeInteger(freeAllocated)&&freeAllocated<=physical-reserved;
      return {masterSku:sku,activationState:DRAFT,state:valid?'READY':'RECONCILIATION_REQUIRED',physical,reserved,
        allocated,unallocatedPhysical:valid?physical-allocated:null,unallocatedReserved:valid?unallocatedReserved:null,
        unallocatedAvailable:valid?physical-reserved-freeAllocated:null,allocations};
    } catch(err){ return storageError(err); }
  }

  async transfer(db:D1Database,input:unknown,operatorId:string) {
    const raw=object(input),op=identifier(raw.operationId,'operationId'),sku=identifier(raw.masterSku,'masterSku'),
      from=poolId(raw.fromPoolId,'fromPoolId'),to=poolId(raw.toPoolId,'toPoolId'),quantity=integer(raw.quantity,'quantity'),
      actor=identifier(operatorId,'operatorId');
    if(from===to) error('INVALID_POOL_INPUT',400,'Source and destination must differ.');
    const read=()=>db.prepare('SELECT * FROM inventory_pool_draft_transfers WHERE operation_id=?').bind(op).first<TransferRow>();
    const verify=(row:TransferRow,replayed:boolean)=>{
      if(row.master_sku!==sku||row.from_pool_id!==from||row.to_pool_id!==to||row.quantity!==quantity)
        error('POOL_OPERATION_CONFLICT',409,'Operation ID already used with a different transfer.');
      return {transfer:transferView(row),replayed};
    };
    try {
      const prior=await read();
      if(prior) return verify(prior,true);
      try {
        // Triggers validate the current physical and reserved values and apply both
        // sides in the same SQL statement; no stock total or reservation is written.
        await db.prepare('INSERT INTO inventory_pool_draft_transfers(operation_id,master_sku,from_pool_id,to_pool_id,quantity,created_by,created_at) VALUES (?,?,?,?,?,?,?)')
          .bind(op,sku,from,to,quantity,actor,Date.now()).run();
      } catch(err) {
        const recovered=await read();
        if(recovered) return verify(recovered,true);
        throw err;
      }
      const row=await read();
      if(!row) error('POOL_READBACK_FAILED',503,'Transfer could not be verified.');
      return verify(row,false);
    } catch(err){ return storageError(err); }
  }

  async getAssignment(db:D1Database,input:unknown) {
    const raw=object(input),channel=identifier(raw.channel,'channel'),shopId=identifier(raw.shopId,'shopId');
    try {
      const row=await db.prepare(`
        SELECT s.channel,s.shop_id,a.pool_id,a.version,a.operation_id,a.updated_at
        FROM shops s LEFT JOIN inventory_shop_pool_drafts a ON a.channel=s.channel AND a.shop_id=s.shop_id
        WHERE s.channel=? AND s.shop_id=?
      `).bind(channel,shopId).first<AssignmentRow>();
      if(!row) error('SHOP_NOT_FOUND',404,'Canonical shop does not exist.');
      return {assignment:row.version===null?null:assignmentView(row),activationState:DRAFT};
    } catch(err){ return storageError(err); }
  }

  async assignShop(db:D1Database,input:unknown,operatorId:string) {
    const raw=object(input),channel=identifier(raw.channel,'channel'),shopId=identifier(raw.shopId,'shopId'),
      pool=poolId(raw.poolId,'poolId'),op=identifier(raw.operationId,'operationId'),expected=integer(raw.expectedVersion,'expectedVersion',0),
      actor=identifier(operatorId,'operatorId');
    if(expected>=Number.MAX_SAFE_INTEGER) error('INVALID_POOL_INPUT',400,'Version overflow.');
    try {
      const before=(await this.getAssignment(db,{channel,shopId})).assignment;
      if(before?.operationId===op) {
        if(before.poolId!==pool||before.version!==expected+1) error('POOL_OPERATION_CONFLICT',409,'Operation ID already used.');
        return {assignment:before,replayed:true};
      }
      if((before?.version??0)!==expected) error('POOL_ASSIGNMENT_CONFLICT',409,'Assignment changed; reload.');
      if(pool!==null) {
        const poolRow=await db.prepare('SELECT id,archived_at FROM inventory_pools WHERE id=?').bind(pool).first<{id:string;archived_at:number|null}>();
        if(!poolRow) error('POOL_NOT_FOUND',404,'Pool does not exist.');
        if(poolRow.archived_at!==null&&poolRow.archived_at!==undefined) error('POOL_ARCHIVED',409,'Archived pool cannot be assigned to a shop.');
      }
      const row=await db.prepare(`
        INSERT INTO inventory_shop_pool_drafts(channel,shop_id,pool_id,version,operation_id,updated_by,updated_at)
        SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM shops WHERE channel=? AND shop_id=?)
          AND (? IS NULL OR EXISTS(SELECT 1 FROM inventory_pools WHERE id=? AND archived_at IS NULL))
          AND COALESCE((SELECT version FROM inventory_shop_pool_drafts WHERE channel=? AND shop_id=?),0)=?
        ON CONFLICT(channel,shop_id) DO UPDATE SET pool_id=excluded.pool_id,version=excluded.version,
          operation_id=excluded.operation_id,updated_by=excluded.updated_by,updated_at=excluded.updated_at
        WHERE inventory_shop_pool_drafts.version=?
        RETURNING channel,shop_id,pool_id,version,operation_id,updated_at
      `).bind(channel,shopId,pool,expected+1,op,actor,Date.now(),channel,shopId,pool,pool,channel,shopId,expected,expected).first<AssignmentRow>();
      if(!row) error('POOL_ASSIGNMENT_CONFLICT',409,'Assignment changed; reload.');
      return {assignment:assignmentView(row),replayed:false};
    } catch(err){ return storageError(err); }
  }
}
