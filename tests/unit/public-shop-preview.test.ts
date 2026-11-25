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

describe('Admin Login Gate supersedes unauthenticated public shop preview (R39 Slice B)', () => {
  it('returns 401 UNAUTHORIZED with Cache-Control: no-store without JWT (never leaks shop names unauthenticated)', async () => {
    const res = await app.fetch(
      new Request('https://example.com/api/v1/public/shop-preview'),
      previewEnv()
    );
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await res.json() as any;
    assert.equal(body.success, false);
    const payload = JSON.stringify(body);
    assert.ok(!payload.includes('phambich2312'));
    assert.ok(!payload.includes('kinhdoanhonlinegiasoc@gmail.com'));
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
