function cleanText(value) {
  return String(value ?? '').trim().toLowerCase()
}

function localFallbackAllowed(env = {}) {
  return cleanText(env.OPERATIONS_DB_REQUIRED) !== 'true'
}

export function resolveOperationsDatabase(env = {}) {
  if (env.LOG_DB?.prepare) return env.LOG_DB
  if (localFallbackAllowed(env) && env.DB?.prepare) return env.DB
  return null
}

export function requireOperationsDatabase(env = {}) {
  const database = resolveOperationsDatabase(env)
  if (!database) throw new Error('operations_db_binding_required')
  return database
}

export function withOperationsDatabase(env = {}) {
  return { ...env, DB: requireOperationsDatabase(env) }
}
