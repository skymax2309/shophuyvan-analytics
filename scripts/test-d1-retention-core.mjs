import assert from 'node:assert/strict'
import { runD1RetentionMaintenance } from '../apps/worker-api/src/core/operations/d1-retention-core.js'

function buildWebhookRows(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    platform: 'shopee',
    shop: 'test-shop',
    shop_id: '1',
    event_code: 'order_status',
    event_group: 'order',
    action_taken: 'queued',
    entity_id: `entity-${index + 1}`,
    order_id: `order-${index + 1}`,
    status: 'processed',
    verified: 1,
    received_mode: 'webhook',
    message: '',
    payload: JSON.stringify({ index }),
    processed_at: '2026-05-01 00:00:00'
  }))
}

function buildAdsRows(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1000,
    platform: 'shopee',
    shop: 'test-shop',
    campaign_id: `campaign-${index + 1}`,
    campaign_name: `Campaign ${index + 1}`,
    campaign_type: 'product',
    product_sku: `SKU-${index + 1}`,
    product_name: `Product ${index + 1}`,
    snapshot_date: '2026-04-01',
    raw_data: JSON.stringify({ item_id: index + 1, budget: 100000 })
  }))
}

function createMockEnv(options = {}) {
  const state = {
    webhookRows: buildWebhookRows(2),
    adsRows: buildAdsRows(501),
    archiveRows: [],
    r2Objects: new Map(),
    events: [],
    mutationBatchSizes: [],
    failNextCompact: Boolean(options.failNextCompact)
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
            const limit = Number(params.at(-1))
            return { results: state.webhookRows.slice(0, limit) }
          }
          if (normalized.includes('FROM marketplace_ads_campaign_snapshots')) {
            const limit = Number(params.at(-1))
            return {
              results: state.adsRows
                .filter(row => row.raw_data !== '{}')
                .slice(0, limit)
            }
          }
          throw new Error(`Unexpected all query: ${normalized}`)
        },
        async run() {
          if (normalized.startsWith('CREATE TABLE') || normalized.startsWith('CREATE INDEX')) {
            return { success: true }
          }
          if (normalized.startsWith('INSERT INTO d1_retention_archive_objects')) {
            state.archiveRows.push(params)
            state.events.push('metadata')
            return { success: true }
          }
          if (normalized.startsWith('DELETE FROM marketplace_webhook_events')) {
            const ids = new Set(params.map(Number))
            state.mutationBatchSizes.push(params.length)
            state.webhookRows = state.webhookRows.filter(row => !ids.has(row.id))
            state.events.push('delete')
            return { success: true }
          }
          if (normalized.startsWith('UPDATE marketplace_ads_campaign_snapshots')) {
            if (state.failNextCompact) {
              state.failNextCompact = false
              throw new Error('forced_compact_failure')
            }
            const ids = new Set(params.map(Number))
            state.mutationBatchSizes.push(params.length)
            for (const row of state.adsRows) {
              if (ids.has(row.id)) row.raw_data = '{}'
            }
            state.events.push('compact')
            return { success: true }
          }
          throw new Error(`Unexpected run query: ${normalized}`)
        }
      }
    }
  }

  const STORAGE = {
    async put(key, payload) {
      state.r2Objects.set(key, payload)
      state.events.push('archive')
    }
  }

  return { env: { DB, STORAGE }, state }
}

function firstIndexAfter(events, target, afterIndex) {
  for (let index = afterIndex + 1; index < events.length; index += 1) {
    if (events[index] === target) return index
  }
  return -1
}

{
  const { env, state } = createMockEnv()
  const result = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z')
  })

  assert.equal(result.status, 'ok')
  assert.equal(result.webhook.rows_deleted, 2)
  assert.equal(result.ads_snapshots.rows_compacted, 501)
  assert.equal(result.archive_objects, 7)
  assert.equal(state.webhookRows.length, 0)
  assert.equal(state.adsRows.filter(row => row.raw_data !== '{}').length, 0)
  assert.equal(Math.max(...state.mutationBatchSizes), 100)
  assert.equal(state.r2Objects.size, 7)

  const firstDelete = state.events.indexOf('delete')
  const firstCompact = state.events.indexOf('compact')
  assert.ok(state.events.lastIndexOf('archive', firstDelete) >= 0)
  assert.ok(state.events.lastIndexOf('archive', firstCompact) >= 0)
  assert.ok(firstIndexAfter(state.events, 'metadata', firstDelete) > firstDelete)
  assert.ok(firstIndexAfter(state.events, 'metadata', firstCompact) > firstCompact)

  const secondRun = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:05:00.000Z')
  })
  assert.equal(secondRun.webhook.rows_deleted, 0)
  assert.equal(secondRun.ads_snapshots.rows_compacted, 0)
  assert.equal(state.r2Objects.size, 7)
}

{
  const { env } = createMockEnv()
  const result = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    ads_snapshots: { max_batches: 1 }
  })
  assert.equal(result.ads_snapshots.rows_compacted, 100)
  assert.equal(result.archive_objects, 2)
}

{
  const { env, state } = createMockEnv({ failNextCompact: true })
  state.webhookRows = []
  await assert.rejects(
    runD1RetentionMaintenance(env, {
      now: new Date('2026-06-23T00:00:00.000Z'),
      ads_snapshots: { max_batches: 1, batch_size: 100 }
    }),
    /forced_compact_failure/
  )
  assert.equal(state.archiveRows.length, 0)
  assert.equal(state.r2Objects.size, 1)
  assert.equal(state.adsRows.filter(row => row.raw_data !== '{}').length, 501)
}

{
  const result = await runD1RetentionMaintenance({ DB: {} })
  assert.deepEqual(result, { status: 'skipped', reason: 'storage_unavailable' })
}

console.log(JSON.stringify({
  ok: true,
  cases: [
    'archive_before_d1_mutation',
    'metadata_only_after_successful_mutation',
    'safe_sql_batch_size_under_d1_bind_limit',
    'supports_manual_batch_limits',
    'idempotent_after_delete_or_compaction',
    'storage_binding_required'
  ]
}, null, 2))
