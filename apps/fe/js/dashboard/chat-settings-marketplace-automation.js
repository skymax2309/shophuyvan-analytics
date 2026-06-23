(() => {
  const LOCAL_HELPER = (window.SHOPHUYVAN_LOCAL_HELPER_BASE || "http://127.0.0.1:8765").replace(/\/+$/, "");
  const CHAT_API = (window.SHOPHUYVAN_CHAT_API_BASE || "https://shophuyvan-chat-api.zacha030596.workers.dev").replace(/\/+$/, "");
  const PLATFORMS = {
    shopee: {
      label: "Shopee",
      shop: "khogiadungcona",
      left: 630,
      top: 0,
      statusId: "shopeeAutomationStatus",
      resultId: "shopeeAutomationResult",
      badgeId: "shopeeAutomationBadge",
      runBtn: "runShopeeChatSyncBtn",
      warmBtn: "warmShopeeChatBtn",
      refreshBtn: "refreshShopeeAutomationBtn",
      toggleId: "shopeeAutoChatEnabled",
      minId: "shopeeChatMinMinutes",
      maxId: "shopeeChatMaxMinutes",
      saveBtn: "saveShopeeChatScheduleBtn"
    },
    tiktok: {
      label: "TikTok",
      shop: "0909128999",
      left: 0,
      top: 0,
      statusId: "tiktokAutomationStatus",
      resultId: "tiktokAutomationResult",
      badgeId: "tiktokAutomationBadge",
      runBtn: "runTiktokChatSyncBtn",
      warmBtn: "warmTiktokChatBtn",
      refreshBtn: "refreshTiktokAutomationBtn",
      toggleId: "tiktokAutoChatEnabled",
      minId: "tiktokChatMinMinutes",
      maxId: "tiktokChatMaxMinutes",
      saveBtn: "saveTiktokChatScheduleBtn"
    }
  };
  const state = { status: null, config: null, lastManual: {} };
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
    const element = $(id);
    if (element) element.innerHTML = html;
  }

  function setBadge(id, tone, text) {
    const element = $(id);
    if (!element) return;
    element.className = `badge ${tone}`;
    element.textContent = text;
  }

  function toast(message, tone = "ok") {
    const toastEl = $("toast");
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.hidden = false;
    toastEl.className = `toast ${tone}`;
    window.clearTimeout(toastEl._timer);
    toastEl._timer = window.setTimeout(() => {
      toastEl.hidden = true;
    }, 3500);
  }

  function fmtTime(value) {
    if (!value) return "Chưa có";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return String(value || "Chưa có");
    return parsed.toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
  }

  function clamp(value, min, max, fallback) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(Math.max(Math.round(parsed), min), max);
  }

  async function localApi(path, options = {}) {
    const { timeoutMs = 8000, ...fetchOptions } = options;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetch(LOCAL_HELPER + path, {
        cache: "no-store",
        signal: controller.signal,
        targetAddressSpace: "loopback",
        headers: { "Content-Type": "application/json" },
        ...fetchOptions
      });
    } catch (error) {
      throw new Error(
        error?.name === "AbortError"
          ? "Local helper 8765 chưa phản hồi. Kiểm tra automation đang chạy rồi bấm Làm mới."
          : "Trình duyệt đang chặn quyền truy cập máy local tới helper 8765. Hãy cho phép quyền mạng nội bộ rồi bấm Làm mới."
      );
    } finally {
      window.clearTimeout(timer);
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw new Error(data.error_message || data.message || data.error || "Local helper chưa sẵn sàng");
    }
    return data;
  }

  function getScheduler() {
    return state.status?.scheduler || {};
  }

  function findPlatformResult(platform) {
    const manual = state.lastManual[platform];
    if (manual) return manual;
    const result = getScheduler().last_chat_result || {};
    const shops = Array.isArray(result.ran_shops) ? result.ran_shops : [];
    return shops.find((item) => String(item.platform || "").toLowerCase() === platform) || null;
  }

  function resultTone(result) {
    if (!result) return ["warn", "Chưa có lượt chạy"];
    if (result.ok === true || result.status === "ok") return ["ok", "Đã chạy được"];
    if (result.status === "login_required") return ["warn", "Cần đăng nhập"];
    return ["bad", "Cần kiểm tra"];
  }

  function resultSummary(platform) {
    const result = findPlatformResult(platform);
    if (!result) return "Chưa có dữ liệu chạy cho kênh này.";
    const accepted = Number(result.accepted_messages ?? result.messages ?? 0) || 0;
    const saved = Number(result.saved_messages ?? result.ingest?.saved_messages ?? 0) || 0;
    const error = result.error || result.shop_statuses?.find?.((item) => item.error)?.error || "";
    const url = result.url || result.shop_statuses?.find?.((item) => item.url)?.url || "";
    return [
      `Đọc ${accepted} tin`,
      `ghi mới ${saved} tin`,
      url ? `URL: ${url}` : "",
      error ? `Lỗi: ${error}` : ""
    ].filter(Boolean).join(" · ");
  }

  function renderPlatform(platform) {
    const config = PLATFORMS[platform];
    const scheduler = getScheduler();
    const platformResult = findPlatformResult(platform);
    const [platformTone, platformLabel] = resultTone(platformResult);
    const localTone = state.status?.ok ? "ok" : "bad";
    const activeWindow = scheduler.active_window || {};
    const inWindow = activeWindow.in_window === true;
    const rows = [
      ["Máy local", localTone, state.status?.ok ? "Đang chạy cổng 8765" : "Chưa kết nối"],
      ["Radar scheduler", state.status?.radar_running ? "ok" : "bad", state.status?.radar_running ? "Đang chạy" : "Chưa chạy"],
      ["Tự động lấy tin", scheduler.auto_chat_enabled ? "ok" : "bad", scheduler.auto_chat_enabled ? "Đang bật" : "Đang tắt"],
      ["Khung giờ", inWindow ? "ok" : "warn", `${activeWindow.start || "--"} - ${activeWindow.end || "--"}${inWindow ? "" : " · ngoài giờ"}`],
      ["Lần chạy cuối", platformTone, fmtTime(scheduler.last_chat_run_at)],
      ["Lần kế tiếp", scheduler.auto_chat_enabled ? "ok" : "warn", fmtTime(scheduler.next_chat_run_at)]
    ];
    setHtml(config.statusId, rows.map(([label, tone, value]) => `
      <div class="settings-stat">
        <b>${escapeHtml(label)}</b>
        <span class="badge ${tone}">${escapeHtml(value)}</span>
      </div>
    `).join(""));
    setHtml(config.resultId, `
      <strong>${escapeHtml(platformLabel)}</strong>
      <span>${escapeHtml(resultSummary(platform))}</span>
    `);
    setBadge(config.badgeId, platformTone, platformLabel);
    const selectorDot = document.querySelector(`.channel-selector-btn[data-channel="${platform}"] .channel-dot`);
    if (selectorDot) selectorDot.className = `channel-dot ${platformTone === "bad" ? "bad" : platformTone === "ok" ? "ok" : "warn"}`;
  }

  function fillScheduleControls() {
    const config = state.config?.settings || state.config || {};
    Object.values(PLATFORMS).forEach((platform) => {
      if ($(platform.toggleId)) $(platform.toggleId).checked = config.auto_chat_enabled !== false;
      if ($(platform.minId)) $(platform.minId).value = config.chat_min_minutes || 10;
      if ($(platform.maxId)) $(platform.maxId).value = config.chat_max_minutes || 20;
    });
  }

  function renderAll() {
    fillScheduleControls();
    Object.keys(PLATFORMS).forEach(renderPlatform);
  }

  async function refresh() {
    try {
      const [status, config] = await Promise.all([
        localApi("/scheduler/status"),
        localApi("/scheduler/config")
      ]);
      state.status = status;
      state.config = config;
      renderAll();
    } catch (error) {
      Object.values(PLATFORMS).forEach((platform) => {
        setBadge(platform.badgeId, "bad", "Local helper lỗi");
        setHtml(platform.resultId, `<strong>Cần kiểm tra</strong><span>${escapeHtml(error.message)}</span>`);
      });
      toast(error.message, "bad");
    }
  }

  function chatBody(platform) {
    const config = PLATFORMS[platform];
    const summaryImport = platform === "shopee";
    return {
      platform,
      shop: config.shop,
      limit: 10,
      max_shops: 1,
      scan_mode: summaryImport ? "browser_inbox_summary" : "browser_thread_detail",
      reuse_browser: true,
      headless: false,
      browser_width: 620,
      browser_height: 480,
      browser_left: config.left,
      browser_top: config.top,
      process_timeout: summaryImport ? 120 : 300,
      api: CHAT_API
    };
  }

  function normalizeRunResult(platform, data) {
    const nested = data?.result || {};
    const row = Array.isArray(nested.results) ? nested.results.find((item) => String(item.platform || "").toLowerCase() === platform) : null;
    if (!row) return { status: data?.ok ? "ok" : "error", error: data?.error || nested.error || "", accepted_messages: 0, saved_messages: 0 };
    return {
      ...row,
      accepted_messages: row.messages ?? nested.accepted_messages ?? 0,
      saved_messages: row.ingest?.saved_messages ?? nested.saved_messages ?? 0,
      ok: row.status === "ok"
    };
  }

  async function runSync(platform) {
    const config = PLATFORMS[platform];
    const button = $(config.runBtn);
    const oldText = button?.textContent;
    if (button) {
      button.disabled = true;
      button.textContent = "Đang lấy tin...";
    }
    setBadge(config.badgeId, "warn", "Đang chạy");
    try {
      const data = await localApi("/chat-sync", {
        method: "POST",
        body: JSON.stringify(chatBody(platform)),
        timeoutMs: platform === "shopee" ? 150000 : 320000
      });
      state.lastManual[platform] = normalizeRunResult(platform, data);
      renderPlatform(platform);
      const [tone] = resultTone(state.lastManual[platform]);
      toast(`${config.label}: ${resultSummary(platform)}`, tone === "bad" ? "bad" : "ok");
    } catch (error) {
      state.lastManual[platform] = { status: "error", error: error.message };
      renderPlatform(platform);
      toast(error.message, "bad");
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = oldText;
      }
    }
  }

  async function warmBrowser(platform) {
    const config = PLATFORMS[platform];
    const button = $(config.warmBtn);
    const oldText = button?.textContent;
    if (button) {
      button.disabled = true;
      button.textContent = "Đang mở...";
    }
    try {
      const data = await localApi("/chat-warm", {
        method: "POST",
        body: JSON.stringify(chatBody(platform)),
        timeoutMs: 320000
      });
      state.lastManual[platform] = normalizeRunResult(platform, data);
      renderPlatform(platform);
      toast(`${config.label}: đã mở cửa sổ automation`, "ok");
    } catch (error) {
      state.lastManual[platform] = { status: "error", error: error.message };
      renderPlatform(platform);
      toast(error.message, "bad");
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = oldText;
      }
    }
  }

  async function saveSchedule(sourcePlatform) {
    const source = PLATFORMS[sourcePlatform];
    const current = state.config?.settings || state.config || {};
    const enabled = $(source.toggleId)?.checked !== false;
    const minMinutes = clamp($(source.minId)?.value, 5, 180, Number(current.chat_min_minutes || 10));
    const maxMinutes = clamp($(source.maxId)?.value, minMinutes, 240, Number(current.chat_max_minutes || 20));
    const body = {
      ...current,
      enabled: current.enabled !== false,
      auto_chat_enabled: enabled,
      auto_start_python: true,
      chat_min_minutes: minMinutes,
      chat_max_minutes: maxMinutes,
      updated_at: new Date().toISOString()
    };
    const button = $(source.saveBtn);
    const oldText = button?.textContent;
    if (button) {
      button.disabled = true;
      button.textContent = "Đang lưu...";
    }
    try {
      state.config = await localApi("/scheduler/config", {
        method: "POST",
        body: JSON.stringify(body),
        timeoutMs: 12000
      });
      await refresh();
      toast("Đã lưu lịch tự động lấy tin Shopee/TikTok", "ok");
    } catch (error) {
      toast(error.message, "bad");
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = oldText;
      }
    }
  }

  function bind() {
    Object.keys(PLATFORMS).forEach((platform) => {
      const config = PLATFORMS[platform];
      $(config.runBtn)?.addEventListener("click", () => runSync(platform));
      $(config.warmBtn)?.addEventListener("click", () => warmBrowser(platform));
      $(config.refreshBtn)?.addEventListener("click", refresh);
      $(config.saveBtn)?.addEventListener("click", () => saveSchedule(platform));
      $(config.toggleId)?.addEventListener("change", () => {
        Object.values(PLATFORMS).forEach((item) => {
          if ($(item.toggleId)) $(item.toggleId).checked = $(config.toggleId).checked;
        });
      });
    });
  }

  window.addEventListener("DOMContentLoaded", () => {
    bind();
    refresh();
  });

  window.ShopHuyVanMarketplaceChatAutomation = { refresh, runSync, warmBrowser };
})();
