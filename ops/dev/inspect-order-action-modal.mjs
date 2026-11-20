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
  const shipxanh = tabs.find(t => t.url && t.url.includes('shipxanh.com'));
  const ws = new WebSocket(shipxanh.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  // Click on "Chuẩn bị hàng"
  console.log('Clicking "Chuẩn bị hàng"...');
  const modalInfo = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const btn = Array.from(document.querySelectorAll('button, .ant-btn')).find(b => b.innerText.trim().includes('Chuẩn bị hàng'));
      if (btn) {
        btn.click();
        return { clicked: true, text: btn.innerText.trim() };
      }
      return { clicked: false };
    })()`,
    returnByValue: true
  });
  console.log('Click result:', modalInfo.result.value);

  await new Promise(r => setTimeout(r, 1200));

  // Check if a modal or drawer opened
  const checkModal = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const modals = Array.from(document.querySelectorAll('.ant-modal, .ant-drawer, [role="dialog"], .ant-notification, .ant-message')).map(m => ({
        className: m.className,
        title: m.querySelector('.ant-modal-title, .ant-drawer-title')?.innerText || '',
        text: m.innerText.replace(/\\s+/g, ' ').slice(0, 500)
      }));
      return modals;
    })()`,
    returnByValue: true
  });

  console.log('Modals/Messages opened:', checkModal.result.value);

  ws.close();
}

main().catch(console.error);
