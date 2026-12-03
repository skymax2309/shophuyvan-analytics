/**
 * OmiHub ERP — Dashboard Shell & Interactive UI Controllers
 * Extracted cleanly out of apps/fe/dashboard.html to comply with 200KB source-file-size-policy.
 */
window.shopList = window.shopList || [];
var shopList = window.shopList;
window.currentOrderMainStatus = window.currentOrderMainStatus || 'cho-lay-hang';
window.currentOrderSubStatus = window.currentOrderSubStatus || 'chua-xu-ly';

    // DEVICE SWITCHER (Preview Only on Desktop; Native Full-Width on Mobile)
    function setDeviceMode(mode) {
      state.deviceMode = mode;
      document.querySelectorAll('.device-btn').forEach(btn => btn.classList.remove('active'));
      const activeBtn = document.getElementById('btn-mode-' + mode);
      if (activeBtn) activeBtn.classList.add('active');

      const stage = document.getElementById('canvas-stage');
      const root = document.getElementById('app-root');
      const isMobileScreen = typeof window !== 'undefined' && window.innerWidth <= 1024;

      if (mode === 'mobile') {
        if (!isMobileScreen && stage) stage.classList.add('mobile-frame-active');
        if (root) {
          root.style.maxWidth = isMobileScreen ? '100%' : '390px';
          root.style.margin = isMobileScreen ? '0' : '0 auto';
        }
        showToast('Đang hiển thị chế độ Mobile iPhone (390px)');
      } else if (mode === 'desktop') {
        if (stage) stage.classList.remove('mobile-frame-active');
        if (root) {
          root.style.maxWidth = '100%';
          root.style.margin = '0';
        }
        showToast('Đang hiển thị chế độ Desktop toàn diện OmiHub (Full-width)');
      } else {
        if (stage) stage.classList.remove('mobile-frame-active');
        if (root) {
          root.style.maxWidth = '100%';
          root.style.margin = '0';
        }
        showToast('Đang hiển thị chế độ Toàn màn hình (Fluid)');
      }
    }

    // THEME SWITCHER
    function toggleBrandTheme() {
      // OmiHub Signature Brand
      state.brandTheme = 'omihub';

      const root = document.documentElement;
      const bullet = document.getElementById('theme-color-bullet');
      const label = document.getElementById('theme-text-label');
      const titles = document.querySelectorAll('.brand-title-text');

      if (state.brandTheme === 'omihub') {
        root.setAttribute('data-brand', 'omihub');
        bullet.style.background = '#FF6B00';
        label.innerText = 'OmiHub Enterprise';
        titles.forEach(t => t.innerText = 'OmiHub ERP');
        showToast('Đã áp dụng Brand Identity OmiHub (#FF6B00 / #0B1A33)');
      } else {
        root.removeAttribute('data-brand');
        bullet.style.background = '#106af2';
        label.innerText = 'OmiHub Enterprise';
        titles.forEach(t => t.innerText = 'OmiHub ERP');
        showToast('Đã khôi phục Theme gốc OmiHub (#106af2)');
      }
    }

    // SIDEBAR & DRAWER
    function toggleSidebarCollapse() {
      state.sidebarCollapsed = !state.sidebarCollapsed;
      document.getElementById('sidebar').classList.toggle('collapsed');
    }
    function toggleMenuGroup(el) {
      el.closest('.menu-group').classList.toggle('open');
    }
    function toggleMobileDrawer() {
      document.getElementById('mobile-drawer').classList.toggle('active');
      document.getElementById('mobile-drawer-overlay').classList.toggle('active');
    }

    // DYNAMIC DATE UTILITIES (Vietnam Asia/Ho_Chi_Minh Timezone UTC+7)
    function formatVnDate(date) {
      const d = String(date.getDate()).padStart(2, '0');
      const m = String(date.getMonth() + 1).padStart(2, '0');
      const y = date.getFullYear();
      return `${d}/${m}/${y}`;
    }

    function getVnNow() {
      const now = new Date();
      const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
      return new Date(utc + (3600000 * 7));
    }

    function normalizeFilterPreset(filter) {
      if (filter === '7days' || filter === '7-ngay') return '7d';
      if (filter === '30days' || filter === '30-ngay') return '30d';
      if (filter === 'hom-nay') return 'today';
      if (filter === 'hom-qua') return 'yesterday';
      return filter || '7d';
    }

    // DATE FILTER (Dynamic real date calculation & delegation to real D1 sales report)
    function setDateFilter(filter, el) {
      const normalized = normalizeFilterPreset(filter);
      state.activeDateFilter = normalized;
      if (el) {
        document.querySelectorAll('.date-pill').forEach(b => b.classList.remove('active'));
        el.classList.add('active');
      }
      const display = document.getElementById('active-date-display');
      const sub = document.getElementById('chart-date-subtitle');
      const vnNow = getVnNow();
      const todayStr = formatVnDate(vnNow);

      if (normalized === 'today') {
        if (display) display.innerText = `${todayStr} — ${todayStr}`;
        if (sub) sub.innerText = `Hôm nay (${todayStr})`;
      } else if (normalized === 'yesterday') {
        const yest = new Date(vnNow.getTime() - 86400000);
        const yestStr = formatVnDate(yest);
        if (display) display.innerText = `${yestStr} — ${yestStr}`;
        if (sub) sub.innerText = `Hôm qua (${yestStr})`;
      } else if (normalized === '7d') {
        const d7 = new Date(vnNow.getTime() - 6 * 86400000);
        const d7Str = formatVnDate(d7);
        if (display) display.innerText = `${d7Str} — ${todayStr}`;
        if (sub) sub.innerText = `${d7Str} - ${todayStr} (7 ngày)`;
      } else if (normalized === '30d') {
        const d30 = new Date(vnNow.getTime() - 29 * 86400000);
        const d30Str = formatVnDate(d30);
        if (display) display.innerText = `${d30Str} — ${todayStr}`;
        if (sub) sub.innerText = `30 ngày qua (${d30Str} - ${todayStr})`;
      }

      // Delegate to real D1 sales analytics if loaded
      if (window.OmiHubSalesReport && typeof window.OmiHubSalesReport.setPreset === 'function') {
        window.OmiHubSalesReport.setPreset(normalized);
      } else if (window.__OMIHUB_LIVE_STATE__?.stats) {
        const s = window.__OMIHUB_LIVE_STATE__.stats;
        const ordEl = document.getElementById('metric-orders');
        if (ordEl) ordEl.innerText = (typeof s.todayOrders === 'number' ? s.todayOrders : 0).toLocaleString('vi-VN');
        const revEl = document.getElementById('metric-revenue');
        if (revEl) revEl.innerText = (typeof s.todayGmv === 'number' ? s.todayGmv : 0).toLocaleString('vi-VN') + ' ₫';
      }

      showToast('Đã chọn khoảng thời gian: ' + (el ? el.innerText : (normalized === '7d' ? '7 ngày qua' : normalized === '30d' ? '30 ngày qua' : normalized)));
    }

    function updateMetrics(rev, prof, ret, ord) {
      // Do not overwrite real D1 verified analytics metrics if OmiHubSalesReport is active
      if (window.OmiHubSalesReport && typeof window.OmiHubSalesReport.getState === 'function' && window.OmiHubSalesReport.getState()._loaded) {
        return;
      }
      const revEl = document.getElementById('metric-revenue');
      if (revEl && rev !== undefined) revEl.innerText = Number(rev || 0).toLocaleString('vi-VN') + ' ₫';
      const profEl = document.getElementById('metric-profit');
      if (profEl && prof !== undefined) profEl.innerText = (prof >= 0 ? '+' : '-') + Math.abs(Number(prof || 0)).toLocaleString('vi-VN') + ' ₫';
      const retEl = document.getElementById('metric-returns');
      if (retEl && ret !== undefined) retEl.innerText = Number(ret || 0).toLocaleString('vi-VN');
      const ordEl = document.getElementById('metric-orders');
      if (ordEl && ord !== undefined) ordEl.innerText = Number(ord || 0).toLocaleString('vi-VN');
    }

    // ORDER VIEW FILTERING
    function filterOrderTab(btn, status) {
      btn.parentElement.querySelectorAll('.feature-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      const rows = document.querySelectorAll('#orders-table-tbody tr');
      rows.forEach(r => {
        if (status === 'all' || r.getAttribute('data-status') === status) {
          r.style.display = 'table-row';
        } else {
          r.style.display = 'none';
        }
      });
      showToast('Lọc danh sách đơn: ' + btn.innerText.trim());
    }

    function filterOrderSearch(query) {
      if (typeof applyOrderFilters === 'function') {
        applyOrderFilters();
        return;
      }
      const q = query.toLowerCase().trim();
      const rows = document.querySelectorAll('#orders-table-tbody tr');
      rows.forEach(r => {
        const text = (r.getAttribute('data-search') || '').toLowerCase();
        r.style.display = text.includes(q) ? 'table-row' : 'none';
      });
    }

    function toggleSelectAllOrders(master) {
      document.querySelectorAll('.order-cb').forEach(cb => cb.checked = master.checked);
      updateSelectedOrders();
    }
    function updateSelectedOrders() {
      const count = document.querySelectorAll('.order-cb:checked').length;
      document.getElementById('selected-orders-count').innerText = count;
    }

    // PRODUCT VIEW FILTERING
    function filterProductTab(btn, pstatus) {
      btn.parentElement.querySelectorAll('.feature-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      const rows = document.querySelectorAll('#products-table-tbody tr');
      rows.forEach(r => {
        if (pstatus === 'all' || r.getAttribute('data-pstatus') === pstatus) {
          r.style.display = 'table-row';
        } else {
          r.style.display = 'none';
        }
      });
      showToast('Lọc kho hàng: ' + btn.innerText.trim());
    }

    function filterProductSearch(query) {
      const q = query.toLowerCase().trim();
      const rows = document.querySelectorAll('#products-table-tbody tr');
      rows.forEach(r => {
        const text = r.getAttribute('data-psearch').toLowerCase();
        r.style.display = text.includes(q) ? 'table-row' : 'none';
      });
    }

    // SHOP VIEW FILTERING
    function filterShopTab(btn, filterType) {
      btn.parentElement.querySelectorAll('.feature-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      const rows = document.querySelectorAll('#shop-table-tbody tr');
      rows.forEach(r => {
        const type = r.getAttribute('data-shoptype');
        const region = r.getAttribute('data-region');
        if (filterType === 'all' || type === filterType || region === filterType) {
          r.style.display = 'table-row';
        } else {
          r.style.display = 'none';
        }
      });
      if (typeof window.renderShopsMobileCards === 'function') {
        window.renderShopsMobileCards(window.shopList || shopList, filterType);
      }
      if (window.OmiHubTikTokBridge && typeof window.OmiHubTikTokBridge.updateRowBadges === 'function') {
        window.OmiHubTikTokBridge.updateRowBadges();
      }
    }

    // =========================================================================
    // SHOP API CONFIGURATION & CREDENTIAL MANAGEMENT (PER-SHOP ARCHITECTURE)
    // 100% Production Data-Driven — Initialized empty and hydrated from Cloudflare D1
    // =========================================================================
    shopList = window.shopList = Array.isArray(window.shopList) ? window.shopList : [];

    async function computeHmacSha256(keyStr, messageStr) {
      try {
        const enc = new TextEncoder();
        const cryptoKey = await window.crypto.subtle.importKey(
          'raw',
          enc.encode(keyStr),
          { name: 'HMAC', hash: { name: 'SHA-256' } },
          false,
          ['sign']
        );
        const signatureBuffer = await window.crypto.subtle.sign('HMAC', cryptoKey, enc.encode(messageStr));
        const hashArray = Array.from(new Uint8Array(signatureBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
      } catch (err) {
        console.warn('HMAC sign fallback:', err);
        return 'sig_' + Date.now();
      }
    }

    let currentTikTokConnectMode = 'seller_center';
    let modalShopOriginMode = 'new';
    let modalOriginalShop = null;
    let activeTikTokSellerShopId = '';
    let tiktokModalActionBusy = false;

    function escapeModalHtml(val) {
      if (typeof window.escapeHtml === 'function') return window.escapeHtml(val);
      return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function getKnownTikTokShops() {
      const bridgeShops = window.OmiHubTikTokBridge && typeof window.OmiHubTikTokBridge.getState === 'function'
        ? (window.OmiHubTikTokBridge.getState().tiktokShops || [])
        : [];
      const byShopId = new Map();
      bridgeShops.forEach((s) => {
        const sid = String(s && s.shopId ? s.shopId : '').trim();
        if (sid) byShopId.set(sid, s);
      });
      (Array.isArray(shopList) ? shopList : []).forEach((s) => {
        if (!s || (s.channel || '').toLowerCase() !== 'tiktok' || s.publicPreview) return;
        const sid = String(s.shopId || '').trim();
        if (!sid || byShopId.has(sid)) return;
        byShopId.set(sid, {
          id: s.id || '',
          shopId: sid,
          name: s.name || sid,
          channel: 'tiktok',
          authStatus: s.auth_status || 'UNVERIFIED',
          appCategory: (s.appCategory || '').toLowerCase(),
          tokenExpireAt: s.token_expire_at || null,
          officialPartnerApiAuthorized: Boolean(
            (s.appCategory || '').toLowerCase() === 'official_partner' &&
            s.partnerId &&
            s.auth_status === 'ACTIVE' &&
            s.token_expire_at &&
            Number(s.token_expire_at) > Date.now()
          ),
        });
      });
      return Array.from(byShopId.values());
    }

    function applyTikTokModeButtonStyles() {
      const btnSeller = document.getElementById('btn-tiktok-mode-seller');
      const btnPartner = document.getElementById('btn-tiktok-mode-partner-api');
      const isSeller = currentTikTokConnectMode !== 'partner_api';
      if (btnSeller) {
        btnSeller.setAttribute('aria-pressed', isSeller ? 'true' : 'false');
        btnSeller.style.border = isSeller ? '2px solid #0f172a' : '1px solid #cbd5e1';
        btnSeller.style.background = isSeller ? '#f8fafc' : '#ffffff';
        btnSeller.style.color = isSeller ? '#0f172a' : '#334155';
      }
      if (btnPartner) {
        btnPartner.setAttribute('aria-pressed', isSeller ? 'false' : 'true');
        btnPartner.style.border = !isSeller ? '2px solid #0f172a' : '1px solid #cbd5e1';
        btnPartner.style.background = !isSeller ? '#f8fafc' : '#ffffff';
        btnPartner.style.color = !isSeller ? '#0f172a' : '#334155';
      }
    }

    function setTikTokModalFeedback(tone, html) {
      const box = document.getElementById('cfg-tt-seller-feedback');
      if (!box) return;
      if (!html) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
      }
      const styles = {
        warn: { bg: '#fffbeb', fg: '#92400e', bd: '#fde68a' },
        error: { bg: '#fef2f2', fg: '#991b1b', bd: '#fecaca' },
        info: { bg: '#eff6ff', fg: '#1e40af', bd: '#bfdbfe' },
        ok: { bg: '#ecfdf5', fg: '#065f46', bd: '#a7f3d0' },
      };
      const palette = styles[tone] || styles.info;
      box.style.display = 'block';
      box.style.background = palette.bg;
      box.style.color = palette.fg;
      box.style.border = `1px solid ${palette.bd}`;
      box.innerHTML = html;
    }

    function resolveActiveTikTokModalShopId() {
      const knownShops = getKnownTikTokShops();
      if (knownShops.length === 0) return '';
      const hasKnown = (id) => Boolean(id && knownShops.some((s) => s.shopId === String(id).trim()));

      if (hasKnown(activeTikTokSellerShopId)) {
        return String(activeTikTokSellerShopId).trim();
      }
      if (
        modalShopOriginMode === 'edit' &&
        (modalOriginalShop?.channel || '').toLowerCase() === 'tiktok' &&
        hasKnown(modalOriginalShop?.shopId)
      ) {
        return String(modalOriginalShop.shopId).trim();
      }
      const bridgeShopId = window.OmiHubTikTokBridge?.getState?.().shopId || '';
      if (hasKnown(bridgeShopId)) return String(bridgeShopId).trim();
      return knownShops[0].shopId;
    }

    function renderTikTokModalSellerPanel() {
      const ctxEl = document.getElementById('cfg-tt-seller-shop-context');
      const statusEl = document.getElementById('cfg-tt-seller-status');
      if (!ctxEl || !statusEl) return;

      const knownShops = getKnownTikTokShops();
      const activeShopId = resolveActiveTikTokModalShopId();
      const selectedShop = knownShops.find((s) => s.shopId === activeShopId) || null;
      const bridgeState = window.OmiHubTikTokBridge?.getState?.() || {};
      const bridgeRow = (activeShopId && bridgeState.statusesByShopId && bridgeState.statusesByShopId[activeShopId]) || null;
      const effStatus = bridgeRow ? (bridgeRow.effectiveStatus || bridgeRow.storedStatus || bridgeRow.status || 'NOT_CONNECTED') : 'NOT_CONNECTED';

      if (selectedShop) {
        activeTikTokSellerShopId = selectedShop.shopId;
      }

      const showSelector =
        knownShops.length > 1 ||
        (knownShops.length >= 1 &&
          (modalShopOriginMode === 'new' || (modalOriginalShop?.channel || '').toLowerCase() !== 'tiktok'));
      if (showSelector) {
        ctxEl.innerHTML = `
          <div style="display:flex; flex-direction:column; gap:6px;">
            <label for="cfg-tt-modal-shop-select" style="font-weight:700; color:#0f172a; font-size:12px;">Gian hàng TikTok trên hệ thống (Shop ID chuẩn):</label>
            <select id="cfg-tt-modal-shop-select" class="form-select" style="font-size:12.5px;" onchange="onTikTokModalShopChange(this.value)">
              ${knownShops.map((s) => `<option value="${escapeModalHtml(s.shopId)}"${s.shopId === activeShopId ? ' selected' : ''}>${escapeModalHtml(s.name)} (Shop ID: ${escapeModalHtml(s.shopId)})</option>`).join('')}
            </select>
          </div>
        `;
      } else if (selectedShop) {
        ctxEl.innerHTML = `
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
            <div><strong>${escapeModalHtml(selectedShop.name)}</strong></div>
            <div style="color:#475569;">Shop ID chuẩn: <code>${escapeModalHtml(selectedShop.shopId)}</code></div>
          </div>
        `;
      } else {
        ctxEl.innerHTML = `
          <div style="color:#475569; line-height:1.45;">
            Chưa có gian hàng TikTok Shop được tải từ hệ thống (hoặc chưa đăng nhập tài khoản OmiHub). Bạn vẫn có thể mở trang chính thức <strong>https://seller-vn.tiktok.com</strong> để đăng nhập trên TikTok, hoặc đăng nhập OmiHub để gắn với đúng Shop ID trong hệ thống.
          </div>
        `;
      }

      const sellerBadgeHtml = typeof window.OmiHubTikTokBridge?.getStatusBadgeHtml === 'function'
        ? window.OmiHubTikTokBridge.getStatusBadgeHtml(effStatus, bridgeRow)
        : `<span class="r35-badge">${escapeModalHtml(effStatus)}</span>`;
      const modalSessionVerified = typeof bridgeRow?.sessionVerified === 'boolean'
        ? bridgeRow.sessionVerified
        : (effStatus === 'CONNECTED_VERIFIED' || effStatus === 'SYNCING_READ_ONLY');
      const modalSyncedCount = Number(bridgeRow?.lastSyncOrdersCount || 0);
      const modalDataSynced = typeof bridgeRow?.dataSynced === 'boolean'
        ? bridgeRow.dataSynced
        : Boolean(modalSessionVerified && bridgeRow?.lastSuccessAt && modalSyncedCount > 0);
      const modalSyncText = modalDataSynced
        ? `Đã đồng bộ (${modalSyncedCount} đơn)`
        : modalSessionVerified
          ? 'Đã xác minh — chưa đồng bộ'
          : (bridgeRow?.lastSuccessAt && modalSyncedCount > 0)
            ? `Giữ nguyên ${modalSyncedCount} đơn gần nhất`
            : 'Chưa đồng bộ';

      statusEl.innerHTML = `
        <div style="display:flex; flex-direction:column; gap:6px;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span style="font-size:11.5px; color:#475569; min-width:130px;">Phiên Seller Center:</span>
            ${sellerBadgeHtml}
          </div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span style="font-size:11.5px; color:#475569; min-width:130px;">Đồng bộ dữ liệu:</span>
            <span class="r35-badge ${modalDataSynced ? 'r35-badge-verified' : 'r35-badge-warn'}" data-session-verified="${modalSessionVerified ? 'true' : 'false'}" data-data-synced="${modalDataSynced ? 'true' : 'false'}">${escapeModalHtml(modalSyncText)}</span>
          </div>
        </div>
      `;

      const launchNotice = activeShopId && window.OmiHubTikTokBridge?.getLaunchNoticeHtml
        ? window.OmiHubTikTokBridge.getLaunchNoticeHtml(activeShopId)
        : '';
      if (launchNotice) {
        setTikTokModalFeedback('warn', launchNotice);
      } else {
        setTikTokModalFeedback('', '');
      }
    }

    function syncModalChannelModeVisibility() {
      const channel = (document.getElementById('cfg-shop-channel')?.value || 'shopee').toLowerCase();
      const smartBanner = document.getElementById('cfg-api-smart-banner');
      const switcher = document.getElementById('cfg-tiktok-mode-switcher');
      const sellerPanel = document.getElementById('cfg-tiktok-seller-panel');
      const openApiSections = document.getElementById('cfg-open-api-sections');
      const saveBtn = document.getElementById('btn-save-shop-config');
      const subtitleMode = document.getElementById('cfg-shop-subtitle-mode');
      const btnPartnerMode = document.getElementById('btn-tiktok-mode-partner-api');
      const btnCsvModal = document.getElementById('btn-tt-import-csv-modal');

      if (channel === 'tiktok') {
        currentTikTokConnectMode = 'seller_center';
        if (window.OmiHubTikTokBridge?.probeLocalBridge) {
          window.OmiHubTikTokBridge.probeLocalBridge().catch(() => {});
        }
        if (smartBanner) smartBanner.style.display = 'none';
        if (switcher) switcher.style.display = 'none';
        if (btnPartnerMode) btnPartnerMode.style.display = 'none';
        if (btnCsvModal) btnCsvModal.style.display = 'none';
        applyTikTokModeButtonStyles();
        if (sellerPanel) {
          sellerPanel.style.display = 'block';
          const descP = sellerPanel.querySelector('p');
          if (descP) {
            descP.innerHTML = 'Chủ shop đăng nhập bằng tài khoản/mật khẩu/CAPTCHA/2FA trực tiếp trên trang chính thức <strong>https://seller-vn.tiktok.com</strong> trong trình duyệt Chrome. OmiHub <strong>không thu thập mật khẩu/cookie/OTP</strong> và đồng bộ đơn qua <strong>TikTok Shop — Seller Center</strong> (không dùng Partner API OAuth, không nhập CSV thủ công).';
          }
        }
        if (openApiSections) openApiSections.style.display = 'none';
        if (saveBtn) saveBtn.style.display = 'none';
        if (subtitleMode) {
          subtitleMode.innerText = 'TikTok Shop — Seller Center · Đăng nhập trực tiếp trên seller-vn.tiktok.com';
        }
        renderTikTokModalSellerPanel();
      } else {
        if (smartBanner) smartBanner.style.display = 'flex';
        if (switcher) switcher.style.display = 'none';
        if (sellerPanel) sellerPanel.style.display = 'none';
        if (openApiSections) openApiSections.style.display = 'block';
        if (saveBtn) saveBtn.style.display = 'inline-flex';
        if (subtitleMode) {
          subtitleMode.innerText = 'Ủy quyền trực tiếp qua Open API chính thức của sàn';
        }
      }
    }

    function selectTikTokConnectMode(mode) {
      currentTikTokConnectMode = 'seller_center';
      if (mode === 'partner_api' && typeof showToast === 'function') {
        showToast('TikTok Shop chỉ hỗ trợ đồng bộ qua TikTok Shop — Seller Center.');
      }
      syncModalChannelModeVisibility();
    }

    async function onTikTokModalShopChange(shopId) {
      const cleanId = String(shopId || '').trim();
      if (!cleanId) return;
      const known = getKnownTikTokShops().find((s) => s.shopId === cleanId) || null;
      const fullShop =
        (Array.isArray(shopList)
          ? shopList.find((x) => (x.channel || '').toLowerCase() === 'tiktok' && String(x.shopId || '') === cleanId)
          : null) || known;

      activeTikTokSellerShopId = cleanId;

      if (modalShopOriginMode === 'edit' && (modalOriginalShop?.channel || '').toLowerCase() === 'tiktok' && fullShop) {
        modalOriginalShop = fullShop;
        const internalEl = document.getElementById('cfg-shop-internal-id');
        const cfgId = document.getElementById('cfg-shop-id');
        const cfgIdInput = document.getElementById('cfg-shop-id-input');
        const cfgName = document.getElementById('cfg-shop-name');
        const cfgNameInput = document.getElementById('cfg-shop-name-input');
        const cfgHeader = document.getElementById('cfg-shop-name-header');
        const cfgPartnerId = document.getElementById('cfg-partner-id');
        const cfgPartnerKey = document.getElementById('cfg-partner-key');
        if (internalEl && fullShop.id) internalEl.value = fullShop.id;
        if (cfgId) cfgId.value = cleanId;
        if (cfgIdInput) cfgIdInput.value = cleanId;
        if (cfgName) cfgName.value = fullShop.name || '';
        if (cfgNameInput) cfgNameInput.value = fullShop.name || '';
        if (cfgHeader && fullShop.name) cfgHeader.innerText = fullShop.name;
        if (cfgPartnerId) cfgPartnerId.value = fullShop.partnerId || '';
        if (cfgPartnerKey) cfgPartnerKey.value = fullShop.partnerKey || '';
        updateOAuthUrlPreview();
      }

      if (window.OmiHubTikTokBridge?.selectShop) {
        await window.OmiHubTikTokBridge.selectShop(cleanId, { skipStatusIfUncreated: true });
      }
      renderTikTokModalSellerPanel();
    }

    async function openTikTokSellerCenterDirect() {
      if (tiktokModalActionBusy) return;
      const officialUrl = window.OmiHubTikTokBridge?.getOfficialSellerCenterUrl?.() || 'https://seller-vn.tiktok.com';
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setTikTokModalFeedback('error', 'Trình duyệt đang offline — vui lòng kiểm tra kết nối mạng trước khi mở TikTok Seller Center.');
        return;
      }

      const shopId = resolveActiveTikTokModalShopId();
      const localBridgeOnline = Boolean(window.OmiHubTikTokBridge?.isLocalBridgeOnline?.());

      if (localBridgeOnline && shopId && window.OmiHubTikTokBridge?.oneClickLogin) {
        const btn = document.getElementById('btn-tt-open-official-seller');
        tiktokModalActionBusy = true;
        if (btn) {
          btn.disabled = true;
          btn.innerText = 'Đang mở Chrome riêng & đồng bộ...';
        }
        setTikTokModalFeedback('info', 'Đang mở hồ sơ Chrome riêng của shop và tự xác minh phiên Seller Center...');
        try {
          await window.OmiHubTikTokBridge.selectShop(shopId, { skipStatusIfUncreated: true });
          const res = await window.OmiHubTikTokBridge.oneClickLogin(shopId);
          renderTikTokModalSellerPanel();
          if (res && res.ok && !res.localBridgeOffline) {
            setTikTokModalFeedback(
              'ok',
              res.dataSynced
                ? `Đã xác minh & đồng bộ Seller Center cho Shop ID <code>${escapeModalHtml(shopId)}</code> (${Number(res.ingested || 0)} đơn mới, ${Number(res.duplicate || 0)} đơn không đổi).`
                : `Phiên Seller Center cho Shop ID <code>${escapeModalHtml(shopId)}</code> đã xác minh thành công.`
            );
          } else {
            setTikTokModalFeedback('error', `${escapeModalHtml((res && res.error) || 'Không thể hoàn tất đăng nhập một chạm lúc này.')}`);
          }
        } finally {
          tiktokModalActionBusy = false;
          if (btn) {
            btn.disabled = false;
            btn.innerText = 'Mở TikTok Seller Center';
          }
        }
        return;
      }

      const popup = typeof window.open === 'function'
        ? window.open(officialUrl, '_blank')
        : null;
      if (popup) {
        try { popup.opener = null; } catch (_) {}
      }
      const popupBlocked = !popup || popup.closed === true;

      if (!shopId) {
        if (popupBlocked) {
          setTikTokModalFeedback(
            'warn',
            `Trình duyệt đang chặn cửa sổ bật lên (popup). Hãy bấm liên kết chính thức: <a id="link-tt-seller-fallback" href="${escapeModalHtml(officialUrl)}" target="_blank" rel="noopener noreferrer"><strong>${escapeModalHtml(officialUrl)}</strong></a>.`
          );
        } else {
          setTikTokModalFeedback(
            'info',
            `Đã mở <a href="${escapeModalHtml(officialUrl)}" target="_blank" rel="noopener noreferrer"><strong>${escapeModalHtml(officialUrl)}</strong></a> trong tab mới. Đăng nhập tài khoản OmiHub để ghi nhận trạng thái theo Shop ID.`
          );
        }
        return;
      }

      const btn = document.getElementById('btn-tt-open-official-seller');
      tiktokModalActionBusy = true;
      if (btn) {
        btn.disabled = true;
        btn.innerText = 'Đang mở Seller Center...';
      }
      try {
        if (window.OmiHubTikTokBridge?.selectShop) {
          await window.OmiHubTikTokBridge.selectShop(shopId, { skipStatusIfUncreated: true });
        }
        const res = window.OmiHubTikTokBridge?.connect
          ? await window.OmiHubTikTokBridge.connect(shopId, { skipLocalLauncher: true })
          : { ok: false, status: 0, error: 'Chưa tải module OmiHubTikTokBridge.' };
        renderTikTokModalSellerPanel();

        if (res && res.ok) {
          const popupBanner = popupBlocked
            ? `<div style="margin-bottom:8px;color:#991b1b;font-weight:700;">Popup bị trình duyệt chặn — hãy bấm trực tiếp liên kết chính thức: <a id="link-tt-seller-fallback" href="${escapeModalHtml(officialUrl)}" target="_blank" rel="noopener noreferrer">${escapeModalHtml(officialUrl)}</a></div>`
            : `<div style="margin-bottom:6px;color:#166534;font-weight:700;">Đã mở <a href="${escapeModalHtml(officialUrl)}" target="_blank" rel="noopener noreferrer">${escapeModalHtml(officialUrl)}</a> • Trạng thái: CHỜ CHỦ SHOP ĐĂNG NHẬP</div>`;
          const launchHtml = window.OmiHubTikTokBridge?.getLaunchNoticeHtml?.(shopId) || '';
          setTikTokModalFeedback('warn', `${popupBanner}${launchHtml}`);
        } else if (res && res.status === 401) {
          setTikTokModalFeedback(
            'error',
            `Cần đăng nhập phiên nhân viên/chủ shop OmiHub (HTTP 401) để ghi nhận trạng thái cho Shop ID <code>${escapeModalHtml(shopId)}</code>. <button type="button" class="btn btn-primary" style="margin-left:8px;padding:4px 10px;font-size:11px;" onclick="closeModal('modal-shop-api-config'); window.openOmihubStaffLoginModal && window.openOmihubStaffLoginModal();">Đăng nhập OmiHub</button>`
          );
        } else if (res && res.status === 403) {
          setTikTokModalFeedback('error', `Tài khoản hiện tại không đủ quyền thao tác Shop ID <code>${escapeModalHtml(shopId)}</code> (HTTP 403).`);
        } else {
          setTikTokModalFeedback('error', `${escapeModalHtml((res && res.error) || 'Không thể khởi tạo phiên Seller Center lúc này.')}`);
        }
      } finally {
        tiktokModalActionBusy = false;
        if (btn) {
          btn.disabled = false;
          btn.innerText = 'Mở TikTok Seller Center';
        }
      }
    }

    async function verifyTikTokSellerModalSession() {
      if (tiktokModalActionBusy) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setTikTokModalFeedback('error', 'Trình duyệt đang offline — không thể kiểm tra phiên với OmiHub Worker.');
        return;
      }
      const shopId = resolveActiveTikTokModalShopId();
      if (!shopId) {
        setTikTokModalFeedback('warn', 'Chưa có Shop ID TikTok chuẩn từ hệ thống để kiểm tra phiên.');
        return;
      }
      const btn = document.getElementById('btn-tt-verify-seller-session');
      tiktokModalActionBusy = true;
      if (btn) {
        btn.disabled = true;
        btn.innerText = 'Đang kiểm tra...';
      }
      try {
        const res = window.OmiHubTikTokBridge?.verifySession
          ? await window.OmiHubTikTokBridge.verifySession(shopId)
          : { ok: false, status: 0, error: 'Chưa tải module OmiHubTikTokBridge.' };
        renderTikTokModalSellerPanel();
        if (res && res.ok && res.data) {
          const d = res.data;
          if (d.verified) {
            setTikTokModalFeedback('ok', 'Phiên Seller Center đã được xác minh hợp lệ qua chứng thực máy chủ.');
          } else if (d.status === 'MANUAL_LOGIN_REPORTED_UNVERIFIED') {
            setTikTokModalFeedback('warn', 'Đang chờ xác minh phiên TikTok — đã nhận báo cáo thủ công nhưng chưa có chứng thực độc lập từ TikTok, chưa thể đồng bộ tự động.');
          } else if (d.status === 'WAITING_USER_LOGIN') {
            setTikTokModalFeedback('warn', 'Đã mở Seller Center — chờ chủ shop tự đăng nhập trực tiếp trên seller-vn.tiktok.com.');
          } else {
            setTikTokModalFeedback('warn', `Trạng thái hiện tại: <strong>${escapeModalHtml(d.status || 'NOT_CONNECTED')}</strong>${d.reason ? ` (${escapeModalHtml(d.reason)})` : ''}.`);
          }
        } else if (res && (res.status === 401 || res.status === 403)) {
          setTikTokModalFeedback('error', `Phiên OmiHub chưa xác thực hoặc không đủ quyền (HTTP ${res.status}).`);
        } else {
          setTikTokModalFeedback('error', `${escapeModalHtml((res && res.error) || 'Không thể kiểm tra phiên Seller Center.')}`);
        }
      } finally {
        tiktokModalActionBusy = false;
        if (btn) {
          btn.disabled = false;
          btn.innerText = '✓ Kiểm tra phiên Seller Center';
        }
      }
    }

    async function openTikTokCsvFromModal() {
      closeModal('modal-shop-api-config');
      if (typeof showToast === 'function') {
        showToast('TikTok Shop dùng đồng bộ trực tiếp từ Seller Center — đã ngừng nhập CSV thủ công.');
      }
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('omihub:tiktok-bridge-updated', () => {
        const modal = document.getElementById('modal-shop-api-config');
        const ch = (document.getElementById('cfg-shop-channel')?.value || '').toLowerCase();
        if (modal && modal.classList.contains('open') && ch === 'tiktok' && currentTikTokConnectMode !== 'partner_api') {
          renderTikTokModalSellerPanel();
        }
      });
    }

    function selectChannel(channel, opts) {
      if (channel === 'tiktok') {
        currentTikTokConnectMode = 'seller_center';
      }
      document.getElementById('cfg-shop-channel').value = channel;
      if (modalShopOriginMode === 'new') {
        const nameEl = document.getElementById('cfg-shop-name');
        const nameInputEl = document.getElementById('cfg-shop-name-input');
        const idEl = document.getElementById('cfg-shop-id');
        const idInputEl = document.getElementById('cfg-shop-id-input');
        const headerEl = document.getElementById('cfg-shop-name-header');
        if (nameEl) nameEl.value = '';
        if (nameInputEl) nameInputEl.value = '';
        if (idEl) idEl.value = '';
        if (idInputEl) idInputEl.value = '';
        if (headerEl) headerEl.innerText = 'Thêm Gian Hàng Mới';
      }
      document.querySelectorAll('.channel-select-btn').forEach(btn => {
        btn.style.border = '1px solid #cbd5e1';
        btn.style.background = '#ffffff';
        btn.style.color = '#334155';
        btn.classList.remove('active');
      });
      const activeBtn = document.getElementById('btn-chan-' + channel);
      if (activeBtn) {
        activeBtn.classList.add('active');
        if (channel === 'shopee') {
          activeBtn.style.border = '2px solid #ea580c';
          activeBtn.style.background = '#fff7ed';
          activeBtn.style.color = '#c2410c';
        } else if (channel === 'tiktok') {
          activeBtn.style.border = '2px solid #0f172a';
          activeBtn.style.background = '#f8fafc';
          activeBtn.style.color = '#0f172a';
        } else if (channel === 'lazada') {
          activeBtn.style.border = '2px solid #2563eb';
          activeBtn.style.background = '#eff6ff';
          activeBtn.style.color = '#1d4ed8';
        }
      }
      updateApiConfigChannel();
      updateOAuthUrlPreview();
    }

    function onAppCategoryChange(val) {
      const channel = (document.getElementById('cfg-shop-channel')?.value || 'shopee').toLowerCase();
      const pInput = document.getElementById('cfg-partner-id');
      const pHint = document.getElementById('cfg-partner-hint');
      const pill = document.getElementById('cfg-app-badge-pill');
      if (channel === 'lazada') {
        if (val === 'inhouse') {
          if (pInput) pInput.value = '135731';
          if (pHint) pHint.innerText = '(App Huy OMS)';
          if (pill) { pill.innerText = 'Lazada Live API'; pill.style.background = '#eff6ff'; pill.style.color = '#1d4ed8'; }
        } else {
          if (pHint) pHint.innerText = '(Tùy chỉnh)';
          if (pill) { pill.innerText = 'Custom App API'; pill.style.background = '#f1f5f9'; pill.style.color = '#475569'; }
        }
      } else if (channel === 'tiktok') {
        if (val === 'inhouse') {
          if (pHint) pHint.innerText = '(Partner API - Tùy chọn)';
          if (pill) { pill.innerText = 'TikTok Partner API'; pill.style.background = '#f8fafc'; pill.style.color = '#0f172a'; }
        } else {
          if (pHint) pHint.innerText = '(Tùy chỉnh)';
          if (pill) { pill.innerText = 'Custom App API'; pill.style.background = '#f1f5f9'; pill.style.color = '#475569'; }
        }
      } else {
        // Shopee
        if (val === 'inhouse') {
          if (pInput) pInput.value = '2032989';
          if (pHint) pHint.innerText = '(App chihuy1984)';
          if (pill) { pill.innerText = 'In-House Live API'; pill.style.background = '#dcfce7'; pill.style.color = '#15803d'; }
        } else if (val === 'ads') {
          if (pInput) pInput.value = '2034206';
          if (pHint) pHint.innerText = '(App ADS GIADUNGHUYVAN)';
          if (pill) { pill.innerText = 'Shopee Ads API'; pill.style.background = '#fee2e2'; pill.style.color = '#b91c1c'; }
        } else if (val === 'video') {
          if (pInput) pInput.value = '2034160';
          if (pHint) pHint.innerText = '(App GiaDungHuyVan Video)';
          if (pill) { pill.innerText = 'Shopee Video API'; pill.style.background = '#e0e7ff'; pill.style.color = '#4338ca'; }
        } else {
          if (pHint) pHint.innerText = '(Tùy chỉnh)';
          if (pill) { pill.innerText = 'Custom App API'; pill.style.background = '#f1f5f9'; pill.style.color = '#475569'; }
        }
      }
      updateOAuthUrlPreview();
    }
    window.onAppCategoryChange = onAppCategoryChange;

    function applyValidDefaultAppCategory(defaultCategory) {
      if (!defaultCategory) return '';
      const catSelect = document.getElementById('cfg-app-category');
      if (!catSelect) return '';
      const valid = Array.from(catSelect.options).map((o) => o.value);
      if (!valid.includes(defaultCategory)) return '';
      catSelect.value = defaultCategory;
      onAppCategoryChange(defaultCategory);
      return defaultCategory;
    }

    function openShopApiConfigModal(shopId, defaultCategory) {
      const pingResult = document.getElementById('cfg-ping-result');
      if (pingResult) pingResult.style.display = 'none';
      let s = null;

      if (shopId === 'new' || (typeof shopId === 'string' && shopId.startsWith('new_'))) {
        modalShopOriginMode = 'new';
        modalOriginalShop = null;
        if (shopId !== 'new_tiktok') {
          activeTikTokSellerShopId = '';
        }
        document.getElementById('cfg-shop-internal-id').value = 'new_' + Date.now();
        document.getElementById('cfg-shop-name').value = '';
        const nameInput = document.getElementById('cfg-shop-name-input');
        if (nameInput) nameInput.value = '';
        document.getElementById('cfg-shop-id').value = '';
        const shopIdInput = document.getElementById('cfg-shop-id-input');
        if (shopIdInput) shopIdInput.value = '';
        document.getElementById('cfg-shop-name-header').innerText = 'Thêm Gian Hàng Mới';
        const delBtn = document.getElementById('btn-delete-shop');
        if (delBtn) delBtn.style.display = 'none';

        let channel = 'shopee';
        if (shopId === 'new_tiktok') channel = 'tiktok';
        if (shopId === 'new_lazada') channel = 'lazada';
        selectChannel(channel, { tiktokMode: defaultCategory ? 'partner_api' : 'seller_center' });
        applyValidDefaultAppCategory(defaultCategory);

        const syncOrd = document.getElementById('cfg-sync-orders');
        if (syncOrd) syncOrd.checked = true;
        const syncInv = document.getElementById('cfg-sync-inventory');
        if (syncInv) syncInv.checked = true;
      } else {
        s = shopList.find(x => x.id === shopId || (x.shopId && String(x.shopId) === String(shopId))) || shopList[0] || null;
        modalShopOriginMode = 'edit';
        modalOriginalShop = s || null;
        if (!s) {
          activeTikTokSellerShopId = '';
          document.getElementById('cfg-shop-internal-id').value = shopId || ('shop_' + Date.now());
          document.getElementById('cfg-shop-name').value = '';
          document.getElementById('cfg-shop-id').value = '';
          document.getElementById('cfg-shop-name-header').innerText = 'Cấu Hình Gian Hàng';
          selectChannel('shopee');
          applyValidDefaultAppCategory(defaultCategory);
        } else {
          const shopChannel = (s.channel || 'shopee').toLowerCase();
          if (shopChannel === 'tiktok') {
            activeTikTokSellerShopId = s.shopId || '';
            if (s.shopId && window.OmiHubTikTokBridge?.selectShop) {
              window.OmiHubTikTokBridge.selectShop(s.shopId, { skipStatusIfUncreated: true });
            }
          } else {
            activeTikTokSellerShopId = '';
          }
          document.getElementById('cfg-shop-internal-id').value = s.id;
          document.getElementById('cfg-shop-name').value = s.name;
          const nameInput = document.getElementById('cfg-shop-name-input');
          if (nameInput) nameInput.value = s.name;
          document.getElementById('cfg-shop-name-header').innerText = s.name;
          document.getElementById('cfg-shop-id').value = s.shopId || '';
          const shopIdInput = document.getElementById('cfg-shop-id-input');
          if (shopIdInput) shopIdInput.value = s.shopId || '';

          selectChannel(shopChannel, { tiktokMode: defaultCategory ? 'partner_api' : 'seller_center' });
          const appliedCategory = applyValidDefaultAppCategory(defaultCategory);
          const isSpecializedShopeeCat = shopChannel === 'shopee' && (appliedCategory === 'ads' || appliedCategory === 'video');

          if (!isSpecializedShopeeCat) {
            if (s.partnerId) {
              document.getElementById('cfg-partner-id').value = s.partnerId;
            } else {
              document.getElementById('cfg-partner-id').value = shopChannel === 'lazada' ? '135731' : (shopChannel === 'tiktok' ? '' : '2032989');
            }
          }
          document.getElementById('cfg-partner-key').value = s.partnerKey || '';
          document.getElementById('cfg-shop-region').value = s.region || 'VN';

          const syncOrd = document.getElementById('cfg-sync-orders');
          if (syncOrd) syncOrd.checked = s.syncOrders !== false;
          const syncInv = document.getElementById('cfg-sync-inventory');
          if (syncInv) syncInv.checked = s.syncInventory !== false;

          const delBtn = document.getElementById('btn-delete-shop');
          if (delBtn) delBtn.style.display = 'inline-flex';
          updateOAuthUrlPreview();
        }
      }

      openModal('modal-shop-api-config');
    }

    function updateApiConfigChannel() {
      const channel = document.getElementById('cfg-shop-channel').value;
      const badge = document.getElementById('cfg-shop-channel-badge');
      const pill = document.getElementById('cfg-app-badge-pill');
      const lblPartner = document.getElementById('cfg-lbl-partner-id');
      const hintPartner = document.getElementById('cfg-partner-hint');
      const lblKey = document.getElementById('cfg-lbl-partner-key');
      const hintKey = document.getElementById('cfg-key-hint');
      const lblOAuth = document.getElementById('cfg-lbl-oauth-title');
      const btnAuthText = document.getElementById('cfg-btn-auth-text');
      const redirectDisplay = document.getElementById('cfg-redirect-url-display');
      const partnerInput = document.getElementById('cfg-partner-id');
      const keyInput = document.getElementById('cfg-partner-key');

      const canonicalCallback = channel === 'shopee'
        ? 'https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/shopee/callback'
        : (channel === 'lazada'
            ? 'https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/lazada/callback'
            : 'https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/tiktok/callback');
      document.getElementById('cfg-redirect-url').value = canonicalCallback;
      if (redirectDisplay) redirectDisplay.value = canonicalCallback;

      const channelShortName = channel === 'lazada' ? 'Lazada' : (channel === 'tiktok' ? 'TikTok' : 'Shopee');

      if (channel === 'shopee') {
        if (badge) { badge.className = 'channel-badge shopee'; badge.innerHTML = 'Shopee'; }
        if (lblPartner) lblPartner.innerText = 'Partner ID (Mã đối tác)';
        if (hintPartner) hintPartner.innerText = '(App chihuy1984)';
        if (lblKey) lblKey.innerText = 'Partner Key (Khóa bí mật)';
        if (hintKey) hintKey.innerText = 'Đã mã hóa trong hệ thống';
        if (lblOAuth) lblOAuth.innerText = '3. Link Ủy Quyền Chính Thức Shopee Open Platform v2:';
        if (btnAuthText) btnAuthText.innerText = 'Mở Trang Đăng Nhập Shopee Ủy Quyền';
        if (!partnerInput.value || partnerInput.value === '135731' || partnerInput.value === '739201982' || partnerInput.value === '2034206' || partnerInput.value === '2034160') {
          partnerInput.value = '2032989';
        }
        keyInput.value = '';
        keyInput.placeholder = '•••••••• (Đã lưu trong hệ thống - chỉ nhập khi đổi key mới)';
        const catSelect = document.getElementById('cfg-app-category');
        if (catSelect) {
          catSelect.innerHTML = `
            <option value="inhouse" selected>Bán Hàng & Vận Hành (App chihuy1984 - Partner ID 2032989)</option>
            <option value="ads">Quảng Cáo Shopee Ads (App ADS GIADUNGHUYVAN - Partner ID 2034206)</option>
            <option value="video">Quản Lý Video & Livestream (App GiaDungHuyVan Video - Partner ID 2034160)</option>
            <option value="custom">Tùy chỉnh (Nhập Partner ID / Key riêng)</option>
          `;
        }
        if (pill) { pill.innerText = 'In-House Live API'; pill.style.background = '#dcfce7'; pill.style.color = '#15803d'; }
      } else if (channel === 'lazada') {
        if (badge) { badge.className = 'channel-badge lazada'; badge.innerHTML = 'Lazada'; }
        if (lblPartner) lblPartner.innerText = 'App Key (Mã ứng dụng)';
        if (hintPartner) hintPartner.innerText = '(App Huy OMS)';
        if (lblKey) lblKey.innerText = 'App Secret (Khóa bí mật)';
        if (hintKey) hintKey.innerText = 'Nhập secret nếu chưa lưu hệ thống';
        if (lblOAuth) lblOAuth.innerText = '3. Link Ủy Quyền Chính Thức Lazada Open Platform:';
        if (btnAuthText) btnAuthText.innerText = 'Mở Trang Đăng Nhập Lazada Ủy Quyền';
        if (!partnerInput.value || partnerInput.value === '2032909' || partnerInput.value === '2032989' || partnerInput.value === '739201982' || partnerInput.value === '2034206' || partnerInput.value === '2034160') {
          partnerInput.value = '135731';
        }
        keyInput.value = '';
        keyInput.placeholder = 'Nhập App Secret từ Lazada Open Platform...';
        const catSelect = document.getElementById('cfg-app-category');
        if (catSelect) {
          catSelect.innerHTML = `
            <option value="inhouse" selected>Bán Hàng & Vận Hành (App Huy OMS - App Key 135731)</option>
            <option value="custom">Tùy chỉnh (Nhập App Key / Secret riêng)</option>
          `;
        }
        if (pill) { pill.innerText = 'Lazada Live API'; pill.style.background = '#eff6ff'; pill.style.color = '#1d4ed8'; }
      } else if (channel === 'tiktok') {
        if (badge) { badge.className = 'channel-badge tiktok'; badge.innerHTML = 'TikTok Shop'; }
        if (lblPartner) lblPartner.innerText = 'App Key (Mã ứng dụng)';
        if (hintPartner) hintPartner.innerText = '(Partner API - Tùy chọn)';
        if (lblKey) lblKey.innerText = 'App Secret (Khóa bí mật)';
        if (hintKey) hintKey.innerText = 'Chỉ dùng nếu kết nối Partner API OAuth';
        if (lblOAuth) lblOAuth.innerText = '3. Link Ủy Quyền Chính Thức TikTok Shop Partner API:';
        if (btnAuthText) btnAuthText.innerText = 'Mở Trang Đăng Nhập TikTok Shop Ủy Quyền';
        if (partnerInput) {
          if (partnerInput.value === '2032909' || partnerInput.value === '2032989' || partnerInput.value === '135731' || partnerInput.value === '739201982' || partnerInput.value === '2034206' || partnerInput.value === '2034160') {
            partnerInput.value = '';
          }
          partnerInput.placeholder = 'Nhập App Key từ TikTok Shop Partner Center';
        }
        keyInput.value = '';
        keyInput.placeholder = 'Nhập App Secret từ TikTok Shop Partner Platform...';
        const catSelect = document.getElementById('cfg-app-category');
        if (catSelect) {
          catSelect.innerHTML = `
            <option value="inhouse" selected>Bán Hàng & Vận Hành (TikTok Shop Partner API - OAuth)</option>
            <option value="custom">Tùy chỉnh (Nhập App Key / Secret riêng)</option>
          `;
        }
        if (pill) { pill.innerText = 'TikTok Partner API'; pill.style.background = '#f8fafc'; pill.style.color = '#0f172a'; }
      }
      syncModalChannelModeVisibility();
    }

    async function updateOAuthUrlPreview() {
      const channel = document.getElementById('cfg-shop-channel').value;
      const rawShopId = (document.getElementById('cfg-shop-id')?.value || '').trim();
      const partnerId = (document.getElementById('cfg-partner-id')?.value || '').trim();
      const previewEl = document.getElementById('cfg-oauth-preview');
      if (!previewEl) return '';

      if (channel === 'shopee') {
        const canonicalRedirect = 'https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/shopee/callback';
        previewEl.innerText = `https://partner.shopeemobile.com/api/v2/shop/auth_partner?partner_id=${partnerId || '2032989'}&timestamp=[TIMESTAMP]&sign=[HMAC_SHA256]&redirect=${encodeURIComponent(canonicalRedirect)}&state=[SERVER_GENERATED_NONCE]`;
      } else {
        previewEl.innerText = 'Chưa tạo liên kết ủy quyền. Nhấn nút bên dưới để server ký link.';
      }
      return previewEl.innerText;
    }

    function copyShopeeAuthUrl() {
      const previewEl = document.getElementById('cfg-oauth-preview');
      const url = previewEl ? previewEl.innerText.trim() : '';
      if (!url || !url.startsWith('https://') || url.includes('[') || url.includes('Chưa tạo') || url.includes('') || url.includes('Vui lòng')) {
        showToast('Chưa có link ủy quyền server-signed hợp lệ để sao chép!');
        return;
      }
      if (navigator.clipboard) {
        navigator.clipboard.writeText(url);
      }
      showToast('Đã sao chép đường link ủy quyền vào bộ nhớ tạm!');
    }

    async function openShopeeAuthWindow() {
      const channel = document.getElementById('cfg-shop-channel').value;
      const rawShopId = (document.getElementById('cfg-shop-id')?.value || '').trim();
      const partnerId = (document.getElementById('cfg-partner-id')?.value || '').trim();
      const partnerKey = (document.getElementById('cfg-partner-key')?.value || '').trim();
      const appCategory = (document.getElementById('cfg-app-category')?.value || 'inhouse').toLowerCase();
      const catSelect = document.getElementById('cfg-app-category');
      const appName = catSelect ? catSelect.options[catSelect.selectedIndex]?.text || '' : '';
      const previewEl = document.getElementById('cfg-oauth-preview');
      const names = { shopee: 'Shopee Open Platform', lazada: 'Lazada Open Platform', tiktok: 'TikTok Shop' };

      if (!partnerId) {
        showToast('Vui lòng nhập Partner ID (Mã đối tác)!');
        return;
      }

      showToast(`Đang tạo đường dẫn ủy quyền bảo mật từ server cho ${names[channel] || channel}...`);

      let targetUrl = '';
      let errMsg = '';
      if (window.omihubLiveApi && typeof window.omihubLiveApi.request === 'function') {
        try {
          // Priority: call POST /api/v1/auth/oauth-initiate/:channel (two-field onboarding without pre-known Shop ID)
          const res = await window.omihubLiveApi.request('POST', `/api/v1/auth/oauth-initiate/${channel}`, {
            body: {
              partnerId,
              partnerKey,
              appCategory,
              appName,
              shopId: rawShopId || undefined,
            }
          });
          if (res.ok && res.json && res.json.data && res.json.data.authUrl) {
            targetUrl = res.json.data.authUrl;
          } else {
            // Fallback: GET /api/v1/auth/oauth-url/:channel
            const queryParam = rawShopId ? `shop_id=${encodeURIComponent(rawShopId)}` : `partner_id=${encodeURIComponent(partnerId)}`;
            const fbRes = await window.omihubLiveApi.request('GET', `/api/v1/auth/oauth-url/${channel}?${queryParam}`);
            if (fbRes.ok && fbRes.json && fbRes.json.data && fbRes.json.data.authUrl) {
              targetUrl = fbRes.json.data.authUrl;
            } else {
              errMsg = res.json?.error?.message || fbRes.json?.error?.message || `HTTP ${res.status}`;
            }
          }
        } catch (e) {
          errMsg = String(e?.message || e);
        }
      }

      if (!targetUrl) {
        const displayErr = errMsg || 'Không thể kết nối API hoặc thông số App chưa hợp lệ';
        if (previewEl) previewEl.innerText = `Không thể tạo link ủy quyền từ server: ${displayErr}`;
        showToast(`Không thể mở trang ủy quyền: ${displayErr}`);
        return;
      }

      if (previewEl) previewEl.innerText = targetUrl;
      showToast(`Đang mở cửa sổ ủy quyền ${names[channel] || channel}...`);
      window.open(targetUrl, '_blank');
    }

    async function testShopeeApiPing() {
      const resultBox = document.getElementById('cfg-ping-result');
      const channel = document.getElementById('cfg-shop-channel').value;
      const rawShopId = (document.getElementById('cfg-shop-id')?.value || '').trim();
      const partnerId = (document.getElementById('cfg-partner-id')?.value || '').trim();

      if (!rawShopId) {
        resultBox.style.display = 'block';
        resultBox.style.background = '#fffbeb';
        resultBox.style.color = '#b45309';
        resultBox.style.border = '1px solid #fde68a';
        resultBox.innerHTML = 'Vui lòng chọn gian hàng trước khi kiểm tra trạng thái.';
        return;
      }

      resultBox.style.display = 'block';
      resultBox.style.background = '#fef3c7';
      resultBox.style.color = '#92400e';
      resultBox.style.border = '1px solid #fde68a';

      const channelNames = { shopee: 'Shopee Open Platform v2', lazada: 'Lazada Open Platform (Huy OMS)', tiktok: 'TikTok Shop Partner API' };
      resultBox.innerHTML = `Đang kiểm tra trạng thái hệ thống cho gian hàng <strong>${rawShopId}</strong> (${channelNames[channel] || channel})...`;

      let edgePingMs = 58;
      let edgeStatus = 'Trực tuyến';
      let hasToken = false;
      let tokenExpired = false;
      let d1ShopFound = false;
      let authRequired = false;

      if (window.omihubLiveApi && typeof window.omihubLiveApi.request === 'function') {
        try {
          const t0 = performance.now();
          const res = await window.omihubLiveApi.request('GET', '/health');
          edgePingMs = Math.round(performance.now() - t0);
          if (res.ok && res.json && res.json.data) {
            edgeStatus = `ONLINE (${res.json.data.region || 'máy chủ'})`;
          }

          // Check shop's token status in D1 with exact channel and shop_id
          const shopsRes = await window.omihubLiveApi.request('GET', '/api/v1/shops');
          if (shopsRes && shopsRes.status === 401) {
            authRequired = true;
          } else if (shopsRes.ok && shopsRes.json && Array.isArray(shopsRes.json.data)) {
            const current = shopsRes.json.data.find(s => s.channel === channel && s.shop_id === rawShopId);
            if (current) {
              d1ShopFound = true;
              hasToken = Boolean(current.has_access_token);
              if (current.token_expire_at && Number(current.token_expire_at) < Date.now()) {
                tokenExpired = true;
              }
            }
          }
        } catch (_) {}
      }

      const channelShortName = channel === 'lazada' ? 'Lazada' : (channel === 'tiktok' ? 'TikTok' : 'Shopee');

      if (hasToken && !tokenExpired) {
        resultBox.style.background = '#ecfdf5';
        resultBox.style.color = '#065f46';
        resultBox.style.border = '1px solid #a7f3d0';
        resultBox.innerHTML = `
          <strong>Token chưa hết hạn — chưa xác minh kết nối trực tiếp với ${channelShortName}</strong><br>
          • Trạng thái: <strong>Token chưa hết hạn — chưa xác minh kết nối trực tiếp với ${channelShortName} (cần gọi API có ký số của ${channelShortName})</strong> (Edge: ${edgeStatus})<br>
          • Thời gian phản hồi Worker: <strong>${edgePingMs}ms</strong> • Đối tác App: <code>${partnerId || 'N/A'}</code>.
        `;
      } else if (hasToken && tokenExpired) {
        resultBox.style.background = '#fef2f2';
        resultBox.style.color = '#991b1b';
        resultBox.style.border = '1px solid #fecaca';
        resultBox.innerHTML = `
          <strong>Access Token trong hệ thống đã hết hạn</strong><br>
          • Gian hàng <code>${rawShopId}</code> cần ủy quyền lại để nhận token mới.<br>
          • <em>Nhấn <strong>"Mở Trang Đăng Nhập ${channelShortName} Ủy Quyền"</strong> ở trên để làm mới phiên.</em>
        `;
      } else if (d1ShopFound) {
        resultBox.style.background = '#eff6ff';
        resultBox.style.color = '#1e40af';
        resultBox.style.border = '1px solid #bfdbfe';
        resultBox.innerHTML = `
          <strong>Thông số App đã lưu trong hệ thống — Chưa có Access Token</strong><br>
          • Gian hàng: <code>${rawShopId}</code> đã có thông số đối tác bảo vệ trên Cloudflare Edge (${edgeStatus}).<br>
          • <em>Yêu cầu: Nhấn <strong>"Mở Trang Đăng Nhập ${channelShortName} Ủy Quyền"</strong> ở trên để hoàn tất kết nối OAuth.</em>
        `;
      } else if (authRequired) {
        resultBox.style.background = '#eff6ff';
        resultBox.style.color = '#1e40af';
        resultBox.style.border = '1px solid #bfdbfe';
        resultBox.innerHTML = `
          <strong>Worker Edge: ${edgeStatus} (${edgePingMs}ms) — Cần đăng nhập tài khoản nhân viên để tải dữ liệu</strong><br>
          • Backend yêu cầu xác thực phiên đăng nhập (Phiên nhân viên) để truy vấn danh sách gian hàng trong hệ thống.<br>
          • <em>Vui lòng đăng nhập tài khoản quản trị để kiểm tra chi tiết trạng thái token.</em>
        `;
      } else {
        resultBox.style.background = '#fffbeb';
        resultBox.style.color = '#b45309';
        resultBox.style.border = '1px solid #fde68a';
        resultBox.innerHTML = `
          <strong>Worker Edge: ${edgeStatus} (${edgePingMs}ms) — Gian hàng chưa lưu trong hệ thống</strong><br>
          • Vui lòng nhấn <strong>"Lưu cấu hình"</strong> trước, sau đó tiến hành ủy quyền kết nối.
        `;
      }
    }

    function toggleShopSync(el, type, shopId) {
      const s = shopList.find(x => x.id === shopId);
      const track = el.querySelector('.toggle-switch-track');
      const label = el.querySelector('.toggle-label');
      const isActive = track.classList.contains('active');

      if (isActive) {
        track.classList.remove('active');
        label.classList.remove('active');
        label.classList.add('inactive');
        label.innerText = type === 'orders' ? 'Tắt đơn' : 'Tắt tồn';
        if (s) {
          if (type === 'orders') s.syncOrders = false;
          if (type === 'inventory') s.syncInventory = false;
        }
        showToast(`Đã tắt tự động đồng bộ ${type === 'orders' ? 'đơn hàng' : 'tồn kho'} cho shop này`);
      } else {
        track.classList.add('active');
        label.classList.add('active');
        label.classList.remove('inactive');
        label.innerText = 'Tự động';
        if (s) {
          if (type === 'orders') s.syncOrders = true;
          if (type === 'inventory') s.syncInventory = true;
        }
        showToast(`Đã bật tự động đồng bộ ${type === 'orders' ? 'đơn hàng' : 'tồn kho'}`);
      }
    }

    async function confirmDeleteShop(shopId, shopName) {
      const displayName = shopName || 'Gian hàng';
      const now = Date.now();
      const pending = window.__OMIHUB_PENDING_DELETE_SHOP__;
      if (!pending || pending.shopId !== shopId || now - pending.at > 5000) {
        window.__OMIHUB_PENDING_DELETE_SHOP__ = { shopId, at: now };
        showToast(`Nhấn Xóa thêm lần nữa trong 5 giây để xác nhận xóa "${displayName}".`);
        return;
      }
      window.__OMIHUB_PENDING_DELETE_SHOP__ = null;
      try {
        if (window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.connected) {
          const res = await apiRequest('DELETE', '/api/v1/shops/' + encodeURIComponent(shopId));
          if (!res.ok) {
            console.warn('DELETE /api/v1/shops returned status:', res.status);
          }
        }
      } catch (err) {
        console.warn('Error deleting shop via API:', err);
      }

      // Remove row from DOM
      const tr = document.querySelector(`tr[data-shopid="${shopId}"]`);
      if (tr) tr.remove();

      // Remove from in-memory shopList
      const idx = shopList.findIndex(x => x.id === shopId || (x.shopId && x.shopId === shopId));
      if (idx !== -1) {
        shopList.splice(idx, 1);
      }

      // Check if table is now empty
      const tbody = document.getElementById('shop-table-tbody');
      if (tbody && tbody.querySelectorAll('tr[data-shopid]').length === 0) {
        tbody.innerHTML = `
          <tr id="empty-shops-row">
            <td colspan="9" style="text-align:center; padding:48px 20px; color:#64748b;">
              <div style="font-weight:700; font-size:14px; color:#0f172a;">Chưa có gian hàng nào được kết nối</div>
              <div style="font-size:12px; margin-top:4px; margin-bottom:14px;">Bấm nút bên dưới để liên kết gian hàng Shopee, TikTok Shop hoặc Lazada.</div>
              <button class="btn btn-primary" onclick="openShopApiConfigModal('new')">+ Liên kết shop mới ngay</button>
            </td>
          </tr>
        `;
      }

      updateShopTabCounters();
      if (typeof window.renderShopsMobileCards === 'function') {
        window.renderShopsMobileCards(shopList, 'all');
      }
      closeModal('modal-shop-api-config');
      showToast(`Đã xóa gian hàng "${displayName}".`);
    }
    window.confirmDeleteShop = confirmDeleteShop;

    function deleteCurrentShopConfig() {
      const id = document.getElementById('cfg-shop-internal-id').value;
      const s = shopList.find(x => x.id === id);
      const name = s ? s.name : (document.getElementById('cfg-shop-name')?.value || 'Gian hàng');
      confirmDeleteShop(id, name);
    }

    async function saveCurrentShopConfig() {
      const internalId = (document.getElementById('cfg-shop-internal-id')?.value || '').trim();
      const channel = (document.getElementById('cfg-shop-channel')?.value || 'shopee').trim();
      const partnerId = (document.getElementById('cfg-partner-id')?.value || '').trim();
      const partnerKey = (document.getElementById('cfg-partner-key')?.value || '').trim();
      const rawShopId = (document.getElementById('cfg-shop-id')?.value || document.getElementById('cfg-shop-id-input')?.value || '').trim();
      const name = (document.getElementById('cfg-shop-name')?.value || document.getElementById('cfg-shop-name-input')?.value || '').trim();
      const redirectUrl = (document.getElementById('cfg-redirect-url')?.value || '').trim();
      const appCategory = document.getElementById('cfg-cat-inhouse')?.checked ? 'inhouse' : 'thirdparty';
      const environment = document.getElementById('cfg-env-live')?.checked ? 'live' : 'test';

      if (!rawShopId) {
        showToast('Vui lòng nhập Shop ID của gian hàng sàn!');
        return;
      }

      if (partnerId && rawShopId === partnerId) {
        showToast('Shop ID không thể trùng với Partner ID! Shop ID là mã định danh gian hàng từ sàn.');
        return;
      }

      if (rawShopId.startsWith('shop_') || /^\d{13,}$/.test(rawShopId)) {
        showToast('Vui lòng nhập Shop ID thật của sàn, không dùng mã tạm hay timestamp.');
        return;
      }

      const isMaskedOrEmpty = !partnerKey || partnerKey.includes('•') || partnerKey.includes('*') || partnerKey.length < 8;

      const saveBtn = document.getElementById('btn-save-shop-config');
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.innerText = 'Đang lưu hệ thống...';
      }

      const payload = {
        id: internalId || undefined,
        channel: channel,
        shop_id: rawShopId,
        shop_name: name || undefined,
        partner_id: partnerId || undefined,
        partner_key: isMaskedOrEmpty ? undefined : partnerKey,
        redirect_url: redirectUrl || undefined,
        app_category: appCategory,
        environment: environment,
      };

      try {
        const fetchFn = window.apiRequest || apiRequest;
        const res = await fetchFn('POST', '/api/v1/shops', { body: payload });
        if (!res.ok) {
          const errMsg = (typeof res.json?.error === 'object' ? (res.json?.error?.message || res.json?.error?.code) : res.json?.error)
            || res.json?.message
            || `HTTP ${res.status}`;
          if (res.status === 401) {
            showToast('Phiên chưa xác thực (HTTP 401). Vui lòng đăng nhập nhân viên.');
            openOmihubStaffLoginModal();
          } else if (res.status === 403) {
            showToast('Không đủ quyền lưu cấu hình gian hàng (HTTP 403: FORBIDDEN).');
          } else {
            showToast(`Lưu cấu hình thất bại (${res.status}): ${errMsg}`);
          }
          return;
        }

        // Post-save readback verification
        if (typeof hydrateFromLiveApi === 'function') {
          await hydrateFromLiveApi();
        }

        const readbackExists = shopList.some(s => s.channel === channel && s.shopId === rawShopId);
        if (!readbackExists) {
          showToast('Cảnh báo: API đã lưu nhưng chưa đối soát được bản ghi trên hệ thống. Vui lòng kiểm tra lại.');
          return;
        }

        showToast('Đã lưu cấu hình Shop bền vững lên hệ thống!');
        closeModal('modal-shop-api-config');
      } catch (err) {
        showToast(`Lỗi kết nối máy chủ: ${err.message}`);
      } finally {
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.innerText = 'Lưu Cấu Hình';
        }
      }
    }
    window.saveCurrentShopConfig = saveCurrentShopConfig;

    function updateShopSelectorModal() {
      const listEl = document.getElementById('shop-selector-list');
      if (!listEl) return;
      let html = `
        <div class="action-chip" style="padding:10px 14px; width:100%; justify-content:space-between; background:#eff6ff; border-color:#bfdbfe; color:#1e40af; cursor:pointer;" onclick="switchShopFilter('Tất cả shop')">
          <strong>Tất cả shop (${shopList.length} gian hàng liên kết)</strong>
          <span>✓ Đang chọn</span>
        </div>
      `;
      if (shopList.length === 0) {
        html += `
          <div style="text-align:center; padding:16px 8px; color:#64748b; font-size:12px;">
            Chưa có gian hàng nào liên kết. Vui lòng bấm "+ Liên kết shop mới" bên dưới.
          </div>
        `;
      } else {
        shopList.forEach(s => {
          const icon = s.channel === 'shopee' ? '' : (s.channel === 'lazada' ? '' : '');
          const rawName = s.name || '';
          const escapedName = escapeHtml(rawName);
          const safeJsName = rawName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
          html += `
            <div class="action-chip" style="padding:10px 14px; width:100%; justify-content:space-between; cursor:pointer;" onclick="switchShopFilter('${safeJsName}')">
              <span>${icon} <strong>${escapedName}</strong> (${escapeHtml(s.channel)})</span>
              <span style="font-size:11px; color:#16a34a; font-weight:700;">${s.publicPreview ? 'Chỉ xem' : 'Đã kết nối'}</span>
            </div>
          `;
        });
      }
      listEl.innerHTML = html;
    }

    function updateShopTabCounters() {
      const tbody = document.getElementById('shop-table-tbody');
      if (!tbody) return;
      const rows = Array.from(tbody.querySelectorAll('tr[data-shopid]'));
      const total = rows.length;
      const shopeeCount = rows.filter(r => r.getAttribute('data-shoptype') === 'shopee').length;
      const tiktokCount = rows.filter(r => r.getAttribute('data-shoptype') === 'tiktok').length;
      const lazadaCount = rows.filter(r => r.getAttribute('data-shoptype') === 'lazada').length;
      const domesticCount = rows.filter(r => r.getAttribute('data-region') === 'domestic').length;
      const intlCount = rows.filter(r => r.getAttribute('data-region') === 'intl').length;

      const allCounter = document.getElementById('tab-cnt-all') || document.querySelector('.feature-tabs-bar button:nth-child(1) .tab-counter');
      if (allCounter) allCounter.innerText = total;
      const shopeeCounter = document.getElementById('tab-cnt-shopee') || document.querySelector('.feature-tabs-bar button:nth-child(2) .tab-counter');
      if (shopeeCounter) shopeeCounter.innerText = shopeeCount;
      const tiktokCounter = document.getElementById('tab-cnt-tiktok') || document.querySelector('.feature-tabs-bar button:nth-child(3) .tab-counter');
      if (tiktokCounter) tiktokCounter.innerText = tiktokCount;
      const lazadaCounter = document.getElementById('tab-cnt-lazada') || document.querySelector('.feature-tabs-bar button:nth-child(4) .tab-counter');
      if (lazadaCounter) lazadaCounter.innerText = lazadaCount;
      const domesticCounter = document.getElementById('tab-cnt-domestic') || document.querySelector('.feature-tabs-bar button:nth-child(5) .tab-counter');
      if (domesticCounter) domesticCounter.innerText = domesticCount;
      const intlCounter = document.getElementById('tab-cnt-intl') || document.querySelector('.feature-tabs-bar button:nth-child(6) .tab-counter');
      if (intlCounter) intlCounter.innerText = intlCount;

      const subtitle = document.querySelector('#view-shop-list .page-subtitle') || document.getElementById('shop-list-subtitle');
      if (subtitle) {
        subtitle.innerText = total === 0
          ? '0 shop đang kết nối'
          : `${total} shop đang kết nối (Shopee ${shopeeCount}, TikTok ${tiktokCount}, Lazada ${lazadaCount})`;
      }
      const headerChipText = document.getElementById('header-shops-chip-text');
      if (headerChipText) {
        headerChipText.innerText = `${total} Shop sàn`;
      }
      const mobileMenuText = document.getElementById('mobile-menu-shops-text');
      if (mobileMenuText) {
        mobileMenuText.innerText = `Danh Sách Shop Sàn (${total})`;
      }
      if (typeof updateShopSelectorModal === 'function') {
        updateShopSelectorModal();
      }
    }

    // ==========================================
    // CHAT ĐA KÊNH & LAZADA IN-HOUSE IM CHAT
    // ==========================================
    const chatConversations = {
      shopee: {
        channel: 'shopee',
        channelBadge: 'Shopee VN',
        channelClass: 'channel-badge shopee',
        appKey: 'chihuy1984',
        name: 'Nguyễn Văn A',
        shopName: 'Shopee: @KHO GIA DỤNG HCM',
        sub: 'App: chihuy1984 • Phiên chat: #SH-981204',
        tag: 'Hỏi về phích cắm K259',
        userMsg: 'Shop ơi phích cắm này dùng cho nồi chiên không dầu được không?',
        userTime: '09:15',
        replyMsg: 'Dạ chào bạn! Phích cắm K259 chịu tải đến 2500W (10A-250V), hoàn toàn an toàn khi dùng cho nồi chiên không dầu, bếp từ và lò vi sóng ạ!',
        replyTime: '09:16 • AI trả lời tự động',
        phone: '098****123',
        address: 'Quận 1, TP. Hồ Chí Minh',
        orders: '3 đơn',
        spend: '420.000 ₫',
        recentOrder: '<div>Mã: <strong>261119SH001</strong></div><div>1x Phích cắm thông minh K259</div><div style="color:#16a34a; font-weight:600; margin-top:2px;">Đang chuẩn bị hàng</div>'
      },
      lazada: {
        channel: 'lazada',
        channelBadge: 'Lazada VN',
        channelClass: 'channel-badge lazada',
        appKey: '138495 (In-house IM Chat)',
        name: 'Lê Hoàng C',
        shopName: 'Lazada: @HUY VÂN STORE',
        sub: 'App: CHAT FOR SHOPHUYVAN LAZADA (138495) • Token 180 ngày',
        tag: 'Hỏi bảo hành Nồi chiên 8L',
        userMsg: 'Shop ơi mẫu nồi chiên không dầu 8L này bảo hành chính hãng mấy năm vậy shop?',
        userTime: '10:14',
        replyMsg: 'Dạ chào bạn! Bộ nồi chiên không dầu 8L tại gian hàng chính hãng @HUY VÂN STORE trên Lazada hiện được bảo hành chính hãng 24 tháng toàn quốc, lỗi 1 đổi 1 trong 30 ngày tại kho HCM và HN ạ!',
        replyTime: '10:15 • Gửi qua IM Chat API',
        phone: '091****888',
        address: 'Cầu Giấy, TP. Hà Nội',
        orders: '5 đơn',
        spend: '1.850.000 ₫',
        recentOrder: '<div>Mã: <strong>LZD2910482901</strong></div><div>1x Nồi chiên không dầu Huy Vân 8L AirFryer</div><div style="color:#2563eb; font-weight:600; margin-top:2px;">Đang vận chuyển (LEX VN)</div>'
      },
      tiktok: {
        channel: 'tiktok',
        channelBadge: 'TikTok Shop',
        channelClass: 'channel-badge tiktok',
        appKey: '739201982',
        name: 'Trần Thị B',
        shopName: 'TikTok: @HUY VÂN OFFICIAL',
        sub: 'App: TikTok Partner • Phiên chat: #TT-204918',
        tag: 'Hỏi thời gian giao hàng',
        userMsg: 'Giao ra Hà Nội thì khoảng mấy ngày nhận được ạ?',
        userTime: '08:42',
        replyMsg: 'Dạ chào bạn, đơn giao hỏa tốc từ kho HCM ra Hà Nội qua J&T/Shopee Xpress mất 2-3 ngày làm việc bạn nhé!',
        replyTime: '08:45 • Trực tiếp từ kho',
        phone: '093****999',
        address: 'Thanh Xuân, Hà Nội',
        orders: '2 đơn',
        spend: '310.000 ₫',
        recentOrder: '<div>Mã: <strong>TT104928104</strong></div><div>1x Máy xay tỏi ớt mini cầm tay</div><div style="color:#16a34a; font-weight:600; margin-top:2px;">Đã giao thành công</div>'
      }
    };

    let currentChatChannel = 'shopee';

    function selectChatConv(channel) {
      currentChatChannel = channel;
      document.querySelectorAll('.chat-conv-item').forEach(el => {
        el.classList.remove('active');
        el.style.background = '#fff';
      });
      const selected = document.getElementById(`conv-${channel}`);
      if (selected) {
        selected.classList.add('active');
        selected.style.background = (channel === 'lazada' ? '#eff6ff' : (channel === 'shopee' ? '#fff7ed' : '#f8fafc'));
      }

      const d = chatConversations[channel] || chatConversations.shopee;
      document.getElementById('chat-header-title').innerText = `${d.name} (${d.shopName})`;
      document.getElementById('chat-header-sub').innerHTML = d.sub;
      document.getElementById('chat-header-tag').innerText = d.tag;
      document.getElementById('chat-msg-user').innerText = d.userMsg;
      document.getElementById('chat-msg-time').innerText = d.userTime;
      document.getElementById('chat-msg-reply').innerText = d.replyMsg;
      document.getElementById('chat-msg-reply-time').innerText = d.replyTime;

      document.getElementById('cust-name').innerText = d.name;
      document.getElementById('cust-phone').innerText = d.phone;
      document.getElementById('cust-address').innerText = d.address;
      document.getElementById('cust-orders').innerText = d.orders;
      document.getElementById('cust-spend').innerText = d.spend;
      document.getElementById('cust-app-key').innerText = d.appKey;
      document.getElementById('cust-recent-order').innerHTML = d.recentOrder;

      const badge = document.getElementById('cust-channel-badge');
      badge.className = d.channelClass;
      badge.innerText = d.channelBadge;
    }

    function filterChatTab(btn, channel) {
      btn.parentElement.querySelectorAll('.feature-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.querySelectorAll('.chat-conv-item').forEach(item => {
        if (channel === 'all' || item.getAttribute('data-channel') === channel) {
          item.style.display = 'block';
        } else {
          item.style.display = 'none';
        }
      });
    }

    function sendChatMessage() {
      const input = document.getElementById('chat-reply-input');
      const text = input.value.trim();
      if (!text) return;
      input.value = '';

      const stream = document.getElementById('chat-message-stream');
      const bubble = document.createElement('div');
      bubble.style.cssText = 'align-self:flex-end; max-width:75%; background:var(--primary); color:#fff; padding:10px 14px; border-radius:12px; font-size:12.5px;';
      const now = new Date();
      const timeStr = now.getHours().toString().padStart(2, '0') + ':' + now.getMinutes().toString().padStart(2, '0');

      const channelLabel = currentChatChannel === 'lazada' ? 'Lazada IM Chat (/im/message/send)' : 'Open API Chat';
      bubble.innerHTML = `<div>${text}</div><div style="font-size:10px; color:#bfdbfe; text-align:right; margin-top:4px;">${timeStr} • Gửi qua ${channelLabel}</div>`;
      stream.appendChild(bubble);
      stream.scrollTop = stream.scrollHeight;
      showToast(`Đã gửi tin nhắn đến khách hàng qua API ${currentChatChannel.toUpperCase()}!`);
    }

    function recallLastMessage() {
      if (currentChatChannel === 'lazada') {
        showToast('Đang gọi Lazada API /im/message/recall để thu hồi tin nhắn...');
      } else {
        showToast('Đã thu hồi tin nhắn gần nhất');
      }
    }

    function sendLazadaVoucher() {
      if (currentChatChannel === 'lazada') {
        showToast('Đã đính kèm Voucher giảm 30K gian hàng @HUY VÂN STORE vào tin nhắn chat!');
      } else {
        showToast('Đã đính kèm Voucher cửa hàng!');
      }
    }

    // SIMULATE SCANNING
    function simulateScanPageCode() {
      const input = document.getElementById('scan-page-input');
      const val = input.value.trim() || 'SPX' + Math.floor(100000000 + Math.random() * 900000000) + 'VN';
      input.value = '';

      const tbody = document.getElementById('scan-log-tbody');
      const tr = document.createElement('tr');
      const now = new Date();
      const timeStr = now.toTimeString().split(' ')[0];
      tr.innerHTML = `
        <td>${tbody.children.length + 1}</td>
        <td><strong style="color:var(--primary);">${val}</strong></td>
        <td>Shopee Xpress / TikTok</td>
        <td>Sản phẩm gia dụng</td>
        <td>${timeStr}</td>
        <td style="text-align:center;"><span class="status-badge success">Hợp lệ</span></td>
      `;
      tbody.prepend(tr);
      showToast('Đã quét thành công mã vận đơn: ' + val);
    }

    function simulateCopyProduct() {
      const input = document.getElementById('copy-url-input');
      const url = input.value.trim() || 'https://shopee.vn/product/k259-phich-cam';
      input.value = '';
      showToast('Đang crawl ảnh HD & thông số từ: ' + url);
      setTimeout(() => {
        showToast('Đã sao chép thành công sản phẩm vào hàng đợi đăng bán!');
      }, 1500);
    }

    function toggleScanSound() {
      showToast('Đã đổi chế độ âm thanh quét');
    }

    // MODALS & TOOLTIPS
    function openModal(id) { document.getElementById(id)?.classList.add('open'); }
    function closeModal(id) { document.getElementById(id)?.classList.remove('open'); }
    function switchShopFilter(name) {
      var label = String(name || 'Tất cả shop').trim() || 'Tất cả shop';
      var activeShopLabel = document.getElementById('active-shop-label');
      if (activeShopLabel) activeShopLabel.innerText = label;
      closeModal('modal-shop-selector');

      var targetShopId = 'all';
      if (label !== 'Tất cả shop' && Array.isArray(window.shopList)) {
        var matchedShop = window.shopList.find(function (s) {
          return s && (s.shopId === label || s.name === label || s.id === label);
        });
        targetShopId = matchedShop && matchedShop.shopId ? matchedShop.shopId : label;
      }
      if (window.OmiHubSalesReport && typeof window.OmiHubSalesReport.setShopFilter === 'function') {
        window.OmiHubSalesReport.setShopFilter(targetShopId);
      }
      showToast('Lọc theo: ' + label);
    }
    function connectShopAccount(s) {
      closeModal('modal-connect-shop');
      showToast('Đang kết nối ' + s + '...');
      setTimeout(() => showToast('Kết nối ' + s + ' thành công!'), 1500);
    }
    function applyCustomDate() {
      const fInput = document.getElementById('input-date-from') || document.getElementById('r35-sales-from');
      const tInput = document.getElementById('input-date-to') || document.getElementById('r35-sales-to');
      const f = fInput ? fInput.value : '';
      const t = tInput ? tInput.value : '';
      const activeDateEl = document.getElementById('active-date-display');
      if (activeDateEl) activeDateEl.innerText = f + ' — ' + t;
      closeModal('modal-date-picker');
      if (window.OmiHubSalesReport && typeof window.OmiHubSalesReport.applyCustomDates === 'function') {
        window.OmiHubSalesReport.applyCustomDates(f, t);
      }
      showToast('Áp dụng khoảng ngày: ' + f + ' đến ' + t);
    }

    function showChartTip(e, date, rev, sold, cancel) {
      const tip = document.getElementById('chart-tooltip');
      tip.innerHTML = `
        <div style="font-weight:700; color:#38bdf8; margin-bottom:4px;">${date}</div>
        <div>Doanh thu: <strong>${rev}</strong></div>
        <div>Đơn đã bán: <strong>${sold} đơn</strong></div>
        <div>Đơn hoàn/huỷ: <strong>${cancel} đơn</strong></div>
      `;
      tip.style.display = 'block';
      const rect = document.getElementById('chart-container').getBoundingClientRect();
      tip.style.left = Math.min(e.clientX - rect.left + 10, rect.width - 160) + 'px';
      tip.style.top = Math.max(10, e.clientY - rect.top - 80) + 'px';
    }
    function hideChartTip() { document.getElementById('chart-tooltip').style.display = 'none'; }

    function showToast(msg, duration = 2400) {
      const c = document.getElementById('toast-container');
      if (!c) return;
      // Cap at 3 toasts max
      while (c.children.length >= 3) {
        c.removeChild(c.firstChild);
      }
      const t = document.createElement('div');
      t.className = 'toast';
      t.style.cursor = 'pointer';
      t.innerHTML = `<span></span> <span style="flex:1;">${msg}</span> <span style="font-size:11px; opacity:0.5; margin-left:6px;" onclick="this.parentElement.remove()">✕</span>`;
      t.onclick = () => {
        t.style.opacity = '0';
        t.style.transform = 'translateY(10px)';
        setTimeout(() => t.remove(), 200);
      };
      c.appendChild(t);
      setTimeout(() => {
        if (t.parentElement) {
          t.style.opacity = '0';
          t.style.transform = 'translateY(10px)';
          t.style.transition = 'all 0.25s ease';
          setTimeout(() => { if (t.parentElement) t.remove(); }, 250);
        }
      }, duration);
    }

    // Laser scan animation
    const style = document.createElement('style');
    style.innerHTML = `
      @keyframes scanBeam {
        0% { top: 15%; opacity: 0.4; }
        50% { top: 80%; opacity: 1; }
        100% { top: 15%; opacity: 0.4; }
      }
    `;
    document.head.appendChild(style);


    // SUB-FEATURE SWITCHERS & INTERACTIONS
    function switchReturnTab(btn, tab) {
      btn.parentElement.querySelectorAll('.feature-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      showToast('Chuyển tab trả hàng: ' + btn.innerText.trim());
    }

    function filterReturnSub(btn, sub) {
      btn.parentElement.querySelectorAll('.feature-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      showToast('Lọc đơn hoàn: ' + btn.innerText.trim());
    }

    // POS LOGIC
    window.posCart = [];
    var posCart = window.posCart;

    function addPosItem(sku, name, price) {
      const existing = posCart.find(i => i.sku === sku);
      if (existing) {
        existing.qty += 1;
      } else {
        posCart.push({ sku, name, price, qty: 1 });
      }
      renderPosCart();
      showToast('Đã thêm ' + sku + ' vào giỏ hàng POS');
    }

    function addPosSku(val) {
      if (!val) return;
      val = val.trim().toUpperCase();
      document.getElementById('pos-barcode-input').value = '';
      if (val === 'K259') addPosItem('K259', 'Phích cắm chuyển đổi', 37400);
      else if (val === 'K258') addPosItem('K258', 'Bộ tua vít 24 chi tiết', 70000);
      else if (val === 'H168') addPosItem('H168', 'Kệ nhà tắm inox 304', 159000);
      else if (val === 'H55') addPosItem('H55', 'Dụng cụ gọt hoa quả', 90000);
      else {
        addPosItem(val, 'Sản phẩm ' + val, 50000);
      }
    }

    function renderPosCart() {
      const container = document.getElementById('pos-cart-items');
      if (!container) return;
      container.innerHTML = '';
      if (!posCart || posCart.length === 0) {
        container.innerHTML = '<div style="text-align:center; padding:24px 10px; color:#94a3b8; font-size:12px;">Giỏ hàng trống</div>';
        const sub = document.getElementById('pos-subtotal');
        if (sub) sub.innerText = '0 ₫';
        const tot = document.getElementById('pos-total');
        if (tot) tot.innerText = '0 ₫';
        return;
      }
      let sum = 0;
      posCart.forEach((item, idx) => {
        sum += item.price * item.qty;
        const div = document.createElement('div');
        div.style = 'display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; font-size:12px;';
        div.innerHTML = `
          <div>
            <div style="font-weight:600;">${item.sku} - ${item.name}</div>
            <div style="color:#64748b;">${item.qty} x ${item.price.toLocaleString('vi-VN')} ₫</div>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            <strong>${(item.price * item.qty).toLocaleString('vi-VN')} ₫</strong>
            <button onclick="posCart.splice(${idx},1); renderPosCart();" style="border:none; background:transparent; color:#ef4444; cursor:pointer;">✕</button>
          </div>
        `;
        container.appendChild(div);
      });
      document.getElementById('pos-subtotal').innerText = sum.toLocaleString('vi-VN') + ' ₫';
      document.getElementById('pos-total').innerText = sum.toLocaleString('vi-VN') + ' ₫';
    }

    function completePosOrder() {
      showToast('Đã thanh toán thành công đơn hàng POS! Đang in hoá đơn...');
      posCart = [];
      renderPosCart();
    }

    // ORDER FULFILLMENT INTERACTIVE HANDLERS & TABLE RENDERING
    var currentOrderMainStatus = window.currentOrderMainStatus;
    var currentOrderSubStatus = window.currentOrderSubStatus;

    function filterOrderMainTab(btn, mainStatus) {
      window.currentOrderMainStatus = mainStatus;
      currentOrderMainStatus = mainStatus;
      btn.parentElement.querySelectorAll('.feature-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      const subBar = document.getElementById('order-sub-tabs-bar');
      if (mainStatus === 'cho-lay-hang') {
        if (subBar) subBar.style.display = 'flex';
      } else {
        if (subBar) subBar.style.display = 'none';
      }

      applyOrderFilters();
      showToast('Lọc đơn hàng: ' + btn.innerText.trim());
    }

    function filterOrderSubTab(btn, subStatus) {
      window.currentOrderSubStatus = subStatus;
      currentOrderSubStatus = subStatus;
      btn.parentElement.querySelectorAll('.feature-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      renderOrderFulfillmentToolbar(subStatus);
      applyOrderFilters();
      showToast('Tiến trình kho: ' + btn.innerText.trim());
    }


window.setDeviceMode = setDeviceMode;
window.toggleBrandTheme = toggleBrandTheme;
window.toggleSidebarCollapse = toggleSidebarCollapse;
window.toggleMenuGroup = toggleMenuGroup;
window.toggleMobileDrawer = toggleMobileDrawer;
window.setDateFilter = setDateFilter;
window.updateMetrics = updateMetrics;
window.filterOrderTab = filterOrderTab;
window.filterOrderSearch = filterOrderSearch;
window.toggleSelectAllOrders = toggleSelectAllOrders;
window.updateSelectedOrders = updateSelectedOrders;
window.updateSelectedOrdersCount = updateSelectedOrders;
window.filterProductTab = filterProductTab;
window.filterProductSearch = filterProductSearch;
window.filterShopTab = filterShopTab;
window.selectChannel = selectChannel;
window.selectTikTokConnectMode = selectTikTokConnectMode;
window.onTikTokModalShopChange = onTikTokModalShopChange;
window.openTikTokSellerCenterDirect = openTikTokSellerCenterDirect;
window.verifyTikTokSellerModalSession = verifyTikTokSellerModalSession;
window.openTikTokCsvFromModal = openTikTokCsvFromModal;
window.openShopApiConfigModal = openShopApiConfigModal;
window.updateApiConfigChannel = updateApiConfigChannel;
window.updateOAuthUrlPreview = updateOAuthUrlPreview;
window.copyShopeeAuthUrl = copyShopeeAuthUrl;
window.openShopeeAuthWindow = openShopeeAuthWindow;
window.testShopeeApiPing = testShopeeApiPing;
window.toggleShopSync = toggleShopSync;
window.deleteCurrentShopConfig = deleteCurrentShopConfig;
window.updateShopSelectorModal = updateShopSelectorModal;
window.updateShopTabCounters = updateShopTabCounters;
window.selectChatConv = selectChatConv;
window.filterChatTab = filterChatTab;
window.sendChatMessage = sendChatMessage;
window.recallLastMessage = recallLastMessage;
window.sendLazadaVoucher = sendLazadaVoucher;
window.simulateScanPageCode = simulateScanPageCode;
window.simulateCopyProduct = simulateCopyProduct;
window.toggleScanSound = toggleScanSound;
window.openModal = openModal;
window.closeModal = closeModal;
window.switchShopFilter = switchShopFilter;
window.connectShopAccount = connectShopAccount;
window.applyCustomDate = applyCustomDate;
window.showChartTip = showChartTip;
window.hideChartTip = hideChartTip;
window.showToast = showToast;
window.switchReturnTab = switchReturnTab;
window.filterReturnSub = filterReturnSub;
window.addPosItem = addPosItem;
window.addPosSku = addPosSku;
window.renderPosCart = renderPosCart;
window.completePosOrder = completePosOrder;
window.filterOrderMainTab = filterOrderMainTab;
window.filterOrderSubTab = filterOrderSubTab;
