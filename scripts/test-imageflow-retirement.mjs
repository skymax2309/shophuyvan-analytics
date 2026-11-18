import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { handleProductCore } from '../apps/worker-api/src/routes/product-core/index.js'

const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const read = file => readFileSync(resolve(root, file), 'utf8')
const workerRoute = read('apps/worker-api/src/routes/product-core/index.js')
const chatCore = read('apps/chat-worker-api/src/core/product-context-core.js')
const ui = read('apps/fe/js/product-knowledge/product-knowledge.js')
const statusUi = read('apps/fe/js/product-knowledge/product-knowledge-status.js')
const page = read('apps/fe/pages/product-knowledge.html')
const authGuard = read('apps/fe/js/auth/auth-guard.js')
const oldUiVariants = [
  'apps/fe/pages/product-knowledge-20260707.html',
  'apps/fe/js/features/chat-ai-playground/chat-ai-playground-20260707.js',
  'apps/fe/js/features/chat-ai-playground/chat-ai-playground-reasons-20260707.js'
]
const workflow = read('apps/worker-api/src/core/products/product-core-workflow.js')
const bundle = read('apps/worker-api/src/core/products/product-core-visual-dna-bundle.js')
const migration = read('apps/worker-api/migrations/20260612_product_core_ai_schema.sql')

let tests = 0
function check(label, fn) { fn(); tests++; process.stdout.write('PASS ' + label + '\n') }
async function authResponse(env, token) {
  const headers = token ? { 'X-API-Key': token } : {}
  return handleProductCore(new Request('https://staging.invalid/api/product-core/retirement-auth-probe', {headers}),env,{},async()=>null)
}
check('Product Core no longer references retired service credential alias',()=>assert.doesNotMatch(workerRoute, /IMAGEFLOW_PRODUCT_CORE_SYNC_TOKEN|imageflow_sync/))
check('Chat context no longer accepts retired credential alias',()=>assert.doesNotMatch(chatCore,/IMAGEFLOW_PRODUCT_CORE_SYNC_TOKEN/))
check('canonical Product Core credentials preserved',()=>{
  assert.match(workerRoute,/PRODUCT_CORE_API_TOKEN/)
  assert.match(workerRoute,/PRODUCT_CORE_VISUAL_DNA_SYNC_TOKEN/)
})
for(const file of [page]) check('Canonical Product Knowledge page not linked to external runtime',()=>{
  assert.doesNotMatch(file,/pkOpenImageFlowBtn|127\.0\.0\.1:7096|Mở ImageFlow/)
  assert.match(file,/pkProductKnowledgeStatus/)
})
for (const oldPath of oldUiVariants) check('Legacy dated UI removed: ' + oldPath, () =>
  assert.equal(existsSync(resolve(root, oldPath)), false))
check('Legacy duplicate removed from authorization route map', () =>
  assert.doesNotMatch(authGuard, /'product-knowledge-20260707\.html'\s*:/))
check('active UI uses Product Core read model without legacy source filter',()=>{
  assert.match(ui,/api\/product-core\/knowledge/)
  assert.doesNotMatch(ui,/SHV_IMAGEFLOW_URL|127\.0\.0\.1:7096|imageflowLink|openImageFlowForCurrent|p\.set\('source', 'imageflow'\)/)
  assert.match(ui,/p\.set\('canonical', '1'\)/)
})
check('Product Core status UI uses internal labeling only',()=>{
  assert.doesNotMatch(statusUi, /ImageFlow/)
  assert.match(statusUi,/setProductKnowledgeStatus/)
  assert.match(ui,/setProductKnowledgeStatus/)
})
check('new Product Core events no longer claim external ImageFlow provenance',()=>{
  assert.doesNotMatch(workflow,/source: 'imageflow'/)
  assert.doesNotMatch(bundle,/source: 'imageflow'/)
  assert.match(workflow,/source: 'product_core'/)
})
check('legacy historical DNA columns retained (no destructive schema migration)',()=>{
  assert.match(migration,/imageflow_dna_id TEXT/)
  assert.match(migration,/imageflow_run_id TEXT/)
})
let response = await authResponse({IMAGEFLOW_PRODUCT_CORE_SYNC_TOKEN:'retired-only-token'},'retired-only-token')
assert.equal(response.status,403,'retired credential must be rejected even when supplied')
tests++;process.stdout.write('PASS retired credential rejected at real Product Core route (HTTP 403)\n')
response=await authResponse({PRODUCT_CORE_API_TOKEN:'canonical-token'},'canonical-token')
assert.equal(response.status,404,'canonical credential must be accepted then reach unknown route (HTTP 404)')
tests++;process.stdout.write('PASS canonical credential still accepted by Product Core auth (HTTP 404 after auth)\n')
response=await authResponse({PRODUCT_CORE_VISUAL_DNA_SYNC_TOKEN:'dna-service-token'},'dna-service-token')
assert.equal(response.status,404,'dedicated Product Core credential must remain valid')
tests++;process.stdout.write('PASS dedicated Product Core credential preserved (HTTP 404 after auth)\n')
response=await authResponse({IMAGEFLOW_PRODUCT_CORE_SYNC_TOKEN:'retired-only-token'})
assert.equal(response.status,401,'anonymous request must remain denied')
tests++;process.stdout.write('PASS anonymous Product Core access denied (HTTP 401)\n')
process.stdout.write('IMAGEFLOW_RUNTIME_RETIREMENT_TESTS_PASS=' + tests + '\n')
