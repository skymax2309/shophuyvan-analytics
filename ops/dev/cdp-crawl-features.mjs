// ops/dev/cdp-crawl-features.mjs
// Crawl and capture all major feature screens from live authenticated ShipXanh session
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

const sleep = ms => new Promise(r => setTimeout(r, ms));

const ROUTES_TO_CRAWL = [
  { name: 'orders-sell-list', url: 'https://app.shipxanh.com/dashboard/order-sell/list', title: 'Quản lý đơn bán' },
  { name: 'products-list', url: 'https://app.shipxanh.com/dashboard/product-list', title: 'Danh sách sản phẩm kho' },
  { name: 'shop-list', url: 'https://app.shipxanh.com/dashboard/shop-list', title: 'Danh sách Shop liên kết' },
  { name: 'copy-products', url: 'https://app.shipxanh.com/dashboard/copy-products/competitor', title: 'Copy sản phẩm đối thủ' },
  { name: 'scan-packing', url: 'https://app.shipxanh.com/dashboard/bulk-scan-packing?action=package', title: 'Quét đóng gói hàng loạt' }
];

async function main() {
  console.log('🔗 Connecting to CDP at http://127.0.0.1:9222...');
  const tabs = await getTabs();
  const shipxanhTab = tabs.find(t => t.url && t.url.includes('shipxanh.com'));

  if (!shipxanhTab) {
    console.error('❌ Could not find ShipXanh tab');
    return;
  }

  const ws = new WebSocket(shipxanhTab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  console.log('🚀 CDP Connected to tab:', shipxanhTab.title);

  await sendCDP(ws, 'Page.enable');
  await sendCDP(ws, 'Runtime.enable');

  const evidenceDir = path.resolve('D:/OmiHub/output/evidence/features');
  if (!fs.existsSync(evidenceDir)) {
    fs.mkdirSync(evidenceDir, { recursive: true });
  }

  const featureSummaries = [];

  for (const route of ROUTES_TO_CRAWL) {
    console.log(`\n🚗 Navigating to [${route.name}]: ${route.url}...`);
    await sendCDP(ws, 'Page.navigate', { url: route.url });
    await sleep(3500); // Wait for API calls and Ant Design components to settle

    console.log(`📸 Capturing screenshot for ${route.name}...`);
    const screenshot = await sendCDP(ws, 'Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(evidenceDir, `${route.name}.png`), Buffer.from(screenshot.data, 'base64'));

    console.log(`📄 Extracting DOM & layout for ${route.name}...`);
    const domEval = await sendCDP(ws, 'Runtime.evaluate', {
      expression: `(() => {
        // Extract tabs, filters, buttons, table headers
        const tabs = Array.from(document.querySelectorAll('.ant-tabs-tab, button.ant-btn, .ant-table-thead th')).map(el => el.innerText.trim()).filter(Boolean);
        const html = document.querySelector('.ant-layout-content, main, #root')?.innerHTML || document.body.innerHTML;
        return {
          title: document.title,
          url: window.location.href,
          elements: tabs.slice(0, 50),
          htmlLength: html.length,
          snippet: html.substring(0, 5000)
        };
      })()`,
      returnByValue: true
    });

    const res = domEval.result.value;
    fs.writeFileSync(path.join(evidenceDir, `${route.name}-dom.html`), res.snippet, 'utf-8');
    featureSummaries.push({
      key: route.name,
      title: route.title,
      url: res.url,
      elements: res.elements
    });
    console.log(`✅ Extracted ${route.name}: found ${res.elements.length} interactive elements`);
  }

  // Navigate back to sales-statistics
  console.log('\n🔙 Navigating back to sales-statistics dashboard...');
  await sendCDP(ws, 'Page.navigate', { url: 'https://app.shipxanh.com/dashboard/sales-statistics' });
  await sleep(1500);

  fs.writeFileSync(path.join(evidenceDir, 'features-summary.json'), JSON.stringify(featureSummaries, null, 2), 'utf-8');
  console.log('🎉 Finished crawling all 5 major feature interfaces!');

  ws.close();
}

main().catch(err => {
  console.error('❌ Error crawling features:', err);
  process.exit(1);
});
