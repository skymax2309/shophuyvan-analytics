import { DEFAULT_AI_SETTINGS } from './ai-settings-defaults.js'

export const DEFAULT_SETTINGS = DEFAULT_AI_SETTINGS

export function memoryStore(env) {
  if (!env.__CHAT_CORE_MEMORY) {
    env.__CHAT_CORE_MEMORY = { conversations: [], messages: [], settings: { ...DEFAULT_SETTINGS }, ai_suggestions: [], ai_knowledge_base: [] }
  }
  return env.__CHAT_CORE_MEMORY
}

// Production D1 schema is migration-owned. Business requests must never run
// schema DDL or metadata probes as a compatibility side effect. Keep this
// boundary for existing callers and for the in-memory test mode.
export async function ensureChatCoreTables(env) {
  if (!env?.DB) {
    memoryStore(env || {})
    return { mode: 'memory' }
  }
  return { mode: 'd1', schema_owner: 'migrations' }
}
