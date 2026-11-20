-- ==============================================================================
-- Migration: 0002_saas_modules_schema.sql
-- Database: Cloudflare D1 (SQLite Engine)
-- Target: omihubdb (ID: 20eb141f-7299-4e05-875d-352d4b401ecc)
-- Purpose: Complete SaaS tables & strict composite indexes for OmiHub ERP
-- ==============================================================================

-- 6. BẢNG TENANTS (CÔNG TY / CHỦ TÀI KHOẢN SAAS)
CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  plan_tier TEXT NOT NULL DEFAULT 'FREE',     -- FREE, PRO, ENTERPRISE
  status TEXT NOT NULL DEFAULT 'ACTIVE',       -- ACTIVE, SUSPENDED
  created_at INTEGER NOT NULL
);

-- 7. BẢNG NGƯỜI DÙNG & PHÂN QUYỀN RBAC (USERS)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'OPERATOR',      -- ADMIN, WAREHOUSE_LEAD, PACKER, SHIPPER, CSKH, CASHIER
  allowed_shop_ids_json TEXT NOT NULL DEFAULT '[]', -- JSON Array các shop được quyền quản lý
  status TEXT NOT NULL DEFAULT 'ACTIVE',       -- ACTIVE, LOCKED
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_users_tenant_role ON users(tenant_id, role, status);

-- 8. BẢNG LIÊN KẾT MASTER SKU VÀ NGOẠI SÀN (SKU_CHANNEL_MAPPINGS)
CREATE TABLE IF NOT EXISTS sku_channel_mappings (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  master_sku TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  channel TEXT NOT NULL,                      -- shopee, lazada, tiktok
  external_item_id TEXT NOT NULL,
  external_sku TEXT NOT NULL,
  auto_sync_stock INTEGER NOT NULL DEFAULT 1, -- 1: Đồng bộ tồn, 0: Khóa tồn
  ratio INTEGER NOT NULL DEFAULT 1,           -- Tỷ lệ quy đổi combo (VD: 1 thùng = 24 lon)
  updated_at INTEGER NOT NULL,
  CONSTRAINT uq_shop_ext_sku UNIQUE (shop_id, external_sku)
);

CREATE INDEX IF NOT EXISTS idx_sku_map_master ON sku_channel_mappings(master_sku, auto_sync_stock);
CREATE INDEX IF NOT EXISTS idx_sku_map_shop ON sku_channel_mappings(shop_id, channel);

-- 9. BẢNG PHIẾU NHẶT HÀNG GOM ĐƠN (PICK_LISTS)
CREATE TABLE IF NOT EXISTS pick_lists (
  id TEXT PRIMARY KEY,
  batch_code TEXT NOT NULL UNIQUE,
  operator_id TEXT NOT NULL,
  order_count INTEGER NOT NULL DEFAULT 0,
  total_items INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT',       -- DRAFT, PICKING, COMPLETED, CANCELLED
  r2_detail_key TEXT,                         -- Key JSON chi tiết nhặt hàng trên R2
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pick_lists_status ON pick_lists(status, created_at DESC);

-- 10. BẢNG BIÊN BẢN BÀN GIAO ĐƠN VỊ VẬN CHUYỂN (HANDOVER_MANIFESTS)
CREATE TABLE IF NOT EXISTS handover_manifests (
  id TEXT PRIMARY KEY,
  manifest_code TEXT NOT NULL UNIQUE,
  shipping_carrier TEXT NOT NULL,             -- Shopee Xpress, Ninja Van, J&T Express, Viettel Post...
  package_count INTEGER NOT NULL DEFAULT 0,
  driver_name TEXT,
  driver_phone TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT',       -- DRAFT, CONFIRMED, HANDED_OVER
  r2_pdf_key TEXT,                            -- File PDF biên bản ký nhận lưu trên R2
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_handover_carrier ON handover_manifests(shipping_carrier, created_at DESC);

-- 11. BẢNG QUẢN LÝ ĐƠN HOÀN & KHIẾU NẠI (RETURN_ORDERS)
CREATE TABLE IF NOT EXISTS return_orders (
  id TEXT PRIMARY KEY,
  order_sn TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  return_type TEXT NOT NULL,                  -- RETURN_REFUND, FAILED_DELIVERY, LOST
  return_status TEXT NOT NULL,                -- PENDING, RECEIVED, RESTOCKED, REJECTED
  tracking_number TEXT,
  reason TEXT,
  refund_amount INTEGER NOT NULL DEFAULT 0,
  restocked INTEGER NOT NULL DEFAULT 0,       -- 1: Đã nhập lại kho, 0: Chưa
  r2_video_key TEXT,                          -- Video kiểm hàng mở hộp lưu trên R2
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_returns_shop_status ON return_orders(shop_id, return_status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_returns_order_sn ON return_orders(order_sn);

-- 12. BẢNG HỘP THƯ CHAT ĐA KÊNH (CHAT_SESSIONS)
-- Phục vụ đồng bộ từ Lazada IM Chat App (138495) và Shopee Webhook Chat
CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  external_session_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  buyer_name TEXT NOT NULL,
  unread_count INTEGER NOT NULL DEFAULT 0,
  last_message_preview TEXT,
  last_message_at INTEGER NOT NULL,
  r2_history_key TEXT,                        -- Key lưu lịch sử hội thoại dài trên R2
  updated_at INTEGER NOT NULL,
  CONSTRAINT uq_chat_shop_session UNIQUE (shop_id, external_session_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_shop_updated ON chat_sessions(shop_id, updated_at DESC);

-- 13. BẢNG THỐNG KÊ CHIẾN DỊCH QUẢNG CÁO (ADS_DAILY_METRICS)
-- Phục vụ Shopee Ads Service (ADS GIADUNGHUYVAN - 2034206) với 25 API v2.ads.*
CREATE TABLE IF NOT EXISTS ads_daily_metrics (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'shopee',
  campaign_id TEXT NOT NULL,
  sku TEXT,
  report_date TEXT NOT NULL,                  -- YYYY-MM-DD
  ad_spend INTEGER NOT NULL DEFAULT 0,        -- Chi phí ads (VND)
  impressions INTEGER NOT NULL DEFAULT 0,     -- Lượt hiển thị
  clicks INTEGER NOT NULL DEFAULT 0,          -- Lượt nhấp chuột
  orders_count INTEGER NOT NULL DEFAULT 0,    -- Số đơn phát sinh từ Ads
  ads_gmv INTEGER NOT NULL DEFAULT 0,         -- Doanh thu trực tiếp từ Ads (VND)
  roas REAL NOT NULL DEFAULT 0.0,             -- Hiệu quả hoàn vốn ROAS = GMV / Spend
  approval_status TEXT NOT NULL DEFAULT 'AUTO', -- AUTO, PENDING_APPROVAL, APPROVED, REJECTED
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ads_shop_date ON ads_daily_metrics(shop_id, report_date DESC);
CREATE INDEX IF NOT EXISTS idx_ads_sku_roas ON ads_daily_metrics(shop_id, sku, roas);

-- 14. BẢNG BÁN HÀNG TẠI QUẦY (POS_ORDERS)
CREATE TABLE IF NOT EXISTS pos_orders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  pos_code TEXT NOT NULL UNIQUE,
  cashier_id TEXT NOT NULL,
  customer_name TEXT,
  customer_phone TEXT,
  total_amount INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'CASH', -- CASH, BANK_TRANSFER, QR_CODE
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pos_created ON pos_orders(created_at DESC);

-- 15. BẢNG ĐƠN ĐẶT NHẬP HÀNG NHÀ CUNG CẤP (PURCHASE_ORDERS)
CREATE TABLE IF NOT EXISTS purchase_orders (
  id TEXT PRIMARY KEY,
  po_code TEXT NOT NULL UNIQUE,
  supplier_name TEXT NOT NULL,
  total_cost INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT',       -- DRAFT, ORDERED, RECEIVED, CANCELLED
  expected_delivery_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_po_status ON purchase_orders(status, created_at DESC);
