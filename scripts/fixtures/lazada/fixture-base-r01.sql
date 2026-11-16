-- LOCAL DDL metadata ONLY; 2026-10-26 backup not verified as live production.
CREATE TABLE order_analytics (
      order_sn TEXT PRIMARY KEY,
      platform TEXT DEFAULT '',
      shop TEXT DEFAULT '',
      order_date TEXT DEFAULT '',
      order_hour INTEGER DEFAULT 0,
      customer_name TEXT DEFAULT '',
      oms_status TEXT DEFAULT '',
      shipping_status TEXT DEFAULT '',
      revenue REAL DEFAULT 0,
      actual_income REAL DEFAULT 0,
      actual_income_source TEXT DEFAULT '',
      income_status TEXT DEFAULT '',
      income_synced_at TEXT DEFAULT '',
      platform_fees REAL DEFAULT 0,
      cost_of_goods REAL DEFAULT 0,
      ads_cost_allocated REAL DEFAULT 0,
      ads_allocation_method TEXT DEFAULT '',
      refund_deduction REAL DEFAULT 0,
      refund_reason TEXT DEFAULT '',
      return_status TEXT DEFAULT '',
      net_profit REAL DEFAULT 0,
      margin_pct REAL DEFAULT 0,
      sku_count INTEGER DEFAULT 0,
      qty_total REAL DEFAULT 0,
      warning TEXT DEFAULT '',
      source_json TEXT DEFAULT '{}',
      computed_at TEXT DEFAULT (datetime('now', '+7 hours'))
    , ads_cpo REAL DEFAULT 0, ads_cpo_basis TEXT DEFAULT '', ads_cpo_denominator INTEGER DEFAULT 0, ads_cpo_total_spend REAL DEFAULT 0, loss_reason_code TEXT DEFAULT 'NONE', loss_reason_label_vi TEXT DEFAULT '', loss_priority INTEGER DEFAULT 0, suggested_action_code TEXT DEFAULT 'NONE', suggested_action_label_vi TEXT DEFAULT '', data_confidence TEXT DEFAULT 'CONFIRMED', ads_note_label_vi TEXT DEFAULT '', formula_display_json TEXT DEFAULT '{}');
CREATE TABLE order_fee_details (
      order_id TEXT PRIMARY KEY,
      platform TEXT,
      shop TEXT,
      source TEXT,
      fee_commission REAL,
      fee_payment REAL,
      fee_service REAL,
      fee_affiliate REAL,
      fee_piship REAL,
      fee_handling REAL,
      fee_ads REAL,
      fee_shipping REAL,
      tax_vat REAL,
      tax_pit REAL,
      total_fees REAL,
      settlement REAL,
      raw_data TEXT,
      updated_at TEXT DEFAULT (datetime('now', '+7 hours'))
    );
CREATE TABLE order_items (   id           INTEGER PRIMARY KEY AUTOINCREMENT,   order_id     TEXT NOT NULL,   sku          TEXT DEFAULT '',   product_name TEXT DEFAULT '',   qty          INTEGER DEFAULT 1,   revenue_line REAL DEFAULT 0,   cost_real    REAL DEFAULT 0,   cost_invoice REAL DEFAULT 0, image_url TEXT DEFAULT '', variation_name TEXT, original_price REAL DEFAULT 0, sale_price REAL DEFAULT 0, current_price REAL DEFAULT 0, price_source TEXT DEFAULT '', reservation_id TEXT DEFAULT '',   FOREIGN KEY(order_id) REFERENCES orders_v2(order_id) );
CREATE TABLE orders_v2 (   id            INTEGER PRIMARY KEY AUTOINCREMENT,   order_id      TEXT NOT NULL UNIQUE,   platform      TEXT DEFAULT '',   shop          TEXT DEFAULT '',   order_date    TEXT DEFAULT '',   order_type    TEXT DEFAULT 'normal',   revenue       REAL DEFAULT 0,   raw_revenue   REAL DEFAULT 0,   cost_invoice  REAL DEFAULT 0,   cost_real     REAL DEFAULT 0,   fee           REAL DEFAULT 0,   profit_invoice REAL DEFAULT 0,   profit_real   REAL DEFAULT 0,   tax_flat      REAL DEFAULT 0,   tax_income    REAL DEFAULT 0,   fee_platform  REAL DEFAULT 0,   fee_payment   REAL DEFAULT 0,   fee_affiliate REAL DEFAULT 0,   fee_ads       REAL DEFAULT 0,   fee_piship    REAL DEFAULT 0,   fee_service   REAL DEFAULT 0,   fee_packaging REAL DEFAULT 0,   fee_operation REAL DEFAULT 0,   fee_labor     REAL DEFAULT 0,   cancel_reason TEXT,   return_fee    REAL DEFAULT 0,   shipped       INTEGER DEFAULT 0,   created_at    TEXT DEFAULT (datetime('now')) , discount_shop REAL DEFAULT 0, discount_shopee REAL DEFAULT 0, discount_combo REAL DEFAULT 0, shipping_return_fee REAL DEFAULT 0, shipping_carrier TEXT DEFAULT '', tracking_number TEXT DEFAULT '', oms_status TEXT DEFAULT 'PENDING', customer_name TEXT DEFAULT '', customer_phone TEXT DEFAULT '', net_revenue REAL DEFAULT 0, shipping_status TEXT DEFAULT '', oms_updated_at TEXT, source_mode TEXT DEFAULT 'manual_reference', source_detail TEXT DEFAULT '', source_updated_at TEXT DEFAULT '', return_complaint_status TEXT DEFAULT '', return_complaint_updated_at TEXT DEFAULT '', return_complaint_note TEXT DEFAULT '', return_received_at TEXT DEFAULT '', return_received_by TEXT DEFAULT '', return_received_note TEXT DEFAULT '', buyer_id TEXT DEFAULT '', buyer_username TEXT DEFAULT '', external_source TEXT DEFAULT '', external_source_order_id TEXT DEFAULT '', external_source_conversation_id TEXT DEFAULT '', external_source_page_id TEXT DEFAULT '', external_customer_json TEXT DEFAULT '{}', external_shipping_json TEXT DEFAULT '{}', external_payment_json TEXT DEFAULT '{}', external_order_payload TEXT DEFAULT '{}', external_price_warnings TEXT DEFAULT '[]', seller_center_detail_id TEXT DEFAULT '', seller_center_detail_url TEXT DEFAULT '', seller_order_detail_id TEXT DEFAULT '', source_url TEXT DEFAULT '', raw_detail_url TEXT DEFAULT '', detail_url_source TEXT DEFAULT '', detail_url_verified_at TEXT DEFAULT '', last_status_sync_at TEXT DEFAULT '', last_status_sync_status TEXT DEFAULT '', last_status_sync_error TEXT DEFAULT '', status_source TEXT DEFAULT '', status_changed_at TEXT DEFAULT '', status_touched_24h INTEGER DEFAULT 0, status_changed_count INTEGER DEFAULT 0, next_retry_at TEXT DEFAULT '', payment_method TEXT DEFAULT '', payment_method_source TEXT DEFAULT '', customer_note TEXT DEFAULT '', customer_note_source TEXT DEFAULT '', payment_time TEXT DEFAULT '', payment_time_source TEXT DEFAULT '');
CREATE TABLE products (sku TEXT PRIMARY KEY, product_name TEXT, cost_invoice REAL DEFAULT 0, cost_real REAL DEFAULT 0, is_combo INTEGER DEFAULT 0, combo_items TEXT, combo_qty INTEGER DEFAULT 1, user_id TEXT, shop_id TEXT, image_url TEXT DEFAULT '', stock INTEGER DEFAULT 0, min_stock INTEGER DEFAULT 5, is_parent INTEGER DEFAULT 0, parent_sku TEXT DEFAULT NULL, description TEXT DEFAULT '', video_url TEXT DEFAULT '', images TEXT DEFAULT '[]', stock_main INTEGER DEFAULT 0, stock_sub INTEGER DEFAULT 0, hidden_from_mapping INTEGER DEFAULT 0, sku_type TEXT DEFAULT '', user_confirmed INTEGER DEFAULT 0, tags_json TEXT DEFAULT '[]', weight_g REAL, length_cm REAL, width_cm REAL, height_cm REAL, sale_price REAL, variant_groups_json TEXT DEFAULT '[]', sale_price_source_platform TEXT DEFAULT '', sale_price_source_shop TEXT DEFAULT '', sale_price_source_updated_at TEXT DEFAULT '', sale_price_synced_at TEXT DEFAULT '');

CREATE TABLE shops ("id" INTEGER PRIMARY KEY,"shop_name" TEXT,"user_name" TEXT,"platform" TEXT,"api_shop_id" TEXT,"api_user_id" TEXT,"api_partner_id" TEXT,"api_redirect_url" TEXT,"api_partner_key_reset_on" TEXT,"video_partner_id" TEXT,"video_redirect_url" TEXT,"video_api_shop_id" TEXT,"video_api_user_id" TEXT,"video_auth_subject_type" TEXT,"video_token_expire_at" TEXT,"video_api_connected_at" TEXT,"video_api_refresh_expire_at" TEXT,"video_last_api_refresh_at" TEXT,"video_permission_status" TEXT,"video_permission_message" TEXT,"video_permission_tested_at" TEXT,"warehouse_source" TEXT,"api_partner_key" TEXT,"video_partner_key" TEXT,"access_token" TEXT,"refresh_token" TEXT,"video_access_token" TEXT,"video_refresh_token" TEXT,"chat_access_token" TEXT,"chat_refresh_token" TEXT,"token_expire_at" TEXT,"api_connected_at" TEXT,"api_refresh_expire_at" TEXT,"last_api_refresh_at" TEXT,"chat_token_expire_at" TEXT,"chat_api_connected_at" TEXT,"chat_api_refresh_expire_at" TEXT,"chat_last_api_refresh_at" TEXT,"last_order_sync_at" TEXT,"last_order_sync_status" TEXT,"last_order_sync_error" TEXT,"last_order_status_sync_at" TEXT,"last_order_status_sync_status" TEXT,"last_order_status_sync_error" TEXT,"last_webhook_event_at" TEXT,"last_webhook_event_status" TEXT,"last_webhook_event_error" TEXT);
CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,role TEXT DEFAULT "user",license_expire_at DATETIME,created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE app_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,created_at DATETIME DEFAULT CURRENT_TIMESTAMP,expires_at DATETIME NOT NULL,last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP,user_agent TEXT DEFAULT "");
CREATE TABLE cost_settings(cost_key TEXT PRIMARY KEY,cost_value REAL DEFAULT 0,cost_type TEXT DEFAULT 'fixed',cost_name TEXT DEFAULT '',calc_type TEXT DEFAULT 'per_order',platform TEXT DEFAULT '',shop TEXT DEFAULT '');
CREATE TABLE sku_alias(platform_sku TEXT PRIMARY KEY,internal_sku TEXT);
INSERT INTO users(id,username,password_hash,role) VALUES("r01-manager","r01-manager","LOCAL_NOT_REAL","manager");
INSERT INTO users(id,username,password_hash,role) VALUES("r01-reviewer","r01-reviewer","LOCAL_NOT_REAL","reviewer");
INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES("MRa2LtWc22ywubxK8UVgWCY9RCaLTVOvL4AGMWCcJZY","r01-manager","2035-12-31 23:59:59");
INSERT INTO app_sessions(token_hash,user_id,expires_at) VALUES("FA6mxl3qCctsMNRcvJxlD1KZfx89UtSdopGl_W6LHzM","r01-reviewer","2035-12-31 23:59:59");
INSERT INTO shops(shop_name,user_name,platform,api_shop_id,access_token,refresh_token,token_expire_at,api_partner_id,api_partner_key) VALUES('shop-alpha','shop-alpha','shopee','1001','R01_SHOPEE_TOKEN_ALPHA','R01_SHOPEE_TOKEN_ALPHA-REFRESH','2030-01-01 00:00:00','111111','R01_FAKE_PARTNER_KEY');
INSERT INTO shops(shop_name,user_name,platform,api_shop_id,access_token,refresh_token,token_expire_at,api_partner_id,api_partner_key) VALUES('shop-beta','shop-beta','shopee','1002','R01_SHOPEE_TOKEN_BETA','R01_SHOPEE_TOKEN_BETA-REFRESH','2030-01-01 00:00:00','111111','R01_FAKE_PARTNER_KEY');
INSERT INTO shops(shop_name,user_name,platform,api_shop_id,access_token,refresh_token,token_expire_at,api_partner_id,api_partner_key) VALUES('shop-gamma','shop-gamma','lazada','2001','R01_LAZADA_TOKEN_GAMMA','R01_LAZADA_TOKEN_GAMMA-REFRESH','2030-01-01 00:00:00','111111','R01_FAKE_PARTNER_KEY');
INSERT INTO shops(shop_name,user_name,platform,api_shop_id,access_token,refresh_token,token_expire_at,api_partner_id,api_partner_key) VALUES('shop-delta','shop-delta','lazada','2002','R01_LAZADA_TOKEN_DELTA','R01_LAZADA_TOKEN_DELTA-REFRESH','2030-01-01 00:00:00','111111','R01_FAKE_PARTNER_KEY');
INSERT INTO orders_v2(order_id,platform,shop,order_date,revenue,source_mode,source_updated_at,oms_status,oms_updated_at) VALUES('R01-SHOPEE-COLLIDE-01','shopee','shop-alpha','2026-11-09',100000,'api_sync','2026-11-01 00:00:00','READY_TO_SHIP','2026-11-01 00:00:00');
INSERT INTO orders_v2(order_id,platform,shop,order_date,revenue,source_mode,source_updated_at,oms_status,oms_updated_at) VALUES('R01-LAZADA-COLLIDE-01','lazada','shop-gamma','2026-11-09',100000,'api_sync','2026-11-01 00:00:00','READY_TO_SHIP','2026-11-01 00:00:00');
INSERT INTO order_fee_details(order_id,platform,shop,source,fee_commission,total_fees,settlement) VALUES('R01-SHOPEE-COLLIDE-01','shopee','shop-alpha','shopee.payment.get_escrow_detail',5000,8000,92000);
INSERT INTO order_fee_details(order_id,platform,shop,source,fee_commission,total_fees,settlement) VALUES('R01-LAZADA-COLLIDE-01','lazada','shop-gamma','lazada.orders.get+order.items.get',4000,6000,86000);
CREATE TABLE marketplace_sync_jobs(platform TEXT NOT NULL,shop_key TEXT NOT NULL,flow TEXT NOT NULL DEFAULT "orders",started_at INTEGER,last_started_at INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(platform,shop_key,flow));
