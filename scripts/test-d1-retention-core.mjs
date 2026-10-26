import assert from 'node:assert/strict'
import { runD1RetentionMaintenance } from '../apps/worker-api/src/core/operations/d1-retention-core.js'
import { buildOrderAnalyticsRows } from './test-support/order-analytics-retention-fixture.mjs'
import { writeJson } from './test-output.mjs'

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

function buildPushQueueRows() {
  return [
    {
      id: 4001,
      queue_key: 'push-done-old',
      platform: 'shopee',
      shop: 'test-shop',
      shop_id: '1',
      event_code: 'order_status',
      event_group: 'order',
      action_taken: 'sync_order',
      entity_id: 'entity-done',
      order_id: 'order-done',
      payload: JSON.stringify({ status: 'done', body: 'x'.repeat(120) }),
      status: 'done',
      priority: 50,
      attempts: 1,
      last_error: '',
      result: JSON.stringify({ ok: true }),
      run_after: '',
      created_at: '2026-05-01 00:00:00',
      updated_at: '2026-05-01 00:05:00',
      processed_at: '2026-05-01 00:06:00'
    },
    {
      id: 4002,
      queue_key: 'push-log-only-old',
      platform: 'shopee',
      shop: 'test-shop',
      shop_id: '1',
      event_code: 'unknown_push',
      event_group: 'unknown',
      action_taken: 'log_only',
      entity_id: 'entity-log',
      order_id: '',
      payload: JSON.stringify({ status: 'log_only', body: 'y'.repeat(120) }),
      status: 'log_only',
      priority: 90,
      attempts: 0,
      last_error: '',
      result: '{}',
      run_after: '',
      created_at: '2026-05-01 00:00:00',
      updated_at: '2026-05-01 00:05:00',
      processed_at: '2026-05-01 00:06:00'
    },
    {
      id: 4003,
      queue_key: 'push-skipped-old',
      platform: 'shopee',
      shop: 'test-shop',
      shop_id: '1',
      event_code: 'order_status',
      event_group: 'order',
      action_taken: 'sync_order',
      entity_id: 'entity-skipped',
      order_id: 'order-skipped',
      payload: JSON.stringify({ status: 'skipped', body: 'z'.repeat(120) }),
      status: 'skipped',
      priority: 90,
      attempts: 1,
      last_error: '',
      result: JSON.stringify({ skipped: true }),
      run_after: '',
      created_at: '2026-05-01 00:00:00',
      updated_at: '2026-05-01 00:05:00',
      processed_at: '2026-05-01 00:06:00'
    },
    {
      id: 4004,
      queue_key: 'push-failed-old',
      platform: 'shopee',
      shop: 'test-shop',
      shop_id: '1',
      event_code: 'order_status',
      event_group: 'order',
      action_taken: 'sync_order',
      entity_id: 'entity-failed',
      order_id: 'order-failed',
      payload: JSON.stringify({ status: 'failed', body: 'f'.repeat(120) }),
      status: 'failed',
      priority: 20,
      attempts: 5,
      last_error: 'temporary API error',
      result: '{}',
      run_after: '',
      created_at: '2026-05-01 00:00:00',
      updated_at: '2026-05-01 00:05:00',
      processed_at: '2026-05-01 00:06:00'
    },
    {
      id: 4005,
      queue_key: 'push-queued-old',
      platform: 'shopee',
      shop: 'test-shop',
      shop_id: '1',
      event_code: 'order_status',
      event_group: 'order',
      action_taken: 'sync_order',
      entity_id: 'entity-queued',
      order_id: 'order-queued',
      payload: JSON.stringify({ status: 'queued', body: 'q'.repeat(120) }),
      status: 'queued',
      priority: 10,
      attempts: 0,
      last_error: '',
      result: '{}',
      run_after: '',
      created_at: '2026-05-01 00:00:00',
      updated_at: '2026-05-01 00:05:00',
      processed_at: ''
    },
    {
      id: 4006,
      queue_key: 'push-processing-old',
      platform: 'shopee',
      shop: 'test-shop',
      shop_id: '1',
      event_code: 'order_status',
      event_group: 'order',
      action_taken: 'sync_order',
      entity_id: 'entity-processing',
      order_id: 'order-processing',
      payload: JSON.stringify({ status: 'processing', body: 'p'.repeat(120) }),
      status: 'processing',
      priority: 10,
      attempts: 1,
      last_error: '',
      result: '{}',
      run_after: '',
      created_at: '2026-05-01 00:00:00',
      updated_at: '2026-05-01 00:05:00',
      processed_at: ''
    },
    {
      id: 4007,
      queue_key: 'push-done-recent',
      platform: 'shopee',
      shop: 'test-shop',
      shop_id: '1',
      event_code: 'order_status',
      event_group: 'order',
      action_taken: 'sync_order',
      entity_id: 'entity-recent',
      order_id: 'order-recent',
      payload: JSON.stringify({ status: 'recent', body: 'r'.repeat(120) }),
      status: 'done',
      priority: 50,
      attempts: 1,
      last_error: '',
      result: JSON.stringify({ ok: true }),
      run_after: '',
      created_at: '2026-06-20 00:00:00',
      updated_at: '2026-06-20 00:05:00',
      processed_at: '2026-06-20 00:06:00'
    }
  ]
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

function buildAdsHourlyRows(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1500,
    platform: 'shopee', shop: 'test-shop', snapshot_date: '2026-04-01', hour: index % 24,
    raw_data: JSON.stringify({ hourly_payload: 'h'.repeat(180), index })
  }))
}

function buildJobRows(count) {
  const sizes = [220, 420, 320]
  return Array.from({ length: count }, (_, index) => ({
    id: index + 2000,
    user_id: 'admin',
    shop_name: 'test-shop',
    shop_id: '1',
    platform: 'tiktok',
    task_type: 'sync_detail',
    month: 6,
    year: 2026,
    status: 'completed',
    file_url: '',
    r2_file_key: '',
    created_at: '2026-05-01 00:00:00',
    started_at: '2026-05-01 00:01:00',
    completed_at: '2026-05-01 00:02:00',
    scheduled_at: '',
    from_date: '',
    to_date: '',
    payload: JSON.stringify({
      order_id: `job-order-${index + 1}`,
      long_text: 'x'.repeat(sizes[index] || 220)
    }),
    log_text: `done ${'y'.repeat((sizes[index] || 220) + 40)}`
  }))
}

function buildAdsActionLogRows(count) {
  return Array.from({ length: count }, (_, index) => ({
    action_id: index + 3000,
    platform: 'shopee',
    shop_key: 'test-shop',
    action_type: 'change_budget',
    target_type: 'campaign',
    campaign_id: `campaign-${index + 1}`,
    adgroup_id: '',
    sku_id: `SKU-${index + 1}`,
    before_payload: JSON.stringify({ budget: 100000 + index }),
    proposed_payload: JSON.stringify({ budget: 120000 + index, reason: 'roas_good', detail: 'x'.repeat(180) }),
    write_payload: JSON.stringify({ request_id: `req-${index + 1}`, confirm: true }),
    response_payload: JSON.stringify({ ok: true, message: 'platform confirmed', payload: 'y'.repeat(240) }),
    readback_payload: JSON.stringify({ verified: true, budget: 120000 + index }),
    user_facing_result: 'Đã tăng ngân sách an toàn.',
    status: 'success',
    error_code: '',
    error_message: '',
    created_by: 'automation_cron',
    created_at: '2026-01-10 00:00:00',
    applied_at: '2026-01-10 00:05:00',
    readback_at: '2026-01-10 00:06:00'
  }))
}

function createMockEnv(options = {}) {
  const state = {
    webhookRows: buildWebhookRows(2),
    pushQueueRows: buildPushQueueRows(),
    adsRows: buildAdsRows(501),
    adsHourlyRows: buildAdsHourlyRows(2),
    jobRows: buildJobRows(3),
    adsActionLogRows: buildAdsActionLogRows(2),
    orderAnalyticsRows: buildOrderAnalyticsRows(2),
    dedupeRows: [],
    archiveRows: [],
    r2Objects: new Map(),
    logR2Objects: new Map(),
    logDbQueries: 0,
    events: [],
    schemaWrites: 0,
    mutationBatchSizes: [],
    failNextCompact: Boolean(options.failNextCompact),
    failNextJobCompact: Boolean(options.failNextJobCompact),
    failNextAdsActionCompact: Boolean(options.failNextAdsActionCompact),
    failNextOrderAnalyticsCompact: Boolean(options.failNextOrderAnalyticsCompact),
    corruptArchiveReadback: Boolean(options.corruptArchiveReadback)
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
          if (normalized.includes('FROM marketplace_push_sync_queue')) {
            const cutoffDate = String(params[0] || '')
            const statusMatch = normalized.match(/AND status IN \(([^)]+)\)/)
            if (!statusMatch) throw new Error('retention_query_missing_literal_status_clause')
            const statuses = new Set(statusMatch[1]
              .split(',')
              .map(value => value.trim().replace(/^'(.*)'$/, '$1').replace(/''/g, "'"))
              .filter(Boolean))
            const limit = Number(params.at(-1))
            return {
              results: state.pushQueueRows
                .filter(row => statuses.has(row.status))
                .filter(row => {
                  const dateValue = String(row.processed_at || row.updated_at || row.created_at || '').slice(0, 10)
                  return dateValue && dateValue < cutoffDate
                })
                .slice(0, limit)
            }
          }
          if (normalized.includes('FROM marketplace_ads_campaign_snapshots')) {
            const limit = Number(params.at(-1))
            return {
              results: state.adsRows
                .filter(row => row.raw_data !== '{}')
                .slice(0, limit)
            }
          }
          if (normalized.includes('FROM marketplace_ads_hourly_snapshots')) {
            const limit = Number(params.at(-1))
            return {
              results: state.adsHourlyRows
                .filter(row => row.raw_data !== '{}')
                .slice(0, limit)
            }
          }
          if (normalized.includes('FROM jobs')) {
            const limit = Number(params.at(-1))
            return {
              results: state.jobRows
                .filter(row => !String(row.payload || '').includes('"payload_compacted":true'))
                .sort((left, right) => {
                  const leftSize = String(left.payload || '').length + String(left.log_text || '').length
                  const rightSize = String(right.payload || '').length + String(right.log_text || '').length
                  return rightSize - leftSize
                })
                .slice(0, limit)
            }
          }
          if (normalized.includes('FROM ads_action_logs')) {
            const limit = Number(params.at(-1))
            return {
              results: state.adsActionLogRows
                .filter(row => !String(row.response_payload || '').includes('"payload_compacted":true'))
                .slice(0, limit)
            }
          }
          if (normalized.includes('FROM order_analytics')) {
            const limit = Number(params.at(-1))
            return {
              results: state.orderAnalyticsRows
                .filter(row => !String(row.source_json || '').includes('"payload_compacted":true'))
                .slice(0, limit)
            }
          }
          throw new Error(`Unexpected all query: ${normalized}`)
        },
        async run() {
          if (normalized.startsWith('CREATE TABLE') || normalized.startsWith('CREATE INDEX')) {
            state.schemaWrites += 1
            state.events.push('schema')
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
          if (normalized.startsWith('DELETE FROM marketplace_push_sync_queue')) {
            const ids = new Set(params.map(Number))
            state.mutationBatchSizes.push(params.length)
            state.pushQueueRows = state.pushQueueRows.filter(row => !ids.has(row.id))
            state.events.push('push_queue_delete')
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
          if (normalized.startsWith('UPDATE marketplace_ads_hourly_snapshots')) {
            const ids = new Set(params.map(Number))
            state.mutationBatchSizes.push(params.length)
            for (const row of state.adsHourlyRows) {
              if (ids.has(row.id)) row.raw_data = '{}'
            }
            state.events.push('hourly_compact')
            return { success: true }
          }
          if (normalized.startsWith('UPDATE jobs')) {
            const [payload, logText, id] = this._boundParams || []
            const row = state.jobRows.find(item => item.id === Number(id))
            if (row) {
              row.payload = payload
              row.log_text = logText
            }
            return { success: true }
          }
          if (normalized.startsWith('UPDATE ads_action_logs')) {
            if (state.failNextAdsActionCompact) {
              state.failNextAdsActionCompact = false
              throw new Error('forced_ads_action_compact_failure')
            }
            const [responsePayload, actionId] = this._boundParams || []
            const row = state.adsActionLogRows.find(item => item.action_id === Number(actionId))
            if (row) {
              row.before_payload = '{}'
              row.proposed_payload = '{}'
              row.write_payload = '{}'
              row.response_payload = responsePayload
              row.readback_payload = '{}'
            }
            state.events.push('ads_action_compact')
            return { success: true }
          }
          if (normalized.startsWith('UPDATE order_analytics')) {
            if (state.failNextOrderAnalyticsCompact) {
              state.failNextOrderAnalyticsCompact = false
              throw new Error('forced_order_analytics_compact_failure')
            }
            const [sourceJson, orderSn] = this._boundParams || []
            const row = state.orderAnalyticsRows.find(item => item.order_sn === String(orderSn))
            if (row) row.source_json = sourceJson
            state.events.push('order_analytics_compact')
            return { success: true }
          }
          if (normalized.startsWith('DELETE FROM order_push_dedupe')) {
            const cutoffDate = String(params[0] || '')
            const limit = Number(params[1] || 0)
            const oldKeys = new Set(state.dedupeRows
              .filter(row => {
                const dateValue = String(row.created_at || '').slice(0, 10)
                return dateValue && dateValue < cutoffDate
              })
              .slice(0, limit)
              .map(row => row.dedupe_key))
            const before = state.dedupeRows.length
            state.dedupeRows = state.dedupeRows.filter(row => !oldKeys.has(row.dedupe_key))
            const deleted = before - state.dedupeRows.length
            if (deleted > 0) state.events.push('dedupe_delete')
            return { success: true, meta: { changes: deleted } }
          }
          throw new Error(`Unexpected run query: ${normalized}`)
        }
      }
    }
  }

  DB.batch = async function batch(statements) {
    const firstSql = String(statements?.[0]?._sql || '')
    if (firstSql.includes('UPDATE jobs') && state.failNextJobCompact) {
      state.failNextJobCompact = false
      throw new Error('forced_job_compact_failure')
    }
    state.mutationBatchSizes.push(statements.length)
    if (firstSql.includes('UPDATE jobs')) state.events.push('job_compact')
    for (const statement of statements) {
      await statement.run()
    }
    return { success: true }
  }

  const originalPrepare = DB.prepare.bind(DB)
  DB.prepare = function patchedPrepare(sql) {
    const prepared = originalPrepare(sql)
    const originalBind = prepared.bind
    prepared.bind = function patchedBind(...values) {
      prepared._boundParams = values
      return originalBind.apply(this, values)
    }
    prepared._sql = String(sql)
    return prepared
  }

  const STORAGE = {
    async put(key, payload) {
      state.r2Objects.set(key, payload)
      state.events.push('archive')
    },
    async get(key) {
      const payload = state.r2Objects.get(key)
      if (payload == null) return null
      return {
        text: async () => state.corruptArchiveReadback ? `${payload}corrupt` : payload
      }
    }
  }

  const env = { DB, STORAGE }
  if (options.separateArchiveResources) {
    env.LOG_DB = {
      prepare(sql) {
        state.logDbQueries += 1
        return DB.prepare(sql)
      }
    }
    env.LOG_R2 = {
      async put(key, payload) {
        state.logR2Objects.set(key, payload)
        state.events.push('archive')
      },
      async get(key) {
        const payload = state.logR2Objects.get(key)
        if (payload == null) return null
        return {
          text: async () => state.corruptArchiveReadback ? `${payload}corrupt` : payload
        }
      }
    }
  }

  return { env, state }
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
  assert.equal(result.push_queue.rows_deleted, 3)
  assert.equal(result.ads_snapshots.rows_compacted, 501)
  assert.equal(result.ads_hourly_snapshots.rows_compacted, 2)
  assert.equal(result.ads_action_logs.rows_compacted, 2)
  assert.equal(result.job_history.rows_compacted, 3)
  assert.equal(result.order_analytics.rows_compacted, 2)
  assert.equal(result.archive_objects, 12)
  assert.equal(state.webhookRows.length, 0)
  assert.deepEqual(state.pushQueueRows.map(row => row.id), [4004, 4005, 4006, 4007])
  assert.equal(state.adsRows.filter(row => row.raw_data !== '{}').length, 0)
  assert.equal(state.adsHourlyRows.filter(row => row.raw_data !== '{}').length, 0)
  assert.equal(state.adsActionLogRows.filter(row => !String(row.response_payload || '').includes('"payload_compacted":true')).length, 0)
  assert.equal(state.jobRows.filter(row => !String(row.payload || '').includes('"payload_compacted":true')).length, 0)
  assert.equal(state.orderAnalyticsRows.filter(row => !String(row.source_json || '').includes('"payload_compacted":true')).length, 0)
  assert.equal(Math.max(...state.mutationBatchSizes), 40)
  assert.equal(state.r2Objects.size, 12)

  const firstDelete = state.events.indexOf('delete')
  const firstPushQueueDelete = state.events.indexOf('push_queue_delete')
  const firstCompact = state.events.indexOf('compact')
  const firstHourlyCompact = state.events.indexOf('hourly_compact')
  const firstAdsActionCompact = state.events.indexOf('ads_action_compact')
  const firstJobCompact = state.events.indexOf('job_compact')
  const firstOrderAnalyticsCompact = state.events.indexOf('order_analytics_compact')
  assert.ok(state.events.lastIndexOf('archive', firstDelete) >= 0)
  assert.ok(state.events.lastIndexOf('archive', firstPushQueueDelete) >= 0)
  assert.ok(state.events.lastIndexOf('archive', firstCompact) >= 0)
  assert.ok(state.events.lastIndexOf('archive', firstHourlyCompact) >= 0)
  assert.ok(state.events.lastIndexOf('archive', firstAdsActionCompact) >= 0)
  assert.ok(state.events.lastIndexOf('archive', firstJobCompact) >= 0)
  assert.ok(state.events.lastIndexOf('archive', firstOrderAnalyticsCompact) >= 0)
  assert.ok(firstIndexAfter(state.events, 'metadata', firstDelete) > firstDelete)
  assert.ok(firstIndexAfter(state.events, 'metadata', firstPushQueueDelete) > firstPushQueueDelete)
  assert.ok(firstIndexAfter(state.events, 'metadata', firstCompact) > firstCompact)
  assert.ok(firstIndexAfter(state.events, 'metadata', firstHourlyCompact) > firstHourlyCompact)
  assert.ok(firstIndexAfter(state.events, 'metadata', firstAdsActionCompact) > firstAdsActionCompact)
  assert.ok(firstIndexAfter(state.events, 'metadata', firstJobCompact) > firstJobCompact)
  assert.ok(firstIndexAfter(state.events, 'metadata', firstOrderAnalyticsCompact) > firstOrderAnalyticsCompact)

  const secondRun = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:05:00.000Z')
  })
  assert.equal(secondRun.webhook.rows_deleted, 0)
  assert.equal(secondRun.push_queue.rows_deleted, 0)
  assert.equal(secondRun.ads_snapshots.rows_compacted, 0)
  assert.equal(secondRun.ads_hourly_snapshots.rows_compacted, 0)
  assert.equal(secondRun.ads_action_logs.rows_compacted, 0)
  assert.equal(secondRun.job_history.rows_compacted, 0)
  assert.equal(secondRun.order_analytics.rows_compacted, 0)
  assert.equal(state.r2Objects.size, 12)
}

{
  const { env } = createMockEnv()
  const result = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    default_lanes: false,
    ads_snapshots: { max_batches: 1 }
  })
  assert.equal(result.ads_snapshots.rows_compacted, 100)
  assert.equal(result.archive_objects, 1)
}

{
  const { env, state } = createMockEnv({ failNextAdsActionCompact: true })
  state.webhookRows = []
  state.adsRows = []
  state.jobRows = []
  state.orderAnalyticsRows = []
  await assert.rejects(
    runD1RetentionMaintenance(env, {
      now: new Date('2026-06-23T00:00:00.000Z'),
      default_lanes: false,
      ads_action_logs: { max_batches: 1, batch_size: 25 }
    }),
    /forced_ads_action_compact_failure/
  )
  assert.equal(state.archiveRows.length, 0)
  assert.equal(state.r2Objects.size, 1)
  assert.equal(state.adsActionLogRows.filter(row => !String(row.response_payload || '').includes('"payload_compacted":true')).length, 2)
}

{
  const { env, state } = createMockEnv({ failNextCompact: true })
  state.webhookRows = []
  state.adsActionLogRows = []
  state.orderAnalyticsRows = []
  await assert.rejects(
    runD1RetentionMaintenance(env, {
      now: new Date('2026-06-23T00:00:00.000Z'),
      default_lanes: false,
      ads_snapshots: { max_batches: 1, batch_size: 100 }
    }),
    /forced_compact_failure/
  )
  assert.equal(state.archiveRows.length, 0)
  assert.equal(state.r2Objects.size, 1)
  assert.equal(state.adsRows.filter(row => row.raw_data !== '{}').length, 501)
}

{
  const { env, state } = createMockEnv({ corruptArchiveReadback: true })
  state.webhookRows = []
  state.pushQueueRows = []
  state.adsRows = []
  state.adsHourlyRows = []
  state.adsActionLogRows = []
  state.jobRows = []
  await assert.rejects(
    runD1RetentionMaintenance(env, {
      now: new Date('2026-06-23T00:00:00.000Z'),
      default_lanes: false,
      order_analytics: { retention_days: 1, max_batches: 1, batch_size: 2 }
    }),
    /archive_readback_hash_mismatch/
  )
  assert.equal(state.orderAnalyticsRows.filter(row => String(row.source_json || '').includes('"payload_compacted":true')).length, 0)
  assert.equal(state.archiveRows.length, 0)
}

{
  const { env, state } = createMockEnv()
  state.webhookRows = []
  state.adsRows = []
  state.adsActionLogRows = []
  state.orderAnalyticsRows = []
  const targetedRun = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    default_lanes: false,
    job_history: {
      retention_days: 14,
      max_batches: 1,
      batch_size: 1
    }
  })
  assert.equal(targetedRun.job_history.rows_compacted, 1)
  const compactedIds = state.jobRows
    .filter(row => String(row.payload || '').includes('"payload_compacted":true'))
    .map(row => row.id)
  assert.deepEqual(compactedIds, [2001])

  state.jobRows = buildJobRows(3)
  state.r2Objects.clear()
  state.archiveRows = []
  const dryRun = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    default_lanes: false,
    job_history: {
      retention_days: 14,
      max_batches: 2,
      batch_size: 2,
      dry_run: true
    }
  })
  assert.equal(dryRun.archive_objects, 0)
  assert.equal(dryRun.job_history.rows_compacted, 2)
  assert.ok(dryRun.job_history.approx_bytes_freed > 0)
  assert.equal(state.r2Objects.size, 0)
  assert.equal(state.archiveRows.length, 0)
  assert.equal(state.jobRows.filter(row => String(row.payload || '').includes('"payload_compacted":true')).length, 0)

  const liveRun = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:10:00.000Z'),
    default_lanes: false,
    job_history: {
      retention_days: 14,
      max_batches: 2,
      batch_size: 2
    }
  })
  assert.equal(liveRun.job_history.archive_objects, 2)
  assert.equal(liveRun.job_history.rows_compacted, 3)
  assert.equal(state.r2Objects.size, 2)
  assert.equal(state.jobRows.filter(row => String(row.payload || '').includes('"payload_compacted":true')).length, 3)
}

{
  const { env, state } = createMockEnv()
  state.webhookRows = []
  state.adsRows = []
  state.jobRows = []
  const dryRun = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    default_lanes: false,
    ads_action_logs: {
      retention_days: 90,
      max_batches: 1,
      batch_size: 1,
      dry_run: true
    },
    order_analytics: {
      retention_days: 90,
      max_batches: 1,
      batch_size: 1,
      dry_run: true
    }
  })
  assert.equal(dryRun.ads_action_logs.rows_compacted, 1)
  assert.equal(dryRun.order_analytics.rows_compacted, 1)
  assert.ok(dryRun.ads_action_logs.approx_bytes_freed > 0)
  assert.ok(dryRun.order_analytics.approx_bytes_freed > 0)
  assert.equal(state.r2Objects.size, 0)
  assert.equal(state.archiveRows.length, 0)

  const liveRun = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:10:00.000Z'),
    default_lanes: false,
    ads_action_logs: {
      retention_days: 90,
      max_batches: 1,
      batch_size: 2
    },
    order_analytics: {
      retention_days: 90,
      max_batches: 1,
      batch_size: 2
    }
  })
  assert.equal(liveRun.ads_action_logs.archive_objects, 1)
  assert.equal(liveRun.order_analytics.archive_objects, 1)
  assert.equal(state.r2Objects.size, 2)
  assert.equal(state.adsActionLogRows.filter(row => String(row.response_payload || '').includes('"payload_compacted":true')).length, 2)
  assert.equal(state.orderAnalyticsRows.filter(row => String(row.source_json || '').includes('"payload_compacted":true')).length, 2)
}

{
  const { env, state } = createMockEnv()
  const dryRun = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    default_lanes: false,
    webhook: {
      max_batches: 2,
      batch_size: 2,
      dry_run: true
    },
    ads_snapshots: {
      max_batches: 2,
      batch_size: 100,
      dry_run: true
    },
    push_queue: {
      retention_days: 14,
      max_batches: 2,
      batch_size: 10,
      dry_run: true
    }
  })

  assert.equal(dryRun.webhook.dry_run, true)
  assert.equal(dryRun.webhook.rows_deleted, 2)
  assert.equal(dryRun.ads_snapshots.dry_run, true)
  assert.equal(dryRun.ads_snapshots.rows_compacted, 100)
  assert.equal(dryRun.push_queue.dry_run, true)
  assert.equal(dryRun.push_queue.rows_deleted, 3)
  assert.equal(dryRun.archive_objects, 0)
  assert.equal(state.webhookRows.length, 2)
  assert.equal(state.adsRows.filter(row => row.raw_data !== '{}').length, 501)
  assert.deepEqual(state.pushQueueRows.map(row => row.id), [4001, 4002, 4003, 4004, 4005, 4006, 4007])
  assert.equal(state.r2Objects.size, 0)
  assert.equal(state.archiveRows.length, 0)
  assert.equal(state.schemaWrites, 0)
  assert.deepEqual(state.events, [])
}

{
  const { env, state } = createMockEnv({ separateArchiveResources: true })
  const result = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    default_lanes: false,
    webhook: { max_batches: 1, batch_size: 2 }
  })

  assert.equal(result.webhook.rows_deleted, 2)
  assert.equal(state.r2Objects.size, 0)
  assert.equal(state.logR2Objects.size, 1)
  assert.ok(state.logDbQueries >= 3)
  assert.equal(state.archiveRows.length, 1)
}

{
  const { env, state } = createMockEnv()
  env.LOG_R2 = {
    async put(key, payload) {
      state.logR2Objects.set(key, payload)
    }
  }
  await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    default_lanes: false,
    webhook: { max_batches: 1, batch_size: 2 }
  })
  assert.equal(state.r2Objects.size, 1)
  assert.equal(state.logR2Objects.size, 0)
}

{
  const result = await runD1RetentionMaintenance({ DB: {} })
  assert.deepEqual(result, { status: 'skipped', reason: 'storage_unavailable' })
}

{
  const { env, state } = createMockEnv()
  state.dedupeRows = [
    { dedupe_key: 'old-1', order_id: 'o1', created_at: '2026-05-10 08:00:00' },
    { dedupe_key: 'old-2', order_id: 'o2', created_at: '2026-05-20 08:00:00' },
    { dedupe_key: 'old-3', order_id: 'o3', created_at: '2026-05-23 08:00:00' },
    { dedupe_key: 'boundary', order_id: 'o4', created_at: '2026-05-24 00:00:00' },
    { dedupe_key: 'recent', order_id: 'o5', created_at: '2026-06-20 08:00:00' },
    { dedupe_key: 'empty', order_id: 'o6', created_at: '' }
  ]
  const first = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    default_lanes: false,
    order_push_dedupe: { cutoff_days: 30, max_batches: 1, batch_size: 2 }
  })
  assert.equal(first.order_push_dedupe.status, 'ok')
  assert.equal(first.order_push_dedupe.cutoff_date, '2026-05-24')
  assert.equal(first.order_push_dedupe.rows_deleted, 2)
  assert.deepEqual(state.dedupeRows.map(row => row.dedupe_key), ['old-3', 'boundary', 'recent', 'empty'])
  const second = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    default_lanes: false,
    order_push_dedupe: { cutoff_days: 30 }
  })
  assert.equal(second.order_push_dedupe.rows_deleted, 1)
  assert.deepEqual(state.dedupeRows.map(row => row.dedupe_key), ['boundary', 'recent', 'empty'])
  const third = await runD1RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    default_lanes: false,
    order_push_dedupe: { cutoff_days: 30 }
  })
  assert.equal(third.order_push_dedupe.rows_deleted, 0)
  assert.ok(state.events.includes('dedupe_delete'))
}

writeJson({
  ok: true,
  cases: [
    'archive_before_d1_mutation',
    'metadata_only_after_successful_mutation',
    'safe_sql_batch_size_under_d1_bind_limit',
    'supports_manual_batch_limits',
    'ads_hourly_default_daily_retention',
    'ads_action_logs_archive_before_payload_compaction',
    'job_history_prioritizes_heaviest_rows_first',
    'order_analytics_preserves_taxonomy_while_compacting_heavy_source_json',
    'job_history_dry_run_and_live_compaction',
    'push_sync_queue_archives_only_terminal_rows',
    'dry_run_lanes_do_not_write_r2_d1_or_audit_schema',
    'separate_log_bindings_receive_archive_payload_and_metadata',
    'partial_log_binding_falls_back_to_primary_resource_pair',
    'idempotent_after_delete_or_compaction',
    'storage_binding_required',
    'order_push_dedupe_expires_after_30_days'
  ]
})
