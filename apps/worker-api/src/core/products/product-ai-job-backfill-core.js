import { AUTO_FANOUT_KNOWLEDGE_TYPES } from './product-ai-job-dna-sync-core.js'
import { ensureProductAiJobSchema } from './product-ai-job-core.js'
import { fanOutKnowledgeJobsForDna } from './product-ai-job-fanout-core.js'
import { knowledgeDraftLooksPlaceholder } from './product-ai-job-payload.js'
import { normalizeDnaVersion } from './product-core-visual-dna-core.js'

const AUTO_KNOWLEDGE_TYPE_SET = new Set(AUTO_FANOUT_KNOWLEDGE_TYPES)

function cleanText(value, limit = 2000) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim().slice(0, limit)
}

function boolParam(value) {
  return ['1', 'true', 'yes', 'on'].includes(cleanText(value, 20).toLowerCase())
}

function listLimit(value, fallback = 10) {
  return Math.min(Math.max(Number(value || fallback) || fallback, 1), 100)
}

function dnaVersionOrderExpr(alias) {
  return `CAST(REPLACE(CAST(${alias}.dna_version AS TEXT), 'dna-v', '') AS INTEGER)`
}

function syncStateCountsAsSatisfied(row = {}) {
  const status = cleanText(row.status, 80).toLowerCase()
  if (status === 'failed') return false
  if (row.knowledge_id != null && knowledgeDraftLooksPlaceholder({
    title: row.title,
    summary: row.summary,
    content_text: row.content_text
  })) {
    return false
  }
  return true
}

async function syncStateRowsForDna(env, visualDna) {
  const { results } = await env.DB.prepare(`
    SELECT sync.knowledge_type, sync.status, sync.ai_job_id, sync.knowledge_id,
           knowledge.title, knowledge.summary, knowledge.content_text
    FROM product_dna_knowledge_sync_state AS sync
    LEFT JOIN product_knowledge AS knowledge
      ON knowledge.id = sync.knowledge_id
    WHERE sync.sku = ? AND sync.model_key = ? AND sync.dna_version = ?
  `).bind(
    cleanText(visualDna.sku, 160),
    cleanText(visualDna.model_key, 160),
    normalizeDnaVersion(visualDna.dna_version)
  ).all()
  return (results || []).filter(row => AUTO_KNOWLEDGE_TYPE_SET.has(cleanText(row.knowledge_type, 80).toLowerCase()))
}

function candidateFromVisualDna(visualDna, syncRows = []) {
  const existingByType = new Map()
  const syncState = {}
  for (const row of syncRows) {
    const knowledgeType = cleanText(row.knowledge_type, 80).toLowerCase()
    const stateRow = {
      status: cleanText(row.status, 80) || 'pending',
      ai_job_id: cleanText(row.ai_job_id, 160),
      knowledge_id: row.knowledge_id == null ? null : Number(row.knowledge_id),
      is_placeholder_draft: knowledgeDraftLooksPlaceholder({
        title: row.title,
        summary: row.summary,
        content_text: row.content_text
      })
    }
    syncState[knowledgeType] = stateRow
    if (syncStateCountsAsSatisfied({
      ...stateRow,
      title: row.title,
      summary: row.summary,
      content_text: row.content_text
    })) {
      existingByType.set(knowledgeType, stateRow)
    }
  }
  const missingTypes = AUTO_FANOUT_KNOWLEDGE_TYPES.filter(type => !existingByType.has(type))
  return {
    visual_dna_id: Number(visualDna.id),
    product_key: cleanText(visualDna.product_key, 300),
    sku: cleanText(visualDna.sku, 160),
    model_key: cleanText(visualDna.model_key, 160),
    dna_version: normalizeDnaVersion(visualDna.dna_version),
    knowledge_review_required: Number(visualDna.knowledge_review_required || 0) === 1,
    approved_at: visualDna.approved_at || '',
    updated_at: visualDna.updated_at || '',
    synced_types: AUTO_FANOUT_KNOWLEDGE_TYPES.filter(type => existingByType.has(type)),
    missing_types: missingTypes,
    sync_state: syncState,
    already_synced: missingTypes.length === 0
  }
}

export async function listApprovedVisualDnaBackfillCandidates(env, filters = {}) {
  await ensureProductAiJobSchema(env)
  const conditions = [`visual.approval_status = 'approved'`]
  const params = []
  const sku = cleanText(filters.sku, 160)
  const modelKey = cleanText(filters.model_key || filters.model, 160)
  const force = boolParam(filters.force)
  if (sku) {
    conditions.push('visual.sku = ?')
    params.push(sku)
  }
  if (modelKey) {
    conditions.push('visual.model_key = ?')
    params.push(modelKey)
  }
  const where = conditions.join(' AND ')
  const currentVersion = dnaVersionOrderExpr('visual')
  const newerVersion = dnaVersionOrderExpr('newer')
  const candidateSql = `
    WITH latest_visual AS (
      SELECT visual.id, visual.product_key, visual.sku, visual.model_key, visual.dna_version,
             visual.knowledge_review_required, visual.approved_at, visual.updated_at,
             ${currentVersion} AS dna_order
      FROM product_visual_dna AS visual
      WHERE ${where}
        AND NOT EXISTS (
          SELECT 1
          FROM product_visual_dna AS newer
          WHERE newer.approval_status = 'approved'
            AND newer.sku = visual.sku
            AND newer.model_key = visual.model_key
            AND (
              ${newerVersion} > ${currentVersion}
              OR (${newerVersion} = ${currentVersion} AND newer.id > visual.id)
            )
        )
    ),
    sync_counts AS (
      SELECT sku, model_key, dna_version, COUNT(DISTINCT knowledge_type) AS synced_types
      FROM product_dna_knowledge_sync_state
      WHERE knowledge_type IN (${AUTO_FANOUT_KNOWLEDGE_TYPES.map(() => '?').join(', ')})
        AND status <> 'failed'
      GROUP BY sku, model_key, dna_version
    )
    SELECT latest_visual.id, latest_visual.product_key, latest_visual.sku, latest_visual.model_key,
           latest_visual.dna_version, latest_visual.knowledge_review_required,
           latest_visual.approved_at, latest_visual.updated_at
    FROM latest_visual
    LEFT JOIN sync_counts
      ON sync_counts.sku = latest_visual.sku
     AND sync_counts.model_key = latest_visual.model_key
     AND sync_counts.dna_version = latest_visual.dna_version
  `
  const candidateFilter = force ? '' : `
    WHERE COALESCE(sync_counts.synced_types, 0) < ${AUTO_FANOUT_KNOWLEDGE_TYPES.length}
  `
  const { results } = await env.DB.prepare(`
    ${candidateSql}
    ${candidateFilter}
    ORDER BY latest_visual.dna_order DESC, latest_visual.id DESC
    LIMIT ?
  `).bind(...params, ...AUTO_FANOUT_KNOWLEDGE_TYPES, listLimit(filters.limit)).all()

  const candidates = []
  for (const visualDna of results || []) {
    const candidate = candidateFromVisualDna(visualDna, await syncStateRowsForDna(env, visualDna))
    if (force || !candidate.already_synced) candidates.push(candidate)
  }
  return {
    ok: true,
    force,
    count: candidates.length,
    auto_knowledge_types: AUTO_FANOUT_KNOWLEDGE_TYPES,
    candidates
  }
}

export async function backfillApprovedVisualDnaKnowledge(env, filters = {}, actor = {}) {
  if (!cleanText(filters.sku, 160) && !cleanText(filters.model_key || filters.model, 160) && !boolParam(filters.confirm_all || filters.confirmAll)) {
    return { ok: false, status: 400, error: 'backfill_scope_required' }
  }

  const preview = await listApprovedVisualDnaBackfillCandidates(env, filters)
  if (!preview.ok) return preview
  const dryRun = boolParam(filters.dry_run || filters.dryRun)
  if (dryRun) {
    return {
      ...preview,
      dry_run: true,
      processed: 0,
      created: 0,
      retried: 0,
      idempotent: 0,
      stale_marked: 0,
      canceled_stale: 0,
      items: []
    }
  }

  let created = 0
  let retried = 0
  let idempotent = 0
  let staleMarked = 0
  let canceledStale = 0
  let failed = 0
  const items = []

  for (const candidate of preview.candidates) {
    const result = await fanOutKnowledgeJobsForDna(env, {
      id: candidate.visual_dna_id,
      product_key: candidate.product_key,
      sku: candidate.sku,
      model_key: candidate.model_key,
      dna_version: candidate.dna_version
    }, actor, {
      knowledge_review_required: candidate.knowledge_review_required,
      trigger_reason: 'approved_dna_backfill'
    })
    created += Number(result.created || 0)
    retried += Number(result.retried || 0)
    idempotent += Number(result.idempotent || 0)
    failed += Number(result.failed || 0)
    staleMarked += Number(result.stale_marked || 0)
    canceledStale += Number(result.canceled_stale || 0)
    items.push({
      visual_dna_id: candidate.visual_dna_id,
      sku: candidate.sku,
      model_key: candidate.model_key,
      dna_version: candidate.dna_version,
      missing_types: candidate.missing_types,
      result
    })
  }

  return {
    ok: true,
    dry_run: false,
    count: preview.count,
    auto_knowledge_types: preview.auto_knowledge_types,
    candidates: preview.candidates,
    processed: preview.candidates.length,
    created,
    retried,
    idempotent,
    failed,
    stale_marked: staleMarked,
    canceled_stale: canceledStale,
    items
  }
}
