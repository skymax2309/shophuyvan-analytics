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
  ] as const) {
    if (message.includes(code)) error(code,409,description);
  }
  if (message.includes('POOL_NOT_FOUND')) error('POOL_NOT_FOUND',404,'Pool does not exist.');
  throw err;
}

interface PoolRow { id: string; name: string; operation_id: string; created_at: number; }
interface AllocationRow { stock_quantity: number; reserved_quantity: number; pool_id: string | null; quantity: number | null; }
interface TransferRow { operation_id: string; master_sku: string; from_pool_id: string | null; to_pool_id: string | null; quantity: number; created_at: number; }
interface AssignmentRow { channel: string; shop_id: string; pool_id: string | null; version: number; operation_id: string; updated_at: number; }

function poolView(row: PoolRow) { return {id:row.id,name:row.name,createdAt:row.created_at,activationState:DRAFT}; }
function transferView(row: TransferRow) { return {operationId:row.operation_id,masterSku:row.master_sku,fromPoolId:row.from_pool_id,toPoolId:row.to_pool_id,quantity:row.quantity,createdAt:row.created_at,activationState:DRAFT}; }
function assignmentView(row: AssignmentRow) { return {channel:row.channel,shopId:row.shop_id,poolId:row.pool_id,version:row.version,operationId:row.operation_id,updatedAt:row.updated_at,activationState:DRAFT}; }

export class InventoryPoolService {
  async listPools(db: D1Database, input: unknown) {
    const q=object(input);
    const after=q.after===undefined?'':identifier(q.after,'after');
    const limit=q.limit===undefined?50:integer(q.limit,'limit');
    if(limit>MAX_PAGE_SIZE) error('INVALID_POOL_INPUT',400,'Page size exceeds limit.');
    try {
      const rows=(await db.prepare('SELECT id,name,operation_id,created_at FROM inventory_pools WHERE id > ? ORDER BY id LIMIT ?').bind(after,limit+1).all<PoolRow>()).results??[];
      const items=rows.slice(0,limit).map(poolView);
      return {items,nextCursor:rows.length>limit?items[items.length-1].id:null,activationState:DRAFT};
    } catch(err){ return storageError(err); }
  }

  async createPool(db:D1Database,input:unknown,operatorId:string) {
    const raw=object(input),name=identifier(raw.name,'name'),op=identifier(raw.operationId,'operationId'),actor=identifier(operatorId,'operatorId');
    const read=()=>db.prepare('SELECT id,name,operation_id,created_at FROM inventory_pools WHERE operation_id = ?').bind(op).first<PoolRow>();
    try {
      let row=await read();
      if(row) {
        if(row.name!==name) error('POOL_OPERATION_CONFLICT',409,'Operation ID already used.');
        return {pool:poolView(row),replayed:true};
      }
      const id=crypto.randomUUID();
      try {
        await db.prepare('INSERT INTO inventory_pools(id,name,operation_id,created_by,created_at) VALUES (?,?,?,?,?)').bind(id,name,op,actor,Date.now()).run();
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
      const allocations=rows.filter(r=>r.pool_id!==null).map(r=>({poolId:r.pool_id!,quantity:r.quantity!}));
      const allocated=allocations.reduce((sum,r)=>sum+r.quantity,0);
      const valid=Number.isSafeInteger(physical)&&Number.isSafeInteger(reserved)&&physical>=0&&reserved>=0&&reserved<=physical&&
        allocations.every(r=>Number.isSafeInteger(r.quantity)&&r.quantity>0)&&Number.isSafeInteger(allocated)&&allocated<=physical-reserved;
      return {masterSku:sku,activationState:DRAFT,state:valid?'READY':'RECONCILIATION_REQUIRED',physical,reserved,
        allocated,unallocatedPhysical:valid?physical-allocated:null,unallocatedReserved:valid?reserved:null,
        unallocatedAvailable:valid?physical-reserved-allocated:null,allocations};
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
      if(pool!==null&&!await db.prepare('SELECT id FROM inventory_pools WHERE id=?').bind(pool).first()) error('POOL_NOT_FOUND',404,'Pool does not exist.');
      const row=await db.prepare(`
        INSERT INTO inventory_shop_pool_drafts(channel,shop_id,pool_id,version,operation_id,updated_by,updated_at)
        SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM shops WHERE channel=? AND shop_id=?)
          AND (? IS NULL OR EXISTS(SELECT 1 FROM inventory_pools WHERE id=?))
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
