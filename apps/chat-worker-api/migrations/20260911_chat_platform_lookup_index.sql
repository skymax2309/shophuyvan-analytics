-- 2026-09-11: make exact Chat Core platform-conversation lookup index-backed.
-- InfraGuard observed the hot query scanning many chat_conversations rows per lookup.
-- Additive/idempotent only; no data rewrite.

CREATE INDEX IF NOT EXISTS idx_chat_conversations_platform_lookup
ON chat_conversations(channel, shop_id, platform_conversation_id);
