import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { compactOrderAnalyticsSourceJson } from '../../apps/worker-api/src/core/operations/d1-retention-core.js'
import { extractD1SizeBytesFromInfo } from '../measure-d1-capacity.mjs'
import {
  bangkokDateString,
  ensureRuntimeDirectory,
  executeD1File,
  getR2Object,
  infoD1,
  putR2Object,
  queryD1,
  sha256File,
  sqlValue,
  timestamp,
  writeJson
} from './cloudflare-cli-core.mjs'

const MAIN_DB = 'huyvan-analytics-db-cleanrepack-20260705'
const LOG_DB = 'huyvan-logs-db'
const LOG_R2 = 'huyvan-logs'
const TABLE = 'order_analytics'
const ACTION = 'compact_source_json'

function positiveInt(value, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback
  return Math.min(parsed, maximum)
}

function parseArgs(argv = []) {
  const args = {
    execute: false,
    retentionDays: 1,
    batchSize: 500,
    maxBatches: 24,
    runtimeDir: '',
    help: false
  }
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--execute') args.execute = true
    else if (value === '--retention-days') args.retentionDays = positiveInt(argv[++index], 1, 3650)
    else if (value === '--batch-size') args.batchSize = positiveInt(argv[++index], 500, 500)
    else if (value === '--max-batches') args.maxBatches = positiveInt(argv[++index], 24, 100)
    else if (value === '--runtime-dir') args.runtimeDir = path.resolve(argv[++index] || '')
    else if (value === '--help') args.help = true
    else throw new Error(`unsupported_argument:${value}`)
  }
  return args
}

function usage() {
  console.log(`Usage:
  node scripts/d1-maintenance/compact-order-analytics.mjs
  node scripts/d1-maintenance/compact-order-analytics.mjs --execute --retention-days 1 --batch-size 500 --max-batches 24

Default mode is read-only. --execute archives every batch to R2, downloads it,
verifies SHA-256, records the checksum in LOG_DB, and only then compacts Main D1.`)
}

function subtractDays(dateString, days) {
  const date = new Date(`${dateString}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - days)
  return date.toISOString().slice(0, 10)
}

function approxBytes(value) {
  return Buffer.byteLength(String(value ?? ''), 'utf8')
}

function sourceRows(cutoffDate, batchSize) {
  return queryD1(MAIN_DB, `
    SELECT order_sn, platform, shop, order_date, computed_at, warning, source_json
    FROM ${TABLE}
    WHERE computed_at <> ''
      AND date(computed_at) < date(${sqlValue(cutoffDate)})
      AND json_valid(source_json)
      AND COALESCE(json_extract(source_json, '$.payload_compacted'), 0) <> 1
    ORDER BY LENGTH(COALESCE(source_json, '')) DESC, computed_at ASC, order_sn ASC
    LIMIT ${Number(batchSize)}
  `).results
}

function eligibleStats(cutoffDate) {
  return queryD1(MAIN_DB, `
    SELECT COUNT(*) AS eligible_rows,
           SUM(LENGTH(COALESCE(source_json, ''))) AS source_json_bytes,
           MIN(computed_at) AS min_computed_at,
           MAX(computed_at) AS max_computed_at
    FROM ${TABLE}
    WHERE computed_at <> ''
      AND date(computed_at) < date(${sqlValue(cutoffDate)})
      AND json_valid(source_json)
      AND COALESCE(json_extract(source_json, '$.payload_compacted'), 0) <> 1
  `).results[0] || {}
}

function databaseSize() {
  const extracted = extractD1SizeBytesFromInfo(infoD1(MAIN_DB))
  return {
    size_bytes: extracted.size_bytes,
    size_source_path: extracted.size_source_path
  }
}

function archiveKey(now, batchNumber) {
  return `archives/d1/order_analytics/${bangkokDateString(now)}/${ACTION}-${timestamp(now)}-part-${String(batchNumber).padStart(3, '0')}.ndjson`
}

function writeArchive(runtimeDir, rows, now, batchNumber) {
  const key = archiveKey(now, batchNumber)
  const part = String(batchNumber).padStart(3, '0')
  const sourcePath = path.join(runtimeDir, `order-analytics-source-part-${part}.ndjson`)
  const readbackPath = path.join(runtimeDir, `order-analytics-source-part-${part}.readback.ndjson`)
  const payload = rows.map(row => JSON.stringify({
    archived_action: ACTION,
    archived_at: now.toISOString(),
    ...row
  })).join('\n')
  fs.writeFileSync(sourcePath, `${payload}\n`, 'utf8')
  putR2Object(LOG_R2, key, sourcePath, 'application/x-ndjson; charset=utf-8')
  getR2Object(LOG_R2, key, readbackPath)
  const sha256 = sha256File(sourcePath)
  const readbackSha256 = sha256File(readbackPath)
  if (sha256 !== readbackSha256) throw new Error(`archive_sha256_mismatch:${part}`)

  const manifest = {
    ok: true,
    table: TABLE,
    action: ACTION,
    r2_bucket: LOG_R2,
    r2_key: key,
    row_count: rows.length,
    approx_bytes: fs.statSync(sourcePath).size,
    sha256,
    source_file: sourcePath,
    readback_file: readbackPath,
    verified_at: new Date().toISOString()
  }
  const manifestPath = path.join(runtimeDir, `order-analytics-source-part-${part}.manifest.json`)
  const manifestReadbackPath = path.join(runtimeDir, `order-analytics-source-part-${part}.manifest.readback.json`)
  writeJson(manifestPath, manifest)
  putR2Object(LOG_R2, `${key}.manifest.json`, manifestPath, 'application/json; charset=utf-8')
  getR2Object(LOG_R2, `${key}.manifest.json`, manifestReadbackPath)
  if (sha256File(manifestPath) !== sha256File(manifestReadbackPath)) {
    throw new Error(`archive_manifest_sha256_mismatch:${part}`)
  }
  return manifest
}

function recordVerifiedChecksum(manifest) {
  queryD1(LOG_DB, `
    INSERT INTO d1_retention_archive_checksums (
      archive_key, table_name, action_type, sha256, row_count,
      approx_bytes, verification_status, verified_at
    ) VALUES (
      ${sqlValue(manifest.r2_key)}, ${sqlValue(TABLE)}, ${sqlValue(ACTION)},
      ${sqlValue(manifest.sha256)}, ${Number(manifest.row_count)},
      ${Number(manifest.approx_bytes)}, 'verified', datetime('now', '+7 hours')
    )
    ON CONFLICT(archive_key) DO UPDATE SET
      sha256=excluded.sha256,
      row_count=excluded.row_count,
      approx_bytes=excluded.approx_bytes,
      verification_status='verified',
      verified_at=excluded.verified_at
  `)
}

function recordArchiveObject(manifest, rows) {
  const dates = rows.map(row => String(row.computed_at || row.order_date || '').slice(0, 10)).filter(Boolean).sort()
  queryD1(LOG_DB, `
    INSERT INTO d1_retention_archive_objects (
      table_name, action_type, archive_key, row_count, approx_bytes,
      min_row_id, max_row_id, min_date, max_date, created_at
    ) VALUES (
      ${sqlValue(TABLE)}, ${sqlValue(ACTION)}, ${sqlValue(manifest.r2_key)},
      ${Number(rows.length)}, ${Number(manifest.approx_bytes)}, 0, 0,
      ${sqlValue(dates[0] || '')}, ${sqlValue(dates.at(-1) || '')},
      datetime('now', '+7 hours')
    )
    ON CONFLICT(archive_key) DO NOTHING
  `)
}

function totalChanges(payload) {
  const rows = Array.isArray(payload) ? payload : [payload]
  const changes = rows.map(item => item?.meta?.changes).filter(value => value !== undefined)
  if (!changes.length) return null
  return changes.reduce((sum, value) => sum + Number(value || 0), 0)
}

function compactBatch(runtimeDir, rows, now, batchNumber) {
  const manifest = writeArchive(runtimeDir, rows, now, batchNumber)
  recordVerifiedChecksum(manifest)

  const compactedRows = rows.map(row => ({
    ...row,
    compacted_source_json: compactOrderAnalyticsSourceJson(row.source_json, manifest.r2_key)
  })).filter(row => row.compacted_source_json && approxBytes(row.compacted_source_json) < approxBytes(row.source_json))
  if (!compactedRows.length) return { rows_compacted: 0, approx_bytes_freed: 0, manifest }

  const statements = compactedRows.map(row => `
    UPDATE ${TABLE}
    SET source_json = ${sqlValue(row.compacted_source_json)}
    WHERE order_sn = ${sqlValue(row.order_sn)}
      AND computed_at = ${sqlValue(row.computed_at)}
      AND source_json = ${sqlValue(row.source_json)};
  `.trim())
  const part = String(batchNumber).padStart(3, '0')
  const updatePath = path.join(runtimeDir, `order-analytics-compact-part-${part}.sql`)
  fs.writeFileSync(updatePath, `${statements.join('\n')}\n`, 'utf8')
  const execution = executeD1File(MAIN_DB, updatePath)
  const changes = totalChanges(execution)

  const readback = queryD1(MAIN_DB, `
    SELECT COUNT(*) AS compacted_rows
    FROM ${TABLE}
    WHERE json_extract(source_json, '$.payload_compacted') = 1
      AND json_extract(source_json, '$.archive_key') = ${sqlValue(manifest.r2_key)}
  `).results[0] || {}
  if (Number(readback.compacted_rows || 0) !== compactedRows.length) {
    throw new Error(`compact_readback_mismatch:${readback.compacted_rows}/${compactedRows.length}`)
  }
  recordArchiveObject(manifest, compactedRows)
  const freed = compactedRows.reduce((sum, row) => (
    sum + approxBytes(row.source_json) - approxBytes(row.compacted_source_json)
  ), 0)
  return {
    rows_compacted: compactedRows.length,
    approx_bytes_freed: freed,
    wrangler_reported_changes: changes,
    manifest,
    database_size: databaseSize()
  }
}

function run(options) {
  const cutoffDate = subtractDays(bangkokDateString(), options.retentionDays)
  const runRoot = options.runtimeDir || path.join(
    'E:\\ShopHuyVan\\runtime',
    'log-audit-split',
    bangkokDateString(),
    `order-analytics-${timestamp()}`
  )
  ensureRuntimeDirectory(runRoot)
  const before = {
    cutoff_date: cutoffDate,
    eligible: eligibleStats(cutoffDate),
    database_size: databaseSize()
  }
  if (!options.execute) {
    const result = { ok: true, dry_run: true, runtime_dir: runRoot, before }
    writeJson(path.join(runRoot, 'dry-run.json'), result)
    return result
  }

  const batches = []
  for (let batchNumber = 1; batchNumber <= options.maxBatches; batchNumber += 1) {
    const rows = sourceRows(cutoffDate, options.batchSize)
    if (!rows.length) break
    const result = compactBatch(runRoot, rows, new Date(), batchNumber)
    batches.push({ batch_number: batchNumber, ...result })
    writeJson(path.join(runRoot, 'progress.json'), { before, batches })
    if (!result.rows_compacted) break
  }
  const after = {
    eligible: eligibleStats(cutoffDate),
    database_size: databaseSize()
  }
  const result = {
    ok: true,
    dry_run: false,
    runtime_dir: runRoot,
    before,
    batches,
    after,
    rows_compacted: batches.reduce((sum, batch) => sum + batch.rows_compacted, 0),
    approx_bytes_freed: batches.reduce((sum, batch) => sum + batch.approx_bytes_freed, 0)
  }
  writeJson(path.join(runRoot, 'result.json'), result)
  return result
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    usage()
    return
  }
  console.log(JSON.stringify(run(options), null, 2))
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] || '').href
if (isMain) {
  main().catch(error => {
    console.error(error?.message || String(error))
    process.exitCode = 1
  })
}

export { compactBatch, eligibleStats, parseArgs, run, sourceRows }
