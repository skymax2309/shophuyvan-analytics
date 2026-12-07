/**
 * ============================================================================
 * OMIHUB LOCAL CHROME PROFILE LAUNCHER FOR TIKTOK SELLER CENTER (R39 SLICE A)
 * ============================================================================
 * Runs strictly on local loopback (127.0.0.1:19510) as an authorized host
 * bridge between OmiHub FE and a dedicated persistent local Chrome profile per
 * canonical TikTok shop (NO Partner API, NO CSV, NO legacy python/collector).
 *
 * Security invariants:
 * - Binds strictly to 127.0.0.1 / localhost (never 0.0.0.0 or LAN).
 * - Strict CORS + Private Network Access (PNA) allowlist on Origin.
 * - Zero secrets, passwords, cookies, JWTs, or OAuth tokens stored on disk or
 *   accepted in payloads/headers.
 * - Dedicated profile registry under E:\ShopHuyVan\runtime\browser-profiles\tiktok;
 *   never uses everyday Google Chrome User Data or port 19422.
 * - Single-flight per shop + zero-duplicate-tab focus/reuse.
 * ============================================================================
 */
import http from 'node:http';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TIKTOK_MODULE_DIR_URL = pathToFileURL(import.meta.dirname).href;
const SHARED_CONTRACTS_DIR_URL = new URL('../../../../../../packages/contracts/', import.meta.url).href;

/**
 * Node 24 treats `.ts` under a root `"type": "commonjs"` package.json as CJS
 * unless mapped to `module-typescript`. Register a scoped hook for local
 * `services/app/src/*.ts` and shared contract modules so the launcher starts reliably directly from
 * any checkout or worktree.
 */
function ensureLocalTsEsmHook() {
  const globalKey = '__OMIHUB_LOCAL_TS_ESM_HOOK_INSTALLED__';
  if (globalThis[globalKey] || typeof registerHooks !== 'function') return;
  try {
    registerHooks({
      load(url, context, nextLoad) {
        if (
          typeof url === 'string' &&
          url.endsWith('.ts') &&
          (url.startsWith(TIKTOK_MODULE_DIR_URL) || url.includes('/services/app/src/') || url.startsWith(SHARED_CONTRACTS_DIR_URL))
        ) {
          return nextLoad(url, { ...context, format: 'module-typescript' });
        }
        return nextLoad(url, context);
      },
    });
    globalThis[globalKey] = true;
  } catch {
    // Environments already running natively in ESM mode can ignore hook failure.
  }
}

ensureLocalTsEsmHook();

const [bridgeServiceMod, endpointReaderMod, readmodelMod] = await Promise.all([
  import('./tiktok-bridge.service.ts'),
  import('./tiktok-seller-endpoint-reader.mjs'),
  import('./tiktok-seller-private-readmodel.ts'),
]);

const {
  validateAndNormalizeShopId,
  sanitizeShopId,
  deriveProfileKey,
  containsForbiddenField,
  containsForbiddenProfileOverride,
} = bridgeServiceMod;

const {
  probeSellerCenterTabState,
  observeExistingSellerCenterTabOrders,
  readSellerCenterCatalogEnvelope,
  postObservedCatalogEnvelope,
  readSellerCenterFinanceViaCdp,
  readSellerCenterOrdersBounded,
  readSellerCenterReturnsBounded,
  readSellerCenterLogisticDetailsBounded,
  readSellerCenterShippingLabelsBounded,
  pushSellerCenterStockUpdates,
  buildFreshSellerCenterAttestation,
  validateLoopbackCdpUrl,
} = endpointReaderMod;

const {
  TIKTOK_SELLER_CATALOG_LIST,
  TIKTOK_SELLER_STOCK_SKU_LIST,
  TIKTOK_SELLER_ORDER_LIST,
  TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
  SELLER_CENTER_SYNC_BATCH_CAP,
  buildSellerCenterEndpointAttestation,
  resolveVerifiedSellerCenterOmsStatus,
} = readmodelMod;

export const DEFAULT_LAUNCHER_HOST = '127.0.0.1';
export const DEFAULT_LAUNCHER_PORT = 19510;
export const RESERVED_OWNER_CHROME_PORT = 19422;
export const DEFAULT_BASE_CDP_PORT = 19521;
export const DEFAULT_PROFILES_ROOT = 'E:\\ShopHuyVan\\runtime\\browser-profiles\\tiktok';
export const DEFAULT_CATALOG_SECRET_DPAPI_PATH = 'E:\\ShopHuyVan\\runtime\\secrets\\tiktok-catalog-bridge-secret.dpapi';
export const DEFAULT_REMOTE_POLL_INTERVAL_MS = 15_000;
export const MIN_REMOTE_POLL_INTERVAL_MS = 5_000;
export const MAX_REMOTE_POLL_INTERVAL_MS = 300_000;
export const DEFAULT_ALLOWED_ORIGINS = Object.freeze([
  'https://shophuyvan-analytics.nghiemchihuy.workers.dev',
]);
export const DEFAULT_OMIHUB_API_BASE_URL = 'https://huyvan-worker-api.nghiemchihuy.workers.dev';

const ORDER_PAGE_URL = 'https://seller-vn.tiktok.com/order?tab=all&shop_region=VN';
const EXTRA_FORBIDDEN_AUTH_KEY_RE =
  /^(authorization|bearer|jwt|cookie|cookies|session_cookie|token|auth_token|password|passwd|secret|collector_key|collectorkey|catalog_collector_key|catalogcollectorkey|bridge_secret|bridgesecret|catalog_bridge_secret|catalogbridgesecret|tiktok_catalog_bridge_secret)$/i;
const DEFAULT_WAIT_BACKOFF_MS = [1500, 2000, 2500, 3000, 4000, 5000];
const DEFAULT_CATALOG_RETRY_BACKOFF_MS = [600, 1200, 2400];
const DEFAULT_CATALOG_PAGE_DELAY_MS = 350;
const DEFAULT_COMMIT_PAYLOAD_TTL_MS = 300_000;
const SELLER_WORKSPACE_HOST_RE = /^seller(-[a-z]+)?\.tiktok(globalshop)?\.com$/i;
const CATALOG_RETRYABLE_ERROR_CODES = new Set([
  'CATALOG_RATE_LIMITED',
  'CATALOG_ENDPOINT_TIMEOUT',
  'CATALOG_ENDPOINT_UNAVAILABLE',
  'CATALOG_CORE_UNAVAILABLE',
  'CDP_COMMAND_TIMEOUT',
]);
const REMOTE_COMMAND_REAUTH_ERROR_CODES = new Set([
  'REAUTH_REQUIRED',
  'CAPTCHA_REQUIRED',
  'CATALOG_SESSION_REAUTH_REQUIRED',
  'SESSION_EXPIRED',
  'LOGIN_REDIRECT',
  'SHOP_IDENTITY_MISMATCH',
  'SELLER_IDENTITY_MISMATCH',
]);
const ACTIVE_JOB_PHASES = new Set([
  'OPENING_PROFILE',
  'CHECKING_SESSION',
  'WAITING_USER_LOGIN',
  'VERIFYING_IDENTITY',
  'SYNCING_ORDERS',
  'SYNC_READY',
]);

export function isAllowedLoopbackHostHeader(hostHeader) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) return false;
  const trimmed = hostHeader.trim().toLowerCase();
  const match = /^(127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/.exec(trimmed);
  if (!match) return false;
  if (match[2] !== undefined) {
    const portNum = Number(match[2]);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return false;
  }
  return true;
}

function expireStaleSyncReadyJob(job, ttlMs) {
  if (!job || job.phase !== 'SYNC_READY') return false;
  const effectiveTtl = Number.isInteger(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_COMMIT_PAYLOAD_TTL_MS;
  if (Date.now() - Number(job.updatedAt || job.startedAt || 0) < effectiveTtl) {
    return false;
  }
  job.commitPayload = null;
  job.phase = 'ERROR';
  job.errorCode = 'COMMIT_ACK_EXPIRED';
  job.errorMessage = 'Phiên đồng bộ cục bộ đã quá hạn xác nhận, vui lòng bấm thử lại.';
  job.updatedAt = Date.now();
  return true;
}

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function validateLauncherBindHost(host) {
  const raw = typeof host === 'string' ? host.trim().toLowerCase() : '';
  if (raw === '127.0.0.1' || raw === 'localhost') {
    return raw;
  }
  const err = new Error(`LAUNCHER_LOOPBACK_ONLY: Host '${String(host ?? '')}' is not loopback`);
  err.code = 'LAUNCHER_LOOPBACK_ONLY';
  throw err;
}

export function validateProfilesRootPath(profilesRoot) {
  const resolved = path.resolve(String(profilesRoot || DEFAULT_PROFILES_ROOT));
  const lower = resolved.toLowerCase();
  if (
    lower.includes('\\google\\chrome\\user data') ||
    lower.includes('/google/chrome/user data')
  ) {
    const err = new Error('CHROME_USER_DATA_FORBIDDEN: Profiles root cannot use everyday Chrome User Data');
    err.code = 'CHROME_USER_DATA_FORBIDDEN';
    throw err;
  }
  return resolved;
}

function normalizeAllowedOriginsList(extraAllowed = []) {
  const envOrigins = String(process.env.OMIHUB_TIKTOK_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const out = new Set(DEFAULT_ALLOWED_ORIGINS);
  for (const candidate of [...(Array.isArray(extraAllowed) ? extraAllowed : []), ...envOrigins]) {
    try {
      const u = new URL(candidate);
      const isLoopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
      if (u.protocol === 'https:' || (u.protocol === 'http:' && isLoopback)) {
        out.add(u.origin);
      }
    } catch {
      // Ignore malformed env origin entries rather than widening CORS.
    }
  }
  return out;
}

export function isAllowedLauncherOrigin(origin, extraAllowed = []) {
  if (typeof origin !== 'string' || !origin.trim()) return false;
  let u;
  try {
    u = new URL(origin.trim());
  } catch {
    return false;
  }
  if (u.origin !== origin.trim()) return false;
  if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) {
    return true;
  }
  const allowed = normalizeAllowedOriginsList(extraAllowed);
  return allowed.has(u.origin);
}

function findLauncherForbiddenField(value, depth = 0) {
  const coreHit = containsForbiddenField(value, depth);
  if (coreHit !== null) return coreHit;
  if (depth > 20 || value === null || value === undefined || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const r = findLauncherForbiddenField(item, depth + 1);
      if (r !== null) return r;
    }
    return null;
  }
  for (const key of Object.keys(value)) {
    if (EXTRA_FORBIDDEN_AUTH_KEY_RE.test(key)) return key;
    const r = findLauncherForbiddenField(value[key], depth + 1);
    if (r !== null) return r;
  }
  return null;
}

function parseOriginFromUrl(rawUrl) {
  try {
    return new URL(String(rawUrl || '')).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export class PersistentProfileRegistry {
  constructor(profilesRoot = DEFAULT_PROFILES_ROOT, reservedPorts = [RESERVED_OWNER_CHROME_PORT, DEFAULT_LAUNCHER_PORT]) {
    this.profilesRoot = validateProfilesRootPath(profilesRoot);
    this.registryPath = path.join(this.profilesRoot, 'profile-registry.json');
    this.reservedPorts = new Set(reservedPorts.filter((p) => Number.isInteger(p) && p > 0));
  }

  _readDisk() {
    mkdirSync(this.profilesRoot, { recursive: true });
    if (!existsSync(this.registryPath)) {
      return { version: 1, shops: {} };
    }
    try {
      const raw = JSON.parse(readFileSync(this.registryPath, 'utf8'));
      const shops = raw && typeof raw.shops === 'object' && raw.shops !== null && !Array.isArray(raw.shops)
        ? raw.shops
        : {};
      return { version: 1, shops };
    } catch {
      return { version: 1, shops: {} };
    }
  }

  _writeDisk(data) {
    mkdirSync(this.profilesRoot, { recursive: true });
    const tmpPath = `${this.registryPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    renameSync(tmpPath, this.registryPath);
  }

  getEntry(shopId) {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    const data = this._readDisk();
    return data.shops[cleanShopId] ?? null;
  }

  listEntries() {
    const data = this._readDisk();
    return Object.values(data.shops);
  }

  ensureEntry(shopId) {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    const data = this._readDisk();
    const expectedKey = deriveProfileKey(cleanShopId);
    const expectedDir = path.join(this.profilesRoot, sanitizeShopId(cleanShopId));
    const existing = data.shops[cleanShopId];
    const now = Date.now();

    if (
      existing &&
      existing.profileKey === expectedKey &&
      path.resolve(String(existing.profileDir || '')) === path.resolve(expectedDir) &&
      Number.isInteger(existing.cdpPort) &&
      existing.cdpPort >= DEFAULT_BASE_CDP_PORT &&
      !this.reservedPorts.has(existing.cdpPort)
    ) {
      mkdirSync(expectedDir, { recursive: true });
      const updated = {
        ...existing,
        lastUsedAt: now,
      };
      data.shops[cleanShopId] = updated;
      this._writeDisk(data);
      return updated;
    }

    const usedPorts = new Set(this.reservedPorts);
    for (const [sid, entry] of Object.entries(data.shops)) {
      if (sid !== cleanShopId && entry && Number.isInteger(entry.cdpPort)) {
        usedPorts.add(entry.cdpPort);
      }
    }
    let nextPort = DEFAULT_BASE_CDP_PORT;
    while (usedPorts.has(nextPort) && nextPort < 65500) {
      nextPort++;
    }
    if (nextPort >= 65500) {
      const err = new Error('PROFILE_CDP_PORT_EXHAUSTED');
      err.code = 'PROFILE_CDP_PORT_EXHAUSTED';
      throw err;
    }

    mkdirSync(expectedDir, { recursive: true });
    const entry = {
      shopId: cleanShopId,
      profileKey: expectedKey,
      profileDir: expectedDir,
      cdpPort: nextPort,
      createdAt: existing?.createdAt ?? now,
      lastUsedAt: now,
      lastVerifiedAt: existing?.lastVerifiedAt ?? null,
      lastShopIdMasked: existing?.lastShopIdMasked ?? null,
    };
    data.shops[cleanShopId] = entry;
    this._writeDisk(data);
    return entry;
  }

  recordVerified(shopId, shopIdMasked) {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    const data = this._readDisk();
    const existing = data.shops[cleanShopId];
    if (!existing) return null;
    const now = Date.now();
    const updated = {
      ...existing,
      lastUsedAt: now,
      lastVerifiedAt: now,
      lastShopIdMasked: typeof shopIdMasked === 'string' && shopIdMasked.includes('*')
        ? shopIdMasked.slice(0, 120)
        : existing.lastShopIdMasked ?? null,
    };
    data.shops[cleanShopId] = updated;
    this._writeDisk(data);
    return updated;
  }
}

export function resolveChromeBinary(explicitPath) {
  const candidates = [
    explicitPath,
    process.env.OMIHUB_CHROME_BIN,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe') : null,
  ].filter(Boolean);
  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  return null;
}

async function fetchCdpJson(cdpUrl, endpointPath, timeoutMs = 1800) {
  const base = validateLoopbackCdpUrl(cdpUrl);
  const res = await fetch(`${base}${endpointPath}`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`CDP_HTTP_${res.status}`);
  }
  return res.json();
}

async function sendBrowserCdpCommand(cdpUrl, method, params = {}, timeoutMs = 5000) {
  const version = await fetchCdpJson(cdpUrl, '/json/version', timeoutMs);
  if (!version?.webSocketDebuggerUrl) {
    throw new Error('CDP_BROWSER_WS_MISSING');
  }
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP_WS_TIMEOUT')), timeoutMs);
      socket.addEventListener('open', () => { clearTimeout(t); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(t); reject(new Error('CDP_WS_REFUSED')); }, { once: true });
    });
    return await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP_COMMAND_TIMEOUT')), timeoutMs);
      const id = 1;
      socket.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.id !== id) return;
          clearTimeout(t);
          if (msg.error) reject(new Error('CDP_COMMAND_REJECTED'));
          else resolve(msg.result ?? {});
        } catch {
          // Ignore non-matching CDP events
        }
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  } finally {
    try { socket.close(); } catch {}
  }
}

function isAuthorizedSellerCenterWorkspaceUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.origin !== 'https://seller-vn.tiktok.com') return false;
    const lower = u.pathname.toLowerCase();
    return !(
      lower.includes('/login') ||
      lower.includes('/account/login') ||
      lower.includes('/passport') ||
      lower.includes('/captcha') ||
      lower.includes('/verify')
    );
  } catch {
    return false;
  }
}

export function selectReusableSellerTab(pageTargets = []) {
  const pages = Array.isArray(pageTargets) ? pageTargets.filter((p) => p && p.type === 'page' && p.id) : [];
  if (pages.length === 0) return null;

  const orderSellerTab = pages.find((p) => {
    const host = parseOriginFromUrl(p.url);
    return SELLER_WORKSPACE_HOST_RE.test(host) && String(p.url || '').includes('/order');
  });
  if (orderSellerTab) return orderSellerTab;

  for (const prefix of ['/product', '/homepage', '/message']) {
    const workspaceTab = pages.find((p) => {
      if (!isAuthorizedSellerCenterWorkspaceUrl(p.url)) return false;
      try {
        const pathname = new URL(String(p.url || '')).pathname.toLowerCase();
        return pathname === prefix || pathname.startsWith(`${prefix}/`);
      } catch {
        return false;
      }
    });
    if (workspaceTab) return workspaceTab;
  }

  const sellerTab = pages.find((p) => {
    const host = parseOriginFromUrl(p.url);
    return SELLER_WORKSPACE_HOST_RE.test(host) || host.endsWith('.tiktok.com');
  });
  if (sellerTab) return sellerTab;

  const blankTab = pages.find((p) => {
    const u = String(p.url || '').toLowerCase();
    return u === 'about:blank' || u.startsWith('chrome://newtab');
  });
  if (blankTab) return blankTab;

  return pages[0];
}

export function createDefaultChromeController({
  chromeExecutable,
  chromeStartTimeoutMs = 15000,
} = {}) {
  async function focusTab(cdpUrl, targetId) {
    if (!targetId) return false;
    try {
      await sendBrowserCdpCommand(cdpUrl, 'Target.activateTarget', { targetId }, 3500);
      try {
        const winInfo = await sendBrowserCdpCommand(cdpUrl, 'Browser.getWindowForTarget', { targetId }, 2500);
        if (winInfo && Number.isInteger(winInfo.windowId) && winInfo.bounds?.windowState === 'minimized') {
          await sendBrowserCdpCommand(
            cdpUrl,
            'Browser.setWindowBounds',
            { windowId: winInfo.windowId, bounds: { windowState: 'normal' } },
            2500
          );
          await sendBrowserCdpCommand(cdpUrl, 'Target.activateTarget', { targetId }, 2500);
        }
      } catch {
        // Older Chrome/CDP targets may not support Browser.getWindowForTarget; Target.activateTarget above still ran.
      }
      return true;
    } catch {
      return false;
    }
  }

  async function tryListPages(cdpPort) {
    const cdpUrl = `http://127.0.0.1:${cdpPort}`;
    try {
      const list = await fetchCdpJson(cdpUrl, '/json/list', 1200);
      return Array.isArray(list) ? list.filter((p) => p && p.type === 'page') : [];
    } catch {
      return null;
    }
  }

  return {
    async ensureShopChromeTab(entry, opts = {}) {
      const backgroundOnly = opts?.backgroundOnly === true;
      const cdpUrl = `http://127.0.0.1:${entry.cdpPort}`;
      const existingPages = await tryListPages(entry.cdpPort);
      if (existingPages !== null) {
        let chosen = selectReusableSellerTab(existingPages);
        let tabCount = existingPages.length;
        let reusedExistingTab = Boolean(chosen);
        if (!chosen) {
          const created = await sendBrowserCdpCommand(cdpUrl, 'Target.createTarget', { url: ORDER_PAGE_URL }, 5000);
          const refreshed = (await tryListPages(entry.cdpPort)) || [];
          tabCount = refreshed.length;
          chosen = refreshed.find((p) => p.id === created?.targetId) ?? refreshed[0] ?? null;
          reusedExistingTab = false;
        }
        if (!chosen?.id) {
          const err = new Error('CDP_TARGET_MISSING');
          err.code = 'CDP_TARGET_MISSING';
          throw err;
        }
        // Endpoint First & Rule 23: background auto-poller must NEVER steal focus or pop windows.
        if (!backgroundOnly && (!reusedExistingTab || !isAuthorizedSellerCenterWorkspaceUrl(chosen.url))) {
          await focusTab(cdpUrl, chosen.id);
        }
        return {
          cdpUrl,
          targetId: chosen.id,
          currentUrl: chosen.url || ORDER_PAGE_URL,
          launched: false,
          reusedExistingTab,
          tabCount,
        };
      }

      if (backgroundOnly) {
        const err = new Error('CHROME_BROWSER_CLOSED: Dedicated Seller Center Chrome is not running in background poll mode.');
        err.code = 'CHROME_BROWSER_CLOSED';
        throw err;
      }

      const chromeBin = resolveChromeBinary(chromeExecutable);
      if (!chromeBin) {
        const err = new Error('CHROME_EXECUTABLE_NOT_FOUND: Google Chrome was not found on this Windows host');
        err.code = 'CHROME_EXECUTABLE_NOT_FOUND';
        throw err;
      }

      mkdirSync(entry.profileDir, { recursive: true });
      const args = [
        `--user-data-dir=${entry.profileDir}`,
        `--remote-debugging-port=${entry.cdpPort}`,
        '--remote-debugging-address=127.0.0.1',
        `--remote-allow-origins=http://127.0.0.1:${entry.cdpPort}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-sync',
        '--new-window',
        ORDER_PAGE_URL,
      ];
      if (process.platform === 'win32') {
        // When the local bridge daemon itself runs with a hidden window (SW_HIDE), direct spawn(chromeBin)
        // inherits SW_HIDE so the first-time Seller Center window starts invisible (MainWindowHandle=0).
        // Start-Process -WindowStyle Normal via a short-lived non-detached PowerShell shim launches Chrome
        // directly in the active desktop session with a real foreground window (MainWindowHandle != 0).
        const psArgs = args.map((a) => (/[\s"]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a)));
        const psSystem = process.env.SystemRoot
          ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
          : 'powershell.exe';
        await new Promise((resolve, reject) => {
          const child = spawn(
            psSystem,
            [
              '-NoLogo',
              '-NoProfile',
              '-NonInteractive',
              '-WindowStyle',
              'Hidden',
              '-Command',
              '[string[]]$a = ($env:OMIHUB_LAUNCH_CHROME_ARGS_JSON | ConvertFrom-Json); Start-Process -FilePath $env:OMIHUB_LAUNCH_CHROME_BIN -ArgumentList $a -WindowStyle Normal',
            ],
            {
              windowsHide: true,
              stdio: ['ignore', 'ignore', 'pipe'],
              env: {
                ...process.env,
                OMIHUB_LAUNCH_CHROME_BIN: chromeBin,
                OMIHUB_LAUNCH_CHROME_ARGS_JSON: JSON.stringify(psArgs),
              },
            }
          );
          let stderr = '';
          let settled = false;
          const finish = (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (err) reject(err);
            else resolve();
          };
          const timer = setTimeout(() => {
            try {
              child.kill();
            } catch {
              // Ignore kill failure on timeout cleanup.
            }
            const err = new Error('CHROME_LAUNCH_SHIM_FAILED: Start-Process shim timed out after 8000ms');
            err.code = 'CHROME_LAUNCH_SHIM_FAILED';
            finish(err);
          }, 8000);
          child.stderr?.on('data', (chunk) => {
            if (stderr.length < 1024) {
              stderr += String(chunk);
            }
          });
          child.on('error', (spawnErr) => {
            const err = new Error(`CHROME_LAUNCH_SHIM_FAILED: ${sanitizeSafeErrorMessage(spawnErr)}`);
            err.code = 'CHROME_LAUNCH_SHIM_FAILED';
            finish(err);
          });
          child.on('close', (code) => {
            if (code === 0) {
              finish(null);
              return;
            }
            const detail = sanitizeSafeErrorMessage(stderr.trim() || `exit_code=${code ?? 'unknown'}`);
            const err = new Error(`CHROME_LAUNCH_SHIM_FAILED: ${detail}`);
            err.code = 'CHROME_LAUNCH_SHIM_FAILED';
            finish(err);
          });
        });
      } else {
        const child = spawn(chromeBin, args, {
          detached: true,
          windowsHide: false,
          stdio: 'ignore',
        });
        child.unref();
      }

      const deadline = Date.now() + chromeStartTimeoutMs;
      while (Date.now() < deadline) {
        const pages = await tryListPages(entry.cdpPort);
        if (pages && pages.length > 0) {
          const chosen = selectReusableSellerTab(pages);
          if (chosen?.id) {
            await focusTab(cdpUrl, chosen.id);
            return {
              cdpUrl,
              targetId: chosen.id,
              currentUrl: chosen.url || ORDER_PAGE_URL,
              launched: true,
              reusedExistingTab: false,
              tabCount: pages.length,
            };
          }
        }
        await pause(250);
      }

      const err = new Error('CHROME_CDP_START_TIMEOUT: Dedicated Chrome profile did not expose CDP in time');
      err.code = 'CHROME_CDP_START_TIMEOUT';
      throw err;
    },

    async focusShopTab(entry, targetId) {
      const cdpUrl = `http://127.0.0.1:${entry.cdpPort}`;
      return focusTab(cdpUrl, targetId);
    },
  };
}

function sanitizeSafeErrorMessage(err) {
  const raw = err instanceof Error ? err.message : String(err || 'LOCAL_LAUNCHER_ERROR');
  return raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function toPublicJobView(job) {
  if (!job) return null;
  const out = {
    jobId: job.jobId,
    shopId: job.shopId,
    action: job.action,
    phase: job.phase,
    profileKey: job.profileKey,
    profileDir: job.profileDir,
    cdpPort: job.cdpPort,
    reusedExistingProfile: job.reusedExistingProfile,
    launchedNewProcess: job.launchedNewProcess,
    tabCount: job.tabCount,
    pollAttempt: job.pollAttempt,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    hostLabel: job.hostLabel,
    blockedReason: job.blockedReason ?? null,
    errorCode: job.errorCode ?? null,
    errorMessage: job.errorMessage ?? null,
    observedShopIdMasked: job.observedShopIdMasked ?? null,
    shopIdMasked: job.shopIdMasked ?? null,
    ordersCount: job.ordersCount ?? 0,
    pagesFetched: job.pagesFetched ?? 0,
    sellerReportedTotalCount: job.sellerReportedTotalCount ?? 0,
    ...(job.transport ? { transport: job.transport } : {}),
  };
  if (job.phase === 'SYNC_READY' && job.commitPayload) {
    out.commitPayload = job.commitPayload;
  }
  return out;
}

function resolveCatalogModeEndpoint(catalogMode, explicitEndpoint) {
  if (explicitEndpoint === TIKTOK_SELLER_CATALOG_LIST || catalogMode === 'products_list') {
    return TIKTOK_SELLER_CATALOG_LIST;
  }
  if (
    explicitEndpoint === undefined ||
    explicitEndpoint === null ||
    explicitEndpoint === '' ||
    explicitEndpoint === TIKTOK_SELLER_STOCK_SKU_LIST
  ) {
    if (catalogMode === undefined || catalogMode === null || catalogMode === '' || catalogMode === 'stock_sku_list') {
      return TIKTOK_SELLER_STOCK_SKU_LIST;
    }
  }
  const err = new Error('CATALOG_COLLECTOR_OPTIONS_INVALID');
  err.code = 'CATALOG_COLLECTOR_OPTIONS_INVALID';
  throw err;
}

function extractCatalogErrorCode(err) {
  const code = typeof err?.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(err.code) ? err.code : '';
  if (code) return code;
  const msg = typeof err?.message === 'string' ? err.message.trim() : '';
  const token = /^([A-Z][A-Z0-9_]{1,63})(?:\b|:)/.exec(msg)?.[1] || '';
  return token || 'CATALOG_SYNC_FAILED';
}

const DPAPI_UNPROTECT_PS_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  '$null = Add-Type -AssemblyName System.Security',
  '$ms = New-Object System.IO.MemoryStream',
  '$bytes = $null',
  '$result = $null',
  'try {',
  '  [Console]::OpenStandardInput().CopyTo($ms)',
  '  $bytes = $ms.ToArray()',
  "  if ($bytes.Length -eq 0) { throw 'DPAPI_EMPTY_INPUT' }",
  '  $result = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '  $out = [Console]::OpenStandardOutput()',
  '  $out.Write($result, 0, $result.Length)',
  '  $out.Flush()',
  '} finally {',
  '  if ($bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }',
  '  if ($result) { [Array]::Clear($result, 0, $result.Length) }',
  '  $ms.SetLength(0)',
  '  $ms.Dispose()',
  '}',
].join('; ');

export function isValidCatalogCollectorKey(candidate, bridgeSecretEnv = String(process.env.TIKTOK_BRIDGE_SECRET || '')) {
  return (
    typeof candidate === 'string' &&
    candidate.length >= 32 &&
    !/[\r\n\0]/.test(candidate) &&
    (!bridgeSecretEnv || candidate !== bridgeSecretEnv)
  );
}

/**
 * Decrypts a Windows DPAPI CurrentUser secret file strictly in memory via stdin/stdout pipes.
 * Never passes secrets on argv, never writes plaintext temp files, and zeros buffers in finally.
 */
export async function unprotectDpapiSecretFile(dpapiPath, { timeoutMs = 10000 } = {}) {
  if (process.platform !== 'win32') return '';
  if (typeof dpapiPath !== 'string' || !dpapiPath.trim()) return '';
  const resolved = path.resolve(dpapiPath.trim());
  if (!existsSync(resolved)) return '';
  if (lstatSync(resolved).isSymbolicLink()) {
    const err = new Error('DPAPI_SECRET_SYMLINK_FORBIDDEN');
    err.code = 'DPAPI_SECRET_SYMLINK_FORBIDDEN';
    throw err;
  }
  if (!statSync(resolved).isFile()) return '';

  const cipherBuf = readFileSync(resolved);
  if (cipherBuf.length === 0) return '';

  const psSystem = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';

  return await new Promise((resolve, reject) => {
    const child = spawn(
      psSystem,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', DPAPI_UNPROTECT_PS_SCRIPT],
      {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );
    const stdoutChunks = [];
    let stderr = '';
    let settled = false;

    const cleanupBuffers = () => {
      cipherBuf.fill(0);
      for (const chunk of stdoutChunks) {
        chunk.fill(0);
      }
      stdoutChunks.length = 0;
    };

    const finish = (err, value = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupBuffers();
      if (err) reject(err);
      else resolve(value);
    };

    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      const err = new Error('DPAPI_UNPROTECT_TIMEOUT');
      err.code = 'DPAPI_UNPROTECT_TIMEOUT';
      finish(err);
    }, timeoutMs);

    child.stdout?.on('data', (chunk) => {
      stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 512) stderr += String(chunk);
    });
    child.stdin?.on('error', () => {
      // Ignore EPIPE if PowerShell exited before consuming stdin.
    });
    child.on('error', (spawnErr) => {
      const err = new Error(`DPAPI_UNPROTECT_SPAWN_FAILED: ${sanitizeSafeErrorMessage(spawnErr)}`);
      err.code = 'DPAPI_UNPROTECT_SPAWN_FAILED';
      finish(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        const detail = sanitizeSafeErrorMessage(stderr.trim() || `exit_code=${code ?? 'unknown'}`);
        const err = new Error(`DPAPI_UNPROTECT_FAILED: ${detail}`);
        err.code = 'DPAPI_UNPROTECT_FAILED';
        finish(err);
        return;
      }
      let plaintextBuf = null;
      try {
        plaintextBuf = Buffer.concat(stdoutChunks);
        const secret = plaintextBuf.toString('utf8').replace(/[\r\n]+$/, '');
        finish(null, secret);
      } catch (decodeErr) {
        const err = new Error(`DPAPI_UNPROTECT_DECODE_FAILED: ${sanitizeSafeErrorMessage(decodeErr)}`);
        err.code = 'DPAPI_UNPROTECT_DECODE_FAILED';
        finish(err);
      } finally {
        if (plaintextBuf) plaintextBuf.fill(0);
      }
    });

    child.stdin?.end(cipherBuf);
  });
}

export function createTikTokLocalLauncher({
  host = DEFAULT_LAUNCHER_HOST,
  port = DEFAULT_LAUNCHER_PORT,
  profilesRoot = DEFAULT_PROFILES_ROOT,
  hostLabel = 'OWNER_LOCAL_CHROME_BRIDGE',
  allowedOrigins = DEFAULT_ALLOWED_ORIGINS,
  apiBaseUrl = process.env.OMIHUB_API_BASE_URL || DEFAULT_OMIHUB_API_BASE_URL,
  financeBridgeSecret = undefined,
  catalogCollectorKey = undefined,
  secretDpapiPath = undefined,
  noDefaultDpapi = false,
  dpapiDecryptFn = unprotectDpapiSecretFile,
  chromeController = null,
  probeTabState = probeSellerCenterTabState,
  observeTabOrders = observeExistingSellerCenterTabOrders,
  readCatalogEnvelope = readSellerCenterCatalogEnvelope,
  postCatalogEnvelope = postObservedCatalogEnvelope,
  readFinanceViaCdp = readSellerCenterFinanceViaCdp,
  readOrdersBounded = readSellerCenterOrdersBounded,
  readReturnsBounded = readSellerCenterReturnsBounded,
  readLogisticDetailsBounded = readSellerCenterLogisticDetailsBounded,
  readShippingLabelsBounded = readSellerCenterShippingLabelsBounded,
  pushStockUpdates = pushSellerCenterStockUpdates,
  buildAttestation = buildFreshSellerCenterAttestation,
  enableRemotePoller = false,
  enableAutoOrdersSync = false,
  enableAutoFinanceSync = false,
  pollIntervalMs = DEFAULT_REMOTE_POLL_INTERVAL_MS,
  catalogFetcher = undefined,
  financeFetcher = undefined,
  ordersFetcher = undefined,
  backoffScheduleMs = DEFAULT_WAIT_BACKOFF_MS,
  catalogRetryBackoffMs = DEFAULT_CATALOG_RETRY_BACKOFF_MS,
  catalogPageDelayMs = DEFAULT_CATALOG_PAGE_DELAY_MS,
  maxWaitMs = 300_000,
  maxAttempts = 80,
  commitPayloadTtlMs = DEFAULT_COMMIT_PAYLOAD_TTL_MS,
  commandCompleteRetryDelayMs = 1500,
  collectorRetryDelaysMs = undefined,
  sleepFn = pause,
} = {}) {
  const bindHost = validateLauncherBindHost(host);
  const numericPort = Number(port);
  if (!Number.isInteger(numericPort) || numericPort < 0 || numericPort > 65535 || numericPort === RESERVED_OWNER_CHROME_PORT) {
    const err = new Error(`LAUNCHER_PORT_INVALID: Port '${port}' is not allowed`);
    err.code = 'LAUNCHER_PORT_INVALID';
    throw err;
  }

  const bridgeSecretEnv = String(process.env.TIKTOK_BRIDGE_SECRET || '');
  const effectiveFinanceSecret = String(
    financeBridgeSecret !== undefined ? financeBridgeSecret || '' : bridgeSecretEnv
  ).trim();
  const envCollectorKey = String(
    process.env.OMIHUB_TIKTOK_CATALOG_BRIDGE_SECRET || process.env.TIKTOK_CATALOG_BRIDGE_SECRET || ''
  );

  let effectiveCollectorKey = '';
  let secretSource = 'none';
  let resolvedDpapiPath = '';

  if (catalogCollectorKey !== undefined) {
    const rawOptKey = String(catalogCollectorKey || '');
    if (isValidCatalogCollectorKey(rawOptKey, bridgeSecretEnv)) {
      effectiveCollectorKey = rawOptKey;
      secretSource = 'env';
    }
  } else if (envCollectorKey) {
    if (isValidCatalogCollectorKey(envCollectorKey, bridgeSecretEnv)) {
      effectiveCollectorKey = envCollectorKey;
      secretSource = 'env';
    }
  } else {
    const explicitDpapi = secretDpapiPath !== undefined ? String(secretDpapiPath ?? '').trim() : undefined;
    const envDpapi =
      process.env.OMIHUB_TIKTOK_CATALOG_SECRET_DPAPI_PATH !== undefined
        ? String(process.env.OMIHUB_TIKTOK_CATALOG_SECRET_DPAPI_PATH || '').trim()
        : undefined;
    resolvedDpapiPath =
      explicitDpapi !== undefined
        ? explicitDpapi
        : envDpapi !== undefined
          ? envDpapi
          : noDefaultDpapi
            ? ''
            : DEFAULT_CATALOG_SECRET_DPAPI_PATH;
  }

  let secretLoadPromise = null;
  async function ensureCollectorSecretLoaded() {
    if (effectiveCollectorKey || !resolvedDpapiPath) return;
    if (!secretLoadPromise) {
      secretLoadPromise = (async () => {
        if (!existsSync(resolvedDpapiPath)) return;
        try {
          const decrypted = await dpapiDecryptFn(resolvedDpapiPath);
          if (isValidCatalogCollectorKey(decrypted, bridgeSecretEnv)) {
            effectiveCollectorKey = decrypted;
            secretSource = 'dpapi';
          } else {
            effectiveCollectorKey = '';
            secretSource = 'none';
            process.stderr.write(
              '[omihub-tiktok-local-launcher] DPAPI collector secret rejected (must be >= 32 chars and distinct from TIKTOK_BRIDGE_SECRET).\n'
            );
          }
        } catch (dpapiErr) {
          effectiveCollectorKey = '';
          secretSource = 'none';
          process.stderr.write(
            `[omihub-tiktok-local-launcher] DPAPI collector secret load failed: ${sanitizeSafeErrorMessage(dpapiErr)}\n`
          );
        }
      })();
    }
    await secretLoadPromise;
  }

  const effectiveApiBaseUrl = String(apiBaseUrl || DEFAULT_OMIHUB_API_BASE_URL).trim();

  const registry = new PersistentProfileRegistry(profilesRoot, [
    RESERVED_OWNER_CHROME_PORT,
    numericPort > 0 ? numericPort : DEFAULT_LAUNCHER_PORT,
  ]);
  const controller = chromeController || createDefaultChromeController();
  const jobsByShopId = new Map();
  const catalogSyncInFlightByShopId = new Set();
  const pushStockInFlightByShopId = new Set();
  const catalogCheckpointByShopId = new Map();
  const lastAttestedByShopId = new Map();
  const preFetchedLabelOrderIds = new Set();
  const effectiveRemotePollerEnabled = enableRemotePoller === true;
  const effectivePollIntervalMs = Math.min(
    MAX_REMOTE_POLL_INTERVAL_MS,
    Math.max(MIN_REMOTE_POLL_INTERVAL_MS, Number.isFinite(Number(pollIntervalMs)) ? Math.trunc(Number(pollIntervalMs)) : DEFAULT_REMOTE_POLL_INTERVAL_MS)
  );
  let remotePollTimer = null;
  let remotePollInFlight = false;
  let launcherClosed = false;
  let lastRemotePollAt = null;
  let lastRemotePollOk = null;
  let lastRemotePollError = null;

  async function signAndPostCollectorInternal(pathname, payloadObj, customFetcher = null) {
    if (!effectiveCollectorKey) {
      const err = new Error('CATALOG_COLLECTOR_NOT_CONFIGURED');
      err.code = 'CATALOG_COLLECTOR_NOT_CONFIGURED';
      throw err;
    }
    const rawBody = JSON.stringify(payloadObj);
    const doFetch = customFetcher ?? catalogFetcher ?? fetch;
    const retrySchedule = Array.isArray(collectorRetryDelaysMs)
      ? collectorRetryDelaysMs
      : Number(commandCompleteRetryDelayMs) === 0
        ? [10, 20]
        : [250, 750];
    const maxRetryAttempts = 1 + retrySchedule.length;
    const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);
    let lastError = null;
    for (let attempt = 0; attempt < maxRetryAttempts; attempt++) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const nonce = randomBytes(16).toString('hex');
      const signature = createHmac('sha256', effectiveCollectorKey)
        .update(timestamp + '.' + nonce + '.' + rawBody, 'utf8')
        .digest('hex');
      try {
        const response = await doFetch(effectiveApiBaseUrl + pathname, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(20000),
          headers: {
            'Content-Type': 'application/json',
            'X-OmiHub-Bridge-Timestamp': timestamp,
            'X-OmiHub-Bridge-Nonce': nonce,
            'X-OmiHub-Bridge-Signature': signature,
          },
          body: rawBody,
        });
        const json = await response.json().catch(() => ({}));
        const result = { ok: Boolean(response.ok && json?.success !== false), status: response.status, json };
        if (result.ok || !RETRYABLE_HTTP_STATUSES.has(response.status) || attempt >= maxRetryAttempts - 1) {
          return result;
        }
        const retryAfterSec = Number(response.headers?.get?.('retry-after') || 0);
        const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(5000, Math.round(retryAfterSec * 1000))
          : Math.max(0, Number(retrySchedule[attempt]) || 250);
        if (waitMs > 0) await sleepFn(waitMs);
      } catch (err) {
        lastError = err;
        if (attempt >= maxRetryAttempts - 1) {
          throw err;
        }
        const waitMs = Math.max(0, Number(retrySchedule[attempt]) || 250);
        if (waitMs > 0) await sleepFn(waitMs);
      }
    }
    throw lastError || new Error('COLLECTOR_POST_FAILED');
  }

  async function postFinanceBatchToCore({ shopId, commandId, financeResult }) {
    const res = await signAndPostCollectorInternal(
      '/api/internal/tiktok-bridge/finance-batch',
      {
        shopId,
        commandId,
        statementVersion: financeResult?.statementVersion ?? null,
        parsedTransactions: Array.isArray(financeResult?.parsedTransactions) ? financeResult.parsedTransactions : [],
        pendingEstimates: Array.isArray(financeResult?.pendingEstimates) ? financeResult.pendingEstimates : [],
        buyerObservations: Array.isArray(financeResult?.buyerObservations) ? financeResult.buyerObservations : [],
        unsettledOrderSns: Array.isArray(financeResult?.unsettledOrderSns) ? financeResult.unsettledOrderSns : [],
      },
      financeFetcher ?? catalogFetcher ?? fetch
    );
    if (!res.ok) {
      const err = new Error(res.json?.error?.message || `CORE_FINANCE_BATCH_FAILED_${res.status}`);
      err.code = res.json?.error?.code || `HTTP_${res.status || 502}`;
      err.httpStatus = res.status;
      throw err;
    }
    return res.json?.data || {};
  }

  async function postOrdersBatchToCore({
    shopId,
    commandId,
    rawPage,
    sellerCenterEndpointAttestation,
    rawSellerCenterLogisticDetails = [],
    startOffset = undefined,
    mode = undefined,
  }) {
    const res = await signAndPostCollectorInternal(
      '/api/internal/tiktok-bridge/orders-batch',
      {
        shopId,
        commandId,
        providerLabel: TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
        rawPage,
        sellerCenterEndpointAttestation,
        ...(Number.isInteger(startOffset) && startOffset >= 0 ? { startOffset } : {}),
        ...(typeof mode === 'string' && mode ? { mode } : {}),
        ...(Array.isArray(rawSellerCenterLogisticDetails) && rawSellerCenterLogisticDetails.length > 0
          ? { rawSellerCenterLogisticDetails }
          : {}),
      },
      ordersFetcher ?? catalogFetcher ?? fetch
    );
    if (!res.ok) {
      const err = new Error(res.json?.error?.message || `CORE_ORDERS_BATCH_FAILED_${res.status}`);
      err.code = res.json?.error?.code || `HTTP_${res.status || 502}`;
      err.httpStatus = res.status;
      throw err;
    }
    return res.json?.data || {};
  }

  async function postReturnsBatchToCore({ shopId, commandId = undefined, records = [] }) {
    const res = await signAndPostCollectorInternal(
      '/api/internal/tiktok-bridge/returns-batch',
      {
        shopId,
        ...(typeof commandId === 'string' && commandId.trim() ? { commandId: commandId.trim() } : {}),
        records,
      },
      ordersFetcher ?? catalogFetcher ?? fetch
    );
    if (!res.ok) {
      const err = new Error(res.json?.error?.message || `CORE_RETURNS_BATCH_FAILED_${res.status}`);
      err.code = res.json?.error?.code || `HTTP_${res.status || 502}`;
      err.httpStatus = res.status;
      throw err;
    }
    return res.json?.data || {};
  }

  async function reportCommandCompletion(payloadObj) {
    const retryWaitMs = Math.max(0, Math.min(1500, Number(commandCompleteRetryDelayMs) || 0));
    const maxCompletionAttempts = retryWaitMs > 0 ? 3 : 2;
    let lastRes = null;
    for (let attempt = 0; attempt < maxCompletionAttempts; attempt++) {
      try {
        lastRes = await signAndPostCollectorInternal('/api/internal/tiktok-bridge/commands/complete', payloadObj);
        if (lastRes?.ok) {
          return lastRes;
        }
      } catch (err) {
        lastRes = { ok: false, status: 0, json: { error: { code: extractCatalogErrorCode(err), message: sanitizeSafeErrorMessage(err) } } };
      }
      if (attempt < maxCompletionAttempts - 1 && retryWaitMs > 0) {
        await sleepFn(retryWaitMs);
      }
    }
    const errCode = lastRes?.json?.error?.code || (lastRes?.status ? `HTTP_${lastRes.status}` : 'COMMAND_COMPLETE_FAILED');
    lastRemotePollOk = false;
    lastRemotePollError = String(errCode).slice(0, 64);
    console.warn(`[omihub-tiktok-local-launcher] failed to report remote command completion (${errCode}).`);
    return lastRes;
  }

  async function executeCatalogSyncLoop(cleanShopId, opts) {
    const {
      expectedRevision,
      restartFlag,
      startPage,
      pageSize,
      maxPages,
      timeoutMs,
      targetEndpoint,
      tabId,
      priorCheckpoint = null,
    } = opts;
    const entry = registry.getEntry(cleanShopId);
    if (!entry || !Number.isInteger(entry.cdpPort)) {
      return {
        ok: false,
        httpStatus: 409,
        code: 'CATALOG_SESSION_TAB_REQUIRED',
        message: `No dedicated Chrome session registered for shop '${cleanShopId}'. Connect Seller Center first.`,
        extraData: { degraded: true, code: 'CATALOG_SESSION_TAB_REQUIRED', pagesSynced: 0, variantsSynced: 0, checkpoint: priorCheckpoint },
      };
    }

    const cdpUrl = `http://127.0.0.1:${entry.cdpPort}`;
    const retryBackoff =
      Array.isArray(catalogRetryBackoffMs) && catalogRetryBackoffMs.length > 0
        ? catalogRetryBackoffMs.slice(0, 5)
        : DEFAULT_CATALOG_RETRY_BACKOFF_MS;
    const maxTotalRetries = 6;

    if (catalogSyncInFlightByShopId.has(cleanShopId) || pushStockInFlightByShopId.has(cleanShopId)) {
      return {
        ok: false,
        httpStatus: 409,
        code: 'SHOP_COMMAND_IN_FLIGHT',
        message: `Another catalog sync or stock push is already running for shop '${cleanShopId}'.`,
        extraData: { degraded: true, code: 'SHOP_COMMAND_IN_FLIGHT', pagesSynced: 0, variantsSynced: 0, checkpoint: priorCheckpoint },
      };
    }

    catalogSyncInFlightByShopId.add(cleanShopId);
    const pages = [];
    let totalVariants = 0;
    let totalChanged = 0;
    let totalSkipped = 0;
    let totalAutoActivated = 0;
    let totalRetries = 0;
    let currentRevision = expectedRevision;
    let currentPage = startPage;
    let currentRestart = restartFlag;
    let lastSaved = null;

    try {
      for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
        let pageRetries = 0;
        let cachedEnvelope = null;
        let saved = null;

        for (let attempt = 0; attempt <= retryBackoff.length; attempt++) {
          try {
            if (!cachedEnvelope || Date.now() - Number(cachedEnvelope.observedAt || 0) > 60_000) {
              cachedEnvelope = await readCatalogEnvelope({
                cdpUrl,
                shopId: cleanShopId,
                expectedPage: currentPage,
                expectedRevision: currentRevision,
                restart: currentRestart,
                pageSize,
                endpoint: targetEndpoint,
                ...(tabId ? { tabId } : {}),
                timeoutMs,
              });
            }
            saved = await postCatalogEnvelope(cachedEnvelope, {
              apiBaseUrl: effectiveApiBaseUrl,
              collectorKey: effectiveCollectorKey,
              ...(catalogFetcher ? { fetcher: catalogFetcher } : {}),
            });
            break;
          } catch (err) {
            const errCode = extractCatalogErrorCode(err);

            if (REMOTE_COMMAND_REAUTH_ERROR_CODES.has(errCode)) {
              return {
                ok: false,
                httpStatus: 401,
                code: 'REAUTH_REQUIRED',
                message: 'Phiên đăng nhập TikTok Seller Center đã hết hạn hoặc bị từ chối (401/403). Vui lòng đăng nhập lại.',
                extraData: {
                  reauthRequired: true,
                  code: 'REAUTH_REQUIRED',
                  providerErrorCode: errCode,
                  pagesSynced: pages.length,
                  variantsSynced: totalVariants,
                  retriesUsed: totalRetries,
                  checkpoint: catalogCheckpointByShopId.get(cleanShopId) ?? priorCheckpoint,
                },
              };
            }

            if (
              CATALOG_RETRYABLE_ERROR_CODES.has(errCode) &&
              attempt < retryBackoff.length &&
              totalRetries < maxTotalRetries
            ) {
              const waitMs = Math.max(0, Number(retryBackoff[attempt]) || 0);
              pageRetries++;
              totalRetries++;
              if (errCode !== 'CATALOG_CORE_UNAVAILABLE') {
                cachedEnvelope = null;
              }
              if (waitMs > 0) {
                await sleepFn(waitMs);
              }
              continue;
            }

            const checkpointSnapshot = catalogCheckpointByShopId.get(cleanShopId) ?? priorCheckpoint;
            const statusMap = {
              CATALOG_RATE_LIMITED: [429, 'TikTok Seller Center giới hạn tần suất (429). Đã tạm dừng sau các lần thử lại có giới hạn.', { degraded: true }],
              CATALOG_ENDPOINT_TIMEOUT: [504, 'Quá thời gian phản hồi từ TikTok Seller Center khi đọc danh mục.', { degraded: true }],
              CDP_COMMAND_TIMEOUT: [504, 'Quá thời gian phản hồi từ TikTok Seller Center khi đọc danh mục.', { degraded: true }],
              CATALOG_COLLECTOR_SELLER_UNVERIFIED: [403, 'Phiên Seller Center hiện tại không khớp với gian hàng đã chọn.', { reauthRequired: true }],
              SHOP_IDENTITY_MISMATCH: [403, 'Phiên Seller Center hiện tại không khớp với gian hàng đã chọn.', { reauthRequired: true }],
              CATALOG_CHECKPOINT_CONFLICT: [409, 'Checkpoint danh mục đã thay đổi trên OmiHub Core. Vui lòng tải lại tiến độ trước khi đồng bộ tiếp.', {}],
              CATALOG_SESSION_TAB_REQUIRED: [409, sanitizeSafeErrorMessage(err), { degraded: true }],
              CATALOG_SESSION_TAB_AMBIGUOUS: [409, sanitizeSafeErrorMessage(err), { degraded: true }],
              CATALOG_SESSION_ORIGIN_MISMATCH: [409, sanitizeSafeErrorMessage(err), { degraded: true }],
              CATALOG_COLLECTOR_NOT_CONFIGURED: [503, 'Dedicated TikTok catalog collector key is not configured.', { configRequired: true, collectorConfigured: false }],
            };
            const mapped = statusMap[errCode];
            const mappedCode = errCode === 'CDP_COMMAND_TIMEOUT'
              ? 'CATALOG_ENDPOINT_TIMEOUT'
              : errCode === 'CATALOG_COLLECTOR_SELLER_UNVERIFIED'
                ? 'SHOP_IDENTITY_MISMATCH'
                : errCode;
            return {
              ok: false,
              httpStatus: mapped ? mapped[0] : 502,
              code: mappedCode,
              message: mapped ? mapped[1] : sanitizeSafeErrorMessage(err),
              extraData: {
                ...(mapped ? mapped[2] : { degraded: true }),
                code: mappedCode,
                ...(mappedCode === 'CATALOG_COLLECTOR_NOT_CONFIGURED'
                  ? {}
                  : { pagesSynced: pages.length, variantsSynced: totalVariants, retriesUsed: totalRetries, checkpoint: checkpointSnapshot }),
              },
            };
          }
        }

        const pageVariantCount = Number(saved?.variantCount ?? 0);
        const pageChanged = Number.isFinite(Number(saved?.changedCount))
          ? Math.max(0, Math.trunc(Number(saved.changedCount)))
          : (saved?.replayed ? 0 : pageVariantCount);
        const pageSkipped = Number.isFinite(Number(saved?.skippedCount))
          ? Math.max(0, Math.trunc(Number(saved.skippedCount)))
          : Math.max(0, pageVariantCount - pageChanged);
        const pageAutoActivated = Number(saved?.autoActivated?.activatedCount ?? 0);
        totalVariants += pageVariantCount;
        totalChanged += pageChanged;
        totalSkipped += pageSkipped;
        totalAutoActivated += pageAutoActivated;
        currentRevision = Number(saved.revision);
        currentRestart = false;
        lastSaved = saved;

        pages.push({
          page: currentPage,
          revision: saved.revision,
          nextCursor: saved.nextCursor ?? null,
          completed: Boolean(saved.completed),
          variantCount: pageVariantCount,
          changedCount: pageChanged,
          skippedCount: pageSkipped,
          autoActivatedCount: pageAutoActivated,
          retries: pageRetries,
        });

        catalogCheckpointByShopId.set(cleanShopId, {
          shopId: cleanShopId,
          channel: 'tiktok',
          endpoint: targetEndpoint,
          revision: saved.revision,
          nextCursor: saved.nextCursor ?? null,
          completed: Boolean(saved.completed),
          pagesSynced: pages.length,
          variantsSynced: totalVariants,
          changedCount: totalChanged,
          skippedCount: totalSkipped,
          updatedAt: Date.now(),
        });

        if (saved.completed === true || !saved.nextCursor) {
          break;
        }
        const nextPageNum = Number(saved.nextCursor);
        if (!Number.isSafeInteger(nextPageNum) || nextPageNum <= currentPage) {
          break;
        }
        currentPage = nextPageNum;
        if (pageIdx < maxPages - 1 && Number(catalogPageDelayMs) > 0) {
          await sleepFn(Number(catalogPageDelayMs));
        }
      }

      const finalCheckpoint = catalogCheckpointByShopId.get(cleanShopId) ?? priorCheckpoint;
      return {
        ok: true,
        data: {
          status: lastSaved?.completed ? 'COMPLETED' : 'PAGE_SYNCED',
          shopId: cleanShopId,
          channel: 'tiktok',
          endpoint: targetEndpoint,
          transport: 'ENDPOINT_FIRST',
          revision: lastSaved?.revision ?? expectedRevision,
          nextCursor: lastSaved?.nextCursor ?? null,
          completed: Boolean(lastSaved?.completed),
          pagesSynced: pages.length,
          variantCount: totalVariants,
          variantsSynced: totalVariants,
          changedCount: totalChanged,
          skippedCount: totalSkipped,
          autoActivatedCount: totalAutoActivated,
          retriesUsed: totalRetries,
          pages,
          checkpoint: finalCheckpoint,
          syncedAt: Date.now(),
        },
      };
    } finally {
      catalogSyncInFlightByShopId.delete(cleanShopId);
    }
  }

  async function executePushStockForShop(cleanShopId, updates, opts = {}) {
    if (catalogSyncInFlightByShopId.has(cleanShopId) || pushStockInFlightByShopId.has(cleanShopId)) {
      const err = new Error(`Catalog or stock push already in flight for shop '${cleanShopId}'.`);
      err.code = 'SHOP_COMMAND_IN_FLIGHT';
      err.httpStatus = 409;
      throw err;
    }
    const entry = registry.getEntry(cleanShopId);
    if (!entry || !Number.isInteger(entry.cdpPort)) {
      const err = new Error(`No dedicated Chrome session registered for shop '${cleanShopId}'.`);
      err.code = 'CATALOG_SESSION_TAB_REQUIRED';
      err.httpStatus = 409;
      throw err;
    }
    const cdpUrl = `http://127.0.0.1:${entry.cdpPort}`;
    pushStockInFlightByShopId.add(cleanShopId);
    try {
      return await pushStockUpdates({
        cdpUrl,
        shopId: cleanShopId,
        updates,
        ...(opts.tabId ? { tabId: opts.tabId } : {}),
        ...(opts.delayMs !== undefined ? { delayMs: opts.delayMs } : {}),
        ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      });
    } finally {
      pushStockInFlightByShopId.delete(cleanShopId);
    }
  }

  async function executeFetchLabelsForShop(cleanShopId, cleanOrderSns, opts = {}) {
    await ensureCollectorSecretLoaded().catch(() => {});
    const entry = registry.getEntry(cleanShopId);
    const explicitCdpUrl = opts.cdpUrl || null;
    let cdpUrl = explicitCdpUrl;
    if (!cdpUrl) {
      const port = Number.isInteger(entry?.cdpPort) ? entry.cdpPort : DEFAULT_BASE_CDP_PORT;
      cdpUrl = validateLoopbackCdpUrl(`http://127.0.0.1:${port}`);
    }
    const labelRead = await readShippingLabelsBounded({
      cdpUrl,
      shopId: cleanShopId,
      orderIds: cleanOrderSns,
      maxOrders: 20,
      ...(opts.tabId ? { tabId: String(opts.tabId) } : {}),
    });
    const results = Array.isArray(labelRead?.results) ? labelRead.results : [];
    const validLabels = results.filter((r) => r && r.ok && typeof r.pdfBase64 === 'string' && r.pdfBase64);
    let cachedCount = 0;
    let coreError = null;
    if (validLabels.length > 0 && effectiveCollectorKey) {
      try {
        const coreRes = await signAndPostCollectorInternal('/api/internal/tiktok-bridge/labels-batch', {
          shopId: cleanShopId,
          labels: validLabels.map((l) => ({ orderSn: l.orderSn, pdfBase64: l.pdfBase64 })),
        });
        if (coreRes?.ok) {
          cachedCount = Number(coreRes.json?.data?.savedCount ?? 0);
        } else {
          coreError = coreRes?.json?.error?.code || `HTTP_${coreRes?.status || 502}`;
        }
      } catch (err) {
        coreError = sanitizeSafeErrorMessage(err);
      }
    }
    return {
      shopId: cleanShopId,
      requestedCount: cleanOrderSns.length,
      fetchedCount: validLabels.length,
      cachedCount,
      coreError,
      results,
    };
  }

  async function runSingleRemoteCommand(entry, cmd, serverCheckpoint) {
    const shopId = entry.shopId;
    const isBackgroundAuto = cmd.requestedFrom === 'auto_poller';
    const ensureOpenTab = async () => {
      const tabSession = await controller.ensureShopChromeTab(entry, { backgroundOnly: isBackgroundAuto });
      return tabSession;
    };

    try {
      if (cmd.type === 'VERIFY_SESSION') {
        const tabSession = await ensureOpenTab();
        const att = await buildAttestation({ cdpUrl: tabSession.cdpUrl, shopId, tabId: tabSession.targetId });
        if (att.verified && att.attestation) {
          registry.recordVerified(shopId, att.maskedAccountIdentity);
          lastAttestedByShopId.set(shopId, Date.now());
          await reportCommandCompletion({
            shopId,
            commandId: cmd.id,
            status: 'COMPLETED',
            hostLabel,
            sellerCenterEndpointAttestation: att.attestation,
            result: { message: 'Đã xác minh lại phiên Seller Center trên máy tính.' },
          });
          return;
        }
        if (!isBackgroundAuto) {
          await controller.focusShopTab?.(entry, tabSession.targetId).catch(() => {});
        }
        await reportCommandCompletion({
          shopId,
          commandId: cmd.id,
          status: 'REAUTH_REQUIRED',
          hostLabel,
          errorCode: att.reason || 'REAUTH_REQUIRED',
          errorMessage: 'Phiên Seller Center trên Chrome máy tính chưa đăng nhập hoặc cần CAPTCHA.',
          result: { errorCode: att.reason || 'REAUTH_REQUIRED' },
        });
        return;
      }

      if (cmd.type === 'SYNC_CATALOG') {
        const tabSession = await ensureOpenTab();
        const hasServerCheckpoint = Boolean(serverCheckpoint && Number.isSafeInteger(serverCheckpoint.revision));
        const expectedRevision = hasServerCheckpoint ? serverCheckpoint.revision : 0;
        const restartFlag = hasServerCheckpoint ? Boolean(serverCheckpoint.completed) : false;
        const startPage = restartFlag || !hasServerCheckpoint ? 1 : Math.max(1, Number(serverCheckpoint.nextCursor ?? 1) || 1);
        const maxPages = Math.min(10, Math.max(1, Number(cmd.maxPages || 10)));

        const syncOut = await executeCatalogSyncLoop(shopId, {
          expectedRevision,
          restartFlag,
          startPage,
          pageSize: 50,
          maxPages,
          timeoutMs: 25000,
          targetEndpoint: TIKTOK_SELLER_STOCK_SKU_LIST,
          tabId: tabSession.targetId,
          priorCheckpoint: serverCheckpoint ?? null,
        });

        if (syncOut.ok) {
          const d = syncOut.data;
          const freshAtt = await buildAttestation({ cdpUrl: tabSession.cdpUrl, shopId, tabId: tabSession.targetId }).catch(() => null);
          if (freshAtt?.verified) {
            registry.recordVerified(shopId, freshAtt.maskedAccountIdentity);
            lastAttestedByShopId.set(shopId, Date.now());
          }
          await reportCommandCompletion({
            shopId,
            commandId: cmd.id,
            status: 'COMPLETED',
            hostLabel,
            ...(freshAtt?.verified && freshAtt.attestation ? { sellerCenterEndpointAttestation: freshAtt.attestation } : {}),
            result: {
              pagesSynced: d.pagesSynced,
              variantsSynced: d.variantsSynced,
              changedCount: d.changedCount || 0,
              skippedCount: d.skippedCount || 0,
              autoActivatedCount: d.autoActivatedCount || 0,
              completed: d.completed,
              revision: d.revision,
              message: `Đồng bộ xong ${d.variantsSynced} biến thể (cập nhật ${d.changedCount || 0}, bỏ qua ${d.skippedCount || 0}, tự khớp ${d.autoActivatedCount || 0} SKU).`,
            },
          });
          return;
        }

        const terminalStatus =
          syncOut.code === 'REAUTH_REQUIRED' || syncOut.code === 'CAPTCHA_REQUIRED' ? 'REAUTH_REQUIRED' : 'FAILED';
        if (terminalStatus === 'REAUTH_REQUIRED' && !isBackgroundAuto) {
          await controller.focusShopTab?.(entry, tabSession.targetId).catch(() => {});
        }
        await reportCommandCompletion({
          shopId,
          commandId: cmd.id,
          status: terminalStatus,
          hostLabel,
          errorCode: syncOut.code,
          errorMessage: syncOut.message,
          result: {
            pagesSynced: syncOut.extraData?.pagesSynced ?? 0,
            variantsSynced: syncOut.extraData?.variantsSynced ?? 0,
            errorCode: syncOut.code,
            message: syncOut.message,
          },
        });
        return;
      }

      if (cmd.type === 'PUSH_STOCK') {
        const tabSession = await ensureOpenTab();
        const pushRes = await executePushStockForShop(shopId, cmd.items || [], {
          tabId: tabSession.targetId,
          delayMs: 350,
          timeoutMs: 25000,
        });
        const freshAtt = await buildAttestation({ cdpUrl: tabSession.cdpUrl, shopId, tabId: tabSession.targetId }).catch(() => null);
        if (freshAtt?.verified) {
          registry.recordVerified(shopId, freshAtt.maskedAccountIdentity);
          lastAttestedByShopId.set(shopId, Date.now());
        }
        const allFailed = pushRes.pushedCount === 0 && pushRes.skippedUnchangedCount === 0 && pushRes.failedCount > 0;
        await reportCommandCompletion({
          shopId,
          commandId: cmd.id,
          status: allFailed ? 'FAILED' : 'COMPLETED',
          hostLabel,
          ...(freshAtt?.verified && freshAtt.attestation && !allFailed
            ? { sellerCenterEndpointAttestation: freshAtt.attestation }
            : {}),
          ...(allFailed ? { errorCode: 'STOCK_PUSH_ALL_FAILED', errorMessage: 'Không đẩy được tồn kho SKU nào lên Seller Center.' } : {}),
          result: {
            targetCount: (cmd.items || []).length,
            pushedCount: pushRes.pushedCount,
            skippedUnchangedCount: pushRes.skippedUnchangedCount,
            failedCount: pushRes.failedCount,
            details: pushRes.details,
            message: `Đẩy tồn TikTok xong: ${pushRes.pushedCount} cập nhật, ${pushRes.skippedUnchangedCount} đã khớp sẵn, ${pushRes.failedCount} lỗi.`,
          },
        });
        return;
      }

      if (cmd.type === 'SYNC_FINANCE') {
        const tabSession = await ensureOpenTab();
        const rawLimit = Number(cmd.limit || 20);
        const financeLimit = Math.min(50, Math.max(1, Number.isInteger(rawLimit) ? rawLimit : 20));
        const targetOrderSns = Array.isArray(cmd.targetOrderSns) ? cmd.targetOrderSns : [];
        const isTargetedFinance = cmd.mode === 'TARGETED' || targetOrderSns.length > 0;
        let financeResult;
        try {
          financeResult = await readFinanceViaCdp({
            cdpUrl: tabSession.cdpUrl,
            shopId,
            limit: financeLimit,
            includeUnsettled: true,
            includeBuyerOrders: !isTargetedFinance,
            ...(targetOrderSns.length > 0 ? { targetOrderSns } : {}),
            ...(tabSession.targetId ? { tabId: tabSession.targetId } : {}),
          });
        } catch (finErr) {
          const finCode = extractCatalogErrorCode(finErr);
          if (!isBackgroundAuto && (finCode === 'REAUTH_REQUIRED' || finCode === 'CAPTCHA_REQUIRED' || finCode === 'CATALOG_SESSION_REAUTH_REQUIRED')) {
            await controller.focusShopTab?.(entry, tabSession.targetId).catch(() => {});
          }
          throw finErr;
        }
        const postData = await postFinanceBatchToCore({
          shopId,
          commandId: cmd.id,
          financeResult,
        });
        const freshAtt = await buildAttestation({ cdpUrl: tabSession.cdpUrl, shopId, tabId: tabSession.targetId }).catch(() => null);
        if (freshAtt?.verified) {
          registry.recordVerified(shopId, freshAtt.maskedAccountIdentity);
          lastAttestedByShopId.set(shopId, Date.now());
        }
        const syncedCount = Number(postData.syncedCount ?? 0);
        const replayedCount = Number(postData.replayedCount ?? 0);
        const estimatedSyncedCount = Number(postData.estimatedSyncedCount ?? 0);
        const observationCount = Number(postData.observationCount ?? 0);
        const settledCount = Number(financeResult?.settledCount ?? 0);
        const scannedRecords = Number(financeResult?.scannedRecords ?? 0);
        const unsettledSkippedCount = Number(financeResult?.unsettledSkippedCount ?? 0);
        const pendingEstimatesCount = Number(financeResult?.pendingEstimatesCount ?? 0);
        const skippedMissingOrderCount = Number(postData.skippedMissingOrderCount ?? 0);
        const unsettledLookupCount = Array.isArray(financeResult?.unsettledOrderSns) ? financeResult.unsettledOrderSns.length : 0;
        await reportCommandCompletion({
          shopId,
          commandId: cmd.id,
          status: 'COMPLETED',
          hostLabel,
          ...(freshAtt?.verified && freshAtt.attestation ? { sellerCenterEndpointAttestation: freshAtt.attestation } : {}),
          result: {
            syncedCount,
            replayedCount,
            estimatedSyncedCount,
            observationCount,
            settledCount,
            scannedRecords,
            unsettledSkippedCount,
            unsettledLookupCount,
            pendingEstimatesCount,
            skippedMissingOrderCount,
            message: `TikTok tài chính (${isTargetedFinance ? 'đối soát thiếu' : 'gần đây'}): ${syncedCount} quyết toán mới, ${estimatedSyncedCount} ước tính, ${replayedCount} đã khớp, ${settledCount} đơn đã quyết toán.`,
          },
        });
        return;
      }

      if (cmd.type === 'SYNC_ORDERS') {
        const tabSession = await ensureOpenTab();
        const isBackfill = cmd.mode === 'BACKFILL';
        const startOffset = Number.isInteger(Number(cmd.startOffset)) && Number(cmd.startOffset) >= 0 ? Math.trunc(Number(cmd.startOffset)) : 0;
        const maxPages = Math.min(5, Math.max(1, Number(cmd.maxPages || 2)));
        const maxOrders = Math.min(100, Math.max(1, Number(cmd.limit || 20)));
        let batch;
        try {
          batch = await readOrdersBounded({
            cdpUrl: tabSession.cdpUrl,
            expectedShopId: shopId,
            maxPages,
            maxOrders,
            pageDelayMs: 800,
            startOffset,
            ...(tabSession.targetId ? { tabId: tabSession.targetId } : {}),
          });
        } catch (ordErr) {
          const ordErrCode = extractCatalogErrorCode(ordErr);
          if (!isBackgroundAuto && REMOTE_COMMAND_REAUTH_ERROR_CODES.has(ordErrCode)) {
            await controller.focusShopTab?.(entry, tabSession.targetId).catch(() => {});
          }
          throw ordErr;
        }
        const orders = Array.isArray(batch?.orders) ? batch.orders : [];
        const identity = batch?.identity || { sellerId: shopId, region: 'VN', shopName: null, isVisible: true };
        const reportedTotal = Number.isFinite(Number(batch?.sellerReportedTotalCount))
          ? Number(batch.sellerReportedTotalCount)
          : orders.length;
        const fullRawPage = {
          source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
          sellerId: identity.sellerId || shopId,
          endpoint: TIKTOK_SELLER_ORDER_LIST,
          totalCount: reportedTotal,
          pageCount: orders.length,
          hasMore: Boolean(batch?.hasMore),
          nextCursorToken: null,
          orders,
        };

        const activeOrderIds = [];
        const seenActiveOrderIds = new Set();
        const requestedOrderSns = Array.isArray(cmd.orderSns) ? cmd.orderSns : [];
        for (const rawSn of requestedOrderSns) {
          const cleanSn = String(rawSn || '').trim();
          if (!cleanSn || seenActiveOrderIds.has(cleanSn)) continue;
          seenActiveOrderIds.add(cleanSn);
          activeOrderIds.push(cleanSn);
          if (activeOrderIds.length >= 5) break;
        }
        if (!isBackfill && activeOrderIds.length < 5) {
          for (const o of orders) {
            const oid = String(o?.orderId || '').trim();
            if (!oid || seenActiveOrderIds.has(oid)) continue;
            const oms = resolveVerifiedSellerCenterOmsStatus(o);
            if (!oms || oms.verified !== true) continue;
            const omsUpper = String(oms.omsStatus || '').toUpperCase();
            if (!['COMPLETED', 'DELIVERED', 'CANCELLED', 'CANCELED', 'RETURNED', 'REFUNDED'].includes(omsUpper)) {
              seenActiveOrderIds.add(oid);
              activeOrderIds.push(oid);
              if (activeOrderIds.length >= 5) break;
            }
          }
        }
        let rawSellerCenterLogisticDetails = [];
        if (activeOrderIds.length > 0) {
          try {
            const logRes = await readLogisticDetailsBounded({
              cdpUrl: tabSession.cdpUrl,
              orderIds: activeOrderIds,
              shopIdHint: shopId,
              maxOrders: 5,
              delayMs: 600,
              ...(tabSession.targetId ? { tabId: tabSession.targetId } : {}),
            });
            rawSellerCenterLogisticDetails = Array.isArray(logRes?.details)
              ? logRes.details.filter((d) => d && d.observed && d.payload)
              : [];
          } catch (logErr) {
            const logErrCode = extractCatalogErrorCode(logErr);
            if (!isBackgroundAuto && REMOTE_COMMAND_REAUTH_ERROR_CODES.has(logErrCode)) {
              await controller.focusShopTab?.(entry, tabSession.targetId).catch(() => {});
              throw logErr;
            }
            // Non-fatal transient detail lookup error: orders still ingest cleanly
          }
        }

        const chunkCap = Math.max(1, Math.min(50, Number(SELLER_CENTER_SYNC_BATCH_CAP) || 50));
        const orderChunks = [];
        if (orders.length === 0) {
          orderChunks.push([]);
        } else {
          for (let i = 0; i < orders.length; i += chunkCap) {
            orderChunks.push(orders.slice(i, i + chunkCap));
          }
        }

        let syncedOrdersCount = 0;
        let skippedUnchangedCount = 0;
        let verifiedOrdersCount = 0;
        let blockedOrdersCount = 0;
        let timelinesRefreshedCount = 0;
        let timelinesUpdatedCount = 0;

        for (let chunkIdx = 0; chunkIdx < orderChunks.length; chunkIdx++) {
          const chunk = orderChunks[chunkIdx];
          const isLastChunk = chunkIdx === orderChunks.length - 1;
          const chunkStartOffset = startOffset + chunkIdx * chunkCap;
          const chunkRawPage = {
            source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
            sellerId: fullRawPage.sellerId,
            endpoint: TIKTOK_SELLER_ORDER_LIST,
            totalCount: reportedTotal,
            pageCount: chunk.length,
            hasMore: isLastChunk ? Boolean(batch?.hasMore) : true,
            nextCursorToken: null,
            orders: chunk,
          };
          const chunkAttestation = buildSellerCenterEndpointAttestation({
            identity,
            page: chunkRawPage,
            verifiedAtEpochMs: Date.now(),
            nonce: randomBytes(16).toString('hex'),
          });
          const postData = await postOrdersBatchToCore({
            shopId,
            commandId: cmd.id,
            rawPage: chunkRawPage,
            sellerCenterEndpointAttestation: chunkAttestation,
            rawSellerCenterLogisticDetails: chunkIdx === 0 ? rawSellerCenterLogisticDetails : [],
            startOffset: chunkStartOffset,
            mode: isBackfill ? 'BACKFILL' : 'HEAD',
          });
          registry.recordVerified(shopId, chunkAttestation.maskedAccountIdentity);
          lastAttestedByShopId.set(shopId, Date.now());
          syncedOrdersCount += Number(postData.syncedOrdersCount ?? 0);
          skippedUnchangedCount += Number(postData.skippedUnchangedCount ?? 0);
          verifiedOrdersCount += Number(postData.verifiedOrdersCount ?? chunk.length);
          blockedOrdersCount += Number(postData.blockedOrdersCount ?? 0);
          timelinesRefreshedCount += Number(postData.timelinesRefreshedCount ?? 0);
          timelinesUpdatedCount += Number(postData.timelinesUpdatedCount ?? 0);
        }

        // Best-effort pre-cache official Seller Center A6 PDFs for pre-TTS PROCESSED orders (head sync only)
        if (!isBackfill && effectiveCollectorKey && typeof readShippingLabelsBounded === 'function') {
          try {
            const labelCandidates = [];
            const fulfillUnitIdsByOrderId = {};
            for (const o of orders) {
              const oid = String(o?.orderId || '').trim();
              if (!oid || preFetchedLabelOrderIds.has(oid)) continue;
              const oms = resolveVerifiedSellerCenterOmsStatus(o);
              if (!oms || oms.verified !== true || oms.omsStatus !== 'PROCESSED') continue;
              const fuId = String(o?.deliveryPackages?.[0]?.fulfillUnitId || '').trim();
              if (fuId) fulfillUnitIdsByOrderId[oid] = fuId;
              labelCandidates.push(oid);
              if (labelCandidates.length >= 5) break;
            }
            if (labelCandidates.length > 0) {
              const lblOut = await readShippingLabelsBounded({
                cdpUrl: tabSession.cdpUrl,
                shopId,
                orderIds: labelCandidates,
                fulfillUnitIdsByOrderId,
                maxOrders: 5,
                ...(tabSession.targetId ? { tabId: tabSession.targetId } : {}),
              }).catch(() => null);
              const validLabels = Array.isArray(lblOut?.results)
                ? lblOut.results.filter((r) => r && r.ok && r.pdfBase64)
                : [];
              if (validLabels.length > 0) {
                const saveRes = await signAndPostCollectorInternal('/api/internal/tiktok-bridge/labels-batch', {
                  shopId,
                  labels: validLabels.map((l) => ({ orderSn: l.orderSn, pdfBase64: l.pdfBase64 })),
                }).catch(() => null);
                if (saveRes?.ok) {
                  for (const l of validLabels) {
                    if (preFetchedLabelOrderIds.size >= 500) preFetchedLabelOrderIds.clear();
                    preFetchedLabelOrderIds.add(l.orderSn);
                  }
                }
              }
            }
          } catch {
            // Non-fatal: official pre-cache failures never interrupt order sync
          }
        }

        const completeAttestation = buildSellerCenterEndpointAttestation({
          identity,
          page: fullRawPage,
          verifiedAtEpochMs: Date.now(),
          nonce: randomBytes(16).toString('hex'),
        });

        await reportCommandCompletion({
          shopId,
          commandId: cmd.id,
          status: 'COMPLETED',
          hostLabel,
          sellerCenterEndpointAttestation: completeAttestation,
          result: {
            verifiedOrdersCount,
            blockedOrdersCount,
            syncedOrdersCount,
            skippedUnchangedCount,
            timelinesRefreshedCount,
            timelinesUpdatedCount,
            nextOffset: batch?.nextOffset ?? startOffset + orders.length,
            sellerReportedTotalCount: reportedTotal,
            hasMore: Boolean(batch?.hasMore),
            message: `TikTok đơn hàng (${isBackfill ? `bù offset=${startOffset}` : 'mới nhất'}): ${verifiedOrdersCount} đơn đọc được (${syncedOrdersCount} mới/cập nhật, ${timelinesUpdatedCount} hành trình mới).`,
          },
        });
      } else if (cmd.type === 'SYNC_RETURNS') {
        const tabSession = await ensureOpenTab();
        const maxPages = Math.min(5, Math.max(1, Number(cmd.maxPages || 2)));
        const maxRecords = Math.min(50, Math.max(1, Number(cmd.limit || 40)));
        let batch;
        try {
          batch = await readReturnsBounded({
            cdpUrl: tabSession.cdpUrl,
            shopId,
            maxPages,
            maxRecords,
            pageDelayMs: 600,
            ...(tabSession.targetId ? { tabId: tabSession.targetId } : {}),
          });
        } catch (retErr) {
          const retErrCode = extractCatalogErrorCode(retErr);
          if (!isBackgroundAuto && REMOTE_COMMAND_REAUTH_ERROR_CODES.has(retErrCode)) {
            await controller.focusShopTab?.(entry, tabSession.targetId).catch(() => {});
          }
          throw retErr;
        }
        const records = Array.isArray(batch?.records) ? batch.records : [];
        let syncedReturnsCount = 0;
        let hydratedOrdersCount = 0;
        for (let i = 0; i < Math.max(1, records.length); i += 50) {
          const chunk = records.slice(i, i + 50);
          if (records.length > 0 && chunk.length === 0) break;
          const postData = await postReturnsBatchToCore({
            shopId,
            commandId: cmd.id,
            records: chunk,
          });
          syncedReturnsCount += Number(postData.syncedReturnsCount ?? 0);
          hydratedOrdersCount += Number(postData.hydratedOrdersCount ?? 0);
          if (records.length === 0) break;
        }
        const totalReportedCount = Number.isFinite(Number(batch?.totalCount)) ? Number(batch.totalCount) : records.length;
        await reportCommandCompletion({
          shopId,
          commandId: cmd.id,
          status: 'COMPLETED',
          hostLabel,
          result: {
            syncedReturnsCount,
            hydratedOrdersCount,
            totalReportedCount,
            hasMore: Boolean(batch?.hasMore),
            message: `TikTok trả hàng/hoàn tiền: đọc ${records.length}/${totalReportedCount} đơn (${syncedReturnsCount} cập nhật hoàn, ${hydratedOrdersCount} đơn bổ sung chi tiết SP).`,
          },
        });
      } else if (cmd.type === 'FETCH_LABELS') {
        const tabSession = await ensureOpenTab();
        const rawOrderSns = Array.isArray(cmd.orderSns) ? cmd.orderSns : [];
        const cleanOrderSns = Array.from(
          new Set(rawOrderSns.map((s) => String(s || '').trim()).filter(Boolean))
        ).slice(0, 20);
        if (cleanOrderSns.length === 0) {
          throw new Error('ORDER_IDS_REQUIRED: FETCH_LABELS requires 1..20 TikTok orderSns.');
        }
        const labelData = await executeFetchLabelsForShop(shopId, cleanOrderSns, {
          cdpUrl: tabSession.cdpUrl,
          tabId: tabSession.targetId,
        });
        const failedCoreUpload = Boolean(labelData.coreError) && labelData.cachedCount === 0;
        await reportCommandCompletion({
          shopId,
          commandId: cmd.id,
          status: failedCoreUpload ? 'FAILED' : 'COMPLETED',
          hostLabel,
          ...(failedCoreUpload
            ? { errorCode: String(labelData.coreError), errorMessage: `Khong tai duoc tem TikTok len Core: ${labelData.coreError}` }
            : {}),
          result: {
            requestedCount: labelData.requestedCount,
            fetchedCount: labelData.fetchedCount,
            cachedCount: labelData.cachedCount,
            ...(labelData.coreError ? { coreError: labelData.coreError } : {}),
            message: `TikTok tem in A6: tai ${labelData.fetchedCount}/${labelData.requestedCount} tem (${labelData.cachedCount} luu R2).`,
          },
        });
      }
    } catch (err) {
      const errCode = extractCatalogErrorCode(err);
      const terminalStatus = REMOTE_COMMAND_REAUTH_ERROR_CODES.has(errCode)
        ? 'REAUTH_REQUIRED'
        : 'FAILED';
      const safeMsg = sanitizeSafeErrorMessage(err);
      await reportCommandCompletion({
        shopId,
        commandId: cmd.id,
        status: terminalStatus,
        hostLabel,
        errorCode: errCode,
        errorMessage: safeMsg,
        result: { errorCode: errCode, message: safeMsg },
      }).catch(() => {});
    }
  }

  function scheduleNextRemotePoll(delayMs = effectivePollIntervalMs) {
    if (!effectiveRemotePollerEnabled || launcherClosed) return;
    if (remotePollTimer) {
      clearTimeout(remotePollTimer);
    }
    remotePollTimer = setTimeout(() => {
      runRemotePollerTick().catch(() => {});
    }, delayMs);
    if (typeof remotePollTimer.unref === 'function') {
      remotePollTimer.unref();
    }
  }

  async function runRemotePollerTick() {
    if (!effectiveRemotePollerEnabled || launcherClosed || remotePollInFlight) return { processed: 0 };
    await ensureCollectorSecretLoaded();
    if (!effectiveCollectorKey) {
      scheduleNextRemotePoll(effectivePollIntervalMs);
      return { processed: 0, skipped: 'NO_COLLECTOR_KEY' };
    }
    remotePollInFlight = true;
    let processedCount = 0;
    try {
      const entries = registry.listEntries();
      for (const entry of entries) {
        if (launcherClosed) break;
        const shopId = entry.shopId;
        const activeJob = jobsByShopId.get(shopId);
        if (activeJob && ACTIVE_JOB_PHASES.has(activeJob.phase) && !activeJob.cancelled) {
          continue;
        }
        if (catalogSyncInFlightByShopId.has(shopId) || pushStockInFlightByShopId.has(shopId)) {
          continue;
        }

        const now = Date.now();
        const lastAttest = lastAttestedByShopId.get(shopId) || 0;
        let freshAtt = null;
        let sessionState = undefined;
        if (now - lastAttest >= 240_000) {
          freshAtt = await buildAttestation({ cdpUrl: `http://127.0.0.1:${entry.cdpPort}`, shopId }).catch(() => null);
          if (freshAtt?.verified) {
            registry.recordVerified(shopId, freshAtt.maskedAccountIdentity);
          } else if (freshAtt?.reason === 'CAPTCHA_REQUIRED') {
            sessionState = 'CAPTCHA_REQUIRED';
          }
        }

        const pollRes = await signAndPostCollectorInternal('/api/internal/tiktok-bridge/commands/poll', {
          shopId,
          hostLabel,
          ...(enableAutoOrdersSync ? { enableAutoOrders: true } : {}),
          ...(enableAutoFinanceSync ? { enableAutoFinance: true } : {}),
          ...(freshAtt?.verified && freshAtt.attestation ? { sellerCenterEndpointAttestation: freshAtt.attestation } : {}),
          ...(sessionState ? { sessionState } : {}),
        });
        lastRemotePollAt = Date.now();
        lastRemotePollOk = pollRes.ok;
        lastRemotePollError = pollRes.ok ? null : (pollRes.json?.error?.code || `HTTP_${pollRes.status}`);

        if (pollRes.ok) {
          const remoteStatus = pollRes.json?.data?.sessionStatus?.effectiveStatus;
          if (remoteStatus && remoteStatus !== 'CONNECTED_VERIFIED') {
            lastAttestedByShopId.delete(shopId);
          } else if (freshAtt?.verified) {
            lastAttestedByShopId.set(shopId, now);
          }
        }

        const claimedCmd = pollRes.ok ? pollRes.json?.data?.command : null;
        if (claimedCmd) {
          processedCount++;
          await runSingleRemoteCommand(entry, claimedCmd, pollRes.json?.data?.catalogCheckpoint ?? null);
        }
      }
      return { processed: processedCount };
    } catch (err) {
      lastRemotePollAt = Date.now();
      lastRemotePollOk = false;
      lastRemotePollError = sanitizeSafeErrorMessage(err);
      return { processed: processedCount, error: lastRemotePollError };
    } finally {
      remotePollInFlight = false;
      scheduleNextRemotePoll(processedCount > 0 ? 3000 : effectivePollIntervalMs);
    }
  }

  async function runOneClickJob(job, entry, bounds) {
    try {
      const tabSession = await controller.ensureShopChromeTab(entry);
      if (job.cancelled) return;
      job.targetId = tabSession.targetId;
      job.cdpUrl = tabSession.cdpUrl;
      job.launchedNewProcess = Boolean(tabSession.launched);
      job.tabCount = Number.isInteger(tabSession.tabCount) ? tabSession.tabCount : 1;
      job.phase = 'CHECKING_SESSION';
      job.updatedAt = Date.now();

      const applyObserveResult = (obs) => {
        if (!obs || typeof obs !== 'object') {
          job.phase = 'ERROR';
          job.errorCode = 'OBSERVE_EMPTY';
          job.errorMessage = 'Seller Center observation returned empty result';
          job.updatedAt = Date.now();
          return 'DONE';
        }
        if (obs.outcome === 'SYNC_READY') {
          registry.recordVerified(job.shopId, obs.shopIdMasked);
          job.phase = 'SYNC_READY';
          job.shopIdMasked = obs.shopIdMasked;
          job.ordersCount = obs.ordersCount;
          job.pagesFetched = obs.pagesFetched;
          job.sellerReportedTotalCount = obs.sellerReportedTotalCount;
          job.transport = obs.transport || null;
          job.commitPayload = {
            hostLabel: job.hostLabel,
            attestation: obs.attestation,
            syncBatches: obs.syncBatches,
            ordersCount: obs.ordersCount,
            pagesFetched: obs.pagesFetched,
            sellerReportedTotalCount: obs.sellerReportedTotalCount,
            shopIdMasked: obs.shopIdMasked,
            ...(obs.transport ? { transport: obs.transport } : {}),
          };
          job.updatedAt = Date.now();
          return 'DONE';
        }
        if (obs.outcome === 'SHOP_IDENTITY_MISMATCH') {
          job.phase = 'WRONG_SHOP';
          job.blockedReason = 'SHOP_IDENTITY_MISMATCH';
          job.errorCode = 'SHOP_IDENTITY_MISMATCH';
          job.observedShopIdMasked = obs.observedShopIdMasked || 'seller_***';
          job.errorMessage = `Tài khoản Seller Center đang đăng nhập (${job.observedShopIdMasked}) không khớp Shop ID ${job.shopId}.`;
          job.commitPayload = null;
          job.updatedAt = Date.now();
          return 'DONE';
        }
        if (obs.outcome === 'CAPTCHA_REQUIRED') {
          job.phase = 'CAPTCHA_REQUIRED';
          job.blockedReason = 'CAPTCHA_REQUIRED';
          job.errorCode = 'CAPTCHA_REQUIRED';
          job.errorMessage = 'TikTok Seller Center yêu cầu xác minh bảo mật / CAPTCHA. Vui lòng xử lý trực tiếp trên Chrome vừa mở.';
          job.commitPayload = null;
          job.updatedAt = Date.now();
          return 'DONE';
        }
        if (obs.outcome === 'LOGIN_REDIRECT' || obs.outcome === 'SESSION_EXPIRED') {
          return 'NEED_LOGIN';
        }
        job.phase = 'ERROR';
        job.errorCode = String(obs.outcome || 'SELLER_VERIFICATION_FAILED');
        job.errorMessage = `Không thể xác minh phiên Seller Center (${job.errorCode}).`;
        job.updatedAt = Date.now();
        return 'DONE';
      };

      let initialOutcome;
      try {
        initialOutcome = await observeTabOrders({
          cdpUrl: tabSession.cdpUrl,
          targetId: tabSession.targetId,
          expectedShopId: job.shopId,
          maxPages: bounds.maxPages,
          maxOrders: bounds.maxOrders,
          pageDelayMs: bounds.pageDelayMs,
        });
      } catch (initErr) {
        const initCode = initErr?.message || '';
        if (initCode === 'SELLER_ORDER_ENDPOINT_NOT_OBSERVED' || initCode === 'SELLER_REGISTRY_ENDPOINT_NOT_OBSERVED') {
          const fallbackProbe = await probeTabState({
            cdpUrl: tabSession.cdpUrl,
            targetId: tabSession.targetId,
          }).catch(() => null);
          initialOutcome = fallbackProbe?.state === 'CAPTCHA_REQUIRED'
            ? { outcome: 'CAPTCHA_REQUIRED', currentUrl: fallbackProbe.currentUrl || '' }
            : { outcome: 'LOGIN_REDIRECT', currentUrl: fallbackProbe?.currentUrl || '' };
        } else {
          throw initErr;
        }
      }
      if (job.cancelled) return;
      if (applyObserveResult(initialOutcome) === 'DONE') return;

      job.phase = 'WAITING_USER_LOGIN';
      job.updatedAt = Date.now();
      if (typeof controller.focusShopTab === 'function') {
        await controller.focusShopTab(entry, tabSession.targetId).catch(() => {});
      }

      const waitDeadline = Date.now() + maxWaitMs;
      let attempt = 0;
      let consecutiveSellerProbes = 0;
      while (!job.cancelled && attempt < maxAttempts && Date.now() < waitDeadline) {
        const delayIdx = Math.min(attempt, Math.max(0, backoffScheduleMs.length - 1));
        const waitMs = backoffScheduleMs[delayIdx] ?? 2000;
        await sleepFn(waitMs);
        if (job.cancelled) return;
        attempt++;
        job.pollAttempt = attempt;
        job.updatedAt = Date.now();

        let probe;
        try {
          probe = await probeTabState({
            cdpUrl: tabSession.cdpUrl,
            targetId: tabSession.targetId,
          });
        } catch (probeErr) {
          const code = probeErr?.message || '';
          if (code === 'CDP_TARGET_MISSING' || code === 'CDP_METADATA_UNAVAILABLE' || code === 'CDP_WS_REFUSED') {
            job.phase = 'ERROR';
            job.errorCode = 'CHROME_CLOSED_BY_USER';
            job.errorMessage = 'Cửa sổ Chrome TikTok Shop đã đóng trước khi hoàn tất đăng nhập.';
            job.updatedAt = Date.now();
            return;
          }
          continue;
        }

        if (probe?.state === 'CAPTCHA_REQUIRED') {
          job.phase = 'CAPTCHA_REQUIRED';
          job.blockedReason = 'CAPTCHA_REQUIRED';
          job.errorCode = 'CAPTCHA_REQUIRED';
          job.errorMessage = 'TikTok Seller Center yêu cầu xác minh bảo mật / CAPTCHA. Vui lòng hoàn tất trên cửa sổ Chrome.';
          job.updatedAt = Date.now();
          return;
        }

        if (probe?.state === 'SELLER_WORKSPACE') {
          consecutiveSellerProbes++;
          job.phase = 'VERIFYING_IDENTITY';
          job.updatedAt = Date.now();
          const obsAfterLogin = await observeTabOrders({
            cdpUrl: tabSession.cdpUrl,
            targetId: tabSession.targetId,
            expectedShopId: job.shopId,
            maxPages: bounds.maxPages,
            maxOrders: bounds.maxOrders,
            pageDelayMs: bounds.pageDelayMs,
          });
          if (job.cancelled) return;
          if (obsAfterLogin?.outcome === 'SYNC_READY') {
            job.phase = 'SYNCING_ORDERS';
            job.updatedAt = Date.now();
          }
          const resultState = applyObserveResult(obsAfterLogin);
          if (resultState === 'DONE') return;
          job.phase = 'WAITING_USER_LOGIN';
          job.updatedAt = Date.now();
          if (consecutiveSellerProbes > 30) {
            break;
          }
        }
      }

      if (!job.cancelled) {
        job.phase = 'ERROR';
        job.errorCode = 'LOGIN_TIMEOUT';
        job.errorMessage = 'Hết thời gian chờ chủ shop đăng nhập TikTok Seller Center. Hãy bấm lại để tiếp tục.';
        job.updatedAt = Date.now();
      }
    } catch (err) {
      if (job.cancelled) return;
      job.phase = 'ERROR';
      job.errorCode = /^[A-Z][A-Z0-9_]{1,63}$/.test(err?.code || '') ? err.code : 'LOCAL_BRIDGE_ERROR';
      job.errorMessage = sanitizeSafeErrorMessage(err);
      job.updatedAt = Date.now();
    }
  }

  function buildHeaders(reqOrigin) {
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Origin',
    };
    if (reqOrigin && isAllowedLauncherOrigin(reqOrigin, allowedOrigins)) {
      headers['Access-Control-Allow-Origin'] = reqOrigin;
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'Content-Type';
      headers['Access-Control-Allow-Private-Network'] = 'true';
    }
    return headers;
  }

  function sendJson(res, status, payload, reqOrigin) {
    res.writeHead(status, buildHeaders(reqOrigin));
    res.end(JSON.stringify(payload));
  }

  function sendError(res, status, code, message, reqOrigin, extraData = undefined) {
    const payload = {
      ok: false,
      success: false,
      error: { code, message },
      ...(extraData !== undefined ? { data: extraData } : {}),
    };
    sendJson(res, status, payload, reqOrigin);
  }

  async function readJsonBody(req) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > 32 * 1024) {
        const err = new Error('PAYLOAD_TOO_LARGE');
        err.status = 413;
        throw err;
      }
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) return {};
    return JSON.parse(raw);
  }

  const server = http.createServer(async (req, res) => {
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    const method = String(req.method || 'GET').toUpperCase();

    if (!isAllowedLoopbackHostHeader(req.headers.host)) {
      return sendError(res, 403, 'HOST_NOT_ALLOWED', 'Non-loopback Host header is rejected by local TikTok bridge.', reqOrigin);
    }

    if (method === 'OPTIONS') {
      if (isAllowedLauncherOrigin(reqOrigin, allowedOrigins)) {
        res.writeHead(204, buildHeaders(reqOrigin));
        return res.end();
      }
      return sendError(res, 403, 'ORIGIN_NOT_ALLOWED', 'Origin is not allowed by local TikTok bridge.', reqOrigin);
    }

    if (req.headers.authorization || req.headers.cookie) {
      return sendError(
        res,
        400,
        'BRIDGE_FORBIDDEN_SECRET_FIELD',
        'Local bridge never accepts Authorization or Cookie headers.',
        reqOrigin
      );
    }

    if (reqOrigin && !isAllowedLauncherOrigin(reqOrigin, allowedOrigins)) {
      return sendError(res, 403, 'ORIGIN_NOT_ALLOWED', 'Origin is not allowed by local TikTok bridge.', reqOrigin);
    }

    let url;
    try {
      url = new URL(req.url || '/', `http://${bindHost}`);
    } catch {
      return sendError(res, 400, 'BAD_REQUEST', 'Malformed request URL.', reqOrigin);
    }

    const queryOverride = containsForbiddenProfileOverride(Object.fromEntries(url.searchParams.entries()));
    if (queryOverride !== null) {
      return sendError(
        res,
        400,
        'BRIDGE_FORBIDDEN_PROFILE_OVERRIDE',
        `Query parameter '${queryOverride}' cannot override isolated Chrome profile.`,
        reqOrigin
      );
    }

    if (method === 'GET' && url.pathname === '/health') {
      const boundPort = server.address()?.port ?? numericPort;
      return sendJson(res, 200, {
        ok: true,
        success: true,
        data: {
          ok: true,
          service: 'omihub-tiktok-local-launcher',
          version: 'r39-slice-a',
          hostLabel,
          loopbackOnly: true,
          bindHost,
          port: boundPort,
          pid: process.pid,
          profilesRoot: registry.profilesRoot,
          registeredShopCount: registry.listEntries().length,
          catalogCollectorConfigured: Boolean(effectiveCollectorKey),
          secretSource,
          remotePollerEnabled: effectiveRemotePollerEnabled,
          lastRemotePollAt,
          lastRemotePollOk,
          ...(lastRemotePollError ? { lastRemotePollError } : {}),
        },
      }, reqOrigin);
    }

    if (method === 'GET' && url.pathname === '/api/local/tiktok/state') {
      const rawShopId = url.searchParams.get('shopId') ?? url.searchParams.get('shop_id') ?? '';
      let cleanShopId;
      try {
        cleanShopId = validateAndNormalizeShopId(rawShopId);
      } catch (err) {
        return sendError(res, 400, 'INVALID_SHOP_ID', err.message, reqOrigin);
      }
      const existingJob = jobsByShopId.get(cleanShopId) || null;
      expireStaleSyncReadyJob(existingJob, commitPayloadTtlMs);
      const entry = registry.getEntry(cleanShopId);
      return sendJson(res, 200, {
        ok: true,
        success: true,
        data: {
          shopId: cleanShopId,
          profileRegistered: Boolean(entry),
          profileKey: entry?.profileKey ?? deriveProfileKey(cleanShopId),
          profileDir: entry?.profileDir ?? null,
          cdpPort: entry?.cdpPort ?? null,
          lastVerifiedAt: entry?.lastVerifiedAt ?? null,
          lastShopIdMasked: entry?.lastShopIdMasked ?? null,
          catalogCollectorConfigured: Boolean(effectiveCollectorKey),
          catalogSyncInFlight: catalogSyncInFlightByShopId.has(cleanShopId),
          catalogCheckpoint: catalogCheckpointByShopId.get(cleanShopId) ?? null,
          job: toPublicJobView(existingJob),
        },
      }, reqOrigin);
    }

    if (method === 'POST') {
      if (!isAllowedLauncherOrigin(reqOrigin, allowedOrigins)) {
        return sendError(
          res,
          403,
          'ORIGIN_NOT_ALLOWED',
          'POST requests require an allowlisted Origin header.',
          reqOrigin
        );
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendError(res, err?.status || 400, 'BAD_REQUEST', 'Invalid JSON payload.', reqOrigin);
      }

      const forbiddenKey = findLauncherForbiddenField(body);
      if (forbiddenKey !== null) {
        return sendError(
          res,
          400,
          'BRIDGE_FORBIDDEN_SECRET_FIELD',
          `Request payload contains forbidden secret/credential field '${forbiddenKey}'.`,
          reqOrigin
        );
      }
      const overrideKey = containsForbiddenProfileOverride(body);
      if (overrideKey !== null) {
        return sendError(
          res,
          400,
          'BRIDGE_FORBIDDEN_PROFILE_OVERRIDE',
          `Request payload field '${overrideKey}' cannot override isolated Chrome profile.`,
          reqOrigin
        );
      }

      if (url.pathname === '/api/local/tiktok/returns/sync') {
        await ensureCollectorSecretLoaded().catch(() => {});
        if (!effectiveCollectorKey) {
          return sendError(
            res,
            503,
            'CATALOG_COLLECTOR_NOT_CONFIGURED',
            'Dedicated TikTok collector key is not configured in the local launcher host process.',
            reqOrigin
          );
        }
        const rawShopInput = body?.shopId ?? body?.shop_id;
        let targetShopIds = [];
        if (rawShopInput !== undefined && rawShopInput !== null && String(rawShopInput).trim() !== '' && String(rawShopInput).trim() !== 'all') {
          try {
            targetShopIds = [validateAndNormalizeShopId(rawShopInput)];
          } catch (err) {
            return sendError(res, 400, 'INVALID_SHOP_ID', err.message, reqOrigin);
          }
        } else {
          targetShopIds = registry
            .listEntries()
            .map((e) => String(e?.shopId || '').trim())
            .filter(Boolean)
            .slice(0, 5);
        }

        const maxPages = Math.min(5, Math.max(1, Number.isInteger(Number(body?.maxPages)) ? Number(body.maxPages) : 2));
        const maxRecords = Math.min(50, Math.max(1, Number.isInteger(Number(body?.maxRecords ?? body?.limit)) ? Number(body.maxRecords ?? body?.limit) : 40));

        let shopsSynced = 0;
        let syncedReturnsCount = 0;
        let hydratedOrdersCount = 0;
        let totalReportedCount = 0;
        const results = [];

        for (const targetShopId of targetShopIds) {
          try {
            const entry = registry.getEntry(targetShopId);
            const port = Number.isInteger(entry?.cdpPort) ? entry.cdpPort : DEFAULT_BASE_CDP_PORT;
            const cdpUrl = validateLoopbackCdpUrl(`http://127.0.0.1:${port}`);
            const batch = await readReturnsBounded({
              cdpUrl,
              shopId: targetShopId,
              maxPages,
              maxRecords,
              pageDelayMs: 600,
            });
            const records = Array.isArray(batch?.records) ? batch.records : [];
            let shopSynced = 0;
            let shopHydrated = 0;
            for (let i = 0; i < Math.max(1, records.length); i += 50) {
              const chunk = records.slice(i, i + 50);
              if (records.length > 0 && chunk.length === 0) break;
              const postData = await postReturnsBatchToCore({
                shopId: targetShopId,
                records: chunk,
              });
              shopSynced += Number(postData.syncedReturnsCount ?? 0);
              shopHydrated += Number(postData.hydratedOrdersCount ?? 0);
              if (records.length === 0) break;
            }
            const reported = Number.isFinite(Number(batch?.totalCount)) ? Number(batch.totalCount) : records.length;
            shopsSynced += 1;
            syncedReturnsCount += shopSynced;
            hydratedOrdersCount += shopHydrated;
            totalReportedCount += reported;
            results.push({
              shopId: targetShopId,
              ok: true,
              readCount: records.length,
              totalReportedCount: reported,
              syncedReturnsCount: shopSynced,
              hydratedOrdersCount: shopHydrated,
            });
          } catch (shopErr) {
            const errCode = extractCatalogErrorCode(shopErr);
            results.push({
              shopId: targetShopId,
              ok: false,
              errorCode: errCode,
              message: sanitizeSafeErrorMessage(shopErr),
            });
          }
        }

        return sendJson(
          res,
          200,
          {
            ok: true,
            success: true,
            data: {
              shopsAttempted: targetShopIds.length,
              shopsSynced,
              syncedReturnsCount,
              hydratedOrdersCount,
              totalReportedCount,
              results,
            },
          },
          reqOrigin
        );
      }

      let cleanShopId;
      try {
        cleanShopId = validateAndNormalizeShopId(body?.shopId ?? body?.shop_id);
      } catch (err) {
        return sendError(res, 400, 'INVALID_SHOP_ID', err.message, reqOrigin);
      }

      if (url.pathname === '/api/local/tiktok/one-click' || url.pathname === '/api/local/tiktok/reauth') {
        const action = url.pathname.endsWith('/reauth') || body?.action === 'reauth' ? 'reauth' : 'connect';
        const priorEntry = registry.getEntry(cleanShopId);
        const entry = registry.ensureEntry(cleanShopId);

        const active = jobsByShopId.get(cleanShopId);
        expireStaleSyncReadyJob(active, commitPayloadTtlMs);
        if (active && ACTIVE_JOB_PHASES.has(active.phase) && !active.cancelled) {
          await controller.focusShopTab?.(entry, active.targetId).catch(() => {});
          return sendJson(res, 200, {
            ok: true,
            success: true,
            data: {
              ...toPublicJobView(active),
              deduplicated: true,
            },
          }, reqOrigin);
        }

        const maxPages = Number.isInteger(body?.maxPages) && body.maxPages >= 1 && body.maxPages <= 5 ? body.maxPages : 2;
        const maxOrders = Number.isInteger(body?.maxOrders) && body.maxOrders >= 1 && body.maxOrders <= 100 ? body.maxOrders : 20;
        const pageDelayMs = Number.isInteger(body?.pageDelayMs) && body.pageDelayMs >= 600 && body.pageDelayMs <= 15000 ? body.pageDelayMs : 800;

        const now = Date.now();
        const job = {
          jobId: `tt_job_${randomBytes(8).toString('hex')}`,
          shopId: cleanShopId,
          action,
          phase: 'OPENING_PROFILE',
          profileKey: entry.profileKey,
          profileDir: entry.profileDir,
          cdpPort: entry.cdpPort,
          reusedExistingProfile: Boolean(priorEntry),
          launchedNewProcess: false,
          tabCount: 0,
          pollAttempt: 0,
          startedAt: now,
          updatedAt: now,
          hostLabel,
          cancelled: false,
          targetId: null,
          cdpUrl: null,
          blockedReason: null,
          errorCode: null,
          errorMessage: null,
          observedShopIdMasked: null,
          shopIdMasked: null,
          ordersCount: 0,
          pagesFetched: 0,
          sellerReportedTotalCount: 0,
          commitPayload: null,
        };
        jobsByShopId.set(cleanShopId, job);
        job.promise = runOneClickJob(job, entry, { maxPages, maxOrders, pageDelayMs });

        return sendJson(res, 200, {
          ok: true,
          success: true,
          data: {
            ...toPublicJobView(job),
            deduplicated: false,
          },
        }, reqOrigin);
      }

      if (url.pathname === '/api/local/tiktok/ack') {
        const job = jobsByShopId.get(cleanShopId);
        if (!job) {
          return sendError(res, 404, 'JOB_NOT_FOUND', `No local job found for shop '${cleanShopId}'.`, reqOrigin);
        }
        if (typeof body?.jobId === 'string' && body.jobId.trim() && body.jobId.trim() !== job.jobId) {
          return sendError(res, 409, 'JOB_ID_MISMATCH', 'Ack jobId does not match current job.', reqOrigin);
        }
        job.commitPayload = null;
        if (body?.committed === true) {
          job.phase = 'CONNECTED';
          job.errorCode = null;
          job.errorMessage = null;
        } else {
          job.phase = 'ERROR';
          job.errorCode = typeof body?.errorCode === 'string' && body.errorCode.trim()
            ? body.errorCode.trim().slice(0, 64)
            : 'COMMIT_FAILED';
          job.errorMessage = typeof body?.errorMessage === 'string'
            ? body.errorMessage.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 200)
            : 'Failed to commit sync result to OmiHub Core.';
        }
        job.updatedAt = Date.now();
        return sendJson(res, 200, {
          ok: true,
          success: true,
          data: toPublicJobView(job),
        }, reqOrigin);
      }

      if (url.pathname === '/api/local/tiktok/sync-catalog') {
        if (!effectiveCollectorKey) {
          return sendError(
            res,
            503,
            'CATALOG_COLLECTOR_NOT_CONFIGURED',
            'Dedicated TikTok catalog collector key is not configured in the local launcher host process.',
            reqOrigin,
            {
              configRequired: true,
              collectorConfigured: false,
              code: 'CATALOG_COLLECTOR_NOT_CONFIGURED',
            }
          );
        }

        let targetEndpoint;
        try {
          targetEndpoint = resolveCatalogModeEndpoint(body?.catalogMode, body?.endpoint);
        } catch {
          return sendError(
            res,
            400,
            'CATALOG_COLLECTOR_OPTIONS_INVALID',
            'Unsupported catalogMode or endpoint. Allowed: stock_sku_list or products_list.',
            reqOrigin
          );
        }

        const priorCheckpoint = catalogCheckpointByShopId.get(cleanShopId) ?? null;

        let expectedRevision;
        if (body?.expectedRevision !== undefined) {
          if (
            !Number.isSafeInteger(body.expectedRevision) ||
            body.expectedRevision < 0 ||
            body.expectedRevision >= Number.MAX_SAFE_INTEGER
          ) {
            return sendError(res, 400, 'CATALOG_COLLECTOR_OPTIONS_INVALID', 'Invalid expectedRevision.', reqOrigin);
          }
          expectedRevision = body.expectedRevision;
        } else {
          expectedRevision = priorCheckpoint?.revision ?? 0;
        }

        let restartFlag;
        if (body?.restart !== undefined) {
          if (typeof body.restart !== 'boolean') {
            return sendError(res, 400, 'CATALOG_COLLECTOR_OPTIONS_INVALID', 'restart must be boolean.', reqOrigin);
          }
          restartFlag = body.restart;
        } else {
          restartFlag = Boolean(priorCheckpoint?.completed);
        }

        let startPage;
        const rawStartPage = body?.expectedPage !== undefined ? body.expectedPage : body?.nextCursor;
        if (rawStartPage !== undefined && rawStartPage !== null && rawStartPage !== '') {
          const parsedPage = typeof rawStartPage === 'string' && /^\d+$/.test(rawStartPage.trim())
            ? Number(rawStartPage.trim())
            : rawStartPage;
          if (!Number.isSafeInteger(parsedPage) || parsedPage < 1) {
            return sendError(res, 400, 'CATALOG_COLLECTOR_OPTIONS_INVALID', 'Invalid expectedPage or nextCursor.', reqOrigin);
          }
          startPage = parsedPage;
        } else if (restartFlag) {
          startPage = 1;
        } else {
          const priorCursorNum = Number(priorCheckpoint?.nextCursor ?? 1);
          startPage = Number.isSafeInteger(priorCursorNum) && priorCursorNum >= 1 ? priorCursorNum : 1;
        }

        let pageSize = 50;
        if (body?.pageSize !== undefined) {
          if (!Number.isInteger(body.pageSize) || body.pageSize < 1 || body.pageSize > 50) {
            return sendError(res, 400, 'CATALOG_COLLECTOR_OPTIONS_INVALID', 'pageSize must be an integer between 1 and 50.', reqOrigin);
          }
          pageSize = body.pageSize;
        }

        let maxPages = 5;
        if (body?.maxPages !== undefined) {
          if (!Number.isInteger(body.maxPages) || body.maxPages < 1 || body.maxPages > 10) {
            return sendError(res, 400, 'CATALOG_COLLECTOR_OPTIONS_INVALID', 'maxPages must be an integer between 1 and 10.', reqOrigin);
          }
          maxPages = body.maxPages;
        }

        let timeoutMs = 20000;
        if (body?.timeoutMs !== undefined) {
          if (!Number.isInteger(body.timeoutMs) || body.timeoutMs < 7000 || body.timeoutMs > 60000) {
            return sendError(res, 400, 'CATALOG_COLLECTOR_OPTIONS_INVALID', 'timeoutMs must be an integer between 7000 and 60000.', reqOrigin);
          }
          timeoutMs = body.timeoutMs;
        }

        let tabId;
        if (body?.tabId !== undefined && body?.tabId !== null && body?.tabId !== '') {
          if (typeof body.tabId !== 'string' || body.tabId.length > 128 || /[\u0000-\u001f\u007f]/.test(body.tabId)) {
            return sendError(res, 400, 'CATALOG_COLLECTOR_OPTIONS_INVALID', 'Invalid tabId.', reqOrigin);
          }
          tabId = body.tabId;
        }

        if (catalogSyncInFlightByShopId.has(cleanShopId) || pushStockInFlightByShopId.has(cleanShopId)) {
          return sendError(
            res,
            409,
            'CATALOG_SYNC_IN_PROGRESS',
            `Catalog sync or stock push is already running for shop '${cleanShopId}'.`,
            reqOrigin,
            {
              code: 'CATALOG_SYNC_IN_PROGRESS',
              checkpoint: priorCheckpoint,
            }
          );
        }

        const syncOut = await executeCatalogSyncLoop(cleanShopId, {
          expectedRevision,
          restartFlag,
          startPage,
          pageSize,
          maxPages,
          timeoutMs,
          targetEndpoint,
          tabId,
          priorCheckpoint,
        });
        if (!syncOut.ok) {
          return sendError(res, syncOut.httpStatus, syncOut.code, syncOut.message, reqOrigin, syncOut.extraData);
        }
        return sendJson(res, 200, {
          ok: true,
          success: true,
          data: syncOut.data,
        }, reqOrigin);
      }

      if (url.pathname === '/api/local/tiktok/finance/sync') {
        const rawLimit = body?.limit !== undefined ? Number(body.limit) : 20;
        const limit = Math.min(20, Math.max(1, Number.isInteger(rawLimit) ? rawLimit : 20));
        const includeUnsettled = body?.includeUnsettled !== false;
        const includeBuyerOrders = body?.includeBuyerOrders !== false;
        const dryRun = body?.dryRun === true;

        const entry = registry.getEntry(cleanShopId);
        const port = Number.isInteger(entry?.cdpPort) ? entry.cdpPort : DEFAULT_BASE_CDP_PORT;
        const cdpUrl = validateLoopbackCdpUrl(`http://127.0.0.1:${port}`);

        let financeResult;
        try {
          financeResult = await readFinanceViaCdp({
            cdpUrl,
            shopId: cleanShopId,
            limit,
            includeUnsettled,
            includeBuyerOrders,
          });
        } catch (err) {
          const msg = err?.message || 'FINANCE_READ_FAILED';
          return sendError(res, 502, msg, `Failed to read TikTok Seller Center finance data: ${msg}`, reqOrigin);
        }

        let syncedCount = 0;
        let replayedCount = 0;
        let blockers = [];

        if (!dryRun) {
          const secret = effectiveFinanceSecret;
          if (!secret || secret.length < 32) {
            return sendError(
              res,
              503,
              'BRIDGE_SECRET_NOT_CONFIGURED',
              'TIKTOK_BRIDGE_SECRET (min 32 chars) is required for live Core finance sync.',
              reqOrigin
            );
          }

          const rawPayload = JSON.stringify({
            shopId: cleanShopId,
            statementVersion: financeResult.statementVersion,
            parsedTransactions: financeResult.parsedTransactions,
            pendingEstimates: Array.isArray(financeResult?.pendingEstimates) ? financeResult.pendingEstimates : [],
            buyerObservations: financeResult.buyerObservations,
          });

          const timestamp = String(Math.floor(Date.now() / 1000));
          const nonce = randomBytes(16).toString('hex');
          const signature = createHmac('sha256', secret)
            .update(timestamp + '.' + nonce + '.' + rawPayload, 'utf8')
            .digest('hex');

          let postRes;
          try {
            const doFetch = financeFetcher ?? fetch;
            postRes = await doFetch(effectiveApiBaseUrl + '/api/internal/tiktok-bridge/finance', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-OmiHub-Bridge-Timestamp': timestamp,
                'X-OmiHub-Bridge-Nonce': nonce,
                'X-OmiHub-Bridge-Signature': signature,
              },
              body: rawPayload,
            });
          } catch (err) {
            return sendError(res, 502, 'CORE_POST_FAILED', `Failed to connect to OmiHub Core: ${err?.message}`, reqOrigin);
          }

          const postJson = await postRes.json().catch(() => ({}));
          if (!postRes.ok) {
            return sendError(res, postRes.status, postJson?.error?.code || 'CORE_REJECTED', postJson?.error?.message || 'OmiHub Core rejected finance ingest.', reqOrigin);
          }

          syncedCount = postJson?.data?.syncedCount ?? 0;
          replayedCount = postJson?.data?.replayedCount ?? 0;
          blockers = postJson?.data?.blockers ?? [];
        }

        return sendJson(res, 200, {
          ok: true,
          success: true,
          data: {
            shopId: cleanShopId,
            verifiedSellerId: financeResult.identity?.sellerId ?? cleanShopId,
            statementVersion: financeResult.statementVersion,
            scannedRecords: financeResult.scannedRecords,
            settledCount: financeResult.settledCount,
            unsettledSkippedCount: financeResult.unsettledSkippedCount,
            buyerObservationsCount: financeResult.buyerObservationsCount,
            feeTreesCount: financeResult.feeTreesCount,
            syncedCount,
            replayedCount,
            dryRun,
            blockers,
          },
        }, reqOrigin);
      }

      if (url.pathname === '/api/local/tiktok/fetch-labels') {
        const rawOrderSns = Array.isArray(body?.orderSns) ? body.orderSns : [];
        const cleanOrderSns = Array.from(
          new Set(rawOrderSns.map((s) => String(s || '').trim()).filter(Boolean))
        ).slice(0, 20);
        if (cleanOrderSns.length === 0) {
          return sendError(res, 400, 'ORDER_IDS_REQUIRED', 'Vui long chon it nhat 1 don TikTok.', reqOrigin);
        }

        let labelData;
        try {
          labelData = await executeFetchLabelsForShop(cleanShopId, cleanOrderSns, {
            ...(body?.tabId ? { tabId: String(body.tabId) } : {}),
          });
        } catch (err) {
          const msg = err?.message || 'LABEL_FETCH_FAILED';
          return sendError(res, 502, msg, `Khong doc duoc tem PDF tu TikTok Seller Center: ${msg}`, reqOrigin);
        }

        return sendJson(res, 200, {
          ok: true,
          success: true,
          data: {
            shopId: labelData.shopId,
            requestedCount: labelData.requestedCount,
            fetchedCount: labelData.fetchedCount,
            cachedCount: labelData.cachedCount,
            ...(labelData.coreError ? { coreError: labelData.coreError } : {}),
            results: labelData.results.map((r) => ({
              orderSn: r.orderSn,
              ok: Boolean(r.ok),
              ...(r.errorCode ? { errorCode: r.errorCode } : {}),
              ...(r.errorMessage ? { errorMessage: r.errorMessage } : {}),
            })),
          },
        }, reqOrigin);
      }

      if (url.pathname === '/api/local/tiktok/cancel') {
        const job = jobsByShopId.get(cleanShopId);
        if (job) {
          job.cancelled = true;
          job.commitPayload = null;
          if (ACTIVE_JOB_PHASES.has(job.phase) || job.phase === 'SYNC_READY') {
            job.phase = 'CANCELLED';
          }
          job.updatedAt = Date.now();
        }
        return sendJson(res, 200, {
          ok: true,
          success: true,
          data: { shopId: cleanShopId, cancelled: true },
        }, reqOrigin);
      }
    }

    return sendError(res, 404, 'NOT_FOUND', 'Route not found on local TikTok bridge.', reqOrigin);
  });

  return {
    server,
    registry,
    bindHost,
    port: numericPort,
    get secretSource() {
      return secretSource;
    },
    runRemotePollerTick,
    async listen() {
      await ensureCollectorSecretLoaded();
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(numericPort, bindHost, () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      if (effectiveRemotePollerEnabled && !launcherClosed) {
        scheduleNextRemotePoll(3000);
      }
      return { host: bindHost, port: server.address().port };
    },
    async close() {
      launcherClosed = true;
      if (remotePollTimer) {
        clearTimeout(remotePollTimer);
        remotePollTimer = null;
      }
      for (const job of jobsByShopId.values()) {
        job.cancelled = true;
        job.commitPayload = null;
      }
      await new Promise((resolve) => server.close(() => resolve()));
      effectiveCollectorKey = '';
      secretSource = 'none';
    },
  };
}

function attachCliFileLogger(stream, filePath) {
  if (!filePath || typeof filePath !== 'string' || !filePath.trim()) return;
  const resolved = path.resolve(filePath.trim());
  mkdirSync(path.dirname(resolved), { recursive: true });
  const fd = openSync(resolved, 'a');
  const origWrite = stream.write.bind(stream);
  stream.write = (chunk, encoding, cb) => {
    try {
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8');
      writeSync(fd, buf);
    } catch {
      // Ignore file append errors rather than crashing the local bridge.
    }
    return origWrite(chunk, encoding, cb);
  };
  process.once('exit', () => {
    try { closeSync(fd); } catch {}
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const hasFlag = (name) => process.argv.includes(name);
  const flag = (name) => {
    const prefix = `${name}=`;
    for (let i = 2; i < process.argv.length; i++) {
      const arg = process.argv[i];
      if (arg === name) {
        return i + 1 < process.argv.length ? process.argv[i + 1] : '';
      }
      if (arg.startsWith(prefix)) {
        return arg.slice(prefix.length);
      }
    }
    return undefined;
  };
  const logFile = flag('--log-file');
  const errLogFile = flag('--err-log-file');
  attachCliFileLogger(process.stdout, logFile);
  attachCliFileLogger(process.stderr, errLogFile);

  const portRaw = flag('--port') ?? process.env.OMIHUB_TIKTOK_LAUNCHER_PORT ?? String(DEFAULT_LAUNCHER_PORT);
  const profilesRoot = flag('--profiles-root') ?? process.env.OMIHUB_TIKTOK_PROFILES_ROOT ?? DEFAULT_PROFILES_ROOT;
  const host = flag('--host') ?? DEFAULT_LAUNCHER_HOST;
  const apiBaseUrl = flag('--api-base') ?? process.env.OMIHUB_API_BASE_URL ?? DEFAULT_OMIHUB_API_BASE_URL;
  const secretDpapiPath = flag('--secret-dpapi-path');
  const noDefaultDpapi = hasFlag('--no-default-dpapi');
  const enableRemotePoller = hasFlag('--enable-remote-poller');
  const enableAutoOrdersSync = enableRemotePoller && !hasFlag('--disable-auto-orders');
  const enableAutoFinanceSync = enableRemotePoller && !hasFlag('--disable-auto-finance');
  const pollIntervalRaw = flag('--poll-interval-ms');

  const launcher = createTikTokLocalLauncher({
    host,
    port: Number(portRaw),
    profilesRoot,
    apiBaseUrl,
    enableRemotePoller,
    enableAutoOrdersSync,
    enableAutoFinanceSync,
    ...(pollIntervalRaw !== undefined ? { pollIntervalMs: Number(pollIntervalRaw) } : {}),
    ...(secretDpapiPath !== undefined ? { secretDpapiPath } : {}),
    ...(noDefaultDpapi ? { noDefaultDpapi: true } : {}),
  });
  const shutdown = () => {
    launcher.close().finally(() => process.exit(0));
  };
  process.on('unhandledRejection', (err) => {
    process.stderr.write(`[omihub-tiktok-local-launcher] unhandledRejection: ${sanitizeSafeErrorMessage(err)}\n`);
  });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  launcher
    .listen()
    .then(({ host: h, port: p }) => {
      process.stdout.write(
        `OMIHUB_TIKTOK_LOCAL_LAUNCHER_READY url=http://${h}:${p} pid=${process.pid} secretSource=${launcher.secretSource} profilesRoot=${launcher.registry.profilesRoot}\n`
      );
    })
    .catch((err) => {
      process.stderr.write(`OMIHUB_TIKTOK_LOCAL_LAUNCHER_FAILED: ${sanitizeSafeErrorMessage(err)}\n`);
      process.exitCode = 1;
    });
}
