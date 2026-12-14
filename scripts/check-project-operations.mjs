// Project-owned R39 metadata gate. No provider credentials, network, writes or deploy.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONTRACT_PATH = '.project/operations.json';
const WRITE_ROLES = ['deploy', 'backup', 'restore', 'rollback'];

function requireCheck(condition, reason) {
  if (!condition) throw new Error('SHV_OPERATIONS_' + reason);
}
function exactKeys(value, keys, reason) {
  requireCheck(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join('|') === [...keys].sort().join('|'), reason);
}
function safeFile(root, relative) {
  requireCheck(typeof relative === 'string' && relative.length > 0 &&
    relative.split('/').every(s => /^[A-Za-z0-9_.-]+$/.test(s) && s !== '.' && s !== '..'),
    'UNSAFE_PATH');
  const base = fs.realpathSync(root);
  const absolute = path.join(base, relative);
  requireCheck(fs.existsSync(absolute), 'FILE_MISSING');
  const real = fs.realpathSync(absolute);
  const inside = path.relative(base, real);
  requireCheck(inside && !inside.startsWith('..' + path.sep) && inside !== '..' &&
    !path.isAbsolute(inside) && fs.lstatSync(absolute).isFile() &&
    !fs.lstatSync(absolute).isSymbolicLink(), 'UNSAFE_FILE');
  return real;
}
function readJson(root, relative) {
  return JSON.parse(fs.readFileSync(safeFile(root, relative), 'utf8').replace(/^\uFEFF/, ''));
}
function configValue(text, key) {
  const header = text.split(/^\s*\[/m)[0];
  const matches = [...header.matchAll(new RegExp('^\\s*' + key + '\\s*=\\s*"([^"\\r\\n]+)"\\s*(?:#.*)?$', 'gm'))];
  requireCheck(matches.length === 1, 'CONFIG_FIELD_' + key.toUpperCase());
  return matches[0][1];
}
function repositorySlug(root) {
  const origin = execFileSync('git', ['remote', 'get-url', 'origin'], {
    cwd: root, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore']
  }).trim();
  const match = origin.match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i);
  requireCheck(match, 'ORIGIN_NOT_GITHUB');
  return match[1];
}

export function validateOperationsContract(document, root = ROOT) {
  exactKeys(document, ['schemaVersion', 'projectId', 'name', 'repository', 'workflows',
    'cloudflare', 'operations', 'requiredSecretNames'], 'SCHEMA_FIELDS');
  requireCheck(document.schemaVersion === 1 &&
    document.projectId === readJson(root, 'package.json').name &&
    typeof document.name === 'string' && document.name.length > 0, 'PROJECT_IDENTITY');
  exactKeys(document.repository, ['host', 'slug', 'defaultBranch'], 'REPOSITORY_FIELDS');
  requireCheck(document.repository.host === 'github.com' &&
    document.repository.slug === repositorySlug(root) &&
    document.repository.defaultBranch === 'main', 'REPOSITORY_IDENTITY');
  exactKeys(document.workflows, ['ci'], 'WORKFLOW_SCOPE');
  requireCheck(document.workflows.ci === '.github/workflows/code-size-guard.yml', 'CI_WORKFLOW');
  safeFile(root, document.workflows.ci);

  exactKeys(document.cloudflare, ['accounts'], 'CLOUDFLARE_FIELDS');
  const accounts = document.cloudflare.accounts;
  requireCheck(Array.isArray(accounts) && accounts.length === 1, 'ACCOUNT_SCOPE');
  const account = accounts[0];
  exactKeys(account, ['ref', 'accountId', 'lanes'], 'ACCOUNT_FIELDS');
  requireCheck(account.ref === 'shophuyvan-main' && /^[a-f0-9]{32}$/.test(account.accountId) &&
    Array.isArray(account.lanes) && account.lanes.length === 1, 'LANE_SCOPE');
  const lane = account.lanes[0];
  exactKeys(lane, ['id', 'type', 'target', 'configFile'], 'LANE_FIELDS');
  requireCheck(lane.id === 'main-api' && lane.type === 'worker' &&
    lane.configFile === 'services/app/wrangler.toml', 'LANE_IDENTITY');
  const config = fs.readFileSync(safeFile(root, lane.configFile), 'utf8');
  requireCheck(lane.target === configValue(config, 'name') &&
    account.accountId === configValue(config, 'account_id'), 'WORKER_ACCOUNT_MISMATCH');
  safeFile(root, path.posix.join(path.posix.dirname(lane.configFile), configValue(config, 'main')));

  exactKeys(document.operations, ['ci', ...WRITE_ROLES], 'OPERATIONS_FIELDS');
  exactKeys(document.operations.ci, ['enabled', 'workflow'], 'CI_FIELDS');
  requireCheck(document.operations.ci.enabled === true && document.operations.ci.workflow === 'ci',
    'CI_OPERATION');
  for (const role of WRITE_ROLES) {
    exactKeys(document.operations[role], ['enabled'], 'WRITE_OPERATION_FIELDS');
    requireCheck(document.operations[role].enabled === false, 'WRITE_OPERATION_NOT_READY');
  }
  requireCheck(Array.isArray(document.requiredSecretNames) && document.requiredSecretNames.length === 0,
    'UNVERIFIED_SECRET_DECLARATION');
  return {
    ok: true,
    status: 'VALID_METADATA_ONLY',
    projectId: document.projectId,
    repository: document.repository.slug,
    branch: document.repository.defaultBranch,
    lane: lane.id,
    worker: lane.target,
    accountId: account.accountId,
    ciWorkflow: document.workflows.ci,
    releaseReady: false,
    disabledOperations: [...WRITE_ROLES],
    reason: 'Project-owned production executor, credentials, checkpoint and approval are not verified.'
  };
}
export function checkProjectOperations(root = ROOT) {
  return validateOperationsContract(readJson(root, CONTRACT_PATH), root);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(JSON.stringify(checkProjectOperations()) + '\n');
  } catch (error) {
    process.stderr.write(JSON.stringify({ok: false, status: 'INVALID', releaseReady: false,
      reason: /^SHV_OPERATIONS_[A-Z_]+$/.test(error.message) ? error.message : 'SHV_OPERATIONS_CHECK_FAILED'}) + '\n');
    process.exitCode = 2;
  }
}
