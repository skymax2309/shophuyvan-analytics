import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { InventoryService } from '../../services/app/src/modules/inventory/inventory.service.ts';
import { SkuMappingService } from '../../services/app/src/modules/inventory/sku-mapping.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';

describe('Phase 4 Integration: Dual-Loop Cross-Channel Inventory Sync', () => {
  it('should deduct Master SKU stock upon inbound order and trigger outbound sync to other channels', async () => {
    const skuMappingService = new SkuMappingService();
    const inventoryService = new InventoryService(skuMappingService);

    const registry = new ConnectorRegistry();
    const shopeeConnector = new ShopeeConnector();
    const lazadaConnector = new LazadaOmsConnector();

    registry.register(shopeeConnector);
    registry.register(lazadaConnector);

    // Track calls to pushInventory
    const pushedUpdates: Array<{ channel: string; shopId: string; updates: any[] }> = [];

    // Override pushInventory to spy on outbound sync
    (shopeeConnector as any).pushInventory = async (auth: any, updates: any[]) => {
      pushedUpdates.push({ channel: 'shopee', shopId: auth.shopId, updates });
      return { successCount: updates.length, failedCount: 0 };
    };

    (lazadaConnector as any).pushInventory = async (auth: any, updates: any[]) => {
      pushedUpdates.push({ channel: 'lazada', shopId: auth.shopId, updates });
      return { successCount: updates.length, failedCount: 0 };
    };

    let currentStock = 20;

    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async first() {
                if (sql.includes('FROM inventory WHERE sku = ?')) {
                  return {
                    id: 'inv_01',
                    sku: args[0],
                    product_name: 'Nồi cơm điện Cuckoo',
                    stock_quantity: currentStock,
                    reserved_quantity: 0,
                    min_stock_alert: 5,
                  };
                }
                return null;
              },
              async all() {
                if (sql.includes('FROM sku_channel_mappings WHERE master_sku = ?')) {
                  return {
                    results: [
                      {
                        id: 'map_01',
                        tenant_id: 'tenant_default',
                        master_sku: args[0],
                        shop_id: 'shop_shopee_01',
                        channel: 'shopee',
                        external_item_id: 'ext_item_shopee_01',
                        external_sku: 'SHP_NC_18L',
                        auto_sync_stock: 1,
                        ratio: 1,
                      },
                      {
                        id: 'map_02',
                        tenant_id: 'tenant_default',
                        master_sku: args[0],
                        shop_id: 'shop_lazada_01',
                        channel: 'lazada',
                        external_item_id: 'ext_item_lazada_01',
                        external_sku: 'LZD_NC_18L',
                        auto_sync_stock: 1,
                        ratio: 1,
                      },
                    ],
                  };
                }
                return { results: [] };
              },
              async run() {
                if (sql.includes('INSERT INTO inventory')) {
                  currentStock = args[3]; // Update current stock to new value
                }
                return {};
              },
            };
          },
        };
      },
    } as any;

    const authContextMap = {
      'shopee:shop_shopee_01': {
        tenantId: 'tenant_default',
        shopId: 'shop_shopee_01',
        channelId: 'shopee',
        credentials: { channelId: 'shopee', shopId: 'shop_shopee_01', environment: 'live' as const },
      },
      'lazada:shop_lazada_01': {
        tenantId: 'tenant_default',
        shopId: 'shop_lazada_01',
        channelId: 'lazada',
        credentials: { channelId: 'lazada', shopId: 'shop_lazada_01', environment: 'live' as const },
      },
    };

    // Simulate Inbound Order arriving for 3 units of Master SKU 'MSKU_NOI_COM'
    await inventoryService.processInboundOrderDeduction(mockDb, registry, {
      items: [{ sku: 'MSKU_NOI_COM', quantity: 3 }],
      authContextMap,
    });

    // 1. Verify Master stock was reduced from 20 -> 17
    assert.equal(currentStock, 17);

    // 2. Verify Outbound push was triggered to both Shopee and Lazada
    assert.equal(pushedUpdates.length, 2);

    const shopeePush = pushedUpdates.find((p) => p.channel === 'shopee');
    assert.ok(shopeePush);
    assert.equal(shopeePush.updates[0].externalSku, 'SHP_NC_18L');
    assert.equal(shopeePush.updates[0].availableQty, 17);

    const lazadaPush = pushedUpdates.find((p) => p.channel === 'lazada');
    assert.ok(lazadaPush);
    assert.equal(lazadaPush.updates[0].externalSku, 'LZD_NC_18L');
    assert.equal(lazadaPush.updates[0].availableQty, 17);
  });
});
