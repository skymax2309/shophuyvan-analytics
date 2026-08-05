import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'shv-order-core-'))
await fs.writeFile(path.join(tempRoot, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8')

function safeMirrorPath(relativePath) {
  return relativePath.replace(/^[.][.][\\/]/, '')
}

async function mirrorRepoFile(relativePath) {
  const sourceUrl = new URL(relativePath, import.meta.url)
  const targetPath = path.join(tempRoot, safeMirrorPath(relativePath).replace(/\//g, path.sep))
  await fs.mkdir(path.dirname(targetPath), { recursive: true })
  await fs.copyFile(sourceUrl, targetPath)
  return targetPath
}

await mirrorRepoFile('../apps/worker-api/src/core/orders/scan-code-core.js')
await mirrorRepoFile('../apps/worker-api/src/core/orders/status-mutation-core.js')
await mirrorRepoFile('../apps/worker-api/src/core/orders/order-audit-database-core.js')
await mirrorRepoFile('../apps/worker-api/src/core/orders/status-core.js')
await mirrorRepoFile('../apps/worker-api/src/core/orders/analytics-shared-core.js')
await mirrorRepoFile('../apps/worker-api/src/core/orders/job-queue-core.js')
await mirrorRepoFile('../apps/worker-api/src/core/orders/time-core.js')
await mirrorRepoFile('../apps/worker-api/src/core/orders/tiktok-seller-center-finance-payload-core.js')
await mirrorRepoFile('../apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js')
await mirrorRepoFile('../apps/worker-api/src/core/ads/ads-database-core.js')
await mirrorRepoFile('../apps/worker-api/src/core/logistics/tracking-core.js')
await mirrorRepoFile('../apps/worker-api/src/core/returns/reverse-core.js')
await mirrorRepoFile('../apps/worker-api/src/routes/api-sync/common/foundation-orders.js')
await mirrorRepoFile('../apps/worker-api/src/routes/api-sync/common/shop-auth.js')
await mirrorRepoFile('../apps/worker-api/src/routes/api-sync/shopee/returns/list.js')
await mirrorRepoFile('../apps/worker-api/src/routes/api-sync/shopee/returns/buyer-cancellation.js')

async function importWorkerModule(relativePath) {
  const targetPath = path.join(tempRoot, safeMirrorPath(relativePath).replace(/\//g, path.sep))
  return import(pathToFileURL(targetPath).href)
}

const { collectOrderScanCodes } = await importWorkerModule('../apps/worker-api/src/core/orders/scan-code-core.js')
const {
  guardMarketplaceWorkflowRollback,
  guardAutoPackagingEvidenceTransition,
  mutateOrderWorkflowState,
  normalizeRequestedWorkflowChange,
  preserveMarketplaceWorkflowProgress
} = await importWorkerModule('../apps/worker-api/src/core/orders/status-mutation-core.js')
const { upsertTiktokSellerCenterFinanceDetail } = await importWorkerModule('../apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js')
const { installApiSyncCommonFoundationOrders } = await importWorkerModule('../apps/worker-api/src/routes/api-sync/common/foundation-orders.js')
const { installApiSyncCommonShopAuth } = await importWorkerModule('../apps/worker-api/src/routes/api-sync/common/shop-auth.js')
const { installApiSyncShopeeReturnsList } = await importWorkerModule('../apps/worker-api/src/routes/api-sync/shopee/returns/list.js')
const { installBuyerCancellationActions } = await importWorkerModule('../apps/worker-api/src/routes/api-sync/shopee/returns/buyer-cancellation.js')

function createFakeWorkflowEnv(initialRow = {}) {
  const state = {
    row: {
      order_id: '',
      platform: 'shopee',
      shop: 'shop-a',
      oms_status: '',
      shipping_status: '',
      tracking_number: '',
      order_type: 'normal',
      cancel_reason: '',
      shipping_carrier: ''
    },
    audit: [],
    reverse_id: ''
  }
  Object.assign(state.row, initialRow)

  const env = {
    __state: state,
    DB: {
      prepare(sql) {
        const rawSql = String(sql || '')
        const normalizedSql = rawSql.replace(/\s+/g, ' ').trim()
        return {
          args: [],
          bind(...args) {
            this.args = args
            return this
          },
          async first() {
            if (normalizedSql.includes('FROM orders_v2') && normalizedSql.includes('order_id = ?')) {
              const hasOrderId = this.args.some(value => value === state.row.order_id)
              if (!hasOrderId) return null
              if (normalizedSql.includes("LOWER(COALESCE(platform, '')) = ?") && !this.args.some(value => value === state.row.platform)) {
                return null
              }
              if (normalizedSql.includes("LOWER(TRIM(COALESCE(shop, ''))) = LOWER(TRIM(?))") && !this.args.some(value => value === state.row.shop)) {
                return null
              }
              return { ...state.row }
            }
            if (normalizedSql.includes('FROM marketplace_return_reverse_ledger')) {
              return state.reverse_id ? { reverse_id: state.reverse_id } : null
            }
            return null
          },
          async all() {
            return { results: [] }
          },
          async run() {
            if (/^CREATE TABLE /i.test(normalizedSql) || /^CREATE INDEX /i.test(normalizedSql)) {
              return { meta: { changes: 0 } }
            }
            if (/^UPDATE orders_v2 SET /i.test(normalizedSql)) {
              const orderId = this.args[this.args.length - 1]
              if (orderId !== state.row.order_id) return { meta: { changes: 0 } }
              const setMatch = normalizedSql.match(/^UPDATE orders_v2 SET (.+) WHERE order_id = \?$/i)
              const assignments = String(setMatch?.[1] || '')
                .split(/,\s*(?=[a-z_][a-z0-9_]*\s*=)/i)
                .map(item => item.trim())
                .filter(Boolean)
              let bindIndex = 0
              for (const assignment of assignments) {
                const bindMatch = assignment.match(/^([a-z_][a-z0-9_]*)\s*=\s*\?$/i)
                if (bindMatch) {
                  state.row[bindMatch[1]] = this.args[bindIndex++]
                  continue
                }
                const touchMatch = assignment.match(/^([a-z_][a-z0-9_]*)\s*=\s*datetime\(/i)
                if (touchMatch) {
                  state.row[touchMatch[1]] = 'mocked_now'
                }
              }
              return { meta: { changes: 1 } }
            }
            return { meta: { changes: 0 } }
          }
        }
      }
    }
  }
  env.LOG_DB = {
    prepare(sql) {
      const normalizedSql = String(sql || '').replace(/\s+/g, ' ').trim()
      return {
        args: [],
        bind(...args) {
          this.args = args
          return this
        },
        async run() {
          if (/^CREATE TABLE /i.test(normalizedSql) || /^CREATE INDEX /i.test(normalizedSql)) {
            return { meta: { changes: 0 } }
          }
          if (normalizedSql.includes('INSERT INTO order_workflow_mutation_audit')) {
            state.audit.push({
              order_id: this.args[0],
              mutation_source: this.args[1],
              mutation_reason: this.args[2],
              mutation_status: this.args[3],
              block_reason: this.args[4],
              requested_oms_status: this.args[9],
              requested_shipping_status: this.args[10],
              next_oms_status: this.args[13],
              next_shipping_status: this.args[14]
            })
            return { meta: { changes: 1 } }
          }
          throw new Error(`Unexpected LOG_DB query: ${normalizedSql}`)
        }
      }
    }
  }
  return env
}

function createFakeTiktokDetailEnv() {
  const env = createFakeWorkflowEnv({
    order_id: '',
    platform: 'tiktok',
    shop: '',
    oms_status: '',
    shipping_status: '',
    shipping_carrier: '',
    tracking_number: '',
    order_type: 'normal',
    customer_name: '',
    customer_phone: '',
    source_mode: 'browser_sync',
    source_detail: ''
  })
  env.__state.feeRawData = ''
  env.__state.settlement = null
  const basePrepare = env.DB.prepare.bind(env.DB)
  env.DB.prepare = function prepare(sql) {
    const statement = basePrepare(sql)
    const normalizedSql = String(sql || '').replace(/\s+/g, ' ').trim()
    const baseFirst = statement.first?.bind(statement)
    const baseRun = statement.run?.bind(statement)
    statement.first = async function first() {
      if (normalizedSql.includes('FROM orders_v2')) {
        const orderId = this.args[0]
        if (!env.__state.row.order_id || env.__state.row.order_id !== orderId) return null
        return {
          ...env.__state.row,
          existing_fee_raw_data: env.__state.feeRawData,
          existing_settlement: env.__state.settlement,
          raw_data: env.__state.feeRawData,
          settlement: env.__state.settlement
        }
      }
      return baseFirst ? baseFirst() : null
    }
    statement.run = async function run() {
      if (normalizedSql.includes('INSERT INTO orders_v2')) {
        env.__state.row = {
          ...env.__state.row,
          order_id: this.args[0],
          platform: 'tiktok',
          shop: this.args[1],
          order_date: this.args[2],
          order_type: this.args[3],
          revenue: this.args[4],
          raw_revenue: this.args[5],
          shipping_status: this.args[8],
          shipping_carrier: this.args[9],
          tracking_number: this.args[10],
          customer_name: this.args[11],
          oms_status: this.args[12],
          source_mode: 'browser_sync',
          source_detail: this.args[13],
          source_updated_at: 'mocked_now'
        }
        return { meta: { changes: 1 } }
      }
      if (normalizedSql.includes('INSERT INTO order_fee_details')) {
        env.__state.settlement = this.args[12]
        env.__state.feeRawData = this.args[13]
        return { meta: { changes: 1 } }
      }
      if (normalizedSql.includes('INSERT INTO order_tracking_core')) {
        return { meta: { changes: 1 } }
      }
      if (/^UPDATE orders_v2 SET /i.test(normalizedSql) && normalizedSql.includes('CASE WHEN')) {
        return { meta: { changes: 1 } }
      }
      return baseRun ? baseRun() : { meta: { changes: 0 } }
    }
    return statement
  }
  return env
}

function createBuyerCancellationCore() {
  return {
    LAZADA_REVERSE_CANCEL_SELLER_DECIDE_PATH: '/api/lazada/reverse/cancel/seller-decide',
    SHOPEE_ORDER_HANDLE_BUYER_CANCELLATION_PATH: '/api/shopee/order/handle-buyer-cancellation',
    callLazadaWithShop: async () => ({ request_id: 'lazada-1', data: { ok: true } }),
    cleanText(value) {
      return String(value ?? '').replace(/\u00a0/g, ' ').trim()
    },
    ensureReturnReverseLedgerTable: async () => {},
    fetchShopeeJsonPost: async () => ({ request_id: 'shopee-1', response: { ok: true } }),
    getApiShops: async () => [{ api_shop_id: '1', access_token: 'token', shop_name: 'shop-a', api_partner_id: 'partner-1' }],
    getShopeeAppFromRow: () => ({}),
    signShopeeUrl: () => 'https://example.com'
  }
}

{
  const codes = collectOrderScanCodes('https://example.com/trace?order_sn=SPX123456789VN&tracking_no=VN99887766')
  assert.equal(codes[0], 'SPX123456789VN')
  assert.ok(codes.includes('VN99887766'))
}

{
  const codes = collectOrderScanCodes('{"trackingNumber":"TT2024001234","return_sn":"RET998877"}')
  assert.equal(codes[0], 'TT2024001234')
  assert.ok(codes.includes('RET998877'))
}

{
  const requested = normalizeRequestedWorkflowChange({ shipping_status: 'LOGISTICS_RETURN_PACKAGE_RECEIVED' })
  assert.equal(requested.oms_status, 'RETURN')
  assert.equal(requested.shipping_status, 'LOGISTICS_RETURN_PACKAGE_RECEIVED')
}

{
  const allowed = guardAutoPackagingEvidenceTransition({
    order_id: 'ORD-1',
    oms_status: 'PENDING',
    shipping_status: 'LOGISTICS_REQUEST_CREATED',
    order_type: 'normal'
  })
  assert.equal(allowed.ok, true)
}

{
  const blocked = guardAutoPackagingEvidenceTransition({
    order_id: 'ORD-2',
    oms_status: 'RETURN',
    shipping_status: 'LOGISTICS_RETURN_PACKAGE_RECEIVED',
    order_type: 'return'
  })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'return_workflow_cannot_auto_pack')
}

{
  const blocked = guardMarketplaceWorkflowRollback({
    order_id: 'ORD-ROLLBACK-1',
    oms_status: 'RETURN',
    shipping_status: 'LOGISTICS_IN_RETURN',
    order_type: 'return'
  }, {
    oms_status: 'PENDING',
    shipping_status: 'LOGISTICS_PENDING_ARRANGE',
    order_type: 'normal'
  })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'return_workflow_cannot_rollback')
}

{
  const allowed = guardMarketplaceWorkflowRollback({
    order_id: 'ORD-ROLLBACK-2',
    oms_status: 'COMPLETED',
    shipping_status: 'COMPLETED',
    order_type: 'normal'
  }, {
    oms_status: 'RETURN',
    shipping_status: 'RETURN_REFUND',
    order_type: 'return'
  })
  assert.equal(allowed.ok, true)
}

{
  const blocked = guardMarketplaceWorkflowRollback({
    order_id: 'ORD-ROLLBACK-RAW-TEXT',
    oms_status: 'SHIPPING',
    shipping_status: 'SHIPPED',
    order_type: 'normal'
  }, {
    oms_status: 'PENDING',
    shipping_status: 'Chờ lấy hàng',
    order_type: 'normal'
  })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'shipping_workflow_cannot_rollback_to_pending')
}

{
  const preserved = preserveMarketplaceWorkflowProgress({
    order_id: 'ORD-PRESERVE-RETURN',
    oms_status: 'RETURN',
    shipping_status: 'LOGISTICS_RETURN_PACKAGE_RECEIVED',
    order_type: 'return'
  }, {
    oms_status: 'RETURN',
    shipping_status: 'RETURN_REFUND',
    order_type: 'return'
  })
  assert.equal(preserved.oms_status, 'RETURN')
  assert.equal(preserved.shipping_status, 'LOGISTICS_RETURN_PACKAGE_RECEIVED')
}

{
  const preserved = preserveMarketplaceWorkflowProgress({
    order_id: 'ORD-PRESERVE-SHIPPING',
    oms_status: 'SHIPPING',
    shipping_status: 'TO_CONFIRM_RECEIVE',
    order_type: 'normal'
  }, {
    oms_status: 'SHIPPING',
    shipping_status: 'SHIPPED',
    order_type: 'normal'
  })
  assert.equal(preserved.oms_status, 'SHIPPING')
  assert.equal(preserved.shipping_status, 'TO_CONFIRM_RECEIVE')
}

{
  const preserved = preserveMarketplaceWorkflowProgress({
    order_id: 'ORD-PRESERVE-PENDING',
    oms_status: 'PENDING',
    shipping_status: 'LOGISTICS_PACKAGED',
    order_type: 'normal'
  }, {
    oms_status: 'PENDING',
    shipping_status: 'LOGISTICS_REQUEST_CREATED',
    order_type: 'normal'
  })
  assert.equal(preserved.oms_status, 'PENDING')
  assert.equal(preserved.shipping_status, 'LOGISTICS_PACKAGED')
}

{
  const env = createFakeTiktokDetailEnv()
  const result = await upsertTiktokSellerCenterFinanceDetail(env, {
    order_no: 'TIKTOK-REGRESSION-1',
    shop: '0909128999',
    raw_platform_status: 'LOGISTICS_PENDING_ARRANGE',
    display_status: 'Cho lay hang',
    gross_revenue: 120000,
    product_original_amount: 125000,
    product_revenue_after_shop_discount: 120000,
    buyer_shipping_paid: 0,
    seller_item_discount: 5000,
    platform_item_discount: 0,
    actual_income_available: false,
    actual_income: null,
    settlement_status: 'pending_settlement',
    finance_confidence: 'estimated',
    items: []
  })
  assert.equal(result.order_id, 'TIKTOK-REGRESSION-1')
  assert.ok(result.status === 'ok' || result.status === 'partial_error')
  if (env.__state.audit.length) {
    assert.equal(env.__state.audit.at(-1)?.mutation_status, 'applied')
  }
}

{
  const env = createFakeWorkflowEnv({
    order_id: 'ORD-NOOP',
    oms_status: 'RETURN',
    shipping_status: 'LOGISTICS_RETURN_PACKAGE_RECEIVED',
    tracking_number: 'TRACK-1',
    order_type: 'return'
  })
  const result = await mutateOrderWorkflowState(env, {
    orderId: 'ORD-NOOP',
    source: 'test.orderWorkflow',
    reason: 'noop_guard',
    requested: {
      oms_status: 'RETURN',
      shipping_status: 'LOGISTICS_RETURN_PACKAGE_RECEIVED',
      tracking_number: 'TRACK-1'
    }
  })
  assert.equal(result.status, 'skipped_no_change')
  assert.equal(result.changed, false)
  assert.equal(result.audit_recorded, false)
  assert.equal(env.__state.audit.length, 0)
}

{
  const env = createFakeWorkflowEnv({
    order_id: 'ORD-NOOP-AUDITED',
    oms_status: 'RETURN',
    shipping_status: 'LOGISTICS_RETURN_PACKAGE_RECEIVED',
    tracking_number: 'TRACK-2',
    order_type: 'return'
  })
  const result = await mutateOrderWorkflowState(env, {
    orderId: 'ORD-NOOP-AUDITED',
    source: 'test.orderWorkflow',
    reason: 'noop_guard_explicit_audit',
    auditNoChange: true,
    requested: {
      oms_status: 'RETURN',
      shipping_status: 'LOGISTICS_RETURN_PACKAGE_RECEIVED',
      tracking_number: 'TRACK-2'
    }
  })
  assert.equal(result.status, 'skipped_no_change')
  assert.equal(result.changed, false)
  assert.equal(result.audit_recorded, true)
  assert.equal(env.__state.audit.at(-1)?.mutation_status, 'skipped_no_change')
}

{
  const core = { calcProfit: () => ({}), getCostSettings: async () => ({}) }
  installApiSyncCommonFoundationOrders(core)
  const env = createFakeWorkflowEnv({
    order_id: 'ORD-SYNC-BLOCK',
    oms_status: 'RETURN',
    shipping_status: 'LOGISTICS_IN_RETURN',
    tracking_number: 'TRACK-KEEP',
    order_type: 'return'
  })
  const changed = await core.updateSyncedOrder(env, 'ORD-SYNC-BLOCK', {
    oms: 'PENDING',
    shipping: 'LOGISTICS_PENDING_ARRANGE',
    type: 'normal',
    reason: 'stale_sync'
  }, '', '')
  assert.equal(changed, 0)
  assert.equal(env.__state.row.oms_status, 'RETURN')
  assert.equal(env.__state.row.last_status_sync_status, 'blocked')
  assert.equal(env.__state.row.last_status_sync_error, 'return_workflow_cannot_rollback')
  assert.equal(env.__state.audit.at(-1)?.mutation_status, 'blocked')
}

{
  const core = { calcProfit: () => ({}), getCostSettings: async () => ({}) }
  installApiSyncCommonFoundationOrders(core)
  const env = createFakeWorkflowEnv({
    order_id: 'ORD-SYNC-STATUS-META',
    oms_status: 'PENDING',
    shipping_status: 'LOGISTICS_REQUEST_CREATED',
    tracking_number: '',
    order_type: 'normal'
  })
  const changed = await core.updateSyncedOrder(env, 'ORD-SYNC-STATUS-META', {
    oms: 'PENDING',
    shipping: 'LOGISTICS_PACKAGED',
    type: 'normal'
  }, 'SPX Express', 'SPX-META-1')
  assert.equal(changed, 1)
  assert.equal(env.__state.row.shipping_status, 'LOGISTICS_PACKAGED')
  assert.equal(env.__state.row.tracking_number, 'SPX-META-1')
  assert.equal(env.__state.row.last_status_sync_at, 'mocked_now')
  assert.equal(env.__state.row.last_status_sync_status, 'ok')
  assert.equal(env.__state.row.last_status_sync_error, '')
  assert.equal(env.__state.row.status_source, 'api_open_platform_sync')
  assert.equal(env.__state.row.status_changed_at, 'mocked_now')
}

{
  const captured = { sql: '' }
  const core = {
    cleanText: value => String(value ?? '').trim(),
    listApiCapableShopCredentials: async () => []
  }
  installApiSyncCommonShopAuth(core)
  const env = {
    DB: {
      prepare(sql) {
        captured.sql = String(sql)
        return {
          bind() {
            return this
          },
          async all() {
            return { results: [] }
          }
        }
      }
    }
  }
  await core.getRecentOpenOrders(env, 'shopee', {
    shop_name: 'shop-a',
    user_name: '',
    api_shop_id: '1'
  }, 20)
  assert.match(captured.sql, /last_status_sync_at/)
  assert.match(captured.sql, /1970-01-01 00:00:00/)
  assert.match(captured.sql, /ASC/)
}

{
  const core = {
    SHOPEE_RETURNS_GET_RETURN_DETAIL_PATH: '',
    SHOPEE_RETURNS_GET_RETURN_LIST_PATH: '',
    SHOPEE_RETURNS_GET_REVERSE_TRACKING_INFO_PATH: '',
    adsNumber: value => Number(value || 0),
    cleanEpochSeconds: value => Number(value || 0),
    cleanText(value) {
      return String(value ?? '').replace(/\u00a0/g, ' ').trim()
    },
    cleanYmd: value => String(value || '').trim(),
    compactJson(value) {
      return JSON.stringify(value ?? {})
    },
    dateYmd() {
      return '2026-07-02'
    },
    ensureShopeeReturnsTable: async () => {},
    fetchShopeeJson: async () => ({}),
    firstText(...values) {
      return values.find(value => String(value ?? '').trim()) || ''
    },
    getApiShops: async () => [],
    getShopeeAppFromRow: () => ({}),
    roundAds: value => Number(value || 0),
    signShopeeUrl: () => '',
    unixToIso: () => '',
    ymdToBangkokEpoch: () => 0
  }
  installApiSyncShopeeReturnsList(core)
  const env = createFakeWorkflowEnv({
    order_id: 'ORD-RETURN-ALLOW',
    oms_status: 'COMPLETED',
    shipping_status: 'COMPLETED',
    tracking_number: '',
    order_type: 'normal',
    source_mode: '',
    source_detail: '',
    return_received_at: ''
  })
  const updated = await core.applyReturnLedgerRowsToOrders(env, [{
    order_id: 'ORD-RETURN-ALLOW',
    platform: 'shopee',
    shop: 'shop-a',
    tracking_number: 'TRACK-RETURN',
    reverse_status: 'IN_RETURN',
    source_detail: 'marketplace return/reverse sync'
  }])
  assert.equal(updated, 1)
  assert.equal(env.__state.row.oms_status, 'RETURN')
  assert.equal(env.__state.row.shipping_status, 'LOGISTICS_IN_RETURN')
  assert.equal(env.__state.row.order_type, 'return')
}

{
  const env = createFakeWorkflowEnv({
    order_id: 'ORD-CANCEL-ACCEPT',
    platform: 'shopee',
    shop: 'shop-a',
    oms_status: 'PENDING',
    shipping_status: 'IN_CANCEL',
    tracking_number: '',
    order_type: 'normal',
    cancel_reason: ''
  })
  const core = createBuyerCancellationCore()
  installBuyerCancellationActions(core)
  const result = await core.updateLocalBuyerCancellationDecision(env, env.__state.row, 'ACCEPT')
  assert.equal(result.status, 'applied')
  assert.equal(env.__state.row.oms_status, 'CANCELLED')
  assert.equal(env.__state.row.shipping_status, 'CANCELLED')
  assert.equal(env.__state.row.order_type, 'cancel')
  assert.notEqual(String(env.__state.row.cancel_reason || ''), '')
  assert.equal(env.__state.audit.at(-1)?.mutation_status, 'applied')
}

{
  const env = createFakeWorkflowEnv({
    order_id: 'ORD-CANCEL-BLOCK',
    platform: 'shopee',
    shop: 'shop-a',
    oms_status: 'RETURN',
    shipping_status: 'LOGISTICS_RETURN_PACKAGE_RECEIVED',
    tracking_number: 'TRACK-2',
    order_type: 'return'
  })
  const core = createBuyerCancellationCore()
  installBuyerCancellationActions(core)
  const result = await core.handleBuyerCancellationDecision(env, {
    platform: 'shopee',
    order_id: 'ORD-CANCEL-BLOCK',
    shop: 'shop-a',
    operation: 'ACCEPT'
  })
  assert.equal(result.status, 'blocked')
  assert.equal(result.sent_to_shopee, false)
  assert.equal(result.local_status?.shipping_status, 'LOGISTICS_RETURN_PACKAGE_RECEIVED')
}

console.log('test-order-workflow-guard: ok')
