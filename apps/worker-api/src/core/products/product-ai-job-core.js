import { getExternalProductBySku } from '../external/product-core.js'
import {
  createProductKnowledge,
  getVisualDnaForSku,
  listProductKnowledge
} from './product-core-workflow.js'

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
const PROVIDERS = new Set(['claude', 'chatgpt'])
let schemaReady = false

function cleanText(value, limit = 2000) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim().slice(0, limit)
}

function parseJson(value, fallback) {
  if (value == null || value === '') return fallback
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

function jsonText(value, fallback = {}) {
  try {
    return JSON.stringify(value ?? fallback)
  } catch {
    return JSON.stringify(fallback)
  }
}

function isoNow() {
  return new Date().toISOString()
}

function jobId() {
  return `paij_${crypto.randomUUID().replaceAll('-', '')}`
}

function leaseToken() {
  return crypto.randomUUID().replaceAll('-', '')
}

function providerOrder(value) {
  const raw = Array.isArray(value) ? value : []
  const result = []
  for (const item of raw) {
    const provider = cleanText(item, 40).toLowerCase()
    if (PROVIDERS.has(provider) && !result.includes(provider)) result.push(provider)
  }
  return result.length ? result : ['claude', 'chatgpt']
}

function publicJob(row = {}, includeLease = false) {
  const result = {
    id: row.id,
    job_type: row.job_type,
    status: row.status,
    idempotency_key: row.idempotency_key,
    sku: row.sku,
    model_key: row.model_key,
    knowledge_type: row.knowledge_type,
    locale: row.locale,
    priority: Number(row.priority || 100),
    payload: parseJson(row.payload_json, {}),
    result: parseJson(row.result_json, {}),
    error_code: row.error_code || '',
    error_message: row.error_message || '',
    attempt_count: Number(row.attempt_count || 0),
    max_attempts: Number(row.max_attempts || 3),
    lease_owner: row.lease_owner || '',
    lease_expires_at: row.lease_expires_at || null,
    next_retry_at: row.next_retry_at || null,
    knowledge_id: row.knowledge_id == null ? null : Number(row.knowledge_id),
    created_by: row.created_by || '',
    created_at: row.created_at,
    updated_at: row.updated_at,
    completed_at: row.completed_at || null
  }
  if (includeLease) result.lease_token = row.lease_token || ''
  return result
}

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
      error_code TEXT DEFAULT '',
      error_message TEXT DEFAULT '',
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      lease_owner TEXT DEFAULT '',
      lease_token TEXT,
      lease_expires_at TEXT,
      next_retry_at TEXT,
      knowledge_id INTEGER,
      created_by TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      completed_at TEXT
    )
  `).run()
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_product_ai_jobs_claim
    ON product_ai_jobs(status, next_retry_at, lease_expires_at, priority, created_at)
  `).run()
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_product_ai_jobs_product
    ON product_ai_jobs(sku, model_key, knowledge_type, created_at)
  `).run()
  schemaReady = true
}

async function sourceContext(env, input) {
  const sku = cleanText(input.sku, 160)
  const modelKey = cleanText(input.model_key || input.model, 160)
  const [product, visualDna, approvedKnowledge] = await Promise.all([
    getExternalProductBySku(env, sku),
    getVisualDnaForSku(env, sku, { model_key: modelKey }),
    listProductKnowledge(env, { sku, model_key: modelKey, status: 'approved', limit: 50 })
  ])
  return {
    product: {
      sku: product.sku,
      name: product.name,
      category: product.category,
      description: product.description,
      images: product.images,
      status: product.status,
      stock: product.stock,
      available_stock: product.availableStock,
      prompt_assets: product.promptAssets
    },
    visual_dna: visualDna || null,
    approved_knowledge: approvedKnowledge,
    operator_context: input.source_context && typeof input.source_context === 'object'
      ? input.source_context
      : {}
  }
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

  const idempotencyKey = cleanText(
    options.idempotency_key || input.idempotency_key || `product-ai:${crypto.randomUUID()}`,
    240
  )
  const existing = await env.DB.prepare(
    'SELECT * FROM product_ai_jobs WHERE idempotency_key = ? LIMIT 1'
  ).bind(idempotencyKey).first()
  if (existing) return { ok: true, action: 'idempotent', job: publicJob(existing) }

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
    }
  }
  try {
    await env.DB.prepare(`
      INSERT INTO product_ai_jobs
        (id, job_type, status, idempotency_key, sku, model_key, knowledge_type, locale,
         priority, payload_json, max_attempts, created_by)
      VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      JOB_TYPE,
      idempotencyKey,
      sku,
      modelKey,
      knowledgeType,
      payload.locale,
      Math.min(Math.max(Number(input.priority || 100) || 100, 1), 1000),
      jsonText(payload),
      Math.min(Math.max(Number(input.max_attempts || 3) || 3, 1), 5),
      cleanText(actor.id || input.created_by, 160)
    ).run()
  } catch (error) {
    const raced = await env.DB.prepare(
      'SELECT * FROM product_ai_jobs WHERE idempotency_key = ? LIMIT 1'
    ).bind(idempotencyKey).first()
    if (raced) return { ok: true, action: 'idempotent', job: publicJob(raced) }
    throw error
  }
  return {
    ok: true,
    action: 'created',
    job: publicJob(await env.DB.prepare('SELECT * FROM product_ai_jobs WHERE id = ?').bind(id).first())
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

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const now = isoNow()
    const candidate = await env.DB.prepare(`
      SELECT id
      FROM product_ai_jobs
      WHERE attempt_count < max_attempts
        AND (
          (status = 'queued' AND (next_retry_at IS NULL OR next_retry_at <= ?))
          OR (status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
        )
      ORDER BY priority ASC, created_at ASC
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
    return { ok: true, job: publicJob(leased, true) }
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

function validGeneratedResult(value) {
  return value && typeof value === 'object' &&
    cleanText(value.title, 500) &&
    cleanText(value.content_text, 30000) &&
    value.content_json != null
}

function safeRunnerResult(value) {
  if (!value || typeof value !== 'object') return {}
  const result = { ...value }
  delete result.lease_token
  return result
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
        created_by: `ai_pool:${cleanText(input.provider, 40) || 'unknown'}`
      }, {
        type: 'service',
        id: `ai_pool:${cleanText(input.provider, 40) || 'unknown'}`
      })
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
  return { ok: true, id: job.id, status: nextStatus, next_retry_at: retryAt }
}
