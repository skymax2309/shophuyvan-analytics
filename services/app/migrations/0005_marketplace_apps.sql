-- ==============================================================================
-- Migration: 0005_marketplace_apps.sql
-- Description: Normalized Marketplace Applications & Multi-App Shop Authorizations
-- Rule 10, Rule 22 & Rule 28 (WorkId: SHV-OMIHUB-FULL-SOURCE-REPLACEMENT-20261119 R08)
-- Supports 1 Shop having multiple independent Open Platform app grants (In-House, Ads, Video)
-- ==============================================================================

-- 13. BẢNG CẤU HÌNH ỨNG DỤNG SÀN (MARKETPLACE_APP_CREDENTIALS)
CREATE TABLE IF NOT EXISTS marketplace_app_credentials (
  app_id TEXT PRIMARY KEY,                       -- Định danh app: {channel}_{category}_{partner_id}
  channel TEXT NOT NULL,                         -- shopee, lazada, tiktok
  app_category TEXT NOT NULL,                    -- inhouse, ads, video
  app_name TEXT,                                 -- Tên ứng dụng trên sàn (VD: chihuy1984, ADS GIADUNGHUYVAN)
  partner_id TEXT NOT NULL,                      -- Live Partner ID (VD: 2032989, 2034206, 2034160)
  encrypted_partner_key TEXT NOT NULL,           -- Khóa bí mật Partner Key mã hóa AES-256-GCM
  environment TEXT NOT NULL DEFAULT 'live',      -- live (Production), test (Sandbox)
  redirect_uri TEXT,                             -- Callback URL đăng ký trên sàn
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(channel, partner_id, environment)
);

CREATE INDEX IF NOT EXISTS idx_marketplace_apps_channel_cat ON marketplace_app_credentials(channel, app_category);
CREATE INDEX IF NOT EXISTS idx_marketplace_apps_partner_id ON marketplace_app_credentials(partner_id);

-- 14. BẢNG ỦY QUYỀN TỪNG ỨNG DỤNG CHO SHOP (SHOP_APP_AUTHORIZATIONS)
CREATE TABLE IF NOT EXISTS shop_app_authorizations (
  id TEXT PRIMARY KEY,                           -- {shop_pk}_{app_id}
  shop_pk TEXT NOT NULL,                         -- Khóa chính của bảng shops (id)
  shop_id TEXT NOT NULL,                         -- Mã shop trên sàn (VD: 2032909)
  app_id TEXT NOT NULL,                          -- Tham chiếu marketplace_app_credentials(app_id)
  app_category TEXT NOT NULL,                    -- inhouse, ads, video
  encrypted_access_token TEXT,                   -- Access Token mã hóa AES-256-GCM
  encrypted_refresh_token TEXT,                  -- Refresh Token mã hóa AES-256-GCM
  token_expire_at INTEGER,                       -- Thời điểm hết hạn Access Token (epoch ms)
  auth_status TEXT NOT NULL DEFAULT 'ACTIVE',    -- ACTIVE, EXPIRED, DISCONNECTED, PENDING
  scope TEXT,                                    -- Danh sách quyền được cấp (nếu có)
  verified_at INTEGER,                           -- Thời điểm gọi API sàn kiểm tra thành công
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(shop_pk, app_id)
);

CREATE INDEX IF NOT EXISTS idx_shop_app_auth_shop_pk ON shop_app_authorizations(shop_pk);
CREATE INDEX IF NOT EXISTS idx_shop_app_auth_shop_id ON shop_app_authorizations(shop_id);
CREATE INDEX IF NOT EXISTS idx_shop_app_auth_status ON shop_app_authorizations(auth_status);
