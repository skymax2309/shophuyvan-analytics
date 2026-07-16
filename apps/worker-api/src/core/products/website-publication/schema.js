const ensuredDatabases = new WeakSet()

async function addColumnIfMissing(env, tableName, definition) {
  try {
    await env.DB.prepare(`ALTER TABLE ${tableName} ADD COLUMN ${definition}`).run()
  } catch (error) {
    if (!String(error?.message || '').toLowerCase().includes('duplicate column name')) throw error
  }
}

async function runSchema(env, sql) {
  await env.DB.prepare(sql).run()
}

async function tableExists(env, tableName) {
  const row = await env.DB.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1
  `).bind(tableName).first()
  return Boolean(row?.name)
}

export async function ensureWebsitePublicationTables(env) {
  const database = env?.DB
  const cacheable = database && ['object', 'function'].includes(typeof database)
  if (cacheable && ensuredDatabases.has(database)) return
  await runSchema(env, `
    CREATE TABLE IF NOT EXISTS product_roots (
      root_id TEXT PRIMARY KEY, root_kind TEXT NOT NULL DEFAULT 'single',
      status TEXT NOT NULL DEFAULT 'active', merged_into_root_id TEXT,
      created_by TEXT DEFAULT '', updated_by TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `)
  await runSchema(env, `
    CREATE TABLE IF NOT EXISTS product_root_members (
      membership_id TEXT PRIMARY KEY, root_id TEXT NOT NULL, sku TEXT NOT NULL,
      member_role TEXT NOT NULL DEFAULT 'primary', status TEXT NOT NULL DEFAULT 'active',
      linked_by TEXT DEFAULT '', unlinked_by TEXT DEFAULT '',
      linked_at TEXT DEFAULT CURRENT_TIMESTAMP, unlinked_at TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `)
  await runSchema(env, `
    CREATE TABLE IF NOT EXISTS website_product_source_links (
      source_link_id TEXT PRIMARY KEY, root_id TEXT, platform TEXT NOT NULL,
      shop TEXT NOT NULL, shop_id TEXT DEFAULT '', platform_item_id TEXT NOT NULL,
      relationship_status TEXT NOT NULL DEFAULT 'pending',
      source_listing_status TEXT NOT NULL DEFAULT 'UNKNOWN', link_type TEXT NOT NULL DEFAULT 'exact_sku',
      candidate_root_ids_json TEXT DEFAULT '[]', matched_skus_json TEXT DEFAULT '[]',
      last_seen_at TEXT DEFAULT '', created_by TEXT DEFAULT '', updated_by TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(platform, shop, platform_item_id)
    )
  `)
  await runSchema(env, `
    CREATE TABLE IF NOT EXISTS website_product_profiles (
      root_id TEXT PRIMARY KEY, primary_source_link_id TEXT,
      title_override TEXT, description_override TEXT, image_urls_override_json TEXT,
      video_url_override TEXT, category_id_override TEXT, slug TEXT UNIQUE,
      publication_status TEXT NOT NULL DEFAULT 'draft', version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT DEFAULT '', updated_by TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `)
  await runSchema(env, `
    CREATE TABLE IF NOT EXISTS website_product_slug_history (
      slug_history_id TEXT PRIMARY KEY, root_id TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
      valid_from TEXT DEFAULT CURRENT_TIMESTAMP, valid_to TEXT, reason TEXT DEFAULT '',
      changed_by TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `)
  await runSchema(env, `
    CREATE TABLE IF NOT EXISTS shopee_category_snapshot (
      language TEXT NOT NULL DEFAULT 'vi', category_id TEXT NOT NULL,
      parent_category_id TEXT DEFAULT '', display_category_name TEXT NOT NULL,
      has_children INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'shopee_open_platform',
      last_seen_at TEXT DEFAULT '', updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(language, category_id)
    )
  `)
  await runSchema(env, `
    CREATE TABLE IF NOT EXISTS website_publication_settings (
      key TEXT PRIMARY KEY, value TEXT NOT NULL,
      updated_by TEXT DEFAULT '', updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `)
  await runSchema(env, `
    CREATE TABLE IF NOT EXISTS product_root_merge_events (
      merge_id TEXT PRIMARY KEY, source_link_id TEXT NOT NULL,
      survivor_root_id TEXT NOT NULL, absorbed_root_ids_json TEXT NOT NULL DEFAULT '[]',
      preview_token TEXT NOT NULL, snapshot_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'confirmed', created_by TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP, reverted_by TEXT DEFAULT '', reverted_at TEXT
    )
  `)
  await runSchema(env, `
    CREATE TABLE IF NOT EXISTS product_root_merge_locks (
      root_id TEXT PRIMARY KEY, merge_id TEXT NOT NULL,
      expected_profile_version INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `)
  await runSchema(env, `INSERT OR IGNORE INTO website_publication_settings(key, value) VALUES ('catalog_mode', 'shadow')`)
  await runSchema(env, `CREATE INDEX IF NOT EXISTS idx_product_roots_status ON product_roots(status, updated_at DESC)`)
  await runSchema(env, `DROP INDEX IF EXISTS uq_product_root_members_active_sku`)
  await runSchema(env, `CREATE UNIQUE INDEX IF NOT EXISTS uq_product_root_members_active_sku_exact ON product_root_members(sku COLLATE BINARY) WHERE status = 'active'`)
  await runSchema(env, `CREATE INDEX IF NOT EXISTS idx_product_root_members_root ON product_root_members(root_id, status, member_role)`)
  await runSchema(env, `CREATE INDEX IF NOT EXISTS idx_website_source_links_root ON website_product_source_links(root_id, relationship_status, updated_at DESC)`)
  await runSchema(env, `CREATE INDEX IF NOT EXISTS idx_website_source_links_queue ON website_product_source_links(relationship_status, platform, shop, updated_at DESC)`)
  await runSchema(env, `CREATE INDEX IF NOT EXISTS idx_website_product_profiles_status ON website_product_profiles(publication_status, updated_at DESC)`)
  await runSchema(env, `CREATE INDEX IF NOT EXISTS idx_product_root_merge_events_source ON product_root_merge_events(source_link_id, status, created_at DESC)`)
  await runSchema(env, `CREATE INDEX IF NOT EXISTS idx_product_root_merge_locks_merge ON product_root_merge_locks(merge_id, root_id)`)
  await runSchema(env, `CREATE INDEX IF NOT EXISTS idx_website_slug_history_root ON website_product_slug_history(root_id, valid_from DESC)`)
  await runSchema(env, `CREATE INDEX IF NOT EXISTS idx_shopee_category_snapshot_parent ON shopee_category_snapshot(language, parent_category_id, display_category_name)`)
  if (await tableExists(env, 'marketplace_product_knowledge')) {
    await addColumnIfMissing(env, 'marketplace_product_knowledge', "item_status TEXT DEFAULT 'NORMAL'")
    await addColumnIfMissing(env, 'marketplace_product_knowledge', "last_seen_at TEXT DEFAULT ''")
    await runSchema(env, `CREATE INDEX IF NOT EXISTS idx_marketplace_product_knowledge_listing_status ON marketplace_product_knowledge(platform, shop, item_status, last_seen_at)`)
  }
  if (cacheable) ensuredDatabases.add(database)
}
