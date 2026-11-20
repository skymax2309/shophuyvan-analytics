import http from 'http';
import fs from 'fs';
import path from 'path';

async function getTabs() {
  return new Promise((resolve, reject) => {
    http.get('http://127.0.0.1:9222/json', (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}

function sendCDP(ws, method, params = {}, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 1000000);
    const timer = setTimeout(() => {
      ws.removeEventListener('message', handler);
      reject(new Error(`Timeout ${timeoutMs}ms waiting for ${method}`));
    }, timeoutMs);

    const handler = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.id === id) {
          clearTimeout(timer);
          ws.removeEventListener('message', handler);
          if (msg.error) {
            reject(new Error(JSON.stringify(msg.error)));
          } else {
            resolve(msg.result);
          }
        }
      } catch (e) {}
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

const remainingRoutes = [
  { id: 'stock-warning', path: '/dashboard/stock-warning-products', title: 'Cảnh báo hết hàng' },
  { id: 'import-orders', path: '/dashboard/import-orders', title: 'Nhập hàng' },
  { id: 'customer-list', path: '/dashboard/customer-list', title: 'Quản lý khách hàng' },
  { id: 'recorder', path: '/dashboard/recorder', title: 'Quay video đóng hàng' },
  { id: 'organization-members', path: '/dashboard/organization/members', title: 'Nhân sự' }
];

async function main() {
  const tabs = await getTabs();
  const shipxanhTab = tabs.find(t => t.url && t.url.includes('shipxanh.com'));
  if (!shipxanhTab) {
    console.error('ShipXanh tab not found!');
    return;
  }

  const outDir = 'D:/OmiHub/output/evidence/features';
  const ws = new WebSocket(shipxanhTab.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  console.log(`🚀 Crawling remaining ${remainingRoutes.length} sub-features...`);

  for (const item of remainingRoutes) {
    console.log(`\n⏳ Navigating to [${item.title}] ${item.path}...`);
    try {
      await sendCDP(ws, 'Page.navigate', { url: `https://app.shipxanh.com${item.path}` });
      await new Promise(r => setTimeout(r, 2000));

      const shot = await sendCDP(ws, 'Page.captureScreenshot', { format: 'png', quality: 80 });
      const imgPath = path.join(outDir, `${item.id}.png`);
      fs.writeFileSync(imgPath, Buffer.from(shot.data, 'base64'));
      console.log(`✅ [${item.title}] saved to ${imgPath}`);
    } catch (err) {
      console.error(`❌ Error on ${item.path}:`, err.message);
    }
  }

  console.log('\n🔙 Returning to sales statistics dashboard...');
  await sendCDP(ws, 'Page.navigate', { url: 'https://app.shipxanh.com/dashboard/sales-statistics' });
  await new Promise(r => setTimeout(r, 1000));
  ws.close();
  console.log('🎉 Done remaining features!');
}

main().catch(console.error);
