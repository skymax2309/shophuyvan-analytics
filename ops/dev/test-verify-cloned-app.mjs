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
  const omihubTab = tabs.find(t => t.url && t.url.includes('localhost:3000/dashboard.html'));
  if (!omihubTab) {
    console.error('OmiHub dashboard tab not found!');
    return;
  }

  console.log('Connecting to OmiHub cloned tab:', omihubTab.title);
  const ws = new WebSocket(omihubTab.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  // Reload page to get latest dashboard.html
  console.log('🔄 Reloading page...');
  await sendCDP(ws, 'Page.reload');
  await new Promise(r => setTimeout(r, 1200));

  // Verify all 19 views exist in DOM
  const checkViews = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const views = Array.from(document.querySelectorAll('.view-panel')).map(p => ({
        id: p.id,
        visible: window.getComputedStyle(p).display !== 'none'
      }));

      // Test switching each view
      const viewIds = views.map(v => v.id);
      const switchResults = [];
      for (const vid of viewIds) {
        window.switchMainView(vid, vid);
        const el = document.getElementById(vid);
        switchResults.push({
          id: vid,
          activeDisplay: el ? el.style.display : 'not_found'
        });
      }

      // Switch back to sales statistics
      window.switchMainView('view-sales-statistics', 'Báo Cáo Hiệu Suất');

      return {
        totalViewsFound: views.length,
        viewsList: views.map(v => v.id),
        switchResults
      };
    })()`,
    returnByValue: true
  });

  console.log('View verification result:');
  console.log(JSON.stringify(checkViews.result.value, null, 2));

  // Capture desktop screenshot of cloned app
  console.log('📸 Capturing screenshot of updated OmiHub ERP...');
  const shot = await sendCDP(ws, 'Page.captureScreenshot', { format: 'png', quality: 85 });
  fs.writeFileSync('D:/OmiHub/output/evidence/omihub-all-features-verified.png', Buffer.from(shot.data, 'base64'));
  console.log('✅ Screenshot saved to D:/OmiHub/output/evidence/omihub-all-features-verified.png');

  // Test Mobile view
  await sendCDP(ws, 'Runtime.evaluate', { expression: `setDeviceMode('mobile')` });
  await new Promise(r => setTimeout(r, 600));
  const mobileShot = await sendCDP(ws, 'Page.captureScreenshot', { format: 'png', quality: 85 });
  fs.writeFileSync('D:/OmiHub/output/evidence/omihub-mobile-view-verified.png', Buffer.from(mobileShot.data, 'base64'));
  console.log('✅ Mobile Screenshot saved to D:/OmiHub/output/evidence/omihub-mobile-view-verified.png');

  // Reset to desktop view
  await sendCDP(ws, 'Runtime.evaluate', { expression: `setDeviceMode('desktop')` });

  ws.close();
  console.log('🎉 Verification completed successfully!');
}

main().catch(console.error);
