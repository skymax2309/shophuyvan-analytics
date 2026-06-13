-- SHV-0 Product Core AI schema.
-- Non-destructive migration: create canonical Product/Warehouse tables for approved
-- visual DNA, product knowledge, source provenance, audit events, and unmatched
-- chat product candidates.

CREATE TABLE IF NOT EXISTS product_visual_dna (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_key TEXT NOT NULL,
  sku TEXT DEFAULT '',
  internal_sku TEXT DEFAULT '',
  product_id TEXT DEFAULT '',
  platform TEXT DEFAULT '',
  shop_id TEXT DEFAULT '',
  platform_item_id TEXT DEFAULT '',
  imageflow_dna_id TEXT DEFAULT '',
  imageflow_run_id TEXT DEFAULT '',
  dna_version TEXT NOT NULL DEFAULT 'dna-v1',
  approval_status TEXT NOT NULL DEFAULT 'draft',
  approved_by TEXT DEFAULT '',
  approved_at TEXT DEFAULT '',
  visual_dna_json TEXT NOT NULL DEFAULT '{}',
  color_palette_json TEXT NOT NULL DEFAULT '[]',
  composition_json TEXT NOT NULL DEFAULT '{}',
  product_shape_json TEXT NOT NULL DEFAULT '{}',
  brand_guard_json TEXT NOT NULL DEFAULT '{}',
  source_assets_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now', '+7 hours')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now', '+7 hours')),
  UNIQUE(product_key, dna_version)
);

CREATE INDEX IF NOT EXISTS idx_product_visual_dna_product
ON product_visual_dna(product_key, approval_status, updated_at);

CREATE INDEX IF NOT EXISTS idx_product_visual_dna_sku
ON product_visual_dna(sku, internal_sku);

CREATE INDEX IF NOT EXISTS idx_product_visual_dna_imageflow
ON product_visual_dna(imageflow_dna_id, imageflow_run_id);

CREATE TABLE IF NOT EXISTS product_knowledge (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_key TEXT NOT NULL,
  sku TEXT DEFAULT '',
  internal_sku TEXT DEFAULT '',
  product_id TEXT DEFAULT '',
  platform TEXT DEFAULT '',
  shop_id TEXT DEFAULT '',
  platform_item_id TEXT DEFAULT '',
  platform_variation_id TEXT DEFAULT '',
  locale TEXT NOT NULL DEFAULT 'vi-VN',
  knowledge_version INTEGER NOT NULL DEFAULT 1,
  approval_status TEXT NOT NULL DEFAULT 'draft',
  approved_by TEXT DEFAULT '',
  approved_at TEXT DEFAULT '',
  title TEXT DEFAULT '',
  summary TEXT DEFAULT '',
  uses_json TEXT NOT NULL DEFAULT '[]',
  compatibility_json TEXT NOT NULL DEFAULT '[]',
  instructions_json TEXT NOT NULL DEFAULT '[]',
  diagrams_json TEXT NOT NULL DEFAULT '[]',
  warnings_json TEXT NOT NULL DEFAULT '[]',
  faq_json TEXT NOT NULL DEFAULT '[]',
  policy_notes_json TEXT NOT NULL DEFAULT '[]',
  structured_facts_json TEXT NOT NULL DEFAULT '{}',
  search_text TEXT DEFAULT '',
  source_confidence TEXT NOT NULL DEFAULT 'draft',
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now', '+7 hours')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now', '+7 hours')),
  UNIQUE(product_key, locale, knowledge_version)
);

CREATE INDEX IF NOT EXISTS idx_product_knowledge_product
ON product_knowledge(product_key, locale, approval_status, updated_at);

CREATE INDEX IF NOT EXISTS idx_product_knowledge_sku
ON product_knowledge(sku, internal_sku);

CREATE INDEX IF NOT EXISTS idx_product_knowledge_listing
ON product_knowledge(platform, shop_id, platform_item_id, platform_variation_id);

CREATE TABLE IF NOT EXISTS product_knowledge_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_knowledge_id INTEGER,
  product_key TEXT NOT NULL,
  sku TEXT DEFAULT '',
  source_type TEXT NOT NULL,
  source_title TEXT DEFAULT '',
  source_uri TEXT DEFAULT '',
  source_file_key TEXT DEFAULT '',
  source_hash TEXT DEFAULT '',
  source_status TEXT NOT NULL DEFAULT 'active',
  captured_at TEXT DEFAULT '',
  extracted_text TEXT DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  notes TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now', '+7 hours')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now', '+7 hours'))
);

CREATE INDEX IF NOT EXISTS idx_product_knowledge_sources_product
ON product_knowledge_sources(product_key, source_type, source_status, updated_at);

CREATE INDEX IF NOT EXISTS idx_product_knowledge_sources_knowledge
ON product_knowledge_sources(product_knowledge_id, source_type);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_knowledge_sources_hash
ON product_knowledge_sources(product_key, source_type, source_hash)
WHERE COALESCE(source_hash, '') <> '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_knowledge_sources_uri
ON product_knowledge_sources(product_key, source_type, source_uri)
WHERE COALESCE(source_uri, '') <> '';

CREATE TABLE IF NOT EXISTS product_knowledge_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL,
  product_key TEXT NOT NULL,
  sku TEXT DEFAULT '',
  entity_type TEXT NOT NULL,
  entity_id TEXT DEFAULT '',
  event_type TEXT NOT NULL,
  actor_type TEXT NOT NULL DEFAULT 'system',
  actor_id TEXT DEFAULT '',
  source TEXT DEFAULT '',
  event_payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now', '+7 hours')),
  UNIQUE(event_id)
);

CREATE INDEX IF NOT EXISTS idx_product_knowledge_events_product
ON product_knowledge_events(product_key, created_at);

CREATE INDEX IF NOT EXISTS idx_product_knowledge_events_entity
ON product_knowledge_events(entity_type, entity_id, created_at);

CREATE TABLE IF NOT EXISTS unmatched_product_candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id TEXT NOT NULL,
  channel TEXT DEFAULT '',
  shop_id TEXT DEFAULT '',
  conversation_id TEXT DEFAULT '',
  message_id TEXT DEFAULT '',
  customer_id TEXT DEFAULT '',
  raw_text TEXT DEFAULT '',
  normalized_query TEXT DEFAULT '',
  extracted_sku TEXT DEFAULT '',
  extracted_model TEXT DEFAULT '',
  extracted_product_name TEXT DEFAULT '',
  candidate_hash TEXT NOT NULL,
  match_status TEXT NOT NULL DEFAULT 'new',
  confidence REAL,
  suggested_matches_json TEXT NOT NULL DEFAULT '[]',
  resolved_product_key TEXT DEFAULT '',
  resolved_sku TEXT DEFAULT '',
  resolved_by TEXT DEFAULT '',
  resolved_at TEXT DEFAULT '',
  evidence_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now', '+7 hours')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now', '+7 hours')),
  UNIQUE(candidate_id)
);

CREATE INDEX IF NOT EXISTS idx_unmatched_product_candidates_lookup
ON unmatched_product_candidates(match_status, channel, shop_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_unmatched_product_candidates_hash
ON unmatched_product_candidates(candidate_hash, match_status);

CREATE INDEX IF NOT EXISTS idx_unmatched_product_candidates_conversation
ON unmatched_product_candidates(channel, shop_id, conversation_id, message_id);
