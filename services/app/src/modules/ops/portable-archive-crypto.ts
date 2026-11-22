/**
 * Portable Web Crypto Archive Encryption & Integrity Verification.
 * Zero Windows DPAPI dependency: portable across Cloudflare Workers, Linux, macOS, and Windows.
 * Uses PBKDF2-SHA256 (210,000 iterations) + random 16B salt + random 12B IV + AES-256-GCM.
 */

export const PORTABLE_ARCHIVE_FORMAT = 'omihub-portable-archive-v1';
export const PORTABLE_ARCHIVE_KDF = 'PBKDF2-SHA256';
export const PORTABLE_ARCHIVE_CIPHER = 'AES-256-GCM';
export const PORTABLE_ARCHIVE_PBKDF2_ITERATIONS = 210_000;
export const MIN_ARCHIVE_PASSPHRASE_LENGTH = 12;

const SALT_BYTES = 16;
const IV_BYTES = 12;
const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/;

export interface PortableArchiveEnvelope {
  readonly format: typeof PORTABLE_ARCHIVE_FORMAT;
  readonly kdf: typeof PORTABLE_ARCHIVE_KDF;
  readonly iterations: number;
  readonly cipher: typeof PORTABLE_ARCHIVE_CIPHER;
  readonly saltB64: string;
  readonly ivB64: string;
  readonly ciphertextB64: string;
  readonly plaintextBytes: number;
  readonly plaintextSha256: string;
  readonly ciphertextSha256: string;
  readonly createdAtIso: string;
}

export interface DecryptedPortableArchive<T> {
  readonly payload: T;
  readonly plaintextSha256: string;
  readonly ciphertextSha256: string;
  readonly envelope: PortableArchiveEnvelope;
}

function assertValidPassphrase(passphrase: string): void {
  if (
    typeof passphrase !== 'string' ||
    passphrase.length < MIN_ARCHIVE_PASSPHRASE_LENGTH ||
    passphrase.trim().length === 0
  ) {
    throw new Error(
      `INVALID_ARCHIVE_PASSPHRASE: Archive passphrase must be at least ${MIN_ARCHIVE_PASSPHRASE_LENGTH} non-whitespace characters.`
    );
  }
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x2000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof b64 !== 'string' || b64.length === 0 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    throw new Error('ARCHIVE_DECRYPT_INVALID_FORMAT: Invalid base64 encoding in archive envelope.');
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function deriveAesGcmKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  usages: ReadonlyArray<KeyUsage>
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  const saltCopy = new Uint8Array(salt.byteLength);
  saltCopy.set(salt);

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltCopy.buffer,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    [...usages]
  );
}

/**
 * Encrypts a JSON-serializable payload into a self-verifying portable AES-256-GCM JSON envelope.
 */
export async function encryptPortableArchive(payload: unknown, passphrase: string): Promise<string> {
  assertValidPassphrase(passphrase);
  if (payload === undefined) {
    throw new Error('INVALID_ARCHIVE_PAYLOAD: Archive payload must not be undefined.');
  }

  const serialized = JSON.stringify(payload);
  if (typeof serialized !== 'string') {
    throw new Error('INVALID_ARCHIVE_PAYLOAD: Archive payload could not be serialized to JSON.');
  }

  const plaintextBytes = new TextEncoder().encode(serialized);
  const plaintextSha256 = await sha256HexBytes(plaintextBytes);

  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveAesGcmKey(passphrase, salt, PORTABLE_ARCHIVE_PBKDF2_ITERATIONS, ['encrypt']);

  const ivCopy = new Uint8Array(iv.byteLength);
  ivCopy.set(iv);
  const ptCopy = new Uint8Array(plaintextBytes.byteLength);
  ptCopy.set(plaintextBytes);

  const encryptedBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: ivCopy.buffer },
    key,
    ptCopy.buffer
  );
  const ciphertextBytes = new Uint8Array(encryptedBuf);
  const ciphertextSha256 = await sha256HexBytes(ciphertextBytes);

  const envelope: PortableArchiveEnvelope = {
    format: PORTABLE_ARCHIVE_FORMAT,
    kdf: PORTABLE_ARCHIVE_KDF,
    iterations: PORTABLE_ARCHIVE_PBKDF2_ITERATIONS,
    cipher: PORTABLE_ARCHIVE_CIPHER,
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(ciphertextBytes),
    plaintextBytes: plaintextBytes.byteLength,
    plaintextSha256,
    ciphertextSha256,
    createdAtIso: new Date().toISOString(),
  };

  return JSON.stringify(envelope);
}

/**
 * Decrypts and strictly verifies a portable archive JSON envelope.
 * Fails closed on malformed envelope, ciphertext tamper, wrong passphrase, or plaintext SHA-256 mismatch.
 */
export async function decryptAndVerifyPortableArchive<T = unknown>(
  envelopeJson: string,
  passphrase: string
): Promise<DecryptedPortableArchive<T>> {
  assertValidPassphrase(passphrase);
  if (typeof envelopeJson !== 'string' || envelopeJson.trim().length === 0) {
    throw new Error('ARCHIVE_DECRYPT_INVALID_FORMAT: Archive envelope JSON must be a non-empty string.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(envelopeJson);
  } catch {
    throw new Error('ARCHIVE_DECRYPT_INVALID_FORMAT: Archive envelope is not valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('ARCHIVE_DECRYPT_INVALID_FORMAT: Archive envelope must be a JSON object.');
  }

  const candidate = parsed as Partial<PortableArchiveEnvelope>;
  if (candidate.format !== PORTABLE_ARCHIVE_FORMAT) {
    throw new Error(`ARCHIVE_DECRYPT_INVALID_FORMAT: Unsupported archive format "${String(candidate.format ?? '')}".`);
  }
  if (candidate.kdf !== PORTABLE_ARCHIVE_KDF || candidate.cipher !== PORTABLE_ARCHIVE_CIPHER) {
    throw new Error('ARCHIVE_DECRYPT_INVALID_FORMAT: Unsupported archive KDF or cipher.');
  }
  if (
    typeof candidate.iterations !== 'number' ||
    !Number.isInteger(candidate.iterations) ||
    candidate.iterations < PORTABLE_ARCHIVE_PBKDF2_ITERATIONS
  ) {
    throw new Error('ARCHIVE_DECRYPT_INVALID_FORMAT: Invalid PBKDF2 iteration count.');
  }
  if (
    typeof candidate.plaintextSha256 !== 'string' ||
    !HEX_SHA256_PATTERN.test(candidate.plaintextSha256) ||
    typeof candidate.ciphertextSha256 !== 'string' ||
    !HEX_SHA256_PATTERN.test(candidate.ciphertextSha256)
  ) {
    throw new Error('ARCHIVE_DECRYPT_INVALID_FORMAT: Missing or malformed SHA-256 integrity digest.');
  }
  if (
    typeof candidate.saltB64 !== 'string' ||
    typeof candidate.ivB64 !== 'string' ||
    typeof candidate.ciphertextB64 !== 'string'
  ) {
    throw new Error('ARCHIVE_DECRYPT_INVALID_FORMAT: Missing salt, iv, or ciphertext.');
  }

  const salt = base64ToBytes(candidate.saltB64);
  const iv = base64ToBytes(candidate.ivB64);
  const ciphertext = base64ToBytes(candidate.ciphertextB64);

  if (salt.byteLength !== SALT_BYTES) {
    throw new Error('ARCHIVE_DECRYPT_INVALID_FORMAT: Invalid salt length.');
  }
  if (iv.byteLength !== IV_BYTES) {
    throw new Error('ARCHIVE_DECRYPT_INVALID_FORMAT: Invalid IV length.');
  }
  if (ciphertext.byteLength <= 16) {
    throw new Error('ARCHIVE_DECRYPT_INVALID_FORMAT: Ciphertext too short for AES-GCM authentication tag.');
  }

  const actualCiphertextSha = await sha256HexBytes(ciphertext);
  if (!constantTimeEqualHex(actualCiphertextSha, candidate.ciphertextSha256)) {
    throw new Error('ARCHIVE_CIPHERTEXT_TAMPERED: Ciphertext SHA-256 integrity check failed.');
  }

  const key = await deriveAesGcmKey(passphrase, salt, candidate.iterations, ['decrypt']);
  const ivCopy = new Uint8Array(iv.byteLength);
  ivCopy.set(iv);
  const ctCopy = new Uint8Array(ciphertext.byteLength);
  ctCopy.set(ciphertext);

  let decryptedBuf: ArrayBuffer;
  try {
    decryptedBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivCopy.buffer },
      key,
      ctCopy.buffer
    );
  } catch {
    throw new Error(
      'ARCHIVE_DECRYPT_AUTH_FAILED: Wrong passphrase or AES-GCM authentication tag verification failed.'
    );
  }

  const plaintextBytes = new Uint8Array(decryptedBuf);
  if (
    typeof candidate.plaintextBytes === 'number' &&
    candidate.plaintextBytes !== plaintextBytes.byteLength
  ) {
    throw new Error('ARCHIVE_PLAINTEXT_SIZE_MISMATCH: Decrypted byte length mismatch.');
  }

  const actualPlaintextSha = await sha256HexBytes(plaintextBytes);
  if (!constantTimeEqualHex(actualPlaintextSha, candidate.plaintextSha256)) {
    throw new Error('ARCHIVE_PLAINTEXT_HASH_MISMATCH: Decrypted plaintext SHA-256 verification failed.');
  }

  let payload: T;
  try {
    payload = JSON.parse(new TextDecoder().decode(plaintextBytes)) as T;
  } catch {
    throw new Error('ARCHIVE_PLAINTEXT_INVALID_JSON: Decrypted archive payload is not valid JSON.');
  }

  return {
    payload,
    plaintextSha256: actualPlaintextSha,
    ciphertextSha256: actualCiphertextSha,
    envelope: candidate as PortableArchiveEnvelope,
  };
}
