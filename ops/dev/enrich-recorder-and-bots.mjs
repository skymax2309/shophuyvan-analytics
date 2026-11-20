import fs from 'fs';

let html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

// 1. ADD 2 MORE BOTS TO VIEW-AUTO-BOT
const bot4End = `<!-- Bot 4: Trả lời đánh giá -->`;
const additionalBots = `<!-- Bot 5: Chuẩn bị hàng loạt -->
              <div class="bottom-card">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
                  <strong style="font-size:14px; display:flex; align-items:center; gap:8px;">
                    📦 AI Tự Động Chuẩn Bị Hàng Loạt
                  </strong>
                  <input type="checkbox" checked style="width:18px; height:18px;" onchange="showToast('Đã cập nhật AI Chuẩn bị hàng')" />
                </div>
                <p style="font-size:12px; color:#64748b; margin-bottom:12px;">
                  Tự động gọi Open API Shopee, TikTok Shop để xác nhận đơn và lấy mã vận đơn (tracking code) ngay khi có đơn mới hợp lệ.
                </p>
                <div style="background:#f8fafc; padding:10px; border-radius:8px; font-size:11.5px; color:#334155;">
                  ✓ Loại trừ đơn đặt trước (Pre-order) & đơn chờ xác nhận địa chỉ<br>
                  ✓ Tự động phân luồng theo đơn 1 món / nhiều món để gom nhặt
                </div>
              </div>

              <!-- Bot 6: Chống bán vượt tồn kho -->
              <div class="bottom-card">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
                  <strong style="font-size:14px; display:flex; align-items:center; gap:8px;">
                    🔄 AI Đồng Bộ Tồn Kho & Chống Overselling
                  </strong>
                  <input type="checkbox" checked style="width:18px; height:18px;" onchange="showToast('Đã cập nhật AI Đồng bộ tồn kho')" />
                </div>
                <p style="font-size:12px; color:#64748b; margin-bottom:12px;">
                  Khi phát sinh đơn trên Shopee hoặc POS, AI tự động trừ tồn kho và cập nhật số lượng tồn khả dụng lên TikTok Shop và Lazada trong 1.5 giây.
                </p>
                <div style="background:#f8fafc; padding:10px; border-radius:8px; font-size:11.5px; color:#334155;">
                  ✓ Tự động ngắt bán (về 0) khi tồn kho đạt ngưỡng an toàn<br>
                  ✓ Nhật ký đối soát đồng bộ tồn kho chi tiết từng giây
                </div>
              </div>

              `;

if (html.includes(bot4End) && !html.includes('Bot 5: Chuẩn bị hàng loạt')) {
  html = html.replace(bot4End, additionalBots + bot4End);
  console.log('Added Bot 5 and Bot 6 to view-auto-bot');
}

// 2. ADD RECENT RECORDED VIDEOS TABLE TO VIEW-RECORDER
const recorderEndMarker = `<div style="font-size:11px; color:#64748b;">📹 JNT8827104921_0955.mp4 (3.8 MB)</div>
        </div>
      </div>
    </div>
  </div>`;

const newRecorderTable = `<div style="font-size:11px; color:#64748b;">📹 JNT8827104921_0955.mp4 (3.8 MB)</div>
        </div>
      </div>
    </div>

    <!-- RECENT RECORDED PACKING VIDEOS TABLE -->
    <div class="feature-card" style="margin-top:16px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
        <h3 style="font-size:14px; font-weight:700;">Danh Sách Video Đóng Hàng Gần Đây (Bằng Chứng Pháp Lý)</h3>
        <span style="font-size:12px; color:#64748b;">Dung lượng lưu trữ: <strong>48/500 video (2.4 GB / 25 GB)</strong></span>
      </div>
      <div class="table-wrap">
        <table class="custom-table">
          <thead>
            <tr>
              <th>Xem Trước</th>
              <th>Mã Vận Đơn</th>
              <th>Mã Đơn Hàng</th>
              <th>Kênh Bán</th>
              <th>Thời Lượng</th>
              <th>Dung Lượng</th>
              <th>Thời Gian Ghi</th>
              <th style="text-align:right;">Thao Tác</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><span style="display:inline-block; padding:4px 8px; background:#0f172a; color:#38bdf8; border-radius:4px; font-size:11px; font-weight:700;">▶ PREVIEW</span></td>
              <td><strong style="color:var(--primary);">SPXNVN029918291</strong></td>
              <td>261118SKU881</td>
              <td><span class="platform-chip shopee">Shopee</span></td>
              <td>00:00:24</td>
              <td>4.2 MB</td>
              <td>08:15 19/11/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Đang phát video đóng gói SPXNVN029918291...')">👁️ Xem</button>
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Đang tải video về máy để khiếu nại...')">📥 Tải về</button>
              </td>
            </tr>
            <tr>
              <td><span style="display:inline-block; padding:4px 8px; background:#0f172a; color:#38bdf8; border-radius:4px; font-size:11px; font-weight:700;">▶ PREVIEW</span></td>
              <td><strong style="color:var(--primary);">JNT8827104921</strong></td>
              <td>261117TT99210</td>
              <td><span class="platform-chip tiktok">TikTok</span></td>
              <td>00:00:32</td>
              <td>5.1 MB</td>
              <td>08:42 19/11/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Đang phát video đóng gói JNT8827104921...')">👁️ Xem</button>
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Đang tải video về máy để khiếu nại...')">📥 Tải về</button>
              </td>
            </tr>
            <tr>
              <td><span style="display:inline-block; padding:4px 8px; background:#0f172a; color:#38bdf8; border-radius:4px; font-size:11px; font-weight:700;">▶ PREVIEW</span></td>
              <td><strong style="color:var(--primary);">SPXNVN01928310</strong></td>
              <td>#SPX881201VN</td>
              <td><span class="platform-chip shopee">Shopee</span></td>
              <td>00:00:18</td>
              <td>3.4 MB</td>
              <td>14:10 18/11/2026</td>
              <td style="text-align:right;">
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Đang phát video đóng gói SPXNVN01928310...')">👁️ Xem</button>
                <button class="btn btn-outline" style="padding:4px 8px; font-size:11px;" onclick="showToast('Đang tải video về máy để khiếu nại...')">📥 Tải về</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>`;

if (html.includes(recorderEndMarker)) {
  html = html.replace(recorderEndMarker, newRecorderTable);
  console.log('Added recorded packing videos table to view-recorder');
}

fs.writeFileSync('D:/OmiHub/dashboard.html', html, 'utf8');
console.log('Saved enriched dashboard.html');
