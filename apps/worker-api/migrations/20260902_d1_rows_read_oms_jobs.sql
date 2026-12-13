-- 2026-09-02: reduce main D1 row reads for incremental OMS and job monitor reads.
-- Safe additive indexes only; no order or job data is deleted or rewritten.

CREATE INDEX IF NOT EXISTS idx_orders_v2_oms_updated_order_id
ON orders_v2(oms_updated_at, order_id);

CREATE INDEX IF NOT EXISTS idx_jobs_created_at
ON jobs(created_at DESC);
