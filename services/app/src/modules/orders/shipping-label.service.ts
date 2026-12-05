import { PDFDocument } from 'pdf-lib';
import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import type { ShopRecord } from '../auth/shop-credentials.service.ts';
import { TokenManagerService } from '../auth/token-manager.service.ts';
import {
  inspectOrdersMetadataColumns,
  isGenuineCarrierTracking,
} from './order-metadata.util.ts';
import { invalidateOrderReadCache } from './order-read-cache.util.ts';

export type LabelPdfSource =
  | 'R2_CACHE'
  | 'MARKETPLACE_PDF'
  | 'OMIHUB_THERMAL_A6'
  | 'OMIHUB_THERMAL_FALLBACK';

export interface ShippingLabelOrderRow {
  readonly id: string;
  readonly shop_id: string;
  readonly channel: string;
  readonly order_sn: string;
  readonly tracking_number?: string | null;
  readonly package_number?: string | null;
  readonly shipping_carrier?: string | null;
  readonly buyer_name?: string | null;
  readonly total_amount?: number | null;
  readonly payment_method?: string | null;
  readonly payment_status?: string | null;
  readonly internal_note?: string | null;
  readonly label_r2_key?: string | null;
  readonly printed_at?: number | null;
  readonly print_count?: number | null;
}

export interface LabelOrderItemSummary {
  readonly sku: string;
  readonly item_name: string;
  readonly quantity: number;
  readonly price?: number;
}

export interface PrintBatchOrderOutcome {
  readonly ok: boolean;
  readonly orderSn: string;
  readonly shopId: string;
  readonly channel: string;
  readonly trackingNumber: string | null;
  readonly carrier: string | null;
  readonly r2Key?: string;
  readonly source?: LabelPdfSource;
  readonly labelUrl?: string;
  readonly printedAt?: number;
  readonly printCount?: number;
  readonly warning?: string;
  readonly error?: string;
}

export interface LabelPrintJobRecord {
  readonly id: string;
  readonly job_code: string;
  readonly shop_id: string;
  readonly channel: string;
  readonly status: 'COMPLETED' | 'PARTIAL' | 'FAILED';
  readonly total_orders: number;
  readonly success_count: number;
  readonly failed_count: number;
  readonly source_summary: string | null;
  readonly orders: ReadonlyArray<{
    readonly orderSn: string;
    readonly shopId: string;
    readonly channel: string;
    readonly trackingNumber?: string | null;
    readonly r2Key?: string;
    readonly source?: LabelPdfSource;
    readonly ok: boolean;
    readonly error?: string;
  }>;
  readonly printer_name: string | null;
  readonly operator_id: string;
  readonly note: string | null;
  readonly merged_r2_key?: string | null;
  readonly merged_pdf_url?: string | null;
  readonly merged_page_count?: number;
  readonly created_at: number;
}

const MAX_PRINT_BATCH_ORDERS = 50;

/**
 * Checks whether a byte buffer starts with the standard `%PDF` signature.
 */
export function isValidPdfBytes(bytes: Uint8Array | ArrayBuffer | null | undefined): boolean {
  if (!bytes) return false;
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return (
    view.length >= 4 &&
    view[0] === 0x25 &&
    view[1] === 0x50 &&
    view[2] === 0x44 &&
    view[3] === 0x46
  );
}

/**
 * Folds Vietnamese diacritics and strips control characters so standard Type1 Helvetica
 * inside generated A6 PDFs renders cleanly without missing-glyph boxes.
 */
function toPdfAscii(value: unknown, maxLen = 72): string {
  const raw = String(value ?? '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const sliced = raw.length > maxLen ? `${raw.slice(0, Math.max(0, maxLen - 3))}...` : raw;
  return sliced.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

// Standard ISO/IEC 15417 Code128 bar/space width patterns for symbols 0..106 (b1 s1 b2 s2 b3 s3[b4]).
const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

/**
 * Encodes printable ASCII text into ISO/IEC 15417 Code128 symbol values
 * (using automatic Subset B/C switching + modulo-103 checksum + Stop 106).
 */
export function encodeCode128Symbols(seedText: string): number[] {
  const clean = String(seedText || 'OMIHUB')
    .replace(/[^\x20-\x7e]/g, '')
    .trim() || 'OMIHUB';

  const countDigitsFrom = (idx: number): number => {
    let n = 0;
    while (idx + n < clean.length && clean.charCodeAt(idx + n) >= 48 && clean.charCodeAt(idx + n) <= 57) n++;
    return n;
  };

  const symbols: number[] = [];
  let inSubsetC = countDigitsFrom(0) >= 4 && clean.length >= 4;
  symbols.push(inSubsetC ? 105 : 104);

  let i = 0;
  while (i < clean.length) {
    const digitsAhead = countDigitsFrom(i);
    if (inSubsetC) {
      if (digitsAhead >= 2) {
        symbols.push(Number(clean.slice(i, i + 2)));
        i += 2;
      } else {
        symbols.push(100); // Code B switch
        inSubsetC = false;
      }
    } else {
      if ((i === 0 && digitsAhead >= 4) || (i > 0 && digitsAhead >= 6) || (digitsAhead >= 4 && i + digitsAhead === clean.length)) {
        symbols.push(99); // Code C switch
        inSubsetC = true;
      } else {
        symbols.push(clean.charCodeAt(i) - 32);
        i += 1;
      }
    }
  }

  let checksum = symbols[0];
  for (let idx = 1; idx < symbols.length; idx++) {
    checksum += symbols[idx] * idx;
  }
  symbols.push(checksum % 103);
  symbols.push(106); // Stop symbol
  return symbols;
}

/**
 * Renders an authentic scannable Code128 vector barcode centered inside [x, x + width]
 * with >= 10x quiet zones and exact ISO/IEC 15417 module geometry.
 */
export function buildBarcodeRectCommands(seedText: string, x: number, y: number, width: number, height: number): string {
  const symbols = encodeCode128Symbols(seedText);
  const patterns = symbols.map((sym) => CODE128_PATTERNS[sym] || CODE128_PATTERNS[0]);
  let totalModules = 0;
  for (const p of patterns) {
    for (let k = 0; k < p.length; k++) totalModules += Number(p[k]);
  }
  const quietModules = 10;
  const fullModules = totalModules + quietModules * 2;
  const modW = Math.max(0.45, Math.min(2.2, width / fullModules));
  const drawnWidth = totalModules * modW;
  let cursor = x + Math.max(0, (width - drawnWidth) / 2);

  const cmds: string[] = [];
  for (const p of patterns) {
    for (let k = 0; k < p.length; k++) {
      const units = Number(p[k]);
      const segW = units * modW;
      if (k % 2 === 0) {
        cmds.push(`${cursor.toFixed(2)} ${y.toFixed(1)} ${segW.toFixed(2)} ${height.toFixed(1)} re f`);
      }
      cursor += segW;
    }
  }
  return cmds.join('\n');
}

function buildPdfFromStream(contentStream: string): Uint8Array {
  const encoder = new TextEncoder();
  const streamByteLen = encoder.encode(contentStream).length;

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 283.46 425.20] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${streamByteLen} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];

  for (const obj of objects) {
    offsets.push(encoder.encode(pdf).length);
    pdf += obj;
  }

  const xrefOffset = encoder.encode(pdf).length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return encoder.encode(pdf);
}

/**
 * Thermal A6 Shipping Label Service & Print Job Ledger.
 * Fetches marketplace thermal A6 PDFs (Shopee/Lazada), generates A6 PDFs for TikTok / fallback,
 * stores and serves immutable PDFs via R2, and audits `orders.printed_at` / `label_print_jobs`.
 */
export class ShippingLabelService {
  buildLabelKey(shopId: string, orderSn: string): string {
    const safeShopId = shopId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeOrderSn = orderSn.replace(/[^a-zA-Z0-9_-]/g, '_');
    return `labels/${safeShopId}/${safeOrderSn}.pdf`;
  }

  buildBatchPdfKey(jobCode: string, createdAtMs: number): string {
    const safeJobCode = String(jobCode || 'JOB').replace(/[^a-zA-Z0-9_-]/g, '_');
    const vnDate = new Date((Number(createdAtMs) || Date.now()) + 7 * 3600 * 1000);
    const yyyy = vnDate.getUTCFullYear();
    const mm = String(vnDate.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(vnDate.getUTCDate()).padStart(2, '0');
    return `labels/jobs/${yyyy}-${mm}-${dd}/${safeJobCode}.pdf`;
  }

  /**
   * Merges one or more single-order A6 label PDFs into one consolidated multi-page PDF.
   */
  async mergePdfDocuments(
    items: ReadonlyArray<{ readonly orderSn: string; readonly pdfBytes: Uint8Array }>
  ): Promise<{
    readonly mergedBytes: Uint8Array | null;
    readonly mergedPages: number;
    readonly mergedOrderSns: ReadonlyArray<string>;
    readonly skippedErrors: ReadonlyArray<string>;
  }> {
    const mergedDoc = await PDFDocument.create();
    const mergedOrderSns: string[] = [];
    const skippedErrors: string[] = [];

    for (const item of items) {
      if (!isValidPdfBytes(item.pdfBytes)) {
        skippedErrors.push(`${item.orderSn}: INVALID_PDF_HEADER`);
        continue;
      }
      try {
        const srcDoc = await PDFDocument.load(item.pdfBytes, { ignoreEncryption: true });
        const pageIndices = srcDoc.getPageIndices();
        if (pageIndices.length === 0) {
          skippedErrors.push(`${item.orderSn}: EMPTY_PDF`);
          continue;
        }
        const copiedPages = await mergedDoc.copyPages(srcDoc, pageIndices);
        for (const page of copiedPages) {
          mergedDoc.addPage(page);
        }
        mergedOrderSns.push(item.orderSn);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        skippedErrors.push(`${item.orderSn}: ${msg}`);
      }
    }

    const mergedPages = mergedDoc.getPageCount();
    if (mergedPages === 0) {
      return { mergedBytes: null, mergedPages: 0, mergedOrderSns, skippedErrors };
    }

    const mergedBytes = await mergedDoc.save();
    return {
      mergedBytes,
      mergedPages,
      mergedOrderSns,
      skippedErrors,
    };
  }

  /**
   * Saves a thermal A6 PDF to R2 and optionally records the immutable key in D1 `orders`.
   * Preserves exact return shape & parameterized bind indexes (`args[0]` key, `args[2]` orderSn)
   * expected by integration tests while scoping updates by `shop_id`.
   */
  async saveLabelPdf(
    bucket: R2Bucket,
    db: D1Database,
    params: {
      shopId: string;
      orderSn: string;
      pdfBytes: Uint8Array;
      skipOrderUpdate?: boolean;
      labelOrigin?: string;
    }
  ): Promise<{ success: boolean; r2Key: string }> {
    const r2Key = this.buildLabelKey(params.shopId, params.orderSn);

    await bucket.put(r2Key, params.pdfBytes, {
      httpMetadata: {
        contentType: 'application/pdf',
        cacheControl: 'public, max-age=604800, immutable',
      },
      customMetadata: {
        shop_id: params.shopId,
        order_sn: params.orderSn,
        ...(params.labelOrigin ? { label_origin: params.labelOrigin } : {}),
      },
    });

    if (!params.skipOrderUpdate) {
      await db
        .prepare('UPDATE orders SET label_r2_key = ?, updated_at = ? WHERE order_sn = ? AND shop_id = ?;')
        .bind(r2Key, Date.now(), params.orderSn, params.shopId)
        .run();
    }

    return { success: true, r2Key };
  }

  /**
   * Retrieves an archived label PDF stream from R2.
   */
  async getLabelPdf(bucket: R2Bucket, r2Key: string): Promise<R2ObjectBody | null> {
    return await bucket.get(r2Key);
  }

  /**
   * Generates a valid minimal 1-page A6 PDF binary containing tracking info.
   * Retained for direct thermal label verification tests and lightweight fallback.
   */
  generateMinimalA6PdfBytes(orderSn: string, trackingNumber: string, carrier: string): Uint8Array {
    return this.generateOrderThermalA6PdfBytes({
      orderSn,
      trackingNumber,
      carrier,
      channel: 'omihub',
      shopName: 'Shop Huy Van',
      items: [],
    });
  }

  /**
   * Generates a full standardized A6 (100x150mm = 283.46x425.20pt) thermal shipping slip PDF
   * with visual barcode bars, tracking number, carrier, SKU breakdown, COD badge, and watermark.
   */
  generateOrderThermalA6PdfBytes(params: {
    readonly orderSn: string;
    readonly trackingNumber: string;
    readonly carrier: string;
    readonly channel?: string;
    readonly shopName?: string;
    readonly buyerName?: string | null;
    readonly totalAmount?: number | null;
    readonly paymentStatus?: string | null;
    readonly internalNote?: string | null;
    readonly watermarkText?: string | null;
    readonly items?: ReadonlyArray<LabelOrderItemSummary>;
  }): Uint8Array {
    const safeOrder = toPdfAscii(params.orderSn, 40) || 'N/A';
    const safeTracking = toPdfAscii(params.trackingNumber, 40) || safeOrder;
    const safeCarrier = toPdfAscii(params.carrier || 'VAN CHUYEN', 34);
    const safeChannel = toPdfAscii(params.channel || 'OMIHUB', 18).toUpperCase();
    const safeShop = toPdfAscii(params.shopName || 'Shop Huy Van', 36);
    const safeBuyer = toPdfAscii(params.buyerName || 'Khach hang', 36);
    const safeNote = params.internalNote ? toPdfAscii(params.internalNote, 52) : '';
    const safeWatermark = params.watermarkText ? toPdfAscii(params.watermarkText, 56) : '';
    const amountNum = Number(params.totalAmount || 0);
    const payUpper = String(params.paymentStatus || '').toUpperCase();
    const codText =
      payUpper === 'PAID'
        ? 'DA THANH TOAN (COD: 0 VND)'
        : amountNum > 0
          ? `THU HO COD: ${Math.round(amountNum).toLocaleString('en-US')} VND`
          : 'KIEM TRA DON KHI NHAN';

    const lines: string[] = [
      // Outer A6 border & header bar
      '0.8 w 8 8 267.46 409.20 re S',
      '0.08 0.12 0.20 rg 8 381 267.46 36.20 re f',
      '1 1 1 rg',
      'BT /F2 11 Tf 16 401 Td (' + `${safeChannel}  |  ${safeCarrier}` + ') Tj ET',
      'BT /F1 8.5 Tf 16 388 Td (' + `Shop: ${safeShop}` + ') Tj ET',
      // Barcode & tracking section
      '0 0 0 rg',
      buildBarcodeRectCommands(safeTracking, 18, 336, 247, 36),
      'BT /F2 12 Tf 18 321 Td (' + `MVD: ${safeTracking}` + ') Tj ET',
      'BT /F1 9 Tf 18 308 Td (' + `Ma don: ${safeOrder}` + ') Tj ET',
      '0.5 w 8 300 m 275.46 300 l S',
      // Buyer & COD summary
      'BT /F2 9.5 Tf 16 286 Td (' + `Nguoi nhan: ${safeBuyer}` + ') Tj ET',
      'BT /F2 10 Tf 16 271 Td (' + toPdfAscii(codText, 44) + ') Tj ET',
      '0.5 w 8 262 m 275.46 262 l S',
      'BT /F2 9 Tf 16 248 Td (DANH SACH SAN PHAM:) Tj ET',
    ];

    const items = Array.isArray(params.items) ? params.items.slice(0, 7) : [];
    let itemY = 232;
    if (items.length === 0) {
      lines.push(`BT /F1 8.5 Tf 16 ${itemY} Td (- Kiem tra dong goi theo ma don ${safeOrder}) Tj ET`);
      itemY -= 16;
    } else {
      for (const item of items) {
        const qty = Number(item.quantity || 1);
        const sku = toPdfAscii(item.sku || 'NOSKU', 20);
        const name = toPdfAscii(item.item_name || 'San pham', 32);
        lines.push(`BT /F2 8.5 Tf 16 ${itemY} Td (${qty}x [${sku}]) Tj ET`);
        lines.push(`BT /F1 8 Tf 22 ${itemY - 11} Td (${name}) Tj ET`);
        itemY -= 24;
        if (itemY < 72) break;
      }
      if ((params.items?.length ?? 0) > items.length) {
        lines.push(
          `BT /F1 8 Tf 16 ${Math.max(itemY, 64)} Td (... va ${params.items!.length - items.length} san pham khac) Tj ET`
        );
      }
    }

    if (safeNote) {
      lines.push('0.4 w 8 56 m 275.46 56 l S');
      lines.push(`BT /F1 8 Tf 16 42 Td (Ghi chu: ${safeNote}) Tj ET`);
    }

    lines.push('0.4 w 8 30 m 275.46 30 l S');
    const footerMsg = safeWatermark || 'OmiHub Core A6 Thermal Label - Quay video khi mo hang';
    lines.push(`BT /F1 7.5 Tf 16 16 Td (${footerMsg}) Tj ET`);

    return buildPdfFromStream(lines.join('\n'));
  }

  /**
   * Resolves a shipping label PDF for one order: serves cached R2 PDF first unless `forceRefresh`,
   * otherwise fetches official PDF from Shopee/Lazada or creates standardized A6 thermal PDF.
   */
  async getOrFetchOrderLabel(
    db: D1Database,
    bucket: R2Bucket,
    params: {
      readonly order: ShippingLabelOrderRow;
      readonly items?: ReadonlyArray<LabelOrderItemSummary>;
      readonly shopName?: string;
      readonly registry?: ConnectorRegistry;
      readonly masterEncryptionKey?: string;
      readonly forceRefresh?: boolean;
      readonly allowFallbackA6?: boolean;
      readonly watermarkText?: string | null;
      readonly preloadedAuth?: any;
      readonly skipOrderUpdate?: boolean;
    }
  ): Promise<{
    readonly ok: boolean;
    readonly pdfBytes?: Uint8Array;
    readonly r2Key?: string;
    readonly source?: LabelPdfSource;
    readonly warning?: string;
    readonly error?: string;
  }> {
    const order = params.order;
    const candidateKeys = Array.from(
      new Set([order.label_r2_key, this.buildLabelKey(order.shop_id, order.order_sn)].filter(Boolean))
    ) as string[];

    const ch = String(order.channel || '').toLowerCase();
    for (const key of candidateKeys) {
      if (params.forceRefresh && ch !== 'tiktok') break;
      try {
        const obj = await this.getLabelPdf(bucket, key);
        if (obj) {
          const rawBuf =
            typeof (obj as any).arrayBuffer === 'function'
              ? await (obj as any).arrayBuffer()
              : obj.body
                ? await new Response(obj.body).arrayBuffer()
                : null;
          const buf = rawBuf ? new Uint8Array(rawBuf) : null;
          if (isValidPdfBytes(buf)) {
            let labelOrigin = String((obj as any)?.customMetadata?.label_origin || '');
            if (!labelOrigin && params.forceRefresh && typeof (bucket as any).head === 'function') {
              const headObj = await (bucket as any).head(key).catch(() => null);
              labelOrigin = String(headObj?.customMetadata?.label_origin || '');
            }
            if (!params.forceRefresh || labelOrigin === 'TIKTOK_OFFICIAL_PDF') {
              if (!params.skipOrderUpdate && (!order.label_r2_key || order.label_r2_key !== key)) {
                await db
                  .prepare('UPDATE orders SET label_r2_key = ?, updated_at = ? WHERE id = ?;')
                  .bind(key, Date.now(), order.id)
                  .run();
              }
              return {
                ok: true,
                pdfBytes: buf!,
                r2Key: key,
                source: 'R2_CACHE',
              };
            }
          }
        }
      } catch {
        // Continue to fresh fetch
      }
    }
    const hasTracking = isGenuineCarrierTracking(order.tracking_number, order.order_sn);
    const trackingStr = hasTracking ? String(order.tracking_number).trim() : '';

    if (!trackingStr) {
      return {
        ok: false,
        error: `Đơn #${order.order_sn} chưa có mã vận đơn thật từ sàn.`,
      };
    }

    let upstreamError: string | undefined;

    if ((ch === 'shopee' || ch === 'lazada') && params.registry && params.masterEncryptionKey) {
      try {
        if (params.registry.has(ch)) {
          const authCtx =
            params.preloadedAuth ||
            (await new TokenManagerService(params.masterEncryptionKey).ensureValidShopAuth(
              db,
              params.registry,
              {
                channel: ch,
                shopId: order.shop_id,
              }
            ));
          const connector = params.registry.resolve(ch) as any;
          if (typeof connector?.downloadShippingLabelPdf === 'function') {
            const downloaded: Uint8Array =
              ch === 'shopee'
                ? await connector.downloadShippingLabelPdf(authCtx, [
                    {
                      orderSn: order.order_sn,
                      packageNumber: order.package_number || undefined,
                      trackingNumber: trackingStr,
                    },
                  ])
                : await connector.downloadShippingLabelPdf(authCtx, [
                    order.package_number || order.order_sn,
                  ]);

            if (isValidPdfBytes(downloaded)) {
              const saved = await this.saveLabelPdf(bucket, db, {
                shopId: order.shop_id,
                orderSn: order.order_sn,
                pdfBytes: downloaded,
                skipOrderUpdate: params.skipOrderUpdate,
              });
              return {
                ok: true,
                pdfBytes: downloaded,
                r2Key: saved.r2Key,
                source: 'MARKETPLACE_PDF',
              };
            }
            upstreamError = 'Sàn không trả tệp PDF hợp lệ.';
          }
        }
      } catch (err) {
        upstreamError = err instanceof Error ? err.message : String(err);
      }
    }

    if (ch !== 'tiktok' && ch !== 'manual' && params.allowFallbackA6 === false) {
      return {
        ok: false,
        error: upstreamError || `Không tải được tem PDF từ sàn ${ch}.`,
      };
    }

    const generated = this.generateOrderThermalA6PdfBytes({
      orderSn: order.order_sn,
      trackingNumber: trackingStr,
      carrier: order.shipping_carrier || 'Van chuyen',
      channel: order.channel,
      shopName: params.shopName || order.shop_id,
      buyerName: order.buyer_name,
      totalAmount: order.total_amount,
      paymentStatus: order.payment_status,
      internalNote: order.internal_note,
      watermarkText: params.watermarkText,
      items: params.items,
    });

    const saved = await this.saveLabelPdf(bucket, db, {
      shopId: order.shop_id,
      orderSn: order.order_sn,
      pdfBytes: generated,
      skipOrderUpdate: params.skipOrderUpdate,
    });

    const source: LabelPdfSource =
      ch === 'tiktok' || ch === 'manual' ? 'OMIHUB_THERMAL_A6' : 'OMIHUB_THERMAL_FALLBACK';

    return {
      ok: true,
      pdfBytes: generated,
      r2Key: saved.r2Key,
      source,
      ...(upstreamError ? { warning: `Phiếu chuẩn A6 OmiHub (${upstreamError})` } : {}),
    };
  }

  /**
   * Prints a batch of orders (up to 50), archives each label PDF in R2, increments
   * `orders.printed_at` + `orders.print_count`, records an audit batch in `label_print_jobs`,
   * and invalidates affected shop order caches.
   */
  async printOrdersBatch(
    db: D1Database,
    bucket: R2Bucket,
    params: {
      readonly orderSns: ReadonlyArray<string>;
      readonly shopId?: string;
      readonly allowedShopIds?: ReadonlyArray<string>;
      readonly registry?: ConnectorRegistry;
      readonly masterEncryptionKey?: string;
      readonly forceRefresh?: boolean;
      readonly watermarkText?: string | null;
      readonly printerName?: string | null;
      readonly note?: string | null;
      readonly operatorId: string;
    }
  ): Promise<{
    readonly ok: boolean;
    readonly reason?: 'EMPTY_ORDER_LIST' | 'TOO_MANY_ORDERS' | 'FORBIDDEN_SHOP_SCOPE' | 'ORDERS_NOT_FOUND';
    readonly job?: LabelPrintJobRecord;
    readonly results: ReadonlyArray<PrintBatchOrderOutcome>;
  }> {
    const uniqueOrderSns = Array.from(
      new Set(params.orderSns.map((s) => String(s || '').trim()).filter(Boolean))
    );
    if (uniqueOrderSns.length === 0) {
      return { ok: false, reason: 'EMPTY_ORDER_LIST', results: [] };
    }
    if (uniqueOrderSns.length > MAX_PRINT_BATCH_ORDERS) {
      return { ok: false, reason: 'TOO_MANY_ORDERS', results: [] };
    }

    const cleanShopId = typeof params.shopId === 'string' && params.shopId.trim() ? params.shopId.trim() : undefined;
    const allowedSet =
      params.allowedShopIds !== undefined
        ? new Set(params.allowedShopIds.map((s) => String(s).trim()).filter(Boolean))
        : null;

    if (allowedSet && allowedSet.size === 0) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE', results: [] };
    }

    if (cleanShopId && allowedSet && !allowedSet.has(cleanShopId)) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE', results: [] };
    }

    const placeholders = uniqueOrderSns.map(() => '?').join(', ');
    const orderQuerySql = cleanShopId
      ? `SELECT * FROM orders WHERE order_sn IN (${placeholders}) AND shop_id = ?`
      : `SELECT * FROM orders WHERE order_sn IN (${placeholders})`;
    const orderBindings = cleanShopId ? [...uniqueOrderSns, cleanShopId] : [...uniqueOrderSns];
    const orderRowsRes = await db
      .prepare(orderQuerySql)
      .bind(...orderBindings)
      .all<ShippingLabelOrderRow>();
    const foundRows = orderRowsRes.results ?? [];

    if (foundRows.length === 0) {
      return { ok: false, reason: 'ORDERS_NOT_FOUND', results: [] };
    }

    if (allowedSet && foundRows.some((r) => !allowedSet.has(r.shop_id))) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE', results: [] };
    }

    const rowsBySn = new Map<string, ShippingLabelOrderRow[]>();
    for (const row of foundRows) {
      const list = rowsBySn.get(row.order_sn) ?? [];
      list.push(row);
      rowsBySn.set(row.order_sn, list);
    }

    // Batch-load order items keyed by order_id & shop names cleanly (zero cross-shop item leakage, zero N+1)
    const orderIdPlaceholders = foundRows.map(() => '?').join(', ');
    const itemsRes = await db
      .prepare(
        `SELECT order_id, sku, item_name, quantity, price FROM order_items WHERE order_id IN (${orderIdPlaceholders}) ORDER BY id ASC;`
      )
      .bind(...foundRows.map((r) => r.id))
      .all<{ order_id: string; sku: string; item_name: string; quantity: number; price: number }>();
    const itemsByOrderId = new Map<string, LabelOrderItemSummary[]>();
    for (const item of itemsRes.results ?? []) {
      const list = itemsByOrderId.get(item.order_id) ?? [];
      list.push(item);
      itemsByOrderId.set(item.order_id, list);
    }

    const shopsRes = await db
      .prepare('SELECT shop_id, shop_name FROM shops LIMIT 100;')
      .all<Pick<ShopRecord, 'shop_id' | 'shop_name'>>();
    const shopNameById = new Map<string, string>();
    for (const shop of shopsRes.results ?? []) {
      shopNameById.set(shop.shop_id, shop.shop_name);
    }

    const schemaCols = await inspectOrdersMetadataColumns(db);
    const hasPrintCols = schemaCols.hasPrintedAt && schemaCols.hasPrintCount;
    const nowMs = Date.now();
    const outcomes: PrintBatchOrderOutcome[] = [];
    const successfulPdfBuffers: Array<{ orderSn: string; pdfBytes: Uint8Array }> = [];
    const sourceCounts: Record<string, number> = {};
    const touchedShopIds = new Set<string>();
    const touchedChannels = new Set<string>();
    const authCache = new Map<string, Promise<any> | any>();
    const tokenManager =
      params.registry && params.masterEncryptionKey
        ? new TokenManagerService(params.masterEncryptionKey)
        : null;

    for (const orderSn of uniqueOrderSns) {
      const matchingRows = rowsBySn.get(orderSn) ?? [];
      if (matchingRows.length === 0) {
        outcomes.push({
          ok: false,
          orderSn,
          shopId: cleanShopId || 'unknown',
          channel: 'unknown',
          trackingNumber: null,
          carrier: null,
          error: `Không tìm thấy đơn #${orderSn}.`,
        });
        continue;
      }
      if (matchingRows.length > 1 && !cleanShopId) {
        outcomes.push({
          ok: false,
          orderSn,
          shopId: 'ambiguous',
          channel: matchingRows[0]?.channel || 'unknown',
          trackingNumber: null,
          carrier: null,
          error: `AMBIGUOUS_ORDER_SN: Mã đơn #${orderSn} trùng giữa nhiều gian hàng, vui lòng lọc theo shop.`,
        });
        continue;
      }
      const row = matchingRows[0];

      const chLower = String(row.channel || '').toLowerCase();
      touchedShopIds.add(row.shop_id);
      touchedChannels.add(chLower);

      let preloadedAuth: any;
      if ((chLower === 'shopee' || chLower === 'lazada') && tokenManager && params.registry?.has(chLower)) {
        const cacheKey = `${chLower}::${row.shop_id}`;
        if (!authCache.has(cacheKey)) {
          authCache.set(
            cacheKey,
            tokenManager
              .ensureValidShopAuth(db, params.registry, {
                channel: chLower,
                shopId: row.shop_id,
              })
              .catch(() => undefined)
          );
        }
        preloadedAuth = await authCache.get(cacheKey);
      }

      const resolved = await this.getOrFetchOrderLabel(db, bucket, {
        order: row,
        items: itemsByOrderId.get(row.id) ?? [],
        shopName: shopNameById.get(row.shop_id) || row.shop_id,
        registry: params.registry,
        masterEncryptionKey: params.masterEncryptionKey,
        forceRefresh: params.forceRefresh,
        allowFallbackA6: true,
        watermarkText: params.watermarkText,
        preloadedAuth,
        skipOrderUpdate: true,
      });

      if (!resolved.ok || !resolved.r2Key || !resolved.source) {
        outcomes.push({
          ok: false,
          orderSn: row.order_sn,
          shopId: row.shop_id,
          channel: row.channel,
          trackingNumber: row.tracking_number ?? null,
          carrier: row.shipping_carrier ?? null,
          error: resolved.error || 'Không thể tạo/tải phiếu in.',
        });
        continue;
      }

      const nextPrintCount = Number(row.print_count ?? 0) + 1;
      const effectivePrintedAt = row.printed_at && Number(row.printed_at) > 0 ? Number(row.printed_at) : nowMs;
      if (hasPrintCols) {
        await db
          .prepare(
            'UPDATE orders SET label_r2_key = ?, printed_at = COALESCE(printed_at, ?), print_count = COALESCE(print_count, 0) + 1, updated_at = ? WHERE id = ?;'
          )
          .bind(resolved.r2Key, nowMs, nowMs, row.id)
          .run();
      } else {
        await db
          .prepare('UPDATE orders SET label_r2_key = ?, updated_at = ? WHERE id = ?;')
          .bind(resolved.r2Key, nowMs, row.id)
          .run();
      }

      sourceCounts[resolved.source] = (sourceCounts[resolved.source] ?? 0) + 1;
      if (resolved.pdfBytes && isValidPdfBytes(resolved.pdfBytes)) {
        successfulPdfBuffers.push({
          orderSn: row.order_sn,
          pdfBytes: resolved.pdfBytes,
        });
      }
      outcomes.push({
        ok: true,
        orderSn: row.order_sn,
        shopId: row.shop_id,
        channel: row.channel,
        trackingNumber: row.tracking_number ?? null,
        carrier: row.shipping_carrier ?? null,
        r2Key: resolved.r2Key,
        source: resolved.source,
        labelUrl: `/api/v1/orders/${encodeURIComponent(row.order_sn)}/label?shop_id=${encodeURIComponent(row.shop_id)}`,
        printedAt: effectivePrintedAt,
        printCount: nextPrintCount,
        ...(resolved.warning ? { warning: resolved.warning } : {}),
      });
    }

    const successCount = outcomes.filter((o) => o.ok).length;
    const failedCount = outcomes.length - successCount;
    const jobStatus: LabelPrintJobRecord['status'] =
      successCount === 0 ? 'FAILED' : failedCount > 0 ? 'PARTIAL' : 'COMPLETED';

    const jobShopId = touchedShopIds.size === 1 ? Array.from(touchedShopIds)[0] : cleanShopId || 'all';
    const jobChannel = touchedChannels.size === 1 ? Array.from(touchedChannels)[0] : 'all';
    const vnNow = new Date(nowMs + 7 * 3600 * 1000);
    const yymmdd = `${String(vnNow.getUTCFullYear()).slice(2)}${String(vnNow.getUTCMonth() + 1).padStart(2, '0')}${String(vnNow.getUTCDate()).padStart(2, '0')}`;
    const jobCode = `IN-${yymmdd}-${String(nowMs).slice(-4)}`;
    const jobId = `pj_${nowMs}_${Math.random().toString(36).slice(2, 8)}`;

    let mergedR2Key: string | null = null;
    let mergedPdfUrl: string | null = null;
    let mergedPageCount = 0;
    if (successfulPdfBuffers.length > 0) {
      const merged = await this.mergePdfDocuments(successfulPdfBuffers);
      if (merged.mergedBytes && merged.mergedPages > 0) {
        const candidateBatchKey = this.buildBatchPdfKey(jobCode, nowMs);
        try {
          await bucket.put(candidateBatchKey, merged.mergedBytes, {
            httpMetadata: {
              contentType: 'application/pdf',
              cacheControl: 'public, max-age=604800, immutable',
            },
            customMetadata: {
              job_code: jobCode,
              merged_pages: String(merged.mergedPages),
              merged_orders: String(merged.mergedOrderSns.length),
              created_at: String(nowMs),
            },
          });
          mergedR2Key = candidateBatchKey;
          mergedPdfUrl = `/api/v1/orders/print-jobs/${encodeURIComponent(jobCode)}/pdf`;
          mergedPageCount = merged.mergedPages;
        } catch {
          // Keep individual order label PDFs working even if R2 batch upload fails.
        }
      }
    }

    const sourceSummary = Object.entries(sourceCounts)
      .map(([k, v]) => `${k}:${v}`)
      .join(', ');
    const compactOrders = outcomes.map((o) => ({
      orderSn: o.orderSn,
      shopId: o.shopId,
      channel: o.channel,
      trackingNumber: o.trackingNumber,
      ...(o.r2Key ? { r2Key: o.r2Key } : {}),
      ...(o.source ? { source: o.source } : {}),
      ok: o.ok,
      ...(o.error ? { error: o.error } : {}),
    }));

    let persistedJob = false;
    try {
      await db
        .prepare(
          `INSERT INTO label_print_jobs (
            id, job_code, shop_id, channel, status, total_orders, success_count, failed_count,
            source_summary, order_sns_json, printer_name, operator_id, note, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .bind(
          jobId,
          jobCode,
          jobShopId,
          jobChannel,
          jobStatus,
          outcomes.length,
          successCount,
          failedCount,
          sourceSummary || null,
          JSON.stringify(compactOrders),
          params.printerName ? String(params.printerName).slice(0, 80) : null,
          params.operatorId || 'system',
          params.note ? String(params.note).slice(0, 300) : null,
          nowMs
        )
        .run();
      persistedJob = true;
    } catch {
      // Migration 0021 might not exist in legacy unit test mocks; outcomes remain valid.
    }

    for (const sid of touchedShopIds) {
      await invalidateOrderReadCache(db, sid);
    }

    const jobRecord: LabelPrintJobRecord = {
      id: jobId,
      job_code: jobCode,
      shop_id: jobShopId,
      channel: jobChannel,
      status: jobStatus,
      total_orders: outcomes.length,
      success_count: successCount,
      failed_count: failedCount,
      source_summary: sourceSummary || null,
      orders: compactOrders,
      printer_name: params.printerName ? String(params.printerName).slice(0, 80) : null,
      operator_id: params.operatorId || 'system',
      note: params.note ? String(params.note).slice(0, 300) : persistedJob ? null : 'LEGACY_NO_JOB_TABLE',
      merged_r2_key: mergedR2Key,
      merged_pdf_url: mergedPdfUrl,
      merged_page_count: mergedPageCount,
      created_at: nowMs,
    };

    return {
      ok: successCount > 0,
      job: jobRecord,
      results: outcomes,
    };
  }

  /**
   * Lists recent batch print jobs (`label_print_jobs`) scoped to operator's shops.
   */
  async listPrintJobs(
    db: D1Database,
    params: {
      readonly shopId?: string;
      readonly allowedShopIds?: ReadonlyArray<string>;
      readonly search?: string;
      readonly limit?: number;
    }
  ): Promise<{
    readonly jobs: ReadonlyArray<LabelPrintJobRecord>;
    readonly schemaReady: boolean;
  }> {
    const limit = Math.min(50, Math.max(1, Number(params.limit || 30)));
    const cleanShopId = typeof params.shopId === 'string' && params.shopId.trim() && params.shopId !== 'all'
      ? params.shopId.trim()
      : undefined;
    const allowedSet =
      params.allowedShopIds !== undefined
        ? new Set(params.allowedShopIds.map((s) => String(s).trim()).filter(Boolean))
        : null;
    if (allowedSet && allowedSet.size === 0) {
      return { jobs: [], schemaReady: true };
    }
    const searchLower = String(params.search || '').trim().toLowerCase();

    try {
      const fetchLimit = Math.min(200, Math.max(limit * 4, 80));
      const res = await db
        .prepare('SELECT * FROM label_print_jobs ORDER BY created_at DESC LIMIT ?;')
        .bind(fetchLimit)
        .all<{
          id: string;
          job_code: string;
          shop_id: string;
          channel: string;
          status: 'COMPLETED' | 'PARTIAL' | 'FAILED';
          total_orders: number;
          success_count: number;
          failed_count: number;
          source_summary: string | null;
          order_sns_json: string;
          printer_name: string | null;
          operator_id: string;
          note: string | null;
          created_at: number;
        }>();

      const jobs: LabelPrintJobRecord[] = [];
      for (const row of res.results ?? []) {
        if (jobs.length >= limit) break;
        let parsedOrders: LabelPrintJobRecord['orders'] = [];
        try {
          const arr = JSON.parse(row.order_sns_json || '[]');
          if (Array.isArray(arr)) parsedOrders = arr;
        } catch {
          parsedOrders = [];
        }

        if (allowedSet) {
          if (row.shop_id !== 'all' && !allowedSet.has(row.shop_id)) continue;
          parsedOrders = parsedOrders.filter((o) => o && allowedSet.has(String(o.shopId || '')));
          if (parsedOrders.length === 0) continue;
        }

        if (cleanShopId) {
          parsedOrders = parsedOrders.filter((o) => o && String(o.shopId || '') === cleanShopId);
          if (row.shop_id !== cleanShopId && parsedOrders.length === 0) continue;
        }

        if (searchLower) {
          const scopedOrderSns = parsedOrders.map((o) => `${o.orderSn} ${o.shopId} ${o.trackingNumber || ''}`).join(' ');
          const hay = [
            row.job_code,
            scopedOrderSns,
            row.operator_id,
            row.note || '',
            row.channel,
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(searchLower)) continue;
        }

        const isSliced = Boolean(allowedSet || cleanShopId);
        const scopedTotal = isSliced ? parsedOrders.length : Number(row.total_orders || 0);
        const scopedOk = isSliced ? parsedOrders.filter((o) => o.ok !== false).length : Number(row.success_count || 0);
        const scopedFail = isSliced ? scopedTotal - scopedOk : Number(row.failed_count || 0);

        jobs.push({
          id: row.id,
          job_code: row.job_code,
          shop_id: cleanShopId || row.shop_id,
          channel: row.channel,
          status:
            scopedOk === 0 && scopedFail > 0
              ? 'FAILED'
              : scopedFail > 0 && scopedOk > 0
                ? 'PARTIAL'
                : row.status,
          total_orders: scopedTotal,
          success_count: scopedOk,
          failed_count: scopedFail,
          source_summary: row.source_summary ?? null,
          orders: parsedOrders,
          printer_name: row.printer_name ?? null,
          operator_id: row.operator_id || 'system',
          note: row.note ?? null,
          merged_pdf_url: scopedOk > 0 ? `/api/v1/orders/print-jobs/${encodeURIComponent(row.job_code)}/pdf` : null,
          created_at: Number(row.created_at || 0),
        });
      }

      return { jobs, schemaReady: true };
    } catch {
      return { jobs: [], schemaReady: false };
    }
  }

  /**
   * Returns detailed metadata for a single batch print job (`job_code`),
   * enriching authorized orders with tracking, buyer, and order_id-isolated SKUs.
   */
  async getPrintJobDetail(
    db: D1Database,
    jobCode: string,
    params?: { readonly allowedShopIds?: ReadonlyArray<string> }
  ): Promise<{
    readonly ok: boolean;
    readonly reason?: 'JOB_NOT_FOUND' | 'FORBIDDEN_SHOP_SCOPE';
    readonly job?: {
      readonly id: string;
      readonly job_code: string;
      readonly shop_id: string;
      readonly channel: string;
      readonly status: 'COMPLETED' | 'PARTIAL' | 'FAILED';
      readonly total_orders: number;
      readonly success_count: number;
      readonly failed_count: number;
      readonly source_summary: string | null;
      readonly printer_name: string | null;
      readonly operator_id: string;
      readonly note: string | null;
      readonly merged_pdf_url: string | null;
      readonly created_at: number;
      readonly orders: ReadonlyArray<{
        readonly orderSn: string;
        readonly shopId: string;
        readonly shopName: string;
        readonly channel: string;
        readonly ok: boolean;
        readonly source: string | null;
        readonly error: string | null;
        readonly trackingNumber: string | null;
        readonly shippingCarrier: string | null;
        readonly buyerName: string | null;
        readonly totalAmount: number;
        readonly labelUrl: string | null;
        readonly items: ReadonlyArray<{
          readonly sku: string;
          readonly itemName: string;
          readonly quantity: number;
          readonly price: number;
          readonly imageUrl: string | null;
        }>;
      }>;
    };
  }> {
    const cleanJobCode = String(jobCode || '').trim();
    if (!cleanJobCode) return { ok: false, reason: 'JOB_NOT_FOUND' };

    const res = await db
      .prepare('SELECT * FROM label_print_jobs WHERE job_code = ? ORDER BY created_at DESC LIMIT 1;')
      .bind(cleanJobCode)
      .all<any>();
    const row = res.results?.[0];
    if (!row) return { ok: false, reason: 'JOB_NOT_FOUND' };

    let parsedOrders: Array<{
      orderSn?: string;
      shopId?: string;
      channel?: string;
      trackingNumber?: string | null;
      source?: string;
      ok?: boolean;
      error?: string;
    }> = [];
    try {
      const arr = JSON.parse(row.order_sns_json || '[]');
      if (Array.isArray(arr)) parsedOrders = arr;
    } catch {
      parsedOrders = [];
    }

    const allowedSet =
      params?.allowedShopIds !== undefined
        ? new Set(params.allowedShopIds.map((s) => String(s).trim()).filter(Boolean))
        : null;
    if (allowedSet && allowedSet.size === 0) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE' };
    }
    if (allowedSet) {
      if (row.shop_id !== 'all' && !allowedSet.has(String(row.shop_id || '').trim())) {
        return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE' };
      }
      parsedOrders = parsedOrders.filter((o) => o && allowedSet.has(String(o.shopId || '').trim()));
      if (parsedOrders.length === 0) {
        return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE' };
      }
    }

    const orderSns = Array.from(new Set(parsedOrders.map((o) => String(o?.orderSn || '').trim()).filter(Boolean)));
    const orderByKey = new Map<string, any>();
    const orderBySn = new Map<string, any>();
    const orderIds: string[] = [];
    for (let i = 0; i < orderSns.length; i += 30) {
      const chunk = orderSns.slice(i, i + 30);
      const ph = chunk.map(() => '?').join(', ');
      const ordRes = await db
        .prepare(
          `SELECT id, shop_id, order_sn, channel, tracking_number, shipping_carrier, buyer_name, total_amount
           FROM orders
           WHERE order_sn IN (${ph});`
        )
        .bind(...chunk)
        .all<any>();
      for (const ord of ordRes.results ?? []) {
        if (allowedSet && !allowedSet.has(String(ord.shop_id || '').trim())) continue;
        orderByKey.set(`${ord.order_sn}::${ord.shop_id}`, ord);
        if (!orderBySn.has(ord.order_sn)) orderBySn.set(ord.order_sn, ord);
        if (ord.id) orderIds.push(String(ord.id));
      }
    }

    const itemsByOrderId = new Map<string, Array<{ sku: string; itemName: string; quantity: number; price: number; imageUrl: string | null }>>();
    const uniqueOrderIds = Array.from(new Set(orderIds));
    for (let i = 0; i < uniqueOrderIds.length; i += 30) {
      const chunk = uniqueOrderIds.slice(i, i + 30);
      const ph = chunk.map(() => '?').join(', ');
      const itRes = await db
        .prepare(
          `SELECT order_id, sku, item_name, quantity, price, image_url
           FROM order_items
           WHERE order_id IN (${ph})
           ORDER BY id ASC;`
        )
        .bind(...chunk)
        .all<any>();
      for (const it of itRes.results ?? []) {
        const oid = String(it.order_id || '');
        const list = itemsByOrderId.get(oid) ?? [];
        list.push({
          sku: String(it.sku || ''),
          itemName: String(it.item_name || it.sku || ''),
          quantity: Number(it.quantity || 1),
          price: Number(it.price || 0),
          imageUrl: it.image_url ?? null,
        });
        itemsByOrderId.set(oid, list);
      }
    }

    const shopsMap = new Map<string, string>();
    const shopRes = await db.prepare('SELECT shop_id, shop_name FROM shops LIMIT 50;').all<{ shop_id: string; shop_name: string }>();
    for (const s of shopRes.results ?? []) {
      shopsMap.set(s.shop_id, s.shop_name || s.shop_id);
    }

    const detailedOrders = parsedOrders
      .filter((o) => o && o.orderSn)
      .map((o) => {
        const sn = String(o.orderSn || '').trim();
        const sid = String(o.shopId || '').trim();
        const ordRow = sid ? (orderByKey.get(`${sn}::${sid}`) || null) : (orderBySn.get(sn) || null);
        const resolvedSid = sid || String(ordRow?.shop_id || '');
        const resolvedOk = o.ok !== false;
        return {
          orderSn: sn,
          shopId: resolvedSid,
          shopName: shopsMap.get(resolvedSid) || resolvedSid || 'Shop',
          channel: String(o.channel || ordRow?.channel || row.channel || '').toLowerCase(),
          ok: resolvedOk,
          source: o.source ?? null,
          error: o.error ?? null,
          trackingNumber: o.trackingNumber ?? ordRow?.tracking_number ?? null,
          shippingCarrier: ordRow?.shipping_carrier ?? null,
          buyerName: ordRow?.buyer_name ?? null,
          totalAmount: Number(ordRow?.total_amount ?? 0),
          labelUrl: resolvedOk
            ? `/api/v1/orders/${encodeURIComponent(sn)}/label${resolvedSid ? `?shop_id=${encodeURIComponent(resolvedSid)}` : ''}`
            : null,
          items: ordRow?.id ? (itemsByOrderId.get(String(ordRow.id)) ?? []) : [],
        };
      });

    const isSliced = Boolean(allowedSet);
    const totalOrders = isSliced ? detailedOrders.length : Number(row.total_orders || detailedOrders.length);
    const successCount = isSliced ? detailedOrders.filter((o) => o.ok).length : Number(row.success_count || 0);
    const failedCount = isSliced ? totalOrders - successCount : Number(row.failed_count || 0);
    const derivedStatus: 'COMPLETED' | 'PARTIAL' | 'FAILED' =
      successCount === 0 && failedCount > 0
        ? 'FAILED'
        : failedCount > 0 && successCount > 0
          ? 'PARTIAL'
          : (row.status || 'COMPLETED');

    return {
      ok: true,
      job: {
        id: String(row.id),
        job_code: String(row.job_code),
        shop_id: String(row.shop_id || 'all'),
        channel: String(row.channel || 'mixed'),
        status: derivedStatus,
        total_orders: totalOrders,
        success_count: successCount,
        failed_count: failedCount,
        source_summary: row.source_summary ?? null,
        printer_name: row.printer_name ?? null,
        operator_id: String(row.operator_id || 'operator'),
        note: row.note ?? null,
        merged_pdf_url: successCount > 0 ? `/api/v1/orders/print-jobs/${encodeURIComponent(row.job_code)}/pdf` : null,
        created_at: Number(row.created_at || 0),
        orders: detailedOrders,
      },
    };
  }

  /**
   * Streams or lazily merges the combined multi-page A6 PDF for a print job (`job_code`).
   * Enforces shop-scope isolation so restricted staff can never read another shop's pages.
   */
  async getBatchPrintPdf(
    db: D1Database,
    bucket: R2Bucket,
    jobCode: string,
    params?: {
      readonly allowedShopIds?: ReadonlyArray<string>;
    }
  ): Promise<{
    readonly ok: boolean;
    readonly reason?: 'JOB_NOT_FOUND' | 'FORBIDDEN_SHOP_SCOPE' | 'NO_PDF_LABELS';
    readonly jobCode?: string;
    readonly pdfBytes?: Uint8Array;
    readonly pageCount?: number;
    readonly scoped?: boolean;
  }> {
    const cleanJobCode = String(jobCode || '').trim();
    if (!cleanJobCode) {
      return { ok: false, reason: 'JOB_NOT_FOUND' };
    }

    const res = await db
      .prepare('SELECT job_code, shop_id, order_sns_json, created_at FROM label_print_jobs WHERE job_code = ? ORDER BY created_at DESC LIMIT 1;')
      .bind(cleanJobCode)
      .all<{
        job_code: string;
        shop_id: string;
        order_sns_json: string;
        created_at: number;
      }>();
    const row = res.results?.[0];
    if (!row) {
      return { ok: false, reason: 'JOB_NOT_FOUND' };
    }

    let parsedOrders: Array<{
      orderSn?: string;
      shopId?: string;
      r2Key?: string;
      ok?: boolean;
    }> = [];
    try {
      const arr = JSON.parse(row.order_sns_json || '[]');
      if (Array.isArray(arr)) parsedOrders = arr;
    } catch {
      parsedOrders = [];
    }

    const okOrders = parsedOrders.filter((o) => o && o.ok !== false && o.orderSn && o.shopId);
    const allowedSet =
      params?.allowedShopIds !== undefined
        ? new Set(params.allowedShopIds.map((s) => String(s).trim()).filter(Boolean))
        : null;

    if (allowedSet && allowedSet.size === 0) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE' };
    }

    let targetOrders = okOrders;
    let isRestrictedSubset = false;
    if (allowedSet) {
      if (row.shop_id !== 'all' && !allowedSet.has(row.shop_id)) {
        return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE' };
      }
      targetOrders = okOrders.filter((o) => allowedSet.has(String(o.shopId || '')));
      if (targetOrders.length === 0) {
        return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE' };
      }
      isRestrictedSubset = targetOrders.length < okOrders.length;
    }

    const batchKey = this.buildBatchPdfKey(row.job_code, Number(row.created_at || Date.now()));
    if (!isRestrictedSubset) {
      try {
        const cachedObj = await this.getLabelPdf(bucket, batchKey);
        if (cachedObj) {
          const rawBuf =
            typeof (cachedObj as any).arrayBuffer === 'function'
              ? await (cachedObj as any).arrayBuffer()
              : cachedObj.body
                ? await new Response(cachedObj.body).arrayBuffer()
                : null;
          const bytes = rawBuf ? new Uint8Array(rawBuf) : null;
          if (isValidPdfBytes(bytes)) {
            const parsedDoc = await PDFDocument.load(bytes!, { ignoreEncryption: true }).catch(() => null);
            const pageCount = parsedDoc ? parsedDoc.getPageCount() : 0;
            if (pageCount > 0) {
              return {
                ok: true,
                jobCode: row.job_code,
                pdfBytes: bytes!,
                pageCount,
                scoped: false,
              };
            }
          }
        }
      } catch {
        // Fallback to rebuilding from per-order R2 PDFs
      }
    }

    const pdfItems: Array<{ orderSn: string; pdfBytes: Uint8Array }> = [];
    for (const order of targetOrders) {
      const orderSn = String(order.orderSn || '');
      const shopId = String(order.shopId || '');
      const r2Key = order.r2Key || this.buildLabelKey(shopId, orderSn);
      try {
        const obj = await this.getLabelPdf(bucket, r2Key);
        if (!obj) continue;
        const rawBuf =
          typeof (obj as any).arrayBuffer === 'function'
            ? await (obj as any).arrayBuffer()
            : obj.body
              ? await new Response(obj.body).arrayBuffer()
              : null;
        const bytes = rawBuf ? new Uint8Array(rawBuf) : null;
        if (isValidPdfBytes(bytes)) {
          pdfItems.push({ orderSn, pdfBytes: bytes! });
        }
      } catch {
        // Skip unreadable single order label
      }
    }

    if (pdfItems.length === 0) {
      return { ok: false, reason: 'NO_PDF_LABELS' };
    }

    const merged = await this.mergePdfDocuments(pdfItems);
    if (!merged.mergedBytes || merged.mergedPages === 0) {
      return { ok: false, reason: 'NO_PDF_LABELS' };
    }

    if (!isRestrictedSubset) {
      try {
        await bucket.put(batchKey, merged.mergedBytes, {
          httpMetadata: {
            contentType: 'application/pdf',
            cacheControl: 'public, max-age=604800, immutable',
          },
          customMetadata: {
            job_code: row.job_code,
            merged_pages: String(merged.mergedPages),
            merged_orders: String(merged.mergedOrderSns.length),
          },
        });
      } catch {
        // Ignore R2 backfill cache write failure
      }
    }

    return {
      ok: true,
      jobCode: row.job_code,
      pdfBytes: merged.mergedBytes,
      pageCount: merged.mergedPages,
      scoped: isRestrictedSubset,
    };
  }
}
