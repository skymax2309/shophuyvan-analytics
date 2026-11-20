import http from 'http';
import fs from 'fs';

async function main() {
  const list = await new Promise((resolve, reject) => {
    http.get('http://127.0.0.1:9222/json', (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });

  const omihubTab = list.find(t => t.url.includes('localhost:3000/dashboard.html'));
  if (!omihubTab) {
    console.error('OmiHub tab not found in Chrome!');
    return;
  }

  console.log('Connecting to:', omihubTab.title, omihubTab.webSocketDebuggerUrl);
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
  console.log('Connected to CDP');

  // Reload page to get fresh assets
  await send('Page.reload', { ignoreCache: true });
  await new Promise(r => setTimeout(r, 2000));

  // Take screenshot of Desktop
  const screenshot = await send('Page.captureScreenshot', { format: 'png' });
  const buffer = Buffer.from(screenshot.result.data, 'base64');
  fs.writeFileSync('D:/OmiHub/output/evidence/omihub-dashboard-current.png', buffer);
  console.log('Saved screenshot to D:/OmiHub/output/evidence/omihub-dashboard-current.png');

  ws.close();
}

main().catch(console.error);
