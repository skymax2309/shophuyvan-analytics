(function () {
  const DEFAULT_AGENT_CONFIG = {
    mode: "suggest_only",
    reply_identity: "Nhân viên Shop Huy Vân, gọi khách là anh/chị, xưng em, trả lời ngắn gọn và không dùng emoji.",
    min_confidence: "high",
    handoff_policy: "Khi thiếu dữ liệu sản phẩm, đơn hàng, đổi trả, bảo hành hoặc khách phàn nàn thì không được tự gửi, phải chuyển nhân viên xử lý.",
    evidence_required: true,
    raw_conversation_learning: false,
    auto_send_delay_seconds: 15,
    sources: {
      product_data: true,
      order_data: true,
      shop_policy: true,
      approved_replies: true,
      zalo_notes: true
    }
  };

  const DEFAULT_ZALO_REPLY_CONFIG = {
    mode: "suggest_only",
    reply_style: "Lịch sự, gọi khách là anh/chị, xưng em, trả lời ngắn gọn và không dùng emoji.",
    welcome_template: "Chào {name}, Shop Huy Vân có thể hỗ trợ thông tin gì cho anh/chị ạ?",
    first_inbound_template: "Dạ em đã nhận tin nhắn. Anh/chị cần shop hỗ trợ thông tin sản phẩm hay đơn hàng ạ?",
    auto_send_delay_seconds: 10
  };

  function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(Math.max(Math.round(number), min), max);
  }

  function runtimeSettings(runtime) {
    return runtime?.state?.settings || {};
  }

  function agentConfig(runtime) {
    const stored = runtimeSettings(runtime).chat_ai_agent_config || {};
    return {
      ...DEFAULT_AGENT_CONFIG,
      ...stored,
      sources: {
        ...DEFAULT_AGENT_CONFIG.sources,
        ...(stored.sources || {})
      }
    };
  }

  function zaloReplyConfig(runtime) {
    const { training_notes, ...stored } = runtimeSettings(runtime).zalo_reply_config || {};
    return {
      ...DEFAULT_ZALO_REPLY_CONFIG,
      ...stored
    };
  }

  function setChecked(runtime, id, value) {
    const el = runtime.$(id);
    if (el) el.checked = Boolean(value);
  }

  function fillAgentConfig(runtime) {
    const config = agentConfig(runtime);
    if (runtime.$("agentReplyMode")) runtime.$("agentReplyMode").value = config.mode || "suggest_only";
    if (runtime.$("agentReplyIdentity")) runtime.$("agentReplyIdentity").value = config.reply_identity || DEFAULT_AGENT_CONFIG.reply_identity;
    if (runtime.$("agentMinConfidence")) runtime.$("agentMinConfidence").value = config.min_confidence || "high";
    if (runtime.$("agentHandoffPolicy")) runtime.$("agentHandoffPolicy").value = config.handoff_policy || DEFAULT_AGENT_CONFIG.handoff_policy;
    if (runtime.$("agentAutoDelaySeconds")) runtime.$("agentAutoDelaySeconds").value = clampNumber(config.auto_send_delay_seconds, 10, 60, 15);
    setChecked(runtime, "agentEvidenceRequired", config.evidence_required !== false);
    setChecked(runtime, "agentUseProductData", config.sources.product_data !== false);
    setChecked(runtime, "agentUseOrderData", config.sources.order_data !== false);
    setChecked(runtime, "agentUsePolicyData", config.sources.shop_policy !== false);
    setChecked(runtime, "agentUseApprovedReplies", config.sources.approved_replies !== false);
    setChecked(runtime, "agentUseZaloNotes", config.sources.zalo_notes !== false);

    const trained = Boolean(config.updated_at);
    runtime.setText(
      "agentConfigStatus",
      trained
        ? `Đã lưu cấu hình an toàn AI lúc ${runtime.fmtTime(config.updated_at)}. AI chỉ tự trả lời khi đủ điều kiện và đủ dữ liệu.`
        : "Đang dùng cấu hình an toàn mặc định. Lưu lại để AI dùng đúng nguồn dữ liệu và cách trả lời."
    );
    runtime.setHtml?.(
      "agentConfigBadge",
      `<span class="badge ${trained ? "ok" : "warn"}">${trained ? "Đã cấu hình" : "Cần lưu cấu hình"}</span>`
    );
  }

  function fillZaloReplyConfig(runtime) {
    const config = zaloReplyConfig(runtime);
    if (runtime.$("zaloReplyMode")) runtime.$("zaloReplyMode").value = config.mode || "suggest_only";
    if (runtime.$("zaloReplyStyle")) runtime.$("zaloReplyStyle").value = config.reply_style || DEFAULT_ZALO_REPLY_CONFIG.reply_style;
    if (runtime.$("zaloWelcomeTemplate")) runtime.$("zaloWelcomeTemplate").value = config.welcome_template || DEFAULT_ZALO_REPLY_CONFIG.welcome_template;
    if (runtime.$("zaloFirstInboundTemplate")) runtime.$("zaloFirstInboundTemplate").value = config.first_inbound_template || DEFAULT_ZALO_REPLY_CONFIG.first_inbound_template;
    if (runtime.$("zaloAutoDelaySeconds")) runtime.$("zaloAutoDelaySeconds").value = clampNumber(config.auto_send_delay_seconds, 5, 30, 10);
    runtime.setText(
      "zaloConfigStatus",
      config.updated_at
        ? `Đã lưu cấu hình Zalo AI lúc ${runtime.fmtTime(config.updated_at)}. ${config.mode === "reviewed_auto_ready" ? "Đã sẵn sàng tự trả lời khi đủ điều kiện." : "Đang ở chế độ soạn nháp để nhân viên xem lại."}`
        : "Đang dùng mẫu an toàn mặc định. Lưu lại để áp dụng cách chào và điều kiện tự trả lời Zalo."
    );
  }

  function collectAgentConfig(runtime, options = {}) {
    const current = agentConfig(runtime);
    const config = {
      ...current,
      mode: runtime.$("agentReplyMode")?.value || "suggest_only",
      reply_identity: (runtime.$("agentReplyIdentity")?.value || DEFAULT_AGENT_CONFIG.reply_identity).trim(),
      min_confidence: runtime.$("agentMinConfidence")?.value || "high",
      handoff_policy: (runtime.$("agentHandoffPolicy")?.value || DEFAULT_AGENT_CONFIG.handoff_policy).trim(),
      evidence_required: runtime.$("agentEvidenceRequired")?.checked !== false,
      raw_conversation_learning: false,
      auto_send_delay_seconds: clampNumber(runtime.$("agentAutoDelaySeconds")?.value, 10, 60, 15),
      sources: {
        product_data: runtime.$("agentUseProductData")?.checked !== false,
        order_data: runtime.$("agentUseOrderData")?.checked !== false,
        shop_policy: runtime.$("agentUsePolicyData")?.checked !== false,
        approved_replies: runtime.$("agentUseApprovedReplies")?.checked !== false,
        zalo_notes: runtime.$("agentUseZaloNotes")?.checked !== false
      }
    };
    if (options.stamp) config.updated_at = new Date().toISOString();
    return config;
  }

  function collectZaloReplyConfig(runtime, options = {}) {
    const current = zaloReplyConfig(runtime);
    const config = {
      ...current,
      mode: runtime.$("zaloReplyMode")?.value || "suggest_only",
      reply_style: (runtime.$("zaloReplyStyle")?.value || DEFAULT_ZALO_REPLY_CONFIG.reply_style).trim(),
      welcome_template: (runtime.$("zaloWelcomeTemplate")?.value || DEFAULT_ZALO_REPLY_CONFIG.welcome_template).trim(),
      first_inbound_template: (runtime.$("zaloFirstInboundTemplate")?.value || DEFAULT_ZALO_REPLY_CONFIG.first_inbound_template).trim(),
      auto_send_delay_seconds: clampNumber(runtime.$("zaloAutoDelaySeconds")?.value, 5, 30, 10)
    };
    if (options.stamp) config.updated_at = new Date().toISOString();
    return config;
  }

  window.ShopHuyVanChatAgentSettings = {
    collectAgentConfig,
    collectZaloReplyConfig,
    fillAgentConfig,
    fillZaloReplyConfig,
    zaloReplyConfig
  };
})();
