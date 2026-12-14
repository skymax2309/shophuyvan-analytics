import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkProjectOperations, validateOperationsContract } from '../../scripts/check-project-operations.mjs';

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
