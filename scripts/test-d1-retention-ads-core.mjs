import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { runD1RetentionMaintenance } from '../apps/worker-api/src/core/operations/d1-retention-core.js'
import { writeJson } from './test-output.mjs'

const retentionSource = readFileSync('apps/worker-api/src/core/operations/d1-retention-ads-core.js', 'utf8')
const metricsSource = readFileSync('apps/worker-api/src/routes/ads/dashboard-metrics.js', 'utf8')
const retentionMigration = readFileSync('scripts/d1-maintenance/sql/20260906_ads_retention_raw_payload_index.sql', 'utf8')
const campaignCompactionStart = retentionSource.indexOf('export async function compactHistoricalAdsRawData')
const hourlyCompactionStart = retentionSource.indexOf('export async function compactHistoricalAdsHourlyRawData')
assert.ok(campaignCompactionStart >= 0 && hourlyCompactionStart > campaignCompactionStart)
const campaignCompactionSource = retentionSource.slice(campaignCompactionStart, hourlyCompactionStart)
assert.match(campaignCompactionSource, /AND raw_data <> ''\s+AND raw_data <> '\{\}'/)
assert.doesNotMatch(campaignCompactionSource, /COALESCE\(raw_data, ''\) NOT IN/)
assert.match(metricsSource, /CREATE INDEX IF NOT EXISTS idx_ads_campaign_snapshots_raw_retention/)
assert.match(metricsSource, /WHERE raw_data <> '' AND raw_data <> '\{\}'/)
assert.match(retentionMigration, /idx_ads_campaign_snapshots_raw_retention/)
assert.match(retentionMigration, /ON marketplace_ads_campaign_snapshots\(snapshot_date, id\)/)
assert.match(retentionMigration, /WHERE raw_data <> '' AND raw_data <> '\{\}'/)

function buildRows() {
  return {
    campaignRows: [
      {
        id: 101,
        platform: 'shopee',
        shop: 'test-shop',
        campaign_id: 'campaign-old',
        campaign_name: 'Old campaign',
        campaign_type: 'product',
        product_sku: 'SKU-OLD',
        product_name: 'Old product',
        snapshot_date: '2026-06-01',
        raw_data: JSON.stringify({ detail: 'c'.repeat(240) })
      },
      {
        id: 102,
        platform: 'shopee',
        shop: 'test-shop',
        campaign_id: 'campaign-new',
        campaign_name: 'New campaign',
        campaign_type: 'product',
        product_sku: 'SKU-NEW',
        product_name: 'New product',
        snapshot_date: '2026-06-20',
        raw_data: JSON.stringify({ detail: 'n'.repeat(240) })
      }
    ],
    hourlyRows: [
      {
        id: 201,
        platform: 'shopee',
        shop: 'test-shop',
        snapshot_date: '2026-06-01',
        hour: 9,
        spend: 12000,
        revenue: 50000,
        orders: 2,
        impressions: 1000,
        clicks: 20,
        ctr: 2,
        cpc: 600,
        cvr: 10,
        roas: 4.16,
        raw_data: JSON.stringify({ hourly_payload: 'h'.repeat(240) })
      },
      {
        id: 202,
        platform: 'shopee',
        shop: 'test-shop',
        snapshot_date: '2026-06-25',
        hour: 10,
        spend: 9000,
        revenue: 30000,
        orders: 1,
        impressions: 700,
        clicks: 14,
        ctr: 2,
        cpc: 642,
        cvr: 7,
        roas: 3.33,
        raw_data: JSON.stringify({ hourly_payload: 'r'.repeat(240) })
      }
    ]
  }
}

function createMockEnv() {
  const state = {
    ...buildRows(),
    archiveRows: [],
    r2Objects: new Map(),
    events: []
  }

  const DB = {
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim()
      let params = []
      return {
        bind(...values) {
          params = values
          return this
        },
        async all() {
          if (normalized.includes('FROM marketplace_webhook_events')) {
            return { results: [] }
          }
          if (normalized.includes('FROM marketplace_push_sync_queue')) {
            return { results: [] }
          }
          if (normalized.includes('FROM order_workflow_mutation_audit')) {
            return { results: [] }
          }
          if (normalized.includes('FROM marketplace_ads_campaign_snapshots')) {
            const cutoffDate = String(params[0] || '')
            const limit = Number(params.at(-1))
            return {
              results: state.campaignRows
                .filter(row => row.snapshot_date < cutoffDate && row.raw_data !== '{}')
                .slice(0, limit)
            }
          }
          if (normalized.includes('FROM marketplace_ads_hourly_snapshots')) {
            const cutoffDate = String(params[0] || '')
            const limit = Number(params.at(-1))
            return {
              results: state.hourlyRows
                .filter(row => row.snapshot_date < cutoffDate && row.raw_data !== '{}')
                .slice(0, limit)
            }
          }
          if (normalized.includes('FROM ads_action_logs')) {
            return { results: [] }
          }
          if (normalized.includes('FROM jobs')) {
            return { results: [] }
          }
          if (normalized.includes('FROM order_analytics')) {
            return { results: [] }
          }
          throw new Error(`Unexpected all query: ${normalized}`)
        },
        async run() {
          if (normalized.startsWith('CREATE TABLE') || normalized.startsWith('CREATE INDEX')) {
            state.events.push('schema')
            return { success: true }
          }
          if (normalized.startsWith('INSERT INTO d1_retention_archive_objects')) {
            state.archiveRows.push(params)
            state.events.push('metadata')
            return { success: true }
          }
          if (normalized.startsWith('UPDATE marketplace_ads_campaign_snapshots')) {
            const id = Number(params[0])
            const expectedRaw = String(params[1] ?? '')
            let changes = 0
            for (const row of state.campaignRows) {
              if (row.id === id && row.raw_data === expectedRaw) {
                row.raw_data = '{}'
                changes += 1
              }
            }
            state.events.push('campaign_compact')
            return { success: true, meta: { changes } }
          }
          if (normalized.startsWith('UPDATE marketplace_ads_hourly_snapshots')) {
            const id = Number(params[0])
            const expectedRaw = String(params[1] ?? '')
            let changes = 0
            for (const row of state.hourlyRows) {
              if (row.id === id && row.raw_data === expectedRaw) {
                row.raw_data = '{}'
                changes += 1
              }
            }
            state.events.push('hourly_compact')
            return { success: true, meta: { changes } }
          }
          throw new Error(`Unexpected run query: ${normalized}`)
        }
      }
    }
  }

  DB.batch = async statements => {
    const results = []
    for (const statement of statements) results.push(await statement.run())
    return results
  }

  const STORAGE = {
    async put(key, payload) {
      state.r2Objects.set(key, payload)
      state.events.push('archive')
    },
    async get(key) {
      const payload = state.r2Objects.get(key)
      if (payload == null) return null
      return { text: async () => payload }
    }
  }

  return { env: { DB, STORAGE }, state }
}

{
  const { env, state } = createMockEnv()
  const result = await runD1RetentionMaintenance(env, {
    now: new Date('2026-07-05T00:00:00.000Z'),
    default_lanes: false,
    ads_snapshots: {
      retention_days: 30,
      batch_size: 10,
      dry_run: true
    },
    ads_hourly_snapshots: {
      retention_days: 30,
      batch_size: 10,
      dry_run: true
    }
  })

  assert.equal(result.ads_snapshots.cutoff_date, '2026-06-05')
  assert.equal(result.ads_snapshots.rows_compacted, 1)
  assert.equal(result.ads_hourly_snapshots.rows_compacted, 1)
  assert.equal(result.archive_objects, 0)
  assert.equal(state.r2Objects.size, 0)
  assert.equal(state.archiveRows.length, 0)
  assert.equal(state.campaignRows[0].raw_data.includes('cccc'), true)
  assert.equal(state.hourlyRows[0].raw_data.includes('hhhh'), true)
}

{
  const { env, state } = createMockEnv()
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const parsedBody = JSON.parse(init.body)
    calls.push({
      url: String(url),
      body: parsedBody,
      hasSignature: Boolean(init.headers['x-shv-signature'])
    })
    return new Response(JSON.stringify({
      data: {
        archive_key: parsedBody.archive_key,
        idempotency_key: parsedBody.idempotency_key,
        row_count: parsedBody.row_count,
        approx_bytes: parsedBody.approx_bytes,
        payload_bytes: Buffer.byteLength(parsedBody.payload, 'utf8'),
        object_sha256: createHash('sha256').update(parsedBody.payload).digest('hex'),
        archive_state: 'uploaded'
      }
    }), {
      status: 201,
      headers: { 'content-type': 'application/json' }
    })
  }

  try {
    env.ADS_ARCHIVE_EXTERNAL_ENABLED = 'true'
    env.ADS_ARCHIVE_API_URL = 'https://ads-archive.example'
    env.ADS_ARCHIVE_HMAC_SECRET = 'test-secret'

    const result = await runD1RetentionMaintenance(env, {
      now: new Date('2026-07-05T00:00:00.000Z'),
      default_lanes: false,
      ads_snapshots: {
        retention_days: 30,
        batch_size: 10
      }
    })

    assert.equal(result.ads_snapshots.archive_objects, 1)
    assert.equal(result.ads_snapshots.rows_compacted, 1)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://ads-archive.example/v1/ads-archives')
    assert.equal(calls[0].body.table_name, 'marketplace_ads_campaign_snapshots')
    assert.equal(calls[0].body.action_type, 'compact_raw_data')
    assert.equal(calls[0].body.row_count, 1)
    assert.equal(calls[0].hasSignature, true)
    assert.equal(state.r2Objects.size, 0)
    assert.equal(state.archiveRows.length, 1)
    assert.equal(state.campaignRows[0].raw_data, '{}')
  } finally {
    globalThis.fetch = originalFetch
  }
}

{
  const { env, state } = createMockEnv()
  const result = await runD1RetentionMaintenance(env, {
    now: new Date('2026-07-05T00:00:00.000Z'),
    default_lanes: false,
    ads_snapshots: { batch_size: 10 },
    ads_hourly_snapshots: { batch_size: 10 }
  })

  assert.equal(result.ads_snapshots.cutoff_date, '2026-06-05')
  assert.equal(result.ads_snapshots.rows_compacted, 1)
  assert.equal(result.ads_hourly_snapshots.archive_objects, 1)
  assert.equal(result.ads_hourly_snapshots.rows_compacted, 1)
  assert.equal(result.archive_objects, 2)
  assert.equal(state.r2Objects.size, 2)
  assert.equal(state.archiveRows.length, 2)
  assert.deepEqual(state.archiveRows.map(row => row[0]), [
    'marketplace_ads_campaign_snapshots',
    'marketplace_ads_hourly_snapshots'
  ])
  assert.equal(state.campaignRows[0].raw_data, '{}')
  assert.equal(state.campaignRows[1].raw_data.includes('nnnn'), true)
  assert.equal(state.hourlyRows[0].raw_data, '{}')
  assert.equal(state.hourlyRows[1].raw_data.includes('rrrr'), true)
}

{
  // The former ADS Archive Worker is no longer present in the live account.
  // A missing remote must never trigger local fallback or source-row compaction.
  const { env, state } = createMockEnv()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('not found', { status: 404 })
  try {
    env.ADS_ARCHIVE_EXTERNAL_ENABLED = 'true'
    env.ADS_ARCHIVE_API_URL = 'https://ads-archive.example'
    env.ADS_ARCHIVE_HMAC_SECRET = 'test-secret'
    await assert.rejects(runD1RetentionMaintenance(env, {
      now: new Date('2026-07-05T00:00:00.000Z'),
      default_lanes: false,
      ads_snapshots: { retention_days: 30, batch_size: 10 }
    }), /ads_archive_external_write_failed:404/)
    assert.equal(state.campaignRows[0].raw_data.includes('cccc'), true)
    assert.equal(state.events.includes('campaign_compact'), false)
    assert.equal(state.archiveRows.length, 0)
    assert.equal(state.r2Objects.size, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
}

{
  const originalFetch = globalThis.fetch
  try {
    for (const corrupted of ['archive_key', 'idempotency_key', 'row_count',
      'approx_bytes', 'payload_bytes', 'object_sha256', 'archive_state']) {
      const { env, state } = createMockEnv()
      env.ADS_ARCHIVE_EXTERNAL_ENABLED = 'true'
      env.ADS_ARCHIVE_API_URL = 'https://ads-archive.example'
      env.ADS_ARCHIVE_HMAC_SECRET = 'test-secret'
      globalThis.fetch = async (_url, init) => {
        const request = JSON.parse(init.body)
        const data = {
          archive_key: request.archive_key,
          idempotency_key: request.idempotency_key,
          row_count: request.row_count,
          approx_bytes: request.approx_bytes,
          payload_bytes: Buffer.byteLength(request.payload, 'utf8'),
          object_sha256: createHash('sha256').update(request.payload).digest('hex'),
          archive_state: 'uploaded'
        }
        data[corrupted] = corrupted === 'archive_key' ? 'wrong' :
          corrupted === 'idempotency_key' ? 'wrong' :
          corrupted === 'archive_state' ? 'incomplete' :
          corrupted === 'object_sha256' ? '0'.repeat(64) : -1
        return new Response(JSON.stringify({ data }), {
          status: 200, headers: { 'content-type': 'application/json' }
        })
      }
      await assert.rejects(runD1RetentionMaintenance(env, {
        now: new Date('2026-07-05T00:00:00.000Z'),
        default_lanes: false,
        ads_snapshots: { retention_days: 30, batch_size: 10 }
      }), /ads_archive_external_receipt_mismatch/)
      assert.equal(state.events.includes('campaign_compact'), false, corrupted)
      assert.equal(state.archiveRows.length, 0, corrupted)
      assert.equal(state.r2Objects.size, 0, corrupted)
      assert.equal(state.campaignRows[0].raw_data.includes('cccc'), true, corrupted)
    }
  } finally {
    globalThis.fetch = originalFetch
  }
}

writeJson({
  ok: true,
  cases: [
    'ads_campaign_retention_days_override_dry_run',
    'ads_default_campaign_and_hourly_retention_use_30_days',
    'ads_archive_external_hmac_client_when_enabled',
    'ads_archive_external_missing_worker_fails_closed',
    'ads_archive_external_mismatched_receipt_fails_closed'
  ]
})
