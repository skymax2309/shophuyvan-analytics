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

function sendCDP(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 1000000);
    const handler = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.id === id) {
          ws.removeEventListener('message', handler);
          if (msg.error) {
            reject(new Error(JSON.stringify(msg.error)));
          } else {
            resolve(msg.result);
          }
        }
      } catch (e) {
        // ignore
      }
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

const routesToCrawl = [
  { id: 'order-return-list', path: '/dashboard/order-sell/return-list', title: 'Quản lý trả hàng' },
  { id: 'print-tasks', path: '/dashboard/print-tasks', title: 'Lịch sử in đơn' },
  { id: 'order-pick-list', path: '/dashboard/order-sell/pick-list', title: 'Nhặt hàng' },
  { id: 'delivery-return-bills', path: '/dashboard/order-sell/delivery-return-bills', title: 'Phiếu giao / nhận' },
  { id: 'pos-list', path: '/dashboard/pos/list', title: 'Đơn hàng POS' },
  { id: 'pos-create', path: '/dashboard/pos/create?mode=in-store', title: 'Tạo đơn POS' },
  { id: 'chat-direct', path: '/dashboard/chat-direct', title: 'Quản lý chat' },
  { id: 'auto-ship', path: '/dashboard/auto/ship-order-marketplace', title: 'AI Chuẩn bị hàng' },
  { id: 'auto-print', path: '/dashboard/auto/print-orders', title: 'In đơn tự động' },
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
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const ws = new WebSocket(shipxanhTab.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  console.log(`🚀 Starting crawl of ${routesToCrawl.length} sub-features...`);
  const results = [];

  for (const item of routesToCrawl) {
    console.log(`\n⏳ Navigating to [${item.title}] ${item.path}...`);
    try {
      await sendCDP(ws, 'Page.navigate', { url: `https://app.shipxanh.com${item.path}` });
      await new Promise(r => setTimeout(r, 2200)); // wait for client-side rendering

      // Extract main content structure
      const pageData = await sendCDP(ws, 'Runtime.evaluate', {
        expression: `(() => {
          const main = document.querySelector('main, [class*="content"], .ant-layout-content') || document.body;
          const text = main.innerText ? main.innerText.slice(0, 800) : '';
          const headings = Array.from(main.querySelectorAll('h1, h2, h3, h4, .ant-page-header-heading-title, [class*="title"]')).map(h => h.innerText.trim()).filter(Boolean);
          const buttons = Array.from(main.querySelectorAll('button, a.ant-btn')).map(b => b.innerText.trim()).filter(Boolean);
          const tabs = Array.from(main.querySelectorAll('.ant-tabs-tab, [role="tab"]')).map(t => t.innerText.trim()).filter(Boolean);
          const inputs = Array.from(main.querySelectorAll('input, select, .ant-select')).map(i => i.placeholder || i.getAttribute('aria-label') || i.className).filter(Boolean);

          return {
            title: document.title,
            headings: headings.slice(0, 10),
            buttons: buttons.slice(0, 15),
            tabs: tabs.slice(0, 10),
            inputs: inputs.slice(0, 10),
            sampleText: text.replace(/\\s+/g, ' ').slice(0, 300)
          };
        })()`,
        returnByValue: true
      });

      // Capture screenshot
      const shot = await sendCDP(ws, 'Page.captureScreenshot', { format: 'png', quality: 80 });
      const imgPath = path.join(outDir, `${item.id}.png`);
      fs.writeFileSync(imgPath, Buffer.from(shot.data, 'base64'));

      const resObj = {
        id: item.id,
        path: item.path,
        title: item.title,
        extracted: (pageData.result && pageData.result.value) || {},
        screenshot: imgPath
      };
      results.push(resObj);
      console.log(`✅ [${item.title}] captured: ${resObj.extracted.headings?.join(', ') || 'OK'}`);
    } catch (err) {
      console.error(`❌ Error crawling ${item.path}:`, err.message);
    }
  }

  // Save full summary
  fs.writeFileSync(path.join(outDir, 'subfeatures-summary.json'), JSON.stringify(results, null, 2));

  // Navigate back to sales statistics
  console.log('\n🔙 Returning to sales statistics dashboard...');
  await sendCDP(ws, 'Page.navigate', { url: 'https://app.shipxanh.com/dashboard/sales-statistics' });
  await new Promise(r => setTimeout(r, 1500));

  console.log('🎉 Done crawling all sub-features!');
  ws.close();
}

main().catch(console.error);
