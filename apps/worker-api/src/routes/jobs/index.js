import { findActiveDuplicateJob } from '../../core/orders/job-queue-core.js'

function parseJobPayload(value) {
  if (typeof value === 'object' && value) return value
  try {
    return JSON.parse(String(value || ''))
  } catch {
    return {}
  }
}

export async function createJob(req, env, cors) {
  const body = await req.json()
  const payload = parseJobPayload(body.payload)
  const duplicate = await findActiveDuplicateJob(env, {
    platform: body.platform || payload.platform,
    shop: body.shop_name || payload.shop,
    taskType: body.task_type || payload.task_type || 'all',
    actionType: payload.action_type || payload.actionType || body.task_type || 'all',
    fromDate: body.from_date || payload.from,
    toDate: body.to_date || payload.to,
    payload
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
    body.task_type || 'all',
    body.from_date || null,
    body.to_date || null,
    body.payload || null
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
