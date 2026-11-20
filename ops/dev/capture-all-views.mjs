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
    return;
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

  const views = [
    { id: 'view-sales-statistics', name: '01-Báo Cáo Doanh Thu' },
    { id: 'view-order-list', name: '02-Quản Lý Đơn Bán TMĐT' },
    { id: 'view-order-return', name: '03-Quản Lý Trả Hàng' },
    { id: 'view-print-tasks', name: '04-Lịch Sử In Đơn' },
    { id: 'view-pick-list', name: '05-Phiếu Nhặt Hàng Gom Đơn' },
    { id: 'view-delivery-bills', name: '06-Biên Bản Bàn Giao Hàng' },
    { id: 'view-pos-list', name: '07-Quản Lý Đơn Hàng POS' },
    { id: 'view-pos-create', name: '08-Quầy Bán Hàng POS Cashier' },
    { id: 'view-omnichannel-chat', name: '09-Chat Đa Kênh' },
    { id: 'view-scan-packing', name: '10-Quét Mã Vạch Đóng Gói' },
    { id: 'view-auto-bot', name: '11-AI Tự Động Automation' },
    { id: 'view-shop-list', name: '12-Quản Lý Gian Hàng' },
    { id: 'view-copy-products', name: '13-Copy Sản Phẩm Đối Thủ' },
    { id: 'view-product-list', name: '14-Sản Phẩm Kho & Tồn Kho' },
    { id: 'view-stock-warning', name: '15-Cảnh Báo Hết Hàng' },
    { id: 'view-import-orders', name: '16-Nhập Hàng Kho' },
    { id: 'view-customer-list', name: '17-Quản Lý Khách Hàng' },
    { id: 'view-recorder', name: '18-Quay Video Đóng Hàng' },
    { id: 'view-organization-members', name: '19-Nhân Sự & Phân Quyền' }
  ];

  fs.mkdirSync('D:/OmiHub/output/evidence/views-desktop', { recursive: true });
  fs.mkdirSync('D:/OmiHub/output/evidence/views-mobile', { recursive: true });

  console.log(`Starting capture of ${views.length} views...`);

  // Switch to Desktop 1440px first
  await send('Runtime.evaluate', {
    expression: `setDeviceMode('desktop');`
  });
  await new Promise(r => setTimeout(r, 400));

  for (const v of views) {
    // Switch view
    await send('Runtime.evaluate', {
      expression: `switchMainView('${v.id}', '${v.name}');`
    });
    await new Promise(r => setTimeout(r, 300));

    // Capture desktop
    const shotDesk = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`D:/OmiHub/output/evidence/views-desktop/${v.name}.png`, Buffer.from(shotDesk.result.data, 'base64'));
    console.log(`Captured Desktop: ${v.name}`);
  }

  // Switch to Mobile 390px
  await send('Runtime.evaluate', {
    expression: `setDeviceMode('mobile');`
  });
  await new Promise(r => setTimeout(r, 500));

  for (const v of views.slice(0, 5)) { // capture sample mobile
    await send('Runtime.evaluate', {
      expression: `switchMainView('${v.id}', '${v.name}');`
    });
    await new Promise(r => setTimeout(r, 300));

    const shotMob = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`D:/OmiHub/output/evidence/views-mobile/${v.name}.png`, Buffer.from(shotMob.result.data, 'base64'));
    console.log(`Captured Mobile: ${v.name}`);
  }

  // Switch back to desktop view 1
  await send('Runtime.evaluate', {
    expression: `setDeviceMode('desktop'); switchMainView('view-sales-statistics', 'Báo Cáo Doanh Thu');`
  });

  ws.close();
  console.log('Capture finished successfully!');
}

main().catch(console.error);
