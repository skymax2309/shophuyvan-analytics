import assert from 'node:assert/strict'
import {
  storePlatformReportFile,
  fetchPlatformReportBinary,
  reportStorageRuntimeStatus,
  normalizePlatformReportStorage
} from '../apps/worker-api/src/core/operations/report-storage-core.js'
import { writeJson } from './test-output.mjs'

const storageObjects = new Map()
const alterStatements = []

const env = {
  DB: {
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim()
      return {
        bind() {
          return this
        },
        async all() {
          if (normalized.includes('PRAGMA table_info(platform_reports)')) {
            return { results: [{ name: 'id' }, { name: 'r2_key' }, { name: 'raw_data' }] }
          }
          throw new Error(`Unexpected query: ${normalized}`)
        },
        async run() {
          if (normalized.startsWith('ALTER TABLE platform_reports ADD COLUMN')) {
            alterStatements.push(normalized)
          }
          return { success: true }
        }
      }
    }
  },
  STORAGE: {
    async put(key, value, metadata) {
      storageObjects.set(key, { value, metadata })
    },
    async get(key) {
      const object = storageObjects.get(key)
      if (!object) return null
      return {
        body: object.value,
        httpMetadata: object.metadata?.httpMetadata || {},
        async arrayBuffer() {
          return object.value.buffer.slice(object.value.byteOffset, object.value.byteOffset + object.value.byteLength)
        }
      }
    }
  }
}

const runtime = reportStorageRuntimeStatus(env)
assert.equal(runtime.active_provider, 'r2')
assert.equal(runtime.lane_ready, true)

const stored = await storePlatformReportFile(env, {
  bytes: new Uint8Array([1, 2, 3]),
  fileName: 'bao-cao.xlsx',
  contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  platform: 'shopee',
  shop: 'shop-a',
  reportMonth: '2026-06',
  reportType: 'income'
})

assert.equal(stored.storage_provider, 'r2')
assert.equal(stored.storage_key, '2026-06/Doanh Thu/Shopee/bao-cao.xlsx')
assert.ok(
  alterStatements.some(sql => sql.includes('account_owner_name')),
  'platform_reports must have account_owner_name metadata column'
)
assert.ok(
  alterStatements.some(sql => sql.includes('account_owner_source')),
  'platform_reports must have account_owner_source metadata column'
)

const normalized = normalizePlatformReportStorage({
  file_name: 'bao-cao.xlsx',
  r2_key: stored.storage_key
})
assert.equal(normalized.provider, 'r2')

const file = await fetchPlatformReportBinary(env, {
  file_name: 'bao-cao.xlsx',
  r2_key: stored.storage_key
})
assert.equal(file.file_name, 'bao-cao.xlsx')
assert.equal(file.content_type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')

writeJson({
  ok: true,
  cases: [
    'uses_r2_as_canonical_report_file_lane',
    'stores_report_file_with_canonical_r2_key',
    'reads_report_file_back_from_storage_lane'
  ]
})
