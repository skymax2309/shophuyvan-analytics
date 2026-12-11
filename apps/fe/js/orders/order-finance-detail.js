/** OmiHub order finance detail UI; loaded before order-fulfillment.js. */
(function (window) {
  'use strict';

  const orderFinanceCache = new Map();

  function escapeHtml(str) {
    if (typeof str !== 'string') return String(str || '');
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function getApiRequester() {
    return window.apiRequest || (window.omihubLiveApi && window.omihubLiveApi.request) || null;
  }

  function formatFinanceSignedVnd(val) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
    const n = Number(val);
    if (n === 0) return '0 ₫';
    if (n > 0) return '+' + n.toLocaleString('vi-VN') + ' ₫';
    return '-' + Math.abs(n).toLocaleString('vi-VN') + ' ₫';
  }

  function formatFinanceVnd(val) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
    return Number(val).toLocaleString('vi-VN') + ' ₫';
  }

  function getOrderFinanceCacheKey(orderSn, shopId, channel) {
    const ch = String(channel || '').trim().toLowerCase();
    const sid = String(shopId || '').trim();
    const sn = String(orderSn || '').trim();
    return `${ch}:${sid}:${sn}`;
  }

  function renderOrderDetailFinanceCard(order) {
    if (!order) return '';
    const orderSn = String(order.order_sn || order.id || '');
    const shopId = String(order.shop_id || order.shopId || '');
    const channel = String(order.channel || order.channelId || '').trim().toLowerCase();

    return `
      <div class="order-detail-timeline-card order-detail-finance-card" id="finance-card-${escapeHtml(orderSn)}" style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; margin-bottom:12px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow:hidden; padding:0;">
        <div data-fin-action="toggle" data-order-sn="${escapeHtml(orderSn)}" data-shop-id="${escapeHtml(shopId)}" data-channel="${escapeHtml(channel)}" style="background:#f8fafc; border-bottom:1px solid #e2e8f0; padding:10px 12px; display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; cursor:pointer;">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; min-width:0; flex:1 1 auto;">
            <span style="font-size:15px; flex-shrink:0;"></span>
            <strong style="font-size:13px; color:#0f172a; word-break:break-word;">Tài chính đơn hàng</strong>
            <span class="r35-badge r35-badge-info" style="font-size:10px; white-space:nowrap;">Dữ liệu đồng bộ</span>
          </div>
          <button type="button" class="btn btn-sm btn-outline" id="btn-toggle-finance-${escapeHtml(orderSn)}" data-fin-action="toggle" data-order-sn="${escapeHtml(orderSn)}" data-shop-id="${escapeHtml(shopId)}" data-channel="${escapeHtml(channel)}" style="font-size:11px; padding:2px 8px; flex-shrink:0;">
            Xem chi tiết tài chính ▾
          </button>
        </div>
        <div id="finance-panel-content-${escapeHtml(orderSn)}" style="display:none; padding:10px 12px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow-x:hidden;">
          <div style="text-align:center; padding:16px; color:#64748b; font-size:12px;">
            ${channel
              ? `<button type="button" class="btn btn-sm btn-primary" data-fin-action="load" data-order-sn="${escapeHtml(orderSn)}" data-shop-id="${escapeHtml(shopId)}" data-channel="${escapeHtml(channel)}">
              Tải đối soát tài chính
            </button>`
              : `<span style="color:#b91c1c;">Thiếu dữ liệu kênh sàn (channel) của đơn hàng để tải đối soát hệ thống.</span>`}
          </div>
        </div>
      </div>
    `;
  }

  async function toggleOrderFinancePanel(orderSn, shopId, channel) {
    const content = document.getElementById(`finance-panel-content-${orderSn}`);
    const btn = document.getElementById(`btn-toggle-finance-${orderSn}`);
    if (!content) return;
    if (content.style.display === 'none' || !content.style.display) {
      content.style.display = 'block';
      if (btn) btn.innerText = 'Thu gọn ▲';
      const cacheKey = getOrderFinanceCacheKey(orderSn, shopId, channel);
      if (!orderFinanceCache.has(cacheKey)) {
        if (!String(channel || '').trim()) {
          content.innerHTML = `<div style="padding:12px; color:#b91c1c; font-size:12px;">Thiếu dữ liệu kênh sàn (channel) của đơn hàng để tải đối soát hệ thống.</div>`;
          return;
        }
        await loadOrderFinanceDetail(orderSn, shopId, channel);
      } else {
        renderOrderFinanceContent(orderSn, shopId, channel, orderFinanceCache.get(cacheKey), content);
      }
    } else {
      content.style.display = 'none';
      if (btn) btn.innerText = 'Xem chi tiết tài chính ▾';
    }
  }

  async function loadOrderFinanceDetail(orderSn, shopId, channel, beforeRevision) {
    const content = document.getElementById(`finance-panel-content-${orderSn}`);
    if (!content) return;
    const ch = String(channel || '').trim().toLowerCase();
    const cacheKey = getOrderFinanceCacheKey(orderSn, shopId, ch);
    const prevCached = beforeRevision ? orderFinanceCache.get(cacheKey) : null;
    if (!prevCached) {
      content.innerHTML = '<div style="text-align:center; padding:16px; color:#64748b; font-size:12px;">Đang đọc dữ liệu đối soát tài chính...</div>';
    }

    const requester = getApiRequester();
    const params = [
      `channel=${encodeURIComponent(ch)}`,
      `shopId=${encodeURIComponent(shopId)}`,
      `orderSn=${encodeURIComponent(orderSn)}`
    ];
    if (beforeRevision) params.push(`beforeRevision=${encodeURIComponent(beforeRevision)}`);
    const url = `/api/v1/analytics/order-finance-detail?${params.join('&')}`;

    try {
      let res;
      if (requester) {
        res = await requester('GET', url);
      } else {
        const base = window.__OMIHUB_API_BASE__ || '';
        const token = (typeof window.localStorage !== 'undefined' && (window.localStorage.getItem('omihub_staff_token') || window.localStorage.getItem('shv_admin_token'))) || '';
        const fetchRes = await fetch(`${base}${url}`, {
          headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }
        });
        const json = await fetchRes.json().catch(() => null);
        res = { ok: fetchRes.ok, status: fetchRes.status, json };
      }

      if (res && res.ok && res.json && res.json.data) {
        const incoming = res.json.data;
        let merged = incoming;
        if (beforeRevision && prevCached) {
          const prevEvents = Array.isArray(prevCached.events) ? prevCached.events : [];
          const newEvents = Array.isArray(incoming.events) ? incoming.events : [];
          const seenKeys = new Set(prevEvents.map(ev => `${ev.revision}:${ev.sourceEventId || ''}`));
          const appended = newEvents.filter(ev => !seenKeys.has(`${ev.revision}:${ev.sourceEventId || ''}`));
          merged = {
            ...prevCached,
            events: [...prevEvents, ...appended],
            nextBeforeRevision: incoming.nextBeforeRevision ?? null,
          };
        }
        orderFinanceCache.set(cacheKey, merged);
        renderOrderFinanceContent(orderSn, shopId, ch, merged, content);
      } else if (res && res.status === 403) {
        content.innerHTML = `
          <div style="background:#fffbeb; border:1px solid #fef3c7; border-radius:6px; padding:12px 14px; font-size:12.5px; color:#92400e;">
            Chi tiết đối soát tài chính yêu cầu quyền Quản trị viên (ADMIN).
          </div>
        `;
      } else if (res && res.status === 404) {
        content.innerHTML = `
          <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:12px 14px; font-size:12.5px; color:#64748b;">
            Chưa có bản ghi đối soát tài chính sàn cho đơn hàng #${escapeHtml(orderSn)}.
          </div>
        `;
      } else if (res && res.status === 503) {
        content.innerHTML = `
          <div style="background:#fee2e2; border:1px solid #fca5a5; border-radius:6px; padding:12px 14px; font-size:12.5px; color:#991b1b;">
            Dữ liệu đối soát tài chính tạm thời chưa khả dụng cho đơn này.
          </div>
        `;
      } else {
        const errMsg = (res && res.json && res.json.error?.message) || `Lỗi HTTP ${res ? res.status : 'mạng'}`;
        content.innerHTML = `
          <div style="background:#fee2e2; border:1px solid #fca5a5; border-radius:6px; padding:12px 14px; font-size:12.5px; color:#991b1b;">
            Không tải được tài chính đơn hàng: ${escapeHtml(errMsg)}
          </div>
        `;
      }
    } catch (err) {
      content.innerHTML = `
        <div style="background:#fee2e2; border:1px solid #fca5a5; border-radius:6px; padding:12px 14px; font-size:12.5px; color:#991b1b;">
          Lỗi kết nối tài chính: ${escapeHtml(err.message || String(err))}
        </div>
      `;
    }
  }

  function switchOrderFinanceTab(orderSn, tabName) {
    const buyerTabBtn = document.getElementById(`btn-fin-tab-buyer-${orderSn}`);
    const settleTabBtn = document.getElementById(`btn-fin-tab-settle-${orderSn}`);
    const buyerSection = document.getElementById(`section-fin-buyer-${orderSn}`);
    const settleSection = document.getElementById(`section-fin-settle-${orderSn}`);

    if (tabName === 'buyer') {
      if (buyerTabBtn) buyerTabBtn.classList.add('active');
      if (settleTabBtn) settleTabBtn.classList.remove('active');
      if (buyerSection) buyerSection.style.display = 'block';
      if (settleSection) settleSection.style.display = 'none';
    } else {
      if (buyerTabBtn) buyerTabBtn.classList.remove('active');
      if (settleTabBtn) settleTabBtn.classList.add('active');
      if (buyerSection) buyerSection.style.display = 'none';
      if (settleSection) settleSection.style.display = 'block';
    }
  }

  function renderOrderFinanceContent(orderSn, shopId, channel, d, container) {
    const buyerObs = d.buyerObservation;
    const estObs = d.estimateObservation;
    const settledDetails = d.details || {};
    const estDetails = d.estimatedDetails || {};
    const isSettled = d.actualIncome !== null && d.actualIncome !== undefined;
    const hasEstDetails = Object.values(estDetails).some((val) => val !== null && val !== undefined);
    const activeDetails = isSettled ? settledDetails : (hasEstDetails ? estDetails : settledDetails);
    const events = Array.isArray(d.events) ? d.events : [];
    const cogsComponents =
      Array.isArray(d.fulfillmentCostSnapshot?.components) && d.fulfillmentCostSnapshot.components.length > 0
        ? d.fulfillmentCostSnapshot.components
        : (Array.isArray(d.catalogCogs?.components) ? d.catalogCogs.components : []);
    const effectiveCogsVal = d.cogsSnapshot ?? d.effectiveCogs ?? d.catalogCogs?.amountVnd ?? null;
    const effectiveOpsVal = d.operatingCosts ?? d.effectiveOperatingCost ?? d.configuredOperatingCost?.totalPerOrderVnd ?? null;
    const effectiveEstProfitVal = d.estimatedProfit ?? d.effectiveEstimatedProfit ?? null;
    const cogsBadge = d.costProvenance === 'FULFILLMENT_COST_EVIDENCE'
      ? { cls: 'r35-badge-verified', style: '', label: '✓ Xuất kho thực tế' }
      : (d.costProvenance === 'RETURN_COST_RECONCILIATION_REQUIRED'
          ? { cls: 'r35-badge-missing', style: '', label: 'Chờ đối soát hoàn vốn' }
          : (effectiveCogsVal !== null
              ? { cls: '', style: 'background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;', label: 'Theo giá vốn SKU' }
              : { cls: 'r35-badge-missing', style: '', label: 'Chưa có giá vốn SKU' }));

    const detailEntries = Object.entries(activeDetails).filter(([, val]) => val !== null && val !== undefined);

    const feeLabels = {
      productDiscount: '% Giảm giá sản phẩm',
      shopVoucher: 'Voucher của shop',
      platformVoucher: 'Voucher sàn trợ giá',
      fixedFee: 'Phí cố định sàn',
      serviceFee: 'Phí dịch vụ sàn',
      paymentFee: 'Phí thanh toán',
      affiliateFee: 'Phí tiếp thị liên kết',
      otherFees: 'Phí khác của sàn',
      totalFees: '∑ Tổng các loại phí sàn',
      vat: 'Thuế GTGT (VAT)',
      pit: 'Thuế TNCN (PIT)',
      taxWithheld: 'Tổng thuế khấu trừ',
      shipping: 'Phí vận chuyển điều chỉnh',
      refund: 'Hoàn tiền / Trả hàng'
    };

    container.innerHTML = `
      <div style="border-bottom:1px solid #e2e8f0; margin-bottom:10px; display:flex; flex-wrap:wrap; gap:6px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
        <button type="button" class="btn btn-sm feature-tab-btn active" id="btn-fin-tab-buyer-${escapeHtml(orderSn)}" data-fin-action="tab" data-order-sn="${escapeHtml(orderSn)}" data-fin-tab="buyer" style="font-size:11.5px; padding:4px 8px; min-width:0;">
          Khách thanh toán
        </button>
        <button type="button" class="btn btn-sm feature-tab-btn" id="btn-fin-tab-settle-${escapeHtml(orderSn)}" data-fin-action="tab" data-order-sn="${escapeHtml(orderSn)}" data-fin-tab="settle" style="font-size:11.5px; padding:4px 8px; min-width:0;">
          Sàn thanh toán & Đối soát
        </button>
      </div>

      <!-- Tab 1: Khách thanh toán -->
      <div id="section-fin-buyer-${escapeHtml(orderSn)}" style="display:block; width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow-x:hidden;">
        <table class="r35-table" style="font-size:11.5px; margin-bottom:10px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; table-layout:fixed;">
          <tbody>
            <tr>
              <td style="width:45%; font-weight:600; overflow-wrap:break-word; word-break:break-word;">Tiền hàng (GMV)</td>
              <td style="font-weight:700; color:#0f172a; overflow-wrap:break-word; word-break:break-word;">${formatFinanceVnd(d.orderGmv)}</td>
            </tr>
            <tr>
              <td style="font-weight:600; overflow-wrap:break-word; word-break:break-word;">Trạng thái đơn</td>
              <td style="overflow-wrap:break-word; word-break:break-word;"><span class="r35-badge" style="background:#e0f2fe;color:#0369a1;">${escapeHtml(d.orderStatus || 'N/A')}</span></td>
            </tr>
            <tr>
              <td style="font-weight:600; overflow-wrap:break-word; word-break:break-word;">Khách thanh toán (từ sàn)</td>
              <td style="font-weight:700; color:#0284c7; overflow-wrap:break-word; word-break:break-word;">
                ${buyerObs ? formatFinanceVnd(buyerObs.amountVnd) : (d.buyerPaid !== null && d.buyerPaid !== undefined ? formatFinanceVnd(d.buyerPaid) : 'Chờ dữ liệu sàn')}
              </td>
            </tr>
            ${buyerObs ? `
              <tr>
                <td style="font-weight:600; overflow-wrap:break-word; word-break:break-word;">Mã tham chiếu thanh toán</td>
                <td style="overflow-wrap:break-word; word-break:break-word;"><code style="word-break:break-all;">${escapeHtml(buyerObs.sourceRef || '—')}</code> (Rev ${buyerObs.revision || 1})</td>
              </tr>
              <tr>
                <td style="font-weight:600; overflow-wrap:break-word; word-break:break-word;">Thời điểm ghi nhận</td>
                <td style="color:#64748b; overflow-wrap:break-word; word-break:break-word;">${buyerObs.observedAt ? new Date(buyerObs.observedAt).toLocaleString('vi-VN') : '—'}</td>
              </tr>
            ` : ''}
          </tbody>
        </table>
      </div>

      <!-- Tab 2: Sàn thanh toán & Đối soát -->
      <div id="section-fin-settle-${escapeHtml(orderSn)}" style="display:none; width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow-x:hidden;">
        <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:10px; margin-bottom:12px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(135px, 1fr)); gap:8px; font-size:11.5px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
            <div style="min-width:0; overflow-wrap:break-word; word-break:break-word; box-sizing:border-box;">
              <div style="color:#64748b; font-size:11px;">Thực nhận sàn (Net Payout)</div>
              <div style="font-size:13px; font-weight:800; color:${d.actualIncome !== null ? '#16a34a' : '#d97706'};">
                ${d.actualIncome !== null ? formatFinanceVnd(d.actualIncome) : 'Chờ nguồn quyết toán'}
              </div>
              <span class="r35-badge ${d.incomeProvenance === 'SOURCE_EVENT' ? 'r35-badge-verified' : 'r35-badge-pending'}" style="font-size:9.5px; margin-top:2px; display:inline-block;">
                ${d.incomeProvenance === 'SOURCE_EVENT' ? '✓ Đã đối soát sàn' : 'Chờ sự kiện nguồn'}
              </span>
            </div>
            <div style="min-width:0; overflow-wrap:break-word; word-break:break-word; box-sizing:border-box;">
              <div style="color:#64748b; font-size:11px;">Ước tính sàn</div>
              <div style="font-size:12.5px; font-weight:700; color:#d97706;">
                ${formatFinanceVnd(d.estimatedIncome)}
              </div>
              ${estObs ? `<div style="font-size:10px; color:#64748b; word-break:break-all;">Ref: ${escapeHtml(estObs.sourceRef || '')}</div>` : ''}
            </div>
            <div style="min-width:0; overflow-wrap:break-word; word-break:break-word; box-sizing:border-box;">
              <div style="color:#64748b; font-size:11px;">Giá vốn hàng bán (COGS)</div>
              <div style="font-size:12.5px; font-weight:700; color:#dc2626;">
                ${formatFinanceVnd(effectiveCogsVal)}
              </div>
              <span class="r35-badge ${cogsBadge.cls}" style="${cogsBadge.style} font-size:9.5px; margin-top:2px; display:inline-block;">
                ${escapeHtml(cogsBadge.label)}
              </span>
            </div>
            <div style="min-width:0; overflow-wrap:break-word; word-break:break-word; box-sizing:border-box;">
              <div style="color:#64748b; font-size:11px;">Chi phí vận hành</div>
              <div style="font-size:12.5px; font-weight:700; color:#475569;">
                ${formatFinanceVnd(effectiveOpsVal)}
              </div>
              ${d.operatingCosts === null && effectiveOpsVal !== null ? '<div style="font-size:10px; color:#64748b;">Cấu hình/đơn</div>' : ''}
            </div>
            <div style="min-width:0; overflow-wrap:break-word; word-break:break-word; box-sizing:border-box;">
              <div style="color:#64748b; font-size:11px;">Lợi nhuận ròng thực</div>
              <div style="font-size:13px; font-weight:800; color:${d.netProfit !== null && d.netProfit >= 0 ? '#16a34a' : '#dc2626'};">
                ${formatFinanceSignedVnd(d.netProfit)}
              </div>
            </div>
            <div style="min-width:0; overflow-wrap:break-word; word-break:break-word; box-sizing:border-box;">
              <div style="color:#64748b; font-size:11px;">Lợi nhuận ước tính</div>
              <div style="font-size:12.5px; font-weight:700; color:${effectiveEstProfitVal !== null && effectiveEstProfitVal < 0 ? '#dc2626' : '#475569'};">
                ${formatFinanceSignedVnd(effectiveEstProfitVal)}
              </div>
            </div>
          </div>
        </div>

        ${cogsComponents && cogsComponents.length > 0 ? `
          <div style="margin-bottom:12px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
            <div style="font-size:11.5px; font-weight:700; color:#475569; margin-bottom:4px;">Thành phần giá vốn SKU:</div>
            <div style="display:flex; flex-wrap:wrap; gap:4px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
              ${cogsComponents.map(c => {
                const skuLabel = c.masterSku || c.sku || 'SKU';
                const qty = Number(c.quantity ?? 1);
                const computedCost = c.lineCostVnd ?? (Number.isFinite(Number(c.unitCostVnd)) ? Number(c.unitCostVnd) * qty : null);
                return `
                <span style="background:#f1f5f9; border:1px solid #cbd5e1; border-radius:4px; padding:2px 6px; font-size:10.5px; word-break:break-all;">
                  <code>${escapeHtml(skuLabel)}</code> x${escapeHtml(qty)}: <strong>${formatFinanceVnd(computedCost)}</strong>
                </span>
              `;
              }).join('')}
            </div>
          </div>
        ` : ''}

        ${detailEntries.length > 0 ? `
          <div style="margin-bottom:12px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow-x:hidden;">
            <div style="font-size:11.5px; font-weight:700; color:#475569; margin-bottom:4px;">${isSettled ? 'Các khoản khấu trừ sàn (14 chỉ số nguồn):' : 'Chi tiết phí & trợ giá ước tính từ sàn (14 chỉ số):'}</div>
            <table class="r35-table" style="font-size:11px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; table-layout:fixed;">
              <tbody>
                ${detailEntries.map(([k, rawV]) => ((v) => `
                  <tr>
                    <td style="color:#334155; width:65%; overflow-wrap:break-word; word-break:break-word;">${escapeHtml(feeLabels[k] || k)}</td>
                    <td style="text-align:right; font-weight:600; color:${v < 0 ? '#dc2626' : (v > 0 ? '#16a34a' : '#475569')}; width:35%; overflow-wrap:break-word; word-break:break-word;">
                      ${formatFinanceSignedVnd(v)}
                    </td>
                  </tr>
                `)(k === 'totalFees' && d.pureTotalFees !== null && d.pureTotalFees !== undefined ? d.pureTotalFees : rawV)).join('')}
              </tbody>
            </table>
          </div>
        ` : ''}

        <!-- Lịch sử sự kiện đối soát bất biến (Events & FeeTree) -->
        <div style="width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow-x:hidden;">
          <div style="font-size:11.5px; font-weight:700; color:#475569; margin-bottom:6px;">Lịch sử sự kiện đối soát (Immutable Revisions):</div>
          ${events.length === 0 ? '<div style="font-size:11px; color:#64748b;">Chưa có sự kiện đối soát nguồn nào.</div>' : `
            <div style="display:flex; flex-direction:column; gap:6px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
              ${events.map(ev => `
                <div style="border:1px solid #e2e8f0; border-radius:6px; padding:6px 10px; background:#fff; font-size:11px; width:100%; max-width:100%; min-width:0; box-sizing:border-box; overflow-x:hidden;">
                  <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:4px; margin-bottom:4px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
                    <div style="min-width:0; overflow-wrap:break-word; word-break:break-word;">
                      <strong style="color:#0f172a;">Revision #${escapeHtml(ev.revision)}: ${escapeHtml(ev.eventKind)}</strong>
                      <span style="color:#64748b; margin-left:4px;">Ref: <code style="word-break:break-all;">${escapeHtml(ev.sourceRef || ev.sourceEventId || '—')}</code></span>
                    </div>
                    <div style="font-weight:800; color:${ev.amountVnd >= 0 ? '#16a34a' : '#dc2626'}; flex-shrink:0;">
                      ${formatFinanceSignedVnd(ev.amountVnd)}
                    </div>
                  </div>
                  <div style="font-size:10px; color:#64748b;">
                    Thời gian: ${ev.occurredAt ? new Date(ev.occurredAt).toLocaleString('vi-VN') : '—'}
                  </div>
                  ${Array.isArray(ev.feeTree) && ev.feeTree.length > 0 ? `
                    <div style="margin-top:4px; padding-top:4px; border-top:1px dashed #e2e8f0; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
                      <div style="font-size:10.5px; font-weight:600; color:#64748b; margin-bottom:2px;">Cây phân cấp phí (FeeTree):</div>
                      <div style="display:flex; flex-direction:column; gap:2px; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
                        ${ev.feeTree.map(node => `
                          <div style="padding-left:${node.parentId ? '12px' : '0'}; color:#475569; font-size:10.5px; overflow-wrap:break-word; word-break:break-word;">
                            ${node.parentId ? '↳ ' : '• '}<strong>${escapeHtml(node.sourceCode)}</strong>: ${formatFinanceSignedVnd(node.amountVnd)}
                          </div>
                        `).join('')}
                      </div>
                    </div>
                  ` : ''}
                </div>
              `).join('')}
            </div>
          `}
          ${d.nextBeforeRevision ? `
            <div style="margin-top:8px; text-align:center; width:100%; max-width:100%; min-width:0; box-sizing:border-box;">
              <button type="button" class="btn btn-sm btn-outline" data-fin-action="load-more" data-order-sn="${escapeHtml(orderSn)}" data-shop-id="${escapeHtml(shopId)}" data-channel="${escapeHtml(channel)}" data-before-revision="${escapeHtml(d.nextBeforeRevision)}" style="font-size:11px; width:100%; max-width:100%; box-sizing:border-box;">
                Tải thêm lịch sử cũ (trước Rev ${escapeHtml(d.nextBeforeRevision)})
              </button>
            </div>
          ` : ''}
        </div>
      </div>
    `;
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && !globalThis.__shvOrderFinanceClickBound) {
    globalThis.__shvOrderFinanceClickBound = true;
    document.addEventListener('click', function (event) {
      const el = event && event.target && typeof event.target.closest === 'function'
        ? event.target.closest('[data-fin-action]')
        : null;
      if (!el) return;
      const action = el.getAttribute('data-fin-action');
      const orderSn = el.getAttribute('data-order-sn') || '';
      const shopId = el.getAttribute('data-shop-id') || '';
      const channel = el.getAttribute('data-channel') || '';
      if (action === 'toggle') {
        event.stopPropagation();
        toggleOrderFinancePanel(orderSn, shopId, channel);
      } else if (action === 'load') {
        loadOrderFinanceDetail(orderSn, shopId, channel);
      } else if (action === 'tab') {
        const tab = el.getAttribute('data-fin-tab') || 'buyer';
        switchOrderFinanceTab(orderSn, tab);
      } else if (action === 'load-more') {
        const beforeRev = Number(el.getAttribute('data-before-revision') || 0);
        loadOrderFinanceDetail(orderSn, shopId, channel, beforeRev > 0 ? beforeRev : undefined);
      }
    });
  }

  window.OmiHubOrderFinance = {
    getOrderFinanceCacheKey,
    renderOrderDetailFinanceCard,
    toggleOrderFinancePanel,
    loadOrderFinanceDetail,
    switchOrderFinanceTab,
  };
})(typeof window !== 'undefined' ? window : globalThis);