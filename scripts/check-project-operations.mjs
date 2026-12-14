// Project-owned R39 metadata gate. No provider credentials, network, writes or deploy.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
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
// Explicit, local-only recovery check. The default metadata check and its CI
// callers stay unchanged. A passing recovery check never authorizes release.
const HEX256 = /^[a-f0-9]{64}$/i;
const GIT_SHA = /^[a-f0-9]{40}$/;
const WORK_ID = /^SHV-[A-Z0-9-]+-\d{8}$/;
const CANDIDATE_FILES = ['index.js', 'index.js.map', 'rollback-baseline.json', 'source.tar', 'wrangler.toml'];
const REFERENCE_FILES = ['build-validation.json', 'source.tar'];
const REFERENCE_STATUS = 'LOCAL_REFERENCE_SOURCE_RECOVERY_VERIFIED_NOT_LIVE_BINARY_BACKUP';
const RESTORE_STATUS = 'PASS_ISOLATED_SOURCE_RESTORE_AND_REBUILD';

function checkpointCheck(condition, reason) {
  requireCheck(condition, 'CHECKPOINT_' + reason);
}

function equalHash(a, b) {
  return typeof a === 'string' && typeof b === 'string' &&
    HEX256.test(a) && HEX256.test(b) && a.toLowerCase() === b.toLowerCase();
}

function digest(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

// Reject links/junctions at every component, not just the leaf. The CLI
// resolves state/evidence from the actual sibling project root, never from
// caller-supplied absolute checkpoint or evidence paths.
function checkpointPath(root, relative, directory = false) {
  checkpointCheck(typeof relative === 'string' &&
    relative.split('/').every(s => /^[A-Za-z0-9_.-]+$/.test(s) && s !== '.' && s !== '..'), 'PATH');
  let current = fs.realpathSync(root);
  const parts = relative.split('/');
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    const info = fs.lstatSync(current);
    checkpointCheck(!info.isSymbolicLink() && path.relative(current, fs.realpathSync(current)) === '' &&
      (directory || i < parts.length - 1 ? info.isDirectory() : info.isFile()), 'FILE_TYPE');
  }
  return current;
}

function sealedJson(root, relative, expectedSha) {
  const file = checkpointPath(root, relative);
  checkpointCheck(fs.statSync(file).size <= 2 * 1024 * 1024, 'JSON_SIZE');
  const bytes = fs.readFileSync(file);
  checkpointCheck(equalHash(digest(bytes), expectedSha), 'JSON_DIGEST');
  return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
}

function payloadMap(files, expectedNames) {
  checkpointCheck(Array.isArray(files) && files.length === expectedNames.length, 'PAYLOAD_SET');
  const entries = new Map();
  for (const item of files) {
    checkpointCheck(item && expectedNames.includes(item.path) && !entries.has(item.path) &&
      Number.isSafeInteger(item.bytes) && item.bytes > 0 && item.bytes <= 64 * 1024 * 1024 &&
      typeof item.sha256 === 'string' && HEX256.test(item.sha256), 'PAYLOAD_SET');
    entries.set(item.path, item);
  }
  return entries;
}

function samePayloads(files, expected, names) {
  const actual = payloadMap(files, names);
  return [...expected].every(([name, item]) =>
    actual.get(name)?.bytes === item.bytes && equalHash(actual.get(name)?.sha256, item.sha256));
}

export function verifyCheckpointDirectory(root, relative, manifestSha, expectedNames) {
  const dir = checkpointPath(root, relative, true);
  const manifest = sealedJson(root, relative + '/manifest.json', manifestSha);
  const files = payloadMap(manifest.files, expectedNames);
  checkpointCheck(fs.readdirSync(dir).sort().join('|') === [...expectedNames, 'manifest.json'].sort().join('|'),
    'DIRECTORY_SET');
  for (const [name, item] of files) {
    const file = checkpointPath(root, relative + '/' + name);
    checkpointCheck(fs.statSync(file).size === item.bytes, 'PAYLOAD_SIZE');
    const bytes = fs.readFileSync(file);
    checkpointCheck(bytes.length === item.bytes && equalHash(digest(bytes), item.sha256), 'PAYLOAD_DIGEST');
  }
  return {manifest, files};
}

export function validateCheckpointRecords(work, ops, candidate, reference, receipts) {
  const state = work.r39ProjectOwnedMainApi20261214;
  checkpointCheck(work.status === 'ACTIVE' && work.repo === 'analytics' && work.scope === 'project' &&
    WORK_ID.test(work.id) && state?.round === 'R39' && state.releaseReady === false &&
    state.remoteBackupVerified === false && state.rollbackCheckpointVerified === false &&
    state.rollbackReferenceLiveBinaryHashVerified === false && state.artifactRetained === true &&
    state.liveRollbackExecuted === false && state.deployed === false &&
    ops.ok === true && ops.releaseReady === false && ops.lane === 'main-api', 'STATE');
  const c = candidate.manifest;
  const r = reference.manifest;
  for (const m of [c, r]) {
    checkpointCheck(m.projectId === ops.projectId && m.workId === work.id &&
      m.accountId === ops.accountId && m.worker === ops.worker && m.lane === ops.lane &&
      GIT_SHA.test(m.sourceSha ?? '') && GIT_SHA.test(m.sourceTree ?? '') &&
      m.releaseReady === false && m.productionWrites === 0 && m.migrations === 0, 'IDENTITY');
  }
  checkpointCheck(c.schema === 'shv-local-main-api-checkpoint/v1' &&
    c.status === 'LOCAL_CANDIDATE_NOT_RELEASE_APPROVAL' && c.round === 'R39' &&
    c.sourceSha === state.sourceSha && c.rollbackCandidateVersion === state.activeVersionId &&
    c.destination?.remoteReadbackVerified === false && c.destination?.immutableRemote === false &&
    equalHash(c.workerSha256, state.workerBundleSha256) &&
    equalHash(c.workerSha256, candidate.files.get('index.js')?.sha256), 'CANDIDATE');
  checkpointCheck(r.schema === 'shv-local-production-reference-source/v1' &&
    r.status === REFERENCE_STATUS && r.sourceSha === state.rollbackReferenceSourceSha &&
    r.sourceSha !== c.sourceSha && r.remoteMainSha === c.sourceSha &&
    r.live?.id === state.activeVersionId && r.live?.number === state.rollbackVersionNumber &&
    r.live?.trafficPercent === 100 && state.rollbackVersionTrafficPercent === 100 &&
    r.uploadSizeMatches === true && r.liveBinaryHashVerified === false &&
    r.remoteBackupVerified === false && r.rollbackCheckpointVerified === false &&
    equalHash(r.sourceArchiveSha256, reference.files.get('source.tar')?.sha256), 'REFERENCE');

  const {backup, restore, referenceReadback, referenceBuild} = receipts;
  checkpointCheck(backup.status === 'LOCAL_BACKUP_READBACK_PASS' &&
    backup.sourceSha === c.sourceSha && equalHash(backup.manifestSha256, state.localCheckpointManifestSha256) &&
    equalHash(backup.workerSha256, c.workerSha256) && backup.rollbackCandidateVersion === state.activeVersionId &&
    samePayloads(backup.files, candidate.files, CANDIDATE_FILES) &&
    backup.productionWrites === 0 && backup.releaseReady === false &&
    backup.remoteBackupVerified === false && backup.rollbackCheckpointVerified === false, 'BACKUP_RECEIPT');
  checkpointCheck(restore.schema === 'shv-main-api-isolated-restore/v1' &&
    restore.status === RESTORE_STATUS && restore.status === state.localRestoreStatus &&
    restore.projectId === ops.projectId && restore.lane === ops.lane && restore.sourceSha === c.sourceSha &&
    equalHash(restore.manifestSha256, state.localCheckpointManifestSha256) &&
    equalHash(restore.restoredWorkerSha256, c.workerSha256) && restore.rebuildHashMatch === true &&
    restore.checkpointHashVerification === 'PASS' && restore.workerSyntax === 'PASS' &&
    restore.lockedInstall === 'PASS' && restore.testArtifactGate === 'PASS' &&
    restore.productionWrites === 0 && restore.liveRollbackExecuted === false &&
    restore.remoteBackupVerified === false && restore.releaseReady === false, 'RESTORE_RECEIPT');
  checkpointCheck(referenceReadback.status === REFERENCE_STATUS &&
    referenceReadback.referenceSourceSha === r.sourceSha &&
    equalHash(referenceReadback.manifestSha256, state.rollbackReferenceManifestSha256) &&
    referenceReadback.liveVersionId === r.live.id && referenceReadback.liveVersionNumber === r.live.number &&
    equalHash(referenceReadback.rebuiltWorkerSha256, r.rebuiltWorkerSha256) &&
    referenceReadback.rebuiltWorkerBytes === r.rebuiltWorkerBytes &&
    samePayloads(referenceReadback.verifiedFiles, reference.files, REFERENCE_FILES) &&
    referenceReadback.uploadSizeMatches === true && referenceReadback.productionWrites === 0 &&
    referenceReadback.liveBinaryHashVerified === false && referenceReadback.remoteBackupVerified === false &&
    referenceReadback.rollbackCheckpointVerified === false && referenceReadback.releaseReady === false, 'REFERENCE_RECEIPT');
  const rebuilt = referenceBuild.outputs?.filter(x => x.path === 'index.js');
  checkpointCheck(referenceBuild.schema === 'shv-main-api-build-validation/v1' &&
    referenceBuild.status === 'PASS_DRY_RUN' && referenceBuild.sourceSha === r.sourceSha &&
    referenceBuild.sourceTree === r.sourceTree && referenceBuild.lane === ops.lane &&
    referenceBuild.worker === ops.worker && referenceBuild.accountId === ops.accountId &&
    equalHash(referenceBuild.sourceArchiveSha256, r.sourceArchiveSha256) &&
    rebuilt?.length === 1 && rebuilt[0].bytes === r.rebuiltWorkerBytes &&
    equalHash(rebuilt[0].sha256, r.rebuiltWorkerSha256) &&
    referenceBuild.productionWrites === 0 && referenceBuild.releaseReady === false &&
    referenceBuild.artifactRetained === false, 'REFERENCE_BUILD');
}

function checkpointGit(root, args, binary = false) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const output = execFileSync('git', args, {cwd: root, env, timeout: 20000,
    maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore']});
  return binary ? output : output.toString('utf8').trim();
}

export function checkLocalMainApiCheckpoints(workId, root = ROOT) {
  checkpointCheck(typeof workId === 'string' && WORK_ID.test(workId), 'WORK_ID');
  const ops = checkProjectOperations(root);
  const projectRoot = path.resolve(root, '..');
  const workFile = checkpointPath(projectRoot, 'state/work-items/' + workId + '.json');
  checkpointCheck(fs.statSync(workFile).size <= 2 * 1024 * 1024, 'STATE_SIZE');
  const work = JSON.parse(fs.readFileSync(workFile, 'utf8').replace(/^\uFEFF/, ''));
  const state = work.r39ProjectOwnedMainApi20261214;
  checkpointCheck(work.id === workId && state && GIT_SHA.test(state.sourceSha ?? '') &&
    GIT_SHA.test(state.rollbackReferenceSourceSha ?? '') &&
    Number.isSafeInteger(state.rollbackVersionNumber) && state.rollbackVersionNumber > 0, 'WORK_SCOPE');
  const base = 'runtime/backups/' + ops.lane + '/';
  checkpointCheck(state.localCheckpointPath === base + 'r39-' + state.sourceSha &&
    state.rollbackReferencePath === base + 'r39-production-reference-v' + state.rollbackVersionNumber + '-' +
      state.rollbackReferenceSourceSha, 'CHECKPOINT_PATH_SCOPE');
  const candidate = verifyCheckpointDirectory(projectRoot, state.localCheckpointPath,
    state.localCheckpointManifestSha256, CANDIDATE_FILES);
  const reference = verifyCheckpointDirectory(projectRoot, state.rollbackReferencePath,
    state.rollbackReferenceManifestSha256, REFERENCE_FILES);
  const evidence = (relative, hash) => {
    checkpointCheck(typeof relative === 'string' && /^output\/evidence\/agent-sessions\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.json$/.test(relative), 'EVIDENCE_PATH');
    return sealedJson(projectRoot, relative, hash);
  };
  const receipts = {
    backup: evidence(state.localBackupReadbackEvidence, state.localBackupReadbackEvidenceSha256),
    restore: evidence(state.isolatedRestoreEvidence, state.isolatedRestoreEvidenceSha256),
    referenceReadback: evidence(state.rollbackReferenceEvidence, state.rollbackReferenceEvidenceSha256),
    referenceBuild: sealedJson(projectRoot, state.rollbackReferencePath + '/build-validation.json',
      reference.files.get('build-validation.json').sha256)
  };
  validateCheckpointRecords(work, ops, candidate, reference, receipts);
  const originMain = checkpointGit(root, ['rev-parse', 'refs/remotes/origin/main']);
  checkpointCheck(GIT_SHA.test(originMain), 'ORIGIN_MAIN');
  for (const checkpoint of [candidate, reference]) {
    const {sourceSha, sourceTree} = checkpoint.manifest;
    checkpointCheck(checkpointGit(root, ['rev-parse', sourceSha + '^{commit}']) === sourceSha &&
      checkpointGit(root, ['rev-parse', sourceSha + '^{tree}']) === sourceTree, 'GIT_IDENTITY');
    checkpointGit(root, ['merge-base', '--is-ancestor', sourceSha, originMain]);
    const archive = checkpointGit(root, ['archive', '--format=tar', sourceSha], true);
    const file = checkpoint.files.get('source.tar');
    checkpointCheck(archive.length === file.bytes && equalHash(digest(archive), file.sha256), 'GIT_ARCHIVE');
  }
  checkpointGit(root, ['merge-base', '--is-ancestor', reference.manifest.sourceSha, candidate.manifest.sourceSha]);
  return {ok: true, status: 'LOCAL_CHECKPOINT_INTEGRITY_PASS_RELEASE_HOLD', workId,
    projectId: ops.projectId, accountId: ops.accountId, worker: ops.worker, lane: ops.lane,
    candidateSourceSha: candidate.manifest.sourceSha, candidatePayloads: candidate.files.size,
    referenceSourceSha: reference.manifest.sourceSha, referencePayloads: reference.files.size,
    rollbackVersionId: reference.manifest.live.id, rollbackVersionNumber: reference.manifest.live.number,
    exactGitArchivesVerified: true, localRestoreEvidenceVerified: true, originMainLocal: originMain,
    liveBinaryHashVerified: false, remoteBackupVerified: false, rollbackCheckpointVerified: false,
    releaseReady: false, productionWrites: 0, checkedAtUtc: new Date().toISOString()};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    requireCheck(args.length === 0 || (args.length === 2 && args[0] === '--local-checkpoints'), 'ARGUMENTS');
    const result = args.length ? checkLocalMainApiCheckpoints(args[1]) : checkProjectOperations();
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    process.stderr.write(JSON.stringify({ok: false, status: 'INVALID', releaseReady: false,
      reason: /^SHV_OPERATIONS_[A-Z_]+$/.test(error.message) ? error.message : 'SHV_OPERATIONS_CHECK_FAILED'}) + '\n');
    process.exitCode = 2;
  }
}
