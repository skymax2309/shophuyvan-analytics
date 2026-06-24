import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writeLine } from './test-output.mjs'

const root = resolve(import.meta.dirname, '..')
const read = relativePath => readFileSync(resolve(root, relativePath), 'utf8')

const appMigration = read('apps/worker-api/migrations/20260612_product_core_api_workflow.sql')
const docsMigration = read('docs/migrations/013_product_core_api_workflow.sql')
const schemaMigration = read('apps/worker-api/migrations/20260612_product_core_ai_schema.sql')
assert.equal(docsMigration, appMigration, 'docs migration must mirror app migration')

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

const route = read('apps/worker-api/src/routes/product-core/index.js')
for (const endpoint of [
  '/api/product-core/visual-dna/sync',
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

const core = read('apps/worker-api/src/core/products/product-core-workflow.js')
const bundleFactCore = read('apps/worker-api/src/core/products/product-knowledge-fact-core.js')
const bundleCore = read('apps/worker-api/src/core/products/product-core-visual-dna-bundle.js')
const sourceCore = read('apps/worker-api/src/core/products/product-core-sources.js')
const unmatchedCore = read('apps/worker-api/src/core/products/product-core-unmatched.js')
for (const token of [
  'dna_not_approved',
  'sku_model_conflict',
  'dna_version_content_conflict',
  'visual_dna_sync_idempotent',
  'knowledge_review_required',
  'pending_review',
  'superseded',
  'approved_verbatim_type_not_supported'
]) {
  assert(core.includes(token), `core workflow missing ${token}`)
}

assert.match(core, /normalizeDnaVersion/, 'Core workflow must normalize dna-vN versions from ImageFlow')
assert.match(core, /approved_by && input\.approved_at \? 'approved'/, 'ImageFlow approved_by/approved_at payload must imply approved status')
assert.match(core, /reference_images/, 'ImageFlow reference_images must be preserved in visual DNA payload')
assert.match(core, /new Set\(\['installation', 'wiring_diagram'\]\)/, 'approved_verbatim must be limited to installation and wiring_diagram')
assert.match(core, /bundle_contents/, 'Product Core workflow must support bundle_contents facts')
assert.match(core, /transitionKnowledge\(env, id, \['draft'\], 'pending_review'/, 'submit review must start from draft')
assert.match(core, /transitionKnowledge\(env, id, \['pending_review'\], 'approved'/, 'approve must start from pending_review')
assert.match(core, /transitionKnowledge\(env, id, \['pending_review'\], 'rejected'/, 'reject must start from pending_review')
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
assert.match(bundleCore, /BUNDLE_TYPES = new Set\(\['installation', 'wiring_diagram'\]\)/, 'Bundled approved-verbatim Knowledge must be limited to installation/wiring diagrams')
assert.match(route, /syncApprovedVisualDnaBundle/, 'Visual DNA sync route must call bundle-aware handler')
assert.match(route, /knowledgeSourcesMatch/, 'Product Knowledge route must expose source assets')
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

const ui = read('apps/fe/js/product-knowledge/product-knowledge.js')
assert(ui.includes('/api/product-core/knowledge'), 'Product Knowledge UI must call knowledge API')
assert(ui.includes('/api/product-core/products/'), 'Product Knowledge UI must call product scoped API')
assert(ui.includes('/api/product-core/unmatched-candidates'), 'Product Knowledge UI must call unmatched candidate queue API')
assert(ui.includes('/sources'), 'Product Knowledge UI must call source asset API')
assert(ui.includes('/sources/upload'), 'Product Knowledge UI must call direct source upload API')
assert(ui.includes('FormData'), 'Product Knowledge UI must upload multipart form data')
assert(ui.includes('10 * 1024 * 1024'), 'Product Knowledge UI must reject files larger than 10MB')
assert(ui.includes('image/jpeg'), 'Product Knowledge UI must validate image types before upload')
assert(ui.includes('bundle_contents'), 'Product Knowledge UI must expose bundle_contents type handling')
assert(ui.includes('pkBundleIncludedInput'), 'Product Knowledge UI must read included bundle facts input')
assert(ui.includes('Đang xử lý...'), 'Product Knowledge UI must disable actions with loading text')
assert(!ui.includes('alert(') && !ui.includes('confirm('), 'Product Knowledge UI must not use native alert/confirm')

writeLine('Product Core workflow smoke passed')
