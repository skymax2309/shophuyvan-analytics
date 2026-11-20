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
  const omihub = tabs.find(t => t.url && t.url.includes('localhost:3000/dashboard.html'));
  const ws = new WebSocket(omihub.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  await sendCDP(ws, 'Page.reload', { ignoreCache: true });
  await new Promise(r => setTimeout(r, 1000));

  await sendCDP(ws, 'Runtime.evaluate', { expression: `setDeviceMode('mobile')` });
  await new Promise(r => setTimeout(r, 500));

  const res = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const root = document.getElementById('app-root');
      return {
        offsetWidth: root.offsetWidth,
        clientWidth: root.clientWidth,
        styleMaxWidth: root.style.maxWidth
      };
    })()`,
    returnByValue: true
  });

  console.log('Mobile root actual width:', res.result.value);
  await sendCDP(ws, 'Runtime.evaluate', { expression: `setDeviceMode('desktop')` });
  ws.close();
}

main().catch(console.error);
