// ops/dev/generate-complete-dashboard.mjs
// Generates the complete, high-fidelity OmiHub / ShipXanh ERP Multi-screen SPA
import fs from 'fs';
import path from 'path';

console.log('Building full multi-screen dashboard...');

// Read base template and assemble all 7 feature views
const targetFile = path.resolve('D:/OmiHub/dashboard.html');

// Let's create the full HTML content
const html = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ShipXanh ERP — Quản Lý Bán Hàng Đa Kênh (Toàn Bộ Tính Năng)</title>
  <link rel="icon" type="image/svg+xml" href="./assets/branding/omihub-icon.svg" />
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  
  <style>
    :root {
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
    }

    [data-brand="omihub"] {
      --primary: #FF6B00;
      --primary-hover: #E65C00;
      --primary-subtle: #FFF7ED;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--font-main);
      background-color: #0f172a;
      color: var(--dark);
      overflow-x: hidden;
      font-size: 13.5px;
      line-height: 1.45;
    }

    /* TOP SWITCHER CONTROL BAR */
    .view-control-bar {
      position: sticky;
      top: 0;
      z-index: 1000;
      background: #0b1120;
      color: #e2e8f0;
      padding: 10px 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid #1e293b;
      font-size: 12.5px;
      gap: 12px;
      flex-wrap: wrap;
    }
    .view-control-bar .brand-badge {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 700;
      letter-spacing: 0.3px;
    }
    .view-control-bar .brand-badge .pill {
      background: rgba(16, 106, 242, 0.2);
      border: 1px solid rgba(16, 106, 242, 0.5);
      color: #60a5fa;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
    }
    .device-switcher {
      display: flex;
      background: #1e293b;
      padding: 3px;
      border-radius: 8px;
      gap: 3px;
    }
    .device-btn {
      background: transparent;
      border: none;
      color: #94a3b8;
      padding: 6px 14px;
      font-size: 12px;
      font-weight: 600;
      border-radius: 6px;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 6px;
      transition: all 0.2s ease;
      font-family: inherit;
    }
    .device-btn.active {
      background: var(--primary);
      color: #ffffff;
      box-shadow: 0 2px 8px rgba(16, 106, 242, 0.4);
    }
    .quick-actions {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .action-chip {
      background: #1e293b;
      border: 1px solid #334155;
      color: #cbd5e1;
      padding: 5px 12px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 11.5px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      transition: all 0.2s;
    }
    .action-chip:hover {
      background: #334155;
      color: #fff;
    }

    /* CANVAS STAGE & APP ROOT */
    .canvas-stage {
      min-height: calc(100vh - 54px);
      display: flex;
      justify-content: center;
      align-items: flex-start;
      padding: 0;
      background: #0f172a;
      transition: padding 0.3s ease;
    }
    .canvas-stage.mobile-frame-active {
      padding: 36px 16px 60px;
      background: radial-gradient(circle at top, #1e293b 0%, #0b1120 100%);
    }

    .app-root {
      width: 100%;
      min-height: calc(100vh - 54px);
      background: var(--bg-page);
      display: flex;
      position: relative;
      transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
    }

    .canvas-stage.mobile-frame-active .app-root {
      max-width: 390px;
      height: 844px;
      min-height: 844px;
      border-radius: 44px;
      box-shadow: 0 25px 60px -15px rgba(0, 0, 0, 0.7), 0 0 0 12px #1e293b, 0 0 0 14px #475569;
      overflow: hidden;
      flex-direction: column;
    }

    /* SIDEBAR */
    .sidebar {
      width: var(--sidebar-w);
      background: #ffffff;
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      flex-shrink: 0;
      height: calc(100vh - 54px);
      position: sticky;
      top: 54px;
      transition: width 0.25s ease;
      z-index: 50;
    }
    .sidebar.collapsed { width: var(--sidebar-collapsed-w); }
    .sidebar-header {
      height: 56px;
      padding: 0 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--border-light);
    }
    .brand-logo-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
      text-decoration: none;
      color: var(--dark);
      font-weight: 800;
      font-size: 17px;
      overflow: hidden;
      white-space: nowrap;
    }
    .brand-logo-icon {
      width: 32px;
      height: 32px;
      border-radius: 8px;
      background: linear-gradient(135deg, #106af2, #3b82f6);
      display: flex;
      align-items: center;
      justify-content: center;
      color: #ffffff;
      flex-shrink: 0;
      box-shadow: 0 2px 6px rgba(16, 106, 242, 0.35);
    }
    [data-brand="omihub"] .brand-logo-icon {
      background: linear-gradient(135deg, #FF6B00, #F97316);
      box-shadow: 0 2px 6px rgba(255, 107, 0, 0.35);
    }
    .sidebar-collapse-btn {
      background: transparent;
      border: none;
      color: var(--muted);
      cursor: pointer;
      padding: 6px;
      border-radius: 6px;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: all 0.2s;
    }
    .sidebar-collapse-btn:hover {
      background: var(--border-light);
      color: var(--dark);
    }

    /* MENU */
    .sidebar-menu {
      flex: 1;
      overflow-y: auto;
      padding: 10px 8px;
    }
    .sidebar-menu::-webkit-scrollbar { width: 4px; }
    .sidebar-menu::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 4px; }

    .menu-group { margin-bottom: 4px; }
    .menu-item {
      display: flex;
      align-items: center;
      padding: 8px 12px;
      border-radius: 8px;
      color: #334155;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.15s ease;
      position: relative;
      user-select: none;
      text-decoration: none;
      justify-content: space-between;
    }
    .menu-item:hover { background: #f1f5f9; color: #0f172a; }
    .menu-item.active { background: var(--primary-subtle); color: var(--primary); font-weight: 700; }
    .menu-item-left {
      display: flex;
      align-items: center;
      gap: 12px;
      overflow: hidden;
      white-space: nowrap;
    }
    .menu-icon {
      width: 18px;
      height: 18px;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .menu-chevron { font-size: 10px; color: #94a3b8; transition: transform 0.2s ease; }
    .menu-group.open .menu-chevron { transform: rotate(180deg); }
    .sidebar.collapsed .menu-title,
    .sidebar.collapsed .menu-chevron,
    .sidebar.collapsed .submenu { display: none !important; }

    .submenu {
      padding-left: 36px;
      padding-top: 2px;
      padding-bottom: 4px;
      display: none;
    }
    .menu-group.open .submenu { display: block; }
    .submenu-item {
      padding: 6px 10px;
      font-size: 12.5px;
      color: #475569;
      cursor: pointer;
      border-radius: 6px;
      display: block;
      text-decoration: none;
      transition: all 0.15s;
    }
    .submenu-item:hover { color: var(--primary); background: #f8fafc; }
    .submenu-item.active { color: var(--primary); font-weight: 600; background: var(--primary-subtle); }

    .sidebar-footer {
      padding: 12px 14px;
      border-top: 1px solid var(--border-light);
      background: #fafafa;
    }
    .shop-profile-card {
      display: flex;
      align-items: center;
      gap: 10px;
      cursor: pointer;
      padding: 6px;
      border-radius: 8px;
      transition: background 0.2s;
    }
    .shop-profile-card:hover { background: #f1f5f9; }
    .shop-avatar {
      width: 34px;
      height: 34px;
      border-radius: 50%;
      background: #f97316;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #fff;
      font-weight: 700;
      font-size: 13px;
      flex-shrink: 0;
    }
    .shop-info { overflow: hidden; white-space: nowrap; flex: 1; }
    .shop-name { font-size: 12px; font-weight: 700; color: #1e293b; text-overflow: ellipsis; overflow: hidden; }
    .shop-email { font-size: 11px; color: #64748b; text-overflow: ellipsis; overflow: hidden; }
    .shop-tag { font-size: 10px; color: #ea580c; font-weight: 600; }

    /* MAIN CONTAINER & TOPBAR */
    .main-wrapper {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-width: 0;
      background: var(--bg-page);
      overflow-y: auto;
      height: calc(100vh - 54px);
    }
    .canvas-stage.mobile-frame-active .main-wrapper { height: 100%; }

    .content-topbar {
      background: #ffffff;
      border-bottom: 1px solid var(--border);
      padding: 12px 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }
    .filter-group-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .date-pill-group {
      display: flex;
      background: #f1f5f9;
      padding: 3px;
      border-radius: 8px;
      gap: 2px;
    }
    .date-pill {
      background: transparent;
      border: none;
      padding: 6px 14px;
      font-size: 12.5px;
      font-weight: 500;
      color: #475569;
      border-radius: 6px;
      cursor: pointer;
      transition: all 0.15s ease;
      font-family: inherit;
    }
    .date-pill.active {
      background: var(--primary);
      color: #ffffff;
      font-weight: 600;
      box-shadow: 0 2px 6px rgba(16, 106, 242, 0.3);
    }
    .date-pill:hover:not(.active) { color: #0f172a; }

    .date-range-box {
      display: flex;
      align-items: center;
      gap: 8px;
      background: #ffffff;
      border: 1px solid var(--border);
      padding: 6px 12px;
      border-radius: 8px;
      font-size: 12px;
      color: #334155;
      cursor: pointer;
      transition: border 0.2s;
    }
    .date-range-box:hover { border-color: var(--primary); }

    .shop-select-box {
      display: flex;
      align-items: center;
      gap: 8px;
      background: #ffffff;
      border: 1px solid var(--border);
      padding: 6px 14px;
      border-radius: 8px;
      font-size: 12.5px;
      font-weight: 500;
      color: #334155;
      cursor: pointer;
    }
    .shop-select-box:hover { border-color: var(--primary); }

    /* DASHBOARD BODY */
    .dashboard-body {
      padding: 20px 24px 40px;
      display: flex;
      flex-direction: column;
      gap: 20px;
      max-width: 1400px;
      margin: 0 auto;
      width: 100%;
    }

    /* VIEW PANELS */
    .view-panel {
      animation: fadeIn 0.2s ease-in-out;
    }
    @keyframes fadeIn {
      from { opacity: 0; transform: translateY(4px); }
      to { opacity: 1; transform: translateY(0); }
    }

    /* COMMON COMPONENTS ACROSS FEATURES */
    .page-header-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 16px;
      gap: 12px;
      flex-wrap: wrap;
    }
    .page-title {
      font-size: 18px;
      font-weight: 800;
      color: var(--dark);
    }
    .page-subtitle {
      font-size: 12.5px;
      color: var(--muted);
      margin-top: 2px;
    }

    .feature-tabs-bar {
      display: flex;
      gap: 8px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 16px;
      overflow-x: auto;
      padding-bottom: 2px;
    }
    .feature-tab-btn {
      background: transparent;
      border: none;
      padding: 8px 14px;
      font-size: 13px;
      font-weight: 600;
      color: #64748b;
      cursor: pointer;
      border-bottom: 2px solid transparent;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      white-space: nowrap;
      font-family: inherit;
    }
    .feature-tab-btn.active {
      color: var(--primary);
      border-bottom-color: var(--primary);
    }
    .tab-counter {
      background: #f1f5f9;
      color: #475569;
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
    }
    .feature-tab-btn.active .tab-counter {
      background: var(--primary-subtle);
      color: var(--primary);
    }

    .filter-toolbar {
      background: #ffffff;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 14px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 16px;
      flex-wrap: wrap;
    }
    .filter-toolbar-left {
      display: flex;
      align-items: center;
      gap: 10px;
      flex: 1;
      min-width: 260px;
    }
    .search-input {
      width: 100%;
      max-width: 320px;
      padding: 8px 12px;
      border: 1px solid var(--border);
      border-radius: 8px;
      font-size: 12.5px;
      font-family: inherit;
      outline: none;
      transition: border-color 0.15s;
    }
    .search-input:focus { border-color: var(--primary); }

    .select-input {
      padding: 8px 12px;
      border: 1px solid var(--border);
      border-radius: 8px;
      font-size: 12.5px;
      font-family: inherit;
      background: #ffffff;
      outline: none;
      color: #334155;
    }

    .btn {
      padding: 8px 14px;
      border-radius: 8px;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
      border: 1px solid transparent;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      transition: all 0.15s;
    }
    .btn-secondary { background: #ffffff; border-color: var(--border); color: #334155; }
    .btn-secondary:hover { background: #f1f5f9; }
    .btn-primary { background: var(--primary); color: #ffffff; }
    .btn-primary:hover { background: var(--primary-hover); }
    .btn-success { background: var(--success); color: #ffffff; }
    .btn-danger { background: var(--danger); color: #ffffff; }

    /* DATA TABLES */
    .data-card {
      background: #ffffff;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      overflow: hidden;
      box-shadow: 0 1px 3px rgba(0,0,0,0.02);
    }
    .data-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12.5px;
    }
    .data-table th {
      background: #f8fafc;
      color: #64748b;
      font-weight: 600;
      text-align: left;
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
      white-space: nowrap;
    }
    .data-table td {
      padding: 12px 14px;
      border-bottom: 1px solid var(--border-light);
      color: #334155;
      vertical-align: middle;
    }
    .data-table tr:hover td { background: #f8fafc; }

    /* STATUS BADGES */
    .status-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
    }
    .status-badge.success { background: #ecfdf5; color: #047857; }
    .status-badge.warning { background: #fffbeb; color: #b45309; }
    .status-badge.danger { background: #fef2f2; color: #b91c1c; }
    .status-badge.info { background: #eff6ff; color: #1d4ed8; }

    /* KPI GRID */
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 16px;
    }
    .kpi-card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px 20px;
      display: flex;
      align-items: center;
      gap: 16px;
      cursor: pointer;
      transition: transform 0.2s, box-shadow 0.2s;
    }
    .kpi-card:hover { transform: translateY(-2px); box-shadow: 0 6px 16px rgba(0, 0, 0, 0.05); }
    .kpi-icon-wrap {
      width: 46px; height: 46px; border-radius: 12px;
      display: flex; align-items: center; justify-content: center; flex-shrink: 0;
    }
    .kpi-icon-wrap.green { background: #ecfdf5; color: var(--success); }
    .kpi-icon-wrap.yellow { background: #fffbeb; color: var(--warning); }
    .kpi-icon-wrap.red { background: #fef2f2; color: var(--danger); }
    .kpi-icon-wrap.blue { background: #eff6ff; color: var(--primary); }
    .kpi-content { display: flex; flex-direction: column; }
    .kpi-label { font-size: 12.5px; color: #64748b; display: flex; align-items: center; gap: 4px; }
    .kpi-value { font-size: 24px; font-weight: 700; letter-spacing: -0.5px; margin-top: 2px; }
    .kpi-value.green { color: var(--success); }
    .kpi-value.yellow { color: var(--warning); }
    .kpi-value.red { color: var(--danger); }
    .kpi-value.blue { color: var(--primary); }

    /* CHART CARD */
    .chart-card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 20px 24px;
    }
    .chart-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 20px;
      flex-wrap: wrap;
      gap: 12px;
    }
    .chart-title-left { display: flex; align-items: center; gap: 10px; }
    .chart-icon-box {
      width: 32px; height: 32px; border-radius: 8px;
      background: #f1f5f9; display: flex; align-items: center; justify-content: center; color: #475569;
    }
    .chart-title { font-size: 15px; font-weight: 700; color: var(--dark); }
    .chart-subtitle { font-size: 12px; color: #94a3b8; }
    .chart-legend { display: flex; align-items: center; gap: 18px; font-size: 12px; color: #475569; }
    .legend-item { display: flex; align-items: center; gap: 6px; cursor: pointer; }
    .legend-line { width: 14px; height: 3px; background: var(--success); border-radius: 2px; }
    .legend-bar-blue { width: 10px; height: 10px; background: #106af2; border-radius: 2px; }
    .legend-bar-red { width: 10px; height: 10px; background: #ef4444; border-radius: 2px; }

    .chart-svg-container { width: 100%; height: 300px; position: relative; }
    .chart-svg-container svg { width: 100%; height: 100%; }
    .chart-tooltip {
      position: absolute; background: #1e293b; color: #ffffff;
      padding: 8px 12px; border-radius: 8px; font-size: 11.5px;
      pointer-events: none; display: none; z-index: 10;
    }

    /* BOTTOM GRID */
    .bottom-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    .bottom-card {
      background: var(--bg-card); border: 1px solid var(--border);
      border-radius: var(--radius); padding: 20px; display: flex; flex-direction: column;
    }
    .tab-header { display: flex; border-bottom: 1px solid var(--border-light); margin-bottom: 16px; gap: 24px; }
    .tab-btn {
      background: transparent; border: none; padding: 8px 4px 12px;
      font-size: 13.5px; font-weight: 600; color: #64748b; cursor: pointer; position: relative; font-family: inherit;
    }
    .tab-btn.active { color: var(--primary); }
    .tab-btn.active::after {
      content: ''; position: absolute; bottom: -1px; left: 0; right: 0;
      height: 2px; background: var(--primary);
    }
    .breakdown-section-title { font-size: 12px; color: #94a3b8; text-transform: uppercase; font-weight: 600; margin-bottom: 12px; }
    .breakdown-list { display: flex; flex-direction: column; gap: 14px; flex: 1; }
    .breakdown-row { display: flex; align-items: center; justify-content: space-between; font-size: 13.5px; }
    .breakdown-item-left { display: flex; align-items: center; gap: 10px; color: #334155; }
    .item-icon-circle { width: 28px; height: 28px; border-radius: 50%; display: flex; align-items: center; justify-content: center; }
    .item-icon-circle.green { background: #dcfce7; color: var(--success); }
    .item-icon-circle.orange { background: #ffedd5; color: #ea580c; }
    .item-val { font-weight: 600; font-family: monospace, inherit; font-size: 14px; }
    .total-revenue-banner {
      margin-top: 20px; background: #eff6ff; border: 1px solid #bfdbfe;
      border-radius: 8px; padding: 12px 16px; display: flex;
      align-items: center; justify-content: space-between; color: var(--primary); font-weight: 700;
    }

    .donuts-wrap { display: flex; align-items: center; justify-content: space-around; padding: 10px 0; margin-bottom: 16px; }
    .donut-chart-box { position: relative; width: 110px; height: 110px; display: flex; align-items: center; justify-content: center; }
    .donut-center-label { position: absolute; text-align: center; }
    .donut-val { font-size: 16px; font-weight: 800; color: #1e293b; }
    .donut-sub { font-size: 10px; color: #64748b; }

    .channel-legend { display: flex; flex-wrap: wrap; gap: 12px; font-size: 11.5px; margin-bottom: 16px; justify-content: center; }
    .channel-badge { display: flex; align-items: center; gap: 5px; color: #475569; }
    .dot-shopee { width: 8px; height: 8px; border-radius: 50%; background: #ea580c; }
    .dot-tiktok { width: 8px; height: 8px; border-radius: 50%; background: #0f172a; }
    .dot-lazada { width: 8px; height: 8px; border-radius: 50%; background: #2563eb; }
    .dot-shipxanh { width: 8px; height: 8px; border-radius: 50%; background: #059669; }

    .channel-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    .channel-table th { text-align: left; padding: 8px 10px; color: #64748b; font-weight: 600; background: #f8fafc; border-top: 1px solid var(--border-light); border-bottom: 1px solid var(--border-light); }
    .channel-table td { padding: 10px; border-bottom: 1px solid var(--border-light); color: #334155; }
    .channel-table tr:hover td { background: #f8fafc; }
    .expand-btn {
      background: transparent; border: 1px solid #cbd5e1; width: 18px; height: 18px;
      border-radius: 4px; display: inline-flex; align-items: center; justify-content: center; font-size: 11px; cursor: pointer; margin-right: 6px;
    }

    /* MOBILE HEAD & TABS */
    .mobile-header {
      display: none; height: 52px; background: #ffffff;
      border-bottom: 1px solid var(--border); padding: 0 16px;
      align-items: center; justify-content: space-between; position: sticky; top: 0; z-index: 60;
    }
    .mobile-header-left { display: flex; align-items: center; gap: 12px; }
    .mobile-bottom-tabs {
      display: none; height: 56px; background: #ffffff;
      border-top: 1px solid var(--border); position: sticky; bottom: 0; z-index: 60;
      grid-template-columns: repeat(5, 1fr); padding: 4px 0;
    }
    .mobile-tab-item {
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      color: #64748b; font-size: 10px; gap: 3px; cursor: pointer; text-decoration: none;
    }
    .mobile-tab-item.active { color: var(--primary); font-weight: 700; }

    .mobile-drawer-overlay {
      position: fixed; top: 0; left: 0; right: 0; bottom: 0;
      background: rgba(15, 23, 42, 0.5); backdrop-filter: blur(2px); z-index: 999;
      display: none; opacity: 0; transition: opacity 0.25s ease;
    }
    .mobile-drawer-overlay.active { display: block; opacity: 1; }
    .mobile-drawer {
      position: fixed; top: 0; left: 0; bottom: 0; width: 290px;
      background: #ffffff; z-index: 1000; box-shadow: 4px 0 20px rgba(0,0,0,0.15);
      display: flex; flex-direction: column; transform: translateX(-100%); transition: transform 0.25s ease;
    }
    .mobile-drawer.active { transform: translateX(0); }

    /* RESPONSIVE */
    @media (max-width: 1024px) {
      .sidebar { display: none; }
      .mobile-header { display: flex; }
      .mobile-bottom-tabs { display: grid; }
      .kpi-grid { grid-template-columns: repeat(2, 1fr); }
      .bottom-grid { grid-template-columns: 1fr; }
      .dashboard-body { padding: 14px 14px 70px; }
      .content-topbar { padding: 10px 14px; }
    }
    .canvas-stage.mobile-frame-active .sidebar { display: none !important; }
    .canvas-stage.mobile-frame-active .mobile-header { display: flex !important; }
    .canvas-stage.mobile-frame-active .mobile-bottom-tabs { display: grid !important; }
    .canvas-stage.mobile-frame-active .kpi-grid { grid-template-columns: repeat(2, 1fr) !important; gap: 10px; }
    .canvas-stage.mobile-frame-active .bottom-grid { grid-template-columns: 1fr !important; }
    .canvas-stage.mobile-frame-active .dashboard-body { padding: 12px 12px 70px !important; }
    .canvas-stage.mobile-frame-active .content-topbar { padding: 8px 12px !important; }

    /* MODAL */
    .modal-backdrop {
      position: fixed; top: 0; left: 0; right: 0; bottom: 0;
      background: rgba(15, 23, 42, 0.6); backdrop-filter: blur(3px); z-index: 2000;
      display: none; align-items: center; justify-content: center; padding: 16px;
    }
    .modal-backdrop.open { display: flex; }
    .modal-box {
      background: #ffffff; border-radius: 14px; width: 100%; max-width: 520px;
      box-shadow: 0 20px 40px rgba(0,0,0,0.2); overflow: hidden;
    }
    .modal-header { padding: 16px 20px; border-bottom: 1px solid var(--border-light); display: flex; align-items: center; justify-content: space-between; }
    .modal-title { font-size: 16px; font-weight: 700; color: var(--dark); }
    .modal-close { background: none; border: none; font-size: 20px; cursor: pointer; color: #94a3b8; }
    .modal-body { padding: 20px; }
    .modal-footer { padding: 12px 20px; border-top: 1px solid var(--border-light); background: #f8fafc; display: flex; justify-content: flex-end; gap: 10px; }

    /* TOAST */
    .toast-container { position: fixed; bottom: 24px; right: 24px; z-index: 3000; display: flex; flex-direction: column; gap: 8px; }
    .toast {
      background: #1e293b; color: #ffffff; padding: 10px 18px; border-radius: 8px;
      font-size: 12.5px; box-shadow: 0 10px 25px rgba(0,0,0,0.25); border-left: 4px solid var(--primary);
      display: flex; align-items: center; gap: 10px;
    }
  </style>
</head>
<body>

  <!-- TOP CONTROL BAR -->
  <div class="view-control-bar">
    <div class="brand-badge">
      <span>ShipXanh ERP</span>
      <span class="pill" id="live-status-pill">Live Clone • 100% Tính Năng</span>
    </div>

    <!-- DEVICE SWITCHER -->
    <div class="device-switcher">
      <button class="device-btn active" id="btn-mode-desktop" onclick="setDeviceMode('desktop')">
        <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
        Desktop (1440px)
      </button>
      <button class="device-btn" id="btn-mode-mobile" onclick="setDeviceMode('mobile')">
        <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="5" y="2" width="14" height="20" rx="3"/><path d="M12 18h.01"/></svg>
        Mobile iPhone (390px)
      </button>
      <button class="device-btn" id="btn-mode-fluid" onclick="setDeviceMode('fluid')">
        <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>
        Toàn màn hình
      </button>
    </div>

    <!-- QUICK ACTIONS -->
    <div class="quick-actions">
      <button class="action-chip" onclick="toggleBrandTheme()" title="Chuyển đổi theme OmiHub và ShipXanh">
        <span id="theme-color-bullet" style="display:inline-block; width:10px; height:10px; border-radius:50%; background:#106af2;"></span>
        <span id="theme-text-label">Theme: ShipXanh (Xanh)</span>
      </button>
      <button class="action-chip" onclick="switchMainView('view-scan-packing', 'Quét Mã Đóng Gói')">
        📷 Quét mã
      </button>
      <button class="action-chip" onclick="switchMainView('view-shop-list', 'Quản Lý Shop')">
        🏪 9 Shop sàn
      </button>
      <button class="action-chip" onclick="switchMainView('view-copy-products', 'Copy Sản Phẩm')">
        📑 Copy đa sàn
      </button>
    </div>
  </div>

  <!-- CANVAS STAGE -->
  <div class="canvas-stage" id="canvas-stage">
    <div class="app-root" id="app-root">

      <!-- MOBILE HEADER -->
      <div class="mobile-header">
        <div class="mobile-header-left">
          <button class="sidebar-collapse-btn" onclick="toggleMobileDrawer()">
            <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg>
          </button>
          <div class="brand-logo-wrap">
            <div class="brand-logo-icon">
              <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>
            </div>
            <span class="brand-title-text" id="mobile-brand-title">ShipXanh</span>
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          <button class="sidebar-collapse-btn" onclick="openModal('modal-shop-selector')">
            <span style="font-size:11px; font-weight:700; color:#ea580c; background:#fff7ed; padding:3px 8px; border-radius:6px; border:1px solid #fed7aa;">@HCM</span>
          </button>
        </div>
      </div>

      <!-- DESKTOP SIDEBAR (12 MODULES) -->
      <aside class="sidebar" id="sidebar">
        <div class="sidebar-header">
          <a href="#" class="brand-logo-wrap" onclick="switchMainView('view-sales-statistics', 'Báo Cáo Hiệu Suất'); return false;">
            <div class="brand-logo-icon">
              <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>
            </div>
            <span class="menu-title brand-title-text" style="font-size:16px;">ShipXanh</span>
          </a>
          <button class="sidebar-collapse-btn" onclick="toggleSidebarCollapse()" title="Thu gọn / Mở rộng menu">
            <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg>
          </button>
        </div>

        <nav class="sidebar-menu" id="sidebar-menu-nav">
          
          <!-- 1. Báo Cáo -->
          <div class="menu-group">
            <a class="menu-item active" id="nav-sales-statistics" href="#sales-statistics" onclick="switchMainView('view-sales-statistics', 'Báo Cáo Hiệu Suất', this)">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M3 3v18h18M18 9l-5 5-4-4-3 3"/></svg>
                </span>
                <span class="menu-title">Báo Cáo</span>
              </div>
            </a>
          </div>

          <!-- 2. Đơn Hàng TMĐT -->
          <div class="menu-group open">
            <div class="menu-item" onclick="toggleMenuGroup(this)">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M6 2L3 6v14a2 2 0 002 2h14a2 2 0 002-2V6l-3-4zM3 6h18M16 10a4 4 0 01-8 0"/></svg>
                </span>
                <span class="menu-title">Đơn Hàng TMĐT</span>
              </div>
              <span class="menu-chevron">▼</span>
            </div>
            <div class="submenu">
              <a class="submenu-item" id="nav-order-list" href="#order-list" onclick="switchMainView('view-order-list', 'Quản Lý Đơn Bán TMĐT', this)">Quản lý đơn bán</a>
              <a class="submenu-item" href="#order-return" onclick="switchMainView('view-order-list', 'Quản Lý Trả Hàng', this)">Quản lý trả hàng</a>
              <a class="submenu-item" href="#print-tasks" onclick="showToast('Mở lịch sử in đơn hàng')">Lịch sử in đơn</a>
              <a class="submenu-item" href="#pick-list" onclick="showToast('Mở danh sách nhặt hàng')">Nhặt hàng</a>
              <a class="submenu-item" href="#delivery-bills" onclick="showToast('Mở phiếu giao nhận')">Phiếu giao / nhận</a>
            </div>
          </div>

          <!-- 3. Đơn Hàng POS -->
          <div class="menu-group">
            <div class="menu-item" onclick="toggleMenuGroup(this)">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 002 1.61h9.72a2 2 0 002-1.61L23 6H6"/></svg>
                </span>
                <span class="menu-title">Đơn Hàng POS</span>
              </div>
              <span class="menu-chevron">▼</span>
            </div>
            <div class="submenu">
              <a class="submenu-item" href="#pos-list" onclick="showToast('Mở danh sách đơn POS')">Danh sách đơn POS</a>
              <a class="submenu-item" href="#pos-create" onclick="showToast('Mở tạo đơn POS tại quầy')">Bán hàng tại quầy</a>
              <a class="submenu-item" href="#pos-ship" onclick="showToast('Mở tạo đơn POS gọi ship')">Tạo đơn gọi ship</a>
            </div>
          </div>

          <!-- 4. Chat Đa Kênh -->
          <div class="menu-group">
            <a class="menu-item" id="nav-omnichannel-chat" href="#chat" onclick="switchMainView('view-omnichannel-chat', 'Hộp Thư Chat Đa Kênh', this)">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z"/></svg>
                </span>
                <span class="menu-title">Chat Đa Kênh</span>
              </div>
            </a>
          </div>

          <!-- 5. Quét Mã -->
          <div class="menu-group">
            <a class="menu-item" id="nav-scan-packing" href="#scan" onclick="switchMainView('view-scan-packing', 'Quét Đóng Gói Hàng Loạt', this)">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v3M14 20h6"/></svg>
                </span>
                <span class="menu-title">Quét Mã</span>
              </div>
            </a>
          </div>

          <!-- 6. AI Tự Động -->
          <div class="menu-group">
            <a class="menu-item" id="nav-auto-bot" href="#bot" onclick="switchMainView('view-auto-bot', 'AI Vận Hành Tự Động', this)">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="10" rx="2"/><circle cx="12" cy="5" r="2"/><path d="M12 7v4M8 15h0M16 15h0"/></svg>
                </span>
                <span class="menu-title">AI Tự Động</span>
              </div>
            </a>
          </div>

          <!-- 7. Quản Lý Shop -->
          <div class="menu-group">
            <a class="menu-item" id="nav-shop-list" href="#shops" onclick="switchMainView('view-shop-list', 'Danh Sách Shop Liên Kết (9 Shop)', this)">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M3 21h18M3 7v1a3 3 0 006 0V7m0 1a3 3 0 006 0V7m0 1a3 3 0 006 0V7H3l2-4h14l2 4M5 21V10.85M19 21V10.85M9 21v-4a2 2 0 012-2h2a2 2 0 012 2v4"/></svg>
                </span>
                <span class="menu-title">Quản Lý Shop</span>
              </div>
            </a>
          </div>

          <!-- 8. Copy Sản Phẩm -->
          <div class="menu-group">
            <a class="menu-item" id="nav-copy-products" href="#copy" onclick="switchMainView('view-copy-products', 'Copy Sản Phẩm Đa Sàn', this)">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
                </span>
                <span class="menu-title">Copy Sản Phẩm</span>
              </div>
            </a>
          </div>

          <!-- 9. Sản Phẩm Kho -->
          <div class="menu-group">
            <a class="menu-item" id="nav-product-list" href="#products" onclick="switchMainView('view-product-list', 'Quản Lý Sản Phẩm Kho', this)">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/></svg>
                </span>
                <span class="menu-title">Sản Phẩm Kho</span>
              </div>
            </a>
          </div>

          <!-- 10. Khách hàng -->
          <div class="menu-group">
            <a class="menu-item" href="#customers" onclick="showToast('Mở danh sách khách hàng đa kênh')">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>
                </span>
                <span class="menu-title">Khách hàng</span>
              </div>
            </a>
          </div>

          <!-- 11. Quay Video -->
          <div class="menu-group">
            <a class="menu-item" href="#video" onclick="showToast('Khởi động camera quay video đóng gói')">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>
                </span>
                <span class="menu-title">Quay Video</span>
              </div>
            </a>
          </div>

          <!-- 12. Nhân Sự -->
          <div class="menu-group">
            <a class="menu-item" href="#staff" onclick="showToast('Mở quản lý thành viên & phân quyền')">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                </span>
                <span class="menu-title">Nhân Sự</span>
              </div>
            </a>
          </div>

        </nav>

        <!-- USER & SHOP FOOTER PROFILE -->
        <div class="sidebar-footer">
          <div class="shop-profile-card" onclick="openModal('modal-shop-selector')" title="Nhấn để đổi cửa hàng hoặc quản lý tài khoản">
            <div class="shop-avatar">HCM</div>
            <div class="shop-info">
              <div class="shop-name">KHO GIA DỤNG HCM</div>
              <div class="shop-email">nghiemchihuy@gmail.com</div>
              <div class="shop-tag">@KHO GIA DỤNG HCM • Chủ sở hữu</div>
            </div>
            <svg width="16" height="16" fill="none" stroke="#94a3b8" stroke-width="2" viewBox="0 0 24 24"><path d="M9 18l6-6-6-6"/></svg>
          </div>
        </div>
      </aside>

      <!-- MAIN WRAPPER -->
      <main class="main-wrapper">

        <!-- TOPBAR -->
        <div class="content-topbar">
          <div class="filter-group-left">
            <div class="date-pill-group">
              <button class="date-pill active" onclick="setDateFilter('today', this)">Hôm nay</button>
              <button class="date-pill" onclick="setDateFilter('yesterday', this)">Hôm qua</button>
              <button class="date-pill" onclick="setDateFilter('7days', this)">7 ngày qua</button>
              <button class="date-pill" onclick="setDateFilter('30days', this)">30 ngày qua</button>
            </div>
            <div class="date-range-box" onclick="openModal('modal-date-picker')" title="Chọn ngày tùy chỉnh">
              <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
              <span id="active-date-display">19/11/2026 — 19/11/2026</span>
            </div>
          </div>
          <div class="shop-select-box" onclick="openModal('modal-shop-selector')" title="Lọc theo cửa hàng">
            <span id="active-shop-label">Tất cả shop</span>
            <svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>
          </div>
        </div>

        <div class="dashboard-body">

          <!-- ============================================================
               VIEW 1: BÁO CÁO HIỆU SUẤT TỔNG QUAN (SALES STATISTICS)
               ============================================================ -->
          <div class="view-panel" id="view-sales-statistics">
            <!-- 4 KPI Cards -->
            <section class="kpi-grid">
              <div class="kpi-card" onclick="showToast('Doanh thu hôm nay: 363,000 đ')">
                <div class="kpi-icon-wrap green">
                  <svg width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M6 2L3 6v14a2 2 0 002 2h14a2 2 0 002-2V6l-3-4zM3 6h18M16 10a4 4 0 01-8 0"/></svg>
                </div>
                <div class="kpi-content">
                  <div class="kpi-label">Doanh thu <span style="font-size:10px; opacity:0.7;">ⓘ</span></div>
                  <div class="kpi-value green" id="metric-revenue">363,000</div>
                </div>
              </div>

              <div class="kpi-card" onclick="showToast('Lợi nhuận tạm tính sau khi trừ giá vốn: -481,125 đ')">
                <div class="kpi-icon-wrap yellow">
                  <svg width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M19 5c-1.5 0-2.8 1.4-3 2-3.5-1.5-11-.3-11 5 0 1.8 0 3 2 4.5V20h4v-2h3v2h4v-4c1-.5 1.5-1 2-2.5V8c0-1.5-1.5-3-3-3z"/><path d="M16 9h.01"/></svg>
                </div>
                <div class="kpi-content">
                  <div class="kpi-label">Lợi nhuận</div>
                  <div class="kpi-value yellow" id="metric-profit">-481,125</div>
                </div>
              </div>

              <div class="kpi-card" onclick="showToast('Tỉ lệ đơn hoàn huỷ hôm nay: 0 đơn (0%)')">
                <div class="kpi-icon-wrap red">
                  <svg width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>
                </div>
                <div class="kpi-content">
                  <div class="kpi-label">Đơn hoàn/huỷ <span style="font-size:10px; opacity:0.7;">ⓘ</span></div>
                  <div class="kpi-value red" id="metric-returns">0</div>
                </div>
              </div>

              <div class="kpi-card" onclick="showToast('Tổng đơn hàng đã bán hôm nay: 4 đơn')">
                <div class="kpi-icon-wrap blue">
                  <svg width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/></svg>
                </div>
                <div class="kpi-content">
                  <div class="kpi-label">Đơn đã bán <span style="font-size:10px; opacity:0.7;">ⓘ</span></div>
                  <div class="kpi-value blue" id="metric-orders">4</div>
                </div>
              </div>
            </section>

            <!-- Chart -->
            <section class="chart-card" style="margin-top:20px;">
              <div class="chart-header">
                <div class="chart-title-left">
                  <div class="chart-icon-box">
                    <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M3 3v18h18M18 9l-5 5-4-4-3 3"/></svg>
                  </div>
                  <div>
                    <div class="chart-title">Hiệu suất theo ngày</div>
                    <div class="chart-subtitle" id="chart-date-subtitle">13/11 - 19/11</div>
                  </div>
                </div>
                <div class="chart-legend">
                  <div class="legend-item"><span class="legend-line"></span><span>Doanh thu</span></div>
                  <div class="legend-item"><span class="legend-bar-blue"></span><span>Đơn đã bán</span></div>
                  <div class="legend-item"><span class="legend-bar-red"></span><span>Đơn huỷ</span></div>
                </div>
              </div>

              <div class="chart-svg-container" id="chart-container">
                <svg viewBox="0 0 1000 300" preserveAspectRatio="none">
                  <defs>
                    <linearGradient id="revenueGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stop-color="#22c55e" stop-opacity="0.32"/>
                      <stop offset="85%" stop-color="#22c55e" stop-opacity="0.02"/>
                      <stop offset="100%" stop-color="#22c55e" stop-opacity="0"/>
                    </linearGradient>
                  </defs>
                  <line x1="60" y1="30" x2="940" y2="30" stroke="#f1f5f9" stroke-dasharray="4"/>
                  <line x1="60" y1="90" x2="940" y2="90" stroke="#f1f5f9" stroke-dasharray="4"/>
                  <line x1="60" y1="150" x2="940" y2="150" stroke="#f1f5f9" stroke-dasharray="4"/>
                  <line x1="60" y1="210" x2="940" y2="210" stroke="#f1f5f9" stroke-dasharray="4"/>
                  <line x1="60" y1="260" x2="940" y2="260" stroke="#e2e8f0"/>

                  <text x="50" y="35" text-anchor="end" fill="#94a3b8" font-size="11">3,2.Tr</text>
                  <text x="50" y="95" text-anchor="end" fill="#94a3b8" font-size="11">2,4.Tr</text>
                  <text x="50" y="155" text-anchor="end" fill="#94a3b8" font-size="11">1,6.Tr</text>
                  <text x="50" y="215" text-anchor="end" fill="#94a3b8" font-size="11">800.K</text>
                  <text x="50" y="264" text-anchor="end" fill="#94a3b8" font-size="11">0</text>

                  <text x="950" y="35" text-anchor="start" fill="#94a3b8" font-size="11">32</text>
                  <text x="950" y="95" text-anchor="start" fill="#94a3b8" font-size="11">24</text>
                  <text x="950" y="155" text-anchor="start" fill="#94a3b8" font-size="11">16</text>
                  <text x="950" y="215" text-anchor="start" fill="#94a3b8" font-size="11">8</text>
                  <text x="950" y="264" text-anchor="start" fill="#94a3b8" font-size="11">0</text>

                  <!-- Columns -->
                  <g class="chart-col" onmouseenter="showChartTip(event, '13/11/2026', '1.620.000 đ', 20, 4)" onmouseleave="hideChartTip()">
                    <rect x="116" y="125" width="28" height="135" fill="#106af2" rx="3"/><rect x="116" y="235" width="28" height="25" fill="#ef4444" rx="2"/>
                    <text x="130" y="282" text-anchor="middle" fill="#64748b" font-size="11.5">13/11</text>
                  </g>
                  <g class="chart-col" onmouseenter="showChartTip(event, '14/11/2026', '2.450.000 đ', 22, 5)" onmouseleave="hideChartTip()">
                    <rect x="241" y="110" width="28" height="150" fill="#106af2" rx="3"/><rect x="241" y="230" width="28" height="30" fill="#ef4444" rx="2"/>
                    <text x="255" y="282" text-anchor="middle" fill="#64748b" font-size="11.5">14/11</text>
                  </g>
                  <g class="chart-col" onmouseenter="showChartTip(event, '15/11/2026', '2.180.000 đ', 20, 4)" onmouseleave="hideChartTip()">
                    <rect x="366" y="125" width="28" height="135" fill="#106af2" rx="3"/><rect x="366" y="235" width="28" height="25" fill="#ef4444" rx="2"/>
                    <text x="380" y="282" text-anchor="middle" fill="#64748b" font-size="11.5">15/11</text>
                  </g>
                  <g class="chart-col" onmouseenter="showChartTip(event, '16/11/2026 (Đỉnh sale)', '3.120.000 đ', 28, 4)" onmouseleave="hideChartTip()">
                    <rect x="491" y="70" width="28" height="190" fill="#106af2" rx="3"/><rect x="491" y="235" width="28" height="25" fill="#ef4444" rx="2"/>
                    <text x="505" y="282" text-anchor="middle" fill="#64748b" font-size="11.5">16/11</text>
                  </g>
                  <g class="chart-col" onmouseenter="showChartTip(event, '17/11/2026', '2.250.000 đ', 21, 3)" onmouseleave="hideChartTip()">
                    <rect x="616" y="118" width="28" height="142" fill="#106af2" rx="3"/><rect x="616" y="240" width="28" height="20" fill="#ef4444" rx="2"/>
                    <text x="630" y="282" text-anchor="middle" fill="#64748b" font-size="11.5">17/11</text>
                  </g>
                  <g class="chart-col" onmouseenter="showChartTip(event, '18/11/2026', '2.540.000 đ', 24, 3)" onmouseleave="hideChartTip()">
                    <rect x="741" y="100" width="28" height="160" fill="#106af2" rx="3"/><rect x="741" y="240" width="28" height="20" fill="#ef4444" rx="2"/>
                    <text x="755" y="282" text-anchor="middle" fill="#64748b" font-size="11.5">18/11</text>
                  </g>
                  <g class="chart-col" onmouseenter="showChartTip(event, '19/11/2026 (Hôm nay)', '363.000 đ', 4, 0)" onmouseleave="hideChartTip()">
                    <rect x="866" y="235" width="28" height="25" fill="#106af2" rx="2"/>
                    <text x="880" y="282" text-anchor="middle" fill="#106af2" font-weight="700" font-size="11.5">19/11</text>
                  </g>

                  <!-- Spline -->
                  <path d="M 130 160 C 190 145, 200 135, 255 130 C 310 125, 340 145, 380 140 C 430 135, 460 40, 505 40 C 550 40, 590 140, 630 135 C 670 130, 710 110, 755 115 C 800 120, 830 240, 880 240 L 880 260 L 130 260 Z" fill="url(#revenueGradient)"/>
                  <path d="M 130 160 C 190 145, 200 135, 255 130 C 310 125, 340 145, 380 140 C 430 135, 460 40, 505 40 C 550 40, 590 140, 630 135 C 670 130, 710 110, 755 115 C 800 120, 830 240, 880 240" fill="none" stroke="#22c55e" stroke-width="3" stroke-linecap="round"/>
                  <circle cx="130" cy="160" r="5" fill="#fff" stroke="#22c55e" stroke-width="3"/>
                  <circle cx="255" cy="130" r="5" fill="#fff" stroke="#22c55e" stroke-width="3"/>
                  <circle cx="380" cy="140" r="5" fill="#fff" stroke="#22c55e" stroke-width="3"/>
                  <circle cx="505" cy="40" r="6" fill="#fff" stroke="#22c55e" stroke-width="3"/>
                  <circle cx="630" cy="135" r="5" fill="#fff" stroke="#22c55e" stroke-width="3"/>
                  <circle cx="755" cy="115" r="5" fill="#fff" stroke="#22c55e" stroke-width="3"/>
                  <circle cx="880" cy="240" r="5" fill="#fff" stroke="#22c55e" stroke-width="3"/>
                </svg>
                <div class="chart-tooltip" id="chart-tooltip"></div>
              </div>
            </section>

            <!-- Bottom Breakdown -->
            <section class="bottom-grid" style="margin-top:20px;">
              <div class="bottom-card">
                <div class="tab-header">
                  <button class="tab-btn active" onclick="switchProfitTab(this, 'cho-quyet-toan')">Chờ quyết toán</button>
                  <button class="tab-btn" onclick="switchProfitTab(this, 'da-quyet-toan')">Đã quyết toán</button>
                  <button class="tab-btn" onclick="switchProfitTab(this, 'da-huy')">Đã huỷ</button>
                </div>
                <div class="breakdown-section-title">Phân tích lợi nhuận</div>
                <div class="breakdown-list">
                  <div class="breakdown-row">
                    <div class="breakdown-item-left"><span class="item-icon-circle green">🛒</span><span>Tiền hàng</span></div>
                    <span class="item-val" id="profit-item-goods">485.000 đ</span>
                  </div>
                  <div class="breakdown-row">
                    <div class="breakdown-item-left"><span class="item-icon-circle orange">%</span><span>Giảm giá sản phẩm</span></div>
                    <span class="item-val" style="color:#ea580c;" id="profit-item-discount">- 122.000 đ</span>
                  </div>
                  <div class="breakdown-row">
                    <div class="breakdown-item-left"><span class="item-icon-circle orange">🏷️</span><span>Voucher của shop</span></div>
                    <span class="item-val" style="color:#ea580c;" id="profit-item-voucher">- 0 đ</span>
                  </div>
                </div>
                <div class="total-revenue-banner">
                  <span>DOANH THU</span>
                  <span class="val"><span id="profit-total-revenue">363.000 đ</span> ↵</span>
                </div>
              </div>

              <div class="bottom-card">
                <div style="font-size:14px; font-weight:700; color:var(--dark); margin-bottom:12px;">Phân bổ theo sàn</div>
                <div class="donuts-wrap">
                  <div class="donut-chart-box">
                    <svg width="100" height="100" viewBox="0 0 36 36">
                      <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="#e2e8f0" stroke-width="3.8"/>
                      <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="#ea580c" stroke-width="3.8" stroke-dasharray="50, 100"/>
                      <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="#0f172a" stroke-width="3.8" stroke-dasharray="50, 100" stroke-dashoffset="-50"/>
                    </svg>
                    <div class="donut-center-label"><div class="donut-val">4</div><div class="donut-sub">Đơn hàng</div></div>
                  </div>
                  <div class="donut-chart-box">
                    <svg width="100" height="100" viewBox="0 0 36 36">
                      <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="#e2e8f0" stroke-width="3.8"/>
                      <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="#ea580c" stroke-width="3.8" stroke-dasharray="74, 100"/>
                      <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" fill="none" stroke="#0f172a" stroke-width="3.8" stroke-dasharray="26, 100" stroke-dashoffset="-74"/>
                    </svg>
                    <div class="donut-center-label"><div class="donut-val" style="font-size:13px;">363.000</div><div class="donut-sub">Doanh thu</div></div>
                  </div>
                </div>
                <div class="channel-legend">
                  <span class="channel-badge"><span class="dot-shopee"></span> Shopee (2 đơn)</span>
                  <span class="channel-badge"><span class="dot-tiktok"></span> TikTok (2 đơn)</span>
                  <span class="channel-badge"><span class="dot-lazada"></span> Lazada (0)</span>
                  <span class="channel-badge"><span class="dot-shipxanh"></span> ShipXanh POS (0)</span>
                </div>
                <table class="channel-table">
                  <thead>
                    <tr><th>Sàn</th><th style="text-align:center;">Đơn phát sinh</th><th style="text-align:right;">Tiền hàng</th></tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td><strong style="color:#ea580c;">shopee</strong></td>
                      <td style="text-align:center;">2</td><td style="text-align:right; font-weight:600;">357.000 ₫</td>
                    </tr>
                    <tr>
                      <td><strong style="color:#0f172a;">tiktok</strong></td>
                      <td style="text-align:center;">2</td><td style="text-align:right; font-weight:600;">128.000 ₫</td>
                    </tr>
                    <tr>
                      <td><strong style="color:#2563eb;">lazada</strong></td>
                      <td style="text-align:center;">0</td><td style="text-align:right; font-weight:600;">0 ₫</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          <!-- ============================================================
               VIEW 2: QUẢN LÝ ĐƠN BÁN TMĐT (ORDER-SELL/LIST)
               ============================================================ -->
          <div class="view-panel" id="view-order-list" style="display:none;">
            <div class="page-header-row">
              <div>
                <div class="page-title">Quản Lý Đơn Bán TMĐT</div>
                <div class="page-subtitle">Xử lý tập trung đơn hàng Shopee, TikTok Shop, Lazada từ các gian hàng</div>
              </div>
              <div style="display:flex; gap:8px;">
                <button class="btn btn-secondary" onclick="showToast('Xuất danh sách đơn hàng ra file Excel')">📊 Xuất Excel</button>
                <button class="btn btn-secondary" onclick="showToast('Đang tạo lệnh in phiếu gửi hàng loạt cho 2 đơn')">🖨️ In phiếu gửi (A6)</button>
                <button class="btn btn-primary" onclick="showToast('Đã gửi thông báo chuẩn bị hàng cho các hãng vận chuyển')">📦 Chuẩn bị hàng loạt</button>
              </div>
            </div>

            <!-- Order Status Tabs -->
            <div class="feature-tabs-bar">
              <button class="feature-tab-btn active" onclick="filterOrderTab(this, 'all')">Tất cả <span class="tab-counter">4</span></button>
              <button class="feature-tab-btn" onclick="filterOrderTab(this, 'cho-xac-nhan')">Chờ xác nhận <span class="tab-counter">0</span></button>
              <button class="feature-tab-btn" onclick="filterOrderTab(this, 'cho-lay-hang')">Chờ lấy hàng <span class="tab-counter" style="background:#dbeafe; color:#1e40af;">2</span></button>
              <button class="feature-tab-btn" onclick="filterOrderTab(this, 'dang-giao')">Đang giao <span class="tab-counter">0</span></button>
              <button class="feature-tab-btn" onclick="filterOrderTab(this, 'da-giao')">Đã giao <span class="tab-counter">2</span></button>
              <button class="feature-tab-btn" onclick="filterOrderTab(this, 'da-huy')">Đã huỷ <span class="tab-counter">0</span></button>
              <button class="feature-tab-btn" onclick="filterOrderTab(this, 'tra-hang')">Trả hàng / Hoàn tiền <span class="tab-counter">0</span></button>
            </div>

            <!-- Filter Toolbar -->
            <div class="filter-toolbar">
              <div class="filter-toolbar-left">
                <input type="text" class="search-input" id="order-search-input" placeholder="🔍 Tìm theo mã đơn, mã vận đơn, khách hàng..." onkeyup="filterOrderSearch(this.value)" />
                <select class="select-input" onchange="showToast('Đang lọc theo sàn: ' + this.value)">
                  <option value="">Tất cả sàn</option>
                  <option value="shopee">Shopee</option>
                  <option value="tiktok">TikTok Shop</option>
                  <option value="lazada">Lazada</option>
                </select>
                <select class="select-input">
                  <option>Tất cả kho: KHO GIA DỤNG HCM</option>
                </select>
              </div>
              <div style="font-size:12px; color:#64748b;">
                Đã chọn: <strong id="selected-orders-count">0</strong> / 4 đơn
              </div>
            </div>

            <!-- Orders Table -->
            <div class="data-card">
              <table class="data-table">
                <thead>
                  <tr>
                    <th style="width:36px;"><input type="checkbox" onchange="toggleSelectAllOrders(this)" /></th>
                    <th>Mã đơn / Vận đơn</th>
                    <th>Sàn & Gian hàng</th>
                    <th>Chi tiết sản phẩm</th>
                    <th>Khách hàng</th>
                    <th style="text-align:right;">Tổng tiền</th>
                    <th style="text-align:center;">Trạng thái</th>
                    <th style="text-align:right;">Thao tác</th>
                  </tr>
                </thead>
                <tbody id="orders-table-tbody">
                  <tr data-status="cho-lay-hang" data-search="SPX992812VN Phích Cắm Điện K259 Nguyễn Văn A">
                    <td><input type="checkbox" class="order-cb" onchange="updateSelectedOrders()" /></td>
                    <td>
                      <strong style="color:var(--primary);">#SPX992812VN</strong>
                      <div style="font-size:11px; color:#64748b;">19/11/2026 08:15</div>
                    </td>
                    <td>
                      <span class="status-badge" style="background:#fff7ed; color:#c2410c;">🟠 Shopee</span>
                      <div style="font-size:11px; color:#475569; margin-top:2px;">KHO GIA DỤNG HCM</div>
                    </td>
                    <td>
                      <strong>Phích Cắm Điện Gập 90 độ (K259)</strong> <span style="color:#ea580c; font-weight:700;">x2</span>
                      <div style="font-size:11px; color:#64748b;">SKU: K259-TRANG • Chịu tải 2500W</div>
                    </td>
                    <td>
                      <div>Nguyễn Văn A</div>
                      <div style="font-size:11px; color:#64748b;">098****123 • TP. Hồ Chí Minh</div>
                    </td>
                    <td style="text-align:right; font-weight:700; color:#16a34a;">74.800 ₫</td>
                    <td style="text-align:center;"><span class="status-badge warning">⏳ Chờ lấy hàng</span></td>
                    <td style="text-align:right;">
                      <button class="btn btn-secondary" style="padding:4px 8px; font-size:11.5px;" onclick="showToast('In phiếu giao hàng cho đơn #SPX992812VN')">🖨️ In đơn</button>
                    </td>
                  </tr>

                  <tr data-status="cho-lay-hang" data-search="TTK482104VN Gioăng Cao Su H168 Trần Thị B">
                    <td><input type="checkbox" class="order-cb" onchange="updateSelectedOrders()" /></td>
                    <td>
                      <strong style="color:var(--primary);">#TTK482104VN</strong>
                      <div style="font-size:11px; color:#64748b;">19/11/2026 08:42</div>
                    </td>
                    <td>
                      <span class="status-badge" style="background:#f1f5f9; color:#0f172a;">⚫ TikTok</span>
                      <div style="font-size:11px; color:#475569; margin-top:2px;">KHO GIA DỤNG HCM</div>
                    </td>
                    <td>
                      <strong>Gioăng Cao Su Bồn Cầu Ngăn Mùi (H168)</strong> <span style="color:#ea580c; font-weight:700;">x1</span>
                      <div style="font-size:11px; color:#64748b;">SKU: H168-CHONGTHAM</div>
                    </td>
                    <td>
                      <div>Trần Thị B</div>
                      <div style="font-size:11px; color:#64748b;">091****456 • Ba Đình, Hà Nội</div>
                    </td>
                    <td style="text-align:right; font-weight:700; color:#16a34a;">159.000 ₫</td>
                    <td style="text-align:center;"><span class="status-badge warning">⏳ Chờ lấy hàng</span></td>
                    <td style="text-align:right;">
                      <button class="btn btn-secondary" style="padding:4px 8px; font-size:11.5px;" onclick="showToast('In phiếu gửi cho đơn #TTK482104VN')">🖨️ In đơn</button>
                    </td>
                  </tr>

                  <tr data-status="da-giao" data-search="SPX881201VN Miếng Dán Ma Thuật H55 Lê Hoàng C">
                    <td><input type="checkbox" class="order-cb" onchange="updateSelectedOrders()" /></td>
                    <td>
                      <strong style="color:#475569;">#SPX881201VN</strong>
                      <div style="font-size:11px; color:#64748b;">18/11/2026 14:10</div>
                    </td>
                    <td>
                      <span class="status-badge" style="background:#fff7ed; color:#c2410c;">🟠 Shopee</span>
                      <div style="font-size:11px; color:#475569; margin-top:2px;">KHO GIA DỤNG HCM</div>
                    </td>
                    <td>
                      <strong>Set 10 Miếng Dán Ma Thuật Dây Điện (H55)</strong> <span style="color:#ea580c; font-weight:700;">x2</span>
                      <div style="font-size:11px; color:#64748b;">SKU: H55-SET10</div>
                    </td>
                    <td>
                      <div>Lê Hoàng C</div>
                      <div style="font-size:11px; color:#64748b;">093****789 • Hải Châu, Đà Nẵng</div>
                    </td>
                    <td style="text-align:right; font-weight:700;">180.000 ₫</td>
                    <td style="text-align:center;"><span class="status-badge success">✅ Đã giao thành công</span></td>
                    <td style="text-align:right;">
                      <button class="btn btn-secondary" style="padding:4px 8px; font-size:11.5px;" onclick="showToast('Xem chi tiết hành trình đơn #SPX881201VN')">Chi tiết</button>
                    </td>
                  </tr>

                  <tr data-status="da-giao" data-search="TTK331909VN Chống Mùi Ống Thoát Nước K258 Phạm Minh D">
                    <td><input type="checkbox" class="order-cb" onchange="updateSelectedOrders()" /></td>
                    <td>
                      <strong style="color:#475569;">#TTK331909VN</strong>
                      <div style="font-size:11px; color:#64748b;">18/11/2026 16:30</div>
                    </td>
                    <td>
                      <span class="status-badge" style="background:#f1f5f9; color:#0f172a;">⚫ TikTok</span>
                      <div style="font-size:11px; color:#475569; margin-top:2px;">KHO GIA DỤNG HCM</div>
                    </td>
                    <td>
                      <strong>Dụng Cụ Chống Mùi Ống Thoát Nước (K258)</strong> <span style="color:#ea580c; font-weight:700;">x1</span>
                      <div style="font-size:11px; color:#64748b;">SKU: K258-NGANCONTRUNG</div>
                    </td>
                    <td>
                      <div>Phạm Minh D</div>
                      <div style="font-size:11px; color:#64748b;">097****321 • Ninh Kiều, Cần Thơ</div>
                    </td>
                    <td style="text-align:right; font-weight:700;">70.000 ₫</td>
                    <td style="text-align:center;"><span class="status-badge success">✅ Đã giao thành công</span></td>
                    <td style="text-align:right;">
                      <button class="btn btn-secondary" style="padding:4px 8px; font-size:11.5px;" onclick="showToast('Xem chi tiết hành trình đơn #TTK331909VN')">Chi tiết</button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <!-- ============================================================
               VIEW 3: QUẢN LÝ SẢN PHẨM KHO (PRODUCT-LIST)
               ============================================================ -->
          <div class="view-panel" id="view-product-list" style="display:none;">
            <div class="page-header-row">
              <div>
                <div class="page-title">Sản Phẩm Kho & Tồn Kho Đa Kênh</div>
                <div class="page-subtitle">Quản lý 482 SKU sản phẩm, liên kết tồn kho Shopee, TikTok Shop, Lazada</div>
              </div>
              <div style="display:flex; gap:8px;">
                <button class="btn btn-secondary" onclick="showToast('Bật chế độ sửa giá & tồn kho hàng loạt')">✏️ Sửa hàng loạt</button>
                <button class="btn btn-secondary" onclick="showToast('Đang đồng bộ tồn kho sang 9 gian hàng sàn')">⚡ Đồng bộ tồn sàn</button>
                <button class="btn btn-primary" onclick="showToast('Mở form tạo sản phẩm mới')">+ Tạo sản phẩm</button>
              </div>
            </div>

            <!-- Product Tabs matching ShipXanh Live exactly -->
            <div class="feature-tabs-bar">
              <button class="feature-tab-btn active" onclick="filterProductTab(this, 'all')">Tất Cả <span class="tab-counter">482</span></button>
              <button class="feature-tab-btn" onclick="filterProductTab(this, 'active')">Đang Hoạt Động <span class="tab-counter" style="background:#ecfdf5; color:#065f46;">245</span></button>
              <button class="feature-tab-btn" onclick="filterProductTab(this, 'warning')">Sắp Hết Hàng <span class="tab-counter" style="background:#fef3c7; color:#92400e;">121</span></button>
              <button class="feature-tab-btn" onclick="filterProductTab(this, 'out')">Hết Hàng <span class="tab-counter" style="background:#fee2e2; color:#991b1b;">116</span></button>
              <button class="feature-tab-btn" onclick="filterProductTab(this, 'hidden')">Đã Ẩn <span class="tab-counter">0</span></button>
            </div>

            <!-- Filter Toolbar -->
            <div class="filter-toolbar">
              <div class="filter-toolbar-left">
                <input type="text" class="search-input" id="product-search-input" placeholder="🔍 Tìm theo tên sản phẩm, mã SKU..." onkeyup="filterProductSearch(this.value)" />
                <select class="select-input">
                  <option>Tất cả danh mục</option>
                  <option>Thiết bị điện & gia dụng</option>
                  <option>Phụ kiện nhà tắm</option>
                  <option>Tiện ích phòng khách</option>
                </select>
              </div>
              <div style="display:flex; gap:8px;">
                <button class="btn btn-secondary" onclick="showToast('Áp dụng bộ lọc nâng cao')">Bộ lọc nâng cao</button>
              </div>
            </div>

            <!-- Products Table -->
            <div class="data-card">
              <table class="data-table">
                <thead>
                  <tr>
                    <th style="width:36px;"><input type="checkbox" /></th>
                    <th>Sản phẩm / SKU</th>
                    <th>Danh mục</th>
                    <th style="text-align:right;">Giá bán lẻ</th>
                    <th style="text-align:right;">Giá vốn</th>
                    <th style="text-align:center;">Tồn kho</th>
                    <th style="text-align:center;">Trạng thái</th>
                    <th style="text-align:right;">Thao tác</th>
                  </tr>
                </thead>
                <tbody id="products-table-tbody">
                  <tr data-pstatus="active" data-psearch="Phích Cắm Điện K259">
                    <td><input type="checkbox" /></td>
                    <td>
                      <strong>Phích Cắm Điện Gập 90 độ Chịu Tải 2500W</strong>
                      <div style="font-size:11px; color:#64748b;">Mã SKU: <code style="color:var(--primary); font-weight:700;">K259</code> • Khả năng gập góc 90 độ</div>
                    </td>
                    <td>Gia dụng điện</td>
                    <td style="text-align:right; font-weight:700; color:#16a34a;">37.400 ₫</td>
                    <td style="text-align:right; color:#64748b;">18.000 ₫</td>
                    <td style="text-align:center; font-weight:700;">85</td>
                    <td style="text-align:center;"><span class="status-badge success">Hoạt động</span></td>
                    <td style="text-align:right;">
                      <button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Sửa sản phẩm K259')">Sửa</button>
                      <button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Sửa giá & tồn kho K259')">Giá / Tồn</button>
                    </td>
                  </tr>

                  <tr data-pstatus="warning" data-psearch="Chống Mùi Thoát Nước K258">
                    <td><input type="checkbox" /></td>
                    <td>
                      <strong>Dụng Cụ Chống Mùi Hôi Và Côn Trùng Ống Thoát Nước</strong>
                      <div style="font-size:11px; color:#64748b;">Mã SKU: <code style="color:var(--primary); font-weight:700;">K258</code> • Cho máy giặt, lavabo</div>
                    </td>
                    <td>Vệ sinh & Nước</td>
                    <td style="text-align:right; font-weight:700; color:#16a34a;">70.000 ₫</td>
                    <td style="text-align:right; color:#64748b;">32.000 ₫</td>
                    <td style="text-align:center; font-weight:700; color:#ea580c;">12 ⚠️</td>
                    <td style="text-align:center;"><span class="status-badge warning">Sắp hết hàng</span></td>
                    <td style="text-align:right;">
                      <button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Sửa sản phẩm K258')">Sửa</button>
                      <button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Sửa giá & tồn kho K258')">Giá / Tồn</button>
                    </td>
                  </tr>

                  <tr data-pstatus="warning" data-psearch="Gioăng Bồn Cầu H168">
                    <td><input type="checkbox" /></td>
                    <td>
                      <strong>Gioăng Cao Su Bồn Cầu Ngăn Mùi, Chống Thấm</strong>
                      <div style="font-size:11px; color:#64748b;">Mã SKU: <code style="color:var(--primary); font-weight:700;">H168</code> • Tuổi thọ cao, dễ lắp</div>
                    </td>
                    <td>Nhà tắm</td>
                    <td style="text-align:right; font-weight:700; color:#16a34a;">159.000 ₫</td>
                    <td style="text-align:right; color:#64748b;">75.000 ₫</td>
                    <td style="text-align:center; font-weight:700; color:#dc2626;">4 ⚠️</td>
                    <td style="text-align:center;"><span class="status-badge warning">Sắp hết hàng</span></td>
                    <td style="text-align:right;">
                      <button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Sửa sản phẩm H168')">Sửa</button>
                      <button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Sửa giá & tồn kho H168')">Giá / Tồn</button>
                    </td>
                  </tr>

                  <tr data-pstatus="active" data-psearch="Miếng Dán H55">
                    <td><input type="checkbox" /></td>
                    <td>
                      <strong>Set 10 Miếng Dán Ma Thuật Gọn Gàng Dây Điện</strong>
                      <div style="font-size:11px; color:#64748b;">Mã SKU: <code style="color:var(--primary); font-weight:700;">H55</code> • Cho thiết bị điện gia đình</div>
                    </td>
                    <td>Tiện ích thông minh</td>
                    <td style="text-align:right; font-weight:700; color:#16a34a;">90.000 ₫</td>
                    <td style="text-align:right; color:#64748b;">40.000 ₫</td>
                    <td style="text-align:center; font-weight:700;">140</td>
                    <td style="text-align:center;"><span class="status-badge success">Hoạt động</span></td>
                    <td style="text-align:right;">
                      <button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Sửa sản phẩm H55')">Sửa</button>
                      <button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Sửa giá & tồn kho H55')">Giá / Tồn</button>
                    </td>
                  </tr>

                  <tr data-pstatus="out" data-psearch="Băng Keo K102">
                    <td><input type="checkbox" /></td>
                    <td>
                      <strong>Băng Keo Chống Thấm Siêu Dính Nhật Bản</strong>
                      <div style="font-size:11px; color:#64748b;">Mã SKU: <code style="color:var(--primary); font-weight:700;">K102</code> • Rộng 5cm x Dài 5m</div>
                    </td>
                    <td>Sửa chữa nhà cửa</td>
                    <td style="text-align:right; font-weight:700; color:#16a34a;">65.000 ₫</td>
                    <td style="text-align:right; color:#64748b;">28.000 ₫</td>
                    <td style="text-align:center; font-weight:700; color:#94a3b8;">0</td>
                    <td style="text-align:center;"><span class="status-badge danger">Hết hàng</span></td>
                    <td style="text-align:right;">
                      <button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Nhập thêm kho cho SKU K102')">+ Nhập kho</button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <!-- ============================================================
               VIEW 4: QUẢN LÝ SHOP LIÊN KẾT (SHOP-LIST - 9 SHOPS)
               ============================================================ -->
          <div class="view-panel" id="view-shop-list" style="display:none;">
            <div class="page-header-row">
              <div>
                <div class="page-title">Danh Sách Gian Hàng Liên Kết</div>
                <div class="page-subtitle">9 shop đang kết nối qua Open API (Shopee 7, TikTok 1, Lazada 1)</div>
              </div>
              <button class="btn btn-primary" onclick="openModal('modal-connect-shop')">
                + Liên kết shop mới
              </button>
            </div>

            <!-- Shop Tabs matching live ShipXanh -->
            <div class="feature-tabs-bar">
              <button class="feature-tab-btn active" onclick="filterShopTab(this, 'all')">Tất Cả <span class="tab-counter">9</span></button>
              <button class="feature-tab-btn" onclick="filterShopTab(this, 'shopee')">Shopee <span class="tab-counter" style="background:#ffedd5; color:#c2410c;">7</span></button>
              <button class="feature-tab-btn" onclick="filterShopTab(this, 'tiktok')">TikTok Shop <span class="tab-counter" style="background:#f1f5f9; color:#0f172a;">1</span></button>
              <button class="feature-tab-btn" onclick="filterShopTab(this, 'lazada')">Lazada <span class="tab-counter" style="background:#eff6ff; color:#1d4ed8;">1</span></button>
              <button class="feature-tab-btn" onclick="filterShopTab(this, 'domestic')">Trong nước <span class="tab-counter">6</span></button>
              <button class="feature-tab-btn" onclick="filterShopTab(this, 'intl')">Quốc tế <span class="tab-counter">3</span></button>
            </div>

            <div class="data-card">
              <table class="data-table">
                <thead>
                  <tr>
                    <th style="width:50px;">STT</th>
                    <th>Tên gian hàng sàn</th>
                    <th>Sàn</th>
                    <th>Khu vực</th>
                    <th style="text-align:center;">Trạng thái</th>
                    <th style="text-align:center;">Đồng bộ đơn</th>
                    <th style="text-align:center;">Đồng bộ tồn</th>
                    <th>Hạn kết nối</th>
                    <th style="text-align:right;">Thao tác</th>
                  </tr>
                </thead>
                <tbody id="shop-table-tbody">
                  <tr data-shoptype="shopee" data-region="domestic">
                    <td>1</td>
                    <td><strong>@KHO GIA DỤNG HCM</strong> <span style="font-size:11px; color:#16a34a; font-weight:700;">(Chính)</span></td>
                    <td><span class="status-badge" style="background:#fff7ed; color:#c2410c;">Shopee</span></td>
                    <td>Việt Nam</td>
                    <td style="text-align:center;"><span class="status-badge success">● Kết nối</span></td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td>Vĩnh viễn</td>
                    <td style="text-align:right;"><button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Cài đặt shop @KHO GIA DỤNG HCM')">Cài đặt</button></td>
                  </tr>

                  <tr data-shoptype="shopee" data-region="domestic">
                    <td>2</td>
                    <td><strong>@GIA DỤNG HUY VÂN</strong></td>
                    <td><span class="status-badge" style="background:#fff7ed; color:#c2410c;">Shopee</span></td>
                    <td>Việt Nam</td>
                    <td style="text-align:center;"><span class="status-badge success">● Kết nối</span></td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td>28/12/2026</td>
                    <td style="text-align:right;"><button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Cài đặt shop @GIA DỤNG HUY VÂN')">Cài đặt</button></td>
                  </tr>

                  <tr data-shoptype="tiktok" data-region="domestic">
                    <td>3</td>
                    <td><strong>@HUY VÂN OFFICIAL</strong></td>
                    <td><span class="status-badge" style="background:#f1f5f9; color:#0f172a;">TikTok</span></td>
                    <td>Việt Nam</td>
                    <td style="text-align:center;"><span class="status-badge success">● Kết nối</span></td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td>19/11/2027</td>
                    <td style="text-align:right;"><button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Cài đặt shop TikTok @HUY VÂN OFFICIAL')">Cài đặt</button></td>
                  </tr>

                  <tr data-shoptype="lazada" data-region="domestic">
                    <td>4</td>
                    <td><strong>@HUY VÂN STORE</strong></td>
                    <td><span class="status-badge" style="background:#eff6ff; color:#1d4ed8;">Lazada</span></td>
                    <td>Việt Nam</td>
                    <td style="text-align:center;"><span class="status-badge success">● Kết nối</span></td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td>10/05/2027</td>
                    <td style="text-align:right;"><button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Cài đặt shop Lazada @HUY VÂN STORE')">Cài đặt</button></td>
                  </tr>

                  <tr data-shoptype="shopee" data-region="domestic">
                    <td>5</td>
                    <td><strong>@HUY VÂN SMART HOME</strong></td>
                    <td><span class="status-badge" style="background:#fff7ed; color:#c2410c;">Shopee</span></td>
                    <td>Việt Nam</td>
                    <td style="text-align:center;"><span class="status-badge success">● Kết nối</span></td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td>15/01/2027</td>
                    <td style="text-align:right;"><button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Cài đặt shop @HUY VÂN SMART HOME')">Cài đặt</button></td>
                  </tr>

                  <tr data-shoptype="shopee" data-region="domestic">
                    <td>6</td>
                    <td><strong>@KHO SỈ GIA DỤNG</strong></td>
                    <td><span class="status-badge" style="background:#fff7ed; color:#c2410c;">Shopee</span></td>
                    <td>Việt Nam</td>
                    <td style="text-align:center;"><span class="status-badge success">● Kết nối</span></td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td style="text-align:center;">⚠️ Tắt tồn</td>
                    <td>04/03/2027</td>
                    <td style="text-align:right;"><button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Cài đặt shop @KHO SỈ GIA DỤNG')">Cài đặt</button></td>
                  </tr>

                  <tr data-shoptype="shopee" data-region="intl">
                    <td>7</td>
                    <td><strong>@HUY VAN GLOBAL (MY)</strong></td>
                    <td><span class="status-badge" style="background:#fff7ed; color:#c2410c;">Shopee</span></td>
                    <td>Malaysia</td>
                    <td style="text-align:center;"><span class="status-badge success">● Kết nối</span></td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td>Quốc tế</td>
                    <td style="text-align:right;"><button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Cài đặt shop Malaysia')">Cài đặt</button></td>
                  </tr>

                  <tr data-shoptype="shopee" data-region="intl">
                    <td>8</td>
                    <td><strong>@HUY VAN THAILAND (TH)</strong></td>
                    <td><span class="status-badge" style="background:#fff7ed; color:#c2410c;">Shopee</span></td>
                    <td>Thái Lan</td>
                    <td style="text-align:center;"><span class="status-badge success">● Kết nối</span></td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td>Quốc tế</td>
                    <td style="text-align:right;"><button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Cài đặt shop Thái Lan')">Cài đặt</button></td>
                  </tr>

                  <tr data-shoptype="shopee" data-region="intl">
                    <td>9</td>
                    <td><strong>@HUY VAN PH (PH)</strong></td>
                    <td><span class="status-badge" style="background:#fff7ed; color:#c2410c;">Shopee</span></td>
                    <td>Philippines</td>
                    <td style="text-align:center;"><span class="status-badge success">● Kết nối</span></td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td style="text-align:center;">✅ Tự động</td>
                    <td>Quốc tế</td>
                    <td style="text-align:right;"><button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Cài đặt shop Philippines')">Cài đặt</button></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <!-- ============================================================
               VIEW 5: COPY SẢN PHẨM ĐA SÀN (COPY-PRODUCTS)
               ============================================================ -->
          <div class="view-panel" id="view-copy-products" style="display:none;">
            <div class="page-header-row">
              <div>
                <div class="page-title">Copy Sản Phẩm Đối Thủ & Nhân Bản Shop</div>
                <div class="page-subtitle">Sao chép sản phẩm từ Shopee, TikTok Shop, Taobao, 1688 sang shop của bạn</div>
              </div>
              <button class="btn btn-secondary" onclick="showToast('Tải tiện ích ShipXanh Copy Chrome Extension')">
                🧩 Cài Chrome Extension
              </button>
            </div>

            <!-- Input Box -->
            <div class="bottom-card" style="margin-bottom:20px;">
              <div style="font-size:14px; font-weight:700; margin-bottom:10px;">Dán Link Sản Phẩm Cần Copy</div>
              <div style="display:flex; gap:10px; margin-bottom:16px;">
                <input type="text" id="copy-url-input" class="search-input" style="max-width:100%; flex:1;" placeholder="Dán link sản phẩm Shopee, TikTok Shop hoặc 1688 (Ví dụ: https://shopee.vn/product/...)" />
                <button class="btn btn-primary" onclick="simulateCopyProduct()">🚀 Bắt đầu Copy</button>
              </div>

              <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:14px;">
                <div>
                  <label style="font-size:12px; font-weight:600; color:#475569; display:block; margin-bottom:4px;">Đăng lên gian hàng:</label>
                  <select class="select-input" style="width:100%;">
                    <option>@KHO GIA DỤNG HCM (Shopee)</option>
                    <option>@HUY VÂN OFFICIAL (TikTok Shop)</option>
                    <option>@HUY VÂN STORE (Lazada)</option>
                  </select>
                </div>
                <div>
                  <label style="font-size:12px; font-weight:600; color:#475569; display:block; margin-bottom:4px;">Quy tắc giá bán (+%):</label>
                  <select class="select-input" style="width:100%;">
                    <option>Giữ nguyên giá gốc đối thủ</option>
                    <option selected>Tăng +15% giá gốc</option>
                    <option>Tăng +25% giá gốc</option>
                    <option>Tăng +35% (Kèm freeship)</option>
                  </select>
                </div>
                <div>
                  <label style="font-size:12px; font-weight:600; color:#475569; display:block; margin-bottom:4px;">Xử lý hình ảnh:</label>
                  <select class="select-input" style="width:100%;">
                    <option>AI tự động xóa logo / chữ đối thủ</option>
                    <option>Giữ nguyên ảnh gốc HD</option>
                    <option>Đóng khung viền OmiHub</option>
                  </select>
                </div>
              </div>
            </div>

            <!-- Copy Queue -->
            <div class="data-card">
              <div style="padding:14px 16px; border-bottom:1px solid var(--border); font-weight:700;">Hàng Đợi Nhân Bản Gần Đây</div>
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Link nguồn</th>
                    <th>Gian hàng đích</th>
                    <th>Quy tắc giá</th>
                    <th style="text-align:center;">Tiến độ</th>
                    <th style="text-align:right;">Thao tác</th>
                  </tr>
                </thead>
                <tbody id="copy-queue-tbody">
                  <tr>
                    <td>
                      <strong style="color:var(--primary);">shopee.vn/sp-phich-cam-gap-90-do...</strong>
                      <div style="font-size:11px; color:#64748b;">Đã crawl 9 ảnh HD, bảng phân loại hàng & mô tả</div>
                    </td>
                    <td>@KHO GIA DỤNG HCM</td>
                    <td>+15% (37.400 ₫)</td>
                    <td style="text-align:center;"><span class="status-badge success">✅ Đã hoàn tất</span></td>
                    <td style="text-align:right;"><button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Xem sản phẩm trên Shopee')">Xem shop</button></td>
                  </tr>
                  <tr>
                    <td>
                      <strong style="color:var(--primary);">tiktok.com/@shop/video/gioang-cao-su...</strong>
                      <div style="font-size:11px; color:#64748b;">Đã crawl video khui hàng & thông số kỹ thuật</div>
                    </td>
                    <td>@HUY VÂN OFFICIAL</td>
                    <td>+20% (159.000 ₫)</td>
                    <td style="text-align:center;"><span class="status-badge success">✅ Đã hoàn tất</span></td>
                    <td style="text-align:right;"><button class="btn btn-secondary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Xem sản phẩm trên TikTok Shop')">Xem shop</button></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <!-- ============================================================
               VIEW 6: QUÉT ĐÓNG GÓI HÀNG LOẠT (BULK-SCAN-PACKING)
               ============================================================ -->
          <div class="view-panel" id="view-scan-packing" style="display:none;">
            <div class="page-header-row">
              <div>
                <div class="page-title">Quét Mã Vạch Đóng Gói (Bulk Scan Packing)</div>
                <div class="page-subtitle">Kiểm soát đơn trùng lặp, chống giao nhầm hàng và tạo biên bản giao ca</div>
              </div>
              <div style="display:flex; gap:8px;">
                <button class="btn btn-secondary" onclick="toggleScanSound()">🔊 Âm thanh bíp: Bật</button>
                <button class="btn btn-primary" onclick="showToast('Kết xuất biên bản bàn giao ca vận chuyển')">📝 Xuất biên bản giao</button>
              </div>
            </div>

            <!-- Subtabs -->
            <div class="feature-tabs-bar">
              <button class="feature-tab-btn active">📦 Đóng gói hàng loạt</button>
              <button class="feature-tab-btn" onclick="showToast('Chuyển sang chế độ Quét hoàn hàng')">↩️ Quét hoàn hàng</button>
              <button class="feature-tab-btn" onclick="showToast('Chuyển sang chế độ Tạo phiếu giao ca')">📋 Tạo phiếu giao</button>
              <button class="feature-tab-btn" onclick="showToast('Chuyển sang chế độ Tạo phiếu hoàn')">📑 Tạo phiếu hoàn</button>
            </div>

            <!-- Laser Scanner Simulation -->
            <div style="background:#0b1120; border-radius:14px; padding:24px; color:#fff; margin-bottom:20px; display:flex; flex-direction:column; align-items:center; position:relative; overflow:hidden; border:1px solid #1e293b;">
              <div style="position:absolute; width:90%; height:2px; background:#ef4444; animation:scanBeam 1.8s infinite ease-in-out; box-shadow:0 0 12px #ef4444;"></div>
              <div style="font-size:15px; font-weight:700; color:#38bdf8; margin-bottom:6px;">MÁY QUÉT ĐANG HOẠT ĐỘNG</div>
              <div style="font-size:12px; color:#94a3b8; margin-bottom:16px;">Hướng máy quét barcode hoặc camera vào mã vận đơn SPX / J&T / GHN / NinjaVan</div>
              <div style="display:flex; gap:10px; width:100%; max-width:540px;">
                <input type="text" id="scan-page-input" class="search-input" style="background:#1e293b; border-color:#334155; color:#fff; flex:1;" placeholder="Quét hoặc nhập mã vận đơn..." />
                <button class="btn btn-primary" onclick="simulateScanPageCode()">Xác nhận (Enter)</button>
              </div>
            </div>

            <!-- Scanned Live Table -->
            <div class="data-card">
              <div style="padding:14px 16px; border-bottom:1px solid var(--border); display:flex; justify-content:space-between; align-items:center;">
                <strong>Danh Sách Đơn Đã Đóng Gói Trong Ca Hôm Nay</strong>
                <span class="status-badge success">Tốc độ: 4.8 đơn / phút</span>
              </div>
              <table class="data-table">
                <thead>
                  <tr>
                    <th>STT</th>
                    <th>Mã vận đơn</th>
                    <th>Đơn vị vận chuyển</th>
                    <th>Sản phẩm đóng gói</th>
                    <th>Thời gian quét</th>
                    <th style="text-align:center;">Trạng thái</th>
                  </tr>
                </thead>
                <tbody id="scan-log-tbody">
                  <tr>
                    <td>1</td>
                    <td><strong style="color:var(--primary);">SPX992812VN</strong></td>
                    <td>Shopee Xpress</td>
                    <td>Phích Cắm Điện Gập 90 độ (x2)</td>
                    <td>09:12:45</td>
                    <td style="text-align:center;"><span class="status-badge success">✅ Hợp lệ</span></td>
                  </tr>
                  <tr>
                    <td>2</td>
                    <td><strong style="color:var(--primary);">TTK482104VN</strong></td>
                    <td>J&T Express (TikTok)</td>
                    <td>Gioăng Cao Su Bồn Cầu H168 (x1)</td>
                    <td>09:14:10</td>
                    <td style="text-align:center;"><span class="status-badge success">✅ Hợp lệ</span></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <!-- ============================================================
               VIEW 7: AI VẬN HÀNH TỰ ĐỘNG (AI AUTO BOT)
               ============================================================ -->
          <div class="view-panel" id="view-auto-bot" style="display:none;">
            <div class="page-header-row">
              <div>
                <div class="page-title">AI Agent Vận Hành Tự Động (Automation Bot)</div>
                <div class="page-subtitle">Nhân viên ảo AI tự động xử lý đơn hàng, điều phối tài xế và tối ưu doanh thu</div>
              </div>
              <button class="btn btn-primary" onclick="showToast('Đã lưu cấu hình tự động hóa AI')">💾 Lưu cấu hình</button>
            </div>

            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:16px;">
              <!-- Bot 1: Hỏa tốc -->
              <div class="bottom-card">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
                  <strong style="font-size:14px; display:flex; align-items:center; gap:8px;">
                    ⚡ AI Tự Tìm Tài Xế Hỏa Tốc
                  </strong>
                  <input type="checkbox" checked style="width:18px; height:18px;" onchange="showToast('Đã cập nhật trạng thái AI Hỏa tốc')" />
                </div>
                <p style="font-size:12px; color:#64748b; margin-bottom:12px;">
                  Tự động so sánh giá cước giữa AhaMove, GrabExpress, Be và Shopee Xpress Instant ngay khi phát sinh đơn Hỏa tốc.
                </p>
                <div style="background:#f8fafc; padding:10px; border-radius:8px; font-size:11.5px; color:#334155;">
                  ✓ Tự động book tài xế rẻ nhất<br>
                  ✓ Gọi lại tài xế tự động nếu tài xế hủy chuyến sau 5 phút
                </div>
              </div>

              <!-- Bot 2: In đơn tự động -->
              <div class="bottom-card">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
                  <strong style="font-size:14px; display:flex; align-items:center; gap:8px;">
                    🖨️ AI Tự Động In Đơn Mới
                  </strong>
                  <input type="checkbox" checked style="width:18px; height:18px;" onchange="showToast('Đã cập nhật trạng thái AI In đơn')" />
                </div>
                <p style="font-size:12px; color:#64748b; margin-bottom:12px;">
                  Tự động gửi lệnh in qua máy in nhiệt (LAN / USB Xprinter) khi đơn chuyển sang trạng thái "Chờ lấy hàng".
                </p>
                <div style="background:#f8fafc; padding:10px; border-radius:8px; font-size:11.5px; color:#334155;">
                  ✓ Đóng dấu tem kiểm tra chống nhầm lẫn<br>
                  ✓ Gom và xếp trang in thông minh theo vị trí kệ kho
                </div>
              </div>

              <!-- Bot 3: Flash Sale tự động -->
              <div class="bottom-card">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
                  <strong style="font-size:14px; display:flex; align-items:center; gap:8px;">
                    🔥 Tự Động Chạy Flash Sale
                  </strong>
                  <input type="checkbox" checked style="width:18px; height:18px;" onchange="showToast('Đã cập nhật trạng thái Flash Sale')" />
                </div>
                <p style="font-size:12px; color:#64748b; margin-bottom:12px;">
                  Tự động đăng ký các khung giờ vàng Flash Sale trên Shopee và TikTok Shop theo chu kỳ hàng ngày.
                </p>
                <div style="background:#f8fafc; padding:10px; border-radius:8px; font-size:11.5px; color:#334155;">
                  ✓ Ghim sản phẩm chim mồi kéo tương tác<br>
                  ✓ Tự động chống dự trữ tồn kho ảo của đối thủ
                </div>
              </div>

              <!-- Bot 4: Trả lời đánh giá -->
              <div class="bottom-card">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
                  <strong style="font-size:14px; display:flex; align-items:center; gap:8px;">
                    ⭐ Tự Động Phản Hồi Đánh Giá
                  </strong>
                  <input type="checkbox" checked style="width:18px; height:18px;" onchange="showToast('Đã cập nhật trạng thái Trả lời đánh giá')" />
                </div>
                <p style="font-size:12px; color:#64748b; margin-bottom:12px;">
                  AI tạo câu phản hồi tự nhiên, cảm ơn đánh giá 5 sao và tặng voucher giảm giá kích thích mua lại.
                </p>
                <div style="background:#f8fafc; padding:10px; border-radius:8px; font-size:11.5px; color:#334155;">
                  ✓ Cá nhân hóa theo tên khách và tên sản phẩm<br>
                  ✓ Báo động tin nhắn khi có đánh giá 1-2 sao để CSKH xử lý
                </div>
              </div>
            </div>
          </div>

          <!-- ============================================================
               VIEW 8: CHAT ĐA KÊNH (OMNICHANNEL CHAT)
               ============================================================ -->
          <div class="view-panel" id="view-omnichannel-chat" style="display:none;">
            <div class="page-header-row">
              <div>
                <div class="page-title">Hộp Thư Chat Đa Kênh Tập Trung</div>
                <div class="page-subtitle">Gom tin nhắn từ Shopee, TikTok Shop, Fanpage về một cửa sổ duy nhất</div>
              </div>
              <span class="status-badge success">● Trực tuyến (3 khách chờ phản hồi)</span>
            </div>

            <div style="display:grid; grid-template-columns:300px 1fr 280px; gap:16px; background:#fff; border:1px solid var(--border); border-radius:12px; height:580px; overflow:hidden;">
              <!-- Chat list -->
              <div style="border-right:1px solid var(--border); display:flex; flex-direction:column;">
                <div style="padding:12px; border-bottom:1px solid var(--border);">
                  <input type="text" class="search-input" style="width:100%;" placeholder="🔍 Tìm hội thoại..." />
                </div>
                <div style="flex:1; overflow-y:auto;">
                  <div style="padding:12px; border-bottom:1px solid #f1f5f9; background:#eff6ff; cursor:pointer;">
                    <div style="display:flex; justify-content:space-between; font-weight:700; font-size:12.5px;">
                      <span>Nguyễn Văn A</span>
                      <span style="font-size:10px; color:#64748b;">09:15</span>
                    </div>
                    <div style="font-size:11px; color:#ea580c; font-weight:600;">🟠 Shopee: KHO GIA DỤNG HCM</div>
                    <div style="font-size:11.5px; color:#475569; margin-top:2px;">Shop ơi phích cắm này dùng cho nồi chiên không dầu được không?</div>
                  </div>
                  <div style="padding:12px; border-bottom:1px solid #f1f5f9; cursor:pointer;" onclick="showToast('Chuyển hội thoại khách Trần Thị B')">
                    <div style="display:flex; justify-content:space-between; font-weight:700; font-size:12.5px;">
                      <span>Trần Thị B</span>
                      <span style="font-size:10px; color:#64748b;">08:42</span>
                    </div>
                    <div style="font-size:11px; color:#0f172a; font-weight:600;">⚫ TikTok: HUY VÂN OFFICIAL</div>
                    <div style="font-size:11.5px; color:#475569; margin-top:2px;">Giao ra Hà Nội thì khoảng mấy ngày nhận được ạ?</div>
                  </div>
                </div>
              </div>

              <!-- Message Window -->
              <div style="display:flex; flex-direction:column; border-right:1px solid var(--border);">
                <div style="padding:12px 16px; border-bottom:1px solid var(--border); font-weight:700; display:flex; justify-content:space-between; align-items:center;">
                  <div>Nguyễn Văn A (Shopee)</div>
                  <span class="status-badge warning">Đang hỏi về sản phẩm K259</span>
                </div>
                <div style="flex:1; padding:16px; overflow-y:auto; display:flex; flex-direction:column; gap:12px; background:#f8fafc;">
                  <div style="align-self:flex-start; max-width:75%; background:#fff; border:1px solid var(--border); padding:10px 14px; border-radius:12px; font-size:12.5px;">
                    Shop ơi phích cắm này dùng cho nồi chiên không dầu được không?
                    <div style="font-size:10px; color:#94a3b8; text-align:right; margin-top:4px;">09:15</div>
                  </div>
                  <div style="align-self:flex-end; max-width:75%; background:var(--primary); color:#fff; padding:10px 14px; border-radius:12px; font-size:12.5px;">
                    Dạ chào bạn! Phích cắm K259 chịu tải đến 2500W (10A-250V), hoàn toàn an toàn khi dùng cho nồi chiên không dầu, bếp từ và lò vi sóng ạ!
                    <div style="font-size:10px; color:#bfdbfe; text-align:right; margin-top:4px;">09:16 • AI trả lời tự động</div>
                  </div>
                </div>
                <div style="padding:12px; border-top:1px solid var(--border); display:flex; gap:8px;">
                  <input type="text" class="search-input" style="flex:1; max-width:100%;" placeholder="Nhập tin nhắn trả lời khách hàng..." />
                  <button class="btn btn-primary" onclick="showToast('Đã gửi tin nhắn đến khách hàng')">Gửi</button>
                </div>
              </div>

              <!-- Customer Details -->
              <div style="padding:16px; font-size:12px; display:flex; flex-direction:column; gap:12px;">
                <strong style="font-size:13px; color:var(--dark);">Hồ Sơ Khách Hàng</strong>
                <div>Họ tên: <strong>Nguyễn Văn A</strong></div>
                <div>Điện thoại: <strong>098****123</strong></div>
                <div>Địa chỉ: <strong>Quận 1, TP. Hồ Chí Minh</strong></div>
                <div style="border-top:1px solid #f1f5f9; padding-top:10px;">
                  <div>Tổng đơn đã mua: <strong style="color:var(--primary);">3 đơn</strong></div>
                  <div>Doanh số tích lũy: <strong style="color:#16a34a;">420.000 ₫</strong></div>
                </div>
              </div>
            </div>
          </div>

        </div><!-- /dashboard-body -->

      </main>

      <!-- MOBILE BOTTOM TABS -->
      <nav class="mobile-bottom-tabs">
        <a class="mobile-tab-item active" href="#sales-statistics" onclick="switchMainView('view-sales-statistics', 'Báo Cáo', this)">
          <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M3 3v18h18M18 9l-5 5-4-4-3 3"/></svg>
          <span>Báo cáo</span>
        </a>
        <a class="mobile-tab-item" href="#orders" onclick="switchMainView('view-order-list', 'Đơn Hàng TMĐT', this)">
          <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M6 2L3 6v14a2 2 0 002 2h14a2 2 0 002-2V6l-3-4zM3 6h18M16 10a4 4 0 01-8 0"/></svg>
          <span>Đơn hàng</span>
        </a>
        <a class="mobile-tab-item" href="#scan" onclick="switchMainView('view-scan-packing', 'Quét Mã', this)">
          <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v3M14 20h6"/></svg>
          <span>Quét mã</span>
        </a>
        <a class="mobile-tab-item" href="#products" onclick="switchMainView('view-product-list', 'Sản Phẩm Kho', this)">
          <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/></svg>
          <span>Kho hàng</span>
        </a>
        <a class="mobile-tab-item" href="#shops" onclick="switchMainView('view-shop-list', 'Quản Lý Shop', this)">
          <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M3 21h18M3 7v1a3 3 0 006 0V7m0 1a3 3 0 006 0V7m0 1a3 3 0 006 0V7H3l2-4h14l2 4M5 21V10.85M19 21V10.85M9 21v-4a2 2 0 012-2h2a2 2 0 012 2v4"/></svg>
          <span>Cài đặt</span>
        </a>
      </nav>

    </div>
  </div>

  <!-- MOBILE SLIDING DRAWER -->
  <div class="mobile-drawer-overlay" id="mobile-drawer-overlay" onclick="toggleMobileDrawer()"></div>
  <div class="mobile-drawer" id="mobile-drawer">
    <div style="padding:16px; border-bottom:1px solid #f1f5f9; display:flex; align-items:center; justify-content:space-between;">
      <div class="brand-logo-wrap">
        <div class="brand-logo-icon">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>
        </div>
        <span class="brand-title-text" style="font-size:16px;">ShipXanh ERP</span>
      </div>
      <button class="sidebar-collapse-btn" onclick="toggleMobileDrawer()">✕</button>
    </div>
    <div style="flex:1; overflow-y:auto; padding:12px 8px;">
      <a class="menu-item active" href="#" onclick="toggleMobileDrawer(); switchMainView('view-sales-statistics', 'Báo Cáo Tổng Quan');">
        <div class="menu-item-left"><span>📊</span> <span>Báo Cáo Tổng Quan</span></div>
      </a>
      <a class="menu-item" href="#" onclick="toggleMobileDrawer(); switchMainView('view-order-list', 'Quản Lý Đơn Bán TMĐT');">
        <div class="menu-item-left"><span>🛍️</span> <span>Quản lý đơn bán TMĐT (4 đơn)</span></div>
      </a>
      <a class="menu-item" href="#" onclick="toggleMobileDrawer(); switchMainView('view-product-list', 'Sản Phẩm Kho');">
        <div class="menu-item-left"><span>📦</span> <span>Sản Phẩm Kho (482 SKU)</span></div>
      </a>
      <a class="menu-item" href="#" onclick="toggleMobileDrawer(); switchMainView('view-shop-list', 'Quản Lý Shop');">
        <div class="menu-item-left"><span>🏪</span> <span>Danh Sách 9 Shop Sàn</span></div>
      </a>
      <a class="menu-item" href="#" onclick="toggleMobileDrawer(); switchMainView('view-copy-products', 'Copy Sản Phẩm');">
        <div class="menu-item-left"><span>📑</span> <span>Copy Sản Phẩm Đối Thủ</span></div>
      </a>
      <a class="menu-item" href="#" onclick="toggleMobileDrawer(); switchMainView('view-scan-packing', 'Quét Đóng Gói');">
        <div class="menu-item-left"><span>📷</span> <span>Quét Mã Đóng Gói</span></div>
      </a>
      <a class="menu-item" href="#" onclick="toggleMobileDrawer(); switchMainView('view-auto-bot', 'AI Tự Động');">
        <div class="menu-item-left"><span>🤖</span> <span>AI Agent Vận Hành Tự Động</span></div>
      </a>
      <a class="menu-item" href="#" onclick="toggleMobileDrawer(); switchMainView('view-omnichannel-chat', 'Chat Đa Kênh');">
        <div class="menu-item-left"><span>💬</span> <span>Hộp Thư Chat Đa Kênh</span></div>
      </a>
    </div>
    <div class="sidebar-footer">
      <div class="shop-profile-card">
        <div class="shop-avatar">HCM</div>
        <div class="shop-info">
          <div class="shop-name">KHO GIA DỤNG HCM</div>
          <div class="shop-tag">@KHO GIA DỤNG HCM • Chủ sở hữu</div>
        </div>
      </div>
    </div>
  </div>

  <!-- MODAL: KẾT NỐI SHOP -->
  <div class="modal-backdrop" id="modal-connect-shop">
    <div class="modal-box">
      <div class="modal-header">
        <div class="modal-title">🔗 Kết Nối Gian Hàng Đa Sàn</div>
        <button class="modal-close" onclick="closeModal('modal-connect-shop')">✕</button>
      </div>
      <div class="modal-body">
        <p style="color:#64748b; font-size:12.5px; margin-bottom:16px;">
          Chọn sàn thương mại điện tử để cấp quyền ủy quyền OAuth đồng bộ đơn hàng, tin nhắn và sản phẩm tự động:
        </p>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
          <div style="border:1px solid #fed7aa; background:#fff7ed; padding:12px; border-radius:10px; cursor:pointer;" onclick="connectShopAccount('Shopee')">
            <strong style="color:#ea580c;">🟠 Shopee</strong>
            <p style="font-size:11px; color:#7c2d12; margin-top:4px;">Ủy quyền qua Open Platform Shopee</p>
          </div>
          <div style="border:1px solid #cbd5e1; background:#f8fafc; padding:12px; border-radius:10px; cursor:pointer;" onclick="connectShopAccount('TikTok Shop')">
            <strong style="color:#0f172a;">⚫ TikTok Shop</strong>
            <p style="font-size:11px; color:#475569; margin-top:4px;">Đồng bộ đơn & Flash Sale TikTok</p>
          </div>
          <div style="border:1px solid #bfdbfe; background:#eff6ff; padding:12px; border-radius:10px; cursor:pointer;" onclick="connectShopAccount('Lazada')">
            <strong style="color:#2563eb;">🔵 Lazada</strong>
            <p style="font-size:11px; color:#1e40af; margin-top:4px;">Liên kết qua Open API Lazada</p>
          </div>
          <div style="border:1px solid #ddd6fe; background:#f5f3ff; padding:12px; border-radius:10px; cursor:pointer;" onclick="connectShopAccount('WooCommerce')">
            <strong style="color:#7c3aed;">🟣 Website / POS</strong>
            <p style="font-size:11px; color:#5b21b6; margin-top:4px;">Tự động trừ kho đa kênh</p>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="closeModal('modal-connect-shop')">Đóng</button>
      </div>
    </div>
  </div>

  <!-- MODAL: SHOP SELECTOR -->
  <div class="modal-backdrop" id="modal-shop-selector">
    <div class="modal-box">
      <div class="modal-header">
        <div class="modal-title">🏪 Chọn Gian Hàng Quản Lý</div>
        <button class="modal-close" onclick="closeModal('modal-shop-selector')">✕</button>
      </div>
      <div class="modal-body">
        <div style="display:flex; flex-direction:column; gap:8px;">
          <div class="action-chip" style="padding:10px 14px; width:100%; justify-content:space-between; background:#eff6ff; border-color:#bfdbfe; color:#1e40af;" onclick="switchShopFilter('Tất cả shop')">
            <strong>Tất cả shop (9 gian hàng liên kết)</strong>
            <span>✓ Đang chọn</span>
          </div>
          <div class="action-chip" style="padding:10px 14px; width:100%; justify-content:space-between;" onclick="switchShopFilter('@KHO GIA DỤNG HCM (Shopee)')">
            <span>🟠 @KHO GIA DỤNG HCM (Shopee Chính)</span>
            <span style="font-size:11px; color:#16a34a; font-weight:700;">Đơn: 2</span>
          </div>
          <div class="action-chip" style="padding:10px 14px; width:100%; justify-content:space-between;" onclick="switchShopFilter('@HUY VÂN OFFICIAL (TikTok)')">
            <span>⚫ @HUY VÂN OFFICIAL (TikTok Shop)</span>
            <span style="font-size:11px; color:#16a34a; font-weight:700;">Đơn: 2</span>
          </div>
          <div class="action-chip" style="padding:10px 14px; width:100%; justify-content:space-between;" onclick="switchShopFilter('@HUY VÂN STORE (Lazada)')">
            <span>🔵 @HUY VÂN STORE (Lazada)</span>
            <span style="font-size:11px; color:#64748b;">Đơn: 0</span>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="closeModal('modal-shop-selector')">Đóng</button>
      </div>
    </div>
  </div>

  <!-- MODAL: DATE PICKER -->
  <div class="modal-backdrop" id="modal-date-picker">
    <div class="modal-box">
      <div class="modal-header">
        <div class="modal-title">📅 Chọn Khoảng Ngày Báo Cáo</div>
        <button class="modal-close" onclick="closeModal('modal-date-picker')">✕</button>
      </div>
      <div class="modal-body">
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
          <div>
            <label style="font-size:12px; color:#475569; display:block; margin-bottom:4px;">Từ ngày:</label>
            <input type="date" value="2026-11-19" id="input-date-from" style="width:100%; padding:8px; border:1px solid var(--border); border-radius:6px; font-size:13px;" />
          </div>
          <div>
            <label style="font-size:12px; color:#475569; display:block; margin-bottom:4px;">Đến ngày:</label>
            <input type="date" value="2026-11-19" id="input-date-to" style="width:100%; padding:8px; border:1px solid var(--border); border-radius:6px; font-size:13px;" />
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="closeModal('modal-date-picker')">Hủy</button>
        <button class="btn btn-primary" onclick="applyCustomDate()">Áp dụng</button>
      </div>
    </div>
  </div>

  <!-- TOAST CONTAINER -->
  <div class="toast-container" id="toast-container"></div>

  <!-- SCRIPTS -->
  <script>
    const state = {
      deviceMode: 'desktop',
      brandTheme: 'shipxanh',
      sidebarCollapsed: false,
      activeView: 'view-sales-statistics',
      activeDateFilter: 'today',
      activeShop: 'Tất cả shop',
      selectedOrders: new Set(),
      metrics: {
        revenue: 363000,
        profit: -481125,
        returns: 0,
        orders: 4,
        goodsValue: 485000,
        discount: 122000,
        voucher: 0
      }
    };

    // SWITCH MAIN VIEW (SPA ROUTER)
    function switchMainView(viewId, title, navEl) {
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
    }

    // DEVICE SWITCHER
    function setDeviceMode(mode) {
      state.deviceMode = mode;
      document.querySelectorAll('.device-btn').forEach(btn => btn.classList.remove('active'));
      const activeBtn = document.getElementById('btn-mode-' + mode);
      if (activeBtn) activeBtn.classList.add('active');

      const stage = document.getElementById('canvas-stage');
      const root = document.getElementById('app-root');

      if (mode === 'mobile') {
        stage.classList.add('mobile-frame-active');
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
    }

    // THEME SWITCHER
    function toggleBrandTheme() {
      const isShipxanh = state.brandTheme === 'shipxanh';
      state.brandTheme = isShipxanh ? 'omihub' : 'shipxanh';
      
      const root = document.documentElement;
      const bullet = document.getElementById('theme-color-bullet');
      const label = document.getElementById('theme-text-label');
      const titles = document.querySelectorAll('.brand-title-text');

      if (state.brandTheme === 'omihub') {
        root.setAttribute('data-brand', 'omihub');
        bullet.style.background = '#FF6B00';
        label.innerText = 'Theme: OmiHub (Cam)';
        titles.forEach(t => t.innerText = 'OmiHub ERP');
        showToast('Đã áp dụng Brand Identity OmiHub (#FF6B00 / #0B1A33)');
      } else {
        root.removeAttribute('data-brand');
        bullet.style.background = '#106af2';
        label.innerText = 'Theme: ShipXanh (Xanh)';
        titles.forEach(t => t.innerText = 'ShipXanh ERP');
        showToast('Đã khôi phục Theme gốc ShipXanh (#106af2)');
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

    // DATE FILTER
    function setDateFilter(filter, el) {
      state.activeDateFilter = filter;
      if (el) {
        document.querySelectorAll('.date-pill').forEach(b => b.classList.remove('active'));
        el.classList.add('active');
      }
      const display = document.getElementById('active-date-display');
      const sub = document.getElementById('chart-date-subtitle');

      if (filter === 'today') {
        display.innerText = '19/11/2026 — 19/11/2026';
        sub.innerText = '13/11 - 19/11';
        updateMetrics(363000, -481125, 0, 4);
      } else if (filter === 'yesterday') {
        display.innerText = '18/11/2026 — 18/11/2026';
        sub.innerText = '12/11 - 18/11';
        updateMetrics(2540000, 420000, 3, 24);
      } else if (filter === '7days') {
        display.innerText = '13/11/2026 — 19/11/2026';
        sub.innerText = '13/11 - 19/11 (7 ngày)';
        updateMetrics(14264000, 3850000, 20, 137);
      } else if (filter === '30days') {
        display.innerText = '21/10/2026 — 19/11/2026';
        sub.innerText = '30 ngày qua';
        updateMetrics(64890000, 18920000, 74, 612);
      }
      showToast('Đã cập nhật dữ liệu lọc: ' + (el ? el.innerText : filter));
    }

    function updateMetrics(rev, prof, ret, ord) {
      document.getElementById('metric-revenue').innerText = rev.toLocaleString('vi-VN');
      document.getElementById('metric-profit').innerText = (prof >= 0 ? '+' : '') + prof.toLocaleString('vi-VN');
      document.getElementById('metric-returns').innerText = ret.toLocaleString('vi-VN');
      document.getElementById('metric-orders').innerText = ord.toLocaleString('vi-VN');
      document.getElementById('profit-total-revenue').innerText = rev.toLocaleString('vi-VN') + ' đ';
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
      const q = query.toLowerCase().trim();
      const rows = document.querySelectorAll('#orders-table-tbody tr');
      rows.forEach(r => {
        const text = r.getAttribute('data-search').toLowerCase();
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
      tr.innerHTML = \`
        <td>\${tbody.children.length + 1}</td>
        <td><strong style="color:var(--primary);">\${val}</strong></td>
        <td>Shopee Xpress / TikTok</td>
        <td>Sản phẩm gia dụng</td>
        <td>\${timeStr}</td>
        <td style="text-align:center;"><span class="status-badge success">✅ Hợp lệ</span></td>
      \`;
      tbody.prepend(tr);
      showToast('✅ Đã quét thành công mã vận đơn: ' + val);
    }

    function simulateCopyProduct() {
      const input = document.getElementById('copy-url-input');
      const url = input.value.trim() || 'https://shopee.vn/product/k259-phich-cam';
      input.value = '';
      showToast('🚀 Đang crawl ảnh HD & thông số từ: ' + url);
      setTimeout(() => {
        showToast('✅ Đã sao chép thành công sản phẩm vào hàng đợi đăng bán!');
      }, 1500);
    }

    function toggleScanSound() {
      showToast('Đã đổi chế độ âm thanh quét');
    }

    // MODALS & TOOLTIPS
    function openModal(id) { document.getElementById(id)?.classList.add('open'); }
    function closeModal(id) { document.getElementById(id)?.classList.remove('open'); }
    function switchShopFilter(name) {
      document.getElementById('active-shop-label').innerText = name;
      closeModal('modal-shop-selector');
      showToast('Lọc theo: ' + name);
    }
    function connectShopAccount(s) {
      closeModal('modal-connect-shop');
      showToast('Đang kết nối ' + s + '...');
      setTimeout(() => showToast('Kết nối ' + s + ' thành công!'), 1500);
    }
    function applyCustomDate() {
      const f = document.getElementById('input-date-from').value;
      const t = document.getElementById('input-date-to').value;
      document.getElementById('active-date-display').innerText = f + ' — ' + t;
      closeModal('modal-date-picker');
      showToast('Áp dụng khoảng ngày: ' + f + ' đến ' + t);
    }

    function showChartTip(e, date, rev, sold, cancel) {
      const tip = document.getElementById('chart-tooltip');
      tip.innerHTML = \`
        <div style="font-weight:700; color:#38bdf8; margin-bottom:4px;">\${date}</div>
        <div>💰 Doanh thu: <strong>\${rev}</strong></div>
        <div>📦 Đơn đã bán: <strong>\${sold} đơn</strong></div>
        <div>❌ Đơn hoàn/huỷ: <strong>\${cancel} đơn</strong></div>
      \`;
      tip.style.display = 'block';
      const rect = document.getElementById('chart-container').getBoundingClientRect();
      tip.style.left = Math.min(e.clientX - rect.left + 10, rect.width - 160) + 'px';
      tip.style.top = Math.max(10, e.clientY - rect.top - 80) + 'px';
    }
    function hideChartTip() { document.getElementById('chart-tooltip').style.display = 'none'; }

    function showToast(msg, duration = 2500) {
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
    }

    // Laser scan animation
    const style = document.createElement('style');
    style.innerHTML = \`
      @keyframes scanBeam {
        0% { top: 15%; opacity: 0.4; }
        50% { top: 80%; opacity: 1; }
        100% { top: 15%; opacity: 0.4; }
      }
    \`;
    document.head.appendChild(style);
  </script>
</body>
</html>
`;

fs.writeFileSync(targetFile, html, 'utf-8');
console.log('✅ Generated complete multi-screen dashboard at:', targetFile);
