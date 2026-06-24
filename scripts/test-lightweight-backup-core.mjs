import assert from 'node:assert/strict'
import { runLightweightBackup } from '../apps/worker-api/src/core/operations/lightweight-backup-core.js'
import { writeJson } from './test-output.mjs'

function createMockEnv() {
  const state = {
    puts: [],
    headMap: new Map()
  }

  const data = {
    users: [{ id: 1 }, { id: 2 }],
    shops: [{ id: 'shop_a' }],
    jobs: [{ id: 'job_1' }, { id: 'job_2' }, { id: 'job_3' }]
  }

  return {
    env: {
      DB: {
        prepare(sql) {
          const text = String(sql).trim()
          return {
            bind() {
              return this
            },
            async all() {
              if (text === 'SELECT * FROM users') return { results: data.users }
              if (text === 'SELECT * FROM shops') return { results: data.shops }
              if (text.includes('SELECT COUNT(*) AS total_jobs')) {
                return { results: [{ total_jobs: 3, payload_bytes: 300, log_bytes: 900 }] }
              }
              if (text.includes('SELECT status, COUNT(*) AS total')) {
                return { results: [{ status: 'completed', total: 2 }, { status: 'queued', total: 1 }] }
              }
              if (text.includes('SELECT task_type, COUNT(*) AS total')) {
                return { results: [{ task_type: 'retry_label', total: 2 }, { task_type: 'sync_detail', total: 1 }] }
              }
              if (text.includes("WHERE status IN ('queued', 'running', 'pending', 'processing')")) {
                return {
                  results: [{
                    id: 10,
                    task_type: 'retry_label',
                    status: 'queued',
                    payload: '{"order_id":"x"}'
                  }]
                }
              }
              if (text.includes('LENGTH(COALESCE(payload') && text.includes('LIMIT 500')) {
                return {
                  results: [{
                    id: 10,
                    task_type: 'retry_label',
                    status: 'queued',
                    payload_bytes: 16,
                    log_bytes: 0
                  }]
                }
              }
              throw new Error(`Unexpected query: ${text}`)
            }
          }
        }
      },
      STORAGE: {
        async head(key) {
          return state.headMap.get(String(key)) || null
        },
        async put(key, value, options = {}) {
          state.puts.push({
            key: String(key),
            value: String(value),
            options
          })
        }
      }
    },
    state
  }
}

{
  const { env, state } = createMockEnv()
  const result = await runLightweightBackup(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    source: 'worker_cron'
  })

  assert.equal(result.status, 'ok')
  assert.equal(result.key, 'backups/db-backup-2026-06-23.json')
  assert.equal(result.replaced_existing, false)
  assert.deepEqual(result.row_counts, {
    users: 2,
    shops: 1,
    jobs_total: 3,
    jobs_active: 1,
    jobs_recent_meta: 1
  })
  assert.equal(state.puts.length, 1)
  assert.equal(state.puts[0].options?.httpMetadata?.contentType, 'application/json; charset=utf-8')
  const payload = JSON.parse(state.puts[0].value)
  assert.equal(payload.source, 'worker_cron')
  assert.equal(payload.snapshot_type, 'lightweight_ops_backup_v2')
  assert.equal(payload.jobs.summary.log_bytes, 900)
  assert.equal(payload.jobs.active_jobs.length, 1)
  assert.equal(payload.jobs.recent_job_meta.length, 1)
}

{
  const { env, state } = createMockEnv()
  state.headMap.set('backups/db-backup-2026-06-23.json', {
    size: 1234,
    uploaded: '2026-06-23T00:00:00.000Z'
  })
  const result = await runLightweightBackup(env, {
    now: new Date('2026-06-23T12:00:00.000Z')
  })

  assert.equal(result.status, 'ok')
  assert.equal(result.replaced_existing, true)
  assert.equal(result.previous_bytes, 1234)
}

{
  const skippedDb = await runLightweightBackup({
    STORAGE: { put: async () => {} }
  })
  const skippedStorage = await runLightweightBackup({
    DB: { prepare: () => ({ all: async () => ({ results: [] }) }) }
  })

  assert.deepEqual(skippedDb, { status: 'skipped', reason: 'db_unavailable' })
  assert.deepEqual(skippedStorage, { status: 'skipped', reason: 'storage_unavailable' })
}

writeJson({
  ok: true,
  cases: [
    'writes_lightweight_backup_payload',
    'reports_when_same_day_backup_is_replaced',
    'requires_db_and_storage_bindings'
  ]
})
