import fs from 'fs';

let html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

html = html.replace('class="dot-shipxanh"', 'class="dot-omihub"');
html = html.replace("state.brandTheme = isShipxanh ? 'omihub' : 'shipxanh';", "state.brandTheme = 'omihub';");
html = html.replace("const isShipxanh = false;", "// OmiHub Signature Brand");

// Check the topbar right section for theme toggle button
const topbarMatch = html.match(/<button class="quick-btn"[^>]*theme-toggle-btn[^>]*>[\s\S]*?<\/button>/);
if (topbarMatch) {
  console.log('Found theme toggle button:', topbarMatch[0]);
  const newBadge = `<div class="theme-chip-badge" style="display:flex; align-items:center; gap:8px; background:rgba(255,255,255,0.08); border:1px solid rgba(255,255,255,0.15); padding:5px 12px; border-radius:20px; font-size:12px; color:#fff; font-weight:600;">
        <span style="width:8px; height:8px; border-radius:50%; background:#FF6B00; box-shadow:0 0 8px #FF6B00;"></span>
        <span>OmiHub Signature Pro</span>
      </div>`;
  html = html.replace(topbarMatch[0], newBadge);
}

fs.writeFileSync('D:/OmiHub/dashboard.html', html, 'utf8');
console.log('Done!');
