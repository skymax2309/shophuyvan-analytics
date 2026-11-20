// ops/dev/apply-omihub-rebrand-and-rich-css.mjs
// Rebrands dashboard.html completely to OmiHub with rich, distinctive CSS styling across all 20 views
import fs from 'fs';
import path from 'path';

console.log('⚡ Applying OmiHub complete rebrand & rich CSS system to dashboard.html...');

let html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

// 1. REBRAND: Title, Meta, and Root Variables
html = html.replace(/<title>.*?<\/title>/, '<title>OmiHub ERP — Quản Lý Bán Hàng Đa Kênh Toàn Diện (Một Điểm Chạm, Vạn Đơn Hàng)</title>');

// Replace CSS Variables to make OmiHub Energy Orange the canonical primary palette
const cssVarOld = `:root {
      --primary: #106af2;
      --primary-hover: #0958d9;
      --primary-subtle: #e6f4ff;
      --success: #16a34a;
      --success-subtle: #dcfce7;
      --warning: #f59e0b;
      --warning-subtle: #fef3c7;
      --danger: #ef4444;
      --danger-subtle: #fee2e2;
      --dark: #1e293b;
      --muted: #64748b;
      --border: #e2e8f0;
      --border-light: #f1f5f9;
      --bg-page: #f8fafc;
      --bg-card: #ffffff;
      --sidebar-w: 240px;
      --sidebar-collapsed-w: 68px;
      --header-h: 56px;
      --radius: 10px;
      --radius-sm: 6px;
      --font-main: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
    }`;

const cssVarNew = `:root {
      --primary: #FF6B00;
      --primary-hover: #E65C00;
      --primary-subtle: #FFF7ED;
      --primary-border: #FED7AA;
      --secondary: #0B1A33;
      --secondary-surface: #0F2244;
      --secondary-light: #1E3A66;
      --accent-sync: #38BDF8;
      --accent-sync-subtle: #E0F2FE;
      --success: #10B981;
      --success-subtle: #D1FAE5;
      --warning: #F59E0B;
      --warning-subtle: #FEF3C7;
      --danger: #EF4444;
      --danger-subtle: #FEE2E2;
      --dark: #0F172A;
      --muted: #64748B;
      --border: #E2E8F0;
      --border-light: #F1F5F9;
      --bg-page: #F8FAFC;
      --bg-card: #FFFFFF;
      --sidebar-w: 250px;
      --sidebar-collapsed-w: 68px;
      --header-h: 56px;
      --radius: 12px;
      --radius-sm: 8px;
      --font-main: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
      --shadow-sm: 0 1px 2px 0 rgba(0, 0, 0, 0.05);
      --shadow-md: 0 4px 6px -1px rgba(11, 26, 51, 0.08), 0 2px 4px -2px rgba(11, 26, 51, 0.04);
      --shadow-lg: 0 10px 15px -3px rgba(11, 26, 51, 0.1), 0 4px 6px -4px rgba(11, 26, 51, 0.05);
    }`;

if (html.includes(cssVarOld)) {
  html = html.replace(cssVarOld, cssVarNew);
  console.log('✅ Updated Root CSS Variables to OmiHub Energy Orange & Deep Navy!');
}

// 2. Extra Rich CSS Styling Rules for OmiHub
const richCssAdditions = `
    /* OMIHUB DESIGN SYSTEM EXTENSIONS */
    .brand-logo-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
      text-decoration: none;
    }
    .brand-logo-icon {
      width: 32px;
      height: 32px;
      background: linear-gradient(135deg, #FF6B00 0%, #E65C00 100%);
      border-radius: 9px;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #ffffff;
      box-shadow: 0 4px 10px rgba(255, 107, 0, 0.35);
      flex-shrink: 0;
    }
    .brand-title-wrap {
      display: flex;
      flex-direction: column;
    }
    .brand-title-text {
      font-size: 17px;
      font-weight: 800;
      letter-spacing: -0.02em;
      line-height: 1.1;
    }
    .brand-title-text .part-omi { color: #FF6B00; }
    .brand-title-text .part-hub { color: #0B1A33; }
    .sidebar.collapsed .brand-title-wrap { display: none; }
    
    .brand-slogan-text {
      font-size: 8.5px;
      font-weight: 800;
      color: #94A3B8;
      letter-spacing: 0.11em;
      text-transform: uppercase;
      margin-top: 2px;
    }

    /* CARD STYLING */
    .feature-card, .data-card, .kpi-card {
      background: #ffffff;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      box-shadow: var(--shadow-md);
      transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
    }
    .feature-card:hover, .data-card:hover {
      box-shadow: 0 8px 20px -4px rgba(11, 26, 51, 0.08);
    }

    /* TABLE POLISH */
    .custom-table, .data-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }
    .custom-table thead th, .data-table thead th {
      background: #F8FAFC;
      color: #475569;
      font-weight: 700;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      padding: 12px 14px;
      border-bottom: 1px solid var(--border);
      text-align: left;
      white-space: nowrap;
    }
    .custom-table tbody tr, .data-table tbody tr {
      border-bottom: 1px solid var(--border-light);
      transition: background 0.15s ease;
    }
    .custom-table tbody tr:hover, .data-table tbody tr:hover {
      background: #FFF7ED !important;
    }
    .custom-table tbody td, .data-table tbody td {
      padding: 12px 14px;
      vertical-align: middle;
      color: #1E293B;
    }

    /* BUTTONS */
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      font-family: inherit;
      font-weight: 600;
      font-size: 12.5px;
      padding: 8px 14px;
      border-radius: var(--radius-sm);
      cursor: pointer;
      transition: all 0.15s ease;
      text-decoration: none;
      white-space: nowrap;
      border: 1px solid transparent;
    }
    .btn-primary {
      background: linear-gradient(135deg, #FF6B00 0%, #E65C00 100%);
      color: #ffffff;
      box-shadow: 0 2px 6px rgba(255, 107, 0, 0.35);
    }
    .btn-primary:hover {
      background: linear-gradient(135deg, #E65C00 0%, #CC4D00 100%);
      box-shadow: 0 4px 12px rgba(255, 107, 0, 0.45);
      transform: translateY(-1px);
    }
    .btn-outline {
      background: #ffffff;
      color: #334155;
      border-color: #cbd5e1;
    }
    .btn-outline:hover {
      border-color: var(--primary);
      color: var(--primary);
      background: var(--primary-subtle);
    }

    /* TABS */
    .feature-tab-btn.active {
      color: var(--primary) !important;
      border-bottom-color: var(--primary) !important;
      font-weight: 700 !important;
    }
    .date-pill.active {
      background: var(--primary) !important;
      color: #ffffff !important;
      box-shadow: 0 2px 8px rgba(255, 107, 0, 0.35) !important;
    }

    /* BADGES */
    .status-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 600;
      white-space: nowrap;
    }
    .status-badge.success { background: #dcfce7; color: #15803d; }
    .status-badge.warning { background: #fef3c7; color: #b45309; }
    .status-badge.danger { background: #fee2e2; color: #b91c1c; }
    .status-badge.info { background: #e0f2fe; color: #0369a1; }
    .status-badge.omihub { background: #fff7ed; color: #ea580c; border: 1px solid #fed7aa; }

    /* HUD LASER SCAN */
    .scanner-bay {
      background: radial-gradient(circle at center, #1e293b 0%, #0b1120 100%);
      border: 1px solid #334155;
      border-radius: 12px;
      position: relative;
      overflow: hidden;
      min-height: 240px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      color: #fff;
    }
    .scanner-line {
      position: absolute;
      left: 10%; right: 10%; height: 2px;
      background: linear-gradient(90deg, transparent, #ef4444, #ff6b00, #ef4444, transparent);
      box-shadow: 0 0 15px #ef4444, 0 0 8px #ff6b00;
      animation: scanBeam 2.2s infinite ease-in-out;
    }
`;

// Insert extra CSS
html = html.replace('</style>', `${richCssAdditions}\n</style>`);

// 3. Update Top Control Bar Branding
const topBarBrandOld = `<div class="brand-badge">
      <span>ShipXanh ERP</span>
      <span class="pill" id="live-status-pill">Live Clone • 100% Tính Năng</span>
    </div>`;

const topBarBrandNew = `<div class="brand-badge">
      <div style="display:flex; align-items:center; gap:8px;">
        <div class="brand-logo-icon" style="width:26px; height:26px; border-radius:7px;">
          <svg width="16" height="16" viewBox="0 0 240 240" fill="none"><circle cx="120" cy="120" r="46" stroke="#fff" stroke-width="24"/><rect x="97" y="90" width="12" height="60" rx="6" fill="#fff"/><rect x="131" y="90" width="12" height="60" rx="6" fill="#fff"/><rect x="97" y="114" width="46" height="12" rx="6" fill="#fff"/></svg>
        </div>
        <span style="font-weight:800; font-size:15px; color:#fff;"><span style="color:#FF6B00;">Omi</span>Hub ERP</span>
      </div>
      <span class="brand-slogan-text" style="color:#cbd5e1; border-left:1px solid #334155; padding-left:10px;">MỘT ĐIỂM CHẠM, VẠN ĐƠN HÀNG</span>
      <span class="pill" id="live-status-pill" style="background:rgba(255,107,0,0.15); color:#FF6B00; border:1px solid rgba(255,107,0,0.3);">Vận Hành Đa Kênh Toàn Diện</span>
    </div>`;

html = html.replace(topBarBrandOld, topBarBrandNew);

// 4. Update Sidebar Brand Logo & Slogan
const sidebarBrandOld = `<div class="sidebar-header">
          <a href="#" class="brand-logo-wrap" onclick="switchMainView('view-sales-statistics', 'Báo Cáo Hiệu Suất'); return false;">
            <div class="brand-logo-icon">
              <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>
            </div>
            <span class="menu-title brand-title-text" style="font-size:16px;">ShipXanh</span>
          </a>
          <button class="sidebar-collapse-btn" onclick="toggleSidebarCollapse()" title="Thu gọn / Mở rộng menu">
            <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg>
          </button>
        </div>`;

const sidebarBrandNew = `<div class="sidebar-header">
          <a href="#" class="brand-logo-wrap" onclick="switchMainView('view-sales-statistics', 'Báo Cáo Hiệu Suất'); return false;">
            <div class="brand-logo-icon">
              <svg width="18" height="18" viewBox="0 0 240 240" fill="none"><circle cx="120" cy="120" r="46" stroke="#fff" stroke-width="24"/><rect x="97" y="90" width="12" height="60" rx="6" fill="#fff"/><rect x="131" y="90" width="12" height="60" rx="6" fill="#fff"/><rect x="97" y="114" width="46" height="12" rx="6" fill="#fff"/></svg>
            </div>
            <div class="brand-title-wrap">
              <div class="brand-title-text"><span class="part-omi">Omi</span><span class="part-hub">Hub</span></div>
              <div class="brand-slogan-text">MỘT ĐIỂM CHẠM, VẠN ĐƠN HÀNG</div>
            </div>
          </a>
          <button class="sidebar-collapse-btn" onclick="toggleSidebarCollapse()" title="Thu gọn / Mở rộng menu">
            <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg>
          </button>
        </div>`;

html = html.replace(sidebarBrandOld, sidebarBrandNew);

// 5. Update Mobile Header
const mobileHeaderBrandOld = `<div class="brand-logo-icon">
              <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>
            </div>
            <span class="brand-title-text" id="mobile-brand-title">ShipXanh</span>`;

const mobileHeaderBrandNew = `<div class="brand-logo-icon">
              <svg width="16" height="16" viewBox="0 0 240 240" fill="none"><circle cx="120" cy="120" r="46" stroke="#fff" stroke-width="24"/><rect x="97" y="90" width="12" height="60" rx="6" fill="#fff"/><rect x="131" y="90" width="12" height="60" rx="6" fill="#fff"/><rect x="97" y="114" width="46" height="12" rx="6" fill="#fff"/></svg>
            </div>
            <div class="brand-title-wrap">
              <div class="brand-title-text"><span class="part-omi">Omi</span><span class="part-hub">Hub</span></div>
              <div class="brand-slogan-text" style="font-size:7.5px;">MỘT ĐIỂM CHẠM, VẠN ĐƠN HÀNG</div>
            </div>`;

html = html.replace(mobileHeaderBrandOld, mobileHeaderBrandNew);

// 6. Update Drawer Header
html = html.replace(`<span class="brand-title-text" style="font-size:16px;">ShipXanh ERP</span>`, `<div class="brand-title-text" style="font-size:16px;"><span class="part-omi">Omi</span><span class="part-hub">Hub ERP</span><div class="brand-slogan-text" style="font-size:8px;">MỘT ĐIỂM CHẠM, VẠN ĐƠN HÀNG</div></div>`);

// 7. Replace Global Text Mentions of ShipXanh with OmiHub
html = html.replace(/ShipXanh ERP/g, 'OmiHub ERP');
html = html.replace(/ShipXanh/g, 'OmiHub');
html = html.replace(/shipxanh\.com/g, 'omihub.vn');
html = html.replace(/app\.shipxanh\.com/g, 'app.omihub.vn');

// Save updated file
fs.writeFileSync('D:/OmiHub/dashboard.html', html, 'utf8');
console.log('🎉 Successfully applied OmiHub Rebrand & Rich CSS System to D:/OmiHub/dashboard.html!');
