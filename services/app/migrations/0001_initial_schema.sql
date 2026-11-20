-- ==============================================================================
-- Migration: 0001_initial_schema.sql
-- Database: Cloudflare D1 (SQLite Engine)
-- Target: omihubdb (ID: 20eb141f-7299-4e05-875d-352d4b401ecc)
-- Purpose: Initial lean relational tables & strict composite indexes for OmiHub ERP
-- ==============================================================================

-- 1. BẢNG CỬA HÀNG KẾT NỐI (SHOPS)
CREATE TABLE IF NOT EXISTS shops (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,                     -- shopee, lazada, tiktok
  shop_id TEXT NOT NULL,                     -- Mã shop từ sàn
  shop_name TEXT NOT NULL,                   -- Tên hiển thị của shop
  auth_status TEXT NOT NULL DEFAULT 'ACTIVE',-- ACTIVE, EXPIRED, DISCONNECTED
  app_category TEXT NOT NULL DEFAULT 'inhouse', -- inhouse (Seller In-House System), thirdparty
  environment TEXT NOT NULL DEFAULT 'live',  -- live (Production), test (Sandbox)
  partner_id TEXT,                           -- Partner ID riêng cho từng shop (VD Live: 2032909 / Test: 1231863)
  partner_key TEXT,                          -- Khóa bí mật Partner Key riêng cho từng shop
  redirect_url TEXT,                         -- URL Redirect OAuth riêng cho từng shop
  sync_orders INTEGER NOT NULL DEFAULT 1,    -- 1: Bật đồng bộ đơn, 0: Tắt
  sync_inventory INTEGER NOT NULL DEFAULT 1, -- 1: Bật đồng bộ tồn, 0: Tắt
  chat_app_key TEXT,                         -- App Key riêng cho IM Chat (Lazada Chat App: 138495)
  chat_app_secret TEXT,                      -- App Secret riêng cho IM Chat
  chat_callback_url TEXT,                    -- Callback URL riêng cho IM Chat (https://.../channels/lazada/chat/callback)
  ads_partner_id TEXT,                       -- Partner ID riêng cho Shopee Ads Service (Live: 2034206 / Test: 1233136 - ADS GIADUNGHUYVAN)
  ads_partner_key TEXT,                      -- Khóa bí mật Partner Key cho Shopee Ads Service (Hạn: 13/04/2027)
  ads_redirect_url TEXT,                     -- Redirect URL cho Shopee Ads (https://huyvan-worker-api.nghiemchihuy.workers.dev)
  ads_access_token TEXT,                     -- Access Token riêng cho phân hệ Quảng Cáo (Ads)
  ads_refresh_token TEXT,                    -- Refresh Token riêng cho phân hệ Quảng Cáo (Ads)
  access_token TEXT,
  refresh_token TEXT,
  token_expire_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CONSTRAINT uq_channel_shop UNIQUE (channel, shop_id)
);

CREATE INDEX IF NOT EXISTS idx_shops_channel ON shops(channel, auth_status);

-- 2. BẢNG ĐƠN HÀNG TRỌNG YẾU (ORDERS)
-- Ghi chú: Payload chi tiết raw JSON lưu tại R2 (r2://webhooks/...), D1 chỉ lưu trường lọc/đếm
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL,
  order_sn TEXT NOT NULL UNIQUE,
  channel TEXT NOT NULL,
  status TEXT NOT NULL,                      -- UNPAID, READY_TO_SHIP, PROCESSED, SHIPPED, COMPLETED, CANCELLED
  warehouse_status TEXT NOT NULL,            -- CHO_XAC_NHAN, CHO_IN_DON, CHO_DONG_GOI, CHO_GIAO_HANG, DA_GIAO_HANG, KHIEU_NAI
  total_amount INTEGER NOT NULL DEFAULT 0,  -- Lưu theo đơn vị tiền tệ nhỏ nhất (VND)
  currency TEXT NOT NULL DEFAULT 'VND',
  buyer_name TEXT,
  buyer_phone TEXT,
  tracking_number TEXT,
  shipping_carrier TEXT,
  pack_proof_video_key TEXT,                 -- Đường dẫn video R2
  r2_payload_key TEXT,                       -- Đường dẫn raw JSON R2
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- CHỈ MỤC BẮT BUỘC (Tránh tuyệt đối Full Table Scan)
CREATE INDEX IF NOT EXISTS idx_orders_shop_status ON orders(shop_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_warehouse_status ON orders(shop_id, warehouse_status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_channel ON orders(channel, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_tracking ON orders(tracking_number);

-- 3. BẢNG CHI TIẾT DÒNG HÀNG (ORDER_ITEMS)
CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  order_sn TEXT NOT NULL,
  sku TEXT NOT NULL,
  item_name TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  price INTEGER NOT NULL DEFAULT 0,
  image_url TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_sku ON order_items(sku);

-- 4. BẢNG QUẢN LÝ TỒN KHO & ĐỊNH DANH SKU (INVENTORY)
CREATE TABLE IF NOT EXISTS inventory (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  barcode TEXT,
  product_name TEXT NOT NULL,
  shelf_location TEXT NOT NULL DEFAULT 'A-01',
  stock_quantity INTEGER NOT NULL DEFAULT 0,
  reserved_quantity INTEGER NOT NULL DEFAULT 0,
  min_stock_alert INTEGER NOT NULL DEFAULT 10,
  cost_price INTEGER NOT NULL DEFAULT 0,
  selling_price INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_inventory_barcode ON inventory(barcode);
CREATE INDEX IF NOT EXISTS idx_inventory_shelf ON inventory(shelf_location);
CREATE INDEX IF NOT EXISTS idx_inventory_alert ON inventory(stock_quantity, min_stock_alert);

-- 5. BẢNG NHẬT KÝ THAO TÁC (AUDIT_LOGS)
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  operator_id TEXT NOT NULL,
  action TEXT NOT NULL,                      -- PRINT_LABEL, PACK_CONFIRM, STOCK_ADJUST
  target_type TEXT NOT NULL,                 -- ORDER, INVENTORY
  target_id TEXT NOT NULL,
  description TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_recent ON audit_logs(created_at DESC);
