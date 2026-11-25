// ShopHuyVan LOCAL work-close guard. No product writes, deployments, or auto commits.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = 'E:\\ShopHuyVan';
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/;
const SHA40 = /^[a-f0-9]{40}$/i;
const SHA64 = /^[a-f0-9]{64}$/i;
const REPOS = new Set(['analytics', 'website', 'python-automation']);
const CODE = /\.(?:[cm]?js|tsx?|jsx|py)$/i;

const FORBIDDEN_CLI_FLAGS = [
  '--repo',
  '--worktree',
  '--root',
  '--git-dir',
  '--work-tree',
];

const SANITIZED_GIT_ENV_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
];

const SANITIZED_GIT_ENV_SET = new Set(SANITIZED_GIT_ENV_VARS);

function requireGate(ok, why) { if (!ok) throw Error('WORK_CLOSE_BLOCKED:' + why); }
function normPath(p) {
  const s = path.resolve(String(p || '')).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? s.toLowerCase() : s;
}
function realPathSafe(p) {
  const abs = path.resolve(String(p || ''));
  if (fs.existsSync(abs)) {
    return typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(abs) : fs.realpathSync(abs);
  }
  const parent = path.dirname(abs);
  if (parent && parent !== abs && fs.existsSync(parent)) {
    const realParent = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(parent) : fs.realpathSync(parent);
    return path.join(realParent, path.basename(abs));
  }
  return abs;
}
export function buildSanitizedEnv(sourceEnv = process.env) {
  const env = { ...sourceEnv };
  for (const key of Object.keys(env)) {
    if (SANITIZED_GIT_ENV_SET.has(String(key).toUpperCase())) {
      delete env[key];
    }
  }
  return env;
}
function run(exe, args, cwd) {
  const out = spawnSync(exe, args, { cwd, encoding:'utf8', windowsHide:true, timeout:60000, shell:false, env: buildSanitizedEnv() });
  if (out.error || out.status !== 0)
    throw Error('COMMAND_FAILED:' + exe + ':' + out.status + ':' + String(out.stderr || out.error?.message || '').slice(0, 200));
  return String(out.stdout || '').trim();
}
function parseWorktreeList(porcelain) {
  const entries = [];
  let cur = null;
  for (const rawLine of String(porcelain || '').split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) {
      if (cur) entries.push(cur);
      cur = null;
      continue;
    }
    if (line.startsWith('worktree ')) {
      if (cur) entries.push(cur);
      cur = { worktree: line.slice('worktree '.length).trim(), bare: false, detached: false, prunable: false, branch: null, head: null };
    } else if (cur) {
      if (line.startsWith('HEAD ')) cur.head = line.slice('HEAD '.length).trim();
      else if (line.startsWith('branch ')) cur.branch = line.slice('branch '.length).trim();
      else if (line === 'bare') cur.bare = true;
      else if (line === 'detached') cur.detached = true;
      else if (line === 'prunable' || line.startsWith('prunable ')) cur.prunable = true;
    }
  }
  if (cur) entries.push(cur);
  return entries;
}
function resolveVerifiedRepo(it, root, worktree, exec) {
  const canonicalRepo = path.join(root, it.repo);
  requireGate(fs.existsSync(canonicalRepo), 'REPO_MISSING');
  const realCanon = realPathSafe(canonicalRepo);
  if (!worktree) {
    return { repo: realCanon, isLinkedWorktree: false, branch: null };
  }
  requireGate(
    fs.existsSync(worktree) && fs.lstatSync(worktree).isDirectory() && !fs.lstatSync(worktree).isSymbolicLink(),
    'WORKTREE_MISSING'
  );
  const realWt = realPathSafe(worktree);
  if (normPath(realWt) === normPath(realCanon)) {
    requireGate(normPath(path.resolve(worktree)) === normPath(realWt), 'WORKTREE_MISSING');
    return { repo: realCanon, isLinkedWorktree: false, branch: null };
  }
  requireGate(normPath(path.resolve(worktree)) === normPath(realWt), 'WORKTREE_MISSING');
  const topLevel = exec('git', ['rev-parse', '--show-toplevel'], realWt);
  requireGate(normPath(realPathSafe(topLevel)) === normPath(realWt), 'WORKTREE_TOPLEVEL_MISMATCH');
  const rawCommon = exec('git', ['rev-parse', '--git-common-dir'], realWt);
  const resolvedCommon = path.isAbsolute(rawCommon) ? rawCommon : path.resolve(realWt, rawCommon);
  requireGate(normPath(realPathSafe(resolvedCommon)) === normPath(realPathSafe(path.join(realCanon, '.git'))), 'WORKTREE_COMMON_DIR_MISMATCH');
  const porcelain = exec('git', ['worktree', 'list', '--porcelain'], realCanon);
  const entry = parseWorktreeList(porcelain).find((e) => normPath(realPathSafe(e.worktree)) === normPath(realWt));
  requireGate(Boolean(entry) && !entry.bare && !entry.prunable, 'WORKTREE_NOT_REGISTERED');
  requireGate(!entry.detached && typeof entry.branch === 'string' && entry.branch.startsWith('refs/heads/'), 'WORKTREE_DETACHED_OR_INVALID_BRANCH');
  const activeBranch = exec('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], realWt);
  requireGate('refs/heads/' + activeBranch === entry.branch, 'WORKTREE_BRANCH_MISMATCH');
  const head = exec('git', ['rev-parse', 'HEAD'], realWt);
  requireGate(SHA40.test(head), 'INVALID_GIT_HEAD');
  exec('git', ['merge-base', '--is-ancestor', it.baseCommit, head], realWt);
  return { repo: realWt, isLinkedWorktree: true, branch: activeBranch };
}
function safeRel(v) {
  requireGate(typeof v === 'string' && v.length > 0 && v.length <= 300, 'INVALID_PATH');
  requireGate(!path.isAbsolute(v) && !v.includes('\\') && !v.startsWith('/') && !v.includes(':'), 'UNSAFE_PATH');
  requireGate(!v.split('/').some(x => !x || x === '.' || x === '..') && !/[*?[\]]/.test(v), 'UNSAFE_PATH');
  return v;
}
function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase(); }
function load(root,id) {
  requireGate(ID.test(id||''), 'INVALID_WORK_ID');
  const file=path.join(root,'state','work-items',id+'.json');
  requireGate(fs.existsSync(file) && fs.lstatSync(file).isFile() && !fs.lstatSync(file).isSymbolicLink(), 'MISSING_WORK_ITEM');
  const it=JSON.parse(fs.readFileSync(file,'utf8'));
  requireGate(it.schema === 'shv-work-item/v1' && it.id === id, 'INVALID_WORK_SCHEMA');
  requireGate(REPOS.has(it.repo) && ['project','analytics','website','python-automation'].includes(it.scope), 'INVALID_SCOPE');
  requireGate(typeof it.owner === 'string' && it.owner.length > 1, 'MISSING_OWNER');
  requireGate(typeof it.lane === 'string' && /^[a-z0-9][a-z0-9-]{1,60}$/.test(it.lane), 'INVALID_LANE');
  requireGate(['ACTIVE','BLOCKED','DONE','CANCELLED'].includes(it.status), 'INVALID_STATUS');
  requireGate(SHA40.test(it.baseCommit||''), 'INVALID_BASE_COMMIT');
  requireGate(Array.isArray(it.paths) && it.paths.length > 0 && it.paths.length <= 300, 'INVALID_PATHS');
  it.paths.forEach(safeRel);
  requireGate(new Set(it.paths).size === it.paths.length, 'DUPLICATE_PATHS');
  requireGate(Array.isArray(it.graphTargets) && it.graphTargets.length > 0 && it.graphTargets.length <= 100, 'MISSING_GRAPH_TARGETS');
  it.graphTargets.forEach(safeRel);
  if(it.status==='CANCELLED')requireGate(typeof it.cancelReason==='string' && it.cancelReason.trim().length>10,'MISSING_CANCEL_REASON');
  return it;
}
function noConflicts(root,it) {
  const dir=path.join(root,'state','work-items');
  for(const name of fs.readdirSync(dir)) {
    if(!name.endsWith('.json')||name===it.id+'.json')continue;
    const o=JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));
    if(!['ACTIVE','BLOCKED'].includes(o.status)||o.repo!==it.repo)continue;
    requireGate(o.lane!==it.lane,'LANE_ALREADY_OPEN:'+o.id);
    requireGate(!Array.isArray(o.paths)||!o.paths.some(p=>it.paths.includes(p)),'PATH_ALREADY_OWNED:'+o.id);
  }
}
function graphify(it,repo,exec,final) {
  const graph=path.join(repo,'graphify-out','graph.json');
  requireGate(fs.existsSync(graph),'GRAPHIFY_GRAPH_MISSING');
  const checked=[];
  for(const rel of it.graphTargets){
    const output=exec('graphify',['affected',rel,'--graph',graph,'--depth','1'],repo);
    requireGate(output.includes('Affected nodes for') && !output.includes('No unique node match'), 'GRAPHIFY_TARGET_MISSING:'+rel);
    if(final && CODE.test(rel)){
      const target=path.join(repo,...rel.split('/'));
      if(fs.existsSync(target))
        requireGate(fs.statSync(graph).mtimeMs+2000>=fs.statSync(target).mtimeMs, 'GRAPHIFY_NOT_REFRESHED:'+rel);
    }
    checked.push(rel);
  }
  return checked;
}
function stagedChanges(it,repo,exec) {
  const output=exec('git',['diff','--cached','--name-only','--diff-filter=ACMRTD'],repo);
  const staged=output.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  requireGate(staged.length>0,'NOTHING_STAGED');
  for(const rel of staged){
    requireGate(it.paths.includes(rel),'STAGED_PATH_NOT_OWNED:'+rel);
    const stillDirty=exec('git',['diff','--name-only','--',rel],repo);
    requireGate(stillDirty==='', 'UNSTAGED_CHANGES_IN_SCOPED_PATH:'+rel);
  }
  const deleted=exec('git',['diff','--cached','--name-only','--diff-filter=D'],repo)
    .split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if(deleted.length){
    const review=it.deletionReview;
    const reviewed=Array.isArray(review?.paths)?review.paths:[];
    const exact=review?.decision==='OWNER_APPROVED_DELETE' &&
      typeof review.approvalReference==='string' && review.approvalReference.length>15 &&
      typeof review.reason==='string' && review.reason.length>30 &&
      review.evidenceSha256===it.tests?.sha256 &&
      reviewed.length===deleted.length && new Set(reviewed).size===deleted.length &&
      reviewed.every(p=>it.paths.includes(p) && deleted.includes(p));
    requireGate(exact===true, 'STAGED_DELETE_NEEDS_REVIEW');
  }
  return staged;
}
function committed(it,repo,exec) {
  const head=exec('git',['rev-parse','HEAD'],repo);
  requireGate(SHA40.test(head),'INVALID_GIT_HEAD');
  exec('git',['merge-base','--is-ancestor',it.baseCommit,head],repo);
  const committed=[];
  for(const rel of it.paths){
    const dirty=exec('git',['status','--porcelain','--',rel],repo);
    requireGate(dirty==='','UNCOMMITTED_WORK:'+rel);
    const revisions=exec('git',['log','--format=%H',it.baseCommit+'..HEAD','--',rel],repo);
    if(it.status==='DONE'){
      requireGate(SHA40.test(revisions.split(/\r?\n/)[0]||''),'NO_COMMIT_FOR_PATH:'+rel);
      committed.push(rel);
    } else requireGate(revisions==='','CANCELLED_HAS_COMMITTED_CHANGES:'+rel);
  }
  return {head,paths:committed};
}
function tests(it,root){
  requireGate(it.tests && typeof it.tests==='object' && typeof it.tests.evidence==='string' && SHA64.test(it.tests.sha256||''), 'INVALID_TEST_EVIDENCE');
  const rel=safeRel(it.tests.evidence);
  requireGate(rel.startsWith('output/evidence/') && rel.endsWith('.json'),'TEST_EVIDENCE_INVALID_PATH');
  const file=path.join(root,...rel.split('/'));
  requireGate(fs.existsSync(file) && fs.lstatSync(file).isFile(), 'TEST_EVIDENCE_MISSING');
  requireGate(sha256(file)===it.tests.sha256.toUpperCase(),'TEST_EVIDENCE_HASH_CHANGED');
  const t=JSON.parse(fs.readFileSync(file,'utf8'));
  const counts=t.counts||{};
  const total=Number(counts.total),failed=Number(counts.failed??counts.fail);
  requireGate(Number.isSafeInteger(total) && total>0 && Number.isSafeInteger(failed) && failed===0,'TEST_RESULT_NOT_PASS');
  requireGate(typeof t.status==='string' && !/PARTIAL|FAIL|BLOCKED|RED/i.test(t.status),'TEST_STATUS_NOT_PASS');
  return {total,failed};
}
function clean(root,exec){
  const tool=path.join(root,'tools','SHV_TEST_ARTIFACT_LIFECYCLE.ps1');
  requireGate(fs.existsSync(tool),'CLEANUP_SCRIPT_MISSING');
  const out=exec('powershell.exe',['-NoProfile','-File',tool,'-Action','VerifyAll'],root);
  requireGate(out.includes('TEST_ARTIFACT_GATE=PASS') && out.includes('RESIDUE_COUNT=0'),'TEST_ARTIFACTS_REMAIN');
}
export function parseCliArgs(argv) {
  for (const arg of argv) {
    for (const flag of FORBIDDEN_CLI_FLAGS) {
      requireGate(arg !== flag && !arg.startsWith(flag + '='), 'CLI_OVERRIDE_FORBIDDEN');
    }
  }
  const get = (k) => {
    const i = argv.indexOf(k);
    return i < 0 ? null : argv[i + 1];
  };
  return { workId: get('--work-id'), phase: get('--phase') };
}
export function verifyWork({id,phase,root=ROOT,worktree=null,exec=run}){
  requireGate(['BeforeEdit','PreCommit','BeforeFinal'].includes(phase),'INVALID_PHASE');
  const it=load(root,id);
  const resolved=resolveVerifiedRepo(it,root,worktree,exec);
  const repo=resolved.repo;
  const result={
    workId:it.id,phase,scope:it.scope,status:it.status,repo:it.repo,
    ...(resolved.isLinkedWorktree ? { worktree: resolved.repo, branch: resolved.branch } : {}),
  };
  if(phase==='BeforeEdit'){
    requireGate(it.status==='ACTIVE','WORK_NOT_ACTIVE');
    noConflicts(root,it);
    result.graphTargets=graphify(it,repo,exec,false);
  }else if(phase==='PreCommit'){
    requireGate(it.status==='ACTIVE','WORK_NOT_ACTIVE');
    noConflicts(root,it);
    result.graphTargets=graphify(it,repo,exec,true);
    result.staged=stagedChanges(it,repo,exec);
    result.tests=tests(it,root);
    clean(root,exec);
    result.residueCount=0;
  }else{
    requireGate(['DONE','CANCELLED'].includes(it.status),'WORK_STILL_UNFINISHED');
    result.graphTargets=graphify(it,repo,exec,true);
    result.git=committed(it,repo,exec);
    if(it.status==='DONE')result.tests=tests(it,root);
    clean(root,exec);
    result.residueCount=0;
  }
  return result;
}
if(process.argv[1] && normPath(realPathSafe(process.argv[1]))===normPath(realPathSafe(fileURLToPath(import.meta.url)))){
  try{
    const { workId, phase } = parseCliArgs(process.argv.slice(2));
    const scriptWorktree = path.resolve(path.dirname(path.resolve(process.argv[1])), '..');
    const result=verifyWork({id:workId,phase,worktree:scriptWorktree});
    process.stdout.write('WORK_CLOSE_GATE=PASS\n'+JSON.stringify(result)+'\n');
  }catch(e){process.stderr.write('WORK_CLOSE_GATE=BLOCKED '+String(e.message||e)+'\n');process.exitCode=1}
}
