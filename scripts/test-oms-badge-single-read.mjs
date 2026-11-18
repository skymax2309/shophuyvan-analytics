import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const baseline = process.argv.includes('--baseline')
// Optional isolated source root permits identical fixtures against a sealed Git archive.
const rootArg = process.argv.find(x => x.startsWith('--root='))
const root = rootArg ? rootArg.slice(7) : path.resolve(import.meta.dirname, '..')
const load = rel => import(pathToFileURL(path.join(root, 'apps/worker-api/src', rel)).href)
const { handleOrderWorkerRoutes, clearOmsBadgeCache } = await load('worker-router/order-routes.js')
const { ACTIVE_PENDING_OPERATIONAL_STATUSES, ACTIVE_PENDING_ORDER_WINDOW_DAYS, orderStatusParent, orderTypeFromStatus } = await load('core/orders/status-core.js')
const deps = { cleanText: value => String(value ?? '').replace(/\u00a0/g, ' ').trim(), ACTIVE_PENDING_OPERATIONAL_STATUSES, ACTIVE_PENDING_ORDER_WINDOW_DAYS, orderStatusParent, orderTypeFromStatus }
const db = new DatabaseSync(':memory:')
db.exec(`
 CREATE TABLE orders_v2 (order_id TEXT PRIMARY KEY, platform TEXT, shop TEXT, customer_name TEXT, order_date TEXT, created_at TEXT, order_type TEXT, oms_status TEXT, shipping_status TEXT, cancel_reason TEXT, shipping_carrier TEXT, tracking_number TEXT);
 CREATE INDEX idx_order_date ON orders_v2(order_date);
 CREATE INDEX idx_shop_platform_status ON orders_v2(shop,platform,oms_status);
 CREATE TABLE shops(shop_name TEXT, user_name TEXT, api_shop_id TEXT, platform TEXT, access_token TEXT);
 CREATE TABLE order_tracking_core(order_id TEXT, tracking_number TEXT);
 CREATE TABLE order_labels(order_id TEXT, storage_key TEXT, refreshed_at TEXT, error TEXT);
 CREATE TABLE return_complaint_cases(order_id TEXT, complaint_status TEXT);
 CREATE TABLE order_items(order_id TEXT,sku TEXT,product_name TEXT,variation_name TEXT,cost_real REAL);
 CREATE INDEX idx_items_order ON order_items(order_id);
 CREATE TABLE customer_risk_profiles(risk_key TEXT PRIMARY KEY,risk_level TEXT,return_count INTEGER,failed_delivery_count INTEGER,warning_event_count INTEGER);
 INSERT INTO shops VALUES ('S1','s1','11','shopee','fixture'),('S2','s2','22','lazada','');
 INSERT INTO order_tracking_core VALUES ('O2','TRK2');
 INSERT INTO order_labels VALUES ('O3','label/3','2026-01-01',''),('O4','label/4','2026-01-01','pending_retry');
 INSERT INTO return_complaint_cases VALUES ('O7','open'),('O7','new'),('O8','closed');
 INSERT INTO order_items VALUES ('O1','','Product','',0),('O2','SKU','Product','',0),('O3','SKU','Product','',10),('O4','','Thiếu chi tiết sản phẩm','',0);
 INSERT INTO customer_risk_profiles VALUES ('shopee|s1|name:buyer1','high',2,1,3);
`)
const today = new Date().toISOString().slice(0,10)
const old = '2000-01-01'
const rows = [
 ['O1','shopee','S1','buyer1',today,'normal','PENDING','READY_TO_SHIP','','SPX Express',''],
 ['O2','shopee','S1','buyer2',today,'normal','PENDING','READY_TO_SHIP','','SPX Express',''],
 ['O3','shopee','S1','buyer3',today,'normal','PENDING','READY_TO_SHIP','','SPX Express','TRK3'],
 ['O4','shopee','S1','buyer4',today,'normal','PENDING','LOGISTICS_PACKAGED','','SPX Instant','TRK4'],
 ['O5','lazada','S2','buyer5',old,'normal','PENDING','CONFIRMED','','LEX',''],
 ['O6','lazada','S2','buyer6',today,'normal','SHIPPING','SHIPPED','','LEX','LEX6'],
 ['O7','tiktok','S3','buyer7',today,'normal','RETURN','RETURNED','','J&T','JT7'],
 ['O8','tiktok','S3','buyer8',today,'normal','CANCELLED','CANCELLED','','J&T','JT8'],
 ['O9','shopee','S1','buyer9',today,'normal','COMPLETED','DELIVERED','','SPX','SPX9'],
 ['O10',null,'S4','buyer10',today,null,null,null,'','',''],
 ['O11','','S4','buyer11',today,'','','','','',''],
 ['O12','shopee','S1','buyer12',today,'legacy','PENDING','confirmed','','AhaMove',''],
 ['O13','offline','S4','buyer13',today,'normal','UNPAID','UNPAID','','',''],
 ['O14','lazada','S2','buyer14',old,'normal','PENDING','SHIPPED','','LEX',''],
 ['O15','offline','S4','buyer15',today,'legacy','CUSTOM','CUSTOM','','',''],
 ['O16','offline','S4','buyer16',today,'legacy','CUSTOM','UNKNOWN','','','']
]
const insert=db.prepare('INSERT INTO orders_v2 VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
for(const [id,platform,shop,buyer,date,type,oms,shipping,cancel,carrier,tracking] of rows) insert.run(id,platform,shop,buyer,date,date,type,oms,shipping,cancel,carrier,tracking)
let queries=[]
const env={DB:{prepare(sql){queries.push(sql);const stmt=db.prepare(sql);let vals=[];return {bind(...args){vals=args;return this},async all(){return {results:stmt.all(...vals)}},async first(){return stmt.get(...vals)||null}}}}}
const mainQueries = () => queries.filter(sql=>/FROM orders_v2 o WHERE/i.test(sql.replace(/\s+/g,' '))&&!/WHERE o\.order_id IN\s*\(/i.test(sql.replace(/\s+/g,' ')))
const hash = obj => createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.entries(obj).sort(([a],[b])=>a<b?-1:a>b?1:0)))).digest('hex')
async function request(params='',clear=true) {
 if(clear)clearOmsBadgeCache()
 queries=[]
 const url=new URL('https://worker.local/api/orders/badges'+(params?'?'+params:''))
 const res=await handleOrderWorkerRoutes(new Request(url),env,{}, {},url,deps)
 const body=await res.json()
 assert.equal(res.status,200)
 assert.ok(!body.error,body.error)
 return {body,cache:res.headers.get('X-OMS-Cache'),main:mainQueries().length,queryCount:queries.length}
}
const cases=[
 ['all',''], ['shopee','platform=shopee'], ['shop','shop=s2'],
 ['search','search=O2'],['search-empty','search=not-present'],
 ['date','from='+today+'&to='+today],['historic','from='+old+'&to='+old],
 ['carrier','carrier=LEX'],['express','express=1'],['unmapped','data_status=unmapped'],
 ['no-cost','data_status=no_cost'], ['risk','customer_risk=high'],
 ['combined','platform=shopee&shop=s1&search=O&data_status=no_cost']
]
// Full sorted response fingerprints captured from the actual pre-change committed router (85472ed6).
const expected = {
  "all": "730c8d644b79f1c79202e74a2a9f0cc77f06faf5cb6c28bccd847cafe2f1619b",
  "shopee": "0dc46b7c437105693f0abcd1d8514d05d993491192b40027f04b389f2b3ee7a5",
  "shop": "a52d14874944a7a31d7c2f63c9796a61ed82b743578cb55950e79e31b544fe31",
  "search": "4498b22a427cdbc101bb41494cbc6d700d127f2089211b9433b70d53dc89266b",
  "search-empty": "9349bedff0ff5387d6d61d1801d7bb61ffeee89154e74711b71c1029e495cd9c",
  "date": "56f6e79c63f7e79ac2773fa6098250a0979a7a317b1fb3c1f3eb086fef380734",
  "historic": "c434deb09a9ca81b0a472e901aab117365eef25707457e18eefae57fefcd84ee",
  "carrier": "a52d14874944a7a31d7c2f63c9796a61ed82b743578cb55950e79e31b544fe31",
  "express": "2f4bcafe60811392f30a1d8e13df569c2901608bc2c9a2a30327571b8ffb489a",
  "unmapped": "59886e2a3503190bb6f4018d149082326b13107f20e634a994e1fe63fbcbcad1",
  "no-cost": "4498b22a427cdbc101bb41494cbc6d700d127f2089211b9433b70d53dc89266b",
  "risk": "59886e2a3503190bb6f4018d149082326b13107f20e634a994e1fe63fbcbcad1",
  "combined": "4498b22a427cdbc101bb41494cbc6d700d127f2089211b9433b70d53dc89266b"
}
const results=[]
for(const [name,params] of cases){
 const value=await request(params)
 assert.equal(value.main,baseline?4:1,name+' filtered orders reads')
 assert.equal(value.cache,'miss')
 const digest=hash(value.body)
 if(!baseline)assert.equal(digest,expected[name],name+' full legacy response parity')
 results.push({name,sha256:digest,mainReads:value.main,queryCount:value.queryCount,all:value.body.ALL,normal:value.body.normal,pending:value.body.PENDING,shipping:value.body.SHIPPING,returned:value.body.RETURN,cancelled:value.body.CANCELLED})
}
const cold=await request('platform=shopee')
const warm=await request('platform=shopee',false)
assert.equal(warm.cache,'hit');assert.equal(warm.queryCount,0);assert.deepEqual(warm.body,cold.body)
const fresh=await request('platform=shopee&fresh=1',false)
assert.equal(fresh.cache,'miss');assert.deepEqual(fresh.body,cold.body)
db.prepare("UPDATE orders_v2 SET oms_status='COMPLETED',shipping_status='DELIVERED' WHERE order_id='O1'").run()
const after=await request('platform=shopee')
assert.equal(after.body.COMPLETED,cold.body.COMPLETED+1)
assert.equal(after.body.PENDING,cold.body.PENDING-1)
assert.equal(after.main,baseline?4:1)
db.close()
process.stdout.write(JSON.stringify({status:'PASS',baseline,results,counts:{total:cases.length+3,failed:0},cacheHit:true,cacheInvalidation:true})+'\n')
