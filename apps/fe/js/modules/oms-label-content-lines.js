export function buildContentLines(order, settings, cleanText) {
  const lines = [];
  const item = order?.item_name || order?.itemName || order?.title || '';
  const product = order?.product_name || order?.productName || order?.product_title || '';
  const sku = order?.sku || order?.seller_sku || order?.variation_sku || '';
  if (settings.showItemName && item) lines.push(item);
  if (settings.showProductName && product && product !== item) lines.push(product);
  if (settings.showSku && sku) lines.push(`SKU: ${sku}`);
  if (!lines.length && (settings.showOrderId || settings.showTracking)) {
    lines.push(order?.tracking_number || order?.tracking || order?.order_id || '');
  }
  return lines.map(cleanText).filter(Boolean).slice(0, 4);
}
