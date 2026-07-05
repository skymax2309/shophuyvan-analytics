import assert from 'node:assert/strict'
import {
  buildR2UsageReport,
  runR2RetentionMaintenance
} from '../apps/worker-api/src/core/operations/r2-storage-maintenance-core.js'
import { writeJson } from './test-output.mjs'

function createMockEnv() {
  const state = {
    objects: [
      { key: 'archives/d1/full-db/2026-06-23/full-3.sql', size: 300, uploaded: '2026-06-23T00:00:00.000Z' },
      { key: 'archives/d1/full-db/2026-06-15/full-2.sql', size: 200, uploaded: '2026-06-15T00:00:00.000Z' },
      { key: 'archives/d1/full-db/2026-06-01/full-1.sql', size: 100, uploaded: '2026-06-01T00:00:00.000Z' },
      { key: 'archives/d1/full-db/2026-05-01/full-0.sql', size: 90, uploaded: '2026-05-01T00:00:00.000Z' },
      { key: 'backups/db-backup-2026-06-23.json', size: 80, uploaded: '2026-06-23T00:00:00.000Z' },
      { key: 'backups/db-backup-2026-06-22.json', size: 75, uploaded: '2026-06-22T00:00:00.000Z' },
      { key: 'backups/db-backup-2026-06-21.json', size: 74, uploaded: '2026-06-21T00:00:00.000Z' },
      { key: 'backups/db-backup-2026-05-01.json', size: 60, uploaded: '2026-05-01T00:00:00.000Z' },
      { key: 'archives/d1/marketplace_webhook_events/2026-05-01/delete_rows-1.ndjson', size: 50, uploaded: '2026-05-01T00:00:00.000Z' },
      { key: 'archives/d1/marketplace_ads_campaign_snapshots/2026-06-10/compact_raw_data-1.ndjson', size: 70, uploaded: '2026-06-10T00:00:00.000Z' },
      { key: 'packing_videos/old.mp4', size: 500, uploaded: '2026-06-22T00:00:00.000Z' },
      { key: 'labels/order-a.pdf', size: 120, uploaded: '2026-06-23T00:00:00.000Z' },
      { key: 'misc/debug.txt', size: 25, uploaded: '2026-06-23T00:00:00.000Z' }
    ],
    deletedBatches: [],
    metadataDeletes: []
  }

  const STORAGE = {
    async list({ limit = 1000, cursor } = {}) {
      const start = cursor ? Number(cursor) : 0
      const objects = state.objects.slice(start, start + limit)
      const next = start + limit
      return {
        objects,
        truncated: next < state.objects.length,
        cursor: next < state.objects.length ? String(next) : undefined
      }
    },
    async delete(keys) {
      const batch = Array.isArray(keys) ? keys.map(String) : [String(keys)]
      state.deletedBatches.push(batch)
      const deleted = new Set(batch)
      state.objects = state.objects.filter(object => !deleted.has(object.key))
    }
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
        async run() {
          if (normalized.startsWith('DELETE FROM d1_retention_archive_objects')) {
            state.metadataDeletes.push([...params])
            return { success: true }
          }
          throw new Error(`Unexpected run query: ${normalized}`)
        }
      }
    }
  }

  return { env: { STORAGE, DB }, state }
}

function createSplitArchiveEnv() {
  const state = {
    primaryObjects: [
      { key: 'backups/db-backup-2026-06-23.json', size: 80, uploaded: '2026-06-23T00:00:00.000Z' }
    ],
    archiveObjects: [
      { key: 'archives/d1/marketplace_webhook_events/2026-05-01/delete_rows-1.ndjson', size: 50, uploaded: '2026-05-01T00:00:00.000Z' }
    ],
    primaryDeleted: [],
    archiveDeleted: [],
    logMetadataDeletes: []
  }
  const bucket = (objectsKey, deletedKey) => ({
    async list() {
      return { objects: state[objectsKey], truncated: false }
    },
    async delete(keys) {
      const batch = Array.isArray(keys) ? keys.map(String) : [String(keys)]
      state[deletedKey].push(...batch)
      const deleted = new Set(batch)
      state[objectsKey] = state[objectsKey].filter(object => !deleted.has(object.key))
    }
  })
  const LOG_DB = {
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim()
      let params = []
      return {
        bind(...values) {
          params = values
          return this
        },
        async run() {
          assert.ok(normalized.startsWith('DELETE FROM d1_retention_archive_objects'))
          state.logMetadataDeletes.push(...params)
          return { success: true }
        }
      }
    }
  }
  return {
    env: {
      STORAGE: bucket('primaryObjects', 'primaryDeleted'),
      LOG_R2: bucket('archiveObjects', 'archiveDeleted'),
      DB: { prepare() { throw new Error('main_db_must_not_receive_archive_metadata') } },
      LOG_DB
    },
    state
  }
}

{
  const { env } = createMockEnv()
  const report = await buildR2UsageReport(env)

  assert.equal(report.status, 'ok')
  assert.equal(report.total.object_count, 13)
  assert.equal(report.total.total_bytes, 1744)
  assert.equal(report.groups.find(group => group.key === 'archives_d1_full_db')?.total_bytes, 690)
  assert.equal(report.groups.find(group => group.key === 'lightweight_backups')?.object_count, 4)
  assert.equal(report.groups.find(group => group.key === 'packing_videos')?.object_count, 1)
  assert.equal(report.untracked_other.total_bytes, 25)
}

{
  const { env, state } = createMockEnv()
  const result = await runR2RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z')
  })

  assert.equal(result.status, 'ok')
  assert.equal(result.full_db.objects_deleted, 1)
  assert.equal(result.archives.objects_deleted, 1)
  assert.equal(result.lightweight_backups.objects_deleted, 0)
  assert.equal(result.archives.metadata_rows_deleted, 1)
  assert.deepEqual(result.full_db.deleted_keys, ['archives/d1/full-db/2026-05-01/full-0.sql'])
  assert.deepEqual(result.archives.deleted_keys, ['archives/d1/marketplace_webhook_events/2026-05-01/delete_rows-1.ndjson'])
  assert.equal(state.deletedBatches.length, 2)
  assert.equal(state.metadataDeletes.length, 1)
  assert.equal(state.objects.some(object => object.key.includes('2026-06-10/compact_raw_data-1.ndjson')), true)
}

{
  const { env } = createMockEnv()
  const result = await runR2RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z'),
    full_db: {
      retention_days: 5,
      min_keep: 2
    },
    archives: {
      retention_days: 7
    },
    backups: {
      retention_days: 7,
      min_keep: 2
    }
  })

  assert.equal(result.full_db.objects_deleted, 2)
  assert.equal(result.archives.objects_deleted, 2)
  assert.equal(result.lightweight_backups.objects_deleted, 1)
}

{
  const { env, state } = createSplitArchiveEnv()
  const report = await buildR2UsageReport(env)
  assert.equal(report.archive_storage.bucket_binding, 'LOG_R2')
  assert.equal(report.archive_storage.shared_with_primary, false)
  assert.equal(report.archive_storage.total.object_count, 1)

  const result = await runR2RetentionMaintenance(env, {
    now: new Date('2026-06-23T00:00:00.000Z')
  })
  assert.equal(result.archives.bucket_binding, 'LOG_R2')
  assert.equal(result.archives.objects_deleted, 1)
  assert.equal(state.primaryDeleted.length, 0)
  assert.equal(state.archiveDeleted.length, 1)
  assert.equal(state.logMetadataDeletes.length, 1)
}

{
  const { env } = createMockEnv()
  env.EVIDENCE_R2 = {
    async list() {
      return {
        objects: [
          {
            key: 'evidence/packing_videos/ORDER-1_123456.mp4',
            size: 640,
            uploaded: '2026-06-23T00:00:00.000Z'
          }
        ],
        truncated: false
      }
    }
  }
  const report = await buildR2UsageReport(env)
  assert.equal(report.evidence_storage.bucket_binding, 'EVIDENCE_R2')
  assert.equal(report.evidence_storage.shared_with_primary, false)
  assert.equal(report.evidence_storage.total.object_count, 1)
  assert.equal(report.evidence_storage.groups.find(group => group.key === 'evidence_packing_videos')?.object_count, 1)
}

{
  const report = await buildR2UsageReport({})
  const cleanup = await runR2RetentionMaintenance({})
  assert.deepEqual(report, { status: 'skipped', reason: 'storage_unavailable' })
  assert.deepEqual(cleanup, { status: 'skipped', reason: 'storage_unavailable' })
}

writeJson({
  ok: true,
  cases: [
    'groups_storage_usage_by_prefix',
    'retains_latest_full_db_backups_and_cleans_old_d1_archives',
    'keeps_minimum_recent_lightweight_backups',
    'supports_manual_retention_overrides',
    'separate_log_bucket_and_database_are_used_for_archive_cleanup',
    'reports_dedicated_evidence_bucket_usage',
    'storage_binding_required'
  ]
})
