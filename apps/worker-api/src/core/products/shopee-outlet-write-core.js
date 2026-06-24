function cleanShopeeOutletText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function numberFlag(value, defaultValue = false) {
  if (value === undefined || value === null || value === '') return defaultValue
  if (typeof value === 'boolean') return value
  const normalized = cleanShopeeOutletText(value).toLowerCase()
  if (['1', 'true', 'yes', 'on', 'y'].includes(normalized)) return true
  if (['0', 'false', 'no', 'off', 'n'].includes(normalized)) return false
  return defaultValue
}

function numericId(value) {
  const text = cleanShopeeOutletText(value)
  if (!/^\d+$/.test(text)) return text
  const number = Number(text)
  return Number.isSafeInteger(number) ? number : text
}

function cloneOutletObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return { ...value }
}

function normalizeOutletModel(model = {}) {
  const next = cloneOutletObject(model)
  const hadSellerStock = Array.isArray(next.seller_stock) && next.seller_stock.length > 0
  delete next.seller_stock
  delete next.stock_info
  return {
    model: next,
    stockRemoved: hadSellerStock ? 1 : 0
  }
}

function normalizeOutletPublishItem(row = {}) {
  const item = cloneOutletObject(row.publish_item)
  const models = Array.isArray(item.model) ? item.model : []
  let removedStockFields = 0
  const normalizedModels = models.map((model) => {
    const normalized = normalizeOutletModel(model)
    removedStockFields += normalized.stockRemoved
    return normalized.model
  })
  return {
    mart_item_id: numericId(row.mart_item_id),
    outlet_shop_id: numericId(row.outlet_shop_id),
    publish_item: {
      ...item,
      model: normalizedModels
    },
    removed_stock_fields: removedStockFields
  }
}

export function buildShopeeOutletPublishBatchRequest(input = {}) {
  const sourceItems = Array.isArray(input.item_list)
    ? input.item_list
    : Array.isArray(input.items)
      ? input.items
      : (input.mart_item_id || input.outlet_shop_id || input.publish_item)
        ? [input]
        : []
  let removedStockFields = 0
  const itemList = sourceItems
    .map(normalizeOutletPublishItem)
    .filter((row) => cleanShopeeOutletText(row.mart_item_id) && cleanShopeeOutletText(row.outlet_shop_id))
    .map((row) => {
      removedStockFields += Number(row.removed_stock_fields || 0)
      return {
        mart_item_id: row.mart_item_id,
        outlet_shop_id: row.outlet_shop_id,
        publish_item: row.publish_item
      }
    })
  return {
    request_body: { item_list: itemList },
    item_count: itemList.length,
    removed_stock_fields: removedStockFields,
    stock_rule: 'stock_ignored_by_shopee_when_publish_to_outlet_shop'
  }
}

export function buildShopeeBatchTaskLookup(input = {}) {
  const taskId = numericId(input.task_id || input.publish_task_id || input.taskId || input.publishTaskId)
  const taskType = Number(input.task_type || input.taskType || 3) || 3
  return {
    request_params: {
      task_type: taskType,
      task_id: taskId
    },
    task_type: taskType,
    task_id: taskId
  }
}

export function summarizeShopeeBatchTaskResult(response = {}) {
  const successList = Array.isArray(response.success_list) ? response.success_list : []
  const failedList = Array.isArray(response.failed_list) ? response.failed_list : []
  return {
    publish_status: Number(response.publish_status || 0) || 0,
    success_count: successList.length,
    failed_count: failedList.length,
    finished: Number(response.publish_status || 0) === 2,
    success_list: successList,
    failed_list: failedList
  }
}

export function isShopeeDryRun(input = {}) {
  return numberFlag(input.dry_run ?? input.dryRun, true)
}

export function isShopeeWriteConfirmed(input = {}) {
  return numberFlag(input.confirm_write ?? input.confirmWrite, false)
}
