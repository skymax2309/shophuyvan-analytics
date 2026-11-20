// ops/dev/upgrade-order-management.mjs
// Upgrades view-order-list to match ShipXanh's exact fulfillment workflow 100%
import fs from 'fs';
import path from 'path';

console.log('⚡ Upgrading Order Management Workflow in dashboard.html...');

let html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

// The upgraded view-order-list panel
const upgradedOrderView = `
          <!-- ============================================================
               VIEW 2: QUẢN LÝ ĐƠN BÁN TMĐT (ORDER-SELL/LIST) - SHIPXANH STANDARD
               ============================================================ -->
          <div class="view-panel" id="view-order-list" style="display:none;">
            <div class="page-header-row">
              <div>
                <div class="page-title">Quản Lý Đơn Bán TMĐT (Order Fulfillment)</div>
                <div class="page-subtitle">Xử lý tập trung đơn hàng Shopee, TikTok Shop, Lazada — Chuẩn bị hàng, in phiếu, chia nhặt và đóng gói</div>
              </div>
              <div style="display:flex; gap:8px;">
                <button class="btn btn-outline" onclick="showToast('Xuất danh sách đơn hàng ra file Excel')">📊 Xuất Excel</button>
                <button class="btn btn-outline" onclick="openModal('modal-order-settings')">⚙️ Cài đặt in</button>
                <button class="btn btn-primary" onclick="openModal('modal-prepare-orders')">📦 Chuẩn bị hàng loạt</button>
              </div>
            </div>

            <!-- CẤP 1: ORDER STATUS TABS CHÍNH -->
            <div class="feature-tabs-bar" style="margin-bottom:8px;">
              <button class="feature-tab-btn" onclick="filterOrderMainTab(this, 'all')">TẤT CẢ <span class="tab-counter">4</span></button>
              <button class="feature-tab-btn active" onclick="filterOrderMainTab(this, 'cho-lay-hang')">CHỜ LẤY HÀNG <span class="tab-counter" style="background:#dbeafe; color:#1e40af;">2</span></button>
              <button class="feature-tab-btn" onclick="filterOrderMainTab(this, 'dang-giao')">ĐANG GIAO <span class="tab-counter">0</span></button>
              <button class="feature-tab-btn" onclick="filterOrderMainTab(this, 'da-giao')">ĐÃ GIAO <span class="tab-counter">2</span></button>
              <button class="feature-tab-btn" onclick="filterOrderMainTab(this, 'hoan-thanh')">HOÀN THÀNH <span class="tab-counter">0</span></button>
              <button class="feature-tab-btn" onclick="filterOrderMainTab(this, 'da-huy')">ĐÃ HUỶ <span class="tab-counter">0</span></button>
              <button class="feature-tab-btn" onclick="switchMainView('view-order-return', 'Quản Lý Trả Hàng');" style="color:#ef4444;">QUẢN LÝ TRẢ HÀNG <span class="tab-counter" style="background:#fee2e2; color:#ef4444;">[ 0 2 ]</span></button>
            </div>

            <!-- CẤP 2: SUB-TABS QUY TRÌNH VẬN HÀNH KHO -->
            <div class="feature-tabs" id="order-sub-tabs-bar" style="background:#f1f5f9; padding:4px 6px; border-radius:8px; gap:4px; margin-bottom:14px;">
              <button class="feature-tab-btn" style="font-size:12px; padding:5px 12px;" onclick="filterOrderSubTab(this, 'cho-thanh-toan')">Chờ Thanh Toán (0)</button>
              <button class="feature-tab-btn active" style="font-size:12px; padding:5px 12px;" onclick="filterOrderSubTab(this, 'chua-xu-ly')">Chưa Xử Lý (1)</button>
              <button class="feature-tab-btn" style="font-size:12px; padding:5px 12px;" onclick="filterOrderSubTab(this, 'da-xu-ly')">Đã Xử Lý (1)</button>
              <button class="feature-tab-btn" style="font-size:12px; padding:5px 12px;" onclick="filterOrderSubTab(this, 'da-dong-goi')">Đã Đóng Gói (0)</button>
            </div>

            <!-- SHIPXANH ACTION TOOLBAR -->
            <div class="feature-card" style="padding:10px 14px; margin-bottom:14px; background:#ffffff;">
              <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; flex:1;">
                  <div style="position:relative; width:260px;">
                    <input type="text" class="search-input" id="order-search-input" placeholder="🔍 Tìm đơn hàng, mã vận đơn, SKU..." onkeyup="filterOrderSearch(this.value)" style="width:100%; height:34px; font-size:12px;"/>
                  </div>
                  <button class="btn btn-primary" style="height:34px; padding:0 12px; font-size:12px;" onclick="openModal('modal-prepare-orders')">
                    📦 Chuẩn bị hàng
                  </button>
                  <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="showToast('Đang lọc và in đơn hỏa tốc...')">
                    ⚡ In đơn hoả tốc
                  </button>
                  <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="printBatchOrders()">
                    🖨️ In hàng loạt (A6)
                  </button>
                  <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="openDrawerOrderItems()">
                    👁️ Xem hàng
                  </button>
                  <button class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px;" onclick="switchMainView('view-pick-list', 'Phiếu Nhặt Hàng Gom Đơn')">
                    📋 Nhặt hàng
                  </button>
                  <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px;" onclick="openModal('modal-order-settings')">
                    ⚙️ Cài đặt
                  </button>
                  <button class="btn btn-outline" style="height:34px; padding:0 10px; font-size:12px;" onclick="showToast('Mở bộ lọc nâng cao theo ĐVVC (SPX, J&T, GHN)')">
                    🌪️ Lọc
                  </button>
                  <label style="display:flex; align-items:center; gap:6px; font-size:12px; font-weight:600; cursor:pointer; margin-left:4px;">
                    <input type="checkbox" id="cb-filter-instant" onchange="toggleFilterInstant(this.checked)"/>
                    <span>⚡ Hỏa tốc</span>
                  </label>
                </div>

                <div style="display:flex; align-items:center; gap:10px; font-size:12px; color:#64748b;">
                  <span>Đã chọn: <strong id="selected-orders-count" style="color:var(--primary);">0</strong> / 4 đơn</span>
                  <select class="select-input" style="height:32px; font-size:11.5px;" onchange="showToast('Hiển thị ' + this.value)">
                    <option>200 / trang</option>
                    <option>100 / trang</option>
                    <option>50 / trang</option>
                  </select>
                  <select class="select-input" style="height:32px; font-size:11.5px;" onchange="showToast('Sắp xếp: ' + this.value)">
                    <option>Cập nhật mới -> cũ</option>
                    <option>Cũ -> mới</option>
                    <option>Giá trị cao -> thấp</option>
                  </select>
                </div>
              </div>
            </div>

            <!-- ORDERS TABLE -->
            <div class="data-card">
              <table class="data-table">
                <thead>
                  <tr>
                    <th style="width:36px;"><input type="checkbox" onchange="toggleSelectAllOrders(this)" /></th>
                    <th>Mặt Hàng (SKU & Sản Phẩm)</th>
                    <th>Mã Đơn Hàng</th>
                    <th>Doanh Thu</th>
                    <th>Mã Vận Đơn & Vận Hành Kho</th>
                    <th>Thời Gian & SLA</th>
                    <th>Nguồn Gian Hàng</th>
                    <th style="text-align:right;">Thao Tác</th>
                  </tr>
                </thead>
                <tbody id="orders-table-tbody">
                  <!-- ORDER 1: CHƯA XỬ LÝ (MỚI PHÁT SINH) -->
                  <tr data-mainstatus="cho-lay-hang" data-substatus="chua-xu-ly" data-search="261119SPX01 Phích Cắm Điện K259 Nguyễn Văn A Shopee">
                    <td><input type="checkbox" class="order-cb" onchange="updateSelectedOrders()" /></td>
                    <td>
                      <div style="display:flex; align-items:center; gap:10px;">
                        <div style="width:40px; height:40px; border-radius:6px; background:#f1f5f9; display:flex; align-items:center; justify-content:center; font-weight:800; color:var(--primary); font-size:11px; flex-shrink:0; border:1px solid #e2e8f0;">K259</div>
                        <div>
                          <div style="font-weight:700; font-size:12.5px;">Phích Cắm Điện Chuyển Đổi Gập 90 Độ (K259)</div>
                          <div style="font-size:11px; color:#64748b;">SKU: <strong style="color:#0f172a;">K259-TRANG</strong> • Phân loại: Trắng 2500W • SL: <span style="color:#ea580c; font-weight:700;">x2</span></div>
                          <div style="font-size:10.5px; color:#3b82f6;">📍 Vị trí kho: KỆ A1-02</div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <strong style="color:var(--primary); font-size:13px;">261118SKU881</strong>
                      <div style="font-size:11px; color:#ea580c; font-weight:600; margin-top:2px;">Chờ lấy hàng</div>
                      <div style="font-size:10px; color:#94a3b8;">Đơn thường</div>
                    </td>
                    <td>
                      <div style="font-weight:700; color:#16a34a; font-size:13px;">74.800 ₫</div>
                      <div style="font-size:10.5px; color:#64748b;">COD: 74.800 ₫</div>
                      <div style="font-size:10px; color:#94a3b8;">Tiền hàng: 88.000 ₫</div>
                    </td>
                    <td>
                      <span class="status-badge" style="background:#fee2e2; color:#ef4444; font-weight:700;">⚠️ Chưa có mã vận đơn</span>
                      <div style="display:flex; gap:4px; margin-top:4px;">
                        <span class="status-badge" style="font-size:10px; padding:2px 6px; background:#f1f5f9; color:#64748b;">Chưa In</span>
                        <span class="status-badge" style="font-size:10px; padding:2px 6px; background:#f1f5f9; color:#64748b;">Chưa Nhặt</span>
                        <span class="status-badge" style="font-size:10px; padding:2px 6px; background:#f1f5f9; color:#64748b;">Chưa Đóng Gói</span>
                      </div>
                    </td>
                    <td>
                      <div style="font-weight:600; font-size:11.5px;">08:15 19/11/2026</div>
                      <div style="font-size:10.5px; color:#dc2626; font-weight:600; margin-top:2px;">⏳ Hạn giao: Hôm nay 18:00</div>
                    </td>
                    <td>
                      <span class="status-badge" style="background:#fff7ed; color:#c2410c; border:1px solid #fed7aa; font-weight:700;">🟠 Shopee</span>
                      <div style="font-size:11px; color:#475569; margin-top:2px;">@KHO GIA DỤNG HCM</div>
                    </td>
                    <td style="text-align:right;">
                      <button class="btn btn-primary" style="padding:4px 8px; font-size:11.5px;" onclick="singlePrepareOrder('261118SKU881', this)">📦 Chuẩn bị hàng</button>
                    </td>
                  </tr>

                  <!-- ORDER 2: ĐÃ XỬ LÝ (ĐÃ CÓ MÃ VẬN ĐƠN, ĐÃ IN) -->
                  <tr data-mainstatus="cho-lay-hang" data-substatus="da-xu-ly" data-search="TTK482104VN Gioăng Cao Su H168 Trần Thị B TikTok">
                    <td><input type="checkbox" class="order-cb" onchange="updateSelectedOrders()" /></td>
                    <td>
                      <div style="display:flex; align-items:center; gap:10px;">
                        <div style="width:40px; height:40px; border-radius:6px; background:#f1f5f9; display:flex; align-items:center; justify-content:center; font-weight:800; color:var(--primary); font-size:11px; flex-shrink:0; border:1px solid #e2e8f0;">H168</div>
                        <div>
                          <div style="font-weight:700; font-size:12.5px;">Gioăng Cao Su Bồn Cầu Ngăn Mùi (H168)</div>
                          <div style="font-size:11px; color:#64748b;">SKU: <strong style="color:#0f172a;">H168-CHONGTHAM</strong> • Phân loại: Tiêu chuẩn • SL: <span style="color:#ea580c; font-weight:700;">x1</span></div>
                          <div style="font-size:10.5px; color:#3b82f6;">📍 Vị trí kho: KỆ B2-05</div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <strong style="color:var(--primary); font-size:13px;">261117TT99210</strong>
                      <div style="font-size:11px; color:#ea580c; font-weight:600; margin-top:2px;">Chờ lấy hàng</div>
                      <div style="font-size:10px; color:#94a3b8;">Đơn thường</div>
                    </td>
                    <td>
                      <div style="font-weight:700; color:#16a34a; font-size:13px;">159.000 ₫</div>
                      <div style="font-size:10.5px; color:#64748b;">COD: 159.000 ₫</div>
                    </td>
                    <td>
                      <div style="font-weight:700; color:#0f172a;">JNT8827104921</div>
                      <div style="font-size:10.5px; color:#64748b;">J&T Express</div>
                      <div style="display:flex; gap:4px; margin-top:4px;">
                        <span class="status-badge success" style="font-size:10px; padding:2px 6px;">✅ Đã In</span>
                        <span class="status-badge" style="font-size:10px; padding:2px 6px; background:#ede9fe; color:#6d28d9;">Đã Chia Nhặt</span>
                        <span class="status-badge" style="font-size:10px; padding:2px 6px; background:#f1f5f9; color:#64748b;">Chưa Đóng Gói</span>
                      </div>
                    </td>
                    <td>
                      <div style="font-weight:600; font-size:11.5px;">08:42 19/11/2026</div>
                      <div style="font-size:10.5px; color:#16a34a; font-weight:600; margin-top:2px;">Hạn giao: 20/11 12:00</div>
                    </td>
                    <td>
                      <span class="status-badge" style="background:#0f172a; color:#ffffff; font-weight:700;">⚫ TikTok</span>
                      <div style="font-size:11px; color:#475569; margin-top:2px;">@HUY VÂN OFFICIAL</div>
                    </td>
                    <td style="text-align:right;">
                      <button class="btn btn-outline" style="padding:4px 8px; font-size:11.5px;" onclick="showToast('🖨️ Đang in lại phiếu gửi A6 cho đơn JNT8827104921')">🖨️ In lại</button>
                      <button class="btn btn-primary" style="padding:4px 8px; font-size:11.5px; margin-left:4px;" onclick="switchMainView('view-scan-packing', 'Quét Mã Đóng Gói')">📷 Đóng gói</button>
                    </td>
                  </tr>

                  <!-- ORDER 3: ĐÃ GIAO -->
                  <tr data-mainstatus="da-giao" data-substatus="da-giao" data-search="SPX881201VN Miếng Dán Ma Thuật H55 Lê Hoàng C Shopee">
                    <td><input type="checkbox" class="order-cb" onchange="updateSelectedOrders()" /></td>
                    <td>
                      <div style="display:flex; align-items:center; gap:10px;">
                        <div style="width:40px; height:40px; border-radius:6px; background:#f1f5f9; display:flex; align-items:center; justify-content:center; font-weight:800; color:var(--primary); font-size:11px; flex-shrink:0;">H55</div>
                        <div>
                          <div style="font-weight:700; font-size:12.5px;">Set 10 Miếng Dán Ma Thuật Cố Định Dây Điện (H55)</div>
                          <div style="font-size:11px; color:#64748b;">SKU: H55-SET10 • SL: <span style="font-weight:700;">x2</span></div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <strong style="color:#475569;">#SPX881201VN</strong>
                      <div style="font-size:11px; color:#16a34a; font-weight:600; margin-top:2px;">Đã giao thành công</div>
                    </td>
                    <td>
                      <div style="font-weight:700; color:#0f172a; font-size:13px;">180.000 ₫</div>
                      <div style="font-size:10.5px; color:#16a34a;">Đã thanh toán Online</div>
                    </td>
                    <td>
                      <div style="font-weight:600;">SPXNVN01928310</div>
                      <div style="font-size:10.5px; color:#64748b;">Shopee Xpress</div>
                      <span class="status-badge success" style="font-size:10px; margin-top:3px;">Khách đã nhận hàng</span>
                    </td>
                    <td>
                      <div style="font-weight:600; font-size:11.5px;">14:10 18/11/2026</div>
                      <div style="font-size:10px; color:#94a3b8;">Hoàn tất hôm qua</div>
                    </td>
                    <td>
                      <span class="status-badge" style="background:#fff7ed; color:#c2410c;">🟠 Shopee</span>
                      <div style="font-size:11px; color:#475569; margin-top:2px;">@KHO GIA DỤNG HCM</div>
                    </td>
                    <td style="text-align:right;">
                      <button class="btn btn-outline" style="padding:4px 8px; font-size:11.5px;" onclick="showToast('Xem chi tiết hành trình đơn hàng')">Chi tiết</button>
                    </td>
                  </tr>

                  <!-- ORDER 4: ĐÃ GIAO -->
                  <tr data-mainstatus="da-giao" data-substatus="da-giao" data-search="TTK331909VN Chống Mùi Thoát Nước K258 Phạm Minh D TikTok">
                    <td><input type="checkbox" class="order-cb" onchange="updateSelectedOrders()" /></td>
                    <td>
                      <div style="display:flex; align-items:center; gap:10px;">
                        <div style="width:40px; height:40px; border-radius:6px; background:#f1f5f9; display:flex; align-items:center; justify-content:center; font-weight:800; color:var(--primary); font-size:11px; flex-shrink:0;">K258</div>
                        <div>
                          <div style="font-weight:700; font-size:12.5px;">Dụng Cụ Chống Mùi Ống Thoát Nước Ngăn Côn Trùng (K258)</div>
                          <div style="font-size:11px; color:#64748b;">SKU: K258-NGANCONTRUNG • SL: <span style="font-weight:700;">x1</span></div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <strong style="color:#475569;">#TTK331909VN</strong>
                      <div style="font-size:11px; color:#16a34a; font-weight:600; margin-top:2px;">Đã giao thành công</div>
                    </td>
                    <td>
                      <div style="font-weight:700; color:#0f172a; font-size:13px;">70.000 ₫</div>
                      <div style="font-size:10.5px; color:#16a34a;">Đã thanh toán Online</div>
                    </td>
                    <td>
                      <div style="font-weight:600;">JNT991829310</div>
                      <div style="font-size:10.5px; color:#64748b;">J&T Express</div>
                      <span class="status-badge success" style="font-size:10px; margin-top:3px;">Khách đã nhận hàng</span>
                    </td>
                    <td>
                      <div style="font-weight:600; font-size:11.5px;">16:30 18/11/2026</div>
                      <div style="font-size:10px; color:#94a3b8;">Hoàn tất hôm qua</div>
                    </td>
                    <td>
                      <span class="status-badge" style="background:#0f172a; color:#ffffff;">⚫ TikTok</span>
                      <div style="font-size:11px; color:#475569; margin-top:2px;">@HUY VÂN OFFICIAL</div>
                    </td>
                    <td style="text-align:right;">
                      <button class="btn btn-outline" style="padding:4px 8px; font-size:11.5px;" onclick="showToast('Xem chi tiết hành trình đơn hàng')">Chi tiết</button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
`;

// Replace view-order-list
const startMarker = `<!-- ============================================================
               VIEW 2: QUẢN LÝ ĐƠN BÁN TMĐT (ORDER-SELL/LIST)
               ============================================================ -->`;
const endMarker = `<!-- ============================================================
               VIEW 3: QUẢN LÝ SẢN PHẨM KHO (PRODUCT-LIST)
               ============================================================ -->`;

const startIndex = html.indexOf(startMarker);
const endIndex = html.indexOf(endMarker);

if (startIndex !== -1 && endIndex !== -1) {
  html = html.slice(0, startIndex) + upgradedOrderView + '\n          ' + html.slice(endIndex);
  console.log('✅ Successfully replaced view-order-list with ShipXanh standard fulfillment UI!');
} else {
  console.error('❌ Could not locate view-order-list markers in dashboard.html');
  process.exit(1);
}

// Now add the MODAL CHUẨN BỊ HÀNG and DRAWER XEM HÀNG right before closing </body>
const orderModalsHtml = `
  <!-- ============================================================
       MODAL CHUẨN BỊ HÀNG HÀNG LOẠT (SHIPXANH ACTUAL MODAL)
       ============================================================ -->
  <div class="modal-backdrop" id="modal-prepare-orders">
    <div class="modal-box" style="max-width:540px;">
      <div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:16px 20px;">
        <div style="font-weight:700; font-size:15px; color:#0f172a;">Chuẩn Bị Hàng Hàng Loạt (Gọi API Sàn)</div>
        <button class="modal-close-btn" onclick="closeModal('modal-prepare-orders')">✕</button>
      </div>

      <div class="modal-body" style="padding:20px;">
        <!-- TABS CHẾ ĐỘ -->
        <div class="feature-tabs" style="margin-bottom:16px; background:#f1f5f9; padding:3px; border-radius:8px;">
          <button class="feature-tab-btn active" style="font-size:12.5px; padding:6px 14px; flex:1;" onclick="switchPrepMode(this, 'manual')">Chuẩn Bị Hàng Thủ Công</button>
          <button class="feature-tab-btn" style="font-size:12.5px; padding:6px 14px; flex:1;" onclick="switchPrepMode(this, 'auto')">Chuẩn Bị Hàng Tự Động</button>
        </div>

        <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px; padding:12px; margin-bottom:16px; font-size:12.5px; color:#1e40af;">
          📦 Chuẩn bị hàng cho <strong id="prep-order-count-display">1 đơn</strong> chưa có mã vận đơn. Hệ thống sẽ gọi API sàn để nhận mã Tracking ngay lập tức.
        </div>

        <!-- OPTIONS -->
        <div style="display:flex; flex-direction:column; gap:12px; font-size:13px;">
          <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
            <input type="checkbox" id="prep-opt-preorder" checked/>
            <span>Không chuẩn bị đơn <strong>ĐẶT TRƯỚC (Pre-order)</strong></span>
          </label>

          <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
            <input type="checkbox" id="prep-opt-single" />
            <span>Chỉ chuẩn bị đơn có <strong>1 mặt hàng</strong></span>
          </label>

          <div style="border-top:1px solid #f1f5f9; padding-top:12px;">
            <div style="font-weight:600; font-size:12px; color:#475569; margin-bottom:8px;">Thời gian lấy hàng mong muốn:</div>
            <div style="display:flex; gap:16px;">
              <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
                <input type="radio" name="prep-time" value="earliest" checked/>
                <span>Sớm nhất (Ca sáng)</span>
              </label>
              <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
                <input type="radio" name="prep-time" value="latest"/>
                <span>Muộn nhất (Ca chiều)</span>
              </label>
            </div>
          </div>

          <div style="border-top:1px solid #f1f5f9; padding-top:12px;">
            <div style="font-weight:600; font-size:12px; color:#475569; margin-bottom:8px;">Loại đơn hàng:</div>
            <div style="display:flex; gap:16px;">
              <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
                <input type="radio" name="prep-type" value="all" checked/>
                <span>Tất cả</span>
              </label>
              <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
                <input type="radio" name="prep-type" value="instant"/>
                <span>⚡ Hoả tốc</span>
              </label>
              <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
                <input type="radio" name="prep-type" value="standard"/>
                <span>Đơn thường</span>
              </label>
            </div>
          </div>

          <div style="border-top:1px solid #f1f5f9; padding-top:12px;">
            <div style="font-weight:600; font-size:12px; color:#475569; margin-bottom:8px;">Hình thức bàn giao cho bưu tá:</div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
              <div class="prep-method-box active" id="method-pickup" onclick="selectPrepMethod('pickup')" style="border:2px solid var(--primary); padding:10px; border-radius:8px; cursor:pointer; background:#eff6ff;">
                <div style="font-weight:700; color:var(--primary); font-size:12.5px;">🚚 Yêu cầu lấy hàng (Pick-up)</div>
                <div style="font-size:11px; color:#64748b; margin-top:2px;">Bưu tá shipper đến tận kho lấy</div>
              </div>
              <div class="prep-method-box" id="method-dropoff" onclick="selectPrepMethod('dropoff')" style="border:1px solid #cbd5e1; padding:10px; border-radius:8px; cursor:pointer; background:#fff;">
                <div style="font-weight:700; color:#334155; font-size:12.5px;">🏬 Gửi tại bưu cục (Drop-off)</div>
                <div style="font-size:11px; color:#64748b; margin-top:2px;">Shop tự mang ra bưu cục gửi</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="modal-footer" style="padding:14px 20px; border-top:1px solid #f1f5f9; display:flex; justify-content:flex-end; gap:10px;">
        <button class="btn btn-outline" onclick="closeModal('modal-prepare-orders')">Huỷ bỏ</button>
        <button class="btn btn-primary" onclick="confirmBatchPrepareOrders()">
          ✅ Xác nhận chuẩn bị hàng
        </button>
      </div>
    </div>
  </div>

  <!-- ============================================================
       DRAWER XEM HÀNG (QUICK ITEMS DRAWER)
       ============================================================ -->
  <div class="modal-backdrop" id="modal-view-items">
    <div class="modal-box" style="max-width:620px;">
      <div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:16px 20px;">
        <div style="font-weight:700; font-size:15px; color:#0f172a;">👁️ Tổng Hợp Mặt Hàng Cần Đóng Gói</div>
        <button class="modal-close-btn" onclick="closeModal('modal-view-items')">✕</button>
      </div>
      <div class="modal-body" style="padding:16px 20px; max-height:400px; overflow-y:auto;">
        <div style="display:flex; flex-direction:column; gap:12px;">
          <div style="display:flex; align-items:center; justify-content:space-between; padding:10px; border:1px solid #e2e8f0; border-radius:8px;">
            <div style="display:flex; align-items:center; gap:12px;">
              <div style="width:44px; height:44px; border-radius:6px; background:#eff6ff; display:flex; align-items:center; justify-content:center; font-weight:800; color:var(--primary);">K259</div>
              <div>
                <div style="font-weight:700; font-size:13px;">Phích Cắm Điện Gập 90 Độ (K259)</div>
                <div style="font-size:11.5px; color:#64748b;">SKU: K259-TRANG • Vị trí: <strong>KỆ A1-02</strong></div>
              </div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:16px; font-weight:800; color:#ea580c;">2 cái</div>
              <div style="font-size:11px; color:#16a34a;">Còn tồn: 48 cái</div>
            </div>
          </div>

          <div style="display:flex; align-items:center; justify-content:space-between; padding:10px; border:1px solid #e2e8f0; border-radius:8px;">
            <div style="display:flex; align-items:center; gap:12px;">
              <div style="width:44px; height:44px; border-radius:6px; background:#eff6ff; display:flex; align-items:center; justify-content:center; font-weight:800; color:var(--primary);">H168</div>
              <div>
                <div style="font-weight:700; font-size:13px;">Gioăng Cao Su Bồn Cầu Ngăn Mùi (H168)</div>
                <div style="font-size:11.5px; color:#64748b;">SKU: H168-CHONGTHAM • Vị trí: <strong>KỆ B2-05</strong></div>
              </div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:16px; font-weight:800; color:#ea580c;">1 cái</div>
              <div style="font-size:11px; color:#16a34a;">Còn tồn: 12 cái</div>
            </div>
          </div>
        </div>
      </div>
      <div class="modal-footer" style="padding:12px 20px;">
        <button class="btn btn-outline" onclick="closeModal('modal-view-items')">Đóng</button>
        <button class="btn btn-primary" onclick="closeModal('modal-view-items'); switchMainView('view-pick-list', 'Phiếu Nhặt Hàng');">
          📋 Xuất Phiếu Nhặt Hàng
        </button>
      </div>
    </div>
  </div>

  <!-- ============================================================
       MODAL CÀI ĐẶT IN ĐƠN HÀNG
       ============================================================ -->
  <div class="modal-backdrop" id="modal-order-settings">
    <div class="modal-box" style="max-width:480px;">
      <div class="modal-header" style="border-bottom:1px solid #f1f5f9; padding:16px 20px;">
        <div style="font-weight:700; font-size:15px;">⚙️ Cài Đặt Quy Tắc In Đơn Hàng</div>
        <button class="modal-close-btn" onclick="closeModal('modal-order-settings')">✕</button>
      </div>
      <div class="modal-body" style="padding:20px; font-size:13px; display:flex; flex-direction:column; gap:12px;">
        <div>
          <label style="font-weight:600; font-size:12px; color:#475569; display:block; margin-bottom:6px;">Khổ giấy in mặc định:</label>
          <select class="select-input" style="width:100%; height:36px;">
            <option>Khổ A6 Decal nhiệt (100mm × 150mm) - Chuẩn Shopee / TikTok</option>
            <option>Khổ A7 (75mm × 100mm)</option>
            <option>Khổ K80 cuộn nhiệt</option>
            <option>Khổ A4 (4 đơn / trang)</option>
          </select>
        </div>
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
          <input type="checkbox" checked/>
          <span>Tự động đánh dấu <strong>[Đã In]</strong> sau khi gửi lệnh in</span>
        </label>
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
          <input type="checkbox" checked/>
          <span>In kèm danh sách sản phẩm (Packing Slip) trên tem A6</span>
        </label>
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
          <input type="checkbox" checked/>
          <span>Cảnh báo nếu in trùng đơn hàng đã in trước đó</span>
        </label>
      </div>
      <div class="modal-footer" style="padding:12px 20px;">
        <button class="btn btn-outline" onclick="closeModal('modal-order-settings')">Huỷ</button>
        <button class="btn btn-primary" onclick="closeModal('modal-order-settings'); showToast('✅ Đã lưu cài đặt in đơn hàng!');">Lưu Cài Đặt</button>
      </div>
    </div>
  </div>
`;

// Insert modals before </body>
html = html.replace('</body>', `${orderModalsHtml}\n</body>`);

// Add interactive JavaScript handlers
const orderScripts = `
    // ORDER FULFILLMENT INTERACTIVE HANDLERS
    function filterOrderMainTab(btn, mainStatus) {
      btn.parentElement.querySelectorAll('.feature-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      const subBar = document.getElementById('order-sub-tabs-bar');
      if (mainStatus === 'cho-lay-hang') {
        subBar.style.display = 'flex';
      } else {
        subBar.style.display = 'none';
      }

      const rows = document.querySelectorAll('#orders-table-tbody tr');
      rows.forEach(r => {
        const ms = r.getAttribute('data-mainstatus');
        if (mainStatus === 'all' || ms === mainStatus) {
          r.style.display = 'table-row';
        } else {
          r.style.display = 'none';
        }
      });
      showToast('Lọc đơn hàng: ' + btn.innerText.trim());
    }

    function filterOrderSubTab(btn, subStatus) {
      btn.parentElement.querySelectorAll('.feature-tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      const rows = document.querySelectorAll('#orders-table-tbody tr');
      rows.forEach(r => {
        const ms = r.getAttribute('data-mainstatus');
        const ss = r.getAttribute('data-substatus');
        if (ms === 'cho-lay-hang' && (subStatus === 'all' || ss === subStatus)) {
          r.style.display = 'table-row';
        } else {
          r.style.display = 'none';
        }
      });
      showToast('Tiến trình kho: ' + btn.innerText.trim());
    }

    function toggleFilterInstant(checked) {
      if (checked) {
        showToast('⚡ Đang lọc riêng các đơn HỎA TỐC (giao 2h)');
      } else {
        showToast('Hiển thị tất cả đơn hàng');
      }
    }

    function openDrawerOrderItems() {
      openModal('modal-view-items');
    }

    function selectPrepMethod(m) {
      document.querySelectorAll('.prep-method-box').forEach(b => {
        b.style.borderColor = '#cbd5e1';
        b.style.background = '#fff';
      });
      const active = document.getElementById('method-' + m);
      if (active) {
        active.style.borderColor = 'var(--primary)';
        active.style.background = '#eff6ff';
      }
    }

    function singlePrepareOrder(orderId, btn) {
      btn.innerHTML = '⏳ Đang gọi sàn...';
      btn.disabled = true;
      setTimeout(() => {
        const tr = btn.closest('tr');
        tr.setAttribute('data-substatus', 'da-xu-ly');
        // Update column 5
        const trackingTd = tr.querySelectorAll('td')[4];
        trackingTd.innerHTML = \`
          <div style="font-weight:700; color:#0f172a;">SPXNVN\${Math.floor(100000000 + Math.random()*900000000)}</div>
          <div style="font-size:10.5px; color:#64748b;">Shopee Xpress</div>
          <div style="display:flex; gap:4px; margin-top:4px;">
            <span class="status-badge" style="font-size:10px; padding:2px 6px; background:#f1f5f9; color:#64748b;">Chưa In</span>
            <span class="status-badge" style="font-size:10px; padding:2px 6px; background:#f1f5f9; color:#64748b;">Chưa Nhặt</span>
            <span class="status-badge" style="font-size:10px; padding:2px 6px; background:#f1f5f9; color:#64748b;">Chưa Đóng Gói</span>
          </div>
        \`;
        btn.parentElement.innerHTML = \`
          <button class="btn btn-outline" style="padding:4px 8px; font-size:11.5px;" onclick="showToast('🖨️ Đang in phiếu A6...')">🖨️ In phiếu</button>
          <button class="btn btn-primary" style="padding:4px 8px; font-size:11.5px; margin-left:4px;" onclick="switchMainView('view-scan-packing', 'Quét Đóng Gói')">📷 Đóng gói</button>
        \`;
        showToast('✅ Đã chuẩn bị hàng thành công! Sàn Shopee đã cấp mã vận đơn mới.');
      }, 1000);
    }

    function confirmBatchPrepareOrders() {
      closeModal('modal-prepare-orders');
      showToast('🚀 Đang gọi API Shopee & TikTok để sinh mã vận đơn cho các đơn chờ...');
      setTimeout(() => {
        const row = document.querySelector('tr[data-substatus="chua-xu-ly"]');
        if (row) {
          const btn = row.querySelector('button.btn-primary');
          if (btn) singlePrepareOrder('261118SKU881', btn);
        }
        showToast('✅ Đã hoàn tất chuẩn bị hàng loạt! Tất cả đơn đã có mã vận đơn.');
      }, 1200);
    }

    function printBatchOrders() {
      showToast('🖨️ Đang gửi lệnh in hàng loạt 2 phiếu tem A6 ra máy in Xprinter XP-420B...');
      setTimeout(() => {
        showToast('✅ Đã in hoàn tất 2 phiếu gửi! Cờ trạng thái đã chuyển [Đã In].');
      }, 1200);
    }
`;

// Insert scripts before </script>
html = html.replace('</script>', `${orderScripts}\n</script>`);

fs.writeFileSync('D:/OmiHub/dashboard.html', html, 'utf8');
console.log('🎉 Successfully upgraded Order Management in D:/OmiHub/dashboard.html!');
