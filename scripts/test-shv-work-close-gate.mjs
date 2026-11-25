// Real guard-module regression. All fixture bytes live within SHV_TEST_RUN_ROOT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {verifyWork, parseCliArgs, buildSanitizedEnv} from './shv-work-close-gate.mjs';

const scratch=process.env.SHV_TEST_RUN_ROOT;
if(!scratch || !fs.existsSync(scratch)) throw Error('TEST_REQUIRES_SHV_TEST_RUN_ROOT');
const base=path.join(scratch,'fixtures');
const id='SHV-TEST-CLOSE-20261115';
const head='a'.repeat(40),gitNew='b'.repeat(40);
function ready(state='ACTIVE', opts={}){
  fs.rmSync(base,{recursive:true,force:true});
  const repo=path.join(base,'analytics');
  const wt=opts.withWorktree?(opts.customWorktree||path.join(base,'wt-analytics')):null;
  const activeRepo=wt||repo;
  fs.mkdirSync(path.join(repo,'.git'),{recursive:true});
  if(!opts.skipCreateWorktree){
    fs.mkdirSync(path.join(activeRepo,'graphify-out'),{recursive:true});
    fs.mkdirSync(path.join(activeRepo,'scripts'),{recursive:true});
    fs.writeFileSync(path.join(activeRepo,'scripts','changed.mjs'),'export const valid = 1;\n');
    fs.writeFileSync(path.join(activeRepo,'graphify-out','graph.json'),'{}');
    fs.utimesSync(path.join(activeRepo,'graphify-out','graph.json'),new Date(Date.now()+10000),new Date(Date.now()+10000));
  }
  fs.mkdirSync(path.join(base,'state','work-items'),{recursive:true});
  fs.mkdirSync(path.join(base,'output','evidence'),{recursive:true});
  fs.mkdirSync(path.join(base,'tools'),{recursive:true});
  fs.writeFileSync(path.join(base,'tools','SHV_TEST_ARTIFACT_LIFECYCLE.ps1'),'#fixture\n');
  const evidence=path.join(base,'output','evidence','test.json');
  fs.writeFileSync(evidence,JSON.stringify({status:'PASS',counts:{total:12,passed:12,failed:0}}));
  const it={schema:'shv-work-item/v1',id,scope:'analytics',repo:'analytics',owner:'test-agent',lane:'orders',
    status:state,baseCommit:head,paths:['scripts/changed.mjs'],graphTargets:['scripts/changed.mjs'],
    tests:{evidence:'output/evidence/test.json',sha256:crypto.createHash('sha256').update(fs.readFileSync(evidence)).digest('hex').toUpperCase()}};
  const manifest=path.join(base,'state','work-items',id+'.json');
  const save=()=>fs.writeFileSync(manifest,JSON.stringify(it,null,2));
  save();
  const switches={
    dirty:false,noCommit:false,graphMissing:false,cleanupFailure:false,
    staged:['scripts/changed.mjs'],unstaged:false,deleted:false,
    foreignCommonDir:false,unregisteredWorktree:false,detachedWorktree:false,prunableWorktree:false,
    branchMismatch:false,topLevelMismatch:false,mergeBaseFail:false,
  };
  const exec=(command,args,cwd)=>{
    if(command==='graphify')return switches.graphMissing?'No unique node match for changed.mjs':'Affected nodes for changed.mjs\nNo affected nodes found.';
    if(command==='powershell.exe')return switches.cleanupFailure?'TEST_ARTIFACT_GATE=BLOCKED_RESIDUE':'TEST_ARTIFACT_GATE=PASS\nRESIDUE_COUNT=0';
    if(command==='git'&&args[0]==='diff'){
      if(args.includes('--cached')){
        if(args.includes('--diff-filter=D'))return switches.deleted?'scripts/changed.mjs':'';
        return switches.staged.join('\n');
      }
      return switches.unstaged?'scripts/changed.mjs':'';
    }
    if(command==='git'&&args[0]==='status')return switches.dirty?' M scripts/changed.mjs':'';
    if(command==='git'&&args[0]==='log')return switches.noCommit?'':gitNew;
    if(command==='git'&&args[0]==='rev-parse'&&args[1]==='--show-toplevel')return switches.topLevelMismatch?path.join(base,'wrong-wt'):(wt||repo);
    if(command==='git'&&args[0]==='rev-parse'&&args[1]==='--git-common-dir')return switches.foreignCommonDir?path.join(base,'foreign-repo','.git'):path.join(repo,'.git');
    if(command==='git'&&args[0]==='worktree'&&args[1]==='list'){
      if(switches.unregisteredWorktree)return `worktree ${repo.replace(/\\/g,'/')}\nHEAD ${head}\nbranch refs/heads/main\n`;
      if(switches.detachedWorktree)return `worktree ${repo.replace(/\\/g,'/')}\nHEAD ${head}\nbranch refs/heads/main\n\nworktree ${(wt||repo).replace(/\\/g,'/')}\nHEAD ${head}\ndetached\n`;
      if(switches.prunableWorktree)return `worktree ${repo.replace(/\\/g,'/')}\nHEAD ${head}\nbranch refs/heads/main\n\nworktree ${(wt||repo).replace(/\\/g,'/')}\nHEAD ${head}\nbranch refs/heads/r39/p0-login-tiktok\nprunable gitdir missing\n`;
      return `worktree ${repo.replace(/\\/g,'/')}\nHEAD ${head}\nbranch refs/heads/main\n\nworktree ${(wt||repo).replace(/\\/g,'/')}\nHEAD ${head}\nbranch refs/heads/r39/p0-login-tiktok\n`;
    }
    if(command==='git'&&args[0]==='symbolic-ref')return switches.branchMismatch?'other/branch':'r39/p0-login-tiktok';
    if(command==='git'&&args[0]==='rev-parse')return head;
    if(command==='git'&&args[0]==='merge-base'){
      if(switches.mergeBaseFail)throw Error('COMMAND_FAILED:git:1:not an ancestor');
      return '';
    }
    throw Error('UNKNOWN_COMMAND:'+command+' '+args.join(' ')+' cwd='+cwd);
  };
  return {it,save,repo,wt,activeRepo,evidence,manifest,switches,exec,verify:(phase)=>verifyWork({id,phase,root:base,worktree:wt,exec})};
}
try {
 test('active task with real manifest and Graphify query passes before edit',()=>{
   const t=ready(); assert.equal(t.verify('BeforeEdit').status,'ACTIVE');
 });
 test('unindexed Graphify impact blocks before edit',()=>{
   const t=ready();t.switches.graphMissing=true;assert.throws(()=>t.verify('BeforeEdit'),/GRAPHIFY_TARGET_MISSING/);
 });
 test('same-lane second unresolved item blocks starting another',()=>{
   const t=ready();fs.writeFileSync(path.join(base,'state','work-items','OTHER-ACTIVE.json'),
     JSON.stringify({id:'OTHER-ACTIVE',repo:'analytics',lane:'orders',status:'BLOCKED',paths:['scripts/other.mjs']}));
   assert.throws(()=>t.verify('BeforeEdit'),/LANE_ALREADY_OPEN/);
 });
 test('pre-commit accepts owned staged path with fresh Graphify, tests and no residue',()=>{
   const t=ready();const result=t.verify('PreCommit');
   assert.deepEqual(result.staged,['scripts/changed.mjs']);assert.equal(result.tests.total,12);
 });
 test('pre-commit refuses empty staging area',()=>{
   const t=ready();t.switches.staged=[];assert.throws(()=>t.verify('PreCommit'),/NOTHING_STAGED/);
 });
 test('pre-commit refuses unrelated staged WIP',()=>{
   const t=ready();t.switches.staged.push('src/another-agent.js');
   assert.throws(()=>t.verify('PreCommit'),/STAGED_PATH_NOT_OWNED/);
 });
 test('pre-commit refuses unstaged portions of owned paths',()=>{
   const t=ready();t.switches.unstaged=true;
   assert.throws(()=>t.verify('PreCommit'),/UNSTAGED_CHANGES_IN_SCOPED_PATH/);
 });
 test('pre-commit refuses staged deletion without review',()=>{
   const t=ready();t.switches.deleted=true;
   assert.throws(()=>t.verify('PreCommit'),/STAGED_DELETE_NEEDS_REVIEW/);
 });
 test('pre-commit accepts an exact owner-reviewed deletion with hash-linked test evidence',()=>{
   const t=ready();t.switches.deleted=true;
   t.it.deletionReview={decision:'OWNER_APPROVED_DELETE',
     approvalReference:'OWNER_CHAT_20261118_REMOVE_SPECIFIC_RETIRED_UI',
     reason:'One obsolete duplicate UI file has no remaining production consumer.',
     paths:['scripts/changed.mjs'],evidenceSha256:t.it.tests.sha256};
   t.save();
   assert.deepEqual(t.verify('PreCommit').staged,['scripts/changed.mjs']);
 });
 test('pre-commit blocks deletion even if owner review lists a different path',()=>{
   const t=ready();t.switches.deleted=true;
   t.it.deletionReview={decision:'OWNER_APPROVED_DELETE',
     approvalReference:'OWNER_CHAT_20261118_REMOVE_SPECIFIC_RETIRED_UI',
     reason:'Attempt to delete an unrelated file must remain blocked by exact scope.',
     paths:['scripts/other.mjs'],evidenceSha256:t.it.tests.sha256};
   t.save();
   assert.throws(()=>t.verify('PreCommit'),/STAGED_DELETE_NEEDS_REVIEW/);
 });
 test('pre-commit blocks reviewed deletion when test-evidence hash has changed',()=>{
   const t=ready();t.switches.deleted=true;
   t.it.deletionReview={decision:'OWNER_APPROVED_DELETE',
     approvalReference:'OWNER_CHAT_20261118_REMOVE_SPECIFIC_RETIRED_UI',
     reason:'Review must be bound to the tests for exactly these retired assets.',
     paths:['scripts/changed.mjs'],evidenceSha256:'0'.repeat(64)};
   t.save();
   assert.throws(()=>t.verify('PreCommit'),/STAGED_DELETE_NEEDS_REVIEW/);
 });
 test('pre-commit refuses stale Graphify after source change',()=>{
   const t=ready();fs.utimesSync(path.join(t.repo,'graphify-out','graph.json'),new Date(0),new Date(0));
   assert.throws(()=>t.verify('PreCommit'),/GRAPHIFY_NOT_REFRESHED/);
 });
 test('pre-commit refuses unfinished test evidence',()=>{
   const t=ready();t.it.tests=undefined;t.save();
   assert.throws(()=>t.verify('PreCommit'),/INVALID_TEST_EVIDENCE/);
 });
 test('pre-commit refuses task already closed or cancelled',()=>{
   const t=ready('DONE');assert.throws(()=>t.verify('PreCommit'),/WORK_NOT_ACTIVE/);
 });
 test('active task cannot claim final DONE',()=>{
   const t=ready();assert.throws(()=>t.verify('BeforeFinal'),/WORK_STILL_UNFINISHED/);
 });
 test('DONE with graph, committed paths, test hash and cleanup passes',()=>{
   const t=ready('DONE');const r=t.verify('BeforeFinal');assert.equal(r.tests.total,12);assert.equal(r.residueCount,0);
 });
 test('DONE with uncommitted source fails closed',()=>{
   const t=ready('DONE');t.switches.dirty=true;assert.throws(()=>t.verify('BeforeFinal'),/UNCOMMITTED_WORK/);
 });
 test('DONE without new commit fails closed',()=>{
   const t=ready('DONE');t.switches.noCommit=true;assert.throws(()=>t.verify('BeforeFinal'),/NO_COMMIT_FOR_PATH/);
 });
 test('modified test evidence hash fails closed',()=>{
   const t=ready('DONE');fs.appendFileSync(t.evidence,'\n');assert.throws(()=>t.verify('BeforeFinal'),/TEST_EVIDENCE_HASH_CHANGED/);
 });
 test('tests with nonzero failures fail closed',()=>{
   const t=ready('DONE');
   fs.writeFileSync(t.evidence,JSON.stringify({status:'PASS',counts:{total:12,passed:11,failed:1}}));
   t.it.tests.sha256=crypto.createHash('sha256').update(fs.readFileSync(t.evidence)).digest('hex');t.save();
   assert.throws(()=>t.verify('BeforeFinal'),/TEST_RESULT_NOT_PASS/);
 });
 test('Graphify unavailable or node missing fails closed',()=>{
   const t=ready('DONE');t.switches.graphMissing=true;assert.throws(()=>t.verify('BeforeFinal'),/GRAPHIFY_TARGET_MISSING/);
 });
 test('Graphify stale versus code fails closed',()=>{
   const t=ready('DONE');fs.utimesSync(path.join(t.repo,'graphify-out','graph.json'),new Date(0),new Date(0));
   assert.throws(()=>t.verify('BeforeFinal'),/GRAPHIFY_NOT_REFRESHED/);
 });
 test('residual test files fail final gate',()=>{
   const t=ready('DONE');t.switches.cleanupFailure=true;assert.throws(()=>t.verify('BeforeFinal'),/TEST_ARTIFACTS_REMAIN/);
 });
 test('cancelled task without work-in-git and reason can close',()=>{
   const t=ready('CANCELLED');t.it.cancelReason='Owner rejected approach; preserve existing code, discard scoped scratch';t.save();
   t.switches.noCommit=true;const r=t.verify('BeforeFinal');assert.equal(r.status,'CANCELLED');
 });
 test('cancelled work with new committed code cannot disappear',()=>{
   const t=ready('CANCELLED');t.it.cancelReason='Owner rejected approach; rollback required before closure';t.save();
   assert.throws(()=>t.verify('BeforeFinal'),/CANCELLED_HAS_COMMITTED_CHANGES/);
 });
 test('unsafe traversal in work manifest rejected',()=>{
   const t=ready();t.it.paths=['../elsewhere.js'];t.save();assert.throws(()=>t.verify('BeforeEdit'),/UNSAFE_PATH/);
 });
 test('missing work manifest is BLOCKED not silently accepted',()=>{
   const t=ready();fs.unlinkSync(t.manifest);assert.throws(()=>t.verify('BeforeEdit'),/MISSING_WORK_ITEM/);
 });
 test('registered linked worktree passes PreCommit with branch and WorkItem ownership verified',()=>{
   const t=ready('ACTIVE',{withWorktree:true});
   const res=t.verify('PreCommit');
   assert.equal(res.branch,'r39/p0-login-tiktok');
   assert.deepEqual(res.staged,['scripts/changed.mjs']);
   assert.equal(res.residueCount,0);
 });
 test('linked worktree pointing to foreign git common dir is rejected',()=>{
   const t=ready('ACTIVE',{withWorktree:true});
   t.switches.foreignCommonDir=true;
   assert.throws(()=>t.verify('PreCommit'),/WORKTREE_COMMON_DIR_MISMATCH/);
 });
 test('unregistered linked worktree is rejected',()=>{
   const t=ready('ACTIVE',{withWorktree:true});
   t.switches.unregisteredWorktree=true;
   assert.throws(()=>t.verify('PreCommit'),/WORKTREE_NOT_REGISTERED/);
 });
 test('detached linked worktree is rejected',()=>{
   const t=ready('ACTIVE',{withWorktree:true});
   t.switches.detachedWorktree=true;
   assert.throws(()=>t.verify('PreCommit'),/WORKTREE_DETACHED_OR_INVALID_BRANCH/);
 });
 test('linked worktree with unowned staged file is rejected',()=>{
   const t=ready('ACTIVE',{withWorktree:true});
   t.switches.staged=['scripts/changed.mjs','apps/worker-api/wip.js'];
   assert.throws(()=>t.verify('PreCommit'),/STAGED_PATH_NOT_OWNED/);
 });
 test('linked worktree with empty staging area is rejected',()=>{
   const t=ready('ACTIVE',{withWorktree:true});
   t.switches.staged=[];
   assert.throws(()=>t.verify('PreCommit'),/NOTHING_STAGED/);
 });
 test('linked worktree with tampered test evidence hash is rejected',()=>{
   const t=ready('ACTIVE',{withWorktree:true});
   fs.appendFileSync(t.evidence,'\n');
   assert.throws(()=>t.verify('PreCommit'),/TEST_EVIDENCE_HASH_CHANGED/);
 });
 test('CLI override flags for repo or worktree are rejected fail-closed',()=>{
   for(const args of [
     ['--work-id',id,'--phase','PreCommit','--worktree','C:/tmp/fake'],
     ['--work-id',id,'--phase','PreCommit','--repo=other'],
     ['--work-id',id,'--phase','PreCommit','--git-dir=/tmp'],
     ['--work-id',id,'--phase','PreCommit','--root','C:/tmp'],
     ['--work-id',id,'--phase','PreCommit','--work-tree=C:/tmp'],
     ['--work-id',id,'--phase','PreCommit','--worktree=C:/tmp'],
   ]){
     assert.throws(()=>parseCliArgs(args),/CLI_OVERRIDE_FORBIDDEN/);
   }
 });
 test('buildSanitizedEnv strips uppercase, lowercase, and mixed-case Git override env vars',()=>{
   const clean=buildSanitizedEnv({
     PATH:'C:/Windows/System32',
     SHV_WORK_ID:id,
     GIT_DIR:'C:/fake',
     git_dir:'C:/fake-lower',
     Git_Work_Tree:'C:/fake-wt',
     git_index_file:'C:/fake-idx',
     Git_Config_Parameters:'bad=1',
     git_common_dir:'C:/fake-common',
   });
   assert.equal(clean.PATH,'C:/Windows/System32');
   assert.equal(clean.SHV_WORK_ID,id);
   for(const k of Object.keys(clean)){
     assert.equal(k.toUpperCase().startsWith('GIT_'),false);
   }
 });
 test('linked worktree branch mismatch, toplevel mismatch, prunable, missing, and non-ancestor are rejected',()=>{
   const t1=ready('ACTIVE',{withWorktree:true});
   t1.switches.branchMismatch=true;
   assert.throws(()=>t1.verify('PreCommit'),/WORKTREE_BRANCH_MISMATCH/);

   const t2=ready('ACTIVE',{withWorktree:true});
   t2.switches.topLevelMismatch=true;
   assert.throws(()=>t2.verify('PreCommit'),/WORKTREE_TOPLEVEL_MISMATCH/);

   const t3=ready('ACTIVE',{withWorktree:true});
   t3.switches.prunableWorktree=true;
   assert.throws(()=>t3.verify('PreCommit'),/WORKTREE_NOT_REGISTERED/);

   const t4=ready('ACTIVE',{withWorktree:true});
   t4.switches.mergeBaseFail=true;
   assert.throws(()=>t4.verify('PreCommit'),/COMMAND_FAILED:git:1:not an ancestor/);

   const t5=ready('ACTIVE',{withWorktree:true,customWorktree:path.join(base,'does-not-exist'),skipCreateWorktree:true});
   assert.throws(()=>t5.verify('PreCommit'),/WORKTREE_MISSING/);
 });
} finally {
 // The outer lifecycle still owns cleanup even on assertion failures.
 fs.rmSync(base,{recursive:true,force:true});
}
