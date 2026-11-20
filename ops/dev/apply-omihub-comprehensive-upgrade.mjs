import fs from 'fs';

let html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

console.log('Original length:', html.length);

// 1. REPLACE ALL OCCURRENCES OF SHIPXANH / ShipXanh / shipxanh
html = html.replace(/\.dot-shipxanh/g, '.dot-omihub');
html = html.replace(/brandTheme:\s*'shipxanh'/g, "brandTheme: 'omihub'");
html = html.replace(/const isShipxanh = state\.brandTheme === 'shipxanh';/g, "const isShipxanh = false;");
html = html.replace(/SHIPXANH STANDARD/g, 'OMIHUB ENTERPRISE STANDARD');
html = html.replace(/<!-- SHIPXANH ACTION TOOLBAR -->/g, '<!-- OMIHUB FULFILLMENT ACTION TOOLBAR -->');
html = html.replace(/SHIPXANH ACTUAL MODAL/g, 'OMIHUB BATCH PREPARATION MODAL');
html = html.replace(/Theme: OmiHub \(Xanh\)/g, 'OmiHub Enterprise');
html = html.replace(/Theme: OmiHub \(Cam\)/g, 'OmiHub Enterprise');

// 2. ENHANCE CSS: Stage, App-Root, Responsive, Rich Card Styling
const oldCanvasStage = `.canvas-stage {
      min-height: calc(100vh - 54px);
      display: flex;
      justify-content: center;
      align-items: flex-start;
      padding: 0;
      background: #0f172a;
      transition: padding 0.3s ease;
    }`;

const newCanvasStage = `.canvas-stage {
      min-height: calc(100vh - 54px);
      display: flex;
      justify-content: center;
      align-items: flex-start;
      padding: 0;
      background: #f8fafc;
      transition: all 0.3s ease;
      width: 100%;
    }
    .canvas-stage.mobile-frame-active {
      padding: 36px 16px 60px;
      background: radial-gradient(circle at top, #1e293b 0%, #0b1120 100%);
    }
    .canvas-stage:not(.mobile-frame-active) .app-root {
      max-width: 100% !important;
      width: 100% !important;
      box-shadow: none !important;
      border-radius: 0 !important;
      min-height: calc(100vh - 54px) !important;
    }`;

if (html.includes(oldCanvasStage)) {
  html = html.replace(oldCanvasStage, newCanvasStage);
  console.log('Updated canvas-stage CSS');
} else {
  console.log('oldCanvasStage exact match not found, looking for regex...');
  html = html.replace(/\.canvas-stage\s*\{[^}]+\}/, newCanvasStage);
}

// 3. IMPROVE MOBILE KPI GRID & TEXT CUTOFF
const oldMobileKpi = `.canvas-stage.mobile-frame-active .kpi-grid { grid-template-columns: repeat(2, 1fr) !important; gap: 10px; }`;
const newMobileKpi = `.canvas-stage.mobile-frame-active .kpi-grid { grid-template-columns: repeat(2, 1fr) !important; gap: 8px !important; }
    .canvas-stage.mobile-frame-active .kpi-card { padding: 10px 10px !important; min-width: 0 !important; }
    .canvas-stage.mobile-frame-active .kpi-value { font-size: 16px !important; word-break: break-word !important; }
    .canvas-stage.mobile-frame-active .kpi-label { font-size: 11px !important; white-space: nowrap !important; }`;
if (html.includes(oldMobileKpi)) {
  html = html.replace(oldMobileKpi, newMobileKpi);
  console.log('Updated mobile KPI CSS');
}

// 4. FIX TOPBAR THEME BUTTON (Remove Xanh / Shipxanh toggle)
const oldThemeBtn = `<button class="quick-btn" id="theme-toggle-btn" onclick="toggleBrandTheme()" title="Chuyển đổi giao diện thương hiệu">
        <span class="color-bullet" id="theme-color-bullet" style="background:#106af2;"></span>
        <span id="theme-text-label">Theme: OmiHub (Xanh)</span>
      </button>`;

const newThemeBtn = `<div class="theme-chip-badge" style="display:flex; align-items:center; gap:8px; background:rgba(255,255,255,0.08); border:1px solid rgba(255,255,255,0.15); padding:5px 12px; border-radius:20px; font-size:12px; color:#fff; font-weight:600;">
        <span style="width:8px; height:8px; border-radius:50%; background:#FF6B00; box-shadow:0 0 8px #FF6B00;"></span>
        <span>OmiHub Signature Pro</span>
      </div>`;

if (html.includes(oldThemeBtn)) {
  html = html.replace(oldThemeBtn, newThemeBtn);
  console.log('Replaced topbar theme button with OmiHub Signature Pro badge');
}

// 5. FIX switchMainView TO AUTO-SYNC SIDEBAR ACTIVE HIGHLIGHT
const oldSwitchView = `function switchMainView(viewId, title, navEl) {
      document.querySelectorAll('.view-panel').forEach(v => v.style.display = 'none');
      const target = document.getElementById(viewId);
      if (target) {
        target.style.display = 'block';
        state.activeView = viewId;
      }

      // Update sidebar active highlights
      if (navEl) {
        document.querySelectorAll('.menu-item, .submenu-item').forEach(el => el.classList.remove('active'));
        navEl.classList.add('active');
        const parentGroup = navEl.closest('.menu-group');
        if (parentGroup) parentGroup.classList.add('open');
      }

      showToast('Đang mở: ' + title);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }`;

const newSwitchView = `function switchMainView(viewId, title, navEl) {
      document.querySelectorAll('.view-panel').forEach(v => v.style.display = 'none');
      const target = document.getElementById(viewId);
      if (target) {
        target.style.display = 'block';
        state.activeView = viewId;
      }

      // Reset all active highlights
      document.querySelectorAll('.menu-item, .submenu-item').forEach(el => el.classList.remove('active'));

      if (navEl) {
        navEl.classList.add('active');
        const parentGroup = navEl.closest('.menu-group');
        if (parentGroup) parentGroup.classList.add('open');
      } else {
        // Automatically find sidebar item matching this viewId
        const matchingLink = document.querySelector(\`#sidebar [onclick*="\${viewId}"]\`);
        if (matchingLink) {
          matchingLink.classList.add('active');
          const parentGroup = matchingLink.closest('.menu-group');
          if (parentGroup) parentGroup.classList.add('open');
        }
      }

      // Sync active state in mobile bottom bar
      document.querySelectorAll('.mobile-tab-btn').forEach(b => b.classList.remove('active'));
      const mobBtn = document.querySelector(\`.mobile-bottom-tabs [onclick*="\${viewId}"]\`);
      if (mobBtn) mobBtn.classList.add('active');

      showToast('Đang mở: ' + (title || viewId));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }`;

if (html.includes(oldSwitchView)) {
  html = html.replace(oldSwitchView, newSwitchView);
  console.log('Updated switchMainView function with auto-sync');
}

// 6. FIX showToast TO AUTO-DISMISS & MAX 3 QUEUE
const oldShowToast = `function showToast(msg, duration = 2500) {
      const c = document.getElementById('toast-container');
      const t = document.createElement('div');
      t.className = 'toast';
      t.innerHTML = \`<span>💬</span> <span>\${msg}</span>\`;
      c.appendChild(t);
      setTimeout(() => {
        t.style.opacity = '0';
        t.style.transform = 'translateY(10px)';
        t.style.transition = 'all 0.25s ease';
        setTimeout(() => t.remove(), 250);
      }, duration);
    }`;

const newShowToast = `function showToast(msg, duration = 2400) {
      const c = document.getElementById('toast-container');
      if (!c) return;
      // Cap at 3 toasts max
      while (c.children.length >= 3) {
        c.removeChild(c.firstChild);
      }
      const t = document.createElement('div');
      t.className = 'toast';
      t.style.cursor = 'pointer';
      t.innerHTML = \`<span>💬</span> <span style="flex:1;">\${msg}</span> <span style="font-size:11px; opacity:0.5; margin-left:6px;" onclick="this.parentElement.remove()">✕</span>\`;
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
    }`;

if (html.includes(oldShowToast)) {
  html = html.replace(oldShowToast, newShowToast);
  console.log('Updated showToast with auto-dismiss and max-3 cap');
}

// 7. FIX setDeviceMode TO SET CLEAN FULL WIDTH IN DESKTOP MODE
const oldSetDevice = `function setDeviceMode(mode) {
      state.deviceMode = mode;
      document.querySelectorAll('.device-btn').forEach(btn => btn.classList.remove('active'));
      const activeBtn = document.getElementById('btn-mode-' + mode);
      if (activeBtn) activeBtn.classList.add('active');

      const stage = document.getElementById('canvas-stage');
      const root = document.getElementById('app-root');

      if (mode === 'mobile') {
        stage.classList.add('mobile-frame-active');
        root.style.maxWidth = '390px';
        root.style.margin = '0 auto';
        showToast('Đang hiển thị chế độ Mobile iPhone (390px × 844px)');
      } else if (mode === 'desktop') {
        stage.classList.remove('mobile-frame-active');
        root.style.maxWidth = '1440px';
        root.style.margin = '0 auto';
        showToast('Đang hiển thị chế độ Desktop tiêu chuẩn (1440px)');
      } else {
        stage.classList.remove('mobile-frame-active');
        root.style.maxWidth = '100%';
        root.style.margin = '0';
        showToast('Đang hiển thị chế độ Toàn màn hình (Fluid)');
      }
    }`;

const newSetDevice = `function setDeviceMode(mode) {
      state.deviceMode = mode;
      document.querySelectorAll('.device-btn').forEach(btn => btn.classList.remove('active'));
      const activeBtn = document.getElementById('btn-mode-' + mode);
      if (activeBtn) activeBtn.classList.add('active');

      const stage = document.getElementById('canvas-stage');
      const root = document.getElementById('app-root');

      if (mode === 'mobile') {
        stage.classList.add('mobile-frame-active');
        root.style.maxWidth = '390px';
        root.style.margin = '0 auto';
        showToast('Đang hiển thị chế độ Mobile iPhone (390px × 844px)');
      } else if (mode === 'desktop') {
        stage.classList.remove('mobile-frame-active');
        root.style.maxWidth = '100%';
        root.style.margin = '0';
        showToast('Đang hiển thị chế độ Desktop toàn diện OmiHub (Full-width)');
      } else {
        stage.classList.remove('mobile-frame-active');
        root.style.maxWidth = '100%';
        root.style.margin = '0';
        showToast('Đang hiển thị chế độ Toàn màn hình (Fluid)');
      }
    }`;

if (html.includes(oldSetDevice)) {
  html = html.replace(oldSetDevice, newSetDevice);
  console.log('Updated setDeviceMode to fluid full-width desktop');
}

fs.writeFileSync('D:/OmiHub/dashboard.html', html, 'utf8');
console.log('Saved updated dashboard.html. New length:', html.length);
