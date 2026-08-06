import { resolveArchiveDb, resolveArchiveStorage } from './archive-resource-bindings.js'
import { putAndVerifyR2Text } from './verified-r2-archive-core.js'
import { requireReviewDatabase } from '../reviews/review-database-core.js'

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000
const REVIEW_RAW_RETENTION_DAYS = 3
const REVIEW_RAW_BATCH_SIZE = 100
const REVIEW_RAW_MAX_BATCHES = 1
const WRITE_SUB_BATCH_SIZE = 40

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function positiveInt(value, fallback, max) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback
  return Math.min(parsed, max)
}

function bangkokDateString(date = new Date()) {
  return new Date(date.getTime() + BANGKOK_OFFSET_MS).toISOString().slice(0, 10)
}

function subtractDays(dateString, days) {
  const utcDate = new Date(`${dateString}T00:00:00Z`)
  utcDate.setUTCDate(utcDate.getUTCDate() - days)
  return utcDate.toISOString().slice(0, 10)
}

function approxBytes(value) {
  return new TextEncoder().encode(String(value ?? '')).byteLength
}

function archiveKey(now, batchNumber) {
  const datePart = bangkokDateString(now)
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  return `archives/d1/marketplace_product_reviews/${datePart}/compact-raw-data-${stamp}-part-${String(batchNumber).padStart(3, '0')}.ndjson`
}

function buildArchivePayload(rows = []) {
  const archivedAt = new Date().toISOString()
  return rows.map(row => JSON.stringify({
    archived_action: 'compact_raw_data',
    archived_at: archivedAt,
    ...row
  })).join('\n')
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
}

async function recordArchive(env, archive, rows) {
  await ensureArchiveTable(env)
  const ids = rows.map(row => Number(row.id || 0)).filter(Boolean)
  await resolveArchiveDb(env).prepare(`
    INSERT INTO d1_retention_archive_objects (
      table_name, action_type, archive_key, row_count, approx_bytes,
      min_row_id, max_row_id, min_date, max_date, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'))
  `).bind(
    'marketplace_product_reviews',
    'compact_raw_data',
    archive.archive_key,
    rows.length,
    archive.approx_bytes,
    ids[0] || 0,
    ids[ids.length - 1] || 0,
    cleanText(rows[0]?.updated_at).slice(0, 10),
    cleanText(rows[rows.length - 1]?.updated_at).slice(0, 10)
  ).run()
}

async function compactRowsCompareAndSet(reviewDb, rows = []) {
  let compacted = 0
  for (let index = 0; index < rows.length; index += WRITE_SUB_BATCH_SIZE) {
    const chunk = rows.slice(index, index + WRITE_SUB_BATCH_SIZE)
    const results = await reviewDb.batch(chunk.map(row => reviewDb.prepare(`
      UPDATE marketplace_product_reviews
      SET raw_data = '{}',
          updated_at = datetime('now', '+7 hours')
      WHERE id = ?
        AND raw_data = ?
    `).bind(Number(row.id), String(row.raw_data ?? ''))))
    if (!Array.isArray(results)) compacted += chunk.length
    else for (const result of results) compacted += Number(result?.meta?.changes || 0)
  }
  return compacted
}

export async function compactHistoricalReviewRawData(env, now, options = {}) {
  const reviewDb = requireReviewDatabase(env)
  const retentionDays = positiveInt(options.retention_days, REVIEW_RAW_RETENTION_DAYS, 365)
  const batchSize = positiveInt(options.batch_size, REVIEW_RAW_BATCH_SIZE, REVIEW_RAW_BATCH_SIZE)
  const maxBatches = positiveInt(options.max_batches, REVIEW_RAW_MAX_BATCHES, 10)
  const cutoffDate = subtractDays(bangkokDateString(now), retentionDays)
  const dryRun = options.dry_run === true
  const summary = {
    cutoff_date: cutoffDate,
    dry_run: dryRun,
    archive_objects: 0,
    verified_archive_objects: 0,
    rows_compacted: 0,
    rows_changed_since_archive: 0,
    approx_bytes_archived: 0,
    approx_bytes_freed: 0
  }

  for (let batchNumber = 1; batchNumber <= (dryRun ? 1 : maxBatches); batchNumber += 1) {
    let results
    try {
      ({ results } = await reviewDb.prepare(`
        SELECT id, platform, shop, review_id, platform_item_id, item_sku,
               source, reviewed_at, synced_at, updated_at, raw_data
        FROM marketplace_product_reviews
        WHERE COALESCE(raw_data, '') NOT IN ('', '{}')
          AND updated_at <> ''
          AND date(updated_at) < date(?)
        ORDER BY LENGTH(COALESCE(raw_data, '')) DESC, id ASC
        LIMIT ?
      `).bind(cutoffDate, batchSize).all())
    } catch (error) {
      return { ...summary, status: 'skipped', reason: 'review_table_unavailable', error: cleanText(error?.message) }
    }
    const rows = results || []
    if (!rows.length) break
    const bytesFreed = rows.reduce((sum, row) => sum + Math.max(approxBytes(row.raw_data) - 2, 0), 0)
    if (dryRun) {
      summary.rows_compacted = rows.length
      summary.approx_bytes_freed = bytesFreed
      break
    }

    const key = archiveKey(now, batchNumber)
    const payload = buildArchivePayload(rows)
    const archive = await putAndVerifyR2Text(resolveArchiveStorage(env), key, payload, {
      httpMetadata: { contentType: 'application/x-ndjson; charset=utf-8' }
    })
    await recordArchive(env, archive, rows)
    const compacted = await compactRowsCompareAndSet(reviewDb, rows)
    summary.archive_objects += 1
    summary.verified_archive_objects += 1
    summary.rows_compacted += compacted
    summary.rows_changed_since_archive += rows.length - compacted
    summary.approx_bytes_archived += archive.approx_bytes
    summary.approx_bytes_freed += compacted === rows.length
      ? bytesFreed
      : Math.round(bytesFreed * (compacted / rows.length))
  }
  return summary
}
