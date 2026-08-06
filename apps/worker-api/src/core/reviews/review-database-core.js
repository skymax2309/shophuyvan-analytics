function cleanText(value) {
  return String(value ?? '').trim().toLowerCase()
}

function legacyFallbackAllowed(env = {}) {
  return cleanText(env.REVIEW_DB_REQUIRED) !== 'true'
}

export function resolveReviewDatabase(env = {}) {
  if (env.REVIEW_DB?.prepare) return env.REVIEW_DB
  if (legacyFallbackAllowed(env) && env.DB?.prepare) return env.DB
  return null
}

export function requireReviewDatabase(env = {}) {
  const database = resolveReviewDatabase(env)
  if (!database) throw new Error('review_db_binding_required')
  return database
}

export function resolveReviewMainDatabase(env = {}) {
  if (!env.DB?.prepare) throw new Error('main_db_binding_required')
  return env.DB
}

export function describeReviewDatabase(env = {}) {
  const reviewDatabase = resolveReviewDatabase(env)
  return {
    database_binding: env.REVIEW_DB?.prepare ? 'REVIEW_DB' : (reviewDatabase ? 'DB_LOCAL_FALLBACK' : ''),
    available: Boolean(reviewDatabase),
    production_required: !legacyFallbackAllowed(env)
  }
}
