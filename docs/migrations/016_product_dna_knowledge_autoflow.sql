-- Product DNA -> Knowledge autoflow follow-up.
-- Additive only: job lineage, stale markers, and sync-state orchestration.

ALTER TABLE product_ai_jobs ADD COLUMN source_visual_dna_id INTEGER;
ALTER TABLE product_ai_jobs ADD COLUMN dna_version TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_product_ai_jobs_source_dna
ON product_ai_jobs(source_visual_dna_id, dna_version, knowledge_type, status, created_at);

ALTER TABLE product_knowledge ADD COLUMN source_dna_version TEXT DEFAULT '';
ALTER TABLE product_knowledge ADD COLUMN is_stale INTEGER NOT NULL DEFAULT 0;
ALTER TABLE product_knowledge ADD COLUMN stale_reason TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_product_knowledge_source_dna
ON product_knowledge(source_visual_dna_id, source_dna_version, knowledge_type, approval_status, updated_at);

CREATE TABLE IF NOT EXISTS product_dna_knowledge_sync_state (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku TEXT NOT NULL,
  model_key TEXT NOT NULL,
  dna_version TEXT NOT NULL,
  knowledge_type TEXT NOT NULL,
  ai_job_id TEXT DEFAULT '',
  knowledge_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (knowledge_id) REFERENCES product_knowledge(id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_dna_knowledge_sync_state_key
ON product_dna_knowledge_sync_state(sku, model_key, dna_version, knowledge_type)
WHERE COALESCE(sku, '') <> '' AND COALESCE(model_key, '') <> ''
  AND COALESCE(dna_version, '') <> '' AND COALESCE(knowledge_type, '') <> '';

CREATE INDEX IF NOT EXISTS idx_product_dna_knowledge_sync_state_lookup
ON product_dna_knowledge_sync_state(sku, model_key, knowledge_type, status, updated_at);
