import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildD1CapacityReport } from '../apps/worker-api/src/core/operations/d1-capacity-monitor.js'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, '..')
const DEFAULT_PROFILE = 'DuAn_shophuyvan-analytics'
const DEFAULT_DATABASE = 'huyvan-analytics-db'
const DEFAULT_CONFIG = 'apps/worker-api/wrangler.toml'
const DEFAULT_ARTIFACT_DIR = 'E:/shophuyvan-runtime/monitoring/d1-capacity'
const NPX_COMMAND = process.platform === 'win32' ? 'npx.cmd' : 'npx'

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function absolutePath(value) {
  const text = cleanText(value)
  if (!text) return ''
  return isAbsolute(text) ? text : resolve(REPO_ROOT, text)
}

function parseArgs(argv = []) {
  const options = {
    profile: DEFAULT_PROFILE,
    database: DEFAULT_DATABASE,
    config: DEFAULT_CONFIG,
    plan: cleanText(process.env.D1_CAPACITY_PLAN) || 'free',
    profile_path: 'profiles.local.json',
    artifact_dir: DEFAULT_ARTIFACT_DIR,
    monitor_url: cleanText(process.env.D1_CAPACITY_MONITOR_URL),
    monitor_token_env: 'D1_RETENTION_RUN_TOKEN',
    write_artifact: true,
    push_monitor: true,
    skip_whoami: false,
    timeout_ms: 120000,
    info_json_file: ''
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const next = () => argv[++index] || ''
    if (arg === '--profile') options.profile = next()
    else if (arg === '--database') options.database = next()
    else if (arg === '--config') options.config = next()
    else if (arg === '--plan') options.plan = next()
    else if (arg === '--profile-path') options.profile_path = next()
    else if (arg === '--artifact-dir') options.artifact_dir = next()
    else if (arg === '--monitor-url') options.monitor_url = next()
    else if (arg === '--monitor-token-env') options.monitor_token_env = next()
    else if (arg === '--timeout-ms') options.timeout_ms = Number(next()) || options.timeout_ms
    else if (arg === '--info-json-file') options.info_json_file = next()
    else if (arg === '--no-artifact') options.write_artifact = false
    else if (arg === '--no-monitor-push') options.push_monitor = false
    else if (arg === '--skip-whoami') options.skip_whoami = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`Unknown argument: ${arg}`)
  }

  return options
}

function usage() {
  return [
    'Usage: node scripts/measure-d1-capacity.mjs [options]',
    '',
    'Options:',
    '  --database <name>           D1 database name. Default: huyvan-analytics-db',
    '  --config <path>             Wrangler config. Default: apps/worker-api/wrangler.toml',
    '  --profile <name>            profiles.local.json key. Default: DuAn_shophuyvan-analytics',
    '  --plan <free|paid>          Active D1 plan for thresholding. Default: free',
    '  --monitor-url <url>         Optional maintenance endpoint to probe with measured size',
    '  --monitor-token-env <name>  Env var holding maintenance token. Default: D1_RETENTION_RUN_TOKEN',
    '  --info-json-file <path>     Use captured wrangler d1 info JSON instead of calling wrangler',
    '  --no-monitor-push           Do not call monitor endpoint even when URL is provided',
    '  --no-artifact               Do not write runtime artifact JSON',
    '  --skip-whoami               Skip Cloudflare account preflight'
  ].join('\n')
}

function parseJson(text, label) {
  try {
    return JSON.parse(String(text || '').replace(/^\uFEFF/, ''))
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error.message}`)
  }
}

function loadProfile(options) {
  const profilePath = absolutePath(options.profile_path)
  if (!existsSync(profilePath)) {
    throw new Error(`profiles.local.json not found: ${profilePath}`)
  }
  const profiles = parseJson(readFileSync(profilePath, 'utf8'), 'profiles.local.json')
  const profile = profiles?.[options.profile]
  if (!profile) {
    throw new Error(`Missing profile '${options.profile}' in ${profilePath}`)
  }
  const token = cleanText(profile.cf_api_token)
  const accountId = cleanText(profile.cf_account_id)
  if (!token || !accountId) {
    throw new Error(`Profile '${options.profile}' is missing cf_api_token or cf_account_id`)
  }
  return { token, account_id: accountId, profile_path: profilePath }
}

function runCommand(command, args, options = {}) {
  let spawnCommand = command
  let spawnArgs = args
  if (process.platform === 'win32') {
    spawnCommand = 'cmd.exe'
    spawnArgs = ['/d', '/s', '/c', [command, ...args].map(quoteCmdArg).join(' ')]
  }
  const result = spawnSync(spawnCommand, spawnArgs, {
    cwd: REPO_ROOT,
    env: options.env || process.env,
    encoding: 'utf8',
    timeout: options.timeout_ms || 120000,
    shell: false
  })
  const stdout = cleanText(result.stdout)
  const stderr = cleanText(result.stderr)
  if (result.error) {
    throw new Error(`${command} failed to start: ${result.error.message}`)
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit ${result.status}\n${stderr || stdout}`)
  }
  return stdout
}

function quoteCmdArg(value) {
  const text = String(value ?? '')
  if (!/[ \t"&<>|^]/.test(text)) return text
  return `"${text.replace(/"/g, '""')}"`
}

function parseBytesValue(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value)
  }
  const text = cleanText(value).toLowerCase().replace(/,/g, '')
  if (!text) return null
  const numeric = Number(text)
  if (Number.isFinite(numeric) && numeric >= 0) return Math.round(numeric)
  const match = text.match(/^([0-9]+(?:\.[0-9]+)?)\s*(b|bytes?|kb|mb|gb|tb|kib|mib|gib|tib)$/i)
  if (!match) return null
  const amount = Number(match[1])
  const factors = {
    b: 1,
    byte: 1,
    bytes: 1,
    kb: 1000,
    mb: 1000 ** 2,
    gb: 1000 ** 3,
    tb: 1000 ** 4,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4
  }
  return Math.round(amount * factors[match[2].toLowerCase()])
}

function scoreSizeKey(path) {
  const key = path.toLowerCase()
  if (/(database|db).*size.*bytes/.test(key)) return 100
  if (/size.*bytes/.test(key)) return 90
  if (/(database|db).*size/.test(key)) return 80
  if (/file_size|filesize/.test(key)) return 70
  if (/(current|used).*size/.test(key)) return 60
  if (/(size|storage)/.test(key)) return 40
  return 0
}

function collectSizeCandidates(value, path = '', candidates = []) {
  if (value === null || value === undefined) return candidates
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectSizeCandidates(item, `${path}[${index}]`, candidates))
    return candidates
  }
  if (typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      const nestedPath = path ? `${path}.${key}` : key
      collectSizeCandidates(nested, nestedPath, candidates)
    }
    return candidates
  }

  const bytes = parseBytesValue(value)
  const score = scoreSizeKey(path)
  if (bytes !== null && score > 0) {
    candidates.push({ path, bytes, score })
  }
  return candidates
}

function extractD1SizeBytesFromInfo(info) {
  const candidates = collectSizeCandidates(info)
    .sort((left, right) => right.score - left.score || right.bytes - left.bytes)
  if (!candidates.length) {
    return { size_bytes: null, size_source_path: '', candidates: [] }
  }
  return {
    size_bytes: candidates[0].bytes,
    size_source_path: candidates[0].path,
    candidates: candidates.slice(0, 5)
  }
}

function timestampForFile(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-')
}

function writeArtifact(report, options) {
  if (!options.write_artifact) return ''
  const artifactDir = absolutePath(options.artifact_dir)
  mkdirSync(artifactDir, { recursive: true })
  const artifactPath = join(artifactDir, `d1-capacity-${timestampForFile(new Date())}.json`)
  writeFileSync(artifactPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return artifactPath
}

async function pushToMonitor(report, options) {
  const monitorUrl = cleanText(options.monitor_url)
  if (!monitorUrl || !options.push_monitor) {
    return { status: 'skipped', reason: monitorUrl ? 'disabled' : 'monitor_url_missing' }
  }
  const token = cleanText(process.env[options.monitor_token_env])
  if (!token) {
    return { status: 'skipped', reason: `${options.monitor_token_env}_missing` }
  }

  const url = new URL(monitorUrl)
  url.searchParams.set('size_bytes', String(report.size_bytes))
  url.searchParams.set('plan', report.plan)
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      'X-Maintenance-Token': token,
      'X-SHV-Actor': 'd1_capacity_measure_script'
    }
  })
  const body = await response.json().catch(() => ({}))
  return {
    status: response.ok ? 'ok' : 'failed',
    http_status: response.status,
    alert_level: cleanText(body.alert_level || body.status),
    monitor_status: cleanText(body.status),
    monitor_source: cleanText(body.source)
  }
}

async function measureD1Capacity(options) {
  const profile = loadProfile(options)
  const env = { ...process.env, CLOUDFLARE_API_TOKEN: profile.token }
  const configPath = absolutePath(options.config)
  if (!existsSync(configPath)) throw new Error(`Wrangler config not found: ${configPath}`)

  if (!options.skip_whoami && !options.info_json_file) {
    const whoami = runCommand(NPX_COMMAND, ['wrangler', 'whoami', '--config', configPath], {
      env,
      timeout_ms: options.timeout_ms
    })
    if (!whoami.includes(profile.account_id)) {
      throw new Error(`Cloudflare account mismatch. Expected ${profile.account_id}`)
    }
  }

  const infoJson = options.info_json_file
    ? readFileSync(absolutePath(options.info_json_file), 'utf8')
    : runCommand(NPX_COMMAND, ['wrangler', 'd1', 'info', options.database, '--json', '--config', configPath], {
        env,
        timeout_ms: options.timeout_ms
      })
  const info = parseJson(infoJson, 'wrangler d1 info')
  const extracted = extractD1SizeBytesFromInfo(info)
  if (extracted.size_bytes === null) {
    throw new Error('Could not find database size in wrangler d1 info JSON')
  }

  const capacity = buildD1CapacityReport({
    plan: options.plan,
    size_bytes: extracted.size_bytes,
    source: 'wrangler_d1_info'
  })
  const report = {
    ok: true,
    measured_at: new Date().toISOString(),
    database: options.database,
    wrangler_config: configPath,
    profile: options.profile,
    cloudflare_account_id: profile.account_id,
    size_source_path: extracted.size_source_path,
    size_candidates: extracted.candidates,
    ...capacity
  }
  const monitor_push = await pushToMonitor(report, options)
  const artifact_path = writeArtifact({ ...report, monitor_push }, options)
  return { ...report, monitor_push, artifact_path }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(`${usage()}\n`)
    return
  }
  const result = await measureD1Capacity(options)
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] || '').href
if (isMain) {
  main().catch(error => {
    process.stderr.write(`${error?.message || String(error)}\n`)
    process.exitCode = 1
  })
}

export {
  collectSizeCandidates,
  extractD1SizeBytesFromInfo,
  measureD1Capacity,
  parseArgs,
  parseBytesValue
}
