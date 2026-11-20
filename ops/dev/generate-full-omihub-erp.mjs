// ops/dev/generate-full-omihub-erp.mjs
// Compiles the 100% complete ShipXanh & OmiHub ERP SPA covering all 20 module views
import fs from 'fs';
import path from 'path';

console.log('⚡ Generating 100% complete OmiHub & ShipXanh ERP Multi-Screen Application...');

const targetFile = path.resolve('D:/OmiHub/dashboard.html');

// Read existing generate-complete-dashboard.mjs to preserve base styles and icons
// Then extend with all missing sub-feature views
const baseScript = fs.readFileSync('D:/OmiHub/ops/dev/generate-complete-dashboard.mjs', 'utf8');

// Let's create modular view builders
const views = {};

// VIEW 3: Quản Lý Trả Hàng (Return List)
views.viewOrderReturn = `
  <!-- ============================================================
       VIEW: QUẢN LÝ TRẢ HÀNG & HOÀN TIỀN
       ============================================================ -->
  <div class="view-panel" id="view-order-return" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Quản Lý Đơn Trả Hàng & Hoàn Tiền</h2>
        <p class="page-subtitle">Theo dõi hành trình bưu kiện shipper hoàn trả, đối soát khiếu nại khách hàng và nhận hàng về kho</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Mở bộ lọc nâng cao đơn hoàn')">
          <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>
          Lọc Đơn Hoàn
        </button>
        <button class="btn btn-primary" onclick="showToast('Đang mở camera quét nhận hoàn hàng loạt...'); switchMainView('view-scan-packing', 'Quét Hoàn Hàng');">
          <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"/></svg>
          Nhận Hoàn Hàng Loạt
        </button>
      </div>
    </div>

    <!-- MAIN RETURN TABS -->
    <div class="feature-tabs" style="margin-bottom:12px;">
      <button class="feature-tab-btn active" onclick="switchReturnTab(this, 'failed')">GIAO KHÔNG THÀNH CÔNG (2)</button>
      <button class="feature-tab-btn" onclick="switchReturnTab(this, 'refund')">TRẢ HÀNG / HOÀN TIỀN (0)</button>
    </div>

    <!-- SUB TABS -->
    <div class="feature-tabs" style="background:#f1f5f9; padding:4px; border-radius:8px; gap:4px; margin-bottom:16px;">
      <button class="feature-tab-btn active" style="font-size:12px; padding:4px 10px;" onclick="filterReturnSub(this, 'all')">74 Tất Cả</button>
      <button class="feature-tab-btn" style="font-size:12px; padding:4px 10px;" onclick="filterReturnSub(this, 'returning')">Đang Hoàn (0)</button>
      <button class="feature-tab-btn" style="font-size:12px; padding:4px 10px;" onclick="filterReturnSub(this, 'driver-returned')">2 Shipper Đã Trả</button>
      <button class="feature-tab-btn" style="font-size:12px; padding:4px 10px;" onclick="filterReturnSub(this, 'received')">71 Đã Nhận Hàng Hoàn</button>
      <button class="feature-tab-btn" style="font-size:12px; padding:4px 10px;" onclick="filterReturnSub(this, 'lost')">1 Thất Lạc</button>
    </div>

    <!-- TABLE -->
    <div class="feature-card">
      <div class="table-wrap">
        <table class="custom-table" id="return-table">
          <thead>
            <tr>
              <th style="width:30px;"><input type="checkbox"/></th>
              <th>Mặt Hàng</th>
              <th>Mã Đơn Hàng</th>
              <th>Doanh Thu</th>
              <th>Mã Vận Đơn</th>
              <th>Hành Trình / Lý Do</th>
              <th>Thời Gian</th>
              <th>Nguồn</th>
              <th style="text-align:right;">Thao Tác</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><input type="checkbox"/></td>
              <td>
                <div style="display:flex; align-items:center; gap:8px;">
                  <div style="width:36px; height:36px; border-radius:6px; background:#f1f5f9; display:flex; align-items:center; justify-content:center; font-weight:700; color:var(--primary); font-size:11px;">K259</div>
                  <div>
                    <div style="font-weight:600; font-size:12.5px;">Phích cắm chuyển đổi đa năng</div>
                    <div style="font-size:11px; color:#64748b;">SKU: K259-TRANG • SL: 2</div>
                  </div>
                </div>
              </td>
              <td><strong style="color:var(--primary);">261118SKU881</strong></td>
              <td><span style="font-weight:700; color:#ef4444;">239.000 ₫</span></td>
              <td>
                <div style="font-weight:600;">SPXNVN029918291</div>
                <div style="font-size:11px; color:#64748b;">SPX Express</div>
              </td>
              <td>
                <span class="status-badge warning">Shipper đã trả lại kho</span>
                <div style="font-size:11px; color:#64748b; margin-top:3px;">Khách không nghe máy (3 lần)</div>
              </td>
              <td>
                <div style="font-size:11px; font-weight:600;">10:10 12/11/2026</div>
                <div style="font-size:10px; color:#94a3b8;">7 ngày trước</div>
              </td>
              <td><span class="status-badge" style="background:#fff7ed; color:#ea580c; border:1px solid #fed7aa;">🟠 Shopee</span></td>
              <td style="text-align:right;">
                <button class="btn btn-primary" style="padding:4px 8px; font-size:11px;" onclick="showToast('✅ Đã xác nhận nhận lại hàng hoàn vào kho!')">Xác nhận nhận</button>
              </td>
            </tr>
            <tr>
              <td><input type="checkbox"/></td>
              <td>
                <div style="display:flex; align-items:center; gap:8px;">
                  <div style="width:36px; height:36px; border-radius:6px; background:#f1f5f9; display:flex; align-items:center; justify-content:center; font-weight:700; color:var(--primary); font-size:11px;">K258</div>
                  <div>
                    <div style="font-weight:600; font-size:12.5px;">Bộ dụng cụ mở ốc vít 24 chi tiết</div>
                    <div style="font-size:11px; color:#64748b;">SKU: K258-SET • SL: 1</div>
                  </div>
                </div>
              </td>
              <td><strong style="color:var(--primary);">261117TT99210</strong></td>
              <td><span style="font-weight:700; color:#ef4444;">119.000 ₫</span></td>
              <td>
                <div style="font-weight:600;">JNT8827104921</div>
                <div style="font-size:11px; color:#64748b;">J&T Express</div>
              </td>
              <td>
                <span class="status-badge danger">Giao thất bại - Khách boom</span>
                <div style="font-size:11px; color:#64748b; margin-top:3px;">Sai địa chỉ nhận hàng</div>
              </td>
              <td>
                <div style="font-size:11px; font-weight:600;">09:55 18/11/2026</div>
                <div style="font-size:10px; color:#94a3b8;">1 ngày trước</div>
              </td>
              <td><span class="status-badge" style="background:#000; color:#fff;">⚫ TikTok</span></td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Gửi khiếu nại bồi hoàn vận chuyển!')">Khiếu nại ĐVVC</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
`;

// VIEW 4: Lịch Sử In Đơn (Print Tasks)
views.viewPrintTasks = `
  <!-- ============================================================
       VIEW: LỊCH SỬ IN ĐƠN HÀNG
       ============================================================ -->
  <div class="view-panel" id="view-print-tasks" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Lịch Sử & Tiến Trình In Đơn Hàng</h2>
        <p class="page-subtitle">Theo dõi hàng đợi in phiếu giao, kết nối máy in nhiệt Xprinter/HPRT khổ A6, A7, K80</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Đang kiểm tra kết nối máy in nhiệt local...')">
          🖨️ Kiểm tra máy in (XP-420B)
        </button>
        <button class="btn btn-primary" onclick="showToast('Khởi động in hàng loạt 4 đơn mới...')">
          In 4 Đơn Mới Nhất
        </button>
      </div>
    </div>

    <!-- STATS -->
    <div class="kpi-grid" style="grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); margin-bottom:16px;">
      <div class="kpi-card">
        <div class="kpi-header"><span class="kpi-title">Tổng Lượt In</span><span class="kpi-icon">📄</span></div>
        <div class="kpi-value">1,482</div>
        <div class="kpi-trend neutral">Hôm nay: 4 đơn</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-header"><span class="kpi-title">In Thành Công</span><span class="kpi-icon">✅</span></div>
        <div class="kpi-value" style="color:var(--success);">1,479</div>
        <div class="kpi-trend up">Tỷ lệ: 99.8%</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-header"><span class="kpi-title">Lỗi Kẹt Giấy / Mất Mạng</span><span class="kpi-icon">⚠️</span></div>
        <div class="kpi-value" style="color:var(--danger);">3</div>
        <div class="kpi-trend down">Đã xử lý xong</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-header"><span class="kpi-title">Máy In Khả Dụng</span><span class="kpi-icon">⚡</span></div>
        <div class="kpi-value">2 máy</div>
        <div class="kpi-trend up">USB & LAN Ready</div>
      </div>
    </div>

    <!-- TABLE -->
    <div class="feature-card">
      <div class="table-wrap">
        <table class="custom-table">
          <thead>
            <tr>
              <th>Mã Tác Vụ In</th>
              <th>Kênh / Shop</th>
              <th>Loại Phiếu</th>
              <th>Số Lượng Phiếu</th>
              <th>Máy In Sử Dụng</th>
              <th>Thời Gian In</th>
              <th>Trạng Thái</th>
              <th style="text-align:right;">Thao Tác</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>#PRN-20261119-01</strong></td>
              <td><span class="status-badge" style="background:#fff7ed; color:#ea580c;">Shopee @KHO GIA DỤNG HCM</span></td>
              <td>Phiếu gửi hàng A6 (Chuẩn SPX)</td>
              <td><strong>2 đơn</strong></td>
              <td>Xprinter XP-420B (USB 1)</td>
              <td>09:30:15 19/11/2026</td>
              <td><span class="status-badge success">Hoàn thành</span></td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Đang gửi lệnh in lại...')">In lại</button>
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Tải PDF phiếu in')">Tải PDF</button>
              </td>
            </tr>
            <tr>
              <td><strong>#PRN-20261119-02</strong></td>
              <td><span class="status-badge" style="background:#000; color:#fff;">TikTok @HUY VÂN OFFICIAL</span></td>
              <td>Phiếu gửi TikTok Shop A6</td>
              <td><strong>2 đơn</strong></td>
              <td>Xprinter XP-420B (USB 1)</td>
              <td>09:32:44 19/11/2026</td>
              <td><span class="status-badge success">Hoàn thành</span></td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Đang gửi lệnh in lại...')">In lại</button>
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Tải PDF phiếu in')">Tải PDF</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
`;

// VIEW 5: Nhặt Hàng (Order Pick List)
views.viewPickList = `
  <!-- ============================================================
       VIEW: DANH SÁCH NHẶT HÀNG KHO
       ============================================================ -->
  <div class="view-panel" id="view-pick-list" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Phiếu Nhặt Hàng Gom Đơn Kho</h2>
        <p class="page-subtitle">Gom đơn hàng loạt theo SKU và vị trí kệ kho giúp nhân viên nhặt hàng nhanh gấp 3 lần</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Tải file phiếu nhặt hàng PDF...')">In Phiếu Nhặt</button>
        <button class="btn btn-primary" onclick="showToast('Tạo đợt gom nhặt hàng mới cho 4 đơn chờ')">Tạo Đợt Nhặt Mới</button>
      </div>
    </div>

    <div class="feature-tabs" style="margin-bottom:16px;">
      <button class="feature-tab-btn active">Đợt Nhặt Hôm Nay (4 đơn)</button>
      <button class="feature-tab-btn">Đã Hoàn Thành Nhặt (12 đợt)</button>
    </div>

    <div class="feature-card">
      <div class="table-wrap">
        <table class="custom-table">
          <thead>
            <tr>
              <th>Vị Trí Kệ</th>
              <th>Mã SKU</th>
              <th>Tên Sản Phẩm</th>
              <th>Phân Loại</th>
              <th>Cần Nhặt</th>
              <th>Đã Nhặt</th>
              <th>Tồn Kho Sau Nhặt</th>
              <th style="text-align:right;">Xác Nhận</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><span class="status-badge" style="background:#e0e7ff; color:#3730a3; font-weight:700;">KỆ A1-02</span></td>
              <td><strong>K259</strong></td>
              <td>Phích cắm chuyển đổi đa năng 3 chấu sang 2 chấu</td>
              <td>Trắng</td>
              <td><strong style="color:var(--danger); font-size:14px;">2 cái</strong></td>
              <td>2 cái</td>
              <td>48 cái</td>
              <td style="text-align:right;"><span class="status-badge success">✅ Đã gom đủ</span></td>
            </tr>
            <tr>
              <td><span class="status-badge" style="background:#e0e7ff; color:#3730a3; font-weight:700;">KỆ B2-05</span></td>
              <td><strong>K258</strong></td>
              <td>Bộ tua vít đa năng 24 đầu từ tính mini</td>
              <td>Hộp kim loại xám</td>
              <td><strong style="color:var(--danger); font-size:14px;">1 cái</strong></td>
              <td>1 cái</td>
              <td>23 cái</td>
              <td style="text-align:right;"><span class="status-badge success">✅ Đã gom đủ</span></td>
            </tr>
            <tr>
              <td><span class="status-badge" style="background:#e0e7ff; color:#3730a3; font-weight:700;">KỆ C1-01</span></td>
              <td><strong>H168</strong></td>
              <td>Kệ để đồ nhà tắm dán tường inox 304 chống rỉ</td>
              <td>Inox bạc</td>
              <td><strong style="color:var(--danger); font-size:14px;">1 cái</strong></td>
              <td>1 cái</td>
              <td>12 cái</td>
              <td style="text-align:right;"><span class="status-badge success">✅ Đã gom đủ</span></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
`;

// VIEW 6: Phiếu Giao / Nhận (Delivery & Handover Bills)
views.viewDeliveryBills = `
  <!-- ============================================================
       VIEW: PHIẾU GIAO / NHẬN ĐƠN VỊ VẬN CHUYỂN
       ============================================================ -->
  <div class="view-panel" id="view-delivery-bills" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Biên Bản Bàn Giao Hàng Cho ĐVVC</h2>
        <p class="page-subtitle">Xuất biên bản bàn giao có chữ ký tài xế shipper đối soát thất lạc hàng hóa</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('In biên bản bàn giao ra máy in...')">🖨️ In Biên Bản</button>
        <button class="btn btn-primary" onclick="showToast('Tạo biên bản bàn giao ca chiều...')">+ Tạo Biên Bản Mới</button>
      </div>
    </div>

    <div class="feature-card">
      <div class="table-wrap">
        <table class="custom-table">
          <thead>
            <tr>
              <th>Mã Biên Bản</th>
              <th>Đơn Vị Vận Chuyển</th>
              <th>Số Kiện Bàn Giao</th>
              <th>Tài Xế Tiếp Nhận</th>
              <th>Số Điện Thoại</th>
              <th>Thời Gian Ký</th>
              <th>Trạng Thái</th>
              <th style="text-align:right;">Thao Tác</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong style="color:var(--primary);">#BB-20261119-SPX</strong></td>
              <td><span class="status-badge" style="background:#fff7ed; color:#ea580c; font-weight:700;">Shopee Xpress (SPX)</span></td>
              <td><strong>2 kiện</strong></td>
              <td>Nguyễn Văn Hùng</td>
              <td>0908.***.219</td>
              <td>10:15 19/11/2026</td>
              <td><span class="status-badge success">Đã ký nhận</span></td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Xem chi tiết biên bản')">Xem</button>
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('In biên bản bàn giao')">In</button>
              </td>
            </tr>
            <tr>
              <td><strong style="color:var(--primary);">#BB-20261119-JNT</strong></td>
              <td><span class="status-badge" style="background:#fee2e2; color:#ef4444; font-weight:700;">J&T Express (TikTok)</span></td>
              <td><strong>2 kiện</strong></td>
              <td>Trần Minh Tuấn</td>
              <td>0933.***.882</td>
              <td>10:45 19/11/2026</td>
              <td><span class="status-badge success">Đã ký nhận</span></td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Xem chi tiết biên bản')">Xem</button>
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('In biên bản bàn giao')">In</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
`;

// VIEW 7: Đơn Hàng POS Danh Sách
views.viewPosList = `
  <!-- ============================================================
       VIEW: QUẢN LÝ ĐƠN HÀNG POS
       ============================================================ -->
  <div class="view-panel" id="view-pos-list" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Quản Lý Đơn Hàng POS Bán Tại Cửa Hàng</h2>
        <p class="page-subtitle">Bán hàng trực tiếp tại quầy, quản lý ca thu ngân, đồng bộ trừ kho tức thì với các sàn TMĐT</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Báo cáo doanh số ca thu ngân')">Báo Cáo Sổ Quỹ</button>
        <button class="btn btn-primary" onclick="switchMainView('view-pos-create', 'Màn Hình Bán Hàng POS')">
          🛒 Mở Quầy Thu Ngân (POS)
        </button>
      </div>
    </div>

    <div class="feature-card">
      <div class="table-wrap">
        <table class="custom-table">
          <thead>
            <tr>
              <th>Mã Đơn POS</th>
              <th>Thu Ngân</th>
              <th>Khách Hàng</th>
              <th>Sản Phẩm</th>
              <th>Tổng Tiền</th>
              <th>Hình Thức</th>
              <th>Thời Gian</th>
              <th style="text-align:right;">Thao Tác</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>#POS-20261119-001</strong></td>
              <td>Huy Nghiêm</td>
              <td>Khách mua lẻ (Khách vãng lai)</td>
              <td>1x Bộ tua vít đa năng K258</td>
              <td><strong style="color:var(--success);">70.000 ₫</strong></td>
              <td><span class="status-badge info">Chuyển khoản QR</span></td>
              <td>08:45 19/11/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('In lại hoá đơn tính tiền')">In bill</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
`;

// VIEW 8: Tạo Đơn POS (POS Terminal)
views.viewPosCreate = `
  <!-- ============================================================
       VIEW: MÀN HÌNH BÁN HÀNG TẠI QUẦY (POS CASHIER)
       ============================================================ -->
  <div class="view-panel" id="view-pos-create" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Quầy Bán Hàng Nhanh (POS Cashier)</h2>
        <p class="page-subtitle">Quét mã vạch hoặc chọn nhanh sản phẩm - Trừ tồn kho đồng bộ tức thì</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="switchMainView('view-pos-list', 'Danh Sách Đơn POS')">Quay lại danh sách</button>
        <button class="btn btn-primary" onclick="completePosOrder()">⚡ Thanh Toán & In Bill</button>
      </div>
    </div>

    <div style="display:grid; grid-template-columns: 2fr 1fr; gap:16px;">
      <!-- LEFT: PRODUCT PICKER -->
      <div class="feature-card">
        <div style="display:flex; gap:10px; margin-bottom:12px;">
          <input type="text" class="search-input" id="pos-barcode-input" placeholder="🔍 Quét mã vạch hoặc gõ tên SKU (F2)..." style="flex:1;" onkeydown="if(event.key==='Enter') addPosSku(this.value)"/>
          <button class="btn btn-outline" onclick="addPosSku(document.getElementById('pos-barcode-input').value)">Thêm</button>
        </div>
        <div style="display:grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap:10px;" id="pos-quick-products">
          <div class="pos-item-chip" onclick="addPosItem('K259', 'Phích cắm chuyển đổi', 37400)" style="border:1px solid var(--border); padding:10px; border-radius:8px; cursor:pointer; background:#fff; text-align:center;">
            <div style="font-weight:700; color:var(--primary);">K259</div>
            <div style="font-size:11px; margin:4px 0;">Phích cắm điện</div>
            <div style="font-weight:700; color:#16a34a;">37.400 ₫</div>
          </div>
          <div class="pos-item-chip" onclick="addPosItem('K258', 'Bộ tua vít 24 chi tiết', 70000)" style="border:1px solid var(--border); padding:10px; border-radius:8px; cursor:pointer; background:#fff; text-align:center;">
            <div style="font-weight:700; color:var(--primary);">K258</div>
            <div style="font-size:11px; margin:4px 0;">Bộ tua vít đa năng</div>
            <div style="font-weight:700; color:#16a34a;">70.000 ₫</div>
          </div>
          <div class="pos-item-chip" onclick="addPosItem('H168', 'Kệ nhà tắm inox 304', 159000)" style="border:1px solid var(--border); padding:10px; border-radius:8px; cursor:pointer; background:#fff; text-align:center;">
            <div style="font-weight:700; color:var(--primary);">H168</div>
            <div style="font-size:11px; margin:4px 0;">Kệ dán tường inox</div>
            <div style="font-weight:700; color:#16a34a;">159.000 ₫</div>
          </div>
          <div class="pos-item-chip" onclick="addPosItem('H55', 'Dụng cụ gọt hoa quả', 90000)" style="border:1px solid var(--border); padding:10px; border-radius:8px; cursor:pointer; background:#fff; text-align:center;">
            <div style="font-weight:700; color:var(--primary);">H55</div>
            <div style="font-size:11px; margin:4px 0;">Dao nạo đa năng</div>
            <div style="font-weight:700; color:#16a34a;">90.000 ₫</div>
          </div>
        </div>
      </div>

      <!-- RIGHT: CART SUMMARY -->
      <div class="feature-card" style="background:#fff;">
        <h3 style="font-size:14px; margin-bottom:12px; font-weight:700;">Hóa Đơn Bán Lẻ</h3>
        <div id="pos-cart-items" style="max-height:220px; overflow-y:auto; border-bottom:1px solid var(--border-light); margin-bottom:12px; padding-bottom:8px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; font-size:12px;">
            <div>
              <div style="font-weight:600;">K259 - Phích cắm điện</div>
              <div style="color:#64748b;">1 x 37.400 ₫</div>
            </div>
            <strong>37.400 ₫</strong>
          </div>
        </div>
        <div style="display:flex; justify-content:space-between; margin-bottom:6px; font-size:12px;">
          <span>Tiền hàng:</span>
          <span id="pos-subtotal" style="font-weight:600;">37.400 ₫</span>
        </div>
        <div style="display:flex; justify-content:space-between; margin-bottom:6px; font-size:12px;">
          <span>Chiết khấu:</span>
          <span>0 ₫</span>
        </div>
        <div style="display:flex; justify-content:space-between; margin-bottom:12px; font-size:15px; font-weight:800; color:var(--primary);">
          <span>TỔNG CỘNG:</span>
          <span id="pos-total">37.400 ₫</span>
        </div>
        <div style="display:flex; gap:8px;">
          <button class="btn btn-outline" style="flex:1;" onclick="showToast('Chọn tiền mặt')">💵 Tiền Mặt</button>
          <button class="btn btn-primary" style="flex:1;" onclick="showToast('Tạo mã VietQR chuyển khoản')">📱 Quét QR</button>
        </div>
      </div>
    </div>
  </div>
`;

// VIEW 9: Cảnh Báo Hết Hàng (Stock Warning)
views.viewStockWarning = `
  <!-- ============================================================
       VIEW: CẢNH BÁO HẾT HÀNG KHO
       ============================================================ -->
  <div class="view-panel" id="view-stock-warning" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Cảnh Báo Hết Hàng & Dự Báo Đứt Tồn (121 SKU)</h2>
        <p class="page-subtitle">Thuật toán AI phân tích tốc độ bán trung bình ngày để nhắc bạn nhập hàng kịp thời trước khi hết hàng</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Xuất danh sách SKU cần nhập ra Excel')">Xuất File Excel</button>
        <button class="btn btn-primary" onclick="switchMainView('view-import-orders', 'Tạo Đơn Nhập Kho Mới')">
          + Tạo Đơn Nhập Hàng Ngay
        </button>
      </div>
    </div>

    <div class="feature-card">
      <div class="table-wrap">
        <table class="custom-table">
          <thead>
            <tr>
              <th>Mã SKU</th>
              <th>Tên Sản Phẩm</th>
              <th>Tồn Kho Hiện Tại</th>
              <th>Định Mức Tối Thiểu</th>
              <th>Tốc Độ Bán / Ngày</th>
              <th>Dự Báo Còn Bán Được</th>
              <th>Đề Xuất Nhập</th>
              <th style="text-align:right;">Thao Tác</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>K259</strong></td>
              <td>Phích cắm chuyển đổi đa năng 3 chấu sang 2 chấu</td>
              <td><strong style="color:var(--danger);">6 cái</strong></td>
              <td>50 cái</td>
              <td>4 cái/ngày</td>
              <td><span class="status-badge danger">Chỉ còn 1.5 ngày</span></td>
              <td><strong style="color:var(--primary);">+100 cái</strong></td>
              <td style="text-align:right;">
                <button class="btn btn-primary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Thêm K259 vào phiếu nhập')">Đặt hàng</button>
              </td>
            </tr>
            <tr>
              <td><strong>H168</strong></td>
              <td>Kệ để đồ nhà tắm dán tường inox 304 chống rỉ</td>
              <td><strong style="color:var(--warning);">12 cái</strong></td>
              <td>30 cái</td>
              <td>3 cái/ngày</td>
              <td><span class="status-badge warning">Còn 4 ngày</span></td>
              <td><strong style="color:var(--primary);">+50 cái</strong></td>
              <td style="text-align:right;">
                <button class="btn btn-primary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Thêm H168 vào phiếu nhập')">Đặt hàng</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
`;

// VIEW 10: Nhập Hàng (Import Orders)
views.viewImportOrders = `
  <!-- ============================================================
       VIEW: QUẢN LÝ NHẬP HÀNG KHO
       ============================================================ -->
  <div class="view-panel" id="view-import-orders" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Quản Lý Đơn Đặt & Nhập Hàng Kho</h2>
        <p class="page-subtitle">Theo dõi công nợ nhà cung cấp, kiểm tra hàng về kho và cập nhật giá vốn tồn kho</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Danh sách nhà cung cấp')">Nhà Cung Cấp</button>
        <button class="btn btn-primary" onclick="showToast('Mở form tạo phiếu nhập kho mới...')">+ Tạo Phiếu Nhập Hàng</button>
      </div>
    </div>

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
              <th>Đã Thanh Toán</th>
              <th>Trạng Thái</th>
              <th style="text-align:right;">Thao Tác</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong style="color:var(--primary);">#PO-20261115-01</strong></td>
              <td>Xưởng Gia Dụng Tân Bình</td>
              <td>KHO GIA DỤNG HCM</td>
              <td>4 mặt hàng (200 cái)</td>
              <td><strong>12.500.000 ₫</strong></td>
              <td>12.500.000 ₫</td>
              <td><span class="status-badge success">Đã nhập kho</span></td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('In phiếu nhập kho')">In phiếu</button>
              </td>
            </tr>
            <tr>
              <td><strong style="color:var(--primary);">#PO-20261118-02</strong></td>
              <td>Tổng Kho Sỉ Điện Gia Dụng Chợ Lớn</td>
              <td>KHO GIA DỤNG HCM</td>
              <td>2 mặt hàng (150 cái)</td>
              <td><strong>6.800.000 ₫</strong></td>
              <td>3.000.000 ₫ (Còn nợ)</td>
              <td><span class="status-badge warning">Đang vận chuyển về</span></td>
              <td style="text-align:right;">
                <button class="btn btn-primary" style="padding:4px 8px; font-size:11px;" onclick="showToast('Xác nhận nhập kho')">Nhập kho</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
`;

// VIEW 11: Khách Hàng (Customer List)
views.viewCustomerList = `
  <!-- ============================================================
       VIEW: QUẢN LÝ KHÁCH HÀNG CRM
       ============================================================ -->
  <div class="view-panel" id="view-customer-list" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Khách Hàng Đa Kênh (1,280 Khách)</h2>
        <p class="page-subtitle">Lưu trữ thông tin khách hàng từ Shopee, TikTok, Lazada & POS, phân hạng thành viên và chăm sóc tự động</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Xuất danh sách khách hàng gửi SMS/Zalo...')">Chiến dịch CSKH</button>
        <button class="btn btn-primary" onclick="showToast('Thêm khách hàng thủ công')">+ Thêm Khách Hàng</button>
      </div>
    </div>

    <div class="feature-card">
      <div class="table-wrap">
        <table class="custom-table">
          <thead>
            <tr>
              <th>Khách Hàng</th>
              <th>Số Điện Thoại</th>
              <th>Địa Chỉ Giao</th>
              <th>Tổng Đơn Mua</th>
              <th>Tổng Chi Tiêu (LTV)</th>
              <th>Phân Hạng</th>
              <th>Đơn Gần Nhất</th>
              <th style="text-align:right;">Hành Động</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <div style="font-weight:700;">Nguyễn Văn An</div>
                <div style="font-size:11px; color:#64748b;">Shopee: @nguyenvanan_99</div>
              </td>
              <td>0912.***.345</td>
              <td>Quận Bình Thạnh, TP. Hồ Chí Minh</td>
              <td><strong>5 đơn</strong></td>
              <td><strong style="color:var(--success);">1.450.000 ₫</strong></td>
              <td><span class="status-badge" style="background:#fef3c7; color:#b45309; font-weight:700;">🥇 Khách Vàng</span></td>
              <td>19/11/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Xem hồ sơ chi tiết khách hàng')">Hồ sơ</button>
              </td>
            </tr>
            <tr>
              <td>
                <div style="font-weight:700;">Trần Thị Mai</div>
                <div style="font-size:11px; color:#64748b;">TikTok: @maitran.decor</div>
              </td>
              <td>0988.***.776</td>
              <td>Quận Cầu Giấy, Hà Nội</td>
              <td><strong>2 đơn</strong></td>
              <td><strong style="color:var(--success);">380.000 ₫</strong></td>
              <td><span class="status-badge info">🥈 Khách Thân Thiết</span></td>
              <td>19/11/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Xem hồ sơ chi tiết khách hàng')">Hồ sơ</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
`;

// VIEW 12: Quay Video Đóng Hàng (Recorder)
views.viewRecorder = `
  <!-- ============================================================
       VIEW: QUAY VIDEO CAMERA ĐÓNG HÀNG
       ============================================================ -->
  <div class="view-panel" id="view-recorder" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Quay Video & Lưu Trữ Bằng Chứng Đóng Hàng</h2>
        <p class="page-subtitle">Tự động quay video khi quét mã vận đơn, lưu video lên đám mây làm bằng chứng khiếu nại chống tráo hàng / hàng hoàn rỗng</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Mở danh sách video đã quay trong ngày')">Thư Viện Video (48)</button>
        <button class="btn btn-primary" onclick="toggleSimCam()">🔴 Bắt Đầu Ghi Hình</button>
      </div>
    </div>

    <div style="display:grid; grid-template-columns: 2fr 1fr; gap:16px;">
      <!-- CAMERA PREVIEW -->
      <div class="feature-card" style="background:#000; color:#fff; border-radius:12px; min-height:360px; display:flex; flex-direction:column; justify-content:space-between; padding:20px; position:relative; overflow:hidden;">
        <div style="display:flex; justify-content:space-between; z-index:2;">
          <div style="display:flex; align-items:center; gap:8px;">
            <span style="display:inline-block; width:12px; height:12px; border-radius:50%; background:#ef4444; animation:pulse 1.5s infinite;" id="cam-rec-dot"></span>
            <span style="font-weight:700; font-size:12px; letter-spacing:1px;" id="cam-rec-label">CAMERA LIVE 1080P</span>
          </div>
          <div style="font-size:12px; color:#cbd5e1;" id="cam-timer">00:00:15</div>
        </div>

        <!-- WATERMARK OVERLAY -->
        <div style="text-align:center; z-index:2; margin:auto;">
          <div style="background:rgba(0,0,0,0.6); padding:10px 20px; border-radius:8px; border:1px solid rgba(255,255,255,0.2); display:inline-block;">
            <div style="font-size:11px; color:#38bdf8;">ĐƠN HÀNG ĐANG ĐÓNG GÓI</div>
            <div style="font-size:20px; font-weight:800; color:#fff;" id="cam-order-code">SPX029918291VN</div>
            <div style="font-size:11px; color:#94a3b8;">Shop: @KHO GIA DỤNG HCM • 19/11/2026</div>
          </div>
        </div>

        <div style="display:flex; justify-content:space-between; z-index:2;">
          <span style="font-size:11px; color:#94a3b8;">Thiết bị: Logitech Brio 4K / USB Webcam</span>
          <span style="font-size:11px; color:#22c55e;">FPS: 60 • Bitrate: 4.2 Mbps</span>
        </div>
      </div>

      <!-- CAMERA SETTINGS & LOG -->
      <div class="feature-card">
        <h3 style="font-size:14px; font-weight:700; margin-bottom:12px;">Cấu Hình Tự Động Ghi</h3>
        <div style="display:flex; flex-direction:column; gap:10px; font-size:12px;">
          <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
            <input type="checkbox" checked/>
            <span>Tự động quay khi quét mã đơn</span>
          </label>
          <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
            <input type="checkbox" checked/>
            <span>Tự dừng & lưu khi quét đơn tiếp theo</span>
          </label>
          <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
            <input type="checkbox" checked/>
            <span>Đóng dấu Watermark ngày giờ & mã đơn</span>
          </label>
          <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
            <input type="checkbox" checked/>
            <span>Lưu trữ Cloud dự phòng 30 ngày</span>
          </label>
        </div>
        <div style="margin-top:20px; padding-top:12px; border-top:1px solid var(--border-light);">
          <div style="font-weight:600; margin-bottom:8px; font-size:12px;">Video vừa hoàn thành:</div>
          <div style="font-size:11px; color:#64748b; margin-bottom:4px;">📹 SPX029918291VN_1010.mp4 (4.2 MB)</div>
          <div style="font-size:11px; color:#64748b;">📹 JNT8827104921_0955.mp4 (3.8 MB)</div>
        </div>
      </div>
    </div>
  </div>
`;

// VIEW 13: Nhân Sự (Organization & Members)
views.viewOrganizationMembers = `
  <!-- ============================================================
       VIEW: QUẢN LÝ NHÂN SỰ & PHÂN QUYỀN
       ============================================================ -->
  <div class="view-panel" id="view-organization-members" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Nhân Sự & Phân Quyền Tài Khoản</h2>
        <p class="page-subtitle">Quản lý các thành viên trong gian hàng, phân quyền chi tiết (Kho, Thu ngân, Vận đơn, Kế toán) và nhật ký thao tác</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Xem nhật ký hoạt động audit log')">Nhật Ký Thao Tác</button>
        <button class="btn btn-primary" onclick="showToast('Thêm nhân viên mới vào shop')">+ Mời Thành Viên Mới</button>
      </div>
    </div>

    <div class="feature-card">
      <div class="table-wrap">
        <table class="custom-table">
          <thead>
            <tr>
              <th>Nhân Viên</th>
              <th>Email Đăng Nhập</th>
              <th>Số Điện Thoại</th>
              <th>Vai Trò (Role)</th>
              <th>Phạm Vi Phụ Trách</th>
              <th>Trạng Thái</th>
              <th>Ngày Tham Gia</th>
              <th style="text-align:right;">Thao Tác</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <div style="font-weight:700;">Nghiêm Chí Huy</div>
                <div style="font-size:11px; color:#64748b;">@SHOP HUY VÂN</div>
              </td>
              <td>nghiemchihuy@gmail.com</td>
              <td>0988.***.999</td>
              <td><span class="status-badge" style="background:#fee2e2; color:#ef4444; font-weight:700;">👑 Chủ Sở Hữu (Admin)</span></td>
              <td>Toàn bộ hệ thống</td>
              <td><span class="status-badge success">Đang hoạt động</span></td>
              <td>01/01/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" disabled>Chính bạn</button>
              </td>
            </tr>
            <tr>
              <td>
                <div style="font-weight:700;">Nguyễn Thị Lan</div>
                <div style="font-size:11px; color:#64748b;">Quản lý kho hàng</div>
              </td>
              <td>lan.nguyen@khoomihub.vn</td>
              <td>0914.***.112</td>
              <td><span class="status-badge info">📦 Quản Lý Kho & Đóng Gói</span></td>
              <td>Kho HCM, Quét mã, Đóng gói</td>
              <td><span class="status-badge success">Đang hoạt động</span></td>
              <td>15/03/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Chỉnh sửa quyền nhân viên')">Phân quyền</button>
              </td>
            </tr>
            <tr>
              <td>
                <div style="font-weight:700;">Trần Văn Nam</div>
                <div style="font-size:11px; color:#64748b;">Nhân viên đóng hàng</div>
              </td>
              <td>nam.tran@khoomihub.vn</td>
              <td>0977.***.431</td>
              <td><span class="status-badge" style="background:#f1f5f9; color:#475569;">🏷️ Đóng Gói & Quét Mã</span></td>
              <td>Chỉ quét mã đóng gói & in bill</td>
              <td><span class="status-badge success">Đang hoạt động</span></td>
              <td>01/06/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Chỉnh sửa quyền nhân viên')">Phân quyền</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
`;

// Helper script extensions
const helperScripts = `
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
    let posCart = [
      { sku: 'K259', name: 'Phích cắm chuyển đổi', price: 37400, qty: 1 }
    ];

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
      let sum = 0;
      posCart.forEach((item, idx) => {
        sum += item.price * item.qty;
        const div = document.createElement('div');
        div.style = 'display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; font-size:12px;';
        div.innerHTML = \`
          <div>
            <div style="font-weight:600;">\${item.sku} - \${item.name}</div>
            <div style="color:#64748b;">\${item.qty} x \${item.price.toLocaleString('vi-VN')} ₫</div>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            <strong>\${(item.price * item.qty).toLocaleString('vi-VN')} ₫</strong>
            <button onclick="posCart.splice(\${idx},1); renderPosCart();" style="border:none; background:transparent; color:#ef4444; cursor:pointer;">✕</button>
          </div>
        \`;
        container.appendChild(div);
      });
      document.getElementById('pos-subtotal').innerText = sum.toLocaleString('vi-VN') + ' ₫';
      document.getElementById('pos-total').innerText = sum.toLocaleString('vi-VN') + ' ₫';
    }

    function completePosOrder() {
      showToast('✅ Đã thanh toán thành công đơn hàng POS! Đang in hoá đơn...');
      posCart = [];
      renderPosCart();
    }

    // SIMULATED CAMERA
    let isCamRecording = true;
    function toggleSimCam() {
      isCamRecording = !isCamRecording;
      const dot = document.getElementById('cam-rec-dot');
      const label = document.getElementById('cam-rec-label');
      if (isCamRecording) {
        dot.style.background = '#ef4444';
        label.innerText = 'CAMERA LIVE 1080P - RECORDING';
        showToast('🔴 Đang ghi hình video đóng gói');
      } else {
        dot.style.background = '#94a3b8';
        label.innerText = 'CAMERA TẠM DỪNG';
        showToast('⏹️ Đã dừng ghi hình và lưu video bằng chứng');
      }
    }
`;

export { views, helperScripts };
