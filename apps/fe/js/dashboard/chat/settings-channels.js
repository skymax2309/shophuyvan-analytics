(() => {
  function renderZaloAccountRow(runtime, account, options = {}) {
    const { escapeHtml } = runtime;
    const accountId = account.id || "";
    const name = escapeHtml(account.name || accountId || "Tài khoản Zalo");
    const phone = escapeHtml(account.phone || "Chưa có số điện thoại");
    const sessionAvailable = options.sessionAvailable === true;
    const watchdogRunning = options.running === true;
    const enabled = options.enabled !== false;
    const loginReady = enabled && sessionAvailable && watchdogRunning;
    const loginLabel = !enabled ? "Đang tắt" : loginReady ? "Đang nhận tin" : sessionAvailable ? "Cần đăng nhập lại" : "Chưa đăng nhập";
    const loginActionLabel = sessionAvailable ? "Đăng nhập lại" : "Tạo QR đăng nhập";
    const sendNote = escapeHtml(options.sendNote || "Tin nhắn gửi đi vẫn cần nhân viên kiểm tra.");
    const toggleLabel = enabled ? "Tắt tài khoản" : "Bật tài khoản";
    return `
      <div class="settings-zalo-account ${enabled ? "is-enabled" : "is-disabled"}">
        <div class="settings-zalo-account-main">
          <b>${name}</b>
          <span>${phone}</span>
          <div class="chips settings-zalo-account-chips">
            <span class="badge ${loginReady ? "ok" : enabled ? "warn" : ""}">${loginLabel}</span>
            <span class="badge ${enabled ? "ok" : "warn"}">${enabled ? "Được dùng" : "Tạm dừng"}</span>
          </div>
          <p class="settings-note settings-zalo-account-note">${sendNote}</p>
        </div>
        <div class="settings-zalo-account-actions">
          <button class="btn ${enabled ? "danger" : "primary"}" type="button" data-zalo-account-toggle="${escapeHtml(accountId)}" data-zalo-account-enabled="${enabled ? "1" : "0"}">${toggleLabel}</button>
          <button class="btn primary" type="button" data-zalo-login-account="${escapeHtml(accountId)}">${loginActionLabel}</button>
        </div>
      </div>
    `.trim();
  }

  function setZaloControls(runtime, enabled) {
    const { $ } = runtime;
    ["zaloScanSeconds", "saveZaloLocalBtn", "syncZaloHistoryBtn", "disableZaloAutoReplyBtn", "saveZaloAiConfigBtn", "toggleZaloHelperBtn", "toggleZaloAutostartBtn"].forEach((id) => {
      const element = $(id);
      if (element) element.disabled = !enabled;
    });
    const addAccountButton = $("addZaloAccountBtn");
    if (addAccountButton) addAccountButton.disabled = false;
  }

  function setZaloRuntimeControl(runtime, data = {}, options = {}) {
    const { $ } = runtime;
    const runtimeState = data.runtime || {};
    const schedulerEnabled = runtimeState.schedulerEnabled !== false && data.automationSettings?.enabled !== false;
    const sidecarEnabled = runtimeState.sidecarEnabled !== false && data.zcaSidecar?.config?.enabled !== false;
    const helperEnabled = options.offline ? false : schedulerEnabled && sidecarEnabled;
    const startOnBoot = runtimeState.startOnBoot !== false && data.zcaSidecar?.config?.startOnBoot !== false;
    const title = $("zaloRuntimeTitle");
    const detail = $("zaloRuntimeDetail");
    const badge = $("zaloAutostartBadge");
    const button = $("toggleZaloHelperBtn");
    const autostartButton = $("toggleZaloAutostartBtn");
    const card = $("zaloHelperRuntimeControl");
    const autostartCard = $("zaloAutostartControl");
    card?.classList.toggle("is-on", helperEnabled);
    card?.classList.toggle("is-off", !helperEnabled);
    autostartCard?.classList.toggle("is-on", startOnBoot);
    autostartCard?.classList.toggle("is-off", !startOnBoot);
    if (title) title.textContent = helperEnabled ? "Đang nhận tin trên máy này" : "Đã tắt nhận tin trên máy này";
    if (detail) {
      detail.textContent = helperEnabled
        ? "Máy này đang nhận tin Zalo và đưa về Chat."
        : options.offline
          ? "Chưa kết nối được chương trình Zalo trên máy này. Mở Zalo helper rồi bấm Làm mới."
          : "Tài khoản Zalo đang tạm dừng nhận tin trên máy này.";
    }
    if (badge) {
      badge.textContent = startOnBoot ? "Đang bật" : "Đang tắt";
      badge.className = `badge ${startOnBoot ? "ok" : "warn"}`;
    }
    if (button) {
      button.textContent = helperEnabled ? "Tắt nhận tin" : "Bật nhận tin";
      button.dataset.zaloRuntimeEnabled = helperEnabled ? "1" : "0";
      button.classList.toggle("danger", helperEnabled);
      button.classList.toggle("primary", !helperEnabled);
      button.disabled = Boolean(options.offline);
    }
    if (autostartButton) {
      autostartButton.textContent = startOnBoot ? "Tắt tự mở" : "Bật tự mở";
      autostartButton.dataset.zaloAutostartEnabled = startOnBoot ? "1" : "0";
      autostartButton.classList.toggle("danger", startOnBoot);
      autostartButton.classList.toggle("primary", !startOnBoot);
      autostartButton.disabled = Boolean(options.offline);
    }
  }

  function renderZaloLocal(runtime) {
    const { $, state, setHtml, setText, fmtTime, escapeHtml } = runtime;
    const data = state.zaloHelper || {};
    if (data.ok === false) {
      setZaloControls(runtime, false);
      setZaloRuntimeControl(runtime, data, { offline: true });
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
      ? zcaAccounts.filter((account) => account.sessionAvailable && account.running).length
      : slots.filter((slot) => slot.loggedIn).length;
    const runningCount = zcaAccounts.length
      ? zcaAccounts.filter((account) => account.running).length
      : slots.filter((slot) => slot.ok).length;
    const allAutomationEnabled = Boolean(
      data.runtime?.operatorEnabled !== false &&
      data.autoSendEnabled &&
      data.localAiReplyEnabled &&
      autoRules.autoWelcomeOnNewFriend &&
      autoRules.autoGreetOnFirstInbound
    );

    $("zaloScanSeconds").value = scanSeconds;
    setText("zaloScanValue", scanSeconds);
    setZaloRuntimeControl(runtime, data);
    const chatWorkerLinked = data.shophuyvanChatBridge?.configured === true;
    setHtml("zaloLocalStatus", `<span class="badge ${chatWorkerLinked ? "ok" : "warn"}">${chatWorkerLinked ? "Đã sẵn sàng" : "Cần kiểm tra"}</span><p>${chatWorkerLinked ? "Zalo trên máy này đang nối về màn Chat." : "Chưa nhận được tin Zalo từ máy này."}</p>`);
    setHtml("zaloAccountSummary", [
      `<div class="settings-stat"><b>Tài khoản</b><span>${configuredCount} tài khoản</span></div>`,
      `<div class="settings-stat"><b>Đã đăng nhập</b><span class="${loggedInCount ? "ok" : "warn"}">${loggedInCount} tài khoản</span></div>`,
      `<div class="settings-stat"><b>Đang nhận tin</b><span class="${runningCount ? "ok" : "warn"}">${runningCount} tài khoản</span></div>`,
      `<div class="settings-stat"><b>Tự mở khi bật máy</b><span class="${data.runtime?.startOnBoot ? "ok" : "warn"}">${data.runtime?.startOnBoot ? "Đang bật" : "Đang tắt"}</span></div>`
    ].join(""));
    setHtml("zaloSchedulerStatus", [
      `<div class="settings-stat"><b>Lịch lấy tin</b><span class="${scheduler.running && !scheduler.lastError ? "ok" : "warn"}">${scheduler.busy ? "Đang lấy tin" : scheduler.running ? "Đang bật" : "Chưa bật"}</span></div>`,
      `<div class="settings-stat"><b>Lần lấy cuối</b><span>${fmtTime(scheduler.lastFinishedAt || scheduler.lastStartedAt)}</span></div>`,
      `<div class="settings-stat"><b>Lần kế tiếp</b><span>${fmtTime(scheduler.nextRunAt)}</span></div>`,
      `<div class="settings-stat"><b>Lỗi cuối</b><span>${scheduler.lastError ? escapeHtml(scheduler.lastError) : "Không có"}</span></div>`
    ].join(""));
    setHtml("zaloSlotStatus", slots.length
      ? slots.map((slot, index) => `<span class="badge ${slot.ok || slot.loggedIn ? "ok" : "warn"}">Profile ${index + 1}: ${slot.ok || slot.loggedIn ? "đang mở" : "cần kiểm tra"}</span>`).join("")
      : zcaAccounts.length
        ? `<span class="badge ${runningCount ? "ok" : "warn"}">${runningCount ? "Đang dùng cách nhận tin mới" : "Cần đăng nhập lại Zalo"}</span>`
        : '<span class="badge warn">Chưa thấy tài khoản Zalo</span>');
    const mode = $("zaloSafeMode");
    mode?.classList.toggle("is-active", allAutomationEnabled);
    setHtml("zaloSafeMode", allAutomationEnabled
      ? '<strong>Tự trả lời đang bật</strong>AI và các lời chào tự động đang hoạt động.'
      : '<strong>Tự trả lời đang tắt</strong>Mở mục Cách Zalo tự trả lời nếu muốn bật.');
    setHtml("zaloAutoRuleStatus", [
      ["AI trên máy", data.localAiReplyEnabled],
      ["Bộ gửi tự động", data.autoSendEnabled],
      ["Chào bạn mới", autoRules.autoWelcomeOnNewFriend],
      ["Chào tin đầu", autoRules.autoGreetOnFirstInbound]
    ].map(([label, active]) => `<div class="settings-stat"><b>${label}</b><span class="${active ? "ok" : "warn"}">${active ? "Đang bật" : "Đang tắt"}</span></div>`).join(""));
    setHtml("zaloAccountAiRows", zcaAccounts.length
        ? zcaAccounts.map((account) => renderZaloAccountRow(runtime, account, {
        enabled: account.enabled,
        sessionAvailable: account.sessionAvailable,
        running: account.running
      })).join("")
      : accounts.length
        ? accounts.map((account) => renderZaloAccountRow(runtime, account, {
          enabled: true,
          sessionAvailable: account.connected,
          running: account.connected,
          sendNote: `AI ${account.aiEnabled ? "đang bật" : "đang tắt"} · gửi tin vẫn thao tác thủ công qua trình duyệt local.`
        })).join("")
      : '<p class="settings-empty">Chưa có tài khoản Zalo. Bấm + Thêm tài khoản để tạo QR đăng nhập.</p>');
  }

  function activateChannel(runtime, channel) {
    const { $ } = runtime;
    const selector = document.querySelector(".channels-selector");
    if (!selector) return;
    const target = selector.querySelector(`[data-channel="${channel}"]:not([hidden])`);
    if (!target) return;
    document.querySelectorAll(".channel-selector-btn").forEach((button) => button.classList.remove("active"));
    document.querySelectorAll(".channel-workspace").forEach((panel) => panel.classList.remove("active"));
    target.classList.add("active");
    $(`channel-${channel}`)?.classList.add("active");
  }

  function initChannelWorkspace(runtime) {
    const selector = document.querySelector(".channels-selector");
    if (!selector || selector.dataset.bound === "1") return;
    selector.dataset.bound = "1";
    selector.addEventListener("click", (event) => {
      const button = event.target.closest("[data-channel]");
      if (!button) return;
      activateChannel(runtime, button.dataset.channel);
    });
    const channel = new URLSearchParams(location.search).get("channel");
    if (channel && selector.querySelector(`[data-channel="${channel}"]:not([hidden])`)) activateChannel(runtime, channel);
  }

  window.ShopHuyVanChatSettingsChannels = { renderZaloLocal, initChannelWorkspace, activateChannel };
})();
