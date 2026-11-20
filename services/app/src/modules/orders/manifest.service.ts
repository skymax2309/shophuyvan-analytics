/**
 * Warehouse Pick List & Carrier Handover Manifest Service (Rule 24, Rule 28)
 * Manages item pick aggregation and handover receipt generation for carrier drivers.
 */

export interface PickListResult {
  readonly success: boolean;
  readonly batchCode: string;
  readonly totalOrders: number;
  readonly totalItems: number;
  readonly r2DetailKey: string;
}

export interface HandoverResult {
  readonly success: boolean;
  readonly manifestCode: string;
  readonly carrier: string;
  readonly packageCount: number;
  readonly r2PdfKey: string;
}

export interface AggregatedPickItem {
  readonly sku: string;
  readonly itemName: string;
  readonly totalQuantity: number;
  readonly orderSns: ReadonlyArray<string>;
}

export class ManifestService {
  /**
   * Creates a batch Pick List aggregating items from multiple orders for warehouse picking
   */
  async createPickList(
    db: D1Database,
    bucket: R2Bucket,
    params: {
      readonly orderSns: ReadonlyArray<string>;
      readonly operatorId: string;
    }
  ): Promise<PickListResult> {
    if (params.orderSns.length === 0) {
      throw new Error('NO_ORDERS_SELECTED: Pick list must contain at least 1 order.');
    }

    const now = Date.now();
    const dateIso = new Date(now).toISOString().split('T')[0];
    const batchCode = `PICK_${now.toString(36).toUpperCase()}`;
    const r2DetailKey = `picklists/${dateIso}/${batchCode}.json`;

    // Fetch items for all specified orders
    const placeholders = params.orderSns.map(() => '?').join(',');
    const query = `SELECT * FROM order_items WHERE order_sn IN (${placeholders});`;
    const itemsRes = await db.prepare(query).bind(...params.orderSns).all<any>();
    const items = itemsRes.results ?? [];

    // Aggregate by SKU
    const aggregatedMap = new Map<string, { sku: string; itemName: string; totalQuantity: number; orderSns: Set<string> }>();
    let totalItems = 0;

    for (const item of items) {
      totalItems += item.quantity;
      const existing = aggregatedMap.get(item.sku);
      if (existing) {
        existing.totalQuantity += item.quantity;
        existing.orderSns.add(item.order_sn);
      } else {
        aggregatedMap.set(item.sku, {
          sku: item.sku,
          itemName: item.item_name,
          totalQuantity: item.quantity,
          orderSns: new Set([item.order_sn]),
        });
      }
    }

    const aggregatedList: ReadonlyArray<AggregatedPickItem> = Array.from(aggregatedMap.values()).map((v) => ({
      sku: v.sku,
      itemName: v.itemName,
      totalQuantity: v.totalQuantity,
      orderSns: Array.from(v.orderSns),
    }));

    // 1. Offload itemized pick list detail JSON to R2
    const detailPayload = JSON.stringify({
      batchCode,
      operatorId: params.operatorId,
      createdAtIso: new Date(now).toISOString(),
      orderCount: params.orderSns.length,
      totalItems,
      orders: params.orderSns,
      items: aggregatedList,
    });

    await bucket.put(r2DetailKey, detailPayload, {
      httpMetadata: { contentType: 'application/json' },
    });

    // 2. Persist pick_lists record in D1
    const pickListId = `pl_${batchCode}`;
    await db.prepare(`
      INSERT INTO pick_lists (id, batch_code, operator_id, order_count, total_items, status, r2_detail_key, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'PICKING', ?, ?, ?);
    `).bind(
      pickListId,
      batchCode,
      params.operatorId,
      params.orderSns.length,
      totalItems,
      r2DetailKey,
      now,
      now
    ).run();

    return {
      success: true,
      batchCode,
      totalOrders: params.orderSns.length,
      totalItems,
      r2DetailKey,
    };
  }

  /**
   * Creates a formal Handover Manifest for carrier drivers (e.g. SPX, Ninja Van, J&T)
   */
  async createHandoverManifest(
    db: D1Database,
    bucket: R2Bucket,
    params: {
      readonly carrier: string;
      readonly orderSns: ReadonlyArray<string>;
      readonly driverName?: string;
      readonly driverPhone?: string;
      readonly operatorId: string;
    }
  ): Promise<HandoverResult> {
    if (params.orderSns.length === 0) {
      throw new Error('NO_ORDERS_SELECTED: Handover manifest must contain at least 1 order.');
    }

    const now = Date.now();
    const cleanCarrier = params.carrier.replace(/[^a-zA-Z0-9_-]/g, '_');
    const manifestCode = `MNF_${cleanCarrier}_${now.toString(36).toUpperCase()}`;
    const r2PdfKey = `manifests/${cleanCarrier}/${manifestCode}.pdf`;

    // 1. Generate minimal PDF receipt for carrier driver
    const pdfText = `%PDF-1.4
1 0 obj
<< /Title (Carrier Handover Manifest - ${manifestCode})
   /Author (OmiHub ERP Logistics)
>>
endobj
2 0 obj
<< /Type /Catalog /Pages 3 0 R >>
endobj
3 0 obj
<< /Type /Pages /Kids [4 0 R] /Count 1 >>
endobj
4 0 obj
<< /Type /Page /Parent 3 0 R
   /MediaBox [0 0 595.28 841.89] % A4 format
   /Contents 5 0 R
>>
endobj
5 0 obj
<< /Length 180 >>
stream
BT
/F1 16 Tf
40 800 Td
(OMIHUB CARRIER HANDOVER MANIFEST) Tj
0 -30 Td
(Manifest Code: ${manifestCode}) Tj
0 -25 Td
(Carrier: ${params.carrier}) Tj
0 -25 Td
(Total Packages: ${params.orderSns.length}) Tj
0 -25 Td
(Driver: ${params.driverName || 'N/A'} - Phone: ${params.driverPhone || 'N/A'}) Tj
ET
endstream
endobj
xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000120 00000 n 
0000000167 00000 n 
0000000224 00000 n 
0000000340 00000 n 
trailer
<< /Size 6 /Root 2 0 R >>
startxref
580
%%EOF`;

    const enc = new TextEncoder();
    const pdfBytes = enc.encode(pdfText);

    await bucket.put(r2PdfKey, pdfBytes, {
      httpMetadata: {
        contentType: 'application/pdf',
        cacheControl: 'public, max-age=2592000, immutable',
      },
    });

    // 2. Persist handover_manifests record in D1
    const manifestId = `mnf_${manifestCode}`;
    await db.prepare(`
      INSERT INTO handover_manifests (id, manifest_code, shipping_carrier, package_count, driver_name, driver_phone, status, r2_pdf_key, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'CONFIRMED', ?, ?);
    `).bind(
      manifestId,
      manifestCode,
      params.carrier,
      params.orderSns.length,
      params.driverName ?? null,
      params.driverPhone ?? null,
      r2PdfKey,
      now
    ).run();

    return {
      success: true,
      manifestCode,
      carrier: params.carrier,
      packageCount: params.orderSns.length,
      r2PdfKey,
    };
  }
}
