import { recordProductEvent } from './product-core-event-core.js'
import { normalizeDnaVersion } from './product-core-visual-dna-core.js'

export const AUTO_FANOUT_KNOWLEDGE_TYPES = ['usage', 'compatibility', 'safety_warning', 'faq', 'troubleshooting']

function cleanText(value, limit = 2000) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim().slice(0, limit)
}

export function autofanoutEnabled(env = {}) {
  const raw = cleanText(env.DNA_KNOWLEDGE_AUTOFANOUT_ENABLED, 20).toLowerCase()
  return !['0', 'false', 'off', 'no'].includes(raw)
}

export function buildDnaFanoutIdempotencyKey(sku, modelKey, dnaVersion, knowledgeType) {
  return `product-ai:dna-fanout:${cleanText(sku, 160)}:${cleanText(modelKey, 160)}:${normalizeDnaVersion(dnaVersion)}:${cleanText(knowledgeType, 80).toLowerCase()}`
}

export function syncStateStatusFromJob(status, knowledgeId = null) {
  if (knowledgeId != null) return 'drafted'
  if (status === 'failed') return 'failed'
  if (status === 'canceled_stale') return 'stale'
  if (status === 'done') return 'drafted'
  return 'pending'
}

export async function upsertDnaKnowledgeSyncState(env, row = {}) {
  const sku = cleanText(row.sku, 160)
  const modelKey = cleanText(row.model_key, 160)
  const dnaVersion = normalizeDnaVersion(row.dna_version)
  const knowledgeType = cleanText(row.knowledge_type, 80).toLowerCase()
  const knowledgeGroupKey = cleanText(row.knowledge_group_key, 320)
  const knowledgeGroupScope = cleanText(row.knowledge_group_scope, 40)
  const aiJobId = cleanText(row.ai_job_id, 160)
  const knowledgeId = row.knowledge_id == null ? null : Number(row.knowledge_id)
  const status = cleanText(row.status || 'pending', 80)
  const existing = await env.DB.prepare(`
    SELECT id, knowledge_id
    FROM product_dna_knowledge_sync_state
    WHERE sku = ? AND model_key = ? AND dna_version = ? AND knowledge_type = ?
    LIMIT 1
  `).bind(sku, modelKey, dnaVersion, knowledgeType).first()
  if (existing?.id) {
    await env.DB.prepare(`
      UPDATE product_dna_knowledge_sync_state
      SET ai_job_id = ?, knowledge_id = COALESCE(?, knowledge_id), status = ?,
          knowledge_group_key = ?, knowledge_group_scope = ?,
          updated_at = datetime('now', '+7 hours')
      WHERE id = ?
    `).bind(aiJobId, knowledgeId, status, knowledgeGroupKey, knowledgeGroupScope, Number(existing.id)).run()
    return
  }
  await env.DB.prepare(`
    INSERT INTO product_dna_knowledge_sync_state
      (sku, model_key, dna_version, knowledge_type, knowledge_group_key, knowledge_group_scope,
       ai_job_id, knowledge_id, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'), datetime('now', '+7 hours'))
  `).bind(
    sku,
    modelKey,
    dnaVersion,
    knowledgeType,
    knowledgeGroupKey,
    knowledgeGroupScope,
    aiJobId,
    knowledgeId,
    status
  ).run()
}

export async function stalePreviousKnowledgeState(env, visualDna, knowledgeType, actor = {}, currentJobId = '') {
  const { results } = await env.DB.prepare(`
    SELECT sync.id, sync.ai_job_id, sync.knowledge_id, sync.dna_version, sync.status,
           knowledge.approval_status
    FROM product_dna_knowledge_sync_state AS sync
    LEFT JOIN product_knowledge AS knowledge
      ON knowledge.id = sync.knowledge_id
    WHERE sync.sku = ? AND sync.model_key = ? AND sync.knowledge_type = ?
      AND sync.dna_version <> ?
      AND (sync.status NOT IN ('stale', 'rejected') OR knowledge.approval_status = 'approved')
    ORDER BY sync.id DESC
  `).bind(
    cleanText(visualDna?.sku, 160),
    cleanText(visualDna?.model_key, 160),
    cleanText(knowledgeType, 80).toLowerCase(),
    normalizeDnaVersion(visualDna?.dna_version)
  ).all()

  const summary = { stale_marked: 0, canceled_stale: 0 }
  for (const row of results || []) {
    if (row.ai_job_id && row.ai_job_id !== currentJobId) {
      const canceled = await env.DB.prepare(`
        UPDATE product_ai_jobs
        SET status = 'canceled_stale', error_code = 'stale_dna_version',
            error_message = ?, lease_owner = '', lease_token = NULL, lease_expires_at = NULL,
            next_retry_at = NULL, completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status IN ('queued', 'running', 'completing')
      `).bind(
        `Superseded by ${normalizeDnaVersion(visualDna?.dna_version) || 'new_dna_version'}.`,
        row.ai_job_id
      ).run()
      summary.canceled_stale += Number(canceled?.meta?.changes || 0)
    }
    const approvalStatus = cleanText(row.approval_status, 40)
    let markedStale = false
    if (row.knowledge_id && ['draft', 'pending_review', 'approved'].includes(approvalStatus)) {
      const stale = await env.DB.prepare(`
        UPDATE product_knowledge
        SET is_stale = 1, stale_reason = 'dna_version_changed', updated_at = datetime('now', '+7 hours')
        WHERE id = ? AND approval_status IN ('draft', 'pending_review', 'approved')
      `).bind(Number(row.knowledge_id)).run()
      if (Number(stale?.meta?.changes || 0) === 1) {
        markedStale = true
        summary.stale_marked += 1
        await recordProductEvent(env, {
          product_key: cleanText(visualDna?.product_key, 300),
          sku: cleanText(visualDna?.sku, 160),
          entity_type: 'product_knowledge',
          entity_id: String(row.knowledge_id),
          event_type: 'knowledge_stale_marked',
          actor_type: actor.type,
          actor_id: actor.id,
          source: 'product_core',
          payload: {
            previous_dna_version: normalizeDnaVersion(row.dna_version),
            current_dna_version: normalizeDnaVersion(visualDna?.dna_version),
            knowledge_type: cleanText(knowledgeType, 80).toLowerCase()
          }
        })
      }
    }
    await env.DB.prepare(`
      UPDATE product_dna_knowledge_sync_state
      SET status = ?, updated_at = datetime('now', '+7 hours')
      WHERE id = ?
    `).bind(
      approvalStatus === 'rejected' && !markedStale ? 'rejected' : 'stale',
      Number(row.id)
    ).run()
  }
  return summary
}
