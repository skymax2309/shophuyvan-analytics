import assert from 'node:assert/strict'
import {
  buildPackingVideoKey,
  deleteStoredFileObject,
  getStoredFileObject,
  putPackingVideoObject
} from '../apps/worker-api/src/core/operations/evidence-storage-bindings.js'
import { handleFileWorkerRoutes } from '../apps/worker-api/src/worker-router/file-routes.js'
import { writeJson } from './test-output.mjs'

function createBucket(name, state) {
  return {
    async put(key, body) {
      state.puts.push({ bucket: name, key: String(key), body })
    },
    async get(key) {
      state.gets.push({ bucket: name, key: String(key) })
      return state.objects.get(`${name}:${key}`) || null
    },
    async delete(key) {
      state.deletes.push({ bucket: name, key: String(key) })
    }
  }
}

function createEnv({ evidence = true } = {}) {
  const state = {
    puts: [],
    gets: [],
    deletes: [],
    objects: new Map()
  }
  const env = {
    STORAGE: createBucket('STORAGE', state)
  }
  if (evidence) env.EVIDENCE_R2 = createBucket('EVIDENCE_R2', state)
  return { env, state }
}

{
  const key = buildPackingVideoKey('../ORDER/001', 123456, 'mp4')
  assert.equal(key, 'evidence/packing_videos/ORDER-001_123456.mp4')
}

{
  const { env, state } = createEnv()
  const result = await putPackingVideoObject(env, {
    order_id: 'ORDER-1',
    timestamp: 123456,
    extension: 'webm',
    body: 'video',
    content_type: 'video/webm'
  })
  assert.equal(result.storage_binding, 'EVIDENCE_R2')
  assert.equal(state.puts[0].bucket, 'EVIDENCE_R2')
}

{
  const { env, state } = createEnv({ evidence: false })
  const result = await putPackingVideoObject(env, {
    order_id: 'ORDER-2',
    timestamp: 123456,
    extension: 'mp4',
    body: 'video',
    content_type: 'video/mp4'
  })
  assert.equal(result.storage_binding, 'STORAGE')
  assert.equal(result.key, 'packing_videos/ORDER-2_123456.mp4')
  assert.equal(state.puts[0].bucket, 'STORAGE')
}

{
  const { env, state } = createEnv()
  const evidenceKey = 'evidence/packing_videos/ORDER-3_123456.mp4'
  state.objects.set(`EVIDENCE_R2:${evidenceKey}`, { body: 'evidence-video' })
  const evidenceObject = await getStoredFileObject(env, evidenceKey)
  assert.equal(evidenceObject.storage_binding, 'EVIDENCE_R2')
  assert.equal(evidenceObject.object.body, 'evidence-video')

  const legacyKey = 'packing_videos/ORDER-4_123456.mp4'
  state.objects.set(`STORAGE:${legacyKey}`, { body: 'legacy-video' })
  const legacyObject = await getStoredFileObject(env, legacyKey)
  assert.equal(legacyObject.storage_binding, 'STORAGE')
  assert.equal(legacyObject.object.body, 'legacy-video')
}

{
  const { env, state } = createEnv()
  const key = 'evidence/packing_videos/ORDER-ROUTE_123456.mp4'
  state.objects.set(`EVIDENCE_R2:${key}`, {
    body: 'route-video',
    httpMetadata: { contentType: 'video/mp4' }
  })
  const request = new Request(`https://worker.test/api/file/${encodeURIComponent(key)}`)
  const response = await handleFileWorkerRoutes(
    request,
    env,
    {},
    {},
    new URL(request.url),
    {}
  )
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('X-SHV-Storage-Binding'), 'EVIDENCE_R2')
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
  assert.equal(await response.text(), 'route-video')
}

{
  const { env, state } = createEnv()
  await deleteStoredFileObject(env, 'evidence/packing_videos/ORDER-5_123456.mp4')
  await deleteStoredFileObject(env, 'packing_videos/ORDER-6_123456.mp4')
  assert.deepEqual(state.deletes, [
    { bucket: 'EVIDENCE_R2', key: 'evidence/packing_videos/ORDER-5_123456.mp4' },
    { bucket: 'STORAGE', key: 'packing_videos/ORDER-6_123456.mp4' }
  ])
}

writeJson({
  ok: true,
  cases: [
    'packing_video_key_is_evidence_scoped_and_path_safe',
    'new_packing_video_prefers_evidence_bucket',
    'missing_evidence_binding_falls_back_to_primary_storage',
    'file_reads_route_by_storage_key_prefix',
    'file_route_reads_new_evidence_objects_from_evidence_bucket',
    'retention_deletes_from_the_owning_bucket'
  ]
})
