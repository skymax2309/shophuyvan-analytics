function catalogOutletEligibilityTone(status) {
    if (status === 'eligible') return { tone: '#166534', bg: '#dcfce7', border: '#86efac', label: 'Outlet/Mart khả dụng' };
    if (status === 'blocked') return { tone: '#b91c1c', bg: '#fee2e2', border: '#fca5a5', label: 'Outlet/Mart đang chặn' };
    if (status === 'unknown') return { tone: '#92400e', bg: '#fef3c7', border: '#fcd34d', label: 'Outlet/Mart chờ xác nhận' };
    return null;
}

window.renderCatalogOutletEligibilityBanner = function(eligibility = {}) {
    const status = String(eligibility.eligibility_status || '').toLowerCase();
    const meta = catalogOutletEligibilityTone(status);
    if (!meta) return '';
    const detail = String(eligibility.block_message || (status === 'eligible'
        ? 'Shop đã đủ điều kiện lane Outlet/Mart.'
        : status === 'blocked'
            ? 'Product Core đang chặn lane Outlet/Mart cho shop này.'
            : 'Product Core chưa xác nhận xong lane Outlet/Mart.'));
    return `
        <div style="margin-bottom:10px;padding:10px 12px;border:1px solid ${meta.border};border-radius:10px;background:${meta.bg};color:${meta.tone};font-size:13px;font-weight:800;">
            ${escapeHtml(meta.label)}: ${escapeHtml(detail)}
        </div>
    `;
};
