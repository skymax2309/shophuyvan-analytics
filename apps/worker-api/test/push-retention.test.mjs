import test from 'node:test'
import assert from 'node:assert/strict'
import { archiveMarketplacePushSyncQueue } from '../src/core/operations/d1-retention-push-queue.js'

function makeEnv(rows, { failR2 = false } = {}) {
  const state = { rows: [...rows], deleted: [], archived: new Map(), recorded: [], order: [] }
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              const [cutoff, limit] = args
              const picked = state.rows
                .filter(r => ['done', 'log_only', 'skipped'].includes(r.status))
                .filter(r => String(r.processed_at || r.updated_at || r.created_at).slice(0, 10) < cutoff)
                .slice(0, limit)
              return { results: picked }
            },
            async run() {
              if (sql.includes('DELETE FROM marketplace_push_sync_queue')) {
                state.order.push('delete')
                state.deleted.push(...args)
                state.rows = state.rows.filter(r => !args.includes(r.id))
              }
              return { success: true }
            }
          }
        }
      }
    }
  }
  const LOG_DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              if (sql.includes('INSERT INTO d1_retention_archive_objects')) {
                state.order.push('record')
                state.recorded.push(args)
              }
              return { success: true }
            }
          }
        },
        async run() { return { success: true } }
      }
    }
  }
  const LOG_R2 = {
    async put(key, payload) {
      if (failR2) throw new Error('r2_down')
      state.order.push('archive')
      state.archived.set(key, payload)
    },
    async get(key) {
      const payload = state.archived.get(key)
      return payload === undefined ? null : { text: async () => payload }
    }
  }
  return { env: { DB, LOG_DB, LOG_R2 }, state }
}

const NOW = new Date('2026-12-13T01:12:00Z')
const row = (id, status, date) => ({
  id, status, processed_at: date, updated_at: date, created_at: date,
  payload: '{"a":1}', result: '', last_error: ''
})

test('archives verified to R2, records index, then deletes only terminal rows past cutoff', async () => {
  const { env, state } = makeEnv([
    row(1, 'done', '2026-11-01'),
    row(2, 'skipped', '2026-11-20'),
    row(3, 'pending', '2026-11-01'),
    row(4, 'done', '2026-12-10')
  ])
  const summary = await archiveMarketplacePushSyncQueue(env, NOW)
  assert.equal(summary.cutoff_date, '2026-11-29')
  assert.equal(summary.rows_deleted, 2)
  assert.equal(summary.archive_objects, 1)
  assert.deepEqual(state.deleted, [1, 2])
  assert.deepEqual(state.rows.map(r => r.id), [3, 4])
  assert.deepEqual(state.order, ['archive', 'record', 'delete'])
  const payload = [...state.archived.values()][0]
  assert.equal(payload.trim().split('\n').length, 2)
})

test('dry_run reports candidates and writes nothing', async () => {
  const { env, state } = makeEnv([row(1, 'done', '2026-11-01')])
  const summary = await archiveMarketplacePushSyncQueue(env, NOW, { dry_run: true })
  assert.equal(summary.rows_candidates, 1)
  assert.equal(summary.rows_deleted, 0)
  assert.equal(state.deleted.length, 0)
  assert.equal(state.archived.size, 0)
})

test('R2 failure stops before any delete (fail closed)', async () => {
  const { env, state } = makeEnv([row(1, 'done', '2026-11-01')], { failR2: true })
  await assert.rejects(() => archiveMarketplacePushSyncQueue(env, NOW), /r2_down/)
  assert.equal(state.deleted.length, 0)
  assert.equal(state.rows.length, 1)
})

test('per-run ceiling bounds deletes even with larger options', async () => {
  const rows = Array.from({ length: 5 }, (_, i) => row(i + 1, 'done', '2026-11-01'))
  const { env, state } = makeEnv(rows)
  const summary = await archiveMarketplacePushSyncQueue(env, NOW, { batch_size: 2, max_rows: 3, max_batches: 10 })
  assert.equal(summary.rows_deleted, 3)
  assert.equal(state.deleted.length, 3)
})

test('missing DB binding fails closed', async () => {
  await assert.rejects(() => archiveMarketplacePushSyncQueue({}, NOW), /retention_db_unavailable/)
})
