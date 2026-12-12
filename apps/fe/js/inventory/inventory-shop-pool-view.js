/**
 * Shop-to-stock-pool assignment view. Rendering only; assignment mutations remain in warehouse inventory controller.
 */
(function (window) {
  'use strict';

  function createShopPoolView(deps) {
    const { state, el, toFiniteNumber, escapeHtml, formatNum, msgBox } = deps;
    function renderShopPoolBadges(assignmentsMap, poolsList) {
      if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
      const poolNameMap = new Map((poolsList || []).map(p => [p.id, p.name]));
      const slots = document.querySelectorAll('.shv-shop-pool-badge-slot[data-pool-channel][data-pool-shopid]');
      slots.forEach(slot => {
        const ch = slot.getAttribute('data-pool-channel') || '';
        const sid = slot.getAttribute('data-pool-shopid') || '';
        const key = `${ch}::${sid}`;
        const rec = assignmentsMap[key];
        if (!rec) return;
        if (rec.error) {
          slot.textContent = 'Kho: Chưa đọc được';
          slot.style.color = '#b91c1c';
          return;
        }
        const asg = rec.assignment;
        if (asg && asg.poolId) {
          const nm = poolNameMap.get(asg.poolId) || asg.poolId;
          slot.textContent = `Kho: ${nm}`;
          slot.style.color = '#3730a3';
        } else {
          slot.textContent = 'Kho: Kho chung';
          slot.style.color = '#475569';
        }
      });
    }

    function renderShopPoolCard() {
      if (typeof document === 'undefined') return;
      const shopView = el('view-shop-list');
      if (!shopView) return;
      let card = el('shv-shop-pool-assignment-card');
      if (!card) {
        card = document.createElement('div');
        card.id = 'shv-shop-pool-assignment-card';
        card.className = 'r35-card r35-shop-pool-card';
        shopView.appendChild(card);
      }
      const sp = state.shopPools;
      const poolMap = new Map((sp.pools || []).map(p => [p.id, p.name]));
      const rowsHtml = sp.loading && (!sp.shops || sp.shops.length === 0)
        ? '<div class="r35-sub">Đang tải cấu hình kho sử dụng (Nháp) cho các gian hàng...</div>'
        : (sp.shops || []).length === 0
          ? '<div class="r35-sub">Chưa có gian hàng nào để gán kho sử dụng.</div>'
          : sp.shops.map(s => {
              const ch = String(s.channel || '').trim();
              const sid = String(s.shop_id || s.shopId || '').trim();
              if (!ch || !sid) return '';
              const key = `${ch}::${sid}`;
              const rec = sp.assignments[key] || {};
              const savedPoolId = rec.assignment && rec.assignment.poolId ? rec.assignment.poolId : '';
              const savedVer = rec.assignment ? toFiniteNumber(rec.assignment.version, 0) : 0;
              const draftPoolId = sp.draftSelections[key] !== undefined ? sp.draftSelections[key] : savedPoolId;
              const isDirty = draftPoolId !== savedPoolId;
              const poolOptions = [`<option value="" ${!draftPoolId ? 'selected' : ''}>Kho chung (chưa phân bổ)</option>`]
                .concat((sp.pools || []).map(p => `<option value="${escapeHtml(p.id)}" ${draftPoolId === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`)).join('');
              const savedName = savedPoolId ? poolMap.get(savedPoolId) || savedPoolId : 'Kho chung (chưa phân bổ)';
              const targetName = draftPoolId ? poolMap.get(draftPoolId) || draftPoolId : 'Kho chung (chưa phân bổ)';
              const isSaving = sp.savingKey === key;
              return `<div class="r35-shop-pool-row" data-shop-pool-key="${escapeHtml(key)}">
  <div style="min-width:200px;"><div style="font-weight:700;color:#0f172a;font-size:13px;">[${escapeHtml(ch.toUpperCase())}] ${escapeHtml(s.shop_name || s.name || sid)}</div><div class="r35-muted">Shop ID: <code>${escapeHtml(sid)}</code> · Hiện tại: <strong>${escapeHtml(savedName)}</strong> (v${formatNum(savedVer)})</div>${msgBox('', 'r35-msg-err', '', rec.error)}</div>
  <div class="r35-flex-wrap"><label class="r35-label">Kho sử dụng (Nháp):</label><select class="r35-select shv-shop-pool-select" style="min-height:36px;" data-channel="${escapeHtml(ch)}" data-shopid="${escapeHtml(sid)}" onchange="OmiHubInventory.stageShopPoolChange(this.getAttribute('data-channel'),this.getAttribute('data-shopid'),this.value)">${poolOptions}</select></div>
  ${isDirty ? `<div class="shv-shop-pool-confirm-bar r35-banner-warn r35-flex-between" style="width:100%;margin-bottom:0;"><span><strong>Cảnh báo:</strong> Đổi kho sang <strong>${escapeHtml(targetName)}</strong> (Nháp) không làm thay đổi lịch sử đơn hàng cũ.</span><span class="r35-flex-wrap"><button type="button" class="r35-btn r35-btn-sm r35-btn-primary" ${isSaving ? 'disabled' : ''} data-channel="${escapeHtml(ch)}" data-shopid="${escapeHtml(sid)}" onclick="OmiHubInventory.confirmShopPoolAssignment(this.getAttribute('data-channel'),this.getAttribute('data-shopid'))">${isSaving ? 'Đang lưu...' : 'Xác nhận gán kho'}</button><button type="button" class="r35-btn r35-btn-sm" data-channel="${escapeHtml(ch)}" data-shopid="${escapeHtml(sid)}" onclick="OmiHubInventory.cancelShopPoolChange(this.getAttribute('data-channel'),this.getAttribute('data-shopid'))">Hủy</button></span></div>` : ''}
  </div>`;
            }).join('');
      card.innerHTML = `<div class="r35-header-bar" style="margin-bottom:8px;"><div><strong style="font-size:14.5px;color:#0f172a;">Gán Kho Sử Dụng Theo Gian Hàng (Nháp / DRAFT)</strong><div class="r35-sub">Mỗi gian hàng chọn 1 kho phụ (hoặc dùng Kho chung). Chưa trừ tồn đơn thực tế cho tới khi cutover.</div></div><button type="button" id="shv-btn-refresh-shop-pools" class="r35-btn r35-btn-sm" onclick="OmiHubInventory.ensureShopPoolSection(true)">Tải lại kho shop</button></div>${msgBox('shv-shop-pool-error', 'r35-banner-err', '', sp.globalError)}${msgBox('shv-shop-pool-notice', 'r35-banner-ok', '', sp.globalNotice)}${rowsHtml}`;
      renderShopPoolBadges(sp.assignments, sp.pools);
    }
    return { renderShopPoolBadges, renderShopPoolCard };
  }

  window.OmiHubInventoryShopPoolView = { createShopPoolView };
})(typeof window !== 'undefined' ? window : globalThis);
