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

function requireGate(ok, why) { if (!ok) throw Error('WORK_CLOSE_BLOCKED:' + why); }
function run(exe, args, cwd) {
  const out = spawnSync(exe, args, { cwd, encoding:'utf8', windowsHide:true, timeout:60000, shell:false });
  if (out.error || out.status !== 0)
    throw Error('COMMAND_FAILED:' + exe + ':' + out.status + ':' + String(out.stderr || out.error?.message || '').slice(0, 200));
  return String(out.stdout || '').trim();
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
  requireGate(Array.isArray(it.paths) && it.paths.length > 0 && it.paths.length <= 100, 'INVALID_PATHS');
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
export function verifyWork({id,phase,root=ROOT,exec=run}){
  requireGate(['BeforeEdit','PreCommit','BeforeFinal'].includes(phase),'INVALID_PHASE');
  const it=load(root,id);
  const repo=path.join(root,it.repo);
  requireGate(fs.existsSync(repo),'REPO_MISSING');
  const result={workId:it.id,phase,scope:it.scope,status:it.status,repo:it.repo};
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
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const a=process.argv.slice(2),get=k=>{const i=a.indexOf(k);return i<0?null:a[i+1]};
  try{
    const result=verifyWork({id:get('--work-id'),phase:get('--phase')});
    process.stdout.write('WORK_CLOSE_GATE=PASS\n'+JSON.stringify(result)+'\n');
  }catch(e){process.stderr.write('WORK_CLOSE_GATE=BLOCKED '+String(e.message||e)+'\n');process.exitCode=1}
}
