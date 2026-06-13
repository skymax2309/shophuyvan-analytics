(function () {
  const API = window.SHV_API || 'https://huyvan-worker-api.nghiemchihuy.workers.dev'
  const IMAGEFLOW_URL = window.SHV_IMAGEFLOW_URL || 'http://127.0.0.1:7096'
  const state = {
    activeId: null,
    activeStatus: '',
    activeVisualId: null,
    sourceFile: null,
    sourcePreviewUrl: ''
  }

  const typeLabels = {
    usage: 'Công dụng',
    compatibility: 'Tương thích',
    installation: 'Lắp đặt',
    wiring_diagram: 'Sơ đồ đấu nối',
    safety_warning: 'Cảnh báo an toàn',
    faq: 'Câu hỏi thường gặp',
    troubleshooting: 'Xử lý lỗi'
  }

  const statusLabels = {
    draft: { text: 'Nháp', tone: 'muted' },
    pending_review: { text: 'Chờ duyệt', tone: 'warn' },
    approved: { text: 'Đã duyệt', tone: 'ok' },
    rejected: { text: 'Bị từ chối', tone: 'bad' },
    superseded: { text: 'Đã thay thế', tone: 'muted' }
  }

  const eventLabels = {
    visual_dna_synced: 'Đã đồng bộ DNA hình ảnh',
    visual_dna_sync_idempotent: 'Đã nhận lại bản không đổi',
    visual_dna_sync_conflict: 'Có xung đột khi đồng bộ',
    visual_dna_sync_rejected: 'Từ chối bản chưa duyệt',
    knowledge_created: 'Đã tạo nháp',
    knowledge_updated: 'Đã cập nhật nháp',
    knowledge_pending_review: 'Đã gửi duyệt',
    knowledge_approved: 'Đã phê duyệt',
    knowledge_rejected: 'Đã từ chối'
  }

  const unmatchedLabels = {
    new: { text: 'Chưa xử lý', tone: 'warn' },
    resolved: { text: 'Đã nối sản phẩm', tone: 'ok' },
    ignored: { text: 'Đã bỏ qua', tone: 'muted' }
  }

  const sourceLabels = {
    original_wiring_image: 'Ảnh gốc đấu nối',
    original_installation_image: 'Ảnh gốc lắp đặt',
    ai_reference_diagram: 'Sơ đồ AI vẽ lại',
    source_document: 'Tài liệu nguồn'
  }

  const sourceStatusLabels = {
    pending_review: { text: 'Chờ duyệt', tone: 'warn' },
    approved: { text: 'Đã duyệt', tone: 'ok' },
    active: { text: 'Đang lưu', tone: 'muted' },
    rejected: { text: 'Không dùng', tone: 'bad' }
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

  function esc(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;')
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
    const messages = {
      dna_not_approved: 'Bản DNA chưa được duyệt nên không thể nhận.',
      sku_model_required: 'Cần nhập đủ SKU và mẫu.',
      sku_model_version_required: 'Cần đủ SKU, mẫu và phiên bản DNA.',
      sku_model_conflict: 'SKU này đang có xung đột mẫu ở cùng phiên bản.',
      dna_version_content_conflict: 'Phiên bản DNA này đã tồn tại nhưng nội dung khác.',
      knowledge_type_invalid: 'Loại nội dung chưa hợp lệ.',
      approved_verbatim_type_not_supported: 'Chỉ phần lắp đặt hoặc sơ đồ đấu nối mới được giữ nguyên văn.',
      knowledge_state_not_editable: 'Chỉ nháp mới được chỉnh sửa.',
      knowledge_state_conflict: 'Trạng thái hiện tại chưa cho phép thao tác này.',
      knowledge_not_found: 'Không tìm thấy nội dung cần xử lý.',
      visual_dna_not_found: 'Chưa có DNA hình ảnh đã duyệt cho SKU/mẫu này.',
      source_uri_or_file_key_required: 'Cần dán link ảnh hoặc chọn file từ máy.',
      source_type_invalid: 'Loại ảnh hướng dẫn chưa hợp lệ.',
      source_status_invalid: 'Trạng thái ảnh hướng dẫn chưa hợp lệ.',
      source_file_required: 'Vui lòng chọn ảnh hoặc PDF cần tải lên.',
      source_file_too_large: 'File quá lớn. Dung lượng tối đa là 10MB.',
      source_file_type_invalid: 'Chỉ nhận file JPG, PNG, WebP hoặc PDF.',
      source_storage_unavailable: 'Kho ảnh đang tạm thời chưa sẵn sàng.',
      source_upload_form_invalid: 'Không đọc được file đã chọn. Vui lòng chọn lại.'
      ,
      knowledge_source_not_found: 'Không tìm thấy ảnh hướng dẫn cần xử lý.',
      source_review_status_invalid: 'Trạng thái duyệt ảnh chưa hợp lệ.',
      source_review_state_conflict: 'Ảnh này đã được xử lý nên không thể đổi theo thao tác hiện tại.'
    }
    return messages[code] || 'Thao tác chưa thực hiện được. Vui lòng kiểm tra lại dữ liệu.'
  }

  function badge(status) {
    const item = statusLabels[status] || statusLabels.draft
    return `<span class="pk-badge ${item.tone}">${esc(item.text)}</span>`
  }

  function smallBadge(item = unmatchedLabels.new) {
    return `<span class="pk-badge ${item.tone || 'muted'}">${esc(item.text || 'Chưa xử lý')}</span>`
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
    const updated = row.updated_at || row.created_at || ''
    return `
      <article class="pk-row">
        <div class="pk-row-title">
          <b>${esc(row.title || typeLabels[row.knowledge_type] || 'Nội dung sản phẩm')}</b>
          <span>SKU ${esc(row.sku)} · Mẫu ${esc(row.model_key || 'chưa đặt')}</span>
        </div>
        <div>${badge(row.approval_status)}</div>
        <div class="pk-row-meta">${esc(typeLabels[row.knowledge_type] || row.knowledge_type)}<br>${esc(updated)}</div>
        <button class="pk-btn secondary" type="button" data-pk-open="${esc(row.id)}">Xem</button>
      </article>
    `
  }

  async function loadQueue() {
    const box = qs('#pkQueue')
    box.innerHTML = '<div class="pk-loading">Đang tải danh sách cần xử lý...</div>'
    const params = new URLSearchParams()
    params.set('status', qs('#pkStatusFilter').value)
    const sku = qs('#pkSkuFilter').value.trim()
    const model = qs('#pkModelFilter').value.trim()
    if (sku) params.set('sku', sku)
    if (model) params.set('model', model)
    try {
      const data = await api(`/api/product-core/knowledge?${params.toString()}`)
      fillSummary(data.summary || {})
      const rows = data.knowledge || []
      box.innerHTML = rows.length ? rows.map(queueItem).join('') : '<div class="pk-empty">Chưa có nội dung phù hợp bộ lọc này.</div>'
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
    if (row.candidate_id) url.searchParams.set('case', row.candidate_id)
    if (row.extracted_sku) url.searchParams.set('sku', row.extracted_sku)
    if (row.extracted_model) url.searchParams.set('model', row.extracted_model)
    return url.toString()
  }

  function caseImages(row = {}) {
    const urls = Array.isArray(row.customer_image_urls) ? row.customer_image_urls.slice(0, 4) : []
    if (!urls.length) return '<div class="pk-case-no-image">Chưa có ảnh khách</div>'
    return `<div class="pk-case-images">${urls.map(url => `<img src="${esc(url)}" alt="Ảnh khách gửi" loading="lazy">`).join('')}</div>`
  }

  function unmatchedItem(row = {}) {
    const label = unmatchedLabels[row.match_status] || unmatchedLabels.new
    const candidates = Array.isArray(row.suggested_matches) ? row.suggested_matches.slice(0, 3) : []
    return `
      <article class="pk-case">
        <div class="pk-case-main">
          <div class="pk-case-top">
            ${smallBadge(label)}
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

  function sourceBadge(status) {
    return smallBadge(sourceStatusLabels[status] || sourceStatusLabels.pending_review)
  }

  function sourceHref(row = {}) {
    const uri = String(row.source_uri || '').trim()
    if (/^https?:\/\//i.test(uri)) return uri
    const fileKey = String(row.source_file_key || '').trim()
    return fileKey ? `${API}/api/file/${encodeURIComponent(fileKey)}` : ''
  }

  function sourceItem(row = {}) {
    const href = sourceHref(row)
    const title = row.source_title || sourceLabels[row.source_type] || 'Ảnh hướng dẫn'
    const canReview = row.source_status === 'pending_review' || row.source_status === 'active'
    return `
      <article class="pk-source-item">
        <div>
          <div class="pk-source-title">
            <b>${esc(title)}</b>
            ${sourceBadge(row.source_status)}
          </div>
          <p>${esc(sourceLabels[row.source_type] || row.source_type || 'Nguồn ảnh')}</p>
          ${row.extracted_text ? `<small>${esc(shortText(row.extracted_text, 160))}</small>` : ''}
          ${row.notes ? `<small>${esc(shortText(row.notes, 160))}</small>` : ''}
        </div>
        <div class="pk-source-link">
          ${href ? `<a class="pk-btn secondary" href="${esc(href)}" target="_blank" rel="noopener">Mở ảnh</a>` : '<span>Chưa có link</span>'}
          ${canReview ? `
            <button class="pk-btn good" type="button" data-pk-source-id="${esc(row.id)}" data-pk-source-status="approved">Duyệt ảnh</button>
            <button class="pk-btn danger" type="button" data-pk-source-id="${esc(row.id)}" data-pk-source-status="rejected">Không dùng</button>
          ` : ''}
        </div>
      </article>
    `
  }

  async function loadSources() {
    const box = qs('#pkSourceList')
    if (!box) return
    if (!state.activeId) {
      box.textContent = 'Lưu nháp tri thức trước khi gắn ảnh.'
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
    qs('#pkEditingBadge').outerHTML = badge(state.activeStatus).replace('<span', '<span id="pkEditingBadge"')
    updateActionState()
    await loadQueue()
    toast('Đã tự lưu nháp để tải ảnh hướng dẫn.')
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
      toast('Đã tải ảnh hướng dẫn lên và chuyển sang chờ duyệt.')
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
      toast(sourceStatus === 'approved' ? 'Đã duyệt ảnh hướng dẫn.' : 'Đã đánh dấu không dùng ảnh này.')
    } catch (err) {
      toast(err.message, true)
    } finally {
      setBusy(button, false, sourceStatus === 'approved' ? 'Duyệt ảnh' : 'Không dùng')
    }
  }

  async function saveSource() {
    if (!state.activeId) {
      toast('Lưu nháp tri thức trước khi gắn ảnh hướng dẫn.', true)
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
    state.activeId = row.id || null
    state.activeStatus = row.approval_status || 'draft'
    qs('#pkSkuInput').value = row.sku || qs('#pkSkuFilter').value.trim()
    qs('#pkModelInput').value = row.model_key || qs('#pkModelFilter').value.trim()
    qs('#pkTypeInput').value = row.knowledge_type || 'usage'
    qs('#pkTitleInput').value = row.title || ''
    qs('#pkSummaryInput').value = row.summary || ''
    qs('#pkContentInput').value = row.content_text || contentTextFromJson(row.content_json)
    qs('#pkVerbatimInput').checked = Boolean(row.approved_verbatim)
    qs('#pkRejectReasonInput').value = row.rejection_reason || ''
    qs('#pkEditingBadge').outerHTML = badge(row.approval_status || 'draft').replace('<span', '<span id="pkEditingBadge"')
    updateActionState()
    clearSourceFile()
    loadSources()
    loadVisualForCurrent()
  }

  function contentTextFromJson(value) {
    if (!value) return ''
    if (typeof value === 'string') return value
    if (Array.isArray(value)) return value.map(item => typeof item === 'string' ? item : JSON.stringify(item)).join('\n')
    if (typeof value === 'object') return Object.values(value).map(item => typeof item === 'string' ? item : JSON.stringify(item)).join('\n')
    return ''
  }

  function formPayload() {
    const contentText = qs('#pkContentInput').value.trim()
    return {
      sku: qs('#pkSkuInput').value.trim(),
      model_key: qs('#pkModelInput').value.trim(),
      knowledge_type: qs('#pkTypeInput').value,
      title: qs('#pkTitleInput').value.trim(),
      summary: qs('#pkSummaryInput').value.trim(),
      content_text: contentText,
      content_json: { text: contentText },
      approved_verbatim: qs('#pkVerbatimInput').checked
    }
  }

  function updateActionState() {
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
    const button = qs('#pkSaveBtn')
    setBusy(button, true)
    try {
      const payload = formPayload()
      const data = state.activeId
        ? await api(`/api/product-core/knowledge/${state.activeId}`, { method: 'PATCH', body: JSON.stringify(payload) })
        : await api('/api/product-core/knowledge', { method: 'POST', body: JSON.stringify(payload) })
      setForm(data.knowledge || {})
      await loadQueue()
      toast('Đã lưu nháp tri thức sản phẩm.')
    } catch (err) {
      toast(err.message, true)
    } finally {
      setBusy(button, false, 'Lưu nháp')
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
    const sku = qs('#pkSkuInput').value.trim()
    const model = qs('#pkModelInput').value.trim()
    if (qs('#pkVisualSkuInput') && !qs('#pkVisualSkuInput').value.trim()) qs('#pkVisualSkuInput').value = sku
    if (qs('#pkVisualModelInput') && !qs('#pkVisualModelInput').value.trim()) qs('#pkVisualModelInput').value = model
    return loadVisualBySkuModel(sku, model)
  }

  async function loadVisualFromLookup() {
    return loadVisualBySkuModel(qs('#pkVisualSkuInput').value.trim(), qs('#pkVisualModelInput').value.trim())
  }

  async function loadVisualBySkuModel(sku, model) {
    const card = qs('#pkVisualCard')
    const events = qs('#pkEventList')
    state.activeVisualId = null
    if (!sku || !model) {
      card.textContent = 'Nhập SKU và mẫu để tải dữ liệu hình ảnh đã duyệt.'
      events.textContent = 'Chưa có bản DNA nào được chọn.'
      return
    }
    try {
      const data = await api(`/api/product-core/products/${encodeURIComponent(sku)}/visual-dna?model=${encodeURIComponent(model)}`)
      const row = data.visual_dna || {}
      state.activeVisualId = row.id
      card.innerHTML = `
        <b>SKU ${esc(row.sku)} · Mẫu ${esc(row.model_key)}</b>
        <div class="pk-visual-grid">
          <div><span>Phiên bản</span><strong>${esc(row.dna_version)}</strong></div>
          <div><span>Trạng thái tri thức</span><strong>${row.knowledge_review_required ? 'Cần kiểm tra lại' : 'Đang ổn'}</strong></div>
          <div><span>Lần duyệt</span><strong>${esc(row.approved_at || row.updated_at || '')}</strong></div>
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
          <b>${esc(eventLabels[event.event_type] || 'Đã cập nhật')}</b>
          <div>${esc(event.created_at || '')} · ${esc(event.actor_id || 'hệ thống')}</div>
        </div>
      `).join('') : '<div class="pk-empty">Chưa có lịch sử đồng bộ.</div>'
    } catch (err) {
      box.innerHTML = `<div class="pk-error">${esc(err.message)}</div>`
    }
  }

  function newDraft() {
    state.activeId = null
    state.activeStatus = 'draft'
    qs('#pkForm').reset()
    qs('#pkEditingBadge').outerHTML = '<span id="pkEditingBadge" class="pk-badge muted">Nháp mới</span>'
    updateActionState()
    clearSourceFile()
    loadSources()
    loadVisualForCurrent()
  }

  function onTypeChange() {
    const type = qs('#pkTypeInput').value
    const enabled = type === 'installation' || type === 'wiring_diagram'
    qs('#pkVerbatimInput').disabled = !enabled
    if (!enabled) qs('#pkVerbatimInput').checked = false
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
    qs('#pkForm').addEventListener('submit', saveDraft)
    qs('#pkRefreshBtn').addEventListener('click', loadQueue)
    qs('#pkRefreshBtn').addEventListener('click', loadUnmatchedQueue)
    qs('#pkSearchBtn').addEventListener('click', loadQueue)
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
    qs('#pkNewBtn').addEventListener('click', newDraft)
    qs('#pkHeaderNewBtn').addEventListener('click', newDraft)
    qs('#pkSubmitBtn').addEventListener('click', () => runAction('submit-review', '#pkSubmitBtn', 'Đã gửi nội dung sang bước duyệt.'))
    qs('#pkApproveBtn').addEventListener('click', () => runAction('approve', '#pkApproveBtn', 'Đã phê duyệt nội dung.'))
    qs('#pkRejectBtn').addEventListener('click', () => runAction('reject', '#pkRejectBtn', 'Đã từ chối nội dung.'))
    qs('#pkTypeInput').addEventListener('change', onTypeChange)
    qs('#pkSkuInput').addEventListener('change', loadVisualForCurrent)
    qs('#pkModelInput').addEventListener('change', loadVisualForCurrent)
    onTypeChange()
    updateActionState()
    loadQueue()
    loadUnmatchedQueue()
  })
})()
