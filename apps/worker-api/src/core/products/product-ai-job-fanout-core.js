import {
  AUTO_FANOUT_KNOWLEDGE_TYPES,
  autofanoutEnabled,
  buildDnaFanoutIdempotencyKey,
  stalePreviousKnowledgeState,
  syncStateStatusFromJob,
  upsertDnaKnowledgeSyncState
} from './product-ai-job-dna-sync-core.js'
import { createProductAiJob, ensureProductAiJobSchema } from './product-ai-job-core.js'

function cleanText(value, limit = 2000) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim().slice(0, limit)
}

export async function fanOutKnowledgeJobsForDna(env, visualDna = {}, actor = {}, options = {}) {
  await ensureProductAiJobSchema(env)
  if (!autofanoutEnabled(env)) {
    return { ok: true, enabled: false, reason: 'disabled', items: [], created: 0, retried: 0, idempotent: 0, stale_marked: 0, canceled_stale: 0 }
  }
  const sku = cleanText(visualDna.sku, 160)
  const modelKey = cleanText(visualDna.model_key, 160)
  const dnaVersion = cleanText(visualDna.dna_version, 80)
  if (!sku || !modelKey || !dnaVersion) {
    return { ok: false, enabled: true, error: 'visual_dna_identity_invalid' }
  }

  const items = []
  let created = 0
  let retried = 0
  let idempotent = 0
  let staleMarked = 0
  let canceledStale = 0
  let failed = 0

  for (const knowledgeType of AUTO_FANOUT_KNOWLEDGE_TYPES) {
    if (options.knowledge_review_required) {
      const staleResult = await stalePreviousKnowledgeState(env, visualDna, knowledgeType, actor)
      staleMarked += Number(staleResult.stale_marked || 0)
      canceledStale += Number(staleResult.canceled_stale || 0)
    }

    const result = await createProductAiJob(env, {
      sku,
      model_key: modelKey,
      knowledge_type: knowledgeType,
      locale: 'vi-VN',
      source_visual_dna_id: visualDna.id,
      dna_version: dnaVersion,
      knowledge_group_key: cleanText(visualDna.knowledge_group_key, 320),
      knowledge_group_scope: cleanText(visualDna.knowledge_group_scope, 40),
      source_context: {
        trigger: 'visual_dna_sync',
        trigger_reason: cleanText(options.trigger_reason, 80) || 'visual_dna_inserted',
        previous_visual_dna_id: options.previous_visual_dna_id ?? null,
        knowledge_review_required: Boolean(options.knowledge_review_required)
      }
    }, {
      type: 'service',
      id: 'product_core_dna_fanout'
    }, {
      idempotency_key: buildDnaFanoutIdempotencyKey(sku, modelKey, dnaVersion, knowledgeType),
      retry_failed: true
    })

    const job = result?.job || null
    if (job?.id) {
      await upsertDnaKnowledgeSyncState(env, {
        sku,
        model_key: modelKey,
        dna_version: dnaVersion,
        knowledge_type: knowledgeType,
        knowledge_group_key: job.knowledge_group_key,
        knowledge_group_scope: job.knowledge_group_scope,
        ai_job_id: job.id,
        knowledge_id: job.knowledge_id,
        status: syncStateStatusFromJob(job.status, job.knowledge_id)
      })
    }
    if (result?.action === 'created') created += 1
    if (result?.action === 'retried') retried += 1
    if (result?.action === 'idempotent') idempotent += 1
    if (result?.ok === false) failed += 1
    items.push({
      knowledge_type: knowledgeType,
      action: result?.action || 'unknown',
      job_id: job?.id || null,
      status: job?.status || null,
      error: result?.ok === false ? (result.error || 'fanout_job_create_failed') : '',
      message: result?.ok === false ? cleanText(result.message, 500) : ''
    })
  }

  return {
    ok: true,
    enabled: true,
    items,
    created,
    retried,
    idempotent,
    failed,
    stale_marked: staleMarked,
    canceled_stale: canceledStale
  }
}
