import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createD1 } from '../helpers/d1-r2-fixtures.ts';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';

// R29 / R28-F03: line items must be attached by the SCOPED order id. The same order_sn can exist
// in several shops/channels (the production schema does not guarantee global order_sn uniqueness),
// so mapping by order_sn leaks one shop's items into another shop's order.

function world() {
  const sqlite = new DatabaseSync(':memory:');
  // Simulate real multi-shop data: drop the global UNIQUE(order_sn) of the bootstrap migration.
  const ddl = readFileSync('services/app/migrations/0001_initial_schema.sql', 'utf8').replace(
    'order_sn TEXT NOT NULL UNIQUE,',
    'order_sn TEXT NOT NULL,'
  );
  assert.ok(!ddl.includes('order_sn TEXT NOT NULL UNIQUE'));
  sqlite.exec(ddl);
  const sqls: string[] = [];
  const d1 = createD1(sqlite);
  const db = {
    ...d1,
    prepare(sql: string) {
      sqls.push(sql);
      return d1.prepare(sql);
    },
  } as any;
  const order = sqlite.prepare(
    `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, tracking_number, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'READY_TO_SHIP', 'CHO_DONG_GOI', ?, 1, ?)`
  );
  const item = sqlite.prepare(
    `INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES (?, ?, ?, ?, ?, ?, 1000, 1)`
  );
  return { sqlite, db, sqls, order, item, service: new OrderService() };
}

describe('R29 order_items isolation across shops sharing an order_sn', () => {
  it('lists two shops with the SAME order_sn and attaches only each order\'s own items', async () => {
    const w = world();
    w.order.run('oA', 'shopA', 'SN-X', 'shopee', 'TRK-A', 20);
    w.order.run('oB', 'shopB', 'SN-X', 'lazada', 'TRK-B', 10);
    w.item.run('iA1', 'oA', 'SN-X', 'A-RED', 'Áo đỏ A', 2);
    w.item.run('iA2', 'oA', 'SN-X', 'A-BLUE', 'Áo xanh A', 1);
    w.item.run('iB1', 'oB', 'SN-X', 'B-HAT', 'Nón B', 5);

    const res = await w.service.listOrders(w.db, {});
    assert.equal(res.orders.length, 2);
    const byShop = Object.fromEntries(res.orders.map((o) => [o.shop_id, o.items.map((i) => i.sku).sort()]));
    assert.deepEqual(byShop, { shopA: ['A-BLUE', 'A-RED'], shopB: ['B-HAT'] });
    for (const o of res.orders) {
      assert.ok(o.items.every((i) => i.order_id === o.id), `every item must belong to order ${o.id}`);
    }
    w.sqlite.close();
  });

  it('queries items by order_id (scoped ids), never by order_sn', async () => {
    const w = world();
    w.order.run('oA', 'shopA', 'SN-X', 'shopee', 'TRK-A', 20);
    await w.service.listOrders(w.db, { shopId: 'shopA' });
    const itemSql = w.sqls.filter((s) => s.includes('FROM order_items'));
    assert.ok(itemSql.length > 0);
    for (const s of itemSql) {
      assert.match(s, /order_id IN \(/);
      assert.doesNotMatch(s, /order_sn/);
    }
    w.sqlite.close();
  });

  it('shop-scoped listing returns only that shop\'s order and items', async () => {
    const w = world();
    w.order.run('oA', 'shopA', 'SN-X', 'shopee', 'TRK-A', 20);
    w.order.run('oB', 'shopB', 'SN-X', 'lazada', 'TRK-B', 10);
    w.item.run('iA1', 'oA', 'SN-X', 'A-RED', 'Áo đỏ A', 2);
    w.item.run('iB1', 'oB', 'SN-X', 'B-HAT', 'Nón B', 5);

    const res = await w.service.listOrders(w.db, { shopId: 'shopB' });
    assert.equal(res.orders.length, 1);
    assert.deepEqual(res.orders[0].items.map((i) => i.sku), ['B-HAT']);
    w.sqlite.close();
  });

  it('ignores stray item rows whose order_id is not in the scoped set (even with a matching order_sn)', async () => {
    const w = world();
    w.order.run('oA', 'shopA', 'SN-X', 'shopee', 'TRK-A', 20);
    w.item.run('iA1', 'oA', 'SN-X', 'A-RED', 'Áo đỏ A', 2);
    w.sqlite.exec('PRAGMA foreign_keys = OFF');
    w.item.run('iGhost', 'ghost-order', 'SN-X', 'GHOST', 'Hàng ma', 9);

    const res = await w.service.listOrders(w.db, {});
    assert.deepEqual(res.orders[0].items.map((i) => i.sku), ['A-RED']);
    w.sqlite.close();
  });

  it('maps correctly across the 50-id query chunk boundary', async () => {
    const w = world();
    for (let i = 0; i < 120; i++) {
      const id = `o${i}`;
      w.order.run(id, i % 2 === 0 ? 'shopA' : 'shopB', 'SN-SAME', i % 2 === 0 ? 'shopee' : 'lazada', `TRK-${i}`, 1000 + i);
      w.item.run(`i${i}`, id, 'SN-SAME', `SKU-${i}`, `Hàng ${i}`, 1);
    }
    const res = await w.service.listOrders(w.db, { limit: 120 });
    assert.equal(res.orders.length, 120);
    for (const o of res.orders) {
      assert.deepEqual(o.items.map((i) => i.sku), [`SKU-${o.id.slice(1)}`], `order ${o.id}`);
    }
    w.sqlite.close();
  });

  it('getOrderDetail fails closed on an ambiguous order_sn and resolves with shop/channel scope', async () => {
    const w = world();
    w.order.run('oA', 'shopA', 'SN-X', 'shopee', 'TRK-A', 20);
    w.order.run('oB', 'shopB', 'SN-X', 'lazada', 'TRK-B', 10);
    w.order.run('oC', 'shopA', 'SN-UNIQUE', 'shopee', 'TRK-C', 5);
    w.item.run('iA1', 'oA', 'SN-X', 'A-RED', 'Áo đỏ A', 2);
    w.item.run('iB1', 'oB', 'SN-X', 'B-HAT', 'Nón B', 5);
    w.item.run('iC1', 'oC', 'SN-UNIQUE', 'C-BAG', 'Túi C', 1);

    await assert.rejects(w.service.getOrderDetail(w.db, 'SN-X'), /ORDER_AMBIGUOUS/);

    const a = await w.service.getOrderDetail(w.db, 'SN-X', { shopId: 'shopA' });
    assert.deepEqual(a!.items.map((i) => i.sku), ['A-RED']);
    const b = await w.service.getOrderDetail(w.db, 'SN-X', { shopId: 'shopB', channel: 'lazada' });
    assert.deepEqual(b!.items.map((i) => i.sku), ['B-HAT']);

    const c = await w.service.getOrderDetail(w.db, 'SN-UNIQUE');
    assert.deepEqual(c!.items.map((i) => i.sku), ['C-BAG']);
    assert.equal(await w.service.getOrderDetail(w.db, 'NOPE'), null);
    assert.equal(await w.service.getOrderDetail(w.db, 'SN-X', { shopId: 'shopZ' }), null);
    w.sqlite.close();
  });
});
