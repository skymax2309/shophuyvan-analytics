-- D1 hotfix 2026-09-04: support bounded Chat auto-reply candidate checks.
-- Additive only; no row mutation or destructive schema change.
CREATE INDEX IF NOT EXISTS idx_ai_suggestions_conversation_state_created
ON ai_suggestions(conversation_id, final_state, created_at);

CREATE INDEX IF NOT EXISTS idx_ai_suggestions_message_state_created
ON ai_suggestions(conversation_id, message_id, final_state, created_at);