(() => {
  const api = window.SHV_AUTH?.API || window.SHV_API || 'https://huyvan-worker-api.nghiemchihuy.workers.dev'
  const state = {
    open: false,
    mode: 'edit',
    view: 'edit',
    loading: false,
    saving: false,
    editor: null,
    draft: null,
    baseline: '',
    preview: null,
    error: '',
    filter: '',
    exitWarning: false,
    pendingImages: [],
    transientMedia: new Map()
  }

  function copy(value) {
    return JSON.parse(JSON.stringify(value))
  }

  function numericInput(value) {
    if (value === '') return null
    const number = Number(value)
    return Number.isFinite(number) ? number : value
  }

  function asDraft(editor) {
    return {
      product_name: editor.product.product_name,
      description: editor.product.description,
      tags: [...(editor.product.tags || [])],
      images: [...new Set([editor.product.image_url, ...(editor.product.images || [])].filter(Boolean))],
      weight_g: editor.product.weight_g,
      length_cm: editor.product.length_cm,
      width_cm: editor.product.width_cm,
      height_cm: editor.product.height_cm,
      hidden_from_mapping: Boolean(editor.product.hidden_from_mapping),
      variants: (editor.variants || []).map(variant => ({
        original_sku: variant.sku,
        sku: variant.sku,
        sale_price: variant.sale_price,
        cost_invoice: variant.cost_invoice,
        cost_real: variant.cost_real,
        stock_main: variant.stock_main,
        stock_sub: variant.stock_sub,
        min_stock: variant.min_stock
      }))
    }
  }

  function draftSnapshot() {
    return JSON.stringify({
      draft: state.draft || {},
      pendingImages: state.pendingImages.map(item => `${item.file.name}:${item.file.size}:${item.file.lastModified}`)
    })
  }

  function changed() {
    return state.open && draftSnapshot() !== state.baseline
  }

  function render() {
    window.SkuListEditorView?.render(state, changed())
  }

  async function request(path, options = {}) {
    const response = await fetch(`${api}${path}`, options)
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || payload.status === 'error') throw new Error(payload.message || 'Không thể xử lý thay đổi sản phẩm.')
    return payload
  }

  async function open(sku, mode = 'edit') {
    state.open = true
    state.mode = mode === 'inventory' ? 'inventory' : 'edit'
    state.view = 'edit'
    state.loading = true
    state.saving = false
    state.editor = null
    state.draft = null
    state.preview = null
    state.error = ''
    state.filter = ''
    state.exitWarning = false
    state.pendingImages = []
    state.transientMedia = new Map()
    render()
    try {
      const payload = await request(`/api/products/card-editor?sku=${encodeURIComponent(sku)}`)
      state.editor = payload
      state.draft = asDraft(payload)
      state.baseline = draftSnapshot()
    } catch (error) {
      state.error = error.message || 'Chưa mở được sản phẩm.'
    } finally {
      state.loading = false
      render()
    }
  }

  function close(force = false) {
    if (!force && changed()) {
      state.exitWarning = true
      render()
      return
    }
    state.open = false
    cleanupTransientMedia()
    state.editor = null
    state.draft = null
    state.preview = null
    state.error = ''
    state.exitWarning = false
    document.body.classList.remove('sku-list-editor-open')
    window.SkuListEditorView?.remove()
  }

  function setProductField(field, value) {
    if (!state.draft || state.saving) return
    if (field === 'tags') value = String(value || '').split(/[\n,]/).map(item => item.trim()).filter(Boolean)
    if (['weight_g', 'length_cm', 'width_cm', 'height_cm'].includes(field)) value = numericInput(value)
    if (field === 'hidden_from_mapping') value = Boolean(value)
    state.draft[field] = value
    if (state.view === 'preview') state.view = 'edit'
    state.preview = null
    state.error = ''
    render()
  }

  function syncPreviewControl() {
    const previewButton = document.querySelector('[data-editor-action="preview"]')
    if (previewButton) previewButton.disabled = state.saving || !changed()
  }

  function setVariantField(originalSku, field, value, options = {}) {
    if (!state.draft || state.saving) return
    const target = state.draft.variants.find(variant => variant.original_sku === originalSku)
    if (!target) return
    target[field] = field === 'sku' ? String(value || '').trim() : numericInput(value)
    if (state.view === 'preview') state.view = 'edit'
    state.preview = null
    state.error = ''
    if (options.render === false) syncPreviewControl()
    else render()
  }

  function setFilter(value) {
    state.filter = String(value || '')
    render()
  }

  function goEdit() {
    state.view = 'edit'
    state.error = ''
    render()
  }

  async function preview() {
    if (!state.editor || !changed() || state.saving) return
    state.saving = true
    state.error = ''
    render()
    try {
      await uploadPendingImages()
      const result = await request('/api/products/card-editor/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sku: state.editor.product.sku, base_version: state.editor.version, changes: state.draft })
      })
      state.preview = result
      state.view = 'preview'
    } catch (error) {
      state.error = error.message || 'Chưa xem trước được thay đổi.'
    } finally {
      state.saving = false
      render()
    }
  }

  async function confirm() {
    if (!state.editor || !state.preview || state.saving) return
    state.saving = true
    state.error = ''
    render()
    try {
      const result = await request('/api/products/card-editor/confirm', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku: state.editor.product.sku,
          base_version: state.editor.version,
          changes: state.draft,
          confirmation_token: state.preview.confirmation_token,
          confirmed: true
        })
      })
      state.editor = result.editor
      state.draft = asDraft(result.editor)
      state.baseline = draftSnapshot()
      state.transientMedia.clear()
      window.SkuListActions?.toast('Đã lưu thay đổi vào Kho nội bộ.')
      await window.SkuListState?.load()
      close(true)
    } catch (error) {
      state.error = error.message || 'Chưa lưu được thay đổi.'
      state.view = 'edit'
      state.preview = null
      state.saving = false
      render()
    }
  }

  function discard() {
    if (!state.editor) return close(true)
    state.draft = asDraft(state.editor)
    clearPendingImages()
    state.baseline = draftSnapshot()
    close(true)
  }

  function stay() {
    state.exitWarning = false
    render()
  }

  function scrollTo(section) {
    document.getElementById(`skuEditorSection-${section}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function clearPendingImages() {
    state.pendingImages.forEach(item => URL.revokeObjectURL(item.preview))
    state.pendingImages = []
  }

  function addImages(files) {
    if (!state.draft || state.saving) return
    try {
      const selected = window.SHVProductMedia?.validate(files) || []
      const remaining = Math.max(0, 8 - state.draft.images.length - state.pendingImages.length)
      if (selected.length > remaining) throw new Error(`Chỉ còn ${remaining} vị trí ảnh trong sản phẩm này.`)
      state.pendingImages.push(...selected.map(file => ({ id: crypto.randomUUID(), file, preview: URL.createObjectURL(file) })))
      state.preview = null
      state.view = 'edit'
      state.error = ''
      render()
    } catch (error) {
      state.error = error.message || 'Không thể nhận ảnh từ máy tính.'
      render()
    }
  }

  function removeImage(value) {
    if (!state.draft || state.saving) return
    const pending = state.pendingImages.find(item => item.id === value)
    if (pending) {
      URL.revokeObjectURL(pending.preview)
      state.pendingImages = state.pendingImages.filter(item => item.id !== value)
    } else {
      state.draft.images = state.draft.images.filter(url => url !== value)
      if (state.draft.image_url === value) state.draft.image_url = state.draft.images[0] || ''
      const key = state.transientMedia.get(value)
      if (key) {
        state.transientMedia.delete(value)
        window.SHVProductMedia?.discard({ key, api }).catch(() => {})
      }
    }
    state.preview = null
    state.view = 'edit'
    render()
  }

  function makePrimaryImage(value) {
    if (!state.draft || !state.draft.images.includes(value)) return
    state.draft.images = [value, ...state.draft.images.filter(url => url !== value)]
    state.draft.image_url = value
    state.preview = null
    state.view = 'edit'
    render()
  }

  async function uploadPendingImages() {
    if (!state.pendingImages.length) return
    const uploaded = await window.SHVProductMedia.upload({
      sku: state.editor.product.sku,
      files: state.pendingImages.map(item => item.file),
      api
    })
    uploaded.forEach(item => state.transientMedia.set(item.url, item.key))
    state.draft.images.push(...uploaded.map(item => item.url))
    if (!state.draft.image_url) state.draft.image_url = state.draft.images[0] || ''
    clearPendingImages()
  }

  function cleanupTransientMedia() {
    state.transientMedia.forEach(key => window.SHVProductMedia?.discard({ key, api }).catch(() => {}))
    state.transientMedia.clear()
    clearPendingImages()
  }

  window.SkuListEditor = {
    get: () => state,
    open,
    close,
    discard,
    setProductField,
    setVariantField,
    addImages,
    removeImage,
    makePrimaryImage,
    setFilter,
    goEdit,
    preview,
    confirm,
    stay,
    scrollTo
  }
})()
