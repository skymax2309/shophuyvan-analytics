import { archiveMarketplacePushSyncQueue } from './d1-retention-push-queue.js'
import { archiveOrderWorkflowSkippedNoChange } from './d1-retention-order-audit.js'
import { compactHistoricalReviewRawData } from './d1-retention-review-core.js'
import {
  compactHistoricalAdsActionLogs,
  compactHistoricalAdsHourlyRawData,
  compactHistoricalAdsRawData
} from './d1-retention-ads-core.js'
import { resolveArchiveDb, resolveArchiveStorage } from './archive-resource-bindings.js'
import { putAndVerifyR2Text } from './verified-r2-archive-core.js'
import { requireOperationsDatabase } from './operations-database-core.js'

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000
const WEBHOOK_RETENTION_DAYS = 21
const TIKTOK_FINANCE_RAW_RETENTION_DAYS = 90
const ORDER_ANALYTICS_RETENTION_DAYS = 90
const JOB_HISTORY_RETENTION_DAYS = 14
const ORDER_PUSH_DEDUPE_RETENTION_DAYS = 30
const ORDER_PUSH_DEDUPE_BATCH_SIZE = 100
const ORDER_PUSH_DEDUPE_MAX_BATCHES = 10
const WEBHOOK_BATCH_SIZE = 100
const ORDER_ANALYTICS_BATCH_SIZE = 50
const JOB_HISTORY_BATCH_SIZE = 100
const WEBHOOK_MAX_BATCHES = 10
const TIKTOK_FINANCE_RAW_MAX_BATCHES = 4
const TIKTOK_FINANCE_RAW_BATCH_SIZE = 25
const ORDER_ANALYTICS_MAX_BATCHES = 4
const JOB_HISTORY_MAX_BATCHES = 5
const JOB_TERMINAL_STATUSES = [
  'completed',
  'completed_no_change',
  'failed',
  'runner_timeout',
  'runner_requires_login'
]

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function bangkokDateString(date = new Date()) {
  const shifted = new Date(date.getTime() + BANGKOK_OFFSET_MS)
  return shifted.toISOString().slice(0, 10)
}

function subtractDays(dateString, days) {
  const utcDate = new Date(`${dateString}T00:00:00Z`)
  utcDate.setUTCDate(utcDate.getUTCDate() - days)
  return utcDate.toISOString().slice(0, 10)
}

function archiveTimestamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-')
}

function approxBytes(value) {
  return new TextEncoder().encode(String(value ?? '')).byteLength
}

function compactObject(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined)
  )
}

function positiveInt(value, fallback) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function archiveObjectKey(tableName, actionType, now, batchNumber) {
  const datePart = bangkokDateString(now)
  const stamp = archiveTimestamp(now)
  const safeTable = cleanText(tableName).replace(/[^a-z0-9_-]+/gi, '-').toLowerCase()
  const safeAction = cleanText(actionType).replace(/[^a-z0-9_-]+/gi, '-').toLowerCase()
  const part = String(batchNumber).padStart(3, '0')
  return `archives/d1/${safeTable}/${datePart}/${safeAction}-${stamp}-part-${part}.ndjson`
}

async function ensureD1RetentionTables(env) {
  const archiveDb = resolveArchiveDb(env)
  await archiveDb.prepare(`
    CREATE TABLE IF NOT EXISTS d1_retention_archive_objects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      action_type TEXT NOT NULL,
      archive_key TEXT NOT NULL UNIQUE,
      row_count INTEGER DEFAULT 0,
      approx_bytes INTEGER DEFAULT 0,
      min_row_id INTEGER DEFAULT 0,
      max_row_id INTEGER DEFAULT 0,
      min_date TEXT DEFAULT '',
      max_date TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', '+7 hours'))
    )
  `).run()
  await archiveDb.prepare(`
    CREATE INDEX IF NOT EXISTS idx_d1_retention_archive_objects_lookup
    ON d1_retention_archive_objects(table_name, action_type, created_at DESC)
  `).run()
}

async function recordArchiveObject(env, entry = {}) {
  await ensureD1RetentionTables(env)
  await resolveArchiveDb(env).prepare(`
    INSERT INTO d1_retention_archive_objects (
      table_name, action_type, archive_key, row_count, approx_bytes,
      min_row_id, max_row_id, min_date, max_date, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'))
  `).bind(
    cleanText(entry.table_name),
    cleanText(entry.action_type),
    cleanText(entry.archive_key),
    Number(entry.row_count || 0) || 0,
    Number(entry.approx_bytes || 0) || 0,
    Number(entry.min_row_id || 0) || 0,
    Number(entry.max_row_id || 0) || 0,
    cleanText(entry.min_date),
    cleanText(entry.max_date)
  ).run()
}

function buildNdjsonPayload(rows = [], actionType = '') {
  return rows.map(row => JSON.stringify({
    archived_action: actionType,
    archived_at: new Date().toISOString(),
    ...row
  })).join('\n')
}

async function putArchiveObject(env, tableName, actionType, rows, now, batchNumber) {
  const archiveKey = archiveObjectKey(tableName, actionType, now, batchNumber)
  const payload = buildNdjsonPayload(rows, actionType)
  return putAndVerifyR2Text(resolveArchiveStorage(env), archiveKey, payload, {
    httpMetadata: {
      contentType: 'application/x-ndjson; charset=utf-8'
    }
  })
}

function rowIds(rows = []) {
  return rows.map(row => Number(row.id || 0)).filter(id => id > 0)
}

async function deleteWebhookRows(env, ids = []) {
  if (!ids.length) return
  const operationsDb = requireOperationsDatabase(env)
  for (let index = 0; index < ids.length; index += 90) {
    const chunk = ids.slice(index, index + 90)
    const marks = chunk.map(() => '?').join(',')
    await operationsDb.prepare(`
      DELETE FROM marketplace_webhook_events
      WHERE id IN (${marks})
    `).bind(...chunk).run()
  }
}

async function compactJobHistoryRows(env, rows = [], archiveKey) {
  if (!rows.length) return
  const statements = rows.map(row => {
    const payload = JSON.stringify({
      payload_compacted: true,
      archive_key: archiveKey,
      archived_original_payload: true,
      original_payload_bytes: approxBytes(row.payload),
      original_log_text_bytes: approxBytes(row.log_text),
      compacted_at: new Date().toISOString()
    })
    const logText = `[archived_to_r2] ${archiveKey}`
    return env.DB.prepare(`
      UPDATE jobs
      SET payload = ?,
          log_text = ?
      WHERE id = ?
    `).bind(payload, logText, Number(row.id))
  })
  await env.DB.batch(statements)
}

async function archiveWebhookEvents(env, now, options = {}) {
  const operationsDb = requireOperationsDatabase(env)
  const cutoffDate = subtractDays(bangkokDateString(now), WEBHOOK_RETENTION_DAYS)
  const maxBatches = positiveInt(options.max_batches, WEBHOOK_MAX_BATCHES)
  const batchSize = positiveInt(options.batch_size, WEBHOOK_BATCH_SIZE)
  const dryRun = options.dry_run === true
  const summary = {
    cutoff_date: cutoffDate,
    dry_run: dryRun,
    archive_objects: 0,
    rows_deleted: 0,
    approx_bytes_archived: 0
  }
  const batches = dryRun ? 1 : maxBatches

  for (let batchNumber = 1; batchNumber <= batches; batchNumber += 1) {
    const { results } = await operationsDb.prepare(`
      SELECT id, platform, shop, shop_id, event_code, event_group, action_taken, entity_id,
             order_id, status, verified, received_mode, message, payload, processed_at
      FROM marketplace_webhook_events
      WHERE processed_at <> ''
        AND date(processed_at) < date(?)
      ORDER BY id ASC
      LIMIT ?
    `).bind(cutoffDate, batchSize).all()
    const rows = results || []
    if (!rows.length) break

    if (dryRun) {
      summary.rows_deleted += rows.length
      summary.approx_bytes_archived += approxBytes(buildNdjsonPayload(rows, 'delete_rows'))
      break
    }

    const archiveObject = await putArchiveObject(env, 'marketplace_webhook_events', 'delete_rows', rows, now, batchNumber)
    const ids = rowIds(rows)
    await deleteWebhookRows(env, ids)
    await recordArchiveObject(env, {
      table_name: 'marketplace_webhook_events',
      action_type: 'delete_rows',
      archive_key: archiveObject.archive_key,
      row_count: rows.length,
      approx_bytes: archiveObject.approx_bytes,
      min_row_id: ids[0] || 0,
      max_row_id: ids[ids.length - 1] || 0,
      min_date: cleanText(rows[0]?.processed_at).slice(0, 10),
      max_date: cleanText(rows[rows.length - 1]?.processed_at).slice(0, 10)
    })

    summary.archive_objects += 1
    summary.rows_deleted += rows.length
    summary.approx_bytes_archived += archiveObject.approx_bytes
  }

  return summary
}

async function compactHistoricalJobHistory(env, now, options = {}) {
  const retentionDays = positiveInt(options.retention_days, JOB_HISTORY_RETENTION_DAYS)
  const cutoffDate = subtractDays(bangkokDateString(now), retentionDays)
  const maxBatches = positiveInt(options.max_batches, JOB_HISTORY_MAX_BATCHES)
  const batchSize = positiveInt(options.batch_size, JOB_HISTORY_BATCH_SIZE)
  const dryRun = options.dry_run === true
  const statusMarks = JOB_TERMINAL_STATUSES.map(() => '?').join(',')
  const summary = {
    cutoff_date: cutoffDate,
    dry_run: dryRun,
    archive_objects: 0,
    rows_compacted: 0,
    approx_bytes_archived: 0,
    approx_bytes_freed: 0
  }
  const batches = dryRun ? 1 : maxBatches

  for (let batchNumber = 1; batchNumber <= batches; batchNumber += 1) {
    const { results } = await env.DB.prepare(`
      SELECT id, user_id, shop_name, shop_id, platform, task_type, month, year,
             status, file_url, r2_file_key, created_at, started_at, completed_at,
             scheduled_at, from_date, to_date, payload, log_text
      FROM jobs
      WHERE created_at <> ''
        AND date(created_at) < date(?)
        AND status IN (${statusMarks})
        AND (
          LENGTH(COALESCE(payload, '')) > 180
          OR LENGTH(COALESCE(log_text, '')) > 180
        )
        AND COALESCE(payload, '') NOT LIKE '%"payload_compacted":true%'
      ORDER BY (LENGTH(COALESCE(payload, '')) + LENGTH(COALESCE(log_text, ''))) DESC,
               created_at ASC,
               id ASC
      LIMIT ?
    `).bind(cutoffDate, ...JOB_TERMINAL_STATUSES, batchSize).all()
    const rows = results || []
    if (!rows.length) break

    const estimatedFreed = rows.reduce((sum, row) => {
      const before = approxBytes(row.payload) + approxBytes(row.log_text)
      return sum + Math.max(before - 220, 0)
    }, 0)
    if (dryRun) {
      summary.rows_compacted += rows.length
      summary.approx_bytes_freed += estimatedFreed
      break
    }

    const archiveObject = await putArchiveObject(env, 'jobs', 'compact_history_payload_log', rows, now, batchNumber)
    const ids = rowIds(rows)
    await compactJobHistoryRows(env, rows, archiveObject.archive_key)
    await recordArchiveObject(env, {
      table_name: 'jobs',
      action_type: 'compact_history_payload_log',
      archive_key: archiveObject.archive_key,
      row_count: rows.length,
      approx_bytes: archiveObject.approx_bytes,
      min_row_id: ids[0] || 0,
      max_row_id: ids[ids.length - 1] || 0,
      min_date: cleanText(rows[0]?.created_at).slice(0, 10),
      max_date: cleanText(rows[rows.length - 1]?.created_at).slice(0, 10)
    })

    summary.archive_objects += 1
    summary.rows_compacted += rows.length
    summary.approx_bytes_archived += archiveObject.approx_bytes
    summary.approx_bytes_freed += estimatedFreed
  }

  return summary
}

function parseJsonSafe(value) {
  try {
    return JSON.parse(value || '{}')
  } catch {
    return null
  }
}

function compactTiktokFinanceRawData(rawData, archiveKey) {
  const raw = parseJsonSafe(rawData)
  const detail = raw?.tiktok_seller_center_detail
  if (!raw || !detail || detail.payload_compacted === true) return null
  const itemRows = Array.isArray(detail.items) ? detail.items : []
  const trackingEvents = Array.isArray(detail.tracking_events) ? detail.tracking_events : []
  const compacted = {
    ...detail,
    payload_compacted: true,
    items_count: itemRows.length,
    tracking_events_count: trackingEvents.length,
    customer_fields_written: {
      customer_name: Boolean(cleanText(detail.customer_name)),
      customer_phone: Boolean(cleanText(detail.customer_phone)),
      shipping_address: Boolean(cleanText(detail.shipping_address))
    },
    archive_key: archiveKey,
    archived_original_raw: true
  }
  delete compacted.items
  delete compacted.tracking_events
  delete compacted.tracking_source
  delete compacted.customer_name
  delete compacted.customer_phone
  delete compacted.shipping_address
  delete compacted.customer_revealed
  delete compacted.mapping_vi
  delete compacted.profit_rule
  return JSON.stringify({ ...raw, tiktok_seller_center_detail: compacted })
}

export function compactOrderAnalyticsSourceJson(rawSourceJson, archiveKey) {
  const raw = parseJsonSafe(rawSourceJson)
  if (!raw || raw.payload_compacted === true) return null
  const taxonomy = raw.taxonomy && typeof raw.taxonomy === 'object' && !Array.isArray(raw.taxonomy)
    ? raw.taxonomy
    : {}
  const items = Array.isArray(raw.items) ? raw.items : []
  const adsComponents = Array.isArray(raw.ads_cpo_components) ? raw.ads_cpo_components : []
  const compacted = compactObject({
    payload_compacted: true,
    archive_key: archiveKey,
    compacted_at: new Date().toISOString(),
    original_json_bytes: approxBytes(rawSourceJson),
    removed_fields: [
      'revenue_formula',
      'profit_basis_formula',
      'shop_discount_double_count_guard',
      'ads_source',
      'ads_allocation_method',
      'ads_cpo_basis',
      'ads_cpo_denominator',
      'ads_cpo_total_spend',
      'ads_cpo_components',
      'items',
      'payment_detail'
    ],
    source_marker: cleanText(raw.source_marker),
    calc_version: cleanText(raw.calc_version),
    stale_requires_rebuild: raw.stale_requires_rebuild === true,
    taxonomy,
    actual_income_source: cleanText(raw.actual_income_source),
    actual_income_available: raw.actual_income_available,
    actual_income_value: raw.actual_income_value ?? null,
    estimated_income: raw.estimated_income ?? taxonomy.estimated_income ?? null,
    profit_income_amount: raw.profit_income_amount ?? null,
    revenue_basis: raw.revenue_basis ?? null,
    finance_refund_amount: raw.finance_refund_amount ?? null,
    refund_in_net: raw.refund_in_net ?? null,
    payment_api_already_net_of_refund: raw.payment_api_already_net_of_refund === true,
    returns_source: cleanText(raw.returns_source),
    items_count: items.length,
    ads_cpo_components_count: adsComponents.length
  })
  return JSON.stringify(compacted)
}

async function compactHistoricalOrderAnalyticsSourceJson(env, now, options = {}) {
  const cutoffDate = subtractDays(bangkokDateString(now), positiveInt(options.retention_days, ORDER_ANALYTICS_RETENTION_DAYS))
  const maxBatches = positiveInt(options.max_batches, ORDER_ANALYTICS_MAX_BATCHES)
  const batchSize = positiveInt(options.batch_size, ORDER_ANALYTICS_BATCH_SIZE)
  const dryRun = options.dry_run === true
  const summary = {
    cutoff_date: cutoffDate,
    dry_run: dryRun,
    archive_objects: 0,
    rows_compacted: 0,
    approx_bytes_archived: 0,
    approx_bytes_freed: 0
  }
  const batches = dryRun ? 1 : maxBatches

  for (let batchNumber = 1; batchNumber <= batches; batchNumber += 1) {
    const { results } = await env.DB.prepare(`
      SELECT order_sn, platform, shop, order_date, computed_at, warning, source_json
      FROM order_analytics
      WHERE computed_at <> ''
        AND date(computed_at) < date(?)
        AND COALESCE(source_json, '') NOT LIKE '%"payload_compacted":true%'
      ORDER BY LENGTH(COALESCE(source_json, '')) DESC, computed_at ASC, order_sn ASC
      LIMIT ?
    `).bind(cutoffDate, batchSize).all()
    const candidates = (results || []).map(row => ({
      ...row,
      compacted_source_json: compactOrderAnalyticsSourceJson(row.source_json, 'pending')
    })).filter(row =>
      row.compacted_source_json &&
      approxBytes(row.compacted_source_json) < approxBytes(row.source_json)
    )
    const rows = candidates
    if (!rows.length) break

    const estimatedFreed = rows.reduce((sum, row) => (
      sum + (approxBytes(row.source_json) - approxBytes(row.compacted_source_json))
    ), 0)
    if (dryRun) {
      summary.rows_compacted += rows.length
      summary.approx_bytes_freed += estimatedFreed
      break
    }

    const archiveObject = await putArchiveObject(env, 'order_analytics', 'compact_source_json', rows, now, batchNumber)
    const updates = rows.map(row => env.DB.prepare(`
      UPDATE order_analytics
      SET source_json = ?
      WHERE order_sn = ?
    `).bind(
      compactOrderAnalyticsSourceJson(row.source_json, archiveObject.archive_key),
      row.order_sn
    ))
    if (updates.length) await env.DB.batch(updates)
    await recordArchiveObject(env, {
      table_name: 'order_analytics',
      action_type: 'compact_source_json',
      archive_key: archiveObject.archive_key,
      row_count: rows.length,
      approx_bytes: archiveObject.approx_bytes,
      min_date: cleanText(rows[0]?.computed_at).slice(0, 10) || cleanText(rows[0]?.order_date).slice(0, 10),
      max_date: cleanText(rows[rows.length - 1]?.computed_at).slice(0, 10) || cleanText(rows[rows.length - 1]?.order_date).slice(0, 10)
    })
    summary.archive_objects += 1
    summary.rows_compacted += rows.length
    summary.approx_bytes_archived += archiveObject.approx_bytes
    summary.approx_bytes_freed += estimatedFreed
  }

  return summary
}

async function compactHistoricalTiktokFinanceRawData(env, now, options = {}) {
  const cutoffDate = subtractDays(bangkokDateString(now), positiveInt(options.retention_days, TIKTOK_FINANCE_RAW_RETENTION_DAYS))
  const maxBatches = positiveInt(options.max_batches, TIKTOK_FINANCE_RAW_MAX_BATCHES)
  const batchSize = positiveInt(options.batch_size, TIKTOK_FINANCE_RAW_BATCH_SIZE)
  const dryRun = options.dry_run === true
  const summary = {
    cutoff_date: cutoffDate,
    dry_run: dryRun,
    archive_objects: 0,
    rows_compacted: 0,
    approx_bytes_archived: 0,
    approx_bytes_freed: 0
  }
  const batches = dryRun ? 1 : maxBatches

  for (let batchNumber = 1; batchNumber <= batches; batchNumber += 1) {
    const { results } = await env.DB.prepare(`
      SELECT order_id, platform, shop, source, updated_at, raw_data
      FROM order_fee_details
      WHERE LOWER(COALESCE(platform, '')) = 'tiktok'
        AND LOWER(COALESCE(source, '')) LIKE 'tiktok_seller_center%'
        AND updated_at <> ''
        AND date(updated_at) < date(?)
        AND COALESCE(raw_data, '') LIKE '%tiktok_seller_center_detail%'
        AND COALESCE(raw_data, '') NOT LIKE '%"payload_compacted":true%'
      ORDER BY updated_at ASC, order_id ASC
      LIMIT ?
    `).bind(cutoffDate, batchSize).all()
    const candidates = (results || []).map(row => ({
      ...row,
      compacted_raw_data: compactTiktokFinanceRawData(row.raw_data, 'pending')
    })).filter(row => row.compacted_raw_data && approxBytes(row.compacted_raw_data) < approxBytes(row.raw_data))
    const rows = candidates
    if (!rows.length) break

    const estimatedFreed = rows.reduce((sum, row) => sum + (approxBytes(row.raw_data) - approxBytes(row.compacted_raw_data)), 0)
    if (dryRun) {
      summary.rows_compacted += rows.length
      summary.approx_bytes_freed += estimatedFreed
      break
    }

    const archiveObject = await putArchiveObject(env, 'order_fee_details', 'compact_tiktok_finance_raw_data', rows, now, batchNumber)
    const updates = rows.map(row => env.DB.prepare(`
      UPDATE order_fee_details
      SET raw_data = ?, updated_at = datetime('now', '+7 hours')
      WHERE order_id = ?
    `).bind(compactTiktokFinanceRawData(row.raw_data, archiveObject.archive_key), row.order_id))
    if (updates.length) await env.DB.batch(updates)
    await recordArchiveObject(env, {
      table_name: 'order_fee_details',
      action_type: 'compact_tiktok_finance_raw_data',
      archive_key: archiveObject.archive_key,
      row_count: rows.length,
      approx_bytes: archiveObject.approx_bytes,
      min_date: cleanText(rows[0]?.updated_at).slice(0, 10),
      max_date: cleanText(rows[rows.length - 1]?.updated_at).slice(0, 10)
    })
    summary.archive_objects += 1
    summary.rows_compacted += rows.length
    summary.approx_bytes_archived += archiveObject.approx_bytes
    summary.approx_bytes_freed += estimatedFreed
  }
  return summary
}

// Step 3: order_push_dedupe grows on every order push (INSERT OR IGNORE
// in the chat bridge) and previously had no cleanup. This lane deletes
// rows older than the cutoff in bounded batches so a first run after a
// long backlog cannot spike one day's writes. The table lives in the
// main analytics DB (env.DB, the same binding the bridge writes), NOT
// in the operations-database resolver (LOG_DB first), so the lane uses
// env.DB directly. A missing table is a clean skip, never a throw: the
// table is created lazily on first push, and a throw here would abort
// the backup + warehouse steps that follow retention in the daily cron.
export async function cleanupExpiredOrderPushDedupe(env, now, options = {}) {
  if (!env?.DB?.prepare) {
    return { status: 'skipped', reason: 'db_unavailable', table: 'order_push_dedupe', cutoff_date: '', cutoff_days: 0, batches: 0, archive_objects: 0, rows_deleted: 0, rows_compacted: 0, approx_bytes_archived: 0, approx_bytes_freed: 0 }
  }
  const opts = options && typeof options === 'object' ? options : {}
  const cutoffDays = positiveInt(opts.cutoff_days ?? opts.retention_days, ORDER_PUSH_DEDUPE_RETENTION_DAYS)
  const batchSize = positiveInt(opts.batch_size, ORDER_PUSH_DEDUPE_BATCH_SIZE)
  const maxBatches = positiveInt(opts.max_batches, ORDER_PUSH_DEDUPE_MAX_BATCHES)
  const cutoffDate = subtractDays(bangkokDateString(now), cutoffDays)
  let rowsDeleted = 0
  let batches = 0
  try {
    for (let batch = 0; batch < maxBatches; batch += 1) {
      const result = await env.DB.prepare(`
        DELETE FROM order_push_dedupe
        WHERE dedupe_key IN (
          SELECT dedupe_key FROM order_push_dedupe
          WHERE created_at <> '' AND date(created_at) < date(?)
          LIMIT ?
        )
      `).bind(cutoffDate, batchSize).run()
      const deleted = Number(result?.meta?.changes || 0)
      rowsDeleted += deleted
      batches += 1
      if (deleted < batchSize) break
    }
  } catch (error) {
    if (/no such table/i.test(error?.message || '')) {
      return { status: 'skipped', reason: 'table_missing', table: 'order_push_dedupe', cutoff_date: cutoffDate, cutoff_days: cutoffDays, batches, archive_objects: 0, rows_deleted: rowsDeleted, rows_compacted: 0, approx_bytes_archived: 0, approx_bytes_freed: 0 }
    }
    throw error
  }
  return { status: 'ok', table: 'order_push_dedupe', cutoff_date: cutoffDate, cutoff_days: cutoffDays, batches, archive_objects: 0, rows_deleted: rowsDeleted, rows_compacted: 0, approx_bytes_archived: 0, approx_bytes_freed: 0 }
}

export async function runD1RetentionMaintenance(env, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  if (!env?.DB) return { status: 'skipped', reason: 'db_unavailable' }
  if (!resolveArchiveStorage(env)?.put) return { status: 'skipped', reason: 'storage_unavailable' }

  const defaultLanes = options.default_lanes !== false
  const skippedLane = { status: 'not_requested', archive_objects: 0, rows_deleted: 0, rows_compacted: 0, approx_bytes_archived: 0, approx_bytes_freed: 0 }
  const orderWorkflowAudit = (defaultLanes || options.order_workflow_audit)
    ? await archiveOrderWorkflowSkippedNoChange(env, now, options.order_workflow_audit)
    : skippedLane
  const webhook = (defaultLanes || options.webhook)
    ? await archiveWebhookEvents(env, now, options.webhook)
    : skippedLane
  const pushQueue = (defaultLanes || options.push_queue)
    ? await archiveMarketplacePushSyncQueue(env, now, options.push_queue)
    : skippedLane
  const adsSnapshots = (defaultLanes || options.ads_snapshots)
    ? await compactHistoricalAdsRawData(env, now, options.ads_snapshots)
    : skippedLane
  const adsHourlySnapshots = (defaultLanes || options.ads_hourly_snapshots)
    ? await compactHistoricalAdsHourlyRawData(env, now, options.ads_hourly_snapshots)
    : skippedLane
  const adsActionLogs = (defaultLanes || options.ads_action_logs)
    ? await compactHistoricalAdsActionLogs(env, now, options.ads_action_logs)
    : skippedLane
  const jobHistory = (defaultLanes || options.job_history)
    ? await compactHistoricalJobHistory(env, now, options.job_history)
    : skippedLane
  const reviewRawData = (defaultLanes || options.review_raw_data)
    ? await compactHistoricalReviewRawData(env, now, options.review_raw_data)
    : skippedLane
  const orderAnalytics = (defaultLanes || options.order_analytics)
    ? await compactHistoricalOrderAnalyticsSourceJson(env, now, options.order_analytics)
    : skippedLane
  const tiktokFinance = options.tiktok_finance
    ? await compactHistoricalTiktokFinanceRawData(env, now, options.tiktok_finance)
    : skippedLane
  const orderPushDedupe = (defaultLanes || options.order_push_dedupe)
    ? await cleanupExpiredOrderPushDedupe(env, now, options.order_push_dedupe)
    : skippedLane
  return {
    status: 'ok',
    order_workflow_audit: orderWorkflowAudit,
    webhook,
    push_queue: pushQueue,
    ads_snapshots: adsSnapshots,
    ads_hourly_snapshots: adsHourlySnapshots,
    ads_action_logs: adsActionLogs,
    job_history: jobHistory,
    review_raw_data: reviewRawData,
    order_analytics: orderAnalytics,
    tiktok_finance: tiktokFinance,
    order_push_dedupe: orderPushDedupe,
    archive_objects: orderWorkflowAudit.archive_objects + webhook.archive_objects + pushQueue.archive_objects + adsSnapshots.archive_objects + adsHourlySnapshots.archive_objects + adsActionLogs.archive_objects + jobHistory.archive_objects + reviewRawData.archive_objects + orderAnalytics.archive_objects + tiktokFinance.archive_objects + orderPushDedupe.archive_objects,
    approx_bytes_freed: orderWorkflowAudit.approx_bytes_freed + pushQueue.approx_bytes_freed + adsSnapshots.approx_bytes_freed + adsHourlySnapshots.approx_bytes_freed + adsActionLogs.approx_bytes_freed + jobHistory.approx_bytes_freed + reviewRawData.approx_bytes_freed + orderAnalytics.approx_bytes_freed + tiktokFinance.approx_bytes_freed + orderPushDedupe.approx_bytes_freed,
    approx_bytes_archived: orderWorkflowAudit.approx_bytes_archived + webhook.approx_bytes_archived + pushQueue.approx_bytes_archived + adsSnapshots.approx_bytes_archived + adsHourlySnapshots.approx_bytes_archived + adsActionLogs.approx_bytes_archived + jobHistory.approx_bytes_archived + reviewRawData.approx_bytes_archived + orderAnalytics.approx_bytes_archived + tiktokFinance.approx_bytes_archived + orderPushDedupe.approx_bytes_archived
  }
}
