import { resolveArchiveDb, resolveArchiveStorage } from './archive-resource-bindings.js'

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000
const RETENTION_DAYS = 14
const BATCH_SIZE = 500
const MAX_BATCHES = 10
const TABLE_NAME = 'order_workflow_mutation_audit'
const ACTION_TYPE = 'delete_skipped_no_change'

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function positiveInt(value, fallback) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function bangkokDateString(date = new Date()) {
  return new Date(date.getTime() + BANGKOK_OFFSET_MS).toISOString().slice(0, 10)
}

function subtractDays(dateString, days) {
  const utcDate = new Date(`${dateString}T00:00:00Z`)
  utcDate.setUTCDate(utcDate.getUTCDate() - days)
  return utcDate.toISOString().slice(0, 10)
}

function archiveObjectKey(now, batchNumber) {
  const datePart = bangkokDateString(now)
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  const part = String(batchNumber).padStart(3, '0')
  return `archives/d1/${TABLE_NAME}/${datePart}/${ACTION_TYPE}-${stamp}-part-${part}.ndjson`
}

function buildNdjsonPayload(rows = []) {
  const archivedAt = new Date().toISOString()
  return rows.map(row => JSON.stringify({
    archived_action: ACTION_TYPE,
    archived_at: archivedAt,
    ...row
  })).join('\n')
}

function approxBytes(value) {
  return new TextEncoder().encode(String(value ?? '')).byteLength
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

async function ensureArchiveTable(env) {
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

async function recordArchiveObject(env, entry) {
  await ensureArchiveTable(env)
  await resolveArchiveDb(env).prepare(`
    INSERT INTO d1_retention_archive_objects (
      table_name, action_type, archive_key, row_count, approx_bytes,
      min_row_id, max_row_id, min_date, max_date, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'))
  `).bind(
    TABLE_NAME,
    ACTION_TYPE,
    entry.archive_key,
    entry.row_count,
    entry.approx_bytes,
    entry.min_row_id,
    entry.max_row_id,
    entry.min_date,
    entry.max_date
  ).run()
}

async function putAndVerifyArchive(env, rows, now, batchNumber) {
  const storage = resolveArchiveStorage(env)
  const archiveKey = archiveObjectKey(now, batchNumber)
  const payload = buildNdjsonPayload(rows)
  const sourceHash = await sha256Hex(payload)
  await storage.put(archiveKey, payload, {
    httpMetadata: { contentType: 'application/x-ndjson; charset=utf-8' },
    customMetadata: { sha256: sourceHash }
  })
  if (typeof storage.get !== 'function') throw new Error('archive_readback_unavailable')
  const storedObject = await storage.get(archiveKey)
  if (!storedObject || typeof storedObject.text !== 'function') throw new Error('archive_readback_missing')
  const readbackPayload = await storedObject.text()
  const readbackHash = await sha256Hex(readbackPayload)
  if (sourceHash !== readbackHash) throw new Error('archive_readback_hash_mismatch')
  return { archive_key: archiveKey, approx_bytes: approxBytes(payload), sha256: sourceHash }
}

async function selectEligibleRows(env, cutoffDate, batchSize) {
  const { results } = await env.DB.prepare(`
    SELECT id, order_id, mutation_source, mutation_reason, mutation_status,
           block_reason, previous_oms_status, previous_shipping_status,
           previous_tracking_number, previous_order_type,
           requested_oms_status, requested_shipping_status,
           requested_tracking_number, next_oms_status, next_shipping_status,
           next_tracking_number, next_order_type, metadata_json, created_at
    FROM order_workflow_mutation_audit
    WHERE mutation_status = 'skipped_no_change'
      AND created_at <> ''
      AND date(created_at) < date(?)
    ORDER BY id ASC
    LIMIT ?
  `).bind(cutoffDate, batchSize).all()
  return results || []
}

async function deleteRows(env, ids) {
  const marks = ids.map(() => '?').join(',')
  const result = await env.DB.prepare(`
    DELETE FROM order_workflow_mutation_audit
    WHERE id IN (${marks})
      AND mutation_status = 'skipped_no_change'
  `).bind(...ids).run()
  const changes = Number(result?.meta?.changes ?? ids.length)
  if (changes !== ids.length) throw new Error(`order_audit_delete_mismatch:${changes}/${ids.length}`)
}

export async function archiveOrderWorkflowSkippedNoChange(env, now, options = {}) {
  const retentionDays = positiveInt(options.retention_days, RETENTION_DAYS)
  const cutoffDate = subtractDays(bangkokDateString(now), retentionDays)
  const batchSize = Math.min(positiveInt(options.batch_size, BATCH_SIZE), BATCH_SIZE)
  const maxBatches = positiveInt(options.max_batches, MAX_BATCHES)
  const dryRun = options.dry_run === true
  const summary = {
    cutoff_date: cutoffDate,
    dry_run: dryRun,
    archive_objects: 0,
    verified_archive_objects: 0,
    rows_deleted: 0,
    rows_compacted: 0,
    approx_bytes_archived: 0,
    approx_bytes_freed: 0
  }

  for (let batchNumber = 1; batchNumber <= (dryRun ? 1 : maxBatches); batchNumber += 1) {
    const rows = await selectEligibleRows(env, cutoffDate, batchSize)
    if (!rows.length) break
    const estimatedFreed = rows.reduce((sum, row) => sum + approxBytes(JSON.stringify(row)), 0)
    if (dryRun) {
      summary.rows_deleted = rows.length
      summary.approx_bytes_freed = estimatedFreed
      break
    }

    const archive = await putAndVerifyArchive(env, rows, now, batchNumber)
    const ids = rows.map(row => Number(row.id)).filter(id => id > 0)
    await recordArchiveObject(env, {
      archive_key: archive.archive_key,
      row_count: rows.length,
      approx_bytes: archive.approx_bytes,
      min_row_id: ids[0] || 0,
      max_row_id: ids[ids.length - 1] || 0,
      min_date: cleanText(rows[0]?.created_at).slice(0, 10),
      max_date: cleanText(rows[rows.length - 1]?.created_at).slice(0, 10)
    })
    await deleteRows(env, ids)

    summary.archive_objects += 1
    summary.verified_archive_objects += 1
    summary.rows_deleted += rows.length
    summary.approx_bytes_archived += archive.approx_bytes
    summary.approx_bytes_freed += estimatedFreed
  }

  return summary
}
