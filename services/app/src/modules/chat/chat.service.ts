/**
 * Omnichannel Chat & Instant Messaging Service (Rule 24, Rule 28)
 * Integrates Lazada IM Chat (App 138495) and Shopee Chat with R2 conversation archiving.
 */

import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import type { ChannelAuthContext } from '../../../../packages/contracts/channel-connector.contract.ts';

export interface ChatSessionEntity {
  readonly id: string;
  readonly shop_id: string;
  readonly channel: string;
  readonly external_session_id: string;
  readonly buyer_id: string;
  readonly buyer_name: string;
  readonly unread_count: number;
  readonly last_message_preview: string;
  readonly last_message_at: number;
  readonly r2_history_key?: string | null;
  readonly updated_at: number;
}

export interface ChatMessageItem {
  readonly messageId: string;
  readonly senderType: 'BUYER' | 'SELLER' | 'SYSTEM';
  readonly contentType: 'TEXT' | 'IMAGE';
  readonly contentText: string;
  readonly timestampEpochMs: number;
}

export class ChatService {
  /**
   * Generates deterministic R2 history key for chat sessions
   */
  buildHistoryKey(shopId: string, externalSessionId: string): string {
    const safeShop = shopId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeSession = externalSessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return `chats/${safeShop}/${safeSession}.ndjson`;
  }

  /**
   * Lists chat sessions by shop using Composite Index (shop_id, updated_at DESC)
   */
  async listSessions(db: D1Database, shopId?: string): Promise<ReadonlyArray<ChatSessionEntity>> {
    let query = 'SELECT * FROM chat_sessions';
    const bindArgs: any[] = [];

    if (shopId) {
      query += ' WHERE shop_id = ?';
      bindArgs.push(shopId);
    }

    query += ' ORDER BY updated_at DESC LIMIT 50;';
    const res = await db.prepare(query).bind(...bindArgs).all<ChatSessionEntity>();
    return res.results ?? [];
  }

  /**
   * Ingests an incoming chat message from a marketplace webhook callback
   */
  async ingestIncomingMessage(
    db: D1Database,
    bucket: R2Bucket,
    params: {
      readonly shopId: string;
      readonly channel: string;
      readonly externalSessionId: string;
      readonly buyerId: string;
      readonly buyerName: string;
      readonly messageId: string;
      readonly text: string;
      readonly timestampEpochMs?: number;
    }
  ): Promise<void> {
    const now = params.timestampEpochMs ?? Date.now();
    const sessionId = `chat_${params.channel}_${params.externalSessionId}`;
    const r2HistoryKey = this.buildHistoryKey(params.shopId, params.externalSessionId);

    // 1. Append message to R2 ndjson history
    const messageRecord: ChatMessageItem = {
      messageId: params.messageId,
      senderType: 'BUYER',
      contentType: 'TEXT',
      contentText: params.text,
      timestampEpochMs: now,
    };
    const newLine = JSON.stringify(messageRecord) + '\n';

    // Retrieve existing or create new ndjson
    let existingContent = '';
    const existing = await bucket.get(r2HistoryKey);
    if (existing) {
      existingContent = await existing.text();
    }
    await bucket.put(r2HistoryKey, existingContent + newLine, {
      httpMetadata: { contentType: 'application/x-ndjson' },
    });

    // 2. Upsert chat session in D1
    const query = `
      INSERT INTO chat_sessions (
        id, shop_id, channel, external_session_id, buyer_id, buyer_name,
        unread_count, last_message_preview, last_message_at, r2_history_key, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
      ON CONFLICT(shop_id, external_session_id) DO UPDATE SET
        buyer_name = excluded.buyer_name,
        unread_count = chat_sessions.unread_count + 1,
        last_message_preview = excluded.last_message_preview,
        last_message_at = excluded.last_message_at,
        r2_history_key = excluded.r2_history_key,
        updated_at = excluded.updated_at;
    `;

    await db.prepare(query).bind(
      sessionId,
      params.shopId,
      params.channel,
      params.externalSessionId,
      params.buyerId,
      params.buyerName,
      params.text.substring(0, 100),
      now,
      r2HistoryKey,
      now
    ).run();
  }

  /**
   * Sends a message to buyer via channel connector (e.g. Lazada IM Chat) and archives to R2
   */
  async sendMessage(
    db: D1Database,
    bucket: R2Bucket,
    registry: ConnectorRegistry,
    params: {
      readonly shopId: string;
      readonly channel: string;
      readonly externalSessionId: string;
      readonly buyerId: string;
      readonly text: string;
      readonly authContext: ChannelAuthContext;
    }
  ): Promise<{ success: boolean; messageId: string }> {
    const connector = registry.resolve(params.channel);
    if (!connector.sendChatMessage) {
      throw new Error(`Connector for ${params.channel} does not support IM chat.`);
    }

    const sendRes = await connector.sendChatMessage(params.authContext, {
      sessionId: params.externalSessionId,
      buyerId: params.buyerId,
      contentType: 'TEXT',
      content: params.text,
    });

    const now = sendRes.timestampEpochMs || Date.now();
    const r2HistoryKey = this.buildHistoryKey(params.shopId, params.externalSessionId);

    // Append to R2
    const messageRecord: ChatMessageItem = {
      messageId: sendRes.messageId,
      senderType: 'SELLER',
      contentType: 'TEXT',
      contentText: params.text,
      timestampEpochMs: now,
    };
    const newLine = JSON.stringify(messageRecord) + '\n';

    let existingContent = '';
    const existing = await bucket.get(r2HistoryKey);
    if (existing) {
      existingContent = await existing.text();
    }
    await bucket.put(r2HistoryKey, existingContent + newLine);

    // Update D1
    await db.prepare(`
      UPDATE chat_sessions
      SET last_message_preview = ?, last_message_at = ?, unread_count = 0, updated_at = ?
      WHERE shop_id = ? AND external_session_id = ?;
    `).bind(
      `Shop: ${params.text.substring(0, 80)}`,
      now,
      now,
      params.shopId,
      params.externalSessionId
    ).run();

    return {
      success: sendRes.success,
      messageId: sendRes.messageId,
    };
  }
}
