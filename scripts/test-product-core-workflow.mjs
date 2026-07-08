import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeLine } from './test-output.mjs'

const root = resolve(import.meta.dirname, '..')
const read = relativePath => readFileSync(resolve(root, relativePath), 'utf8')

const appMigration = read('apps/worker-api/migrations/20260612_product_core_api_workflow.sql')
const docsMigration = read('docs/migrations/013_product_core_api_workflow.sql')
const schemaMigration = read('apps/worker-api/migrations/20260612_product_core_ai_schema.sql')
const autoflowMigration = read('apps/worker-api/migrations/20260701_product_dna_knowledge_autoflow.sql')
const docsAutoflowMigration = read('docs/migrations/016_product_dna_knowledge_autoflow.sql')
const groupingMigration = read('apps/worker-api/migrations/20260703_product_ai_knowledge_grouping.sql')
const docsGroupingMigration = read('docs/migrations/018_product_ai_knowledge_grouping.sql')
assert.equal(docsMigration, appMigration, 'docs migration must mirror app migration')
assert.equal(docsAutoflowMigration, autoflowMigration, 'docs autoflow migration must mirror app migration')
assert.equal(docsGroupingMigration, groupingMigration, 'docs grouping migration must mirror app migration')

for (const sql of [appMigration, docsMigration]) {
  const lower = sql.toLowerCase()
  assert.doesNotMatch(lower, /\bdrop\s+(table|index|column)\b/, 'workflow migration must not drop objects')
  assert.doesNotMatch(lower, /\bdelete\s+from\b/, 'workflow migration must not delete data')
  assert.match(lower, /add column model_key/, 'workflow migration must add model_key')
  assert.match(lower, /knowledge_review_required/, 'workflow migration must support knowledge_review_required')
  assert.match(lower, /approved_verbatim/, 'workflow migration must support approved_verbatim')
  assert.match(lower, /uq_product_visual_dna_sku_model_version/, 'workflow migration must enforce sku/model/version idempotency')
}

assert.match(schemaMigration.toLowerCase(), /dna_version text/, 'visual DNA version must be stored as dna-vN text')
const lowerAutoflow = autoflowMigration.toLowerCase()
assert.doesNotMatch(lowerAutoflow, /\bdrop\s+(table|index|column)\b/, 'autoflow migration must not drop objects')
assert.doesNotMatch(lowerAutoflow, /\bdelete\s+from\b/, 'autoflow migration must not delete data')
assert.match(lowerAutoflow, /source_visual_dna_id integer/, 'autoflow migration must add source_visual_dna_id to jobs')
assert.match(lowerAutoflow, /source_dna_version text/, 'autoflow migration must add source_dna_version to knowledge')
assert.match(lowerAutoflow, /is_stale integer not null default 0/, 'autoflow migration must add stale marker')
assert.match(lowerAutoflow, /create table if not exists product_dna_knowledge_sync_state/, 'autoflow migration must add dna knowledge sync state')
const lowerGrouping = groupingMigration.toLowerCase()
assert.match(lowerGrouping, /knowledge_group_key text default ''/, 'grouping migration must persist canonical product grouping columns')
assert.match(lowerGrouping, /idx_product_knowledge_grouping/, 'grouping migration must index Product Knowledge grouping lookups')

const route = read('apps/worker-api/src/routes/product-core/index.js')
for (const endpoint of [
  '/api/product-core/visual-dna/sync',
  '/api/product-core/visual-dna/backfill-knowledge',
  '/api/product-core/visual-dna/backfill-grounding',
  '/api/product-core/unmatched-candidates',
  '/visual-dna',
  '/events',
  '/api/product-core/knowledge',
  '/sources',
  'submit-review',
  'approve',
  'reject'
]) {
  assert(route.includes(endpoint), `route missing ${endpoint}`)
}
assert.match(route, /api\\\/product-core\\\/products\\\/\(\[\^\/\]\+\)\\\/visual-dna/, 'route missing visual DNA by SKU regex')
assert.match(route, /api\\\/product-core\\\/products\\\/\(\[\^\/\]\+\)\\\/knowledge/, 'route missing knowledge by SKU regex')
assert.match(route, /product_core_auth_required/, 'Product Core routes must reject unauthenticated requests')
assert.match(route, /PRODUCT_CORE_VISUAL_DNA_SYNC_TOKEN/, 'ImageFlow sync must use a dedicated service token')
assert.match(route, /getAdminUserFromRequest/, 'Product Knowledge UI writes must use admin auth')
assert.match(route, /searchParams\.get\('stale'\)/, 'knowledge routes must pass stale filter through to Product Core')
assert.match(route, /searchParams\.get\('canonical'\)/, 'knowledge routes must pass canonical view filter through to Product Core')
assert.match(route, /searchParams\.get\('q'\)/, 'knowledge routes must pass free-text query filter through to Product Core')
assert.match(route, /d1_capacity_blocked/, 'Product Core must map D1 capacity failures to a retryable fail-closed response')

const core = read('apps/worker-api/src/core/products/product-core-workflow.js')
const knowledgeQueryCore = read('apps/worker-api/src/core/products/product-knowledge-query-core.js')
const knowledgeInsertCore = read('apps/worker-api/src/core/products/product-core-knowledge-insert-core.js')
const aiJobCore = read('apps/worker-api/src/core/products/product-ai-job-core.js')
const fanoutCore = read('apps/worker-api/src/core/products/product-ai-job-fanout-core.js')
const bundleFactCore = read('apps/worker-api/src/core/products/product-knowledge-fact-core.js')
const bundleCore = read('apps/worker-api/src/core/products/product-core-visual-dna-bundle.js')
const visualDnaCore = read('apps/worker-api/src/core/products/product-core-visual-dna-core.js')
const eventCore = read('apps/worker-api/src/core/products/product-core-event-core.js')
const sourceCore = read('apps/worker-api/src/core/products/product-core-sources.js')
const unmatchedCore = read('apps/worker-api/src/core/products/product-core-unmatched.js')
const backfillCore = read('apps/worker-api/src/core/products/product-ai-job-backfill-core.js')
const groundingBackfillCore = read('apps/worker-api/src/core/products/visual-dna-grounding-backfill.js')
for (const token of [
  'dna_not_approved',
  'sku_model_conflict',
  'dna_version_content_conflict',
  'visual_dna_sync_idempotent',
  'knowledge_review_required',
  'knowledge_fanout_failed',
  'pending_review',
  'superseded',
  'approved_verbatim_type_not_supported',
  'source_dna_version',
  'is_stale',
  'knowledge_group_key',
  'knowledge_group_scope',
  'product_dna_knowledge_sync_state'
]) {
  assert(core.includes(token), `core workflow missing ${token}`)
}

assert.match(core, /normalizeDnaVersion/, 'Core workflow must normalize dna-vN versions from ImageFlow')
assert.match(fanoutCore, /fanOutKnowledgeJobsForDna/, 'Product AI fanout helper must own the DNA auto-fanout lane')
assert.match(core, /insertProductKnowledgeDraft/, 'Core workflow must route Product Knowledge inserts through the dedicated insert owner')
assert.match(knowledgeQueryCore, /LIKE \? ESCAPE/, 'Product Knowledge query must support loose SKU/model filtering')
assert.match(knowledgeQueryCore, /preferredCanonicalRow/, 'Product Knowledge canonical view must select the current row')
assert.doesNotMatch(core, /export async function listProductKnowledge/, 'Product Knowledge query must not live in the large workflow file')
assert.match(knowledgeInsertCore, /COALESCE\(MAX\(knowledge_version\), 0\) \+ 1/, 'knowledge insert core must allocate the next knowledge version from D1')
assert.match(knowledgeInsertCore, /UNIQUE constraint failed: product_knowledge\.product_key, product_knowledge\.locale, product_knowledge\.knowledge_version/, 'knowledge insert core must detect version-collision retries')
assert.match(knowledgeInsertCore, /collision_retries/, 'knowledge insert core must surface insert retry count for diagnostics')
assert.match(aiJobCore, /requeueExistingFailedJob/, 'Product AI job core must support retrying failed idempotent jobs')
assert.match(aiJobCore, /knowledge_group_key_required/, 'Product AI job core must fail-close when canonical grouping is unresolved')
assert.match(backfillCore, /listApprovedVisualDnaBackfillCandidates/, 'Backfill core must expose approved DNA candidate listing')
assert.match(backfillCore, /backfillApprovedVisualDnaKnowledge/, 'Backfill core must expose approved DNA backfill lane')
assert.match(backfillCore, /backfill_scope_required/, 'Backfill core must protect broad writeback behind explicit scope or confirm_all')
assert.match(backfillCore, /approved_dna_backfill/, 'Backfill core must tag Product AI jobs with approved_dna_backfill trigger reason')
assert.match(backfillCore, /sync_counts AS/, 'Backfill core must prefilter unsynced candidates before limit')
assert.match(backfillCore, /status <> 'failed'/, 'Backfill core must keep failed sync-state rows visible for recovery')
assert.match(groundingBackfillCore, /backfillVisualDnaGroundingAssets/, 'Grounding backfill core must expose a write lane')
assert.match(groundingBackfillCore, /listVisualDnaGroundingBackfillCandidates/, 'Grounding backfill core must expose preview lane')
assert.match(groundingBackfillCore, /grounding_backfill_scope_required/, 'Grounding backfill core must require explicit scope')
assert.match(groundingBackfillCore, /visual_dna_grounding_backfilled/, 'Grounding backfill core must append visual DNA audit events')
assert.match(groundingBackfillCore, /source_asset_fetch_failed|source_asset_fetch_upstream_failed/, 'Grounding backfill core must surface fetch failures explicitly')
assert.match(visualDnaCore, /approved_by && input\.approved_at \? 'approved'/, 'ImageFlow approved_by/approved_at payload must imply approved status')
assert.match(visualDnaCore, /reference_images/, 'ImageFlow reference_images must be preserved in visual DNA payload')
assert.match(core, /new Set\(\['installation', 'wiring_diagram', 'safety_warning'\]\)/, 'approved_verbatim must include safety_warning exact guidance')
assert.match(core, /bundle_contents/, 'Product Core workflow must support bundle_contents facts')
assert.match(core, /transitionKnowledge\(env, id, \['draft'\], 'pending_review'/, 'submit review must start from draft')
assert.match(core, /transitionKnowledge\(env, id, \['pending_review'\], 'approved'/, 'approve must start from pending_review')
assert.match(core, /transitionKnowledge\(env, id, \['pending_review'\], 'rejected'/, 'reject must start from pending_review')
assert.match(visualDnaCore, /normalizeDnaInput/, 'Visual DNA helpers must live in a dedicated core module')
assert.match(eventCore, /INSERT INTO product_knowledge_events/, 'Product Core event writer must live in dedicated event module')
assert.match(bundleFactCore, /included_items/, 'bundle fact helper must normalize included items')
assert.match(bundleFactCore, /excluded_items/, 'bundle fact helper must normalize excluded items')
assert.match(bundleFactCore, /operator_note/, 'bundle fact helper must normalize operator note')
assert.match(bundleCore, /syncApprovedVisualDnaBundle/, 'Visual DNA sync must support bundled Knowledge items')
assert.match(bundleCore, /knowledge_items/, 'Visual DNA bundle must accept knowledge_items from ImageFlow/input file')
assert.match(bundleCore, /product_knowledge_sources/, 'Visual DNA bundle must persist original and generated source assets')
assert.match(bundleCore, /original_wiring_image/, 'Original wiring images must be kept as source evidence')
assert.match(bundleCore, /ai_reference_diagram/, 'AI-redrawn diagrams must be marked as reference assets')
assert.match(bundleCore, /submitProductKnowledgeReview/, 'Approved bundled Knowledge must go through review state machine')
assert.match(bundleCore, /approveProductKnowledge/, 'Approved bundled Knowledge must use approve transition')
assert.match(bundleCore, /BUNDLE_TYPES = new Set\(\['usage', 'compatibility', 'installation', 'wiring_diagram', 'safety_warning', 'faq', 'troubleshooting'\]\)/, 'Visual DNA bundle sync must accept all Knowledge Hub types')
assert.match(bundleCore, /explicitTrue\(item\.approved_verbatim\)/, 'Visual DNA bundle sync must require explicit approved_verbatim true')
assert.doesNotMatch(bundleCore, /approved_verbatim:\s*item\.approved_verbatim\s*!==\s*false/, 'Visual DNA bundle sync must not fail open approved_verbatim')
assert.match(bundleCore, /knowledge_auto_publish_blocked/, 'Visual DNA bundle sync must audit blocked auto-publish attempts')
assert.match(route, /syncApprovedVisualDnaBundle/, 'Visual DNA sync route must call bundle-aware handler')
assert.match(route, /knowledgeSourcesMatch/, 'Product Knowledge route must expose source assets')
assert.match(route, /visualDnaGroundingIdFromPath/, 'Product Core route must keep grounding path parser guard')
assert.match(sourceCore, /product_knowledge_sources/, 'Product Knowledge source API must persist source rows')
assert.match(sourceCore, /source_uri_or_file_key_required/, 'Product Knowledge source API must require a URL or file key')
assert.match(sourceCore, /uploadProductKnowledgeSource/, 'Product Knowledge source API must support direct R2 upload')
assert.match(sourceCore, /MAX_SOURCE_FILE_BYTES\s*=\s*10\s*\*\s*1024\s*\*\s*1024/, 'Product Knowledge upload must enforce a 10MB limit')
assert.match(sourceCore, /image\/jpeg/, 'Product Knowledge upload must allow JPEG')
assert.match(sourceCore, /image\/png/, 'Product Knowledge upload must allow PNG')
assert.match(sourceCore, /image\/webp/, 'Product Knowledge upload must allow WebP')
assert.match(sourceCore, /application\/pdf/, 'Product Knowledge upload must allow PDF')
assert.match(sourceCore, /hasExpectedFileSignature/, 'Product Knowledge upload must verify file magic bytes')
assert.match(sourceCore, /product-knowledge\//, 'Product Knowledge upload must use a dedicated R2 prefix')
assert.match(sourceCore, /knowledge_source_uploaded/, 'Product Knowledge upload must append an audit event')
assert.match(sourceCore, /updateProductKnowledgeSourceStatus/, 'Product Knowledge source API must support review decisions')
assert.match(sourceCore, /knowledge_source_approved/, 'Product Knowledge source approval must append an audit event')
assert.match(sourceCore, /knowledge_source_rejected/, 'Product Knowledge source rejection must append an audit event')
assert.match(route, /request\.formData\(\)/, 'Product Knowledge upload route must parse multipart form data')
assert.match(route, /sources\\\/upload/, 'Product Knowledge route must expose direct source upload')
assert.match(route, /sources\\\/\(\\d\+\)/, 'Product Knowledge route must expose source status updates')
assert.match(unmatchedCore, /INSERT INTO unmatched_product_candidates/, 'unmatched Product Core writer must persist candidates')
assert.match(unmatchedCore, /candidate_hash = \? AND match_status = 'new'/, 'unmatched Product Core writer must dedupe open cases')
assert.match(unmatchedCore, /\.bind\(/, 'unmatched Product Core writer must use parameterized SQL')
assert.match(unmatchedCore, /listUnmatchedProductCandidates/, 'unmatched Product Core reader must expose review queue')
assert.match(unmatchedCore, /evidenceImageUrls/, 'unmatched Product Core reader must expose customer image URLs from evidence')
assert.match(route, /request\.method === 'GET'/, 'unmatched Product Core route must support a protected queue read')

const { listProductKnowledge } = await import(pathToFileURL(resolve(root, 'apps/worker-api/src/core/products/product-knowledge-query-core.js')).href)
const queryRows = [
  { id: 10, sku: 'REMOTEK242', internal_sku: 'REMOTE K102', model_key: 'K102', knowledge_type: 'installation', approval_status: 'draft', is_stale: 0, source_visual_dna_id: 77, source_dna_version: 'dna-v3', knowledge_group_key: 'remote-k102', content_text: 'Bản ImageFlow hiện hành cho K102', updated_at: '2026-07-07T11:00:00.000Z' },
  { id: 9, sku: 'REMOTEK242', internal_sku: 'REMOTE K102', model_key: 'K102', knowledge_type: 'installation', approval_status: 'draft', is_stale: 0, knowledge_group_key: 'remote-k102', content_text: 'Bản nháp cũ', updated_at: '2026-07-07T09:00:00.000Z' },
  { id: 8, sku: 'REMOTEK242', internal_sku: 'REMOTE K102', model_key: 'K102', knowledge_type: 'installation', approval_status: 'approved', is_stale: 1, knowledge_group_key: 'remote-k102', content_text: 'Bản approved đã stale', updated_at: '2026-07-07T10:00:00.000Z' },
  { id: 7, sku: 'REMOTEK242', internal_sku: 'REMOTE K102', model_key: 'K102', knowledge_type: 'installation', approval_status: 'approved', is_stale: 0, knowledge_group_key: 'remote-k102', content_text: 'Bản lắp đặt đang dùng cho K102', updated_at: '2026-07-07T08:00:00.000Z' },
  { id: 6, sku: 'REMOTEK242', internal_sku: 'REMOTE K102', model_key: 'K102', knowledge_type: 'troubleshooting', approval_status: 'approved', is_stale: 0, knowledge_group_key: 'remote-k102', content_text: 'Bản xử lý lỗi đang dùng cho K102', updated_at: '2026-07-07T08:00:00.000Z' },
  { id: 5, sku: 'OTHER', internal_sku: 'OTHER', model_key: 'OTHER', knowledge_type: 'installation', approval_status: 'approved', is_stale: 0, knowledge_group_key: 'other', content_text: 'Không liên quan', updated_at: '2026-07-07T08:00:00.000Z' }
]
queryRows.push({
  id: 15,
  sku: 'BOMACHQUATK242_PIN3A',
  internal_sku: 'BOMACHQUATK242_PIN3A',
  model_key: 'BOMACHQUATK242_PIN3A',
  knowledge_type: 'usage',
  approval_status: 'approved',
  is_stale: 0,
  source_visual_dna_id: 88,
  source_dna_version: 'dna-v1',
  knowledge_group_key: 'bomachquat-k242',
  title: 'C?ng d?ng b? m?ch qu?t K242',
  summary: 'B? m?ch K242 d?ng ?? ?i?u khi?n qu?t b?ng remote.',
  content_text: 'B? m?ch qu?t K242 d?ng ?? n?ng c?p ho?c thay th? m?ch ?i?u khi?n cho qu?t.',
  updated_at: '2026-07-07T12:00:00.000Z'
})
queryRows.push({
  id: 16,
  sku: 'BOMACHQUATK242_PIN3A',
  internal_sku: 'BOMACHQUATK242_PIN3A',
  model_key: 'BOMACHQUATK242_PIN3A',
  knowledge_type: 'faq',
  approval_status: 'approved',
  is_stale: 1,
  source_visual_dna_id: 88,
  source_dna_version: 'dna-v0',
  knowledge_group_key: 'bomachquat-k242',
  title: 'Bản cũ đã được thay thế',
  summary: 'Dòng cũ sạch chữ nhưng không còn là bản đang dùng.',
  content_text: 'Nội dung này đã được thay thế bởi bản ImageFlow mới hơn.',
  updated_at: '2026-07-07T10:00:00.000Z'
})
let capturedKnowledgeSql = ''
let capturedKnowledgeArgs = []
const queryDb = {
  prepare(sql) {
    const statement = {
      args: [],
      bind(...args) { statement.args = args; return statement },
      first: async () => null,
      run: async () => ({ success: true }),
      all: async () => {
        if (!/SELECT \* FROM product_knowledge/i.test(sql)) return { results: [] }
        capturedKnowledgeSql = sql
        capturedKnowledgeArgs = statement.args
        const needle = String(statement.args[0] || '').replace(/%/g, '').toLowerCase()
        const status = statement.args.find(arg => arg === 'approved' || arg === 'draft' || arg === 'pending_review')
        return {
          results: queryRows.filter(row => {
            const haystack = [row.sku, row.internal_sku, row.model_key, row.title, row.summary, row.content_text, row.search_text, row.knowledge_group_key].join(' ').toLowerCase()
            return (!needle || haystack.includes(needle)) && (!status || row.approval_status === status)
          })
        }
      }
    }
    return statement
  }
}
const k102CanonicalRows = await listProductKnowledge({ DB: queryDb }, { sku: 'K102', status: 'all', canonical: '1', limit: 20 })
assert.match(capturedKnowledgeSql, /COALESCE\(internal_sku, ''\) LIKE \? ESCAPE '\\'/, 'loose K102 filter must search internal_sku')
assert(capturedKnowledgeArgs.some(arg => arg === '%K102%'), 'loose K102 filter must bind a K102 LIKE pattern')
assert.deepEqual(k102CanonicalRows.map(row => row.id).sort((a, b) => a - b), [6, 10], 'canonical view must keep one current row per product/model/type')
assert(k102CanonicalRows.some(row => row.id === 10 && row.source_dna_version === 'dna-v3'), 'canonical view must prefer current ImageFlow/DNA rows over old approved rows')
const k102QueryRows = await listProductKnowledge({ DB: queryDb }, { q: 'K102', status: 'all', canonical: '1', limit: 20 })
assert(capturedKnowledgeArgs.some(arg => arg === '%K102%'), 'free-text query must bind a K102 LIKE pattern')
assert.deepEqual(k102QueryRows.map(row => row.id).sort((a, b) => a - b), [6, 10], 'free-text query must not fall back to the unfiltered knowledge list')
await listProductKnowledge({ DB: queryDb }, { sku: 'K102', status: 'all', canonical: '1', source: 'imageflow', limit: 20 })
assert.match(capturedKnowledgeSql, /source_visual_dna_id/, 'current ImageFlow view must filter by ImageFlow/DNA source markers')
const corruptK242Rows = await listProductKnowledge({ DB: queryDb }, { sku: 'BOMACHQUATK242', status: 'all', canonical: '1', source: 'imageflow', quality: 'needs_resync', limit: 20 })
assert.equal(corruptK242Rows.length, 1, 'corrupt K242 fixture should still be findable by SKU')
assert.equal(corruptK242Rows[0].text_quality_status, 'needs_resync', 'corrupt Product Knowledge must be marked for ImageFlow resync')
assert.doesNotMatch(corruptK242Rows[0].title, /C\?ng|d\?ng|qu\?t/, 'corrupt title must not be returned to the UI')
assert.doesNotMatch(corruptK242Rows[0].content_text, /m\?ch|n\?ng|khi\?n/, 'corrupt content must not be returned to the UI or Chat AI')
const usableK242Rows = await listProductKnowledge({ DB: queryDb }, { sku: 'BOMACHQUATK242', status: 'all', canonical: '1', source: 'imageflow', stale: '0', quality: 'usable', limit: 20 })
assert(!usableK242Rows.some(row => row.id === 15), 'default usable Product Knowledge list must hide rows that need ImageFlow resync')
const resyncK242Rows = await listProductKnowledge({ DB: queryDb }, { sku: 'BOMACHQUATK242', status: 'all', canonical: '1', source: 'imageflow', attention: 'needs_resync', limit: 20 })
assert.deepEqual(resyncK242Rows.map(row => row.id), [15], 'needs-resync filter must keep corrupt source rows available for cleanup')
const resyncAllK242Rows = await listProductKnowledge({ DB: queryDb }, { sku: 'BOMACHQUATK242', status: 'all', source: 'imageflow', attention: 'needs_resync', limit: 20 })
assert.deepEqual(resyncAllK242Rows.map(row => row.id), [15], 'needs-resync filter must not include clean stale historical rows')

const page = read('apps/fe/pages/product-knowledge.html')
assert(page.includes('Kho tri thức sản phẩm'), 'Product Knowledge page missing title')
assert(page.includes('Giữ nguyên văn'), 'Product Knowledge page missing verbatim operator label')
assert(page.includes('Ca chưa khớp'), 'Product Knowledge page missing unmatched candidate queue')
assert(page.includes('pkVisualLookupBtn'), 'Product Knowledge page missing independent Visual DNA lookup')
assert(page.includes('Ảnh hướng dẫn'), 'Product Knowledge page missing source asset editor')
assert(page.includes('Sơ đồ AI vẽ lại'), 'Product Knowledge page missing AI reference diagram option')
assert(page.includes('pkSourceFileInput'), 'Product Knowledge page missing direct file input')
assert(page.includes('pkSourcePreview'), 'Product Knowledge page missing selected-file preview')
assert(page.includes('pkSourceUploadBtn'), 'Product Knowledge page missing upload action')
assert(page.includes('pkBundleIncludedInput'), 'Product Knowledge page missing included bundle facts input')
assert(page.includes('pkBundleExcludedInput'), 'Product Knowledge page missing excluded bundle facts input')
assert(!page.includes('payload') && !page.includes('endpoint') && !page.includes('read-model'), 'Product Knowledge page must not expose technical words')

const ui = [
  read('apps/fe/js/product-knowledge/product-knowledge.js'),
  read('apps/fe/js/product-knowledge/product-knowledge-sources.js'),
  read('apps/fe/js/product-knowledge/product-knowledge-visuals.js')
].join('\n')
const bundleUi = read('apps/fe/js/product-knowledge/product-knowledge-bundle.js')
assert(ui.includes('/api/product-core/knowledge'), 'Product Knowledge UI must call knowledge API')
assert(/\.set\('canonical', '1'\)/.test(ui), 'Product Knowledge UI must default active rows to canonical view')
assert(/\.set\('quality', 'usable'\)/.test(ui), 'Product Knowledge UI default list must request usable ImageFlow rows only')
assert(/\.set\('attention', 'needs_resync'\)/.test(ui), 'Product Knowledge UI needs-resync filter must request cleanup rows')
assert(ui.includes('/api/product-core/products/'), 'Product Knowledge UI must call product scoped API')
assert(ui.includes('/api/product-core/unmatched-candidates'), 'Product Knowledge UI must call unmatched candidate queue API')
assert(ui.includes('/sources'), 'Product Knowledge UI must call source asset API')
assert(ui.includes('/sources/upload'), 'Product Knowledge UI must call direct source upload API')
assert(ui.includes('FormData'), 'Product Knowledge UI must upload multipart form data')
assert(ui.includes('10 * 1024 * 1024'), 'Product Knowledge UI must reject files larger than 10MB')
assert(ui.includes('image/jpeg'), 'Product Knowledge UI must validate image types before upload')
assert(bundleUi.includes('bundle_contents'), 'Product Knowledge UI must expose bundle_contents type handling')
assert(ui.includes('pkBundleIncludedInput'), 'Product Knowledge UI must read included bundle facts input')
assert(ui.includes('Đang xử lý...'), 'Product Knowledge UI must disable actions with loading text')
assert(!ui.includes('alert(') && !ui.includes('confirm('), 'Product Knowledge UI must not use native alert/confirm')

const { handleProductCore } = await import(pathToFileURL(resolve(root, 'apps/worker-api/src/routes/product-core/index.js')).href)
const fakeDb = {
  prepare() {
    return {
      bind() { return this },
      first: async () => null,
      all: async () => ({ results: [] }),
      run: async () => ({ success: true })
    }
  }
}
const testSyncCredential = 'local-fixture-sync-auth'
const testSyncAuthorization = ['Bearer', testSyncCredential].join(' ')
const groundingResponse = await handleProductCore(
  new Request('https://worker.local/api/product-core/visual-dna/67/grounding', {
    headers: { Authorization: testSyncAuthorization }
  }),
  {
    PRODUCT_CORE_VISUAL_DNA_SYNC_TOKEN: testSyncCredential,
    DB: fakeDb
  },
  {},
  async () => null
)
assert.equal(groundingResponse.status, 404, 'Grounding route should resolve to handler before DB lookup')
assert.deepEqual(
  await groundingResponse.json(),
  { ok: false, error: 'visual_dna_not_found' },
  'Grounding route should not fall through to endpoint_not_supported'
)

const d1FullDb = {
  prepare() {
    throw new Error('D1_ERROR: database or disk is full')
  }
}
const capacityResponse = await handleProductCore(
  new Request('https://worker.local/api/product-core/visual-dna/sync', {
    method: 'POST',
    headers: {
      Authorization: testSyncAuthorization,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      sku: 'CAPACITY-SKU',
      model_key: 'default',
      dna_version: 'dna-v1',
      approved_by: 'imageflow',
      approved_at: '2026-07-04T00:00:00.000Z',
      visual_dna: { product_name: 'Capacity test' }
    })
  }),
  {
    PRODUCT_CORE_VISUAL_DNA_SYNC_TOKEN: testSyncCredential,
    DB: d1FullDb
  },
  {},
  async () => null
)
const capacityBody = await capacityResponse.json()
assert.equal(capacityResponse.status, 503, 'D1 capacity should block Product Core writes with 503')
assert.equal(capacityBody.error, 'd1_capacity_blocked')
assert.equal(capacityBody.error_code, 'd1_capacity_blocked')
assert.equal(capacityBody.retryable, true)

writeLine('Product Core workflow smoke passed')
