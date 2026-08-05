function textBytes(value) {
  return new TextEncoder().encode(String(value ?? '')).byteLength
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value ?? '')))
  return [...new Uint8Array(digest)]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
}

export async function putAndVerifyR2Text(storage, key, payload, options = {}) {
  if (!storage?.put) throw new Error('archive_storage_unavailable')
  if (typeof storage.get !== 'function') throw new Error('archive_readback_unavailable')

  const sourceHash = await sha256Hex(payload)
  const customMetadata = {
    ...(options.customMetadata || {}),
    sha256: sourceHash
  }
  await storage.put(key, payload, {
    ...options,
    customMetadata
  })

  const storedObject = await storage.get(key)
  if (!storedObject || typeof storedObject.text !== 'function') {
    throw new Error('archive_readback_missing')
  }
  const readbackPayload = await storedObject.text()
  const readbackHash = await sha256Hex(readbackPayload)
  if (sourceHash !== readbackHash) throw new Error('archive_readback_hash_mismatch')

  return {
    archive_key: key,
    approx_bytes: textBytes(payload),
    sha256: sourceHash,
    verified: true
  }
}
