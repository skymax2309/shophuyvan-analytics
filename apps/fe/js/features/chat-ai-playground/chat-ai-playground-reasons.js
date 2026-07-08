function text(value = '') {
  return String(value || '').replace(/\u00a0/g, ' ').trim()
}

export function reasonSummaryText(result = null, payload = {}) {
  if (!result) {
    return payload.product_name || payload.order_code
      ? 'Đã có ngữ cảnh. Bấm Hỏi AI ngay để xem AI bám vào đâu rồi mới quyết định có cần dạy thêm hay không.'
      : 'Chưa test nên chưa có gì để giải thích. Bấm xem chi tiết nếu bạn cần kiểm tra kỹ hơn.'
  }
  const knowledge = result.knowledge_match || {}
  const productContext = result.product_context || {}
  const policy = result.policy || {}
  const capability = result.capability || {}
  if (policy.policy_status === 'blocked') {
    return 'AI chưa thể tự trả lời vì đang vướng chính sách hoặc từ khóa cần người xem lại.'
  }
  if (knowledge.matched) {
    return knowledge.level === 'exact'
      ? 'AI đã bám đúng câu bạn từng dạy cho ngữ cảnh này.'
      : 'AI đã bám được một câu gần đúng và đang dựa vào đó để trả lời.'
  }
  if (productContext.answer_mode === 'approved_verbatim') {
    return 'AI đang bám nội dung nguyên văn từ tài liệu sản phẩm.'
  }
  if (productContext.answer_mode === 'approved_product_knowledge') {
    return 'AI đang dùng thông tin kỹ thuật đã đồng bộ từ Kho tri thức sản phẩm.'
  }
  if (text(capability.send_capability) === 'manual_only') {
    return 'AI đã soạn nháp, nhưng kênh này vẫn phải gửi tay.'
  }
  return 'AI đang trả lời an toàn vì kho tri thức hiện có chưa đủ sát cho ngữ cảnh này.'
}

export function reasonTexts(result = null, payload = {}) {
  if (!result) {
    return {
      knowledge: payload.product_name || payload.order_code
        ? 'Đã có ngữ cảnh chờ test. Bấm Hỏi AI ngay để xem kho tri thức hiện tại đã đủ gần chưa.'
        : 'Chưa test nên chưa biết AI đã có câu đủ gần hay chưa.',
      policy: 'Chưa test nên chưa biết lượt này có qua được lớp an toàn hay không.',
      channel: 'Chưa test nên chưa xác định được kênh này tự động được hay phải gửi tay.'
    }
  }

  const knowledge = result.knowledge_match || {}
  const productContext = result.product_context || {}
  const policy = result.policy || {}
  const capability = result.capability || {}

  let knowledgeText = 'Chưa đủ, AI đang tự soạn nháp theo ngữ cảnh hiện có.'
  if (knowledge.matched) {
    knowledgeText = knowledge.level === 'exact'
      ? 'Đủ, AI đã bám được đúng câu bạn từng dạy.'
      : 'Khá đủ, AI đã tìm thấy một câu đã dạy gần đúng để bám theo.'
  } else if (productContext.answer_mode === 'approved_verbatim') {
    knowledgeText = 'Đủ, AI đang bám nội dung nguyên văn từ tài liệu sản phẩm.'
  } else if (productContext.answer_mode === 'approved_product_knowledge') {
    knowledgeText = 'Đủ, AI đang dùng thông tin kỹ thuật đã đồng bộ từ Kho tri thức sản phẩm.'
  } else if ((productContext.approved_knowledge || []).length) {
    knowledgeText = 'Có ngữ cảnh sản phẩm nhưng chưa có câu dạy sát, nên AI vẫn đang soạn nháp.'
  }

  let policyText = text(policy.auto_reply_reason) || 'Cần người xem lại trước khi tự trả lời.'
  if (policy.policy_status === 'blocked') {
    policyText = 'Cần người xem lại vì vướng từ khóa cấm hoặc chính sách sàn.'
  } else if (policy.allowed_to_send === true) {
    policyText = 'Được phép tự trả lời ở lượt này.'
  }

  let channelText = 'Kênh này chưa có quyền gửi tự động thật.'
  if (['official_api', 'bridge'].includes(text(capability.send_capability))) {
    channelText = policy.allowed_to_send === true
      ? 'Kênh này có thể gửi tự động.'
      : 'Kênh này gửi tự động được, nhưng lượt vừa test chưa đủ điều kiện.'
  } else if (text(capability.send_capability) === 'manual_only') {
    channelText = 'Kênh này vẫn phải gửi tay.'
  }

  return {
    knowledge: knowledgeText,
    policy: policyText,
    channel: channelText
  }
}
