import { ensureProductAiJobSchema } from './product-ai-job-core.js'
import { cleanText } from './product-ai-job-payload.js'

const DEFAULT_WINDOW_MINUTES = 60
const DEFAULT_BASELINE_DAYS = 7
const DEFAULT_ALERT_MULTIPLIER = 3
const FAIL_CODES = [
  'failed_dna_superseded',
  'failed_dna_revoked',
  'failed_hash_mismatch'
]

function clampNumber(value, fallback, min, max) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.min(Math.max(numeric, min), max)
}

function isoOffsetMinutes(minutes) {
  return new Date(Date.now() - (minutes * 60 * 1000)).toISOString()
}

function ratioValue(count, total) {
  const numerator = Number(count || 0)
  const denominator = Number(total || 0)
  if (!denominator) return 0
  return numerator / denominator
}

function numberMap(row = {}) {
  const result = {}
  for (const [key, value] of Object.entries(row || {})) {
    result[key] = Number(value || 0)
  }
  return result
}

async function aggregateWindow(env, fromIso, toIso) {
  const row = await env.DB.prepare(`
    SELECT
      COUNT(*) AS terminal_jobs,
      SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done_jobs,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_jobs,
      SUM(CASE WHEN error_code = 'failed_dna_superseded' THEN 1 ELSE 0 END) AS failed_dna_superseded,
      SUM(CASE WHEN error_code = 'failed_dna_revoked' THEN 1 ELSE 0 END) AS failed_dna_revoked,
      SUM(CASE WHEN error_code = 'failed_hash_mismatch' THEN 1 ELSE 0 END) AS failed_hash_mismatch,
      SUM(CASE WHEN json_type(payload_json, '$.grounding_dry_run_summary') IS NOT NULL THEN 1 ELSE 0 END) AS dry_run_jobs,
      SUM(CASE WHEN json_type(payload_json, '$.grounding_dry_run_summary') IS NOT NULL
        THEN COALESCE(CAST(json_extract(payload_json, '$.grounding_dry_run_summary.rejected_reference_image_count') AS INTEGER), 0)
        ELSE 0 END) AS dry_run_rejected_reference_images,
      SUM(CASE WHEN json_type(payload_json, '$.grounding_dry_run_summary') IS NOT NULL
        THEN COALESCE(CAST(json_extract(payload_json, '$.grounding_dry_run_summary.rejected_reference_image_count') AS INTEGER), 0)
           + COALESCE(CAST(json_extract(payload_json, '$.grounding_dry_run_summary.exact_reference_image_count') AS INTEGER), 0)
        ELSE 0 END) AS dry_run_total_reference_images
    FROM product_ai_jobs
    WHERE status IN ('done', 'failed')
      AND datetime(COALESCE(completed_at, updated_at, created_at)) >= datetime(?)
      AND datetime(COALESCE(completed_at, updated_at, created_at)) < datetime(?)
  `).bind(fromIso, toIso).first()
  return numberMap(row || {})
}

export function buildProductAiJobMonitorReport(recentRow = {}, baselineRow = {}, options = {}) {
  const alertMultiplier = clampNumber(options.alert_multiplier, DEFAULT_ALERT_MULTIPLIER, 1, 20)
  const recent = numberMap(recentRow)
  const baseline = numberMap(baselineRow)
  const recentTerminalJobs = Number(recent.terminal_jobs || 0)
  const baselineTerminalJobs = Number(baseline.terminal_jobs || 0)
  const recentDryRunRatio = ratioValue(recent.dry_run_rejected_reference_images, recent.dry_run_total_reference_images)
  const baselineDryRunRatio = ratioValue(baseline.dry_run_rejected_reference_images, baseline.dry_run_total_reference_images)

  const failAlerts = FAIL_CODES.map(code => {
    const recentCount = Number(recent[code] || 0)
    const baselineCount = Number(baseline[code] || 0)
    const recentRatio = ratioValue(recentCount, recentTerminalJobs)
    const baselineRatio = ratioValue(baselineCount, baselineTerminalJobs)
    const thresholdRatio = baselineRatio * alertMultiplier
    return {
      metric_code: code,
      recent_count: recentCount,
      baseline_count: baselineCount,
      recent_ratio: recentRatio,
      baseline_ratio: baselineRatio,
      threshold_ratio: thresholdRatio,
      baseline_missing: baselineTerminalJobs <= 0,
      triggered: recentCount > 0 && baselineTerminalJobs > 0 && recentRatio > thresholdRatio
    }
  })

  const allowlistAlert = {
    metric_code: 'allowlist_dry_run_reject_ratio',
    recent_count: Number(recent.dry_run_rejected_reference_images || 0),
    baseline_count: Number(baseline.dry_run_rejected_reference_images || 0),
    recent_ratio: recentDryRunRatio,
    baseline_ratio: baselineDryRunRatio,
    threshold_ratio: baselineDryRunRatio * alertMultiplier,
    baseline_missing: Number(baseline.dry_run_total_reference_images || 0) <= 0,
    triggered: Number(recent.dry_run_rejected_reference_images || 0) > 0
      && Number(baseline.dry_run_total_reference_images || 0) > 0
      && recentDryRunRatio > (baselineDryRunRatio * alertMultiplier)
  }

  return {
    recent: {
      terminal_jobs: recentTerminalJobs,
      done_jobs: Number(recent.done_jobs || 0),
      failed_jobs: Number(recent.failed_jobs || 0),
      by_error_code: Object.fromEntries(FAIL_CODES.map(code => [code, Number(recent[code] || 0)])),
      ratios: Object.fromEntries(FAIL_CODES.map(code => [code, ratioValue(recent[code], recentTerminalJobs)])),
      allowlist_dry_run: {
        jobs_with_summary: Number(recent.dry_run_jobs || 0),
        rejected_reference_images: Number(recent.dry_run_rejected_reference_images || 0),
        total_reference_images: Number(recent.dry_run_total_reference_images || 0),
        rejected_reference_ratio: recentDryRunRatio
      }
    },
    baseline: {
      terminal_jobs: baselineTerminalJobs,
      done_jobs: Number(baseline.done_jobs || 0),
      failed_jobs: Number(baseline.failed_jobs || 0),
      by_error_code: Object.fromEntries(FAIL_CODES.map(code => [code, Number(baseline[code] || 0)])),
      ratios: Object.fromEntries(FAIL_CODES.map(code => [code, ratioValue(baseline[code], baselineTerminalJobs)])),
      allowlist_dry_run: {
        jobs_with_summary: Number(baseline.dry_run_jobs || 0),
        rejected_reference_images: Number(baseline.dry_run_rejected_reference_images || 0),
        total_reference_images: Number(baseline.dry_run_total_reference_images || 0),
        rejected_reference_ratio: baselineDryRunRatio
      }
    },
    alerts: [
      ...failAlerts,
      allowlistAlert
    ]
  }
}

export async function getProductAiJobMonitor(env, options = {}) {
  await ensureProductAiJobSchema(env)
  const windowMinutes = clampNumber(options.window_minutes, DEFAULT_WINDOW_MINUTES, 5, 24 * 60)
  const baselineDays = clampNumber(options.baseline_days, DEFAULT_BASELINE_DAYS, 1, 30)
  const alertMultiplier = clampNumber(options.alert_multiplier, DEFAULT_ALERT_MULTIPLIER, 1, 20)
  const nowIso = new Date().toISOString()
  const recentFrom = isoOffsetMinutes(windowMinutes)
  const baselineFrom = isoOffsetMinutes(baselineDays * 24 * 60)
  const [recentRow, baselineRow] = await Promise.all([
    aggregateWindow(env, recentFrom, nowIso),
    aggregateWindow(env, baselineFrom, recentFrom)
  ])
  return {
    ok: true,
    window: {
      recent_minutes: windowMinutes,
      baseline_days: baselineDays,
      alert_multiplier: alertMultiplier,
      recent_from: cleanText(recentFrom, 80),
      recent_to: cleanText(nowIso, 80),
      baseline_from: cleanText(baselineFrom, 80),
      baseline_to: cleanText(recentFrom, 80),
    },
    ...buildProductAiJobMonitorReport(recentRow, baselineRow, { alert_multiplier: alertMultiplier })
  }
}
