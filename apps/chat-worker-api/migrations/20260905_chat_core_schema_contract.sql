-- 2026-09-05: move Chat Core schema ownership out of request runtime.
-- Additive/idempotent only. Production requests must not CREATE/ALTER/PRAGMA.

CREATE TABLE IF NOT EXISTS chat_conversations (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  shop_id TEXT DEFAULT '',
  shop_display_name TEXT DEFAULT '',
  shop_name_source TEXT DEFAULT '',
  shop_profile_source TEXT DEFAULT '',
  shop_name_missing INTEGER DEFAULT 0,
  customer_id TEXT DEFAULT '',
  customer_name TEXT DEFAULT '',
  platform_conversation_id TEXT DEFAULT '',
  last_message_text TEXT DEFAULT '',
  last_message_at TEXT DEFAULT '',
  unread_count INTEGER DEFAULT 0,
  assigned_to TEXT DEFAULT '',
  tags TEXT DEFAULT '[]',
  status TEXT DEFAULT 'open',
  shop_chat_mode TEXT DEFAULT '',
  send_capability TEXT DEFAULT '',
  sync_capability TEXT DEFAULT '',
  last_synced_at TEXT DEFAULT '',
  last_success_at TEXT DEFAULT '',
  last_error_code TEXT DEFAULT '',
  last_error_message TEXT DEFAULT '',
  pulled_conversations INTEGER DEFAULT 0,
  pulled_messages INTEGER DEFAULT 0,
  saved_messages INTEGER DEFAULT 0,
  skipped_duplicates INTEGER DEFAULT 0,
  last_message_timestamp TEXT DEFAULT '',
  sync_cursor TEXT DEFAULT '',
  updated_at TEXT DEFAULT '',
  created_at TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  shop_id TEXT DEFAULT '',
  conversation_id TEXT NOT NULL,
  customer_id TEXT DEFAULT '',
  sender_type TEXT DEFAULT '',
  sender_name TEXT DEFAULT '',
  text TEXT DEFAULT '',
  attachments TEXT DEFAULT '[]',
  status TEXT DEFAULT 'synced',
  platform_message_id TEXT DEFAULT '',
  client_temp_id TEXT DEFAULT '',
  reply_to_message_id TEXT DEFAULT '',
  order_id TEXT DEFAULT '',
  product_ids TEXT DEFAULT '[]',
  created_at TEXT DEFAULT '',
  updated_at TEXT DEFAULT '',
  source TEXT DEFAULT '',
  raw_payload_ref TEXT DEFAULT '',
  error_code TEXT DEFAULT '',
  error_message TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS chat_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  settings_json TEXT DEFAULT '{}',
  updated_at TEXT DEFAULT '',
  created_at TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS ai_suggestions (
  id TEXT PRIMARY KEY,
  conversation_id TEXT DEFAULT '',
  message_id TEXT DEFAULT '',
  suggested_text TEXT DEFAULT '',
  prompt_context TEXT DEFAULT '{}',
  policy_status TEXT DEFAULT 'needs_review',
  user_feedback TEXT DEFAULT '',
  final_state TEXT DEFAULT 'draft',
  final_message_sent TEXT DEFAULT '',
  created_at TEXT DEFAULT '',
  updated_at TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS ai_knowledge_base (
  id TEXT PRIMARY KEY,
  question TEXT DEFAULT '',
  answer TEXT DEFAULT '',
  channel TEXT DEFAULT '',
  shop_id TEXT DEFAULT '',
  source TEXT DEFAULT 'manual',
  approved_by TEXT DEFAULT '',
  approved_at TEXT DEFAULT '',
  use_count INTEGER DEFAULT 0,
  created_at TEXT DEFAULT '',
  updated_at TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS chat_sync_state (
  channel TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  last_synced_at TEXT DEFAULT '',
  last_success_at TEXT DEFAULT '',
  last_error_code TEXT DEFAULT '',
  last_error_message TEXT DEFAULT '',
  pulled_conversations INTEGER DEFAULT 0,
  pulled_messages INTEGER DEFAULT 0,
  saved_messages INTEGER DEFAULT 0,
  skipped_duplicates INTEGER DEFAULT 0,
  sync_cursor TEXT DEFAULT '',
  updated_at TEXT DEFAULT '',
  created_at TEXT DEFAULT '',
  PRIMARY KEY(channel, shop_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_conversations_scope
ON chat_conversations(channel, shop_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_chat_conversations_last_message
ON chat_conversations(last_message_at);

CREATE INDEX IF NOT EXISTS idx_chat_messages_thread
ON chat_messages(conversation_id, created_at, id);

CREATE INDEX IF NOT EXISTS idx_chat_messages_platform_id
ON chat_messages(channel, shop_id, platform_message_id);

CREATE INDEX IF NOT EXISTS idx_chat_messages_client_temp
ON chat_messages(channel, shop_id, client_temp_id);

CREATE INDEX IF NOT EXISTS idx_ai_knowledge_base_channel
ON ai_knowledge_base(channel, shop_id);
