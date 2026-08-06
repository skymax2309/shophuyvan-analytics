CREATE TABLE IF NOT EXISTS marketplace_webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  shop TEXT DEFAULT '',
  shop_id TEXT DEFAULT '',
  event_code TEXT DEFAULT '',
  event_group TEXT DEFAULT '',
  action_taken TEXT DEFAULT '',
  entity_id TEXT DEFAULT '',
  order_id TEXT DEFAULT '',
  status TEXT DEFAULT '',
  verified INTEGER DEFAULT 0,
  received_mode TEXT DEFAULT 'push',
  message TEXT DEFAULT '',
  payload TEXT DEFAULT '',
  processed_at TEXT DEFAULT (datetime('now', '+7 hours'))
);
CREATE INDEX IF NOT EXISTS idx_marketplace_webhook_events_core
ON marketplace_webhook_events(platform, event_group, event_code, processed_at);

CREATE TABLE IF NOT EXISTS api_integration_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  method TEXT DEFAULT '',
  path TEXT DEFAULT '',
  request_id TEXT DEFAULT '',
  source TEXT DEFAULT '',
  status TEXT DEFAULT '',
  error_code TEXT DEFAULT '',
  message TEXT DEFAULT '',
  metadata TEXT DEFAULT '{}',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_api_integration_logs_action_time
ON api_integration_logs(action, created_at);
CREATE INDEX IF NOT EXISTS idx_api_integration_logs_request
ON api_integration_logs(request_id);

CREATE TABLE IF NOT EXISTS webhook_delivery_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  event_id TEXT NOT NULL,
  target_url TEXT DEFAULT '',
  payload TEXT DEFAULT '{}',
  signature TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  response_status INTEGER DEFAULT 0,
  response_body TEXT DEFAULT '',
  retry_count INTEGER DEFAULT 0,
  last_error TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_webhook_delivery_logs_event
ON webhook_delivery_logs(event_type, event_id);
CREATE INDEX IF NOT EXISTS idx_webhook_delivery_logs_status
ON webhook_delivery_logs(status, updated_at);
