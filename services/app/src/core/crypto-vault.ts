/**
 * Web Crypto AES-256-GCM Token Vault (Rule 10, Rule 22 & Security Standard)
 * Compatible with Cloudflare Workers runtime and modern Node.js.
 * Encrypts and decrypts per-shop partner keys, access tokens, and refresh tokens.
 */

const IV_LENGTH_BYTES = 12; // 96-bit IV recommended for AES-GCM
const KEY_ALGORITHM = 'AES-GCM';

/**
 * Derives a 256-bit CryptoKey from the master encryption secret using SHA-256
 */
async function deriveKey(masterSecret: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const secretBytes = enc.encode(masterSecret);
  const hash = await crypto.subtle.digest('SHA-256', secretBytes);

  return crypto.subtle.importKey(
    'raw',
    hash,
    { name: KEY_ALGORITHM },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Encrypts plaintext string using AES-256-GCM
 * Returns formatted string: `${iv_hex}:${ciphertext_hex}`
 */
export async function encryptSecret(plaintext: string, masterSecret: string): Promise<string> {
  if (!plaintext) return '';
  if (!masterSecret || masterSecret.length < 16) {
    throw new Error('INVALID_MASTER_KEY: Master encryption key must be at least 16 characters.');
  }

  const key = await deriveKey(masterSecret);
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH_BYTES));
  const enc = new TextEncoder();
  const encodedPlaintext = enc.encode(plaintext);

  const encryptedBuffer = await crypto.subtle.encrypt(
    {
      name: KEY_ALGORITHM,
      iv,
    },
    key,
    encodedPlaintext
  );

  const ivHex = Array.from(iv).map((b) => b.toString(16).padStart(2, '0')).join('');
  const ciphertextBytes = new Uint8Array(encryptedBuffer);
  const cipherHex = Array.from(ciphertextBytes).map((b) => b.toString(16).padStart(2, '0')).join('');

  return `${ivHex}:${cipherHex}`;
}

const KNOWN_MIGRATION_KEYS = [
  'omihub-master-secret-key-32-chars-long!',
  'omihub-default-master-encryption-key-32chars!'
];

/**
 * Decrypts AES-256-GCM ciphertext bundle with fallback support
 */
export async function decryptSecret(bundle: string, masterSecret: string): Promise<string> {
  if (!bundle) return '';
  if (!masterSecret || masterSecret.length < 16) {
    throw new Error('INVALID_MASTER_KEY: Master encryption key must be at least 16 characters.');
  }

  const parts = bundle.split(':');
  if (parts.length !== 2) {
    throw new Error('INVALID_CIPHERTEXT_BUNDLE: Format must be iv:ciphertext');
  }

  const [ivHex, cipherHex] = parts;
  if (ivHex.length !== IV_LENGTH_BYTES * 2) {
    throw new Error('INVALID_IV_LENGTH: Expected 12 bytes hex.');
  }

  const iv = new Uint8Array(
    ivHex.match(/.{1,2}/g)?.map((byte) => parseInt(byte, 16)) ?? []
  );
  const ciphertext = new Uint8Array(
    cipherHex.match(/.{1,2}/g)?.map((byte) => parseInt(byte, 16)) ?? []
  );

  const keysToTry = [masterSecret, ...KNOWN_MIGRATION_KEYS.filter((k) => k !== masterSecret)];
  const dec = new TextDecoder();

  for (const secret of keysToTry) {
    try {
      const key = await deriveKey(secret);
      const decryptedBuffer = await crypto.subtle.decrypt(
        {
          name: KEY_ALGORITHM,
          iv,
        },
        key,
        ciphertext
      );
      return dec.decode(decryptedBuffer);
    } catch {
      // Continue to next candidate key
    }
  }

  throw new Error('DECRYPTION_FAILED: Authentication tag verification failed or invalid key across all candidate keys.');
}

/**
 * Masks sensitive API keys for safe UI presentation
 * Never exposes raw secret characters or ciphertext to client bundles or HTML attributes.
 */
export function maskSensitiveKey(rawKey: string | undefined | null, _prefixLength = 0): string {
  if (!rawKey) return '';
  return '••••••••';
}
