// TEST-ONLY Lazada mock vendor for SHV-LAZADA-REALTIME-20261116 (Workstream A).
// Serves ONLY the Lazada Open Platform order endpoints the worker calls:
//   /lazada/rest/orders/get, /order/items/get, /seller/get, /logistic/order/trace
// Every other path returns 404 JSON and is logged. No real vendor is ever
// contacted (the entry shim rewrites api.lazada.vn here and throws for any
// other external host). All data is synthetic and fake.
//
// Honest window filtering: /orders/get returns only orders whose updated_at
// (update window) or created_at (created window) falls inside the window the
// WORKER requested. The mock never returns an order outside the requested
// window, so a created_after fallback genuinely misses old-order updates.
//
// Dynamic updated_at: orders are served with updated_at = the mock's current
// Bangkok wall time, so each serve is strictly newer than the previous
// import's stored source_updated_at and passes the worker's change filter.
// freezeOrderUpdatedAt(orderId) pins an order to its last served updated_at,
// which makes a repeat sync a TRUE retry (change filter skips it).
import http from 'node:http';

const GAMMA_TOKEN = 'R01_LAZADA_TOKEN_GAMMA';
const DELTA_TOKEN = 'R01_LAZADA_TOKEN_DELTA';

function bangkokNowText() {
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}
function epochOfBangkokText(text) {
  const ms = Date.parse(String(text || '').replace(' ', 'T') + '+07:00');
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}
function epochOfIso(text) {
  const ms = Date.parse(String(text || ''));
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

function makeOrder({ order_id, shop, created_at, statuses, price, customer }) {
  return {
    order_id,
    shop,
    created_at,
    statuses: [...statuses],
    price,
    customer_first_name: customer || 'Khach Lazada',
    address_shipping: { first_name: customer || 'Khach Lazada' },
    payment_method: 'COD',
    shipment_provider: '',
    tracking_number: '',
  };
}

export function createLazadaMockVendor(port) {
  const log = [];
  let scenario = 'empty';
  // Per-shop order state. updated_at is served dynamically (see header).
  const orders = new Map();
  const frozenUpdatedAt = new Map(); // order_id -> pinned 'YYYY-MM-DD HH:mm:ss'
  const servedUpdatedAt = new Map(); // order_id -> last served updated_at text
  const orderLists = {
    // scenario -> order ids returned by /orders/get (before window filtering)
    dup: ['LZ-DUP-1'],
    clean: ['LZ-NEW-1', 'LZ-OLD-1'],
    'status-change': ['LZ-NEW-1'],
    watermark: ['LZ-NEW-1', 'LZ-WM-1'],
    partial: ['LZ-FEE-CONFLICT-1', 'LZ-CLEAN-1'],
    delta: ['LZ-DELTA-NEW-1'],
    empty: [],
  };
  const shopOfOrder = {
    'LZ-DUP-1': 'shop-gamma',
    'LZ-NEW-1': 'shop-gamma',
    'LZ-OLD-1': 'shop-gamma',
    'LZ-WM-1': 'shop-gamma',
    'LZ-FEE-CONFLICT-1': 'shop-gamma',
    'LZ-CLEAN-1': 'shop-gamma',
    'LZ-STATUS-2': 'shop-gamma',
    'LZ-DELTA-NEW-1': 'shop-delta',
  };
  for (const def of [
    makeOrder({ order_id: 'LZ-DUP-1', shop: 'shop-gamma', created_at: '2026-11-16 06:00:00', statuses: ['pending'], price: 90000 }),
    makeOrder({ order_id: 'LZ-NEW-1', shop: 'shop-gamma', created_at: '2026-11-16 07:00:00', statuses: ['pending'], price: 150000 }),
    // Old order: created 2026-09-01 (outside every recent created window),
    // updated now (inside every recent update window).
    makeOrder({ order_id: 'LZ-OLD-1', shop: 'shop-gamma', created_at: '2026-09-01 06:00:00', statuses: ['pending'], price: 250000 }),
    makeOrder({ order_id: 'LZ-WM-1', shop: 'shop-gamma', created_at: '2026-11-16 10:00:00', statuses: ['pending'], price: 120000 }),
    makeOrder({ order_id: 'LZ-FEE-CONFLICT-1', shop: 'shop-gamma', created_at: '2026-11-16 08:00:00', statuses: ['pending'], price: 110000 }),
    makeOrder({ order_id: 'LZ-CLEAN-1', shop: 'shop-gamma', created_at: '2026-11-16 08:05:00', statuses: ['pending'], price: 130000 }),
    makeOrder({ order_id: 'LZ-STATUS-2', shop: 'shop-gamma', created_at: '2026-11-10 06:00:00', statuses: ['pending'], price: 180000 }),
    makeOrder({ order_id: 'LZ-DELTA-NEW-1', shop: 'shop-delta', created_at: '2026-11-16 07:30:00', statuses: ['pending'], price: 70000 }),
  ]) orders.set(def.order_id, def);

  function orderView(order) {
    const updatedAt = frozenUpdatedAt.get(order.order_id) || bangkokNowText();
    servedUpdatedAt.set(order.order_id, updatedAt);
    return {
      order_id: order.order_id,
      created_at: order.created_at,
      updated_at: updatedAt,
      statuses: [...order.statuses],
      price: order.price,
      // A known fee so normalizeLazadaFeeDetail builds a fee detail for
      // every order (compactFeeDetail drops all-zero fee details). This is
      // what makes the LZ-FEE-CONFLICT-1 owner collision reachable: without
      // a fee the fee save is a no-op and the conflict never fires.
      commission: 1000,
      customer_first_name: order.customer_first_name,
      address_shipping: order.address_shipping,
      payment_method: order.payment_method,
      shipment_provider: order.shipment_provider,
      tracking_number: order.tracking_number,
    };
  }
  function itemsView(order) {
    return [{
      order_id: order.order_id,
      sku: 'LZ-SKU-1',
      name: 'San pham Lazada test',
      quantity: 1,
      item_price: order.price,
      status: order.statuses[0] || 'pending',
      tracking_code: '',
      shipment_provider: '',
    }];
  }

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${port}`);
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const q = Object.fromEntries(u.searchParams.entries());
      const entry = { method: req.method, path: u.pathname, query: q, scenario, status: 404, served_order_ids: [] };
      let out;
      const token = String(q.access_token || '');
      const callerShop = token === GAMMA_TOKEN ? 'shop-gamma' : token === DELTA_TOKEN ? 'shop-delta' : '';
      if (u.pathname === '/lazada/rest/orders/get') {
        if (scenario === 'api-500') {
          entry.status = 200;
          out = { code: '1', message: 'LAZADA_MOCK_ORDERS_500' };
        } else {
          const ids = orderLists[scenario] || [];
          const useCreated = q.created_after !== undefined;
          const afterEpoch = useCreated ? epochOfIso(q.created_after) : epochOfIso(q.update_after);
          const beforeEpoch = useCreated ? epochOfIso(q.created_before) : epochOfIso(q.update_before);
          const rows = [];
          for (const id of ids) {
            const order = orders.get(id);
            if (!order || order.shop !== callerShop) continue;
            const view = orderView(order);
            const cmpEpoch = useCreated ? epochOfBangkokText(view.created_at) : epochOfBangkokText(view.updated_at);
            if (afterEpoch && cmpEpoch < afterEpoch) continue;
            if (beforeEpoch && cmpEpoch > beforeEpoch) continue;
            rows.push(view);
          }
          entry.status = 200;
          entry.served_order_ids = rows.map((r) => r.order_id);
          entry.window = useCreated ? 'created' : 'updated';
          out = { code: '0', data: { orders: rows, count: rows.length, countTotal: rows.length } };
        }
      } else if (u.pathname === '/lazada/rest/order/items/get') {
        const order = orders.get(String(q.order_id || ''));
        if (!order || order.shop !== callerShop) {
          entry.status = 200;
          out = { code: '1', message: 'LAZADA_MOCK_ORDER_NOT_FOUND' };
        } else {
          entry.status = 200;
          entry.served_order_ids = [order.order_id];
          out = { code: '0', data: itemsView(order) };
        }
      } else if (u.pathname === '/lazada/rest/seller/get') {
        if (callerShop === 'shop-gamma') {
          entry.status = 200;
          out = { code: '0', data: { seller_id: '2001', name: 'shop-gamma', short_code: 'shop-gamma' } };
        } else if (callerShop === 'shop-delta') {
          entry.status = 200;
          out = { code: '0', data: { seller_id: '2002', name: 'shop-delta', short_code: 'shop-delta' } };
        } else {
          entry.status = 200;
          out = { code: '1', message: 'LAZADA_MOCK_BAD_TOKEN' };
        }
      } else if (u.pathname === '/lazada/rest/logistic/order/trace') {
        entry.status = 200;
        out = { code: '0', data: {} };
      } else {
        out = { code: '404', message: 'LAZADA_MOCK_UNKNOWN_PATH' };
      }
      log.push(entry);
      res.writeHead(entry.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });
  return {
    server,
    setScenario: (s) => { scenario = s; },
    getScenario: () => scenario,
    getLog: () => [...log],
    resetLog: () => { log.length = 0; },
    setOrderStatuses: (orderId, statuses) => {
      const order = orders.get(orderId);
      if (order) order.statuses = [...statuses];
    },
    getOrderStatuses: (orderId) => [...(orders.get(orderId)?.statuses || [])],
    freezeOrderUpdatedAt: (orderId) => {
      const last = servedUpdatedAt.get(orderId);
      if (last) frozenUpdatedAt.set(orderId, last);
    },
    unfreezeOrderUpdatedAt: (orderId) => { frozenUpdatedAt.delete(orderId); },
    getServedUpdatedAt: (orderId) => servedUpdatedAt.get(orderId) || '',
    getServedUpdatedEpoch: (orderId) => epochOfBangkokText(servedUpdatedAt.get(orderId) || ''),
    start: () => new Promise((resolve) => server.listen(port, '127.0.0.1', resolve)),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
