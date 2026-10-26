import { cleanOrderText } from './status-workflow.js'

export function dirtyOrderItemMarkerSql(alias = 'oi') {
  return `(
    COALESCE(${alias}.product_name, '') LIKE '%Mã yêu cầu trả hàng%'
    OR COALESCE(${alias}.product_name, '') LIKE '%Ma yeu cau tra hang%'
    OR COALESCE(${alias}.variation_name, '') LIKE '%Mã yêu cầu trả hàng%'
    OR COALESCE(${alias}.variation_name, '') LIKE '%Ma yeu cau tra hang%'
    OR COALESCE(${alias}.sku, '') LIKE '%Mã yêu cầu trả hàng%'
    OR COALESCE(${alias}.sku, '') LIKE '%Ma yeu cau tra hang%'
    OR COALESCE(${alias}.product_name, '') LIKE '%Thiếu chi tiết sản phẩm%'
    OR COALESCE(${alias}.product_name, '') LIKE '%Thieu chi tiet san pham%'
    OR COALESCE(${alias}.variation_name, '') LIKE '%Thiếu chi tiết sản phẩm%'
    OR COALESCE(${alias}.variation_name, '') LIKE '%Thieu chi tiet san pham%'
    OR COALESCE(${alias}.sku, '') LIKE '%Thiếu chi tiết sản phẩm%'
    OR COALESCE(${alias}.sku, '') LIKE '%Thieu chi tiet san pham%'
  )`
}

export function comboUnitCostSql(productAlias) {
  return `(
    SELECT NULLIF(SUM(
      COALESCE(NULLIF(child.cost_real, 0), NULLIF(child.cost_invoice, 0), 0)
      * COALESCE(NULLIF(CAST(json_extract(component.value, '$.qty') AS REAL), 0), 1)
    ), 0)
    FROM json_each(${productAlias}.combo_items) component
    LEFT JOIN products child ON child.sku = json_extract(component.value, '$.sku')
    WHERE COALESCE(${productAlias}.is_combo, 0) = 1
      AND COALESCE(${productAlias}.combo_items, '') != ''
  )`
}

export function productCoreUnitCostSql(itemAlias = 'oi', orderAlias = 'oix', productAlias = 'p') {
  const variationMatchSql = `LOWER(COALESCE(v.platform, '')) = LOWER(COALESCE(${orderAlias}.platform, ''))
    AND (COALESCE(v.shop, '') = COALESCE(${orderAlias}.shop, '') OR COALESCE(v.shop, '') = '')
    AND (
      COALESCE(v.platform_sku, '') = COALESCE(${itemAlias}.sku, '')
      OR COALESCE(v.internal_sku, '') = COALESCE(${itemAlias}.sku, '')
      OR COALESCE(v.variation_name, '') = COALESCE(${itemAlias}.variation_name, '')
      OR COALESCE(v.product_name, '') = COALESCE(${itemAlias}.product_name, '')
    )`

  return `COALESCE(
    NULLIF(${productAlias}.cost_real, 0),
    ${comboUnitCostSql(productAlias)},
    NULLIF(${productAlias}.cost_invoice, 0),
    (
      SELECT COALESCE(
        NULLIF(p2.cost_real, 0),
        ${comboUnitCostSql('p2')},
        NULLIF(p2.cost_invoice, 0)
      )
      FROM product_variations v
      JOIN products p2 ON p2.sku = v.internal_sku
      WHERE ${variationMatchSql}
      ORDER BY datetime(COALESCE(NULLIF(v.updated_at, ''), '1970-01-01')) DESC
      LIMIT 1
    ),
    0
  )`
}

export function withItemCostReadModel(item = {}, order = {}, itemCount = 1) {
  const qty = Number(item.qty || 1) || 1
  const itemCost = Number(item.cost_real || item.item_cost_total || item.cogs_total || 0)
  const productCoreUnitCost = Number(item.product_core_unit_cost || item.product_core_cost || 0)
  const productCoreCost = productCoreUnitCost > 0 ? productCoreUnitCost * qty : 0
  const orderCost = Number(order.cost_real || order.item_cost_total || order.cogs_total || 0)
  const totalCost = itemCost > 0 ? itemCost : (productCoreCost > 0 ? productCoreCost : (itemCount === 1 && orderCost > 0 ? orderCost : 0))
  const hasCost = Number.isFinite(totalCost) && totalCost > 0
  const hasProductCore = Boolean(cleanOrderText(item.db_sku_check))
  return {
    ...item,
    unit_cost: hasCost ? totalCost / qty : null,
    item_cost_total: hasCost ? totalCost : null,
    cogs_total: hasCost ? totalCost : null,
    cost_source: itemCost > 0 ? 'cost_snapshot' : (productCoreCost > 0 ? 'product_core' : (hasCost ? 'order_snapshot' : 'missing')),
    mapping_status: hasProductCore ? 'mapped' : (hasCost ? 'combo_mapped' : 'unmapped'),
    cost_status: hasCost ? 'complete' : 'missing',
    show_update_mapping_button: !hasProductCore && !hasCost,
    show_update_cost_button: !hasCost
  }
}
