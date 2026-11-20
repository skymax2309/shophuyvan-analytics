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

  fs.mkdirSync('D:/OmiHub/output/evidence/views-desktop-clean', { recursive: true });

  for (const v of views) {
    await send('Runtime.evaluate', {
      expression: `(() => {
        document.querySelectorAll('.modal-backdrop').forEach(m => {
          m.classList.remove('open');
          m.classList.remove('active');
        });
        const tc = document.getElementById('toast-container');
        if (tc) tc.innerHTML = '';
        switchMainView('${v.id}', '${v.name}');
      })()`
    });

    await new Promise(r => setTimeout(r, 200));

    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`D:/OmiHub/output/evidence/views-desktop-clean/${v.name}.png`, Buffer.from(shot.result.data, 'base64'));
    console.log(`Clean Captured: ${v.name}`);
  }

  // Switch back to view 1
  await send('Runtime.evaluate', {
    expression: `switchMainView('view-sales-statistics', 'Báo Cáo Hiệu Suất');`
  });

  ws.close();
  console.log('Finished capturing all clean desktop views!');
}

main().catch(console.error);
