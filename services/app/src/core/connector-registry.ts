import type {
  ChannelId,
  ChannelManifest,
  IChannelConnector,
} from '../../../../packages/contracts/channel-connector.contract';

/**
 * Registry-driven Channel Connector Core (Rule 21.9)
 * Generic layers resolve channels strictly through this registry—never via
 * hardcoded marketplace switch/case statements.
 */
export class ConnectorRegistry {
  private readonly connectors = new Map<ChannelId, IChannelConnector>();

  register(connector: IChannelConnector): void {
    const id = connector.manifest.channelId.trim();
    if (!id) {
      throw new Error('INVALID_CHANNEL_ID: channelId must be a non-empty string.');
    }
    if (this.connectors.has(id)) {
      throw new Error(`DUPLICATE_CHANNEL_CONNECTOR: "${id}" is already registered.`);
    }
    this.connectors.set(id, connector);
  }

  unregister(channelId: ChannelId): boolean {
    return this.connectors.delete(channelId);
  }

  resolve(channelId: ChannelId): IChannelConnector {
    const connector = this.connectors.get(channelId);
    if (!connector) {
      throw new Error(`UNREGISTERED_CHANNEL_CONNECTOR: "${channelId}" is not registered.`);
    }
    return connector;
  }

  has(channelId: ChannelId): boolean {
    return this.connectors.has(channelId);
  }

  listManifests(): ReadonlyArray<ChannelManifest> {
    return Array.from(this.connectors.values()).map((c) => c.manifest);
  }
}
