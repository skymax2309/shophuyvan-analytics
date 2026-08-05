import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const currentDir = path.dirname(fileURLToPath(import.meta.url))
export const repoRoot = path.resolve(currentDir, '..', '..')
export const workerDir = path.join(repoRoot, 'apps', 'worker-api')

function npxInvocation(args) {
  if (process.platform !== 'win32') return { command: 'npx', args }
  const npxCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js')
  if (!fs.existsSync(npxCli)) throw new Error('windows_npx_cli_missing')
  return { command: process.execPath, args: [npxCli, ...args] }
}

export function assertCloudflareEnvironment() {
  if (!String(process.env.CLOUDFLARE_API_TOKEN || '').trim()) {
    throw new Error('missing_cloudflare_api_token')
  }
  if (!String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim()) {
    throw new Error('missing_cloudflare_account_id')
  }
}

export function runWrangler(args, options = {}) {
  assertCloudflareEnvironment()
  const invocation = npxInvocation(['wrangler', ...args])
  const result = spawnSync(invocation.command, invocation.args, {
    cwd: workerDir,
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe']
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || '').slice(-4000)
    throw new Error(`wrangler_failed:${args.slice(0, 3).join(':')}:${detail}`)
  }
  return String(result.stdout || '')
}

function parseWranglerJson(stdout) {
  const text = String(stdout || '').trim()
  if (!text) return []
  const arrayStart = text.indexOf('[')
  const objectStart = text.indexOf('{')
  const start = arrayStart >= 0 && objectStart >= 0
    ? Math.min(arrayStart, objectStart)
    : Math.max(arrayStart, objectStart)
  if (start < 0) throw new Error('wrangler_json_missing')
  return JSON.parse(text.slice(start))
}

export function queryD1(database, sql) {
  const commandSql = String(sql || '').replace(/[\r\n\t]+/g, ' ').trim()
  const stdout = runWrangler([
    'd1', 'execute', database, '--remote', '--command', commandSql, '--json'
  ])
  const payload = parseWranglerJson(stdout)
  const first = Array.isArray(payload) ? payload[0] : payload
  if (!first?.success) throw new Error(`d1_query_failed:${database}`)
  return {
    results: first.results || [],
    meta: first.meta || {}
  }
}

export function infoD1(database) {
  return parseWranglerJson(runWrangler([
    'd1', 'info', database, '--json'
  ]))
}

export function executeD1File(database, filePath) {
  const stdout = runWrangler([
    'd1', 'execute', database, '--remote', '--file', path.resolve(filePath), '--json', '--yes'
  ])
  return parseWranglerJson(stdout)
}

export function exportD1Table(database, table, outputPath) {
  runWrangler([
    'd1', 'export', database, '--remote', '--table', table, '--output', path.resolve(outputPath)
  ], { inherit: true })
}

export function putR2Object(bucket, key, filePath, contentType = '') {
  const args = ['r2', 'object', 'put', `${bucket}/${key}`, '--remote', '--file', path.resolve(filePath)]
  if (contentType) args.push('--content-type', contentType)
  runWrangler(args, { inherit: true })
}

export function getR2Object(bucket, key, outputPath) {
  runWrangler([
    'r2', 'object', 'get', `${bucket}/${key}`, '--remote', '--file', path.resolve(outputPath)
  ], { inherit: true })
}

export function sha256File(filePath) {
  const hash = createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex').toUpperCase()
}

export function sqlValue(value) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return `'${String(value).replaceAll("'", "''")}'`
}

export function ensureRuntimeDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true })
  return dirPath
}

export function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

export function bangkokDateString(date = new Date()) {
  return new Date(date.getTime() + (7 * 60 * 60 * 1000)).toISOString().slice(0, 10)
}

export function timestamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-')
}
