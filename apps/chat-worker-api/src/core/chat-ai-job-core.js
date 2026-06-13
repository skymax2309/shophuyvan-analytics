import { cleanText, newChatId, nowIso } from './message-normalize.js'

const JOB_TYPE = 'chat_ai_suggestion'
const PROVIDERS = new Set(['chatgpt', 'claude'])
let schemaReady = false

function memoryStore(env = {}) {
  env.__CHAT_CORE_MEMORY = env.__CHAT_CORE_MEMORY || {}
  env.__CHAT_CORE_MEMORY.chat_ai_jobs = env.__CHAT_CORE_MEMORY.chat_ai_jobs || []
  env.__CHAT_CORE_MEMORY.ai_suggestions = env.__CHAT_CORE_MEMORY.ai_suggestions || []
  return env.__CHAT_CORE_MEMORY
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

function jobId() {
  return newChatId('caij').replace(/-/g, '')
}

function leaseToken() {
  return crypto.randomUUID().replaceAll('-', '')
}

function providerOrder(value) {
  const raw = Array.isArray(value) ? value : []
  const result = []
  for (const item of raw) {
    const provider = cleanText(item).toLowerCase()
    if (PROVIDERS.has(provider) && !result.includes(provider)) result.push(provider)
  }
  return result.length ? result : ['chatgpt', 'claude']
}

function safeRunnerResult(value) {
  const result = value && typeof value === 'object' ? { ...value } : {}
  delete result.lease_token
  return result
}

function generatedText(value) {
  if (!value || typeof value !== 'object') return ''
  return cleanText(
    value.text ||
    value.content ||
    value.answer ||
    value.message ||
    value?.choices?.[0]?.message?.content
  ).slice(0, 12000)
}

function publicSuggestion(row = null) {
  if (!row) return null
  return {
    id: row.id,
    conversation_id: row.conversation_id || '',
    message_id: row.message_id || '',
    suggested_text: row.suggested_text || '',
    prompt_context: parseJson(row.prompt_context, {}),
    policy_status: row.policy_status || 'needs_review',
    final_state: row.final_state || 'draft',
    created_at: row.created_at || '',
    updated_at: row.updated_at || ''
  }
}

function publicJob(row = {}, includeLease = false, suggestion = null) {
  const result = {
    id: row.id,
    job_type: row.job_type || JOB_TYPE,
    status: row.status || 'queued',
    idempotency_key: row.idempotency_key || '',
    conversation_id: row.conversation_id || '',
    message_id: row.message_id || '',
    channel: row.channel || '',
    shop_id: row.shop_id || '',
    customer_message_created_at: row.customer_message_created_at || '',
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
    suggestion_id: row.suggestion_id || null,
    suggestion,
    created_by: row.created_by || '',
    created_at: row.created_at || '',
    updated_at: row.updated_at || '',
    completed_at: row.completed_at || null
  }
  if (includeLease) result.lease_token = row.lease_token || ''
  return result
}

export async function ensureChatAiJobSchema(env) {
  if (!env?.DB) {
    memoryStore(env || {})
    return
  }
  if (schemaReady || env.__CHAT_AI_JOBS_READY) return
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS chat_ai_jobs (
      id TEXT PRIMARY KEY,
      job_type TEXT NOT NULL DEFAULT 'chat_ai_suggestion',
      status TEXT NOT NULL DEFAULT 'queued',
      idempotency_key TEXT NOT NULL UNIQUE,
      conversation_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      channel TEXT DEFAULT '',
      shop_id TEXT DEFAULT '',
      customer_message_created_at TEXT DEFAULT '',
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
      suggestion_id TEXT,
      created_by TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      completed_at TEXT
    )
  `).run()
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_chat_ai_jobs_claim
    ON chat_ai_jobs(status, next_retry_at, lease_expires_at, priority, created_at)
  `).run()
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_chat_ai_jobs_conversation
    ON chat_ai_jobs(conversation_id, message_id, created_at)
  `).run()
  schemaReady = true
  env.__CHAT_AI_JOBS_READY = true
}

async function suggestionById(env, id) {
  const suggestionId = cleanText(id)
  if (!suggestionId) return null
  if (!env?.DB) {
    return publicSuggestion(memoryStore(env).ai_suggestions.find(item => item.id === suggestionId) || null)
  }
  const row = await env.DB.prepare('SELECT * FROM ai_suggestions WHERE id = ?').bind(suggestionId).first()
  return publicSuggestion(row)
}

export async function createChatAiJob(env, input = {}, actor = {}, options = {}) {
  await ensureChatAiJobSchema(env)
  const conversationId = cleanText(input.conversation_id)
  const messageId = cleanText(input.message_id)
  if (!conversationId || !messageId) return { ok: false, status: 400, error: 'conversation_message_required' }
  const idempotencyKey = cleanText(
    options.idempotency_key || input.idempotency_key || `chat-ai:${conversationId}:${messageId}`,
    240
  )
  const payload = {
    ...(input.payload && typeof input.payload === 'object' ? input.payload : {}),
    provider_order: providerOrder(input.provider_order || input.payload?.provider_order)
  }
  if (!env?.DB) {
    const store = memoryStore(env)
    const existing = store.chat_ai_jobs.find(item => item.idempotency_key === idempotencyKey)
    if (existing) return { ok: true, action: 'idempotent', job: publicJob(existing, false, await suggestionById(env, existing.suggestion_id)) }
    const row = {
      id: jobId(),
      job_type: JOB_TYPE,
      status: 'queued',
      idempotency_key: idempotencyKey,
      conversation_id: conversationId,
      message_id: messageId,
      channel: cleanText(input.channel),
      shop_id: cleanText(input.shop_id),
      customer_message_created_at: cleanText(input.customer_message_created_at),
      priority: Math.min(Math.max(Number(input.priority || 100) || 100, 1), 1000),
      payload_json: jsonText(payload),
      result_json: '{}',
      attempt_count: 0,
      max_attempts: Math.min(Math.max(Number(input.max_attempts || 3) || 3, 1), 5),
      created_by: cleanText(actor.id || input.created_by, 160),
      created_at: nowIso(),
      updated_at: nowIso()
    }
    store.chat_ai_jobs.push(row)
    return { ok: true, action: 'created', job: publicJob(row) }
  }

  const existing = await env.DB.prepare(
    'SELECT * FROM chat_ai_jobs WHERE idempotency_key = ? LIMIT 1'
  ).bind(idempotencyKey).first()
  if (existing) return { ok: true, action: 'idempotent', job: publicJob(existing, false, await suggestionById(env, existing.suggestion_id)) }

  const id = jobId()
  try {
    await env.DB.prepare(`
      INSERT INTO chat_ai_jobs
        (id, job_type, status, idempotency_key, conversation_id, message_id, channel, shop_id,
         customer_message_created_at, priority, payload_json, max_attempts, created_by)
      VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      JOB_TYPE,
      idempotencyKey,
      conversationId,
      messageId,
      cleanText(input.channel),
      cleanText(input.shop_id),
      cleanText(input.customer_message_created_at),
      Math.min(Math.max(Number(input.priority || 100) || 100, 1), 1000),
      jsonText(payload),
      Math.min(Math.max(Number(input.max_attempts || 3) || 3, 1), 5),
      cleanText(actor.id || input.created_by, 160)
    ).run()
  } catch (error) {
    const raced = await env.DB.prepare('SELECT * FROM chat_ai_jobs WHERE idempotency_key = ? LIMIT 1').bind(idempotencyKey).first()
    if (raced) return { ok: true, action: 'idempotent', job: publicJob(raced, false, await suggestionById(env, raced.suggestion_id)) }
    throw error
  }
  const row = await env.DB.prepare('SELECT * FROM chat_ai_jobs WHERE id = ?').bind(id).first()
  return { ok: true, action: 'created', job: publicJob(row) }
}

export async function getChatAiJob(env, id) {
  await ensureChatAiJobSchema(env)
  const target = cleanText(id)
  if (!target) return null
  if (!env?.DB) {
    const row = memoryStore(env).chat_ai_jobs.find(item => item.id === target)
    return row ? publicJob(row, false, await suggestionById(env, row.suggestion_id)) : null
  }
  const row = await env.DB.prepare('SELECT * FROM chat_ai_jobs WHERE id = ?').bind(target).first()
  return row ? publicJob(row, false, await suggestionById(env, row.suggestion_id)) : null
}

export async function listChatAiJobs(env, filters = {}) {
  await ensureChatAiJobSchema(env)
  const status = cleanText(filters.status)
  const conversationId = cleanText(filters.conversation_id)
  const limit = Math.min(Math.max(Number(filters.limit || 50) || 50, 1), 100)
  if (!env?.DB) {
    return memoryStore(env).chat_ai_jobs
      .filter(row => (!status || status === 'all' || row.status === status) && (!conversationId || row.conversation_id === conversationId))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, limit)
      .map(row => publicJob(row))
  }
  const clauses = []
  const binds = []
  if (status && status !== 'all') {
    clauses.push('status = ?')
    binds.push(status)
  }
  if (conversationId) {
    clauses.push('conversation_id = ?')
    binds.push(conversationId)
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const { results } = await env.DB.prepare(`
    SELECT * FROM chat_ai_jobs
    ${where}
    ORDER BY created_at DESC
    LIMIT ?
  `).bind(...binds, limit).all()
  return (results || []).map(row => publicJob(row))
}

export async function claimChatAiJob(env, input = {}) {
  await ensureChatAiJobSchema(env)
  const leaseOwner = cleanText(input.runner_id || input.lease_owner)
  if (!leaseOwner) return { ok: false, status: 400, error: 'runner_id_required' }
  const leaseSeconds = Math.min(Math.max(Number(input.lease_seconds || 300) || 300, 90), 900)
  if (!env?.DB) {
    const now = nowIso()
    const row = memoryStore(env).chat_ai_jobs
      .filter(item => Number(item.attempt_count || 0) < Number(item.max_attempts || 3))
      .filter(item => (item.status === 'queued' && (!item.next_retry_at || item.next_retry_at <= now)) ||
        (item.status === 'running' && item.lease_expires_at && item.lease_expires_at <= now))
      .sort((a, b) => Number(a.priority || 100) - Number(b.priority || 100) || String(a.created_at).localeCompare(String(b.created_at)))[0]
    if (!row) return { ok: true, job: null }
    row.status = 'running'
    row.lease_owner = leaseOwner
    row.lease_token = leaseToken()
    row.lease_expires_at = new Date(Date.now() + leaseSeconds * 1000).toISOString()
    row.attempt_count = Number(row.attempt_count || 0) + 1
    row.updated_at = nowIso()
    return { ok: true, job: publicJob(row, true) }
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const now = nowIso()
    const candidate = await env.DB.prepare(`
      SELECT id
      FROM chat_ai_jobs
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
      UPDATE chat_ai_jobs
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
    const leased = await env.DB.prepare('SELECT * FROM chat_ai_jobs WHERE id = ?').bind(candidate.id).first()
    return { ok: true, job: publicJob(leased, true) }
  }
  return { ok: true, job: null }
}

export async function heartbeatChatAiJob(env, id, input = {}) {
  await ensureChatAiJobSchema(env)
  const leaseOwner = cleanText(input.runner_id || input.lease_owner)
  const token = cleanText(input.lease_token)
  const leaseSeconds = Math.min(Math.max(Number(input.lease_seconds || 300) || 300, 90), 900)
  const expiresAt = new Date(Date.now() + leaseSeconds * 1000).toISOString()
  if (!env?.DB) {
    const row = memoryStore(env).chat_ai_jobs.find(item => item.id === cleanText(id))
    if (!row || row.status !== 'running' || row.lease_owner !== leaseOwner || row.lease_token !== token) {
      return { ok: false, status: 409, error: 'job_lease_conflict' }
    }
    row.lease_expires_at = expiresAt
    row.updated_at = nowIso()
    return { ok: true, id: row.id, lease_expires_at: expiresAt }
  }
  const result = await env.DB.prepare(`
    UPDATE chat_ai_jobs
    SET lease_expires_at = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = 'running' AND lease_owner = ? AND lease_token = ?
  `).bind(expiresAt, cleanText(id), leaseOwner, token).run()
  if (Number(result?.meta?.changes || 0) !== 1) return { ok: false, status: 409, error: 'job_lease_conflict' }
  return { ok: true, id: cleanText(id), lease_expires_at: expiresAt }
}

export async function completeChatAiJob(env, id, input = {}, hooks = {}) {
  await ensureChatAiJobSchema(env)
  const target = cleanText(id)
  const leaseOwner = cleanText(input.runner_id || input.lease_owner)
  const token = cleanText(input.lease_token)
  const requestedStatus = cleanText(input.status || 'failed').toLowerCase()
  const generated = safeRunnerResult(input.result)

  const loadRunning = async () => {
    if (!env?.DB) {
      return memoryStore(env).chat_ai_jobs.find(item =>
        item.id === target && item.status === 'running' && item.lease_owner === leaseOwner && item.lease_token === token
      ) || null
    }
    return env.DB.prepare(`
      SELECT * FROM chat_ai_jobs
      WHERE id = ? AND status = 'running' AND lease_owner = ? AND lease_token = ?
    `).bind(target, leaseOwner, token).first()
  }
  const job = await loadRunning()
  if (!job) return { ok: false, status: 409, error: 'job_lease_conflict' }

  if (requestedStatus === 'done') {
    if (!generatedText(generated)) {
      return releaseChatAiJob(env, job, {
        status: 'failed',
        result: generated,
        error_code: 'result_invalid',
        error_message: 'AI result is missing text.'
      })
    }
    if (!env?.DB) {
      if (job.status !== 'running') return { ok: false, status: 409, error: 'job_completion_conflict' }
      job.status = 'completing'
      job.updated_at = nowIso()
    } else {
      const completing = await env.DB.prepare(`
        UPDATE chat_ai_jobs
        SET status = 'completing', updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'running' AND lease_owner = ? AND lease_token = ?
      `).bind(job.id, job.lease_owner, job.lease_token).run()
      if (Number(completing?.meta?.changes || 0) !== 1) {
        return { ok: false, status: 409, error: 'job_completion_conflict' }
      }
    }
    const materialize = typeof hooks.materialize === 'function'
      ? await hooks.materialize(publicJob(job, true), generated, input)
      : { ok: false, status: 500, error: 'materializer_missing' }
    if (!materialize?.ok || !materialize.suggestion?.id) {
      return finishCompletingChatAiJob(env, job, {
        status: 'failed',
        result: generated,
        error_code: cleanText(materialize?.error || 'suggestion_materialization_failed'),
        error_message: cleanText(materialize?.message || materialize?.error_message || 'Could not save AI suggestion.')
      })
    }
    if (!env?.DB) {
      job.status = 'done'
      job.result_json = jsonText(generated)
      job.suggestion_id = materialize.suggestion.id
      job.error_code = ''
      job.error_message = ''
      job.lease_owner = ''
      job.lease_token = null
      job.lease_expires_at = null
      job.next_retry_at = null
      job.completed_at = nowIso()
      job.updated_at = nowIso()
      return { ok: true, id: job.id, status: 'done', suggestion_id: job.suggestion_id, suggestion: materialize.suggestion }
    }
    const completed = await env.DB.prepare(`
      UPDATE chat_ai_jobs
      SET status = 'done', result_json = ?, suggestion_id = ?, error_code = '', error_message = '',
          lease_owner = '', lease_token = NULL, lease_expires_at = NULL, next_retry_at = NULL,
          completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'completing' AND lease_owner = ? AND lease_token = ?
    `).bind(jsonText(generated), materialize.suggestion.id, job.id, job.lease_owner, job.lease_token).run()
    if (Number(completed?.meta?.changes || 0) !== 1) return { ok: false, status: 409, error: 'job_completion_conflict' }
    return { ok: true, id: job.id, status: 'done', suggestion_id: materialize.suggestion.id, suggestion: materialize.suggestion }
  }

  const retry = requestedStatus === 'retry' && Number(job.attempt_count || 0) < Number(job.max_attempts || 3)
  const retryAt = retry
    ? cleanText(input.next_retry_at) || new Date(Date.now() + 60000 * Math.max(1, Number(job.attempt_count || 1))).toISOString()
    : null
  return releaseChatAiJob(env, job, {
    status: retry ? 'queued' : 'failed',
    result: generated,
    error_code: cleanText(input.error_code || (retry ? 'retry_requested' : 'runner_failed'), 120),
    error_message: cleanText(input.error_message || input.message, 2000),
    next_retry_at: retryAt
  })
}

async function finishCompletingChatAiJob(env, job, next = {}) {
  if (!env?.DB) {
    job.status = next.status
    job.result_json = jsonText(next.result)
    job.error_code = cleanText(next.error_code, 120)
    job.error_message = cleanText(next.error_message, 2000)
    job.lease_owner = ''
    job.lease_token = null
    job.lease_expires_at = null
    job.completed_at = nowIso()
    job.updated_at = nowIso()
    return { ok: false, id: job.id, status: job.status, error: job.error_code }
  }
  const result = await env.DB.prepare(`
    UPDATE chat_ai_jobs
    SET status = ?, result_json = ?, error_code = ?, error_message = ?,
        lease_owner = '', lease_token = NULL, lease_expires_at = NULL,
        completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = 'completing' AND lease_owner = ? AND lease_token = ?
  `).bind(
    next.status,
    jsonText(next.result),
    cleanText(next.error_code, 120),
    cleanText(next.error_message, 2000),
    job.id,
    job.lease_owner,
    job.lease_token
  ).run()
  if (Number(result?.meta?.changes || 0) !== 1) return { ok: false, status: 409, error: 'job_completion_conflict' }
  return { ok: false, id: job.id, status: next.status, error: next.error_code }
}

async function releaseChatAiJob(env, job, next = {}) {
  if (!env?.DB) {
    job.status = next.status
    job.result_json = jsonText(next.result)
    job.error_code = cleanText(next.error_code, 120)
    job.error_message = cleanText(next.error_message, 2000)
    job.lease_owner = ''
    job.lease_token = null
    job.lease_expires_at = null
    job.next_retry_at = next.next_retry_at || null
    job.completed_at = next.status === 'failed' ? nowIso() : null
    job.updated_at = nowIso()
    return { ok: next.status !== 'failed', id: job.id, status: job.status, next_retry_at: job.next_retry_at, error: job.error_code }
  }
  const released = await env.DB.prepare(`
    UPDATE chat_ai_jobs
    SET status = ?, result_json = ?, error_code = ?, error_message = ?,
        lease_owner = '', lease_token = NULL, lease_expires_at = NULL, next_retry_at = ?,
        completed_at = CASE WHEN ? = 'failed' THEN CURRENT_TIMESTAMP ELSE NULL END,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = 'running' AND lease_owner = ? AND lease_token = ?
  `).bind(
    next.status,
    jsonText(next.result),
    cleanText(next.error_code, 120),
    cleanText(next.error_message, 2000),
    next.next_retry_at || null,
    next.status,
    job.id,
    job.lease_owner,
    job.lease_token
  ).run()
  if (Number(released?.meta?.changes || 0) !== 1) return { ok: false, status: 409, error: 'job_lease_conflict' }
  return { ok: next.status !== 'failed', id: job.id, status: next.status, next_retry_at: next.next_retry_at || null, error: next.error_code }
}
