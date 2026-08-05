import assert from 'node:assert/strict'
import { archiveOrderWorkflowSkippedNoChange } from '../apps/worker-api/src/core/operations/d1-retention-order-audit.js'

function statement(execute, params = []) {
  return {
    bind: (...next) => statement(execute, next),
    all: () => execute('all', params),
    run: () => execute('run', params)
  }
}

function createEnv({ corruptReadback = false } = {}) {
  const events = []
  let rows = [
    { id: 11, order_id: 'A', mutation_status: 'skipped_no_change', metadata_json: '{"a":1}', created_at: '2026-07-01 10:00:00' },
    { id: 12, order_id: 'B', mutation_status: 'skipped_no_change', metadata_json: '{"b":2}', created_at: '2026-07-01 10:01:00' }
  ]
  const objects = new Map()

  const DB = {
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
      return statement(async (method, params) => {
        if (method === 'all' && normalized.startsWith('select id,')) {
          const limit = Number(params.at(-1) || 500)
          events.push('db_select')
          return { results: rows.slice(0, limit) }
        }
        if (method === 'run' && normalized.startsWith('delete from order_workflow_mutation_audit')) {
          events.push('db_delete')
          const ids = new Set(params.map(Number))
          const before = rows.length
          rows = rows.filter(row => !ids.has(Number(row.id)))
          return { meta: { changes: before - rows.length } }
        }
        throw new Error(`Unexpected main DB query: ${normalized}`)
      })
    }
  }

  const LOG_DB = {
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
      return statement(async method => {
        if (method === 'run' && normalized.startsWith('create ')) return { meta: { changes: 0 } }
        if (method === 'run' && normalized.startsWith('insert into d1_retention_archive_objects')) {
          events.push('archive_record')
          return { meta: { changes: 1 } }
        }
        throw new Error(`Unexpected archive DB query: ${normalized}`)
      })
    }
  }

  const LOG_R2 = {
    async put(key, payload) {
      events.push('r2_put')
      objects.set(key, payload)
    },
    async get(key) {
      events.push('r2_get')
      const payload = objects.get(key)
      if (payload == null) return null
      return { text: async () => corruptReadback ? `${payload}corrupt` : payload }
    }
  }

  return { env: { DB, LOG_DB, LOG_R2 }, events, remaining: () => rows.length }
}

const now = new Date('2026-08-05T06:00:00.000Z')

{
  const mock = createEnv()
  const result = await archiveOrderWorkflowSkippedNoChange(mock.env, now, { dry_run: true, batch_size: 500 })
  assert.equal(result.rows_deleted, 2)
  assert.equal(result.archive_objects, 0)
  assert.equal(mock.remaining(), 2)
  assert.deepEqual(mock.events, ['db_select'])
}

{
  const mock = createEnv()
  const result = await archiveOrderWorkflowSkippedNoChange(mock.env, now, { max_batches: 1, batch_size: 500 })
  assert.equal(result.rows_deleted, 2)
  assert.equal(result.archive_objects, 1)
  assert.equal(result.verified_archive_objects, 1)
  assert.equal(mock.remaining(), 0)
  assert.ok(mock.events.indexOf('r2_get') < mock.events.indexOf('db_delete'))
  assert.ok(mock.events.indexOf('archive_record') < mock.events.indexOf('db_delete'))
}

{
  const mock = createEnv({ corruptReadback: true })
  await assert.rejects(
    archiveOrderWorkflowSkippedNoChange(mock.env, now, { max_batches: 1, batch_size: 500 }),
    /archive_readback_hash_mismatch/
  )
  assert.equal(mock.remaining(), 2)
  assert.equal(mock.events.includes('db_delete'), false)
}

console.log('D1 order audit retention archive verification passed')
