import { cleanText } from './message-normalize.js'

function envEnabled(value) {
  return ['enabled', 'true', '1', 'yes'].includes(cleanText(value).toLowerCase())
}

function agentMode(settings = {}) {
  return cleanText(settings.chat_ai_agent_config?.mode || settings.ai_mode).toLowerCase()
}

function listFromEnv(value = '') {
  return cleanText(value).split(/[\s,;|]+/).map(item => cleanText(item)).filter(Boolean)
}

export function backendAutoReplyScope(env = {}) {
  const scope = cleanText(env.CHAT_AI_BACKEND_AUTO_SEND_SCOPE || 'pilot').toLowerCase()
  const allowlist = listFromEnv(env.CHAT_AI_BACKEND_AUTO_SEND_ALLOWLIST)
  return {
    scope: scope === 'all' ? 'all' : 'pilot',
    allowlist
  }
}

export function backendAutoReplyScopeAllows(candidate = {}, scope = {}) {
  if (scope.scope === 'all') return true
  const allowed = new Set((scope.allowlist || []).map(item => cleanText(item).toLowerCase()).filter(Boolean))
  if (!allowed.size) return false
  const conversationId = cleanText(candidate.id || candidate.conversation_id).toLowerCase()
  const channelShop = `${cleanText(candidate.channel).toLowerCase()}:${cleanText(candidate.shop_id || candidate.shop).toLowerCase()}`
  return allowed.has(conversationId) || allowed.has(channelShop)
}

export function backendAutoReplyGuardState(env = {}, settings = {}) {
  const mode = agentMode(settings)
  if (settings.allow_auto_send !== true) {
    return { enabled: false, reason: 'auto_send_setting_off' }
  }
  if (settings.ai_mode !== 'auto_send_guarded' && mode !== 'auto_send_guarded') {
    return { enabled: false, reason: 'auto_send_mode_not_guarded' }
  }
  if (!envEnabled(env.CHAT_AI_BACKEND_AUTO_SEND)) {
    return { enabled: false, reason: 'backend_auto_reply_env_disabled' }
  }
  const scope = backendAutoReplyScope(env)
  if (scope.scope === 'pilot' && !scope.allowlist.length) {
    return {
      enabled: false,
      reason: 'backend_auto_reply_pilot_allowlist_empty',
      scope: scope.scope,
      allowlist_count: 0
    }
  }
  return {
    enabled: true,
    reason: scope.scope === 'all' ? 'backend_auto_reply_enabled_all' : 'backend_auto_reply_enabled_pilot',
    scope: scope.scope,
    allowlist_count: scope.allowlist.length
  }
}
