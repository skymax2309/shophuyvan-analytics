function cleanText(value, limit = 2000) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim().slice(0, limit)
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

function jsonText(value, fallback = {}) {
  try {
    return stableJson(value ?? fallback)
  } catch {
    return stableJson(fallback)
  }
}

export async function recordProductEvent(env, event = {}) {
  const eventId = cleanText(event.event_id, 120) || crypto.randomUUID()
  await env.DB.prepare(`
    INSERT INTO product_knowledge_events
      (event_id, product_key, sku, entity_type, entity_id, event_type, actor_type, actor_id, source, event_payload_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'))
  `).bind(
    eventId,
    cleanText(event.product_key, 300),
    cleanText(event.sku, 160),
    cleanText(event.entity_type, 80),
    cleanText(event.entity_id, 80),
    cleanText(event.event_type, 120),
    cleanText(event.actor_type || 'system', 40),
    cleanText(event.actor_id, 160),
    cleanText(event.source || 'product_core', 120),
    jsonText(event.payload || {})
  ).run()
  return eventId
}
