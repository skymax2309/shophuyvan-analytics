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
  const tabs = await getTabs();
  const shipxanh = tabs.find(t => t.url && t.url.includes('shipxanh.com'));
  const ws = new WebSocket(shipxanh.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  // First navigate to home dashboard to ensure clean React state
  await sendCDP(ws, 'Page.navigate', { url: 'https://app.shipxanh.com/dashboard/sales-statistics' });
  await new Promise(r => setTimeout(r, 2000));

  // Expand submenus
  await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const titles = Array.from(document.querySelectorAll('.ant-menu-submenu-title, [class*="submenu-title"]'));
      titles.forEach(t => t.click());
    })()`
  });
  await new Promise(r => setTimeout(r, 600));

  // Click on "Quản lý đơn bán"
  const clickNav = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const links = Array.from(document.querySelectorAll('aside a'));
      const target = links.find(a => a.innerText.trim().includes('Quản lý đơn bán'));
      if (target) {
        target.click();
        return { clicked: true, text: target.innerText, href: target.href };
      }
      return { clicked: false };
    })()`,
    returnByValue: true
  });
  console.log('Sidebar click:', clickNav.result.value);

  // Wait 3 seconds for React route transition and API calls
  await new Promise(r => setTimeout(r, 3000));

  // Extract all details
  const pageDetails = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const aside = document.querySelector('aside');

      // Check all tabs
      const tabs = Array.from(document.querySelectorAll('.ant-tabs-tab, [role="tab"]'))
        .filter(el => !aside || !aside.contains(el))
        .map(el => el.innerText.trim()).filter(Boolean);

      // Check all buttons
      const buttons = Array.from(document.querySelectorAll('button, .ant-btn, a[class*="btn"]'))
        .filter(el => !aside || !aside.contains(el))
        .map(el => el.innerText.trim().replace(/\\s+/g, ' ')).filter(Boolean);

      // Check all table headers
      const ths = Array.from(document.querySelectorAll('th'))
        .map(el => el.innerText.trim().replace(/\\s+/g, ' ')).filter(Boolean);

      // Check filters & dropdowns
      const selects = Array.from(document.querySelectorAll('.ant-select, input'))
        .filter(el => !aside || !aside.contains(el))
        .map(el => el.placeholder || el.innerText.trim().replace(/\\s+/g, ' ')).filter(Boolean);

      // Check full body text
      const bodyText = document.body.innerText.replace(aside ? aside.innerText : '', '').trim().slice(0, 3000);

      return {
        url: window.location.href,
        tabs: Array.from(new Set(tabs)),
        buttons: Array.from(new Set(buttons)),
        tableHeaders: Array.from(new Set(ths)),
        selects: Array.from(new Set(selects)),
        bodyTextSnippet: bodyText
      };
    })()`,
    returnByValue: true
  });

  const res = pageDetails.result.value;
  fs.writeFileSync('D:/OmiHub/output/evidence/features/order-management-deep-spec.json', JSON.stringify(res, null, 2));

  console.log('\n=== SHIPXANH ORDER MANAGEMENT ACTUAL SPEC ===');
  console.log('URL:', res.url);
  console.log('TABS:', res.tabs);
  console.log('BUTTONS:', res.buttons);
  console.log('TABLE HEADERS:', res.tableHeaders);
  console.log('SELECTS / FILTERS:', res.selects);
  console.log('\nBODY SNIPPET:\n', res.bodyTextSnippet.slice(0, 800));

  ws.close();
}

main().catch(console.error);
