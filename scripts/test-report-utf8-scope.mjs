import assert from 'node:assert/strict'
import fs from 'node:fs'

const scopeFiles = [
  'apps/fe/pages/report-upload.html',
  'apps/fe/js/reports/report-bot.js',
  'apps/fe/js/reports/report-data-lane.js',
  'apps/fe/js/reports/report-upload.js',
  'apps/fe/js/reports/report-history.js',
  'apps/fe/js/reports/report-bot-helpers.js',
  'apps/fe/js/features/report-upload/report-upload-inline-1.js',
  'apps/fe/css/reports/report-upload.css'
]

const mojibakeChecks = [
  { label: 'Ã?', pattern: /\u00c3[\u0080-\u00bf]/g },
  { label: 'Â?', pattern: /\u00c2[\u0080-\u00bf]/g },
  { label: 'â??', pattern: /\u00e2[\u0080-\u00bf]{2}/g },
  { label: 'Ä?', pattern: /\u00c4[\u0080-\u00bf]/g },
  { label: 'Æ?', pattern: /\u00c6[\u0080-\u00bf]/g },
  { label: 'á??', pattern: /\u00e1[\u0080-\u00bf]{2}/g },
  { label: 'replacement-char', pattern: /\ufffd/g },
  { label: 'literal-ï¿½', pattern: /\u00ef\u00bf\u00bd/g }
]

function readUtf8(filePath) {
  return fs.readFileSync(filePath, 'utf8')
}

function findMojibakeHits(text) {
  const lines = text.split(/\r?\n/)
  const hits = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    for (const check of mojibakeChecks) {
      if (check.pattern.test(line)) {
        hits.push({
          line: index + 1,
          label: check.label,
          text: line.trim()
        })
      }
      check.pattern.lastIndex = 0
    }
  }
  return hits
}

for (const filePath of scopeFiles) {
  assert.ok(fs.existsSync(filePath), `Missing scope file: ${filePath}`)
  const text = readUtf8(filePath)
  const hits = findMojibakeHits(text)
  assert.equal(
    hits.length,
    0,
    `${filePath} still contains mojibake markers:\n${hits
      .map(hit => `- line ${hit.line} [${hit.label}] ${hit.text}`)
      .join('\n')}`
  )
}

const reportUploadHtml = readUtf8('apps/fe/pages/report-upload.html')
assert.match(reportUploadHtml, /<title>Báo cáo sàn<\/title>/)
assert.match(reportUploadHtml, /Dữ liệu đã chuẩn hóa/)
assert.match(reportUploadHtml, /Theo dõi lệnh gần đây/)
assert.match(reportUploadHtml, /Chưa xem dữ liệu\./)
assert.doesNotMatch(reportUploadHtml, /Lưu file ở R2/)
assert.doesNotMatch(reportUploadHtml, /Lane API/)

const reportBotJs = readUtf8('apps/fe/js/reports/report-bot.js')
assert.match(reportBotJs, /Shopee ở mục này chỉ còn phần cần bot để lấy file gốc\./)
assert.match(reportBotJs, /Lazada trên màn này vẫn lấy file bằng bot trình duyệt\./)
assert.match(reportBotJs, /TikTok trên màn này vẫn dùng bot hoặc thao tác tay\./)

const reportDataLaneJs = readUtf8('apps/fe/js/reports/report-data-lane.js')
assert.match(reportDataLaneJs, /Chưa có dữ liệu để xem nhanh\./)
assert.match(reportDataLaneJs, /Đang tải dữ liệu\.\.\./)
assert.match(reportDataLaneJs, /Tổng phí sàn đã ghi nhận/)

process.stdout.write('test-report-utf8-scope: ok\n')
