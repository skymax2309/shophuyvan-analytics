// ops/dev/cdp-extract-shipxanh.mjs
// Connect to live Chrome CDP on 9222, extract full live state, DOM, styles, and screenshot
import http from 'http';
import fs from 'fs';
import path from 'path';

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
        // ignore other messages
      }
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function main() {
  console.log('🔗 Connecting to CDP at http://127.0.0.1:9222...');
  const tabs = await getTabs();
  const shipxanhTab = tabs.find(t => t.url && t.url.includes('shipxanh.com/dashboard'));

  if (!shipxanhTab) {
    console.error('❌ Could not find an active ShipXanh dashboard tab!');
    return;
  }

  console.log(`✅ Found authenticated ShipXanh tab: "${shipxanhTab.title}" at ${shipxanhTab.url}`);
  console.log(`📡 WebSocket URL: ${shipxanhTab.webSocketDebuggerUrl}`);

  const ws = new WebSocket(shipxanhTab.webSocketDebuggerUrl);

  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  console.log('🚀 CDP WebSocket connected!');

  // Enable Page and Runtime
  await sendCDP(ws, 'Page.enable');
  await sendCDP(ws, 'Runtime.enable');

  // Extract detailed live DOM and layout data via Runtime.evaluate
  console.log('📊 Extracting live page data, metrics, menus, and CSS tokens...');
  const evalResult = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      // Extract user info
      const userText = document.querySelector('.ant-layout-sider')?.innerText || '';
      
      // Extract menu structure
      const menuNodes = Array.from(document.querySelectorAll('.ant-menu-item, .ant-menu-submenu-title, a[href*="dashboard"]'));
      const menuItems = menuNodes.map(m => ({
        text: m.innerText?.trim()?.replace(/\\n/g, ' '),
        href: m.getAttribute('href') || (m.querySelector('a') ? m.querySelector('a').getAttribute('href') : null),
        classes: m.className
      })).filter(m => m.text && m.text.length < 50);

      // Extract metric values
      const bodyText = document.body.innerText;
      
      // Extract SVG icons
      const svgs = Array.from(document.querySelectorAll('svg')).slice(0, 30).map(s => s.outerHTML);

      // Extract colors & fonts
      const rootStyles = getComputedStyle(document.documentElement);
      const bodyStyles = getComputedStyle(document.body);

      return {
        url: window.location.href,
        title: document.title,
        fontFamily: bodyStyles.fontFamily,
        backgroundColor: bodyStyles.backgroundColor,
        menuItems: menuItems.slice(0, 40),
        svgCount: svgs.length,
        htmlLength: document.documentElement.outerHTML.length
      };
    })()`,
    returnByValue: true
  });

  const pageData = evalResult.result.value;
  console.log('📌 Live Page Analysis:');
  console.log(`- Title: ${pageData.title}`);
  console.log(`- URL: ${pageData.url}`);
  console.log(`- Font Family: ${pageData.fontFamily}`);
  console.log(`- Menu Items found: ${pageData.menuItems.length}`);
  console.log(`- HTML size: ${pageData.htmlLength} bytes`);

  // Ensure output evidence directory exists
  const evidenceDir = path.resolve('D:/OmiHub/output/evidence');
  if (!fs.existsSync(evidenceDir)) {
    fs.mkdirSync(evidenceDir, { recursive: true });
  }

  // Save page data JSON
  fs.writeFileSync(
    path.join(evidenceDir, 'shipxanh-live-data.json'),
    JSON.stringify(pageData, null, 2),
    'utf-8'
  );
  console.log(`💾 Saved live page data to ${path.join(evidenceDir, 'shipxanh-live-data.json')}`);

  // Capture full-page screenshot
  console.log('📸 Taking high-resolution screenshot via CDP...');
  const screenshotResult = await sendCDP(ws, 'Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false
  });

  const screenshotPath = path.join(evidenceDir, 'shipxanh-live-authenticated.png');
  fs.writeFileSync(screenshotPath, Buffer.from(screenshotResult.data, 'base64'));
  console.log(`🖼️ Screenshot saved to ${screenshotPath}`);

  // Dump complete outerHTML for inspection
  const htmlResult = await sendCDP(ws, 'Runtime.evaluate', {
    expression: 'document.documentElement.outerHTML',
    returnByValue: true
  });
  const htmlPath = path.join(evidenceDir, 'shipxanh-live-dom.html');
  fs.writeFileSync(htmlPath, htmlResult.result.value, 'utf-8');
  console.log(`📄 Dumped live DOM to ${htmlPath}`);

  ws.close();
  console.log('✨ CDP extraction completed successfully!');
}

main().catch(err => {
  console.error('❌ Error during CDP extraction:', err);
  process.exit(1);
});
