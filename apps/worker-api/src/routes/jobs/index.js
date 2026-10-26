import { findActiveDuplicateJob } from '../../core/orders/job-queue-core.js'
import {
  getQuotaStatus,
  resolveQuotaStatus,
  getJobPriority,
  shouldDeferJobTask,
  createQuotaExceededResponse,
  createQuotaThrottledResponse
} from '../../core/operations/d1-quota-guard.js'

export const OPERATIONAL_TASK_TYPES = Object.freeze(new Set([
  'print_label',
  'retry_label',
  'refresh_label',
  'push_inventory',
  'pull_orders',
  'refresh_status',
  'refresh_tracking',
  'sync_detail',
  'sync_finance',
  'buyer_cancellation_decide',
  'promotion_prices',
  'shopee_seller_detail',
  'shopee_seller_center_detail',
  'tiktok_seller_detail_finance',
  'tiktok_seller_center_detail',
  'don_hang'
]))

export const RETIRED_REPORT_TYPES = Object.freeze(new Set([
  'legacy_report',
  'report',
  'bao_cao',
  'report_backfill',
  'shopee_income_report',
  'doanh_thu',
  'hoa_don',
  'income_report'
]))

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function normalize(value) {
  return cleanText(value).toLowerCase()
}

function hasReportIndicatorValue(val) {
  if (val === null || val === undefined || val === false || val === 0) return false
  const s = cleanText(val)
  if (s === '0' || s.length === 0) return false
  return true
}

function parseJobPayload(value) {
  if (typeof value === 'object' && value) return value
  try {
    return JSON.parse(String(value || ''))
  } catch {
    return {}
  }
}

export function classifyJobTask(body = {}, payload = {}) {
  // 1. Resolve effective payload across parsed body.payload and payload argument
  const parsedBodyPayload = parseJobPayload(body?.payload)
  const passedPayload = (payload && typeof payload === 'object') ? payload : parseJobPayload(payload)
  const effectivePayload = {
    ...parsedBodyPayload,
    ...passedPayload
  }

  // 2. Collect all task and action candidates independently across all supported alias names
  const rawBodyTasks = [body?.task_type, body?.taskType, body?.task]
  const rawPayloadTasks = [effectivePayload.task_type, effectivePayload.taskType, effectivePayload.task]
  const rawBodyActions = [body?.action_type, body?.actionType]
  const rawPayloadActions = [effectivePayload.action_type, effectivePayload.actionType]

  const normalizedBodyTasks = rawBodyTasks.map(normalize).filter(Boolean)
  const normalizedPayloadTasks = rawPayloadTasks.map(normalize).filter(Boolean)
  const normalizedBodyActions = rawBodyActions.map(normalize).filter(Boolean)
  const normalizedPayloadActions = rawPayloadActions.map(normalize).filter(Boolean)

  // 3. FAIL-CLOSED REPORT METADATA GUARDS:
  // Dedicated report type keys across body and payload
  const rawReportTypes = [body?.report_type, body?.reportType, effectivePayload.report_type, effectivePayload.reportType]
  for (const repType of rawReportTypes) {
    if (hasReportIndicatorValue(repType)) {
      return {
        kind: 'retired_report',
        taskType: normalizedBodyTasks[0] || normalizedPayloadTasks[0] || normalize(repType),
        reason: 'explicit_report_type'
      }
    }
  }

  // Dedicated report key indicators across body and payload
  const rawReportKeys = [body?.report_key, body?.reportKey, effectivePayload.report_key, effectivePayload.reportKey]
  for (const repKey of rawReportKeys) {
    if (hasReportIndicatorValue(repKey)) {
      return {
        kind: 'retired_report',
        taskType: normalizedBodyTasks[0] || normalizedPayloadTasks[0] || normalize(repKey),
        reason: 'explicit_report_key'
      }
    }
  }

  // Dedicated report month indicators across body and payload
  const rawReportMonths = [body?.report_month, body?.reportMonth, effectivePayload.report_month, effectivePayload.reportMonth]
  for (const repMonth of rawReportMonths) {
    if (hasReportIndicatorValue(repMonth)) {
      return {
        kind: 'retired_report',
        taskType: normalizedBodyTasks[0] || normalizedPayloadTasks[0] || '',
        reason: 'explicit_report_month'
      }
    }
  }

  // Dedicated report date field indicator (date_field === 'report_date')
  const rawDateFields = [body?.date_field, body?.dateField, effectivePayload.date_field, effectivePayload.dateField]
  for (const dateField of rawDateFields) {
    if (normalize(dateField) === 'report_date') {
      return {
        kind: 'retired_report',
        taskType: normalizedBodyTasks[0] || normalizedPayloadTasks[0] || '',
        reason: 'report_date_field'
      }
    }
  }

  // Dedicated report time mode indicator (time_mode === 'month')
  const rawTimeModes = [body?.time_mode, body?.timeMode, effectivePayload.time_mode, effectivePayload.timeMode]
  for (const timeMode of rawTimeModes) {
    if (normalize(timeMode) === 'month') {
      return {
        kind: 'retired_report',
        taskType: normalizedBodyTasks[0] || normalizedPayloadTasks[0] || '',
        reason: 'report_time_mode'
      }
    }
  }

  // 4. RETIRED REPORT TASK/ACTION TYPES CHECK:
  // If ANY declared task or action matches retired report types
  const allDeclaredCandidates = [
    ...normalizedBodyTasks,
    ...normalizedPayloadTasks,
    ...normalizedBodyActions,
    ...normalizedPayloadActions
  ]

  for (const item of allDeclaredCandidates) {
    if (RETIRED_REPORT_TYPES.has(item)) {
      return { kind: 'retired_report', taskType: item, actionType: item, reason: 'explicit_retired_task_type' }
    }
  }

  // 5. CHECK FOR 'all' (AMBIGUOUS):
  // If any task candidate is explicitly 'all'
  const hasAllTask = normalizedBodyTasks.includes('all') || normalizedPayloadTasks.includes('all')
  if (hasAllTask) {
    // If 'all' is accompanied by month or year according to legacy report contract
    if (body?.month || effectivePayload.month || body?.year || effectivePayload.year) {
      return { kind: 'retired_report', taskType: 'all', reason: 'legacy_report_month_queue' }
    }
    return { kind: 'ambiguous', taskType: 'all', reason: 'ambiguous_all_task' }
  }

  // Helper to map numeric codes like '3' to 'promotion_prices'
  const mapCanonical = (val) => (val === '3' ? 'promotion_prices' : val)

  const declaredTasks = new Set([...normalizedBodyTasks, ...normalizedPayloadTasks].map(mapCanonical))
  const declaredActions = new Set([...normalizedBodyActions, ...normalizedPayloadActions].map(mapCanonical))

  // 6. CHECK FOR CONFLICTING CANDIDATES:
  // If multiple distinct tasks are declared (e.g. task_type: 'pull_orders', taskType: 'sync_finance')
  if (declaredTasks.size > 1) {
    return { kind: 'ambiguous', taskType: [...declaredTasks].join(','), reason: 'conflicting_tasks' }
  }
  // If multiple distinct actions are declared
  if (declaredActions.size > 1) {
    return { kind: 'ambiguous', actionType: [...declaredActions].join(','), reason: 'conflicting_actions' }
  }

  const primaryTask = [...declaredTasks][0] || ''
  const primaryAction = [...declaredActions][0] || ''

  // If both a task and an action are declared, they must match!
  if (primaryTask && primaryAction && primaryTask !== primaryAction) {
    return { kind: 'ambiguous', taskType: primaryTask, actionType: primaryAction, reason: 'conflicting_task_and_action' }
  }

  const resolvedOp = primaryTask || primaryAction

  // If NO task and NO action was provided anywhere:
  if (!resolvedOp) {
    // If month/year was provided without ANY operational task/action -> legacy month report queue
    if (body?.month || effectivePayload.month || body?.year || effectivePayload.year) {
      return { kind: 'retired_report', taskType: '', actionType: '', reason: 'legacy_report_month_queue_empty_task' }
    }
    return { kind: 'ambiguous', taskType: '', actionType: '', reason: 'missing_task_type' }
  }

  // 7. CHECK OPERATIONAL ALLOWLIST:
  if (OPERATIONAL_TASK_TYPES.has(resolvedOp)) {
    return {
      kind: 'operational',
      operationalTask: resolvedOp,
      taskType: resolvedOp,
      actionType: resolvedOp
    }
  }

  // 8. UNKNOWN / UNSUPPORTED TASK TYPE:
  return {
    kind: 'unsupported',
    taskType: resolvedOp,
    actionType: resolvedOp,
    reason: 'unknown_task_type'
  }
}

export async function createJob(req, env, cors) {
  const body = await req.json()
  const payload = parseJobPayload(body.payload)

  const classification = classifyJobTask(body, payload)

  if (classification.kind === 'retired_report') {
    return Response.json({
      status: "error",
      code: "report_download_retired_to_s2a",
      error: "Tính năng tải báo cáo sàn (tự động và thủ công) đã được chuyển hẳn sang dự án S2A. ShopHuyVan không còn tạo job tải báo cáo."
    }, { status: 410, headers: cors })
  }

  if (classification.kind === 'ambiguous' || classification.kind === 'unsupported') {
    const isAmbiguous = classification.kind === 'ambiguous'
    return Response.json({
      status: "error",
      code: isAmbiguous ? "ambiguous_task_type" : "unsupported_task_type",
      error: isAmbiguous
        ? "Loại tác vụ không hợp lệ hoặc chứa thông số mâu thuẫn. Vui lòng chỉ định rõ task_type vận hành (ví dụ: print_label, sync_finance, pull_orders)."
        : `Tác vụ '${classification.taskType || classification.actionType || 'unknown'}' không được hỗ trợ trong hệ thống ShopHuyVan OMS.`
    }, { status: 400, headers: cors })
  }

  const effectiveTaskType = classification.operationalTask
  const effectiveActionType = classification.operationalTask

  // D1 Quota Guard check for background job creation
  const quotaStatus = await resolveQuotaStatus(env)
  const jobPriority = getJobPriority(effectiveTaskType)
  // Option B: while quota telemetry is UNKNOWN, defer only nonessential
  // background job types (promotion_prices). Orders, labels and finance
  // job creation are never deferred on a guess.
  if (shouldDeferJobTask(quotaStatus, effectiveTaskType)) {
    return createQuotaThrottledResponse(cors, effectiveTaskType, {
      level: quotaStatus.level,
      priority: jobPriority,
      message: `D1 quota telemetry UNKNOWN. Nonessential background job '${effectiveTaskType}' deferred (Option B) to protect orders, labels and finance.`,
      quotaStatus
    })
  }
  if (!quotaStatus.canExecute(jobPriority)) {
    if (quotaStatus.level === 'EXCEEDED') {
      return createQuotaExceededResponse(cors, `D1 Quota Exceeded (100%). Background job '${effectiveTaskType}' rejected.`, quotaStatus)
    }
    return createQuotaThrottledResponse(cors, effectiveTaskType, {
      level: quotaStatus.level,
      priority: jobPriority,
      message: `D1 Quota at ${quotaStatus.level} level. Background job '${effectiveTaskType}' deferred to protect live OMS traffic.`,
      quotaStatus
    })
  }

  const dbPayload = {
    ...payload,
    task_type: effectiveTaskType,
    action_type: effectiveActionType
  }

  const duplicate = await findActiveDuplicateJob(env, {
    platform: body.platform || payload.platform,
    shop: body.shop_name || payload.shop,
    taskType: effectiveTaskType,
    actionType: effectiveActionType,
    fromDate: body.from_date || payload.from,
    toDate: body.to_date || payload.to,
    payload: dbPayload
  })
  if (duplicate) {
    return Response.json({
      status: "ok",
      id: duplicate.id,
      deduped: true,
      existing_status: duplicate.status
    }, { headers: cors })
  }

  const result = await env.DB.prepare(`
    INSERT INTO jobs (user_id, shop_name, platform, month, year, status, scheduled_at, task_type, from_date, to_date, payload)
    VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
  `).bind(
    body.user_id || 'admin',
    body.shop_name || 'ALL',
    body.platform || 'ALL',
    body.month || new Date().getMonth() + 1,
    body.year || new Date().getFullYear(),
    body.scheduled_at || null,
    effectiveTaskType,
    body.from_date || null,
    body.to_date || null,
    JSON.stringify(dbPayload)
  ).run()

  const jobId = result?.meta?.last_row_id || result?.lastRowId || result?.lastRowID || null

  return Response.json({ status: "ok", id: jobId }, { headers: cors })
}

async function markTimedOutJobs(env) {
  await env.DB.prepare(`
    UPDATE jobs
    SET status = 'runner_timeout',
        log_text = COALESCE(NULLIF(log_text, ''), 'runner_timeout: job queued/running qua thoi gian cho runner hoan tat'),
        completed_at = datetime('now')
    WHERE status IN ('pending','queued','picked','browser_launch_requested','browser_launched','login_checking','running','processing')
      AND datetime(COALESCE(started_at, created_at)) <= datetime('now', '-120 minutes')
  `).run()
}

function readJobIds(value) {
  return String(value || '')
    .split(',')
    .map(item => item.trim())
    .filter(item => /^\d+$/.test(item))
    .slice(0, 50)
}

export async function getJobs(req, env, cors) {
  const url = new URL(req.url)
  const mode = url.searchParams.get("mode")
  const ids = readJobIds(url.searchParams.get("ids"))
  await markTimedOutJobs(env)

  if (ids.length) {
    const placeholders = ids.map(() => '?').join(',')
    const { results } = await env.DB.prepare(`
      SELECT * FROM jobs
      WHERE id IN (${placeholders})
      ORDER BY id ASC
    `).bind(...ids).all()
    return Response.json(results, { headers: cors })
  }

  if (mode === "monitor") {
    const monitorLimit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 1), 100)
    const { results } = await env.DB.prepare(`
      SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?
    `).bind(monitorLimit).all()
    return Response.json(results, { headers: cors })
  }

  const { results } = await env.DB.prepare(`
    SELECT * FROM jobs
    WHERE status IN ('pending', 'queued')
      AND (scheduled_at IS NULL OR scheduled_at = '' OR datetime(scheduled_at) <= datetime('now', '+7 hours'))
    ORDER BY created_at ASC
  `).all()

  return Response.json(results, { headers: cors })
}

export async function updateJob(req, env, cors, id) {
  const body = await req.json()
  const logText = body.log_text || body.error || body.message || null

  await env.DB.prepare(`
    UPDATE jobs SET
      status       = ?,
      file_url     = ?,
      log_text     = ?,
      completed_at = CASE WHEN ? IN ('completed','completed_no_change','failed','runner_timeout','runner_requires_login') THEN datetime('now') ELSE completed_at END,
      started_at   = CASE WHEN ? IN ('picked','browser_launch_requested','browser_launched','login_checking','running','processing') THEN COALESCE(started_at, datetime('now')) ELSE started_at END
    WHERE id = ?
  `).bind(
    body.status,
    body.file_url || null,
    logText,
    body.status,
    body.status,
    id
  ).run()

  return Response.json({ status: "ok" }, { headers: cors })
}

export async function deleteJob(req, env, cors, id) {
  await env.DB.prepare(`DELETE FROM jobs WHERE id = ?`).bind(id).run()
  return Response.json({ status: "ok" }, { headers: cors })
}
