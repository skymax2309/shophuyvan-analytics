(() => {
  const management = window.ShopManagement = window.ShopManagement || {};
  const { api, format, notify } = management;
  let state = null;
  const actions = ['order', 'inventory'];
  const tabs = [['api', 'Kết nối API'], ['sync', 'Đồng bộ'], ['info', 'Thông tin']];
  const esc = (value) => format.escapeHtml(String(value ?? ''));
  const nameOf = (shop) => String(shop?.shop_name || '').trim();
  const canEditApi = () => window.SHV_AUTH?.getStoredUser?.()?.role === 'admin';

  function root() {
    let node = document.getElementById('shop-sync-settings-root');
    if (!node) {
      node = document.createElement('div');
      node.id = 'shop-sync-settings-root';
      document.body.append(node);
    }
    return node;
  }
  function setting(kind) {
    return state?.shop?.sync_settings?.[kind] || { available: false, enabled: false, configured: false, state: 'not_applicable' };
  }
  function current(kind) { return !!state?.draft?.[kind]; }
  function changes() {
    return actions.filter((kind) => setting(kind).available && current(kind) !== state.original[kind]);
  }
  function safeConnectUrl(raw) {
    try {
      const url = new URL(String(raw || ''), window.location.origin);
      return url.protocol === 'https:' ? url.href : '';
    } catch { return ''; }
  }
  function connect() {
    const url = safeConnectUrl(state.shop.connect_url || state.shop.shop_connect_url);
    if (!url) return "<span class='sm-sync-drawer-intro'>Chưa có đường dẫn kết nối. Hãy lưu App và tải lại danh sách shop.</span>";
    return "<a class='sm-button sm-button--primary' href='" + esc(url) + "'>Kết nối / Gia hạn API</a>";
  }
  function syncSwitch(kind, label, detail) {
    const row = setting(kind);
    const enabled = current(kind);
    return "<section class='sm-sync-toggle-card " + (!row.available ? 'is-unavailable' : '') + "'><div><strong>" + label +
      "</strong><span>" + detail + "</span>" + (!row.available ? '<em>Không áp dụng cho shop này</em>' : '') +
      "</div><button type='button' class='sm-toggle " + (enabled ? 'is-on' : '') + "' role='switch' aria-checked='" +
      enabled + "' aria-label='" + label + "' data-sm-sync-action='toggle' data-kind='" + kind + "' " +
      (!row.available || state.saving ? 'disabled' : '') + "><i></i><b>" + (enabled ? 'Bật' : 'Tắt') + "</b></button></section>";
  }
  function syncPanel() {
    if (state.confirming) {
      return "<div class='sm-sync-confirm-copy'><span>Xác nhận thay đổi</span><strong>Lưu đồng bộ cho " +
        esc(format.shopName(state.shop)) + "</strong><p>Thay đổi sẽ áp dụng từ lịch chạy phù hợp kế tiếp.</p></div>";
    }
    return "<div class='sm-sync-drawer-body'><p class='sm-sync-drawer-intro'>Chỉ thay đổi lịch của shop đang chọn.</p>" +
      syncSwitch('order', 'Đồng bộ đơn hàng', 'Theo lịch chung nếu chưa cấu hình riêng.') +
      syncSwitch('inventory', 'Đồng bộ tồn kho', 'Chạy theo lịch riêng khi bật.') +
      (state.error ? "<p class='sm-sync-error' role='alert'>" + esc(state.error) + "</p>" : '') + "</div>";
  }
  function apiPanel() {
    const shop = state.shop;
    if (shop.platform !== 'shopee') {
      return "<div class='sm-sync-drawer-body'><strong>" + esc(format.shopStatus(shop)) +
        "</strong><p class='sm-sync-drawer-intro'>Chưa có cấu hình Partner Key cho sàn này. Trạng thái lấy từ hệ thống.</p>" +
        "<div class='sm-api-connect'>" + connect() + "</div></div>";
    }
    if (state.apiLoading) return "<div class='sm-sync-drawer-body'><p role='status'>Đang tải cấu hình Shopee...</p></div>";
    const data = state.apiDraft;
    const readonly = !canEditApi();
    const issue = state.apiError ? "<p role='alert' class='sm-sync-error'>" + esc(state.apiError) + "</p><button type='button' class='sm-button sm-button--ghost' data-sm-sync-action='retry-api'>Tải lại cấu hình API</button>" : '';
    return "<div class='sm-sync-drawer-body sm-api-drawer-body'><p class='sm-sync-drawer-intro'>Cấu hình riêng cho <strong>" +
      esc(format.shopName(shop)) + "</strong>. Key đã lưu không bao giờ được hiển thị lại.</p>" +
      "<p class='sm-api-status' role='status'>" + (state.apiConfig?.has_partner_key ? 'Đã lưu Partner Key (được ẩn)' : 'Chưa lưu Partner Key') + "</p>" +
      (readonly ? "<p class='sm-sync-drawer-intro' role='status'>Chỉ tài khoản Admin được thay đổi Partner ID và Partner Key. Bạn vẫn có thể xem trạng thái kết nối.</p>" : '') +
      "<label class='sm-api-field'><span>Live Partner ID</span><input type='text' autocomplete='off' data-sm-api-field='partnerId' value='" + esc(data.partnerId) +
      "' placeholder='Nhập Partner ID' " + (state.apiSaving || readonly ? 'disabled' : '') + "></label>" +
      "<label class='sm-api-field'><span>Live Partner Key mới</span><input type='password' autocomplete='new-password' data-sm-api-field='partnerKey' placeholder='Để trống nếu giữ key đã lưu' " +
      (state.apiSaving || readonly ? 'disabled' : '') + "></label>" +
      "<label class='sm-api-field'><span>Ngày reset Partner Key</span><input type='date' data-sm-api-field='resetOn' value='" + esc(data.resetOn) +
      "' " + (state.apiSaving || readonly ? 'disabled' : '') +
      "><small>Chỉ nhập khi đổi key thật. Hệ thống không tự đoán ngày hết hạn.</small></label>" +
      "<label class='sm-api-field'><span>Callback URL</span><input type='url' autocomplete='off' data-sm-api-field='redirect' value='" + esc(data.redirect) +
      "' placeholder='Mặc định của hệ thống nếu để trống' " + (state.apiSaving || readonly ? 'disabled' : '') + "></label>" +
      issue + "<div class='sm-api-connect'>" + connect() + "</div></div>";
  }
  function infoPanel() {
    const shop = state.shop;
    const fields = [
      ['Tên shop', format.shopName(shop)], ['Sàn', format.platformLabel(shop.platform)],
      ['Trạng thái', format.shopStatus(shop)], ['Mã shop', shop.shop_id || shop.api_shop_id || shop.shop_name || 'Chưa có']
    ];
    return "<div class='sm-sync-drawer-body'><p class='sm-sync-drawer-intro'>Thông tin của shop đang chọn (chỉ xem).</p><dl class='sm-api-info'>" +
      fields.map(([title, value]) => "<div><dt>" + esc(title) + "</dt><dd>" + esc(value) + "</dd></div>").join('') + "</dl></div>";
  }
  function render() {
    const node = root();
    if (!state) return node.replaceChildren();
    const busy = state.saving || state.apiSaving;
    const tab = state.confirming ? 'sync' : state.tab;
    const navigation = "<nav class='sm-api-tabs' role='tablist' aria-label='Nhóm cấu hình shop'>" +
      tabs.map(([kind, label]) => "<button type='button' role='tab' aria-selected='" + (tab === kind) + "' class='" +
        (tab === kind ? 'is-active' : '') + "' data-sm-sync-action='tab' data-tab='" + kind + "' " + (busy ? 'disabled' : '') + ">" + label + "</button>").join('') + "</nav>";
    let footer;
    if (state.confirming) footer = "<footer class='sm-drawer-footer sm-sync-drawer-footer'><button class='sm-button sm-button--ghost' data-sm-sync-action='cancel-confirm'>Quay lại</button><button class='sm-button sm-button--primary' data-sm-sync-action='save'>Xác nhận lưu</button></footer>";
    else if (tab === 'api' && state.shop.platform === 'shopee')
      footer = "<footer class='sm-drawer-footer sm-sync-drawer-footer'><button class='sm-button sm-button--ghost' data-sm-sync-action='close'>Đóng</button><button class='sm-button sm-button--primary' data-sm-sync-action='save-api' " +
        (busy || state.apiLoading || state.apiError || !state.apiDraft.partnerId || !canEditApi() ? 'disabled' : '') + ">" + (state.apiSaving ? 'Đang lưu...' : 'Lưu cấu hình API') + "</button></footer>";
    else if (tab === 'sync')
      footer = "<footer class='sm-drawer-footer sm-sync-drawer-footer'><button class='sm-button sm-button--ghost' data-sm-sync-action='close'>Đóng</button><button class='sm-button sm-button--primary' data-sm-sync-action='review' " +
        (changes().length && !busy ? '' : 'disabled') + ">Lưu thay đổi đồng bộ</button></footer>";
    else footer = "<footer class='sm-drawer-footer sm-sync-drawer-footer'><button class='sm-button sm-button--ghost' data-sm-sync-action='close'>Đóng</button></footer>";
    node.innerHTML = "<div class='sm-drawer-backdrop sm-sync-drawer-backdrop' data-sm-sync-action='close'></div><aside class='sm-drawer sm-sync-drawer' role='dialog' aria-modal='true' aria-label='Cấu hình shop'>" +
      "<header class='sm-drawer-head'><div><span>Cấu hình shop</span><strong>" + esc(format.shopName(state.shop)) + "</strong><small>" +
      esc(format.platformLabel(state.shop.platform)) + " · " + esc(format.shopStatus(state.shop)) +
      "</small></div><button type='button' data-sm-sync-action='close' aria-label='Đóng' " + (busy ? 'disabled' : '') +
      ">×</button></header>" + navigation + (tab === 'api' ? apiPanel() : tab === 'sync' ? syncPanel() : infoPanel()) + footer + "</aside>";
  }
  function close() {
    if (state?.saving || state?.apiSaving) return;
    if (state) state.apiDraft.partnerKey = '';
    state = null;
    render();
  }
  async function loadApi() {
    const current = state;
    if (!current || current.shop.platform !== 'shopee') return;
    const shopName = nameOf(current.shop);
    if (!shopName) {
      current.apiError = 'Thiếu định danh gốc của shop; không thể sửa API.';
      current.apiLoading = false;
      render();
      return;
    }
    try {
      const configs = await api.getShopeeAppConfigs();
      if (state !== current) return;
      const found = configs.filter((item) => item.shop_name === shopName || item.user_name === shopName);
      if (found.length > 1) throw new Error('Định danh shop bị trùng; không thể sửa API an toàn.');
      current.apiConfig = found[0] || null;
      current.apiDraft = {
        partnerId: String(found[0]?.api_partner_id || ''),
        partnerKey: '', resetOn: '', redirect: String(found[0]?.api_redirect_url || '')
      };
      current.apiError = '';
    } catch (error) {
      if (state === current) current.apiError = error?.message || 'Không thể tải cấu hình API.';
    } finally {
      if (state === current) {
        current.apiLoading = false;
        render();
      }
    }
  }
  async function saveApi() {
    const current = state;
    if (!current || current.apiSaving || current.apiLoading || current.apiError || current.shop.platform !== 'shopee' || !canEditApi()) return;
    const shopName = nameOf(current.shop);
    const draft = current.apiDraft;
    const partnerId = draft.partnerId.trim();
    if (!shopName || !partnerId) current.apiError = 'Thiếu định danh shop hoặc Partner ID.';
    else if (draft.resetOn && !draft.partnerKey) current.apiError = 'Ngày reset phải đi cùng Partner Key mới.';
    else if (current.apiConfig?.api_partner_id && current.apiConfig.api_partner_id !== partnerId && !draft.partnerKey)
      current.apiError = 'Đổi Partner ID phải nhập Partner Key mới.';
    if (current.apiError) return render();
    current.apiSaving = true;
    render();
    try {
      await api.saveShopeeAppConfig({
        shopName, partnerId, partnerKey: draft.partnerKey,
        resetOn: draft.resetOn, redirect: draft.redirect.trim()
      });
      if (state !== current) return;
      current.apiDraft.partnerKey = '';
      current.apiDraft.resetOn = '';
      current.apiSaving = false;
      current.apiLoading = true;
      render();
      await current.onSaved?.();
      await loadApi();
      notify('Đã lưu cấu hình API cho shop. Kiểm tra trạng thái trước khi kết nối.');
    } catch (error) {
      if (state !== current) return;
      current.apiDraft.partnerKey = '';
      current.apiSaving = false;
      current.apiError = error?.message || 'Không lưu được cấu hình API.';
      render();
    }
  }
  async function save() {
    const current = state;
    if (!current || current.saving || !changes().length) return;
    current.saving = true;
    current.error = '';
    render();
    try {
      const changed = changes();
      const payload = await api.saveShopSyncSettings({
        platform: current.shop.platform,
        shopId: current.shop.shop_id || current.shop.api_shop_id || current.shop.shop_name,
        changes: {
          ...(changed.includes('order') ? { order_enabled: current.draft.order } : {}),
          ...(changed.includes('inventory') ? { inventory_enabled: current.draft.inventory } : {})
        }
      });
      if (state !== current) return;
      const callback = current.onSaved;
      state = null;
      render();
      notify(payload.message || 'Đã lưu cấu hình đồng bộ.');
      await callback?.();
    } catch (error) {
      if (state !== current) return;
      current.error = error?.message || 'Không lưu được cấu hình đồng bộ.';
      current.saving = false;
      current.confirming = false;
      render();
    }
  }
  document.addEventListener('input', (event) => {
    const field = event.target?.dataset?.smApiField;
    if (!state || !field || state.apiLoading || state.apiSaving) return;
    if (!['partnerId', 'partnerKey', 'resetOn', 'redirect'].includes(field)) return;
    state.apiDraft[field] = event.target.value;
    if (state.apiError) {
      state.apiError = '';
      root().querySelector('.sm-sync-error')?.remove();
      const saveButton = root().querySelector('[data-sm-sync-action="save-api"]');
      if (saveButton) saveButton.disabled = !state.apiDraft.partnerId;
    }
  });
  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-sm-sync-action]');
    if (!target || !state) return;
    const action = target.dataset.smSyncAction;
    if (action === 'close') return close();
    if (action === 'tab') {
      if (state.saving || state.apiSaving) return;
      if (state.tab === 'api') state.apiDraft.partnerKey = '';
      state.tab = tabs.some(([key]) => key === target.dataset.tab) ? target.dataset.tab : 'info';
      state.confirming = false;
      render();
    } else if (action === 'retry-api') { state.apiLoading = true; state.apiError = ''; render(); loadApi(); }
    else if (action === 'save-api') saveApi();
    else if (action === 'toggle') {
      const kind = target.dataset.kind;
      if (setting(kind).available && !state.saving) {
        state.draft[kind] = !current(kind);
        state.confirming = false;
        render();
      }
    } else if (action === 'review' && changes().length) {
      state.confirming = true;
      render();
    } else if (action === 'cancel-confirm') {
      state.confirming = false;
      render();
    } else if (action === 'save') save();
  });
  management.SyncSettings = {
    open(shop, onSaved) {
      const order = !!shop?.sync_settings?.order?.enabled;
      const inventory = !!shop?.sync_settings?.inventory?.enabled;
      state = {
        shop, onSaved, original: { order, inventory }, draft: { order, inventory },
        tab: shop.platform === 'shopee' ? 'api' : 'sync', confirming: false, saving: false, error: '',
        apiConfig: null, apiLoading: shop.platform === 'shopee', apiSaving: false, apiError: '',
        apiDraft: { partnerId: '', partnerKey: '', redirect: '', resetOn: '' }
      };
      render();
      if (shop.platform === 'shopee') loadApi();
    }
  };
})();