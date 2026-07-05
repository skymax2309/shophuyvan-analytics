(() => {
  const CHANNELS = [
    ["zalo", "Zalo"],
    ["facebook", "Facebook"],
    ["shopee", "Shopee"],
    ["lazada", "Lazada"],
    ["tiktok", "TikTok"]
  ];

  const CHANNEL_LABELS = Object.fromEntries(CHANNELS);

  function esc(text = "") {
    return String(text || "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[char]);
  }

  function asTime(value) {
    const time = value ? new Date(value).getTime() : 0;
    return Number.isFinite(time) ? time : 0;
  }

  function latestRow(rows) {
    return rows.reduce((latest, row) => {
      if (!latest) return row;
      const rowTime = asTime(row.last_success_at || row.last_synced_at || row.updated_at);
      const latestTime = asTime(latest.last_success_at || latest.last_synced_at || latest.updated_at);
      return rowTime > latestTime ? row : latest;
    }, null);
  }

  function helperAccounts(zaloHelper = {}) {
    const statusAccounts = zaloHelper.zcaSidecar?.status?.accounts;
    const configAccounts = zaloHelper.zcaSidecar?.config?.accounts;
    if (Array.isArray(statusAccounts) && statusAccounts.length) return statusAccounts;
    if (Array.isArray(configAccounts)) return configAccounts;
    return [];
  }

  function deriveZalo(zaloHelper) {
    if (!zaloHelper || zaloHelper.ok === false) {
      return { tone: "warn", label: "Cần mở Zalo trên máy", detail: zaloHelper?.error_message || "Helper chưa phản hồi" };
    }
    const runtime = zaloHelper.runtime || {};
    const helperReady = runtime.operatorEnabled !== false && runtime.schedulerRunning !== false && runtime.sidecarEnabled !== false;
    if (!helperReady) return { tone: "warn", label: "Cần bật nhận tin", detail: "Zalo helper đang tạm dừng" };

    const enabled = helperAccounts(zaloHelper).filter((account) => account.enabled !== false);
    if (!enabled.length) return { tone: "warn", label: "Chưa có tài khoản", detail: "Thêm tài khoản Zalo để nhận tin" };

    const ready = enabled.filter((account) => account.sessionAvailable !== false && account.running !== false);
    if (ready.length === enabled.length) return { tone: "ok", label: "Đang nhận tin", detail: `${ready.length} tài khoản sẵn sàng` };
    if (ready.length > 0) {
      return {
        tone: "ok",
        label: "Đang nhận tin",
        detail: `${enabled.length - ready.length} tài khoản cần đăng nhập lại`
      };
    }
    return { tone: "warn", label: "Cần đăng nhập lại", detail: "Chưa có tài khoản Zalo nào đang chạy" };
  }

  function freshnessWindowMs(channel, settings = {}) {
    const minutes = channel === "tiktok"
      ? Number(settings.chat_browser_interval_minutes || 10)
      : Number(settings.chat_api_interval_minutes || 1);
    return Math.max(15, minutes * 4) * 60 * 1000;
  }

  function capabilityLabel(cap = {}) {
    if (cap.shop_chat_mode === "api") return "Shop API";
    if (cap.shop_chat_mode === "browser_helper") return "Trợ lý trên máy";
    if (cap.shop_chat_mode === "manual") return "Nhập tay";
    return "Chưa bật";
  }

  function deriveFromCapability(channel, cap = {}, rows = [], settings = {}) {
    if (!cap || cap.shop_chat_mode === "disabled" || cap.sync_capability === "none") {
      return { tone: "off", label: "Chưa bật cho shop này", detail: capabilityLabel(cap) };
    }

    const channelRows = rows.filter((row) => row.channel === channel);
    const latest = latestRow(channelRows);
    if (!latest) return { tone: "warn", label: "Chưa đồng bộ lần nào", detail: capabilityLabel(cap) };
    if (latest.last_error_message) return { tone: "bad", label: "Cần kiểm tra", detail: latest.last_error_message };

    const lastSuccess = asTime(latest.last_success_at || latest.last_synced_at);
    const age = Date.now() - lastSuccess;
    if (!lastSuccess || age > freshnessWindowMs(channel, settings)) {
      return { tone: "warn", label: "Lâu chưa cập nhật", detail: capabilityLabel(cap) };
    }

    const pulled = Number(latest.pulled_conversations || 0) || 0;
    const messages = Number(latest.pulled_messages || 0) || 0;
    return {
      tone: "ok",
      label: channel === "tiktok" ? "Đang đọc bằng helper" : "Đang nhận tin",
      detail: pulled || messages ? `${pulled} hội thoại, ${messages} tin gần nhất` : capabilityLabel(cap)
    };
  }

  function deriveChannel(channel, runtime) {
    const { state } = runtime;
    if (channel === "zalo") return deriveZalo(state.zaloHelper);
    const caps = state.capabilities || {};
    const rows = state.stats?.sync_states || [];
    return deriveFromCapability(channel, caps[channel], rows, state.settings || {});
  }

  function renderStatus(runtime) {
    const statuses = CHANNELS.map(([channel, label]) => [channel, label, deriveChannel(channel, runtime)]);
    const html = CHANNELS.map(([channel, label]) => {
      const status = statuses.find(([item]) => item === channel)?.[2] || { tone: "warn", label: "Cần kiểm tra" };
      return `
        <button class="settings-channel-overview-item tone-${status.tone}" type="button" data-overview-channel="${channel}">
          <span class="channel-dot ${status.tone}"></span>
          <b>${esc(label)}</b>
          <span class="badge ${status.tone}">${esc(status.label)}</span>
          <small>${esc(status.detail || "")}</small>
        </button>
      `;
    }).join("");
    runtime.setHtml("channelStatus", html);
    for (const [channel, , status] of statuses) {
      const dot = document.querySelector(`.channel-selector-btn[data-channel="${channel}"] .channel-dot`);
      if (dot) dot.className = `channel-dot ${status.tone}`;
    }
  }

  function renderStats(runtime) {
    const stats = runtime.state.stats || {};
    const badges = [
      `<span class="badge">Hội thoại ${Number(stats.conversations_total || 0) || 0}</span>`,
      `<span class="badge">Tin nhắn ${Number(stats.messages_total || 0) || 0}</span>`,
      `<span class="badge">AI đã gợi ý ${Number(stats.ai_suggestions_total || 0) || 0}</span>`,
      `<span class="badge">Câu đã học ${Number(stats.knowledge_entries || 0) || 0}</span>`
    ].join("");
    runtime.setHtml("statsBox", badges);
    runtime.setHtml("dbStats", badges);
  }

  function renderSyncRows(runtime) {
    const rows = runtime.state.stats?.sync_states || [];
    runtime.setHtml(
      "syncRows",
      rows.length
        ? rows.map((row) => `
          <tr>
            <td>${esc(CHANNEL_LABELS[row.channel] || row.channel || "Kênh")}</td>
            <td>${esc(row.shop_id || "Tài khoản")}</td>
            <td>${esc(row.last_success_at || row.last_synced_at ? new Date(row.last_success_at || row.last_synced_at).toLocaleString("vi-VN") : "Chưa có")}</td>
            <td>${esc(row.last_error_message || "Ổn")}</td>
          </tr>
        `).join("")
        : "<tr><td>Chưa có lần cập nhật nào.</td></tr>"
    );
  }

  function render(runtime) {
    renderStatus(runtime);
    renderStats(runtime);
    renderSyncRows(runtime);
  }

  window.ShopHuyVanChatSettingsStatus = {
    deriveChannel,
    render,
    renderStatus,
    renderStats,
    renderSyncRows
  };
})();
