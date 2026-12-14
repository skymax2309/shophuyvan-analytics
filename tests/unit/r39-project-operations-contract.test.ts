import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkProjectOperations, validateOperationsContract, checkLocalMainApiCheckpoints,
  verifyCheckpointDirectory, validateCheckpointRecords } from '../../scripts/check-project-operations.mjs';

const readContract = () => JSON.parse(readFileSync(new URL('../../.project/operations.json', import.meta.url), 'utf8'));
describe('R39 project-owned operations metadata', () => {
  it('validates the actual repository, config and CI path without authorizing release', () => {
    const result = checkProjectOperations();
    assert.equal(result.status, 'VALID_METADATA_ONLY');
    assert.equal(result.lane, 'main-api');
    assert.equal(result.releaseReady, false);
    assert.deepEqual(result.disabledOperations, ['deploy', 'backup', 'restore', 'rollback']);
  });
  it('rejects enabling production before the replacement executor is verified', () => {
    const doc = readContract();
    doc.operations.deploy.enabled = true;
    assert.throws(() => validateOperationsContract(doc), /WRITE_OPERATION_NOT_READY/);
  });
  it('rejects another Cloudflare account', () => {
    const doc = readContract();
    doc.cloudflare.accounts[0].accountId = '0'.repeat(32);
    assert.throws(() => validateOperationsContract(doc), /WORKER_ACCOUNT_MISMATCH/);
  });
  it('rejects another Worker target', () => {
    const doc = readContract();
    doc.cloudflare.accounts[0].lanes[0].target += '-wrong';
    assert.throws(() => validateOperationsContract(doc), /WORKER_ACCOUNT_MISMATCH/);
  });
  it('rejects a second lane', () => {
    const doc = readContract();
    doc.cloudflare.accounts[0].lanes.push({...doc.cloudflare.accounts[0].lanes[0], id:'frontend'});
    assert.throws(() => validateOperationsContract(doc), /LANE_SCOPE/);
  });
  it('rejects the legacy external executor field', () => {
    const doc = readContract();
    doc.adminExecutor = {};
    assert.throws(() => validateOperationsContract(doc), /SCHEMA_FIELDS/);
  });
  it('rejects a different Git repository', () => {
    const doc = readContract();
    doc.repository.slug += '-wrong';
    assert.throws(() => validateOperationsContract(doc), /REPOSITORY_IDENTITY/);
  });
});

const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

function withCheckpointFixture(run: (fixture: {root: string; directory: string; relative: string;
  writeManifest: (files?: any[]) => string; payload: any; manifestSha: string}) => void) {
  const root = mkdtempSync(path.join(process.env.SHV_TEST_RUN_ROOT ?? process.env.RUNNER_TEMP ?? tmpdir(), 'shv-checkpoint-'));
  try {
    const relative = 'checkpoints/reference';
    const directory = path.join(root, relative);
    mkdirSync(directory, {recursive: true});
    const data = 'fixture archive bytes';
    writeFileSync(path.join(directory, 'source.tar'), data);
    const payload = {path: 'source.tar', bytes: Buffer.byteLength(data), sha256: sha256(data)};
    const writeManifest = (files = [payload]) => {
      const json = JSON.stringify({files});
      writeFileSync(path.join(directory, 'manifest.json'), json);
      return sha256(json);
    };
    run({root, directory, relative, writeManifest, payload, manifestSha: writeManifest()});
  } finally {
    rmSync(root, {recursive: true, force: true, maxRetries: 3, retryDelay: 50});
  }
}

function checkpointRecordsFixture() {
  const hash = (letter: string) => letter.repeat(64);
  const sourceSha = 'a'.repeat(40);
  const referenceSha = 'b'.repeat(40);
  const workerSha256 = hash('c');
  const rebuiltWorkerSha256 = hash('d');
  const version = 'fixture-version-id';
  const ops = {ok: true, releaseReady: false, projectId: 'fixture-project', lane: 'main-api',
    accountId: 'fixture-account', worker: 'fixture-worker'};
  const work = {id: 'SHV-TEST-20261214', repo: 'analytics', scope: 'project', status: 'ACTIVE',
    r39ProjectOwnedMainApi20261214: {
      round: 'R39', releaseReady: false, remoteBackupVerified: false, rollbackCheckpointVerified: false,
      rollbackReferenceLiveBinaryHashVerified: false, artifactRetained: true, liveRollbackExecuted: false,
      deployed: false, sourceSha, workerBundleSha256: workerSha256, activeVersionId: version,
      rollbackReferenceSourceSha: referenceSha, rollbackVersionNumber: 12, rollbackVersionTrafficPercent: 100,
      localCheckpointManifestSha256: hash('e'), rollbackReferenceManifestSha256: hash('f'),
      localRestoreStatus: 'PASS_ISOLATED_SOURCE_RESTORE_AND_REBUILD',
    }};
  const state = work.r39ProjectOwnedMainApi20261214;
  const makePayloads = (names: string[], hashes: Record<string,string>) => new Map(names.map(name =>
    [name, {path: name, bytes: 100, sha256: hashes[name] ?? hash('1')}]));
  const candidateFiles = makePayloads(['index.js','index.js.map','rollback-baseline.json','source.tar','wrangler.toml'],
    {'index.js': workerSha256});
  const referenceFiles = makePayloads(['build-validation.json','source.tar'], {'source.tar':hash('2')});
  const identity = {projectId:ops.projectId, workId:work.id, accountId:ops.accountId, worker:ops.worker,
    lane:ops.lane, releaseReady:false, productionWrites:0, migrations:0};
  const candidate = {manifest:{...identity, schema:'shv-local-main-api-checkpoint/v1',
    status:'LOCAL_CANDIDATE_NOT_RELEASE_APPROVAL', round:'R39', sourceSha, sourceTree:'c'.repeat(40),
    rollbackCandidateVersion:version, workerSha256, destination:{remoteReadbackVerified:false,immutableRemote:false}},
    files:candidateFiles};
  const referenceStatus = 'LOCAL_REFERENCE_SOURCE_RECOVERY_VERIFIED_NOT_LIVE_BINARY_BACKUP';
  const reference = {manifest:{...identity, schema:'shv-local-production-reference-source/v1', status:referenceStatus,
    sourceSha:referenceSha, sourceTree:'d'.repeat(40), remoteMainSha:sourceSha,
    live:{id:version,number:12,trafficPercent:100}, uploadSizeMatches:true, liveBinaryHashVerified:false,
    remoteBackupVerified:false,rollbackCheckpointVerified:false,sourceArchiveSha256:hash('2'),
    rebuiltWorkerSha256,rebuiltWorkerBytes:200},files:referenceFiles};
  const receipts = {
    backup:{status:'LOCAL_BACKUP_READBACK_PASS',sourceSha,manifestSha256:state.localCheckpointManifestSha256,
      workerSha256,rollbackCandidateVersion:version,files:[...candidateFiles.values()],productionWrites:0,
      releaseReady:false,remoteBackupVerified:false,rollbackCheckpointVerified:false},
    restore:{schema:'shv-main-api-isolated-restore/v1',status:state.localRestoreStatus,projectId:ops.projectId,
      lane:ops.lane,sourceSha,manifestSha256:state.localCheckpointManifestSha256,restoredWorkerSha256:workerSha256,
      rebuildHashMatch:true,checkpointHashVerification:'PASS',workerSyntax:'PASS',lockedInstall:'PASS',
      testArtifactGate:'PASS',productionWrites:0,liveRollbackExecuted:false,remoteBackupVerified:false,releaseReady:false},
    referenceReadback:{status:referenceStatus,referenceSourceSha:referenceSha,
      manifestSha256:state.rollbackReferenceManifestSha256,liveVersionId:version,liveVersionNumber:12,
      rebuiltWorkerSha256,rebuiltWorkerBytes:200,verifiedFiles:[...referenceFiles.values()],uploadSizeMatches:true,
      productionWrites:0,liveBinaryHashVerified:false,remoteBackupVerified:false,rollbackCheckpointVerified:false,releaseReady:false},
    referenceBuild:{schema:'shv-main-api-build-validation/v1',status:'PASS_DRY_RUN',sourceSha:referenceSha,
      sourceTree:reference.manifest.sourceTree,lane:ops.lane,worker:ops.worker,accountId:ops.accountId,
      sourceArchiveSha256:hash('2'),outputs:[{path:'index.js',bytes:200,sha256:rebuiltWorkerSha256}],
      productionWrites:0,releaseReady:false,artifactRetained:false},
  };
  return {work, ops, candidate, reference, receipts, validate:()=>validateCheckpointRecords(work,ops,candidate,reference,receipts)};
}

describe('R39 retained checkpoint verification (read-only)', () => {
  it('verifies a sealed directory and its exact payload bytes', () => {
    withCheckpointFixture(f => {
      const result = verifyCheckpointDirectory(f.root,f.relative,f.manifestSha,['source.tar']);
      assert.equal(result.files.get('source.tar').sha256,f.payload.sha256);
    });
  });
  it('rejects same-size payload tampering', () => {
    withCheckpointFixture(f => {
      writeFileSync(path.join(f.directory,'source.tar'),Buffer.alloc(f.payload.bytes,65));
      assert.throws(()=>verifyCheckpointDirectory(f.root,f.relative,f.manifestSha,['source.tar']),/PAYLOAD_DIGEST/);
    });
  });
  it('rejects extra files and a missing expected payload', () => {
    withCheckpointFixture(f => {
      writeFileSync(path.join(f.directory,'unexpected.txt'),'extra');
      assert.throws(()=>verifyCheckpointDirectory(f.root,f.relative,f.manifestSha,['source.tar']),/DIRECTORY_SET/);
      rmSync(path.join(f.directory,'unexpected.txt'));
      rmSync(path.join(f.directory,'source.tar'));
      assert.throws(()=>verifyCheckpointDirectory(f.root,f.relative,f.manifestSha,['source.tar']),/DIRECTORY_SET/);
    });
  });
  it('rejects a changed manifest despite unchanged payload', () => {
    withCheckpointFixture(f => {
      writeFileSync(path.join(f.directory,'manifest.json'),JSON.stringify({files:[f.payload],changed:true}));
      assert.throws(()=>verifyCheckpointDirectory(f.root,f.relative,f.manifestSha,['source.tar']),/JSON_DIGEST/);
    });
  });
  it('rejects duplicate manifest paths and traversal before reading payload', () => {
    withCheckpointFixture(f => {
      const duplicate=f.writeManifest([f.payload,f.payload]);
      assert.throws(()=>verifyCheckpointDirectory(f.root,f.relative,duplicate,['source.tar','other']),/PAYLOAD_SET/);
      const unsafe=f.writeManifest([{...f.payload,path:'../source.tar'}]);
      assert.throws(()=>verifyCheckpointDirectory(f.root,f.relative,unsafe,['source.tar']),/PAYLOAD_SET/);
      assert.throws(()=>verifyCheckpointDirectory(f.root,'../outside',f.manifestSha,['source.tar']),/CHECKPOINT_PATH/);
    });
  });
  it('rejects a directory link even when the target is within the project fixture', () => {
    withCheckpointFixture(f => {
      symlinkSync(f.directory,path.join(f.root,'alias'),process.platform==='win32'?'junction':'dir');
      assert.throws(()=>verifyCheckpointDirectory(f.root,'alias',f.manifestSha,['source.tar']),/FILE_TYPE/);
    });
  });
  it('rejects an invalid WorkId before reading canonical state', () => {
    assert.throws(()=>checkLocalMainApiCheckpoints('../outside'),/CHECKPOINT_WORK_ID/);
  });
  it('accepts matching local evidence without claiming a release or live binary backup', () => {
    const f=checkpointRecordsFixture();
    assert.doesNotThrow(f.validate);
    assert.equal(f.work.r39ProjectOwnedMainApi20261214.releaseReady,false);
    assert.equal(f.reference.manifest.liveBinaryHashVerified,false);
  });
  it('rejects scope drift and a swapped source reference', () => {
    const f=checkpointRecordsFixture();
    f.reference.manifest.accountId='foreign';
    assert.throws(f.validate,/CHECKPOINT_IDENTITY/);
    f.reference.manifest.accountId=f.ops.accountId;
    f.reference.manifest.sourceSha=f.candidate.manifest.sourceSha;
    assert.throws(f.validate,/CHECKPOINT_REFERENCE/);
  });
  it('rejects receipt mismatch even when the individual record looks successful', () => {
    const f=checkpointRecordsFixture();
    f.receipts.restore.restoredWorkerSha256='0'.repeat(64);
    assert.throws(f.validate,/RESTORE_RECEIPT/);
    const b=checkpointRecordsFixture();
    b.receipts.referenceBuild.outputs[0].bytes++;
    assert.throws(b.validate,/REFERENCE_BUILD/);
  });
  it('rejects overstating a local source checkpoint as production readiness', () => {
    const f=checkpointRecordsFixture();
    f.reference.manifest.liveBinaryHashVerified=true;
    assert.throws(f.validate,/CHECKPOINT_REFERENCE/);
    const s=checkpointRecordsFixture();
    s.work.r39ProjectOwnedMainApi20261214.releaseReady=true;
    assert.throws(s.validate,/CHECKPOINT_STATE/);
  });
});
