import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const retention = readFileSync(new URL('../apps/worker-api/src/core/operations/d1-retention-push-queue.js', import.meta.url), 'utf8')
const schema = readFileSync(new URL('../apps/worker-api/src/core/marketplace/push-subscriptions-core.js', import.meta.url), 'utf8')
const migration = readFileSync(new URL('../apps/worker-api/migrations/20260906_main_push_queue_terminal_retention_index.sql', import.meta.url), 'utf8')

const effectiveTimestamp = "date(COALESCE(NULLIF(processed_at, ''), NULLIF(updated_at, ''), created_at))"
const terminalStatuses = "status IN ('done', 'log_only', 'skipped')"
const indexName = 'idx_marketplace_push_sync_queue_terminal_retention'

assert.match(retention, /const PUSH_QUEUE_RETENTION_DAYS = 14/)
assert.match(retention, /const PUSH_QUEUE_BATCH_SIZE = 100/)
assert.match(retention, /const TERMINAL_STATUSES = \['done', 'log_only', 'skipped'\]/)
assert.ok(retention.includes("const TERMINAL_STATUS_SQL = TERMINAL_STATUSES.map(status =>"), 'SQL terminal statuses must derive from the canonical status list')
assert.ok(retention.includes('AND status IN (${TERMINAL_STATUS_SQL})'), 'query must emit literal statuses for the partial-index planner')
assert.ok(retention.includes('prepare(PUSH_QUEUE_RETENTION_QUERY).bind(cutoffDate, batchSize).all()'), 'retention query must bind only cutoff and batch size')
assert.doesNotMatch(retention, /const statusMarks = TERMINAL_STATUSES\\.map/)
assert.ok(retention.includes(effectiveTimestamp), 'retention selector must keep the canonical effective terminal timestamp')
assert.ok(retention.includes(`INDEXED BY ${indexName}`), 'retention selector must force the production-proven terminal-retention index')
assert.match(retention, /await putArchiveObject[\s\S]*await deletePushQueueRows/, 'archive must stay before queue deletion')

for (const source of [schema, migration]) {
  assert.ok(source.includes(indexName), 'additive terminal-retention index must exist')
  assert.ok(source.includes(effectiveTimestamp), 'index expression must match the retention selector expression exactly')
  assert.ok(source.includes(terminalStatuses), 'partial index must contain only terminal queue statuses')
}

assert.doesNotMatch(migration, /\b(?:DROP|DELETE|UPDATE)\b/i, 'migration must remain additive-only')

const queryMatch = retention.match(/const PUSH_QUEUE_RETENTION_QUERY = `([\s\S]*?)`/)
assert.ok(queryMatch, 'retention must keep one canonical SQL query template')
const queryTemplate = queryMatch[1]
const pythonCode = [
  "import json",
  "import sqlite3",
  "import sys",
  "query_template = sys.argv[1]",
  "status_marker = \"${TERMINAL_STATUS_SQL}\"",
  "statuses = ('done', 'log_only', 'skipped')",
  "status_sql = ', '.join(\"'\" + status.replace(\"'\", \"''\") + \"'\" for status in statuses)",
  "query = query_template.replace(status_marker, status_sql)",
  "assert status_marker not in query, 'terminal status SQL marker was not expanded'",
  "broken_query = query_template.replace(status_marker, '?, ?, ?')",
  "db = sqlite3.connect(':memory:')",
  "db.executescript('''",
  "CREATE TABLE marketplace_push_sync_queue (",
  "  id INTEGER PRIMARY KEY, queue_key TEXT UNIQUE, platform TEXT, shop TEXT, shop_id TEXT,",
  "  event_code TEXT, event_group TEXT, action_taken TEXT, entity_id TEXT, order_id TEXT,",
  "  payload TEXT, status TEXT, priority INTEGER, attempts INTEGER, last_error TEXT,",
  "  result TEXT, run_after TEXT, created_at TEXT, updated_at TEXT, processed_at TEXT",
  ");",
  "CREATE INDEX idx_marketplace_push_sync_queue_terminal_retention",
  "ON marketplace_push_sync_queue(date(COALESCE(NULLIF(processed_at, ''), NULLIF(updated_at, ''), created_at)), id)",
  "WHERE COALESCE(NULLIF(processed_at, ''), NULLIF(updated_at, ''), created_at) <> ''",
  "  AND status IN ('done', 'log_only', 'skipped');",
  "''')",
  "insert_sql = 'INSERT INTO marketplace_push_sync_queue (id, queue_key, platform, shop, shop_id, event_code, event_group, action_taken, entity_id, order_id, payload, status, priority, attempts, last_error, result, run_after, created_at, updated_at, processed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'",
  "def add_row(row_id, status, processed_at, updated_at, created_at):",
  "    db.execute(insert_sql, (row_id, 'queue-' + str(row_id), 'shopee', 'test-shop', '1', 'order_status', 'order', 'sync_order', 'entity-' + str(row_id), 'order-' + str(row_id), json.dumps({'id': row_id}), status, 50, 0, '', '{}', '', created_at, updated_at, processed_at))",
  "add_row(1, 'done', '2026-09-01', '', '2026-09-01')",
  "add_row(2, 'log_only', '2026-09-02', '', '2026-09-02')",
  "add_row(3, 'skipped', '2026-09-03', '', '2026-09-03')",
  "add_row(4, 'failed', '2026-09-04', '', '2026-09-04')",
  "add_row(5, 'queued', '', '', '2026-09-05')",
  "add_row(6, 'processing', '', '2026-09-06', '2026-09-06')",
  "add_row(7, 'done', '2026-10-23', '', '2026-10-23')",
  "try:",
  "    db.execute(broken_query, ('2026-10-01', *statuses, 100)).fetchall()",
  "except sqlite3.OperationalError as error:",
  "    current_query_error = str(error)",
  "else:",
  "    raise AssertionError('parameterized status predicate unexpectedly planned with the forced partial index')",
  "assert 'no query solution' in current_query_error, current_query_error",
  "rows = db.execute(query, ('2026-10-01', 100)).fetchall()",
  "selected_ids = [row[0] for row in rows]",
  "selected_statuses = [row[11] for row in rows]",
  "assert selected_ids == [1, 2, 3], selected_ids",
  "assert selected_statuses == ['done', 'log_only', 'skipped'], selected_statuses",
  "plan = db.execute('EXPLAIN QUERY PLAN ' + query, ('2026-10-01', 100)).fetchall()",
  "assert any('idx_marketplace_push_sync_queue_terminal_retention' in row[3] for row in plan), plan",
  "non_terminal = db.execute('SELECT id, status FROM marketplace_push_sync_queue WHERE id IN (4, 5, 6) ORDER BY id').fetchall()",
  "assert non_terminal == [(4, 'failed'), (5, 'queued'), (6, 'processing')], non_terminal",
  "print(json.dumps({'currentQueryError': current_query_error, 'selectedIds': selected_ids, 'selectedStatuses': selected_statuses, 'queryPlanUsesPartialIndex': True, 'nonTerminalRowsPreserved': non_terminal}, sort_keys=True))",
  "print('PASS real SQLite partial-index retention regression')"
].join('\n')
const pythonCommand = process.platform === 'win32' ? 'python' : 'python3'
const sqliteResult = spawnSync(pythonCommand, ['-c', pythonCode, queryTemplate], { encoding: 'utf8' })
assert.equal(sqliteResult.error, undefined, 'Python SQLite regression must start: ' + String(sqliteResult.error?.message ?? ''))
assert.equal(sqliteResult.status, 0, 'SQLite partial-index regression failed; stdout=' + sqliteResult.stdout + '; stderr=' + sqliteResult.stderr)
assert.match(sqliteResult.stdout, /PASS real SQLite partial-index retention regression/)

console.log('PASS push queue retention hotpath contract')
