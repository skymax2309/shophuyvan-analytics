// Regression of deterministic OMS orders schema-error retry metadata.
// No vendor API, no production DB and no network required.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ordersErrorResponse } from '../apps/worker-api/src/routes/orders/orders-route-shared.js';
import { getOrders } from '../apps/worker-api/src/routes/orders/read-update-webhook.js';

async function response(error, status=500, cors={}) {
  const r = ordersErrorResponse(error, cors, 'r05-schema-retry-local', status);
  return { http:r.status, headers:r.headers, body:await r.json() };
}

test('D1 missing table does not advertise pointless automatic retry', async () => {
  const r = await response(new Error('D1_ERROR: no such table: order_labels: SQLITE_ERROR'));
  assert.equal(r.http, 500);
  assert.equal(r.body.retryable, false);
  assert.equal(r.body.error, 'oms_orders_fetch_failed');
});

test('missing column schema mismatch also fails closed', async () => {
  const r = await response(new Error('SQLITE_ERROR: no such column: orders_v2.unknown'));
  assert.equal(r.body.retryable, false);
});

test('SQLite insert column mismatch also fails closed', async () => {
  const r = await response(new Error('table orders_v2 has no column named tracking_code'));
  assert.equal(r.body.retryable, false);
});

test('D1 capacity and timeout remain retryable', async () => {
  const capacity = await response(new Error('D1_ERROR: QUOTA_EXCEEDED'));
  const timeout = await response(new Error('request timed out'));
  assert.equal(capacity.body.retryable,true);
  assert.equal(timeout.body.retryable,true);
});

test('database is locked remains retryable', async () => {
  const r = await response(new Error('SQLITE_BUSY: database is locked'));
  assert.equal(r.body.retryable,true);
});

test('malformed syntax error not mistakenly treated as missing schema', async () => {
  const r = await response(new Error('D1_ERROR: SQLITE_ERROR: near SELECT: syntax error'));
  assert.equal(r.body.retryable,true);
});

test('headers and request id contract unchanged', async () => {
  const r = await response(new Error('D1_ERROR: no such table: fee'),503,{'Access-Control-Allow-Origin':'https://example.invalid'});
  assert.equal(r.http,503);
  assert.equal(r.headers.get('Cache-Control'),'no-store');
  assert.equal(r.headers.get('X-Request-Id'),'r05-schema-retry-local');
  assert.equal(r.headers.get('X-OMS-Error'),'orders_fetch_failed');
  assert.equal(r.headers.get('Access-Control-Allow-Origin'),'https://example.invalid');
});

test('actual GET route converts missing schema query failure into nonretryable 500', async () => {
  const env={
    SKIP_RUNTIME_DDL:true,
    DB:{prepare(){throw Error('D1_ERROR: no such table: order_labels: SQLITE_ERROR');}}
  };
  const request=new Request('https://worker.local/api/orders?platform=shopee&limit=5');
  const r=await getOrders(request,env,{});
  assert.equal(r.status,500);
  const body=await r.json();
  assert.equal(body.retryable,false);
  assert.equal(body.error,'oms_orders_fetch_failed');
});

test('actual GET route leaves transient D1 errors retryable', async () => {
  const env={
    SKIP_RUNTIME_DDL:true,
    DB:{prepare(){throw Error('D1_ERROR: SQLITE_BUSY: database is locked');}}
  };
  const r=await getOrders(new Request('https://worker.local/api/orders?platform=tiktok&limit=5'),env,{});
  assert.equal(r.status,500);
  assert.equal((await r.json()).retryable,true);
});
