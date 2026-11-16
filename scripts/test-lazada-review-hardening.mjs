// GPT-6 independent follow-up to Muse E2E (LOCAL_ONLY). No network or credentials.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {
  computeLazadaFixtureSignature,
  extractLazadaSellerIds,
  verifyLazadaWebhook
} from '../apps/worker-api/src/core/marketplace/lazada-webhook-verifier.js'
import {
  isSourceTimestampAdvanced,
  isOrderRowChanged,
  loadExistingWorkflowRows
} from '../apps/worker-api/src/routes/orders/status-only-import.js'

const APP_KEY = '135731'
const FIXTURE_KEY = 'REVIEW_LOCAL_TEST_ONLY'
const SHOP = { shop_name:'shop-gamma', user_name:'shop-gamma', api_shop_id:'2001', api_partner_id:'111111' }
const seen = []
function pass(name,condition) { assert.ok(condition,name); seen.push(name) }
const requestWith = signature => ({ headers:{ get: name => name.toLowerCase() === 'authorization' ? signature : null } })
const env = { LAZADA_APP_KEY: APP_KEY, LAZADA_WEBHOOK_TEST_FIXTURE_KEY: FIXTURE_KEY }
async function verifyPayload(data) {
  const bodyText = JSON.stringify({ timestamp: Date.now(), ...data })
  const signature = await computeLazadaFixtureSignature({ fixtureKey:FIXTURE_KEY, appKey: APP_KEY, bodyText })
  return verifyLazadaWebhook(requestWith(signature),env,bodyText,JSON.parse(bodyText),SHOP)
}
pass('all candidate seller list IDs are extracted (not only first)',
  JSON.stringify(extractLazadaSellerIds({data:{sellerIdList:['2001','9999']}}))===JSON.stringify(['2001','9999']))
let result=await verifyPayload({ seller_id:'2001', data:{seller_id:'9999',order_id:'FOREIGN-1'} })
pass('body contains valid seller plus foreign data seller is blocked',result.verified===false&&result.reason==='shop_mismatch')
result=await verifyPayload({data:{sellerIdList:['2001','9999'],order_id:'FOREIGN-2'}})
pass('multi-shop seller list containing foreign member blocked',result.verified===false&&result.reason==='shop_mismatch')
result=await verifyPayload({seller_id:'111111',data:{order_id:'APP-PARTNER-ID'}})
pass('common API partner id cannot impersonate shop seller',result.verified===false&&result.reason==='shop_mismatch')
result=await verifyPayload({seller_id:'2001',data:{sellerIdList:['2001','2001'],order_id:'VALID'}})
pass('all seller ids match canonical shop accepts local signed fixture',result.verified===true&&result.contract==='fixture_test_only')
result=await verifyPayload({seller_id:'2001',data:{order_id:'VALID-2'}})
pass('single canonical shop id remains valid',result.verified===true)

const older='2026-11-15 10:00:00'
const newer='2026-11-15 10:05:00'
pass('newer source timestamp is advanced',isSourceTimestampAdvanced(older,newer)===true)
pass('unchanged source timestamp is not advanced',isSourceTimestampAdvanced(newer,newer)===false)
pass('older source timestamp is not advanced',isSourceTimestampAdvanced(newer,older)===false)
pass('missing incoming version does not induce write',isSourceTimestampAdvanced(older,'')===false)
pass('newly supplied source revision is advanced',isSourceTimestampAdvanced('',newer)===true)
pass('same instant with a timezone-rendering difference is not advanced',
  isSourceTimestampAdvanced('2026-11-15 10:00:00','2026-11-15T03:00:00Z')===false)
pass('malformed incoming timestamp cannot create endless writes',isSourceTimestampAdvanced(older,'??')===false)
pass('malformed first revision cannot create a false persistence write',isSourceTimestampAdvanced('', '??')===false)
pass('a well-formed revision repairs a corrupt stored timestamp once',isSourceTimestampAdvanced('garbled',newer)===true)

const fields=[
  'oms_status','shipping_status','order_type','tracking_number','shipping_carrier',
  'revenue','raw_revenue','cost_invoice','cost_real','fee','profit_invoice','profit_real',
  'tax_flat','tax_income','fee_platform','fee_payment','fee_affiliate','fee_ads',
  'fee_piship','fee_service','fee_packaging','fee_operation','fee_labor',
  'return_fee','discount_shop','discount_shopee','discount_combo','shipping_return_fee',
  'customer_name','buyer_id','buyer_username','payment_method','payment_time',
  'customer_note','cancel_reason','source_updated_at','last_status_sync_at'
]
const db=new DatabaseSync(':memory:')
try{
  db.exec('CREATE TABLE orders_v2 (order_id TEXT PRIMARY KEY,'+ fields.map(name => name+' TEXT').join(',')+')')
  db.prepare('INSERT INTO orders_v2(order_id,oms_status,shipping_status,order_type,source_updated_at) VALUES (?,?,?,?,?)')
    .run('REVIEW-LZ-1','PENDING','READY_TO_SHIP','normal',older)
  const fakeD1={ DB:{ prepare(sql){ return { bind(...params){ return { async all(){return {results:db.prepare(sql).all(...params)}} } } } } } }
  const loaded=await loadExistingWorkflowRows(fakeD1,[{order_id:'REVIEW-LZ-1'}])
  const existing=loaded.get('REVIEW-LZ-1')
  pass('real SQLite workflow SELECT includes stored source revision',existing?.source_updated_at===older)
  const workflow={oms:'PENDING',shipping:'READY_TO_SHIP'}
  const incoming={order_id:'REVIEW-LZ-1',oms_status:'PENDING',shipping_status:'READY_TO_SHIP',order_type:'normal',source_updated_at:newer}
  pass('full import version-only change is persisted once',
    isOrderRowChanged(existing,incoming,false,workflow,'','','normal')===true)
  pass('status-only does not overwrite source revision',
    isOrderRowChanged(existing,incoming,true,workflow,'','','normal')===false)
  db.prepare('UPDATE orders_v2 SET source_updated_at=? WHERE order_id=?').run(newer,'REVIEW-LZ-1')
  const next=(await loadExistingWorkflowRows(fakeD1,[{order_id:'REVIEW-LZ-1'}])).get('REVIEW-LZ-1')
  pass('after source revision persistence exact retry no longer imports',
    isOrderRowChanged(next,incoming,false,workflow,'','','normal')===false)
  pass('older source revision after persistence never causes phantom import',
    isOrderRowChanged(next,{...incoming,source_updated_at:older},false,workflow,'','','normal')===false)
}finally{db.close()}
process.stdout.write(JSON.stringify({status:'PASS',checks:seen.length,names:seen})+'\n')
