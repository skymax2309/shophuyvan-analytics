import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ChatService } from '../../services/app/src/modules/chat/chat.service.ts';
import { ShopeeAdsService } from '../../services/app/src/modules/ads/shopee-ads.service.ts';
import { BotOrchestratorService } from '../../services/app/src/modules/ai/bot-orchestrator.service.ts';

describe('Phase 5 Unit: Omnichannel Chat, Shopee Ads & AI Bots', () => {
  it('should generate deterministic R2 history keys for chat sessions', () => {
    const chatService = new ChatService();
    const key = chatService.buildHistoryKey('shop_lazada_01', 'session_buyer_789');
    assert.equal(key, 'chats/shop_lazada_01/session_buyer_789.ndjson');
  });

  it('should calculate ROAS with precision and handle zero spend safely', () => {
    const adsService = new ShopeeAdsService();
    assert.equal(adsService.calculateRoas(1000000, 100000), 10.0);
    assert.equal(adsService.calculateRoas(2550000, 200000), 12.75);
    assert.equal(adsService.calculateRoas(0, 100000), 0.0);
    assert.equal(adsService.calculateRoas(500000, 0), 0.0);
  });

  it('should generate bid increase suggestion for high ROAS and decrease for low ROAS', async () => {
    const adsService = new ShopeeAdsService();

    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async all() {
                return {
                  results: [
                    {
                      campaign_id: 'camp_cuckoo',
                      sku: 'NC-CUCKOO-18L',
                      roas: 14.5,
                      clicks: 120,
                      ad_spend: 150000,
                    },
                    {
                      campaign_id: 'camp_chao',
                      sku: 'CHAO-TEFAL-28',
                      roas: 1.8,
                      clicks: 350,
                      ad_spend: 450000,
                    },
                  ],
                };
              },
            };
          },
        };
      },
    } as any;

    const suggestions = await adsService.generateOptimizationSuggestions(mockDb, 'shop_shopee_01');
    assert.equal(suggestions.length, 2);

    const highRoas = suggestions.find((s) => s.campaignId === 'camp_cuckoo');
    assert.ok(highRoas);
    assert.equal(highRoas.actionType, 'INCREASE_BID');

    const lowRoas = suggestions.find((s) => s.campaignId === 'camp_chao');
    assert.ok(lowRoas);
    assert.equal(lowRoas.actionType, 'DECREASE_BID');
  });

  it('should enforce operator approval control before applying ads modifications (Rule 30)', async () => {
    const adsService = new ShopeeAdsService();

    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return { sql, args };
          },
        };
      },
      async batch(statements: any[]) {
        return [];
      },
    } as any;

    // Must throw when not approved
    await assert.rejects(
      async () =>
        adsService.applyAdjustmentWithApprovalControl(mockDb, {
          campaignId: 'camp_001',
          shopId: 'shop_001',
          actionType: 'INCREASE_BID',
          newValue: 1500,
          isApprovedByOperator: false,
          operatorId: 'operator_lead',
        }),
      /APPROVAL_REQUIRED/
    );

    // Must succeed when operator explicitly approves
    const approvedRes = await adsService.applyAdjustmentWithApprovalControl(mockDb, {
      campaignId: 'camp_001',
      shopId: 'shop_001',
      actionType: 'INCREASE_BID',
      newValue: 1500,
      isApprovedByOperator: true,
      operatorId: 'operator_lead',
    });
    assert.equal(approvedRes.success, true);
    assert.equal(approvedRes.appliedValue, 1500);
  });

  it('should list and execute 6 automated in-house AI bots', async () => {
    const botService = new BotOrchestratorService();
    const bots = botService.listBots();
    assert.equal(bots.length, 6);

    const cskhReceipt = await botService.executeBotCycle('BOT_CSKH', { shopId: 'shop_shopee_01' });
    assert.equal(cskhReceipt.status, 'SUCCESS');

    const adsReceipt = await botService.executeBotCycle('BOT_ADS_OPTIMIZER', { shopId: 'shop_shopee_01' });
    assert.equal(adsReceipt.status, 'ALERT_DISPATCHED');
  });
});
