import { deleteStoredFileObject } from './evidence-storage-bindings.js'

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000
const PACKING_VIDEO_RETENTION_DAYS = 30
const PACKING_VIDEO_BATCH_SIZE = 50
const PACKING_VIDEO_MAX_BATCHES = 20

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

function positiveInt(value, fallback) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function rowIds(rows = []) {
  return rows.map(row => Number(row.id || 0)).filter(id => id > 0)
}

async function deletePackingVideoRows(env, ids = []) {
  if (!ids.length) return
  const marks = ids.map(() => '?').join(',')
  await env.DB.prepare(`
    DELETE FROM packing_videos
    WHERE id IN (${marks})
  `).bind(...ids).run()
}

export async function runPackingVideoRetentionMaintenance(env, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  if (!env?.DB) return { status: 'skipped', reason: 'db_unavailable' }
  if (!env?.STORAGE?.delete && !env?.EVIDENCE_R2?.delete) {
    return { status: 'skipped', reason: 'storage_unavailable' }
  }

  const cutoffDate = subtractDays(bangkokDateString(now), PACKING_VIDEO_RETENTION_DAYS)
  const maxBatches = positiveInt(options.max_batches, PACKING_VIDEO_MAX_BATCHES)
  const batchSize = positiveInt(options.batch_size, PACKING_VIDEO_BATCH_SIZE)
  const summary = {
    status: 'ok',
    cutoff_date: cutoffDate,
    rows_deleted: 0,
    storage_objects_deleted: 0,
    batches: 0
  }

  for (let batchNumber = 1; batchNumber <= maxBatches; batchNumber += 1) {
    const { results } = await env.DB.prepare(`
      SELECT id, order_id, video_url, created_at
      FROM packing_videos
      WHERE created_at <> ''
        AND date(created_at) < date(?)
      ORDER BY datetime(created_at) ASC, id ASC
      LIMIT ?
    `).bind(cutoffDate, batchSize).all()
    const rows = results || []
    if (!rows.length) break

    for (const row of rows) {
      const storageKey = cleanText(row.video_url)
      if (!storageKey) continue
      const deleted = await deleteStoredFileObject(env, storageKey)
      if (deleted.deleted) summary.storage_objects_deleted += 1
    }

    const ids = rowIds(rows)
    await deletePackingVideoRows(env, ids)
    summary.rows_deleted += rows.length
    summary.batches += 1
  }

  return summary
}
