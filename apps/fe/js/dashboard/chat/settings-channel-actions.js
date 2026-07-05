(() => {
  async function handleOverviewChannel(runtime, button) {
    document.querySelector('.nav button[data-tab="channels"]')?.click();
    window.ShopHuyVanChatSettingsChannels?.activateChannel?.(runtime, button.dataset.overviewChannel);
  }

  function handleAddChannel(runtime, button) {
    const { $, toast } = runtime;
    const channel = button.dataset.addChannel;
    const warmButton = channel === "shopee" ? $("warmShopeeChatBtn") : channel === "tiktok" ? $("warmTiktokChatBtn") : null;
    if (warmButton) {
      warmButton.click();
      toast(`Đang mở đăng nhập ${channel === "shopee" ? "Shopee" : "TikTok"}.`, "ok");
      return;
    }
    toast(channel === "facebook"
      ? "Facebook chưa bật kết nối trang. Cần mở kết nối trang trước khi thêm tài khoản."
      : "Kênh này chưa có luồng thêm tài khoản ngay trên màn này.", "warn");
  }

  async function handleZaloAccountToggle(runtime, button) {
    const { zaloApi, toast, loadAll } = runtime;
    const accountId = button.dataset.zaloAccountToggle;
    const nextEnabled = button.dataset.zaloAccountEnabled !== "1";
    if (!accountId || button.disabled) return;
    button.disabled = true;
    button.textContent = "Đang xử lý...";
    try {
      const result = await zaloApi(`/api/zalo-zca/accounts/${encodeURIComponent(accountId)}/runtime`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: nextEnabled })
      });
      const enabled = result?.enabled !== false;
      button.dataset.zaloAccountEnabled = enabled ? "1" : "0";
      button.textContent = enabled ? "Tắt tài khoản" : "Bật tài khoản";
      toast(enabled ? "Đã bật tài khoản Zalo." : "Đã tắt tài khoản Zalo.", enabled ? "ok" : "warn");
      await loadAll();
    } finally {
      button.disabled = false;
    }
  }

  async function handleChannelActionClick(runtime, event) {
    const overviewButton = event.target.closest?.("[data-overview-channel]");
    if (overviewButton) {
      await handleOverviewChannel(runtime, overviewButton);
      return true;
    }

    const addChannelButton = event.target.closest?.("[data-add-channel]");
    if (addChannelButton) {
      handleAddChannel(runtime, addChannelButton);
      return true;
    }

    const accountToggleButton = event.target.closest?.("[data-zalo-account-toggle]");
    if (accountToggleButton) {
      await handleZaloAccountToggle(runtime, accountToggleButton);
      return true;
    }

    return false;
  }

  window.ShopHuyVanChatSettingsChannelActions = { handleChannelActionClick };
})();
