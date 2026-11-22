/**
 * =========================================================================
 * OMIHUB ERP — TIKTOK CHROME SELLER CENTER BRIDGE UI (R35 Phase C & D)
 * File: analytics/apps/fe/js/channels/tiktok-chrome-connect.js
 * 11 Canonical Bridge States · Isolated Profile Launch Notice · Mobile Fallback
 * =========================================================================
 */
(function (window) {
  'use strict';

  const state = {
    shopId: 'shopB',
    bridgeData: null,
    loading: false,
    _loaded: false,
    csvOrders: [],
  };

  function escapeHtml(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isMobileIos() {
    const ua = navigator.userAgent || '';
    return window.innerWidth <= 768 || /(iPhone|iPad|iPod)/i.test(ua);
  }

  function getAuthToken() {
    try {
      return (
        window.localStorage.getItem('omihub_staff_token') ||
        window.localStorage.getItem('shv_admin_token') ||
        ''
      );
    } catch (_) {
      return '';
    }
  }

  async function apiRequest(method, path, options) {
    const opts = options || {};
    if (window.omihubLiveApi && typeof window.omihubLiveApi.request === 'function') {
      return window.omihubLiveApi.request(method, path, opts);
    }
    const base = window.__OMIHUB_API_BASE__ || '';
    const url = `${base}${path}`;
    const headers = Object.assign(
      {
        'Content-Type': 'application/json',
      },
      opts.headers || {}
    );
    const token = getAuthToken();
    if (token && !headers['Authorization']) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const init = {
      method: method,
      headers: headers,
    };
    if (opts.body !== undefined) {
      init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }

    const res = await fetch(url, init);
    const json = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, json: json };
  }

  function ensureMount() {
    let mount = document.getElementById('tiktok-chrome-connect-mount');
    if (mount) return mount;
    const viewShop = document.getElementById('view-shop-list');
    if (!viewShop) return null;
    mount = document.createElement('div');
    mount.id = 'tiktok-chrome-connect-mount';
    mount.className = 'r35-module-root';
    viewShop.insertBefore(mount, viewShop.firstChild);
    return mount;
  }

  function getStatusBadge(status) {
    switch (status) {
      case 'CONNECTED_VERIFIED':
        return '<span class="r35-badge r35-badge-verified">🟢 Đã kết nối & Đồng bộ</span>';
      case 'COLLECTOR_HEARTBEAT_ONLY':
        return '<span class="r35-badge r35-badge-warn">🟡 Có tín hiệu máy tính (Chưa xác minh Seller Center)</span>';
      case 'WAITING_USER_LOGIN':
        return '<span class="r35-badge r35-badge-warn">🟡 Chờ người dùng đăng nhập</span>';
      case 'SYNCING_READ_ONLY':
        return '<span class="r35-badge r35-badge-verified">🔄 Đang đọc dữ liệu</span>';
      case 'PAUSED_PC_OFFLINE':
        return '<span class="r35-badge r35-badge-warn">⏸️ Máy tính offline (Chờ bật Chrome)</span>';
      case 'REAUTH_REQUIRED':
        return '<span class="r35-badge r35-badge-missing">⚠️ Cần đăng nhập lại</span>';
      case 'SESSION_EXPIRED':
        return '<span class="r35-badge r35-badge-missing">🔴 Phiên đã hết hạn</span>';
      case 'SYNC_STALE':
        return '<span class="r35-badge r35-badge-warn">⏳ Đồng bộ chậm (>24h)</span>';
      case 'SYNC_ERROR':
        return '<span class="r35-badge r35-badge-missing">✕ Lỗi đồng bộ</span>';
      case 'DISCONNECTED':
        return '<span class="r35-badge">⚪ Đã ngắt kết nối</span>';
      default:
        return '<span class="r35-badge">Chưa kết nối</span>';
    }
  }

  function renderCard() {
    const root = ensureMount();
    if (!root) return;

    const data = state.bridgeData || {
      shopId: state.shopId,
      storedStatus: 'NOT_CONNECTED',
      effectiveStatus: 'NOT_CONNECTED',
      profileKey: 'Chưa khởi tạo',
      maskedAccountIdentity: null,
      lastHeartbeatAt: null,
      lastSuccessAt: null,
      lastError: null,
    };

    const isIos = isMobileIos();
    const status = data.effectiveStatus || data.storedStatus || data.status || 'NOT_CONNECTED';

    root.innerHTML = `
      <div class="r35-card" style="border-left:4px solid #0f172a;">
        <div class="r35-header-bar">
          <div>
            <div style="display:flex;align-items:center;gap:8px;">
              <h3 style="margin:0;font-size:16px;color:#0f172a;">🎵 TikTok Shop Seller Center Bridge (Isolated Chrome Session)</h3>
              ${getStatusBadge(status)}
            </div>
            <div style="font-size:12.5px;color:#64748b;margin-top:4px;">
              Profile cô lập: <code>${escapeHtml(data.profileKey)}</code> · Không lưu cookie/mật khẩu vào cơ sở dữ liệu
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="r35-btn" onclick="window.OmiHubTikTokBridge.openCsvModal()">📁 Nhập đơn bằng CSV</button>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(200px, 1fr));gap:12px;margin:14px 0;background:#f8fafc;padding:12px;border-radius:8px;">
          <div>
            <div style="font-size:11.5px;color:#64748b;">Tài khoản đăng nhập</div>
            <div style="font-weight:600;font-size:13px;color:#0f172a;">${escapeHtml(data.maskedAccountIdentity || 'Chưa nhận diện')}</div>
          </div>
          <div>
            <div style="font-size:11.5px;color:#64748b;">Lần cuối nhận tín hiệu (Heartbeat)</div>
            <div style="font-weight:600;font-size:13px;color:#0f172a;">${data.lastHeartbeatAt ? new Date(data.lastHeartbeatAt).toLocaleString('vi-VN') : 'Chưa có'}</div>
          </div>
          <div>
            <div style="font-size:11.5px;color:#64748b;">Lần đồng bộ thành công gần nhất</div>
            <div style="font-weight:600;font-size:13px;color:#0f172a;">${data.lastSuccessAt ? new Date(data.lastSuccessAt).toLocaleString('vi-VN') : 'Chưa có'}</div>
          </div>
          ${data.lastError ? `
            <div style="grid-column:1/-1;color:#dc2626;font-size:12px;">
              ⚠️ Lỗi: ${escapeHtml(data.lastError)}
            </div>
          ` : ''}
        </div>

        <!-- Controls: Desktop vs iPhone Safari -->
        <div class="r35-toolbar" style="margin-top:10px;">
          ${isIos ? `
            <div style="flex:1;font-size:12.5px;color:#64748b;background:#eff6ff;padding:8px 12px;border-radius:6px;">
              📱 <strong>Chế độ iPhone Safari:</strong> Để đảm bảo an toàn, việc đăng nhập Seller Center phải thực hiện trên máy tính có trình duyệt Chrome cô lập.
            </div>
            <button type="button" id="r35-btn-bridge-reauth-mobile" class="r35-btn r35-btn-primary" onclick="window.OmiHubTikTokBridge.requestReauthMobile()">
              Yêu cầu đăng nhập lại trên máy tính
            </button>
            <button type="button" id="r35-btn-bridge-disconnect-mobile" class="r35-btn" style="color:#dc2626;" onclick="window.OmiHubTikTokBridge.disconnect()">
              Ngắt kết nối
            </button>
          ` : `
            <button type="button" id="r35-btn-bridge-connect" class="r35-btn r35-btn-primary" onclick="window.OmiHubTikTokBridge.connect()">
              1. Kết nối bằng Chrome
            </button>
            <a href="https://seller-vn.tiktok.com" target="_blank" rel="noopener noreferrer" class="r35-btn" style="text-decoration:none;display:inline-flex;align-items:center;">
              2. Mở Seller Center ↗
            </a>
            <button type="button" id="r35-btn-bridge-verify" class="r35-btn" onclick="window.OmiHubTikTokBridge.verifySession()">
              3. Kiểm tra phiên
            </button>
            <button type="button" id="r35-btn-bridge-sync" class="r35-btn" onclick="window.OmiHubTikTokBridge.syncReadOnly()">
              4. Đồng bộ thử chỉ đọc
            </button>
            <button type="button" id="r35-btn-bridge-reauth" class="r35-btn" onclick="window.OmiHubTikTokBridge.reauth()">
              Đăng nhập lại
            </button>
            <button type="button" id="r35-btn-bridge-disconnect" class="r35-btn" style="color:#dc2626;" onclick="window.OmiHubTikTokBridge.disconnect()">
              Ngắt kết nối
            </button>
          `}
        </div>

        <div id="r35-bridge-launch-notice" style="${state._launchNoticeHtml ? 'display:block;' : 'display:none;'}margin-top:12px;padding:12px;background:#fffbeb;border:1px solid #fef3c7;border-radius:6px;font-size:12.5px;line-height:1.5;">${state._launchNoticeHtml || ''}</div>
      </div>

      <!-- CSV Import Modal -->
      <div id="r35-modal-tiktok-csv" class="r35-modal-backdrop" style="display:none;">
        <div class="r35-modal" style="max-width:550px;">
          <div class="r35-modal-header">
            <h3 style="margin:0;font-size:16px;">Nhập đơn hàng TikTok từ file CSV</h3>
            <button type="button" class="r35-btn r35-btn-sm" onclick="window.OmiHubTikTokBridge.closeCsvModal()">✕</button>
          </div>
          <div class="r35-modal-body">
            <div style="font-size:12.5px;color:#64748b;margin-bottom:12px;">
              Chọn file CSV xuất từ TikTok Shop Seller Center. Hệ thống sẽ kiểm tra và nhập đơn tự động.
            </div>
            <input type="file" id="r35-tiktok-csv-file" accept=".csv" class="r35-input" onchange="window.OmiHubTikTokBridge.onCsvFileSelected(event)" />
            <div style="margin:10px 0 4px 0;font-size:12px;color:#64748b;">Hoặc dán trực tiếp nội dung CSV vào ô dưới:</div>
            <textarea id="tt-csv-textarea" class="r35-input" style="height:80px;font-family:monospace;font-size:12px;" placeholder="Order ID,Order Status,SKU ID,Quantity..."></textarea>
            <button type="button" id="btn-tt-csv-preview" class="r35-btn r35-btn-sm" style="margin-top:6px;" onclick="window.OmiHubTikTokBridge.previewCsvText()">Xem trước CSV</button>
            <div id="r35-csv-preview-info" style="margin-top:12px;font-size:12.5px;"></div>
          </div>
          <div class="r35-modal-footer">
            <button type="button" class="r35-btn" onclick="window.OmiHubTikTokBridge.closeCsvModal()">Đóng</button>
            <button type="button" id="r35-btn-csv-commit" class="r35-btn r35-btn-primary" style="display:none;" onclick="window.OmiHubTikTokBridge.commitCsv()">Xác nhận nhập đơn</button>
          </div>
        </div>
      </div>
    `;
  }

  async function loadStatus() {
    state._loaded = true;
    state.loading = true;
    try {
      const res = await apiRequest('GET', `/api/v1/channels/tiktok/bridge/status?shopId=${encodeURIComponent(state.shopId)}`);
      if (res.ok && res.json.data) {
        state.bridgeData = res.json.data;
      }
    } catch (err) {
      console.error('Failed to load TikTok bridge status:', err);
    } finally {
      state.loading = false;
      renderCard();
    }
  }

  // Public Controller API
  window.OmiHubTikTokBridge = {
    init: function (shopId) {
      if (shopId) state.shopId = shopId;
      renderCard();
      const panel = document.getElementById('view-shop-list');
      if (panel && panel.style.display !== 'none') {
        state._loaded = true;
        return loadStatus();
      }
    },
    ensureLoaded: function () {
      if (!state._loaded && !state.loading) {
        state._loaded = true;
        return loadStatus();
      }
    },
    refresh: function () {
      return loadStatus();
    },
    connect: async function () {
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/connect', {
        body: { shopId: state.shopId },
      });
      if (res.ok && res.json.data) {
        const spec = res.json.data.launchSpec || res.json.data || {};
        const argsText = escapeHtml((spec.chromeArgs || []).join(' '));
        const profileKeyText = escapeHtml(res.json.data.profileKey || spec.profileKey || '');
        state._launchNoticeHtml = `
          <strong>Hướng dẫn mở Chrome cô lập (Thao tác thủ công trên PC):</strong><br/>
          Trình duyệt web không tự khởi chạy Chrome. Vui lòng copy lệnh sau để mở profile cô lập${profileKeyText ? ` (<code>${profileKeyText}</code>)` : ''} và tự đăng nhập Seller Center:<br/>
          <pre style="background:#0f172a;color:#f8fafc;padding:8px;border-radius:4px;overflow-x:auto;margin:6px 0;">google-chrome / chrome.exe ${argsText}</pre>
          <em>Lưu ý: Hệ thống không thu thập mật khẩu hay cookie. Trạng thái chỉ chuyển sang Đã kết nối sau khi collector xác thực HMAC gửi bằng chứng phiên Seller Center hợp lệ.</em>
        `;
        if (res.json.data) state.bridgeData = res.json.data;
        await loadStatus();
      } else {
        if (typeof window.showToast === 'function') {
          window.showToast(res.json.error?.message || 'Lỗi kết nối');
        }
      }
    },
    verifySession: async function () {
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/verify-session', {
        body: { shopId: state.shopId },
      });
      if (res.ok) {
        if (res.json.data) state.bridgeData = res.json.data;
        await loadStatus();
        if (typeof window.showToast === 'function') {
          const d = res.json.data || {};
          const msg = d.verified
            ? '🟢 Phiên Seller Center đã được xác minh hợp lệ'
            : d.status === 'COLLECTOR_HEARTBEAT_ONLY'
              ? '🟡 Máy tính có tín hiệu nhưng chưa xác minh đăng nhập Seller Center'
              : `🟡 Chưa xác minh được phiên Seller Center (${d.reason || d.status || 'chưa có tín hiệu'})`;
          window.showToast(msg);
        }
      } else {
        if (typeof window.showToast === 'function') {
          window.showToast(res.json.error?.message || 'Lỗi kiểm tra');
        }
      }
    },
    syncReadOnly: async function () {
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/sync-readonly', {
        body: { shopId: state.shopId },
      });
      if (res.ok) {
        if (res.json.data) state.bridgeData = res.json.data;
        await loadStatus();
        if (typeof window.showToast === 'function') {
          window.showToast(
            res.json.data?.note ||
              'Worker không tự kéo đơn trực tiếp — đồng bộ khi collector đẩy snapshot HMAC hoặc nhập CSV'
          );
        }
      } else {
        if (typeof window.showToast === 'function') {
          window.showToast(res.json.error?.message || 'Lỗi đồng bộ');
        }
      }
    },
    reauth: async function () {
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/reauth', {
        body: { shopId: state.shopId, requestedFrom: 'web' },
      });
      if (res.ok) {
        if (res.json.data) state.bridgeData = res.json.data;
        await loadStatus();
        if (typeof window.showToast === 'function') {
          window.showToast('⚠️ Đã chuyển trạng thái sang CẦN ĐĂNG NHẬP LẠI');
        }
      }
    },
    requestReauthMobile: async function () {
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/reauth', {
        body: { shopId: state.shopId, requestedFrom: 'iphone_safari' },
      });
      if (res.ok) {
        if (res.json.data) state.bridgeData = res.json.data;
        await loadStatus();
        if (typeof window.showToast === 'function') {
          window.showToast('📱 Đã gửi thông báo yêu cầu đăng nhập lại.');
        }
      }
    },
    disconnect: async function () {
      if (typeof confirm === 'function' && !confirm('Bạn có chắc chắn muốn ngắt kết nối Seller Center Bridge? (Đơn hàng và tồn kho hiện tại sẽ không bị ảnh hưởng)')) {
        return;
      }
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/bridge/disconnect', {
        body: { shopId: state.shopId, confirmed: true },
      });
      if (res.ok) {
        if (res.json.data) state.bridgeData = res.json.data;
        await loadStatus();
        if (typeof window.showToast === 'function') {
          window.showToast('⚪ Đã ngắt kết nối an toàn.');
        }
      } else {
        if (typeof window.showToast === 'function') {
          window.showToast(res.json.error?.message || 'Lỗi ngắt kết nối');
        }
      }
    },
    openCsvModal: function () {
      document.getElementById('r35-modal-tiktok-csv').style.display = 'flex';
      document.getElementById('r35-csv-preview-info').innerHTML = '';
      document.getElementById('r35-btn-csv-commit').style.display = 'none';
    },
    closeCsvModal: function () {
      document.getElementById('r35-modal-tiktok-csv').style.display = 'none';
    },
    onCsvFileSelected: function (event) {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async function (e) {
        const text = e.target.result;
        // Preview CSV import
        const res = await apiRequest('POST', '/api/v1/channels/tiktok/import-csv', {
          body: { shopId: state.shopId, csvText: text, commit: false },
        });
        const info = document.getElementById('r35-csv-preview-info');
        if (res.ok && res.json.data) {
          const d = res.json.data;
          info.innerHTML = `<span style="color:#16a34a;font-weight:600;">✓ Đã đọc ${d.totalOrders || 0} đơn hàng từ file CSV. Sẵn sàng nhập.</span>`;
          state._pendingCsvText = text;
          document.getElementById('r35-btn-csv-commit').style.display = 'inline-block';
        } else {
          info.innerHTML = `<span style="color:#dc2626;">✕ File CSV không hợp lệ hoặc không đúng mẫu TikTok Seller Center.</span>`;
          document.getElementById('r35-btn-csv-commit').style.display = 'none';
        }
      };
      reader.readAsText(file);
    },
    previewCsvText: async function () {
      const text = (document.getElementById('tt-csv-textarea')?.value || '').trim();
      if (!text) return;
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/import-csv', {
        body: { shopId: state.shopId, csvText: text, commit: false },
      });
      const info = document.getElementById('r35-csv-preview-info');
      if (res.ok && res.json.data) {
        const d = res.json.data;
        info.innerHTML = `<span style="color:#16a34a;font-weight:600;">✓ Đã đọc ${d.totalOrders || 1} đơn hàng từ file CSV. Sẵn sàng nhập.</span>`;
        state._pendingCsvText = text;
        document.getElementById('r35-btn-csv-commit').style.display = 'inline-block';
      } else {
        info.innerHTML = `<span style="color:#dc2626;">✕ File CSV không hợp lệ hoặc không đúng mẫu TikTok Seller Center.</span>`;
        document.getElementById('r35-btn-csv-commit').style.display = 'none';
      }
    },
    commitCsv: async function () {
      const text = state._pendingCsvText || (document.getElementById('tt-csv-textarea')?.value || '').trim();
      if (!text) return;
      const res = await apiRequest('POST', '/api/v1/channels/tiktok/import-csv', {
        body: { shopId: state.shopId, csvText: text, commit: true },
      });
      if (res.ok) {
        state._pendingCsvText = null;
        window.OmiHubTikTokBridge.closeCsvModal();
        loadStatus();
      } else {
        alert(res.json.error?.message || 'Lỗi nhập đơn CSV');
      }
    },
    getState: function () {
      return Object.assign({}, state);
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      if (document.getElementById('view-shop-list')) {
        window.OmiHubTikTokBridge.init();
      }
    });
  } else {
    if (document.getElementById('view-shop-list')) {
      window.OmiHubTikTokBridge.init();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
