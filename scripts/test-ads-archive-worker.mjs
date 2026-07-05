import assert from 'node:assert/strict'
import nodeCrypto from 'node:crypto'
import { writeJson } from './test-output.mjs'

if (!globalThis.crypto) {
  Object.defineProperty(globalThis, 'crypto', {
    value: nodeCrypto.webcrypto
  })
}

const { default: worker } = await import('../apps/ads-archive-worker/src/index.js')

const TEST_SECRET = 'test-secret-for-ads-archive-worker'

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

async function signedHeaders(body, secret = TEST_SECRET) {
  const timestamp = String(Date.now())
  return {
    'content-type': 'application/json',
    'x-shv-timestamp': timestamp,
    'x-shv-signature': await hmacHex(secret, `${timestamp}.${body}`)
  }
}

function createMockEnv() {
  const state = {
    r2Objects: new Map(),
    rows: [],
    schemaWrites: 0
  }

  const ADS_ARCHIVE_R2 = {
    async put(key, payload, options = {}) {
      state.r2Objects.set(key, { payload, options })
    }
  }

  const ADS_INDEX_DB = {
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim()
      let params = []
      return {
        bind(...values) {
          params = values
          return this
        },
        async run() {
          if (normalized.startsWith('CREATE TABLE') || normalized.startsWith('CREATE INDEX')) {
            state.schemaWrites += 1
            return { success: true }
          }
          if (normalized.startsWith('INSERT INTO ads_archive_objects')) {
            const [
              archive_id,
              archive_key,
              table_name,
              action_type,
              source,
              source_account_id,
              object_sha256,
              idempotency_key,
              row_count,
              approx_bytes,
              payload_bytes,
              min_row_id,
              max_row_id,
              min_date,
              max_date,
              archive_state,
              created_at
            ] = params
            state.rows.push({
              archive_id,
              archive_key,
              table_name,
              action_type,
              source,
              source_account_id,
              object_sha256,
              idempotency_key,
              row_count,
              approx_bytes,
              payload_bytes,
              min_row_id,
              max_row_id,
              min_date,
              max_date,
              archive_state,
              created_at
            })
            return { success: true }
          }
          throw new Error(`Unexpected run query: ${normalized}`)
        },
        async first() {
          if (normalized.includes('WHERE idempotency_key = ?')) {
            return state.rows.find(row => row.idempotency_key === params[0]) || null
          }
          if (normalized.includes('WHERE archive_id = ?')) {
            return state.rows.find(row => row.archive_id === params[0]) || null
          }
          throw new Error(`Unexpected first query: ${normalized}`)
        }
      }
    }
  }

  return {
    env: {
      ADS_ARCHIVE_R2,
      ADS_INDEX_DB,
      ADS_ARCHIVE_HMAC_SECRET: TEST_SECRET
    },
    state
  }
}

function buildArchiveBody(overrides = {}) {
  return {
    archive_key: 'archives/d1/marketplace_ads_campaign_snapshots/2026-07-05/compact_raw_data-test.ndjson',
    table_name: 'marketplace_ads_campaign_snapshots',
    action_type: 'compact_raw_data',
    source: 'worker-api-test',
    source_account_id: 'main-account',
    idempotency_key: 'marketplace_ads_campaign_snapshots:1',
    row_count: 1,
    approx_bytes: 123,
    min_row_id: 10,
    max_row_id: 10,
    min_date: '2026-06-01',
    max_date: '2026-06-01',
    payload: '{"id":10,"raw_data":{"ok":true}}',
    ...overrides
  }
}

async function postArchive(env, body) {
  const rawBody = JSON.stringify(body)
  return worker.fetch(new Request('https://archive.test/v1/ads-archives', {
    method: 'POST',
    headers: await signedHeaders(rawBody),
    body: rawBody
  }), env)
}

{
  const { env } = createMockEnv()
  const response = await worker.fetch(new Request('https://archive.test/health'), env)
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.bindings.d1, true)
  assert.equal(body.bindings.r2, true)
  assert.equal(body.bindings.signing_secret, true)
}

{
  const { env } = createMockEnv()
  const response = await worker.fetch(new Request('https://archive.test/v1/ads-archives', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(buildArchiveBody())
  }), env)
  const body = await response.json()
  assert.equal(response.status, 401)
  assert.equal(body.error.code, 'invalid_signature_timestamp')
}

{
  const { env, state } = createMockEnv()
  const response = await postArchive(env, buildArchiveBody({
    archive_key: 'archives/d1/jobs/2026-07-05/bad.ndjson',
    table_name: 'jobs'
  }))
  const body = await response.json()
  assert.equal(response.status, 422)
  assert.equal(body.error.code, 'validation_error')
  assert.equal(state.r2Objects.size, 0)
  assert.equal(state.rows.length, 0)
}

{
  const { env, state } = createMockEnv()
  const response = await postArchive(env, buildArchiveBody())
  const body = await response.json()
  assert.equal(response.status, 201)
  assert.equal(body.meta.idempotent_replay, false)
  assert.equal(body.data.table_name, 'marketplace_ads_campaign_snapshots')
  assert.equal(body.data.archive_state, 'uploaded')
  assert.equal(state.r2Objects.size, 1)
  assert.equal(state.rows.length, 1)
  assert.equal(state.rows[0].object_sha256.length, 64)

  const replay = await postArchive(env, buildArchiveBody())
  const replayBody = await replay.json()
  assert.equal(replay.status, 200)
  assert.equal(replayBody.meta.idempotent_replay, true)
  assert.equal(state.r2Objects.size, 1)
  assert.equal(state.rows.length, 1)

  const getTimestamp = String(Date.now())
  const getResponse = await worker.fetch(new Request(`https://archive.test/v1/ads-archives/${body.data.archive_id}`, {
    method: 'GET',
    headers: {
      'x-shv-timestamp': getTimestamp,
      'x-shv-signature': await hmacHex(TEST_SECRET, `${getTimestamp}.`)
    }
  }), env)
  const getBody = await getResponse.json()
  assert.equal(getResponse.status, 200)
  assert.equal(getBody.data.archive_id, body.data.archive_id)
}

writeJson({
  ok: true,
  cases: [
    'health_reports_bindings_without_secrets',
    'unsigned_archive_post_rejected',
    'unsafe_table_and_key_rejected',
    'archive_write_indexes_d1_and_r2',
    'idempotent_replay_does_not_duplicate',
    'signed_archive_lookup'
  ]
})
