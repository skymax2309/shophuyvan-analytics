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

function sendCDP(ws, method, params = {}, timeoutMs = 8000) {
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
  const shipxanh = tabs.find(t => t.url && t.url.includes('shipxanh.com'));
  const ws = new WebSocket(shipxanh.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  // Close any open modal first
  await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const closeBtn = document.querySelector('.ant-modal-close, button.ant-btn-default');
      if (closeBtn) closeBtn.click();
    })()`
  });
  await new Promise(r => setTimeout(r, 600));

  // Inspect "Nhặt hàng"
  console.log('Testing "Nhặt hàng"...');
  await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const btn = Array.from(document.querySelectorAll('button, .ant-btn')).find(b => b.innerText.trim().includes('Nhặt hàng'));
      if (btn) btn.click();
    })()`
  });
  await new Promise(r => setTimeout(r, 1000));
  const pickModal = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const modal = document.querySelector('.ant-modal, [role="dialog"]');
      return modal ? modal.innerText.replace(/\\s+/g, ' ').slice(0, 500) : 'none';
    })()`,
    returnByValue: true
  });
  console.log('Nhặt hàng modal text:', pickModal.result.value);

  // Close modal
  await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const closeBtn = document.querySelector('.ant-modal-close, button.ant-btn-default');
      if (closeBtn) closeBtn.click();
    })()`
  });
  await new Promise(r => setTimeout(r, 600));

  // Inspect "Cài đặt"
  console.log('Testing "Cài đặt"...');
  await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const btn = Array.from(document.querySelectorAll('button, .ant-btn')).find(b => b.innerText.trim().includes('Cài đặt'));
      if (btn) btn.click();
    })()`
  });
  await new Promise(r => setTimeout(r, 1000));
  const settingsModal = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const modal = document.querySelector('.ant-modal, [role="dialog"], .ant-drawer');
      return modal ? modal.innerText.replace(/\\s+/g, ' ').slice(0, 500) : 'none';
    })()`,
    returnByValue: true
  });
  console.log('Cài đặt modal text:', settingsModal.result.value);

  ws.close();
}

main().catch(console.error);
