import { runD1RetentionMaintenance } from '../../core/operations/d1-retention-core.js'
import { buildD1CapacityReport } from '../../core/operations/d1-capacity-monitor.js'
import { buildR2UsageReport, runR2RetentionMaintenance } from '../../core/operations/r2-storage-maintenance-core.js'
import { runLightweightBackup } from '../../core/operations/lightweight-backup-core.js'
import { describeArchiveBindings } from '../../core/operations/archive-resource-bindings.js'
import { resolveAdsDatabase } from '../../core/ads/ads-database-core.js'
import { requireOperationsDatabase } from '../../core/operations/operations-database-core.js'

function json(data, cors, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      ...cors,
      'Cache-Control': 'no-store'
    }
  })
}

function cleanText(value) {
  return String(value || '').replace(/\u00a0/g, ' ').trim()
}

function bearerToken(request) {
  const auth = cleanText(request.headers.get('Authorization'))
  const match = auth.match(/^Bearer\s+(.+)$/i)
  return match ? cleanText(match[1]) : ''
}

function constantTimeEqual(left, right) {
  const a = cleanText(left)
  const b = cleanText(right)
  let diff = a.length === b.length ? 0 : 1
  const max = Math.max(a.length, b.length)
  for (let i = 0; i < max; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  }
  return diff === 0
}

function maintenanceToken(request) {
  return cleanText(request.headers.get('X-Maintenance-Token')) ||
    cleanText(request.headers.get('X-API-Key')) ||
    bearerToken(request)
}

async function authFromRequest(request, env, getAdminUserFromRequest) {
  const user = getAdminUserFromRequest
    ? await getAdminUserFromRequest(request, env).catch(() => null)
    : null
  if (user?.role === 'admin') {
    return {
      ok: true,
      actor: { type: 'user', id: user.username || user.id || 'admin_user' }
    }
  }

  const configuredToken = cleanText(env.D1_RETENTION_RUN_TOKEN)
  const providedToken = maintenanceToken(request)
  if (configuredToken && providedToken && constantTimeEqual(providedToken, configuredToken)) {
    return {
      ok: true,
      actor: { type: 'service', id: request.headers.get('x-shv-actor') || 'maintenance_runner' }
    }
  }

  return {
    ok: false,
    status: providedToken ? 403 : 401,
    error: providedToken ? 'maintenance_auth_forbidden' : 'maintenance_auth_required'
  }
}

function parseRequestedNow(value) {
  if (!cleanText(value)) return new Date()
  const requested = new Date(value)
  return Number.isNaN(requested.getTime()) ? null : requested
}

function positiveInt(value) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

function firstClean(...values) {
  for (const value of values) {
    const text = cleanText(value)
    if (text) return text
  }
  return ''
}

function bangkokDateString(date = new Date()) {
  const shifted = new Date(date.getTime() + (7 * 60 * 60 * 1000))
  return shifted.toISOString().slice(0, 10)
}

function subtractDays(dateString, days) {
  const utcDate = new Date(`${dateString}T00:00:00Z`)
  utcDate.setUTCDate(utcDate.getUTCDate() - days)
  return utcDate.toISOString().slice(0, 10)
}

async function retentionStatus(env, now) {
  const adsDb = resolveAdsDatabase(env)
  const operationsDb = requireOperationsDatabase(env)
  const adsCutoffDate = subtractDays(bangkokDateString(now), 45)
  const adsHourlyCutoffDate = subtractDays(bangkokDateString(now), 30)
  const webhookCutoffDate = subtractDays(bangkokDateString(now), 21)
  const historyCutoffDate = subtractDays(bangkokDateString(now), 90)
  const analyticsCutoffDate = subtractDays(bangkokDateString(now), 90)
  const jobHistoryCutoffDate = subtractDays(bangkokDateString(now), 14)
  const pushQueueCutoffDate = subtractDays(bangkokDateString(now), 14)
  const ads = await adsDb.prepare(`
    SELECT COUNT(*) AS total_rows,
           SUM(LENGTH(COALESCE(raw_data, ''))) AS raw_bytes_total,
           SUM(CASE
             WHEN snapshot_date <> ''
               AND date(snapshot_date) < date(?)
               AND COALESCE(raw_data, '') NOT IN ('', '{}')
             THEN 1 ELSE 0 END) AS old_rows,
           SUM(CASE
             WHEN snapshot_date <> ''
               AND date(snapshot_date) < date(?)
               AND COALESCE(raw_data, '') NOT IN ('', '{}')
             THEN LENGTH(raw_data) ELSE 0 END) AS old_raw_bytes
    FROM marketplace_ads_campaign_snapshots
  `).bind(adsCutoffDate, adsCutoffDate).first()
  const adsHourly = await adsDb.prepare(`
    SELECT COUNT(*) AS total_rows,
           SUM(LENGTH(COALESCE(raw_data, ''))) AS raw_bytes_total,
           SUM(CASE
             WHEN snapshot_date <> ''
               AND date(snapshot_date) < date(?)
               AND COALESCE(raw_data, '') NOT IN ('', '{}')
             THEN 1 ELSE 0 END) AS old_rows,
           SUM(CASE
             WHEN snapshot_date <> ''
               AND date(snapshot_date) < date(?)
               AND COALESCE(raw_data, '') NOT IN ('', '{}')
             THEN LENGTH(raw_data) ELSE 0 END) AS old_raw_bytes
    FROM marketplace_ads_hourly_snapshots
  `).bind(adsHourlyCutoffDate, adsHourlyCutoffDate).first()
  const webhook = await operationsDb.prepare(`
    SELECT COUNT(*) AS old_rows
    FROM marketplace_webhook_events
    WHERE processed_at <> ''
      AND date(processed_at) < date(?)
  `).bind(webhookCutoffDate).first()
  const pushQueue = await env.DB.prepare(`
    SELECT COUNT(*) AS total_rows,
           SUM(
             LENGTH(COALESCE(payload, '')) +
             LENGTH(COALESCE(result, '')) +
             LENGTH(COALESCE(last_error, ''))
           ) AS payload_bytes_total,
           SUM(CASE
             WHEN COALESCE(NULLIF(processed_at, ''), NULLIF(updated_at, ''), created_at) <> ''
               AND date(COALESCE(NULLIF(processed_at, ''), NULLIF(updated_at, ''), created_at)) < date(?)
               AND status IN ('done', 'log_only', 'skipped')
             THEN 1 ELSE 0 END) AS old_terminal_rows,
           SUM(CASE
             WHEN COALESCE(NULLIF(processed_at, ''), NULLIF(updated_at, ''), created_at) <> ''
               AND date(COALESCE(NULLIF(processed_at, ''), NULLIF(updated_at, ''), created_at)) < date(?)
               AND status IN ('done', 'log_only', 'skipped')
             THEN (
               LENGTH(COALESCE(payload, '')) +
               LENGTH(COALESCE(result, '')) +
               LENGTH(COALESCE(last_error, ''))
             ) ELSE 0 END) AS old_terminal_bytes
    FROM marketplace_push_sync_queue
  `).bind(pushQueueCutoffDate, pushQueueCutoffDate).first()
  const adsActionLogs = await adsDb.prepare(`
    SELECT COUNT(*) AS total_rows,
           SUM(
             LENGTH(COALESCE(before_payload, '')) +
             LENGTH(COALESCE(proposed_payload, '')) +
             LENGTH(COALESCE(write_payload, '')) +
             LENGTH(COALESCE(response_payload, '')) +
             LENGTH(COALESCE(readback_payload, '')) +
             LENGTH(COALESCE(user_facing_result, '')) +
             LENGTH(COALESCE(error_message, ''))
           ) AS payload_bytes_total,
           SUM(CASE
             WHEN created_at <> ''
               AND date(created_at) < date(?)
             THEN 1 ELSE 0 END) AS old_rows,
           SUM(CASE
             WHEN created_at <> ''
               AND date(created_at) < date(?)
             THEN (
               LENGTH(COALESCE(before_payload, '')) +
               LENGTH(COALESCE(proposed_payload, '')) +
               LENGTH(COALESCE(write_payload, '')) +
               LENGTH(COALESCE(response_payload, '')) +
               LENGTH(COALESCE(readback_payload, '')) +
               LENGTH(COALESCE(user_facing_result, '')) +
               LENGTH(COALESCE(error_message, ''))
             ) ELSE 0 END) AS old_payload_bytes
    FROM ads_action_logs
  `).bind(historyCutoffDate, historyCutoffDate).first()
  const orderFeeDetails = await env.DB.prepare(`
    SELECT COUNT(*) AS total_rows,
           SUM(LENGTH(COALESCE(raw_data, ''))) AS raw_bytes_total,
           SUM(CASE
             WHEN updated_at <> ''
               AND date(updated_at) < date(?)
             THEN 1 ELSE 0 END) AS old_rows,
           SUM(CASE
             WHEN updated_at <> ''
               AND date(updated_at) < date(?)
             THEN LENGTH(COALESCE(raw_data, '')) ELSE 0 END) AS old_raw_bytes
    FROM order_fee_details
  `).bind(historyCutoffDate, historyCutoffDate).first()
  const orderAnalytics = await env.DB.prepare(`
    SELECT COUNT(*) AS total_rows,
           SUM(LENGTH(COALESCE(source_json, ''))) AS source_json_bytes_total,
           SUM(CASE
             WHEN computed_at <> ''
               AND date(computed_at) < date(?)
               AND COALESCE(source_json, '') NOT LIKE '%"payload_compacted":true%'
             THEN 1 ELSE 0 END) AS old_rows,
           SUM(CASE
             WHEN computed_at <> ''
               AND date(computed_at) < date(?)
               AND COALESCE(source_json, '') NOT LIKE '%"payload_compacted":true%'
             THEN LENGTH(COALESCE(source_json, '')) ELSE 0 END) AS old_source_json_bytes
    FROM order_analytics
  `).bind(analyticsCutoffDate, analyticsCutoffDate).first()
  const jobHistory = await env.DB.prepare(`
    SELECT COUNT(*) AS total_rows,
           SUM(LENGTH(COALESCE(payload, '')) + LENGTH(COALESCE(log_text, ''))) AS payload_bytes_total,
           SUM(CASE
             WHEN created_at <> ''
               AND date(created_at) < date(?)
               AND status IN ('completed', 'completed_no_change', 'failed', 'runner_timeout', 'runner_requires_login')
               AND COALESCE(payload, '') NOT LIKE '%"payload_compacted":true%'
             THEN 1 ELSE 0 END) AS old_rows,
           SUM(CASE
             WHEN created_at <> ''
               AND date(created_at) < date(?)
               AND status IN ('completed', 'completed_no_change', 'failed', 'runner_timeout', 'runner_requires_login')
               AND COALESCE(payload, '') NOT LIKE '%"payload_compacted":true%'
             THEN LENGTH(COALESCE(payload, '')) + LENGTH(COALESCE(log_text, '')) ELSE 0 END) AS old_payload_bytes
    FROM jobs
  `).bind(jobHistoryCutoffDate, jobHistoryCutoffDate).first()
  const archiveQuery = async (database, binding) => {
    if (!database) return []
    const result = await database.prepare(`
      SELECT table_name, action_type, COUNT(*) AS archive_objects,
             SUM(row_count) AS row_count_total,
             SUM(approx_bytes) AS approx_bytes_total
      FROM d1_retention_archive_objects
      GROUP BY table_name, action_type
      ORDER BY table_name, action_type
    `).all()
    return (result.results || []).map(row => ({ ...row, database_binding: binding }))
  }
  const primaryArchives = await archiveQuery(env.DB, 'DB')
  const logArchives = env.LOG_DB && env.LOG_DB !== env.DB
    ? await archiveQuery(env.LOG_DB, 'LOG_DB')
    : []
  return {
    ok: true,
    now: now.toISOString(),
    cutoffs: {
      ads_raw_before: adsCutoffDate,
      ads_hourly_raw_before: adsHourlyCutoffDate,
      webhook_before: webhookCutoffDate,
      history_before: historyCutoffDate,
      order_analytics_before: analyticsCutoffDate,
      job_history_before: jobHistoryCutoffDate,
      push_queue_before: pushQueueCutoffDate
    },
    ads_snapshots: ads || {},
    ads_hourly_snapshots: adsHourly || {},
    webhook_events: webhook || {},
    push_queue: pushQueue || {},
    ads_action_logs: adsActionLogs || {},
    order_fee_details: orderFeeDetails || {},
    order_analytics: orderAnalytics || {},
    job_history: jobHistory || {},
    archives: [...primaryArchives, ...logArchives],
    archive_bindings: describeArchiveBindings(env)
  }
}

async function storageStatus(env) {
  return buildR2UsageReport(env)
}

function d1CapacityInputFromRequest(url, env) {
  const explicitSize = firstClean(
    url.searchParams.get('size_bytes'),
    url.searchParams.get('size'),
    url.searchParams.get('size_mb') ? `${url.searchParams.get('size_mb')}mb` : '',
    url.searchParams.get('size_gb') ? `${url.searchParams.get('size_gb')}gb` : ''
  )
  const envSize = firstClean(env.D1_DATABASE_SIZE_BYTES, env.D1_SIZE_BYTES)
  return {
    size_bytes: explicitSize || envSize,
    source: explicitSize
      ? 'query'
      : (envSize ? firstClean(env.D1_DATABASE_SIZE_SOURCE, env.D1_SIZE_SOURCE, 'env') : 'missing'),
    plan: firstClean(url.searchParams.get('plan'), env.D1_CAPACITY_PLAN, env.D1_PLAN),
    limit_bytes: firstClean(url.searchParams.get('limit_bytes'), env.D1_CAPACITY_LIMIT_BYTES),
    warning_ratio: firstClean(url.searchParams.get('warning_ratio'), env.D1_CAPACITY_WARN_RATIO, env.D1_CAPACITY_WARN_PCT),
    critical_ratio: firstClean(url.searchParams.get('critical_ratio'), env.D1_CAPACITY_CRITICAL_RATIO, env.D1_CAPACITY_CRITICAL_PCT),
    blocked_ratio: firstClean(url.searchParams.get('blocked_ratio'), env.D1_CAPACITY_BLOCKED_RATIO, env.D1_CAPACITY_BLOCKED_PCT)
  }
}

export async function handleMaintenance(request, env, cors, getAdminUserFromRequest) {
  const url = new URL(request.url)
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors })
  const knownPaths = new Set([
    '/api/maintenance/d1-retention',
    '/api/maintenance/d1-capacity-status',
    '/api/maintenance/d1-retention-status',
    '/api/maintenance/lightweight-backup',
    '/api/maintenance/r2-retention',
    '/api/maintenance/r2-usage-status'
  ])
  if (!knownPaths.has(url.pathname)) {
    return json({ ok: false, error: 'not_found' }, cors, 404)
  }

  const auth = await authFromRequest(request, env, getAdminUserFromRequest)
  if (!auth.ok) return json({ ok: false, error: auth.error }, cors, auth.status)

  if (url.pathname === '/api/maintenance/d1-retention-status') {
    if (request.method !== 'GET') {
      return json({ ok: false, error: 'method_not_allowed' }, cors, 405)
    }
    const requestedNow = parseRequestedNow(url.searchParams.get('now'))
    if (!requestedNow) {
      return json({ ok: false, error: 'invalid_now' }, cors, 400)
    }
    return json(await retentionStatus(env, requestedNow), cors)
  }

  if (url.pathname === '/api/maintenance/d1-capacity-status') {
    if (request.method !== 'GET') {
      return json({ ok: false, error: 'method_not_allowed' }, cors, 405)
    }
    return json(buildD1CapacityReport(d1CapacityInputFromRequest(url, env)), cors)
  }

  if (url.pathname === '/api/maintenance/r2-usage-status') {
    if (request.method !== 'GET') {
      return json({ ok: false, error: 'method_not_allowed' }, cors, 405)
    }
    return json(await storageStatus(env), cors)
  }

  if (request.method !== 'POST') {
    return json({ ok: false, error: 'method_not_allowed' }, cors, 405)
  }

  const body = await request.json().catch(() => ({}))
  const requestedNow = parseRequestedNow(body.now)
  if (!requestedNow) {
    return json({ ok: false, error: 'invalid_now' }, cors, 400)
  }

  const webhookMaxBatches = positiveInt(body.webhook_max_batches)
  const adsRetentionDays = positiveInt(body.ads_retention_days)
  const adsMaxBatches = positiveInt(body.ads_max_batches)
  const webhookBatchSize = positiveInt(body.webhook_batch_size)
  const adsBatchSize = positiveInt(body.ads_batch_size)
  const webhookDryRun = body.webhook_dry_run === true
  const adsDryRun = body.ads_dry_run === true
  const adsHourlyRetentionDays = positiveInt(body.ads_hourly_retention_days)
  const adsHourlyMaxBatches = positiveInt(body.ads_hourly_max_batches)
  const adsHourlyBatchSize = positiveInt(body.ads_hourly_batch_size)
  const adsHourlyDryRun = body.ads_hourly_dry_run === true
  const tiktokFinanceRetentionDays = positiveInt(body.tiktok_finance_retention_days)
  const tiktokFinanceMaxBatches = positiveInt(body.tiktok_finance_max_batches)
  const tiktokFinanceBatchSize = positiveInt(body.tiktok_finance_batch_size)
  const tiktokFinanceDryRun = body.tiktok_finance_dry_run === true
  const adsActionLogsRetentionDays = positiveInt(body.ads_action_logs_retention_days)
  const adsActionLogsMaxBatches = positiveInt(body.ads_action_logs_max_batches)
  const adsActionLogsBatchSize = positiveInt(body.ads_action_logs_batch_size)
  const adsActionLogsDryRun = body.ads_action_logs_dry_run === true
  const orderAnalyticsRetentionDays = positiveInt(body.order_analytics_retention_days)
  const orderAnalyticsMaxBatches = positiveInt(body.order_analytics_max_batches)
  const orderAnalyticsBatchSize = positiveInt(body.order_analytics_batch_size)
  const orderAnalyticsDryRun = body.order_analytics_dry_run === true
  const jobHistoryRetentionDays = positiveInt(body.job_history_retention_days)
  const jobHistoryMaxBatches = positiveInt(body.job_history_max_batches)
  const jobHistoryBatchSize = positiveInt(body.job_history_batch_size)
  const jobHistoryDryRun = body.job_history_dry_run === true
  const pushQueueRetentionDays = positiveInt(body.push_queue_retention_days)
  const pushQueueMaxBatches = positiveInt(body.push_queue_max_batches)
  const pushQueueBatchSize = positiveInt(body.push_queue_batch_size)
  const pushQueueDryRun = body.push_queue_dry_run === true
  const fullDbRetentionDays = positiveInt(body.full_db_retention_days)
  const fullDbMinKeep = positiveInt(body.full_db_min_keep)
  const archiveRetentionDays = positiveInt(body.archive_retention_days)
  const backupRetentionDays = positiveInt(body.backup_retention_days)
  const backupMinKeep = positiveInt(body.backup_min_keep)
  const hasExplicitD1Lane = Boolean(
    webhookMaxBatches || webhookBatchSize || webhookDryRun ||
    adsRetentionDays || adsMaxBatches || adsBatchSize || adsDryRun ||
    adsHourlyRetentionDays || adsHourlyMaxBatches || adsHourlyBatchSize || adsHourlyDryRun ||
    tiktokFinanceRetentionDays || tiktokFinanceMaxBatches || tiktokFinanceBatchSize || tiktokFinanceDryRun ||
    adsActionLogsRetentionDays || adsActionLogsMaxBatches || adsActionLogsBatchSize || adsActionLogsDryRun ||
    orderAnalyticsRetentionDays || orderAnalyticsMaxBatches || orderAnalyticsBatchSize || orderAnalyticsDryRun ||
    jobHistoryRetentionDays || jobHistoryMaxBatches || jobHistoryBatchSize || jobHistoryDryRun ||
    pushQueueRetentionDays || pushQueueMaxBatches || pushQueueBatchSize || pushQueueDryRun
  )

  if (url.pathname === '/api/maintenance/lightweight-backup') {
    try {
      const backup = await runLightweightBackup(env, {
        now: requestedNow,
        source: cleanText(body.source) || auth.actor?.id || 'maintenance_runner'
      })
      return json({
        ok: true,
        actor: auth.actor,
        backup,
        requested_now: requestedNow.toISOString()
      }, cors)
    } catch (error) {
      return json({
        ok: false,
        error: 'lightweight_backup_failed',
        message: error?.message || String(error)
      }, cors, 500)
    }
  }

  if (url.pathname === '/api/maintenance/r2-retention') {
    try {
      const retention = await runR2RetentionMaintenance(env, {
        now: requestedNow,
        full_db: (fullDbRetentionDays || fullDbMinKeep)
          ? {
              retention_days: fullDbRetentionDays,
              min_keep: fullDbMinKeep
            }
          : undefined,
        archives: archiveRetentionDays
          ? { retention_days: archiveRetentionDays }
          : undefined,
        backups: (backupRetentionDays || backupMinKeep)
          ? {
              retention_days: backupRetentionDays,
              min_keep: backupMinKeep
            }
          : undefined
      })
      return json({
        ok: true,
        actor: auth.actor,
        retention,
        requested_now: requestedNow.toISOString(),
        requested_limits: {
          full_db_retention_days: fullDbRetentionDays,
          full_db_min_keep: fullDbMinKeep,
          archive_retention_days: archiveRetentionDays,
          backup_retention_days: backupRetentionDays,
          backup_min_keep: backupMinKeep
        }
      }, cors)
    } catch (error) {
      return json({
        ok: false,
        error: 'r2_retention_run_failed',
        message: error?.message || String(error)
      }, cors, 500)
    }
  }

  try {
    const retention = await runD1RetentionMaintenance(env, {
      now: requestedNow,
      default_lanes: !hasExplicitD1Lane,
      webhook: (webhookMaxBatches || webhookBatchSize || webhookDryRun)
        ? { max_batches: webhookMaxBatches, batch_size: webhookBatchSize, dry_run: webhookDryRun }
        : undefined,
      push_queue: (pushQueueRetentionDays || pushQueueMaxBatches || pushQueueBatchSize || pushQueueDryRun)
        ? {
            retention_days: pushQueueRetentionDays,
            max_batches: pushQueueMaxBatches,
            batch_size: pushQueueBatchSize,
            dry_run: pushQueueDryRun
          }
        : undefined,
      ads_snapshots: (adsRetentionDays || adsMaxBatches || adsBatchSize || adsDryRun)
        ? {
            retention_days: adsRetentionDays,
            max_batches: adsMaxBatches,
            batch_size: adsBatchSize,
            dry_run: adsDryRun
          }
        : undefined,
      ads_hourly_snapshots: (adsHourlyRetentionDays || adsHourlyMaxBatches || adsHourlyBatchSize || adsHourlyDryRun)
        ? {
            retention_days: adsHourlyRetentionDays,
            max_batches: adsHourlyMaxBatches,
            batch_size: adsHourlyBatchSize,
            dry_run: adsHourlyDryRun
          }
        : undefined,
      ads_action_logs: (adsActionLogsRetentionDays || adsActionLogsMaxBatches || adsActionLogsBatchSize || adsActionLogsDryRun)
        ? {
            retention_days: adsActionLogsRetentionDays,
            max_batches: adsActionLogsMaxBatches,
            batch_size: adsActionLogsBatchSize,
            dry_run: adsActionLogsDryRun
          }
        : undefined,
      job_history: (jobHistoryRetentionDays || jobHistoryMaxBatches || jobHistoryBatchSize || jobHistoryDryRun)
        ? {
            retention_days: jobHistoryRetentionDays,
            max_batches: jobHistoryMaxBatches,
            batch_size: jobHistoryBatchSize,
            dry_run: jobHistoryDryRun
          }
        : undefined,
      order_analytics: (orderAnalyticsRetentionDays || orderAnalyticsMaxBatches || orderAnalyticsBatchSize || orderAnalyticsDryRun)
        ? {
            retention_days: orderAnalyticsRetentionDays,
            max_batches: orderAnalyticsMaxBatches,
            batch_size: orderAnalyticsBatchSize,
            dry_run: orderAnalyticsDryRun
          }
        : undefined,
      tiktok_finance: (tiktokFinanceRetentionDays || tiktokFinanceMaxBatches || tiktokFinanceBatchSize || tiktokFinanceDryRun)
        ? {
            retention_days: tiktokFinanceRetentionDays,
            max_batches: tiktokFinanceMaxBatches,
            batch_size: tiktokFinanceBatchSize,
            dry_run: tiktokFinanceDryRun
          }
        : undefined
    })
    return json({
      ok: true,
      actor: auth.actor,
      retention,
      requested_now: requestedNow.toISOString(),
      requested_limits: {
        webhook_max_batches: webhookMaxBatches,
        ads_retention_days: adsRetentionDays,
        ads_max_batches: adsMaxBatches,
        webhook_batch_size: webhookBatchSize,
        ads_batch_size: adsBatchSize,
        webhook_dry_run: webhookDryRun,
        ads_dry_run: adsDryRun,
        ads_hourly_retention_days: adsHourlyRetentionDays,
        ads_hourly_max_batches: adsHourlyMaxBatches,
        ads_hourly_batch_size: adsHourlyBatchSize,
        ads_hourly_dry_run: adsHourlyDryRun,
        ads_action_logs_retention_days: adsActionLogsRetentionDays,
        ads_action_logs_max_batches: adsActionLogsMaxBatches,
        ads_action_logs_batch_size: adsActionLogsBatchSize,
        ads_action_logs_dry_run: adsActionLogsDryRun,
        order_analytics_retention_days: orderAnalyticsRetentionDays,
        order_analytics_max_batches: orderAnalyticsMaxBatches,
        order_analytics_batch_size: orderAnalyticsBatchSize,
        order_analytics_dry_run: orderAnalyticsDryRun,
        tiktok_finance_retention_days: tiktokFinanceRetentionDays,
        tiktok_finance_max_batches: tiktokFinanceMaxBatches,
        tiktok_finance_batch_size: tiktokFinanceBatchSize,
        tiktok_finance_dry_run: tiktokFinanceDryRun,
        job_history_retention_days: jobHistoryRetentionDays,
        job_history_max_batches: jobHistoryMaxBatches,
        job_history_batch_size: jobHistoryBatchSize,
        job_history_dry_run: jobHistoryDryRun,
        push_queue_retention_days: pushQueueRetentionDays,
        push_queue_max_batches: pushQueueMaxBatches,
        push_queue_batch_size: pushQueueBatchSize,
        push_queue_dry_run: pushQueueDryRun,
        full_db_retention_days: fullDbRetentionDays,
        full_db_min_keep: fullDbMinKeep,
        archive_retention_days: archiveRetentionDays,
        backup_retention_days: backupRetentionDays,
        backup_min_keep: backupMinKeep
      }
    }, cors)
  } catch (error) {
    return json({
      ok: false,
      error: 'retention_run_failed',
      message: error?.message || String(error)
    }, cors, 500)
  }
}
