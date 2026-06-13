-- SHV-0 Chat AI answer evidence schema.
-- Chat-owned evidence snapshot. Product facts stay in Product/Warehouse Core;
-- this table stores only the immutable evidence snapshot used by Chat AI.

CREATE TABLE IF NOT EXISTS ai_answer_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  evidence_id TEXT NOT NULL,
  channel TEXT DEFAULT '',
  shop_id TEXT DEFAULT '',
  conversation_id TEXT DEFAULT '',
  message_id TEXT DEFAULT '',
  suggestion_id TEXT DEFAULT '',
  answer_id TEXT DEFAULT '',
  primary_product_key TEXT DEFAULT '',
  primary_sku TEXT DEFAULT '',
  product_keys_json TEXT NOT NULL DEFAULT '[]',
  product_knowledge_ids_json TEXT NOT NULL DEFAULT '[]',
  unmatched_candidate_ids_json TEXT NOT NULL DEFAULT '[]',
  customer_question TEXT DEFAULT '',
  answer_text_hash TEXT DEFAULT '',
  evidence_snapshot_json TEXT NOT NULL DEFAULT '{}',
  policy_snapshot_json TEXT NOT NULL DEFAULT '{}',
  risk_flags_json TEXT NOT NULL DEFAULT '[]',
  context_warnings_json TEXT NOT NULL DEFAULT '[]',
  generated_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now', '+7 hours')),
  UNIQUE(evidence_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_answer_evidence_conversation
ON ai_answer_evidence(channel, shop_id, conversation_id, created_at);

CREATE INDEX IF NOT EXISTS idx_ai_answer_evidence_suggestion
ON ai_answer_evidence(suggestion_id, created_at);

CREATE INDEX IF NOT EXISTS idx_ai_answer_evidence_product
ON ai_answer_evidence(primary_product_key, primary_sku, created_at);
