import { recordProductEvent } from './product-core-event-core.js'
import { jsonText, cleanText } from './product-ai-job-payload.js'
import { ensureProductCoreWorkflowSchema } from './product-core-workflow.js'
import { normalizeDnaVersion } from './product-core-visual-dna-core.js'
import {
  exactReferenceAllowlistConfig,
  validateVisualDnaGrounding,
  visualDnaGrounding
} from './visual-dna-grounding.js'

const MAX_BACKFILL_BYTES = 15 * 1024 * 1024
const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3,
  0xc5, 0xc6, 0xc7,
  0xc9, 0xca, 0xcb,
  0xcd, 0xce, 0xcf
])

function boolParam(value) {
  return ['1', 'true', 'yes', 'on'].includes(cleanText(value, 20).toLowerCase())
}

function listLimit(value, fallback = 10) {
  return Math.min(Math.max(Number(value || fallback) || fallback, 1), 100)
}

function dnaVersionOrderExpr(alias) {
  return `CAST(REPLACE(CAST(${alias}.dna_version AS TEXT), 'dna-v', '') AS INTEGER)`
}

function parseJson(value, fallback) {
  if (value == null || value === '') return fallback
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

function widthHeight(width, height) {
  const normalizedWidth = Number(width || 0)
  const normalizedHeight = Number(height || 0)
  if (!Number.isFinite(normalizedWidth) || !Number.isFinite(normalizedHeight)) return null
  if (normalizedWidth <= 0 || normalizedHeight <= 0) return null
  return {
    width: Math.round(normalizedWidth),
    height: Math.round(normalizedHeight)
  }
}

function sourceAssetUrl(asset = {}) {
  return cleanText(asset.url || asset.source_uri || asset.uri || asset.file_url || asset.fileUrl, 1000)
}

function sourceAssetFileKey(asset = {}) {
  return cleanText(asset.source_file_key || asset.file_key || asset.r2_key, 1000)
}

function sourceAssetStatus(asset = {}) {
  return cleanText(asset.source_status || asset.status, 80).toLowerCase()
}

function sourceAssetContentType(asset = {}) {
  return cleanText(asset.content_type || asset.mime_type || asset.type, 120).toLowerCase()
}

function sourceAssetHash(asset = {}) {
  return cleanText(asset.content_hash || asset.hash || asset.sha256 || asset?.metadata?.content_hash || asset?.metadata?.sha256, 160)
}

function sourceAssetDnaVersion(asset = {}, fallback = '') {
  return normalizeDnaVersion(
    asset.dna_version ||
    asset.source_dna_version ||
    asset?.metadata?.dna_version ||
    asset?.metadata?.source_dna_version ||
    fallback
  )
}

function sourceAssetDimensions(asset = {}) {
  return widthHeight(asset.width ?? asset?.metadata?.width, asset.height ?? asset?.metadata?.height)
}

function metadataFlags(asset = {}) {
  if (Array.isArray(asset.metadata_flags)) {
    return asset.metadata_flags.map(flag => cleanText(flag, 80)).filter(Boolean)
  }
  if (Array.isArray(asset?.metadata?.flags)) {
    return asset.metadata.flags.map(flag => cleanText(flag, 80)).filter(Boolean)
  }
  return []
}

function sourceAssetType(asset = {}) {
  return cleanText(asset.source_type || asset.asset_type || asset.role || 'reference_image', 80).toLowerCase()
}

function sourceAssetLocator(asset = {}) {
  return sourceAssetFileKey(asset) || sourceAssetUrl(asset)
}

function supportedImageContentType(contentType = '') {
  const normalized = cleanText(contentType, 120).toLowerCase().split(';')[0]
  return ['image/jpeg', 'image/png', 'image/webp'].includes(normalized) ? normalized : ''
}

function inferImageContentTypeFromBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return ''
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  ) {
    return 'image/webp'
  }
  return ''
}

function parsePngDimensions(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 24) return null
  const width = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]
  const height = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]
  return widthHeight(width >>> 0, height >>> 0)
}

function parseJpegDimensions(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return null
  let offset = 2
  while (offset + 8 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1
      continue
    }
    const marker = bytes[offset + 1]
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2
      continue
    }
    if (marker === 0xda) break
    if (offset + 4 >= bytes.length) break
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3]
    if (length < 2 || offset + 2 + length > bytes.length) break
    if (JPEG_SOF_MARKERS.has(marker)) {
      const height = (bytes[offset + 5] << 8) | bytes[offset + 6]
      const width = (bytes[offset + 7] << 8) | bytes[offset + 8]
      return widthHeight(width, height)
    }
    offset += 2 + length
  }
  return null
}

function parseWebpDimensions(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 30) return null
  const chunkType = String.fromCharCode(...bytes.slice(12, 16))
  if (chunkType === 'VP8X' && bytes.length >= 30) {
    const width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16)
    const height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16)
    return widthHeight(width, height)
  }
  if (chunkType === 'VP8L' && bytes.length >= 25) {
    const b0 = bytes[21]
    const b1 = bytes[22]
    const b2 = bytes[23]
    const b3 = bytes[24]
    const width = 1 + (((b1 & 0x3f) << 8) | b0)
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6))
    return widthHeight(width, height)
  }
  if (chunkType === 'VP8 ' && bytes.length >= 30) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null
    const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff
    const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff
    return widthHeight(width, height)
  }
  return null
}

export function inferImageDescriptorFromBytes(bytes, hintedContentType = '') {
  const contentType = supportedImageContentType(hintedContentType) || inferImageContentTypeFromBytes(bytes)
  if (!contentType) return { ok: false, error_code: 'image_content_type_unsupported' }
  let dimensions = null
  if (contentType === 'image/png') dimensions = parsePngDimensions(bytes)
  if (contentType === 'image/jpeg') dimensions = parseJpegDimensions(bytes)
  if (contentType === 'image/webp') dimensions = parseWebpDimensions(bytes)
  if (!dimensions) return { ok: false, error_code: 'image_dimensions_unreadable', content_type: contentType }
  return {
    ok: true,
    content_type: contentType,
    width: dimensions.width,
    height: dimensions.height
  }
}

async function hashBytes(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function sourceAssetNeedsGroundingBackfill(asset = {}, dnaVersion = '') {
  if (!sourceAssetLocator(asset)) return false
  if (sourceAssetStatus(asset) === 'rejected') return false
  const contentType = sourceAssetContentType(asset)
  const hash = sourceAssetHash(asset)
  const version = sourceAssetDnaVersion(asset, dnaVersion)
  const dimensions = sourceAssetDimensions(asset)
  return !contentType.startsWith('image/') || !hash || !version || !dimensions
}

function candidateSummary(visualDna, allowlistConfig) {
  const grounding = visualDnaGrounding(visualDna, allowlistConfig)
  const validation = validateVisualDnaGrounding(visualDna, grounding)
  const sourceAssets = Array.isArray(visualDna?.source_assets) ? visualDna.source_assets : []
  const assetsNeedingBackfill = sourceAssets.filter(asset => sourceAssetNeedsGroundingBackfill(asset, visualDna?.dna_version))
  return {
    visual_dna_id: Number(visualDna.id),
    product_key: cleanText(visualDna.product_key, 300),
    sku: cleanText(visualDna.sku, 160),
    model_key: cleanText(visualDna.model_key, 160),
    dna_version: normalizeDnaVersion(visualDna.dna_version),
    source_asset_count: sourceAssets.length,
    candidate_asset_count: assetsNeedingBackfill.length,
    reference_image_count: Number(grounding.reference_image_count || 0),
    exact_reference_image_count: Number(grounding.exact_reference_image_count || 0),
    allowlist_exact_reference_image_count: Number(grounding?.allowlist?.exact_reference_image_count || 0),
    allowlist_rejected_reference_image_count: Number(grounding?.allowlist?.rejected_reference_image_count || 0),
    validation_reasons: validation.reasons,
    needs_backfill: assetsNeedingBackfill.length > 0 && (
      validation.reasons.includes('reference_images_missing') ||
      validation.reasons.includes('exact_reference_image_missing') ||
      validation.reasons.includes('allowlist_exact_reference_image_missing')
    )
  }
}

function visualDnaRow(row = {}) {
  return {
    ...row,
    dna_version: normalizeDnaVersion(row.dna_version) || cleanText(row.dna_version, 80),
    visual_dna: parseJson(row.visual_dna_json, {}),
    color_palette: parseJson(row.color_palette_json, []),
    composition: parseJson(row.composition_json, {}),
    product_shape: parseJson(row.product_shape_json, {}),
    brand_guard: parseJson(row.brand_guard_json, {}),
    source_assets: parseJson(row.source_assets_json, [])
  }
}

async function listScopedVisualDnaRows(env, filters = {}) {
  await ensureProductCoreWorkflowSchema(env)
  const visualDnaId = Number(filters.visual_dna_id || filters.visualDnaId || 0) || 0
  if (visualDnaId > 0) {
    const row = await env.DB.prepare(`
      SELECT *
      FROM product_visual_dna
      WHERE id = ? AND approval_status = 'approved'
      LIMIT 1
    `).bind(visualDnaId).first()
    return row ? [visualDnaRow(row)] : []
  }

  const conditions = [`visual.approval_status = 'approved'`]
  const params = []
  const sku = cleanText(filters.sku, 160)
  const modelKey = cleanText(filters.model_key || filters.model, 160)
  if (sku) {
    conditions.push('visual.sku = ?')
    params.push(sku)
  }
  if (modelKey) {
    conditions.push('visual.model_key = ?')
    params.push(modelKey)
  }
  const where = conditions.join(' AND ')
  const currentVersion = dnaVersionOrderExpr('visual')
  const newerVersion = dnaVersionOrderExpr('newer')
  const { results } = await env.DB.prepare(`
    WITH latest_visual AS (
      SELECT visual.*
      FROM product_visual_dna AS visual
      WHERE ${where}
        AND NOT EXISTS (
          SELECT 1
          FROM product_visual_dna AS newer
          WHERE newer.approval_status = 'approved'
            AND newer.sku = visual.sku
            AND newer.model_key = visual.model_key
            AND (
              ${newerVersion} > ${currentVersion}
              OR (${newerVersion} = ${currentVersion} AND newer.id > visual.id)
            )
        )
    )
    SELECT *
    FROM latest_visual
    ORDER BY ${dnaVersionOrderExpr('latest_visual')} DESC, latest_visual.id DESC
    LIMIT ?
  `).bind(...params, listLimit(filters.limit)).all()
  return (results || []).map(visualDnaRow)
}

export async function listVisualDnaGroundingBackfillCandidates(env, filters = {}) {
  const allowlistConfig = exactReferenceAllowlistConfig(env)
  const force = boolParam(filters.force)
  const rows = await listScopedVisualDnaRows(env, filters)
  const candidates = rows
    .map(visualDna => candidateSummary(visualDna, allowlistConfig))
    .filter(candidate => force || candidate.needs_backfill)
  return {
    ok: true,
    force,
    count: candidates.length,
    allowlist: allowlistConfig,
    candidates
  }
}

async function loadSourceBytes(env, asset = {}) {
  const fileKey = sourceAssetFileKey(asset)
  if (fileKey && env.STORAGE) {
    const object = await env.STORAGE.get(fileKey)
    if (!object) return { ok: false, error_code: 'storage_object_missing' }
    const bytes = new Uint8Array(await object.arrayBuffer())
    return {
      ok: true,
      bytes,
      content_type: cleanText(object.httpMetadata?.contentType || object.httpMetadata?.content_type, 120),
      fetch_source: 'storage'
    }
  }

  const url = sourceAssetUrl(asset)
  if (!url) return { ok: false, error_code: 'source_asset_locator_missing' }
  const response = await fetch(url)
  if (!response.ok) {
    return {
      ok: false,
      error_code: response.status >= 500 ? 'source_asset_fetch_upstream_failed' : 'source_asset_fetch_failed',
      status: Number(response.status || 0)
    }
  }
  const contentLength = Number(response.headers.get('content-length') || 0)
  if (contentLength > MAX_BACKFILL_BYTES) {
    return { ok: false, error_code: 'source_asset_too_large', bytes: contentLength }
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!bytes.length || bytes.length > MAX_BACKFILL_BYTES) {
    return { ok: false, error_code: 'source_asset_too_large', bytes: bytes.length }
  }
  return {
    ok: true,
    bytes,
    content_type: cleanText(response.headers.get('content-type'), 120),
    fetch_source: 'url'
  }
}

async function hydrateSourceAsset(env, asset = {}, dnaVersion = '', cache = new Map()) {
  const locator = sourceAssetLocator(asset)
  if (!locator) return { ok: false, error_code: 'source_asset_locator_missing' }
  let descriptor = cache.get(locator)
  if (!descriptor) {
    const loaded = await loadSourceBytes(env, asset)
    if (!loaded.ok) return loaded
    const image = inferImageDescriptorFromBytes(loaded.bytes, loaded.content_type)
    if (!image.ok) return image
    descriptor = {
      content_type: image.content_type,
      width: image.width,
      height: image.height,
      content_hash: await hashBytes(loaded.bytes),
      fetch_source: loaded.fetch_source
    }
    cache.set(locator, descriptor)
  }
  const existingMetadata = asset?.metadata && typeof asset.metadata === 'object' && !Array.isArray(asset.metadata)
    ? asset.metadata
    : {}
  return {
    ok: true,
    asset: {
      ...asset,
      source_type: sourceAssetType(asset),
      source_status: sourceAssetStatus(asset) || 'approved',
      content_type: descriptor.content_type,
      content_hash: descriptor.content_hash,
      dna_version: sourceAssetDnaVersion(asset, dnaVersion) || dnaVersion,
      width: descriptor.width,
      height: descriptor.height,
      metadata_flags: metadataFlags(asset),
      source_uri: sourceAssetUrl(asset) || cleanText(asset.source_uri, 1000),
      metadata: {
        ...existingMetadata,
        content_hash: descriptor.content_hash,
        dna_version: sourceAssetDnaVersion(asset, dnaVersion) || dnaVersion,
        width: descriptor.width,
        height: descriptor.height,
        grounding_backfill: {
          hydrated_at: new Date().toISOString(),
          fetch_source: descriptor.fetch_source,
          version: 'legacy_grounding_asset_v1'
        }
      }
    }
  }
}

async function backfillVisualDnaGrounding(env, visualDna, actor = {}) {
  const allowlistConfig = exactReferenceAllowlistConfig(env)
  const beforeGrounding = visualDnaGrounding(visualDna, allowlistConfig)
  const beforeValidation = validateVisualDnaGrounding(visualDna, beforeGrounding)
  const cache = new Map()
  const errors = []
  let normalizedAssets = 0
  const nextAssets = []

  for (const asset of Array.isArray(visualDna?.source_assets) ? visualDna.source_assets : []) {
    if (!sourceAssetNeedsGroundingBackfill(asset, visualDna?.dna_version)) {
      nextAssets.push(asset)
      continue
    }
    const hydrated = await hydrateSourceAsset(env, asset, normalizeDnaVersion(visualDna?.dna_version), cache)
    if (hydrated.ok) {
      normalizedAssets += 1
      nextAssets.push(hydrated.asset)
      continue
    }
    errors.push({
      locator: sourceAssetLocator(asset),
      error_code: cleanText(hydrated.error_code, 80),
      status: Number(hydrated.status || 0) || null
    })
    nextAssets.push(asset)
  }

  if (normalizedAssets <= 0) {
    return {
      ok: false,
      status: 422,
      error: 'grounding_backfill_no_assets_normalized',
      visual_dna_id: Number(visualDna.id),
      errors,
      grounding_before: beforeValidation
    }
  }

  await env.DB.prepare(`
    UPDATE product_visual_dna
    SET source_assets_json = ?, updated_at = datetime('now', '+7 hours')
    WHERE id = ?
  `).bind(jsonText(nextAssets, []), Number(visualDna.id)).run()

  const updatedVisualDna = {
    ...visualDna,
    source_assets: nextAssets
  }
  const afterGrounding = visualDnaGrounding(updatedVisualDna, allowlistConfig)
  const afterValidation = validateVisualDnaGrounding(updatedVisualDna, afterGrounding)

  await recordProductEvent(env, {
    product_key: cleanText(visualDna.product_key, 300),
    sku: cleanText(visualDna.sku, 160),
    entity_type: 'visual_dna',
    entity_id: String(visualDna.id || ''),
    event_type: 'visual_dna_grounding_backfilled',
    actor_type: actor.type,
    actor_id: actor.id,
    source: 'product_core',
    payload: {
      dna_version: normalizeDnaVersion(visualDna.dna_version),
      normalized_assets: normalizedAssets,
      failed_assets: errors.length,
      reference_image_count_before: Number(beforeGrounding.reference_image_count || 0),
      reference_image_count_after: Number(afterGrounding.reference_image_count || 0),
      exact_reference_image_count_before: Number(beforeGrounding.exact_reference_image_count || 0),
      exact_reference_image_count_after: Number(afterGrounding.exact_reference_image_count || 0),
      before_reasons: beforeValidation.reasons,
      after_reasons: afterValidation.reasons,
      errors: errors.slice(0, 5)
    }
  })

  return {
    ok: true,
    action: 'updated',
    visual_dna_id: Number(visualDna.id),
    sku: cleanText(visualDna.sku, 160),
    model_key: cleanText(visualDna.model_key, 160),
    dna_version: normalizeDnaVersion(visualDna.dna_version),
    normalized_assets: normalizedAssets,
    failed_assets: errors.length,
    errors,
    grounding_before: beforeValidation,
    grounding_after: afterValidation
  }
}

export async function backfillVisualDnaGroundingAssets(env, filters = {}, actor = {}) {
  if (
    !(Number(filters.visual_dna_id || filters.visualDnaId || 0) > 0) &&
    !cleanText(filters.sku, 160) &&
    !boolParam(filters.confirm_all || filters.confirmAll)
  ) {
    return { ok: false, status: 400, error: 'grounding_backfill_scope_required' }
  }

  const preview = await listVisualDnaGroundingBackfillCandidates(env, filters)
  if (!preview.ok) return preview
  const dryRun = boolParam(filters.dry_run || filters.dryRun)
  if (dryRun) {
    return {
      ...preview,
      dry_run: true,
      processed: 0,
      updated: 0,
      ready: 0,
      failed: 0,
      items: []
    }
  }

  const rows = await listScopedVisualDnaRows(env, filters)
  const candidateIds = new Set(preview.candidates.map(candidate => Number(candidate.visual_dna_id)))
  const items = []
  let updated = 0
  let ready = 0
  let failed = 0

  for (const visualDna of rows) {
    if (!candidateIds.has(Number(visualDna.id))) continue
    const result = await backfillVisualDnaGrounding(env, visualDna, actor)
    items.push(result)
    if (result.ok) {
      updated += 1
      if (result.grounding_after?.ok) ready += 1
    } else {
      failed += 1
    }
  }

  return {
    ok: true,
    dry_run: false,
    count: preview.count,
    allowlist: preview.allowlist,
    candidates: preview.candidates,
    processed: items.length,
    updated,
    ready,
    failed,
    items
  }
}
