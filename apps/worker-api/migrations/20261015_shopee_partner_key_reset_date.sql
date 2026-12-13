-- Non-secret metadata for individually owned Shopee Partner Keys.
-- Apply BEFORE activating backend code that selects api_partner_key_reset_on.
-- NULL = unknown; never infer key reset date from token expiry or saved timestamp.
ALTER TABLE shops ADD COLUMN api_partner_key_reset_on TEXT;
