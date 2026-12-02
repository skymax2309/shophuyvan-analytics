/**
 * OmiHub ERP — Owner One-Time Password Setup, Logout & Legacy Staff Purge UI (R39 P0)
 *
 * Security invariants:
 * - Captures `?owner_setup_token=` ONLY in memory (never localStorage/sessionStorage/console)
 *   and immediately scrubs the URL query param via history.replaceState.
 * - Distinguishes Edge Health vs Staff Authentication vs Shop OAuth status honestly.
 * - Never displays a static hardcoded owner email when unauthenticated.
 */
(function (window, document) {
  'use strict';

  var pendingSetupToken = null;
  var isProcessingSetupToken = false;
  var currentProfile = null;
  var currentOwnerStatus = null;
  var ownerSetupEndpointUnavailable = false;

  function getOwnerSetupFlag() {
    var shell = typeof window !== 'undefined' ? window.__OMIHUB_AUTH_SHELL__ : null;
    if (shell && shell.features && typeof shell.features.ownerSetupEnabled === 'boolean') {
      return shell.features.ownerSetupEnabled;
    }
    return null;
  }

  function esc(str) {
    if (str === undefined || str === null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function requester() {
    return window.apiRequest || (window.omihubLiveApi && window.omihubLiveApi.request);
  }

  function extractErr(res, fallback) {
    var json = res && res.json;
    if (json && json.error) {
      if (typeof json.error === 'object') {
        return json.error.message || json.error.code || fallback;
      }
      return String(json.error);
    }
    return (json && json.message) || fallback;
  }

  function formatEpochVn(epochMs) {
    var num = Number(epochMs);
    if (!Number.isFinite(num) || num <= 0) return '—';
    try {
      return new Date(num).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
    } catch (_) {
      return new Date(num).toLocaleString('vi-VN');
    }
  }

  function ensureOwnerSetupModalMounted() {
    var existing = document.getElementById('modal-owner-password-setup');
    if (existing) return existing;

    var wrapper = document.createElement('div');
    wrapper.className = 'modal-backdrop';
    wrapper.id = 'modal-owner-password-setup';
    wrapper.innerHTML =
      '<div class="modal-box" style="max-width:460px;">' +
        '<div class="modal-header">' +
          '<div class="modal-title">Thiết lập mật khẩu Chủ sở hữu OmiHub</div>' +
          '<button type="button" class="modal-close" id="btn-close-owner-setup-modal">✕</button>' +
        '</div>' +
        '<div class="modal-body">' +
          '<div id="owner-setup-verify-info" style="padding:10px 12px; border-radius:8px; background:#eff6ff; border:1px solid #bfdbfe; color:#1e3a8a; font-size:12px; margin-bottom:12px;">' +
            'Đang xác thực liên kết một lần...' +
          '</div>' +
          '<form id="owner-setup-form" autocomplete="off">' +
            '<div class="form-group">' +
              '<label class="form-label">Họ tên hiển thị (tùy chọn)</label>' +
              '<input type="text" class="form-input" id="owner-setup-full-name" placeholder="Ví dụ: Chủ Shop Huy Vân" autocomplete="name" />' +
            '</div>' +
            '<div class="form-group">' +
              '<label class="form-label">Mật khẩu mới (tối thiểu 10 ký tự)</label>' +
              '<input type="password" class="form-input" id="owner-setup-new-password" placeholder="Nhập mật khẩu mới tối thiểu 10 ký tự" autocomplete="new-password" />' +
            '</div>' +
            '<div class="form-group">' +
              '<label class="form-label">Nhập lại mật khẩu mới</label>' +
              '<input type="password" class="form-input" id="owner-setup-confirm-password" placeholder="Nhập lại mật khẩu để xác nhận" autocomplete="new-password" />' +
            '</div>' +
            '<div id="owner-setup-alert" style="display:none; padding:8px 12px; border-radius:6px; font-size:12px; margin-bottom:10px;"></div>' +
            '<div style="display:flex; justify-content:flex-end; gap:8px; margin-top:12px;">' +
              '<button type="button" class="btn btn-secondary" id="btn-cancel-owner-setup">Đóng</button>' +
              '<button type="submit" class="btn btn-primary" id="btn-submit-owner-setup">Lưu mật khẩu & Đăng nhập</button>' +
            '</div>' +
          '</form>' +
        '</div>' +
      '</div>';

    document.body.appendChild(wrapper);

    var closeModalFn = function () {
      wrapper.classList.remove('open');
      if (typeof window.closeModal === 'function') {
        window.closeModal('modal-owner-password-setup');
      }
    };
    document.getElementById('btn-close-owner-setup-modal')?.addEventListener('click', closeModalFn);
    document.getElementById('btn-cancel-owner-setup')?.addEventListener('click', closeModalFn);
    document.getElementById('owner-setup-form')?.addEventListener('submit', submitOwnerSetupForm);
    return wrapper;
  }

  function showSetupAlert(message, isError) {
    var alertEl = document.getElementById('owner-setup-alert');
    if (!alertEl) return;
    alertEl.style.display = 'block';
    alertEl.style.background = isError ? '#fef2f2' : '#ecfdf5';
    alertEl.style.color = isError ? '#b91c1c' : '#047857';
    alertEl.style.border = isError ? '1px solid #fecaca' : '1px solid #a7f3d0';
    alertEl.textContent = message;
  }

  function setSetupInputsDisabled(disabled) {
    ['owner-setup-full-name', 'owner-setup-new-password', 'owner-setup-confirm-password', 'btn-submit-owner-setup'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.disabled = disabled;
    });
  }

  async function processInitialSetupTokenInUrl() {
    if (isProcessingSetupToken) return false;

    try {
      var url = new URL(window.location.href);
      var queryToken = (url.searchParams.get('owner_setup_token') || '').trim();
      var hashMatch = (window.location.hash || '').match(/[#&]owner_setup_token=([^&]+)/);
      var hashToken = hashMatch && hashMatch[1] ? decodeURIComponent(hashMatch[1]).trim() : '';
      var rawToken = queryToken || hashToken;
      if (!rawToken) return false;

      isProcessingSetupToken = true;
      pendingSetupToken = rawToken;
      url.searchParams.delete('owner_setup_token');
      var cleanHash = (window.location.hash || '').replace(/[#&]owner_setup_token=[^&]+/g, '').replace(/^&/, '#');
      if (cleanHash === '#') cleanHash = '';
      var remainingQuery = url.searchParams.toString();
      var scrubbedRelative = url.pathname + (remainingQuery ? '?' + remainingQuery : '') + cleanHash;
      try {
        window.history.replaceState({}, document.title, scrubbedRelative);
      } catch (_) {}

      var modalEl = ensureOwnerSetupModalMounted();
      modalEl.classList.add('open');
      setSetupInputsDisabled(true);

      var infoEl = document.getElementById('owner-setup-verify-info');
      var reqFn = requester();
      if (!reqFn) {
        if (infoEl) infoEl.textContent = 'Hệ thống kết nối chưa sẵn sàng để xác thực liên kết.';
        isProcessingSetupToken = false;
        return true;
      }

      var verifyRes = await reqFn('POST', '/api/v1/auth/owner-setup/verify', {
        body: { token: pendingSetupToken },
      }).catch(function () {
        return reqFn('GET', '/api/v1/auth/owner-setup/verify', {
          query: { token: pendingSetupToken },
        });
      });

      if (!verifyRes.ok || !verifyRes.json || !verifyRes.json.data) {
        var errText = extractErr(verifyRes, 'Liên kết không hợp lệ hoặc đã hết hạn.');
        pendingSetupToken = null;
        if (infoEl) {
          infoEl.style.background = '#fef2f2';
          infoEl.style.borderColor = '#fecaca';
          infoEl.style.color = '#991b1b';
          infoEl.textContent = 'Liên kết thiết lập không hợp lệ hoặc đã hết hạn: ' + errText;
        }
        isProcessingSetupToken = false;
        return true;
      }

      var info = verifyRes.json.data;
      var nameInput = document.getElementById('owner-setup-full-name');
      if (nameInput && !nameInput.value && info.targetFullName) {
        nameInput.value = String(info.targetFullName);
      }
      if (infoEl) {
        infoEl.style.background = '#ecfdf5';
        infoEl.style.borderColor = '#a7f3d0';
        infoEl.style.color = '#065f46';
        infoEl.innerHTML =
          '<div><strong>Liên kết hợp lệ cho tài khoản Chủ sở hữu:</strong> ' + esc(info.maskedEmail) + '</div>' +
          '<div style="font-size:11px; margin-top:3px;">Hiệu lực đến: <strong>' + esc(formatEpochVn(info.expiresAt)) + '</strong> (chỉ dùng 1 lần)</div>';
      }
      setSetupInputsDisabled(false);
      isProcessingSetupToken = false;
      return true;
    } catch (_) {
      isProcessingSetupToken = false;
      return false;
    }
  }

  async function submitOwnerSetupForm(ev) {
    if (ev) ev.preventDefault();
    if (!pendingSetupToken) {
      showSetupAlert('Phiên liên kết thiết lập đã hết hiệu lực hoặc đã sử dụng.', true);
      return;
    }

    var fullName = (document.getElementById('owner-setup-full-name')?.value || '').trim();
    var newPwdEl = document.getElementById('owner-setup-new-password');
    var confirmPwdEl = document.getElementById('owner-setup-confirm-password');
    var newPassword = newPwdEl ? newPwdEl.value : '';
    var confirmPassword = confirmPwdEl ? confirmPwdEl.value : '';

    if (!newPassword || newPassword.length < 10) {
      showSetupAlert('Mật khẩu mới phải có ít nhất 10 ký tự.', true);
      return;
    }
    if (newPassword !== confirmPassword) {
      showSetupAlert('Hai lần nhập mật khẩu mới chưa khớp.', true);
      return;
    }

    var submitBtn = document.getElementById('btn-submit-owner-setup');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Đang lưu mật khẩu...';
    }

    try {
      var reqFn = requester();
      var res = await reqFn('POST', '/api/v1/auth/owner-setup/complete', {
        body: {
          token: pendingSetupToken,
          newPassword: newPassword,
          confirmPassword: confirmPassword,
          fullName: fullName || undefined,
        },
      });

      if (!res.ok || !res.json || !res.json.data || !res.json.data.token) {
        showSetupAlert(extractErr(res, 'Không thể hoàn tất thiết lập mật khẩu Chủ sở hữu.'), true);
        return;
      }

      pendingSetupToken = null;
      if (newPwdEl) newPwdEl.value = '';
      if (confirmPwdEl) confirmPwdEl.value = '';

      window.localStorage.setItem('omihub_staff_token', res.json.data.token);
      document.getElementById('modal-owner-password-setup')?.classList.remove('open');
      if (typeof window.showToast === 'function') {
        window.showToast('Đã đặt mật khẩu Chủ sở hữu và đăng nhập thành công.');
      }
      if (window.omihubLiveApi && typeof window.omihubLiveApi.hydrate === 'function') {
        await window.omihubLiveApi.hydrate();
      }
    } catch (err) {
      showSetupAlert('Lỗi kết nối: ' + (err && err.message ? err.message : 'Unknown error'), true);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Lưu mật khẩu & Đăng nhập';
      }
    }
  }

  function ensureMobileLogoutButtons() {
    var drawerFooter = document.querySelector('#mobile-drawer .sidebar-footer');
    if (drawerFooter && !document.getElementById('btn-mobile-drawer-logout')) {
      var drawerBtn = document.createElement('button');
      drawerBtn.type = 'button';
      drawerBtn.id = 'btn-mobile-drawer-logout';
      drawerBtn.className = 'btn btn-outline';
      drawerBtn.style.cssText = 'display:none; width:100%; margin-top:10px; justify-content:center; border-color:rgba(239,68,68,0.45); color:#dc2626; font-weight:700;';
      drawerBtn.textContent = 'Đăng xuất tài khoản';
      drawerBtn.addEventListener('click', logoutCurrentStaff);
      drawerFooter.appendChild(drawerBtn);
    }

    var mobileHeaderRight = document.querySelector('.mobile-header > div:last-child');
    if (mobileHeaderRight && !document.getElementById('btn-mobile-header-logout')) {
      var headerBtn = document.createElement('button');
      headerBtn.type = 'button';
      headerBtn.id = 'btn-mobile-header-logout';
      headerBtn.className = 'sidebar-collapse-btn';
      headerBtn.setAttribute('aria-label', 'Đăng xuất');
      headerBtn.style.cssText = 'display:none; padding:3px 8px; border-radius:6px; border:1px solid #fecaca; background:#fef2f2; color:#dc2626; font-size:11px; font-weight:700; width:auto;';
      headerBtn.textContent = 'Thoát';
      headerBtn.addEventListener('click', logoutCurrentStaff);
      mobileHeaderRight.appendChild(headerBtn);
    }
  }

  function syncLogoutButtonVisibility(visible) {
    var deskBtn = document.getElementById('btn-staff-logout');
    if (deskBtn) deskBtn.style.display = visible ? 'inline-flex' : 'none';
    var mobDrawerBtn = document.getElementById('btn-mobile-drawer-logout');
    if (mobDrawerBtn) mobDrawerBtn.style.display = visible ? 'flex' : 'none';
    var mobHeaderBtn = document.getElementById('btn-mobile-header-logout');
    if (mobHeaderBtn) mobHeaderBtn.style.display = visible ? 'inline-flex' : 'none';
  }

  function ensureLogoutButton() {
    ensureMobileLogoutButtons();
    var loginBtn = document.getElementById('btn-staff-login-header');
    if (!loginBtn || !loginBtn.parentElement) return null;
    var existing = document.getElementById('btn-staff-logout');
    if (existing) return existing;

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'btn-staff-logout';
    btn.className = 'action-chip';
    btn.style.display = 'none';
    btn.style.background = '#fef2f2';
    btn.style.borderColor = '#fecaca';
    btn.style.color = '#dc2626';
    btn.textContent = 'Đăng xuất';
    btn.addEventListener('click', logoutCurrentStaff);
    loginBtn.parentElement.insertBefore(btn, loginBtn.nextSibling);
    return btn;
  }

  function renderUnauthenticatedStaffView() {
    var totalEl = document.getElementById('staff-total-count');
    var onlineEl = document.getElementById('staff-online-count');
    var auditEl = document.getElementById('staff-audit-count');
    if (totalEl) totalEl.textContent = 'Chưa đăng nhập';
    if (onlineEl) onlineEl.textContent = '—';
    if (auditEl) auditEl.textContent = '—';

    var tbody = document.getElementById('staff-members-tbody');
    if (tbody) {
      tbody.innerHTML =
        '<tr id="staff-auth-required-row">' +
          '<td colspan="8" style="text-align:center; padding:28px 16px; color:#64748b;">' +
            '<div style="font-weight:700; color:#0f172a;">Cần đăng nhập tài khoản Quản trị viên để xem và quản lý nhân sự</div>' +
            '<div style="font-size:12px; margin-top:4px; margin-bottom:12px;">Phiên làm việc hiện tại ở chế độ xem chỉ đọc.</div>' +
            '<button type="button" class="btn btn-primary" onclick="openOmihubStaffLoginModal()">Đăng nhập ngay</button>' +
          '</td>' +
        '</tr>';
    }

    var mobCards = document.getElementById('shv-staff-mobile-cards');
    if (mobCards) {
      mobCards.innerHTML =
        '<div class="shv-mob-empty-card">' +
          '<div style="font-weight:700; color:#0f172a; margin-bottom:6px;">Cần đăng nhập Quản trị viên</div>' +
          '<div style="margin-bottom:12px;">Đăng nhập bằng tài khoản Quản trị để xem danh sách nhân sự.</div>' +
          '<button type="button" class="btn btn-primary" style="min-height:44px;" onclick="openOmihubStaffLoginModal()">Đăng nhập ngay</button>' +
        '</div>';
    }

    var adminPanel = document.getElementById('owner-access-admin-panel');
    if (adminPanel) {
      adminPanel.style.display = 'none';
      adminPanel.innerHTML = '';
    }
  }

  function syncUnauthenticatedState() {
    currentProfile = null;
    currentOwnerStatus = null;
    ownerSetupEndpointUnavailable = false;

    var sidebarEmail = document.getElementById('sidebar-staff-email');
    if (sidebarEmail) sidebarEmail.textContent = 'Chưa đăng nhập phiên nhân viên';
    var sidebarRole = document.getElementById('sidebar-staff-role');
    if (sidebarRole) sidebarRole.textContent = 'Chế độ xem chỉ đọc';
    var mobileTag = document.getElementById('mobile-drawer-staff-tag');
    if (mobileTag) mobileTag.textContent = 'Chế độ xem chỉ đọc';
    var staffBadge = document.getElementById('staff-auth-badge');
    if (staffBadge) staffBadge.textContent = 'Đăng nhập';

    ensureLogoutButton();
    syncLogoutButtonVisibility(false);

    renderUnauthenticatedStaffView();
  }

  function formatStaffRoleLabel(role) {
    var map = {
      ADMIN: 'Quản trị viên',
      WAREHOUSE_LEAD: 'Trưởng kho',
      PACKER: 'Đóng gói',
      SHIPPER: 'Giao vận',
      CSKH: 'Chăm sóc khách hàng',
      CASHIER: 'Thu ngân',
      OPERATOR: 'Vận hành',
    };
    return map[String(role || '').toUpperCase()] || String(role || 'Nhân viên');
  }

  function renderAdminSecurityPanel(profile, statusData, ownerSetupDisabled) {
    var container = document.getElementById('owner-access-admin-panel');
    if (!container) return;
    container.style.display = 'block';

    var isAdmin = profile && profile.role === 'ADMIN';
    var isSetupDisabled = Boolean(ownerSetupDisabled);
    var legacyCount = statusData ? Number(statusData.legacyStaffCount || 0) : 0;
    var ownerEnrolled = statusData ? Boolean(statusData.ownerEnrolled) : false;

    container.innerHTML =
      '<div class="owner-security-card">' +
        '<div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">' +
          '<div>' +
            '<div style="font-size:15px; font-weight:700; color:#0f172a;">Bảo mật tài khoản & Quản lý nhân sự</div>' +
            '<div style="font-size:12px; color:#64748b; margin-top:2px;">Đang đăng nhập: <strong>' + esc(profile.email) + '</strong> (' + esc(formatStaffRoleLabel(profile.role)) + ')</div>' +
          '</div>' +
          '<button type="button" class="btn btn-outline" id="btn-panel-staff-logout">Đăng xuất tất cả phiên</button>' +
        '</div>' +
        '<div class="owner-security-grid">' +
          '<form id="staff-change-password-form" style="padding:12px; border:1px solid #e2e8f0; border-radius:10px; background:#f8fafc;">' +
            '<div style="font-weight:700; font-size:13px; color:#0f172a; margin-bottom:8px;">Đổi mật khẩu đang dùng</div>' +
            '<div class="form-group">' +
              '<label class="form-label">Mật khẩu hiện tại</label>' +
              '<input type="password" class="form-input" id="change-current-password" autocomplete="current-password" />' +
            '</div>' +
            '<div class="form-group">' +
              '<label class="form-label">Mật khẩu mới (>= 10 ký tự)</label>' +
              '<input type="password" class="form-input" id="change-new-password" autocomplete="new-password" />' +
            '</div>' +
            '<button type="submit" class="btn btn-primary" id="btn-submit-change-password">Cập nhật mật khẩu</button>' +
            '<div id="change-password-status" style="font-size:12px; margin-top:8px;"></div>' +
          '</form>' +
          (isAdmin ? (
            isSetupDisabled ? (
              '<div id="owner-setup-gated-notice" style="padding:12px; border:1px solid #e2e8f0; border-radius:10px; background:#f8fafc;">' +
                '<div style="font-weight:700; font-size:13px; color:#0f172a; margin-bottom:6px;">Thiết lập Chủ sở hữu & Thu hồi tài khoản cũ</div>' +
                '<div style="font-size:12px; color:#475569; line-height:1.5;">' +
                  'Tính năng thiết lập bổ sung đang khóa theo chính sách an toàn hệ thống. Tài khoản quản trị hiện hành hoạt động bình thường.' +
                '</div>' +
              '</div>'
            ) : (
              '<div style="padding:12px; border:1px solid #fed7aa; border-radius:10px; background:#fff7ed;">' +
                '<div style="font-weight:700; font-size:13px; color:#9a3412; margin-bottom:6px;">Quyền Chủ sở hữu & Thu hồi tài khoản cũ</div>' +
                '<div style="font-size:12px; color:#7c2d12; line-height:1.5; margin-bottom:10px;">' +
                  '• Chủ sở hữu: <strong>' + (ownerEnrolled ? esc(statusData.ownerMaskedEmail || profile.email) : 'Chưa kích hoạt') + '</strong><br>' +
                  '• Tài khoản cũ còn trong danh sách: <strong id="owner-legacy-staff-count">' + legacyCount + '</strong><br>' +
                  '• Khóa khởi tạo công khai: <strong>' + (statusData && statusData.publicBootstrapDisabled ? 'Đã khóa' : 'Chưa khóa') + '</strong>' +
                '</div>' +
                '<button type="button" class="btn btn-danger" id="btn-purge-legacy-staff">Xóa toàn bộ tài khoản nhân sự cũ</button>' +
                '<div id="owner-purge-result" style="font-size:12px; margin-top:8px; color:#0f172a;"></div>' +
              '</div>'
            )
          ) : '') +
        '</div>' +
      '</div>';

    document.getElementById('btn-panel-staff-logout')?.addEventListener('click', logoutCurrentStaff);
    document.getElementById('staff-change-password-form')?.addEventListener('submit', submitChangePassword);
    document.getElementById('btn-purge-legacy-staff')?.addEventListener('click', executePurgeLegacyStaff);
  }

  function renderStaffMobileCards(users, currentUserId) {
    var host = document.getElementById('shv-staff-mobile-cards');
    if (!host) return;
    var list = Array.isArray(users) ? users : [];
    if (list.length === 0) {
      host.innerHTML = '<div class="shv-mob-empty-card">Chưa có tài khoản nhân viên nào.</div>';
      return;
    }
    host.innerHTML = list.map(function (u) {
      var isSelf = currentUserId && u.id === currentUserId;
      var roleLabel = formatStaffRoleLabel(u.role);
      var statusCls = u.status === 'ACTIVE' ? 'success' : 'danger';
      var statusText = u.status === 'ACTIVE' ? 'Hoạt động' : 'Đã khóa';
      var shopScope = Array.isArray(u.allowedShopIds) && u.allowedShopIds.includes('*')
        ? 'Toàn bộ cửa hàng'
        : ((u.allowedShopIds || []).join(', ') || 'Chưa gán shop');
      var createdStr = u.createdAt ? new Date(u.createdAt).toLocaleDateString('vi-VN') : '—';
      return '<div class="shv-mob-card shv-staff-mob-card" data-staff-id="' + esc(u.id) + '">' +
        '<div class="shv-mob-card-head">' +
          '<div><div class="shv-mob-card-title">' + esc(u.fullName || u.email) + '</div><div class="shv-mob-card-sub">' + esc(u.email) + '</div></div>' +
          '<span class="status-badge ' + statusCls + '">' + esc(statusText) + '</span>' +
        '</div>' +
        '<div class="shv-mob-card-meta">' +
          '<div><span class="shv-mob-meta-label">Vai trò</span><span class="shv-mob-meta-val">' + esc(roleLabel) + '</span></div>' +
          '<div><span class="shv-mob-meta-label">Ngày tạo</span><span class="shv-mob-meta-val">' + esc(createdStr) + '</span></div>' +
          '<div><span class="shv-mob-meta-label">Phạm vi</span><span class="shv-mob-meta-val">' + esc(shopScope) + '</span></div>' +
          '<div><span class="shv-mob-meta-label">Phiên</span><span class="shv-mob-meta-val">' + (isSelf ? 'Đang đăng nhập' : 'Tài khoản hệ thống') + '</span></div>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function renderStaffTable(users, currentUserId) {
    var totalEl = document.getElementById('staff-total-count');
    var onlineEl = document.getElementById('staff-online-count');
    var auditEl = document.getElementById('staff-audit-count');
    var list = Array.isArray(users) ? users : [];

    if (totalEl) totalEl.textContent = list.length + ' nhân sự';
    if (onlineEl) onlineEl.textContent = list.filter(function (u) { return u.status === 'ACTIVE'; }).length + ' hoạt động';
    if (auditEl) auditEl.textContent = 'Đang hoạt động';

    renderStaffMobileCards(list, currentUserId);

    var tbody = document.getElementById('staff-members-tbody');
    if (!tbody) return;
    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:20px; color:#64748b;">Không có tài khoản nhân viên nào.</td></tr>';
      return;
    }

    tbody.innerHTML = list.map(function (u) {
      var isSelf = currentUserId && u.id === currentUserId;
      var roleLabel = formatStaffRoleLabel(u.role);
      var roleBadge = u.role === 'ADMIN'
        ? '<span class="status-badge" style="background:#fee2e2; color:#b91c1c; font-weight:700;">' + esc(roleLabel) + '</span>'
        : '<span class="status-badge info">' + esc(roleLabel) + '</span>';
      var statusBadge = u.status === 'ACTIVE'
        ? '<span class="status-badge success">Hoạt động</span>'
        : '<span class="status-badge danger">Đã khóa</span>';
      var shopScope = Array.isArray(u.allowedShopIds) && u.allowedShopIds.includes('*')
        ? 'Toàn bộ cửa hàng'
        : esc((u.allowedShopIds || []).join(', ') || 'Chưa gán shop');
      var createdStr = u.createdAt ? new Date(u.createdAt).toLocaleDateString('vi-VN') : '—';
      return (
        '<tr data-staff-id="' + esc(u.id) + '">' +
          '<td><div style="font-weight:700;">' + esc(u.fullName || u.email) + '</div><div style="font-size:11px; color:#64748b;">ID: ' + esc(u.id) + '</div></td>' +
          '<td><code>' + esc(u.email) + '</code></td>' +
          '<td>—</td>' +
          '<td>' + roleBadge + '</td>' +
          '<td>' + shopScope + '</td>' +
          '<td>' + statusBadge + '</td>' +
          '<td>' + esc(createdStr) + '</td>' +
          '<td style="text-align:right;">' + (isSelf ? '<span style="font-size:11px; color:#047857; font-weight:700;">Phiên hiện tại</span>' : 'Tài khoản hệ thống') + '</td>' +
        '</tr>'
      );
    }).join('');
  }

  async function submitChangePassword(ev) {
    if (ev) ev.preventDefault();
    var currEl = document.getElementById('change-current-password');
    var nextEl = document.getElementById('change-new-password');
    var statusEl = document.getElementById('change-password-status');
    var currentPassword = currEl ? currEl.value : '';
    var newPassword = nextEl ? nextEl.value : '';
    if (!currentPassword || !newPassword || newPassword.length < 10) {
      if (statusEl) {
        statusEl.style.color = '#b91c1c';
        statusEl.textContent = 'Vui lòng nhập mật khẩu hiện tại và mật khẩu mới tối thiểu 10 ký tự.';
      }
      return;
    }

    var reqFn = requester();
    var res = await reqFn('POST', '/api/v1/auth/change-password', {
      body: { currentPassword: currentPassword, newPassword: newPassword },
    });
    if (!res.ok || !res.json || !res.json.data || !res.json.data.token) {
      if (statusEl) {
        statusEl.style.color = '#b91c1c';
        statusEl.textContent = extractErr(res, 'Đổi mật khẩu thất bại.');
      }
      return;
    }

    if (currEl) currEl.value = '';
    if (nextEl) nextEl.value = '';
    window.localStorage.setItem('omihub_staff_token', res.json.data.token);
    if (statusEl) {
      statusEl.style.color = '#047857';
      statusEl.textContent = 'Đã đổi mật khẩu thành công và vô hiệu hóa mọi phiên đăng nhập cũ.';
    }
    if (typeof window.showToast === 'function') {
      window.showToast('Đã đổi mật khẩu thành công.');
    }
  }

  async function executePurgeLegacyStaff() {
    var btn = document.getElementById('btn-purge-legacy-staff');
    var resultEl = document.getElementById('owner-purge-result');
    if (btn) btn.disabled = true;

    try {
      var reqFn = requester();
      var res = await reqFn('POST', '/api/v1/auth/owner-setup/purge-legacy-staff', {
        body: { confirmPurgeLegacyStaff: true },
      });
      if (!res.ok || !res.json || !res.json.data) {
        if (resultEl) {
          resultEl.style.color = '#b91c1c';
          resultEl.textContent = extractErr(res, 'Không thể xóa tài khoản nhân sự cũ.');
        }
        return;
      }

      var data = res.json.data;
      var successHtml =
        'Đã xóa <strong>' + Number(data.purgedCount || 0) + '</strong> tài khoản nhân sự cũ và thu hồi vĩnh viễn phiên đăng nhập cũ. ' +
        'Shop, đơn hàng, tồn kho và chứng từ vẫn được giữ nguyên.';
      if (resultEl) {
        resultEl.style.color = '#047857';
        resultEl.innerHTML = successHtml;
      }
      if (typeof window.showToast === 'function') {
        window.showToast('Đã thu hồi ' + Number(data.purgedCount || 0) + ' tài khoản nhân sự cũ.');
      }
      await refreshProfile();
      var freshResultEl = document.getElementById('owner-purge-result');
      if (freshResultEl) {
        freshResultEl.style.color = '#047857';
        freshResultEl.innerHTML = successHtml;
      }
    } catch (err) {
      if (resultEl) {
        resultEl.style.color = '#b91c1c';
        resultEl.textContent = 'Lỗi: ' + (err && err.message ? err.message : 'Unknown error');
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function refreshProfile() {
    var reqFn = requester();
    var token = (window.localStorage.getItem('omihub_staff_token') || '').trim();
    if (!reqFn || !token) {
      syncUnauthenticatedState();
      return null;
    }

    try {
      var meRes = await reqFn('GET', '/api/v1/auth/me');
      if (!meRes.ok || !meRes.json || !meRes.json.data) {
        syncUnauthenticatedState();
        return null;
      }

      var claims = meRes.json.data;
      currentProfile = claims;

      var sidebarEmail = document.getElementById('sidebar-staff-email');
      if (sidebarEmail) sidebarEmail.textContent = claims.email || claims.sub || 'Đã đăng nhập';
      var sidebarRole = document.getElementById('sidebar-staff-role');
      if (sidebarRole) sidebarRole.textContent = formatStaffRoleLabel(claims.role || 'STAFF');
      var mobileTag = document.getElementById('mobile-drawer-staff-tag');
      if (mobileTag) mobileTag.textContent = (claims.email || '') + ' • ' + formatStaffRoleLabel(claims.role || '');
      var staffBadge = document.getElementById('staff-auth-badge');
      if (staffBadge) staffBadge.textContent = formatStaffRoleLabel(claims.role || 'STAFF');

      ensureLogoutButton();
      syncLogoutButtonVisibility(true);

      var statusData = null;
      var staffUsers = [];
      var inStaffView =
        (window.state && window.state.activeView === 'view-organization-members') ||
        (window.location.hash || '').toLowerCase() === '#staff';
      var ownerSetupFlag = getOwnerSetupFlag();
      var shouldProbeOwnerStatus =
        claims.role === 'ADMIN' &&
        inStaffView &&
        ownerSetupFlag !== false &&
        !ownerSetupEndpointUnavailable;
      if (shouldProbeOwnerStatus) {
        var extra = await Promise.all([
          reqFn('GET', '/api/v1/auth/owner-setup/status').catch(function () { return { ok: false }; }),
          reqFn('GET', '/api/v1/staff').catch(function () { return { ok: false }; }),
        ]);
        if (extra[0] && extra[0].status === 404) {
          ownerSetupEndpointUnavailable = true;
          currentOwnerStatus = null;
        } else if (extra[0] && extra[0].ok && extra[0].json && extra[0].json.data) {
          statusData = extra[0].json.data;
          currentOwnerStatus = statusData;
        }
        if (extra[1] && extra[1].ok && extra[1].json && Array.isArray(extra[1].json.data)) {
          staffUsers = extra[1].json.data;
        }
      } else if (claims.role === 'ADMIN') {
        var staffRes = await reqFn('GET', '/api/v1/staff').catch(function () { return { ok: false }; });
        if (staffRes && staffRes.ok && staffRes.json && Array.isArray(staffRes.json.data)) {
          staffUsers = staffRes.json.data;
        }
      }

      var ownerSetupDisabled = ownerSetupFlag === false || ownerSetupEndpointUnavailable;
      renderAdminSecurityPanel(claims, statusData, ownerSetupDisabled);
      renderStaffTable(staffUsers, claims.sub);
      return claims;
    } catch (_) {
      syncUnauthenticatedState();
      return null;
    }
  }

  async function logoutCurrentStaff() {
    var reqFn = requester();
    var token = (window.localStorage.getItem('omihub_staff_token') || '').trim();
    if (reqFn && token) {
      try {
        await reqFn('POST', '/api/v1/auth/logout');
      } catch (_) {}
    }
    syncUnauthenticatedState();
    if (window.OmiHubAdminGate && typeof window.OmiHubAdminGate.clearSessionAndRedirectToLogin === 'function') {
      window.OmiHubAdminGate.clearSessionAndRedirectToLogin({ reason: 'logged_out' });
      return;
    }
    window.localStorage.removeItem('omihub_staff_token');
    try { window.sessionStorage.clear(); } catch (_) {}
    window.location.replace('/login?reason=logged_out');
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('hashchange', function () {
      if ((window.location.hash || '').includes('owner_setup_token=')) {
        processInitialSetupTokenInUrl();
      }
    });
  }

  window.OmiHubOwnerAccess = {
    init: processInitialSetupTokenInUrl,
    refreshProfile: refreshProfile,
    syncUnauthenticatedState: syncUnauthenticatedState,
    logout: logoutCurrentStaff,
    getCurrentProfile: function () { return currentProfile; },
    getOwnerStatus: function () { return currentOwnerStatus; },
  };
})(window, document);
