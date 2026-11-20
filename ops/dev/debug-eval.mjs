import http from 'http';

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

  const res = await send('Runtime.evaluate', {
    expression: `(() => {
      switchMainView('view-order-list', 'Quản Lý Đơn Bán');
      const target = document.getElementById('view-order-list');
      return {
        display: target.style.display,
        buttons: target.querySelectorAll('button').length
      };
    })()`,
    returnByValue: true
  });

  console.log('Result from CDP:', JSON.stringify(res, null, 2));
  ws.close();
}

main().catch(console.error);
