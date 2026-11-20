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

const targets = [
  { id: 'order-return-list', path: '/dashboard/order-sell/return-list' },
  { id: 'print-tasks', path: '/dashboard/print-tasks' },
  { id: 'order-pick-list', path: '/dashboard/order-sell/pick-list' },
  { id: 'delivery-return-bills', path: '/dashboard/order-sell/delivery-return-bills' },
  { id: 'pos-list', path: '/dashboard/pos/list' },
  { id: 'pos-create', path: '/dashboard/pos/create?mode=in-store' },
  { id: 'customer-list', path: '/dashboard/customer-list' },
  { id: 'recorder', path: '/dashboard/recorder' },
  { id: 'organization-members', path: '/dashboard/organization/members' }
];

async function main() {
  const tabs = await getTabs();
  const shipxanhTab = tabs.find(t => t.url && t.url.includes('shipxanh.com'));
  const ws = new WebSocket(shipxanhTab.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  const details = {};
  for (const t of targets) {
    try {
      await sendCDP(ws, 'Page.navigate', { url: `https://app.shipxanh.com${t.path}` });
      await new Promise(r => setTimeout(r, 1800));

      const info = await sendCDP(ws, 'Runtime.evaluate', {
        expression: `(() => {
          const main = document.querySelector('main, .ant-layout-content, [class*="content"]') || document.body;
          const tabs = Array.from(main.querySelectorAll('.ant-tabs-tab, [role="tab"]')).map(el => el.innerText.trim()).filter(Boolean);
          const buttons = Array.from(main.querySelectorAll('button, .ant-btn')).map(el => el.innerText.trim()).filter(Boolean);
          const tableHeaders = Array.from(main.querySelectorAll('th, .ant-table-thead th')).map(el => el.innerText.trim()).filter(Boolean);
          const filters = Array.from(main.querySelectorAll('.ant-select, input[placeholder]')).map(el => el.placeholder || el.innerText.trim()).filter(Boolean);
          return {
            tabs: tabs.slice(0, 10),
            buttons: buttons.slice(0, 12),
            tableHeaders: tableHeaders.slice(0, 15),
            filters: filters.slice(0, 8),
            rawSnippet: main.innerText.slice(0, 400).replace(/\\s+/g, ' ')
          };
        })()`,
        returnByValue: true
      });
      details[t.id] = (info.result && info.result.value) || {};
      console.log(`✅ Extracted detail for ${t.id}:`, details[t.id].tabs, details[t.id].buttons);
    } catch (e) {
      console.error(`Error on ${t.id}:`, e.message);
    }
  }

  fs.writeFileSync('D:/OmiHub/output/evidence/features/subfeatures-details.json', JSON.stringify(details, null, 2));

  await sendCDP(ws, 'Page.navigate', { url: 'https://app.shipxanh.com/dashboard/sales-statistics' });
  ws.close();
}

main().catch(console.error);
