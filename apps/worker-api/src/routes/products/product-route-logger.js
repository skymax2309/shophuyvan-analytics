const DEBUG_FLAGS = new Set(['1', 'true', 'yes', 'on', 'debug', 'verbose', 'trace'])
const DEBUG_LEVELS = new Set(['debug', 'verbose', 'trace'])

function trimLogValue(value) {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value === 'string') {
    return value.length > 200 ? `${value.slice(0, 197)}...` : value
  }
  if (Array.isArray(value)) return value.slice(0, 10)
  return value
}

function buildLogPayload(scope, event, context = {}) {
  const payload = {
    scope,
    event,
    ts: new Date().toISOString()
  }
  for (const [key, value] of Object.entries(context || {})) {
    const normalized = trimLogValue(value)
    if (normalized !== undefined) payload[key] = normalized
  }
  return payload
}

function isProductRouteDebugEnabled(env) {
  const level = String(
    env?.PRODUCT_WORKER_LOG_LEVEL
    || env?.PRODUCT_ROUTE_LOG_LEVEL
    || env?.WORKER_LOG_LEVEL
    || ''
  ).trim().toLowerCase()
  if (DEBUG_LEVELS.has(level)) return true
  const flag = String(
    env?.PRODUCT_WORKER_DEBUG
    || env?.PRODUCT_ROUTE_DEBUG
    || ''
  ).trim().toLowerCase()
  return DEBUG_FLAGS.has(flag)
}

export function productRouteDebug(env, event, context = {}) {
  if (!isProductRouteDebugEnabled(env)) return
  console.log(JSON.stringify(buildLogPayload('product_worker.debug', event, context)))
}

export function productRouteError(event, error, context = {}) {
  const payload = buildLogPayload('product_worker.error', event, {
    ...context,
    message: error?.message || String(error || '')
  })
  console.error(JSON.stringify(payload))
}
