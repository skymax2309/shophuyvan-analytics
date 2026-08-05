(() => {
  const management = window.ShopManagement = window.ShopManagement || {};
  const { api, format, notify } = management;
  let state = null;

  function mountRoot() {
    let root = document.getElementById('shop-sync-settings-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'shop-sync-settings-root';
      document.body.append(root);
    }
    return root;
  }

  function setting(action) {
    return state?.shop?.sync_settings?.[action] || { available: false, enabled: false, configured: false, state: 'not_applicable' };
  }

  function value(action) {
    return Boolean(state?.draft?.[action]);
  }

  function originalValue(action) {
    return Boolean(state?.original?.[action]);
  }

  function changedActions() {
    return ['order', 'inventory'].filter((action) => setting(action).available && value(action) !== originalValue(action));
  }

  function displayState(action) {
    const current = setting(action);
    if (!current.available) return 'Không áp dụng';
    if (value(action)) return current.configured ? 'Đang bật · đã cấu hình' : 'Đang bật · theo lịch chung';
    return current.configured ? 'Đang tắt' : 'Chưa bật';
  }

  function configurationSummary() {
    const name = format.escapeHtml(format.shopName(state.shop));
    return `<div class="sm-sync-confirm-copy"><span>Xác nhận thay đổi</span><strong>Lưu lịch đồng bộ cho ${name}</strong><p>Thao tác này thay đổi lịch chạy thực tế từ lần phù hợp kế tiếp.</p><dl><div><dt>Đơn hàng</dt><dd>${format.escapeHtml(displayState('order'))}</dd></div><div><dt>Tồn kho</dt><dd>${format.escapeHtml(displayState('inventory'))}</dd></div></dl></div>`;
  }

  function toggle(action, label, detail) {
    const current = setting(action);
    const enabled = value(action);
    const unavailable = !current.available;
    return `<section class="sm-sync-toggle-card ${unavailable ? 'is-unavailable' : ''}"><div><strong>${label}</strong><span>${detail}</span>${unavailable ? '<em>Không áp dụng cho shop này</em>' : ''}</div><button type="button" class="sm-toggle ${enabled ? 'is-on' : ''}" role="switch" aria-checked="${enabled}" aria-label="${label}" data-sm-sync-action="toggle" data-sync-kind="${action}" ${unavailable || state.saving ? 'disabled' : ''}><i></i><b>${enabled ? 'Bật' : 'Tắt'}</b></button></section>`;
  }

  function render() {
    const root = mountRoot();
    if (!state) {
      root.replaceChildren();
      return;
    }
    const changed = changedActions();
    const dialog = state.confirming ? configurationSummary() : `<div class="sm-sync-drawer-body"><p class="sm-sync-drawer-intro">Bật hoặc tắt theo từng shop. Trạng thái chỉ thay đổi sau khi bạn xác nhận lưu.</p>${toggle('order', 'Đồng bộ đơn hàng', 'Hiện đang chạy theo lịch chung 5 phút/lần. Lưu tại đây sẽ đặt cấu hình riêng cho shop này.')}${toggle('inventory', 'Đồng bộ tồn kho', 'Chưa có lịch tồn kho mặc định. Khi bật, hệ thống sẽ đồng bộ snapshot sản phẩm và tồn theo lịch.')}${state.error ? `<p class="sm-sync-error" role="alert">${format.escapeHtml(state.error)}</p>` : ''}</div>`;
    const footer = state.confirming
      ? `<footer class="sm-drawer-footer sm-sync-drawer-footer"><button type="button" class="sm-button sm-button--ghost" data-sm-sync-action="cancel-confirm" ${state.saving ? 'disabled' : ''}>Quay lại</button><button type="button" class="sm-button sm-button--primary" data-sm-sync-action="save" ${state.saving ? 'disabled' : ''}>${state.saving ? 'Đang lưu...' : 'Xác nhận lưu'}</button></footer>`
      : `<footer class="sm-drawer-footer sm-sync-drawer-footer"><button type="button" class="sm-button sm-button--ghost" data-sm-sync-action="close" ${state.saving ? 'disabled' : ''}>Hủy</button><button type="button" class="sm-button sm-button--primary" data-sm-sync-action="review" ${changed.length && !state.saving ? '' : 'disabled'}>Lưu thay đổi lịch đồng bộ</button></footer>`;
    root.innerHTML = `<div class="sm-drawer-backdrop sm-sync-drawer-backdrop" data-sm-sync-action="close"></div><aside class="sm-drawer sm-sync-drawer" role="dialog" aria-modal="true" aria-label="Cấu hình đồng bộ"><header class="sm-drawer-head"><div><span>Cấu hình đồng bộ</span><strong>${format.escapeHtml(format.shopName(state.shop))}</strong><small>${format.escapeHtml(format.platformLabel(state.shop.platform))} · ${format.escapeHtml(format.shopStatus(state.shop))}</small></div><button type="button" data-sm-sync-action="close" aria-label="Đóng" ${state.saving ? 'disabled' : ''}>×</button></header>${dialog}${footer}</aside>`;
  }

  function close() {
    if (state?.saving) return;
    state = null;
    render();
  }

  async function save() {
    if (!state || state.saving) return;
    const changed = changedActions();
    if (!changed.length) return close();
    state.saving = true;
    state.error = '';
    render();
    try {
      const payload = await api.saveShopSyncSettings({
        platform: state.shop.platform,
        shopId: state.shop.shop_id || state.shop.api_shop_id || state.shop.shop_name,
        changes: {
          ...(changed.includes('order') ? { order_enabled: value('order') } : {}),
          ...(changed.includes('inventory') ? { inventory_enabled: value('inventory') } : {})
        }
      });
      const callback = state.onSaved;
      state = null;
      render();
      notify(payload.message || 'Đã lưu cấu hình đồng bộ.');
      await callback?.();
    } catch (error) {
      state.saving = false;
      state.error = error?.message || 'Không thể lưu cấu hình đồng bộ.';
      state.confirming = false;
      render();
    }
  }

  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-sm-sync-action]');
    if (!target || !state) return;
    const action = target.dataset.smSyncAction;
    if (action === 'close') return close();
    if (action === 'toggle') {
      const kind = target.dataset.syncKind;
      if (setting(kind).available && !state.saving) {
        state.draft[kind] = !value(kind);
        state.confirming = false;
        state.error = '';
        render();
      }
    } else if (action === 'review' && changedActions().length) {
      state.confirming = true;
      state.error = '';
      render();
    } else if (action === 'cancel-confirm') {
      state.confirming = false;
      render();
    } else if (action === 'save') {
      save();
    }
  });

  management.SyncSettings = {
    open(shop, onSaved) {
      const order = Boolean(shop?.sync_settings?.order?.enabled);
      const inventory = Boolean(shop?.sync_settings?.inventory?.enabled);
      state = {
        shop,
        original: { order, inventory },
        draft: { order, inventory },
        confirming: false,
        saving: false,
        error: '',
        onSaved
      };
      render();
    }
  };
})();
