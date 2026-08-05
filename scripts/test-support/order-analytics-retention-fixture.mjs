export function buildOrderAnalyticsRows(count) {
  return Array.from({ length: count }, (_, index) => ({
    order_sn: `OA-${index + 1}`,
    platform: 'tiktok',
    shop: '0909128999',
    order_date: '2026-01-05',
    computed_at: '2026-01-12 00:00:00',
    warning: '',
    source_json: JSON.stringify({
      source_marker: 'finance_core.rebuild',
      calc_version: 'finance-v1',
      revenue_formula: 'gross - discount',
      profit_basis_formula: 'actual_income - cogs - ads',
      shop_discount_double_count_guard: 'guard',
      taxonomy: {
        actual_income: 210000,
        estimated_income: 205000,
        actual_income_available: true,
        settlement_status: 'settled',
        profit_status: 'ok',
        piship_fee: 12000
      },
      actual_income_source: 'payment_api',
      actual_income_available: true,
      actual_income_value: 210000,
      estimated_income: 205000,
      profit_income_amount: 210000,
      revenue_basis: 280000,
      finance_refund_amount: 0,
      refund_in_net: 0,
      payment_api_already_net_of_refund: false,
      returns_source: 'none',
      ads_source: 'marketplace_ads_campaign_snapshots',
      ads_allocation_method: 'ads_api_product_sku_daily',
      ads_cpo_basis: 'sku_daily_orders',
      ads_cpo_denominator: 2,
      ads_cpo_total_spend: 60000,
      ads_cpo_components: [{ sku: `SKU-${index + 1}`, spend: 60000, orders: 2, cpo: 30000 }],
      items: Array.from({ length: 4 }, (_, itemIndex) => ({
        sku: `SKU-${index + 1}-${itemIndex + 1}`,
        qty: 1,
        product_name: `Product ${itemIndex + 1}`
      }))
    })
  }))
}
