// Project-owned build validation only. No upload, deployment, migration or provider credential.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkProjectOperations, ROOT } from './check-project-operations.mjs';

export const WRANGLER_VERSION = '4.71.0';
const CONFIG = 'services/app/wrangler.toml';
const SHA = /^[a-f0-9]{40}$/i;
function requireCheck(condition, reason) {
  if (!condition) throw new Error('SHV_BUILD_' + reason);
}
export function parseBuildArgs(args) {
  requireCheck(args.length === 2 || args.length === 3, 'ARGUMENTS');
  requireCheck(args[0] === '--source-sha' && SHA.test(args[1]), 'SOURCE_SHA_REQUIRED');
  requireCheck(args.length === 2 || args[2] === '--online-deps', 'ARGUMENTS');
  return {sourceSha: args[1].toLowerCase(), offline: args.length === 2};
}
function inside(base, candidate) {
  const relative = path.relative(base, candidate);
  return Boolean(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}
function scratchRoot(root, env) {
  const ci = env.GITHUB_ACTIONS === 'true';
  const candidate = ci ? env.RUNNER_TEMP : env.SHV_TEST_RUN_ROOT;
  requireCheck(candidate && path.isAbsolute(candidate) && fs.existsSync(candidate), 'SCRATCH_REQUIRED');
  const real = fs.realpathSync(candidate);
  requireCheck(fs.lstatSync(candidate).isDirectory() && !fs.lstatSync(candidate).isSymbolicLink() &&
    !inside(fs.realpathSync(root), real) && real !== fs.realpathSync(root), 'SCRATCH_UNSAFE');
  if (!ci) {
    const base = path.resolve(root, '..', 'output', 'test-tmp');
    requireCheck(fs.existsSync(base) && inside(fs.realpathSync(base), real) &&
      path.dirname(real) === fs.realpathSync(base), 'SCRATCH_OUTSIDE_RUN_ROOT');
  }
  return real;
}
function childEnvironment() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^(?:CLOUDFLARE_|CF_|WRANGLER_|GIT_|GH_TOKEN$|GITHUB_TOKEN$|NODE_AUTH_TOKEN$|NPM_TOKEN$)/i.test(key)) env[key] = value;
  }
  return {...env, CI:'true', WRANGLER_SEND_METRICS:'false'};
}
function native(executable, args, cwd, env, label, timeout = 120000) {
  // Windows npm and Wrangler are .cmd launchers. Their arguments below are fixed
  // tokens, never the caller's SHA/path or arbitrary shell input.
  const windowsWrapper = process.platform === 'win32' && ['npm', 'wrangler'].includes(executable);
  if (windowsWrapper) requireCheck(args.every(arg => /^[A-Za-z0-9_./=@-]+$/.test(arg)), 'UNSAFE_WRAPPER_ARGUMENT');
  const command = windowsWrapper ? 'cmd.exe' : executable;
  const argv = windowsWrapper ? ['/d', '/c', [executable + '.cmd', ...args].join(' ')] : args;
  const result = spawnSync(command, argv, {cwd, env, encoding:'utf8', windowsHide:true,
    timeout, maxBuffer:8 * 1024 * 1024, stdio:['ignore','pipe','pipe']});
  requireCheck(!result.error && result.status === 0, label + '_FAILED');
  return result.stdout.trim();
}
function digest(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
export function assertWorkerConfig(text, operations) {
  const head = text.split(/^\s*\[/m)[0];
  for (const [key, expected] of [['name', operations.worker], ['account_id', operations.accountId], ['main', 'src/index.ts']]) {
    const values = [...head.matchAll(new RegExp('^\\s*' + key + '\\s*=\\s*"([^"\\r\\n]+)"\\s*(?:#.*)?$', 'gm'))];
    requireCheck(values.length === 1 && values[0][1] === expected, 'COMMITTED_CONFIG_MISMATCH');
  }
}
function outputHashes(root, relative = '') {
  const result = [];
  for (const entry of fs.readdirSync(path.join(root, relative), {withFileTypes:true})) {
    const rel = path.join(relative, entry.name);
    const file = path.join(root, rel);
    requireCheck(!entry.isSymbolicLink(), 'UNSAFE_OUTPUT');
    if (entry.isDirectory()) result.push(...outputHashes(root, rel));
    else {
      requireCheck(entry.isFile(), 'UNSAFE_OUTPUT');
      result.push({path:rel.split(path.sep).join('/'), bytes:fs.statSync(file).size, sha256:digest(file)});
    }
  }
  return result.sort((a,b) => a.path.localeCompare(b.path));
}
export function buildDryRun({sourceSha, offline}, root = ROOT) {
  requireCheck(SHA.test(sourceSha) && typeof offline === 'boolean', 'SOURCE_SHA_REQUIRED');
  const operations = checkProjectOperations(root);
  requireCheck(operations.releaseReady === false && operations.lane === 'main-api', 'OPERATION_SCOPE');
  const env = childEnvironment();
  const git = (args,label) => native('git',args,root,env,label);
  const commit = git(['rev-parse', sourceSha + '^{commit}'],'SOURCE');
  requireCheck(commit === sourceSha.toLowerCase(), 'SOURCE_IDENTITY');
  const originMain = git(['rev-parse','refs/remotes/origin/main'],'ORIGIN_MAIN');
  git(['merge-base','--is-ancestor',commit,originMain],'SOURCE_NOT_ON_MAIN');
  const tree = git(['rev-parse',commit + '^{tree}'],'SOURCE_TREE');
  const run = fs.mkdtempSync(path.join(scratchRoot(root,process.env),'shv-main-api-'));
  try {
    const source = path.join(run,'source');
    const bundle = path.join(run,'bundle');
    const archive = path.join(run,'source.tar');
    fs.mkdirSync(source);
    git(['archive','--format=tar','--output=' + archive,commit],'ARCHIVE');
    native('tar',['-xf',archive,'-C',source],run,env,'EXTRACT');
    const blobs = {};
    for (const rel of [CONFIG,'package.json','package-lock.json','services/app/src/modules/ops/cron-reconciler.service.ts']) {
      const file = path.join(source,rel);
      requireCheck(fs.lstatSync(file).isFile() && !fs.lstatSync(file).isSymbolicLink(), 'SOURCE_FILE_UNSAFE');
      const actual = git(['hash-object','--no-filters',file],'SOURCE_HASH');
      requireCheck(actual === git(['rev-parse',commit + ':' + rel],'SOURCE_BLOB'), 'SOURCE_BLOB_MISMATCH');
      blobs[rel] = digest(file);
    }
    assertWorkerConfig(fs.readFileSync(path.join(source,CONFIG),'utf8'),operations);
    const isolated = path.join(run,'tool-config');
    fs.mkdirSync(isolated);
    const wranglerEnv = {...env, HOME:isolated, USERPROFILE:isolated, XDG_CONFIG_HOME:isolated,
      WRANGLER_LOG_PATH:path.join(run,'wrangler-logs')};
    const wranglerVersion = native('wrangler',['--version'],source,wranglerEnv,'WRANGLER_VERSION');
    requireCheck(wranglerVersion === WRANGLER_VERSION,'WRANGLER_VERSION_MISMATCH');
    const npmVersion = native('npm',['--version'],source,env,'NPM_VERSION');
    native('npm',['ci',...(offline ? ['--offline'] : []),'--omit=dev','--ignore-scripts','--no-audit','--no-fund'],source,env,'LOCKED_INSTALL');
    // Align cwd with the configuration directory so all output paths resolve identically.
    native('wrangler',['deploy','--dry-run','--config','wrangler.toml','--outdir','../../../bundle'],path.join(source,'services','app'),wranglerEnv,'DRY_RUN');
    const outputs = outputHashes(bundle);
    requireCheck(outputs.some(x=>x.path==='index.js' && x.bytes>0),'WORKER_BUNDLE_MISSING');
    return {schema:'shv-main-api-build-validation/v1',status:'PASS_DRY_RUN',
      sourceSha:commit, sourceTree:tree, originMainLocal:originMain, sourceArchiveSha256:digest(archive),
      sourceBlobsSha256:blobs, lane:operations.lane, worker:operations.worker, accountId:operations.accountId,
      nodeVersion:process.version, npmVersion, wranglerVersion, dependencyInstall:offline?'offline-lock':'online-lock',
      outputs, releaseReady:false, artifactRetained:false, productionWrites:0, checkedAtUtc:new Date().toISOString()};
  } finally {
    fs.rmSync(run,{recursive:true,force:true,maxRetries:3,retryDelay:100});
    requireCheck(!fs.existsSync(run),'CLEANUP_FAILED');
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.stdout.write(JSON.stringify(buildDryRun(parseBuildArgs(process.argv.slice(2)))) + '\n'); }
  catch(error) {
    process.stderr.write(JSON.stringify({status:'BLOCKED',releaseReady:false,
      reason:/^SHV_BUILD_[A-Z_]+$/.test(error.message)?error.message:'SHV_BUILD_VALIDATION_FAILED'}) + '\n');
    process.exitCode=2;
  }
}
