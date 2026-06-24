const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000
const WEBHOOK_RETENTION_DAYS = 21
const ADS_RAW_RETENTION_DAYS = 45
const TIKTOK_FINANCE_RAW_RETENTION_DAYS = 90
const ADS_ACTION_LOG_RETENTION_DAYS = 90
const ORDER_ANALYTICS_RETENTION_DAYS = 90
const JOB_HISTORY_RETENTION_DAYS = 14
const WEBHOOK_BATCH_SIZE = 100
const ADS_RAW_BATCH_SIZE = 100
const ADS_ACTION_LOG_BATCH_SIZE = 25
const ORDER_ANALYTICS_BATCH_SIZE = 50
const JOB_HISTORY_BATCH_SIZE = 100
const WEBHOOK_MAX_BATCHES = 10
const ADS_RAW_MAX_BATCHES = 20
const TIKTOK_FINANCE_RAW_MAX_BATCHES = 4
const TIKTOK_FINANCE_RAW_BATCH_SIZE = 25
const ADS_ACTION_LOG_MAX_BATCHES = 4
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
  await env.DB.prepare(`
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
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_d1_retention_archive_objects_lookup
    ON d1_retention_archive_objects(table_name, action_type, created_at DESC)
  `).run()
}

async function recordArchiveObject(env, entry = {}) {
  await ensureD1RetentionTables(env)
  await env.DB.prepare(`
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
  await env.STORAGE.put(archiveKey, payload, {
    httpMetadata: {
      contentType: 'application/x-ndjson; charset=utf-8'
    }
  })
  return {
    archive_key: archiveKey,
    approx_bytes: approxBytes(payload)
  }
}

function rowIds(rows = []) {
  return rows.map(row => Number(row.id || 0)).filter(id => id > 0)
}

async function deleteWebhookRows(env, ids = []) {
  if (!ids.length) return
  const marks = ids.map(() => '?').join(',')
  await env.DB.prepare(`
    DELETE FROM marketplace_webhook_events
    WHERE id IN (${marks})
  `).bind(...ids).run()
}

async function compactAdsSnapshotRawData(env, ids = []) {
  if (!ids.length) return
  const marks = ids.map(() => '?').join(',')
  await env.DB.prepare(`
    UPDATE marketplace_ads_campaign_snapshots
    SET raw_data = '{}',
        updated_at = datetime('now', '+7 hours')
    WHERE id IN (${marks})
  `).bind(...ids).run()
}

function compactAdsActionLogResponsePayload(row = {}, archiveKey) {
  return JSON.stringify(compactObject({
    payload_compacted: true,
    archive_key: archiveKey,
    compacted_at: new Date().toISOString(),
    original_payload_bytes: (
      approxBytes(row.before_payload) +
      approxBytes(row.proposed_payload) +
      approxBytes(row.write_payload) +
      approxBytes(row.response_payload) +
      approxBytes(row.readback_payload)
    ),
    original_message_bytes: approxBytes(row.user_facing_result) + approxBytes(row.error_message),
    status: cleanText(row.status),
    error_code: cleanText(row.error_code),
    had_readback: approxBytes(row.readback_payload) > 2,
    had_response_payload: approxBytes(row.response_payload) > 2
  }))
}

async function compactAdsActionLogRows(env, rows = [], archiveKey) {
  if (!rows.length) return
  const statements = rows.map(row => env.DB.prepare(`
    UPDATE ads_action_logs
    SET before_payload = '{}',
        proposed_payload = '{}',
        write_payload = '{}',
        response_payload = ?,
        readback_payload = '{}'
    WHERE action_id = ?
  `).bind(
    compactAdsActionLogResponsePayload(row, archiveKey),
    Number(row.action_id)
  ))
  await env.DB.batch(statements)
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
  const cutoffDate = subtractDays(bangkokDateString(now), WEBHOOK_RETENTION_DAYS)
  const maxBatches = positiveInt(options.max_batches, WEBHOOK_MAX_BATCHES)
  const batchSize = positiveInt(options.batch_size, WEBHOOK_BATCH_SIZE)
  const summary = {
    cutoff_date: cutoffDate,
    archive_objects: 0,
    rows_deleted: 0,
    approx_bytes_archived: 0
  }

  for (let batchNumber = 1; batchNumber <= maxBatches; batchNumber += 1) {
    const { results } = await env.DB.prepare(`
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

async function compactHistoricalAdsRawData(env, now, options = {}) {
  const cutoffDate = subtractDays(bangkokDateString(now), ADS_RAW_RETENTION_DAYS)
  const maxBatches = positiveInt(options.max_batches, ADS_RAW_MAX_BATCHES)
  const batchSize = positiveInt(options.batch_size, ADS_RAW_BATCH_SIZE)
  const summary = {
    cutoff_date: cutoffDate,
    archive_objects: 0,
    rows_compacted: 0,
    approx_bytes_archived: 0,
    approx_bytes_freed: 0
  }

  for (let batchNumber = 1; batchNumber <= maxBatches; batchNumber += 1) {
    const { results } = await env.DB.prepare(`
      SELECT id, platform, shop, campaign_id, campaign_name, campaign_type, product_sku,
             product_name, snapshot_date, raw_data
      FROM marketplace_ads_campaign_snapshots
      WHERE snapshot_date <> ''
        AND date(snapshot_date) < date(?)
        AND COALESCE(raw_data, '') NOT IN ('', '{}')
      ORDER BY id ASC
      LIMIT ?
    `).bind(cutoffDate, batchSize).all()
    const rows = results || []
    if (!rows.length) break

    const archiveObject = await putArchiveObject(env, 'marketplace_ads_campaign_snapshots', 'compact_raw_data', rows, now, batchNumber)
    const ids = rowIds(rows)
    const bytesFreed = rows.reduce((sum, row) => {
      const rawBytes = approxBytes(row.raw_data)
      return sum + Math.max(rawBytes - 2, 0)
    }, 0)
    await compactAdsSnapshotRawData(env, ids)
    await recordArchiveObject(env, {
      table_name: 'marketplace_ads_campaign_snapshots',
      action_type: 'compact_raw_data',
      archive_key: archiveObject.archive_key,
      row_count: rows.length,
      approx_bytes: archiveObject.approx_bytes,
      min_row_id: ids[0] || 0,
      max_row_id: ids[ids.length - 1] || 0,
      min_date: cleanText(rows[0]?.snapshot_date),
      max_date: cleanText(rows[rows.length - 1]?.snapshot_date)
    })

    summary.archive_objects += 1
    summary.rows_compacted += rows.length
    summary.approx_bytes_archived += archiveObject.approx_bytes
    summary.approx_bytes_freed += bytesFreed
  }

  return summary
}

async function compactHistoricalAdsActionLogs(env, now, options = {}) {
  const cutoffDate = subtractDays(bangkokDateString(now), positiveInt(options.retention_days, ADS_ACTION_LOG_RETENTION_DAYS))
  const maxBatches = positiveInt(options.max_batches, ADS_ACTION_LOG_MAX_BATCHES)
  const batchSize = positiveInt(options.batch_size, ADS_ACTION_LOG_BATCH_SIZE)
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
      SELECT action_id, platform, shop_key, action_type, target_type, campaign_id, adgroup_id, sku_id,
             before_payload, proposed_payload, write_payload, response_payload, readback_payload,
             user_facing_result, status, error_code, error_message, created_by,
             created_at, applied_at, readback_at
      FROM ads_action_logs
      WHERE created_at <> ''
        AND date(created_at) < date(?)
        AND COALESCE(status, '') != 'pending_admin_confirm'
        AND COALESCE(response_payload, '') NOT LIKE '%"payload_compacted":true%'
        AND (
          LENGTH(COALESCE(before_payload, '')) > 2
          OR LENGTH(COALESCE(proposed_payload, '')) > 2
          OR LENGTH(COALESCE(write_payload, '')) > 2
          OR LENGTH(COALESCE(response_payload, '')) > 2
          OR LENGTH(COALESCE(readback_payload, '')) > 2
        )
      ORDER BY (
        LENGTH(COALESCE(before_payload, '')) +
        LENGTH(COALESCE(proposed_payload, '')) +
        LENGTH(COALESCE(write_payload, '')) +
        LENGTH(COALESCE(response_payload, '')) +
        LENGTH(COALESCE(readback_payload, ''))
      ) DESC,
      created_at ASC,
      action_id ASC
      LIMIT ?
    `).bind(cutoffDate, batchSize).all()
    const rows = results || []
    if (!rows.length) break

    const estimatedFreed = rows.reduce((sum, row) => {
      const beforeBytes = (
        approxBytes(row.before_payload) +
        approxBytes(row.proposed_payload) +
        approxBytes(row.write_payload) +
        approxBytes(row.response_payload) +
        approxBytes(row.readback_payload)
      )
      const afterBytes = approxBytes(compactAdsActionLogResponsePayload(row, 'pending'))
      return sum + Math.max(beforeBytes - afterBytes, 0)
    }, 0)
    if (dryRun) {
      summary.rows_compacted += rows.length
      summary.approx_bytes_freed += estimatedFreed
      break
    }

    const archiveObject = await putArchiveObject(env, 'ads_action_logs', 'compact_payload_columns', rows, now, batchNumber)
    await compactAdsActionLogRows(env, rows, archiveObject.archive_key)
    await recordArchiveObject(env, {
      table_name: 'ads_action_logs',
      action_type: 'compact_payload_columns',
      archive_key: archiveObject.archive_key,
      row_count: rows.length,
      approx_bytes: archiveObject.approx_bytes,
      min_row_id: Number(rows[0]?.action_id || 0),
      max_row_id: Number(rows[rows.length - 1]?.action_id || 0),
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

function compactOrderAnalyticsSourceJson(rawSourceJson, archiveKey) {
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

export async function runD1RetentionMaintenance(env, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  if (!env?.DB) return { status: 'skipped', reason: 'db_unavailable' }
  if (!env?.STORAGE?.put) return { status: 'skipped', reason: 'storage_unavailable' }

  await ensureD1RetentionTables(env)
  const defaultLanes = options.default_lanes !== false
  const skippedLane = { status: 'not_requested', archive_objects: 0, rows_deleted: 0, rows_compacted: 0, approx_bytes_archived: 0, approx_bytes_freed: 0 }
  const webhook = (defaultLanes || options.webhook)
    ? await archiveWebhookEvents(env, now, options.webhook)
    : skippedLane
  const adsSnapshots = (defaultLanes || options.ads_snapshots)
    ? await compactHistoricalAdsRawData(env, now, options.ads_snapshots)
    : skippedLane
  const adsActionLogs = (defaultLanes || options.ads_action_logs)
    ? await compactHistoricalAdsActionLogs(env, now, options.ads_action_logs)
    : skippedLane
  const jobHistory = (defaultLanes || options.job_history)
    ? await compactHistoricalJobHistory(env, now, options.job_history)
    : skippedLane
  const orderAnalytics = (defaultLanes || options.order_analytics)
    ? await compactHistoricalOrderAnalyticsSourceJson(env, now, options.order_analytics)
    : skippedLane
  const tiktokFinance = options.tiktok_finance
    ? await compactHistoricalTiktokFinanceRawData(env, now, options.tiktok_finance)
    : skippedLane
  return {
    status: 'ok',
    webhook,
    ads_snapshots: adsSnapshots,
    ads_action_logs: adsActionLogs,
    job_history: jobHistory,
    order_analytics: orderAnalytics,
    tiktok_finance: tiktokFinance,
    archive_objects: webhook.archive_objects + adsSnapshots.archive_objects + adsActionLogs.archive_objects + jobHistory.archive_objects + orderAnalytics.archive_objects + tiktokFinance.archive_objects,
    approx_bytes_freed: adsSnapshots.approx_bytes_freed + adsActionLogs.approx_bytes_freed + jobHistory.approx_bytes_freed + orderAnalytics.approx_bytes_freed + tiktokFinance.approx_bytes_freed,
    approx_bytes_archived: webhook.approx_bytes_archived + adsSnapshots.approx_bytes_archived + adsActionLogs.approx_bytes_archived + jobHistory.approx_bytes_archived + orderAnalytics.approx_bytes_archived + tiktokFinance.approx_bytes_archived
  }
}
