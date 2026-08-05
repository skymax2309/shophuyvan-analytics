import assert from 'node:assert/strict'
import { mutateOrderWorkflowState } from '../apps/worker-api/src/core/orders/status-mutation-core.js'

function statement(execute, params = []) {
  return {
    bind: (...next) => statement(execute, next),
    first: () => execute('first', params),
    run: () => execute('run', params)
  }
}

function createEnv({ withLogDb = true } = {}) {
  const state = {
    order: {
      order_id: 'ORDER-AUDIT-1',
      oms_status: 'PENDING',
      shipping_status: 'READY_TO_SHIP',
      tracking_number: '',
      order_type: 'normal'
    },
    mainAuditWrites: 0,
    logAuditWrites: 0,
    mainOrderWrites: 0
  }

  const DB = {
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim()
      return statement(async (method, params) => {
        if (method === 'first' && normalized.includes('FROM orders_v2')) return { ...state.order }
        if (method === 'run' && normalized.startsWith('UPDATE orders_v2 SET')) {
          state.mainOrderWrites += 1
          state.order.tracking_number = String(params.at(-2) || '')
          return { meta: { changes: 1 } }
        }
        if (method === 'run' && normalized.includes('order_workflow_mutation_audit')) {
          state.mainAuditWrites += 1
          return { meta: { changes: 1 } }
        }
        return { meta: { changes: 0 } }
      })
    }
  }

  const LOG_DB = {
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim()
      return statement(async method => {
        if (method === 'run' && (normalized.startsWith('CREATE TABLE') || normalized.startsWith('CREATE INDEX'))) {
          return { meta: { changes: 0 } }
        }
        if (method === 'run' && normalized.startsWith('INSERT INTO order_workflow_mutation_audit')) {
          state.logAuditWrites += 1
          return { meta: { changes: 1 } }
        }
        throw new Error(`Unexpected LOG_DB query: ${normalized}`)
      })
    }
  }

  return { env: withLogDb ? { DB, LOG_DB } : { DB }, state }
}

{
  const { env, state } = createEnv()
  const result = await mutateOrderWorkflowState(env, {
    orderId: 'ORDER-AUDIT-1',
    requested: { tracking_number: 'TRACK-NEW-1' },
    source: 'test_log_db_cutover',
    reason: 'regression'
  })
  assert.equal(result.ok, true)
  assert.equal(result.status, 'applied')
  assert.equal(state.mainOrderWrites, 1)
  assert.equal(state.logAuditWrites, 1)
  assert.equal(state.mainAuditWrites, 0)
}

{
  const { env, state } = createEnv({ withLogDb: false })
  const originalError = console.error
  console.error = () => {}
  try {
    const result = await mutateOrderWorkflowState(env, {
      orderId: 'ORDER-AUDIT-1',
      requested: { tracking_number: 'TRACK-NEW-2' },
      source: 'test_missing_log_db',
      reason: 'regression'
    })
    assert.equal(result.ok, true)
  } finally {
    console.error = originalError
  }
  assert.equal(state.mainOrderWrites, 1)
  assert.equal(state.mainAuditWrites, 0)
}

console.log('Order audit LOG_DB routing passed')
