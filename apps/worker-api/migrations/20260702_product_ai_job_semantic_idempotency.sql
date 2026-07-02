ALTER TABLE product_ai_jobs ADD COLUMN semantic_idempotency_key TEXT DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_ai_jobs_semantic_active
ON product_ai_jobs(semantic_idempotency_key)
WHERE COALESCE(semantic_idempotency_key, '') <> ''
  AND status IN ('queued', 'running', 'completing');
