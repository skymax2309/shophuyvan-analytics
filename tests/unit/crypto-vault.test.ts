import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { encryptSecret, decryptSecret, maskSensitiveKey } from '../../services/app/src/core/crypto-vault.ts';

describe('Phase 2 Security: AES-256-GCM Crypto Vault Unit Tests', () => {
  const masterKey = 'omihub-super-master-key-32-chars-long!';
  const sampleSecret = 'shpk656e695247584c4f54514374784459786e616848654166634f594c4e4853';

  it('should encrypt and decrypt a secret correctly with 100% roundtrip fidelity', async () => {
    const encrypted = await encryptSecret(sampleSecret, masterKey);
    assert.notEqual(encrypted, sampleSecret);
    assert.ok(encrypted.includes(':'));

    const decrypted = await decryptSecret(encrypted, masterKey);
    assert.equal(decrypted, sampleSecret);
  });

  it('should generate different ciphertexts (random IVs) for the same plaintext', async () => {
    const enc1 = await encryptSecret(sampleSecret, masterKey);
    const enc2 = await encryptSecret(sampleSecret, masterKey);
    assert.notEqual(enc1, enc2);

    const dec1 = await decryptSecret(enc1, masterKey);
    const dec2 = await decryptSecret(enc2, masterKey);
    assert.equal(dec1, sampleSecret);
    assert.equal(dec2, sampleSecret);
  });

  it('should throw DECRYPTION_FAILED if ciphertext is tampered', async () => {
    const encrypted = await encryptSecret(sampleSecret, masterKey);
    const [ivHex, cipherHex] = encrypted.split(':');
    // Tamper one character in ciphertext
    const tamperedHex = (cipherHex[0] === 'a' ? 'b' : 'a') + cipherHex.substring(1);
    const tamperedBundle = `${ivHex}:${tamperedHex}`;

    await assert.rejects(
      async () => decryptSecret(tamperedBundle, masterKey),
      /DECRYPTION_FAILED/
    );
  });

  it('should throw DECRYPTION_FAILED if decrypted with wrong master key', async () => {
    const encrypted = await encryptSecret(sampleSecret, masterKey);
    const wrongKey = 'wrong-master-key-different-secret-chars!';

    await assert.rejects(
      async () => decryptSecret(encrypted, wrongKey),
      /DECRYPTION_FAILED/
    );
  });

  it('should mask sensitive keys safely for UI display with zero leaked characters', () => {
    const masked = maskSensitiveKey(sampleSecret, 8);
    assert.equal(masked, '••••••••');
    assert.equal(maskSensitiveKey('short', 8), '••••••••');
    assert.equal(maskSensitiveKey(''), '');
  });
});
