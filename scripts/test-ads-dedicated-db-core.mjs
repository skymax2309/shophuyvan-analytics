import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  ADS_CORE_TABLES,
  createAdsDatabaseRouter,
  isAdsSql,
  resolveAdsDatabase,
  resolveMainDatabase,
  withAdsDatabaseRouting
} from '../apps/worker-api/src/core/ads/ads-database-core.js'

function mockDb(name) {
  const calls = []
  const prepare = sql => {
    const execute = (method, params = []) => {
      calls.push({ method, sql: String(sql), params })
      return Promise.resolve(method === 'all' ? { results: [{ database: name }] } : { meta: { database: name } })
    }
    const statement = params => ({
      bind: (...next) => statement(next),
      run: () => execute('run', params),
      all: () => execute('all', params),
      first: () => execute('first', params),
      raw: () => execute('raw', params)
    })
    return statement([])
  }
  return {
    name,
    calls,
    prepare,
    async batch(statements) {
      calls.push({ method: 'batch', statements: statements.length })
      return Promise.all(statements.map(statement => statement.run()))
    }
  }
}

const mainDb = mockDb('main')
const adsDb = mockDb('ads')
const env = { DB: mainDb, ADS_DB: adsDb }
const schema = await readFile(new URL('../apps/worker-api/migrations/ads-core/0001-ads-core-schema.sql', import.meta.url), 'utf8')

assert.equal(ADS_CORE_TABLES.size, 13)
for (const table of ADS_CORE_TABLES) {
  assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS\\s+${table}\\b`, 'i'))
}
assert.equal(resolveAdsDatabase(env), adsDb)
assert.equal(resolveAdsDatabase({ DB: mainDb }), mainDb)
assert.equal(resolveMainDatabase(env), mainDb)
assert.equal(isAdsSql('SELECT * FROM marketplace_ads_campaign_snapshots'), true)
assert.equal(isAdsSql('SELECT * FROM product_variations'), false)
assert.equal(isAdsSql("SELECT name FROM sqlite_master WHERE name = ?", ['ads_action_logs']), true)

const router = createAdsDatabaseRouter(env)
await router.prepare('SELECT * FROM marketplace_ads_campaign_snapshots').all()
await router.prepare('SELECT * FROM product_variations').all()
await router.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").bind('ads_action_logs').first()
assert.equal(adsDb.calls.filter(call => call.method === 'all' || call.method === 'first').length, 2)
assert.equal(mainDb.calls.filter(call => call.method === 'all').length, 1)

const scoped = withAdsDatabaseRouting(env)
await scoped.DB.batch([
  scoped.DB.prepare('UPDATE marketplace_ads_hourly_snapshots SET raw_data = ?').bind('{}'),
  scoped.DB.prepare('UPDATE ads_action_logs SET response_payload = ?').bind('{}')
])
assert.equal(adsDb.calls.some(call => call.method === 'batch'), true)
assert.equal(scoped.MAIN_DB, mainDb)
assert.equal(withAdsDatabaseRouting({ DB: mainDb }).DB, mainDb)

console.log(JSON.stringify({
  status: 'ok',
  suite: 'ads_dedicated_db_core',
  ads_tables: ADS_CORE_TABLES.size,
  routed_ads_calls: adsDb.calls.length,
  routed_main_calls: mainDb.calls.length
}))
