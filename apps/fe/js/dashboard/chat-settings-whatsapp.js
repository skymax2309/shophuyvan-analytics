(() => {
  const WHATSAPP_HELPER = (window.SHOPHUYVAN_WHATSAPP_HELPER_BASE || "http://127.0.0.1:8796").replace(/\/+$/, "");
  const WHATSAPP_START_URL = window.SHOPHUYVAN_WHATSAPP_START_URL || "shophuyvan-whatsapp://start";
  const PROFILE_ROOT_HINT = "E:\\shophuyvan-python-automation\\profiles\\browser\\shophuyvan-runner-whatsapp";
  const MANUAL_START_COOLDOWN_MS = 5000;
  const state = { loadingQr: new Set() };
  const $ = (id) => document.getElementById(id);

  function escapeHtml(text = "") {
    return String(text || "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[char]);
  }

  function setHtml(id, html) {
    const el = $(id);
    if (el) el.innerHTML = html;
  }

  function setText(id, text) {
    const el = $(id);
    if (el) el.textContent = text;
  }

  function toast(message, tone = "ok") {
    const toastEl = $("toast");
    if (!toastEl) {
      setText("whatsappResult", message);
      return;
    }
    toastEl.textContent = message;
    toastEl.hidden = false;
    toastEl.className = `toast ${tone}`;
    window.clearTimeout(toastEl._timer);
    toastEl._timer = window.setTimeout(() => {
      toastEl.hidden = true;
    }, 3000);
  }

  async function whatsappApi(path, opt = {}) {
    const { timeoutMs = 3000, ...fetchOpt } = opt;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetch(WHATSAPP_HELPER + path, {
        cache: "no-store",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        ...fetchOpt
      });
    } catch (error) {
      throw new Error(
        error?.name === "AbortError"
          ? "WhatsApp trên máy chưa phản hồi. Kiểm tra chương trình đang chạy rồi bấm Làm mới."
          : "Trình duyệt đang chặn quyền truy cập máy local tới WhatsApp. Hãy cho phép quyền mạng nội bộ rồi bấm Làm mới."
      );
    } finally {
      window.clearTimeout(timer);
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw new Error(data.error_message || data.message || data.error || "WhatsApp trên máy chưa sẵn sàng");
    }
    return data;
  }

  function statusLabel(account = {}) {
    if (account.ready) return ["ok", "Đã đăng nhập"];
    if (account.qr_ready) return ["warn", "Chờ quét QR"];
    if (account.status === "initializing") return ["warn", "Đang mở"];
    if (account.status === "stopped") return ["warn", "Đã tắt tạm"];
    if (account.status === "disconnected") return ["bad", "Cần đăng nhập lại"];
    if (account.last_error_message) return ["bad", "Cần kiểm tra"];
    return ["warn", "Chưa sẵn sàng"];
  }

  function phoneDisplay(account = {}) {
    const digits = String(account.phone_number || "").replace(/\D+/g, "");
    return digits ? `+${digits}` : "";
  }

  function accountDisplayName(account = {}) {
    return account.display_name || phoneDisplay(account) || account.account_id || "WhatsApp";
  }

  function setSendDefaults(status = {}) {
    const accountInput = $("whatsappSendAccount");
    if (!accountInput || accountInput.value.trim()) return;
    const accounts = Array.isArray(status.accounts) ? status.accounts : [];
    const ready = accounts.find((account) => account.ready);
    if (ready?.account_id) accountInput.value = ready.account_id;
  }

  function syncManualStartButton(status = {}) {
    const button = $("startWhatsappLocalBtn");
    if (!button) return;
    button.dataset.startUrl = status.manual_start_url || WHATSAPP_START_URL;
    button.textContent = status.ok ? "Mở lại WhatsApp local" : "Bật WhatsApp local";
    button.classList.toggle("primary", !status.ok);
  }

  function folderStatus(folder, account) {
    if (account?.ready) return ["ok", "Đã đăng nhập"];
    if (account?.qr_ready) return ["warn", "Chờ quét QR"];
    if (account?.status === "initializing") return ["warn", "Đang mở"];
    if (account?.status === "stopped") return ["warn", "Đã tắt tạm"];
    if (account?.last_error_message) return ["bad", "Cần kiểm tra"];
    return folder ? ["warn", "Có hồ sơ"] : ["warn", "Chưa có hồ sơ"];
  }

  function accountForFolder(folder, accounts) {
    const folderDigits = String(folder || "").replace(/\D+/g, "");
    return accounts.find((account) => {
      const accountDigits = String(account.account_id || "").replace(/\D+/g, "");
      return accountDigits && accountDigits === folderDigits;
    });
  }

  function profileFrame(status = {}, offlineMessage = "") {
    const accounts = Array.isArray(status.accounts) ? status.accounts : [];
    const folders = Array.isArray(status.profile_folders) && status.profile_folders.length
      ? status.profile_folders
      : accounts.map((account) => account.account_id).filter(Boolean);
    const uniqueFolders = [...new Set(folders.filter(Boolean))];
    const profileRoot = status.profile_root || PROFILE_ROOT_HINT;
    const rows = uniqueFolders.map((folder) => {
      const account = accountForFolder(folder, accounts);
      const [tone, label] = folderStatus(folder, account);
      return `
        <div class="settings-whatsapp-profile-row">
          <div>
            <b>${escapeHtml(folder)}</b>
            <span>${escapeHtml(accountDisplayName(account || { account_id: folder }))}</span>
          </div>
          <span class="badge ${tone}">${escapeHtml(label)}</span>
        </div>
      `;
    }).join("");
    const startTone = status.manual_start_installed ? "ok" : "warn";
    const startText = status.manual_start_installed ? "Có nút bật thủ công" : "Cần mở local một lần để cài nút bật";
    return `
      <section>
        <div class="settings-whatsapp-profile-head">
          <div>
            <h3>Hồ sơ Chrome WhatsApp</h3>
            <p>Nơi lưu hồ sơ: <span>${escapeHtml(profileRoot)}</span></p>
          </div>
          <span class="badge ${startTone}">${escapeHtml(startText)}</span>
        </div>
        ${offlineMessage ? `
          <div class="settings-whatsapp-start-card">
            <div>
              <b>Máy local chưa phản hồi</b>
              <p>${escapeHtml(offlineMessage)}</p>
            </div>
            <button class="btn primary" type="button" data-whatsapp-start="1">Bật WhatsApp local</button>
          </div>
        ` : ""}
        <div class="settings-whatsapp-profile-list">
          ${rows || '<div class="settings-empty">Chưa đọc được thư mục hồ sơ. Bấm Bật WhatsApp local rồi Làm mới.</div>'}
        </div>
      </section>
    `;
  }

  function helperSummary(status = {}) {
    const accounts = Array.isArray(status.accounts) ? status.accounts : [];
    const readyCount = accounts.filter((account) => account.ready).length;
    const rows = [
      ["Máy local", status.ok ? "ok" : "bad", status.ok ? "Đang chạy" : "Chưa chạy"],
      ["Kết nối Chat chung", status.helper_secret_configured ? "ok" : "warn", status.helper_secret_configured ? "Đã sẵn sàng" : "Chưa có mã an toàn"],
      ["Tài khoản", readyCount ? "ok" : "warn", `${readyCount}/${accounts.length || 0} đã đăng nhập`],
      ["Cửa sổ WhatsApp", status.headless === false ? "ok" : "warn", status.headless === false ? "Đang mở nhìn thấy" : "Cần mở nhìn thấy"],
      ["Tự chạy cùng Windows", status.autostart_installed ? "ok" : "warn", status.autostart_installed ? "Đã cài tự chạy" : "Chưa cài tự chạy"]
    ];
    return rows.map(([label, tone, value]) => `
      <div class="settings-stat">
        <b>${escapeHtml(label)}</b>
        <span class="badge ${tone}">${escapeHtml(value)}</span>
      </div>
    `).join("");
  }

  function accountCard(account = {}) {
    const [tone, label] = statusLabel(account);
    const rawAccountId = account.account_id || "";
    const accountId = escapeHtml(rawAccountId);
    const displayName = accountDisplayName(account);
    const displayLabel = escapeHtml(displayName);
    const phoneLabel = escapeHtml(phoneDisplay(account) || displayName);
    const sessionLabel = rawAccountId && rawAccountId !== displayName
      ? `<p>Tên lưu phiên: ${escapeHtml(rawAccountId)}</p>`
      : "";
    const qrBox = account.qr_ready && !account.ready
      ? `<div class="settings-whatsapp-qr" id="whatsappQr-${accountId}"><span class="badge warn">Đang tải QR</span></div>`
      : `<p class="settings-note">${account.ready ? "Tài khoản đã đăng nhập. Không cần quét QR." : "Bấm mở QR đăng nhập để tạo phiên mới."}</p>`;
    return `
      <article class="settings-whatsapp-account">
        <div>
          <div class="settings-kb-line">
            <span class="badge ${tone}">${escapeHtml(label)}</span>
            <span class="badge">${displayLabel}</span>
          </div>
          <h3>${displayLabel}</h3>
          <p>Số đăng nhập: ${phoneLabel}</p>
          <p>Shop: ${escapeHtml(account.shop_id || "Chưa đặt tên shop")}</p>
          ${sessionLabel}
          <div class="settings-whatsapp-counts">
            <span>Đã gửi: ${Number(account.sent_count || 0)}</span>
            <span>Đã nhận: ${Number(account.inbound_count || 0)}</span>
          </div>
          ${account.last_error_message ? `<p class="settings-note settings-danger-text">${escapeHtml(account.last_error_message)}</p>` : ""}
          ${qrBox}
        </div>
        <div class="settings-kb-actions">
          <button class="btn" type="button" data-whatsapp-poll="${accountId}">Gửi hàng đợi ngay</button>
          <button class="btn" type="button" data-whatsapp-restart="${accountId}">Khởi động lại account</button>
          <button class="btn" type="button" data-whatsapp-stop="${accountId}">Tắt tạm giữ phiên</button>
          <button class="btn danger" type="button" data-whatsapp-logout="${accountId}">Đăng xuất xoá phiên</button>
        </div>
      </article>
    `;
  }

  async function loadQrImages(accounts = []) {
    for (const account of accounts) {
      const accountId = account.account_id || "";
      if (!accountId || !account.qr_ready || account.ready || state.loadingQr.has(accountId)) continue;
      state.loadingQr.add(accountId);
      try {
        const data = await whatsappApi(`/api/qr/${encodeURIComponent(accountId)}`);
        const holder = $(`whatsappQr-${accountId}`);
        if (holder && data.qr_image) {
          holder.innerHTML = `<p class="settings-note">Quét QR bằng WhatsApp trên điện thoại.</p><img src="${data.qr_image}" alt="QR WhatsApp ${escapeHtml(accountId)}">`;
        }
      } catch (error) {
        const holder = $(`whatsappQr-${accountId}`);
        if (holder) holder.innerHTML = `<span class="badge warn">${escapeHtml(error.message)}</span>`;
      } finally {
        state.loadingQr.delete(accountId);
      }
    }
  }

  function renderWhatsapp(status = {}) {
    const accounts = Array.isArray(status.accounts) ? status.accounts : [];
    syncManualStartButton(status);
    setHtml(
      "whatsappLocalStatus",
      status.ok ? '<span class="badge ok">WhatsApp local đang chạy</span>' : '<span class="badge bad">WhatsApp local chưa chạy</span>'
    );
    setHtml("whatsappHelperSummary", helperSummary(status));
    setHtml("whatsappProfileFrame", profileFrame(status));
    setHtml(
      "whatsappAccountRows",
      accounts.length
        ? accounts.map(accountCard).join("")
        : '<div class="settings-empty">Chưa có tài khoản WhatsApp. Nhập tên tài khoản rồi bấm Mở QR đăng nhập.</div>'
    );
    setText(
      "whatsappResult",
      status.helper_secret_configured
        ? "Tin nhắn WhatsApp có thể đồng bộ về Chat chung khi tài khoản đã đăng nhập."
        : "Cần bổ sung mã kết nối an toàn trên máy local trước khi tin tự vào Chat chung."
    );
    setSendDefaults(status);
    loadQrImages(accounts);
  }

  async function refreshWhatsapp(showToast = false) {
    try {
      const status = await whatsappApi("/api/status");
      renderWhatsapp(status);
      if (showToast) toast("Đã làm mới WhatsApp", "ok");
    } catch (error) {
      syncManualStartButton({ ok: false, manual_start_url: WHATSAPP_START_URL });
      setHtml("whatsappLocalStatus", '<span class="badge bad">WhatsApp local chưa chạy</span>');
      setHtml("whatsappHelperSummary", helperSummary({ ok: false, accounts: [] }));
      setHtml("whatsappProfileFrame", profileFrame({ ok: false, accounts: [] }, error.message));
      setHtml("whatsappAccountRows", '<div class="settings-empty">Mở chương trình WhatsApp trên máy rồi bấm Làm mới.</div>');
      setText("whatsappResult", error.message);
      if (showToast) toast(error.message, "bad");
    }
  }

  async function withPending(button, work, label = "Đang xử lý...") {
    if (!button || button.disabled) return;
    const oldText = button.textContent;
    button.disabled = true;
    button.textContent = label;
    try {
      await work();
    } catch (error) {
      toast(error.message || "WhatsApp chưa xử lý được yêu cầu", "bad");
    } finally {
      button.disabled = false;
      button.textContent = oldText;
    }
  }

  function requestManualStart(button) {
    if (!button || button.disabled) return;
    const oldText = button.textContent;
    const startUrl = button.dataset.startUrl || WHATSAPP_START_URL;
    button.disabled = true;
    button.textContent = "Đang yêu cầu Windows mở...";
    window.location.href = startUrl;
    setText("whatsappResult", "Nếu trình duyệt hỏi quyền mở ứng dụng, chọn Mở. Chờ vài giây rồi bấm Làm mới.");
    toast("Đã gửi yêu cầu bật WhatsApp local", "ok");
    window.setTimeout(() => {
      button.disabled = false;
      button.textContent = oldText;
      refreshWhatsapp(false);
    }, MANUAL_START_COOLDOWN_MS);
  }

  async function sendWhatsappMessage() {
    const accountId = $("whatsappSendAccount")?.value.trim() || "";
    const to = $("whatsappSendTo")?.value.trim() || "";
    const text = $("whatsappSendText")?.value.trim() || "";
    if (!to) throw new Error("Nhập số khách nhận trước khi gửi.");
    if (!text) throw new Error("Nhập nội dung tin nhắn trước khi gửi.");
    setText("whatsappSendResult", "Đang gửi WhatsApp...");
    const data = await whatsappApi("/api/send-message", {
      method: "POST",
      timeoutMs: 15000,
      body: JSON.stringify({ account_id: accountId, to, text })
    });
    if (!data.platform_message_id) throw new Error("WhatsApp chưa trả mã tin nhắn, chưa ghi thành công.");
    setText("whatsappSendResult", "Đã gửi WhatsApp và ghi vào Chat chung.");
    const textInput = $("whatsappSendText");
    if (textInput) textInput.value = "";
    toast("Đã gửi WhatsApp", "ok");
    await refreshWhatsapp(false);
  }

  document.addEventListener("click", async (event) => {
    const startButton = event.target.closest("[data-whatsapp-start]");
    if (startButton) {
      requestManualStart(startButton);
      return;
    }
    const pollAccount = event.target.dataset.whatsappPoll;
    if (pollAccount) {
      await withPending(event.target, async () => {
        await whatsappApi(`/api/poll-once/${encodeURIComponent(pollAccount)}`, { method: "POST" });
        toast("Đã yêu cầu WhatsApp gửi hàng đợi", "ok");
        await refreshWhatsapp();
      });
      return;
    }
    const logoutAccount = event.target.dataset.whatsappLogout;
    if (logoutAccount) {
      await withPending(event.target, async () => {
        await whatsappApi(`/api/logout/${encodeURIComponent(logoutAccount)}`, { method: "POST" });
        toast("Đã đăng xuất và xoá phiên WhatsApp", "ok");
        await refreshWhatsapp();
      });
      return;
    }
    const stopAccount = event.target.dataset.whatsappStop;
    if (stopAccount) {
      await withPending(event.target, async () => {
        await whatsappApi(`/api/stop/${encodeURIComponent(stopAccount)}`, { method: "POST" });
        toast("Đã tắt tạm WhatsApp và giữ lại phiên", "ok");
        await refreshWhatsapp();
      });
      return;
    }
    const restartAccount = event.target.dataset.whatsappRestart;
    if (restartAccount) {
      await withPending(event.target, async () => {
        await whatsappApi(`/api/restart/${encodeURIComponent(restartAccount)}`, { method: "POST" });
        toast("Đã khởi động lại account WhatsApp", "ok");
        await refreshWhatsapp();
      });
    }
  });

  window.addEventListener("DOMContentLoaded", () => {
    $("refreshWhatsappLocalBtn")?.addEventListener("click", () => refreshWhatsapp(true));
    $("openWhatsappLocalBtn")?.addEventListener("click", () => window.open(WHATSAPP_HELPER + "/", "_blank", "noopener,noreferrer"));
    $("reloadBtn")?.addEventListener("click", () => refreshWhatsapp(false));
    $("loginWhatsappBtn")?.addEventListener("click", () => withPending($("loginWhatsappBtn"), async () => {
      const accountId = $("whatsappAccountId").value.trim();
      const shopId = $("whatsappShopId").value.trim() || accountId;
      if (!accountId) throw new Error("Nhập số điện thoại WhatsApp trước khi mở QR.");
      await whatsappApi("/api/login", {
        method: "POST",
        body: JSON.stringify({ account_id: accountId, shop_id: shopId })
      });
      $("whatsappAccountId").value = "";
      $("whatsappShopId").value = "";
      toast("Đã mở phiên WhatsApp. Quét QR nếu màn hình hiển thị mã.", "ok");
      await refreshWhatsapp();
    }));
    $("sendWhatsappBtn")?.addEventListener("click", () => withPending($("sendWhatsappBtn"), sendWhatsappMessage, "Đang gửi..."));
    refreshWhatsapp(false);
  });
})();
