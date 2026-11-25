/**
 * Standalone OmiHub Admin Login Controller (/login)
 * Handles email/password login, password visibility toggle, session status verification,
 * safe same-origin return navigation, and optional one-time owner password setup tokens.
 */
(function (window, document) {
  'use strict';

  var gate = window.OmiHubAdminGate;
  if (!gate) return;

  gate.installLogoutLifecycleGuards({ allowUnauthenticated: true });

  var apiBaseUrl = gate.resolveApiBaseUrl();
  var pendingSetupToken = '';

  function setAlert(text, tone) {
    var el = document.getElementById('omi-login-alert');
    if (!el) return;
    if (!text) {
      el.className = 'omi-alert';
      el.textContent = '';
      return;
    }
    el.className = 'omi-alert show ' + (tone || 'error');
    el.textContent = String(text);
  }

  function extractErrorMessage(res, fallback) {
    if (!res || !res.json) return fallback;
    var err = res.json.error;
    if (err && typeof err === 'object') {
      return err.message || err.code || fallback;
    }
    if (typeof err === 'string' && err) return err;
    if (res.json.message) return String(res.json.message);
    return fallback;
  }

  function buildTargetAfterLogin() {
    var params = new URLSearchParams(window.location.search);
    var safeNext = gate.sanitizeReturnPath(params.get('next') || '/dashboard');
    var apiBaseParam = (params.get('api_base') || '').trim();
    if (apiBaseParam && /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(apiBaseParam)) {
      var u = new URL(safeNext, window.location.origin);
      if (!u.searchParams.get('api_base')) {
        u.searchParams.set('api_base', apiBaseParam);
      }
      return u.pathname + u.search + u.hash;
    }
    return safeNext;
  }

  function bindPasswordToggle(buttonId, inputId) {
    var btn = document.getElementById(buttonId);
    var input = document.getElementById(inputId);
    if (!btn || !input) return;
    btn.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Ẩn' : 'Hiện';
      btn.setAttribute('aria-pressed', show ? 'true' : 'false');
      btn.setAttribute('aria-label', show ? 'Ẩn mật khẩu' : 'Hiện mật khẩu');
    });
  }

  function applyReasonBanner() {
    var params = new URLSearchParams(window.location.search);
    var reason = (params.get('reason') || '').trim().toLowerCase();
    if (reason === 'expired' || reason === 'session_expired') {
      setAlert('Phiên đăng nhập đã hết hạn hoặc bị thu hồi. Vui lòng đăng nhập lại.', 'info');
    } else if (reason === 'logged_out') {
      setAlert('Bạn đã đăng xuất an toàn khỏi hệ thống OmiHub.', 'ok');
    } else if (reason === 'session_required') {
      setAlert('Vui lòng đăng nhập tài khoản quản trị để tiếp tục.', 'info');
    }
  }

  async function verifyExistingSession() {
    var existingToken = gate.getStaffToken();
    if (!existingToken) return false;
    try {
      var res = await gate.apiFetch(apiBaseUrl, 'GET', '/api/v1/auth/me', { token: existingToken });
      if (res.ok && res.json && res.json.data && res.json.data.sub) {
        window.location.replace(buildTargetAfterLogin());
        return true;
      }
      gate.clearAllSessionData();
    } catch (_) {
      // Keep login form usable if temporary network failure occurs.
    }
    return false;
  }

  async function initOwnerSetupIfPresent() {
    var url = new URL(window.location.href);
    var queryToken = (url.searchParams.get('owner_setup_token') || '').trim();
    var hashMatch = (window.location.hash || '').match(/[#&]owner_setup_token=([^&]+)/);
    var hashToken = hashMatch && hashMatch[1] ? decodeURIComponent(hashMatch[1]).trim() : '';
    var rawToken = queryToken || hashToken;
    if (!rawToken) return false;

    pendingSetupToken = rawToken;
    url.searchParams.delete('owner_setup_token');
    var cleanHash = (window.location.hash || '').replace(/[#&]owner_setup_token=[^&]+/g, '').replace(/^&/, '#');
    if (cleanHash === '#') cleanHash = '';
    var qs = url.searchParams.toString();
    try {
      window.history.replaceState({}, document.title, url.pathname + (qs ? '?' + qs : '') + cleanHash);
    } catch (_) {}

    var loginForm = document.getElementById('omi-login-form');
    var setupForm = document.getElementById('omi-owner-setup-form');
    var setupInfo = document.getElementById('omi-owner-setup-info');
    if (loginForm) loginForm.style.display = 'none';
    if (setupForm) setupForm.style.display = 'flex';

    try {
      var verifyRes = await gate.apiFetch(apiBaseUrl, 'GET', '/api/v1/auth/owner-setup/verify', {
        query: { token: pendingSetupToken },
        token: '',
      });
      if (!verifyRes.ok || !verifyRes.json || !verifyRes.json.data) {
        pendingSetupToken = '';
        ['omi-setup-fullname', 'omi-setup-password', 'omi-setup-confirm', 'omi-btn-setup-submit'].forEach(function (fid) {
          var fieldEl = document.getElementById(fid);
          if (fieldEl) fieldEl.disabled = true;
        });
        if (setupInfo) {
          setupInfo.className = 'omi-alert error show';
          setupInfo.textContent = '❌ ' + extractErrorMessage(verifyRes, 'Liên kết thiết lập không hợp lệ hoặc đã tắt.');
        }
        return true;
      }
      var info = verifyRes.json.data;
      var nameInput = document.getElementById('omi-setup-fullname');
      if (nameInput && !nameInput.value && info.targetFullName) {
        nameInput.value = String(info.targetFullName);
      }
      if (setupInfo) {
        setupInfo.className = 'omi-alert ok show';
        setupInfo.textContent = '✅ Liên kết hợp lệ cho Chủ sở hữu: ' + (info.maskedEmail || 'Owner');
      }
    } catch (err) {
      if (setupInfo) {
        setupInfo.className = 'omi-alert error show';
        setupInfo.textContent = '❌ Không thể xác thực liên kết thiết lập: ' + (err && err.message ? err.message : 'Lỗi kết nối');
      }
    }
    return true;
  }

  async function handleLoginSubmit(event) {
    event.preventDefault();
    var emailEl = document.getElementById('omi-login-email');
    var pwdEl = document.getElementById('omi-login-password');
    var submitBtn = document.getElementById('omi-btn-login-submit');

    var email = (emailEl && emailEl.value ? emailEl.value : '').trim();
    var password = pwdEl && pwdEl.value ? pwdEl.value : '';

    if (!email || !password) {
      setAlert('Vui lòng nhập đầy đủ Email và Mật khẩu!', 'error');
      return;
    }

    setAlert('', '');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '⏳ Đang xác thực...';
    }

    try {
      var res = await gate.apiFetch(apiBaseUrl, 'POST', '/api/v1/auth/login', {
        body: { email: email, password: password },
        token: '',
      });
      if (res.ok && res.json && res.json.data && res.json.data.token) {
        gate.setStaffToken(res.json.data.token);
        if (pwdEl) pwdEl.value = '';
        setAlert('✅ Đăng nhập thành công. Đang mở hệ thống...', 'ok');
        window.location.replace(buildTargetAfterLogin());
        return;
      }
      var errMsg = extractErrorMessage(res, 'Email hoặc mật khẩu không đúng.');
      setAlert('❌ Đăng nhập thất bại: ' + errMsg, 'error');
    } catch (err) {
      setAlert('❌ Không thể kết nối máy chủ xác thực: ' + (err && err.message ? err.message : 'Lỗi mạng'), 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '🔑 Đăng Nhập Hệ Thống';
      }
    }
  }

  async function handleOwnerSetupSubmit(event) {
    event.preventDefault();
    if (!pendingSetupToken) {
      setAlert('Phiên liên kết thiết lập đã hết hiệu lực.', 'error');
      return;
    }
    var fullName = (document.getElementById('omi-setup-fullname')?.value || '').trim();
    var pwd = document.getElementById('omi-setup-password')?.value || '';
    var confirmPwd = document.getElementById('omi-setup-confirm')?.value || '';
    var submitBtn = document.getElementById('omi-btn-setup-submit');

    if (!pwd || pwd.length < 10) {
      setAlert('Mật khẩu mới phải có ít nhất 10 ký tự.', 'error');
      return;
    }
    if (pwd !== confirmPwd) {
      setAlert('Hai lần nhập mật khẩu mới chưa khớp.', 'error');
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '⏳ Đang lưu mật khẩu...';
    }
    try {
      var res = await gate.apiFetch(apiBaseUrl, 'POST', '/api/v1/auth/owner-setup/complete', {
        body: {
          token: pendingSetupToken,
          newPassword: pwd,
          confirmPassword: confirmPwd,
          fullName: fullName || undefined,
        },
        token: '',
      });
      if (!res.ok || !res.json || !res.json.data || !res.json.data.token) {
        setAlert('❌ ' + extractErrorMessage(res, 'Không thể hoàn tất thiết lập mật khẩu.'), 'error');
        return;
      }
      pendingSetupToken = '';
      gate.setStaffToken(res.json.data.token);
      window.location.replace(buildTargetAfterLogin());
    } catch (err) {
      setAlert('❌ Lỗi kết nối: ' + (err && err.message ? err.message : 'Unknown error'), 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '✅ Lưu Mật Khẩu & Đăng Nhập';
      }
    }
  }

  async function boot() {
    bindPasswordToggle('omi-btn-toggle-password', 'omi-login-password');
    bindPasswordToggle('omi-btn-toggle-setup-pwd', 'omi-setup-password');

    var loginForm = document.getElementById('omi-login-form');
    if (loginForm) loginForm.addEventListener('submit', handleLoginSubmit);

    var setupForm = document.getElementById('omi-owner-setup-form');
    if (setupForm) setupForm.addEventListener('submit', handleOwnerSetupSubmit);

    var backBtn = document.getElementById('omi-btn-back-to-login');
    if (backBtn) {
      backBtn.addEventListener('click', function () {
        if (setupForm) setupForm.style.display = 'none';
        if (loginForm) loginForm.style.display = 'flex';
        setAlert('', '');
      });
    }

    var hasSetupToken = await initOwnerSetupIfPresent();
    if (hasSetupToken) return;

    applyReasonBanner();
    await verifyExistingSession();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window, document);
