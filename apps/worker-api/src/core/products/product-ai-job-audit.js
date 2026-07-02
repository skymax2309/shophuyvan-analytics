import { getKnowledgeById } from './product-core-workflow.js'
import { upsertDnaKnowledgeSyncState } from './product-ai-job-dna-sync-core.js'
import {
  cleanText,
  jsonText,
  knowledgeDraftLooksPlaceholder,
  parseJson,
  retryProviderOrder
} from './product-ai-job-payload.js'

export async function placeholderKnowledgeForExistingJob(env, existing) {
  const knowledgeId = Number(existing?.knowledge_id)
  if (!Number.isFinite(knowledgeId) || knowledgeId <= 0) return null
  const knowledge = await getKnowledgeById(env, knowledgeId)
  if (!knowledge || !knowledgeDraftLooksPlaceholder(knowledge)) return null
  return knowledge
}

async function markPlaceholderKnowledgeStale(env, knowledge, staleReason) {
  if (!knowledge?.id || !staleReason) return 0
  const update = await env.DB.prepare(`
    UPDATE product_knowledge
    SET is_stale = 1, stale_reason = ?, updated_at = datetime('now', '+7 hours')
    WHERE id = ? AND approval_status IN ('draft', 'pending_review')
  `).bind(cleanText(staleReason, 120), Number(knowledge.id)).run()
  return Number(update?.meta?.changes || 0)
}

export async function requeueExistingJob(env, existing, dnaContext = {}, options = {}) {
  const fromStatus = cleanText(options.from_status || options.fromStatus || 'failed', 40).toLowerCase() || 'failed'
  const staleReason = cleanText(options.stale_reason || options.staleReason, 120)
  const payload = parseJson(existing?.payload_json, {})
  const refreshedPayload = {
    ...payload,
    provider_order: retryProviderOrder(dnaContext.provider_order || payload.provider_order)
  }
  const placeholderKnowledge = staleReason ? await placeholderKnowledgeForExistingJob(env, existing) : null
  const staleMarked = placeholderKnowledge
    ? await markPlaceholderKnowledgeStale(env, placeholderKnowledge, staleReason)
    : 0
  const update = await env.DB.prepare(`
    UPDATE product_ai_jobs
    SET status = 'queued', attempt_count = 0, error_code = '', error_message = '',
        lease_owner = '', lease_token = NULL, lease_expires_at = NULL, next_retry_at = NULL,
        result_json = '{}', payload_json = ?,
        completed_at = NULL, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = ?
  `).bind(jsonText(refreshedPayload), cleanText(existing?.id, 160), fromStatus).run()
  const job = await env.DB.prepare('SELECT * FROM product_ai_jobs WHERE id = ? LIMIT 1').bind(cleanText(existing?.id, 160)).first()
  const requeued = Number(update?.meta?.changes || 0) === 1
  const jobStatus = cleanText(job?.status, 40).toLowerCase()
  if (requeued || ['queued', 'running', 'completing'].includes(jobStatus)) {
    await upsertDnaKnowledgeSyncState(env, {
      sku: dnaContext.sku,
      model_key: dnaContext.model_key,
      dna_version: dnaContext.dna_version,
      knowledge_type: dnaContext.knowledge_type,
      ai_job_id: existing.id,
      knowledge_id: existing.knowledge_id,
      status: 'pending'
    })
  }
  return { job, requeued, stale_marked: staleMarked }
}

export async function requeueExistingFailedJob(env, existing, dnaContext = {}) {
  return requeueExistingJob(env, existing, dnaContext, { from_status: 'failed' })
}

export async function requeuePlaceholderDoneJob(env, existing, dnaContext = {}) {
  return requeueExistingJob(env, existing, dnaContext, {
    from_status: 'done',
    stale_reason: 'placeholder_requeued'
  })
}

export async function existingKnowledgeForJob(env, job) {
  if (job.source_visual_dna_id == null) return null
  const rows = await env.DB.prepare(`
    SELECT id
    FROM product_knowledge
    WHERE sku = ? AND model_key = ? AND knowledge_type = ? AND locale = ?
      AND source_visual_dna_id = ? AND approval_status IN ('draft', 'pending_review', 'approved')
    ORDER BY id DESC
    LIMIT 5
  `).bind(
    cleanText(job.sku, 160),
    cleanText(job.model_key, 160),
    cleanText(job.knowledge_type, 80).toLowerCase(),
    cleanText(job.locale, 20),
    Number(job.source_visual_dna_id)
  ).all()
  for (const row of rows?.results || []) {
    if (!row?.id) continue
    const knowledge = await getKnowledgeById(env, Number(row.id))
    if (knowledge && !knowledgeDraftLooksPlaceholder(knowledge)) return knowledge
  }
  return null
}
