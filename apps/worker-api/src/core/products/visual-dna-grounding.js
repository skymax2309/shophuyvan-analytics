import { normalizeDnaVersion } from './product-core-visual-dna-core.js'
import { cleanText } from './product-ai-job-payload.js'

const IMAGE_REFERENCE_SOURCE_TYPES = new Set([
  'original_wiring_image',
  'original_installation_image',
  'ai_reference_diagram'
])
const DEFAULT_ALLOWLIST_MIN_DIMENSION = 200
const DISALLOWED_ALLOWLIST_FLAGS = new Set([
  'ai_generated',
  'derivative',
  'derived_from',
  'edit',
  'edited',
  'synthetic',
  'upscaled'
])

function boolFlag(value, fallback = false) {
  const text = cleanText(value, 20).toLowerCase()
  if (!text) return fallback
  if (['1', 'true', 'yes', 'on'].includes(text)) return true
  if (['0', 'false', 'no', 'off'].includes(text)) return false
  return fallback
}

function numberFlag(value, fallback = DEFAULT_ALLOWLIST_MIN_DIMENSION) {
  const numeric = Number(value || fallback)
  if (!Number.isFinite(numeric)) return fallback
  return Math.max(Math.round(numeric), 1)
}

function sourceAssetContentType(item = {}) {
  return cleanText(item?.content_type || item?.mime_type || item?.type, 120).toLowerCase()
}

function sourceAssetId(item = {}) {
  const numeric = Number(item?.image_id ?? item?.asset_id ?? item?.id)
  return Number.isFinite(numeric) ? numeric : null
}

function sourceAssetUrl(item = {}) {
  return cleanText(item?.url || item?.source_uri || item?.uri || item?.file_url || item?.fileUrl, 1000)
}

function sourceAssetFileKey(item = {}) {
  return cleanText(item?.source_file_key || item?.file_key || item?.r2_key, 1000)
}

function sourceAssetType(item = {}) {
  return cleanText(item?.source_type || item?.type, 80).toLowerCase()
}

function sourceAssetStatus(item = {}) {
  return cleanText(item?.source_status || item?.status, 40).toLowerCase()
}

function sourceAssetDnaVersion(item = {}) {
  return normalizeDnaVersion(
    item?.dna_version ||
      item?.source_dna_version ||
      item?.version ||
      item?.metadata?.dna_version ||
      item?.metadata?.source_dna_version
  )
}

function sourceAssetContentHash(item = {}) {
  return cleanText(
    item?.content_hash ||
      item?.hash ||
      item?.sha256 ||
      item?.metadata?.content_hash ||
      item?.metadata?.sha256,
    160
  )
}

function numberOrNull(value) {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric) : null
}

function sourceAssetWidth(item = {}) {
  return numberOrNull(item?.width ?? item?.metadata?.width)
}

function sourceAssetHeight(item = {}) {
  return numberOrNull(item?.height ?? item?.metadata?.height)
}

function metadataFlags(item = {}) {
  const flags = new Set()
  const pushFlag = value => {
    const text = cleanText(value, 80).toLowerCase()
    if (text) flags.add(text)
  }
  const pushFlagList = value => {
    if (Array.isArray(value)) {
      for (const itemValue of value) pushFlag(itemValue)
      return
    }
    const text = cleanText(value, 400)
    if (!text) return
    for (const token of text.split(/[,|]/)) pushFlag(token)
  }
  pushFlagList(item?.metadata_flags)
  pushFlagList(item?.metadata?.flags)
  pushFlagList(item?.metadata?.metadata_flags)
  if (item?.ai_generated || item?.generated_by_ai || item?.metadata?.ai_generated || item?.metadata?.generated_by_ai) {
    pushFlag('ai_generated')
  }
  if (item?.metadata?.edited) pushFlag('edited')
  if (item?.metadata?.synthetic) pushFlag('synthetic')
  if (item?.metadata?.upscaled) pushFlag('upscaled')
  if (item?.metadata?.derived_from) pushFlag('derived_from')
  return [...flags]
}

function isRejectedSourceAsset(item = {}) {
  return sourceAssetStatus(item) === 'rejected'
}

function isImageSourceAsset(item = {}) {
  const contentType = sourceAssetContentType(item)
  if (contentType.startsWith('image/')) return true
  const sourceType = sourceAssetType(item)
  if (IMAGE_REFERENCE_SOURCE_TYPES.has(sourceType)) return true
  const url = sourceAssetUrl(item)
  const fileKey = sourceAssetFileKey(item)
  return /\.(jpg|jpeg|png|webp)$/i.test(url || fileKey)
}

function isExactReferenceImage(item = {}) {
  if (item?.ai_generated || item?.generated_by_ai) return false
  return sourceAssetType(item) !== 'ai_reference_diagram'
}

export function exactReferenceAllowlistConfig(env = {}) {
  const enabledRaw = cleanText(
    env.PRODUCT_AI_EXACT_REF_ALLOWLIST_ENABLED ?? env.EXACT_REF_ALLOWLIST_ENABLED,
    20
  )
  const dryRunRaw = cleanText(
    env.PRODUCT_AI_EXACT_REF_ALLOWLIST_DRY_RUN ?? env.EXACT_REF_ALLOWLIST_DRY_RUN,
    20
  )
  const enforceRaw = cleanText(
    env.PRODUCT_AI_EXACT_REF_ALLOWLIST_ENFORCE ?? env.EXACT_REF_ALLOWLIST_ENFORCE,
    20
  )
  const enforce = boolFlag(enforceRaw, false)
  const dryRun = dryRunRaw ? boolFlag(dryRunRaw, false) : !enforce
  const enabled = enabledRaw ? boolFlag(enabledRaw, false) : (dryRun || enforce)
  return {
    enabled,
    dry_run: enabled && dryRun,
    enforce: enabled && enforce,
    min_width: numberFlag(
      env.PRODUCT_AI_EXACT_REF_ALLOWLIST_MIN_WIDTH ?? env.EXACT_REF_ALLOWLIST_MIN_WIDTH,
      DEFAULT_ALLOWLIST_MIN_DIMENSION
    ),
    min_height: numberFlag(
      env.PRODUCT_AI_EXACT_REF_ALLOWLIST_MIN_HEIGHT ?? env.EXACT_REF_ALLOWLIST_MIN_HEIGHT,
      DEFAULT_ALLOWLIST_MIN_DIMENSION
    )
  }
}

export function sourceAssetUrls(sourceAssets = []) {
  const result = []
  for (const item of Array.isArray(sourceAssets) ? sourceAssets : []) {
    const url = cleanText(
      typeof item === 'string'
        ? item
        : (item?.url || item?.source_uri || item?.uri || item?.file_url || item?.fileUrl),
      1000
    )
    if (url && !result.includes(url)) result.push(url)
  }
  return result
}

function evaluateAllowlistExactReference(item = {}, expectedDnaVersion, config) {
  if (!config?.enabled) {
    return { passes: false, reasons: [], evaluated: false }
  }
  const reasons = []
  const sourceStatus = sourceAssetStatus(item)
  const contentType = sourceAssetContentType(item)
  const sourceType = sourceAssetType(item)
  const dnaVersion = sourceAssetDnaVersion(item)
  const contentHash = sourceAssetContentHash(item)
  const width = sourceAssetWidth(item)
  const height = sourceAssetHeight(item)
  const flags = metadataFlags(item)
  if (sourceStatus !== 'approved') reasons.push('source_status_not_approved')
  if (!contentType.startsWith('image/')) reasons.push('content_type_not_image')
  if (sourceType === 'ai_reference_diagram') reasons.push('source_type_not_exact_reference')
  if (!contentHash) reasons.push('image_content_hash_missing')
  if (!dnaVersion) reasons.push('image_dna_version_missing')
  else if (expectedDnaVersion && dnaVersion !== expectedDnaVersion) reasons.push('image_dna_version_mismatch')
  const disallowedFlags = flags.filter(flag => DISALLOWED_ALLOWLIST_FLAGS.has(flag))
  if (disallowedFlags.length) reasons.push('metadata_flags_disallowed')
  if (width == null || height == null) {
    reasons.push('image_dimensions_missing')
  } else if (width < config.min_width || height < config.min_height) {
    reasons.push('image_dimensions_too_small')
  }
  return {
    passes: reasons.length === 0,
    reasons,
    evaluated: true,
    dna_version: dnaVersion,
    content_hash: contentHash,
    width,
    height,
    metadata_flags: flags,
    disallowed_flags: disallowedFlags
  }
}

function rejectReasonCounts(referenceImages = []) {
  const counts = {}
  for (const item of referenceImages) {
    for (const reason of Array.isArray(item.allowlist_reject_reasons) ? item.allowlist_reject_reasons : []) {
      counts[reason] = Number(counts[reason] || 0) + 1
    }
  }
  return counts
}

function referenceImagesFromVisualDna(visualDna = {}, allowlistConfig = exactReferenceAllowlistConfig()) {
  const rows = []
  const seen = new Set()
  const expectedDnaVersion = normalizeDnaVersion(visualDna?.dna_version)
  for (const item of Array.isArray(visualDna?.source_assets) ? visualDna.source_assets : []) {
    if (!item || typeof item !== 'object' || isRejectedSourceAsset(item) || !isImageSourceAsset(item)) continue
    const url = sourceAssetUrl(item)
    const sourceFileKey = sourceAssetFileKey(item)
    const identity = url || sourceFileKey
    if (!identity || seen.has(identity)) continue
    seen.add(identity)
    const allowlistVerdict = evaluateAllowlistExactReference(item, expectedDnaVersion, allowlistConfig)
    rows.push({
      image_id: sourceAssetId(item),
      title: cleanText(item.title || item.source_title || item.name, 200),
      role: sourceAssetType(item) || 'reference_image',
      source_type: sourceAssetType(item) || 'reference_image',
      source_status: sourceAssetStatus(item) || 'approved',
      content_type: sourceAssetContentType(item),
      content_hash: sourceAssetContentHash(item),
      dna_version: sourceAssetDnaVersion(item),
      width: sourceAssetWidth(item),
      height: sourceAssetHeight(item),
      url,
      source_uri: url,
      source_file_key: sourceFileKey,
      is_exact_reference: isExactReferenceImage(item),
      allowlist_exact_reference: allowlistVerdict.evaluated ? allowlistVerdict.passes : null,
      allowlist_reject_reasons: allowlistVerdict.evaluated ? allowlistVerdict.reasons : [],
      metadata_flags: allowlistVerdict.metadata_flags || metadataFlags(item),
      metadata: item?.metadata && typeof item.metadata === 'object' ? item.metadata : null
    })
  }
  return rows.slice(0, 8)
}

export function visualDnaGrounding(visualDna = {}, allowlistConfig = exactReferenceAllowlistConfig()) {
  const referenceImages = referenceImagesFromVisualDna(visualDna, allowlistConfig)
  const exactReferenceCount = referenceImages.filter(item => item.is_exact_reference).length
  const allowlistExactReferenceCount = referenceImages.filter(item => item.allowlist_exact_reference === true).length
  const allowlistRejectedReferenceCount = referenceImages.filter(item => Array.isArray(item.allowlist_reject_reasons) && item.allowlist_reject_reasons.length > 0).length
  const allowlistRejectReasons = rejectReasonCounts(referenceImages)
  return {
    source_visual_dna_id: visualDna?.id == null ? null : Number(visualDna.id),
    dna_version: normalizeDnaVersion(visualDna?.dna_version),
    approval_status: cleanText(visualDna?.approval_status, 40),
    content_hash: cleanText(visualDna?.content_hash, 160),
    important_parts_hash: cleanText(visualDna?.important_parts_hash, 160),
    approved_at: cleanText(visualDna?.approved_at, 80),
    source_asset_count: Array.isArray(visualDna?.source_assets) ? visualDna.source_assets.length : 0,
    reference_images: referenceImages,
    reference_image_count: referenceImages.length,
    exact_reference_image_count: exactReferenceCount,
    allowlist: {
      ...allowlistConfig,
      exact_reference_image_count: allowlistExactReferenceCount,
      rejected_reference_image_count: allowlistRejectedReferenceCount,
      reject_reason_counts: allowlistRejectReasons,
      would_block: allowlistConfig.enabled && allowlistExactReferenceCount <= 0
    }
  }
}

export function validateVisualDnaGrounding(visualDna = {}, grounding = {}) {
  const reasons = []
  if (visualDna?.id == null) reasons.push('approved_visual_dna_missing')
  if (!normalizeDnaVersion(visualDna?.dna_version)) reasons.push('dna_version_missing')
  if (!cleanText(visualDna?.content_hash, 160)) reasons.push('dna_content_hash_missing')
  if (!visualDna?.visual_dna || typeof visualDna.visual_dna !== 'object' || Array.isArray(visualDna.visual_dna) || !Object.keys(visualDna.visual_dna).length) {
    reasons.push('visual_dna_payload_missing')
  }
  if (!Array.isArray(grounding.reference_images) || grounding.reference_images.length === 0) {
    reasons.push('reference_images_missing')
  }
  if (Number(grounding.exact_reference_image_count || 0) <= 0) {
    reasons.push('exact_reference_image_missing')
  }
  const allowlist = grounding.allowlist && typeof grounding.allowlist === 'object'
    ? grounding.allowlist
    : { enabled: false, dry_run: false, enforce: false, exact_reference_image_count: 0, rejected_reference_image_count: 0, reject_reason_counts: {}, would_block: false }
  if (allowlist.enabled && allowlist.enforce && Number(allowlist.exact_reference_image_count || 0) <= 0) {
    reasons.push('allowlist_exact_reference_image_missing')
  }
  return {
    ok: reasons.length === 0,
    reasons,
    reference_image_count: Number(grounding.reference_image_count || 0),
    exact_reference_image_count: Number(grounding.exact_reference_image_count || 0),
    source_visual_dna_id: grounding.source_visual_dna_id == null ? null : Number(grounding.source_visual_dna_id),
    dna_version: cleanText(grounding.dna_version, 80),
    allowlist_enabled: Boolean(allowlist.enabled),
    allowlist_dry_run: Boolean(allowlist.dry_run),
    allowlist_enforce: Boolean(allowlist.enforce),
    allowlist_would_block: Boolean(allowlist.would_block),
    allowlist_exact_reference_image_count: Number(allowlist.exact_reference_image_count || 0),
    allowlist_rejected_reference_image_count: Number(allowlist.rejected_reference_image_count || 0),
    allowlist_reject_reason_counts: allowlist.reject_reason_counts || {}
  }
}
