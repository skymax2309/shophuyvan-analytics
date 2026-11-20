import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

describe('Step 1 Schema Verification: D1 Migrations 0001-0004 & Index Query Plans', () => {
  const projectRoot = path.resolve(import.meta.dirname, '..', '..');
  const migrationsDir = path.join(projectRoot, 'services', 'app', 'migrations');
  const migrationFiles = [
    '0001_initial_schema.sql',
    '0002_saas_modules_schema.sql',
    '0003_schema_fixes.sql',
    '0004_oauth_sessions.sql',
    '0005_marketplace_apps.sql',
  ];

  it('should execute migrations 0001 through 0005 sequentially with zero SQLite errors', () => {
    const db = new DatabaseSync(':memory:');

    for (const file of migrationFiles) {
      const sqlPath = path.join(migrationsDir, file);
      assert.equal(fs.existsSync(sqlPath), true, `Missing migration file: ${file}`);
      const sql = fs.readFileSync(sqlPath, 'utf8');
      db.exec(sql);
    }

    // Verify marketplace_app_credentials table exists and has proper columns
    const appCols = db.prepare('PRAGMA table_info(marketplace_app_credentials);').all() as Array<{ name: string; type: string }>;
    assert.ok(appCols.some(c => c.name === 'app_id'));
    assert.ok(appCols.some(c => c.name === 'partner_id'));
    assert.ok(appCols.some(c => c.name === 'encrypted_partner_key'));
    assert.ok(appCols.some(c => c.name === 'app_category'));

    // Verify shop_app_authorizations table exists and has proper columns
    const authCols = db.prepare('PRAGMA table_info(shop_app_authorizations);').all() as Array<{ name: string; type: string }>;
    assert.ok(authCols.some(c => c.name === 'shop_pk'));
    assert.ok(authCols.some(c => c.name === 'app_id'));
    assert.ok(authCols.some(c => c.name === 'encrypted_access_token'));
    assert.ok(authCols.some(c => c.name === 'auth_status'));

    // Verify oauth_sessions table exists and has proper columns
    const oauthCols = db.prepare('PRAGMA table_info(oauth_sessions);').all() as Array<{ name: string; type: string }>;
    assert.ok(oauthCols.some(c => c.name === 'state_nonce'));
    assert.ok(oauthCols.some(c => c.name === 'channel'));
    assert.ok(oauthCols.some(c => c.name === 'partner_id'));
    assert.ok(oauthCols.some(c => c.name === 'status'));
    assert.ok(oauthCols.some(c => c.name === 'expires_at'));

    // Verify orders table contains patched label_r2_key column
    const ordersCols = db.prepare('PRAGMA table_info(orders);').all() as Array<{ name: string; type: string }>;
    const labelCol = ordersCols.find((c) => c.name === 'label_r2_key');
    assert.ok(labelCol, 'orders table must have label_r2_key column after 0003_schema_fixes.sql');
    assert.equal(labelCol.type, 'TEXT');

    // Verify inventory table contains patched daily_sales_velocity column
    const inventoryCols = db.prepare('PRAGMA table_info(inventory);').all() as Array<{
      name: string;
      type: string;
      dflt_value: string | null;
    }>;
    const velocityCol = inventoryCols.find((c) => c.name === 'daily_sales_velocity');
    assert.ok(velocityCol, 'inventory table must have daily_sales_velocity column after 0003_schema_fixes.sql');
    assert.equal(velocityCol.type, 'REAL');
    assert.equal(velocityCol.dflt_value, '0');

    // Verify real DML statements from ShippingLabelService & InventoryService execute cleanly
    const now = Date.now();
    db.prepare(`
      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
    `).run('ord_1', 'shop_01', '241119TEST01', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 250000, now, now);

    db.prepare(`
      UPDATE orders SET label_r2_key = ?, updated_at = ? WHERE order_sn = ?;
    `).run('labels/shop_01/241119TEST01.pdf', now, '241119TEST01');

    const updatedOrder = db
      .prepare('SELECT order_sn, label_r2_key FROM orders WHERE order_sn = ?;')
      .get('241119TEST01') as { order_sn: string; label_r2_key: string };
    assert.equal(updatedOrder.label_r2_key, 'labels/shop_01/241119TEST01.pdf');

    db.prepare(`
      INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, min_stock_alert, daily_sales_velocity, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?);
    `).run('inv_K259', 'K259', 'Phích cắm gập 90 độ', 15, 2, 10, 4.5, now);

    const insertedSku = db
      .prepare('SELECT sku, daily_sales_velocity FROM inventory WHERE sku = ?;')
      .get('K259') as { sku: string; daily_sales_velocity: number };
    assert.equal(insertedSku.daily_sales_velocity, 4.5);

    db.close();
  });

  it('should satisfy EXPLAIN QUERY PLAN using composite indexes (Rule 28 zero full-table scan)', () => {
    const db = new DatabaseSync(':memory:');
    for (const file of migrationFiles) {
      db.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
    }

    const orderPlan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT * FROM orders WHERE shop_id = 'shop_01' AND warehouse_status = 'CHO_IN_DON' ORDER BY updated_at DESC LIMIT 20;`
      )
      .all() as Array<{ detail: string }>;

    assert.ok(
      orderPlan.some((row) => row.detail.includes('USING INDEX idx_orders_warehouse_status')),
      `Expected composite index usage for orders query, got: ${JSON.stringify(orderPlan)}`
    );

    const invPlan = db
      .prepare(`EXPLAIN QUERY PLAN SELECT * FROM inventory WHERE shelf_location = 'A-01';`)
      .all() as Array<{ detail: string }>;

    assert.ok(
      invPlan.some((row) => row.detail.includes('USING INDEX idx_inventory_shelf')),
      `Expected index usage for inventory shelf query, got: ${JSON.stringify(invPlan)}`
    );

    db.close();
  });
});
