const SERVICE_NAME = 'shv-ads-archive'
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000
const MAX_PAYLOAD_BYTES = 10 * 1024 * 1024

const ALLOWED_TABLES = new Set([
  'marketplace_ads_campaign_snapshots',
  'marketplace_ads_hourly_snapshots',
  'ads_action_logs'
])

const ALLOWED_ACTIONS = new Set([
  'compact_raw_data',
  'compact_payload_columns',
  'manual_compact_raw_data',
  'manual_compact_payload_columns'
])

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...headers
    }
  })
}

function errorResponse(status, code, message, details = undefined) {
  return jsonResponse({
    error: {
      code,
      message,
      ...(details ? { details } : {})
    }
  }, status)
}

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function positiveInt(value, fallback = 0) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback
}

function bytesOf(value) {
  return new TextEncoder().encode(String(value ?? '')).byteLength
}

function normalizeHex(value) {
  return cleanText(value).toLowerCase().replace(/^sha256=/, '')
}

function isSafeArchiveKey(tableName, archiveKey) {
  const key = cleanText(archiveKey)
  if (!key || key.length > 512) return false
  if (key.startsWith('/') || key.includes('\\') || key.includes('..') || key.includes('//')) return false
  return key.startsWith(`archives/d1/${tableName}/`) || key.startsWith(`archives/ads/${tableName}/`)
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  return [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value ?? '')))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function timingSafeEqualHex(left, right) {
  const a = normalizeHex(left)
  const b = normalizeHex(right)
  if (!/^[a-f0-9]+$/.test(a) || !/^[a-f0-9]+$/.test(b)) return false
  let mismatch = a.length === b.length ? 0 : 1
  const max = Math.max(a.length, b.length)
  for (let index = 0; index < max; index += 1) {
    mismatch |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0)
  }
  return mismatch === 0
}

async function verifySignedRequest(request, env, rawBody) {
  const secret = cleanText(env.ADS_ARCHIVE_HMAC_SECRET)
  if (!secret) {
    return {
      ok: false,
      response: errorResponse(503, 'archive_secret_missing', 'ADS archive signing secret is not configured')
    }
  }

  const timestamp = cleanText(request.headers.get('x-shv-timestamp'))
  const signature = cleanText(request.headers.get('x-shv-signature'))
  const timestampMs = Number(timestamp)
  if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > MAX_CLOCK_SKEW_MS) {
    return {
      ok: false,
      response: errorResponse(401, 'invalid_signature_timestamp', 'Request timestamp is missing or expired')
    }
  }
  if (!signature) {
    return {
      ok: false,
      response: errorResponse(401, 'missing_signature', 'Request signature is required')
    }
  }

  const expected = await hmacHex(secret, `${timestamp}.${rawBody}`)
  if (!timingSafeEqualHex(signature, expected)) {
    return {
      ok: false,
      response: errorResponse(401, 'invalid_signature', 'Request signature is invalid')
    }
  }
  return { ok: true }
}

async function ensureSchema(env) {
  if (!env.ADS_INDEX_DB || !env.ADS_ARCHIVE_R2) {
    throw new Error('archive_bindings_missing')
  }

  await env.ADS_INDEX_DB.prepare(`
    CREATE TABLE IF NOT EXISTS ads_archive_objects (
      archive_id TEXT PRIMARY KEY,
      archive_key TEXT NOT NULL UNIQUE,
      table_name TEXT NOT NULL,
      action_type TEXT NOT NULL,
      source TEXT DEFAULT '',
      source_account_id TEXT DEFAULT '',
      object_sha256 TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      row_count INTEGER DEFAULT 0,
      approx_bytes INTEGER DEFAULT 0,
      payload_bytes INTEGER DEFAULT 0,
      min_row_id INTEGER DEFAULT 0,
      max_row_id INTEGER DEFAULT 0,
      min_date TEXT DEFAULT '',
      max_date TEXT DEFAULT '',
      archive_state TEXT DEFAULT 'uploaded',
      created_at TEXT NOT NULL
    )
  `).run()

  await env.ADS_INDEX_DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_ads_archive_objects_lookup
    ON ads_archive_objects(table_name, action_type, created_at DESC)
  `).run()
}

function toPublicRecord(row = {}) {
  return {
    archive_id: cleanText(row.archive_id),
    archive_key: cleanText(row.archive_key),
    table_name: cleanText(row.table_name),
    action_type: cleanText(row.action_type),
    source: cleanText(row.source),
    object_sha256: cleanText(row.object_sha256),
    idempotency_key: cleanText(row.idempotency_key),
    row_count: positiveInt(row.row_count),
    approx_bytes: positiveInt(row.approx_bytes),
    payload_bytes: positiveInt(row.payload_bytes),
    min_row_id: positiveInt(row.min_row_id),
    max_row_id: positiveInt(row.max_row_id),
    min_date: cleanText(row.min_date),
    max_date: cleanText(row.max_date),
    archive_state: cleanText(row.archive_state || 'uploaded'),
    created_at: cleanText(row.created_at)
  }
}

function validateArchiveBody(body) {
  const tableName = cleanText(body.table_name)
  const actionType = cleanText(body.action_type)
  const archiveKey = cleanText(body.archive_key)
  const idempotencyKey = cleanText(body.idempotency_key)
  const payload = String(body.payload ?? '')
  const errors = []

  if (!ALLOWED_TABLES.has(tableName)) errors.push({ field: 'table_name', code: 'not_allowed' })
  if (!ALLOWED_ACTIONS.has(actionType)) errors.push({ field: 'action_type', code: 'not_allowed' })
  if (!isSafeArchiveKey(tableName, archiveKey)) errors.push({ field: 'archive_key', code: 'unsafe_or_wrong_prefix' })
  if (!idempotencyKey || idempotencyKey.length > 180) errors.push({ field: 'idempotency_key', code: 'required_or_too_long' })
  if (!payload) errors.push({ field: 'payload', code: 'required' })
  if (bytesOf(payload) > MAX_PAYLOAD_BYTES) errors.push({ field: 'payload', code: 'too_large' })

  return { ok: errors.length === 0, errors, payload }
}

async function findByIdempotencyKey(env, idempotencyKey) {
  return await env.ADS_INDEX_DB.prepare(`
    SELECT *
    FROM ads_archive_objects
    WHERE idempotency_key = ?
    LIMIT 1
  `).bind(idempotencyKey).first()
}

async function findByArchiveId(env, archiveId) {
  return await env.ADS_INDEX_DB.prepare(`
    SELECT *
    FROM ads_archive_objects
    WHERE archive_id = ?
    LIMIT 1
  `).bind(archiveId).first()
}

async function createArchiveObject(env, body) {
  await ensureSchema(env)

  const existing = await findByIdempotencyKey(env, cleanText(body.idempotency_key))
  if (existing) {
    return {
      status: 200,
      response: {
        data: toPublicRecord(existing),
        meta: { idempotent_replay: true }
      }
    }
  }

  const payload = String(body.payload ?? '')
  const payloadBytes = bytesOf(payload)
  const archiveId = crypto.randomUUID()
  const createdAt = new Date().toISOString()
  const objectSha256 = await sha256Hex(payload)
  const contentType = cleanText(body.content_type) || 'application/x-ndjson; charset=utf-8'

  await env.ADS_ARCHIVE_R2.put(cleanText(body.archive_key), payload, {
    httpMetadata: { contentType },
    customMetadata: {
      archive_id: archiveId,
      table_name: cleanText(body.table_name),
      action_type: cleanText(body.action_type),
      object_sha256: objectSha256
    }
  })

  const record = {
    archive_id: archiveId,
    archive_key: cleanText(body.archive_key),
    table_name: cleanText(body.table_name),
    action_type: cleanText(body.action_type),
    source: cleanText(body.source),
    source_account_id: cleanText(body.source_account_id),
    object_sha256: objectSha256,
    idempotency_key: cleanText(body.idempotency_key),
    row_count: positiveInt(body.row_count),
    approx_bytes: positiveInt(body.approx_bytes, payloadBytes),
    payload_bytes: payloadBytes,
    min_row_id: positiveInt(body.min_row_id),
    max_row_id: positiveInt(body.max_row_id),
    min_date: cleanText(body.min_date),
    max_date: cleanText(body.max_date),
    archive_state: cleanText(body.archive_state) || 'uploaded',
    created_at: createdAt
  }

  await env.ADS_INDEX_DB.prepare(`
    INSERT INTO ads_archive_objects (
      archive_id, archive_key, table_name, action_type, source, source_account_id,
      object_sha256, idempotency_key, row_count, approx_bytes, payload_bytes,
      min_row_id, max_row_id, min_date, max_date, archive_state, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    record.archive_id,
    record.archive_key,
    record.table_name,
    record.action_type,
    record.source,
    record.source_account_id,
    record.object_sha256,
    record.idempotency_key,
    record.row_count,
    record.approx_bytes,
    record.payload_bytes,
    record.min_row_id,
    record.max_row_id,
    record.min_date,
    record.max_date,
    record.archive_state,
    record.created_at
  ).run()

  return {
    status: 201,
    response: {
      data: toPublicRecord(record),
      meta: { idempotent_replay: false }
    }
  }
}

async function handleHealth(env) {
  return jsonResponse({
    ok: true,
    service: SERVICE_NAME,
    bindings: {
      d1: Boolean(env.ADS_INDEX_DB),
      r2: Boolean(env.ADS_ARCHIVE_R2),
      signing_secret: Boolean(env.ADS_ARCHIVE_HMAC_SECRET)
    }
  })
}

async function handleArchiveCreate(request, env) {
  const rawBody = await request.text()
  const signed = await verifySignedRequest(request, env, rawBody)
  if (!signed.ok) return signed.response

  let body
  try {
    body = JSON.parse(rawBody)
  } catch {
    return errorResponse(400, 'invalid_json', 'Request body must be valid JSON')
  }

  const validation = validateArchiveBody(body)
  if (!validation.ok) {
    return errorResponse(422, 'validation_error', 'Archive request validation failed', validation.errors)
  }

  try {
    const result = await createArchiveObject(env, body)
    return jsonResponse(result.response, result.status)
  } catch (error) {
    const code = error?.message === 'archive_bindings_missing' ? 'archive_bindings_missing' : 'archive_write_failed'
    const status = code === 'archive_bindings_missing' ? 503 : 500
    return errorResponse(status, code, 'Archive object could not be written')
  }
}

async function handleArchiveGet(request, env, archiveId) {
  const signed = await verifySignedRequest(request, env, '')
  if (!signed.ok) return signed.response

  try {
    await ensureSchema(env)
    const row = await findByArchiveId(env, cleanText(archiveId))
    if (!row) return errorResponse(404, 'not_found', 'Archive object was not found')
    return jsonResponse({ data: toPublicRecord(row) })
  } catch {
    return errorResponse(500, 'archive_lookup_failed', 'Archive lookup failed')
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204 })
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      return handleHealth(env)
    }

    if (request.method === 'POST' && url.pathname === '/v1/ads-archives') {
      return handleArchiveCreate(request, env)
    }

    const archiveMatch = url.pathname.match(/^\/v1\/ads-archives\/([^/]+)$/)
    if (request.method === 'GET' && archiveMatch) {
      return handleArchiveGet(request, env, archiveMatch[1])
    }

    return errorResponse(404, 'not_found', 'Route not found')
  }
}
