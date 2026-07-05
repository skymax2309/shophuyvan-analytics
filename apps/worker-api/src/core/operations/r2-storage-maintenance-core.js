import {
  describeArchiveBindings,
  resolveArchiveStorage
} from './archive-resource-bindings.js'
import { resolveEvidenceStorage } from './evidence-storage-bindings.js'

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000
const R2_LIST_LIMIT = 1000
const FULL_DB_RETENTION_DAYS = 14
const FULL_DB_MIN_KEEP = 3
const D1_ARCHIVE_RETENTION_DAYS = 45
const LIGHTWEIGHT_BACKUP_RETENTION_DAYS = 30
const LIGHTWEIGHT_BACKUP_MIN_KEEP = 14

const FULL_DB_PREFIX = 'archives/d1/full-db/'
const D1_ARCHIVES_PREFIX = 'archives/d1/'
const LIGHTWEIGHT_BACKUPS_PREFIX = 'backups/'

const USAGE_GROUPS = [
  { key: 'archives_d1_full_db', label: 'D1 full DB backup', prefix: FULL_DB_PREFIX },
  { key: 'archives_d1_webhooks', label: 'D1 webhook archive', prefix: 'archives/d1/marketplace_webhook_events/' },
  { key: 'archives_d1_ads_snapshots', label: 'D1 ADS snapshot archive', prefix: 'archives/d1/marketplace_ads_campaign_snapshots/' },
  { key: 'lightweight_backups', label: 'Nightly lightweight backup', prefix: 'backups/' },
  { key: 'packing_videos', label: 'Packing videos', prefix: 'packing_videos/' },
  { key: 'evidence_packing_videos', label: 'Packing evidence videos', prefix: 'evidence/packing_videos/' },
  { key: 'labels', label: 'Label files', prefix: 'labels/' },
  { key: 'product_knowledge', label: 'Product knowledge files', prefix: 'product-knowledge/' },
  { key: 'video_upload_queue', label: 'Video upload queue', prefix: 'video-upload-queue/' },
  { key: 'video_upload_campaign', label: 'Video upload campaign', prefix: 'video-upload-campaign/' }
]

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function positiveInt(value, fallback) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function bangkokDateString(date = new Date()) {
  const shifted = new Date(date.getTime() + BANGKOK_OFFSET_MS)
  return shifted.toISOString().slice(0, 10)
}

function subtractDays(dateString, days) {
  const utcDate = new Date(`${dateString}T00:00:00Z`)
  utcDate.setUTCDate(utcDate.getUTCDate() - days)
  return utcDate.toISOString().slice(0, 10)
}

function parseIsoDate(value) {
  const text = cleanText(value)
  if (!text) return null
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? null : date
}

function extractDateFromKey(key) {
  const match = cleanText(key).match(/\/(\d{4}-\d{2}-\d{2})(?:\/|$)/)
  return match ? match[1] : ''
}

function objectDateMeta(object = {}) {
  const uploaded = parseIsoDate(object.uploaded)
  if (uploaded) {
    return {
      iso: uploaded.toISOString(),
      day: bangkokDateString(uploaded),
      timestamp: uploaded.getTime(),
      source: 'uploaded'
    }
  }
  const keyDay = extractDateFromKey(object.key)
  if (keyDay) {
    return {
      iso: `${keyDay}T00:00:00.000Z`,
      day: keyDay,
      timestamp: new Date(`${keyDay}T00:00:00Z`).getTime(),
      source: 'key_date'
    }
  }
  return {
    iso: '',
    day: '',
    timestamp: 0,
    source: 'missing'
  }
}

function summarizeObjects(objects = []) {
  if (!objects.length) {
    return {
      object_count: 0,
      total_bytes: 0,
      oldest_object_day: '',
      newest_object_day: '',
      sample_oldest_key: '',
      sample_newest_key: ''
    }
  }

  let totalBytes = 0
  let oldest = null
  let newest = null
  for (const object of objects) {
    totalBytes += Number(object.size || 0) || 0
    const meta = objectDateMeta(object)
    const record = { key: cleanText(object.key), day: meta.day, timestamp: meta.timestamp }
    if (!oldest || (record.timestamp && record.timestamp < oldest.timestamp) || (!oldest.timestamp && record.day < oldest.day)) {
      oldest = record
    }
    if (!newest || record.timestamp > newest.timestamp || (!newest.timestamp && record.day > newest.day)) {
      newest = record
    }
  }

  return {
    object_count: objects.length,
    total_bytes: totalBytes,
    oldest_object_day: oldest?.day || '',
    newest_object_day: newest?.day || '',
    sample_oldest_key: oldest?.key || '',
    sample_newest_key: newest?.key || ''
  }
}

function objectComparator(left, right) {
  const a = objectDateMeta(left)
  const b = objectDateMeta(right)
  if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp
  return cleanText(right.key).localeCompare(cleanText(left.key))
}

async function listAllObjects(bucket) {
  const objects = []
  let cursor
  do {
    const listed = await bucket.list({
      limit: R2_LIST_LIMIT,
      cursor
    })
    const pageObjects = Array.isArray(listed?.objects) ? listed.objects : []
    objects.push(...pageObjects.map(object => ({
      key: cleanText(object.key),
      size: Number(object.size || 0) || 0,
      uploaded: object?.uploaded ? new Date(object.uploaded).toISOString() : ''
    })))
    cursor = listed?.truncated ? cleanText(listed.cursor) : ''
  } while (cursor)
  return objects
}

function groupUsage(objects = []) {
  const groups = USAGE_GROUPS.map(group => {
    const groupObjects = objects.filter(object => cleanText(object.key).startsWith(group.prefix))
    return {
      key: group.key,
      label: group.label,
      prefix: group.prefix,
      ...summarizeObjects(groupObjects)
    }
  })

  const coveredKeys = new Set()
  for (const group of groups) {
    const groupObjects = objects.filter(object => cleanText(object.key).startsWith(group.prefix))
    for (const object of groupObjects) coveredKeys.add(object.key)
  }
  const otherObjects = objects.filter(object => !coveredKeys.has(object.key))

  return {
    groups,
    untracked_other: {
      key: 'untracked_other',
      label: 'Other storage keys',
      prefix: '',
      ...summarizeObjects(otherObjects)
    }
  }
}

async function deleteObjectKeys(bucket, keys = []) {
  const cleanKeys = keys.map(cleanText).filter(Boolean)
  if (!cleanKeys.length) return 0
  for (let index = 0; index < cleanKeys.length; index += R2_LIST_LIMIT) {
    await bucket.delete(cleanKeys.slice(index, index + R2_LIST_LIMIT))
  }
  return cleanKeys.length
}

async function deleteArchiveMetadataRows(database, databaseBinding, archiveKeys = []) {
  const keys = archiveKeys.map(cleanText).filter(Boolean)
  if (!keys.length || !database) return { metadata_rows_deleted: 0, metadata_sync: database ? 'not_needed' : 'db_unavailable' }
  const marks = keys.map(() => '?').join(',')
  await database.prepare(`
    DELETE FROM d1_retention_archive_objects
    WHERE archive_key IN (${marks})
  `).bind(...keys).run()
  return {
    metadata_rows_deleted: keys.length,
    metadata_sync: 'deleted',
    metadata_database_binding: databaseBinding
  }
}

function shouldDeleteByCutoff(object, cutoffDay) {
  const meta = objectDateMeta(object)
  return Boolean(meta.day) && meta.day < cutoffDay
}

function fullDbCandidates(objects = [], now, options = {}) {
  const cutoffDay = subtractDays(bangkokDateString(now), positiveInt(options.retention_days, FULL_DB_RETENTION_DAYS))
  const minKeep = positiveInt(options.min_keep, FULL_DB_MIN_KEEP)
  const sorted = [...objects]
    .filter(object => cleanText(object.key).startsWith(FULL_DB_PREFIX))
    .sort(objectComparator)
  const keepSet = new Set(sorted.slice(0, minKeep).map(object => object.key))
  const deletable = sorted.filter(object => !keepSet.has(object.key) && shouldDeleteByCutoff(object, cutoffDay))
  return {
    cutoff_day: cutoffDay,
    min_keep: minKeep,
    candidates: deletable,
    kept_count: Math.min(sorted.length, minKeep)
  }
}

function d1ArchiveCandidates(objects = [], now, options = {}) {
  const cutoffDay = subtractDays(bangkokDateString(now), positiveInt(options.retention_days, D1_ARCHIVE_RETENTION_DAYS))
  const candidates = objects.filter(object => {
    const key = cleanText(object.key)
    if (!key.startsWith(D1_ARCHIVES_PREFIX) || key.startsWith(FULL_DB_PREFIX)) return false
    return shouldDeleteByCutoff(object, cutoffDay)
  })
  return {
    cutoff_day: cutoffDay,
    candidates
  }
}

function lightweightBackupCandidates(objects = [], now, options = {}) {
  const cutoffDay = subtractDays(bangkokDateString(now), positiveInt(options.retention_days, LIGHTWEIGHT_BACKUP_RETENTION_DAYS))
  const minKeep = positiveInt(options.min_keep, LIGHTWEIGHT_BACKUP_MIN_KEEP)
  const sorted = [...objects]
    .filter(object => cleanText(object.key).startsWith(LIGHTWEIGHT_BACKUPS_PREFIX))
    .sort(objectComparator)
  const keepSet = new Set(sorted.slice(0, minKeep).map(object => object.key))
  const deletable = sorted.filter(object => !keepSet.has(object.key) && shouldDeleteByCutoff(object, cutoffDay))
  return {
    cutoff_day: cutoffDay,
    min_keep: minKeep,
    candidates: deletable,
    kept_count: Math.min(sorted.length, minKeep)
  }
}

export async function buildR2UsageReport(env, options = {}) {
  void options
  if (!env?.STORAGE?.list) return { status: 'skipped', reason: 'storage_unavailable' }
  const objects = await listAllObjects(env.STORAGE)
  const usage = groupUsage(objects)
  const archiveStorage = resolveArchiveStorage(env)
  const archiveObjects = archiveStorage === env.STORAGE || !archiveStorage?.list
    ? objects
    : await listAllObjects(archiveStorage)
  const archiveUsage = groupUsage(archiveObjects)
  const evidenceStorage = resolveEvidenceStorage(env)
  const evidenceObjects = evidenceStorage.bucket === env.STORAGE || !evidenceStorage.bucket?.list
    ? objects
    : await listAllObjects(evidenceStorage.bucket)
  const evidenceUsage = groupUsage(evidenceObjects)
  const bindings = describeArchiveBindings(env)
  return {
    status: 'ok',
    generated_at: new Date().toISOString(),
    bucket_binding: 'STORAGE',
    total: summarizeObjects(objects),
    groups: usage.groups,
    untracked_other: usage.untracked_other,
    archive_storage: {
      bucket_binding: bindings.storage_binding,
      shared_with_primary: archiveStorage === env.STORAGE,
      total: summarizeObjects(archiveObjects),
      groups: archiveUsage.groups,
      untracked_other: archiveUsage.untracked_other
    },
    evidence_storage: {
      bucket_binding: evidenceStorage.binding,
      shared_with_primary: evidenceStorage.bucket === env.STORAGE,
      total: summarizeObjects(evidenceObjects),
      groups: evidenceUsage.groups,
      untracked_other: evidenceUsage.untracked_other
    }
  }
}

export async function runR2RetentionMaintenance(env, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date()
  if (!env?.STORAGE?.list || !env?.STORAGE?.delete) {
    return { status: 'skipped', reason: 'storage_unavailable' }
  }

  const archiveStorage = resolveArchiveStorage(env)
  if (!archiveStorage?.list || !archiveStorage?.delete) {
    return { status: 'skipped', reason: 'archive_storage_unavailable' }
  }

  const objects = await listAllObjects(env.STORAGE)
  const archiveObjects = archiveStorage === env.STORAGE
    ? objects
    : await listAllObjects(archiveStorage)
  const fullDb = fullDbCandidates(objects, now, options.full_db)
  const primaryD1Archives = d1ArchiveCandidates(objects, now, options.archives)
  const logD1Archives = archiveStorage === env.STORAGE
    ? { cutoff_day: primaryD1Archives.cutoff_day, candidates: [] }
    : d1ArchiveCandidates(archiveObjects, now, options.archives)
  const lightweightBackups = lightweightBackupCandidates(objects, now, options.backups)

  const fullDbDeleted = await deleteObjectKeys(env.STORAGE, fullDb.candidates.map(object => object.key))
  const primaryArchiveDeleted = await deleteObjectKeys(env.STORAGE, primaryD1Archives.candidates.map(object => object.key))
  const logArchiveDeleted = await deleteObjectKeys(archiveStorage, logD1Archives.candidates.map(object => object.key))
  const lightweightBackupDeleted = await deleteObjectKeys(env.STORAGE, lightweightBackups.candidates.map(object => object.key))
  const primaryArchiveMetadata = await deleteArchiveMetadataRows(
    env.DB,
    'DB',
    primaryD1Archives.candidates.map(object => object.key)
  )
  const logArchiveMetadata = await deleteArchiveMetadataRows(
    archiveStorage === env.STORAGE ? null : env.LOG_DB,
    'LOG_DB',
    logD1Archives.candidates.map(object => object.key)
  )
  const archiveCandidates = [...primaryD1Archives.candidates, ...logD1Archives.candidates]

  return {
    status: 'ok',
    ran_at: now.toISOString(),
    full_db: {
      cutoff_day: fullDb.cutoff_day,
      min_keep: fullDb.min_keep,
      kept_count: fullDb.kept_count,
      objects_deleted: fullDbDeleted,
      deleted_bytes: summarizeObjects(fullDb.candidates).total_bytes,
      deleted_keys: fullDb.candidates.map(object => object.key)
    },
    archives: {
      bucket_binding: describeArchiveBindings(env).storage_binding,
      cutoff_day: primaryD1Archives.cutoff_day,
      objects_deleted: primaryArchiveDeleted + logArchiveDeleted,
      deleted_bytes: summarizeObjects(archiveCandidates).total_bytes,
      deleted_keys: archiveCandidates.map(object => object.key),
      metadata_rows_deleted: primaryArchiveMetadata.metadata_rows_deleted + logArchiveMetadata.metadata_rows_deleted,
      metadata_sync: 'deleted_by_source',
      sources: [
        {
          bucket_binding: 'STORAGE',
          database_binding: 'DB',
          objects_deleted: primaryArchiveDeleted,
          ...primaryArchiveMetadata
        },
        {
          bucket_binding: archiveStorage === env.STORAGE ? 'STORAGE' : 'LOG_R2',
          database_binding: archiveStorage === env.STORAGE ? 'DB' : 'LOG_DB',
          objects_deleted: logArchiveDeleted,
          ...logArchiveMetadata
        }
      ]
    },
    lightweight_backups: {
      cutoff_day: lightweightBackups.cutoff_day,
      min_keep: lightweightBackups.min_keep,
      kept_count: lightweightBackups.kept_count,
      objects_deleted: lightweightBackupDeleted,
      deleted_bytes: summarizeObjects(lightweightBackups.candidates).total_bytes,
      deleted_keys: lightweightBackups.candidates.map(object => object.key)
    }
  }
}
