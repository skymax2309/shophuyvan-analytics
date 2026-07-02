window.exportSkuExcel = function() {
  const date = new Date();
  const ymd = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('');
  let csv = "SKU,Tên sản phẩm,Mã SP Gốc (Parent),Vốn hóa đơn (đ),Vốn thực tế (đ),Tồn kho,Tồn kho an toàn,Là Combo (1/0),Thành phần Combo\n";
  window.allSkus.forEach(p => {
    csv += `"${(p.sku||"")}", "${(p.product_name||"")}", "${(p.parent_sku||"")}", ${p.cost_invoice||0}, ${p.cost_real||0}, ${p.stock||0}, ${p.min_stock||0}, ${p.is_combo||0}, "${(p.combo_items||"").replace(/"/g, '""')}"\n`;
  });
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `danh-sach-san-pham-${ymd}.csv`; a.click(); showToast("Đã xuất dữ liệu.");
}

window.importBulkExcel = async function(input) {
    const file = input.files[0]; if (!file) return; showToast("Đang đọc tệp dữ liệu...");
    const reader = new FileReader();
    reader.onload = async function(e) {
        try {
            const data = new Uint8Array(e.target.result); const workbook = XLSX.read(data, {type: 'array'});
            const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
            if (rows.length === 0) throw new Error("File trống!");
            const payload = rows.map(r => ({
                sku: String(r['SKU'] || r['sku'] || '').trim(), product_name: r['Tên sản phẩm'] || "", parent_sku: r['Mã SP Gốc (Parent)'] || null,
                cost_invoice: parseFloat(r['Vốn hóa đơn (đ)']) || 0, cost_real: parseFloat(r['Vốn thực tế (đ)']) || 0, stock: parseInt(r['Tồn kho']) || 0, is_combo: parseInt(r['Là Combo (1/0)']) || 0, combo_items: r['Thành phần Combo'] || null
            })).filter(r => r.sku !== '');
            const res = await fetch(API + "/api/products/bulk-import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: payload }) });
            if (!res.ok) throw new Error(await res.text());
            showToast("Đã nhập dữ liệu thành công."); input.value = ""; loadSkus();
        } catch (err) { showToast(window.skuErr('import'), true); input.value = ""; }
    };
    reader.readAsArrayBuffer(file);
}

window.updateSkuBulkDeleteUI = function() {
    const count = document.querySelectorAll('.sku-chk:checked').length;
    const show = count > 0 ? 'inline-block' : 'none';
    if (document.getElementById('btnBulkDeleteSku')) document.getElementById('btnBulkDeleteSku').style.display = show;
    if (document.getElementById('btnBulkGroupParent')) document.getElementById('btnBulkGroupParent').style.display = show;
    if (document.getElementById('btnBulkUngroup')) document.getElementById('btnBulkUngroup').style.display = show;
}

window.promptGroupParent = async function() {
    const skus = Array.from(document.querySelectorAll('.sku-chk:checked')).map(cb => cb.dataset.sku); if (!skus.length) return;
    const parentSku = prompt(`Nhập mã sản phẩm gốc:`); if (!parentSku) return;
    const parentName = prompt(`Nhập tên nhóm sản phẩm:`, "Sản phẩm " + parentSku);
    try {
        const res = await fetch(API + '/api/products/group-parent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parent_sku: parentSku.trim(), parent_name: parentName, child_skus: skus }) });
        if (!res.ok) throw new Error('merge_failed');
        showToast(`Đã gộp sản phẩm thành công.`);
        loadSkus();
    } catch (e) { showToast(window.skuErr('merge'), true); }
}

window.bulkUngroup = async function() {
    const skus = Array.from(document.querySelectorAll('.sku-chk:checked')).map(cb => cb.dataset.sku); if (!skus.length) return;
    if (!confirm(`Tách ${skus.length} mã sản phẩm khỏi nhóm này?`)) return;
    try {
        const res = await fetch(API + '/api/products/ungroup-parent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ child_skus: skus }) });
        if (!res.ok) throw new Error('split_failed');
        showToast(`Đã tách nhóm sản phẩm.`);
        loadSkus();
    } catch (e) { showToast(window.skuErr('split'), true); }
}

window.bulkDeleteSkus = async function() {
    const skus = Array.from(document.querySelectorAll('.sku-chk:checked')).map(cb => cb.dataset.sku); if (!skus.length) return;
    if (!confirm(`Xóa vĩnh viễn ${skus.length} sản phẩm đã chọn?`)) return;
    try {
        const res = await fetch(API + '/api/products/bulk', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ skus }) });
        if (!res.ok) throw new Error('delete_failed');
        showToast(`Đã xóa ${skus.length} sản phẩm.`);
        loadSkus();
    } catch (e) { showToast(window.skuErr('delete'), true); }
}

window.toggleAllCheck = function(checked) {
    const containerId = window._currentSkuTab === 'combo' ? 'skuComboTable' : (window._currentSkuTab === 'has-price' ? 'skuHasPriceTable' : (window._currentSkuTab === 'missing-map' ? 'skuMissingMapTable' : 'skuNoPriceTable'));
    document.querySelectorAll(`#${containerId} .sku-chk`).forEach(c => c.checked = checked); updateSkuBulkDeleteUI();
}
