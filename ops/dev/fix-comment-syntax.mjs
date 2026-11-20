import fs from 'fs';

let html = fs.readFileSync('D:/OmiHub/dashboard.html', 'utf8');

// Replace "==== <div class="view-panel" with "==== -->\n          <div class="view-panel"
html = html.replace(/(=+)\s*<div class="view-panel" id="view-pos-list"/g, '$1 -->\n          <div class="view-panel" id="view-pos-list"');
html = html.replace(/(=+)\s*<div class="view-panel" id="view-stock-warning"/g, '$1 -->\n          <div class="view-panel" id="view-stock-warning"');
html = html.replace(/(=+)\s*<div class="view-panel" id="view-import-orders"/g, '$1 -->\n          <div class="view-panel" id="view-import-orders"');
html = html.replace(/(=+)\s*<div class="view-panel" id="view-customer-list"/g, '$1 -->\n          <div class="view-panel" id="view-customer-list"');

fs.writeFileSync('D:/OmiHub/dashboard.html', html, 'utf8');
console.log('Fixed comment closings for all 4 views!');
