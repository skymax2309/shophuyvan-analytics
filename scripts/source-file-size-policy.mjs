// One machine-readable authority for ShopHuyVan first-party source file sizes.
// Do not duplicate numeric limits in scripts or CI; change only the JSON.
import fs from 'node:fs'

export const SOURCE_SIZE_POLICY_PATH = new URL('../governance/source-file-size-policy.json', import.meta.url)
export const SOURCE_SIZE_POLICY = Object.freeze(JSON.parse(fs.readFileSync(SOURCE_SIZE_POLICY_PATH, 'utf8')))

if (SOURCE_SIZE_POLICY.schema !== 'shv-source-file-size-policy/v1' ||
    !Number.isSafeInteger(SOURCE_SIZE_POLICY.maxFileBytes) ||
    SOURCE_SIZE_POLICY.maxFileBytes < 1024 ||
    !Number.isFinite(SOURCE_SIZE_POLICY.warningRatio) ||
    SOURCE_SIZE_POLICY.warningRatio <= 0 || SOURCE_SIZE_POLICY.warningRatio >= 1) {
  throw new Error('SOURCE_FILE_SIZE_POLICY_INVALID')
}

export const MAX_SOURCE_FILE_BYTES = SOURCE_SIZE_POLICY.maxFileBytes
export const WARN_SOURCE_FILE_BYTES = Math.floor(MAX_SOURCE_FILE_BYTES * SOURCE_SIZE_POLICY.warningRatio)
export const MAX_SOURCE_FILE_KB = MAX_SOURCE_FILE_BYTES / 1024
export const WARN_SOURCE_FILE_KB = WARN_SOURCE_FILE_BYTES / 1024

export function formatSourceFileSizeKB(sizeBytes) {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) throw new Error('SOURCE_FILE_SIZE_INVALID')
  return `${(sizeBytes / 1024).toFixed(1)}KB`
}

export function classifySourceSize(sizeBytes) {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) throw new Error('SOURCE_FILE_SIZE_INVALID')
  if (sizeBytes > MAX_SOURCE_FILE_BYTES) return 'over-limit'
  if (sizeBytes >= WARN_SOURCE_FILE_BYTES) return 'warning'
  return 'ok'
}
