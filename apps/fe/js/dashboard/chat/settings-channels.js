(() => {
  function renderZaloAccountRow(runtime, account, options = {}) {
    const { escapeHtml } = runtime;
    const accountId = account.id || "";
    const name = escapeHtml(account.name || accountId || "Tài khoản Zalo");
    const phone = escapeHtml(account.phone || "Chưa có số điện thoại");
    const loginReady = options.sessionAvailable === true;
    const watchdogRunning = options.running === true;
    const sendNote = escapeHtml(options.sendNote || "Gửi tin: thao tác thủ công qua trình duyệt local.");
    return `
      <div class="settings-zalo-account">
        <div class="settings-zalo-account-main">
          <b>${name}</b>
          <span>${phone}</span>
          <div class="chips settings-zalo-account-chips">
            <span class="badge ${loginReady ? "ok" : "warn"}">${loginReady ? "Đã đăng nhập" : "Chưa đăng nhập"}</span>
            <span class="badge ${watchdogRunning ? "ok" : "warn"}">${watchdogRunning ? "Watchdog đang bật" : "Watchdog đang tắt"}</span>
            <span class="chip">Gửi tin thủ công</span>
          </div>
          <p class="settings-note settings-zalo-account-note">${sendNote}</p>
        </div>
        <div class="settings-zalo-account-actions">
          <button class="btn" type="button" data-zalo-open-manager="${escapeHtml(accountId)}">Mở trình quản lý</button>
        </div>
      </div>
    `.trim();
  }

  function setZaloControls(runtime, enabled) {
    const { $ } = runtime;
    ["zaloScanSeconds", "saveZaloLocalBtn", "syncZaloHistoryBtn", "disableZaloAutoReplyBtn", "saveZaloAiConfigBtn"].forEach((id) => {
      const element = $(id);
      if (element) element.disabled = !enabled;
    });
    const addAccountButton = $("addZaloAccountBtn");
    if (addAccountButton) addAccountButton.disabled = false;
  }

  function renderZaloLocal(runtime) {
    const { $, state, setHtml, setText, fmtTime, escapeHtml } = runtime;
    const data = state.zaloHelper || {};
    if (data.ok === false) {
      setZaloControls(runtime, false);
      setText("zaloScanValue", "--");
      setHtml("zaloLocalStatus", `<span class="badge bad">Zalo trên máy chưa kết nối</span><p class="settings-note">${escapeHtml(data.error_message || "Mở chương trình kết nối Zalo rồi bấm Làm mới.")}</p>`);
      ["zaloAccountSummary", "zaloSchedulerStatus", "zaloSlotStatus", "zaloSafeMode", "zaloAutoRuleStatus", "zaloAccountAiRows"].forEach((id) => setHtml(id, ""));
      return;
    }

    setZaloControls(runtime, true);
    const settings = data.automationSettings || {};
    const scheduler = data.automationScheduler || {};
    const scanSeconds = Number(settings.scanIntervalSeconds || 30) || 30;
    const slots = Array.isArray(data.slots) ? data.slots : [];
    const accounts = Array.isArray(data.aiAutoReplyAccounts) ? data.aiAutoReplyAccounts : [];
    const zcaAccounts = Array.isArray(data.zcaSidecar?.status?.accounts) ? data.zcaSidecar.status.accounts : [];
    const autoRules = data.autoRules || {};
    const configuredCount = zcaAccounts.length || slots.length;
    const loggedInCount = zcaAccounts.length
      ? zcaAccounts.filter((account) => account.sessionAvailable).length
      : slots.filter((slot) => slot.loggedIn).length;
    const runningCount = zcaAccounts.length
      ? zcaAccounts.filter((account) => account.running).length
      : slots.filter((slot) => slot.ok).length;
    const allAutomationEnabled = Boolean(
      data.autoSendEnabled &&
      data.localAiReplyEnabled &&
      autoRules.autoWelcomeOnNewFriend &&
      autoRules.autoGreetOnFirstInbound
    );

    $("zaloScanSeconds").value = scanSeconds;
    setText("zaloScanValue", scanSeconds);
    const chatWorkerLinked = data.shophuyvanChatBridge?.configured === true;
    setHtml("zaloLocalStatus", `<span class="badge ${chatWorkerLinked ? "ok" : "warn"}">Đang chạy cổng ${data.server?.port || 8794}</span><p>${chatWorkerLinked ? "Đã nối Zalo local vào Chat Worker" : "Chưa nối Zalo local vào Chat Worker"} · AI ${data.localAiReplyEnabled ? "đang bật" : "đang tắt"} · Tự gửi ${data.autoSendEnabled ? "đang bật" : "đang tắt"}</p>`);
    setHtml("zaloAccountSummary", [
      `<div class="settings-stat"><b>Đã cấu hình</b><span>${configuredCount} tài khoản</span></div>`,
      `<div class="settings-stat"><b>Đã đăng nhập</b><span class="${loggedInCount ? "ok" : "warn"}">${loggedInCount} tài khoản</span></div>`,
      `<div class="settings-stat"><b>Đang chạy</b><span class="${runningCount ? "ok" : "warn"}">${runningCount} tài khoản</span></div>`,
      `<div class="settings-stat"><b>Watchdog</b><span class="${data.zcaSidecar?.status?.watchdogRunning ? "ok" : "warn"}">${data.zcaSidecar?.status?.watchdogRunning ? "Đang chạy" : "Cần kiểm tra"}</span></div>`
    ].join(""));
    setHtml("zaloSchedulerStatus", [
      `<div class="settings-stat"><b>Scheduler</b><span class="${scheduler.running && !scheduler.lastError ? "ok" : "warn"}">${scheduler.busy ? "Đang quét" : scheduler.running ? "Đang bật" : "Chưa bật"}</span></div>`,
      `<div class="settings-stat"><b>Lần quét cuối</b><span>${fmtTime(scheduler.lastFinishedAt || scheduler.lastStartedAt)}</span></div>`,
      `<div class="settings-stat"><b>Lần kế tiếp</b><span>${fmtTime(scheduler.nextRunAt)}</span></div>`,
      `<div class="settings-stat"><b>Lỗi cuối</b><span>${scheduler.lastError ? escapeHtml(scheduler.lastError) : "Không có"}</span></div>`
    ].join(""));
    setHtml("zaloSlotStatus", slots.length
      ? slots.map((slot, index) => `<span class="badge ${slot.ok || slot.loggedIn ? "ok" : "warn"}">Profile ${index + 1}: ${slot.ok || slot.loggedIn ? "đang mở" : "cần kiểm tra"}</span>`).join("")
      : zcaAccounts.length
        ? '<span class="badge ok">Đã gỡ profile attach 9241/9242, chỉ dùng ZCA sidecar</span>'
        : '<span class="badge warn">Chưa thấy tài khoản ZCA sidecar</span>');
    const mode = $("zaloSafeMode");
    mode?.classList.toggle("is-active", allAutomationEnabled);
    setHtml("zaloSafeMode", allAutomationEnabled
      ? '<strong>Tự động Zalo đang bật</strong>AI, bộ gửi tự động, chào bạn mới và chào tin đầu đều đang hoạt động.'
      : '<strong>Chưa bật đủ tính năng</strong>Bấm Lưu và bật Zalo local để bật đồng thời các luồng tự động.');
    setHtml("zaloAutoRuleStatus", [
      ["AI trên máy", data.localAiReplyEnabled],
      ["Bộ gửi tự động", data.autoSendEnabled],
      ["Chào bạn mới", autoRules.autoWelcomeOnNewFriend],
      ["Chào tin đầu", autoRules.autoGreetOnFirstInbound]
    ].map(([label, active]) => `<div class="settings-stat"><b>${label}</b><span class="${active ? "ok" : "warn"}">${active ? "Đang bật" : "Đang tắt"}</span></div>`).join(""));
    setHtml("zaloAccountAiRows", zcaAccounts.length
      ? zcaAccounts.map((account) => renderZaloAccountRow(runtime, account, {
        sessionAvailable: account.sessionAvailable,
        running: account.running
      })).join("")
      : accounts.length
        ? accounts.map((account) => renderZaloAccountRow(runtime, account, {
          sessionAvailable: account.connected,
          running: account.connected,
          sendNote: `AI ${account.aiEnabled ? "đang bật" : "đang tắt"} · gửi tin vẫn thao tác thủ công qua trình duyệt local.`
        })).join("")
      : '<p class="muted">Chưa thấy tài khoản Zalo local. Bấm Mở trình quản lý tài khoản Zalo để thêm hoặc đăng nhập tài khoản.</p>');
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
