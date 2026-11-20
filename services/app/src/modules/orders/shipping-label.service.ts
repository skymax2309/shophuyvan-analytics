/**
 * Thermal Shipping Label A6 PDF Generator & R2 Cache Service (Rule 28 & Rule 22)
 * Manages deterministic storage of immutable PDF shipping labels on Cloudflare R2.
 */

export interface SaveLabelResult {
  readonly success: boolean;
  readonly r2Key: string;
  readonly orderSn: string;
  readonly sizeBytes: number;
}

export class ShippingLabelService {
  /**
   * Generates deterministic R2 object key for A6 thermal label
   * Pattern: labels/{shop_id}/{order_sn}.pdf
   */
  buildLabelKey(shopId: string, orderSn: string): string {
    const safeShopId = shopId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeOrderSn = orderSn.replace(/[^a-zA-Z0-9_-]/g, '_');
    return `labels/${safeShopId}/${safeOrderSn}.pdf`;
  }

  /**
   * Saves thermal label PDF to R2 with immutable caching headers and links to D1
   */
  async saveLabelPdf(
    bucket: R2Bucket,
    db: D1Database,
    params: {
      readonly shopId: string;
      readonly orderSn: string;
      readonly pdfBytes: Uint8Array;
    }
  ): Promise<SaveLabelResult> {
    const r2Key = this.buildLabelKey(params.shopId, params.orderSn);
    const now = Date.now();

    // 1. Put PDF bytes into Cloudflare R2 with 7-day immutable cache header
    await bucket.put(r2Key, params.pdfBytes, {
      httpMetadata: {
        contentType: 'application/pdf',
        cacheControl: 'public, max-age=604800, immutable',
      },
      customMetadata: {
        shopId: params.shopId,
        orderSn: params.orderSn,
        generatedAt: new Date(now).toISOString(),
      },
    });

    // 2. Update D1 order record with label_r2_key
    await db.prepare(`
      UPDATE orders
      SET label_r2_key = ?, updated_at = ?
      WHERE order_sn = ?;
    `).bind(r2Key, now, params.orderSn).run();

    return {
      success: true,
      r2Key,
      orderSn: params.orderSn,
      sizeBytes: params.pdfBytes.length,
    };
  }

  /**
   * Retrieves label PDF from R2 by deterministic key (Zero R2.list calls)
   */
  async getLabelPdf(bucket: R2Bucket, r2Key: string): Promise<R2ObjectBody | null> {
    return bucket.get(r2Key);
  }

  /**
   * Generates mock minimal A6 thermal PDF bytes (100x150mm layout header)
   * used when marketplace label is fetched or generated locally.
   */
  generateMinimalA6PdfBytes(orderSn: string, trackingNumber: string, carrier: string): Uint8Array {
    // Minimal standard PDF 1.4 binary structure
    const pdfContent = `%PDF-1.4
1 0 obj
<< /Title (Shipping Label - ${orderSn})
   /Author (OmiHub ERP)
   /Subject (Carrier: ${carrier} | Tracking: ${trackingNumber})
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
   /MediaBox [0 0 283.46 425.20] % A6 thermal format (100mm x 150mm)
   /Contents 5 0 R
>>
endobj
5 0 obj
<< /Length 120 >>
stream
BT
/F1 14 Tf
20 400 Td
(OMIHUB THERMAL SHIPPING LABEL - A6) Tj
0 -30 Td
(Order SN: ${orderSn}) Tj
0 -25 Td
(Carrier: ${carrier}) Tj
0 -25 Td
(Tracking: ${trackingNumber}) Tj
ET
endstream
endobj
xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000130 00000 n 
0000000177 00000 n 
0000000234 00000 n 
0000000350 00000 n 
trailer
<< /Size 6 /Root 2 0 R >>
startxref
520
%%EOF`;

    const enc = new TextEncoder();
    return enc.encode(pdfContent);
  }
}
