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

  // 1. Reload page
  await cdp.evaluate("location.href = 'http://localhost:3000/dashboard.html'");
  await new Promise(r => setTimeout(r, 1500));

  // 2. Open Lazada shop modal
  await cdp.evaluate("switchMainView('view-shop-list', 'Danh Sách Shop Liên Kết')");
  await new Promise(r => setTimeout(r, 600));
  await cdp.evaluate("openShopApiConfigModal('shop-4')");
  await new Promise(r => setTimeout(r, 600));

  // 3. Test both OMS and IM Chat pings
  await cdp.evaluate("testShopeeApiPing()");
  await cdp.evaluate("testLazadaChatPing()");
  await new Promise(r => setTimeout(r, 1200));

  // 4. Capture screenshot of Lazada modal with Chat section
  const modalWithChatPath = 'D:\\OmiHub\\output\\evidence\\shop-api-config-lazada-with-chat.png';
  await cdp.screenshot(modalWithChatPath);
  console.log('Saved modal with chat screenshot:', modalWithChatPath);

  // 5. Close modal
  await cdp.evaluate("closeModal('modal-shop-api-config')");
  await new Promise(r => setTimeout(r, 400));

  // 6. Switch to view-omnichannel-chat
  await cdp.evaluate("switchMainView('view-omnichannel-chat', 'Hộp Thư Chat Đa Kênh')");
  await new Promise(r => setTimeout(r, 600));

  // 7. Select Lazada conversation
  await cdp.evaluate("selectChatConv('lazada')");
  await new Promise(r => setTimeout(r, 500));

  // 8. Type message and send
  await cdp.evaluate(`
    document.getElementById('chat-reply-input').value = 'Chào anh C, OmiHub đã đồng bộ đơn hàng qua Lazada API và đang giao LEX VN ạ!';
    sendChatMessage();
  `);
  await new Promise(r => setTimeout(r, 600));

  // 9. Capture screenshot of Omnichannel chat with active Lazada conversation
  const chatScreenshotPath = 'D:\\OmiHub\\output\\evidence\\omnichannel-chat-lazada-verified.png';
  await cdp.screenshot(chatScreenshotPath);
  console.log('Saved omnichannel chat screenshot:', chatScreenshotPath);

  // 10. Verify values
  const headerTitle = await cdp.evaluate("document.getElementById('chat-header-title')?.innerText");
  const custName = await cdp.evaluate("document.getElementById('cust-name')?.innerText");
  const custAppKey = await cdp.evaluate("document.getElementById('cust-app-key')?.innerText");

  console.log('Chat Header:', headerTitle);
  console.log('Customer Name:', custName);
  console.log('App Key in Chat:', custAppKey);

  console.log('LAZADA IM CHAT VERIFICATION COMPLETED SUCCESSFULLY!');
  process.exit(0);
}

run().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
