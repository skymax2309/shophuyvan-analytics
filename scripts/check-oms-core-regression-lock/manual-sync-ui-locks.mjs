import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'

import { buildOrderLabelState } from '../../apps/worker-api/src/core/orders/read-core.js'
import { evaluateManualDateScanRows } from '../../apps/worker-api/src/routes/orders/manual-sync-backfill.js'

function buildTiktokSellerCenterRawData(payload = {}) {
  return {
    raw_response: {
      order_id: payload.order_id || '',
      parsed_order_detail: payload
    }
  }
}

import { repoFile } from './shared.mjs'

export function runManualSyncUiLocks({ pass, tiktokSellerBreakdown584117 = {}, tiktokSellerRaw584117 = {} }) {
  const manualDateRows = [
    {
      order_id: 'DATE-LABEL-001',
      platform: 'tiktok',
      shop: '0909128999',
      order_date: '2026-05-21 09:00:00',
      created_at: '2026-05-21 09:00:00',
      oms_status: 'READY_TO_SHIP',
      shipping_status: 'LOGISTICS_REQUEST_CREATED',
      tracking_number: 'TT123',
      tracking_core_tracking_number: 'TT123',
      label_status: 'pending_retry',
      label_file_path: '',
      label_reason: 'pending_retry',
      tracking_events: '[{"status":"created"}]',
      source_mode: 'browser_sync',
      source_updated_at: '2026-05-21 10:00:00',
      fee_source: 'tiktok_seller_center_detail',
      fee_raw_data: JSON.stringify(tiktokSellerRaw584117),
      fee_synced_at: '2026-05-21 10:00:00',
      item_count: 1,
      customer_name: 'Khach'
    },
    {
      order_id: 'DATE-FINANCE-COST',
      platform: 'tiktok',
      shop: '0909128999',
      order_date: '2026-05-21 09:30:00',
      created_at: '2026-05-21 09:30:00',
      oms_status: 'DELIVERED',
      shipping_status: 'DELIVERED',
      tracking_number: 'TT124',
      tracking_events: '[{"status":"delivered"}]',
      finance_source: 'cost_setting_fallback',
      fee_source: 'cost_setting_fallback',
      finance_sync_status: 'fallback_only',
      item_count: 1,
      customer_name: 'Khach'
    },
    {
      order_id: 'DATE-FINANCE-TERMINAL',
      platform: 'tiktok',
      shop: '0909128999',
      order_date: '2026-05-21 10:00:00',
      created_at: '2026-05-21 10:00:00',
      marketplace_status: 'completed',
      oms_status: 'COMPLETED',
      shipping_status: 'DELIVERED',
      status_changed_at: '2026-05-21 20:00:00',
      fee_synced_at: '2026-05-21 08:00:00',
      fee_source: 'tiktok_seller_center_detail',
      fee_raw_data: JSON.stringify(tiktokSellerRaw584117),
      tracking_number: 'TT125',
      tracking_events: '[{"status":"delivered"}]',
      item_count: 1,
      customer_name: 'Khach'
    },
    {
      order_id: 'DATE-TRACKING-EMPTY',
      platform: 'tiktok',
      shop: '0909128999',
      order_date: '2026-05-21 11:00:00',
      created_at: '2026-05-21 11:00:00',
      oms_status: 'SHIPPED',
      shipping_status: 'SHIPPED',
      tracking_number: 'TT126',
      tracking_events: '[]',
      item_count: 1,
      customer_name: 'Khach'
    },
    {
      order_id: 'DATE-NO-FLAG',
      platform: 'tiktok',
      shop: '0909128999',
      order_date: '2026-05-21 12:00:00',
      created_at: '2026-05-21 12:00:00',
      oms_status: 'DELIVERED',
      shipping_status: 'DELIVERED',
      tracking_number: 'TT127',
      tracking_events: '[{"status":"delivered"}]',
      label_file_path: 'labels/DATE-NO-FLAG.pdf',
      fee_source: 'tiktok_seller_center_detail',
      fee_raw_data: JSON.stringify(buildTiktokSellerCenterRawData({
        ...tiktokSellerBreakdown584117,
        actual_income: 63380,
        actual_income_available: true,
        settlement_status: 'confirmed',
        finance_confidence: 'confirmed'
      })),
      fee_synced_at: '2026-05-21 13:00:00',
      item_count: 1,
      customer_name: 'Khach'
    },
    {
      order_id: 'DATE-TIKTOK-PII-LOCKED',
      platform: 'tiktok',
      shop: '0909128999',
      order_date: '2026-05-21 12:30:00',
      created_at: '2026-05-21 12:30:00',
      oms_status: 'SHIPPED',
      shipping_status: 'SHIPPED',
      status_changed_at: '2026-05-21 12:35:00',
      tracking_number: 'TT128',
      tracking_events: '[{"status":"shipped"}]',
      label_file_path: 'labels/DATE-TIKTOK-PII-LOCKED.pdf',
      label_status: 'downloaded',
      source_mode: 'browser_sync',
      source_updated_at: '2026-05-21 13:30:00',
      detail_url_verified_at: '2026-05-21 13:30:00',
      fee_source: 'tiktok_seller_center_finance_transaction',
      actual_income: 65000,
      settlement_status: 'confirmed',
      finance_confidence: 'confirmed',
      fee_synced_at: '2026-05-21 13:30:00',
      item_count: 1,
      customer_name: '',
      customer_phone: ''
    },
    {
      order_id: 'DATE-TIKTOK-NO-TRACKING-LABEL',
      platform: 'tiktok',
      shop: '0909128999',
      order_date: '2026-05-21 12:45:00',
      created_at: '2026-05-21 12:45:00',
      oms_status: 'PENDING',
      shipping_status: 'LOGISTICS_PENDING_ARRANGE',
      tracking_number: '',
      tracking_events: '[]',
      label_status: 'not_ready',
      item_count: 1,
      customer_name: '',
      customer_phone: ''
    }
  ]
  const labelQueuePreview = evaluateManualDateScanRows(manualDateRows, {
    platform: 'tiktok',
    shop: '0909128999',
    action_type: 'retry_label',
    from_date: '2026-05-21',
    to_date: '2026-05-21',
    date_field: 'created_at',
    dry_run: true,
    limit: 10
  })
  assert.equal(labelQueuePreview.total_orders_in_date_range, manualDateRows.length)
  assert.ok(labelQueuePreview.label_retry_queue.some(row => row.order_id === 'DATE-LABEL-001'))
  assert.ok(!labelQueuePreview.label_retry_queue.some(row => row.order_id === 'DATE-TIKTOK-NO-TRACKING-LABEL'))
  assert.ok(labelQueuePreview.per_order.some(row => row.order_id === 'DATE-NO-FLAG'))
  pass('label_retry_queue_date_scan', {
    total_orders_in_date_range: labelQueuePreview.total_orders_in_date_range,
    eligible_count: labelQueuePreview.eligible_count,
    source_core: labelQueuePreview.per_order[0]?.source_core
  })

  const financeQueuePreview = evaluateManualDateScanRows(manualDateRows, {
    platform: 'tiktok',
    shop: '0909128999',
    action_type: 'sync_finance',
    from_date: '2026-05-21',
    to_date: '2026-05-21',
    date_field: 'created_at',
    dry_run: true,
    limit: 10
  })
  assert.ok(financeQueuePreview.finance_resync_queue.some(row => row.order_id === 'DATE-FINANCE-COST' && row.finance_source === 'cost_setting_fallback'))
  assert.ok(financeQueuePreview.finance_resync_queue.some(row => row.order_id === 'DATE-FINANCE-TERMINAL'))
  assert.ok(!financeQueuePreview.finance_resync_queue.some(row => row.order_id === 'DATE-TIKTOK-PII-LOCKED'))
  pass('finance_resync_queue_and_terminal_finance', {
    eligible_count: financeQueuePreview.eligible_count,
    queued_orders: financeQueuePreview.finance_resync_queue.map(row => row.order_id)
  })

  const detailQueuePreview = evaluateManualDateScanRows(manualDateRows, {
    platform: 'tiktok',
    shop: '0909128999',
    action_type: 'sync_detail',
    from_date: '2026-05-21',
    to_date: '2026-05-21',
    date_field: 'created_at',
    dry_run: true,
    limit: 10
  })
  const piiLockedDetail = detailQueuePreview.per_order.find(row => row.order_id === 'DATE-TIKTOK-PII-LOCKED')
  assert.ok(piiLockedDetail)
  assert.equal(piiLockedDetail.eligible, false)
  assert.equal(piiLockedDetail.skip_reason, 'detail_ready')
  pass('tiktok_pii_locked_not_customer_missing', {
    order_id: piiLockedDetail.order_id,
    skip_reason: piiLockedDetail.skip_reason
  })

  const trackingQueuePreview = evaluateManualDateScanRows(manualDateRows, {
    platform: 'tiktok',
    shop: '0909128999',
    action_type: 'refresh_tracking',
    from_date: '2026-05-21',
    to_date: '2026-05-21',
    date_field: 'created_at',
    dry_run: true,
    limit: 10
  })
  assert.ok(trackingQueuePreview.tracking_resync_queue.some(row => row.order_id === 'DATE-TRACKING-EMPTY' && row.tracking_number === 'TT126'))
  pass('tracking_resync_queue_events_empty', {
    eligible_count: trackingQueuePreview.eligible_count,
    queued_orders: trackingQueuePreview.tracking_resync_queue.map(row => row.order_id)
  })

  const dryRunContract = evaluateManualDateScanRows(manualDateRows, {
    platform: 'tiktok',
    shop: '0909128999',
    action_type: 'scan_all_errors',
    from_date: '2026-05-21',
    to_date: '2026-05-21',
    date_field: 'created_at',
    dry_run: true,
    limit: 10
  })
  assert.ok(Number.isInteger(dryRunContract.total_orders_in_date_range))
  assert.ok(Number.isInteger(dryRunContract.eligible_count))
  assert.ok(Number.isInteger(dryRunContract.skipped_count))
  assert.ok(dryRunContract.per_order.every(row => 'skip_reason' in row && row.source_core && row.current_status && row.runner_api_path))
  pass('manual_date_scan_dry_run_contract', {
    total_orders_in_date_range: dryRunContract.total_orders_in_date_range,
    eligible_count: dryRunContract.eligible_count,
    skipped_count: dryRunContract.skipped_count
  })

  const liveSelectedContract = evaluateManualDateScanRows(manualDateRows, {
    platform: 'tiktok',
    shop: '0909128999',
    action_type: 'sync_finance',
    from_date: '2026-05-21',
    to_date: '2026-05-21',
    date_field: 'created_at',
    dry_run: false,
    selected_order_ids: ['DATE-FINANCE-COST'],
    limit: 10
  })
  assert.deepEqual(liveSelectedContract.selected_eligible_order_ids, ['DATE-FINANCE-COST'])
  assert.equal(liveSelectedContract.eligible_count, 1)
  pass('manual_date_scan_live_selected_only', {
    selected_eligible_order_ids: liveSelectedContract.selected_eligible_order_ids,
    eligible_count: liveSelectedContract.eligible_count
  })

  const botSettingsSource = readFileSync(repoFile('apps/fe/js/modules/oms-bot-settings.js'), 'utf8')
  const omsDashboardHtml = readFileSync(repoFile('apps/fe/pages/oms-dashboard.html'), 'utf8')
  const omsLayoutCss = readFileSync(repoFile('apps/fe/css/oms-dashboard/layout-api.css'), 'utf8')
  const logisticsWatchSource = readFileSync(repoFile('apps/fe/js/modules/oms-logistics-watch.js'), 'utf8')
  const jobsRouteSource = readFileSync(repoFile('apps/worker-api/src/routes/jobs/index.js'), 'utf8')
  const manualSyncSource = readFileSync(repoFile('apps/worker-api/src/routes/orders/manual-sync-backfill.js'), 'utf8')
  const omsRenderSource = readFileSync(repoFile('apps/fe/js/modules/oms-render.js'), 'utf8')
  const tiktokParserPath = 'E:/shophuyvan-python-automation/oms_python/platforms/tiktok/orders/parser_chitiet.py'
  const tiktokParserSource = existsSync(tiktokParserPath) ? readFileSync(tiktokParserPath, 'utf8') : null
  assert.ok(botSettingsSource.includes('botDateScanField'))
  assert.ok(botSettingsSource.includes('selected_order_ids'))
  assert.ok(botSettingsSource.includes("apiCacheBustPath('/api/orders/manual-sync/backfill')"))
  assert.ok(botSettingsSource.includes('dateRangeScanPayload(true)'))
  assert.ok(!botSettingsSource.includes('.filter(row => row.eligible)'))
  assert.ok(botSettingsSource.includes('pull_orders'))
  const manualActionBlock = botSettingsSource.match(/const DATE_SCAN_ACTIONS = \[([\s\S]*?)\];/)
  assert.ok(manualActionBlock)
  assert.ok(manualActionBlock[1].includes("value: 'pull_orders'"))
  assert.ok(botSettingsSource.includes('fetchCoreShops'))
  assert.ok(botSettingsSource.includes("'/api/orders/sync-api-orders'"))
  assert.ok(botSettingsSource.includes('Cài tự động'))
  assert.ok(botSettingsSource.includes('Chạy thủ công'))
  assert.ok(botSettingsSource.includes('refreshDateRangeJobStatus'))
  assert.ok(botSettingsSource.includes('copyDateRangeScanLog'))
  assert.ok(omsLayoutCss.includes('.sidebar-settings-btn') || omsDashboardHtml.includes('sidebar-settings-btn'))
  assert.ok(botSettingsSource.includes('Cài đặt vận hành') || omsDashboardHtml.includes('Cài đặt vận hành'))
  assert.ok(botSettingsSource.includes('btnPullAllCoreShops') || omsDashboardHtml.includes('btnPullAllCoreShops'))
  assert.ok(botSettingsSource.includes('Kéo đơn toàn bộ shop') || omsDashboardHtml.includes('Kéo đơn toàn bộ shop'))
  assert.ok(omsLayoutCss.includes('.sidebar-ops-settings'))
  assert.ok(logisticsWatchSource.includes("order.label_valid === true && ['LOGISTICS_PACKAGED', 'ADVANCE_FULFILMENT'].includes(fulfillment)"))
  assert.ok(logisticsWatchSource.includes("{ label: 'Có mã vận đơn', done: !!tracking"))
  assert.ok(omsRenderSource.includes("o.label_valid === true && o.label_status === 'downloaded'"))
  if (tiktokParserSource) {
    assert.ok(tiktokParserSource.includes('order_no_from_url(detail_url)'))
    assert.ok(tiktokParserSource.includes('customer_pii_skipped'))
    assert.ok(!tiktokParserSource.includes('await click_tiktok_customer_reveals(page'))
    assert.ok(tiktokParserSource.includes('parse_order_detail_text(order_body_text, order_no=target_order_no)'))
    assert.ok(tiktokParserSource.includes('finance_transactions_xem_chi_tiet'))
  }
  pass('manual_settings_ui_payload_only', {
    endpoint: '/api/orders/manual-sync/backfill',
    date_field_control: true,
    selected_order_ids: true,
    operations_settings_button: true,
    auto_tab: true,
    manual_tab: true,
    core_shop_select: true,
    pull_all_button: true,
    manual_pull_orders_dropdown: true
  })

  assert.ok(jobsRouteSource.includes("status = 'runner_timeout'"))
  assert.ok(jobsRouteSource.includes("status IN ('pending','queued','picked','browser_launch_requested','browser_launched','login_checking','running','processing')"))
  assert.ok(jobsRouteSource.includes("'completed_no_change','failed','runner_timeout','runner_requires_login'"))
  assert.ok(manualSyncSource.includes('PASS chỉ tính sau khi runner và OMS readback hoàn tất'))
  pass('automation_pipeline_queued_running_not_pass', {
    runner_timeout: true,
    terminal_requires_readback: true,
    queued_running_not_pass: true
  })

  const readUpdateSource = readFileSync(repoFile('apps/worker-api/src/routes/orders/read-update-webhook.js'), 'utf8')
  const orderListHelpersSource = readFileSync(repoFile('apps/worker-api/src/routes/orders/orders-list-route-helpers.js'), 'utf8')
  assert.ok(orderListHelpersSource.includes('show_update_cost_button: !hasCost'))
  assert.ok(orderListHelpersSource.includes('show_update_mapping_button: !hasProductCore && !hasCost'))
  assert.ok(readUpdateSource.includes("const hasTrackingMissingTab = allShipUpper.includes('TRACKING_MISSING')"))
  assert.ok(omsRenderSource.includes('const showMapButton = item.show_update_mapping_button === true'))
  assert.ok(!omsRenderSource.includes('Number(item.unit_cost || item.item_cost_total || item.cogs_total || item.cost_real || 0)'))
  pass('cost_button_core_rule', { expected: 'unit_cost/item_cost_total/cogs_total present -> show_update_cost_button=false' })

  const costResolutionSource = readFileSync(repoFile('apps/worker-api/src/routes/orders/cost-resolution.js'), 'utf8')
  assert.ok(costResolutionSource.includes('platform, shop, platform_sku, internal_sku, mapped_items'))
  assert.ok(orderListHelpersSource.includes("mapping_status: hasProductCore ? 'mapped' : (hasCost ? 'combo_mapped' : 'unmapped')"))
  pass('combo_map_persistence', { expected: 'saved combo map stays combo_mapped after read-core/F5' })

  const reportJobCommonPath = 'E:/shophuyvan-python-automation/oms_python/features/reports/report_job_common.py'
  if (existsSync(reportJobCommonPath)) {
    const reportJobCommonSource = readFileSync(reportJobCommonPath, 'utf8')
    const reportJobShopRunnerSource = readFileSync('E:/shophuyvan-python-automation/oms_python/features/reports/report_job_shop_runner.py', 'utf8')
    const runReportJobsSource = readFileSync('E:/shophuyvan-python-automation/oms_python/features/reports/run_report_jobs.py', 'utf8')
    const tiktokRetryLabelSource = readFileSync('E:/shophuyvan-python-automation/oms_python/platforms/tiktok/orders/taitem.py', 'utf8')
    assert.ok(reportJobCommonSource.includes('ACTION_RETRY_LABEL = "retry_label"'))
    assert.ok(reportJobShopRunnerSource.includes('wrong_action_type_for_retry_label'))
    assert.ok(runReportJobsSource.includes('run_task_for_shop('))
    assert.ok(runReportJobsSource.includes('action_type=action_type'))
    assert.ok(tiktokRetryLabelSource.includes('"action_type": "retry_label"'))
    assert.ok(tiktokRetryLabelSource.includes('tiktok_label_not_saved_before_packed') || readUpdateSource.includes('tiktok_label_not_saved_before_packed'))
  }
  const tiktokLabelState = buildOrderLabelState({
    order_id: '584123080227784403',
    platform: 'tiktok',
    shipping_status: 'SHIPPED',
    last_label_error: 'tiktok_label_not_saved_before_packed',
    label_download_mode: 'local_chrome_retry_label',
    label_download_supported: true,
    label_download_read_only: true,
    label_download_requires_manual: false,
    label_download_source: 'local_python_chrome:platforms/tiktok/orders/taitem.py'
  })
  assert.ok(['manual_required', 'not_ready'].includes(tiktokLabelState.label_status))
  assert.equal(tiktokLabelState.label_reason, 'tiktok_label_not_saved_before_packed')
  pass('tiktok_retry_label_not_ready', {
    label_status: tiktokLabelState.label_status,
    label_reason: tiktokLabelState.label_reason,
    source: tiktokLabelState.label_download_source
  })
}
