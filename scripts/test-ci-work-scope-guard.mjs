// Actual ephemeral Git repositories verify the portable CI rule, not mocked Git output.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { verifyCiRange } from './ci-work-scope-guard.mjs';

const root = process.env.SHV_TEST_RUN_ROOT;
if (!root || !fs.existsSync(root)) throw Error('SHV_TEST_RUN_ROOT_REQUIRED');
const workId = 'SHV-WORK-CI-SCOPE-20261115';
const declaration = 'governance/work-scopes/' + workId + '.json';
let count = 0;

function git(repo, ...args) {
  const result = spawnSync('git', args, {
    cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 30000, shell: false,
  });
  assert.equal(result.status, 0,
    'git ' + args[0] + ' ' + (result.stderr || result.error?.message || ''));
  return result.stdout.trim();
}
function write(repo, relative, content) {
  const target = path.join(repo, ...relative.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}
function newRepo() {
  const repo = path.join(root, 'ci-git-' + String(++count).padStart(2, '0'));
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.name', 'ShopHuyVan CI Local Test');
  git(repo, 'config', 'user.email', 'shv-ci-local@example.invalid');
  git(repo, 'config', 'commit.gpgsign', 'false');
  write(repo, 'README.md', 'baseline\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '-q', '-m', 'baseline');
  const base = git(repo, 'rev-parse', 'HEAD');
  const record = {
    schema: 'shv-ci-work-scope/v1', id: workId, repo: 'analytics',
    owner: 'local-ci-regression', baseCommit: base,
    paths: [declaration, 'src/example.js'],
  };
  return { repo, base, record };
}
function change(fixture, { trailer = 'Work-Id: ' + workId, manifest = true,
  pathToEdit = 'src/example.js', customManifest = null } = {}) {
  if (pathToEdit) write(fixture.repo, pathToEdit, 'export const example = true;\n');
  if (manifest) {
    write(fixture.repo, declaration,
      typeof customManifest === 'string' ? customManifest :
        JSON.stringify(customManifest || fixture.record, null, 2));
  }
  git(fixture.repo, 'add', '-A');
  git(fixture.repo, 'commit', '-q', '-m', 'local test commit', ...(trailer ? ['-m', trailer] : []));
  return git(fixture.repo, 'rev-parse', 'HEAD');
}
function verify(f, head) {
  return verifyCiRange({ base: f.base, head, cwd: f.repo });
}

test('actual Git: valid scoped commit passes with one WorkId trailer', () => {
  const f = newRepo();
  const head = change(f);
  const result = verify(f, head);
  assert.equal(result.status, 'PASS');
  assert.equal(result.commitCount, 1);
  assert.equal(result.checks[0].changedPaths, 2);
});

test('actual Git: missing WorkId is blocked', () => {
  const f = newRepo();
  assert.throws(() => verify(f, change(f, { trailer: '' })), /MISSING_OR_AMBIGUOUS_WORK_ID/);
});

test('actual Git: multiple WorkId trailers are blocked', () => {
  const f = newRepo();
  const trailers = 'Work-Id: ' + workId + '\nWork-Id: SHV-OTHER-20261115';
  assert.throws(() => verify(f, change(f, { trailer: trailers })), /MISSING_OR_AMBIGUOUS_WORK_ID/);
});

test('actual Git: scope manifest cannot claim a different WorkId', () => {
  const f = newRepo();
  const invalid = { ...f.record, id: 'SHV-OTHER-20261115' };
  assert.throws(() => verify(f, change(f, { customManifest: invalid })), /SCOPE_ID_OR_SCHEMA_MISMATCH/);
});

test('actual Git: unowned changed source is blocked', () => {
  const f = newRepo();
  assert.throws(() => verify(f, change(f, { pathToEdit: 'src/another-owner.js' })),
    /CHANGED_FILE_NOT_OWNED:src\/another-owner\.js/);
});

test('actual Git: malformed scope JSON is blocked', () => {
  const f = newRepo();
  assert.throws(() => verify(f, change(f, { customManifest: '{bad' })), /INVALID_SCOPE_JSON/);
});

test('actual Git: unsafe path traversal in declaration is blocked', () => {
  const f = newRepo();
  const unsafe = { ...f.record, paths: [declaration, '../outside', 'src/example.js'] };
  assert.throws(() => verify(f, change(f, { customManifest: unsafe })), /UNSAFE_PATH/);
});

test('actual Git: missing checked-in declaration is blocked', () => {
  const f = newRepo();
  assert.throws(() => verify(f, change(f, { manifest: false })), /GIT_COMMAND_FAILED:show/);
});

test('actual Git: scope must own its own declaration', () => {
  const f = newRepo();
  const invalid = { ...f.record, paths: ['src/example.js', 'docs/notes.md'] };
  assert.throws(() => verify(f, change(f, { customManifest: invalid })), /SCOPE_FILE_NOT_OWNED/);
});

test('actual Git: empty or invalid range is blocked', () => {
  const f = newRepo();
  assert.throws(() => verify(f, f.base), /INVALID_COMMIT_COUNT/);
  assert.throws(() => verifyCiRange({ base: 'not-a-sha', head: f.base, cwd: f.repo }),
    /INVALID_RANGE_SHA/);
});

test('actual Git: second commit also requires a valid WorkId', () => {
  const f = newRepo();
  change(f);
  write(f.repo, 'src/example.js', 'export const example = 2;\n');
  git(f.repo, 'add', '-A');
  git(f.repo, 'commit', '-q', '-m', 'missing trailer on second commit');
  assert.throws(() => verify(f, git(f.repo, 'rev-parse', 'HEAD')),
    /MISSING_OR_AMBIGUOUS_WORK_ID/);
});

test('actual Git: scope base must be a parent/ancestor', () => {
  const f = newRepo();
  const invalid = { ...f.record, baseCommit: 'f'.repeat(40) };
  assert.throws(() => verify(f, change(f, { customManifest: invalid })),
    /GIT_COMMAND_FAILED:merge-base/);
});
