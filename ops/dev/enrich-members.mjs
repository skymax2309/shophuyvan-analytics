import fs from 'fs';

let html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

const oldMembersStart = `<div class="view-panel" id="view-organization-members" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Nhân Sự & Phân Quyền Tài Khoản</h2>
        <p class="page-subtitle">Quản lý các thành viên trong gian hàng, phân quyền chi tiết (Kho, Thu ngân, Vận đơn, Kế toán) và nhật ký thao tác</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Xem nhật ký hoạt động audit log')">Nhật Ký Thao Tác</button>
        <button class="btn btn-primary" onclick="showToast('Thêm nhân viên mới vào shop')">+ Mời Thành Viên Mới</button>
      </div>
    </div>`;

const newMembersStart = `<div class="view-panel" id="view-organization-members" style="display:none;">
    <div class="page-header-row">
      <div>
        <h2 class="page-title">Nhân Sự & Phân Quyền Tài Khoản</h2>
        <p class="page-subtitle">Quản lý các thành viên trong gian hàng, phân quyền chi tiết (Kho, Thu ngân, Vận đơn, Kế toán) và nhật ký thao tác</p>
      </div>
      <div class="header-action-btns">
        <button class="btn btn-outline" onclick="showToast('Xem nhật ký hoạt động audit log (182 thao tác hôm nay)...')">📋 Nhật Ký Thao Tác</button>
        <button class="btn btn-primary" onclick="showToast('Mở form mời nhân viên mới vào tổ chức...')">+ Mời Thành Viên Mới</button>
      </div>
    </div>

    <!-- 4 KPI CARDS -->
    <div class="kpi-grid" style="margin-bottom:16px;">
      <div class="kpi-card">
        <div class="kpi-icon-wrap blue">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Tổng nhân sự tổ chức</div>
          <div class="kpi-value blue">4 nhân sự</div>
          <div style="font-size:11px; color:#10B981; font-weight:600; margin-top:2px;">Tất cả đều hoạt động</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap green">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Đang online làm việc</div>
          <div class="kpi-value green">3 người</div>
          <div style="font-size:11px; color:#10B981; font-weight:600; margin-top:2px;">Ca làm việc sáng: 08:00 - 17:30</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap yellow">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Vai trò bảo mật (RBAC)</div>
          <div class="kpi-value yellow">4 vai trò</div>
          <div style="font-size:11px; color:#64748B; margin-top:2px;">Admin, Thủ kho, Thu ngân, Đóng gói</div>
        </div>
      </div>

      <div class="kpi-card">
        <div class="kpi-icon-wrap blue">
          <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
        </div>
        <div class="kpi-content">
          <div class="kpi-label">Nhật ký audit log hôm nay</div>
          <div class="kpi-value blue">182 lượt</div>
          <div style="font-size:11px; color:#10B981; font-weight:600; margin-top:2px;">Không có cảnh báo bất thường</div>
        </div>
      </div>
    </div>`;

const namRowEnd = `<td>01/06/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Chỉnh sửa quyền nhân viên')">Phân quyền</button>
              </td>
            </tr>`;

const maiRow = `<td>01/06/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Chỉnh sửa quyền nhân viên')">Phân quyền</button>
              </td>
            </tr>
            <tr>
              <td>
                <div style="font-weight:700;">Lê Thị Mai</div>
                <div style="font-size:11px; color:#64748b;">Thu ngân cửa hàng</div>
              </td>
              <td>mai.le@khoomihub.vn</td>
              <td>0933.***.888</td>
              <td><span class="status-badge" style="background:#e0f2fe; color:#0369a1;">🛒 Thu Ngân POS & Bán Lẻ</span></td>
              <td>Quầy bán lẻ, thu tiền, xuất hóa đơn K80</td>
              <td><span class="status-badge success">Đang hoạt động</span></td>
              <td>01/08/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Chỉnh sửa quyền nhân viên Lê Thị Mai')">Phân quyền</button>
              </td>
            </tr>`;

if (html.includes(oldMembersStart)) {
  html = html.replace(oldMembersStart, newMembersStart);
  console.log('Added KPI cards to view-organization-members');
}

if (html.includes(namRowEnd)) {
  html = html.replace(namRowEnd, maiRow);
  console.log('Added 4th employee row to view-organization-members');
}

fs.writeFileSync('D:/OmiHub/dashboard.html', html, 'utf8');
console.log('Done updating members!');
