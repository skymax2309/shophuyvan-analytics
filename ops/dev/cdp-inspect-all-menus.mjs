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

function sendCDP(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 1000000);
    const handler = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.id === id) {
          ws.removeEventListener('message', handler);
          if (msg.error) {
            reject(new Error(JSON.stringify(msg.error)));
          } else {
            resolve(msg.result);
          }
        }
      } catch (e) {
        // ignore
      }
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function main() {
  const tabs = await getTabs();
  const shipxanhTab = tabs.find(t => t.url && t.url.includes('shipxanh.com'));
  if (!shipxanhTab) {
    console.error('ShipXanh tab not found!');
    return;
  }

  const ws = new WebSocket(shipxanhTab.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  // Extract all sidebar links and menu items
  const menuInfo = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const allLinks = Array.from(document.querySelectorAll('a')).map(a => ({
        text: a.innerText ? a.innerText.trim().replace(/\\s+/g, ' ') : '',
        href: a.getAttribute('href')
      })).filter(a => a.href && (a.href.startsWith('/') || a.href.includes('shipxanh.com')));

      const sidebar = document.querySelector('aside, [class*="sidebar"], [class*="side-nav"], nav');
      const sidebarText = sidebar ? sidebar.innerText : document.body.innerText.slice(0, 1000);

      // Check all elements in sidebar
      const sidebarItems = [];
      if (sidebar) {
        const els = sidebar.querySelectorAll('div, li, span, p, a');
        els.forEach(el => {
          if (el.children.length === 0 && el.innerText && el.innerText.trim().length > 1) {
            const txt = el.innerText.trim();
            if (!sidebarItems.includes(txt)) sidebarItems.push(txt);
          }
        });
      }

      return {
        allLinks,
        sidebarItems,
        sidebarText
      };
    })()`,
    returnByValue: true
  });

  console.log('=== SIDEBAR ITEMS ===');
  const val = (menuInfo.result && menuInfo.result.value) || menuInfo;
  console.log(val.sidebarItems);
  console.log('=== ALL LINKS ===');
  console.log(val.allLinks);
  console.log('=== SIDEBAR RAW TEXT ===');
  console.log(val.sidebarText);

  ws.close();
}

main().catch(console.error);
