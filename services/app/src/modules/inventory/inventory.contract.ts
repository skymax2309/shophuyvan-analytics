import type { ChannelId } from '../../../../../packages/contracts/channel-connector.contract';

/**
 * Cross-Channel Inventory Sync Contract (Single Source of Truth)
 */

export interface MasterStockSnapshot {
  readonly tenantId: string;
  readonly masterSku: string;
  readonly physicalOnHand: number;
  readonly reservedQty: number;
  readonly availableToSell: number;
  readonly updatedAtIso: string;
}

export interface ChannelStockPushTask {
  readonly taskId: string;
  readonly tenantId: string;
  readonly shopId: string;
  readonly channelId: ChannelId;
  readonly masterSku: string;
  readonly targetAvailableQty: number;
  readonly idempotencyKey: string;
}
