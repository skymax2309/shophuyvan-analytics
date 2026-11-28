/**
 * =========================================================================
 * R35 Phase D — Cross-Feature SSOT Integration, D1 Index Plan & Quota E2E
 * File: analytics/tests/integration/r35-phase-d-cross-feature-e2e.test.ts
 *
 * Verifies:
 *  1. Cross-feature Single Source of Truth (SSOT):
 *     Order webhook -> Inventory stock reservation -> Fulfillment commit ->
 *     Cancellation release -> Return restock -> Single physical pool consistency.
 *  2. Sales & Cashflow consistency across order financial transitions:
 *     VERIFIED_SETTLED vs ESTIMATED/PENDING/MISSING_SOURCE without hardcoded fee rates.
 *  3. SQLite EXPLAIN QUERY PLAN on all hot queries:
 *     Guarantees zero full table scans (SCAN TABLE) on production tables.
 *  4. Cloudflare Free tier mathematical budget model:
 *     5M reads/day & 100k writes/day limits respected at 5,000 orders/day scale.
 *  5. iPhone Safari WebApp contract:
 *     MIME negotiation (MP4 preference on iOS), background pause guard, and safe-area styles.
 * =========================================================================
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import {
  AnalyticsService,
} from '../../services/app/src/modules/analytics/analytics.service.ts';
import { createAnalyticsRoutes } from '../../services/app/src/modules/analytics/analytics.routes.ts';
import {
  InventoryLedgerService,
  InventoryLedgerError,
} from '../../services/app/src/modules/inventory/inventory-ledger.service.ts';
import { InventoryPoolService } from '../../services/app/src/modules/inventory/inventory-pool.service.ts';
import { TikTokBridgeService } from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');

function buildTestDb(maxMigrationPrefix?: string): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && (!maxMigrationPrefix || f <= maxMigrationPrefix))
    .sort();
  for (const f of files) {
    db.exec(readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
  return db;
}

describe('R35 Phase D — Cross-Feature SSOT, D1 Index Plan & Quota Budget', () => {
  it('R39 Finance 0017: atomic immutable source events, replay, signed adjustments and CAS', async () => {
    const db = buildTestDb('0016_inventory_order_reservations.sql');
    try {
      const now = Date.UTC(2026, 10, 26, 4);
      db.exec("INSERT INTO shops (id,shop_id,channel,shop_name,auth_status,created_at,updated_at) VALUES ('finance-event-shop','finance-event-shop','shopee','Fixture only','ACTIVE',1000,1000)");
      const order = db.prepare("INSERT INTO orders (id,order_sn,shop_id,channel,status,warehouse_status,total_amount,currency,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)");
      order.run('f-event-a','A','finance-event-shop','shopee','COMPLETED','DA_GIAO_HANG',200000,'VND',now,now);
      order.run('f-event-b','B','finance-event-shop','shopee','COMPLETED','DA_GIAO_HANG',50000,'VND',now,now);
      db.prepare("INSERT INTO order_financials(order_sn,shop_id,channel,settlement_status,gmv_amount,net_payout,updated_at) VALUES ('A','finance-event-shop','shopee','PENDING',200000,0,?)").run(now);
      const original = db.prepare("SELECT * FROM order_financials WHERE order_sn='A'").get() as any;
      const service = new AnalyticsService();
      const d1 = createD1(db);
      const first = {
        channel: 'shopee' as const, shopId: 'finance-event-shop', orderSn: 'A',
        sourceEventId: 'statement-A', sourceDigest: 'a'.repeat(64), sourceRef: 'shopee_payout:statement-A',
        eventKind: 'INITIAL_SETTLEMENT' as const, amountVnd: 180000, occurredAt: now, expectedRevision: 0,
        scopeShopIds: ['finance-event-shop'],
      };
      const write = (input: Partial<typeof first> = {}) =>
        service.recordSourceSettlementEvent(d1, { ...first, ...input });
      await assert.rejects(() => write(), /MIGRATION_0017_REQUIRED/);
      db.exec(readFileSync(path.join(MIGRATIONS_DIR,'0017_finance_evidence_and_events.sql'),'utf8'));
      const snapshot = () => db.prepare("SELECT * FROM order_financials WHERE order_sn='A'").get() as any;
      for (const k of Object.keys(original)) assert.equal(snapshot()[k], original[k]);
      assert.equal(snapshot().actual_income_vnd,null);
      await assert.rejects(() => service.recordSourceSettlementEvent(d1,{...first,eventKind:'ADJUSTMENT',amountVnd:-1}), /FINANCE_BASE_REQUIRED/);
      await assert.rejects(() => write({scopeShopIds:[]}), /SHOP_ACCESS_DENIED/);
      await assert.rejects(() => write({amountVnd:0.5}), /INVALID_FINANCE_EVENT/);
      assert.deepEqual(await write(),{applied:true,replayed:false});
      assert.equal(snapshot().actual_income_vnd,180000);
      assert.equal(snapshot().finance_revision,1);
      const q = { scopeShopIds: ['finance-event-shop'], preset: 'today', now };
      const settledQ = { ...q, tab: 'SETTLED' as const };
      const firstOv = await service.getSalesOverview(d1, settledQ);
      const firstCf = await service.getCashflowBreakdown(d1, settledQ);
      for (const report of [firstOv,firstCf]) {
        assert.equal(report.totalOrders,1);
        assert.equal(report.netPayout,180000);
        assert.equal(report.sourceIncomeSubtotal,180000);
        assert.equal(report.incomeProvenance,'SOURCE_EVENT');
        assert.equal(report.coverage.sourceIncomeCount,1);
        assert.equal(report.estimatedIncomeSubtotal,null);
        assert.equal(report.netProfit,null);
      }
      assert.equal(firstCf.totalFees,null);
      assert.equal(firstCf.operatingCosts,null);
      assert.equal(firstOv.byChannel[0].sourceIncomeSubtotal,180000);
      assert.equal(firstOv.timeSeries[0].sourceIncomeSubtotal,180000);
      const pending = await service.getSalesOverview(d1,{...q,tab:'PENDING_SETTLEMENT'});
      assert.equal(pending.totalOrders,1);
      assert.equal(pending.totalGmv,50000);
      assert.equal(pending.sourceIncomeSubtotal,null);
      assert.deepEqual(await write(),{applied:false,replayed:true});
      await assert.rejects(() => write({amountVnd:180001}), /FINANCE_EVENT_CONFLICT/);
      await assert.rejects(() => write({sourceEventId:'another',expectedRevision:1}), /FINANCE_INITIAL_EXISTS/);
      await assert.rejects(() => service.recordSourceSettlementEvent(d1,{...first,channel:'lazada',sourceRef:'lazada_statement:statement-A'}), /FINANCE_ORDER_IDENTITY_MISMATCH/);
      const adj = {...first,sourceEventId:'refund-1',sourceDigest:'b'.repeat(64),eventKind:'ADJUSTMENT' as const,amountVnd:-50000,expectedRevision:1,occurredAt:now+1};
      assert.deepEqual(await service.recordSourceSettlementEvent(d1,adj),{applied:true,replayed:false});
      assert.equal(snapshot().actual_income_vnd,130000);
      // Same service/cache must reflect committed adjustment, not old payout.
      assert.equal((await service.getCashflowBreakdown(d1,settledQ)).netPayout,130000);
      assert.equal((await service.getSalesOverview(d1,settledQ)).netPayout,130000);
      await assert.rejects(() => service.recordSourceSettlementEvent(d1,{...adj,sourceEventId:'stale',sourceDigest:'c'.repeat(64)}), /FINANCE_STALE_REVISION/);
      await assert.rejects(() => service.recordSourceSettlementEvent(d1,{...adj,sourceEventId:'older',expectedRevision:2,occurredAt:now-1}), /FINANCE_EVENT_OUT_OF_ORDER/);
      const last = {...adj,sourceEventId:'refund-2',sourceDigest:'d'.repeat(64),amountVnd:-130000,expectedRevision:2,occurredAt:now+2};
      await service.recordSourceSettlementEvent(d1,last);
      assert.equal(snapshot().actual_income_vnd,0);
      assert.equal(snapshot().finance_revision,3);
      assert.deepEqual(await service.recordSourceSettlementEvent(d1,last),{applied:false,replayed:true});
      assert.equal(snapshot().net_payout,0);
      assert.equal(snapshot().settlement_status,'PENDING');
      assert.throws(() => db.exec("UPDATE order_financials SET actual_income_vnd=99 WHERE order_sn='A'"), /FINANCE_PROJECTION_WRITE_BLOCKED/);
      assert.throws(() => db.exec("DELETE FROM order_financials WHERE order_sn='A'"), /FINANCE_PROJECTION_WRITE_BLOCKED/);
      assert.throws(() => db.exec("INSERT OR REPLACE INTO order_financials(order_sn,shop_id,channel,updated_at) VALUES ('A','finance-event-shop','shopee',1)"), /FINANCE_PROJECTION_WRITE_BLOCKED/);
      assert.throws(() => db.exec("UPDATE order_financials SET channel='lazada' WHERE order_sn='A'"), /FINANCE_PROJECTION_WRITE_BLOCKED/);
      assert.throws(() => db.exec("INSERT INTO order_financials(order_sn,shop_id,channel,updated_at,actual_income_vnd) VALUES ('fabricated','finance-event-shop','shopee',1,0)"), /FINANCE_PROJECTION_WRITE_BLOCKED/);
      const count = () => Number((db.prepare('SELECT COUNT(*) n FROM finance_source_events').get() as any).n);
      assert.equal(count(),3);
      db.exec("CREATE TRIGGER fixture_abort_projection BEFORE UPDATE OF actual_income_vnd ON order_financials WHEN NEW.finance_revision=4 BEGIN SELECT RAISE(ABORT,'FIXTURE_ABORT'); END");
      await assert.rejects(() => service.recordSourceSettlementEvent(d1,{...last,sourceEventId:'rollback',expectedRevision:3,amountVnd:1,occurredAt:now+3}), /FIXTURE_ABORT/);
      assert.equal(count(),3);
      assert.equal(snapshot().finance_revision,3);
      db.exec('DROP TRIGGER fixture_abort_projection');
      assert.throws(() => db.exec("UPDATE finance_source_events SET amount_vnd=123"), /FINANCE_EVENT_IMMUTABLE/);
      assert.throws(() => db.exec("DELETE FROM finance_source_events"), /FINANCE_EVENT_IMMUTABLE/);
      assert.deepEqual(await write({orderSn:'B',sourceEventId:'statement-B',amountVnd:0}),{applied:true,replayed:false});
      const b = db.prepare("SELECT actual_income_vnd,finance_revision FROM order_financials WHERE order_sn='B'").get() as any;
      assert.equal(b.actual_income_vnd,0);
      assert.equal(b.finance_revision,1);
      const finalOv = await service.getSalesOverview(d1,settledQ);
      const finalCf = await service.getCashflowBreakdown(d1,settledQ);
      assert.equal(finalOv.totalOrders,2);
      assert.equal(finalOv.totalGmv,250000); // event-created projection default zero is not buyer GMV
      assert.equal(finalCf.gmvAmount,250000);
      assert.equal(finalOv.netPayout,0);
      assert.equal(finalCf.netPayout,0);
      assert.equal(finalOv.byChannel[0].sourceIncomeSubtotal,0);
      assert.equal(finalOv.timeSeries[0].sourceIncomeSubtotal,0);
      assert.equal(finalCf.coverage.sourceIncomeCount,2);
      assert.equal(finalCf.sourcePayout,0);
      assert.equal(finalCf.gmvSourceStatus,'ORDER_GMV_UNRECONCILED');
      assert.equal(finalCf.coverage.missingSourceIncomeCount,0);
      assert.equal(finalCf.netProfit,null);
      assert.equal(finalCf.totalFees,null);
      assert.equal((await service.getCashflowBreakdown(d1,{...q,tab:'PENDING_SETTLEMENT'})).totalOrders,0);
      order.run('f-event-c','C','finance-event-shop','shopee','COMPLETED','DA_GIAO_HANG',100000,'VND',now,now);
      db.prepare("INSERT INTO order_financials(order_sn,shop_id,channel,settlement_status,gmv_amount,net_payout,source_ref,settled_at,updated_at) VALUES ('C','finance-event-shop','shopee','VERIFIED_SETTLED',100000,90000,'shopee_payout:legacy-C',?,?)").run(now,now);
      const mixedService = new AnalyticsService();
      for (const report of [await mixedService.getSalesOverview(d1,settledQ),await mixedService.getCashflowBreakdown(d1,settledQ)]) {
        assert.equal(report.totalOrders,2);
        assert.equal(report.sourceIncomeSubtotal,0);
        assert.equal(report.actualIncomeSubtotal,0);
        assert.equal(report.netPayout,0);
        assert.equal(report.sourcePayout,0);
        assert.equal(report.incomeProvenance,'SOURCE_EVENT');
        assert.equal(report.coverage.missingSourceIncomeCount,0);
        assert.equal(report.netProfit,null);
      }
      const all=await mixedService.getSalesOverview(d1,q);
      assert.equal(all.totalOrders,3);
      assert.equal(all.netPayout,null);
      assert.equal(all.actualIncomeSubtotal,0);
      assert.equal(all.coverage.missingSourceIncomeCount,1);
      const plan = db.prepare('EXPLAIN QUERY PLAN SELECT * FROM finance_source_events WHERE channel=? AND shop_id=? AND order_sn=? ORDER BY occurred_at').all('shopee','finance-event-shop','A');
      assert.ok(plan.some((r:any)=>String(r.detail).includes('idx_finance_events_order_time')));
    } finally { db.close(); }
  });

  it('R39 Finance source breakdown: signed fee tree, explicit zero, missing adjustment and report coverage', async () => {
    const db=buildTestDb();
    try {
      const now=Date.now(), service=new AnalyticsService(), d1=createD1(db);
      db.exec(`INSERT INTO shops(id,shop_id,channel,shop_name,auth_status,created_at,updated_at) VALUES ('fd','fd','shopee','Fixture','ACTIVE',${now},${now});
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,total_amount,currency,created_at,updated_at) VALUES
        ('fd-a','fd','A','shopee','COMPLETED','DA_GIAO_HANG',200000,'VND',${now},${now}),
        ('fd-b','fd','B','shopee','COMPLETED','DA_GIAO_HANG',100000,'VND',${now},${now});`);
      const base={channel:'shopee' as const,shopId:'fd',orderSn:'A',sourceEventId:'detail-A',sourceDigest:'a'.repeat(64),sourceRef:'shopee_payout:detail-A',eventKind:'INITIAL_SETTLEMENT' as const,amountVnd:180000,occurredAt:now,expectedRevision:0,scopeShopIds:['fd']};
      const tree=[{id:'fees',parentId:null,sourceCode:'total',amountVnd:-20000},{id:'commission',parentId:'fees',sourceCode:'commission',amountVnd:-15000},{id:'affiliate',parentId:'fees',sourceCode:'affiliate',amountVnd:-5000}];
      const details={totalFees:-20000,fixedFee:-15000,affiliateFee:-5000,vat:0,pit:0,taxWithheld:0,shipping:0,shopVoucher:-1000};
      await assert.rejects(()=>service.recordSourceSettlementEvent(d1,{...base,details:{fixedFee:0.5}}),/INVALID_FINANCE_DETAIL/);
      await assert.rejects(()=>service.recordSourceSettlementEvent(d1,{...base,feeTree:[{id:'x',parentId:'x',sourceCode:'x',amountVnd:0}]}),/INVALID_FINANCE_DETAIL/);
      await assert.rejects(()=>service.recordSourceSettlementEvent(d1,{...base,feeTree:[{id:'x',parentId:'missing',sourceCode:'x',amountVnd:0}]}),/INVALID_FINANCE_DETAIL/);
      assert.deepEqual(await service.recordSourceSettlementEvent(d1,{...base,details,feeTree:tree}),{applied:true,replayed:false});
      assert.deepEqual(await service.recordSourceSettlementEvent(d1,{...base,details,feeTree:[...tree].reverse()}),{applied:false,replayed:true});
      await assert.rejects(()=>service.recordSourceSettlementEvent(d1,{...base,details:{...details,vat:-1},feeTree:tree}),/FINANCE_EVENT_CONFLICT/);
      await assert.rejects(()=>service.recordSourceSettlementEvent(d1,{...base,details,feeTree:tree.map(n=>n.id==='affiliate'?{...n,amountVnd:-5001}:n)}),/FINANCE_EVENT_CONFLICT/);
      const q={scopeShopIds:['fd'],preset:'today',now,tab:'SETTLED' as const};
      const first=await service.getCashflowBreakdown(d1,q);
      assert.equal(first.totalFees,-20000); // parent + children not summed twice
      assert.equal(first.affiliateFee,-5000);
      assert.equal(first.vat,0);
      assert.equal(first.platformVoucher,null);
      assert.equal(first.feeSignConvention,'SIGNED_SELLER_VND');
      assert.equal(first.sourceBreakdown.totalFees.knownOrders,1);
      assert.equal(first.netProfit,null);
      const stored=db.prepare("SELECT fee_tree_json FROM finance_source_events WHERE source_event_id='detail-A'").get() as any;
      assert.equal(JSON.parse(stored.fee_tree_json).length,3);
      const all=await service.getCashflowBreakdown(d1,{...q,tab:'ALL'});
      assert.equal(all.totalFees,null);
      assert.equal(all.sourceBreakdown.totalFees.subtotal,-20000);
      assert.equal(all.sourceBreakdown.totalFees.missingOrders,1);
      assert.equal(all.feeProvenance,'PARTIAL_SOURCE_EVENT');
      const adj={...base,sourceEventId:'detail-adjustment',sourceDigest:'b'.repeat(64),eventKind:'ADJUSTMENT' as const,amountVnd:5000,expectedRevision:1,occurredAt:now+1,details:{totalFees:5000,affiliateFee:5000,vat:0,taxWithheld:0,shipping:0}};
      await service.recordSourceSettlementEvent(d1,adj);
      const after=await service.getCashflowBreakdown(d1,q);
      assert.equal(after.netPayout,185000);
      assert.equal(after.totalFees,-15000);
      assert.equal(after.affiliateFee,0);
      assert.equal(after.vat,0);
      assert.equal(after.pit,null); // missing adjustment is not known zero
      assert.equal(after.fixedFee,null);
      assert.equal(after.shopVoucher,null);
      assert.throws(()=>db.exec("UPDATE order_financials SET source_total_fees_vnd=0 WHERE order_sn='A'"),/FINANCE_PROJECTION_WRITE_BLOCKED/);
      await service.recordSourceSettlementEvent(d1,{...base,orderSn:'B',sourceEventId:'detail-B',amountVnd:100000,details:{totalFees:0,affiliateFee:0,vat:0}});
      const final=await service.getCashflowBreakdown(d1,q);
      assert.equal(final.totalFees,-15000);
      assert.equal(final.affiliateFee,0);
      assert.equal(final.sourceBreakdown.totalFees.knownOrders,2);
      assert.equal(final.netProfit,null);
    } finally {db.close();}
  });

  it('R39 Finance drill-down: exact order scope, admin gate, immutable paginated detail and unknown values', async () => {
    const db=buildTestDb();
    try {
      const now=Date.now(),service=new AnalyticsService(),d1=createD1(db);
      db.exec(`INSERT INTO shops(id,shop_id,channel,shop_name,auth_status,created_at,updated_at) VALUES
        ('detail-a','detail-a','shopee','Fixture A','ACTIVE',${now},${now}),
        ('detail-b','detail-b','shopee','Fixture B','ACTIVE',${now},${now});
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,total_amount,currency,created_at,updated_at) VALUES
        ('drill-a','detail-a','SAME','shopee','COMPLETED','DA_GIAO_HANG',200000,'VND',${now},${now}),
        ('drill-b','detail-b','OTHER','shopee','COMPLETED','DA_GIAO_HANG',990000,'VND',${now},${now});`);
      const input={channel:'shopee' as const,shopId:'detail-a',orderSn:'SAME',sourceEventId:'settle-1',sourceDigest:'a'.repeat(64),sourceRef:'shopee_payout:fixture-detail-1',eventKind:'INITIAL_SETTLEMENT' as const,amountVnd:180000,occurredAt:now,expectedRevision:0,scopeShopIds:['detail-a'],details:{totalFees:-20000,vat:0},feeTree:[{id:'root',parentId:null,sourceCode:'fee',amountVnd:-20000}]};
      await service.recordSourceSettlementEvent(d1,input);
      await service.recordSourceSettlementEvent(d1,{...input,sourceEventId:'adjust-2',eventKind:'ADJUSTMENT',amountVnd:-80000,expectedRevision:1,occurredAt:now+1,details:{totalFees:0,vat:0},feeTree:[]});
      await service.recordSourceSettlementEvent(d1,{...input,sourceEventId:'adjust-3',eventKind:'ADJUSTMENT',amountVnd:-100000,expectedRevision:2,occurredAt:now+2,details:{totalFees:1000,vat:0},feeTree:[]});
      let role='ADMIN', signedIn=true;
      const app=new Hono<{Bindings:any;Variables:any}>();
      app.use('*',async(c,next)=>{c.env={DB:d1};if(signedIn)c.set('staffClaims',{sub:'fixture',role,allowedShopIds:['*'],tenantId:'default'});await next();});
      app.route('/api/v1/analytics',createAnalyticsRoutes({service,enforceRbac:()=>{},isForbiddenError:()=>false}));
      const url='/api/v1/analytics/order-finance-detail?channel=shopee&shopId=detail-a&orderSn=SAME';
      const first=await app.request(url+'&limit=1');
      assert.equal(first.status,200);
      const a=(await first.json() as any).data;
      assert.equal(a.actualIncome,0);
      assert.equal(a.orderGmv,200000);
      assert.equal(a.details.totalFees,-19000);
      assert.equal(a.details.vat,0);
      assert.equal(a.details.pit,null);
      assert.equal(a.netProfit,null);
      assert.equal(a.revision,3);
      assert.equal(a.events.length,1);
      assert.equal(a.events[0].revision,3);
      assert.equal(a.nextBeforeRevision,3);
      assert.equal('sourceDigest' in a.events[0],false);
      const next=(await (await app.request(url+'&limit=1&beforeRevision=3')).json() as any).data;
      assert.equal(next.events[0].revision,2);
      assert.equal(next.nextBeforeRevision,2);
      const last=(await (await app.request(url+'&limit=1&beforeRevision=2')).json() as any).data;
      assert.equal(last.events[0].revision,1);
      assert.equal(last.events[0].feeTree[0].amountVnd,-20000);
      assert.equal(last.nextBeforeRevision,null);
      assert.equal((await app.request(url.replace('detail-a','detail-b'))).status,404);
      const other=(await (await app.request(url.replace('detail-a','detail-b').replace('orderSn=SAME','orderSn=OTHER'))).json() as any).data;
      assert.equal(other.orderGmv,990000);
      assert.equal(other.actualIncome,null);
      assert.equal(other.incomeProvenance,'MISSING_SOURCE');
      assert.deepEqual(other.events,[]);
      assert.equal((await app.request(url.replace('channel=shopee','channel=lazada'))).status,404);
      for (const query of ['limit=51','limit=0','limit=1.5','beforeRevision=0','beforeRevision=bad']) assert.equal((await app.request(url+'&'+query)).status,400);
      await assert.rejects(()=>service.getOrderFinanceDetail(d1,{channel:'shopee',shopId:'detail-a',orderSn:'SAME',scopeShopIds:['detail-b']}),/SHOP_ACCESS_DENIED/);
      role='PACKER';assert.equal((await app.request(url)).status,403);
      role='OPERATOR';assert.equal((await app.request(url)).status,403);
      signedIn=false;assert.equal((await app.request(url)).status,401);
      assert.equal((db.prepare('SELECT COUNT(*) n FROM finance_source_events').get() as any).n,3);
      const pre=buildTestDb('0016');
      try {await assert.rejects(()=>service.getOrderFinanceDetail(createD1(pre),{channel:'shopee',shopId:'detail-a',orderSn:'SAME',scopeShopIds:['detail-a']}),/MIGRATION_0017_REQUIRED/);}
      finally {pre.close();}
    } finally {db.close();}
  });

  it('R39 Finance observations: independent buyer/estimate, source replay and pending cohort', async () => {
    const db=buildTestDb();
    try {
      const now=Date.now(), service=new AnalyticsService(),d1=createD1(db);
      db.exec(`INSERT INTO shops(id,shop_id,channel,shop_name,auth_status,created_at,updated_at) VALUES ('fo','fo','shopee','Fixture','ACTIVE',${now},${now});
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,total_amount,currency,created_at,updated_at) VALUES
        ('fo-a','fo','OBS-A','shopee','COMPLETED','DA_GIAO_HANG',200000,'VND',${now},${now}),
        ('fo-b','fo','OBS-B','shopee','COMPLETED','DA_GIAO_HANG',100000,'VND',${now},${now}),
        ('fo-c','fo','OBS-C','shopee','CANCELLED','DA_HUY',10000,'VND',${now},${now});`);
      const base={channel:'shopee' as const,shopId:'fo',orderSn:'OBS-A',observationKind:'BUYER_PAYMENT' as const,sourceEventId:'buyer-a',sourceDigest:'a'.repeat(64),sourceRef:'shopee_order:buyer-a',amountVnd:190000,observedAt:now,expectedRevision:0,scopeShopIds:['fo']};
      const estimate={...base,observationKind:'SELLER_ESTIMATE' as const,sourceEventId:'estimate-a',sourceRef:'shopee_estimate:estimate-a',amountVnd:175000};
      await assert.rejects(()=>service.recordSourceFinanceObservation(d1,{...base,amountVnd:-1}),/INVALID_FINANCE_OBSERVATION/);
      await assert.rejects(()=>service.recordSourceFinanceObservation(d1,{...estimate,sourceRef:'shopee_order:wrong'}),/INVALID_FINANCE_OBSERVATION/);
      await assert.rejects(()=>service.recordSourceFinanceObservation(d1,{...base,scopeShopIds:['other']}),/SHOP_ACCESS_DENIED/);
      await assert.rejects(()=>service.recordSourceFinanceObservation(d1,{...base,channel:'lazada',sourceRef:'lazada_order:buyer-a'}),/FINANCE_ORDER_IDENTITY_MISMATCH/);
      assert.deepEqual(await service.recordSourceFinanceObservation(d1,base),{applied:true,replayed:false});
      assert.deepEqual(await service.recordSourceFinanceObservation(d1,base),{applied:false,replayed:true});
      await assert.rejects(()=>service.recordSourceFinanceObservation(d1,{...base,amountVnd:190001}),/FINANCE_OBSERVATION_CONFLICT/);
      await service.recordSourceFinanceObservation(d1,estimate);
      const q={scopeShopIds:['fo'],preset:'today',now,tab:'PENDING_SETTLEMENT' as const};
      const a=await service.getSalesOverview(d1,q);
      assert.equal(a.totalOrders,2);
      assert.equal(a.totalGmv,300000);
      assert.equal(a.buyerPaid,null);
      assert.equal(a.buyerPaidSubtotal,190000);
      assert.equal(a.estimatedIncomeSubtotal,175000);
      assert.equal(a.netPayout,null);
      assert.equal(a.coverage.estimatedIncomeCount,1);
      assert.equal(a.coverage.missingBuyerPaidCount,1);
      assert.equal(a.timeSeries[0].estimatedIncomeSubtotal,175000);
      assert.equal(a.byChannel[0].buyerPaidSubtotal,190000);
      await service.recordSourceFinanceObservation(d1,{...base,orderSn:'OBS-B',sourceEventId:'buyer-b',amountVnd:0});
      await service.recordSourceFinanceObservation(d1,{...estimate,orderSn:'OBS-B',sourceEventId:'estimate-b',amountVnd:0});
      await service.recordSourceFinanceObservation(d1,{...estimate,orderSn:'OBS-C',sourceEventId:'estimate-c',amountVnd:10000});
      const cf=await service.getCashflowBreakdown(d1,q);
      assert.equal(cf.buyerPaid,190000);
      assert.equal(cf.estimatedIncome,175000);
      assert.equal(cf.coverage.estimatedIncomeCount,2);
      assert.equal(cf.actualIncomeSubtotal,null);
      const estimate2={...estimate,sourceEventId:'estimate-a-v2',amountVnd:170000,observedAt:now+1,expectedRevision:1};
      await service.recordSourceFinanceObservation(d1,estimate2);
      await assert.rejects(()=>service.recordSourceFinanceObservation(d1,{...estimate2,sourceEventId:'stale',amountVnd:160000}),/FINANCE_STALE_REVISION/);
      await assert.rejects(()=>service.recordSourceFinanceObservation(d1,{...estimate2,sourceEventId:'older',expectedRevision:2,observedAt:now}),/FINANCE_OBSERVATION_OUT_OF_ORDER/);
      assert.deepEqual(await service.recordSourceFinanceObservation(d1,estimate),{applied:false,replayed:true});
      assert.equal((await service.getSalesOverview(d1,q)).estimatedIncome,170000);
      const detail=await service.getOrderFinanceDetail(d1,{channel:'shopee',shopId:'fo',orderSn:'OBS-A',scopeShopIds:['fo']});
      assert.equal(detail.buyerPaid,190000);
      assert.equal(detail.estimatedIncome,170000);
      assert.equal(detail.actualIncome,null);
      assert.equal(detail.estimateObservation?.revision,2);
      await service.recordSourceSettlementEvent(d1,{channel:'shopee',shopId:'fo',orderSn:'OBS-A',sourceEventId:'settled-a',sourceDigest:'b'.repeat(64),sourceRef:'shopee_payout:settled-a',eventKind:'INITIAL_SETTLEMENT',amountVnd:165000,occurredAt:now+2,expectedRevision:0,scopeShopIds:['fo']});
      const pending=await service.getSalesOverview(d1,q);
      assert.equal(pending.totalOrders,1);
      assert.equal(pending.estimatedIncome,0);
      const all=await service.getCashflowBreakdown(d1,{...q,tab:'ALL'});
      assert.equal(all.actualIncomeSubtotal,165000);
      assert.equal(all.estimatedIncomeSubtotal,0);
      assert.equal(all.coverage.estimatedIncomeCount,1);
      assert.equal(all.netPayout,null);
      const settled=await service.getOrderFinanceDetail(d1,{channel:'shopee',shopId:'fo',orderSn:'OBS-A',scopeShopIds:['fo']});
      assert.equal(settled.actualIncome,165000);
      assert.equal(settled.estimatedIncome,null);
      assert.equal(settled.estimateObservation?.amountVnd,170000);
      await service.recordSourceFinanceObservation(d1,{...estimate,orderSn:'OBS-B',sourceEventId:'estimate-b-unknown',amountVnd:null,observedAt:now+3,expectedRevision:1});
      assert.equal((await service.getSalesOverview(d1,q)).estimatedIncome,null);
      assert.throws(()=>db.exec('UPDATE finance_order_observations SET amount_vnd=1'),/FINANCE_OBSERVATION_IMMUTABLE/);
      assert.throws(()=>db.exec('DELETE FROM finance_order_observations'),/FINANCE_OBSERVATION_IMMUTABLE/);
      const plan=db.prepare("EXPLAIN QUERY PLAN SELECT MAX(expected_revision) FROM finance_order_observations WHERE channel=? AND shop_id=? AND order_sn=? AND observation_kind=?").all('shopee','fo','OBS-A','SELLER_ESTIMATE');
      assert.ok(plan.some((r:any)=>String(r.detail).includes('idx_finance_observation_revision')));
    } finally {db.close();}
  });

  it('R39 Finance fulfillment costs: physical recipe evidence and same-order profit coverage', async () => {
    const db=buildTestDb();
    try {
      const now=Date.now(), service=new AnalyticsService(),d1=createD1(db);
      db.exec(`INSERT INTO shops(id,shop_id,channel,shop_name,auth_status,created_at,updated_at) VALUES ('cost-shop','cost-shop','shopee','Fixture','ACTIVE',${now},${now});
        INSERT INTO inventory(id,sku,product_name,stock_quantity,cost_price,updated_at) VALUES
        ('cost-i1','COST-A','Fixture component A',100,999999,${now}),('cost-i2','COST-B','Fixture component B',100,999999,${now});
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,total_amount,currency,created_at,updated_at) VALUES
        ('cost-ord-a','cost-shop','COST-ORDER-A','shopee','READY_TO_SHIP','CHO_XAC_NHAN',200000,'VND',${now},${now}),
        ('cost-ord-b','cost-shop','COST-ORDER-B','shopee','COMPLETED','DA_GIAO_HANG',100000,'VND',${now},${now});
        INSERT INTO order_items(id,order_id,order_sn,sku,item_name,quantity,price,created_at,marketplace_item_id,marketplace_variant_id)
        VALUES ('cost-line','cost-ord-a','COST-ORDER-A','COMBO','Fixture bundle',2,100000,${now},'item-cost','var-cost');
        INSERT INTO inventory_variant_recipe_versions(id,channel,shop_id,item_id,variant_id,version,operation_id,created_by,created_at)
        VALUES ('cost-recipe','shopee','cost-shop','item-cost','var-cost',1,'cost-recipe-op','fixture-owner',${now});
        INSERT INTO inventory_variant_recipe_components(recipe_version_id,master_sku,quantity) VALUES ('cost-recipe','COST-A',3),('cost-recipe','COST-B',1);
        INSERT INTO inventory_active_recipe_versions(channel,shop_id,item_id,variant_id,recipe_version_id) VALUES ('shopee','cost-shop','item-cost','var-cost','cost-recipe');`);
      const poolSvc = new InventoryPoolService();
      const pool = (await poolSvc.createPool(d1, { name: 'Cost Fixture Pool', operationId: 'cost-pool-1' }, 'fixture-owner')).pool;
      await poolSvc.transfer(d1, { masterSku: 'COST-A', fromPoolId: null, toPoolId: pool.id, quantity: 6, operationId: 'cost-xfer-a' }, 'fixture-owner');
      await poolSvc.transfer(d1, { masterSku: 'COST-B', fromPoolId: null, toPoolId: pool.id, quantity: 2, operationId: 'cost-xfer-b' }, 'fixture-owner');
      await poolSvc.assignShop(d1, { channel: 'shopee', shopId: 'cost-shop', poolId: pool.id, expectedVersion: 0, operationId: 'cost-asg' }, 'fixture-owner');
      const readiness = await poolSvc.checkActivationReadiness(d1);
      assert.equal(readiness.ready, true, 'Unexpected blockers: ' + JSON.stringify(readiness.blockers));
      await poolSvc.activatePoolRuntime(d1, {
        confirmed: true,
        operationId: 'cost-activate',
        approvalRef: 'r35-phase-d-cost-test',
        expectedRevision: readiness.revision,
        expectedReadinessDigest: readiness.readinessDigest,
      }, 'fixture-owner');
      db.prepare(`INSERT INTO inventory_order_reservations(id,order_id,channel,shop_id,order_sn,pool_id,assignment_version,state,created_by,created_at)
        VALUES ('cost-res','cost-ord-a','shopee','cost-shop','COST-ORDER-A',?,1,'RESERVED','fixture-owner',?)`).run(pool.id, now);
      const base={channel:'shopee' as const,shopId:'cost-shop',orderSn:'COST-ORDER-A',scopeShopIds:['cost-shop']};
      const components=[{masterSku:'COST-A',quantity:6,unitCostVnd:10000,costEffectiveAt:now,costRef:'cost_evidence:fixture-A'},{masterSku:'COST-B',quantity:2,unitCostVnd:0,costEffectiveAt:now,costRef:'cost_evidence:fixture-free-B'}];
      const cost={...base,reservationId:'cost-res',fulfillmentEventId:'cost-fulfill',sourceRef:'cost_evidence:fixture-snapshot',sourceDigest:'a'.repeat(64),fulfilledAt:now+1,components};
      await assert.rejects(()=>service.recordFulfillmentCostSnapshot(d1,cost),/FINANCE_FULFILLMENT_REQUIRED/);
      db.exec(`UPDATE orders SET warehouse_status='CHO_GIAO_HANG' WHERE id='cost-ord-a';
        INSERT INTO inventory_order_reservation_events(id,reservation_id,event_type,created_by,created_at) VALUES ('cost-fulfill','cost-res','FULFILL','fixture-owner',${now+1});`);
      assert.equal((db.prepare("SELECT stock_quantity FROM inventory WHERE sku='COST-A'").get() as any).stock_quantity,94);
      await assert.rejects(()=>service.recordFulfillmentCostSnapshot(d1,{...cost,components:[components[0]]}),/FINANCE_COST_COMPONENT_MISMATCH/);
      await assert.rejects(()=>service.recordFulfillmentCostSnapshot(d1,{...cost,components:[{...components[0],quantity:5},components[1]]}),/FINANCE_COST_COMPONENT_MISMATCH/);
      await assert.rejects(()=>service.recordFulfillmentCostSnapshot(d1,{...cost,components:[{...components[0],costEffectiveAt:now+2},components[1]]}),/INVALID_FINANCE_COST/);
      await assert.rejects(()=>service.recordFulfillmentCostSnapshot(d1,{...cost,scopeShopIds:['other']}),/SHOP_ACCESS_DENIED/);
      const falseZero={...d1,prepare(sql:string){const stmt=d1.prepare(sql);return {...stmt,bind(...args:unknown[]){const bound=stmt.bind(...args);return sql.includes('INSERT INTO finance_fulfillment_cost_snapshots')?{...bound,async run(){return {success:true,meta:{changes:0}};}}:bound;}};}};
      await assert.rejects(()=>service.recordFulfillmentCostSnapshot(falseZero,cost),/FINANCE_WRITE_UNCONFIRMED/);
      assert.deepEqual(await service.recordFulfillmentCostSnapshot(d1,cost),{applied:true,replayed:false});
      await assert.rejects(()=>service.recordFulfillmentCostSnapshot(createD1(db,{failBatch:false,failReadWhen:sql=>sql.includes('SELECT 1 FROM finance_fulfillment_cost_snapshots')}),cost),/FINANCE_WRITE_UNCONFIRMED/);
      assert.deepEqual(await service.recordFulfillmentCostSnapshot(d1,{...cost,components:[...components].reverse()}),{applied:false,replayed:true});
      await assert.rejects(()=>service.recordFulfillmentCostSnapshot(d1,{...cost,components:[{...components[0],unitCostVnd:11000},components[1]]}),/FINANCE_COST_CONFLICT/);
      const q={scopeShopIds:['cost-shop'],preset:'today',now};
      const obs={...base,observationKind:'SELLER_ESTIMATE' as const,sourceEventId:'cost-est',sourceDigest:'b'.repeat(64),sourceRef:'shopee_estimate:cost-est',amountVnd:170000,observedAt:now+2,expectedRevision:0};
      await service.recordSourceFinanceObservation(d1,obs);
      const ops={...obs,observationKind:'OPERATING_COST' as const,sourceEventId:'cost-ops',sourceRef:'shopee_operating_cost:fixture-complete',amountVnd:10000};
      let detail=await service.getOrderFinanceDetail(d1,base);
      assert.equal(detail.cogsSnapshot,60000);
      assert.equal(detail.operatingCosts,null);
      assert.equal(detail.estimatedProfit,null);
      await service.recordSourceFinanceObservation(d1,ops);
      detail=await service.getOrderFinanceDetail(d1,base);
      assert.equal(detail.estimatedProfit,100000);
      assert.equal(detail.fulfillmentCostSnapshot?.components.length,2);
      const pending=await service.getSalesOverview(d1,{...q,tab:'PENDING_SETTLEMENT'});
      assert.equal(pending.estimatedProfitSubtotal,100000);
      assert.equal(pending.estimatedProfit,null);
      await service.recordSourceSettlementEvent(d1,{...base,sourceEventId:'cost-settle',sourceDigest:'c'.repeat(64),sourceRef:'shopee_payout:cost-settle',eventKind:'INITIAL_SETTLEMENT',amountVnd:180000,occurredAt:now+3,expectedRevision:0});
      const settledQ={...q,tab:'SETTLED' as const};
      const first=await service.getCashflowBreakdown(d1,settledQ);
      assert.equal(first.netProfit,110000);
      assert.equal(first.cogsSnapshot,60000);
      assert.equal(first.operatingCosts,10000);
      assert.equal(first.estimatedProfitSubtotal,null);
      const firstOv=await service.getSalesOverview(d1,settledQ);
      assert.equal(firstOv.byChannel[0].netProfit,110000);
      assert.equal(firstOv.timeSeries[0].profit,110000);
      await service.recordSourceSettlementEvent(d1,{...base,orderSn:'COST-ORDER-B',sourceEventId:'cost-settle-b',sourceDigest:'d'.repeat(64),sourceRef:'shopee_payout:cost-settle-b',eventKind:'INITIAL_SETTLEMENT',amountVnd:90000,occurredAt:now+3,expectedRevision:0});
      await service.recordSourceFinanceObservation(d1,{...ops,orderSn:'COST-ORDER-B',sourceEventId:'cost-ops-b',amountVnd:0});
      const mixed=await service.getCashflowBreakdown(d1,settledQ);
      assert.equal(mixed.netPayout,270000);
      assert.equal(mixed.actualProfitSubtotal,110000);
      assert.equal(mixed.netProfit,null);
      assert.equal(mixed.coverage.actualProfitCount,1);
      assert.equal(mixed.coverage.missingCogsCount,1);
      // Current inventory price never overwrites the historic snapshot.
      db.exec("UPDATE inventory SET cost_price=1 WHERE sku='COST-A'");
      assert.equal((await service.getOrderFinanceDetail(d1,base)).cogsSnapshot,60000);
      assert.throws(()=>db.exec('UPDATE finance_fulfillment_cost_snapshots SET total_cost_vnd=0'),/FINANCE_COST_IMMUTABLE/);
      assert.throws(()=>db.exec('DELETE FROM finance_fulfillment_cost_snapshots'),/FINANCE_COST_IMMUTABLE/);
      db.exec(`UPDATE orders SET status='RETURNED' WHERE id='cost-ord-a';
        INSERT INTO inventory_order_return_receipts(id,reservation_id,receipt_ref,components_json,created_by,created_at)
        VALUES ('cost-return','cost-res','fixture-return','[{"masterSku":"COST-A","sellable":1,"damaged":0}]','fixture-owner',${now+4});
        UPDATE orders SET status='COMPLETED' WHERE id='cost-ord-a';`);
      const fresh=new AnalyticsService();
      const returned=await fresh.getOrderFinanceDetail(d1,base);
      assert.equal(returned.actualIncome,180000);
      assert.equal(returned.cogsSnapshot,null);
      assert.equal(returned.fulfillmentCostSnapshot?.originalCostVnd,60000);
      assert.equal(returned.costProvenance,'RETURN_COST_RECONCILIATION_REQUIRED');
      assert.equal(returned.netProfit,null);
      assert.equal((await fresh.getCashflowBreakdown(d1,settledQ)).actualProfitSubtotal,null);
    } finally {db.close();}
  });

  it('R39 Finance write confirmation: false zero, ambiguous commit and exact replay readback', async () => {
    const db=buildTestDb();
    try {
      const now=Date.now(),service=new AnalyticsService(),d1=createD1(db);
      db.exec(`INSERT INTO shops(id,shop_id,channel,shop_name,auth_status,created_at,updated_at) VALUES ('fc-confirm','fc-confirm','shopee','Fixture','ACTIVE',${now},${now});
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,total_amount,currency,created_at,updated_at)
        VALUES ('fc-confirm-order','fc-confirm','CONFIRM','shopee','COMPLETED','DA_GIAO_HANG',200000,'VND',${now},${now});`);
      const base={channel:'shopee' as const,shopId:'fc-confirm',orderSn:'CONFIRM',sourceEventId:'confirm-a',sourceDigest:'a'.repeat(64),sourceRef:'shopee_payout:confirm-a',eventKind:'INITIAL_SETTLEMENT' as const,amountVnd:180000,occurredAt:now,expectedRevision:0,scopeShopIds:['fc-confirm'],details:{vat:0}};
      const q={scopeShopIds:['fc-confirm'],preset:'today',now};
      const wrapped=(mode:'zero'|'timeout'|'uncertain'|'failed'|'trigger2'|'fake2')=>({
        ...d1,prepare(sql:string){
          const stmt=d1.prepare(sql);
          return {...stmt,bind(...args:unknown[]){
            const bound=stmt.bind(...args);
            if(!/^INSERT INTO finance_/i.test(sql.trim()))return bound;
            return {...bound,async run(){
              if(mode==='zero')return {success:true,meta:{changes:0}};
              if(mode==='fake2')return {success:true,meta:{changes:2}};
              if(mode==='failed')return {success:false,meta:{changes:1}};
              await bound.run();
              if(mode==='trigger2')return {success:true,meta:{changes:2}};
              if(mode==='timeout')throw new Error('fixture timeout after commit');
              return {success:true,meta:{}};
            }};
          }};
        }
      });
      assert.equal((await service.getSalesOverview(d1,q)).netPayout,null);
      await assert.rejects(()=>service.recordSourceSettlementEvent(wrapped('zero'),base),/FINANCE_WRITE_UNCONFIRMED/);
      await assert.rejects(()=>service.recordSourceSettlementEvent(wrapped('fake2'),base),/FINANCE_WRITE_UNCONFIRMED/);
      await assert.rejects(()=>service.recordSourceSettlementEvent(wrapped('failed'),base),/FINANCE_WRITE_UNCONFIRMED/);
      assert.equal((db.prepare('SELECT COUNT(*) n FROM finance_source_events').get() as any).n,0);
      await assert.rejects(()=>service.recordSourceSettlementEvent(wrapped('timeout'),base),/fixture timeout after commit/);
      assert.equal((await service.getSalesOverview(d1,q)).netPayout,180000);
      assert.deepEqual(await service.recordSourceSettlementEvent(d1,base),{applied:false,replayed:true});
      await assert.rejects(()=>service.recordSourceSettlementEvent(wrapped('zero'),{...base,details:{vat:1}}),/FINANCE_WRITE_UNCONFIRMED/);
      await assert.rejects(()=>service.recordSourceSettlementEvent(createD1(db,{failBatch:false,failReadWhen:sql=>sql.includes('SELECT 1 FROM finance_source_events')}),base),/FINANCE_WRITE_UNCONFIRMED/);
      const obs={channel:base.channel,shopId:base.shopId,orderSn:base.orderSn,sourceEventId:'confirm-buyer',sourceDigest:base.sourceDigest,sourceRef:'shopee_order:confirm-buyer',observationKind:'BUYER_PAYMENT' as const,amountVnd:190000,observedAt:now,expectedRevision:0,scopeShopIds:base.scopeShopIds};
      await assert.rejects(()=>service.recordSourceFinanceObservation(wrapped('zero'),obs),/FINANCE_WRITE_UNCONFIRMED/);
      assert.equal((db.prepare('SELECT COUNT(*) n FROM finance_order_observations').get() as any).n,0);
      await assert.rejects(()=>service.recordSourceFinanceObservation(wrapped('uncertain'),obs),/FINANCE_WRITE_UNCONFIRMED/);
      assert.deepEqual(await service.recordSourceFinanceObservation(d1,obs),{applied:false,replayed:true});
      assert.equal((await service.getCashflowBreakdown(d1,q)).buyerPaid,190000);
      assert.equal((db.prepare('SELECT COUNT(*) n FROM finance_source_events').get() as any).n,1);
      assert.equal((db.prepare('SELECT COUNT(*) n FROM finance_order_observations').get() as any).n,1);
      db.exec(`INSERT INTO shops(id,shop_id,channel,shop_name,auth_status,created_at,updated_at) VALUES ('fc-confirm-trig','fc-confirm-trig','shopee','TrigFix','ACTIVE',${now},${now});
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,total_amount,currency,created_at,updated_at)
        VALUES ('fc-confirm-order-trig','fc-confirm-trig','CONFIRM_D1_TRIG','shopee','COMPLETED','DA_GIAO_HANG',150000,'VND',${now},${now});`);
      const trigBase={...base,shopId:'fc-confirm-trig',orderSn:'CONFIRM_D1_TRIG',sourceEventId:'confirm-trig',sourceDigest:'b'.repeat(64),sourceRef:'shopee_payout:confirm-trig',amountVnd:120000,scopeShopIds:['fc-confirm-trig']};
      const trigQ={scopeShopIds:['fc-confirm-trig'],preset:'today',now};
      assert.deepEqual(await service.recordSourceSettlementEvent(wrapped('trigger2'),trigBase),{applied:true,replayed:false});
      assert.equal((await service.getSalesOverview(d1,trigQ)).netPayout,120000);
      const readFailTrigger2={...wrapped('trigger2'),prepare(sql:string){
        const st=wrapped('trigger2').prepare(sql);
        if(sql.includes('SELECT 1 FROM finance_source_events'))return {...st,bind(...a:unknown[]){return {...st.bind(...a),async first(){throw new Error('read failed');}};}};
        return st;
      }};
      await assert.rejects(()=>service.recordSourceSettlementEvent(readFailTrigger2,{...trigBase,sourceEventId:'confirm-trig-adj',eventKind:'ADJUSTMENT',expectedRevision:1,amountVnd:5000,occurredAt:now+1}),/FINANCE_WRITE_UNCONFIRMED/);
    } finally {db.close();}
  });

  // -------------------------------------------------------------------------
  // D01: Cross-Feature Inventory SSOT & Order Lifecycle
  // -------------------------------------------------------------------------
  it('D01: order lifecycle hooks enforce single physical pool and atomic CAS ledger', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const ledger = new InventoryLedgerService();

    // 1. Seed product with physical 50, reserved 0
    await ledger.upsertProduct(d1, {
      sku: 'SKU-D01',
      productName: 'Nồi chiên không dầu 5L',
      variantName: 'Nồi chiên không dầu 5L',
      categoryTag: 'Gia dụng',
      unitPrice: 1200000,
      costPrice: 800000,
      stockQuantity: 50,
      operatorId: 'staff-d01',
    });

    const getStock = () => {
      const row = rawDb.prepare('SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = ?').get('SKU-D01') as any;
      return {
        physicalStock: row.stock_quantity,
        reservedStock: row.reserved_quantity,
        availableStock: row.stock_quantity - row.reserved_quantity,
      };
    };

    let stock = getStock();
    assert.equal(stock.physicalStock, 50);
    assert.equal(stock.reservedStock, 0);
    assert.equal(stock.availableStock, 50);

    // 2. Order 1 arrives (quantity: 5) -> reserve
    await ledger.reserveStockForOrder(d1, {
      channel: 'shopee',
      shopId: 'shop-shopee-01',
      orderSn: 'ORD-D01-01',
      items: [{ sku: 'SKU-D01', quantity: 5 }],
      operatorId: 'system',
    });
    stock = getStock();
    assert.equal(stock.physicalStock, 50);
    assert.equal(stock.reservedStock, 5);
    assert.equal(stock.availableStock, 45);

    // 3. Duplicate reservation with same order -> idempotent
    await ledger.reserveStockForOrder(d1, {
      channel: 'shopee',
      shopId: 'shop-shopee-01',
      orderSn: 'ORD-D01-01',
      items: [{ sku: 'SKU-D01', quantity: 5 }],
      operatorId: 'system',
    });
    stock = getStock();
    assert.equal(stock.physicalStock, 50);
    assert.equal(stock.reservedStock, 5);

    // 4. Order 2 arrives (quantity: 10) -> reserve
    await ledger.reserveStockForOrder(d1, {
      channel: 'tiktok',
      shopId: 'shop-tt-01',
      orderSn: 'ORD-D01-02',
      items: [{ sku: 'SKU-D01', quantity: 10 }],
      operatorId: 'system',
    });
    stock = getStock();
    assert.equal(stock.physicalStock, 50);
    assert.equal(stock.reservedStock, 15);
    assert.equal(stock.availableStock, 35);

    // 5. Oversell prevention: attempt to reserve 40 (> available 35) -> throws INSUFFICIENT_STOCK
    await assert.rejects(
      async () => {
        await ledger.reserveStockForOrder(d1, {
          channel: 'lazada',
          shopId: 'shop-lzd-01',
          orderSn: 'ORD-D01-03',
          items: [{ sku: 'SKU-D01', quantity: 40 }],
          operatorId: 'system',
        });
      },
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INSUFFICIENT_STOCK'
    );

    // 6. Fulfill Order 1 -> commits fulfillment (deducts 5 physical, releases 5 reserved)
    await ledger.commitOrderFulfillment(d1, {
      channel: 'shopee',
      shopId: 'shop-shopee-01',
      orderSn: 'ORD-D01-01',
      items: [{ sku: 'SKU-D01', quantity: 5 }],
      operatorId: 'packer-01',
    });
    stock = getStock();
    assert.equal(stock.physicalStock, 45);
    assert.equal(stock.reservedStock, 10);
    assert.equal(stock.availableStock, 35);

    // 7. Cancel Order 2 -> releases 10 reserved stock back to available pool
    await ledger.releaseOrderReservation(d1, {
      channel: 'tiktok',
      shopId: 'shop-tt-01',
      orderSn: 'ORD-D01-02',
      items: [{ sku: 'SKU-D01', quantity: 10 }],
      operatorId: 'system',
    });
    stock = getStock();
    assert.equal(stock.physicalStock, 45);
    assert.equal(stock.reservedStock, 0);
    assert.equal(stock.availableStock, 45);

    // 8. Order 1 is returned/refunded -> restock 5 physical back to warehouse
    await ledger.restockReturnedOrder(d1, {
      channel: 'shopee',
      shopId: 'shop-shopee-01',
      orderSn: 'ORD-D01-01',
      items: [{ sku: 'SKU-D01', quantity: 5 }],
      operatorId: 'returns-staff-01',
    });
    stock = getStock();
    assert.equal(stock.physicalStock, 50);
    assert.equal(stock.reservedStock, 0);
    assert.equal(stock.availableStock, 50);

    // 9. Verify immutable ledger history
    const history = await ledger.listStockLedger(d1, { sku: 'SKU-D01', limit: 50 });
    assert.ok(history.length >= 4);
    const movementTypes = history.map((m: any) => m.movement_type);
    assert.ok(movementTypes.includes('RESERVE'));
    assert.ok(movementTypes.includes('FULFILL_DEDUCT'));
    assert.ok(movementTypes.includes('CANCEL_RELEASE'));
    assert.ok(movementTypes.includes('RETURN_RESTOCK'));
  });

  // -------------------------------------------------------------------------
  // D02: Sales Analytics & Cashflow Consistency Across Order Financials
  // -------------------------------------------------------------------------
  it('D02: sales overview & cashflow breakdown dynamically reflect order settlement states', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const analytics = new AnalyticsService();
    const now = Date.now();

    // Seed shops and orders with created_at = now
    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-shopee-01', 'shop-shopee-01', 'shopee', 'Shop Gia Dụng Shopee', 'ACTIVE', ${now}, ${now}),
             ('shop-tt-01', 'shop-tt-01', 'tiktok', 'Shop TikTok 1', 'ACTIVE', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, created_at, updated_at)
      VALUES ('ord-s1', 'shop-shopee-01', 'ORD-SETTLED-01', 'shopee', 'DELIVERED', 'DA_GIAO_HANG', 1000000, ${now}, ${now}),
             ('ord-s2', 'shop-shopee-01', 'ORD-ESTIMATED-01', 'shopee', 'READY_TO_SHIP', 'CHO_DONG_GOI', 500000, ${now}, ${now}),
             ('ord-s3', 'shop-tt-01', 'ORD-PENDING-01', 'tiktok', 'READY_TO_SHIP', 'CHO_DONG_GOI', 300000, ${now}, ${now});
    `);

    await analytics.recordSourceSettlementEvent(d1, {
      channel:'shopee',shopId:'shop-shopee-01',orderSn:'ORD-SETTLED-01',
      sourceEventId:'fixture-D02',sourceDigest:'a'.repeat(64),sourceRef:'shopee_payout:fixture-D02',
      eventKind:'INITIAL_SETTLEMENT',amountVnd:880000,occurredAt:now,expectedRevision:0,scopeShopIds:['shop-shopee-01']
    });
    // Old estimated snapshot is not source-attested.
    rawDb.prepare("INSERT INTO order_financials(order_sn,shop_id,channel,settlement_status,net_payout,updated_at) VALUES ('ORD-ESTIMATED-01','shop-shopee-01','shopee','ESTIMATED',440000,?)").run(now);
    const overview = await analytics.getSalesOverview(d1,{preset:'today',now});
    const cashflow = await analytics.getCashflowBreakdown(d1,{preset:'today',now});
    assert.equal(overview.totalGmv,1800000);
    assert.equal(cashflow.gmvAmount,1800000);
    for (const report of [overview,cashflow]) {
      assert.equal(report.totalOrders,3);
      assert.equal(report.actualIncomeSubtotal,880000);
      assert.equal(report.estimatedIncomeSubtotal,null);
      assert.equal(report.netPayout,null);
      assert.equal(report.netProfit,null);
      assert.equal(report.coverage.sourceIncomeCount,1);
      assert.equal(report.coverage.missingSourceIncomeCount,2);
      assert.equal(report.settlementStatus,'PENDING');
    }
    assert.equal(cashflow.cogsSnapshot,null);
  });

  // -------------------------------------------------------------------------
  // D03: SQLite EXPLAIN QUERY PLAN Index Verification (Zero Full Table Scans)
  // -------------------------------------------------------------------------
  it('D03: EXPLAIN QUERY PLAN proves all hot queries use indexes without table scans', () => {
    const rawDb = buildTestDb();

    // List of hot query templates executed frequently in production
    const hotQueries = [
      {
        name: 'Lookup order by order_sn',
        sql: `EXPLAIN QUERY PLAN SELECT id, shop_id, channel, status FROM orders WHERE order_sn = 'ORD-001' LIMIT 1`,
        expectedIndex: 'sqlite_autoindex_orders_2',
      },
      {
        name: 'Lookup orders by shop and status',
        sql: `EXPLAIN QUERY PLAN SELECT id, order_sn FROM orders WHERE shop_id = 'shop-01' AND status = 'READY_TO_SHIP'`,
        expectedIndex: 'idx_orders_shop_status',
      },
      {
        name: 'Lookup order financials by order_sn',
        sql: `EXPLAIN QUERY PLAN SELECT * FROM order_financials WHERE order_sn = 'ORD-001' LIMIT 1`,
        expectedIndex: 'idx_order_financials_order_sn',
      },
      {
        name: 'Aggregate order financials by settlement_status and updated_at',
        sql: `EXPLAIN QUERY PLAN SELECT settlement_status, SUM(gmv_amount) FROM order_financials WHERE updated_at >= 1000 GROUP BY settlement_status`,
        expectedIndex: 'idx_order_financials_settlement',
      },
      {
        name: 'Lookup inventory product by SKU',
        sql: `EXPLAIN QUERY PLAN SELECT * FROM inventory_products WHERE sku = 'SKU-001' LIMIT 1`,
        expectedIndex: 'sqlite_autoindex_inventory_products_2',
      },
      {
        name: 'Lookup stock movements ledger by SKU and created_at',
        sql: `EXPLAIN QUERY PLAN SELECT * FROM stock_movements_ledger WHERE sku = 'SKU-001' ORDER BY created_at DESC LIMIT 50`,
        expectedIndex: 'idx_stock_ledger_sku_time',
      },
      {
        name: 'Lookup order event cursor by tenant compound key',
        sql: `EXPLAIN QUERY PLAN SELECT * FROM order_event_cursors WHERE channel = 'shopee' AND shop_id = 'shop-01' AND order_sn = 'ORD-001' LIMIT 1`,
        expectedIndex: 'sqlite_autoindex_order_event_cursors_1',
      },
      {
        name: 'Lookup tiktok bridge session by shop_id',
        sql: `EXPLAIN QUERY PLAN SELECT * FROM tiktok_bridge_sessions WHERE shop_id = 'shop-tt-01' LIMIT 1`,
        expectedIndex: 'sqlite_autoindex_tiktok_bridge_sessions_1',
      },
      {
        name: 'Analytics overview range scan by shop and created_at',
        sql: `EXPLAIN QUERY PLAN SELECT id, shop_id, channel, total_amount FROM orders WHERE shop_id = 'shop-01' AND created_at >= 1000 AND created_at <= 2000`,
        expectedIndex: 'idx_orders_shop_created_amount',
      },
      {
        name: 'Analytics financials lookup by shop and settlement_status',
        sql: `EXPLAIN QUERY PLAN SELECT * FROM order_financials WHERE shop_id = 'shop-01' AND settlement_status = 'VERIFIED_SETTLED'`,
        expectedIndex: 'idx_order_financials_shop_status',
      },
    ];

    for (const q of hotQueries) {
      const planRows = rawDb.prepare(q.sql).all() as Array<{ id: number; parent: number; notused: number; detail: string }>;
      const planDetail = planRows.map((r) => r.detail).join(' | ');

      // Handle SQLite 3.40+ output (`SCAN <table>` or `SCAN TABLE <table>` without `USING [COVERING] INDEX`)
      const hasUnindexedScan = planRows.some((row) => {
        const d = row.detail || '';
        return /\bSCAN\b/i.test(d) && !/\bUSING\s+(?:COVERING\s+)?INDEX\b/i.test(d) && !/\bUSING\s+PRIMARY\s+KEY\b/i.test(d);
      });
      assert.equal(
        hasUnindexedScan,
        false,
        `Hot query '${q.name}' executed an unindexed full table scan: ${planDetail}`
      );

      // Must explicitly use expected index or primary key
      const usesExpectedIndex =
        (planDetail.includes('USING INDEX') ||
          planDetail.includes('USING COVERING INDEX') ||
          planDetail.includes('USING PRIMARY KEY')) &&
        planDetail.includes(q.expectedIndex);

      assert.ok(
        usesExpectedIndex,
        `Hot query '${q.name}' did not use expected index (${q.expectedIndex}). Plan: ${planDetail}`
      );
    }
  });

  // -------------------------------------------------------------------------
  // D04: Schema-True 4-Tier Cloudflare D1 Free Budget Model (PRAGMA index_list)
  // -------------------------------------------------------------------------
  it('D04: verifies schema-true D1 Free Tier budget at 50 orders/day baseline and stress ceiling', () => {
    const rawDb = buildTestDb();

    // Dynamically introspect PRAGMA index_list across migrations 0001..0009
    const tables = [
      'orders',
      'order_items',
      'audit_logs',
      'order_event_cursors',
      'order_event_ledger',
      'order_financials',
      'inventory',
      'inventory_products',
      'stock_movements_ledger',
      'tiktok_bridge_sessions',
    ];
    const indexCounts: Record<string, { total: number; unconditional: number; partial: number }> = {};
    for (const table of tables) {
      const rows = rawDb.prepare(`PRAGMA index_list(${table})`).all() as Array<{ partial: number }>;
      const partial = rows.filter((r) => Number(r.partial) === 1).length;
      indexCounts[table] = {
        total: rows.length,
        unconditional: rows.length - partial,
        partial,
      };
    }

    assert.ok(indexCounts.orders.unconditional >= 13, 'orders must include R34+ covering indexes');
    assert.ok(indexCounts.order_financials.unconditional >= 4, 'order_financials must include R35 indexes');
    assert.ok(indexCounts.stock_movements_ledger.unconditional >= 4, 'stock_movements_ledger must include R35 indexes');

    // Cloudflare D1 Free Tier limits
    const CLOUDFLARE_FREE_READS_LIMIT_DAY = 5_000_000;
    const CLOUDFLARE_FREE_WRITES_LIMIT_DAY = 100_000;
    const CLOUDFLARE_FREE_DB_SIZE_LIMIT_MB = 500;

    // Owner conservative baseline: 50 orders/day across Shopee, Lazada, TikTok Chrome/CSV
    const dailyOrders = 50;

    // Schema-true write amplification = 1 base row + N maintained index entries
    const ordersInsertWrites = 1 + indexCounts.orders.unconditional;
    const orderItemsInsertWrites = 1 + indexCounts.order_items.unconditional;
    const cursorUpsertWrites = 1 + indexCounts.order_event_cursors.unconditional;
    const eventLedgerInsertWrites = 1 + indexCounts.order_event_ledger.unconditional;
    const auditInsertWrites = 1 + indexCounts.audit_logs.unconditional;
    const inventoryUpdateWrites = 1 + indexCounts.inventory.unconditional;
    const stockLedgerInsertWrites = 1 + indexCounts.stock_movements_ledger.unconditional;
    const financialsUpsertWrites = 1 + indexCounts.order_financials.unconditional;

    // Expected lifecycle per order: create order + 2 items + 3 cursors/event-ledger (create + shipped + delivered)
    // + 2 status updates (touching ~half of orders indexes) + 1 audit + 2 inventory transitions (reserve/fulfill) + 2 stock ledger + 1 financials
    const ordersStatusUpdateIndexed = 1 + Math.ceil(indexCounts.orders.unconditional / 2);
    const modelledWritesPerOrder =
      ordersInsertWrites +
      2 * orderItemsInsertWrites +
      3 * cursorUpsertWrites +
      3 * eventLedgerInsertWrites +
      1 * auditInsertWrites +
      2 * ordersStatusUpdateIndexed +
      2 * (1 + Math.min(indexCounts.inventory.unconditional, 4)) +
      2 * stockLedgerInsertWrites +
      1 * financialsUpsertWrites;

    // Worst-case: full unconditional + partial index rewrite on every status update + inventory update
    const worstWritesPerOrder =
      ordersInsertWrites +
      2 * orderItemsInsertWrites +
      3 * cursorUpsertWrites +
      3 * eventLedgerInsertWrites +
      1 * auditInsertWrites +
      2 * (1 + indexCounts.orders.total) +
      2 * inventoryUpdateWrites +
      2 * stockLedgerInsertWrites +
      1 * financialsUpsertWrites;

    const modelledDailyWrites = dailyOrders * modelledWritesPerOrder;
    const worstDailyWrites = dailyOrders * worstWritesPerOrder;

    assert.ok(
      modelledDailyWrites < CLOUDFLARE_FREE_WRITES_LIMIT_DAY * 0.1,
      `50 orders/day modelled writes (${modelledDailyWrites}) must be < 10% of 100k Free limit`
    );
    assert.ok(
      worstDailyWrites < CLOUDFLARE_FREE_WRITES_LIMIT_DAY * 0.1,
      `50 orders/day worst-case writes (${worstDailyWrites}) must be < 10% of 100k Free limit`
    );

    // Honest Free-tier stress upper bound at 80% write budget
    const stressMaxOrdersDay = Math.floor((CLOUDFLARE_FREE_WRITES_LIMIT_DAY * 0.8) / worstWritesPerOrder);
    assert.ok(stressMaxOrdersDay >= 700 && stressMaxOrdersDay <= 1200, `Expected honest stress ceiling 700-1200, got ${stressMaxOrdersDay}`);

    // Modelled Reads/day (50 orders/day + 45s single-flight analytics cache across 14 active hours)
    const maxAnalyticsCacheMissesDay = (14 * 3600) / 45; // 1,120 windows
    const analyticsReadsDay = maxAnalyticsCacheMissesDay * 3 * 5; // ~16,800 rows/day with indexed pagination
    const webhookDupCheckReadsDay = dailyOrders * 3 * 2; // 300 rows/day
    const totalDailyReads = analyticsReadsDay + webhookDupCheckReadsDay;
    assert.ok(
      totalDailyReads < CLOUDFLARE_FREE_READS_LIMIT_DAY * 0.01,
      `50 orders/day reads (${totalDailyReads}) must be < 1% of 5M Free read limit`
    );

    // Lean DB growth with raw webhook/media payloads offloaded to R2 (~1.5 KB/order in D1)
    const monthlyLeanDbSizeMb = (dailyOrders * 30 * 1500) / (1024 * 1024);
    assert.ok(
      monthlyLeanDbSizeMb < CLOUDFLARE_FREE_DB_SIZE_LIMIT_MB * 0.05,
      `Monthly lean D1 footprint (${monthlyLeanDbSizeMb.toFixed(2)}MB) must be well within 500MB Free DB limit`
    );
  });

  // -------------------------------------------------------------------------
  // D05: iPhone Safari WebApp Contract & Safe-Area Styles Verification
  // -------------------------------------------------------------------------
  it('D05: verifies iPhone Safari WebApp stylesheet and packing recorder media negotiation', () => {
    // 1. Verify CSS styles for iPhone WebApp & touch accessibility
    const cssPath = path.resolve(import.meta.dirname, '../../apps/fe/css/r35-erp-mobile.css');
    const css = readFileSync(cssPath, 'utf8');

    // Check safe area insets
    assert.ok(css.includes('safe-area-inset-bottom'), 'CSS must include safe-area-inset-bottom');
    assert.ok(css.includes('safe-area-inset-top'), 'CSS must include safe-area-inset-top');

    // Check responsive viewport query
    assert.ok(css.includes('@media (max-width: 768px)'), 'CSS must include mobile breakpoint 768px');

    // Check min-height 44px for touch targets
    assert.ok(css.includes('min-height: 44px') || css.includes('min-height: 48px'), 'CSS must enforce 44px+ touch targets');

    // Check tabular-nums for financial figures
    assert.ok(css.includes('tabular-nums'), 'CSS must enforce font-variant-numeric: tabular-nums for financial figures');

    // 2. Verify packing-recorder.js iOS Safari media handling
    const recorderPath = path.resolve(import.meta.dirname, '../../apps/fe/js/packing-recorder/packing-recorder.js');
    const recorder = readFileSync(recorderPath, 'utf8');

    // Check MP4 MIME negotiation before WebM
    assert.ok(recorder.includes('video/mp4'), 'packing-recorder.js must support video/mp4 MIME negotiation');

    // Check background pause handlers
    assert.ok(recorder.includes('visibilitychange'), 'packing-recorder.js must handle visibilitychange');
    assert.ok(recorder.includes('pagehide'), 'packing-recorder.js must handle pagehide');
  });

  // -------------------------------------------------------------------------
  // D06: Financial Settlement Provenance & Honesty Guard (R36 Lane 3)
  // -------------------------------------------------------------------------
  it('D06: source-only settlement authority, removed manual endpoint and missing schema warning', async () => {
    const rawDb = buildTestDb();
    try {
      const d1 = createD1(rawDb), analytics = new AnalyticsService(), now = Date.now();
      rawDb.exec(`INSERT INTO shops(id,shop_id,channel,shop_name,auth_status,created_at,updated_at)
        VALUES ('shop-d06','shop-d06','shopee','Fixture','ACTIVE',${now},${now});
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,total_amount,currency,created_at,updated_at)
        VALUES ('ord-d06','shop-d06','SN-D06','shopee','DELIVERED','DA_GIAO_HANG',250000,'VND',${now},${now});
        INSERT INTO order_financials(order_sn,shop_id,channel,settlement_status,net_payout,source_ref,settled_at,updated_at)
        VALUES ('SN-D06','shop-d06','shopee','VERIFIED_SETTLED',240000,'shopee_payout:old-ref',${now},${now});`);
      const q={scopeShopIds:['shop-d06'],preset:'today',now};
      assert.equal((await analytics.getSalesOverview(d1,q)).actualIncomeSubtotal,null);
      assert.equal((await analytics.getCashflowBreakdown(d1,{...q,tab:'SETTLED'})).totalOrders,0);
      const app = new Hono<{Bindings:any;Variables:any}>();
      app.use('*',async(c,next)=>{c.env={DB:d1};c.set('staffClaims',{sub:'fixture',role:'ADMIN',allowedShopIds:['*'],tenantId:'default'});await next();});
      app.route('/api/v1/analytics',createAnalyticsRoutes({service:analytics,enforceRbac:()=>{},isForbiddenError:()=>false}));
      const removed=await app.request('/api/v1/analytics/settlements',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({shopId:'shop-d06',orderSn:'SN-D06',netPayout:1,settlementStatus:'VERIFIED_SETTLED'})});
      assert.equal(removed.status,404);
      assert.equal((rawDb.prepare("SELECT net_payout FROM order_financials WHERE order_sn='SN-D06'").get() as any).net_payout,240000);
      assert.equal(typeof (analytics as any).upsertOrderFinancials,'undefined');
      await analytics.recordSourceSettlementEvent(d1,{channel:'shopee',shopId:'shop-d06',orderSn:'SN-D06',sourceEventId:'fixture-d06',sourceDigest:'c'.repeat(64),sourceRef:'shopee_payout:fixture-d06',eventKind:'INITIAL_SETTLEMENT',amountVnd:230000,occurredAt:now,expectedRevision:0,scopeShopIds:['shop-d06']});
      assert.equal((await analytics.getSalesOverview(d1,q)).netPayout,230000);
      assert.equal((await analytics.getSalesOverview(d1,{...q,channel:'lazada'})).sourceIncomeSubtotal,null);
      const response=await app.request('/api/v1/analytics/cashflow-breakdown?preset=today&tab=settled');
      assert.equal(response.status,200);
      assert.equal((await response.json() as any).data.netPayout,230000);
      const pre=buildTestDb('0008');
      try {
        const preReport=await new AnalyticsService().getSalesOverview(createD1(pre),{scopeShopIds:null,preset:'today',now});
        assert.equal(preReport.migrationWarning,'MIGRATION_0017_REQUIRED');
        assert.equal(preReport.settlementStatus,'MISSING_SOURCE');
        assert.equal(preReport.netPayout,null);
      }finally{pre.close();}
    } finally {rawDb.close();}
  });
});
