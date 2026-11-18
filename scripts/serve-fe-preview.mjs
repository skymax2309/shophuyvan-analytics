/**
 * Local-only ShopHuyVan UI preview. No public deployment and no remote API writes.
 * Usage: node scripts/serve-fe-preview.mjs  -> http://127.0.0.1:8791/pages/oms-dashboard.html
 * The real auth guard and all production files remain untouched.
 */
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const FE_ROOT = path.resolve(here, '../apps/fe')
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
}

const HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "connect-src 'self'; form-action 'self'; object-src 'none'; worker-src 'none'; base-uri 'self'",
  'X-SHV-Preview': 'localhost-no-auth-no-api'
})

// This JavaScript is served ONLY on the loopback port in place of auth-guard.js.
// It does not generate a credential, bypass the API, or change localStorage.
const LOCAL_AUTH_STUB = `(function () {
  const preview = Object.freeze({username:'local-preview',role:'admin',role_label:'Xem truoc giao dien'})
  document.documentElement.dataset.userRole = 'admin'
  document.documentElement.dataset.username = 'local-preview'
  window.SHV_AUTH = {
    API: '', TOKEN_KEY: '', USER_KEY: '',
    getToken: () => '',
    setSession: () => {},
    clearSession: () => {},
    getStoredUser: () => preview,
    getCurrentUser: async () => preview,
    requireAuth: async () => preview,
    logout: () => { window.location.href = '/index.html' },
    rolesForPage: {}
  }
})()`

const BANNER = `<div id="shv-local-preview-banner" role="status"
  style="position:fixed;bottom:8px;left:8px;z-index:2147483647;
  padding:7px 11px;border-radius:8px;background:#13253e;color:#fff;
  font:700 12px/1.4 system-ui,sans-serif;box-shadow:0 2px 15px #0005">
  XEM TRƯỚC LOCAL • Không cần đăng nhập • Không kết nối dữ liệu/API thật
</div>`

function withinRoot(root, file) {
  return file === root || file.startsWith(root + path.sep)
}

function reply(res, code, body = '', type = 'text/plain; charset=utf-8', extra = {}, isHead = false) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
  res.writeHead(code, { ...HEADERS, 'Content-Type': type, ...extra, 'Content-Length': bytes.length })
  res.end(isHead ? undefined : bytes)
}

export function createFePreviewServer({ feRoot = FE_ROOT } = {}) {
  const root = path.resolve(feRoot)
  const server = http.createServer(async (req, res) => {
    const isHead = req.method === 'HEAD'
    const remote = req.socket.remoteAddress || ''
    const port = server.address()?.port
    const host = String(req.headers.host || '').toLowerCase()
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote) ||
        !/^(?:localhost|127\.0\.0\.1):[0-9]{1,5}$/.test(host) ||
        Number(host.slice(host.lastIndexOf(':') + 1)) !== port) {
      reply(res, 403, 'Local preview accepts loopback requests only', undefined, {}, isHead)
      return
    }
    if (req.method !== 'GET' && !isHead) {
      reply(res, 405, 'Preview is read-only', undefined, { Allow: 'GET, HEAD' }, isHead)
      return
    }
    let pathname
    try {
      if (String(req.url || '').length > 2048) throw Error('invalid_url')
      pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname)
    } catch {
      reply(res, 400, 'Invalid path', undefined, {}, isHead)
      return
    }
    if (pathname === '/pages/login.html') {
      reply(res, 302, '', undefined, { Location: '/pages/oms-dashboard.html' }, isHead)
      return
    }
    if (pathname === '/js/auth/auth-guard.js') {
      reply(res, 200, LOCAL_AUTH_STUB, MIME['.js'], {}, isHead)
      return
    }
    if (pathname.startsWith('/api/') || pathname.startsWith('/.') ||
        pathname.includes('\\') || pathname.includes('\0')) {
      reply(res, 403, 'Preview does not expose API or private files', undefined, {}, isHead)
      return
    }
    const page = pathname === '/' ? '/index.html' : pathname
    const target = path.resolve(root, '.' + page)
    if (!withinRoot(root, target) || !Object.hasOwn(MIME, path.extname(target).toLowerCase())) {
      reply(res, 403, 'Blocked path', undefined, {}, isHead)
      return
    }
    try {
      const actual = await fs.realpath(target)
      if (!withinRoot(root, actual)) {
        reply(res, 403, 'Blocked file', undefined, {}, isHead)
        return
      }
      let body = await fs.readFile(actual)
      const ext = path.extname(actual).toLowerCase()
      if (ext === '.html') {
        const html = body.toString('utf8')
        body = Buffer.from(html.replace(/<body(?:\s[^>]*)?>/i, match => match + BANNER))
      }
      reply(res, 200, body, MIME[ext], {}, isHead)
    } catch {
      reply(res, 404, 'Not found', undefined, {}, isHead)
    }
  })
  return server
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const input = process.env.SHV_FE_PREVIEW_PORT || '8791'
  const port = Number(input)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    process.stderr.write('SHV_FE_PREVIEW_PORT must be between 1024 and 65535\n')
    process.exitCode = 2
  } else {
    const server = createFePreviewServer()
    server.listen(port, '127.0.0.1', () => {
      process.stdout.write('LOCAL_PREVIEW_NO_LOGIN=READY http://127.0.0.1:' +
        port + '/pages/oms-dashboard.html\n')
    })
  }
}
