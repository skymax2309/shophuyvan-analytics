(() => {
  let pollTimer = null;
  let lastAccountId = "";

  function runtime() {
    return window.ShopHuyVanChatSettingsRuntime?.() || {};
  }

  function byId(id) {
    return document.getElementById(id);
  }

  function safeSelectorValue(value) {
    const raw = String(value || "");
    return window.CSS?.escape ? CSS.escape(raw) : raw.replace(/"/g, '\\"');
  }

  function setStatus(message, type = "") {
    const el = byId("zaloLoginStatus");
    if (!el) return;
    el.textContent = message || "";
    el.className = type ? `settings-zalo-login-status ${type}` : "settings-zalo-login-status";
  }

  function renderQr(result = {}) {
    const qrEl = byId("zaloLoginQr");
    if (!qrEl) return;
    const login = result.login || {};
    if (!login.qrDataUrl) {
      qrEl.innerHTML = "";
      return;
    }
    const name = result.account?.name || "Tài khoản Zalo";
    const updatedAt = login.qrUpdatedAt ? new Date(login.qrUpdatedAt).toLocaleString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      day: "2-digit",
      month: "2-digit"
    }) : "vừa tạo";
    qrEl.innerHTML = `
      <img src="${login.qrDataUrl}" alt="QR đăng nhập Zalo">
      <div>
        <b>Quét QR bằng ứng dụng Zalo trên điện thoại</b>
        <p class="settings-note">${runtime().escapeHtml?.(name) || name} · cập nhật QR ${updatedAt}</p>
      </div>
    `;
  }

  function renderStatus(result = {}) {
    const login = result.login || {};
    renderQr(result);
    if (login.listenerRunning) {
      setStatus("Đã đăng nhập và đang bật nhận tin Zalo.", "ok");
      return;
    }
    if (login.running && login.qrDataUrl) {
      setStatus("QR đang chờ quét trên điện thoại.", "warn");
      return;
    }
    if (login.sessionAvailable) {
      setStatus("Đã lưu đăng nhập, đang chờ bật nhận tin.", "warn");
      return;
    }
    if (login.qrDataUrl) {
      setStatus("Đã tạo QR, hãy quét trên điện thoại.", "warn");
      return;
    }
    setStatus("Chưa tạo QR trong phiên này.", "");
  }

  function stopPolling() {
    if (pollTimer) window.clearInterval(pollTimer);
    pollTimer = null;
  }

  function startPolling(accountId) {
    stopPolling();
    const startedAt = Date.now();
    pollTimer = window.setInterval(async () => {
      if (Date.now() - startedAt > 120000) {
        stopPolling();
        return;
      }
      const result = await refreshStatus(accountId, { silent: true }).catch(() => null);
      if (result?.login?.listenerRunning) stopPolling();
    }, 5000);
  }

  async function refreshStatus(accountId = lastAccountId, options = {}) {
    const rt = runtime();
    if (!rt.zaloApi) {
      if (!options.silent) setStatus("Chưa tải xong runtime cài đặt.", "warn");
      return null;
    }
    const target = accountId ? `?accountId=${encodeURIComponent(accountId)}` : "";
    const result = await rt.zaloApi(`/api/zalo-zca/login/status${target}`, { timeoutMs: 8000 });
    lastAccountId = result.account?.id || accountId || lastAccountId;
    renderStatus(result);
    return result;
  }

  async function startLogin(accountId = "") {
    const rt = runtime();
    if (!rt.zaloApi) {
      setStatus("Chưa tải xong runtime cài đặt.", "warn");
      return null;
    }
    const selectedAccountId = accountId || lastAccountId;
    const selectorAccountId = safeSelectorValue(selectedAccountId);
    const button = selectedAccountId
      ? document.querySelector(`[data-zalo-login-account="${selectorAccountId}"]`) || byId("addZaloAccountBtn")
      : byId("addZaloAccountBtn");
    return rt.withPending?.(button, async () => {
      const payload = {
        accountId: selectedAccountId,
        name: byId("zaloLoginName")?.value?.trim?.() || "",
        phone: byId("zaloLoginPhone")?.value?.trim?.() || "",
        forceQr: true
      };
      setStatus("Đang tạo QR đăng nhập Zalo...", "warn");
      const result = await rt.zaloApi("/api/zalo-zca/login", {
        method: "POST",
        timeoutMs: 15000,
        body: JSON.stringify(payload)
      });
      lastAccountId = result.account?.id || selectedAccountId || lastAccountId;
      renderStatus(result);
      startPolling(lastAccountId);
      return result;
    }, "Đang tạo QR...");
  }

  function bind() {
    byId("refreshZaloLoginBtn")?.addEventListener("click", () => {
      const button = byId("refreshZaloLoginBtn");
      const rt = runtime();
      if (rt.withPending) {
        rt.withPending(button, () => refreshStatus(), "Đang kiểm tra...");
      } else {
        refreshStatus();
      }
    });
  }

  window.ShopHuyVanZaloLogin = {
    startLogin,
    refreshStatus,
    renderStatus
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind, { once: true });
  } else {
    bind();
  }
})();
