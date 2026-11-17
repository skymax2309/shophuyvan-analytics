/* ShopHuyVan R13: UI-only recalculation status. No polling, storage, API calls or fake progress. */
(function (root) {
  'use strict';

  const labels = {
    idle: ['Chưa có tác vụ', 'Sẵn sàng'],
    requesting: ['Đang gửi yêu cầu', 'Đang gửi'],
    accepted: ['Đã tiếp nhận yêu cầu', 'Chưa hoàn tất'],
    running: ['Đang tính lại lợi nhuận', 'Đang xử lý'],
    completed: ['Server xác nhận đã tính lại', 'Đã hoàn tất'],
    partial: ['Đã lưu sản phẩm, chưa tính lại xong', 'Chưa hoàn tất'],
    conflict: ['Dữ liệu đã thay đổi', 'Cần đối chiếu'],
    error: ['Không thể xác nhận tính lại', 'Có lỗi']
  };

  function textNode(tag, className, value) {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = String(value ?? '');
    return element;
  }

  function mount(context) {
    if (context !== 'dashboard' && context !== 'oms') return null;
    const id = 'shv-recalc-status-' + context;
    let panel = document.getElementById(id);
    if (panel) return panel;
    const header = document.querySelector(
      context === 'dashboard' ? '.profit-dashboard-header' : '.oms-workspace-header'
    );
    if (!header) return null;
    panel = document.createElement('section');
    panel.id = id;
    panel.className = 'shv-recalc-panel';
    panel.setAttribute('aria-live', 'polite');
    panel.setAttribute('aria-label', 'Trạng thái tính lại giá vốn');
    header.insertAdjacentElement('afterend', panel);
    return panel;
  }

  function update(options) {
    const data = options || {};
    const context = data.context === 'oms' ? 'oms' : 'dashboard';
    const state = Object.hasOwn(labels, data.state) ? data.state : 'idle';
    const panel = mount(context);
    if (!panel) return state;
    panel.dataset.recalcState = state;
    const header = document.createElement('div');
    header.className = 'shv-recalc-head';
    const info = document.createElement('div');
    info.append(
      textNode('span', 'shv-recalc-eyebrow', 'TÍNH LẠI GIÁ VỐN · ' + (context === 'oms' ? 'OMS' : 'DASHBOARD')),
      textNode('strong', 'shv-recalc-heading', labels[state][0])
    );
    const pill = textNode('span', 'shv-recalc-pill', labels[state][1]);
    header.append(info, pill);
    panel.replaceChildren(header);

    let message = data.message;
    if (!message) {
      if (state === 'idle') message = 'Chưa có yêu cầu tính lại mới trên màn hình này.';
      if (state === 'requesting') message = 'Đang gửi yêu cầu. Chưa có xác nhận đã xử lý.';
      if (state === 'accepted') message = 'Máy chủ đã tiếp nhận; chưa có xác nhận hoàn tất và chưa có tiến độ kiểm chứng.';
      if (state === 'running') message = 'Job đang chạy. Chỉ hiện số đơn đã xử lý khi máy chủ trả tiến độ thật.';
      if (state === 'completed') message = 'Máy chủ đã xác nhận kết quả của lần tính lại.';
      if (state === 'partial') message = 'Giá vốn sản phẩm đã lưu, nhưng chưa xác nhận tính lại lợi nhuận thành công.';
      if (state === 'conflict') message = 'Cần đối chiếu dữ liệu nguồn trước khi tiếp tục; không tự ghi đè.';
      if (state === 'error') message = 'Yêu cầu chưa thành công. Không cập nhật số liệu lợi nhuận như đã hoàn tất.';
    }
    panel.append(textNode('p', 'shv-recalc-message', message));
    if (data.sku) panel.append(textNode('p', 'shv-recalc-meta', 'SKU: ' + String(data.sku).slice(0, 100)));
    if (data.jobId) panel.append(textNode('p', 'shv-recalc-meta', 'Job: ' + String(data.jobId).slice(0, 80)));

    const total = Number(data.total);
    const completed = Number(data.completed);
    if (data.total !== null && data.total !== undefined &&
        data.completed !== null && data.completed !== undefined &&
        Number.isFinite(total) && total > 0 && Number.isFinite(completed) &&
        completed >= 0 && completed <= total) {
      const progress = document.createElement('div');
      progress.className = 'shv-recalc-track';
      progress.setAttribute('role', 'progressbar');
      progress.setAttribute('aria-valuemin', '0');
      progress.setAttribute('aria-valuemax', String(total));
      progress.setAttribute('aria-valuenow', String(completed));
      const fill = document.createElement('span');
      fill.style.width = Math.round(100 * completed / total) + '%';
      progress.append(fill);
      panel.append(progress, textNode('p', 'shv-recalc-meta',
        completed.toLocaleString('vi-VN') + ' / ' + total.toLocaleString('vi-VN') + ' đơn hoàn tất theo server'));
    } else if (state === 'accepted' || state === 'running') {
      panel.append(textNode('p', 'shv-recalc-meta', 'Tiến độ: chưa được máy chủ xác nhận.'));
    }
    return state;
  }

  function isServerConfirmed(response, payload) {
    if (!response || !response.ok || response.status !== 200 || !payload ||
        typeof payload !== 'object' || payload.error) return false;
    const status = String(payload.status || '').toLowerCase();
    if (status === 'ok' || status === 'success') {
      const changed = payload.updated_v2 ?? payload.updated;
      return typeof changed === 'number' && Number.isSafeInteger(changed) && changed >= 0;
    }
    if (status === 'done' || status === 'completed') {
      const total = payload.total;
      const finished = payload.completed;
      return typeof total === 'number' && Number.isSafeInteger(total) &&
        total >= 0 && typeof finished === 'number' &&
        Number.isSafeInteger(finished) && finished === total &&
        payload.pending === 0 && payload.failed === 0 && payload.conflict === 0;
    }
    return false;
  }

  function fromResponse(options) {
    const input = options || {};
    const response = input.response || {};
    const payload = input.payload && typeof input.payload === 'object' ? input.payload : {};
    const raw = String(payload.status || '').toLowerCase();
    let state;
    if (!response.ok) {
      state = response.status === 409 ? 'conflict' : input.productSaved ? 'partial' : 'error';
    } else if (response.status === 202 || ['queued', 'running', 'processing', 'accepted'].includes(raw)) {
      state = raw === 'running' || raw === 'processing' ? 'running' : 'accepted';
    } else if (isServerConfirmed(response, payload)) {
      state = 'completed';
    } else if (payload.error || ['done', 'completed', 'ok', 'success', 'error', 'failed'].includes(raw)) {
      state = input.productSaved ? 'partial' : 'error';
    } else {
      state = 'accepted';
    }
    update({
      context: input.context,
      state,
      sku: input.sku,
      jobId: payload.job_id || payload.jobId,
      total: payload.total ?? null,
      completed: payload.completed ?? null,
      message: input.message
    });
    return state;
  }

  root.ShvRecalcStatus = Object.freeze({ mount, update, fromResponse, isServerConfirmed });
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      if (document.querySelector('.profit-dashboard-header')) update({ context: 'dashboard', state: 'idle' });
      if (document.querySelector('.oms-workspace-header')) update({ context: 'oms', state: 'idle' });
    }, { once: true });
  } else {
    if (document.querySelector('.profit-dashboard-header')) update({ context: 'dashboard', state: 'idle' });
    if (document.querySelector('.oms-workspace-header')) update({ context: 'oms', state: 'idle' });
  }
})(window);
