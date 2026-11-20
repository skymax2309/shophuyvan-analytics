import type { ChannelManifest } from '../../../../packages/contracts/channel-connector.contract';
import { buildApiUrl } from '../config/app.config';

/**
 * Discovery-driven Channel Registry Client (Rule 21.9)
 * Fetches available channels dynamically from backend API instead of hardcoding channel menus.
 */
export async function fetchRegisteredChannels(
  apiBaseUrl: string,
  fetcher: typeof fetch = fetch
): Promise<ReadonlyArray<ChannelManifest>> {
  const endpoint = buildApiUrl(apiBaseUrl, '/api/v1/channels');
  const response = await fetcher(endpoint, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });

  if (!response.ok) {
    throw new Error(`CHANNEL_DISCOVERY_FAILED: HTTP ${response.status}`);
  }

  const payload = (await response.json()) as { channels?: ReadonlyArray<ChannelManifest> };
  return Array.isArray(payload.channels) ? payload.channels : [];
}
