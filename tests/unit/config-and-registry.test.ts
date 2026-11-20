import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import type { IChannelConnector, ChannelManifest } from '../../packages/contracts/channel-connector.contract.ts';
import { validateCloudflareEnv, resolveWorkerConfig } from '../../services/app/src/config/env.schema.ts';
import { createSuccessResponse, createErrorResponse, StandardErrorCodes } from '../../packages/contracts/api-envelope.contract.ts';

describe('Phase 1 Foundation: ConnectorRegistry Unit Tests', () => {
  const dummyManifest: ChannelManifest = {
    channelId: 'test-connector-alpha',
    displayName: 'Test Connector Alpha',
    category: 'custom',
    supportsWebhook: true,
    supportsInventoryPush: true,
    enabledByDefault: true,
  };

  const dummyConnector: IChannelConnector = {
    manifest: dummyManifest,
    async fetchOrders() {
      return { orders: [], hasMore: false };
    },
    async pushInventory() {
      return { successCount: 1, failedCount: 0 };
    },
    async healthCheck() {
      return { channelId: 'test-connector-alpha', healthy: true, checkedAtIso: new Date().toISOString() };
    },
  };

  it('should register and resolve a channel connector correctly', () => {
    const registry = new ConnectorRegistry();
    registry.register(dummyConnector);

    assert.equal(registry.has('test-connector-alpha'), true);
    assert.equal(registry.resolve('test-connector-alpha'), dummyConnector);
  });

  it('should reject duplicate registration of the same channelId', () => {
    const registry = new ConnectorRegistry();
    registry.register(dummyConnector);

    assert.throws(
      () => registry.register(dummyConnector),
      /DUPLICATE_CHANNEL_CONNECTOR/
    );
  });

  it('should throw when resolving an unregistered channelId', () => {
    const registry = new ConnectorRegistry();
    assert.throws(
      () => registry.resolve('non-existent-channel'),
      /UNREGISTERED_CHANNEL_CONNECTOR/
    );
  });

  it('should list manifests accurately', () => {
    const registry = new ConnectorRegistry();
    registry.register(dummyConnector);

    const manifests = registry.listManifests();
    assert.equal(manifests.length, 1);
    assert.equal(manifests[0].channelId, 'test-connector-alpha');
  });

  it('should support unregistering a connector', () => {
    const registry = new ConnectorRegistry();
    registry.register(dummyConnector);
    assert.equal(registry.unregister('test-connector-alpha'), true);
    assert.equal(registry.has('test-connector-alpha'), false);
  });
});

describe('Phase 1 Foundation: Cloudflare Env Schema Validation', () => {
  it('should throw if env is null or undefined', () => {
    assert.throws(() => validateCloudflareEnv(null), /INVALID_WORKER_ENV/);
    assert.throws(() => validateCloudflareEnv(undefined), /INVALID_WORKER_ENV/);
  });

  it('should throw if D1 DB binding is missing', () => {
    const fakeEnv = { BUCKET: { get: () => {} } };
    assert.throws(() => validateCloudflareEnv(fakeEnv), /MISSING_D1_BINDING/);
  });

  it('should throw if R2 BUCKET binding is missing', () => {
    const fakeEnv = { DB: { prepare: () => {} } };
    assert.throws(() => validateCloudflareEnv(fakeEnv), /MISSING_R2_BINDING/);
  });

  it('should pass validation when DB and BUCKET bindings are present', () => {
    const validEnv = {
      DB: { prepare: () => {} } as any,
      BUCKET: { get: () => {} } as any,
      ENVIRONMENT: 'test' as const,
      OMIHUB_MASTER_ENCRYPTION_KEY: 'test-master-secret-key-32-chars-long!',
    };

    const validated = validateCloudflareEnv(validEnv);
    assert.ok(validated.DB);
    assert.ok(validated.BUCKET);

    const config = resolveWorkerConfig(validated);
    assert.equal(config.environment, 'test');
    assert.equal(config.hasMasterEncryptionKey, true);
  });
});

describe('Phase 1 Foundation: API Response Envelope Contract', () => {
  it('should create standardized success response with metadata', () => {
    const res = createSuccessResponse({ orderCount: 42 });
    assert.equal(res.success, true);
    assert.equal(res.data.orderCount, 42);
    assert.ok(res.meta?.timestampIso);
  });

  it('should create standardized error response', () => {
    const res = createErrorResponse(StandardErrorCodes.CHANNEL_AUTH_FAILED, 'Token expired or invalid');
    assert.equal(res.success, false);
    assert.equal(res.error.code, 'CHANNEL_AUTH_FAILED');
    assert.equal(res.error.message, 'Token expired or invalid');
  });
});
