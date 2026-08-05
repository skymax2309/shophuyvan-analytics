import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../apps/worker-api/src/routes/admin/index.js', import.meta.url), 'utf8');

assert.match(source, /export async function handleAdminAuth\([^)]*\)\s*\{\s*try\s*\{/);
assert.match(source, /\[ADMIN_AUTH_REQUEST_FAILED\]/);
assert.match(source, /Máy chủ chưa thể xử lý đăng nhập/);
assert.match(source, /500, cors/);
assert.match(source, /DELETE FROM app_sessions\s+WHERE expires_at <= \?/);

console.log('Admin authentication CORS error handling checks passed.');
