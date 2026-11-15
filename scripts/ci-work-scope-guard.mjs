// Portable CI guard for *new* Git commits; root work-item status remains authoritative.
// A repository scope envelope is a checked-in ownership declaration, not a DONE receipt.
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SHA = /^[a-f0-9]{40}$/i;
const WORK_ID = /^SHV-[A-Z0-9][A-Z0-9-]*-[0-9]{8}$/;
const SCOPE = 'governance/work-scopes/';
const MAX_COMMITS = 200;

function block(ok, reason) {
  if (!ok) throw new Error('SHV_CI_SCOPE_BLOCKED:' + reason);
}

function git(args, cwd) {
  const result = spawnSync('git', args, {
    cwd, encoding: 'utf8', windowsHide: true, timeout: 30000, shell: false,
  });
  if (result.error || result.status !== 0) {
    throw new Error('SHV_CI_SCOPE_BLOCKED:GIT_COMMAND_FAILED:' +
      args[0] + ':' + String(result.stderr || result.error?.message || '').slice(0, 180));
  }
  return String(result.stdout || '').trim();
}

function safePath(value) {
  block(typeof value === 'string' && value.length > 0 && value.length <= 320, 'INVALID_PATH');
  block(!value.startsWith('/') && !value.includes('\\') && !value.includes(':') &&
    !/[*?\[\]\u0000-\u001f]/.test(value) &&
    !value.split('/').some(segment => !segment || segment === '.' || segment === '..'), 'UNSAFE_PATH');
  return value;
}

function scopeEnvelope(raw, id, commit, run) {
  let record;
  try { record = JSON.parse(raw); } catch { throw Error('SHV_CI_SCOPE_BLOCKED:INVALID_SCOPE_JSON'); }
  block(record && record.schema === 'shv-ci-work-scope/v1' &&
    record.id === id && record.repo === 'analytics', 'SCOPE_ID_OR_SCHEMA_MISMATCH');
  block(SHA.test(record.baseCommit || ''), 'INVALID_SCOPE_BASE');
  // The ownership scope must have existed at or before the commit it accompanies.
  run(['merge-base', '--is-ancestor', record.baseCommit, commit]);
  block(Array.isArray(record.paths) && record.paths.length >= 2 && record.paths.length <= 100,
    'INVALID_OWNED_PATHS');
  const paths = record.paths.map(safePath);
  block(new Set(paths).size === paths.length, 'DUPLICATE_OWNED_PATHS');
  block(paths.includes(SCOPE + id + '.json'), 'SCOPE_FILE_NOT_OWNED');
  block(typeof record.owner === 'string' && record.owner.trim().length >= 2, 'MISSING_OWNER');
  return new Set(paths);
}

export function verifyCiRange({ base, head, cwd = process.cwd(), exec = git }) {
  block(SHA.test(base || '') && SHA.test(head || ''), 'INVALID_RANGE_SHA');
  const run = args => exec(args, cwd);
  run(['merge-base', '--is-ancestor', base, head]);
  const commits = run(['rev-list', '--reverse', base + '..' + head])
    .split(/\r?\n/).filter(Boolean);
  block(commits.length > 0 && commits.length <= MAX_COMMITS, 'INVALID_COMMIT_COUNT');
  const checked = [];
  for (const commit of commits) {
    block(SHA.test(commit), 'INVALID_COMMIT_SHA');
    const parents = run(['rev-list', '--parents', '-n', '1', commit])
      .trim().split(/\s+/);
    block(parents.length === 2, 'MERGE_OR_ROOT_COMMIT_NOT_SCOPED:' + commit.slice(0, 12));
    const message = run(['log', '-1', '--format=%B', commit]);
    const trailers = [...message.matchAll(/^Work-Id:\s*(.+)$/gmi)].map(x => x[1].trim());
    block(trailers.length === 1 && WORK_ID.test(trailers[0]),
      'MISSING_OR_AMBIGUOUS_WORK_ID:' + commit.slice(0, 12));
    const id = trailers[0];
    const last = message.trim().split(/\r?\n/).at(-1)?.trim() || '';
    block(last === 'Work-Id: ' + id, 'WORK_ID_MUST_BE_LAST_TRAILER:' + id);
    const ownPath = SCOPE + id + '.json';
    const manifest = run(['show', commit + ':' + ownPath]);
    const allowed = scopeEnvelope(manifest, id, commit, run);
    const changed = run(['diff-tree', '--no-commit-id', '--name-only',
      '--no-renames', '-r', commit]).split(/\r?\n/).filter(Boolean);
    block(changed.length > 0, 'EMPTY_COMMIT_NOT_SCOPED:' + id);
    for (const file of changed) {
      safePath(file);
      block(allowed.has(file), 'CHANGED_FILE_NOT_OWNED:' + file);
    }
    checked.push({ commit, workId: id, changedPaths: changed.length });
  }
  return { status: 'PASS', commitCount: checked.length, checks: checked };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = key => { const i = argv.indexOf(key); return i < 0 ? '' : argv[i + 1]; };
  try {
    const result = verifyCiRange({ base: arg('--base'), head: arg('--head') });
    process.stdout.write('SHV_CI_SCOPE_GATE=PASS\n' + JSON.stringify(result) + '\n');
  } catch (error) {
    process.stderr.write('SHV_CI_SCOPE_GATE=BLOCKED ' + String(error?.message || error) + '\n');
    process.exitCode = 1;
  }
}
