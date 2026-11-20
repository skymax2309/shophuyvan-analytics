import fs from 'fs';

let html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

// ==========================================
// 1. ENRICH VIEW-POS-LIST (Quản lý đơn POS)
// ==========================================
const oldPosListRegex = /<div class="view-panel" id="view-pos-list"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/;

const newPosList = `<div class="view-panel" id="view-pos-list" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Quản Lý Đơn Hàng POS Bán Tại Cửa Hàng</h2>
        <p class="page-subtitle">Bán hàng trực tiếp tại quầy, quản lý ca thu ngân, đồng bộ trừ tồn kho tức thì với Shopee, TikTok Shop, Lazada</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Xuất báo cáo sổ quỹ thu chi hôm nay...')">📊 Báo Cáo Sổ Quỹ</button>
        <button class="btn btn-primary" onclick="switchMainView('view-pos-create', 'Màn Hình Bán Hàng POS')">
          🛒 Mở Quầy Thu Ngân (POS)
        </button>
      </div>
    </div>

    <!-- 4 KPI SUMMARY CARDS -->
    <div class="kpi-grid" style="margin-bottom:16px;">
      <div class="kpi-card">
        <div class="kpi-icon-wrap green">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V6m0 8v2m0-10C6.477 6 2 10.477 2 16s4.477 10 10 10 10-4.477 10-10S17.523 6 12 6z"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Doanh thu POS hôm nay</div>
          <div class="kpi-value green">1.850.000 ₫</div>
          <div style="font-size:11px; color:#10B981; font-weight:600; margin-top:2px;">↑ 14% so với hôm qua</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap blue">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Tổng đơn tại quầy</div>
          <div class="kpi-value blue">8 đơn</div>
          <div style="font-size:11px; color:#64748B; margin-top:2px;">Đã hoàn thành 100%</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap yellow">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Giá trị trung bình / Bill</div>
          <div class="kpi-value yellow">231.250 ₫</div>
          <div style="font-size:11px; color:#64748B; margin-top:2px;">Khách mua kèm phụ kiện cao</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap green">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Thanh toán Không dùng tiền mặt</div>
          <div class="kpi-value green">75%</div>
          <div style="font-size:11px; color:#10B981; font-weight:600; margin-top:2px;">VietQR: 6 đơn • Tiền mặt: 2 đơn</div>
        </div>
      </div>
    </div>

    <!-- TOOLBAR & FILTERS -->
    <div class="feature-card" style="padding:12px 16px; margin-bottom:14px; background:#fff;">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
        <div style="display:flex; align-items:center; gap:10px; flex:1; min-width:280px;">
          <input type="text" class="search-input" placeholder="🔍 Tìm mã đơn POS, tên khách, số điện thoại..." style="width:280px; height:34px; font-size:12px;" />
          <select class="select-input" style="height:34px; font-size:12px;">
            <option>Tất cả thu ngân</option>
            <option>Huy Nghiêm (Chủ shop)</option>
            <option>Lan Nguyễn (Thu ngân ca sáng)</option>
            <option>Nam Trần (Thu ngân ca chiều)</option>
          </select>
          <select class="select-input" style="height:34px; font-size:12px;">
            <option>Hôm nay (19/11/2026)</option>
            <option>Hôm qua</option>
            <option>7 ngày qua</option>
          </select>
        </div>
        <div style="display:flex; gap:8px;">
          <button class="btn btn-outline" style="height:34px; font-size:12px;" onclick="showToast('Đang tải danh sách đơn POS ra file Excel...')">📥 Xuất Excel</button>
        </div>
      </div>
    </div>

    <!-- TABLE -->
    <div class="feature-card">
      <div class="table-wrap">
        <table class="custom-table">
          <thead>
            <tr>
              <th>Mã Đơn POS</th>
              <th>Thu Ngân</th>
              <th>Khách Hàng</th>
              <th>Chi Tiết Sản Phẩm</th>
              <th>Tổng Tiền</th>
              <th>Hình Thức</th>
              <th>Thời Gian</th>
              <th style="text-align:right;">Thao Tác</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong style="color:var(--primary);">#POS-20261119-005</strong></td>
              <td>Huy Nghiêm</td>
              <td>Chị Hoa (0903***789)</td>
              <td>2x Set 10 Miếng Dán Ma Thuật (H55)</td>
              <td><strong style="color:var(--success);">360.000 ₫</strong></td>
              <td><span class="status-badge success" style="background:#dcfce7; color:#15803d;">VietQR MoMo</span></td>
              <td>11:30 19/11/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('In lại bill #POS-20261119-005 ra máy K80')">🖨️ In bill</button>
              </td>
            </tr>
            <tr>
              <td><strong style="color:var(--primary);">#POS-20261119-004</strong></td>
              <td>Lan Nguyễn</td>
              <td>Khách mua lẻ (Khách vãng lai)</td>
              <td>3x Gioăng Cao Su Bồn Cầu Ngăn Mùi (H168)</td>
              <td><strong style="color:var(--success);">477.000 ₫</strong></td>
              <td><span class="status-badge success" style="background:#dcfce7; color:#15803d;">VietQR MBBank</span></td>
              <td>10:50 19/11/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('In lại bill #POS-20261119-004 ra máy K80')">🖨️ In bill</button>
              </td>
            </tr>
            <tr>
              <td><strong style="color:var(--primary);">#POS-20261119-003</strong></td>
              <td>Huy Nghiêm</td>
              <td>Anh Tuấn (0988***112)</td>
              <td>1x Kệ Dán Tường Inox 304 Cao Cấp (H168)</td>
              <td><strong style="color:var(--success);">159.000 ₫</strong></td>
              <td><span class="status-badge info" style="background:#e0f2fe; color:#0369a1;">Quẹt thẻ POS</span></td>
              <td>10:15 19/11/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('In lại bill #POS-20261119-003 ra máy K80')">🖨️ In bill</button>
              </td>
            </tr>
            <tr>
              <td><strong style="color:var(--primary);">#POS-20261119-002</strong></td>
              <td>Lan Nguyễn</td>
              <td>Chị Mai (0912***456 - VIP)</td>
              <td>2x Phích Cắm Gập 90 Độ (K259), 1x Dao Nạo (H55)</td>
              <td><strong style="color:var(--success);">164.800 ₫</strong></td>
              <td><span class="status-badge warning" style="background:#fef3c7; color:#b45309;">Tiền mặt (Đã thối)</span></td>
              <td>09:20 19/11/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('In lại bill #POS-20261119-002 ra máy K80')">🖨️ In bill</button>
              </td>
            </tr>
            <tr>
              <td><strong style="color:var(--primary);">#POS-20261119-001</strong></td>
              <td>Huy Nghiêm</td>
              <td>Khách mua lẻ</td>
              <td>1x Bộ Tua Vít Đa Năng 24 Chi Tiết (K258)</td>
              <td><strong style="color:var(--success);">70.000 ₫</strong></td>
              <td><span class="status-badge success" style="background:#dcfce7; color:#15803d;">VietQR Techcombank</span></td>
              <td>08:45 19/11/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('In lại bill #POS-20261119-001 ra máy K80')">🖨️ In bill</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>`;

// Replace in HTML
const posListIdx = html.indexOf('id="view-pos-list"');
const posListEnd = html.indexOf('<!-- ============================================================', posListIdx + 10);
if (posListIdx !== -1 && posListEnd !== -1) {
  const before = html.slice(0, posListIdx - 30);
  const after = html.slice(posListEnd);
  html = before + newPosList + '\n\n          ' + after;
  console.log('Successfully enriched view-pos-list');
}

// ==========================================
// 2. ENRICH VIEW-STOCK-WARNING (Cảnh báo hết hàng)
// ==========================================
const newStockWarning = `<div class="view-panel" id="view-stock-warning" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Cảnh Báo Hết Hàng & Dự Báo Đứt Tồn (12 SKU)</h2>
        <p class="page-subtitle">Hệ thống AI tự động phân tích tốc độ bán (run-rate 7 ngày) và cảnh báo sản phẩm sắp hết hàng trước 3-5 ngày</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Xuất danh sách SKU cần nhập ra Excel')">📊 Xuất File Excel</button>
        <button class="btn btn-primary" onclick="switchMainView('view-import-orders', 'Tạo Đơn Nhập Kho Mới')">
          + Tạo Đơn Nhập Hàng Ngay
        </button>
      </div>
    </div>

    <!-- 4 KPI CARDS -->
    <div class="kpi-grid" style="margin-bottom:16px;">
      <div class="kpi-card">
        <div class="kpi-icon-wrap red">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Hết hàng cần nhập gấp</div>
          <div class="kpi-value red">3 SKU</div>
          <div style="font-size:11px; color:#EF4444; font-weight:600; margin-top:2px;">Tồn kho = 0 (Đang mất doanh số)</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap yellow">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Sắp hết hàng (&lt; 3 ngày)</div>
          <div class="kpi-value yellow">5 SKU</div>
          <div style="font-size:11px; color:#F59E0B; font-weight:600; margin-top:2px;">Cần lên đơn nhà cung cấp</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap blue">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Dự báo đứt tồn tuần tới</div>
          <div class="kpi-value blue">4 SKU</div>
          <div style="font-size:11px; color:#64748B; margin-top:2px;">Dựa trên tốc độ bán Shopee & TikTok</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap green">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V6m0 8v2m0-10C6.477 6 2 10.477 2 16s4.477 10 10 10 10-4.477 10-10S17.523 6 12 6z"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Tổng vốn nhập đề xuất</div>
          <div class="kpi-value green">18.450.000 ₫</div>
          <div style="font-size:11px; color:#10B981; font-weight:600; margin-top:2px;">Đảm bảo đủ bán 15 ngày</div>
        </div>
      </div>
    </div>

    <!-- TABS BAR -->
    <div class="feature-tabs" style="margin-bottom:14px;">
      <button class="feature-tab-btn active">Tất Cả Cảnh Báo (12)</button>
      <button class="feature-tab-btn" style="color:#ef4444;">🚨 Hết Hàng Gấp (3)</button>
      <button class="feature-tab-btn" style="color:#f59e0b;">⚠️ Sắp Hết Hàng (5)</button>
      <button class="feature-tab-btn">Dự Báo &gt; 5 Ngày (4)</button>
    </div>

    <!-- TABLE -->
    <div class="feature-card">
      <div class="table-wrap">
        <table class="custom-table">
          <thead>
            <tr>
              <th>Vị Trí Kho</th>
              <th>Mã SKU</th>
              <th>Tên Sản Phẩm</th>
              <th>Tồn Hiện Tại</th>
              <th>Định Mức Tối Thiểu</th>
              <th>Tốc Độ Bán</th>
              <th>Dự Báo Hết Hàng</th>
              <th>Đề Xuất Nhập</th>
              <th style="text-align:right;">Thao Tác</th>
            </tr>
          </thead>
          <tbody>
            <tr style="background:#fef2f2;">
              <td><span class="shelf-tag" style="background:#fee2e2; color:#b91c1c;">KỆ A1-02</span></td>
              <td><strong style="color:var(--danger);">K259-TRANG</strong></td>
              <td>
                <div style="font-weight:700;">Phích Cắm Điện Chuyển Đổi Gập 90 Độ (Trắng)</div>
                <div style="font-size:11.5px; color:#64748b;">Mặt hàng hot sale Shopee Choice</div>
              </td>
              <td><strong style="color:#ef4444; font-size:14px;">0 cái</strong></td>
              <td>50 cái</td>
              <td>18 cái / ngày</td>
              <td><span class="status-badge danger">HẾT HÀNG (0 ngày)</span></td>
              <td><strong style="color:var(--primary);">+ 200 cái</strong></td>
              <td style="text-align:right;">
                <button class="btn btn-primary" style="padding:4px 10px; font-size:11px;" onclick="showToast('Đang tạo đơn nhập 200 cái K259-TRANG...'); switchMainView('view-import-orders', 'Đơn Nhập Hàng');">📦 Đặt hàng</button>
              </td>
            </tr>
            <tr style="background:#fffbeb;">
              <td><span class="shelf-tag" style="background:#fef3c7; color:#b45309;">KỆ B2-05</span></td>
              <td><strong style="color:#b45309;">H168-CHONGTHAM</strong></td>
              <td>
                <div style="font-weight:700;">Gioăng Cao Su Bồn Cầu Ngăn Mùi (Tiêu Chuẩn)</div>
                <div style="font-size:11.5px; color:#64748b;">Bán chạy TikTok Shop Live</div>
              </td>
              <td><strong style="color:#d97706; font-size:14px;">12 cái</strong></td>
              <td>40 cái</td>
              <td>8 cái / ngày</td>
              <td><span class="status-badge warning">Còn bán 1.5 ngày</span></td>
              <td><strong style="color:var(--primary);">+ 100 cái</strong></td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 10px; font-size:11px;" onclick="showToast('Đã thêm 100 cái H168 vào phiếu nhập')">Đặt hàng</button>
              </td>
            </tr>
            <tr style="background:#fffbeb;">
              <td><span class="shelf-tag" style="background:#fef3c7; color:#b45309;">KỆ C1-08</span></td>
              <td><strong style="color:#b45309;">H55-SET10</strong></td>
              <td>
                <div style="font-weight:700;">Set 10 Miếng Dán Ma Thuật Cố Định Dây Điện</div>
                <div style="font-size:11.5px; color:#64748b;">Phụ kiện gia dụng tiện ích</div>
              </td>
              <td><strong style="color:#d97706; font-size:14px;">18 bộ</strong></td>
              <td>60 bộ</td>
              <td>9 bộ / ngày</td>
              <td><span class="status-badge warning">Còn bán 2 ngày</span></td>
              <td><strong style="color:var(--primary);">+ 150 bộ</strong></td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 10px; font-size:11px;" onclick="showToast('Đã thêm 150 bộ H55 vào phiếu nhập')">Đặt hàng</button>
              </td>
            </tr>
            <tr>
              <td><span class="shelf-tag">KỆ D3-12</span></td>
              <td><strong>K258-NGANCONTRUNG</strong></td>
              <td>
                <div style="font-weight:700;">Dụng Cụ Chống Mùi Ống Thoát Nước Ngăn Côn Trùng</div>
                <div style="font-size:11.5px; color:#64748b;">Mặt hàng gia dụng phòng tắm</div>
              </td>
              <td><strong style="font-size:14px;">25 cái</strong></td>
              <td>50 cái</td>
              <td>6 cái / ngày</td>
              <td><span class="status-badge info">Còn bán 4.2 ngày</span></td>
              <td><strong>+ 100 cái</strong></td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 10px; font-size:11px;" onclick="showToast('Đã thêm K258 vào phiếu nhập dự phòng')">Đặt hàng</button>
              </td>
            </tr>
            <tr>
              <td><span class="shelf-tag">KỆ E2-04</span></td>
              <td><strong>K300-TUAVIT24</strong></td>
              <td>
                <div style="font-weight:700;">Bộ Tua Vít Đa Năng 24 Đầu Thép S2 Cao Cấp</div>
                <div style="font-size:11.5px; color:#64748b;">Hộp nhôm từ tính</div>
              </td>
              <td><strong style="font-size:14px;">34 hộp</strong></td>
              <td>50 hộp</td>
              <td>5 hộp / ngày</td>
              <td><span class="status-badge info">Còn bán 6.8 ngày</span></td>
              <td><strong>+ 80 hộp</strong></td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 10px; font-size:11px;" onclick="showToast('Đã thêm K300 vào danh sách dự báo')">Đặt hàng</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>`;

const stockIdx = html.indexOf('id="view-stock-warning"');
const stockEnd = html.indexOf('<!-- ============================================================', stockIdx + 10);
if (stockIdx !== -1 && stockEnd !== -1) {
  const before = html.slice(0, stockIdx - 30);
  const after = html.slice(stockEnd);
  html = before + newStockWarning + '\n\n          ' + after;
  console.log('Successfully enriched view-stock-warning');
}

// ==========================================
// 3. ENRICH VIEW-IMPORT-ORDERS (Nhập hàng kho)
// ==========================================
const newImportOrders = `<div class="view-panel" id="view-import-orders" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Quản Lý Đơn Đặt & Nhập Hàng Kho (Purchase Orders)</h2>
        <p class="page-subtitle">Theo dõi công nợ nhà cung cấp, kiểm đếm hàng về kho và cập nhật giá vốn tồn kho bình quân gia quyền</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Danh sách nhà cung cấp & công nợ...')">🏢 Nhà Cung Cấp (8)</button>
        <button class="btn btn-primary" onclick="showToast('Mở form tạo phiếu nhập kho mới...')">+ Tạo Phiếu Nhập Hàng</button>
      </div>
    </div>

    <!-- 4 KPI CARDS -->
    <div class="kpi-grid" style="margin-bottom:16px;">
      <div class="kpi-card">
        <div class="kpi-icon-wrap blue">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Tổng đơn nhập tháng này</div>
          <div class="kpi-value blue">8 đơn</div>
          <div style="font-size:11px; color:#64748B; margin-top:2px;">6 đơn đã hoàn tất nhập kho</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap green">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V6m0 8v2m0-10C6.477 6 2 10.477 2 16s4.477 10 10 10 10-4.477 10-10S17.523 6 12 6z"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Đã thanh toán nhà cung cấp</div>
          <div class="kpi-value green">84.500.000 ₫</div>
          <div style="font-size:11px; color:#10B981; font-weight:600; margin-top:2px;">Tỉ lệ thanh toán 80%</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap yellow">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Công nợ còn phải trả</div>
          <div class="kpi-value yellow">21.300.000 ₫</div>
          <div style="font-size:11px; color:#F59E0B; font-weight:600; margin-top:2px;">Hạn thanh toán 30/11/2026</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap blue">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M13 16V6a1 1 0 00-1-1H4a1 1 0 00-1 1v10a1 1 0 001 1h1m8-1a1 1 0 01-1 1H9m4-1V8a1 1 0 011-1h2.586a1 1 0 01.707.293l3.414 3.414a1 1 0 01.293.707V16a1 1 0 01-1 1h-1m-6-1a1 1 0 001 1h1M5 17a2 2 0 104 0m-4 0a2 2 0 114 0m6 0a2 2 0 104 0m-4 0a2 2 0 114 0"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Hàng đang vận chuyển về kho</div>
          <div class="kpi-value blue">2 chuyến</div>
          <div style="font-size:11px; color:#10B981; font-weight:600; margin-top:2px;">Dự kiến giao chiều nay</div>
        </div>
      </div>
    </div>

    <!-- TABLE -->
    <div class="feature-card">
      <div class="table-wrap">
        <table class="custom-table">
          <thead>
            <tr>
              <th>Mã Phiếu Nhập</th>
              <th>Nhà Cung Cấp</th>
              <th>Kho Tiếp Nhận</th>
              <th>Số Mặt Hàng</th>
              <th>Tổng Giá Trị</th>
              <th>Tiến Độ Thanh Toán</th>
              <th>Trạng Thái Kho</th>
              <th style="text-align:right;">Thao Tác</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong style="color:var(--primary);">#PO-20261118-02</strong></td>
              <td>
                <div style="font-weight:700;">Công ty TNHH Nhựa & Gia Dụng Tân Phú</div>
                <div style="font-size:11px; color:#64748b;">LH: 0918.234.567 (A. Phú)</div>
              </td>
              <td>KHO GIA DỤNG HCM</td>
              <td>4 SKU (500 cái)</td>
              <td><strong>14.500.000 ₫</strong></td>
              <td><span class="status-badge warning" style="background:#fef3c7; color:#b45309;">Đã cọc 50%</span></td>
              <td><span class="status-badge info" style="background:#e0f2fe; color:#0369a1;">🚚 Đang giao tới kho</span></td>
              <td style="text-align:right;">
                <button class="btn btn-primary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Mở màn hình quét barcode kiểm hàng nhập kho...')">📥 Nhập kho</button>
              </td>
            </tr>
            <tr>
              <td><strong style="color:var(--primary);">#PO-20261115-01</strong></td>
              <td>
                <div style="font-weight:700;">Xưởng Sản Xuất Kim Khí Minh Phát</div>
                <div style="font-size:11px; color:#64748b;">LH: 0903.888.999 (Chị Lan)</div>
              </td>
              <td>KHO GIA DỤNG HCM</td>
              <td>6 SKU (850 cái)</td>
              <td><strong>28.800.000 ₫</strong></td>
              <td><span class="status-badge success" style="background:#dcfce7; color:#15803d;">Đã thanh toán 100%</span></td>
              <td><span class="status-badge success" style="background:#dcfce7; color:#15803d;">✅ Đã nhập đủ hàng</span></td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('In phiếu nhập kho #PO-20261115-01')">🖨️ In phiếu</button>
              </td>
            </tr>
            <tr>
              <td><strong style="color:var(--primary);">#PO-20261110-03</strong></td>
              <td>
                <div style="font-weight:700;">Tổng Kho Thiết Bị Điện & Gia Dụng Việt Trung</div>
                <div style="font-size:11px; color:#64748b;">LH: 0977.112.233</div>
              </td>
              <td>KHO GIA DỤNG HCM</td>
              <td>3 SKU (300 cái)</td>
              <td><strong>12.000.000 ₫</strong></td>
              <td><span class="status-badge success" style="background:#dcfce7; color:#15803d;">Đã thanh toán 100%</span></td>
              <td><span class="status-badge success" style="background:#dcfce7; color:#15803d;">✅ Đã nhập đủ hàng</span></td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('In phiếu nhập kho #PO-20261110-03')">🖨️ In phiếu</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>`;

const importIdx = html.indexOf('id="view-import-orders"');
const importEnd = html.indexOf('<!-- ============================================================', importIdx + 10);
if (importIdx !== -1 && importEnd !== -1) {
  const before = html.slice(0, importIdx - 30);
  const after = html.slice(importEnd);
  html = before + newImportOrders + '\n\n          ' + after;
  console.log('Successfully enriched view-import-orders');
}

// ==========================================
// 4. ENRICH VIEW-CUSTOMER-LIST (Khách hàng CRM)
// ==========================================
const newCustomerList = `<div class="view-panel" id="view-customer-list" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Quản Trị Khách Hàng CRM Đa Kênh (1.280 Khách)</h2>
        <p class="page-subtitle">Hồ sơ khách hàng hợp nhất từ Shopee, TikTok Shop, Lazada & POS tại quầy — Phân hạng thành viên, tích điểm và chăm sóc tự động</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Tạo chiến dịch gửi tin Zalo ZNS / SMS chăm sóc...')">📢 Chiến dịch CSKH</button>
        <button class="btn btn-primary" onclick="showToast('Mở form thêm khách hàng mới...')">+ Thêm Khách Hàng</button>
      </div>
    </div>

    <!-- 4 KPI CARDS -->
    <div class="kpi-grid" style="margin-bottom:16px;">
      <div class="kpi-card">
        <div class="kpi-icon-wrap blue">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Tổng khách hàng lưu trữ</div>
          <div class="kpi-value blue">1.280 khách</div>
          <div style="font-size:11px; color:#10B981; font-weight:600; margin-top:2px;">↑ 48 khách mới tuần này</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap yellow">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Khách hàng Thân Thiết (VIP)</div>
          <div class="kpi-value yellow">142 khách</div>
          <div style="font-size:11px; color:#F59E0B; font-weight:600; margin-top:2px;">Đóng góp 42% doanh thu</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap green">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Tỉ lệ khách quay lại mua</div>
          <div class="kpi-value green">38.4%</div>
          <div style="font-size:11px; color:#10B981; font-weight:600; margin-top:2px;">Trung bình 2.6 đơn / khách</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap blue">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V6m0 8v2m0-10C6.477 6 2 10.477 2 16s4.477 10 10 10 10-4.477 10-10S17.523 6 12 6z"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Giá trị trọn đời (LTV / khách)</div>
          <div class="kpi-value blue">892.000 ₫</div>
          <div style="font-size:11px; color:#64748B; margin-top:2px;">Tăng 12% so với quý trước</div>
        </div>
      </div>
    </div>

    <!-- FILTERS -->
    <div class="feature-tabs" style="margin-bottom:14px;">
      <button class="feature-tab-btn active">Tất Cả (1.280)</button>
      <button class="feature-tab-btn">💎 Kim Cương (24)</button>
      <button class="feature-tab-btn">🥇 Vàng (118)</button>
      <button class="feature-tab-btn">🥈 Bạc (412)</button>
      <button class="feature-tab-btn">🌱 Khách Mới (726)</button>
    </div>

    <!-- TABLE -->
    <div class="feature-card">
      <div class="table-wrap">
        <table class="custom-table">
          <thead>
            <tr>
              <th>Họ Tên Khách Hàng</th>
              <th>Số Điện Thoại</th>
              <th>Địa Chỉ Giao Hàng</th>
              <th>Kênh Mua</th>
              <th>Tổng Đơn Mua</th>
              <th>Tổng Chi Tiêu (LTV)</th>
              <th>Hạng Thành Viên</th>
              <th>Đơn Gần Nhất</th>
              <th style="text-align:right;">Thao Tác</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <div style="font-weight:700;">Chị Mai Phương</div>
                <div style="font-size:11px; color:#64748b;">maiphuong.hcm@gmail.com</div>
              </td>
              <td><strong>0912.***.456</strong></td>
              <td>Quận 1, TP. Hồ Chí Minh</td>
              <td><span class="platform-chip shopee">Shopee</span></td>
              <td><strong>8 đơn</strong></td>
              <td><strong style="color:var(--success);">2.450.000 ₫</strong></td>
              <td><span class="status-badge" style="background:#fef3c7; color:#b45309; font-weight:700;">🥇 Hạng Vàng</span></td>
              <td>19/11/2026 (Hôm nay)</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Xem chi tiết lịch sử mua của Chị Mai Phương')">👤 Hồ sơ</button>
              </td>
            </tr>
            <tr>
              <td>
                <div style="font-weight:700;">Anh Trần Quốc Tuấn</div>
                <div style="font-size:11px; color:#64748b;">tuantran88@gmail.com</div>
              </td>
              <td><strong>0988.***.112</strong></td>
              <td>Cầu Giấy, Hà Nội</td>
              <td><span class="platform-chip tiktok">TikTok</span></td>
              <td><strong>12 đơn</strong></td>
              <td><strong style="color:var(--success);">4.820.000 ₫</strong></td>
              <td><span class="status-badge" style="background:#e0f2fe; color:#0369a1; font-weight:700;">💎 Kim Cương</span></td>
              <td>18/11/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Xem chi tiết lịch sử mua của Anh Tuấn')">👤 Hồ sơ</button>
              </td>
            </tr>
            <tr>
              <td>
                <div style="font-weight:700;">Chị Nguyễn Hồng Hoa</div>
                <div style="font-size:11px; color:#64748b;">honghoa.pos@gmail.com</div>
              </td>
              <td><strong>0903.***.789</strong></td>
              <td>Bình Thạnh, TP. Hồ Chí Minh</td>
              <td><span class="platform-chip" style="background:#f1f5f9; color:#0f172a;">OmiHub POS</span></td>
              <td><strong>4 đơn</strong></td>
              <td><strong style="color:var(--success);">1.120.000 ₫</strong></td>
              <td><span class="status-badge" style="background:#f1f5f9; color:#475569; font-weight:700;">🥈 Hạng Bạc</span></td>
              <td>19/11/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Xem chi tiết lịch sử mua của Chị Hoa')">👤 Hồ sơ</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>`;

const custIdx = html.indexOf('id="view-customer-list"');
const custEnd = html.indexOf('<!-- ============================================================', custIdx + 10);
if (custIdx !== -1 && custEnd !== -1) {
  const before = html.slice(0, custIdx - 30);
  const after = html.slice(custEnd);
  html = before + newCustomerList + '\n\n          ' + after;
  console.log('Successfully enriched view-customer-list');
}

fs.writeFileSync('D:/OmiHub/dashboard.html', html, 'utf8');
console.log('Saved enriched dashboard.html. Length:', html.length);
