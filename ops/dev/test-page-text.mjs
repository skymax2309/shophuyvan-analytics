import http from 'http';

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
          resolve(msg.result);
        }
      } catch (e) {}
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

const testUrls = [
  '/dashboard/order-sell/return-list',
  '/dashboard/print-tasks',
  '/dashboard/order-sell/pick-list',
  '/dashboard/order-sell/delivery-return-bills',
  '/dashboard/pos/list',
  '/dashboard/pos/create?mode=in-store',
  '/dashboard/customer-list',
  '/dashboard/organization/members',
  '/dashboard/stock-warning-products',
  '/dashboard/import-orders'
];

async function main() {
  const tabs = await getTabs();
  const shipxanhTab = tabs.find(t => t.url && t.url.includes('shipxanh.com'));
  const ws = new WebSocket(shipxanhTab.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  for (const u of testUrls) {
    await sendCDP(ws, 'Page.navigate', { url: `https://app.shipxanh.com${u}` });
    await new Promise(r => setTimeout(r, 2200));

    const res = await sendCDP(ws, 'Runtime.evaluate', {
      expression: `(() => {
        // Strip sidebar text
        const aside = document.querySelector('aside');
        const asideText = aside ? aside.innerText : '';
        const fullText = document.body.innerText;
        return fullText.replace(asideText, '').trim().slice(0, 500).replace(/\\n+/g, ' | ');
      })()`,
      returnByValue: true
    });

    console.log(`\n📌 ${u}:`);
    console.log(res.result.value);
  }

  await sendCDP(ws, 'Page.navigate', { url: 'https://app.shipxanh.com/dashboard/sales-statistics' });
  ws.close();
}

main().catch(console.error);
