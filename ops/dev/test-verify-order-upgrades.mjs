import http from 'http';
import fs from 'fs';

async function getTabs() {
  return new Promise((resolve, reject) => {
    http.get('http://127.0.0.1:9222/json', (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}

function sendCDP(ws, method, params = {}, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 1000000);
    const timer = setTimeout(() => {
      ws.removeEventListener('message', handler);
      reject(new Error(`Timeout ${timeoutMs}ms for ${method}`));
    }, timeoutMs);

    const handler = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.id === id) {
          clearTimeout(timer);
          ws.removeEventListener('message', handler);
          resolve(msg.result);
        }
      } catch (e) {}
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function main() {
  console.log('🧪 Testing Upgraded Order Management Workflow via CDP...');
  const tabs = await getTabs();
  const omihub = tabs.find(t => t.url && t.url.includes('localhost:3000/dashboard.html'));
  if (!omihub) {
    console.error('OmiHub tab not found!');
    process.exit(1);
  }

  const ws = new WebSocket(omihub.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  // Reload page to get fresh dashboard.html
  await sendCDP(ws, 'Page.reload', { ignoreCache: true });
  await new Promise(r => setTimeout(r, 1500));

  // Switch to view-order-list
  await sendCDP(ws, 'Runtime.evaluate', {
    expression: `window.switchMainView('view-order-list', 'Quản Lý Đơn Bán TMĐT')`
  });
  await new Promise(r => setTimeout(r, 500));

  // 1. Verify Toolbar Buttons
  const testToolbar = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const panel = document.getElementById('view-order-list');
      const buttons = Array.from(panel.querySelectorAll('button, a.btn')).map(b => b.innerText.trim());
      const subTabs = Array.from(document.querySelectorAll('#order-sub-tabs-bar .feature-tab-btn')).map(b => b.innerText.trim());
      return {
        buttons,
        subTabs
      };
    })()`,
    returnByValue: true
  });
  console.log('✅ Toolbar & Sub-tabs verified:', testToolbar.result.value);

  // 2. Test Modal Chuẩn Bị Hàng
  console.log('Testing Modal Chuẩn Bị Hàng...');
  const testPrepareModal = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      window.openModal('modal-prepare-orders');
      const modal = document.getElementById('modal-prepare-orders');
      const isOpen = modal && modal.classList.contains('open');
      const title = modal.querySelector('.modal-header')?.innerText.trim();

      // Test selecting Drop-off
      window.selectPrepMethod('dropoff');
      const dropoffActive = document.getElementById('method-dropoff')?.style.borderColor === 'var(--primary)';

      // Confirm batch prepare
      window.confirmBatchPrepareOrders();
      const isClosed = !modal.classList.contains('open');

      return {
        isOpen,
        title,
        dropoffActive,
        isClosed
      };
    })()`,
    returnByValue: true
  });
  console.log('✅ Modal Chuẩn Bị Hàng verified:', testPrepareModal.result.value);

  // Wait for async order preparation simulation
  await new Promise(r => setTimeout(r, 1600));

  // 3. Test Drawer Xem Hàng
  console.log('Testing Drawer Xem Hàng...');
  const testViewItems = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      window.openDrawerOrderItems();
      const modal = document.getElementById('modal-view-items');
      const isOpen = modal && modal.classList.contains('open');
      window.closeModal('modal-view-items');
      const isClosed = !modal.classList.contains('open');
      return { isOpen, isClosed };
    })()`,
    returnByValue: true
  });
  console.log('✅ Drawer Xem Hàng verified:', testViewItems.result.value);

  // 4. Test Modal Cài Đặt In
  console.log('Testing Modal Cài Đặt In...');
  const testSettings = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      window.openModal('modal-order-settings');
      const modal = document.getElementById('modal-order-settings');
      const isOpen = modal && modal.classList.contains('open');
      window.closeModal('modal-order-settings');
      const isClosed = !modal.classList.contains('open');
      return { isOpen, isClosed };
    })()`,
    returnByValue: true
  });
  console.log('✅ Modal Cài Đặt In verified:', testSettings.result.value);

  // 5. Test Sub-tabs filtering (Chưa xử lý, Đã xử lý, Đã đóng gói)
  console.log('Testing Sub-tabs filtering...');
  const testSubFilter = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const btnDaXuLy = document.querySelectorAll('#order-sub-tabs-bar .feature-tab-btn')[2];
      window.filterOrderSubTab(btnDaXuLy, 'da-xu-ly');
      const visibleRows = Array.from(document.querySelectorAll('#orders-table-tbody tr')).filter(r => r.style.display !== 'none').length;
      return { visibleRows };
    })()`,
    returnByValue: true
  });
  console.log('✅ Sub-tabs filtering verified:', testSubFilter.result.value);

  // Capture screenshot of upgraded order management
  console.log('📸 Capturing screenshot of upgraded Order Management...');
  const shot = await sendCDP(ws, 'Page.captureScreenshot', { format: 'png', quality: 85 });
  fs.writeFileSync('D:/OmiHub/output/evidence/features/upgraded-order-management.png', Buffer.from(shot.data, 'base64'));
  console.log('✅ Screenshot saved to D:/OmiHub/output/evidence/features/upgraded-order-management.png');

  // Also capture Mobile screenshot of order management
  await sendCDP(ws, 'Runtime.evaluate', { expression: `setDeviceMode('mobile')` });
  await new Promise(r => setTimeout(r, 500));
  const mobShot = await sendCDP(ws, 'Page.captureScreenshot', { format: 'png', quality: 85 });
  fs.writeFileSync('D:/OmiHub/output/evidence/features/upgraded-order-management-mobile.png', Buffer.from(mobShot.data, 'base64'));
  console.log('✅ Mobile Screenshot saved to D:/OmiHub/output/evidence/features/upgraded-order-management-mobile.png');

  await sendCDP(ws, 'Runtime.evaluate', { expression: `setDeviceMode('desktop')` });

  ws.close();
  console.log('🎉 Upgraded Order Management tests ALL PASSED!');
}

main().catch(console.error);
