import {
  createProductKnowledge,
} from './product-core-workflow.js'
import { recordProductEvent } from './product-core-event-core.js'
import {
  AUTO_FANOUT_KNOWLEDGE_TYPES,
  autofanoutEnabled,
  buildDnaFanoutIdempotencyKey,
  stalePreviousKnowledgeState,
  syncStateStatusFromJob,
  upsertDnaKnowledgeSyncState
} from './product-ai-job-dna-sync-core.js'
import { normalizeDnaVersion } from './product-core-visual-dna-core.js'
import {
  addColumnIfMissing,
  buildGroundingAuditSnapshot,
  buildProductAiJobSemanticIdempotencyKey,
  cleanText,
  DEFAULT_PROVIDER_ORDER,
  isoNow,
  jobId,
  jsonText,
  leaseToken,
  parseJson,
  providerOrder,
  publicJob,
  safeRunnerResult,
  validGeneratedResult
} from './product-ai-job-payload.js'
import {
  liveGroundingForJob,
  sourceContext
} from './product-ai-job-context.js'
import {
  existingKnowledgeForJob,
  placeholderKnowledgeForExistingJob,
  requeueExistingFailedJob,
  requeuePlaceholderDoneJob
} from './product-ai-job-audit.js'
import { validateVisualDnaGrounding } from './visual-dna-grounding.js'

const JOB_TYPE = 'product_knowledge_draft'
const KNOWLEDGE_TYPES = new Set([
  'usage',
  'compatibility',
  'installation',
  'wiring_diagram',
  'safety_warning',
  'faq',
  'troubleshooting',
  'bundle_contents'
])
let schemaReady = false

export async function ensureProductAiJobSchema(env) {
  if (schemaReady) return
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS product_ai_jobs (
      id TEXT PRIMARY KEY,
      job_type TEXT NOT NULL DEFAULT 'product_knowledge_draft',
      status TEXT NOT NULL DEFAULT 'queued',
      idempotency_key TEXT NOT NULL UNIQUE,
      sku TEXT NOT NULL,
      model_key TEXT NOT NULL,
      knowledge_type TEXT NOT NULL,
      locale TEXT NOT NULL DEFAULT 'vi-VN',
      priority INTEGER NOT NULL DEFAULT 100,
      payload_json TEXT NOT NULL DEFAULT '{}',
      result_json TEXT NOT NULL DEFAULT '{}',
      semantic_idempotency_key TEXT DEFAULT '',
      error_code TEXT DEFAULT '',
      error_message TEXT DEFAULT '',
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      lease_owner TEXT DEFAULT '',
      lease_token TEXT,
      lease_expires_at TEXT,
      next_retry_at TEXT,
      source_visual_dna_id INTEGER,
      dna_version TEXT DEFAULT '',
      knowledge_id INTEGER,
      created_by TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      completed_at TEXT
    )
  `).run()
  await addColumnIfMissing(env, 'product_ai_jobs', 'source_visual_dna_id INTEGER')
  await addColumnIfMissing(env, 'product_ai_jobs', "dna_version TEXT DEFAULT ''")
  await addColumnIfMissing(env, 'product_ai_jobs', "semantic_idempotency_key TEXT DEFAULT ''")
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_product_ai_jobs_claim
    ON product_ai_jobs(status, next_retry_at, lease_expires_at, priority, created_at)
  `).run()
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_product_ai_jobs_product
    ON product_ai_jobs(sku, model_key, knowledge_type, created_at)
  `).run()
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_product_ai_jobs_source_dna
    ON product_ai_jobs(source_visual_dna_id, dna_version, knowledge_type, status, created_at)
  `).run()
  await env.DB.prepare(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_product_ai_jobs_semantic_active
    ON product_ai_jobs(semantic_idempotency_key)
    WHERE COALESCE(semantic_idempotency_key, '') <> ''
      AND status IN ('queued', 'running', 'completing')
  `).run()
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS product_dna_knowledge_sync_state (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL,
      model_key TEXT NOT NULL,
      dna_version TEXT NOT NULL,
      knowledge_type TEXT NOT NULL,
      ai_job_id TEXT DEFAULT '',
      knowledge_id INTEGER,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (knowledge_id) REFERENCES product_knowledge(id)
    )
  `).run()
  await env.DB.prepare(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_product_dna_knowledge_sync_state_key
    ON product_dna_knowledge_sync_state(sku, model_key, dna_version, knowledge_type)
    WHERE COALESCE(sku, '') <> '' AND COALESCE(model_key, '') <> ''
      AND COALESCE(dna_version, '') <> '' AND COALESCE(knowledge_type, '') <> ''
  `).run()
  schemaReady = true
}

export async function createProductAiJob(env, input = {}, actor = {}, options = {}) {
  await ensureProductAiJobSchema(env)
  const sku = cleanText(input.sku, 160)
  const modelKey = cleanText(input.model_key || input.model, 160)
  const knowledgeType = cleanText(input.knowledge_type || input.type, 80).toLowerCase()
  if (!sku || !modelKey) return { ok: false, status: 400, error: 'sku_model_required' }
  if (!KNOWLEDGE_TYPES.has(knowledgeType)) return { ok: false, status: 400, error: 'knowledge_type_invalid' }

  let context
  try {
    context = await sourceContext(env, input)
  } catch (error) {
    return {
      ok: false,
      status: Number(error?.status || 404),
      error: error?.code || 'product_context_not_found',
      message: cleanText(error?.message, 1000)
    }
  }
  const groundingCheck = validateVisualDnaGrounding(context.visual_dna, context.visual_dna_grounding)
  if (!groundingCheck.ok) {
    return {
      ok: false,
      status: 422,
      error: 'visual_dna_grounding_required',
      message: 'Approved Visual DNA with exact reference images is required before queuing Product Knowledge AI job.',
      details: groundingCheck
    }
  }

  const sourceVisualDnaId = input.source_visual_dna_id == null
    ? (context.visual_dna?.id == null ? null : Number(context.visual_dna.id))
    : Number(input.source_visual_dna_id)
  const dnaVersion = normalizeDnaVersion(input.dna_version || input.source_dna_version || context.visual_dna?.dna_version)
  const explicitIdempotencyKey = cleanText(options.idempotency_key || input.idempotency_key, 240)
  const semanticIdempotencyKey = buildProductAiJobSemanticIdempotencyKey({
    ...input,
    sku,
    model_key: modelKey,
    knowledge_type: knowledgeType,
    source_visual_dna_id: sourceVisualDnaId,
    dna_version: dnaVersion
  })
  const persistedIdempotencyKey = explicitIdempotencyKey || `product-ai:req:${crypto.randomUUID()}`
  const existing = explicitIdempotencyKey
    ? await env.DB.prepare(
      'SELECT * FROM product_ai_jobs WHERE idempotency_key = ? LIMIT 1'
    ).bind(explicitIdempotencyKey).first()
    : await env.DB.prepare(`
      SELECT *
      FROM product_ai_jobs
      WHERE semantic_idempotency_key = ?
        AND status IN ('queued', 'running', 'completing')
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `).bind(semanticIdempotencyKey).first()
  if (existing) {
    const existingStatus = cleanText(existing.status, 40).toLowerCase()
    const retryContext = {
      sku,
      model_key: modelKey,
      dna_version: normalizeDnaVersion(input.dna_version || input.source_dna_version || existing.dna_version),
      knowledge_type: knowledgeType,
      provider_order: input.provider_order
    }
    if (options.retry_failed && existingStatus === 'failed') {
      const retried = await requeueExistingFailedJob(env, existing, retryContext)
      return { ok: true, action: retried.requeued ? 'retried' : 'idempotent', job: publicJob(retried.job || existing) }
    }
    if (options.retry_failed && existingStatus === 'done' && await placeholderKnowledgeForExistingJob(env, existing)) {
      const retried = await requeuePlaceholderDoneJob(env, existing, retryContext)
      return { ok: true, action: retried.requeued ? 'retried' : 'idempotent', job: publicJob(retried.job || existing) }
    }
    return { ok: true, action: 'idempotent', job: publicJob(existing) }
  }

  const id = jobId()
  const payload = {
    sku,
    model_key: modelKey,
    knowledge_type: knowledgeType,
    locale: cleanText(input.locale || 'vi-VN', 20) || 'vi-VN',
    requested_title: cleanText(input.title, 500),
    provider_order: providerOrder(input.provider_order),
    source_context: context,
    output_contract: {
      approval_status: 'draft',
      approved_verbatim: false,
      required_fields: ['title', 'summary', 'content_text', 'content_json']
    },
    grounding_requirements: {
      require_visual_dna: true,
      require_reference_images: true,
      require_exact_reference_image: true,
      require_content_hash: true,
      exact_reference_allowlist: {
        enabled: Boolean(groundingCheck.allowlist_enabled),
        dry_run: Boolean(groundingCheck.allowlist_dry_run),
        enforce: Boolean(groundingCheck.allowlist_enforce)
      }
    },
    grounding_dry_run_summary: groundingCheck.allowlist_enabled
      ? {
          would_block: Boolean(groundingCheck.allowlist_would_block),
          exact_reference_image_count: Number(groundingCheck.allowlist_exact_reference_image_count || 0),
          rejected_reference_image_count: Number(groundingCheck.allowlist_rejected_reference_image_count || 0),
          reject_reason_counts: groundingCheck.allowlist_reject_reason_counts || {}
        }
      : null,
    grounding_audit: buildGroundingAuditSnapshot(context.visual_dna_grounding),
    source_visual_dna_id: sourceVisualDnaId,
    source_dna_version: dnaVersion
  }
  try {
    await env.DB.prepare(`
      INSERT INTO product_ai_jobs
        (id, job_type, status, idempotency_key, semantic_idempotency_key, sku, model_key, knowledge_type, locale,
         priority, payload_json, max_attempts, source_visual_dna_id, dna_version, created_by)
      VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      JOB_TYPE,
      persistedIdempotencyKey,
      semanticIdempotencyKey,
      sku,
      modelKey,
      knowledgeType,
      payload.locale,
      Math.min(Math.max(Number(input.priority || 100) || 100, 1), 1000),
      jsonText(payload),
      Math.min(Math.max(Number(input.max_attempts || 3) || 3, 1), 5),
      sourceVisualDnaId,
      dnaVersion,
      cleanText(actor.id || input.created_by, 160)
    ).run()
  } catch (error) {
    const raced = explicitIdempotencyKey
      ? await env.DB.prepare(
        'SELECT * FROM product_ai_jobs WHERE idempotency_key = ? LIMIT 1'
      ).bind(explicitIdempotencyKey).first()
      : await env.DB.prepare(`
        SELECT *
        FROM product_ai_jobs
        WHERE semantic_idempotency_key = ?
          AND status IN ('queued', 'running', 'completing')
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      `).bind(semanticIdempotencyKey).first()
    if (raced) return { ok: true, action: 'idempotent', job: publicJob(raced) }
    throw error
  }
  return {
    ok: true,
    action: 'created',
    job: publicJob(await env.DB.prepare('SELECT * FROM product_ai_jobs WHERE id = ?').bind(id).first())
  }
}

export async function fanOutKnowledgeJobsForDna(env, visualDna = {}, actor = {}, options = {}) {
  await ensureProductAiJobSchema(env)
  if (!autofanoutEnabled(env)) {
    return { ok: true, enabled: false, reason: 'disabled', items: [], created: 0, retried: 0, idempotent: 0, stale_marked: 0, canceled_stale: 0 }
  }
  const sku = cleanText(visualDna.sku, 160)
  const modelKey = cleanText(visualDna.model_key, 160)
  const dnaVersion = normalizeDnaVersion(visualDna.dna_version)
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
    const staleResult = await stalePreviousKnowledgeState(env, visualDna, knowledgeType, actor)
    staleMarked += Number(staleResult.stale_marked || 0)
    canceledStale += Number(staleResult.canceled_stale || 0)

    const result = await createProductAiJob(env, {
      sku,
      model_key: modelKey,
      knowledge_type: knowledgeType,
      locale: 'vi-VN',
      source_visual_dna_id: visualDna.id,
      dna_version: dnaVersion,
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
    await recordProductEvent(env, {
      product_key: cleanText(visualDna.product_key, 300),
      sku,
      entity_type: 'visual_dna',
      entity_id: String(visualDna.id || ''),
      event_type: 'knowledge_fanout_created',
      actor_type: actor.type,
      actor_id: actor.id,
      source: 'product_core',
      payload: {
        dna_version: dnaVersion,
        knowledge_type: knowledgeType,
        action: result?.action || 'unknown',
        job_id: job?.id || null,
        error: result?.ok === false ? (result.error || 'fanout_job_create_failed') : ''
      }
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

export async function listProductAiJobs(env, filters = {}) {
  await ensureProductAiJobSchema(env)
  const conditions = []
  const params = []
  if (filters.status && filters.status !== 'all') {
    conditions.push('status = ?')
    params.push(cleanText(filters.status, 40))
  }
  if (filters.sku) {
    conditions.push('sku = ?')
    params.push(cleanText(filters.sku, 160))
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  const limit = Math.min(Math.max(Number(filters.limit || 50) || 50, 1), 100)
  const { results } = await env.DB.prepare(`
    SELECT * FROM product_ai_jobs
    ${where}
    ORDER BY priority ASC, created_at DESC
    LIMIT ?
  `).bind(...params, limit).all()
  return (results || []).map(row => publicJob(row))
}

export async function getProductAiJob(env, id) {
  await ensureProductAiJobSchema(env)
  const row = await env.DB.prepare('SELECT * FROM product_ai_jobs WHERE id = ?').bind(cleanText(id, 160)).first()
  return row ? publicJob(row) : null
}

export async function claimProductAiJob(env, input = {}) {
  await ensureProductAiJobSchema(env)
  const leaseOwner = cleanText(input.runner_id || input.lease_owner, 160)
  if (!leaseOwner) return { ok: false, status: 400, error: 'runner_id_required' }
  const leaseSeconds = Math.min(Math.max(Number(input.lease_seconds || 300) || 300, 90), 900)
  const now = isoNow()
  const activeLease = await env.DB.prepare(`
    SELECT id, lease_expires_at
    FROM product_ai_jobs
    WHERE status = 'running'
      AND lease_owner = ?
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at > ?
    ORDER BY lease_expires_at DESC, updated_at DESC
    LIMIT 1
  `).bind(leaseOwner, now).first()
  if (activeLease?.id) {
    return {
      ok: true,
      job: null,
      runner_busy: true,
      active_job_id: cleanText(activeLease.id, 160),
      active_lease_expires_at: cleanText(activeLease.lease_expires_at, 80) || null
    }
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const candidate = await env.DB.prepare(`
      SELECT id
      FROM product_ai_jobs
      WHERE attempt_count < max_attempts
        AND (
          (status = 'queued' AND (next_retry_at IS NULL OR next_retry_at <= ?))
          OR (status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
        )
      ORDER BY
        priority ASC,
        CASE WHEN status = 'running' THEN 0 ELSE 1 END ASC,
        CASE WHEN status = 'running' THEN lease_expires_at ELSE '' END ASC,
        CASE WHEN status = 'queued' THEN created_at ELSE '' END ASC,
        created_at ASC,
        id ASC
      LIMIT 1
    `).bind(now, now).first()
    if (!candidate?.id) return { ok: true, job: null }

    const token = leaseToken()
    const expiresAt = new Date(Date.now() + leaseSeconds * 1000).toISOString()
    const update = await env.DB.prepare(`
      UPDATE product_ai_jobs
      SET status = 'running', lease_owner = ?, lease_token = ?, lease_expires_at = ?,
          attempt_count = attempt_count + 1, error_code = '', error_message = '',
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND attempt_count < max_attempts
        AND (
          (status = 'queued' AND (next_retry_at IS NULL OR next_retry_at <= ?))
          OR (status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
        )
    `).bind(leaseOwner, token, expiresAt, candidate.id, now, now).run()
    if (Number(update?.meta?.changes || 0) !== 1) continue
    const leased = await env.DB.prepare('SELECT * FROM product_ai_jobs WHERE id = ?').bind(candidate.id).first()
    if (!leased) continue
    const claimCheck = await liveGroundingForJob(env, publicJob(leased, true))
    if (!claimCheck.ok) {
      const retry = !claimCheck.permanent && Number(leased?.attempt_count || 0) < Number(leased?.max_attempts || 3)
      const nextStatus = retry ? 'queued' : 'failed'
      const retryAt = retry ? new Date(Date.now() + 60000).toISOString() : null
      await env.DB.prepare(`
        UPDATE product_ai_jobs
        SET status = ?, payload_json = ?, result_json = ?, error_code = ?, error_message = ?,
            lease_owner = '', lease_token = NULL, lease_expires_at = NULL, next_retry_at = ?,
            completed_at = CASE WHEN ? = 'failed' THEN CURRENT_TIMESTAMP ELSE NULL END,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'running' AND lease_owner = ? AND lease_token = ?
      `).bind(
        nextStatus,
        leased?.payload_json || '{}',
        jsonText({
          grounding: claimCheck.validation || {},
          audit: claimCheck.audit || {},
        }),
        cleanText(claimCheck.error_code || (retry ? 'live_grounding_retry' : 'grounding_requirements_missing'), 120),
        cleanText(claimCheck.message, 2000),
        retryAt,
        nextStatus,
        leased.id,
        leased.lease_owner,
        leased.lease_token
      ).run()
      await upsertDnaKnowledgeSyncState(env, {
        sku: leased.sku,
        model_key: leased.model_key,
        dna_version: leased.dna_version,
        knowledge_type: leased.knowledge_type,
        ai_job_id: leased.id,
        knowledge_id: leased.knowledge_id,
        status: retry ? 'pending' : 'failed'
      })
      continue
    }
    const refreshedPayload = claimCheck.payload && typeof claimCheck.payload === 'object'
      ? claimCheck.payload
      : parseJson(leased?.payload_json, {})
    await env.DB.prepare(`
      UPDATE product_ai_jobs
      SET payload_json = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'running' AND lease_owner = ? AND lease_token = ?
    `).bind(
      jsonText(refreshedPayload),
      leased.id,
      leased.lease_owner,
      leased.lease_token
    ).run()
    const refreshed = await env.DB.prepare('SELECT * FROM product_ai_jobs WHERE id = ?').bind(candidate.id).first()
    if (!refreshed) continue
    return { ok: true, job: publicJob(refreshed, true) }
  }
  return { ok: true, job: null }
}

export async function heartbeatProductAiJob(env, id, input = {}) {
  await ensureProductAiJobSchema(env)
  const leaseOwner = cleanText(input.runner_id || input.lease_owner, 160)
  const token = cleanText(input.lease_token, 160)
  const leaseSeconds = Math.min(Math.max(Number(input.lease_seconds || 300) || 300, 90), 900)
  const expiresAt = new Date(Date.now() + leaseSeconds * 1000).toISOString()
  const result = await env.DB.prepare(`
    UPDATE product_ai_jobs
    SET lease_expires_at = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = 'running' AND lease_owner = ? AND lease_token = ?
  `).bind(expiresAt, cleanText(id, 160), leaseOwner, token).run()
  if (Number(result?.meta?.changes || 0) !== 1) {
    return { ok: false, status: 409, error: 'job_lease_conflict' }
  }
  return { ok: true, id: cleanText(id, 160), lease_expires_at: expiresAt }
}

export async function completeProductAiJob(env, id, input = {}) {
  await ensureProductAiJobSchema(env)
  const job = await env.DB.prepare(`
    SELECT * FROM product_ai_jobs
    WHERE id = ? AND status = 'running' AND lease_owner = ? AND lease_token = ?
  `).bind(
    cleanText(id, 160),
    cleanText(input.runner_id || input.lease_owner, 160),
    cleanText(input.lease_token, 160)
  ).first()
  if (!job) return { ok: false, status: 409, error: 'job_lease_conflict' }

  const requestedStatus = cleanText(input.status || 'failed', 40).toLowerCase()
  if (requestedStatus === 'done') {
    const generated = safeRunnerResult(input.result)
    if (generated && typeof generated === 'object' && !Array.isArray(generated)) {
      generated.audit = {
        ...buildGroundingAuditSnapshot(parseJson(job.payload_json, {}).source_context?.visual_dna_grounding || {}, {
          live_recheck_performed_at: cleanText(generated.audit?.live_recheck_performed_at, 80),
          live_recheck_result: cleanText(generated.audit?.live_recheck_result, 80),
          generated_at: cleanText(generated.audit?.generated_at, 80) || isoNow()
        }),
        ...(generated.audit && typeof generated.audit === 'object' ? generated.audit : {})
      }
    }
    if (!validGeneratedResult(generated)) {
      const invalid = await env.DB.prepare(`
        UPDATE product_ai_jobs
        SET status = 'failed', error_code = 'result_invalid', error_message = ?,
            result_json = ?, lease_owner = '', lease_token = NULL, lease_expires_at = NULL,
            completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'running' AND lease_owner = ? AND lease_token = ?
      `).bind(
        'AI result is missing required draft fields.',
        jsonText(generated),
        job.id,
        job.lease_owner,
        job.lease_token
      ).run()
      if (Number(invalid?.meta?.changes || 0) !== 1) {
        return { ok: false, status: 409, error: 'job_lease_conflict' }
      }
      await upsertDnaKnowledgeSyncState(env, {
        sku: job.sku,
        model_key: job.model_key,
        dna_version: job.dna_version,
        knowledge_type: job.knowledge_type,
        ai_job_id: job.id,
        knowledge_id: job.knowledge_id,
        status: 'failed'
      })
      return { ok: false, status: 422, error: 'result_invalid' }
    }

    const completing = await env.DB.prepare(`
      UPDATE product_ai_jobs
      SET status = 'completing', updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'running' AND lease_owner = ? AND lease_token = ?
    `).bind(job.id, job.lease_owner, job.lease_token).run()
    if (Number(completing?.meta?.changes || 0) !== 1) {
      return { ok: false, status: 409, error: 'job_lease_conflict' }
    }

    let created
    try {
      const duplicate = await existingKnowledgeForJob(env, job)
      if (duplicate?.id) {
        created = { ok: true, action: 'unchanged', knowledge: duplicate }
      } else {
        created = await createProductKnowledge(env, {
          sku: job.sku,
          model_key: job.model_key,
          locale: job.locale,
          knowledge_type: job.knowledge_type,
          title: cleanText(generated.title, 500),
          summary: cleanText(generated.summary, 2000),
          content_text: cleanText(generated.content_text, 30000),
          content_json: generated.content_json,
          approved_verbatim: false,
          source_visual_dna_id: job.source_visual_dna_id,
          source_dna_version: job.dna_version,
          created_by: `ai_pool:${cleanText(input.provider, 40) || 'unknown'}`
        }, {
          type: 'service',
          id: `ai_pool:${cleanText(input.provider, 40) || 'unknown'}`
        })
      }
    } catch (error) {
      created = {
        ok: false,
        error: 'knowledge_materialization_exception',
        message: cleanText(error?.message, 1000)
      }
    }
    if (!created?.ok || !created.knowledge?.id) {
      await env.DB.prepare(`
        UPDATE product_ai_jobs
        SET status = 'failed', result_json = ?, error_code = 'knowledge_materialization_failed',
            error_message = ?, lease_owner = '', lease_token = NULL, lease_expires_at = NULL,
            completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'completing' AND lease_token = ?
      `).bind(
        jsonText(generated),
        cleanText(created?.message || created?.error || 'Product Knowledge draft could not be stored.', 2000),
        job.id,
        job.lease_token
      ).run()
      await upsertDnaKnowledgeSyncState(env, {
        sku: job.sku,
        model_key: job.model_key,
        dna_version: job.dna_version,
        knowledge_type: job.knowledge_type,
        ai_job_id: job.id,
        knowledge_id: job.knowledge_id,
        status: 'failed'
      })
      return {
        ok: false,
        status: Number(created?.status || 422),
        error: 'knowledge_materialization_failed'
      }
    }
    const completed = await env.DB.prepare(`
      UPDATE product_ai_jobs
      SET status = 'done', result_json = ?, knowledge_id = ?, error_code = '', error_message = '',
          lease_owner = '', lease_token = NULL, lease_expires_at = NULL, next_retry_at = NULL,
          completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'completing' AND lease_token = ?
    `).bind(jsonText(generated), created.knowledge.id, job.id, job.lease_token).run()
    if (Number(completed?.meta?.changes || 0) !== 1) {
      return { ok: false, status: 409, error: 'job_completion_conflict' }
    }
    await upsertDnaKnowledgeSyncState(env, {
      sku: job.sku,
      model_key: job.model_key,
      dna_version: job.dna_version,
      knowledge_type: job.knowledge_type,
      ai_job_id: job.id,
      knowledge_id: created.knowledge.id,
      status: syncStateStatusFromJob('done', created.knowledge.id)
    })
    return {
      ok: true,
      id: job.id,
      status: 'done',
      knowledge_id: created.knowledge.id,
      approval_status: 'draft'
    }
  }

  const retry = requestedStatus === 'retry' && Number(job.attempt_count || 0) < Number(job.max_attempts || 3)
  const nextStatus = retry ? 'queued' : 'failed'
  const retryAt = retry
    ? cleanText(input.next_retry_at, 80) || new Date(Date.now() + 60000 * Math.max(1, Number(job.attempt_count || 1))).toISOString()
    : null
  const released = await env.DB.prepare(`
    UPDATE product_ai_jobs
    SET status = ?, result_json = ?, error_code = ?, error_message = ?,
        lease_owner = '', lease_token = NULL, lease_expires_at = NULL, next_retry_at = ?,
        completed_at = CASE WHEN ? = 'failed' THEN CURRENT_TIMESTAMP ELSE NULL END,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = 'running' AND lease_owner = ? AND lease_token = ?
  `).bind(
    nextStatus,
    jsonText(safeRunnerResult(input.result)),
    cleanText(input.error_code || (retry ? 'retry_requested' : 'runner_failed'), 120),
    cleanText(input.error_message || input.message, 2000),
    retryAt,
    nextStatus,
    job.id,
    job.lease_owner,
    job.lease_token
  ).run()
  if (Number(released?.meta?.changes || 0) !== 1) {
    return { ok: false, status: 409, error: 'job_lease_conflict' }
  }
  await upsertDnaKnowledgeSyncState(env, {
    sku: job.sku,
    model_key: job.model_key,
    dna_version: job.dna_version,
    knowledge_type: job.knowledge_type,
    ai_job_id: job.id,
    knowledge_id: job.knowledge_id,
    status: retry ? 'pending' : 'failed'
  })
  return { ok: true, id: job.id, status: nextStatus, next_retry_at: retryAt }
}
