import { cleanText } from './message-normalize.js'

function envEnabled(value) {
  return ['enabled', 'true', '1', 'yes'].includes(cleanText(value).toLowerCase())
}

function agentMode(settings = {}) {
  return cleanText(settings.chat_ai_agent_config?.mode || settings.ai_mode).toLowerCase()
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
  return { enabled: true, reason: 'backend_auto_reply_enabled' }
}
