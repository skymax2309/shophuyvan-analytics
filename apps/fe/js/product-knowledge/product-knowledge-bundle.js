(function () {
  const TYPE = 'bundle_contents'
  const TYPE_LABEL = 'Combo / phụ kiện đi kèm'

  function cleanText(value, limit = 2000) {
    return String(value ?? '').replace(/\u00a0/g, ' ').trim().slice(0, limit)
  }

  function splitLooseList(value) {
    if (Array.isArray(value)) return value
    if (typeof value === 'string') return value.split(/\r?\n|[,;|]/g)
    return []
  }

  function uniqueList(values = [], limit = 24) {
    const seen = new Set()
    const result = []
    for (const value of values) {
      const text = cleanText(value, 200)
      const key = text.toLowerCase()
      if (!text || seen.has(key)) continue
      seen.add(key)
      result.push(text)
      if (result.length >= limit) break
    }
    return result
  }

  function normalizeFacts(value = {}) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    return {
      fact_type: TYPE,
      included_items: uniqueList([
        ...splitLooseList(source.included_items),
        ...splitLooseList(source.included),
        ...splitLooseList(source.bundle_items)
      ]),
      excluded_items: uniqueList([
        ...splitLooseList(source.excluded_items),
        ...splitLooseList(source.excluded),
        ...splitLooseList(source.not_included)
      ]),
      operator_note: cleanText(source.operator_note || source.note || source.notes, 2000)
    }
  }

  function factsPresent(facts = {}) {
    return Array.isArray(facts.included_items) && facts.included_items.length > 0
      || Array.isArray(facts.excluded_items) && facts.excluded_items.length > 0
  }

  function toContentText(facts = {}) {
    const parts = []
    if (facts.included_items?.length) parts.push(`Bộ sản phẩm gồm: ${facts.included_items.join(', ')}.`)
    if (facts.excluded_items?.length) parts.push(`Không kèm: ${facts.excluded_items.join(', ')}.`)
    if (facts.operator_note) parts.push(`Ghi chú fact: ${facts.operator_note}.`)
    return parts.join(' ').trim()
  }

  function fromKnowledgeRow(row = {}) {
    return normalizeFacts(row.structured_facts || row.content_json || {})
  }

  function fromFormInputs(input = {}) {
    const facts = normalizeFacts({
      included_items: input.included_items,
      excluded_items: input.excluded_items,
      operator_note: input.operator_note
    })
    return {
      facts,
      content_json: facts,
      content_text: toContentText(facts)
    }
  }

  function friendlyErrorMessage(code) {
    const messages = {
      dna_not_approved: 'Bản DNA chưa được xác nhận trong Product Core nên không thể nhận.',
      sku_model_required: 'Cần nhập đủ SKU và mẫu.',
      sku_model_version_required: 'Cần đủ SKU, mẫu và phiên bản DNA.',
      sku_model_conflict: 'SKU này đang có xung đột mẫu ở cùng phiên bản.',
      dna_version_content_conflict: 'Phiên bản DNA này đã tồn tại nhưng nội dung khác.',
      bundle_contents_empty: 'Fact combo phải có ít nhất một món đi kèm hoặc không kèm.',
      knowledge_type_invalid: 'Loại nội dung chưa hợp lệ.'
      ,
      approved_verbatim_type_not_supported: 'Chỉ phần lắp đặt hoặc sơ đồ đấu nối mới được giữ nguyên văn.',
      knowledge_state_not_editable: 'Thông tin hiện hành được chỉnh sửa qua quản trị Product Core.',
      knowledge_state_conflict: 'Trạng thái hiện tại chưa cho phép thao tác này.',
      knowledge_not_found: 'Không tìm thấy nội dung cần xử lý.',
      visual_dna_not_found: 'Chưa có DNA hình ảnh đã đồng bộ cho SKU/mẫu này.',
      source_uri_or_file_key_required: 'Cần dán link ảnh hoặc chọn file từ máy.',
      source_type_invalid: 'Loại ảnh hướng dẫn chưa hợp lệ.',
      source_status_invalid: 'Trạng thái ảnh hướng dẫn chưa hợp lệ.',
      source_file_required: 'Vui lòng chọn ảnh hoặc PDF cần tải lên.',
      source_file_too_large: 'File quá lớn. Dung lượng tối đa là 10MB.',
      source_file_type_invalid: 'Chỉ nhận file JPG, PNG, WebP hoặc PDF.',
      source_storage_unavailable: 'Kho ảnh đang tạm thời chưa sẵn sàng.',
      source_upload_form_invalid: 'Không đọc được file đã chọn. Vui lòng chọn lại.',
      knowledge_source_not_found: 'Không tìm thấy ảnh hướng dẫn cần xử lý.',
      source_review_status_invalid: 'Trạng thái ảnh chưa hợp lệ.',
      source_review_state_conflict: 'Ảnh này đã được xử lý nên không thể đổi theo thao tác hiện tại.'
    }
    return messages[code] || ''
  }

  window.SHVProductKnowledgeBundle = {
    TYPE,
    TYPE_LABEL,
    factsPresent,
    friendlyErrorMessage,
    fromFormInputs,
    fromKnowledgeRow,
    isBundleType: type => cleanText(type, 80).toLowerCase() === TYPE,
    normalizeFacts,
    toContentText
  }
})()