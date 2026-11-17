import { ensureReturnReverseLedgerTable } from '../returns/reverse-core.js'
import { resolveAdsDatabase } from '../ads/ads-database-core.js'

export const PAYMENT_SOURCE = 'shopee.payment.get_income_detail'
export const ESCROW_SOURCE = 'shopee.payment.get_escrow_detail'
export const LAZADA_FINANCE_SOURCE = 'lazada.finance.transaction.details.get'
export const ESTIMATE_SOURCE = 'orders_v2_estimate_no_ads'
export const INFERRED_RETURN_SOURCE = 'orders_v2_zero_revenue_return_fee'
export const FINANCE_CORE_CALC_VERSION = 'finance-core-tiktok-detail-basis-v20260519'
export const FINANCE_CORE_SOURCE_MARKER = 'order_analytics.finance_core'

// R13 WP4 (local remediation): versioned per-isolate single-flight schema
// ensure cache. Contract 'r13-a1-v4' — derived from the R06 v4.1 mirror
// design (store-first pending promise), with two R13 deltas: (1) NO test
// hooks ship in product (the WP4 harness drives failures through its own
// doEnsure functions); (2) same-scope reentrancy FAILS FAST instead of
// deadlocking by design (see runFinanceSchemaEnsure).
// Keyed by the env.DB object identity (the binding) AND the contract
// version. Ready is marked ONLY after the ensure completes without
// throwing. A failed ensure is retried ONCE inside the attempt group
// (at most 2 attempts); after that the error propagates - never a 200,
// never a fake financial zero.
export const FINANCE_SCHEMA_CONTRACT_VERSION = 'r13-a1-v4';
const _r13EnsureStateByDb = new WeakMap();
function r13EnsureEntry(env) {
  let entry = env && env.DB ? _r13EnsureStateByDb.get(env.DB) : undefined;
  if (!entry || entry.version !== FINANCE_SCHEMA_CONTRACT_VERSION) {
    entry = { version: FINANCE_SCHEMA_CONTRACT_VERSION, scopes: new Set(), pending: new Map(), executing: new Set() };
    if (env && env.DB) _r13EnsureStateByDb.set(env.DB, entry);
  }
  return entry;
}
export function financeSchemaEnsureReady(env, scope) {
  if (!env || !env.DB) return false;
  const entry = _r13EnsureStateByDb.get(env.DB);
  return !!entry && entry.version === FINANCE_SCHEMA_CONTRACT_VERSION && entry.scopes.has(scope);
}
export function runFinanceSchemaEnsure(env, scope, doEnsure) {
  if (financeSchemaEnsureReady(env, scope)) return Promise.resolve(false);
  if (!env || !env.DB) {
    return (async () => { await doEnsure(); return true; })();
  }
  const entry = r13EnsureEntry(env);
  const existing = entry.pending.get(scope);
  if (existing) {
    // R13 fail-fast reentrancy guard: a same-scope call made synchronously
    // inside doEnsure's head (while the outer ensure is on the stack) must
    // NOT join the pending promise - joining would deadlock, because the
    // outer attempt group cannot settle until its own doEnsure returns.
    // Reject immediately with a distinct error; the outer pending promise
    // and ready state are untouched. A same-scope call made AFTER the sync
    // head (during the async DDL) reaches this branch with the flag clear
    // and joins the pending normally.
    if (entry.executing.has(scope)) return Promise.reject(new Error('reentrant schema ensure: ' + scope));
    return existing;
  }
  // Store-first: the pending promise is stored BEFORE any user code runs,
  // so no caller (including a reentrant one) can miss it and start a
  // second ensure for the same (binding, version, scope).
  let resolveP, rejectP;
  const p = new Promise((res, rej) => { resolveP = res; rejectP = rej; });
  entry.pending.set(scope, p);
  (async () => {
    let lastError = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        // The executing flag covers ONLY the synchronous head of doEnsure:
        // it is set before the call and cleared in the same synchronous
        // turn (the try/finally runs before the await suspends). A flag
        // held for the whole async duration would wrongly fail-fast the
        // concurrent cold callers that must JOIN the pending instead.
        let ensureResult;
        entry.executing.add(scope);
        try {
          ensureResult = doEnsure();
        } finally {
          entry.executing.delete(scope);
        }
        await ensureResult;
        entry.scopes.add(scope);
        return true;
      } catch (e) {
        lastError = e;
      }
    }
    throw lastError;
  })().then(resolveP, rejectP);
  const clear = () => { if (entry.pending.get(scope) === p) entry.pending.delete(scope); };
  p.then(clear, clear);
  return p;
}

export function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

export function cleanDate(value) {
  const text = cleanText(value)
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : ''
}

export function addDaysYmd(ymd, days = 1) {
  const [year, month, day] = String(ymd || '').split('-').map(Number)
  if (!year || !month || !day) return ymd
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return date.toISOString().slice(0, 10)
}

export function dateYmd(date) {
  // NEO: Chuẩn ngày báo cáo theo múi giờ vận hành Việt Nam, tránh lệch ngày khi Worker chạy UTC.
  const shifted = new Date(date.getTime() + 7 * 3600 * 1000)
  const yyyy = shifted.getUTCFullYear()
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(shifted.getUTCDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

export function defaultRange(days = 1) {
  const to = new Date()
  const from = new Date(to)
  from.setDate(from.getDate() - Math.max(Number(days || 1) - 1, 0))
  return { from: dateYmd(from), to: dateYmd(to) }
}

export function num(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

export function round2(value) {
  return Math.round((num(value) + Number.EPSILON) * 100) / 100
}

export function normalizeSku(value) {
  return cleanText(value).toUpperCase()
}

export function mapKey(...parts) {
  return parts.map(part => cleanText(part).toLowerCase()).join('|')
}

export function splitList(value) {
  if (Array.isArray(value)) return value.map(cleanText).filter(Boolean)
  return cleanText(value).split(',').map(cleanText).filter(Boolean)
}

export function buildAnalyticsWhere(options, alias = 'oa') {
  const prefix = alias ? `${alias}.` : ''
  const conds = ['1=1']
  const params = []

  if (options.from) {
    conds.push(`${prefix}order_date >= ?`)
    params.push(options.from)
  }

  if (options.to) {
    conds.push(`${prefix}order_date < ?`)
    params.push(addDaysYmd(options.to, 1))
  }

  if (options.platform) {
    conds.push(`${prefix}platform = ?`)
    params.push(options.platform)
  }

  const shops = options.shops?.length ? options.shops : (options.shop ? [options.shop] : [])
  if (shops.length) {
    conds.push(`${prefix}shop IN (${shops.map(() => '?').join(',')})`)
    params.push(...shops)
  }

  return { where: `WHERE ${conds.join(' AND ')}`, params }
}

export function buildOrderWhere(options, alias = 'o') {
  const prefix = alias ? `${alias}.` : ''
  const conds = [`${prefix}order_type = 'normal'`]
  const params = []

  if (options.from) {
    conds.push(`${prefix}order_date >= ?`)
    params.push(options.from)
  }

  if (options.to) {
    conds.push(`${prefix}order_date < ?`)
    params.push(addDaysYmd(options.to, 1))
  }

  if (options.platform) {
    conds.push(`${prefix}platform = ?`)
    params.push(options.platform)
  }

  const shops = options.shops?.length ? options.shops : (options.shop ? [options.shop] : [])
  if (shops.length) {
    conds.push(`${prefix}shop IN (${shops.map(() => '?').join(',')})`)
    params.push(...shops)
  }

  return { where: `WHERE ${conds.join(' AND ')}`, params }
}

export async function tableExists(env, name) {
  const row = await env.DB.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).bind(name).first()
  return !!row
}

async function ensureOrderAnalyticsTableInner(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS order_analytics (
      order_sn TEXT PRIMARY KEY,
      platform TEXT DEFAULT '',
      shop TEXT DEFAULT '',
      order_date TEXT DEFAULT '',
      order_hour INTEGER DEFAULT 0,
      customer_name TEXT DEFAULT '',
      oms_status TEXT DEFAULT '',
      shipping_status TEXT DEFAULT '',
      revenue REAL DEFAULT 0,
      actual_income REAL DEFAULT 0,
      actual_income_source TEXT DEFAULT '',
      income_status TEXT DEFAULT '',
      income_synced_at TEXT DEFAULT '',
      platform_fees REAL DEFAULT 0,
      cost_of_goods REAL DEFAULT 0,
      ads_cost_allocated REAL DEFAULT 0,
      ads_cpo REAL DEFAULT 0,
      ads_cpo_basis TEXT DEFAULT '',
      ads_cpo_denominator INTEGER DEFAULT 0,
      ads_cpo_total_spend REAL DEFAULT 0,
      ads_allocation_method TEXT DEFAULT '',
      refund_deduction REAL DEFAULT 0,
      refund_reason TEXT DEFAULT '',
      return_status TEXT DEFAULT '',
      net_profit REAL DEFAULT 0,
      margin_pct REAL DEFAULT 0,
      sku_count INTEGER DEFAULT 0,
      qty_total REAL DEFAULT 0,
      warning TEXT DEFAULT '',
      loss_reason_code TEXT DEFAULT 'NONE',
      loss_reason_label_vi TEXT DEFAULT '',
      loss_priority INTEGER DEFAULT 0,
      suggested_action_code TEXT DEFAULT 'NONE',
      suggested_action_label_vi TEXT DEFAULT '',
      data_confidence TEXT DEFAULT 'CONFIRMED',
      ads_note_label_vi TEXT DEFAULT '',
      formula_display_json TEXT DEFAULT '{}',
      source_json TEXT DEFAULT '{}',
      computed_at TEXT DEFAULT (datetime('now', '+7 hours'))
    )
  `).run()
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_order_analytics_date ON order_analytics(order_date)`).run()
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_order_analytics_shop ON order_analytics(platform, shop)`).run()
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_order_analytics_profit ON order_analytics(net_profit)`).run()
  // D1 quota 2026-10-30 (R04 Track A): retention lane Q8 filters
  // order_analytics by computed_at. Created locally on first ensure run;
  // production creation needs a separately approved deploy.
  // Rollback: DROP INDEX IF EXISTS idx_order_analytics_computed_at.
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_order_analytics_computed_at ON order_analytics(computed_at)`).run()
  await ensureColumn(env, 'order_analytics', 'ads_cpo', 'REAL DEFAULT 0')
  await ensureColumn(env, 'order_analytics', 'ads_cpo_basis', "TEXT DEFAULT ''")
  await ensureColumn(env, 'order_analytics', 'ads_cpo_denominator', 'INTEGER DEFAULT 0')
  await ensureColumn(env, 'order_analytics', 'ads_cpo_total_spend', 'REAL DEFAULT 0')
  await ensureColumn(env, 'order_analytics', 'loss_reason_code', "TEXT DEFAULT 'NONE'")
  await ensureColumn(env, 'order_analytics', 'loss_reason_label_vi', "TEXT DEFAULT ''")
  await ensureColumn(env, 'order_analytics', 'loss_priority', 'INTEGER DEFAULT 0')
  await ensureColumn(env, 'order_analytics', 'suggested_action_code', "TEXT DEFAULT 'NONE'")
  await ensureColumn(env, 'order_analytics', 'suggested_action_label_vi', "TEXT DEFAULT ''")
  await ensureColumn(env, 'order_analytics', 'data_confidence', "TEXT DEFAULT 'CONFIRMED'")
  await ensureColumn(env, 'order_analytics', 'ads_note_label_vi', "TEXT DEFAULT ''")
  await ensureColumn(env, 'order_analytics', 'formula_display_json', "TEXT DEFAULT '{}'")
}

export async function ensureOrderAnalyticsTable(env) {
  await runFinanceSchemaEnsure(env, 'order-analytics-table', () => ensureOrderAnalyticsTableInner(env));
}

async function ensureColumn(env, table, column, definition) {
  const info = await env.DB.prepare(`PRAGMA table_info(${table})`).all()
  const exists = (info.results || []).some(row => cleanText(row.name) === column)
  if (!exists) {
    // R13 WP4 TOCTOU: the PRAGMA check above and this ALTER are not atomic -
    // two concurrent ensures can both see the column missing and both ALTER.
    // The loser gets 'duplicate column name'; swallow ONLY that (same
    // predicate as addColumnIfMissing in modules/api-sync/sync-diagnostics.js)
    // and rethrow anything else. The PRAGMA fast path stays, so the warm
    // case still pays no ALTER.
    try {
      await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run()
    } catch (error) {
      const message = String(error?.message || '').toLowerCase()
      if (!message.includes('duplicate column') && !message.includes('already exists')) throw error
    }
  }
}

async function ensureSourceTablesInner(env) {
  await ensureOrderAnalyticsTable(env)
  await ensureReturnReverseLedgerTable(env)
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS order_fee_details (
      order_id TEXT PRIMARY KEY,
      platform TEXT,
      shop TEXT,
      source TEXT,
      fee_commission REAL,
      fee_payment REAL,
      fee_service REAL,
      fee_affiliate REAL,
      fee_piship REAL,
      fee_handling REAL,
      fee_ads REAL,
      fee_shipping REAL,
      tax_vat REAL,
      tax_pit REAL,
      total_fees REAL,
      settlement REAL,
      raw_data TEXT,
      updated_at TEXT DEFAULT (datetime('now', '+7 hours'))
    )
  `).run()
  // D1 quota 2026-10-30 (R04 Track A): retention lane Q12 filters
  // order_fee_details by updated_at. Created locally on first ensure run;
  // production creation needs a separately approved deploy.
  // Rollback: DROP INDEX IF EXISTS idx_order_fee_details_updated_at.
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_order_fee_details_updated_at ON order_fee_details(updated_at)`).run()
  // D1 quota 2026-10-30 (R05 Track 1, B7): the rebuild items load joins
  // order_items on order_id. This index was previously only in
  // ensureExternalApiTables (schema-core.js), which no cron-path code calls
  // before the rebuild; the rebuild calls ensureSourceTables (rebuild-core
  // line 304), so the index is created here too. The schema-core statement
  // is kept: duplicate IF NOT EXISTS is idempotent. Guarded on table
  // existence so ensureSourceTables never throws on a database that has
  // not created order_items yet (CREATE INDEX on a missing table errors).
  // Rollback: DROP INDEX IF EXISTS idx_order_items_order_id.
  const orderItemsInfo = await env.DB.prepare(`PRAGMA table_info(order_items)`).all()
  if ((orderItemsInfo.results || []).length) {
    await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id)`).run()
  }
  await resolveAdsDatabase(env).prepare(`
    CREATE TABLE IF NOT EXISTS marketplace_ads_campaign_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL,
      shop TEXT DEFAULT '',
      campaign_id TEXT DEFAULT '',
      campaign_name TEXT DEFAULT '',
      campaign_type TEXT DEFAULT '',
      product_sku TEXT DEFAULT '',
      product_name TEXT DEFAULT '',
      spend REAL DEFAULT 0,
      revenue REAL DEFAULT 0,
      orders INTEGER DEFAULT 0,
      impressions INTEGER DEFAULT 0,
      clicks INTEGER DEFAULT 0,
      ctr REAL DEFAULT 0,
      cpc REAL DEFAULT 0,
      cvr REAL DEFAULT 0,
      roas REAL DEFAULT 0,
      acos REAL DEFAULT 0,
      status TEXT DEFAULT '',
      snapshot_date TEXT DEFAULT '',
      raw_data TEXT DEFAULT '{}',
      updated_at TEXT DEFAULT (datetime('now', '+7 hours'))
    )
  `).run()
  await resolveAdsDatabase(env).prepare(`
    CREATE TABLE IF NOT EXISTS marketplace_ads_hourly_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL,
      shop TEXT DEFAULT '',
      snapshot_date TEXT DEFAULT '',
      hour INTEGER DEFAULT 0,
      spend REAL DEFAULT 0,
      revenue REAL DEFAULT 0,
      orders INTEGER DEFAULT 0,
      impressions INTEGER DEFAULT 0,
      clicks INTEGER DEFAULT 0,
      ctr REAL DEFAULT 0,
      cpc REAL DEFAULT 0,
      cvr REAL DEFAULT 0,
      roas REAL DEFAULT 0,
      raw_data TEXT DEFAULT '{}',
      updated_at TEXT DEFAULT (datetime('now', '+7 hours'))
    )
  `).run()
}

export async function ensureSourceTables(env) {
  await runFinanceSchemaEnsure(env, 'source-tables', () => ensureSourceTablesInner(env));
}
