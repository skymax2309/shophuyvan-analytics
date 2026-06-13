CREATE TABLE IF NOT EXISTS product_ai_jobs (
  id TEXT PRIMARY KEY,
  job_type TEXT NOT NULL DEFAULT 'product_knowledge_draft',
  status TEXT NOT NULL DEFAULT 'queued',
  idempotency_key TEXT NOT NULL UNIQUE,
  sku TEXT NOT NULL,
  model_key TEXT NOT NULL,
  knowledge_type TEXT NOT NULL,
  locale TEXT NOT NULL DEFAULT 'vi-VN',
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
  knowledge_id INTEGER,
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT,
  FOREIGN KEY (knowledge_id) REFERENCES product_knowledge(id)
);

CREATE INDEX IF NOT EXISTS idx_product_ai_jobs_claim
ON product_ai_jobs(status, next_retry_at, lease_expires_at, priority, created_at);

CREATE INDEX IF NOT EXISTS idx_product_ai_jobs_product
ON product_ai_jobs(sku, model_key, knowledge_type, created_at);
