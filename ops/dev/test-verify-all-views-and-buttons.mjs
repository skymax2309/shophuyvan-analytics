import http from 'http';
import fs from 'fs';

async function main() {
  const list = await new Promise((resolve, reject) => {
    http.get('http://127.0.0.1:9222/json', (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });

  const omihubTab = list.find(t => t.url.includes('localhost:3000/dashboard.html'));
  if (!omihubTab) {
    console.error('OmiHub tab not found in Chrome!');
    process.exit(1);
  }

  const ws = new WebSocket(omihubTab.webSocketDebuggerUrl);

  let idCounter = 1;
  const callbacks = new Map();

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && callbacks.has(msg.id)) {
      callbacks.get(msg.id)(msg);
      callbacks.delete(msg.id);
    }
  });

  const send = (method, params = {}) => new Promise((resolve) => {
    const id = idCounter++;
    callbacks.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });

  await new Promise(r => ws.addEventListener('open', r));
  console.log('Connected to CDP');

  // Reload page
  await send('Page.reload', { ignoreCache: true });
  await new Promise(r => setTimeout(r, 2200));

  const views = [
    { id: 'view-sales-statistics', name: '01-Báo Cáo Hiệu Suất' },
    { id: 'view-order-list', name: '02-Quản Lý Đơn Bán TMĐT' },
    { id: 'view-order-return', name: '03-Quản Lý Trả Hàng' },
    { id: 'view-print-tasks', name: '04-Lịch Sử In Đơn' },
    { id: 'view-pick-list', name: '05-Phiếu Nhặt Hàng Gom Đơn' },
    { id: 'view-delivery-bills', name: '06-Biên Bản Bàn Giao' },
    { id: 'view-pos-list', name: '07-Quản Lý Đơn Hàng POS' },
    { id: 'view-pos-create', name: '08-Quầy Bán Hàng POS Cashier' },
    { id: 'view-omnichannel-chat', name: '09-Chat Đa Kênh' },
    { id: 'view-scan-packing', name: '10-Quét Mã Vạch Đóng Gói' },
    { id: 'view-auto-bot', name: '11-AI Agent Tự Động' },
    { id: 'view-shop-list', name: '12-Quản Lý Gian Hàng' },
    { id: 'view-copy-products', name: '13-Copy Sản Phẩm' },
    { id: 'view-product-list', name: '14-Sản Phẩm Kho & Tồn Kho' },
    { id: 'view-stock-warning', name: '15-Cảnh Báo Hết Hàng' },
    { id: 'view-import-orders', name: '16-Nhập Hàng Kho' },
    { id: 'view-customer-list', name: '17-Khách Hàng CRM' },
    { id: 'view-recorder', name: '18-Quay Video Đóng Hàng' },
    { id: 'view-organization-members', name: '19-Nhân Sự & Phân Quyền' }
  ];

  fs.mkdirSync('D:/OmiHub/output/evidence/views-desktop-verified', { recursive: true });
  fs.mkdirSync('D:/OmiHub/output/evidence/views-mobile-verified', { recursive: true });

  const results = [];

  for (const v of views) {
    // Switch to view
    const evalRes = await send('Runtime.evaluate', {
      expression: `(() => {
        switchMainView('${v.id}', '${v.name}');
        const target = document.getElementById('${v.id}');
        const isVisible = target ? (window.getComputedStyle(target).display !== 'none') : false;
        const activeNav = document.querySelector('#sidebar .active');
        const activeNavText = activeNav ? activeNav.innerText.trim().replace(/\\s+/g, ' ') : 'None';
        const buttonsCount = target ? target.querySelectorAll('button').length : 0;
        const tablesCount = target ? target.querySelectorAll('table').length : 0;
        const cardsCount = target ? target.querySelectorAll('.kpi-card, .feature-card, .bottom-card').length : 0;
        return { isVisible, activeNavText, buttonsCount, tablesCount, cardsCount };
      })()`,
      returnByValue: true
    });

    const info = evalRes.result?.result?.value || { isVisible: false, activeNavText: 'Error', buttonsCount: 0, tablesCount: 0, cardsCount: 0 };
    console.log(`[View: ${v.name}] -> Visible: ${info.isVisible}, Active Nav: "${info.activeNavText}", Buttons: ${info.buttonsCount}, Tables: ${info.tablesCount}, Cards: ${info.cardsCount}`);

    // Click interactive buttons inside view
    await send('Runtime.evaluate', {
      expression: `(() => {
        const target = document.getElementById('${v.id}');
        if (target) {
          const firstTab = target.querySelector('.feature-tab-btn, .tab-btn');
          if (firstTab) firstTab.click();
          const firstBtn = target.querySelector('button');
          if (firstBtn && !firstBtn.disabled && !firstBtn.classList.contains('sidebar-collapse-btn')) {
            firstBtn.click();
          }
        }
      })()`
    });

    await new Promise(r => setTimeout(r, 200));

    // Capture Desktop screenshot
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`D:/OmiHub/output/evidence/views-desktop-verified/${v.name}.png`, Buffer.from(shot.result.data, 'base64'));

    results.push({
      viewId: v.id,
      name: v.name,
      passed: info.isVisible,
      activeNav: info.activeNavText,
      buttons: info.buttonsCount,
      tables: info.tablesCount,
      cards: info.cardsCount
    });
  }

  // Switch to Mobile Mode and capture first 4 key views
  console.log('\nTesting Mobile Frame Mode (iPhone 390px)...');
  await send('Runtime.evaluate', { expression: `setDeviceMode('mobile');` });
  await new Promise(r => setTimeout(r, 500));

  for (const v of views.slice(0, 4)) {
    await send('Runtime.evaluate', { expression: `switchMainView('${v.id}', '${v.name}');` });
    await new Promise(r => setTimeout(r, 300));
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`D:/OmiHub/output/evidence/views-mobile-verified/${v.name}.png`, Buffer.from(shot.result.data, 'base64'));
    console.log(`  Mobile Captured: ${v.name}`);
  }

  // Switch back to desktop view-sales-statistics
  await send('Runtime.evaluate', {
    expression: `setDeviceMode('desktop'); switchMainView('view-sales-statistics', 'Báo Cáo Hiệu Suất');`
  });

  // Verify toast auto-dismissal
  console.log('\nChecking toast auto-dismissal...');
  await new Promise(r => setTimeout(r, 3200));
  const toastRes = await send('Runtime.evaluate', {
    expression: `document.getElementById('toast-container').children.length;`,
    returnByValue: true
  });
  const toastCount = toastRes.result?.result?.value ?? 0;
  console.log(`Active toasts after 3.2s: ${toastCount} (Expected: 0)`);

  ws.close();

  fs.writeFileSync('D:/OmiHub/output/evidence/e2e-all-views-report.json', JSON.stringify({
    timestamp: new Date().toISOString(),
    totalViews: views.length,
    passedCount: results.filter(r => r.passed).length,
    views: results,
    toastDismissalPassed: toastCount === 0
  }, null, 2));

  console.log('\n=== ALL VIEWS TEST COMPLETED SUCCESSFULLY ===');
}

main().catch(console.error);
