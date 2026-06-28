import { cleanText, newChatId, nowIso } from './message-normalize.js'

const DAY_MS = 24 * 60 * 60 * 1000
const CRON_LOG_RETENTION_DAYS = 7
const CRON_STARTED_STALE_MS = 10 * 60 * 1000

function nonNegativeInteger(value) {
  return Math.max(Math.trunc(Number(value || 0) || 0), 0)
}

function statusText(value, fallback = '') {
  return cleanText(value || fallback).slice(0, 120)
}

export function normalizeChatCronRunRecord(input = {}) {
  const autoReply = input.auto_reply || {}
  const maintenance = input.maintenance || {}
  const capabilityRepair = input.capability_repair || {}
  const stamp = statusText(input.ran_at, nowIso())
  return {
    id: statusText(input.id, newChatId('chat_cron')),
    run_status: statusText(input.run_status, input.ok === false ? 'failed' : 'finished'),
    trigger: statusText(input.trigger, 'manual'),
    candidate_groups: nonNegativeInteger(input.candidate_groups),
    synced_groups: nonNegativeInteger(input.synced_groups),
    failed_groups: nonNegativeInteger(input.failed_groups),
    broadcast_messages: nonNegativeInteger(input.broadcast_messages),
    capability_scanned: nonNegativeInteger(capabilityRepair.scanned),
    capability_eligible: nonNegativeInteger(capabilityRepair.eligible),
    capability_repaired: nonNegativeInteger(capabilityRepair.repaired),
    auto_reply_enabled: autoReply.enabled === true ? 1 : 0,
    auto_reply_reason: statusText(autoReply.reason),
    auto_reply_scope: statusText(autoReply.scope),
    auto_reply_allowlist_count: nonNegativeInteger(autoReply.allowlist_count),
    auto_reply_candidates: nonNegativeInteger(autoReply.candidates),
    auto_reply_queued: nonNegativeInteger(autoReply.queued),
    auto_reply_sent: nonNegativeInteger(autoReply.sent),
    auto_reply_skipped: nonNegativeInteger(autoReply.skipped),
    auto_reply_failed: nonNegativeInteger(autoReply.failed),
    maintenance_status: maintenance.ok === false ? 'failed' : 'ok',
    maintenance_jobs: Object.keys(maintenance.jobs || {}).sort().join(',').slice(0, 240),
    error_code: statusText(input.error_code),
    ran_at: stamp,
    created_at: statusText(input.created_at, stamp)
  }
}

export async function ensureChatCronRunLogTable(env) {
  if (!env?.DB) return { ok: true, mode: 'memory' }
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS cron_run_log (
      id TEXT PRIMARY KEY,
      run_status TEXT DEFAULT 'finished',
      trigger_name TEXT DEFAULT '',
      candidate_groups INTEGER DEFAULT 0,
      synced_groups INTEGER DEFAULT 0,
      failed_groups INTEGER DEFAULT 0,
      broadcast_messages INTEGER DEFAULT 0,
      capability_scanned INTEGER DEFAULT 0,
      capability_eligible INTEGER DEFAULT 0,
      capability_repaired INTEGER DEFAULT 0,
      auto_reply_enabled INTEGER DEFAULT 0,
      auto_reply_reason TEXT DEFAULT '',
      auto_reply_scope TEXT DEFAULT '',
      auto_reply_allowlist_count INTEGER DEFAULT 0,
      auto_reply_candidates INTEGER DEFAULT 0,
      auto_reply_queued INTEGER DEFAULT 0,
      auto_reply_sent INTEGER DEFAULT 0,
      auto_reply_skipped INTEGER DEFAULT 0,
      auto_reply_failed INTEGER DEFAULT 0,
      maintenance_status TEXT DEFAULT '',
      maintenance_jobs TEXT DEFAULT '',
      error_code TEXT DEFAULT '',
      ran_at TEXT DEFAULT '',
      created_at TEXT DEFAULT ''
    )
  `).run()
  const columns = await env.DB.prepare('PRAGMA table_info(cron_run_log)').all()
  const hasRunStatus = (columns.results || []).some(column => column.name === 'run_status')
  if (!hasRunStatus) {
    await env.DB.prepare("ALTER TABLE cron_run_log ADD COLUMN run_status TEXT DEFAULT 'finished'").run()
  }
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_cron_run_log_ran_at
    ON cron_run_log(ran_at)
  `).run()
  return { ok: true, mode: 'd1' }
}

export async function pruneChatCronRunLog(env, options = {}) {
  if (!env?.DB) return { ok: true, deleted: 0 }
  const retentionDays = Math.min(Math.max(Number(options.retention_days || CRON_LOG_RETENTION_DAYS) || CRON_LOG_RETENTION_DAYS, 1), 30)
  const cutoff = new Date(Date.now() - retentionDays * DAY_MS).toISOString()
  const result = await env.DB.prepare(
    'DELETE FROM cron_run_log WHERE ran_at < ?'
  ).bind(cutoff).run()
  return { ok: true, deleted: nonNegativeInteger(result.meta?.changes), cutoff }
}

export async function markInterruptedChatCronRuns(env, options = {}) {
  if (!env?.DB) return { ok: true, interrupted: 0 }
  const staleMs = Math.min(Math.max(Number(options.stale_ms || CRON_STARTED_STALE_MS) || CRON_STARTED_STALE_MS, 60000), 3600000)
  const cutoff = new Date(Date.now() - staleMs).toISOString()
  const result = await env.DB.prepare(`
    UPDATE cron_run_log
    SET run_status = 'interrupted',
        error_code = CASE WHEN error_code = '' THEN 'cron_run_interrupted' ELSE error_code END
    WHERE run_status = 'started'
      AND ran_at != ''
      AND ran_at < ?
  `).bind(cutoff).run()
  return { ok: true, interrupted: nonNegativeInteger(result.meta?.changes), cutoff }
}

export async function recordChatCronRun(env, input = {}) {
  if (!env?.DB) return { ok: true, stored: false }
  await ensureChatCronRunLogTable(env)
  await markInterruptedChatCronRuns(env)
  const row = normalizeChatCronRunRecord(input)
  await env.DB.prepare(`
    INSERT OR REPLACE INTO cron_run_log (
      id, run_status, trigger_name, candidate_groups, synced_groups, failed_groups, broadcast_messages,
      capability_scanned, capability_eligible, capability_repaired,
      auto_reply_enabled, auto_reply_reason, auto_reply_scope, auto_reply_allowlist_count,
      auto_reply_candidates, auto_reply_queued, auto_reply_sent, auto_reply_skipped, auto_reply_failed,
      maintenance_status, maintenance_jobs, error_code, ran_at, created_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?
    )
  `).bind(
    row.id,
    row.run_status,
    row.trigger,
    row.candidate_groups,
    row.synced_groups,
    row.failed_groups,
    row.broadcast_messages,
    row.capability_scanned,
    row.capability_eligible,
    row.capability_repaired,
    row.auto_reply_enabled,
    row.auto_reply_reason,
    row.auto_reply_scope,
    row.auto_reply_allowlist_count,
    row.auto_reply_candidates,
    row.auto_reply_queued,
    row.auto_reply_sent,
    row.auto_reply_skipped,
    row.auto_reply_failed,
    row.maintenance_status,
    row.maintenance_jobs,
    row.error_code,
    row.ran_at,
    row.created_at
  ).run()
  let prune = { ok: true, deleted: 0 }
  if (new Date(row.ran_at).getUTCMinutes() === 0) {
    prune = await pruneChatCronRunLog(env)
  }
  return { ok: true, stored: true, id: row.id, prune }
}
