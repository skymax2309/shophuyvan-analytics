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

  await cdp.evaluate("location.href = 'http://localhost:3000/dashboard.html'");
  await new Promise(r => setTimeout(r, 1500));

  await cdp.evaluate("switchMainView('view-shop-list', 'Danh Sách Shop Liên Kết')");
  await new Promise(r => setTimeout(r, 600));

  await cdp.evaluate("openShopApiConfigModal('shop-1')");
  await new Promise(r => setTimeout(r, 600));

  await cdp.evaluate("testShopeeApiPing()");
  await cdp.evaluate("testShopeeAdsPing()");
  await new Promise(r => setTimeout(r, 1200));

  const screenshotPath = 'D:\\OmiHub\\output\\evidence\\shop-api-config-shopee-with-ads.png';
  await cdp.screenshot(screenshotPath);

  const adsPartnerId = await cdp.evaluate("document.getElementById('cfg-ads-partner-id')?.value");
  const adsRedirect = await cdp.evaluate("document.getElementById('cfg-ads-redirect-url')?.value");
  const adsPingText = await cdp.evaluate("document.getElementById('cfg-shopee-ads-ping-result')?.innerText");

  console.log('Saved Shopee Ads screenshot:', screenshotPath);
  console.log('Ads Partner ID:', adsPartnerId);
  console.log('Ads Redirect URL:', adsRedirect);
  console.log('Ads Ping Result:', adsPingText?.replace(/\n/g, ' '));

  await cdp.evaluate("closeModal('modal-shop-api-config')");
  process.exit(0);
}

run().catch(err => {
  console.error('Error:', err);
  process.exit(1);
});
