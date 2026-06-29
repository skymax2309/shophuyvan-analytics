import {
  backendAutoReplyGuardState,
  backendAutoReplyMaxAgeHours,
  backendAutoReplyScope,
  backendAutoReplyScopeAllows
} from './auto-reply-guard-core.js'
import { getChatSettings, ensureChatCoreTables } from './conversation-core.js'
import { ensureChatCronRunLogTable, markInterruptedChatCronRuns } from './cron-run-log-core.js'
import { cleanText } from './message-normalize.js'

const ACTIVE_SUGGESTION_STATES = ['draft', 'approved', 'auto_pending', 'auto_cancelled', 'auto_sent']
const LIVE_SEND_CAPABILITIES = ['official_api', 'bridge']

function toInt(value) {
  return Math.max(Math.trunc(Number(value || 0) || 0), 0)
}

function rowsFromResult(result) {
  if (Array.isArray(result)) return result
  return Array.isArray(result?.results) ? result.results : []
}

async function allRows(statement) {
  if (typeof statement.all === 'function') return rowsFromResult(await statement.all())
  return []
}

async function firstRow(statement) {
  if (typeof statement.first === 'function') return statement.first()
  const rows = await allRows(statement)
  return rows[0] || null
}

function bindStatement(prepared, bindings = []) {
  return bindings.length && typeof prepared.bind === 'function'
    ? prepared.bind(...bindings)
    : prepared
}

async function queryAll(env, sql, bindings = []) {
  return rowsFromResult(await bindStatement(env.DB.prepare(sql), bindings).all())
}

async function queryFirst(env, sql, bindings = []) {
  return firstRow(bindStatement(env.DB.prepare(sql), bindings))
}

function isAgedForAutoReply(timestamp, minutes) {
  const text = cleanText(timestamp)
  if (!text) return false
  const time = new Date(text).getTime()
  if (!Number.isFinite(time)) return false
  return time <= Date.now() - minutes * 60 * 1000
}

function isFreshForAutoReply(timestamp, maxAgeHours) {
  const text = cleanText(timestamp)
  if (!text) return false
  const time = new Date(text).getTime()
  if (!Number.isFinite(time)) return false
  return time >= Date.now() - maxAgeHours * 60 * 60 * 1000
}

function increment(target, key, amount = 1) {
  target[key] = toInt(target[key]) + amount
}

function compactCronRow(row) {
  if (!row) return null
  return {
    run_status: cleanText(row.run_status || 'finished'),
    ran_at: cleanText(row.ran_at),
    candidate_groups: toInt(row.candidate_groups),
    synced_groups: toInt(row.synced_groups),
    failed_groups: toInt(row.failed_groups),
    auto_reply_enabled: toInt(row.auto_reply_enabled),
    auto_reply_reason: cleanText(row.auto_reply_reason),
    auto_reply_scope: cleanText(row.auto_reply_scope),
    auto_reply_candidates: toInt(row.auto_reply_candidates),
    auto_reply_queued: toInt(row.auto_reply_queued),
    auto_reply_failed: toInt(row.auto_reply_failed),
    maintenance_status: cleanText(row.maintenance_status || 'ok'),
    error_code: cleanText(row.error_code)
  }
}

function emptyStatus(settings, guard, scope, extra = {}) {
  const { auto_reply_max_age_hours: maxAgeFromCaller, ...extraStatus } = extra
  const maxAgeHours = toInt(maxAgeFromCaller) || backendAutoReplyMaxAgeHours({}, settings)
  return {
    ok: true,
    mode: 'memory',
    status_code: guard.enabled ? 'waiting_for_customer_message' : 'auto_reply_disabled',
    operator_message: guard.enabled
      ? 'Dang cho tin nhan moi tu khach hang trong shop pilot.'
      : 'Tu dong tra loi dang bi tat boi cau hinh an toan.',
    settings: {
      ai_mode: cleanText(settings.ai_mode || settings.chat_ai_agent_config?.mode),
      allow_auto_send: settings.allow_auto_send === true,
      auto_reply_minutes: Math.max(toInt(settings.auto_reply_minutes || 5), 1),
      auto_reply_max_age_hours: maxAgeHours
    },
    backend_auto_reply: {
      ...guard,
      scope: guard.scope || scope.scope,
      allowlist_count: toInt(guard.allowlist_count ?? scope.allowlist.length)
    },
    latest_cron: null,
    counts: {
      live_capable_open: 0,
      scope_allowed: 0,
      latest_sender_customer: 0,
      latest_sender_shop: 0,
      latest_sender_ai: 0,
      latest_sender_system: 0,
      latest_sender_none: 0,
      waiting_for_age: 0,
      blocked_by_old_message: 0,
      blocked_by_active_suggestion: 0,
      ready_to_queue: 0,
      pending_auto_send: 0
    },
    shop_summary: [],
    ...extraStatus
  }
}

function buildStatusCode({ guard, latestCron, counts }) {
  if (!guard.enabled) return 'auto_reply_disabled'
  if (latestCron && latestCron.run_status !== 'finished') return 'cron_not_finished'
  if (latestCron && latestCron.failed_groups > 0) return 'cron_has_failures'
  if (counts.pending_auto_send > 0) return 'pending_auto_send'
  if (counts.ready_to_queue > 0) return 'ready_to_queue'
  if (counts.live_capable_open === 0) return 'no_live_capable_conversation'
  if (counts.waiting_for_age > 0) return 'waiting_for_countdown_window'
  if (counts.blocked_by_old_message > 0) return 'waiting_for_fresh_customer_message'
  return 'waiting_for_customer_message'
}

function operatorMessage(statusCode, counts) {
  const messages = {
    auto_reply_disabled: 'Tu dong tra loi dang bi tat boi cau hinh an toan.',
    cron_not_finished: 'Cron chat chua ket thuc ro rang, can doi lan chay tiep theo hoac xem log.',
    cron_has_failures: 'Cron chat con nhom sync loi, can xu ly nhom loi truoc khi mo rong pilot.',
    pending_auto_send: 'Da co cau tra loi AI dang cho countdown/duyet gui.',
    ready_to_queue: `Dang co ${counts.ready_to_queue} hoi thoai du dieu kien de cron tao cau tra loi AI.`,
    no_live_capable_conversation: 'Chua co hoi thoai mo nao co kha nang gui bang API/bridge.',
    waiting_for_countdown_window: 'Da co tin khach moi, dang cho het thoi gian an toan truoc khi AI tao cau tra loi.',
    waiting_for_fresh_customer_message: 'Chi thay tin khach cu, he thong dang cho tin khach moi hon de tranh tra loi muon.',
    waiting_for_customer_message: 'Dang cho tin nhan moi tu khach hang trong shop pilot.'
  }
  return messages[statusCode] || messages.waiting_for_customer_message
}

function summarizeConversations(rows, guard, scope, autoReplyMinutes, autoReplyMaxAgeHours) {
  const counts = {
    live_capable_open: rows.length,
    scope_allowed: 0,
    latest_sender_customer: 0,
    latest_sender_shop: 0,
    latest_sender_ai: 0,
    latest_sender_system: 0,
    latest_sender_none: 0,
    waiting_for_age: 0,
    blocked_by_old_message: 0,
    blocked_by_active_suggestion: 0,
    ready_to_queue: 0,
    pending_auto_send: 0
  }
  const shops = new Map()

  for (const row of rows) {
    const latestSender = cleanText(row.latest_sender_type).toLowerCase() || 'none'
    const senderKey = ['customer', 'shop', 'ai', 'system'].includes(latestSender) ? latestSender : 'none'
    increment(counts, `latest_sender_${senderKey}`)

    const channel = cleanText(row.channel).toLowerCase()
    const shopId = cleanText(row.shop_id)
    const shopKey = `${channel}:${shopId}`
    const summary = shops.get(shopKey) || {
      channel,
      shop_id: shopId,
      live_capable_open: 0,
      scope_allowed: 0,
      latest_sender_customer: 0,
      ready_to_queue: 0,
      waiting_for_age: 0,
      blocked_by_old_message: 0,
      blocked_by_active_suggestion: 0
    }
    summary.live_capable_open += 1
    if (senderKey === 'customer') summary.latest_sender_customer += 1

    const scopeAllowed = backendAutoReplyScopeAllows(row, scope)
    if (scopeAllowed) {
      counts.scope_allowed += 1
      summary.scope_allowed += 1
    }

    const activeSuggestion = toInt(row.has_active_suggestion) > 0
    if (activeSuggestion) {
      counts.blocked_by_active_suggestion += 1
      summary.blocked_by_active_suggestion += 1
    }

    const latestAt = cleanText(row.latest_message_at || row.last_message_at)
    const aged = isAgedForAutoReply(latestAt, autoReplyMinutes)
    const fresh = isFreshForAutoReply(latestAt, autoReplyMaxAgeHours)
    if (scopeAllowed && senderKey === 'customer' && !activeSuggestion && !fresh) {
      counts.blocked_by_old_message += 1
      summary.blocked_by_old_message += 1
    }
    if (scopeAllowed && senderKey === 'customer' && !activeSuggestion && fresh && !aged) {
      counts.waiting_for_age += 1
      summary.waiting_for_age += 1
    }

    if (guard.enabled && scopeAllowed && senderKey === 'customer' && fresh && aged && !activeSuggestion) {
      counts.ready_to_queue += 1
      summary.ready_to_queue += 1
    }
    shops.set(shopKey, summary)
  }

  return {
    counts,
    shop_summary: [...shops.values()]
      .sort((a, b) => b.ready_to_queue - a.ready_to_queue || b.latest_sender_customer - a.latest_sender_customer || a.shop_id.localeCompare(b.shop_id))
      .slice(0, 20)
  }
}

async function getLatestCron(env) {
  await ensureChatCronRunLogTable(env)
  await markInterruptedChatCronRuns(env)
  const row = await queryFirst(env, `
    SELECT run_status, ran_at, candidate_groups, synced_groups, failed_groups,
           auto_reply_enabled, auto_reply_reason, auto_reply_scope,
           auto_reply_candidates, auto_reply_queued, auto_reply_failed,
           maintenance_status, error_code
    FROM cron_run_log
    ORDER BY ran_at DESC, created_at DESC
    LIMIT 1
  `)
  return compactCronRow(row)
}

async function countPendingAutoSend(env) {
  const row = await queryFirst(env, `
    SELECT COUNT(*) AS total
    FROM ai_suggestions
    WHERE final_state = 'auto_pending'
  `)
  return toInt(row?.total)
}

async function listLiveCapableConversations(env) {
  const placeholders = LIVE_SEND_CAPABILITIES.map(() => '?').join(',')
  return queryAll(env, `
    SELECT c.id, c.channel, c.shop_id, c.last_message_at,
           (
             SELECT m.sender_type
             FROM chat_messages m
             WHERE m.conversation_id = c.id
             ORDER BY m.created_at DESC, m.id DESC
             LIMIT 1
           ) AS latest_sender_type,
           (
             SELECT m.created_at
             FROM chat_messages m
             WHERE m.conversation_id = c.id
             ORDER BY m.created_at DESC, m.id DESC
             LIMIT 1
           ) AS latest_message_at,
           EXISTS (
             SELECT 1
             FROM ai_suggestions s
             WHERE s.conversation_id = c.id
               AND s.final_state IN (${ACTIVE_SUGGESTION_STATES.map(() => '?').join(',')})
             LIMIT 1
           ) AS has_active_suggestion
    FROM chat_conversations c
    WHERE c.status = 'open'
      AND c.send_capability IN (${placeholders})
    ORDER BY c.last_message_at DESC, c.updated_at DESC
    LIMIT 500
  `, [...ACTIVE_SUGGESTION_STATES, ...LIVE_SEND_CAPABILITIES])
}

export async function getAutoReplyStatus(env) {
  const settings = await getChatSettings(env).catch(() => ({}))
  const scope = backendAutoReplyScope(env)
  const guard = backendAutoReplyGuardState(env, settings)
  const autoReplyMinutes = Math.max(toInt(settings.auto_reply_minutes || 5), 1)
  const autoReplyMaxAgeHours = backendAutoReplyMaxAgeHours(env, settings)

  if (!env?.DB) {
    return emptyStatus(settings, guard, scope, { auto_reply_max_age_hours: autoReplyMaxAgeHours })
  }

  try {
    await ensureChatCoreTables(env)
    const [latestCron, pendingAutoSend, rows] = await Promise.all([
      getLatestCron(env),
      countPendingAutoSend(env),
      listLiveCapableConversations(env)
    ])
    const summary = summarizeConversations(rows, guard, scope, autoReplyMinutes, autoReplyMaxAgeHours)
    summary.counts.pending_auto_send = pendingAutoSend
    const statusCode = buildStatusCode({
      guard,
      latestCron,
      counts: summary.counts
    })
    return {
      ok: true,
      mode: 'd1',
      status_code: statusCode,
      operator_message: operatorMessage(statusCode, summary.counts),
      settings: {
        ai_mode: cleanText(settings.ai_mode || settings.chat_ai_agent_config?.mode),
        allow_auto_send: settings.allow_auto_send === true,
        auto_reply_minutes: autoReplyMinutes,
        auto_reply_max_age_hours: autoReplyMaxAgeHours
      },
      backend_auto_reply: {
        ...guard,
        scope: guard.scope || scope.scope,
        allowlist_count: toInt(guard.allowlist_count ?? scope.allowlist.length)
      },
      latest_cron: latestCron,
      counts: summary.counts,
      shop_summary: summary.shop_summary
    }
  } catch (error) {
    return emptyStatus(settings, guard, scope, {
      auto_reply_max_age_hours: autoReplyMaxAgeHours,
      ok: false,
      mode: 'd1',
      status_code: 'status_query_failed',
      operator_message: 'Khong doc duoc trang thai auto-reply tu Chat D1.',
      error_code: 'auto_reply_status_query_failed',
      error_message: cleanText(error?.message || error).slice(0, 160)
    })
  }
}
