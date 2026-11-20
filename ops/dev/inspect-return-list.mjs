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

  // Extract everything inside the main content container (not aside)
  const res = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      // Find the main container
      const aside = document.querySelector('aside');
      const allDivs = Array.from(document.querySelectorAll('div, section, main')).filter(d => {
        return !aside.contains(d) && d.innerText && d.innerText.includes('Quản lý trả hàng');
      });

      // Get tabs
      const tabs = Array.from(document.querySelectorAll('.ant-tabs-tab, button, [role="tab"]'))
        .filter(el => !aside.contains(el))
        .map(el => el.innerText.trim())
        .filter(Boolean);

      // Get all text lines inside content area
      const textLines = Array.from(document.querySelectorAll('h1, h2, h3, h4, th, td, label, span, button, p'))
        .filter(el => !aside.contains(el) && el.children.length === 0 && el.innerText.trim())
        .map(el => el.innerText.trim());

      return {
        url: window.location.href,
        uniqueTabs: Array.from(new Set(tabs)).slice(0, 20),
        sampleContent: textLines.slice(0, 50)
      };
    })()`,
    returnByValue: true
  });

  console.log('Return list details:', res.result.value);
  ws.close();
}

main().catch(console.error);
