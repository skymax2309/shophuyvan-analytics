import type { ChannelId } from '../../../../../packages/contracts/channel-connector.contract';

/**
 * Unified Multi-Channel Order Contract (Single Source of Truth)
 * Owns canonical order statuses and domain data structures across all channels.
 */

export const UNIFIED_ORDER_STATUSES = [
  'PENDING_CONFIRMATION',
  'READY_TO_SHIP',
  'SHIPPING',
  'DELIVERED',
  'CANCELLED',
  'RETURNED',
] as const;

export type UnifiedOrderStatus = (typeof UNIFIED_ORDER_STATUSES)[number];

export interface UnifiedOrderLine {
  readonly lineId: string;
  readonly masterSku: string;
  readonly externalSku: string;
  readonly productName: string;
  readonly quantity: number;
  readonly unitPrice: number;
}

export interface UnifiedOrder {
  readonly orderId: string;
  readonly tenantId: string;
  readonly shopId: string;
  readonly channelId: ChannelId;
  readonly externalOrderId: string;
  readonly status: UnifiedOrderStatus;
  readonly currency: string;
  readonly grossAmount: number;
  readonly discountAmount: number;
  readonly netAmount: number;
  readonly items: ReadonlyArray<UnifiedOrderLine>;
  readonly syncedAtIso: string;
}
