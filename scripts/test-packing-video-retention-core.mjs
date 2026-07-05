import assert from 'node:assert/strict'
import { runPackingVideoRetentionMaintenance } from '../apps/worker-api/src/core/operations/packing-video-retention-core.js'
import { writeJson } from './test-output.mjs'

function createMockEnv(options = {}) {
  const state = {
    rows: [
      { id: 1, order_id: 'A', video_url: 'packing_videos/A_old.mp4', created_at: '2026-05-01 10:00:00' },
      { id: 2, order_id: 'B', video_url: 'evidence/packing_videos/B_old.mp4', created_at: '2026-05-10 10:00:00' },
      { id: 3, order_id: 'C', video_url: 'evidence/packing_videos/C_new.mp4', created_at: '2026-06-20 10:00:00' }
    ],
    primaryDeletedKeys: [],
    evidenceDeletedKeys: [],
    deletedRowBatches: []
  }

  const DB = {
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim()
      let params = []
      return {
        bind(...values) {
          params = values
          return this
        },
        async all() {
          if (normalized.includes('FROM packing_videos')) {
            const cutoffDate = String(params[0] || '')
            const limit = Number(params[1] || 0)
            const results = state.rows
              .filter(row => row.created_at.slice(0, 10) < cutoffDate)
              .sort((a, b) => a.id - b.id)
              .slice(0, limit)
            return { results }
          }
          throw new Error(`Unexpected all query: ${normalized}`)
        },
        async run() {
          if (normalized.startsWith('DELETE FROM packing_videos')) {
            const ids = new Set(params.map(Number))
            state.deletedRowBatches.push([...ids])
            state.rows = state.rows.filter(row => !ids.has(row.id))
            return { success: true }
          }
          throw new Error(`Unexpected run query: ${normalized}`)
        }
      }
    }
  }

  const STORAGE = {
    async delete(key) {
      state.primaryDeletedKeys.push(String(key))
    }
  }

  const env = { DB, STORAGE }
  if (options.withEvidenceStorage) {
    env.EVIDENCE_R2 = {
      async delete(key) {
        state.evidenceDeletedKeys.push(String(key))
      }
    }
  }
  return { env, state }
}

{
  const { env, state } = createMockEnv({ withEvidenceStorage: true })
  const result = await runPackingVideoRetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z')
  })

  assert.equal(result.status, 'ok')
  assert.equal(result.rows_deleted, 2)
  assert.equal(result.storage_objects_deleted, 2)
  assert.equal(result.batches, 1)
  assert.deepEqual(state.primaryDeletedKeys, ['packing_videos/A_old.mp4'])
  assert.deepEqual(state.evidenceDeletedKeys, ['evidence/packing_videos/B_old.mp4'])
  assert.equal(state.rows.length, 1)
  assert.equal(state.rows[0].order_id, 'C')
}

{
  const { env, state } = createMockEnv()
  const result = await runPackingVideoRetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    batch_size: 1,
    max_batches: 1
  })

  assert.equal(result.rows_deleted, 1)
  assert.equal(result.storage_objects_deleted, 1)
  assert.equal(result.batches, 1)
  assert.deepEqual(state.primaryDeletedKeys, ['packing_videos/A_old.mp4'])
  assert.deepEqual(state.evidenceDeletedKeys, [])
  assert.equal(state.rows.length, 2)
}

{
  const result = await runPackingVideoRetentionMaintenance({ DB: {} })
  assert.deepEqual(result, { status: 'skipped', reason: 'storage_unavailable' })
}

writeJson({
  ok: true,
  cases: [
    'deletes_r2_objects_and_rows_older_than_30_days',
    'routes_new_evidence_keys_to_evidence_bucket_and_legacy_keys_to_primary',
    'supports_manual_batch_limits',
    'storage_binding_required'
  ]
})
