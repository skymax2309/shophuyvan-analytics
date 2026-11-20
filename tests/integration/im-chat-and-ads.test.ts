import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ChatService } from '../../services/app/src/modules/chat/chat.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';

describe('Phase 5 Integration: IM Chat R2 History & Ads Approval Flow', () => {
  it('should ingest incoming buyer message and send reply through Lazada connector archiving to R2', async () => {
    const chatService = new ChatService();
    const registry = new ConnectorRegistry();

    const mockLazadaFetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/im/message/send')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: {
              message_id: 'msg_lazada_sent_9001',
              current_time: Date.now(),
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ code: '999', message: `Unexpected URL: ${url}` }), { status: 400 });
    };

    const lazada = new LazadaOmsConnector(mockLazadaFetcher);
    registry.register(lazada);

    const r2Storage = new Map<string, string>();
    const mockBucket = {
      async put(key: string, content: string) {
        r2Storage.set(key, content);
        return {} as any;
      },
      async get(key: string) {
        const val = r2Storage.get(key);
        if (!val) return null;
        return {
          async text() {
            return val;
          },
        } as any;
      },
    } as any;

    const d1Sessions = new Map<string, any>();
    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async run() {
                if (sql.includes('INSERT INTO chat_sessions')) {
                  d1Sessions.set(args[3], {
                    shop_id: args[1],
                    channel: args[2],
                    external_session_id: args[3],
                    buyer_id: args[4],
                    buyer_name: args[5],
                    unread_count: 1,
                    last_message_preview: args[6],
                    last_message_at: args[7],
                    r2_history_key: args[8],
                  });
                } else if (sql.includes('UPDATE chat_sessions')) {
                  const existing = d1Sessions.get(args[4]);
                  if (existing) {
                    existing.last_message_preview = args[0];
                    existing.last_message_at = args[1];
                    existing.unread_count = 0; // reset unread
                  }
                }
                return {};
              },
            };
          },
        };
      },
    } as any;

    const authContext = {
      tenantId: 'inhouse_default',
      shopId: 'shop_lazada_01',
      channelId: 'lazada',
      credentials: {
        channelId: 'lazada',
        shopId: 'shop_lazada_01',
        environment: 'live' as const,
        partnerId: '135731',
        chatAppKey: '138495',
        chatAppSecret: 'lazada_chat_secret_138495_test',
      },
      tokens: {
        accessToken: 'lazada_im_chat_access_token_live',
        refreshToken: 'lazada_im_chat_refresh_token_live',
        expireAtEpochMs: Date.now() + 30 * 86400 * 1000,
      },
    };

    // 1. Buyer sends message
    await chatService.ingestIncomingMessage(mockDb, mockBucket, {
      shopId: 'shop_lazada_01',
      channel: 'lazada',
      externalSessionId: 'session_lz_8899',
      buyerId: 'buyer_vip_01',
      buyerName: 'Tran Van Khach',
      messageId: 'msg_buyer_01',
      text: 'Shop co san mau den khong?',
    });

    const sessionBefore = d1Sessions.get('session_lz_8899');
    assert.ok(sessionBefore);
    assert.equal(sessionBefore.unread_count, 1);
    assert.equal(sessionBefore.buyer_name, 'Tran Van Khach');

    // 2. Seller replies through Lazada IM Chat
    const replyRes = await chatService.sendMessage(mockDb, mockBucket, registry, {
      shopId: 'shop_lazada_01',
      channel: 'lazada',
      externalSessionId: 'session_lz_8899',
      buyerId: 'buyer_vip_01',
      text: 'Da shop con san mau den ban nhe, giao ngay trong ngay.',
      authContext,
    });

    assert.equal(replyRes.success, true);
    assert.equal(replyRes.messageId, 'msg_lazada_sent_9001');

    // Verify D1 session unread count reset
    const sessionAfter = d1Sessions.get('session_lz_8899');
    assert.equal(sessionAfter.unread_count, 0);
    assert.ok(sessionAfter.last_message_preview.includes('Shop: Da shop con san'));

    // Verify R2 ndjson history contains BOTH messages in sequence
    const r2Content = r2Storage.get('chats/shop_lazada_01/session_lz_8899.ndjson');
    assert.ok(r2Content);
    const lines = r2Content.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].senderType, 'BUYER');
    assert.equal(lines[0].contentText, 'Shop co san mau den khong?');
    assert.equal(lines[1].senderType, 'SELLER');
    assert.equal(lines[1].contentText, 'Da shop con san mau den ban nhe, giao ngay trong ngay.');
  });
});
