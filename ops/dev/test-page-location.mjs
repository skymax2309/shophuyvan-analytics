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

async function main() {
  const tabs = await getTabs();
  const shipxanhTab = tabs.find(t => t.url && t.url.includes('shipxanh.com'));
  const ws = new WebSocket(shipxanhTab.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  // Set window.location.href
  await sendCDP(ws, 'Runtime.evaluate', {
    expression: `window.location.href = 'https://app.shipxanh.com/dashboard/print-tasks'`
  });

  await new Promise(r => setTimeout(r, 2500));

  const res = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const aside = document.querySelector('aside');
      const tabs = Array.from(document.querySelectorAll('.ant-tabs-tab, [role="tab"]'))
        .filter(el => !aside || !aside.contains(el))
        .map(el => el.innerText.trim()).filter(Boolean);
      const buttons = Array.from(document.querySelectorAll('button, .ant-btn'))
        .filter(el => !aside || !aside.contains(el))
        .map(el => el.innerText.trim()).filter(Boolean);
      const ths = Array.from(document.querySelectorAll('th'))
        .map(el => el.innerText.trim()).filter(Boolean);

      return {
        url: window.location.href,
        bodyText: document.body.innerText.slice(0, 1000)
      };
    })()`,
    returnByValue: true
  });

  console.log('Result for print-tasks:', res.result.value);

  // Return to sales statistics
  await sendCDP(ws, 'Runtime.evaluate', {
    expression: `window.location.href = 'https://app.shipxanh.com/dashboard/sales-statistics'`
  });
  ws.close();
}

main().catch(console.error);
