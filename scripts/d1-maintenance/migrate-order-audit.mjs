import fs from 'node:fs'
import path from 'node:path'
import {
  bangkokDateString,
  ensureRuntimeDirectory,
  executeD1File,
  exportD1Table,
  getR2Object,
  putR2Object,
  queryD1,
  repoRoot,
  sha256File,
  sqlValue,
  timestamp,
  writeJson
} from './cloudflare-cli-core.mjs'

const MAIN_DB = 'huyvan-analytics-db-cleanrepack-20260705'
const LOG_DB = 'huyvan-logs-db'
const LOG_R2 = 'huyvan-logs'
const TABLE = 'order_workflow_mutation_audit'
const COLUMNS = [
  'id', 'order_id', 'mutation_source', 'mutation_reason', 'mutation_status',
  'block_reason', 'previous_oms_status', 'previous_shipping_status',
  'previous_tracking_number', 'previous_order_type', 'requested_oms_status',
  'requested_shipping_status', 'requested_tracking_number', 'next_oms_status',
  'next_shipping_status', 'next_tracking_number', 'next_order_type',
  'metadata_json', 'created_at'
]

function parseArgs(argv) {
  const args = {
    phase: 'all-safe',
    batchSize: 500,
    runtimeDir: '',
    confirmDrop: false
  }
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--phase') args.phase = String(argv[++index] || '')
    else if (value === '--batch-size') args.batchSize = Math.min(500, Math.max(1, Number(argv[++index] || 500)))
    else if (value === '--runtime-dir') args.runtimeDir = path.resolve(argv[++index] || '')
    else if (value === '--confirm-drop-main-audit') args.confirmDrop = true
    else if (value === '--help') args.help = true
  }
  return args
}

function usage() {
  console.log(`Usage:
  node scripts/d1-maintenance/migrate-order-audit.mjs --phase all-safe
  node scripts/d1-maintenance/migrate-order-audit.mjs --phase schema|backup|seed|verify
  node scripts/d1-maintenance/migrate-order-audit.mjs --phase drop --confirm-drop-main-audit

all-safe runs schema + full R2 backup/SHA readback + seed applied/blocked + verify.
It never drops the Main D1 table.`)
}

function stats(database) {
  const sql = `
    SELECT COUNT(*) AS total_rows,
           SUM(CASE WHEN mutation_status='applied' THEN 1 ELSE 0 END) AS applied_rows,
           SUM(CASE WHEN mutation_status='blocked' THEN 1 ELSE 0 END) AS blocked_rows,
           SUM(CASE WHEN mutation_status='skipped_no_change' THEN 1 ELSE 0 END) AS skipped_rows,
           MIN(id) AS min_id, MAX(id) AS max_id,
           MIN(created_at) AS min_created_at, MAX(created_at) AS max_created_at,
           SUM(LENGTH(COALESCE(metadata_json,''))) AS metadata_bytes
    FROM ${TABLE}
  `
  return queryD1(database, sql).results[0] || {}
}

function applySchema(runtimeDir) {
  const migration = path.join(repoRoot, 'apps', 'worker-api', 'migrations', 'logs-core', '0001-order-audit-schema.sql')
  executeD1File(LOG_DB, migration)
  const schema = queryD1(LOG_DB, `
    SELECT name, type FROM sqlite_master
    WHERE name IN (
      '${TABLE}',
      'idx_order_workflow_mutation_audit_order',
      'idx_order_workflow_mutation_audit_retention',
      'd1_retention_archive_checksums'
    ) ORDER BY type, name
  `).results
  writeJson(path.join(runtimeDir, 'log-db-schema-readback.json'), schema)
  if (!schema.some(row => row.name === TABLE && row.type === 'table')) {
    throw new Error('log_db_audit_schema_missing')
  }
  return schema
}

function backupAudit(runtimeDir, now = new Date()) {
  const sourceStats = stats(MAIN_DB)
  const sqlPath = path.join(runtimeDir, `${TABLE}.pre-cutover.sql`)
  if (!fs.existsSync(sqlPath)) exportD1Table(MAIN_DB, TABLE, sqlPath)

  const datePart = bangkokDateString(now)
  const objectKey = `backups/order-audit-log-db/${datePart}/pre-cutover/${TABLE}-${timestamp(now)}.sql`
  const readbackPath = path.join(runtimeDir, `${TABLE}.pre-cutover.readback.sql`)
  const sourceHash = sha256File(sqlPath)
  putR2Object(LOG_R2, objectKey, sqlPath, 'application/sql; charset=utf-8')
  getR2Object(LOG_R2, objectKey, readbackPath)
  const readbackHash = sha256File(readbackPath)
  if (sourceHash !== readbackHash) throw new Error('full_audit_backup_sha256_mismatch')

  const manifest = {
    ok: true,
    database: MAIN_DB,
    table: TABLE,
    r2_bucket: LOG_R2,
    r2_key: objectKey,
    source_file: sqlPath,
    readback_file: readbackPath,
    sha256: sourceHash,
    source_bytes: fs.statSync(sqlPath).size,
    readback_bytes: fs.statSync(readbackPath).size,
    source_stats: sourceStats,
    verified_at: new Date().toISOString()
  }
  const manifestPath = path.join(runtimeDir, 'audit-full-backup-manifest.json')
  writeJson(manifestPath, manifest)
  const manifestKey = `${objectKey}.manifest.json`
  const manifestReadback = path.join(runtimeDir, 'audit-full-backup-manifest.readback.json')
  putR2Object(LOG_R2, manifestKey, manifestPath, 'application/json; charset=utf-8')
  getR2Object(LOG_R2, manifestKey, manifestReadback)
  if (sha256File(manifestPath) !== sha256File(manifestReadback)) {
    throw new Error('full_audit_manifest_sha256_mismatch')
  }
  return manifest
}

function sourceMeaningfulRows(afterId, batchSize) {
  return queryD1(MAIN_DB, `
    SELECT ${COLUMNS.join(', ')}
    FROM ${TABLE}
    WHERE mutation_status IN ('applied','blocked')
      AND id > ${Number(afterId || 0)}
    ORDER BY id ASC
    LIMIT ${Number(batchSize)}
  `).results
}

function seedMeaningfulAudit(runtimeDir, batchSize) {
  const expected = stats(MAIN_DB)
  let afterId = 0
  let batchNumber = 0
  let rowsSeen = 0
  while (true) {
    const rows = sourceMeaningfulRows(afterId, batchSize)
    if (!rows.length) break
    batchNumber += 1
    const statements = rows.map(row => {
      const values = COLUMNS.map(column => sqlValue(row[column])).join(', ')
      return `INSERT OR IGNORE INTO ${TABLE} (${COLUMNS.join(', ')}) VALUES (${values});`
    })
    const batchPath = path.join(runtimeDir, `seed-meaningful-part-${String(batchNumber).padStart(3, '0')}.sql`)
    fs.writeFileSync(batchPath, `${statements.join('\n')}\n`, 'utf8')
    executeD1File(LOG_DB, batchPath)
    rowsSeen += rows.length
    afterId = Number(rows.at(-1).id)
  }

  const actual = stats(LOG_DB)
  const expectedMeaningful = Number(expected.applied_rows || 0) + Number(expected.blocked_rows || 0)
  if (Number(actual.total_rows || 0) !== expectedMeaningful) {
    throw new Error(`log_db_seed_count_mismatch:${actual.total_rows}/${expectedMeaningful}`)
  }
  if (Number(actual.applied_rows || 0) !== Number(expected.applied_rows || 0)) {
    throw new Error('log_db_seed_applied_mismatch')
  }
  if (Number(actual.blocked_rows || 0) !== Number(expected.blocked_rows || 0)) {
    throw new Error('log_db_seed_blocked_mismatch')
  }
  const summary = { expected, actual, rows_seen: rowsSeen, batches: batchNumber }
  writeJson(path.join(runtimeDir, 'audit-seed-readback.json'), summary)
  return summary
}

function verifyCutoverData(runtimeDir) {
  const source = stats(MAIN_DB)
  const target = stats(LOG_DB)
  const expectedTarget = Number(source.applied_rows || 0) + Number(source.blocked_rows || 0)
  const manifestPath = path.join(runtimeDir, 'audit-full-backup-manifest.json')
  if (!fs.existsSync(manifestPath)) throw new Error('audit_backup_manifest_missing')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (
    !manifest.ok ||
    !manifest.sha256 ||
    manifest.sha256 !== sha256File(manifest.source_file) ||
    manifest.sha256 !== sha256File(manifest.readback_file)
  ) {
    throw new Error('audit_backup_manifest_invalid')
  }
  if (Number(target.total_rows || 0) < expectedTarget) throw new Error('audit_target_total_mismatch')
  if (Number(target.applied_rows || 0) < Number(source.applied_rows || 0)) {
    throw new Error('audit_target_applied_mismatch')
  }
  if (Number(target.blocked_rows || 0) < Number(source.blocked_rows || 0)) {
    throw new Error('audit_target_blocked_mismatch')
  }
  const summary = { ok: true, source, target, backup: manifest }
  writeJson(path.join(runtimeDir, 'audit-cutover-verification.json'), summary)
  return summary
}

function dropMainAudit(runtimeDir, confirmDrop) {
  if (!confirmDrop) throw new Error('drop_requires_confirm_drop_main_audit')
  const verification = verifyCutoverData(runtimeDir)
  if (!verification.ok) throw new Error('drop_preflight_failed')
  const filePath = path.join(runtimeDir, 'drop-main-order-audit.sql')
  fs.writeFileSync(filePath, `DROP TABLE ${TABLE};\n`, 'utf8')
  executeD1File(MAIN_DB, filePath)
  const remaining = queryD1(MAIN_DB, `SELECT COUNT(*) AS table_count FROM sqlite_master WHERE type='table' AND name='${TABLE}'`).results[0]
  if (Number(remaining?.table_count || 0) !== 0) throw new Error('main_audit_drop_readback_failed')
  const summary = { ok: true, dropped_table: TABLE, dropped_at: new Date().toISOString(), readback: remaining }
  writeJson(path.join(runtimeDir, 'audit-main-drop-readback.json'), summary)
  return summary
}

const args = parseArgs(process.argv.slice(2))
if (args.help) {
  usage()
  process.exit(0)
}

const allowedPhases = new Set(['all-safe', 'schema', 'backup', 'seed', 'verify', 'drop'])
if (!allowedPhases.has(args.phase)) {
  throw new Error(`unsupported_phase:${args.phase}`)
}

const runRoot = args.runtimeDir || path.join(
  'E:\\ShopHuyVan\\runtime',
  'log-audit-split',
  bangkokDateString(),
  `run-${timestamp()}`
)
ensureRuntimeDirectory(runRoot)
const output = { phase: args.phase, runtime_dir: runRoot }

if (args.phase === 'all-safe' || args.phase === 'schema') output.schema = applySchema(runRoot)
if (args.phase === 'all-safe' || args.phase === 'backup') output.backup = backupAudit(runRoot)
if (args.phase === 'all-safe' || args.phase === 'seed') output.seed = seedMeaningfulAudit(runRoot, args.batchSize)
if (args.phase === 'all-safe' || args.phase === 'verify') output.verify = verifyCutoverData(runRoot)
if (args.phase === 'drop') output.drop = dropMainAudit(runRoot, args.confirmDrop)

writeJson(path.join(runRoot, 'result.json'), output)
console.log(JSON.stringify({ ok: true, phase: args.phase, runtime_dir: runRoot }, null, 2))
