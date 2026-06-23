const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000
const WEBHOOK_RETENTION_DAYS = 21
const ADS_RAW_RETENTION_DAYS = 45
const WEBHOOK_BATCH_SIZE = 100
const ADS_RAW_BATCH_SIZE = 100
const WEBHOOK_MAX_BATCHES = 10
const ADS_RAW_MAX_BATCHES = 20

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

export async function runD1RetentionMaintenance(env, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  if (!env?.DB) return { status: 'skipped', reason: 'db_unavailable' }
  if (!env?.STORAGE?.put) return { status: 'skipped', reason: 'storage_unavailable' }

  await ensureD1RetentionTables(env)
  const webhook = await archiveWebhookEvents(env, now, options.webhook)
  const adsSnapshots = await compactHistoricalAdsRawData(env, now, options.ads_snapshots)
  return {
    status: 'ok',
    webhook,
    ads_snapshots: adsSnapshots,
    archive_objects: webhook.archive_objects + adsSnapshots.archive_objects,
    approx_bytes_freed: adsSnapshots.approx_bytes_freed,
    approx_bytes_archived: webhook.approx_bytes_archived + adsSnapshots.approx_bytes_archived
  }
}
