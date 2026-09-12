import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(':memory:')
db.exec(`
  PRAGMA journal_mode = MEMORY;
  PRAGMA synchronous = OFF;
  CREATE TABLE chat_conversations (
    id TEXT PRIMARY KEY,
    channel TEXT NOT NULL,
    shop_id TEXT NOT NULL,
    customer_name TEXT DEFAULT '',
    customer_id TEXT DEFAULT '',
    shop_display_name TEXT DEFAULT '',
    platform_conversation_id TEXT DEFAULT '',
    last_message_text TEXT DEFAULT '',
    last_message_at TEXT DEFAULT '',
    status TEXT DEFAULT 'open',
    shop_chat_mode TEXT DEFAULT 'api',
    send_capability TEXT DEFAULT 'official_api',
    sync_capability TEXT DEFAULT 'polling_api',
    last_synced_at TEXT DEFAULT '',
    updated_at TEXT DEFAULT ''
  );
  CREATE TABLE chat_messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    sender_type TEXT DEFAULT '',
    text TEXT DEFAULT '',
    attachments TEXT DEFAULT '[]',
    status TEXT DEFAULT 'synced',
    created_at TEXT DEFAULT ''
  );
  CREATE TABLE chat_sync_state (
    channel TEXT NOT NULL,
    shop_id TEXT NOT NULL,
    last_synced_at TEXT DEFAULT '',
    last_success_at TEXT DEFAULT '',
    last_error_code TEXT DEFAULT '',
    last_error_message TEXT DEFAULT '',
    PRIMARY KEY(channel, shop_id)
  );
  CREATE TABLE ai_suggestions (
    id TEXT PRIMARY KEY,
    conversation_id TEXT DEFAULT '',
    message_id TEXT DEFAULT '',
    final_state TEXT DEFAULT 'draft',
    created_at TEXT DEFAULT ''
  );
  CREATE INDEX idx_chat_conversations_scope ON chat_conversations(channel, shop_id, updated_at);
  CREATE INDEX idx_chat_conversations_last_message ON chat_conversations(last_message_at);
  CREATE INDEX idx_chat_messages_thread ON chat_messages(conversation_id, created_at, id);
  CREATE INDEX idx_ai_suggestions_conversation_state_created ON ai_suggestions(conversation_id, final_state, created_at);
  CREATE INDEX idx_ai_suggestions_message_state_created ON ai_suggestions(conversation_id, message_id, final_state, created_at);
`)

const insertConversation = db.prepare(`
  INSERT INTO chat_conversations
  (id, channel, shop_id, customer_name, customer_id, shop_display_name, platform_conversation_id,
   last_message_text, last_message_at, status, shop_chat_mode, send_capability, sync_capability, last_synced_at, updated_at)
  VALUES (?, 'shopee', 'shop_bench', ?, ?, 'Shop Bench', ?, ?, ?, 'open', 'api', 'official_api', 'polling_api', ?, ?)
`)
const insertMessage = db.prepare(`
  INSERT INTO chat_messages (id, conversation_id, sender_type, text, attachments, status, created_at)
  VALUES (?, ?, ?, ?, '[]', 'synced', ?)
`)
const insertSync = db.prepare(`
  INSERT INTO chat_sync_state(channel, shop_id, last_synced_at, last_success_at)
  VALUES ('shopee', 'shop_bench', ?, ?)
`)

const conversations = 1000
const messagesPerConversation = 100
const baseMs = Date.parse('2026-09-04T00:00:00.000Z')

db.exec('BEGIN')
for (let c = 0; c < conversations; c += 1) {
  const conversationId = `conv_${String(c).padStart(4, '0')}`
  let lastAt = ''
  let lastText = ''
  for (let m = 0; m < messagesPerConversation; m += 1) {
    const at = new Date(baseMs + (c * messagesPerConversation + m) * 1000).toISOString()
    const sender = m % 4 === 3 ? 'customer' : 'shop'
    const text = `message ${c}-${m}`
    insertMessage.run(`msg_${c}_${m}`, conversationId, sender, text, at)
    lastAt = at
    lastText = text
  }
  insertConversation.run(
    conversationId,
    `Customer ${c}`,
    `customer_${c}`,
    `platform_${c}`,
    lastText,
    lastAt,
    new Date(baseMs).toISOString(),
    lastAt
  )
}
const syncAt = new Date(baseMs + conversations * messagesPerConversation * 1000).toISOString()
insertSync.run(syncAt, syncAt)
db.exec('COMMIT')

const visible = `
  COALESCE(chat_messages.status, 'synced') NOT LIKE 'retired_%'
  AND NOT (
    LOWER(COALESCE(chat_messages.sender_type, '')) = 'system'
    AND COALESCE(chat_messages.text, '') = ''
    AND COALESCE(chat_messages.attachments, '[]') = '[]'
  )
`

const oldListSql = `
  SELECT chat_conversations.*,
    (SELECT last_synced_at FROM chat_sync_state WHERE channel = chat_conversations.channel AND shop_id = chat_conversations.shop_id LIMIT 1) AS shop_last_synced_at,
    (SELECT last_success_at FROM chat_sync_state WHERE channel = chat_conversations.channel AND shop_id = chat_conversations.shop_id LIMIT 1) AS shop_last_success_at,
    (SELECT last_error_code FROM chat_sync_state WHERE channel = chat_conversations.channel AND shop_id = chat_conversations.shop_id LIMIT 1) AS shop_last_error_code,
    (SELECT last_error_message FROM chat_sync_state WHERE channel = chat_conversations.channel AND shop_id = chat_conversations.shop_id LIMIT 1) AS shop_last_error_message,
    (SELECT COUNT(1) FROM chat_messages WHERE chat_messages.conversation_id = chat_conversations.id AND ${visible}) AS message_count,
    COALESCE((SELECT NULLIF(chat_messages.created_at, '') FROM chat_messages WHERE chat_messages.conversation_id = chat_conversations.id AND ${visible} ORDER BY unixepoch(chat_messages.created_at) DESC, chat_messages.created_at DESC LIMIT 1), NULLIF(chat_conversations.last_message_at, ''), '') AS effective_last_message_at,
    COALESCE((SELECT NULLIF(chat_messages.text, '') FROM chat_messages WHERE chat_messages.conversation_id = chat_conversations.id AND ${visible} ORDER BY unixepoch(chat_messages.created_at) DESC, chat_messages.created_at DESC LIMIT 1), NULLIF(chat_conversations.last_message_text, ''), '') AS effective_last_message_text
  FROM chat_conversations
  WHERE COALESCE(status, 'open') NOT LIKE 'retired_%'
  ORDER BY unixepoch(effective_last_message_at) DESC, effective_last_message_at DESC
  LIMIT 50
`

const newListSql = `
  SELECT chat_conversations.*,
    chat_sync_state.last_synced_at AS shop_last_synced_at,
    chat_sync_state.last_success_at AS shop_last_success_at,
    chat_sync_state.last_error_code AS shop_last_error_code,
    chat_sync_state.last_error_message AS shop_last_error_message,
    0 AS message_count,
    COALESCE(NULLIF(chat_conversations.last_message_at, ''), '') AS effective_last_message_at,
    COALESCE(NULLIF(chat_conversations.last_message_text, ''), '') AS effective_last_message_text
  FROM chat_conversations
  LEFT JOIN chat_sync_state
    ON chat_sync_state.channel = chat_conversations.channel
   AND chat_sync_state.shop_id = chat_conversations.shop_id
  WHERE COALESCE(chat_conversations.status, 'open') NOT LIKE 'retired_%'
  ORDER BY chat_conversations.last_message_at DESC
  LIMIT 50
`

const cutoff = new Date(baseMs + conversations * messagesPerConversation * 1000 + 3600_000).toISOString()
const draftCutoff = new Date(baseMs).toISOString()
const oldAutoReplySql = `
  WITH candidates AS (
    SELECT c.*,
      (SELECT m.id FROM chat_messages m WHERE m.conversation_id = c.id AND ${visible.replaceAll('chat_messages.', 'm.')} ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS latest_message_id,
      (SELECT m.sender_type FROM chat_messages m WHERE m.conversation_id = c.id AND ${visible.replaceAll('chat_messages.', 'm.')} ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS latest_sender_type,
      (SELECT m.created_at FROM chat_messages m WHERE m.conversation_id = c.id AND ${visible.replaceAll('chat_messages.', 'm.')} ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS latest_visible_message_at
    FROM chat_conversations c
  )
  SELECT c.* FROM candidates c
  WHERE c.status='open'
    AND c.send_capability IN ('official_api','bridge')
    AND strftime('%s', c.latest_visible_message_at) <= strftime('%s', ?)
    AND c.latest_sender_type='customer'
    AND NOT EXISTS (SELECT 1 FROM ai_suggestions s WHERE s.conversation_id=c.id AND strftime('%s', s.created_at) >= strftime('%s', c.latest_visible_message_at) AND s.final_state IN ('approved','auto_sent'))
    AND NOT EXISTS (SELECT 1 FROM ai_suggestions s WHERE s.conversation_id=c.id AND s.message_id=c.latest_message_id AND s.final_state='draft' AND s.created_at >= ?)
  ORDER BY strftime('%s', c.latest_visible_message_at) ASC
  LIMIT 10
`

const autoVisible = visible.replaceAll('chat_messages.', 'm.')
const newAutoReplySql = `
  WITH eligible AS (
    SELECT c.* FROM chat_conversations c
    WHERE c.status='open'
      AND c.send_capability IN ('official_api','bridge')
      AND c.last_message_at IS NOT NULL
      AND c.last_message_at != ''
      AND c.last_message_at <= ?
  ), candidates AS (
    SELECT c.*, latest.id AS latest_message_id, latest.sender_type AS latest_sender_type, latest.created_at AS latest_visible_message_at
    FROM eligible c
    JOIN chat_messages latest ON latest.id = (
      SELECT m.id FROM chat_messages m
      WHERE m.conversation_id=c.id AND m.created_at=c.last_message_at AND ${autoVisible}
      ORDER BY m.id DESC LIMIT 1
    )
  )
  SELECT c.* FROM candidates c
  WHERE c.latest_sender_type='customer'
    AND NOT EXISTS (SELECT 1 FROM ai_suggestions s WHERE s.conversation_id=c.id AND s.created_at >= c.latest_visible_message_at AND s.final_state IN ('approved','auto_sent'))
    AND NOT EXISTS (SELECT 1 FROM ai_suggestions s WHERE s.conversation_id=c.id AND s.message_id=c.latest_message_id AND s.final_state='draft' AND s.created_at >= ?)
  ORDER BY c.latest_visible_message_at ASC
  LIMIT 10
`

function benchmark(sql, params = [], rounds = 20) {
  const statement = db.prepare(sql)
  statement.all(...params)
  const samples = []
  for (let i = 0; i < rounds; i += 1) {
    const started = performance.now()
    statement.all(...params)
    samples.push(performance.now() - started)
  }
  samples.sort((a, b) => a - b)
  return {
    median_ms: Number(samples[Math.floor(samples.length / 2)].toFixed(3)),
    p95_ms: Number(samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))].toFixed(3))
  }
}

function explain(sql, params = []) {
  return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map(row => String(row.detail))
}

const results = {
  dataset: {
    conversations,
    messages: conversations * messagesPerConversation,
    messages_per_conversation: messagesPerConversation
  },
  list_conversations: {
    old: benchmark(oldListSql),
    new: benchmark(newListSql),
    old_plan: explain(oldListSql),
    new_plan: explain(newListSql),
    hot_path_message_aggregates_old: 3,
    hot_path_message_aggregates_new: 0
  },
  auto_reply_candidates: {
    old: benchmark(oldAutoReplySql, [cutoff, draftCutoff]),
    new: benchmark(newAutoReplySql, [cutoff, draftCutoff]),
    old_plan: explain(oldAutoReplySql, [cutoff, draftCutoff]),
    new_plan: explain(newAutoReplySql, [cutoff, draftCutoff]),
    latest_message_correlated_lookups_old: 3,
    latest_message_correlated_lookups_new: 1
  },
  note: 'Synthetic SQLite reports latency/query plan. Cloudflare D1 rowsRead is measured separately with InfraGuard production deltas.'
}

console.log(JSON.stringify(results, null, 2))
