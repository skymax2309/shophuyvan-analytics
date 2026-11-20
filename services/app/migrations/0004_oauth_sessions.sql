-- 12. BẢNG PHIÊN XÁC THỰC OAUTH (OAUTH_SESSIONS)
CREATE TABLE IF NOT EXISTS oauth_sessions (
  state_nonce TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  shop_id TEXT,
  partner_id TEXT NOT NULL,
  operator_id TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',       -- PENDING, CONSUMED, EXPIRED
  redirect_url TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_oauth_sessions_channel_state ON oauth_sessions(channel, state_nonce);
CREATE INDEX IF NOT EXISTS idx_oauth_sessions_expires_at ON oauth_sessions(expires_at);
