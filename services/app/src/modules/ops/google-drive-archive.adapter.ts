/**
 * Google Drive Fail-Closed Archive Upload & Readback Verification Adapter.
 * Uses OAuth2 refresh-token exchange + Drive v3 resumable upload + SHA-256 download verification.
 * Never performs network calls and never reports uploaded when OAuth credentials are incomplete.
 */

import { sha256HexBytes } from './portable-archive-crypto.ts';

export type ArchiveSyncStatus =
  | 'DRIVE_PENDING_AUTH'
  | 'DRIVE_UPLOADED_VERIFIED'
  | 'ARCHIVE_PENDING';

export interface GoogleDriveArchiveConfig {
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly refreshToken?: string;
  readonly folderId?: string;
}

export interface NormalizedGoogleDriveConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly refreshToken: string;
  readonly folderId: string;
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface GoogleDriveUploadRequest {
  readonly fileName: string;
  readonly content: Uint8Array | string;
  readonly mimeType?: string;
  readonly chunkSizeBytes?: number;
  readonly metadataProperties?: Record<string, string>;
}

export interface GoogleDriveUploadResult {
  readonly configured: boolean;
  readonly status: ArchiveSyncStatus;
  readonly uploaded: boolean;
  readonly verified: boolean;
  readonly reason?: string;
  readonly fileId?: string;
  readonly uploadedSha256?: string;
  readonly verifiedSha256?: string;
  readonly bytesUploaded?: number;
}

const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_DRIVE_RESUMABLE_UPLOAD_URL =
  'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable';
const DEFAULT_CHUNK_SIZE_BYTES = 8 * 1024 * 1024; // 8 MiB (multiple of 256 KiB)

/**
 * Extracts Google Drive OAuth archive credentials from Worker environment bindings.
 */
export function resolveGoogleDriveArchiveConfig(
  env: Record<string, unknown> | null | undefined
): GoogleDriveArchiveConfig {
  if (!env || typeof env !== 'object') {
    return {};
  }
  const read = (key: string): string | undefined => {
    const val = env[key];
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
  };
  return {
    clientId: read('OMIHUB_DRIVE_OAUTH_CLIENT_ID'),
    clientSecret: read('OMIHUB_DRIVE_OAUTH_CLIENT_SECRET'),
    refreshToken: read('OMIHUB_DRIVE_OAUTH_REFRESH_TOKEN'),
    folderId: read('OMIHUB_DRIVE_FOLDER_ID'),
  };
}

/**
 * Returns normalized credentials if and only if all 4 required OAuth/destination fields are non-empty.
 */
export function normalizeGoogleDriveArchiveConfig(
  config: GoogleDriveArchiveConfig | null | undefined
): NormalizedGoogleDriveConfig | null {
  if (!config) return null;
  const clientId = typeof config.clientId === 'string' ? config.clientId.trim() : '';
  const clientSecret = typeof config.clientSecret === 'string' ? config.clientSecret.trim() : '';
  const refreshToken = typeof config.refreshToken === 'string' ? config.refreshToken.trim() : '';
  const folderId = typeof config.folderId === 'string' ? config.folderId.trim() : '';
  if (!clientId || !clientSecret || !refreshToken || !folderId) {
    return null;
  }
  return { clientId, clientSecret, refreshToken, folderId };
}

export function isGoogleDriveArchiveConfigured(
  config: GoogleDriveArchiveConfig | null | undefined
): boolean {
  return normalizeGoogleDriveArchiveConfig(config) !== null;
}

function sanitizeErrorMessage(raw: string, secrets: ReadonlyArray<string>): string {
  let clean = String(raw || 'UNKNOWN_DRIVE_ERROR');
  for (const s of secrets) {
    if (s && s.length >= 4) {
      clean = clean.split(s).join('[REDACTED]');
    }
  }
  return clean.slice(0, 300);
}

async function exchangeRefreshToken(
  fetchImpl: FetchLike,
  creds: NormalizedGoogleDriveConfig
): Promise<string> {
  const form = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    refresh_token: creds.refreshToken,
    grant_type: 'refresh_token',
  });

  const res = await fetchImpl(GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  if (!res.ok) {
    throw new Error(`GOOGLE_DRIVE_TOKEN_EXCHANGE_FAILED: HTTP ${res.status}`);
  }

  const data = (await res.json()) as { access_token?: unknown };
  const accessToken = typeof data?.access_token === 'string' ? data.access_token.trim() : '';
  if (!accessToken) {
    throw new Error('GOOGLE_DRIVE_TOKEN_MISSING_ACCESS_TOKEN');
  }
  return accessToken;
}

async function initiateResumableSession(
  fetchImpl: FetchLike,
  accessToken: string,
  params: {
    readonly fileName: string;
    readonly folderId: string;
    readonly mimeType: string;
    readonly totalBytes: number;
    readonly appProperties?: Record<string, string>;
  }
): Promise<string> {
  const metadata: Record<string, unknown> = {
    name: params.fileName,
    parents: [params.folderId],
    mimeType: params.mimeType,
  };
  if (params.appProperties && Object.keys(params.appProperties).length > 0) {
    metadata.appProperties = params.appProperties;
  }

  const res = await fetchImpl(GOOGLE_DRIVE_RESUMABLE_UPLOAD_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': params.mimeType,
      'X-Upload-Content-Length': String(params.totalBytes),
    },
    body: JSON.stringify(metadata),
  });

  if (!res.ok) {
    throw new Error(`GOOGLE_DRIVE_RESUMABLE_INIT_FAILED: HTTP ${res.status}`);
  }

  const location = res.headers.get('location') || res.headers.get('Location') || '';
  if (!location.trim()) {
    throw new Error('GOOGLE_DRIVE_RESUMABLE_MISSING_LOCATION');
  }
  return location.trim();
}

async function uploadResumableChunks(
  fetchImpl: FetchLike,
  sessionUri: string,
  bytes: Uint8Array,
  mimeType: string,
  chunkSizeBytes: number
): Promise<string> {
  const total = bytes.byteLength;
  const effectiveChunk = Math.max(1, Math.trunc(chunkSizeBytes));
  let offset = 0;

  while (offset < total) {
    const endExclusive = Math.min(offset + effectiveChunk, total);
    const chunk = bytes.slice(offset, endExclusive);
    const rangeEnd = endExclusive - 1;

    const res = await fetchImpl(sessionUri, {
      method: 'PUT',
      headers: {
        'Content-Type': mimeType,
        'Content-Range': `bytes ${offset}-${rangeEnd}/${total}`,
      },
      body: chunk,
    });

    if (res.status === 308) {
      const rangeHeader = res.headers.get('range') || res.headers.get('Range');
      if (rangeHeader) {
        const match = /bytes=0-(\d+)/i.exec(rangeHeader);
        if (match) {
          const ackEnd = Number.parseInt(match[1], 10);
          offset = Math.max(endExclusive, ackEnd + 1);
          continue;
        }
      }
      offset = endExclusive;
      continue;
    }

    if (!res.ok) {
      throw new Error(`GOOGLE_DRIVE_CHUNK_UPLOAD_FAILED: HTTP ${res.status}`);
    }

    if (endExclusive < total) {
      offset = endExclusive;
      continue;
    }

    const uploadedMeta = (await res.json()) as { id?: unknown };
    const fileId = typeof uploadedMeta?.id === 'string' ? uploadedMeta.id.trim() : '';
    if (!fileId) {
      throw new Error('GOOGLE_DRIVE_UPLOAD_MISSING_FILE_ID');
    }
    return fileId;
  }

  throw new Error('GOOGLE_DRIVE_UPLOAD_INCOMPLETE');
}

async function verifyUploadedFileSha256(
  fetchImpl: FetchLike,
  accessToken: string,
  fileId: string,
  expectedBytesLength: number,
  expectedSha256: string
): Promise<string> {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    throw new Error(`GOOGLE_DRIVE_READBACK_FAILED: HTTP ${res.status}`);
  }

  const downloadedBytes = new Uint8Array(await res.arrayBuffer());
  if (downloadedBytes.byteLength !== expectedBytesLength) {
    throw new Error(
      `GOOGLE_DRIVE_READBACK_SIZE_MISMATCH: expected=${expectedBytesLength}, actual=${downloadedBytes.byteLength}`
    );
  }

  const actualSha = await sha256HexBytes(downloadedBytes);
  if (actualSha !== expectedSha256) {
    throw new Error(
      `GOOGLE_DRIVE_READBACK_SHA256_MISMATCH: expected=${expectedSha256}, actual=${actualSha}`
    );
  }

  return actualSha;
}

/**
 * Uploads an encrypted archive blob to Google Drive with resumable chunks and post-upload SHA-256 verification.
 * Fail-closed: if OAuth config is incomplete, makes zero network calls and returns DRIVE_PENDING_AUTH.
 */
export async function uploadEncryptedArchiveToGoogleDrive(
  config: GoogleDriveArchiveConfig | null | undefined,
  request: GoogleDriveUploadRequest,
  fetchImpl: FetchLike = globalThis.fetch
): Promise<GoogleDriveUploadResult> {
  const creds = normalizeGoogleDriveArchiveConfig(config);
  if (!creds) {
    return {
      configured: false,
      status: 'DRIVE_PENDING_AUTH',
      uploaded: false,
      verified: false,
      reason: 'GOOGLE_DRIVE_OAUTH_NOT_CONFIGURED',
    };
  }

  const bytes =
    typeof request.content === 'string'
      ? new TextEncoder().encode(request.content)
      : new Uint8Array(request.content);

  if (bytes.byteLength === 0) {
    return {
      configured: true,
      status: 'ARCHIVE_PENDING',
      uploaded: false,
      verified: false,
      reason: 'EMPTY_ARCHIVE_PAYLOAD',
    };
  }

  const fileName = String(request.fileName || '').trim();
  if (!fileName) {
    return {
      configured: true,
      status: 'ARCHIVE_PENDING',
      uploaded: false,
      verified: false,
      reason: 'MISSING_DRIVE_FILE_NAME',
    };
  }

  const mimeType = request.mimeType || 'application/json';
  const chunkSizeBytes = request.chunkSizeBytes ?? DEFAULT_CHUNK_SIZE_BYTES;
  const uploadedSha256 = await sha256HexBytes(bytes);

  let accessToken = '';
  let fileId: string | undefined;

  try {
    accessToken = await exchangeRefreshToken(fetchImpl, creds);
    const sessionUri = await initiateResumableSession(fetchImpl, accessToken, {
      fileName,
      folderId: creds.folderId,
      mimeType,
      totalBytes: bytes.byteLength,
      appProperties: request.metadataProperties,
    });

    fileId = await uploadResumableChunks(fetchImpl, sessionUri, bytes, mimeType, chunkSizeBytes);
    const verifiedSha256 = await verifyUploadedFileSha256(
      fetchImpl,
      accessToken,
      fileId,
      bytes.byteLength,
      uploadedSha256
    );

    return {
      configured: true,
      status: 'DRIVE_UPLOADED_VERIFIED',
      uploaded: true,
      verified: true,
      fileId,
      uploadedSha256,
      verifiedSha256,
      bytesUploaded: bytes.byteLength,
    };
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err ?? 'DRIVE_UPLOAD_ERROR');
    return {
      configured: true,
      status: 'ARCHIVE_PENDING',
      uploaded: false,
      verified: false,
      reason: sanitizeErrorMessage(rawMsg, [creds.clientSecret, creds.refreshToken, accessToken]),
      ...(fileId ? { fileId } : {}),
    };
  }
}
