import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  buildGroundingAuditSnapshot,
  buildProductAiJobSemanticIdempotencyKey,
  isPlaceholderText,
  knowledgeDraftLooksPlaceholder,
  validGeneratedResult,
} from '../apps/worker-api/src/core/products/product-ai-job-payload.js'
import { buildProductAiJobMonitorReport } from '../apps/worker-api/src/core/products/product-ai-job-monitor.js'
import {
  exactReferenceAllowlistConfig,
  validateVisualDnaGrounding,
  visualDnaGrounding
} from '../apps/worker-api/src/core/products/visual-dna-grounding.js'
import {
  inferImageDescriptorFromBytes
} from '../apps/worker-api/src/core/products/visual-dna-grounding-backfill.js'
import { writeLine } from './test-output.mjs'

const root = resolve(import.meta.dirname, '..')
const read = relativePath => readFileSync(resolve(root, relativePath), 'utf8')

const appMigration = read('apps/worker-api/migrations/20260613_product_core_ai_jobs.sql')
const docsMigration = read('docs/migrations/014_product_core_ai_jobs.sql')
const autoflowMigration = read('apps/worker-api/migrations/20260701_product_dna_knowledge_autoflow.sql')
const docsAutoflowMigration = read('docs/migrations/016_product_dna_knowledge_autoflow.sql')
const semanticIdempotencyMigration = read('apps/worker-api/migrations/20260702_product_ai_job_semantic_idempotency.sql')
const docsSemanticIdempotencyMigration = read('docs/migrations/017_product_ai_job_semantic_idempotency.sql')
const groupingMigration = read('apps/worker-api/migrations/20260703_product_ai_knowledge_grouping.sql')
const docsGroupingMigration = read('docs/migrations/018_product_ai_knowledge_grouping.sql')
assert.equal(docsMigration, appMigration, 'docs migration must mirror app migration')
assert.equal(docsAutoflowMigration, autoflowMigration, 'docs autoflow migration must mirror app migration')
assert.equal(docsSemanticIdempotencyMigration, semanticIdempotencyMigration, 'docs semantic idempotency migration must mirror app migration')
assert.equal(docsGroupingMigration, groupingMigration, 'docs grouping migration must mirror app migration')

const lowerSql = appMigration.toLowerCase()
assert.match(lowerSql, /create table if not exists product_ai_jobs/, 'migration must create Product Core AI jobs')
assert.match(lowerSql, /idempotency_key text not null unique/, 'jobs must be idempotent')
assert.match(lowerSql, /lease_token text/, 'runner claims must use a lease token')
assert.match(lowerSql, /lease_expires_at text/, 'runner claims must expire')
assert.match(lowerSql, /max_attempts integer not null default 3/, 'jobs must have a retry ceiling')
assert.match(lowerSql, /idx_product_ai_jobs_claim/, 'claim query needs an index')
assert.doesNotMatch(lowerSql, /\bdrop\s+(table|index|column)\b|\bdelete\s+from\b|\btruncate\b/, 'migration must be additive')
const lowerAutoflow = autoflowMigration.toLowerCase()
assert.match(lowerAutoflow, /source_visual_dna_id integer/, 'autoflow migration must add job dna lineage')
assert.match(lowerAutoflow, /dna_version text/, 'autoflow migration must store dna version on jobs')
assert.match(lowerAutoflow, /product_dna_knowledge_sync_state/, 'autoflow migration must add sync state table')
const lowerSemanticIdempotency = semanticIdempotencyMigration.toLowerCase()
assert.match(lowerSemanticIdempotency, /alter table product_ai_jobs add column semantic_idempotency_key text default ''/, 'semantic idempotency migration must add semantic key column')
assert.match(lowerSemanticIdempotency, /create unique index if not exists uq_product_ai_jobs_semantic_active/, 'semantic idempotency migration must add active-only unique index')
assert.match(lowerSemanticIdempotency, /status in \('queued', 'running', 'completing'\)/, 'semantic idempotency migration must scope dedupe to active jobs only')
const lowerGrouping = groupingMigration.toLowerCase()
assert.match(lowerGrouping, /alter table product_visual_dna add column knowledge_group_key text default ''/, 'grouping migration must persist canonical grouping on visual DNA')
assert.match(lowerGrouping, /alter table product_ai_jobs add column knowledge_group_key text default ''/, 'grouping migration must persist canonical grouping on AI jobs')
assert.match(lowerGrouping, /alter table product_knowledge add column knowledge_group_key text default ''/, 'grouping migration must persist canonical grouping on Product Knowledge')
assert.match(lowerGrouping, /idx_product_dna_knowledge_sync_state_grouping/, 'grouping migration must index sync-state grouping lookups')

const route = read('apps/worker-api/src/routes/product-core/index.js')
for (const endpoint of [
  '/api/product-core/ai-jobs',
  '/api/product-core/ai-jobs/claim',
  '/api/product-core/ai-jobs/monitor',
  '/api/product-core/visual-dna/backfill-knowledge',
  '/api/product-core/visual-dna/backfill-grounding'
]) {
  assert(route.includes(endpoint), `route missing ${endpoint}`)
}
assert(route.includes('/api/product-core/visual-dna/') && route.includes('/grounding'), 'route missing visual DNA grounding re-check endpoint')
assert.match(route, /\(heartbeat\|complete\)/, 'route missing heartbeat/complete actions')
assert.match(route, /runner_service_auth_required/, 'claim/heartbeat/complete must reject browser users')

const core = read('apps/worker-api/src/core/products/product-ai-job-core.js')
const payloadCore = read('apps/worker-api/src/core/products/product-ai-job-payload.js')
const contextCore = read('apps/worker-api/src/core/products/product-ai-job-context.js')
const auditCore = read('apps/worker-api/src/core/products/product-ai-job-audit.js')
const dnaSyncCore = read('apps/worker-api/src/core/products/product-ai-job-dna-sync-core.js')
const backfillCore = read('apps/worker-api/src/core/products/product-ai-job-backfill-core.js')
const fanoutCore = read('apps/worker-api/src/core/products/product-ai-job-fanout-core.js')
const groundingBackfillCore = read('apps/worker-api/src/core/products/visual-dna-grounding-backfill.js')
const monitorCore = read('apps/worker-api/src/core/products/product-ai-job-monitor.js')
const chatProductContext = read('apps/chat-worker-api/src/core/product-context-core.js')
const providerRegistry = read('apps/worker-api/src/core/products/product-ai-provider-registry.js')
for (const token of [
  'product_knowledge_draft',
  'idempotency_key',
  'lease_expires_at',
  'lease_owner',
  'next_retry_at',
  'createProductKnowledge',
  "approval_status: 'draft'",
  'source_visual_dna_id',
  'source_dna_version',
  'knowledge_group_key',
  'knowledge_group_scope',
  'grounding_dry_run_summary',
  'grounding_audit',
  'semantic_idempotency_key',
  'knowledge_group_key_required'
]) {
  assert(core.includes(token), `Product AI job core missing ${token}`)
}
assert.match(fanoutCore, /fanOutKnowledgeJobsForDna/, 'fanout helper must own the DNA auto-fanout lane')
assert.match(fanoutCore, /if \(options\.knowledge_review_required\)/, 'DNA fan-out must only stale previous knowledge when important parts changed')
assert.match(dnaSyncCore, /AUTO_FANOUT_KNOWLEDGE_TYPES/, 'DNA sync helper must own the auto fan-out type list')
assert.match(dnaSyncCore, /product-ai:dna-fanout/, 'DNA sync helper must own the dna fan-out idempotency key format')
assert.match(dnaSyncCore, /canceled_stale/, 'DNA sync helper must cancel stale queued or running jobs')
assert.match(dnaSyncCore, /knowledge_stale_marked/, 'DNA sync helper must mark stale knowledge when a new version arrives')
assert.match(dnaSyncCore, /approval_status IN \('draft', 'pending_review', 'approved'\)/, 'DNA sync helper must stale approved knowledge when important parts change')
assert.match(backfillCore, /product_visual_dna AS visual/, 'Backfill core must scan approved visual DNA rows')
assert.match(backfillCore, /sync_counts AS/, 'Backfill core must aggregate sync-state counts before applying limit')
assert.match(backfillCore, /COALESCE\(sync_counts\.synced_types, 0\) < \$\{AUTO_FANOUT_KNOWLEDGE_TYPES\.length\}/, 'Backfill core must apply limit to unsynced latest DNA rows')
assert.match(backfillCore, /status <> 'failed'/, 'Backfill core must treat failed sync-state rows as still missing')
assert.match(backfillCore, /knowledgeDraftLooksPlaceholder/, 'Backfill core must treat placeholder drafts as missing for requeue')
assert.match(backfillCore, /confirm_all/, 'Backfill core must require explicit confirm_all for broad production writeback')
assert.match(backfillCore, /missing_types/, 'Backfill core must report which auto-owned knowledge types are still missing')
assert.match(groundingBackfillCore, /listVisualDnaGroundingBackfillCandidates/, 'Grounding backfill core must expose candidate listing')
assert.match(groundingBackfillCore, /backfillVisualDnaGroundingAssets/, 'Grounding backfill core must expose execute lane')
assert.match(groundingBackfillCore, /grounding_backfill_scope_required/, 'Grounding backfill core must require explicit scope')
assert.match(groundingBackfillCore, /visual_dna_grounding_backfilled/, 'Grounding backfill core must append Product Core audit events')
assert.match(groundingBackfillCore, /inferImageDescriptorFromBytes/, 'Grounding backfill core must infer image descriptors from bytes')
assert.match(contextCore, /product_context_fallback/, 'AI job source context must allow visual-DNA fallback when Product Master rows are missing')
assert.match(contextCore, /fallback_visual_dna_only/, 'AI job source context must tag fallback Product context from Visual DNA')
assert.match(contextCore, /liveGroundingForJob/, 'Product AI job context must expose live grounding re-check helper for claim-time gate')
assert.match(fanoutCore, /failed = 0/, 'DNA fan-out summary must count failed child job creations')
assert.match(payloadCore, /discoverProductAiProviders\(\)/, 'Product Core AI jobs must discover provider defaults from registry')
assert.match(providerRegistry, /id: 'gemini'/, 'provider manifest must preserve Gemini-first default')
assert.match(payloadCore, /buildProductAiJobSemanticIdempotencyKey/, 'payload helper must own semantic idempotency key builder')
assert.match(payloadCore, /buildGroundingAuditSnapshot/, 'payload helper must own redacted grounding audit snapshot builder')
assert.match(monitorCore, /buildProductAiJobMonitorReport/, 'monitor helper must own Product AI alert report builder')
assert.match(monitorCore, /failed_dna_superseded/, 'monitor helper must track failed_dna_superseded')
assert.match(monitorCore, /failed_dna_revoked/, 'monitor helper must track failed_dna_revoked')
assert.match(monitorCore, /failed_hash_mismatch/, 'monitor helper must track failed_hash_mismatch')
assert.match(core, /uq_product_ai_jobs_semantic_active/, 'AI job core must create the active-only semantic idempotency index')
assert.match(fanoutCore, /retry_failed: true/, 'DNA fan-out must allow requeue of failed idempotent jobs')
assert.match(core, /existingStatus === 'done'/, 'AI job creation must inspect completed jobs when retry_failed is enabled')
assert.match(core, /requeuePlaceholderDoneJob/, 'AI job creation must requeue placeholder completed jobs instead of treating them as terminal idempotent success')
assert.match(auditCore, /retryProviderOrder/, 'Failed retries must refresh stale provider ordering before requeue')
assert.match(auditCore, /placeholderKnowledgeForExistingJob/, 'AI job audit helper must expose placeholder knowledge lookup for existing jobs')
assert.match(auditCore, /requeuePlaceholderDoneJob/, 'AI job audit helper must support requeue of completed placeholder jobs')
assert.match(auditCore, /WHERE id = \? AND status = \?/, 'AI job audit helper must guard requeue by caller-provided source status')
assert.match(auditCore, /placeholder_requeued/, 'Completed placeholder requeue must mark stale placeholder drafts explicitly')
assert.match(core, /requeued \? 'retried' : 'idempotent'/, 'AI job creation must surface true requeues distinctly from raced idempotent retries')
assert.match(auditCore, /result_json = '\{\}'/, 'Failed retries must clear stale runner result before the next attempt')
assert.match(core, /runner_busy/, 'claim must refuse an extra lease when the same runner already owns a live job')
assert.match(core, /lease_owner = \?[\s\S]*lease_expires_at > \?/, 'claim must check for an existing unexpired lease per runner')
assert.match(core, /CASE WHEN status = 'running' THEN 0 ELSE 1 END/, 'claim must prioritize reclaiming expired running jobs before queued work')
assert.match(core, /CASE WHEN status = 'running' THEN lease_expires_at ELSE '' END/, 'claim must reclaim the oldest expired running lease first')
assert.match(core, /status = 'queued'/, 'claim must only lease queued work')
assert.match(core, /status = 'running'/, 'claim must mark work running')
assert.match(core, /status = 'completing'/, 'completion must acquire an atomic materialization lock')
assert.match(core, /lease_token = \?/, 'runner writes must verify lease ownership')
assert.match(core, /result_invalid/, 'invalid AI output must not create Product Knowledge')
assert.match(core, /knowledge_materialization_failed/, 'materialization failures must close the lease')
assert.match(auditCore, /existingKnowledgeForJob/, 'AI job core must dedupe draft materialization by source visual DNA')
assert.match(core, /product_dna_knowledge_sync_state/, 'AI job core must update dna knowledge sync state')
assert.doesNotMatch(route, /IMAGEFLOW_PRODUCT_CORE_SYNC_TOKEN|imageflow_sync/, 'Product Core authentication must not accept retired ImageFlow alias or actor')
assert.doesNotMatch(chatProductContext, /IMAGEFLOW_PRODUCT_CORE_SYNC_TOKEN/, 'Chat Product context must not forward retired ImageFlow credential')
assert.match(monitorCore, /failed_hash_mismatch/, 'Product Core must continue monitoring hash mismatch failures as persisted historical/error evidence')

const allowlistDefaults = exactReferenceAllowlistConfig({})
assert.equal(allowlistDefaults.enabled, true, 'allowlist dry-run should default on for rollout visibility')
assert.equal(allowlistDefaults.dry_run, true, 'allowlist should default to dry-run before enforce')
assert.equal(allowlistDefaults.enforce, false, 'allowlist must not enforce during B1 rollout')

const dryRunVisual = {
  id: 41,
  dna_version: 'dna-v4',
  approval_status: 'approved',
  content_hash: 'dna_hash_ok',
  visual_dna: { product_name: 'Dry Run Candidate' },
  source_assets: [
    {
      id: 501,
      source_status: 'approved',
      source_type: 'original_installation_image',
      content_type: 'image/png',
      url: 'https://example.com/ref-a.png',
      width: 640,
      height: 640
    }
  ]
}
const dryRunGrounding = visualDnaGrounding(dryRunVisual, allowlistDefaults)
const dryRunCheck = validateVisualDnaGrounding(dryRunVisual, dryRunGrounding)
assert.equal(dryRunCheck.ok, true, 'dry-run must not block current queue-time grounding when legacy exact reference still passes')
assert.equal(dryRunCheck.allowlist_would_block, true, 'dry-run must report when allowlist would reject current data')
assert.equal(dryRunCheck.allowlist_exact_reference_image_count, 0, 'dry-run should report zero allowlist exact references for incomplete metadata')
assert.equal(dryRunCheck.allowlist_reject_reason_counts.image_content_hash_missing, 1, 'dry-run must report missing image hash as a future reject reason')

const enforceGrounding = visualDnaGrounding(dryRunVisual, exactReferenceAllowlistConfig({
  PRODUCT_AI_EXACT_REF_ALLOWLIST_ENFORCE: '1'
}))
const enforceCheck = validateVisualDnaGrounding(dryRunVisual, enforceGrounding)
assert.equal(enforceCheck.ok, false, 'enforced allowlist must block non-compliant reference images')
assert.ok(enforceCheck.reasons.includes('allowlist_exact_reference_image_missing'), 'enforced allowlist must surface its own failure reason')

const allowlistPassingVisual = {
  ...dryRunVisual,
  source_assets: [
    {
      id: 502,
      source_status: 'approved',
      source_type: 'original_installation_image',
      content_type: 'image/png',
      url: 'https://example.com/ref-b.png',
      width: 640,
      height: 640,
      dna_version: 'dna-v4',
      content_hash: 'img_hash_ok',
      metadata_flags: []
    }
  ]
}
const allowlistPassingGrounding = visualDnaGrounding(allowlistPassingVisual, allowlistDefaults)
const allowlistPassingCheck = validateVisualDnaGrounding(allowlistPassingVisual, allowlistPassingGrounding)
assert.equal(allowlistPassingCheck.allowlist_would_block, false, 'dry-run should mark compliant references as safe for future enforce')
assert.equal(allowlistPassingCheck.allowlist_exact_reference_image_count, 1, 'allowlist should count compliant exact references')

const groundingAudit = buildGroundingAuditSnapshot({
  content_hash: 'dna_hash_ok',
  dna_version: 'dna-v4',
  exact_reference_image_count: 1,
  reference_images: [
    {
      image_id: 502,
      source_status: 'approved',
      content_type: 'image/png',
      content_hash: 'img_hash_ok',
      dna_version: 'dna-v4',
      width: 640,
      height: 640,
      metadata_flags: ['approved'],
      url: 'https://example.com/private.png',
      source_file_key: 'r2/private.png'
    }
  ]
}, {
  live_recheck_performed_at: '2026-07-02T10:00:00.000Z',
  live_recheck_result: 'passed'
})
assert.equal(groundingAudit.grounding_content_hash_used, 'dna_hash_ok', 'grounding audit must persist DNA content hash in redacted form')
assert.deepEqual(groundingAudit.reference_image_ids_used, [502], 'grounding audit must persist reference image ids used')
assert.equal(groundingAudit.reference_images_used[0].content_hash, 'img_hash_ok', 'grounding audit must persist reference image hash')
assert.equal('url' in groundingAudit.reference_images_used[0], false, 'grounding audit must not leak source URL')
assert.equal('source_file_key' in groundingAudit.reference_images_used[0], false, 'grounding audit must not leak storage file key')

const monitorReport = buildProductAiJobMonitorReport(
  {
    terminal_jobs: 20,
    failed_dna_superseded: 4,
    failed_dna_revoked: 1,
    failed_hash_mismatch: 4,
    dry_run_rejected_reference_images: 8,
    dry_run_total_reference_images: 20
  },
  {
    terminal_jobs: 140,
    failed_dna_superseded: 7,
    failed_dna_revoked: 7,
    failed_hash_mismatch: 7,
    dry_run_rejected_reference_images: 14,
    dry_run_total_reference_images: 140
  },
  { alert_multiplier: 3 }
)
const supersededAlert = monitorReport.alerts.find(item => item.metric_code === 'failed_dna_superseded')
const revokedAlert = monitorReport.alerts.find(item => item.metric_code === 'failed_dna_revoked')
const hashAlert = monitorReport.alerts.find(item => item.metric_code === 'failed_hash_mismatch')
const allowlistAlert = monitorReport.alerts.find(item => item.metric_code === 'allowlist_dry_run_reject_ratio')
assert.equal(supersededAlert?.triggered, true, 'monitor alert must trigger when superseded ratio exceeds 3x baseline')
assert.equal(revokedAlert?.triggered, false, 'monitor alert must stay off when revoked ratio stays near baseline')
assert.equal(hashAlert?.triggered, true, 'monitor alert must trigger when hash mismatch ratio exceeds 3x baseline')
assert.equal(allowlistAlert?.triggered, true, 'monitor alert must trigger when dry-run reject ratio exceeds 3x baseline')

const groupedSemanticKey = buildProductAiJobSemanticIdempotencyKey({
  sku: 'K189_BLUE',
  model_key: 'K189-BLUE',
  knowledge_type: 'usage',
  knowledge_group_key: 'product:lazada:kinhdoanhonlinegiasoc@gmail.com:1463840979',
  source_visual_dna_id: 52,
  trigger_reason: 'approved_dna_backfill'
})
assert.equal(
  groupedSemanticKey,
  'product-ai:product:lazada:kinhdoanhonlinegiasoc@gmail.com:1463840979:usage:52:approved_dna_backfill',
  'semantic idempotency must prefer canonical product grouping over SKU/model fallback'
)
const legacySemanticKey = buildProductAiJobSemanticIdempotencyKey({
  sku: 'K189_BLUE',
  model_key: 'K189-BLUE',
  knowledge_type: 'usage',
  source_visual_dna_id: 52,
  trigger_reason: 'approved_dna_backfill'
})
assert.equal(
  legacySemanticKey,
  'product-ai:legacy:K189_BLUE:K189-BLUE:usage:52:approved_dna_backfill',
  'semantic idempotency must keep an explicit legacy fallback when canonical grouping is unavailable'
)

assert.equal(isPlaceholderText('missing'), true, 'payload helper must detect placeholder-only text')
assert.equal(isPlaceholderText('Thieu du lieu lap dat trong anh nguon.'), false, 'payload helper must not reject explanatory missing-data prose')
assert.equal(
  validGeneratedResult({
    title: 'Huong dan su dung',
    summary: 'Mo ta ngan gon',
    content_text: 'San pham dung de cam nong trong nha bep.',
    content_json: { text: 'San pham dung de cam nong trong nha bep.' }
  }),
  true,
  'validGeneratedResult must accept grounded non-placeholder drafts'
)
assert.equal(
  validGeneratedResult({
    title: 'missing',
    summary: 'missing',
    content_text: 'missing',
    content_json: { text: 'missing' }
  }),
  false,
  'validGeneratedResult must reject placeholder-only drafts'
)
assert.equal(
  knowledgeDraftLooksPlaceholder({
    title: 'missing',
    summary: 'missing',
    content_text: 'missing'
  }),
  true,
  'duplicate audit helper must treat placeholder drafts as invalid duplicates'
)

const semanticKey = buildProductAiJobSemanticIdempotencyKey({
  sku: 'SKU-01',
  model_key: 'MODEL-01',
  knowledge_type: 'usage',
  source_visual_dna_id: 77,
  source_context: { trigger_reason: 'dna_updated_auto' }
})
assert.equal(
  semanticKey,
  'product-ai:legacy:SKU-01:MODEL-01:usage:77:dna_updated_auto',
  'semantic idempotency key must keep deterministic legacy fallback when canonical grouping is missing'
)

const pngDescriptor = inferImageDescriptorFromBytes(Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x01, 0x2c, 0x00, 0x00, 0x00, 0xc8,
  0x08, 0x02, 0x00, 0x00, 0x00
]))
assert.equal(pngDescriptor.ok, true, 'grounding backfill must detect PNG bytes')
assert.equal(pngDescriptor.content_type, 'image/png', 'grounding backfill must normalize PNG content type')
assert.equal(pngDescriptor.width, 300, 'grounding backfill must read PNG width from bytes')
assert.equal(pngDescriptor.height, 200, 'grounding backfill must read PNG height from bytes')

writeLine('Product Core AI job contract checks passed')