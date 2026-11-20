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

  // First expand submenus
  await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const titles = Array.from(document.querySelectorAll('.ant-menu-submenu-title, [class*="submenu-title"]'));
      titles.forEach(t => t.click());
    })()`
  });
  await new Promise(r => setTimeout(r, 600));

  // Find all links in sidebar
  const links = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      return Array.from(document.querySelectorAll('aside a[href]')).map(a => ({
        text: a.innerText.trim(),
        href: a.getAttribute('href')
      }));
    })()`,
    returnByValue: true
  });

  console.log('Sidebar links found:', links.result.value);

  // Click on "Quản lý trả hàng"
  const clickRes = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const link = Array.from(document.querySelectorAll('aside a')).find(a => a.innerText.includes('Quản lý trả hàng'));
      if (link) {
        link.click();
        return { clicked: true, href: link.href };
      }
      return { clicked: false };
    })()`,
    returnByValue: true
  });
  console.log('Click on Quản lý trả hàng:', clickRes.result.value);

  await new Promise(r => setTimeout(r, 2000));

  const afterClick = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      return {
        url: window.location.href,
        bodyTextSnippet: document.body.innerText.slice(0, 500).replace(/\\n+/g, ' | ')
      };
    })()`,
    returnByValue: true
  });

  console.log('After click state:', afterClick.result.value);

  ws.close();
}

main().catch(console.error);
