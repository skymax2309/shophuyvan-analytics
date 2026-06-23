function slimOmsListItem(item = {}) {
  return {
    id: item.id || '',
    order_id: item.order_id || '',
    sku: item.sku || '',
    variation_name: item.variation_name || '',
    product_name: item.product_name || '',
    qty: Number(item.qty || 1) || 1,
    image_url: item.image_url || '',
    mapping_status: item.mapping_status || '',
    show_update_mapping_button: item.show_update_mapping_button === true,
    show_update_cost_button: item.show_update_cost_button === true
  }
}

export function toOmsListRow(row = {}) {
  const {
    order_status_detail,
    order_module_sync,
    order_sync_completeness,
    raw_source,
    tracking_events_json,
    tracking_events,
    fee_display_note,
    sync_completeness_status,
    sync_completeness_label,
    sync_completeness_reason,
    sync_completeness_tone,
    status_source,
    source_mismatch,
    docs_checked,
    source_priority,
    tracking_core_source,
    tracking_source,
    processing_bucket_reason,
    dirty_item_markers,
    ...rest
  } = row

  return {
    ...rest,
    items: Array.isArray(row.items) ? row.items.map(slimOmsListItem) : []
  }
}
