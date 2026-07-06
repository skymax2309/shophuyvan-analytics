(function () {
  const API = window.SHV_API || 'https://huyvan-worker-api.nghiemchihuy.workers.dev'
  const IMAGEFLOW_URL = window.SHV_IMAGEFLOW_URL || 'http://127.0.0.1:7096'
  const bundleHelper = window.SHVProductKnowledgeBundle
  const metaHelper = window.SHVProductKnowledgeMeta
  const lineageHelper = window.SHVProductKnowledgeLineage
  const state = {
    activeId: null,
    activeStatus: '',
    activeKnowledge: null,
    activeVisualId: null,
    sourceFile: null,
    sourcePreviewUrl: ''
  }

  const SOURCE_FILE_MAX_BYTES = 10 * 1024 * 1024
  const SOURCE_FILE_TYPES = new Map([
    ['image/jpeg', new Set(['jpg', 'jpeg'])],
    ['image/png', new Set(['png'])],
    ['image/webp', new Set(['webp'])],
    ['application/pdf', new Set(['pdf'])]
  ])

  function qs(selector) {
    return document.querySelector(selector)
  }

  function opsEnabled() {
    return document.body?.dataset.pkOps === 'true'
  }

  function productTruthReadOnly() {
    return document.body?.dataset.pkMode === 'product-truth' && !opsEnabled()
  }

  function esc(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;')
  }

  function hasBrokenDisplayText(value) {
    const text = String(value ?? '').trim()
    if (!text) return false
    return text.includes('\uFFFD') || /\?{2,}/.test(text)
  }

  function knowledgeDisplayTitle(row = {}) {
    const title = String(row.title ?? '').trim()
    if (title && !hasBrokenDisplayText(title)) return title

    const typeText = metaHelper?.typeLabel(row.knowledge_type) || 'Thông tin sản phẩm'
    const parts = [row.sku, row.model_key].map(value => String(value ?? '').trim()).filter(Boolean)
    return parts.length ? `${typeText} - ${parts.join(' - ')}` : typeText
  }

  function toast(message, isError = false) {
    const el = qs('#pkToast')
    if (!el) return
    el.textContent = message
    el.classList.toggle('error', isError)
    el.classList.add('show')
    setTimeout(() => el.classList.remove('show'), 3000)
  }

  function setBusy(button, busy, label) {
    if (!button) return
    if (busy) {
      button.dataset.label = button.textContent
      button.textContent = 'Đang xử lý...'
      button.disabled = true
      return
    }
    button.textContent = label || button.dataset.label || button.textContent
    button.disabled = false
  }

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) }
    if (!(options.body instanceof FormData)) headers['Content-Type'] = 'application/json'
    const res = await fetch(`${API}${path}`, {
      ...options,
      headers,
      cache: 'no-store'
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.ok === false) {
      const err = new Error(friendlyError(data.error))
      err.data = data
      throw err
    }
    return data
  }

  function friendlyError(code) {
    return bundleHelper?.friendlyErrorMessage(code) || 'Thao tác chưa thực hiện được. Vui lòng kiểm tra lại dữ liệu.'
  }

  function setInlineHelp(row = null) {
    const el = qs('#pkInlineHelp')
    if (!el) return
    const fallback = el.dataset.defaultHtml || (el.dataset.defaultHtml = el.innerHTML)
    el.innerHTML = lineageHelper?.helpHtml(row, fallback) || fallback
  }

  function setEditingBadge(status, fallbackText = 'Chưa chọn sản phẩm') {
    const el = qs('#pkEditingBadge')
    if (!el) return
    if (!status) {
      el.outerHTML = `<span id="pkEditingBadge" class="pk-badge muted">${esc(fallbackText)}</span>`
      return
    }
    const html = metaHelper?.knowledgeBadge(status) || `<span class="pk-badge muted">${esc(fallbackText)}</span>`
    el.outerHTML = html.replace('<span', '<span id="pkEditingBadge"')
  }

  function fillSummary(summary = {}) {
    qs('#pkPendingCount').textContent = Number(summary.pending_review || 0)
    qs('#pkDraftCount').textContent = Number(summary.draft || 0)
    qs('#pkApprovedCount').textContent = Number(summary.approved || 0)
  }

  function fillUnmatchedSummary(summary = {}) {
    const count = Number(summary.count ?? summary.new ?? 0)
    qs('#pkUnmatchedCount').textContent = count
  }

  function queueItem(row) {
    const lineage = lineageHelper?.queueMeta(row) || 'Chưa gắn DNA'
    const productMeta = `SKU ${esc(row.sku)} · Mẫu ${esc(row.model_key || 'chưa đặt')}`
    const sourceMeta = row.source_dna_version ? ` · ImageFlow ${esc(row.source_dna_version)}` : ''
    const queueMeta = opsEnabled() ? `${productMeta} · ${esc(lineage)}` : `${productMeta}${sourceMeta}`
    return `
      <article class="pk-row">
        <div class="pk-row-title">
          <b>${esc(knowledgeDisplayTitle(row))}</b>
          <span>${queueMeta}</span>
        </div>
        <div>${metaHelper?.knowledgeBadge(row.approval_status) || ''}</div>
        <button class="pk-btn secondary" type="button" data-pk-open="${esc(row.id)}">Xem</button>
      </article>
    `
  }

  async function loadQueue() {
    const box = qs('#pkQueue')
    box.innerHTML = '<div class="pk-loading">Đang tải thông tin đã đồng bộ từ ImageFlow...</div>'
    const params = new URLSearchParams()
    params.set('status', qs('#pkStatusFilter').value)
    const sku = qs('#pkSkuFilter').value.trim()
    const model = qs('#pkModelFilter').value.trim()
    const stale = lineageHelper?.staleParam(qs('#pkStaleFilter')?.value)
    if (sku) params.set('sku', sku)
    if (model) params.set('model', model)
    if (stale) params.set('stale', stale)
    try {
      const data = await api(`/api/product-core/knowledge?${params.toString()}`)
      fillSummary(data.summary || {})
      const rows = data.knowledge || []
      box.innerHTML = rows.length ? rows.map(queueItem).join('') : '<div class="pk-empty">Chưa có thông tin sản phẩm nào phù hợp bộ lọc này. Tạo hoặc đồng bộ nội dung nguồn trong ImageFlow.</div>'
    } catch (err) {
      box.innerHTML = `<div class="pk-error">${esc(err.message)}</div>`
    }
  }

  function shortText(value, limit = 180) {
    const text = String(value || '').replace(/\s+/g, ' ').trim()
    return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
  }

  function imageflowLink(row = {}) {
    const url = new URL(IMAGEFLOW_URL)
    url.searchParams.set('from', 'shv-product-knowledge')
    if (row.id) url.searchParams.set('knowledge_id', row.id)
    if (row.sku) url.searchParams.set('sku', row.sku)
    if (row.model_key) url.searchParams.set('model', row.model_key)
    if (row.candidate_id) url.searchParams.set('case', row.candidate_id)
    if (row.extracted_sku) url.searchParams.set('sku', row.extracted_sku)
    if (row.extracted_model) url.searchParams.set('model', row.extracted_model)
    return url.toString()
  }

  function openImageFlowForCurrent() {
    const row = state.activeKnowledge || {
      sku: qs('#pkSkuInput')?.value?.trim() || qs('#pkSkuFilter')?.value?.trim(),
      model_key: qs('#pkModelInput')?.value?.trim() || qs('#pkModelFilter')?.value?.trim()
    }
    window.open(imageflowLink(row), '_blank', 'noopener')
  }

  function lockProductTruthForm() {
    if (!productTruthReadOnly()) return
    const form = qs('#pkForm')
    if (!form) return
    form.querySelectorAll('input, textarea').forEach(input => {
      input.readOnly = true
      input.setAttribute('aria-readonly', 'true')
    })
    form.querySelectorAll('select, input[type="checkbox"]').forEach(input => {
      input.disabled = true
    })
    ;['#pkSaveBtn', '#pkSubmitBtn', '#pkApproveBtn', '#pkRejectBtn'].forEach(selector => {
      const button = qs(selector)
      if (button) {
        button.hidden = true
        button.setAttribute('aria-hidden', 'true')
        button.disabled = true
      }
    })
  }

  function caseImages(row = {}) {
    const urls = Array.isArray(row.customer_image_urls) ? row.customer_image_urls.slice(0, 4) : []
    if (!urls.length) return '<div class="pk-case-no-image">Chưa có ảnh khách</div>'
    return `<div class="pk-case-images">${urls.map(url => `<img src="${esc(url)}" alt="Ảnh khách gửi" loading="lazy">`).join('')}</div>`
  }

  function unmatchedItem(row = {}) {
    const candidates = Array.isArray(row.suggested_matches) ? row.suggested_matches.slice(0, 3) : []
    return `
      <article class="pk-case">
        <div class="pk-case-main">
          <div class="pk-case-top">
            ${metaHelper?.unmatchedBadge(row.match_status) || ''}
            <span>${esc(row.channel || 'nội bộ')} · ${esc(row.shop_id || 'chưa rõ shop')}</span>
          </div>
          <b>${esc(shortText(row.raw_text || row.extracted_product_name || 'Khách chưa gửi mô tả rõ'))}</b>
          <div class="pk-case-meta">
            <span>SKU gợi ý: ${esc(row.extracted_sku || 'chưa có')}</span>
            <span>Mẫu gợi ý: ${esc(row.extracted_model || 'chưa có')}</span>
            <span>Độ tin cậy: ${Math.round(Number(row.confidence || 0) * 100)}%</span>
          </div>
          ${candidates.length ? `<div class="pk-case-suggest">${candidates.map(item => `<span>${esc(item.sku || item.product_key || item.name || 'Gợi ý')}</span>`).join('')}</div>` : ''}
        </div>
        ${caseImages(row)}
        <div class="pk-case-actions">
          <a class="pk-btn secondary" href="${esc(imageflowLink(row))}" target="_blank" rel="noopener">Mở ImageFlow</a>
        </div>
      </article>
    `
  }

  function sourceHref(row = {}) {
    const uri = String(row.source_uri || '').trim()
    if (/^https?:\/\//i.test(uri)) return uri
    const fileKey = String(row.source_file_key || '').trim()
    return fileKey ? `${API}/api/file/${encodeURIComponent(fileKey)}` : ''
  }

  function sourceItem(row = {}) {
    const href = sourceHref(row)
    const title = row.source_title || metaHelper?.sourceTitle(row.source_type) || 'Ảnh hướng dẫn'
    const canReview = row.source_status === 'pending_review' || row.source_status === 'active'
    return `
      <article class="pk-source-item">
        <div>
          <div class="pk-source-title">
            <b>${esc(title)}</b>
            ${metaHelper?.sourceBadge(row.source_status) || ''}
          </div>
          <p>${esc(metaHelper?.sourceLabel(row.source_type) || row.source_type || 'Nguồn ảnh')}</p>
          ${row.extracted_text ? `<small>${esc(shortText(row.extracted_text, 160))}</small>` : ''}
          ${row.notes ? `<small>${esc(shortText(row.notes, 160))}</small>` : ''}
        </div>
        <div class="pk-source-link">
          ${href ? `<a class="pk-btn secondary" href="${esc(href)}" target="_blank" rel="noopener">Mở ảnh</a>` : '<span>Chưa có link</span>'}
          ${canReview ? `
            <button class="pk-btn good" type="button" data-pk-source-id="${esc(row.id)}" data-pk-source-status="approved">Dùng ảnh</button>
            <button class="pk-btn danger" type="button" data-pk-source-id="${esc(row.id)}" data-pk-source-status="rejected">Không dùng</button>
          ` : ''}
        </div>
      </article>
    `
  }

  async function loadSources() {
    const box = qs('#pkSourceList')
    if (!box) return
    if (!opsEnabled()) {
      box.textContent = 'Ảnh và DNA được đồng bộ từ ImageFlow, không xử lý ở màn này.'
      return
    }
    if (!state.activeId) {
      box.textContent = 'Chọn hoặc đồng bộ thông tin sản phẩm trước khi gắn ảnh.'
      return
    }
    box.innerHTML = '<div class="pk-loading">Đang tải ảnh hướng dẫn...</div>'
    try {
      const data = await api(`/api/product-core/knowledge/${state.activeId}/sources`)
      const rows = data.sources || []
      box.innerHTML = rows.length ? rows.map(sourceItem).join('') : '<div class="pk-empty">Chưa có ảnh hướng dẫn nào được gắn với nội dung này.</div>'
    } catch (err) {
      box.innerHTML = `<div class="pk-error">${esc(err.message)}</div>`
    }
  }

  function clearSourceForm() {
    qs('#pkSourceTitleInput').value = ''
    qs('#pkSourceUriInput').value = ''
    qs('#pkSourceTextInput').value = ''
    qs('#pkSourceNotesInput').value = ''
    qs('#pkSourceStatusInput').value = 'pending_review'
  }

  function sourceFileExtension(name = '') {
    return String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || ''
  }

  function sourceFileError(file) {
    if (!file) return 'Vui lòng chọn ảnh hoặc PDF cần tải lên.'
    if (!file.size || file.size > SOURCE_FILE_MAX_BYTES) return 'File quá lớn. Dung lượng tối đa là 10MB.'
    const allowedExtensions = SOURCE_FILE_TYPES.get(String(file.type || '').toLowerCase())
    if (!allowedExtensions || !allowedExtensions.has(sourceFileExtension(file.name))) {
      return 'Chỉ nhận file JPG, PNG, WebP hoặc PDF.'
    }
    return ''
  }

  function sourceFileSize(bytes) {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  function clearSourceFile() {
    if (state.sourcePreviewUrl) URL.revokeObjectURL(state.sourcePreviewUrl)
    state.sourceFile = null
    state.sourcePreviewUrl = ''
    const input = qs('#pkSourceFileInput')
    if (input) input.value = ''
    const preview = qs('#pkSourcePreview')
    if (preview) preview.textContent = 'Chưa chọn file.'
    const error = qs('#pkSourceUploadError')
    if (error) error.textContent = ''
    updateSourceUploadState()
  }

  function renderSourceFile(file) {
    const preview = qs('#pkSourcePreview')
    const error = qs('#pkSourceUploadError')
    const message = sourceFileError(file)
    if (message) {
      if (state.sourcePreviewUrl) URL.revokeObjectURL(state.sourcePreviewUrl)
      state.sourcePreviewUrl = ''
      if (error) error.textContent = message
      state.sourceFile = null
      const input = qs('#pkSourceFileInput')
      if (input) input.value = ''
      if (preview) preview.textContent = 'Chưa chọn file hợp lệ.'
      updateSourceUploadState()
      return
    }
    if (state.sourcePreviewUrl) URL.revokeObjectURL(state.sourcePreviewUrl)
    state.sourceFile = file
    state.sourcePreviewUrl = String(file.type || '').startsWith('image/') ? URL.createObjectURL(file) : ''
    if (error) error.textContent = ''
    if (preview) {
      preview.innerHTML = `
        ${state.sourcePreviewUrl ? `<img src="${esc(state.sourcePreviewUrl)}" alt="Ảnh đã chọn">` : '<span class="pk-source-file-mark">PDF</span>'}
        <div>
          <b>${esc(file.name)}</b>
          <small>${esc(sourceFileSize(file.size))}</small>
        </div>
        <button class="pk-btn ghost" type="button" data-pk-source-clear>Xóa</button>
      `
    }
    updateSourceUploadState()
  }

  function updateSourceUploadState() {
    const input = qs('#pkSourceFileInput')
    const button = qs('#pkSourceUploadBtn')
    if (input) input.disabled = false
    if (button) button.disabled = !state.sourceFile
  }

  async function ensureDraftForUpload() {
    if (state.activeId) return true
    const payload = formPayload()
    if (!payload.sku || !payload.model_key) {
      qs('#pkSourceUploadError').textContent = 'Nhập SKU và mẫu trước khi tải ảnh.'
      toast('Nhập SKU và mẫu trước khi tải ảnh.', true)
      return false
    }
    const data = await api('/api/product-core/knowledge', {
      method: 'POST',
      body: JSON.stringify(payload)
    })
    const knowledge = data.knowledge || {}
    state.activeId = knowledge.id || null
    state.activeStatus = knowledge.approval_status || 'draft'
    setEditingBadge(state.activeStatus)
    updateActionState()
    await loadQueue()
    toast('Đã giữ bản tạm để tải ảnh hướng dẫn.')
    return Boolean(state.activeId)
  }

  async function uploadSource() {
    const button = qs('#pkSourceUploadBtn')
    setBusy(button, true)
    try {
      const errorMessage = sourceFileError(state.sourceFile)
      if (errorMessage) throw new Error(errorMessage)
      if (!(await ensureDraftForUpload())) return
      const formData = new FormData()
      formData.set('file', state.sourceFile)
      formData.set('source_type', qs('#pkSourceTypeInput').value)
      formData.set('source_title', qs('#pkSourceTitleInput').value.trim())
      formData.set('extracted_text', qs('#pkSourceTextInput').value.trim())
      formData.set('notes', qs('#pkSourceNotesInput').value.trim())
      await api(`/api/product-core/knowledge/${state.activeId}/sources/upload`, {
        method: 'POST',
        body: formData
      })
      clearSourceFile()
      clearSourceForm()
      await loadSources()
      toast('Đã tải ảnh hướng dẫn lên và đánh dấu cần kiểm tra.')
    } catch (err) {
      qs('#pkSourceUploadError').textContent = err.message
      toast(err.message, true)
    } finally {
      setBusy(button, false, 'Tải ảnh lên')
      updateSourceUploadState()
    }
  }

  async function updateSourceStatus(sourceId, sourceStatus, button) {
    if (!state.activeId || !sourceId) return
    setBusy(button, true)
    try {
      await api(`/api/product-core/knowledge/${state.activeId}/sources/${sourceId}`, {
        method: 'PATCH',
        body: JSON.stringify({ source_status: sourceStatus })
      })
      await loadSources()
      toast(sourceStatus === 'approved' ? 'Đã đánh dấu dùng ảnh hướng dẫn.' : 'Đã đánh dấu không dùng ảnh này.')
    } catch (err) {
      toast(err.message, true)
    } finally {
      setBusy(button, false, sourceStatus === 'approved' ? 'Dùng ảnh' : 'Không dùng')
    }
  }

  async function saveSource() {
    if (!state.activeId) {
      toast('Chọn hoặc đồng bộ thông tin sản phẩm trước khi gắn ảnh hướng dẫn.', true)
      return
    }
    const button = qs('#pkSourceSaveBtn')
    setBusy(button, true)
    try {
      await api(`/api/product-core/knowledge/${state.activeId}/sources`, {
        method: 'POST',
        body: JSON.stringify({
          source_type: qs('#pkSourceTypeInput').value,
          source_status: qs('#pkSourceStatusInput').value,
          source_title: qs('#pkSourceTitleInput').value.trim(),
          source_uri: qs('#pkSourceUriInput').value.trim(),
          extracted_text: qs('#pkSourceTextInput').value.trim(),
          notes: qs('#pkSourceNotesInput').value.trim(),
          metadata: {
            ui_source: 'product_knowledge_editor',
            source_kind: qs('#pkSourceTypeInput').value
          }
        })
      })
      clearSourceForm()
      await loadSources()
      toast('Đã lưu ảnh hướng dẫn cho tri thức sản phẩm.')
    } catch (err) {
      toast(err.message, true)
    } finally {
      setBusy(button, false, 'Lưu liên kết')
    }
  }

  async function loadUnmatchedQueue() {
    const box = qs('#pkUnmatchedList')
    if (!box) return
    if (!opsEnabled()) return
    box.innerHTML = '<div class="pk-loading">Đang tải ca chưa khớp...</div>'
    const params = new URLSearchParams()
    params.set('status', qs('#pkUnmatchedStatus').value || 'new')
    params.set('limit', '50')
    const query = qs('#pkUnmatchedQuery').value.trim()
    const channel = qs('#pkUnmatchedChannel').value.trim()
    if (query) params.set('q', query)
    if (channel) params.set('channel', channel)
    try {
      const data = await api(`/api/product-core/unmatched-candidates?${params.toString()}`)
      fillUnmatchedSummary(data.summary || {})
      const rows = data.candidates || []
      box.innerHTML = rows.length ? rows.map(unmatchedItem).join('') : '<div class="pk-empty">Không còn ca Chat nào đang chờ nối với sản phẩm.</div>'
    } catch (err) {
      box.innerHTML = `<div class="pk-error">${esc(err.message)}</div>`
    }
  }

  function setForm(row = {}) {
    const bundleFacts = bundleHelper?.fromKnowledgeRow(row) || null
    state.activeId = row.id || null
    state.activeStatus = row.approval_status || 'approved'
    state.activeKnowledge = row
    qs('#pkSkuInput').value = row.sku || qs('#pkSkuFilter').value.trim()
    qs('#pkModelInput').value = row.model_key || qs('#pkModelFilter').value.trim()
    qs('#pkTypeInput').value = row.knowledge_type || 'usage'
    qs('#pkTitleInput').value = productTruthReadOnly() ? knowledgeDisplayTitle(row) : (row.title || '')
    qs('#pkSummaryInput').value = row.summary || ''
    qs('#pkContentInput').value = row.content_text || contentTextFromJson(row.content_json)
    qs('#pkBundleIncludedInput').value = bundleFacts?.included_items?.join('\n') || ''
    qs('#pkBundleExcludedInput').value = bundleFacts?.excluded_items?.join('\n') || ''
    qs('#pkBundleNoteInput').value = bundleFacts?.operator_note || ''
    qs('#pkVerbatimInput').checked = Boolean(row.approved_verbatim)
    qs('#pkRejectReasonInput').value = row.rejection_reason || ''
    setEditingBadge(row.approval_status || 'approved')
    updateActionState()
    setInlineHelp(row)
    clearSourceFile()
    lockProductTruthForm()
    if (opsEnabled()) {
      loadSources()
      loadVisualForCurrent()
    }
  }

  function contentTextFromJson(value) {
    if (!value) return ''
    if (typeof value === 'string') return value
    if (Array.isArray(value)) return value.map(item => typeof item === 'string' ? item : JSON.stringify(item)).join('\n')
    if (typeof value === 'object') return Object.values(value).map(item => typeof item === 'string' ? item : JSON.stringify(item)).join('\n')
    return ''
  }

  function formPayload() {
    const type = qs('#pkTypeInput').value
    if (bundleHelper?.isBundleType(type)) {
      const bundlePayload = bundleHelper.fromFormInputs({
        included_items: qs('#pkBundleIncludedInput').value,
        excluded_items: qs('#pkBundleExcludedInput').value,
        operator_note: qs('#pkBundleNoteInput').value
      })
      return {
        sku: qs('#pkSkuInput').value.trim(),
        model_key: qs('#pkModelInput').value.trim(),
        knowledge_type: type,
        title: qs('#pkTitleInput').value.trim(),
        summary: qs('#pkSummaryInput').value.trim(),
        content_text: bundlePayload.content_text,
        content_json: bundlePayload.content_json,
        approved_verbatim: false
      }
    }
    const contentText = qs('#pkContentInput').value.trim()
    return {
      sku: qs('#pkSkuInput').value.trim(),
      model_key: qs('#pkModelInput').value.trim(),
      knowledge_type: type,
      title: qs('#pkTitleInput').value.trim(),
      summary: qs('#pkSummaryInput').value.trim(),
      content_text: contentText,
      content_json: { text: contentText },
      approved_verbatim: qs('#pkVerbatimInput').checked
    }
  }

  function updateActionState() {
    if (!opsEnabled()) {
      const save = qs('#pkSaveBtn')
      if (save) save.disabled = true
      ;['#pkSubmitBtn', '#pkApproveBtn', '#pkRejectBtn'].forEach(selector => {
        const button = qs(selector)
        if (button) button.disabled = true
      })
      lockProductTruthForm()
      updateSourceUploadState()
      return
    }
    const isDraft = state.activeStatus === 'draft' || !state.activeId
    const isPending = state.activeStatus === 'pending_review'
    qs('#pkSaveBtn').disabled = !isDraft
    qs('#pkSubmitBtn').disabled = !state.activeId || !isDraft
    qs('#pkApproveBtn').disabled = !isPending
    qs('#pkRejectBtn').disabled = !isPending
    updateSourceUploadState()
  }

  async function openKnowledge(id) {
    try {
      const data = await api(`/api/product-core/knowledge/${encodeURIComponent(id)}`)
      setForm(data.knowledge || {})
      location.hash = 'editor'
    } catch (err) {
      toast(err.message, true)
    }
  }

  async function saveDraft(event) {
    event.preventDefault()
    if (productTruthReadOnly()) {
      toast('Kho tri thức chỉ xem dữ liệu đã đồng bộ. Muốn sửa, mở ImageFlow rồi đồng bộ lại.')
      return
    }
    const button = qs('#pkSaveBtn')
    setBusy(button, true)
    try {
      const payload = formPayload()
      const data = state.activeId
        ? await api(`/api/product-core/knowledge/${state.activeId}`, { method: 'PATCH', body: JSON.stringify(payload) })
        : await api('/api/product-core/knowledge', { method: 'POST', body: JSON.stringify(payload) })
      setForm(data.knowledge || {})
      await loadQueue()
      toast('Đã cập nhật thông tin sản phẩm.')
    } catch (err) {
      toast(err.message, true)
    } finally {
      setBusy(button, false, 'Đồng bộ lại')
    }
  }

  async function runAction(action, buttonSelector, successText) {
    if (!state.activeId) {
      toast('Chọn một nội dung trước khi thao tác.', true)
      return
    }
    const button = qs(buttonSelector)
    setBusy(button, true)
    try {
      const body = action === 'reject' ? { reason: qs('#pkRejectReasonInput').value.trim() } : {}
      const data = await api(`/api/product-core/knowledge/${state.activeId}/${action}`, {
        method: 'POST',
        body: JSON.stringify(body)
      })
      setForm(data.knowledge || {})
      await loadQueue()
      toast(successText)
    } catch (err) {
      toast(err.message, true)
    } finally {
      setBusy(button, false)
      updateActionState()
    }
  }

  async function loadVisualForCurrent() {
    if (!opsEnabled()) return
    const sku = qs('#pkSkuInput').value.trim()
    const model = qs('#pkModelInput').value.trim()
    if (qs('#pkVisualSkuInput') && !qs('#pkVisualSkuInput').value.trim()) qs('#pkVisualSkuInput').value = sku
    if (qs('#pkVisualModelInput') && !qs('#pkVisualModelInput').value.trim()) qs('#pkVisualModelInput').value = model
    return loadVisualBySkuModel(sku, model)
  }

  async function loadVisualFromLookup() {
    if (!opsEnabled()) return
    return loadVisualBySkuModel(qs('#pkVisualSkuInput').value.trim(), qs('#pkVisualModelInput').value.trim())
  }

  async function loadVisualBySkuModel(sku, model) {
    const card = qs('#pkVisualCard')
    const events = qs('#pkEventList')
    state.activeVisualId = null
    if (!sku || !model) {
      card.textContent = 'Nhập SKU và mẫu để tải dữ liệu hình ảnh đã đồng bộ.'
      events.textContent = 'Chưa có bản DNA nào được chọn.'
      return
    }
    try {
      const data = await api(`/api/product-core/products/${encodeURIComponent(sku)}/visual-dna?model=${encodeURIComponent(model)}`)
      const row = data.visual_dna || {}
      const matchText = lineageHelper?.visualMatchText(state.activeKnowledge, row) || 'Chưa chọn tri thức'
      state.activeVisualId = row.id
      card.innerHTML = `
        <b>SKU ${esc(row.sku)} · Mẫu ${esc(row.model_key)}</b>
        <div class="pk-visual-grid">
          <div><span>Phiên bản</span><strong>${esc(row.dna_version)}</strong></div>
          <div><span>Trạng thái tri thức</span><strong>${row.knowledge_review_required ? 'Cần kiểm tra lại' : 'Đang ổn'}</strong></div>
          <div><span>Khớp với tri thức</span><strong>${esc(matchText)}</strong></div>
          <div><span>Lần đồng bộ</span><strong>${esc(row.approved_at || row.updated_at || '')}</strong></div>
          <div><span>Ghi chú</span><strong>${esc(row.notes || 'Không có')}</strong></div>
        </div>
      `
      await loadVisualEvents(row.id)
    } catch (err) {
      card.innerHTML = `<div class="pk-empty">${esc(err.message)}</div>`
      events.textContent = 'Chưa có lịch sử để hiển thị.'
    }
  }

  async function loadVisualEvents(id) {
    const box = qs('#pkEventList')
    try {
      const data = await api(`/api/product-core/visual-dna/${encodeURIComponent(id)}/events`)
      const rows = data.events || []
      box.innerHTML = rows.length ? rows.map(event => `
        <div class="pk-event">
          <b>${esc(metaHelper?.eventLabel(event.event_type) || 'Đã cập nhật')}</b>
          <div>${esc(event.created_at || '')} · ${esc(event.actor_id || 'hệ thống')}</div>
        </div>
      `).join('') : '<div class="pk-empty">Chưa có lịch sử đồng bộ.</div>'
    } catch (err) {
      box.innerHTML = `<div class="pk-error">${esc(err.message)}</div>`
    }
  }

  function newDraft() {
    if (productTruthReadOnly()) {
      openImageFlowForCurrent()
      return
    }
    state.activeId = null
    state.activeStatus = 'draft'
    state.activeKnowledge = null
    qs('#pkForm').reset()
    setEditingBadge('', 'Thông tin mới')
    updateActionState()
    setInlineHelp()
    clearSourceFile()
    if (opsEnabled()) {
      loadSources()
      loadVisualForCurrent()
    }
  }

  function onTypeChange() {
    const type = qs('#pkTypeInput').value
    const enabled = type === 'installation' || type === 'wiring_diagram'
    const isBundle = bundleHelper?.isBundleType(type)
    qs('#pkVerbatimInput').disabled = !enabled
    if (!enabled) qs('#pkVerbatimInput').checked = false
    qs('#pkBundleFields')?.classList.toggle('hidden', !isBundle)
    qs('#pkContentField')?.classList.toggle('hidden', Boolean(isBundle))
  }

  document.addEventListener('click', event => {
    if (event.target.closest('[data-pk-source-clear]')) clearSourceFile()
    const sourceAction = event.target.closest('[data-pk-source-status]')
    if (sourceAction) {
      updateSourceStatus(sourceAction.dataset.pkSourceId, sourceAction.dataset.pkSourceStatus, sourceAction)
      return
    }
    const openId = event.target.closest('[data-pk-open]')?.dataset.pkOpen
    if (openId) openKnowledge(openId)
  })

  document.addEventListener('DOMContentLoaded', () => {
    const ops = opsEnabled()
    qs('#pkForm')?.addEventListener('submit', saveDraft)
    qs('#pkRefreshBtn')?.addEventListener('click', loadQueue)
    qs('#pkSearchBtn')?.addEventListener('click', loadQueue)
    if (ops) {
      qs('#pkRefreshBtn').addEventListener('click', loadUnmatchedQueue)
      qs('#pkVisualLookupBtn').addEventListener('click', loadVisualFromLookup)
      qs('#pkUnmatchedRefreshBtn').addEventListener('click', loadUnmatchedQueue)
      qs('#pkUnmatchedSearchBtn').addEventListener('click', loadUnmatchedQueue)
      qs('#pkSourceSaveBtn').addEventListener('click', saveSource)
      qs('#pkSourceUploadBtn').addEventListener('click', uploadSource)
      qs('#pkSourceFileInput').addEventListener('change', event => {
        const file = event.target.files?.[0]
        if (file) renderSourceFile(file)
        else clearSourceFile()
      })
    }
    qs('#pkNewBtn')?.addEventListener('click', newDraft)
    qs('#pkOpenImageFlowBtn')?.addEventListener('click', event => {
      if (state.activeKnowledge || qs('#pkSkuFilter')?.value.trim() || qs('#pkModelFilter')?.value.trim()) {
        event.preventDefault()
        openImageFlowForCurrent()
      }
    })
    qs('#pkHeaderNewBtn')?.addEventListener('click', newDraft)
    if (ops) {
      qs('#pkSubmitBtn').addEventListener('click', () => runAction('submit-review', '#pkSubmitBtn', 'Đã đánh dấu nội dung cần kiểm tra.'))
      qs('#pkApproveBtn').addEventListener('click', () => runAction('approve', '#pkApproveBtn', 'Đã đánh dấu nội dung đang dùng.'))
      qs('#pkRejectBtn').addEventListener('click', () => runAction('reject', '#pkRejectBtn', 'Đã đánh dấu nội dung không dùng.'))
    }
    qs('#pkTypeInput')?.addEventListener('change', onTypeChange)
    if (ops) {
      qs('#pkSkuInput').addEventListener('change', loadVisualForCurrent)
      qs('#pkModelInput').addEventListener('change', loadVisualForCurrent)
    }
    onTypeChange()
    lockProductTruthForm()
    updateActionState()
    setInlineHelp()
    loadQueue()
    if (ops) loadUnmatchedQueue()
  })
})()
