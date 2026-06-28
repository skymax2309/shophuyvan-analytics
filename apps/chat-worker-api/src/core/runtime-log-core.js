import { cleanText } from './message-normalize.js'

function serializePayload(payload = {}) {
  try {
    return JSON.stringify(payload)
  } catch {
    return JSON.stringify({
      event: 'chat_runtime_log_serialize_failed',
      message: cleanText(payload?.message || payload?.error_message || 'log payload invalid')
    })
  }
}

export function writeRuntimeLog(level = 'info', payload = {}) {
  const method = cleanText(level).toLowerCase() === 'error' ? 'error' : 'log'
  globalThis['console']?.[method]?.(serializePayload(payload))
}
