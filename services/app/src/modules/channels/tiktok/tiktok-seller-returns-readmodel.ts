/**
 * Readmodel & parser for TikTok Seller Center VN returns/refunds endpoint
 * (`/api/v1/reverse/component/orders/list`), normalizing `reverse_card_v3`
 * payloads into Core-compatible return + Order Core hydration records.
 *
 * Security & Compliance (0T):
 * - Zero Partner API / OAuth / CSV fallback.
 * - Rejects forbidden secret/credential fields and untrusted image URLs.
 */

import { containsForbiddenField } from './tiktok-bridge.service.ts';

export const TIKTOK_SELLER_REVERSE_LIST = '/api/v1/reverse/component/orders/list';
export const TIKTOK_REVERSE_BATCH_CAP = 50;

export interface NormalizedTikTokReturnItem {
  readonly sku: string;
  readonly marketplaceVariantId: string | null;
  readonly itemName: string;
  readonly variantName: string | null;
  readonly quantity: number;
  readonly priceVnd: number;
  readonly imageUrl: string | null;
}

export interface NormalizedTikTokReturnRecord {
  readonly returnId: string;
  readonly orderSn: string;
  readonly reverseType: number | null;
  readonly requestTypeText: string | null;
  readonly returnType: 'RETURN_REFUND' | 'FAILED_DELIVERY' | 'LOST';
  readonly canonicalRawStatus: 'REVERSE_COMPLETE' | 'CANCELLED' | 'REVERSE_APPROVED';
  readonly displayStatusText: string | null;
  readonly refundAmountVnd: number;
  readonly paidAmountVnd: number;
  readonly trackingNumber: string | null;
  readonly reason: string | null;
  readonly subReason: string | null;
  readonly buyerRemark: string | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly items: ReadonlyArray<NormalizedTikTokReturnItem>;
}

export interface ParsedTikTokReturnsPage {
  readonly totalCount: number;
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  readonly records: ReadonlyArray<NormalizedTikTokReturnRecord>;
}

/** Parses formatted VND strings (e.g. `"50.000₫"`, `"1.250.000 đ"`) into integer VND. */
export function parseVndAmountString(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
  }
  if (typeof raw !== 'string') return 0;
  const digits = raw.replace(/[^\d]/g, '');
  if (!digits) return 0;
  const parsed = Number.parseInt(digits, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

/** Accepts only HTTPS image URLs up to 1024 characters; rejects javascript:/data:/http:. */
export function sanitizeHttpsImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1024 || !trimmed.startsWith('https://')) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

function parseSellerTimestampMs(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return 0;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return num < 1e12 ? Math.round(num * 1000) : Math.round(num);
}

function extractNodeText(node: any): string {
  if (!node || typeof node !== 'object') return '';
  if (typeof node.text_pair?.content?.content === 'string' && node.text_pair.content.content.trim()) {
    return node.text_pair.content.content.trim();
  }
  if (typeof node.text_pair?.content === 'string' && node.text_pair.content.trim()) {
    return node.text_pair.content.trim();
  }
  if (typeof node.text?.content === 'string' && node.text.content.trim()) {
    return node.text.content.trim();
  }
  if (typeof node.button?.text?.content === 'string' && node.button.text.content.trim()) {
    return node.button.text.content.trim();
  }
  const items = node.text?.dynamic_express?.items ?? node.dynamic_express?.items;
  if (Array.isArray(items) && items.length > 0) {
    const joined = items
      .map((item: any) => (typeof item?.message_content === 'string' ? item.message_content.trim() : ''))
      .filter(Boolean)
      .join(' ')
      .trim();
    if (joined) return joined;
  }
  return '';
}

function extractTimestampFromNode(node: any): number {
  if (!node || typeof node !== 'object') return 0;
  const items = node.text?.dynamic_express?.items ?? node.dynamic_express?.items;
  if (!Array.isArray(items)) return 0;
  for (const item of items) {
    const targetTs = item?.params?.time?.kvs?.target_timestamp;
    const ms = parseSellerTimestampMs(targetTs);
    if (ms > 0) return ms;
  }
  return 0;
}

function classifyTikTokReturnType(contextText: string): 'RETURN_REFUND' | 'FAILED_DELIVERY' | 'LOST' {
  const lower = contextText.toLowerCase();
  if (
    lower.includes('thất lạc') ||
    lower.includes('hư hỏng') ||
    lower.includes('mất hàng') ||
    lower.includes('lost') ||
    lower.includes('damaged')
  ) {
    return 'LOST';
  }
  if (
    lower.includes('giao không thành công') ||
    lower.includes('giao thất bại') ||
    lower.includes('failed delivery') ||
    lower.includes('từ chối nhận hàng') ||
    lower.includes('không thể giao')
  ) {
    return 'FAILED_DELIVERY';
  }
  return 'RETURN_REFUND';
}

function resolveTikTokCanonicalRawStatus(
  fulfillmentValue: unknown,
  fulfillmentText: string,
  displayStatusText: string,
  refundStatusDetail: string
): 'REVERSE_COMPLETE' | 'CANCELLED' | 'REVERSE_APPROVED' {
  const combined = `${fulfillmentText} ${displayStatusText} ${refundStatusDetail}`.toLowerCase();
  if (
    combined.includes('đã hủy') ||
    combined.includes('bị hủy') ||
    combined.includes('từ chối') ||
    combined.includes('đã đóng') ||
    combined.includes('cancelled') ||
    combined.includes('canceled') ||
    combined.includes('rejected')
  ) {
    return 'CANCELLED';
  }
  if (
    Number(fulfillmentValue) === 7 ||
    combined.includes('đã giao') ||
    combined.includes('đã hoàn tất') ||
    combined.includes('thành công') ||
    combined.includes('completed') ||
    combined.includes('reverse_complete')
  ) {
    return 'REVERSE_COMPLETE';
  }
  return 'REVERSE_APPROVED';
}

/**
 * Parses a raw Seller Center VN `/api/v1/reverse/component/orders/list` response page.
 */
export function parseSellerCenterReturnsPage(rawPayload: unknown): ParsedTikTokReturnsPage {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    throw new Error('INVALID_TIKTOK_REVERSE_PAYLOAD');
  }
  const obj = rawPayload as Record<string, any>;
  if (Number(obj.code) !== 0 || !obj.data || typeof obj.data !== 'object') {
    throw new Error('INVALID_TIKTOK_REVERSE_PAYLOAD');
  }
  const forbiddenKey = containsForbiddenField(obj);
  if (forbiddenKey !== null) {
    throw new Error(`BRIDGE_FORBIDDEN_SECRET_FIELD:${forbiddenKey}`);
  }

  const data = obj.data as Record<string, any>;
  const rawCards: any[] = Array.isArray(data.cards) ? data.cards : [];
  const totalCount = Number.isFinite(Number(data.total_count))
    ? Math.max(0, Math.trunc(Number(data.total_count)))
    : rawCards.length;
  const nextCursor =
    typeof data.search_next_cursor === 'string' && data.search_next_cursor.trim()
      ? data.search_next_cursor.trim()
      : null;

  const records: NormalizedTikTokReturnRecord[] = [];
  for (const card of rawCards) {
    if (records.length >= TIKTOK_REVERSE_BATCH_CAP) break;
    if (!card || typeof card !== 'object') continue;

    const biz = (card.biz_data && typeof card.biz_data === 'object' ? card.biz_data : {}) as Record<string, any>;
    const orderSn = String(biz.main_order_id ?? '').trim();
    const returnId = String(biz.reverse_main_order_id ?? '').trim();
    if (!orderSn || !returnId) continue;

    const blocks: any[] = Array.isArray(card.card?.blocks) ? card.card.blocks : [];
    const byName = new Map<string, any>();
    for (const blk of blocks) {
      if (blk && typeof blk.name === 'string') byName.set(blk.name, blk);
    }

    const headerRightBlock = byName.get('header_right_block');
    const headerRightTime = Array.isArray(headerRightBlock?.content)
      ? headerRightBlock.content.find((c: any) => c?.name === 'header_right_time')
      : null;
    const createdAtMs = extractTimestampFromNode(headerRightTime);

    const reasonBlock = byName.get('reason_block');
    const starlingKey = Array.isArray(reasonBlock?.title?.starling_keys)
      ? String(reasonBlock.title.starling_keys[0] || '')
      : '';
    let requestTypeText = extractNodeText(reasonBlock?.title);
    if (!requestTypeText && starlingKey.includes('return_refund')) {
      requestTypeText = 'Trả hàng và hoàn tiền';
    } else if (!requestTypeText && starlingKey.includes('refund_only')) {
      requestTypeText = 'Chỉ hoàn tiền';
    }
    const reasonContent: any[] = Array.isArray(reasonBlock?.content) ? reasonBlock.content : [];
    const reason = extractNodeText(reasonContent.find((c) => c?.name === 'reason_name')) || null;
    const subReason = extractNodeText(reasonContent.find((c) => c?.name === 'reason_sub_name')) || null;

    const statusBlock = byName.get('status_block');
    const displayStatusText = extractNodeText(statusBlock?.title) || extractNodeText(statusBlock) || null;

    const fulfillmentBlock = byName.get('fulfillment_block');
    const fulfillmentContent: any[] = Array.isArray(fulfillmentBlock?.content) ? fulfillmentBlock.content : [];
    const returnBtn = fulfillmentContent.find((c) => c?.name === 'fulfillment_return_button');
    const returnTimeNode = fulfillmentContent.find((c) => c?.name === 'fulfillment_return_time');
    const fulfillmentText = extractNodeText(returnBtn);
    const fulfillmentValue = returnBtn?.button?.value ?? returnBtn?.value ?? null;
    const fulfillmentTimeMs = extractTimestampFromNode(returnTimeNode);

    const amountBlock = byName.get('amount_block');
    const amountContent: any[] = Array.isArray(amountBlock?.content) ? amountBlock.content : [];
    const amountRefundNode = amountContent.find((c) => c?.name === 'amount_refund');
    let refundAmountVnd = parseVndAmountString(extractNodeText(amountRefundNode));
    if (refundAmountVnd <= 0) {
      refundAmountVnd = parseVndAmountString(biz.return_price);
    }

    const linkedCards: any[] = Array.isArray(card.linked_cards) ? card.linked_cards : [];
    const items: NormalizedTikTokReturnItem[] = [];
    let paidAmountVnd = 0;
    let buyerRemark: string | null = null;
    let refundStatusDetail = '';

    for (const linked of linkedCards) {
      if (!linked || typeof linked !== 'object') continue;
      const linkedBlocks: any[] = Array.isArray(linked.blocks) ? linked.blocks : [];

      if (linked.name === 'product_detail_card') {
        for (const lb of linkedBlocks) {
          const lContent: any[] = Array.isArray(lb?.content) ? lb.content : [];
          for (const itemNode of lContent) {
            const skuList: any[] = Array.isArray(itemNode?.skus?.data) ? itemNode.skus.data : [];
            for (const s of skuList) {
              if (!s || typeof s !== 'object') continue;
              const sellerSku = typeof s.seller_sku === 'string' ? s.seller_sku.trim() : '';
              const skuId = String(s.sku_id ?? '').trim();
              const qtyRaw = Number(s.quantity ?? 1);
              const quantity = Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.trunc(qtyRaw) : 1;
              const returnUnitPrice = parseVndAmountString(s.return_unit_price);
              const paidUnitPrice = parseVndAmountString(s.paid_unit_price);
              const priceVnd = returnUnitPrice > 0 ? returnUnitPrice : paidUnitPrice;
              paidAmountVnd += (paidUnitPrice > 0 ? paidUnitPrice : priceVnd) * quantity;

              const urlList = Array.isArray(s.product_image?.url_list) ? s.product_image.url_list : [];
              const thumbList = Array.isArray(s.product_image?.thumb_url_list) ? s.product_image.thumb_url_list : [];
              const imageUrl =
                sanitizeHttpsImageUrl(urlList[0]) ??
                sanitizeHttpsImageUrl(thumbList[0]) ??
                null;

              items.push({
                sku: sellerSku || skuId || 'TIKTOK-SKU',
                marketplaceVariantId: skuId || null,
                itemName: String(s.product_name || 'Sản phẩm TikTok Shop').trim() || 'Sản phẩm TikTok Shop',
                variantName: typeof s.sku_name === 'string' && s.sku_name.trim() ? s.sku_name.trim() : null,
                quantity,
                priceVnd,
                imageUrl,
              });
            }
          }
        }
      } else if (linked.name === 'reason_detail_card') {
        for (const lb of linkedBlocks) {
          const lContent: any[] = Array.isArray(lb?.content) ? lb.content : [];
          const remarkNode = lContent.find((c) => c?.name === 'customers_remarks');
          const extracted = extractNodeText(remarkNode);
          if (extracted && !buyerRemark) buyerRemark = extracted;
        }
      } else if (linked.name === 'amount_refund_detail_card') {
        for (const lb of linkedBlocks) {
          const lContent: any[] = Array.isArray(lb?.content) ? lb.content : [];
          for (const node of lContent) {
            const label = String(node?.text_pair?.title?.content || '').toLowerCase();
            const val = extractNodeText(node);
            if (!val) continue;
            if (label.includes('trạng thái')) {
              refundStatusDetail = val;
            } else if (refundAmountVnd <= 0 && (label.includes('hoàn') || label.includes('giá'))) {
              const parsedAmt = parseVndAmountString(val);
              if (parsedAmt > 0) refundAmountVnd = parsedAmt;
            }
          }
        }
      }
    }

    if (refundAmountVnd <= 0 && paidAmountVnd > 0) {
      refundAmountVnd = paidAmountVnd;
    }

    const updatedAtMs = Math.max(createdAtMs, fulfillmentTimeMs) || Date.now();
    const effectiveCreatedAtMs = createdAtMs > 0 ? createdAtMs : updatedAtMs;
    const reverseType = Number.isFinite(Number(biz.reverseType)) ? Number(biz.reverseType) : null;
    const returnType = classifyTikTokReturnType(
      [requestTypeText || '', reason || '', subReason || '', displayStatusText || ''].join(' ')
    );
    const canonicalRawStatus = resolveTikTokCanonicalRawStatus(
      fulfillmentValue,
      fulfillmentText,
      displayStatusText || '',
      refundStatusDetail
    );

    records.push({
      returnId,
      orderSn,
      reverseType,
      requestTypeText: requestTypeText || null,
      returnType,
      canonicalRawStatus,
      displayStatusText,
      refundAmountVnd,
      paidAmountVnd: paidAmountVnd > 0 ? paidAmountVnd : refundAmountVnd,
      trackingNumber: null,
      reason,
      subReason,
      buyerRemark,
      createdAtMs: effectiveCreatedAtMs,
      updatedAtMs,
      items,
    });
  }

  return {
    totalCount,
    nextCursor,
    hasMore: Boolean(nextCursor) && records.length > 0 && records.length < totalCount,
    records,
  };
}
