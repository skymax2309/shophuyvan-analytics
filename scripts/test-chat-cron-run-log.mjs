import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

import {
  markInterruptedChatCronRuns,
  normalizeChatCronRunRecord,
  recordChatCronRun
} from '../apps/chat-worker-api/src/core/cron-run-log-core.js'
import { writeLine } from './test-output.mjs'

const normalized = normalizeChatCronRunRecord({
  id: 'cron_test',
  trigger: '*/2 * * * *',
  candidate_groups: 4,
  synced_groups: 3,
  failed_groups: 1,
  broadcast_messages: 7,
  maintenance: { ok: true, jobs: { r2_cleanup: { ok: true } } },
  capability_repair: { scanned: 8, eligible: 2, repaired: 2 },
  auto_reply: {
    enabled: true,
    reason: 'backend_auto_reply_enabled_pilot',
    scope: 'pilot',
    allowlist_count: 1,
    candidates: 2,
    queued: 1,
    sent: 0,
    skipped: 1,
    failed: 0
  },
  ran_at: '2026-06-28T10:05:00.000Z',
  customer_message: 'must not be persisted'
})

assert.equal(normalized.id, 'cron_test')
assert.equal(normalized.run_status, 'finished')
assert.equal(normalized.auto_reply_enabled, 1)
assert.equal(normalized.auto_reply_queued, 1)
assert.equal(normalized.capability_repaired, 2)
assert.equal(normalized.maintenance_status, 'ok')
assert.equal(Object.hasOwn(normalized, 'customer_message'), false)
assert.equal(JSON.stringify(normalized).includes('must not be persisted'), false)

const statements = []
const insertBindings = []
const db = {
  prepare(sql) {
    statements.push(sql)
    return {
      bind(...bindings) {
        return {
          async run() {
            if (/INSERT(?: OR REPLACE)? INTO cron_run_log/i.test(sql)) insertBindings.push(bindings)
            return { meta: { changes: 1 } }
          }
        }
      },
      async all() {
        return {
          results: [
            { name: 'id' },
            { name: 'trigger_name' },
            { name: 'run_status' }
          ]
        }
      },
      async run() {
        return { meta: { changes: 0 } }
      }
    }
  }
}

const saved = await recordChatCronRun({ DB: db }, normalized)

assert.equal(saved.ok, true)
assert.equal(insertBindings.length, 1)
assert.equal(statements.some(sql => /CREATE TABLE IF NOT EXISTS cron_run_log/i.test(sql)), true)
assert.equal(statements.some(sql => /CREATE INDEX IF NOT EXISTS idx_cron_run_log_ran_at/i.test(sql)), true)
assert.equal(statements.some(sql => /run_status TEXT/i.test(sql)), true)
assert.equal(statements.some(sql => /trigger_name TEXT/i.test(sql)), true)
assert.equal(statements.some(sql => /^DELETE FROM cron_run_log/i.test(sql.trim())), false)
assert.equal(insertBindings[0].some(value => String(value).includes('must not be persisted')), false)

const sqlite = new DatabaseSync(':memory:')
const sqliteEnv = {
  DB: {
    prepare(sql) {
      const statement = sqlite.prepare(sql)
      let bindings = []
      return {
        bind(...values) {
          bindings = values
          return this
        },
        async run() {
          return { meta: statement.run(...bindings) }
        },
        async all() {
          return { results: statement.all(...bindings) }
        }
      }
    }
  }
}

await recordChatCronRun(sqliteEnv, normalized)
await recordChatCronRun(sqliteEnv, {
  ...normalized,
  id: 'cron_test',
  run_status: 'started'
})
assert.equal(sqlite.prepare('SELECT COUNT(*) AS total FROM cron_run_log').get().total, 1)
assert.equal(sqlite.prepare('PRAGMA table_info(cron_run_log)').all().some(column => column.name === 'trigger_name'), true)
assert.equal(sqlite.prepare('PRAGMA table_info(cron_run_log)').all().some(column => column.name === 'run_status'), true)
assert.equal(sqlite.prepare("SELECT run_status FROM cron_run_log WHERE id='cron_test'").get().run_status, 'started')
sqlite.prepare(`
  INSERT INTO cron_run_log (id, run_status, trigger_name, ran_at, created_at)
  VALUES ('cron_old', 'started', '*/2 * * * *', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
`).run()
const interrupted = await markInterruptedChatCronRuns(sqliteEnv, { stale_ms: 60000 })
assert.equal(interrupted.ok, true)
assert.equal(sqlite.prepare("SELECT run_status FROM cron_run_log WHERE id='cron_old'").get().run_status, 'interrupted')
assert.equal(sqlite.prepare("SELECT error_code FROM cron_run_log WHERE id='cron_old'").get().error_code, 'cron_run_interrupted')

const legacySqlite = new DatabaseSync(':memory:')
legacySqlite.exec(`
  CREATE TABLE cron_run_log (
    id TEXT PRIMARY KEY,
    trigger_name TEXT DEFAULT '',
    candidate_groups INTEGER DEFAULT 0,
    synced_groups INTEGER DEFAULT 0,
    failed_groups INTEGER DEFAULT 0,
    broadcast_messages INTEGER DEFAULT 0,
    capability_scanned INTEGER DEFAULT 0,
    capability_eligible INTEGER DEFAULT 0,
    capability_repaired INTEGER DEFAULT 0,
    auto_reply_enabled INTEGER DEFAULT 0,
    auto_reply_reason TEXT DEFAULT '',
    auto_reply_scope TEXT DEFAULT '',
    auto_reply_allowlist_count INTEGER DEFAULT 0,
    auto_reply_candidates INTEGER DEFAULT 0,
    auto_reply_queued INTEGER DEFAULT 0,
    auto_reply_sent INTEGER DEFAULT 0,
    auto_reply_skipped INTEGER DEFAULT 0,
    auto_reply_failed INTEGER DEFAULT 0,
    maintenance_status TEXT DEFAULT '',
    maintenance_jobs TEXT DEFAULT '',
    error_code TEXT DEFAULT '',
    ran_at TEXT DEFAULT '',
    created_at TEXT DEFAULT ''
  );
`)
const legacyEnv = {
  DB: {
    prepare(sql) {
      const statement = legacySqlite.prepare(sql)
      let bindings = []
      return {
        bind(...values) {
          bindings = values
          return this
        },
        async run() {
          return { meta: statement.run(...bindings) }
        },
        async all() {
          return { results: statement.all(...bindings) }
        }
      }
    }
  }
}
await recordChatCronRun(legacyEnv, normalized)
assert.equal(legacySqlite.prepare('PRAGMA table_info(cron_run_log)').all().some(column => column.name === 'run_status'), true)
assert.equal(legacySqlite.prepare('SELECT COUNT(*) AS total FROM cron_run_log').get().total, 1)
sqlite.close()
legacySqlite.close()

writeLine('chat cron run log passed')
