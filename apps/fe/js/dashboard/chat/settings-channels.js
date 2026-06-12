(() => {
  function setZaloControls(runtime, enabled) {
    const { $ } = runtime;
    ["zaloScanSeconds", "saveZaloLocalBtn", "syncZaloHistoryBtn", "disableZaloAutoReplyBtn", "saveZaloAiConfigBtn"].forEach((id) => {
      const element = $(id);
      if (element) element.disabled = !enabled;
    });
    $("zaloLocalCard")?.classList.toggle("settings-offline", !enabled);
  }

  function renderZaloLocal(runtime) {
    const { $, state, setHtml, setText, fmtTime, escapeHtml } = runtime;
    const data = state.zaloHelper || {};
    if (data.ok === false) {
      setZaloControls(runtime, false);
      setText("zaloScanValue", "--");
      setHtml("zaloLocalStatus", `<span class="badge bad">Zalo trên máy chưa kết nối</span><p class="settings-note">${escapeHtml(data.error_message || "Mở chương trình kết nối Zalo rồi bấm Làm mới.")}</p>`);
      ["zaloSchedulerStatus", "zaloSlotStatus", "zaloSafeMode", "zaloAutoRuleStatus", "zaloAccountAiRows"].forEach((id) => setHtml(id, ""));
      return;
    }

    setZaloControls(runtime, true);
    const settings = data.automationSettings || {};
    const scheduler = data.automationScheduler || {};
    const scanSeconds = Number(settings.scanIntervalSeconds || 30) || 30;
    const slots = Array.isArray(data.slots) ? data.slots : [];
    const accounts = Array.isArray(data.aiAutoReplyAccounts) ? data.aiAutoReplyAccounts : [];
    const autoRules = data.autoRules || {};
    const localAutoReplyEnabled = Boolean(data.autoSendEnabled && data.localAiReplyEnabled && accounts.some((account) => account.aiEnabled));
    const safeMode = !localAutoReplyEnabled && !autoRules.autoWelcomeOnNewFriend && !autoRules.autoGreetOnFirstInbound;

    $("zaloScanSeconds").value = scanSeconds;
    setText("zaloScanValue", scanSeconds);
    const bridgeReady = data.shophuyvanChatBridge?.configured === true;
    setHtml("zaloLocalStatus", `<span class="badge ${bridgeReady ? "ok" : "warn"}">Đang chạy cổng ${data.server?.port || 8794}</span><p>${bridgeReady ? "Đã nối Chat chung" : "Chưa nối Chat chung"} · AI ${data.localAiReplyEnabled ? "đang bật" : "đang tắt"} · Tự gửi ${data.autoSendEnabled ? "đang bật" : "đang tắt"}</p>`);
    setHtml("zaloSchedulerStatus", [
      `<div class="settings-stat"><b>Scheduler</b><span class="${scheduler.running && !scheduler.lastError ? "ok" : "warn"}">${scheduler.busy ? "Đang quét" : scheduler.running ? "Đang bật" : "Chưa bật"}</span></div>`,
      `<div class="settings-stat"><b>Lần quét cuối</b><span>${fmtTime(scheduler.lastFinishedAt || scheduler.lastStartedAt)}</span></div>`,
      `<div class="settings-stat"><b>Lần kế tiếp</b><span>${fmtTime(scheduler.nextRunAt)}</span></div>`,
      `<div class="settings-stat"><b>Lỗi cuối</b><span>${scheduler.lastError ? escapeHtml(scheduler.lastError) : "Không có"}</span></div>`
    ].join(""));
    setHtml("zaloSlotStatus", slots.length
      ? slots.map((slot, index) => `<span class="badge ${slot.ok || slot.loggedIn ? "ok" : "warn"}">Profile ${index + 1}: ${slot.ok || slot.loggedIn ? "đang mở" : "cần kiểm tra"}</span>`).join("")
      : '<span class="badge warn">Chưa thấy profile Zalo</span>');
    setHtml("zaloSafeMode", safeMode
      ? '<strong>Chế độ an toàn đang bật</strong>Zalo chỉ đồng bộ và gửi tay. AI trên máy không tự gửi tin.'
      : '<strong>Cần kiểm tra tự động</strong>Đang còn rule hoặc tài khoản có thể tự phản hồi.');
    setHtml("zaloAutoRuleStatus", [
      ["AI trên máy", data.localAiReplyEnabled],
      ["Bộ gửi tự động", data.autoSendEnabled],
      ["Chào bạn mới", autoRules.autoWelcomeOnNewFriend],
      ["Chào tin đầu", autoRules.autoGreetOnFirstInbound]
    ].map(([label, active]) => `<div class="settings-stat"><b>${label}</b><span class="${active ? "warn" : "ok"}">${active ? "Đang bật" : "Đang tắt"}</span></div>`).join(""));
    setHtml("zaloAccountAiRows", accounts.length
      ? accounts.map((account) => `<div class="settings-zalo-account"><div><b>${escapeHtml(account.name || account.id)}</b><span>${account.connected ? "Đang kết nối" : "Cần kiểm tra"} · AI ${account.aiEnabled ? "đang bật" : "đang tắt"}</span></div>${account.aiEnabled ? `<button class="btn danger" data-zalo-account-ai-off="${escapeHtml(account.id)}">Tắt AI</button>` : '<span class="badge ok">Đang tắt</span>'}</div>`).join("")
      : '<p class="muted">Chưa có tài khoản Zalo automation.</p>');
  }

  function loadWhatsappAiConfig(runtime) {
    const { $, state, setVal, setText } = runtime;
    const config = state.settings?.channel_configs?.whatsapp || {};
    setVal("whatsappReplyStyle", config.reply_style || "");
    setVal("whatsappWelcomeTemplate", config.welcome_template || "");
    setVal("whatsappTrainingNotes", config.training_notes || "");
    const ready = Boolean(config.reply_style || config.welcome_template || config.training_notes);
    const badge = $("whatsappAiConfigBadge");
    if (badge) {
      badge.textContent = ready ? "Đã cấu hình" : "Chưa cấu hình";
      badge.className = `badge ${ready ? "ok" : "warn"}`;
    }
    setText("whatsappAiConfigStatus", "Đã đọc cấu hình AI WhatsApp.");
  }

  async function saveWhatsappAiConfig(runtime) {
    const { api, getVal, toast, loadAll } = runtime;
    await api("/api/chat/settings", {
      method: "POST",
      body: JSON.stringify({
        channel_config: {
          channel: "whatsapp",
          reply_style: getVal("whatsappReplyStyle"),
          welcome_template: getVal("whatsappWelcomeTemplate"),
          training_notes: getVal("whatsappTrainingNotes")
        }
      })
    });
    toast("Đã lưu cấu hình AI WhatsApp");
    await loadAll();
    loadWhatsappAiConfig(runtime);
  }

  function initChannelWorkspace(runtime) {
    const { $ } = runtime;
    const selector = document.querySelector(".channels-selector");
    if (!selector || selector.dataset.bound === "1") return;
    selector.dataset.bound = "1";
    const activate = (channel) => {
      document.querySelectorAll(".channel-selector-btn").forEach((button) => button.classList.remove("active"));
      document.querySelectorAll(".channel-workspace").forEach((panel) => panel.classList.remove("active"));
      selector.querySelector(`[data-channel="${channel}"]`)?.classList.add("active");
      $(`channel-${channel}`)?.classList.add("active");
    };
    selector.addEventListener("click", (event) => {
      const button = event.target.closest("[data-channel]");
      if (!button) return;
      activate(button.dataset.channel);
      if (button.dataset.channel === "whatsapp") loadWhatsappAiConfig(runtime);
    });
    const channel = new URLSearchParams(location.search).get("channel");
    if (channel && selector.querySelector(`[data-channel="${channel}"]`)) activate(channel);
  }

  window.ShopHuyVanChatSettingsChannels = { renderZaloLocal, loadWhatsappAiConfig, saveWhatsappAiConfig, initChannelWorkspace };
})();
