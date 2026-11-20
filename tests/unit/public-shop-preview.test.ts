import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../../services/app/src/index.ts';

function previewEnv() {
  const rows = [
    { channel: 'shopee', shop_name: 'phambich2312' },
    { channel: 'shopee', shop_name: 'kinhdoanhonlinegiasoc@gmail.com' },
    { channel: 'shopee', shop_name: '0909128999' },
  ];
  return {
    ENVIRONMENT: 'production' as const,
    OMIHUB_ENFORCE_AUTH: 'true',
    DB: {
      prepare(sql: string) {
        assert.equal(
          sql,
          'SELECT channel, shop_name FROM shops ORDER BY created_at DESC LIMIT 100',
          'Public preview must never SELECT * or credential columns'
        );
        return {
          async all() {
            return { results: rows };
          }
        };
      },
    },
    BUCKET: {
      async get() { return null; },
    },
  } as any;
}

describe('Owner public shop preview with zero public mutations', () => {
  it('shows safe D1 shop names and total without JWT, masking email and phone', async () => {
    const res = await app.fetch(
      new Request('https://example.com/api/v1/public/shop-preview'),
      previewEnv()
    );
    assert.equal(res.status, 200);
    const body = await res.json() as any;
    assert.equal(body.success, true);
    assert.equal(body.data.mode, 'READ_ONLY');
    assert.equal(body.data.count, 3);
    assert.equal(body.data.shops[0].displayName, 'phambich2312');
    assert.equal(body.data.shops[1].displayName, '[email ẩn]');
    assert.equal(body.data.shops[2].displayName, '****8999');
    const payload = JSON.stringify(body);
    assert.ok(!payload.includes('kinhdoanhonlinegiasoc@gmail.com'));
    assert.ok(!payload.includes('0909128999'));
    for (const confidential of ['shop_id','partner_id','partner_key','access_token','refresh_token','orders','customer']) {
      assert.ok(!payload.includes(confidential), 'Confidential field leaked: ' + confidential);
    }
  });

  it('does not bypass authenticated GET /api/v1/shops', async () => {
    const res = await app.fetch(
      new Request('https://example.com/api/v1/shops'),
      previewEnv()
    );
    assert.equal(res.status, 401);
  });

  it('does not open POST/write access to the public preview or actual shops', async () => {
    const env = previewEnv();
    for (const path of ['/api/v1/public/shop-preview', '/api/v1/shops']) {
      const res = await app.fetch(new Request('https://example.com' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'shopee', shop_id: '12345' }),
      }), env);
      assert.equal(res.status, 401, path + ' must not allow public writes');
    }
  });
});
