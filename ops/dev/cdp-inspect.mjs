// cdp-inspect.mjs - Công cụ kết nối Chrome CDP phục vụ kiểm thử giao diện cục bộ (Cấu hình qua biến môi trường)
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cdpHost = (process.env.OMIHUB_CDP_HOST || '127.0.0.1').trim();
const cdpPort = Number.parseInt(process.env.OMIHUB_CDP_PORT || '9222', 10);
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(currentDir, '..', '..');
const profileDir = path.join(projectRoot, '.chrome-profile');

function getTabs() {
  const endpoint = new URL('/json', `http://${cdpHost}:${cdpPort}`);
  return new Promise((resolve, reject) => {
    http
      .get(endpoint, (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => resolve(JSON.parse(data)));
      })
      .on('error', reject);
  });
}

async function main() {
  console.log(`Đang kết nối Chrome CDP tại ${cdpHost}:${cdpPort}...`);
  try {
    const tabs = await getTabs();
    console.log(`Tìm thấy ${tabs.length} tab/worker trong profile ${profileDir}:\n`);
    tabs
      .filter((t) => t.type === 'page')
      .forEach((t, i) => {
        console.log(`[${i + 1}] ID: ${t.id}`);
        console.log(`    Title : ${t.title}`);
        console.log(`    URL   : ${t.url}\n`);
      });
  } catch (err) {
    console.error('Không thể kết nối CDP:', err.message);
    console.log('Hãy đảm bảo Chrome đã khởi động bằng ops/dev/start-chrome-cdp.bat');
  }
}

main();
