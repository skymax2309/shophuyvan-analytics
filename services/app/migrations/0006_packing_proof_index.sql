-- 0006: Partial index for packing proof video lookup (Rule 28: no full table scans on D1).
-- Covers: WHERE pack_proof_video_key IS NOT NULL [AND shop_id = ?] ORDER BY updated_at DESC.
-- NOTE: authored only; applying it to any remote D1 requires explicit owner approval (production is fail-closed).
CREATE INDEX IF NOT EXISTS idx_orders_pack_proof
  ON orders(shop_id, updated_at DESC)
  WHERE pack_proof_video_key IS NOT NULL;
