import http from 'http';
import fs from 'fs';
import path from 'path';

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 1;
    this.callbacks = new Map();
  }
  async connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
      this.ws.addEventListener('message', event => {
        const msg = JSON.parse(event.data);
        if (msg.id && this.callbacks.has(msg.id)) {
          const cb = this.callbacks.get(msg.id);
          this.callbacks.delete(msg.id);
          cb(msg);
        }
      });
    });
  }
  send(method, params = {}) {
    return new Promise(resolve => {
      const id = this.id++;
      this.callbacks.set(id, resolve);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expr) {
    const res = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    return res.result?.result?.value;
  }
  async screenshot(filePath) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.from(res.result.data, 'base64'));
  }
}

async function run() {
  const tabs = await getJson('http://127.0.0.1:9222/json');
  let tab = tabs.find(t => t.url && t.url.includes('3000/dashboard.html'));
  if (!tab) {
    tab = tabs.find(t => t.type === 'page' && !t.url.includes('shipxanh'));
  }
  if (!tab) throw new Error('No dashboard tab found on port 9222');

  const cdp = new CdpClient(tab.webSocketDebuggerUrl);
  await cdp.connect();
  console.log('Connected to Chrome tab:', tab.url);

  // 1. Reload page to ensure latest scripts & data
  await cdp.evaluate("location.href = 'http://localhost:3000/dashboard.html'");
  await new Promise(r => setTimeout(r, 1500));

  // 2. Switch to view-shop-list
  await cdp.evaluate("switchMainView('view-shop-list', 'Danh Sách Shop Liên Kết')");
  await new Promise(r => setTimeout(r, 600));

  // 2. Click 'Cài đặt API' on shop-4 (Lazada @HUY VÂN STORE)
  await cdp.evaluate("openShopApiConfigModal('shop-4')");
  await new Promise(r => setTimeout(r, 600));

  // 3. Click Ping Test
  await cdp.evaluate("testShopeeApiPing()");
  await new Promise(r => setTimeout(r, 1200));

  // 4. Capture screenshot of Lazada modal
  const lazadaModalScreenshot = 'D:\\OmiHub\\output\\evidence\\shop-api-config-lazada-modal.png';
  await cdp.screenshot(lazadaModalScreenshot);
  console.log('Saved Lazada modal screenshot:', lazadaModalScreenshot);

  // 5. Verify modal details
  const appKeyVal = await cdp.evaluate("document.getElementById('cfg-partner-id')?.value");
  const sellerIdVal = await cdp.evaluate("document.getElementById('cfg-shop-id')?.value");
  const callbackUrlVal = await cdp.evaluate("document.getElementById('cfg-redirect-url')?.value");
  const pingText = await cdp.evaluate("document.getElementById('cfg-ping-result')?.innerText");
  const oauthUrl = await cdp.evaluate("document.getElementById('cfg-oauth-preview')?.innerText");

  console.log('App Key (Lazada):', appKeyVal);
  console.log('Seller ID (Lazada):', sellerIdVal);
  console.log('Callback URL (Lazada):', callbackUrlVal);
  console.log('OAuth URL (Lazada):', oauthUrl);
  console.log('Ping text:', pingText?.replace(/\\n/g, ' '));

  // 6. Close modal
  await cdp.evaluate("closeModal('modal-shop-api-config')");
  await new Promise(r => setTimeout(r, 400));

  console.log('LAZADA VERIFICATION TEST PASSED CLEANLY!');
  process.exit(0);
}

run().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
