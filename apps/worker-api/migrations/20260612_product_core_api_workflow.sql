-- SHV-1/SHV-2 Product Core workflow fields.
-- One-time additive migration for visual DNA idempotency and Knowledge review state.

ALTER TABLE product_visual_dna ADD COLUMN model_key TEXT DEFAULT '';
ALTER TABLE product_visual_dna ADD COLUMN content_hash TEXT DEFAULT '';
ALTER TABLE product_visual_dna ADD COLUMN important_parts_hash TEXT DEFAULT '';
ALTER TABLE product_visual_dna ADD COLUMN knowledge_review_required INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_visual_dna_sku_model_version
ON product_visual_dna(sku, model_key, dna_version)
WHERE COALESCE(sku, '') <> '' AND COALESCE(model_key, '') <> '';

CREATE INDEX IF NOT EXISTS idx_product_visual_dna_review
ON product_visual_dna(knowledge_review_required, approval_status, updated_at);

ALTER TABLE product_knowledge ADD COLUMN model_key TEXT DEFAULT '';
ALTER TABLE product_knowledge ADD COLUMN knowledge_type TEXT NOT NULL DEFAULT 'usage';
ALTER TABLE product_knowledge ADD COLUMN content_text TEXT DEFAULT '';
ALTER TABLE product_knowledge ADD COLUMN content_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE product_knowledge ADD COLUMN approved_verbatim INTEGER NOT NULL DEFAULT 0;
ALTER TABLE product_knowledge ADD COLUMN source_visual_dna_id INTEGER;
ALTER TABLE product_knowledge ADD COLUMN superseded_by_id INTEGER;
ALTER TABLE product_knowledge ADD COLUMN rejection_reason TEXT DEFAULT '';
ALTER TABLE product_knowledge ADD COLUMN submitted_at TEXT DEFAULT '';
ALTER TABLE product_knowledge ADD COLUMN reviewed_by TEXT DEFAULT '';
ALTER TABLE product_knowledge ADD COLUMN reviewed_at TEXT DEFAULT '';
ALTER TABLE product_knowledge ADD COLUMN content_hash TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_product_knowledge_workflow
ON product_knowledge(sku, model_key, knowledge_type, approval_status, updated_at);

CREATE INDEX IF NOT EXISTS idx_product_knowledge_review
ON product_knowledge(approval_status, updated_at);
