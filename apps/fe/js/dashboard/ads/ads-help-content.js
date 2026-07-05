(() => {
  const Ads = window.ShvAdsUI = window.ShvAdsUI || {}
  // Operator help drawer content. Keep functions on the shared ADS UI object while the old monolith is split.
  with (Ads) {
  const ADS_HELP_ITEMS = {
    roas: {
      title: 'ROAS và ACOS',
      explain: 'ROAS cho biết một đồng chi ADS tạo ra bao nhiêu đồng doanh thu. ACOS là tỷ lệ chi ADS trên doanh thu.',
      meaning: ['ROAS cao và ACOS thấp', 'ROAS giảm nhanh hoặc ACOS tăng', 'ROAS thấp hơn ngưỡng tối thiểu'],
      action: 'Ưu tiên giữ hoặc tăng ngân sách cho dòng tốt, giảm hoặc tạm dừng dòng kém.'
    },
    acos: {
      title: 'ACOS',
      explain: 'ACOS càng thấp thì chi phí ADS trên doanh thu càng tốt.',
      meaning: ['ACOS thấp hơn biên lợi nhuận', 'ACOS tăng nhưng đơn không tăng', 'ACOS cao làm lãi sau ADS âm'],
      action: 'Kiểm tra giá vốn, khuyến mãi và giảm ngân sách nếu ACOS vượt ngưỡng.'
    },
    ads_spend: {
      title: 'Chi ADS',
      explain: 'Tổng tiền đã chi cho quảng cáo trong khoảng ngày đang chọn.',
      meaning: ['Chi tăng cùng doanh thu', 'Chi tăng nhưng ROAS giảm', 'Chi cao mà không có doanh thu'],
      action: 'Đối chiếu với doanh thu ADS và lãi sau ADS trước khi tăng ngân sách.'
    },
    ads_revenue: {
      title: 'Doanh thu ADS',
      explain: 'Doanh thu được sàn ghi nhận có liên quan đến quảng cáo.',
      meaning: ['Doanh thu tăng cùng ROAS', 'Doanh thu chững lại', 'Không có doanh thu dù vẫn chi ADS'],
      action: 'Nếu thiếu doanh thu, kéo dữ liệu ADS lại trước khi quyết định.'
    },
    profit_after_ads: {
      title: 'Lãi sau ADS',
      explain: 'Lãi còn lại sau khi trừ giá vốn và chi phí quảng cáo theo dữ liệu chuẩn.',
      meaning: ['Lãi dương ổn định', 'Lãi thấp sát ngưỡng', 'Lãi âm'],
      action: 'Không tăng ngân sách khi lãi âm hoặc thiếu giá vốn.'
    },
    stock: {
      title: 'Tồn kho',
      explain: 'Số lượng còn lại dùng để quyết định có nên tăng ADS hay không.',
      meaning: ['Còn đủ hàng', 'Sắp hết hàng', 'Hết hoặc tồn quá thấp'],
      action: 'Dừng tăng ADS nếu tồn thấp; đẩy ADS cho SKU tồn cao nhưng còn hiệu quả.'
    },
    cost: {
      title: 'Giá vốn',
      explain: 'Giá vốn lấy từ dữ liệu kho và sản phẩm để tính lãi sau ADS.',
      meaning: ['Có giá vốn rõ', 'Giá vốn cũ cần kiểm', 'Thiếu giá vốn'],
      action: 'Bổ sung giá vốn ở Nhập hàng/Product Master trước khi tự động tăng ADS.'
    },
    recommendation: {
      title: 'Khuyến nghị',
      explain: 'Khuyến nghị vận hành được đọc từ dữ liệu ADS, sản phẩm, tồn kho và tài chính.',
      meaning: ['Giữ hoặc tăng ADS', 'Theo dõi thêm', 'Giảm hoặc tạm dừng'],
      action: 'Bấm hành động riêng trên từng dòng để xem hoặc xử lý.'
    },
    sku_action: {
      title: 'Hành động SKU',
      explain: 'Nút hành động là bước vận hành an toàn cho SKU hoặc campaign đang được chọn.',
      meaning: ['Dữ liệu đủ để xử lý', 'Cần xem thêm', 'Thiếu dữ liệu hoặc bị chặn'],
      action: 'Luôn xem trước thay đổi trước khi áp dụng lên sàn.'
    },
    need_stop: {
      title: 'Không hiệu quả',
      explain: 'Campaign đang chi tiền nhưng không tạo hiệu quả đủ tốt.',
      meaning: ['Không còn nằm trong nhóm này', 'ROAS thấp', 'Lãi âm hoặc không có doanh thu'],
      action: 'Tạm dừng hoặc giảm ngân sách sau khi xem trước.'
    },
    need_reduce: {
      title: 'Cần giảm ADS',
      explain: 'Hiệu quả chưa đủ để giữ mức chi hiện tại.',
      meaning: ['ROAS cải thiện', 'ROAS dưới ngưỡng tốt', 'Chi tăng mà doanh thu không tăng'],
      action: 'Giảm nhẹ ngân sách và theo dõi lại.'
    },
    missing_cost: {
      title: 'Thiếu giá vốn',
      explain: 'Chưa có giá vốn đủ tin cậy nên không thể chốt lãi sau ADS.',
      meaning: ['Đã có giá vốn', 'Giá vốn cần kiểm', 'Thiếu giá vốn'],
      action: 'Cập nhật giá vốn trước khi bật tự động tăng ngân sách.'
    },
    low_stock: {
      title: 'Sắp hết hàng',
      explain: 'Tồn kho thấp nên tăng ADS có thể làm hết hàng nhanh.',
      meaning: ['Tồn đủ', 'Tồn thấp', 'Gần hết hàng'],
      action: 'Giảm hoặc giữ ADS, ưu tiên nhập thêm hàng.'
    },
    high_stock: {
      title: 'Tồn nhiều',
      explain: 'SKU còn nhiều hàng, có thể cân nhắc đẩy ADS nếu hiệu quả tốt.',
      meaning: ['Tồn cao và ROAS tốt', 'Tồn cao nhưng ROAS yếu', 'Tồn cao và lãi âm'],
      action: 'Chỉ tăng ngân sách khi ROAS và lãi sau ADS còn tốt.'
    },
    increase: {
      title: 'Nên tăng ADS',
      explain: 'SKU có hiệu quả tốt và còn điều kiện an toàn để tăng ngân sách.',
      meaning: ['ROAS tốt, còn lãi, còn tồn', 'Một chỉ số đang yếu', 'Thiếu giá vốn hoặc lãi âm'],
      action: 'Tăng theo giới hạn an toàn, không vượt trần ngân sách.'
    },
    negative_profit: {
      title: 'Lãi âm',
      explain: 'Sau khi trừ giá vốn và ADS, SKU đang không còn lãi.',
      meaning: ['Lãi dương', 'Lãi thấp', 'Lãi âm'],
      action: 'Dừng hoặc giảm ADS, kiểm tra giá vốn và khuyến mãi.'
    },
    keep_ads: {
      title: 'Giữ ADS',
      explain: 'SKU vẫn đang có hiệu quả đủ để tiếp tục theo dõi.',
      meaning: ['Hiệu quả ổn', 'Có dấu hiệu giảm', 'Chuyển sang lãi âm'],
      action: 'Giữ ngân sách hiện tại và xem lại ở lần đồng bộ sau.'
    }
  }

  function helpIcon(key, tone = '') {
    return `<button type="button" class="ads-help-icon ${rawEsc(tone)}" onclick="openUserHelp('${rawEsc(key)}', event)" aria-label="Giải thích ${esc(key)}" tabindex="-1">?</button>`
  }

  function helpLabel(label, key, tone = '') {
    return `<span class="ads-help-label"><span>${esc(label)}</span>${helpIcon(key, tone)}</span>`
  }

  function closeUserHelp() {
    el('adsUserHelpHost')?.remove()
  }

  function openUserHelp(key, event) {
    event?.preventDefault?.()
    event?.stopPropagation?.()
    const item = ADS_HELP_ITEMS[key]
    if (!item) return
    closeUserHelp()
    const host = document.createElement('div')
    const isMobile = window.matchMedia('(max-width: 680px)').matches
    host.id = 'adsUserHelpHost'
    host.className = `ads-help-host ${isMobile ? 'mobile' : ''}`
    const rect = event?.currentTarget?.getBoundingClientRect?.()
    const left = rect ? Math.min(window.innerWidth - 340, Math.max(12, rect.left - 18)) : 24
    const top = rect ? Math.min(window.innerHeight - 360, Math.max(12, rect.bottom + 8)) : 80
    const style = isMobile ? '' : `style="left:${Math.round(left)}px;top:${Math.round(top)}px"`
    host.innerHTML = `
      <div class="ads-help-shade" onclick="closeUserHelp()"></div>
      <section class="ads-help-popover" ${style} role="dialog" aria-modal="true" aria-label="${esc(item.title)}" onclick="event.stopPropagation()">
        <header><b>${esc(item.title)}</b><button type="button" onclick="closeUserHelp()" aria-label="Đóng">×</button></header>
        <div class="ads-help-body">
          <p>${esc(item.explain)}</p>
          <dl>
            <div><dt>Tốt khi</dt><dd>${esc(item.meaning?.[0] || 'Số liệu đang hỗ trợ quyết định vận hành.')}</dd></div>
            <div><dt>Cần chú ý khi</dt><dd>${esc(item.meaning?.[1] || 'Số liệu thay đổi bất thường.')}</dd></div>
            <div><dt>Xấu khi</dt><dd>${esc(item.meaning?.[2] || 'Số liệu làm tăng rủi ro bán lỗ hoặc hết hàng.')}</dd></div>
          </dl>
          <p><b>Bạn nên làm gì:</b> ${esc(item.action)}</p>
        </div>
        <footer>
          ${item.quick ? `<button type="button" class="ads-user-btn ghost" onclick="${rawEsc(item.quick.action)}; closeUserHelp()">${esc(item.quick.label)}</button>` : ''}
          <button type="button" class="ads-user-btn primary" onclick="closeUserHelp()">Tôi hiểu</button>
        </footer>
      </section>
    `
    document.body.appendChild(host)
  }

  Object.assign(Ads, {
    ADS_HELP_ITEMS,
    helpIcon,
    helpLabel,
    closeUserHelp,
    openUserHelp
  })
  Object.assign(window, Ads)
  }
})()
