ALTER TABLE product_visual_dna ADD COLUMN knowledge_group_key TEXT DEFAULT '';
ALTER TABLE product_visual_dna ADD COLUMN knowledge_group_scope TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_product_visual_dna_grouping
ON product_visual_dna(knowledge_group_key, knowledge_group_scope, approval_status, updated_at);

ALTER TABLE product_ai_jobs ADD COLUMN knowledge_group_key TEXT DEFAULT '';
ALTER TABLE product_ai_jobs ADD COLUMN knowledge_group_scope TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_product_ai_jobs_grouping
ON product_ai_jobs(knowledge_group_key, knowledge_group_scope, knowledge_type, status, created_at);

ALTER TABLE product_knowledge ADD COLUMN knowledge_group_key TEXT DEFAULT '';
ALTER TABLE product_knowledge ADD COLUMN knowledge_group_scope TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_product_knowledge_grouping
ON product_knowledge(knowledge_group_key, knowledge_group_scope, knowledge_type, approval_status, updated_at);

ALTER TABLE product_dna_knowledge_sync_state ADD COLUMN knowledge_group_key TEXT DEFAULT '';
ALTER TABLE product_dna_knowledge_sync_state ADD COLUMN knowledge_group_scope TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_product_dna_knowledge_sync_state_grouping
ON product_dna_knowledge_sync_state(knowledge_group_key, knowledge_group_scope, knowledge_type, status, updated_at);
