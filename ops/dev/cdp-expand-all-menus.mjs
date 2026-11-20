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
  const ws = new WebSocket(shipxanhTab.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  // Expand all submenus in sidebar by clicking on submenu titles
  const clickRes = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      // Find all expandable menus
      const submenus = Array.from(document.querySelectorAll('.ant-menu-submenu-title, [class*="submenu-title"], aside div[role="menuitem"]'));
      submenus.forEach(el => {
        try { el.click(); } catch(e) {}
      });
      return { clickedCount: submenus.length };
    })()`,
    returnByValue: true
  });
  console.log('Submenus clicked:', clickRes.result.value);

  // Wait 1 second for animations/expansion
  await new Promise(r => setTimeout(r, 1000));

  // Now extract all links and text
  const expandedInfo = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const allLinks = Array.from(document.querySelectorAll('a')).map(a => ({
        text: a.innerText ? a.innerText.trim().replace(/\\s+/g, ' ') : '',
        href: a.getAttribute('href')
      })).filter(a => a.href && (a.href.startsWith('/') || a.href.includes('shipxanh.com')));

      const sidebar = document.querySelector('aside, [class*="sidebar"], [class*="side-nav"], nav');
      const sidebarText = sidebar ? sidebar.innerText : '';

      return {
        allLinks,
        sidebarText
      };
    })()`,
    returnByValue: true
  });

  console.log('=== EXPANDED SIDEBAR RAW TEXT ===');
  console.log(expandedInfo.result.value.sidebarText);

  console.log('=== ALL LINKS AFTER EXPANSION ===');
  console.log(JSON.stringify(expandedInfo.result.value.allLinks, null, 2));

  ws.close();
}

main().catch(console.error);
