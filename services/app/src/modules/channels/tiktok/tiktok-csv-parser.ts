import type {
  ExternalOrderPayload,
  OrderItem,
} from '../../../../../packages/contracts/channel-connector.contract';

export interface CsvOrderParseResult {
  readonly validOrders: ReadonlyArray<ExternalOrderPayload>;
  readonly rejectedRows: ReadonlyArray<{
    readonly rowNumber: number;
    readonly rawLine: string;
    readonly reason: string;
  }>;
  readonly totalRows: number;
  readonly uniqueOrderCount: number;
  readonly shopId: string;
}

/**
 * Sanitizes cell against Formula Injection / CSV Injection attacks.
 * Disarms leading =, +, -, @, \t, \r characters that could trigger formula execution in spreadsheet software.
 */
export function sanitizeCsvCell(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  // Check for CSV formula injection prefixes
  if (/^[=+\-@\t\r]/.test(trimmed)) {
    // Escape by prefixing single quote
    return `'${trimmed}`;
  }
  return trimmed;
}

/**
 * Parses raw CSV line respecting quotes and commas inside quoted strings.
 */
export function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++; // skip escaped quote
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current);
  return result;
}

/**
 * Normalizes TikTok Shop Seller Center VN status strings to canonical order status.
 */
function normalizeOrderStatus(statusRaw: string): string {
  const s = statusRaw.trim().toUpperCase();
  if (s.includes('AWAITING_SHIPMENT') || s.includes('CHỜ VẬN CHUYỂN') || s.includes('TO_SHIP') || s.includes('CHỜ GIAO HÀNG')) {
    return 'READY_TO_SHIP';
  }
  if (s.includes('SHIPPED') || s.includes('ĐANG VẬN CHUYỂN') || s.includes('IN_TRANSIT')) {
    return 'SHIPPED';
  }
  if (s.includes('DELIVERED') || s.includes('COMPLETED') || s.includes('ĐÃ GIAO HÀNG') || s.includes('HOÀN THÀNH')) {
    return 'COMPLETED';
  }
  if (s.includes('CANCEL') || s.includes('HỦY')) {
    return 'CANCELLED';
  }
  return s || 'UNPROCESSED';
}

/**
 * Parses and validates TikTok Shop CSV Order Export file.
 * Guaranteed idempotent, pure parsing with zero external network or database writes.
 */
export function parseTikTokOrderCsv(
  csvContent: string,
  targetShopId: string,
  maxRows = 10000
): CsvOrderParseResult {
  if (!csvContent || typeof csvContent !== 'string') {
    throw new Error('CSV_PARSE_ERROR: Empty or invalid CSV content.');
  }
  if (!targetShopId || targetShopId.trim() === '') {
    throw new Error('CSV_PARSE_ERROR: targetShopId is required for per-shop boundary isolation.');
  }

  // 1. Strip UTF-8 BOM and normalize newlines
  const cleanContent = csvContent.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = cleanContent.split('\n').filter((l) => l.trim().length > 0);

  if (lines.length < 2) {
    return {
      validOrders: [],
      rejectedRows: [{ rowNumber: 1, rawLine: '', reason: 'CSV must contain at least a header and 1 data row.' }],
      totalRows: 0,
      uniqueOrderCount: 0,
      shopId: targetShopId,
    };
  }

  // 2. Identify header indices
  const headerCells = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
  const findCol = (candidates: string[]): number => {
    return headerCells.findIndex((h) => candidates.some((c) => h.includes(c.toLowerCase())));
  };

  const colOrderId = findCol(['order id', 'mã đơn hàng', 'order_id']);
  const colStatus = findCol(['order status', 'trạng thái đơn hàng', 'trạng thái']);
  const colSku = findCol(['seller sku', 'mã sku người bán', 'sku', 'mã sku']);
  const colItemName = findCol(['product name', 'tên sản phẩm', 'item_name']);
  const colQty = findCol(['quantity', 'số lượng', 'qty']);
  const colPrice = findCol(['sku unit original price', 'đơn giá', 'giá', 'order amount', 'tổng số tiền', 'total']);
  const colBuyerName = findCol(['recipient', 'người nhận', 'buyer name', 'tên người mua']);
  const colBuyerPhone = findCol(['phone number', 'số điện thoại', 'phone']);
  const colTracking = findCol(['tracking id', 'mã vận đơn', 'tracking number']);
  const colCarrier = findCol(['shipping provider name', 'đơn vị vận chuyển', 'carrier']);
  const colCreatedAt = findCol(['created time', 'thời gian tạo', 'ngày đặt', 'created at']);

  if (colOrderId === -1 || colSku === -1) {
    throw new Error('CSV_PARSE_ERROR: Missing required columns. Order ID and Seller SKU columns must be present.');
  }

  const orderMap = new Map<string, {
    orderId: string;
    status: string;
    currency: string;
    totalAmount: number;
    buyerName?: string;
    buyerPhoneMasked?: string;
    trackingNumber?: string;
    shippingCarrier?: string;
    createdAtIso: string;
    items: OrderItem[];
  }>();

  const rejectedRows: Array<{ rowNumber: number; rawLine: string; reason: string }> = [];

  const rowLimit = Math.min(lines.length, maxRows + 1);

  for (let r = 1; r < rowLimit; r++) {
    const rawLine = lines[r];
    const cells = parseCsvLine(rawLine);

    const orderIdRaw = cells[colOrderId]?.trim();
    const skuRaw = cells[colSku]?.trim();

    if (!orderIdRaw || !skuRaw) {
      rejectedRows.push({
        rowNumber: r + 1,
        rawLine,
        reason: 'Missing Order ID or SKU.',
      });
      continue;
    }

    const orderId = sanitizeCsvCell(orderIdRaw);
    const sku = sanitizeCsvCell(skuRaw);

    const qtyParsed = colQty !== -1 ? parseInt(cells[colQty] || '1', 10) : 1;
    const qty = isNaN(qtyParsed) || qtyParsed <= 0 ? 1 : qtyParsed;

    const priceRaw = colPrice !== -1 ? cells[colPrice]?.replace(/[^0-9.]/g, '') : '0';
    const unitPrice = parseFloat(priceRaw || '0') || 0;

    const itemName = colItemName !== -1 ? sanitizeCsvCell(cells[colItemName] || sku) : sku;
    const buyerName = colBuyerName !== -1 ? sanitizeCsvCell(cells[colBuyerName] || '') : undefined;
    const buyerPhone = colBuyerPhone !== -1 ? sanitizeCsvCell(cells[colBuyerPhone] || '') : undefined;
    const trackingNumber = colTracking !== -1 ? sanitizeCsvCell(cells[colTracking] || '') : undefined;
    const shippingCarrier = colCarrier !== -1 ? sanitizeCsvCell(cells[colCarrier] || '') : undefined;
    const status = colStatus !== -1 ? normalizeOrderStatus(cells[colStatus] || '') : 'READY_TO_SHIP';

    let createdAtIso = new Date().toISOString();
    if (colCreatedAt !== -1 && cells[colCreatedAt]) {
      const parsedDate = Date.parse(cells[colCreatedAt]);
      if (!isNaN(parsedDate)) {
        createdAtIso = new Date(parsedDate).toISOString();
      }
    }

    const item: OrderItem = {
      externalSku: sku,
      itemName,
      quantity: qty,
      unitPrice,
    };

    if (orderMap.has(orderId)) {
      const existing = orderMap.get(orderId)!;
      existing.items.push(item);
      existing.totalAmount += unitPrice * qty;
    } else {
      orderMap.set(orderId, {
        orderId,
        status,
        currency: 'VND',
        totalAmount: unitPrice * qty,
        buyerName: buyerName || undefined,
        buyerPhoneMasked: buyerPhone || undefined,
        trackingNumber: trackingNumber || undefined,
        shippingCarrier: shippingCarrier || undefined,
        createdAtIso,
        items: [item],
      });
    }
  }

  const validOrders: ExternalOrderPayload[] = Array.from(orderMap.values()).map((o) => ({
    externalOrderId: o.orderId,
    channelId: 'tiktok',
    shopId: targetShopId,
    status: o.status,
    currency: o.currency,
    totalAmount: o.totalAmount,
    buyerName: o.buyerName,
    buyerPhoneMasked: o.buyerPhoneMasked,
    trackingNumber: o.trackingNumber,
    shippingCarrier: o.shippingCarrier,
    createdAtIso: o.createdAtIso,
    items: o.items,
  }));

  return {
    validOrders,
    rejectedRows,
    totalRows: lines.length - 1,
    uniqueOrderCount: validOrders.length,
    shopId: targetShopId,
  };
}
