CREATE TABLE IF NOT EXISTS chat_ai_jobs (
  id TEXT PRIMARY KEY,
  job_type TEXT NOT NULL DEFAULT 'chat_ai_suggestion',
  status TEXT NOT NULL DEFAULT 'queued',
  idempotency_key TEXT NOT NULL UNIQUE,
  conversation_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  channel TEXT DEFAULT '',
  shop_id TEXT DEFAULT '',
  customer_message_created_at TEXT DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 100,
  payload_json TEXT NOT NULL DEFAULT '{}',
  result_json TEXT NOT NULL DEFAULT '{}',
  error_code TEXT DEFAULT '',
  error_message TEXT DEFAULT '',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  lease_owner TEXT DEFAULT '',
  lease_token TEXT,
  lease_expires_at TEXT,
  next_retry_at TEXT,
  suggestion_id TEXT,
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_chat_ai_jobs_claim
ON chat_ai_jobs(status, next_retry_at, lease_expires_at, priority, created_at);

CREATE INDEX IF NOT EXISTS idx_chat_ai_jobs_conversation
ON chat_ai_jobs(conversation_id, message_id, created_at);
