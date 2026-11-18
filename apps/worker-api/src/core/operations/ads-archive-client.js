const ARCHIVE_ENABLED_VALUE = 'true'

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function trimTrailingSlash(value) {
  return cleanText(value).replace(/\/+$/, '')
}

async function sha256Hex(payload) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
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

export function isExternalAdsArchiveEnabled(env = {}) {
  return cleanText(env.ADS_ARCHIVE_EXTERNAL_ENABLED).toLowerCase() === ARCHIVE_ENABLED_VALUE &&
    Boolean(trimTrailingSlash(env.ADS_ARCHIVE_API_URL)) &&
    Boolean(cleanText(env.ADS_ARCHIVE_HMAC_SECRET))
}

export async function buildAdsArchiveSignedHeaders(secret, rawBody, timestamp = Date.now()) {
  const timestampText = String(timestamp)
  return {
    'content-type': 'application/json',
    'x-shv-timestamp': timestampText,
    'x-shv-signature': await hmacHex(secret, `${timestampText}.${rawBody}`)
  }
}

export async function putExternalAdsArchiveObject(env = {}, entry = {}) {
  if (!isExternalAdsArchiveEnabled(env)) return null

  const apiUrl = trimTrailingSlash(env.ADS_ARCHIVE_API_URL)
  const rawBody = JSON.stringify({
    archive_key: cleanText(entry.archive_key),
    table_name: cleanText(entry.table_name),
    action_type: cleanText(entry.action_type),
    content_type: cleanText(entry.content_type) || 'application/x-ndjson; charset=utf-8',
    source: cleanText(entry.source) || 'huyvan-worker-api',
    source_account_id: cleanText(entry.source_account_id),
    idempotency_key: cleanText(entry.idempotency_key),
    row_count: Number(entry.row_count || 0) || 0,
    approx_bytes: Number(entry.approx_bytes || 0) || 0,
    min_row_id: Number(entry.min_row_id || 0) || 0,
    max_row_id: Number(entry.max_row_id || 0) || 0,
    min_date: cleanText(entry.min_date),
    max_date: cleanText(entry.max_date),
    payload: String(entry.payload ?? '')
  })

  const response = await fetch(`${apiUrl}/v1/ads-archives`, {
    method: 'POST',
    headers: await buildAdsArchiveSignedHeaders(cleanText(env.ADS_ARCHIVE_HMAC_SECRET), rawBody),
    body: rawBody
  })

  if (!response.ok) {
    throw new Error(`ads_archive_external_write_failed:${response.status}`)
  }

  const body = await response.json()
  const receipt = body?.data
  const payload = String(entry.payload ?? '')
  const bytes = new TextEncoder().encode(payload).byteLength
  const expectedSha = await sha256Hex(payload)
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
      cleanText(receipt.archive_key) !== cleanText(entry.archive_key) ||
      cleanText(receipt.idempotency_key) !== cleanText(entry.idempotency_key) ||
      receipt.row_count !== Number(entry.row_count) ||
      receipt.approx_bytes !== Number(entry.approx_bytes) ||
      receipt.payload_bytes !== bytes ||
      cleanText(receipt.object_sha256).toLowerCase() !== expectedSha ||
      cleanText(receipt.archive_state) !== 'uploaded') {
    throw new Error('ads_archive_external_receipt_mismatch')
  }
  return receipt
}
