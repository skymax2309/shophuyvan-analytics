// Real guard-module regression. All fixture bytes live within SHV_TEST_RUN_ROOT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {verifyWork} from './shv-work-close-gate.mjs';

const scratch=process.env.SHV_TEST_RUN_ROOT;
if(!scratch || !fs.existsSync(scratch)) throw Error('TEST_REQUIRES_SHV_TEST_RUN_ROOT');
const base=path.join(scratch,'fixtures');
const id='SHV-TEST-CLOSE-20261115';
const head='a'.repeat(40),gitNew='b'.repeat(40);
function ready(state='ACTIVE'){
  fs.rmSync(base,{recursive:true,force:true});
  const repo=path.join(base,'analytics');
  fs.mkdirSync(path.join(repo,'graphify-out'),{recursive:true});
  fs.mkdirSync(path.join(repo,'scripts'),{recursive:true});
  fs.mkdirSync(path.join(base,'state','work-items'),{recursive:true});
  fs.mkdirSync(path.join(base,'output','evidence'),{recursive:true});
  fs.mkdirSync(path.join(base,'tools'),{recursive:true});
  fs.writeFileSync(path.join(repo,'scripts','changed.mjs'),'export const valid = 1;\n');
  fs.writeFileSync(path.join(repo,'graphify-out','graph.json'),'{}');
  fs.utimesSync(path.join(repo,'graphify-out','graph.json'),new Date(Date.now()+10000),new Date(Date.now()+10000));
  fs.writeFileSync(path.join(base,'tools','SHV_TEST_ARTIFACT_LIFECYCLE.ps1'),'#fixture\n');
  const evidence=path.join(base,'output','evidence','test.json');
  fs.writeFileSync(evidence,JSON.stringify({status:'PASS',counts:{total:12,passed:12,failed:0}}));
  const it={schema:'shv-work-item/v1',id,scope:'analytics',repo:'analytics',owner:'test-agent',lane:'orders',
    status:state,baseCommit:head,paths:['scripts/changed.mjs'],graphTargets:['scripts/changed.mjs'],
    tests:{evidence:'output/evidence/test.json',sha256:crypto.createHash('sha256').update(fs.readFileSync(evidence)).digest('hex').toUpperCase()}};
  const manifest=path.join(base,'state','work-items',id+'.json');
  const save=()=>fs.writeFileSync(manifest,JSON.stringify(it,null,2));
  save();
  const switches={dirty:false,noCommit:false,graphMissing:false,cleanupFailure:false,staged:['scripts/changed.mjs'],unstaged:false,deleted:false};
  const exec=(command,args)=>{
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
    if(command==='git'&&args[0]==='rev-parse')return head;
    if(command==='git'&&args[0]==='merge-base')return '';
    throw Error('UNKNOWN_COMMAND:'+command+' '+args.join(' '));
  };
  return {it,save,repo,evidence,manifest,switches,exec,verify:(phase)=>verifyWork({id,phase,root:base,exec})};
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
} finally {
 // The outer lifecycle still owns cleanup even on assertion failures.
 fs.rmSync(base,{recursive:true,force:true});
}
