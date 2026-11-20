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

  // RELOAD with cache bypass
  await send('Page.reload', { ignoreCache: true });
  await new Promise(r => setTimeout(r, 2000));

  const res = await send('Runtime.evaluate', {
    expression: `(() => {
      const el = document.getElementById('view-pos-list');
      const allViews = [...document.querySelectorAll('.view-panel')].map(v => v.id);
      switchMainView('view-pos-list', 'Test POS');
      return {
        elFound: !!el,
        styleDisplay: el ? el.style.display : null,
        computedDisplay: el ? window.getComputedStyle(el).display : null,
        allViewIds: allViews
      };
    })()`,
    returnByValue: true
  });

  console.log('Result:', JSON.stringify(res.result.result.value, null, 2));
  ws.close();
}

main().catch(console.error);
