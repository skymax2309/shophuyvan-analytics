// ops/dev/assemble-final-app.mjs
// Assembles all modular views into dashboard.html
import fs from 'fs';
import path from 'path';
import { views, helperScripts } from './generate-full-omihub-erp.mjs';

console.log('⚡ Assembling complete ERP application with all 20 views...');

let html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

// 1. Update Sidebar Links to activate dedicated views
const sidebarReplacements = [
  {
    from: `<a class="submenu-item" href="#order-return" onclick="switchMainView('view-order-list', 'Quản Lý Trả Hàng', this)">Quản lý trả hàng</a>`,
    to: `<a class="submenu-item" id="nav-order-return" href="#order-return" onclick="switchMainView('view-order-return', 'Quản Lý Trả Hàng', this)">Quản lý trả hàng</a>`
  },
  {
    from: `<a class="submenu-item" href="#print-tasks" onclick="showToast('Mở lịch sử in đơn hàng')">Lịch sử in đơn</a>`,
    to: `<a class="submenu-item" id="nav-print-tasks" href="#print-tasks" onclick="switchMainView('view-print-tasks', 'Lịch Sử In Đơn', this)">Lịch sử in đơn</a>`
  },
  {
    from: `<a class="submenu-item" href="#pick-list" onclick="showToast('Mở danh sách nhặt hàng')">Nhặt hàng</a>`,
    to: `<a class="submenu-item" id="nav-pick-list" href="#pick-list" onclick="switchMainView('view-pick-list', 'Nhặt Hàng Kho', this)">Nhặt hàng</a>`
  },
  {
    from: `<a class="submenu-item" href="#delivery-bills" onclick="showToast('Mở phiếu giao nhận')">Phiếu giao / nhận</a>`,
    to: `<a class="submenu-item" id="nav-delivery-bills" href="#delivery-bills" onclick="switchMainView('view-delivery-bills', 'Phiếu Giao / Nhận', this)">Phiếu giao / nhận</a>`
  },
  {
    from: `<a class="submenu-item" href="#pos-list" onclick="showToast('Mở danh sách đơn POS')">Danh sách đơn POS</a>`,
    to: `<a class="submenu-item" id="nav-pos-list" href="#pos-list" onclick="switchMainView('view-pos-list', 'Đơn Hàng POS', this)">Danh sách đơn POS</a>`
  },
  {
    from: `<a class="submenu-item" href="#pos-create" onclick="showToast('Mở tạo đơn POS tại quầy')">Bán hàng tại quầy</a>`,
    to: `<a class="submenu-item" id="nav-pos-create" href="#pos-create" onclick="switchMainView('view-pos-create', 'Màn Hình Bán Hàng POS', this)">Bán hàng tại quầy</a>`
  },
  {
    from: `<a class="submenu-item" href="#pos-ship" onclick="showToast('Mở tạo đơn POS gọi ship')">Tạo đơn gọi ship</a>`,
    to: `<a class="submenu-item" id="nav-pos-ship" href="#pos-ship" onclick="switchMainView('view-pos-create', 'Tạo Đơn POS Gọi Ship', this)">Tạo đơn gọi ship</a>`
  },
  {
    from: `<a class="menu-item" href="#customers" onclick="showToast('Mở danh sách khách hàng đa kênh')">`,
    to: `<a class="menu-item" id="nav-customer-list" href="#customers" onclick="switchMainView('view-customer-list', 'Quản Lý Khách Hàng', this)">`
  },
  {
    from: `<a class="menu-item" href="#video" onclick="showToast('Khởi động camera quay video đóng gói')">`,
    to: `<a class="menu-item" id="nav-recorder" href="#video" onclick="switchMainView('view-recorder', 'Quay Video Đóng Hàng', this)">`
  },
  {
    from: `<a class="menu-item" href="#staff" onclick="showToast('Mở quản lý thành viên & phân quyền')">`,
    to: `<a class="menu-item" id="nav-organization-members" href="#staff" onclick="switchMainView('view-organization-members', 'Nhân Sự & Phân Quyền', this)">`
  }
];

for (const rep of sidebarReplacements) {
  if (html.includes(rep.from)) {
    html = html.replace(rep.from, rep.to);
    console.log(`✅ Updated sidebar link: ${rep.from.slice(0, 30)}...`);
  } else {
    console.warn(`⚠️ Warning: could not find sidebar link: ${rep.from}`);
  }
}

// Also in Product menu submenu, let's add links to Stock Warning & Import Orders if not present
const productMenuOld = `<!-- 9. Sản Phẩm Kho -->
          <div class="menu-group">
            <a class="menu-item" id="nav-product-list" href="#products" onclick="switchMainView('view-product-list', 'Quản Lý Sản Phẩm Kho', this)">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/></svg>
                </span>
                <span class="menu-title">Sản Phẩm Kho</span>
              </div>
            </a>
          </div>`;

const productMenuNew = `<!-- 9. Sản Phẩm Kho -->
          <div class="menu-group">
            <div class="menu-item" onclick="toggleMenuGroup(this)">
              <div class="menu-item-left">
                <span class="menu-icon">
                  <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/></svg>
                </span>
                <span class="menu-title">Sản Phẩm Kho</span>
              </div>
              <span class="menu-chevron">▼</span>
            </div>
            <div class="submenu">
              <a class="submenu-item" id="nav-product-list" href="#products" onclick="switchMainView('view-product-list', 'Tất Cả Sản Phẩm Kho', this)">Tất cả sản phẩm (482)</a>
              <a class="submenu-item" id="nav-stock-warning" href="#stock-warning" onclick="switchMainView('view-stock-warning', 'Cảnh Báo Hết Hàng', this)">Cảnh báo hết hàng (121)</a>
              <a class="submenu-item" id="nav-import-orders" href="#import-orders" onclick="switchMainView('view-import-orders', 'Quản Lý Nhập Hàng', this)">Nhập hàng kho</a>
            </div>
          </div>`;

if (html.includes(productMenuOld)) {
  html = html.replace(productMenuOld, productMenuNew);
  console.log('✅ Expanded Sản Phẩm Kho menu group with sub-items!');
}

// 2. Append all new view panels into the HTML right before the modals or at the end of .dashboard-body
const allNewViews = [
  views.viewOrderReturn,
  views.viewPrintTasks,
  views.viewPickList,
  views.viewDeliveryBills,
  views.viewPosList,
  views.viewPosCreate,
  views.viewStockWarning,
  views.viewImportOrders,
  views.viewCustomerList,
  views.viewRecorder,
  views.viewOrganizationMembers
].join('\n\n');

// Find insertion point before closing of dashboard-body
const dashboardBodyEnd = `</div><!-- /dashboard-body -->`;
if (html.includes(dashboardBodyEnd)) {
  html = html.replace(dashboardBodyEnd, `\n${allNewViews}\n        </div><!-- /dashboard-body -->`);
  console.log('✅ Inserted all 11 new feature views into dashboard-body!');
} else {
  console.warn('⚠️ Could not find dashboardBodyEnd insertion marker!');
}

// 3. Insert helper scripts before </script>
const scriptEnd = `  </script>\n</body>`;
if (html.includes(scriptEnd)) {
  html = html.replace(scriptEnd, `\n${helperScripts}\n  </script>\n</body>`);
  console.log('✅ Injected helper interactive scripts!');
}

// 4. Update view switcher logic to support all 20 views
const switchViewOld = `function switchMainView(viewId, viewTitle, navElement) {`;
const switchViewPatch = `function switchMainView(viewId, viewTitle, navElement) {
      // Hide all panels
      document.querySelectorAll('.view-panel').forEach(p => p.style.display = 'none');
      
      const target = document.getElementById(viewId);
      if (target) {
        target.style.display = 'block';
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }

      // Update active nav state
      document.querySelectorAll('.menu-item, .submenu-item').forEach(el => el.classList.remove('active'));
      if (navElement) {
        navElement.classList.add('active');
      }

      showToast('Đang mở: ' + (viewTitle || viewId));
      return false;
    }
    window.switchMainView = switchMainView;
    function _dummy_switch_`;

html = html.replace(switchViewOld, switchViewPatch);

// Save final HTML
fs.writeFileSync('D:/OmiHub/dashboard.html', html, 'utf8');
console.log('🎉 Successfully assembled 100% complete ERP SPA at D:/OmiHub/dashboard.html!');
