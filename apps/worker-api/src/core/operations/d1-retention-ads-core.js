import { resolveArchiveDb, resolveArchiveStorage } from './archive-resource-bindings.js'
import { putExternalAdsArchiveObject } from './ads-archive-client.js'
import { resolveAdsDatabase } from '../ads/ads-database-core.js'
import { putAndVerifyR2Text } from './verified-r2-archive-core.js'

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000
const ADS_RAW_RETENTION_DAYS = 30
const ADS_HOURLY_RAW_RETENTION_DAYS = 30
const ADS_ACTION_LOG_RETENTION_DAYS = 90
const ADS_RAW_BATCH_SIZE = 100
const ADS_HOURLY_RAW_BATCH_SIZE = 100
const ADS_ACTION_LOG_BATCH_SIZE = 25
const ADS_RAW_MAX_BATCHES = 20
const ADS_HOURLY_RAW_MAX_BATCHES = 20
const ADS_ACTION_LOG_MAX_BATCHES = 4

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
  const ids = archiveRowIds(rows)
  const payloadBytes = approxBytes(payload)
  const externalArchive = await putExternalAdsArchiveObject(env, {
    archive_key: archiveKey,
    table_name: tableName,
    action_type: actionType,
    payload,
    row_count: rows.length,
    approx_bytes: payloadBytes,
    min_row_id: ids[0] || 0,
    max_row_id: ids[ids.length - 1] || 0,
    min_date: archiveRowDate(rows[0]),
    max_date: archiveRowDate(rows[rows.length - 1]),
    idempotency_key: `${archiveKey}:${payloadBytes}`
  })
  if (externalArchive) {
    return {
      archive_key: cleanText(externalArchive.archive_key) || archiveKey,
      approx_bytes: Number(externalArchive.approx_bytes || payloadBytes) || payloadBytes,
      external_archive: true
    }
  }
  const verified = await putAndVerifyR2Text(resolveArchiveStorage(env), archiveKey, payload, {
    httpMetadata: {
      contentType: 'application/x-ndjson; charset=utf-8'
    }
  })
  return {
    archive_key: archiveKey,
    approx_bytes: payloadBytes,
    sha256: verified.sha256,
    verified: true
  }
}

function rowIds(rows = []) {
  return rows.map(row => Number(row.id || 0)).filter(id => id > 0)
}

function archiveRowIds(rows = []) {
  return rows.map(row => Number(row.id || row.action_id || 0)).filter(id => id > 0)
}

function archiveRowDate(row = {}) {
  return cleanText(row.snapshot_date || row.created_at || row.applied_at || row.readback_at).slice(0, 10)
}

async function compactAdsSnapshotRawData(env, rows = []) {
  if (!rows.length) return 0
  const adsDb = resolveAdsDatabase(env)
  let compacted = 0
  for (let index = 0; index < rows.length; index += 40) {
    const chunk = rows.slice(index, index + 40)
    const results = await adsDb.batch(chunk.map(row => adsDb.prepare(`
      UPDATE marketplace_ads_campaign_snapshots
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

async function compactAdsHourlySnapshotRawData(env, rows = []) {
  if (!rows.length) return 0
  const adsDb = resolveAdsDatabase(env)
  let compacted = 0
  for (let index = 0; index < rows.length; index += 40) {
    const chunk = rows.slice(index, index + 40)
    const results = await adsDb.batch(chunk.map(row => adsDb.prepare(`
      UPDATE marketplace_ads_hourly_snapshots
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
  if (!rows.length) return 0
  const adsDb = resolveAdsDatabase(env)
  const statements = rows.map(row => adsDb.prepare(`
    UPDATE ads_action_logs
    SET before_payload = '{}',
        proposed_payload = '{}',
        write_payload = '{}',
        response_payload = ?,
        readback_payload = '{}'
    WHERE action_id = ?
      AND before_payload = ?
      AND proposed_payload = ?
      AND write_payload = ?
      AND response_payload = ?
      AND readback_payload = ?
  `).bind(
    compactAdsActionLogResponsePayload(row, archiveKey),
    Number(row.action_id),
    String(row.before_payload ?? ''),
    String(row.proposed_payload ?? ''),
    String(row.write_payload ?? ''),
    String(row.response_payload ?? ''),
    String(row.readback_payload ?? '')
  ))
  const results = await adsDb.batch(statements)
  if (!Array.isArray(results)) return rows.length
  return results.reduce((sum, result) => sum + Number(result?.meta?.changes || 0), 0)
}

export async function compactHistoricalAdsRawData(env, now, options = {}) {
  const retentionDays = positiveInt(options.retention_days, ADS_RAW_RETENTION_DAYS)
  const cutoffDate = subtractDays(bangkokDateString(now), retentionDays)
  const maxBatches = positiveInt(options.max_batches, ADS_RAW_MAX_BATCHES)
  const batchSize = positiveInt(options.batch_size, ADS_RAW_BATCH_SIZE)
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
    const { results } = await resolveAdsDatabase(env).prepare(`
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

    const bytesFreed = rows.reduce((sum, row) => {
      const rawBytes = approxBytes(row.raw_data)
      return sum + Math.max(rawBytes - 2, 0)
    }, 0)
    if (dryRun) {
      summary.rows_compacted += rows.length
      summary.approx_bytes_archived += approxBytes(buildNdjsonPayload(rows, 'compact_raw_data'))
      summary.approx_bytes_freed += bytesFreed
      break
    }

    const archiveObject = await putArchiveObject(env, 'marketplace_ads_campaign_snapshots', 'compact_raw_data', rows, now, batchNumber)
    const ids = rowIds(rows)
    const compacted = await compactAdsSnapshotRawData(env, rows)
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
    summary.rows_compacted += compacted
    summary.approx_bytes_archived += archiveObject.approx_bytes
    summary.approx_bytes_freed += bytesFreed
  }

  return summary
}

export async function compactHistoricalAdsHourlyRawData(env, now, options = {}) {
  const retentionDays = positiveInt(options.retention_days, ADS_HOURLY_RAW_RETENTION_DAYS)
  const cutoffDate = subtractDays(bangkokDateString(now), retentionDays)
  const maxBatches = positiveInt(options.max_batches, ADS_HOURLY_RAW_MAX_BATCHES)
  const batchSize = positiveInt(options.batch_size, ADS_HOURLY_RAW_BATCH_SIZE)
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
    const { results } = await resolveAdsDatabase(env).prepare(`
      SELECT id, platform, shop, snapshot_date, hour, spend, revenue, orders,
             impressions, clicks, ctr, cpc, cvr, roas, raw_data
      FROM marketplace_ads_hourly_snapshots
      WHERE snapshot_date <> ''
        AND date(snapshot_date) < date(?)
        AND COALESCE(raw_data, '') NOT IN ('', '{}')
      ORDER BY snapshot_date ASC, hour ASC, id ASC
      LIMIT ?
    `).bind(cutoffDate, batchSize).all()
    const rows = results || []
    if (!rows.length) break

    const bytesFreed = rows.reduce((sum, row) => {
      const rawBytes = approxBytes(row.raw_data)
      return sum + Math.max(rawBytes - 2, 0)
    }, 0)
    if (dryRun) {
      summary.rows_compacted += rows.length
      summary.approx_bytes_archived += approxBytes(buildNdjsonPayload(rows, 'compact_raw_data'))
      summary.approx_bytes_freed += bytesFreed
      break
    }

    const archiveObject = await putArchiveObject(env, 'marketplace_ads_hourly_snapshots', 'compact_raw_data', rows, now, batchNumber)
    const ids = rowIds(rows)
    const compacted = await compactAdsHourlySnapshotRawData(env, rows)
    await recordArchiveObject(env, {
      table_name: 'marketplace_ads_hourly_snapshots',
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
    summary.rows_compacted += compacted
    summary.approx_bytes_archived += archiveObject.approx_bytes
    summary.approx_bytes_freed += bytesFreed
  }

  return summary
}

export async function compactHistoricalAdsActionLogs(env, now, options = {}) {
  const retentionDays = positiveInt(options.retention_days, ADS_ACTION_LOG_RETENTION_DAYS)
  const cutoffDate = subtractDays(bangkokDateString(now), retentionDays)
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
    const { results } = await resolveAdsDatabase(env).prepare(`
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
    const compacted = await compactAdsActionLogRows(env, rows, archiveObject.archive_key)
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
    summary.rows_compacted += compacted
    summary.approx_bytes_archived += archiveObject.approx_bytes
    summary.approx_bytes_freed += estimatedFreed
  }

  return summary
}
