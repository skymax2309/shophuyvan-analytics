(() => {
  const MAX_FILES = 8
  const MAX_BYTES = 5 * 1024 * 1024
  const acceptedTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])

  function validate(files) {
    const selected = [...(files || [])]
    if (!selected.length) return []
    if (selected.length > MAX_FILES) throw new Error('Mỗi lần chỉ chọn tối đa 8 ảnh.')
    selected.forEach(file => {
      if (!acceptedTypes.has(file.type)) throw new Error('Chỉ nhận ảnh JPEG, PNG hoặc WebP.')
      if (file.size <= 0 || file.size > MAX_BYTES) throw new Error('Mỗi ảnh tối đa 5MB.')
    })
    return selected
  }

  async function upload({ sku, files, api }) {
    const selected = validate(files)
    if (!String(sku || '').trim()) throw new Error('Hãy nhập SKU trước khi tải ảnh từ máy tính.')
    if (!selected.length) return []
    const form = new FormData()
    form.append('sku', String(sku).trim())
    selected.forEach(file => form.append('images', file, file.name))
    const response = await fetch(`${api}/api/products/card-editor/media`, { method: 'POST', body: form })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || payload.status === 'error') throw new Error(payload.message || 'Không thể tải ảnh lên Kho ảnh.')
    return Array.isArray(payload.uploaded) ? payload.uploaded : []
  }

  async function discard({ key, api }) {
    if (!key) return
    await fetch(`${api}/api/products/card-editor/media?key=${encodeURIComponent(key)}`, { method: 'DELETE' })
  }

  window.SHVProductMedia = { validate, upload, discard }
})()
