const ADS_CORE_TABLES = new Set([
  'ads_action_logs',
  'ads_adgroups',
  'ads_automation_settings',
  'ads_campaigns',
  'ads_daily_metrics',
  'ads_decision_read_model',
  'ads_product_links',
  'ads_write_capabilities',
  'marketplace_ads_campaign_snapshots',
  'marketplace_ads_guard_logs',
  'marketplace_ads_hourly_snapshots',
  'marketplace_affiliate_performance_snapshots',
  'marketplace_ams_open_campaign_snapshots'
])

const ADS_TABLE_PATTERN = new RegExp(`\\b(${[...ADS_CORE_TABLES].join('|')})\\b`, 'i')

function cleanName(value) {
  return String(value || '').trim().toLowerCase()
}

function isAdsTable(value) {
  return ADS_CORE_TABLES.has(cleanName(value))
}

function isAdsSql(sql, params = []) {
  if (ADS_TABLE_PATTERN.test(String(sql || ''))) return true
  const text = String(sql || '').toLowerCase()
  if (!text.includes('sqlite_master') && !text.includes('pragma table_info')) return false
  return params.some(isAdsTable)
}

function routedStatement(mainDb, adsDb, sql, params = []) {
  const targetDb = () => isAdsSql(sql, params) ? adsDb : mainDb
  const prepare = () => {
    const statement = targetDb().prepare(sql)
    return params.length ? statement.bind(...params) : statement
  }
  return {
    __shvAdsRouterStatement: true,
    __shvResolveDb: targetDb,
    __shvPrepare: prepare,
    bind: (...nextParams) => routedStatement(mainDb, adsDb, sql, nextParams),
    run: (...args) => prepare().run(...args),
    all: (...args) => prepare().all(...args),
    first: (...args) => prepare().first(...args),
    raw: (...args) => prepare().raw(...args)
  }
}

/**
 * ADS tables belong to ADS_DB. MAIN_DB remains the source of shop, product,
 * order and finance records. The fallback keeps local/test environments usable
 * until the production binding is present.
 */
export function resolveAdsDatabase(env = {}) {
  return env.ADS_DB || env.DB
}

export function resolveMainDatabase(env = {}) {
  return env.MAIN_DB || env.DB
}

export function createAdsDatabaseRouter(env = {}) {
  const mainDb = resolveMainDatabase(env)
  const adsDb = resolveAdsDatabase(env)
  if (!mainDb || !adsDb || mainDb === adsDb) return mainDb

  return {
    prepare: sql => routedStatement(mainDb, adsDb, sql),
    async batch(statements = []) {
      const items = Array.isArray(statements) ? statements : []
      if (!items.length) return []
      const routed = items.every(item => item?.__shvAdsRouterStatement)
      if (!routed) return mainDb.batch(items)
      const targets = items.map(item => item.__shvResolveDb())
      if (targets.every(target => target === targets[0])) {
        return targets[0].batch(items.map(item => item.__shvPrepare()))
      }
      return Promise.all(items.map(item => item.run()))
    }
  }
}

/**
 * Compatibility scope for mixed ADS guard flows. It routes only known ADS
 * tables to ADS_DB while all Core tables continue to use the main D1 binding.
 */
export function withAdsDatabaseRouting(env = {}) {
  if (!env.ADS_DB || env.ADS_DB === env.DB) return env
  return {
    ...env,
    MAIN_DB: resolveMainDatabase(env),
    DB: createAdsDatabaseRouter(env)
  }
}

export { ADS_CORE_TABLES, isAdsSql }
