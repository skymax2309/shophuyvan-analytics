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

const targetFeatures = [
  'Quản lý trả hàng',
  'Lịch sử in đơn',
  'Nhặt hàng',
  'Phiếu giao / nhận',
  'Tất cả đơn hàng',
  'Tạo đơn POS',
  'Tạo đơn ship',
  'Quản lý chat',
  'Đóng gói',
  'Hoàn hàng',
  'Chuẩn bị hàng',
  'In đơn tự động',
  'Danh sách shop',
  'Từ shop đối thủ',
  'Tất cả sản phẩm',
  'Cảnh báo hết hàng',
  'Nhập hàng',
  'Khách hàng',
  'Ghi hình',
  'Nhân Sự'
];

async function main() {
  const tabs = await getTabs();
  const shipxanhTab = tabs.find(t => t.url && t.url.includes('shipxanh.com'));
  const ws = new WebSocket(shipxanhTab.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  // Expand all menus first
  await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const titles = Array.from(document.querySelectorAll('.ant-menu-submenu-title, [class*="submenu-title"]'));
      titles.forEach(t => t.click());
    })()`
  });
  await new Promise(r => setTimeout(r, 600));

  const allDetails = {};

  for (const name of targetFeatures) {
    try {
      console.log(`\n🔍 Inspecting [${name}]...`);
      // Find link with matching text
      const clickRes = await sendCDP(ws, 'Runtime.evaluate', {
        expression: `(() => {
          const links = Array.from(document.querySelectorAll('aside a, aside [role="menuitem"], aside li'));
          const target = links.find(el => el.innerText.trim().includes(${JSON.stringify(name)}));
          if (target) {
            target.click();
            return { found: true, text: target.innerText.trim() };
          }
          return { found: false };
        })()`,
        returnByValue: true
      });

      if (!clickRes.result.value.found) {
        console.log(`⚠️ Link not found for ${name}`);
        continue;
      }

      await new Promise(r => setTimeout(r, 1600));

      const pageInfo = await sendCDP(ws, 'Runtime.evaluate', {
        expression: `(() => {
          const aside = document.querySelector('aside');
          const tabs = Array.from(document.querySelectorAll('.ant-tabs-tab, [role="tab"]'))
            .filter(el => !aside || !aside.contains(el))
            .map(el => el.innerText.trim())
            .filter(Boolean);

          const buttons = Array.from(document.querySelectorAll('button, .ant-btn, a[class*="btn"]'))
            .filter(el => !aside || !aside.contains(el))
            .map(el => el.innerText.trim())
            .filter(b => b && b.length < 35 && !tabs.includes(b));

          const ths = Array.from(document.querySelectorAll('th'))
            .map(el => el.innerText.trim())
            .filter(Boolean);

          const textSnippets = Array.from(document.querySelectorAll('h1, h2, h3, h4, .ant-page-header-heading-title, p, label'))
            .filter(el => !aside || !aside.contains(el))
            .map(el => el.innerText.trim())
            .filter(Boolean)
            .slice(0, 8);

          return {
            url: window.location.href,
            tabs: Array.from(new Set(tabs)),
            buttons: Array.from(new Set(buttons)).slice(0, 10),
            tableHeaders: Array.from(new Set(ths)),
            headings: textSnippets
          };
        })()`,
        returnByValue: true
      });

      allDetails[name] = pageInfo.result.value;
      console.log(`✅ [${name}] Url: ${pageInfo.result.value.url}`);
      console.log(`   Tabs: ${pageInfo.result.value.tabs.join(' | ')}`);
      console.log(`   Headers: ${pageInfo.result.value.tableHeaders.join(' | ')}`);
      console.log(`   Buttons: ${pageInfo.result.value.buttons.join(' | ')}`);
    } catch (err) {
      console.error(`Error inspecting ${name}:`, err.message);
    }
  }

  fs.writeFileSync('D:/OmiHub/output/evidence/features/all-features-specs.json', JSON.stringify(allDetails, null, 2));
  console.log('\n🎉 Finished deep inspection of all features! Saved to all-features-specs.json');

  await sendCDP(ws, 'Page.navigate', { url: 'https://app.shipxanh.com/dashboard/sales-statistics' });
  ws.close();
}

main().catch(console.error);
