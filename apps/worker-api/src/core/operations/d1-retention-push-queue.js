import { resolveArchiveDb, resolveArchiveStorage } from './archive-resource-bindings.js'
import { putAndVerifyR2Text } from './verified-r2-archive-core.js'

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000
const PUSH_QUEUE_RETENTION_DAYS = 14
const PUSH_QUEUE_BATCH_SIZE = 100
const PUSH_QUEUE_MAX_BATCHES = 10
const TERMINAL_STATUSES = ['done', 'log_only', 'skipped']
const TERMINAL_STATUS_SQL = TERMINAL_STATUSES.map(status => `'${status.replace(/'/g, "''")}'`).join(', ')
const PUSH_QUEUE_RETENTION_QUERY = `
      SELECT id, queue_key, platform, shop, shop_id, event_code, event_group,
             action_taken, entity_id, order_id, payload, status, priority,
             attempts, last_error, result, run_after, created_at, updated_at,
             processed_at
      FROM marketplace_push_sync_queue INDEXED BY idx_marketplace_push_sync_queue_terminal_retention
      WHERE COALESCE(NULLIF(processed_at, ''), NULLIF(updated_at, ''), created_at) <> ''
        AND date(COALESCE(NULLIF(processed_at, ''), NULLIF(updated_at, ''), created_at)) < date(?)
        AND status IN (${TERMINAL_STATUS_SQL})
      ORDER BY id ASC
      LIMIT ?
    `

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

function rowIds(rows = []) {
  return rows.map(row => Number(row.id || 0)).filter(id => id > 0)
}

async function deletePushQueueRows(env, ids = []) {
  if (!ids.length) return
  for (let index = 0; index < ids.length; index += 90) {
    const chunk = ids.slice(index, index + 90)
    const marks = chunk.map(() => '?').join(',')
    await env.DB.prepare(`
      DELETE FROM marketplace_push_sync_queue
      WHERE id IN (${marks})
    `).bind(...chunk).run()
  }
}

export async function archiveMarketplacePushSyncQueue(env, now, options = {}) {
  const retentionDays = positiveInt(options.retention_days, PUSH_QUEUE_RETENTION_DAYS)
  const cutoffDate = subtractDays(bangkokDateString(now), retentionDays)
  const maxBatches = positiveInt(options.max_batches, PUSH_QUEUE_MAX_BATCHES)
  const batchSize = positiveInt(options.batch_size, PUSH_QUEUE_BATCH_SIZE)
  const dryRun = options.dry_run === true
  const summary = {
    cutoff_date: cutoffDate,
    dry_run: dryRun,
    archive_objects: 0,
    rows_deleted: 0,
    rows_compacted: 0,
    approx_bytes_archived: 0,
    approx_bytes_freed: 0
  }
  const batches = dryRun ? 1 : maxBatches

  for (let batchNumber = 1; batchNumber <= batches; batchNumber += 1) {
    const { results } = await env.DB.prepare(PUSH_QUEUE_RETENTION_QUERY).bind(cutoffDate, batchSize).all()
    const rows = results || []
    if (!rows.length) break

    const estimatedFreed = rows.reduce((sum, row) => (
      sum + approxBytes(row.payload) + approxBytes(row.result) + approxBytes(row.last_error)
    ), 0)
    if (dryRun) {
      summary.rows_deleted += rows.length
      summary.approx_bytes_freed += estimatedFreed
      break
    }

    const archiveObject = await putArchiveObject(env, 'marketplace_push_sync_queue', 'delete_terminal_rows', rows, now, batchNumber)
    const ids = rowIds(rows)
    await deletePushQueueRows(env, ids)
    await recordArchiveObject(env, {
      table_name: 'marketplace_push_sync_queue',
      action_type: 'delete_terminal_rows',
      archive_key: archiveObject.archive_key,
      row_count: rows.length,
      approx_bytes: archiveObject.approx_bytes,
      min_row_id: ids[0] || 0,
      max_row_id: ids[ids.length - 1] || 0,
      min_date: cleanText(rows[0]?.processed_at || rows[0]?.updated_at || rows[0]?.created_at).slice(0, 10),
      max_date: cleanText(rows[rows.length - 1]?.processed_at || rows[rows.length - 1]?.updated_at || rows[rows.length - 1]?.created_at).slice(0, 10)
    })

    summary.archive_objects += 1
    summary.rows_deleted += rows.length
    summary.approx_bytes_archived += archiveObject.approx_bytes
    summary.approx_bytes_freed += estimatedFreed
  }

  return summary
}
