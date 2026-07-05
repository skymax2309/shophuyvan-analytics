const DECIMAL_KB = 1000
const DECIMAL_MB = DECIMAL_KB * 1000
const DECIMAL_GB = DECIMAL_MB * 1000
const DECIMAL_TB = DECIMAL_GB * 1000

const BINARY_KIB = 1024
const BINARY_MIB = BINARY_KIB * 1024
const BINARY_GIB = BINARY_MIB * 1024
const BINARY_TIB = BINARY_GIB * 1024

export const D1_LIMITS_SOURCE = 'https://developers.cloudflare.com/d1/platform/limits/'

export const D1_CAPACITY_LIMITS = Object.freeze({
  free: Object.freeze({
    plan: 'free',
    database_size_bytes: 500 * DECIMAL_MB,
    account_storage_bytes: 5 * DECIMAL_GB
  }),
  paid: Object.freeze({
    plan: 'paid',
    database_size_bytes: 10 * DECIMAL_GB,
    account_storage_bytes: 1 * DECIMAL_TB
  })
})

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function parseBytes(value) {
  const text = cleanText(value).toLowerCase()
  if (!text) return null
  const numeric = Number(text)
  if (Number.isFinite(numeric) && numeric >= 0) return Math.round(numeric)

  const match = text.match(/^([0-9]+(?:\.[0-9]+)?)\s*(b|bytes?|kb|mb|gb|tb|kib|mib|gib|tib)$/i)
  if (!match) return null
  const amount = Number(match[1])
  if (!Number.isFinite(amount) || amount < 0) return null
  const unit = match[2].toLowerCase()
  const factors = {
    b: 1,
    byte: 1,
    bytes: 1,
    kb: DECIMAL_KB,
    mb: DECIMAL_MB,
    gb: DECIMAL_GB,
    tb: DECIMAL_TB,
    kib: BINARY_KIB,
    mib: BINARY_MIB,
    gib: BINARY_GIB,
    tib: BINARY_TIB
  }
  return Math.round(amount * factors[unit])
}

function parseRatio(value, fallback) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  if (parsed > 1 && parsed <= 100) return parsed / 100
  return parsed < 1 ? parsed : fallback
}

function normalizePlan(value) {
  const text = cleanText(value).toLowerCase().replace(/[\s_-]+/g, '_')
  if (['paid', 'worker_paid', 'workers_paid'].includes(text)) return 'paid'
  if (['free', 'worker_free', 'workers_free'].includes(text)) return 'free'
  return ''
}

function alertLevelForRatio(ratio, thresholds) {
  if (ratio >= thresholds.blocked_ratio) return 'blocked'
  if (ratio >= thresholds.critical_ratio) return 'critical'
  if (ratio >= thresholds.warning_ratio) return 'warning'
  return 'ok'
}

function actionsForLevel(alertLevel) {
  if (alertLevel === 'unknown') {
    return [
      'measure_d1_size',
      'set_d1_database_size_bytes',
      'keep_product_core_capacity_guard_enabled'
    ]
  }
  if (alertLevel === 'blocked') {
    return [
      'pause_non_critical_bulk_writes',
      'run_d1_retention_now',
      'review_workers_paid_upgrade',
      'plan_log_db_split'
    ]
  }
  if (alertLevel === 'critical') {
    return [
      'run_d1_retention_now',
      'review_workers_paid_upgrade',
      'prepare_log_db_split'
    ]
  }
  if (alertLevel === 'warning') {
    return [
      'run_d1_retention_dry_run',
      'archive_terminal_queues',
      'watch_daily_size_delta'
    ]
  }
  return [
    'keep_scheduled_retention',
    'watch_daily_size_delta'
  ]
}

export function buildD1CapacityReport(input = {}) {
  const now = input.now instanceof Date && !Number.isNaN(input.now.getTime())
    ? input.now
    : new Date()
  const plan = normalizePlan(input.plan) || 'free'
  const planSource = normalizePlan(input.plan) ? 'configured' : 'default_free'
  const configuredLimit = parseBytes(input.limit_bytes)
  const sizeBytes = parseBytes(input.size_bytes)
  const planLimit = D1_CAPACITY_LIMITS[plan]
  const limitBytes = configuredLimit || planLimit.database_size_bytes
  const thresholds = {
    warning_ratio: parseRatio(input.warning_ratio, 0.75),
    critical_ratio: parseRatio(input.critical_ratio, 0.9),
    blocked_ratio: parseRatio(input.blocked_ratio, 0.98)
  }

  if (sizeBytes === null) {
    return {
      ok: true,
      status: 'unknown',
      alert_level: 'unknown',
      now: now.toISOString(),
      source: cleanText(input.source) || 'missing',
      plan,
      plan_source: planSource,
      size_bytes: null,
      limit_bytes: limitBytes,
      usage_ratio: null,
      usage_percent: null,
      bytes_remaining: null,
      thresholds,
      actions: actionsForLevel('unknown'),
      cloudflare_limits_source: D1_LIMITS_SOURCE,
      notes: ['D1 size is not available inside Worker automatically; inject the latest measured size from ops/cron.']
    }
  }

  const usageRatio = limitBytes > 0 ? sizeBytes / limitBytes : 1
  const alertLevel = alertLevelForRatio(usageRatio, thresholds)
  return {
    ok: true,
    status: alertLevel,
    alert_level: alertLevel,
    now: now.toISOString(),
    source: cleanText(input.source) || 'provided',
    plan,
    plan_source: planSource,
    size_bytes: sizeBytes,
    limit_bytes: limitBytes,
    account_storage_limit_bytes: planLimit.account_storage_bytes,
    usage_ratio: Number(usageRatio.toFixed(6)),
    usage_percent: Number((usageRatio * 100).toFixed(2)),
    bytes_remaining: Math.max(0, limitBytes - sizeBytes),
    thresholds,
    actions: actionsForLevel(alertLevel),
    cloudflare_limits_source: D1_LIMITS_SOURCE
  }
}
