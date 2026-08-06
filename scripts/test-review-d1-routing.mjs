import assert from 'node:assert/strict'
import {
  requireReviewDatabase,
  resolveReviewDatabase
} from '../apps/worker-api/src/core/reviews/review-database-core.js'
import { saveReviewRows } from '../apps/worker-api/src/core/reviews/core.js'
import { compactHistoricalReviewRawData } from '../apps/worker-api/src/core/operations/d1-retention-review-core.js'

function statement(execute, params = []) {
  return {
    bind: (...next) => statement(execute, next),
    first: () => execute('first', params),
    all: () => execute('all', params),
    run: () => execute('run', params)
  }
}

{
  const localDb = { prepare() {} }
  assert.equal(resolveReviewDatabase({ DB: localDb }), localDb)
  assert.throws(
    () => requireReviewDatabase({ DB: localDb, REVIEW_DB_REQUIRED: 'true' }),
    /review_db_binding_required/
  )
}

{
  const state = { mainQueries: 0, reviewQueries: 0, reviewBatches: 0 }
  const DB = {
    prepare(sql) {
      state.mainQueries += 1
      throw new Error(`Review write reached main DB: ${String(sql).slice(0, 80)}`)
    }
  }
  const REVIEW_DB = {
    prepare(sql) {
      state.reviewQueries += 1
      const normalized = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
      return statement(async method => {
        if (method === 'run' && (normalized.startsWith('create table') || normalized.startsWith('create index'))) {
          return { meta: { changes: 0 } }
        }
        if (method === 'run' && normalized.startsWith('update marketplace_product_reviews')) {
          return { meta: { changes: 0 } }
        }
        if (method === 'run' && normalized.startsWith('insert into marketplace_product_reviews')) {
          return { meta: { changes: 1, last_row_id: 1 } }
        }
        throw new Error(`Unexpected review query: ${normalized}`)
      })
    },
    async batch(statements) {
      state.reviewBatches += 1
      return Promise.all(statements.map(item => item.run()))
    }
  }
  const result = await saveReviewRows({ DB, REVIEW_DB, REVIEW_DB_REQUIRED: 'true' }, [{
    platform: 'shopee',
    shop: 'chihuy1984',
    review_id: 'review-routing-1',
    rating_overall: 5,
    raw_data: { nested: { b: 2, a: 1 }, rows: [1, 2] }
  }])
  assert.deepEqual(result, { saved: 1, inserted: 1, updated: 0 })
  assert.equal(state.mainQueries, 0)
  assert.ok(state.reviewQueries >= 6)
  assert.equal(state.reviewBatches, 2)
}

function retentionEnv({ concurrentChange = false } = {}) {
  const raw = '{"nested":{"b":2,"a":1},"rows":[1,2]}'
  const objects = new Map()
  const events = []
  const REVIEW_DB = {
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
      return statement(async (method, params) => {
        if (method === 'all' && normalized.startsWith('select id,')) {
          events.push('review_select')
          return { results: [{
            id: 7,
            platform: 'shopee',
            shop: 'chihuy1984',
            review_id: 'review-retention-1',
            platform_item_id: 'item-1',
            item_sku: 'sku-1',
            source: 'api',
            reviewed_at: '2026-07-01',
            synced_at: '2026-07-01',
            updated_at: '2026-07-01',
            raw_data: raw
          }] }
        }
        if (method === 'run' && normalized.startsWith('update marketplace_product_reviews')) {
          events.push('review_cas')
          assert.equal(params[1], raw)
          return { meta: { changes: concurrentChange ? 0 : 1 } }
        }
        throw new Error(`Unexpected REVIEW_DB query: ${normalized}`)
      })
    },
    async batch(statements) {
      return Promise.all(statements.map(item => item.run()))
    }
  }
  const LOG_DB = {
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim().toLowerCase()
      return statement(async method => {
        if (method === 'run' && normalized.startsWith('create table')) return { meta: { changes: 0 } }
        if (method === 'run' && normalized.startsWith('insert into d1_retention_archive_objects')) {
          events.push('archive_record')
          return { meta: { changes: 1 } }
        }
        throw new Error(`Unexpected LOG_DB query: ${normalized}`)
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
      return payload === undefined ? null : { text: async () => payload }
    }
  }
  return { env: { DB: {}, REVIEW_DB, LOG_DB, LOG_R2, REVIEW_DB_REQUIRED: 'true' }, events }
}

{
  const mock = retentionEnv()
  const result = await compactHistoricalReviewRawData(mock.env, new Date('2026-08-06T00:00:00Z'))
  assert.equal(result.rows_compacted, 1)
  assert.equal(result.rows_changed_since_archive, 0)
  assert.ok(mock.events.indexOf('r2_get') < mock.events.indexOf('review_cas'))
  assert.ok(mock.events.indexOf('archive_record') < mock.events.indexOf('review_cas'))
}

{
  const mock = retentionEnv({ concurrentChange: true })
  const result = await compactHistoricalReviewRawData(mock.env, new Date('2026-08-06T00:00:00Z'))
  assert.equal(result.rows_compacted, 0)
  assert.equal(result.rows_changed_since_archive, 1)
}

console.log('Review D1 routing and archive CAS passed')
