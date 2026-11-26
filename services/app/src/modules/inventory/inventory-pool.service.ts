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

export interface PoolActivationBlocker {
  readonly code: string;
  readonly message: string;
  readonly count?: number;
  readonly skus?: ReadonlyArray<string>;
}

export interface PoolRuntimeActivationReadiness {
  readonly ready: boolean;
  readonly runtimeEnabled: boolean;
  readonly blockers: ReadonlyArray<PoolActivationBlocker>;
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

export async function checkPoolRuntimeActivationReadiness(
  db: D1Database
): Promise<PoolRuntimeActivationReadiness> {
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
  const requiredTables = [
    'inventory',
    'stock_movements_ledger',
    'order_items',
    'inventory_pools',
    'inventory_pool_draft_balances',
    'inventory_shop_pool_drafts',
    'inventory_pool_runtime',
    'inventory_pool_write_scope',
    'inventory_order_reservations',
    'inventory_order_reservation_components',
    'inventory_active_recipe_versions',
  ];
  const tableRows = (await db.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name IN (${requiredTables.map(() => '?').join(',')})`
  ).bind(...requiredTables).all<{ name: string }>()).results ?? [];
  const existingTables = new Set(tableRows.map(r => r.name));
  const missingTables = requiredTables.filter(t => !existingTables.has(t));
  if (missingTables.length > 0) {
    return {
      ready: false,
      runtimeEnabled: false,
      blockers: [{ code: 'MIGRATION_0016_REQUIRED', message: `Missing required tables: ${missingTables.join(', ')}` }],
      summary: emptySummary,
    };
  }
  const ledgerCols = new Set(((await db.prepare('PRAGMA table_info(stock_movements_ledger)').all<{ name: string }>()).results ?? []).map(c => c.name));
  const itemCols = new Set(((await db.prepare('PRAGMA table_info(order_items)').all<{ name: string }>()).results ?? []).map(c => c.name));
  if (!ledgerCols.has('pool_id') || !itemCols.has('marketplace_item_id') || !itemCols.has('marketplace_variant_id')) {
    return {
      ready: false,
      runtimeEnabled: false,
      blockers: [{ code: 'MIGRATION_0016_REQUIRED', message: 'Required 0016 columns (stock_movements_ledger.pool_id, order_items.marketplace_item_id/variant_id) are missing.' }],
      summary: emptySummary,
    };
  }

  const runtimeRow = await db.prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton=1').first<{ enabled: number }>();
  const runtimeEnabled = Number(runtimeRow?.enabled ?? 0) === 1;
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

  const invRows = (await db.prepare(`
    SELECT i.sku, i.stock_quantity, i.reserved_quantity,
      COALESCE((SELECT SUM(b.quantity) FROM inventory_pool_draft_balances b WHERE b.master_sku = i.sku), 0) AS allocated,
      COALESCE((
        SELECT SUM(c.quantity) FROM inventory_order_reservation_components c
        JOIN inventory_order_reservations r ON r.id = c.reservation_id
        WHERE c.master_sku = i.sku AND r.state = 'RESERVED'
      ), 0) AS pool_reserved
    FROM inventory i
  `).all<{ sku: string; stock_quantity: number; reserved_quantity: number; allocated: number; pool_reserved: number }>()).results ?? [];

  let totalPhysical = 0;
  let totalReserved = 0;
  let totalAllocated = 0;
  let legacyReservedUnits = 0;
  const invalidSkus: string[] = [];
  const overAllocatedSkus: string[] = [];

  for (const r of invRows) {
    const physical = Number(r.stock_quantity);
    const reserved = Number(r.reserved_quantity);
    const allocated = Number(r.allocated);
    const poolReserved = Number(r.pool_reserved);
    totalPhysical += Number.isFinite(physical) ? physical : 0;
    totalReserved += Number.isFinite(reserved) ? reserved : 0;
    totalAllocated += Number.isFinite(allocated) ? allocated : 0;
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

  const legacyOrderRows = (await db.prepare(`
    SELECT DISTINCT o.id
    FROM orders o
    JOIN stock_movements_ledger l ON l.shop_id = o.shop_id AND l.order_sn = o.order_sn AND l.order_sn IS NOT NULL
    LEFT JOIN inventory_order_reservations r ON r.order_id = o.id
    WHERE o.status IN ('READY_TO_SHIP','PROCESSED')
      AND o.warehouse_status IN ('CHO_XAC_NHAN','CHO_IN_DON','CHO_DONG_GOI')
      AND l.movement_type = 'RESERVE'
      AND r.id IS NULL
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

  return {
    ready: blockers.length === 0,
    runtimeEnabled,
    blockers,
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
  async checkActivationReadiness(db: D1Database) {
    return checkPoolRuntimeActivationReadiness(db);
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
