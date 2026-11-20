import fs from 'fs';

let text = fs.readFileSync('D:/OmiHub/docs/specifications/SHIPXANH_OMIHUB_FULL_FEATURE_SPECIFICATION.md', 'utf8');

text = text.replace(/# ĐẶC TẢ CHI TIẾT TÍNH NĂNG VÀ LUỒNG VẬN HÀNH HỆ THỐNG OMIHUB \/ SHIPXANH ERP/g, '# ĐẶC TẢ CHI TIẾT TÍNH NĂNG VÀ LUỒNG VẬN HÀNH HỆ THỐNG OMIHUB ERP');
text = text.replace(/toàn bộ 19 màn hình tính năng ShipXanh ERP & OmiHub/g, 'toàn bộ 19 màn hình tính năng chuẩn của OmiHub ERP');
text = text.replace(/Hệ thống OmiHub \/ ShipXanh ERP là nền tảng/g, 'Hệ thống OmiHub ERP là nền tảng');

fs.writeFileSync('D:/OmiHub/docs/specifications/SHIPXANH_OMIHUB_FULL_FEATURE_SPECIFICATION.md', text, 'utf8');
console.log('Cleaned specification file!');
