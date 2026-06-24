import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { applyOrderFeePhase1ToOrderRow } from '../../apps/worker-api/src/core/orders/fee-phase1-core.js'
import { normalizeOrderListRowForCore, normalizeOrderReadModel } from '../../apps/worker-api/src/core/orders/read-core.js'
import { buildOrderFinanceTaxonomy } from '../../apps/worker-api/src/core/orders/finance-taxonomy-core.js'
import { buildTiktokSellerCenterRawData, normalizeTiktokSellerCenterDetailPayload } from '../../apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js'

import { repoFile } from './shared.mjs'

function shopeeApiLabelCapability() {
  return {
    label_download_mode: 'api_document_generation_then_download',
    label_download_supported: true,
    label_download_read_only: true,
    label_download_requires_manual: false
  }
}

function normalizeShopeeOrder(row) {
  return normalizeOrderReadModel({
    platform: 'shopee',
    source_mode: 'api',
    shop: 'chihuy2309',
    raw_platform_status: 'READY_TO_SHIP',
    shipping_status: 'LOGISTICS_REQUEST_CREATED',
    shipping_carrier: 'SPX Express',
    fee_source: 'shopee.payment.get_escrow_detail',
    actual_income_available: true,
    ...shopeeApiLabelCapability(),
    ...row
  })
}

export function runOrderFinanceLocks({ pass }) {
  const shopeeTrackingNoLabel = normalizeShopeeOrder({
    order_id: 'SHOPEE-TRACKING-NO-LABEL',
    tracking_number: 'SPXVNTRACKED',
    tracking_core_tracking_number: 'SPXVNTRACKED',
    label_file_path: '',
    last_label_error: 'pending_document_generation'
  })
  assert.equal(shopeeTrackingNoLabel.tracking_sync_status, 'complete')
  assert.match(shopeeTrackingNoLabel.label_sync_status, /pending_document_generation|pending_retry|not_ready|document_generating/)
  assert.equal(shopeeTrackingNoLabel.operation_sync_status, 'waiting_label_file')
  assert.equal(shopeeTrackingNoLabel.oms_processing_bucket, 'waiting_label')
  assert.notEqual(shopeeTrackingNoLabel.left_nav_subgroup, 'Chưa Xử Lý')
  pass('shopee_tracking_present_label_missing', {
    tracking_sync_status: shopeeTrackingNoLabel.tracking_sync_status,
    label_sync_status: shopeeTrackingNoLabel.label_sync_status,
    oms_processing_bucket: shopeeTrackingNoLabel.oms_processing_bucket,
    left_nav_subgroup: shopeeTrackingNoLabel.left_nav_subgroup
  })

  const shopeeNoTracking = normalizeShopeeOrder({
    order_id: 'SHOPEE-NO-TRACKING',
    tracking_number: '',
    tracking_core_tracking_number: '',
    label_file_path: '',
    last_label_error: 'pending_document_generation'
  })
  assert.equal(shopeeNoTracking.tracking_sync_status, 'missing')
  assert.equal(shopeeNoTracking.operation_sync_status, 'pending_label')
  assert.equal(shopeeNoTracking.oms_processing_bucket, 'unprocessed')
  assert.equal(shopeeNoTracking.left_nav_subgroup, 'Chưa Xử Lý')
  pass('shopee_tracking_missing_unprocessed', {
    tracking_sync_status: shopeeNoTracking.tracking_sync_status,
    oms_processing_bucket: shopeeNoTracking.oms_processing_bucket,
    left_nav_subgroup: shopeeNoTracking.left_nav_subgroup
  })

  const shopeeNoTrackingHtmlLabel = normalizeShopeeOrder({
    order_id: '26052234JG8TET',
    tracking_number: '',
    tracking_core_tracking_number: '',
    label_file_path: 'labels/26052234JG8TET.html',
    label_content_type: 'text/html'
  })
  assert.equal(shopeeNoTrackingHtmlLabel.tracking_sync_status, 'missing')
  assert.equal(shopeeNoTrackingHtmlLabel.label_valid, false)
  assert.equal(shopeeNoTrackingHtmlLabel.label_status, 'missing')
  assert.notEqual(shopeeNoTrackingHtmlLabel.label_status, 'downloaded')
  assert.equal(shopeeNoTrackingHtmlLabel.shipping_label_url, '')
  pass('shopee_no_tracking_html_label_not_downloaded_26052234JG8TET', {
    tracking_sync_status: shopeeNoTrackingHtmlLabel.tracking_sync_status,
    label_status: shopeeNoTrackingHtmlLabel.label_status,
    label_valid: shopeeNoTrackingHtmlLabel.label_valid
  })

  const shopeeTrackingHtmlLabel = normalizeShopeeOrder({
    order_id: '2605212129FVB4',
    tracking_number: 'SPXVN068204398575',
    tracking_core_tracking_number: 'SPXVN068204398575',
    label_file_path: 'labels/2605212129FVB4.html',
    label_content_type: 'text/html'
  })
  assert.equal(shopeeTrackingHtmlLabel.tracking_sync_status, 'complete')
  assert.equal(shopeeTrackingHtmlLabel.label_valid, false)
  assert.equal(shopeeTrackingHtmlLabel.label_status, 'missing_file')
  assert.equal(shopeeTrackingHtmlLabel.operation_sync_status, 'waiting_label_file')
  assert.equal(shopeeTrackingHtmlLabel.oms_processing_bucket, 'waiting_label')
  assert.equal(shopeeTrackingHtmlLabel.shipping_label_url, '')
  pass('shopee_tracking_html_label_waiting_label_2605212129FVB4', {
    tracking_sync_status: shopeeTrackingHtmlLabel.tracking_sync_status,
    label_status: shopeeTrackingHtmlLabel.label_status,
    label_valid: shopeeTrackingHtmlLabel.label_valid,
    oms_processing_bucket: shopeeTrackingHtmlLabel.oms_processing_bucket
  })

  const shopeeLostFieldRaw = {
    order_income: {
      buyer_payment_method: 'ShopeePay',
      order_discounted_price: 78000,
      seller_discount: 12000,
      buyer_paid_shipping_fee: 16500,
      escrow_amount: 58020,
      escrow_amount_after_adjustment: 58020,
      voucher_from_seller: 0,
      voucher_from_shopee: 0
    },
    buyer_payment_info: {
      buyer_total_amount: 94500,
      shipping_fee: 16500,
      shopee_voucher: 0
    }
  }
  const shopeeLostFieldReadModel = normalizeOrderListRowForCore(applyOrderFeePhase1ToOrderRow({
    order_id: '2605211PH999WY',
    platform: 'shopee',
    shop: 'chihuy2309',
    revenue: 94500,
    fee_source: 'shopee.payment.get_escrow_detail',
    fee_raw_data: JSON.stringify(shopeeLostFieldRaw),
    payment_method: 'ShopeePay',
    payment_method_source: 'order_fee_details.raw_data',
    label_file_path: 'labels/2605211PH999WY.pdf',
    tracking_number: 'SPXVN2605211'
  }))
  assert.equal(shopeeLostFieldReadModel.payment_method_display, 'ShopeePay')
  assert.equal(shopeeLostFieldReadModel.payment_method_source, 'order_fee_details.raw_data')
  assert.equal(shopeeLostFieldReadModel.product_original_amount, 90000)
  assert.match(shopeeLostFieldReadModel.product_original_amount_source, /derived|raw_data|Finance Core/)
  assert.notEqual(shopeeLostFieldReadModel.finance_source, 'cost_setting_fallback')
  pass('shopee_api_finance_lineage_2605211PH999WY', {
    payment_method_source: shopeeLostFieldReadModel.payment_method_source,
    product_original_amount: shopeeLostFieldReadModel.product_original_amount,
    product_original_amount_source: shopeeLostFieldReadModel.product_original_amount_source,
    finance_source: shopeeLostFieldReadModel.finance_source
  })

  const shopeeFinanceRegression = buildOrderFinanceTaxonomy({
    order_id: '260520VPM23704',
    platform: 'shopee',
    revenue: 85220,
    fee_source: 'shopee_seller_center_detail',
    fee_raw_data: JSON.stringify({
      order_income: {
        order_discounted_price: 99000,
        buyer_paid_shipping_fee: 8000,
        escrow_amount: 70030,
        escrow_amount_after_adjustment: 70030,
        voucher_from_seller: 6534
      },
      buyer_payment_info: {
        buyer_total_amount: 85220,
        shopee_voucher: -21780,
        shipping_fee: 8000
      }
    })
  }, [{ order_id: '260520VPM23704', revenue_line: 99000 }])
  assert.equal(shopeeFinanceRegression.actual_income, 70030)
  assert.equal(shopeeFinanceRegression.product_revenue_after_shop_discount, 99000)
  assert.equal(shopeeFinanceRegression.buyer_shipping_paid, 8000)
  assert.equal(shopeeFinanceRegression.platform_voucher_total, 21780)
  assert.equal(shopeeFinanceRegression.buyer_total_paid, 85220)
  assert.equal(shopeeFinanceRegression.seller_cofunded_voucher_amount, 6534)
  pass('shopee_finance_260520VPM23704', {
    actual_income: shopeeFinanceRegression.actual_income,
    product_after_discount: shopeeFinanceRegression.product_revenue_after_shop_discount,
    buyer_shipping_paid: shopeeFinanceRegression.buyer_shipping_paid,
    platform_voucher: shopeeFinanceRegression.platform_voucher_total,
    buyer_paid: shopeeFinanceRegression.buyer_total_paid,
    seller_cofunded_voucher: shopeeFinanceRegression.seller_cofunded_voucher_amount
  })

  const tiktokFinanceNormalized = normalizeTiktokSellerCenterDetailPayload({
    url: 'https://seller-vn.tiktok.com/finance/transactions?orderOrSkuId=584123080227784403',
    header_order_no: '584123080227784403',
    finance_source: 'tiktok_seller_center_finance_transaction',
    fields: {
      product_revenue_after_shop_discount: 89000,
      estimated_fee_total: 21245,
      transaction_fee: 5340,
      commission_fee: 11570,
      handling_fee: 3000,
      tax_vat: 890,
      tax_pit: 445,
      settlement_total: 67755,
      actual_income: null
    },
    actual_income_available: false,
    settlement_status: 'pending_settlement'
  })
  const tiktokFinanceTaxonomy = buildOrderFinanceTaxonomy({
    order_id: '584123080227784403',
    platform: 'tiktok',
    revenue: 89000,
    fee_source: 'tiktok_seller_center_finance_transaction',
    fee_raw_data: JSON.stringify(buildTiktokSellerCenterRawData(tiktokFinanceNormalized)),
    fee_detail_settlement: 1620
  }, [{ order_id: '584123080227784403', revenue_line: 89000 }])
  assert.equal(tiktokFinanceTaxonomy.finance_source, 'tiktok_seller_center_finance_transaction')
  assert.equal(tiktokFinanceTaxonomy.estimated_income, 67755)
  assert.equal(tiktokFinanceTaxonomy.actual_income, null)
  assert.equal(tiktokFinanceTaxonomy.ops_cost_setting_total, 0)
  assert.equal(tiktokFinanceTaxonomy.sfr_service_fee, 1620)
  pass('tiktok_finance_584123080227784403', {
    finance_source: tiktokFinanceTaxonomy.finance_source,
    estimated_income: tiktokFinanceTaxonomy.estimated_income,
    actual_income: tiktokFinanceTaxonomy.actual_income,
    sfr_service_fee: tiktokFinanceTaxonomy.sfr_service_fee
  })

  const observedZero = normalizeTiktokSellerCenterDetailPayload({
    url: 'https://seller-vn.tiktok.com/finance/transactions?orderOrSkuId=584123080227784403',
    header_order_no: '584123080227784403',
    finance_source: 'tiktok_seller_center_finance_transaction',
    fields: {
      product_revenue_after_shop_discount: 89000,
      buyer_shipping_paid: 0,
      settlement_total: 67755,
      actual_income: null
    },
    actual_income_available: false,
    settlement_status: 'pending_settlement'
  })
  assert.equal(observedZero.buyer_shipping_paid, 0)
  assert.equal(observedZero.field_meta.buyer_shipping_paid.confidence, 'observed_zero')
  pass('tiktok_observed_zero_shipping', {
    buyer_shipping_paid: observedZero.buyer_shipping_paid,
    confidence: observedZero.field_meta.buyer_shipping_paid.confidence,
    source: observedZero.field_meta.buyer_shipping_paid.source
  })

  const missingMoney = buildOrderFinanceTaxonomy({
    order_id: 'MISSING-MONEY',
    platform: 'tiktok',
    revenue: 89000,
    fee_source: 'tiktok_seller_center_finance_transaction',
    fee_raw_data: JSON.stringify(buildTiktokSellerCenterRawData(observedZero))
  }, [{ order_id: 'MISSING-MONEY', revenue_line: 89000 }])
  const omsFeeRenderSource = readFileSync(repoFile('apps/fe/js/modules/oms-fee-render.js'), 'utf8')
  assert.equal(missingMoney.product_original_amount, null)
  assert.equal(missingMoney.fields.product_original_amount.value, null)
  assert.ok(omsFeeRenderSource.includes('Chưa có dữ liệu'))
  pass('missing_money_field', {
    product_original_amount: missingMoney.product_original_amount,
    source: missingMoney.fields.product_original_amount.source,
    ui_label: 'Chưa có dữ liệu'
  })

  const tiktokSellerBreakdown584117 = normalizeTiktokSellerCenterDetailPayload({
    url: 'https://seller-vn.tiktok.com/finance/transactions?orderOrSkuId=584117718394898329',
    header_order_no: '584117718394898329',
    finance_source: 'tiktok_seller_center_detail',
    payment_method: 'COD',
    fields: {
      product_original_amount: 65000,
      product_revenue_after_shop_discount: 65000,
      buyer_shipping_paid: 0,
      gross_revenue: 65000,
      buyer_total_paid: 65000,
      sfr_service_fee: 1620,
      actual_income: null
    },
    actual_income_available: false,
    settlement_status: 'pending_settlement'
  })
  const tiktokSellerRaw584117 = buildTiktokSellerCenterRawData(tiktokSellerBreakdown584117)
  const tiktokSellerTaxonomy584117 = buildOrderFinanceTaxonomy({
    order_id: '584117718394898329',
    platform: 'tiktok',
    revenue: 65000,
    raw_revenue: 65000,
    fee_source: 'tiktok_seller_center_detail',
    fee_raw_data: JSON.stringify(tiktokSellerRaw584117),
    payment_method: 'COD',
    fee_piship: 1620
  }, [{ order_id: '584117718394898329', revenue_line: 65000 }])
  const tiktokSellerRead584117 = normalizeOrderListRowForCore(applyOrderFeePhase1ToOrderRow({
    order_id: '584117718394898329',
    platform: 'tiktok',
    shop: '0909128999',
    revenue: 65000,
    raw_revenue: 65000,
    fee_source: 'tiktok_seller_center_detail',
    fee_raw_data: JSON.stringify(tiktokSellerRaw584117),
    payment_method: 'COD',
    payment_method_source: 'order_fee_details.raw_data',
    fee_piship: 1620
  }, [{ order_id: '584117718394898329', revenue_line: 65000 }]))
  assert.equal(tiktokSellerRead584117.payment_method_display, 'COD')
  assert.equal(tiktokSellerRead584117.product_original_amount, 65000)
  assert.equal(tiktokSellerTaxonomy584117.product_revenue_after_shop_discount, 65000)
  assert.equal(tiktokSellerTaxonomy584117.buyer_shipping_paid, 0)
  assert.equal(tiktokSellerTaxonomy584117.estimated_income, 63380)
  assert.equal(tiktokSellerTaxonomy584117.actual_income, null)
  assert.equal(tiktokSellerTaxonomy584117.sfr_service_fee, 1620)
  assert.equal(tiktokSellerTaxonomy584117.piship_fee, 1620)
  assert.equal(tiktokSellerTaxonomy584117.ops_cost_setting_total, 1620)
  assert.equal(tiktokSellerTaxonomy584117.finance_source, 'tiktok_seller_center_detail')
  assert.ok(omsFeeRenderSource.includes("feePanelRow('Phí SFR'"))
  assert.ok(!omsFeeRenderSource.includes('Shop chưa có API phí sàn'))
  pass('tiktok_seller_center_breakdown_584117718394898329', {
    payment_method: tiktokSellerRead584117.payment_method_display,
    product_original_amount: tiktokSellerRead584117.product_original_amount,
    product_after_discount: tiktokSellerTaxonomy584117.product_revenue_after_shop_discount,
    buyer_shipping_paid: tiktokSellerTaxonomy584117.buyer_shipping_paid,
    estimated_income: tiktokSellerTaxonomy584117.estimated_income,
    actual_income: tiktokSellerTaxonomy584117.actual_income,
    sfr_service_fee: tiktokSellerTaxonomy584117.sfr_service_fee,
    piship_fee: tiktokSellerTaxonomy584117.piship_fee,
    finance_source: tiktokSellerTaxonomy584117.finance_source
  })

  const tiktokSellerBreakdown584116 = normalizeTiktokSellerCenterDetailPayload({
    url: 'https://seller-vn.tiktok.com/finance/transactions?orderOrSkuId=584116980455670898',
    header_order_no: '584116980455670898',
    finance_source: 'tiktok_seller_center_detail',
    payment_method: 'COD',
    fields: {
      product_original_amount: 75000,
      product_revenue_after_shop_discount: 75000,
      buyer_shipping_paid: 0,
      gross_revenue: 75000,
      buyer_total_paid: 75000,
      transaction_fee: 5340,
      commission_fee: 11570,
      handling_fee: 3000,
      tax_vat: 890,
      tax_pit: 445,
      sfr_service_fee: 1620,
      estimated_income: 52135,
      actual_income: null
    },
    actual_income_available: false,
    settlement_status: 'pending_settlement'
  })
  const tiktokSellerRaw584116 = buildTiktokSellerCenterRawData(tiktokSellerBreakdown584116)
  const tiktokSellerRead584116 = normalizeOrderListRowForCore(applyOrderFeePhase1ToOrderRow({
    order_id: '584116980455670898',
    platform: 'tiktok',
    shop: '0909128999',
    revenue: 75000,
    raw_revenue: 75000,
    fee_source: 'tiktok_seller_center_detail',
    fee_raw_data: JSON.stringify(tiktokSellerRaw584116),
    payment_method: 'COD',
    payment_method_source: 'order_fee_details.raw_data',
    fee_detail_commission: 11570,
    fee_detail_payment: 5340,
    fee_detail_handling: 3000,
    fee_detail_tax_vat: 890,
    fee_detail_tax_pit: 445,
    fee_piship: 1620
  }, [{ order_id: '584116980455670898', revenue_line: 75000 }]))
  const tiktokSellerTaxonomy584116 = tiktokSellerRead584116.fee_breakdown.taxonomy
  const tiktok584116ApiFeeRows = tiktokSellerRead584116.fee_breakdown.groups
    .find(group => group.key === 'api_fee')?.rows || []
  const tiktok584116TaxRows = tiktokSellerRead584116.fee_breakdown.groups
    .find(group => group.key === 'api_tax')?.rows || []
  assert.equal(tiktokSellerRead584116.payment_method_display, 'COD')
  assert.equal(tiktokSellerRead584116.product_original_amount, 75000)
  assert.equal(tiktokSellerTaxonomy584116.buyer_shipping_paid, 0)
  assert.equal(tiktokSellerTaxonomy584116.estimated_income, 52135)
  assert.equal(tiktokSellerTaxonomy584116.actual_income, null)
  assert.equal(tiktokSellerTaxonomy584116.sfr_service_fee, 1620)
  assert.equal(tiktokSellerTaxonomy584116.piship_fee, 1620)
  assert.equal(tiktokSellerTaxonomy584116.ops_cost_setting_total, 1620)
  assert.ok(tiktok584116ApiFeeRows.some(row => row.code === 'fee_payment' && row.amount === 5340))
  assert.ok(tiktok584116ApiFeeRows.some(row => row.code === 'fee_commission' && row.amount === 11570))
  assert.ok(tiktok584116ApiFeeRows.some(row => row.code === 'fee_handling' && row.amount === 3000))
  assert.ok(tiktok584116TaxRows.some(row => row.code === 'tax_vat' && row.amount === 890))
  assert.ok(tiktok584116TaxRows.some(row => row.code === 'tax_pit' && row.amount === 445))
  pass('tiktok_seller_center_breakdown_584116980455670898', {
    payment_method: tiktokSellerRead584116.payment_method_display,
    product_original_amount: tiktokSellerRead584116.product_original_amount,
    buyer_shipping_paid: tiktokSellerTaxonomy584116.buyer_shipping_paid,
    estimated_income: tiktokSellerTaxonomy584116.estimated_income,
    actual_income: tiktokSellerTaxonomy584116.actual_income,
    api_fee_rows: tiktok584116ApiFeeRows.map(row => row.code),
    api_tax_rows: tiktok584116TaxRows.map(row => row.code),
    sfr_service_fee: tiktokSellerTaxonomy584116.sfr_service_fee,
    piship_fee: tiktokSellerTaxonomy584116.piship_fee
  })

  return {
    tiktokSellerBreakdown584117,
    tiktokSellerRaw584117
  }
}
