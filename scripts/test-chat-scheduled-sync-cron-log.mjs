import assert from 'node:assert/strict'

import { scheduledSync } from '../apps/chat-worker-api/src/core/sync-core.js'
import { writeLine } from './test-output.mjs'

const statements = []
const inserted = []
const db = {
  prepare(sql) {
    statements.push(sql)
    return {
      bind(...bindings) {
        return {
          async all() {
            return { results: [] }
          },
          async run() {
            if (/INSERT(?: OR REPLACE)? INTO cron_run_log/i.test(sql)) inserted.push(bindings)
            return { meta: { changes: 1 } }
          }
        }
      },
      async all() {
        if (/PRAGMA table_info\(cron_run_log\)/i.test(sql)) {
          return { results: [{ name: 'id' }, { name: 'run_status' }, { name: 'trigger_name' }] }
        }
        return { results: [] }
      },
      async run() {
        return { meta: { changes: 0 } }
      }
    }
  }
}

const result = await scheduledSync({ DB: db }, { cron: '*/2 * * * *' })

assert.equal(result.ok, true)
assert.equal(result.run_status, 'finished')
assert.equal(inserted.length, 2)
assert.equal(inserted[0][1], 'started')
assert.equal(inserted[1][1], 'finished')
assert.equal(inserted[0][0], inserted[1][0])
assert.equal(statements.some(sql => /CREATE TABLE IF NOT EXISTS cron_run_log/i.test(sql)), true)

writeLine('chat scheduled sync cron log passed')
