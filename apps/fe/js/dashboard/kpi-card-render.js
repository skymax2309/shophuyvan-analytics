(function () {
  const toNumber = (value) => Number(value || 0)
  const viCount = (value) => toNumber(value).toLocaleString("vi-VN")
  const detailToneClass = (color) => {
    if (color === "#ef4444") return " is-danger"
    if (color === "#10b981" || color === "#16a34a") return " is-success"
    if (color === "#f59e0b" || color === "#b45309") return " is-warning"
    if (color === "#6b7280" || color === "#64748b") return " is-muted"
    return ""
  }
  const feeSourceClass = (row) => {
    const source = String(row?.source || "").toLowerCase()
    if (source === "api" || source === "ads_snapshot") return " is-api"
    if (source === "cost_setting") return " is-cost-setting"
    if (source === "fallback" || row?.confidence === "estimated") return " is-fallback"
    return " is-core"
  }
  const financeText = (value, fallback = "") => {
    const helper = window.SHV_KPI_CORE?.operatorFinanceText
    if (typeof helper === "function") return helper(value, fallback)
    return String(value || fallback || "").trim()
  }

  function makeHelpers(ctx) {
    const fmt = ctx.fmt
    const fmtShort = ctx.fmtShort
    let cardIndex = 0
    const pct = (value, base) => base > 0 ? (value / base * 100).toFixed(1) + "%" : "-"
    const pcOrder = (value) => pct(value, ctx.rev)
    const pcReport = (value) => pct(value, ctx.revBC)

    const section = (label) =>
      `<div class="profit-kpi-detail-section">${label}</div>`

    const row = (label, value, percent = "", color = "") =>
      `<div class="profit-kpi-detail-row">
        <span>${label}</span>
        <span class="profit-kpi-detail-metrics">
          ${percent ? `<span class="profit-kpi-detail-percent">${percent}</span>` : ""}
          <span class="profit-kpi-detail-value${detailToneClass(color)}">${value}</span>
        </span>
      </div>`

    const rowBold = (label, value, percent = "", color = "") =>
      `<div class="profit-kpi-detail-row profit-kpi-detail-row-strong">
        <span>${label}</span>
        <span class="profit-kpi-detail-metrics">
          ${percent ? `<span class="profit-kpi-detail-percent">${percent}</span>` : ""}
          <span class="profit-kpi-detail-value${detailToneClass(color)}">${value}</span>
        </span>
      </div>`

    const card = (color, icon, label, value, sub, detail = "") => {
      const detailId = detail ? `profit-kpi-detail-panel-${++cardIndex}` : ""
      const detailAttrs = detail
        ? ` data-kpi-detail-card="true" role="button" tabindex="0" aria-expanded="false" aria-controls="${detailId}"`
        : ""
      return `<div class="kpi profit-kpi-card ${color}${detail ? ' profit-kpi-card-clickable' : ''}"${detailAttrs}>
        <div class="kpi-icon">${icon}</div>
        <div class="kpi-label">${label}${detail ? ' <span class="profit-kpi-detail-toggle">▼ chi tiết</span>' : ""}</div>
        <div class="kpi-value">${value}</div>
        <div class="kpi-sub">${sub}</div>
        ${detail ? `<div id="${detailId}" class="kd profit-kpi-detail-panel" hidden>${detail}</div>` : ""}
      </div>`
    }

    return { fmt, fmtShort, pct, pcOrder, pcReport, section, row, rowBold, card }
  }

  function shopBreakdown(ctx, type, h) {
    const shops = Array.isArray(ctx.dash.shop_breakdown) ? ctx.dash.shop_breakdown : []
    if (!shops.length) return ""
    return `${h.section("Chi tiết theo shop")}
      ${shops.map((shop) => {
        const valid = toNumber(shop.shop_success_orders ?? shop.shop_orders)
        const total = toNumber(shop.shop_total_orders ?? shop.shop_orders)
        const cancel = toNumber(shop.shop_cancel_orders)
        const returned = toNumber(shop.shop_return_orders)
        const shipping = toNumber(shop.shop_shipping_orders)
        const orderText = total && total !== valid
          ? `${viCount(valid)} hợp lệ / ${viCount(total)} tổng`
          : `${viCount(valid)} đơn`
        const notes = []
        if (shipping) notes.push(`đang giao ${viCount(shipping)}`)
        if (cancel || returned) notes.push(`hủy ${viCount(cancel)} · hoàn ${viCount(returned)}`)
        const revenue = toNumber(shop.shop_revenue || 0)
        const importRevenue = toNumber(shop.shop_import_revenue || 0)
        const actualIncome = toNumber(shop.shop_actual_income || 0)
        const sourceLabel = shop.shop_revenue_source === "order_finance_core"
          ? (shop.shop_finance_confidence === "mixed" ? "Đã chuẩn hóa + bổ sung" : "Đã chuẩn hóa")
          : "Import"
        const revenueSub = type === "revenue"
          ? `${importRevenue && Math.abs(importRevenue - revenue) > 1 ? `<span class="profit-kpi-detail-note">Import ${h.fmt(importRevenue)}</span>` : ""}${actualIncome && Math.abs(actualIncome - revenue) > 1 ? `<span class="profit-kpi-detail-note">Thực nhận ${h.fmt(actualIncome)}</span>` : ""}<span class="profit-kpi-detail-note profit-kpi-detail-note-muted">${sourceLabel}</span>`
          : ""
        return `<div class="profit-kpi-shop-row">
          <span title="${shop.shop || ""}" class="profit-kpi-shop-label">${shop.shop || "Chưa rõ"}</span>
          ${type === "orders"
            ? `<span class="profit-kpi-shop-value profit-kpi-shop-value-orders">${orderText}${notes.length ? `<span class="profit-kpi-detail-note">${notes.join(" · ")}</span>` : ""}</span>`
            : `<span class="profit-kpi-shop-value profit-kpi-shop-value-revenue">${h.fmt(revenue)}${revenueSub}</span>`}
        </div>`
      }).join("")}`
  }

  function reportShopBreakdown(ctx, h) {
    const shops = Array.isArray(ctx.rptSum?.shops) ? ctx.rptSum.shops : []
    if (!shops.length) return ""
    return `${h.section("Chi tiết theo shop báo cáo")}
      ${shops.map((shop) => {
        const revenue = toNumber(shop.net_product_revenue || shop.gross_revenue)
        const refund = toNumber(shop.refund_amount)
        const sub = refund ? `<span class="profit-kpi-detail-note profit-kpi-detail-note-danger">Hoàn/hủy ${h.fmt(refund)}</span>` : ""
        return `<div class="profit-kpi-shop-row">
          <span title="${shop.shop || ""}" class="profit-kpi-shop-label">${shop.shop || "Chưa rõ"}</span>
          <span class="profit-kpi-shop-value profit-kpi-shop-value-revenue">${h.fmt(revenue)}${sub}</span>
        </div>`
      }).join("")}`
  }

  function cancelDetail(ctx, h) {
    const rows = Array.isArray(ctx.cancelStats) ? ctx.cancelStats : []
    const cancels = rows.filter((row) => row.order_type === "cancel")
    const returns = rows.filter((row) => row.order_type === "return")
    const allOrders = ctx.allOrders || 1
    const reasonText = (row) => row.cancel_reason_vi || row.cancel_reason_label || row.cancel_reason || "Không rõ lý do"
    const platformBadge = (row) =>
      `<span class="profit-platform-pill profit-platform-pill-${row.platform || "unknown"}">${String(row.platform || "").toUpperCase()}</span>`

    return `${h.section("Lý do hủy đơn")}
      ${cancels.length ? cancels.map((row) => `
        <div class="profit-kpi-status-row">
          <span class="profit-kpi-status-label">${platformBadge(row)} ${reasonText(row)}</span>
          <span class="profit-kpi-status-value">${viCount(row.total_orders)} đơn</span>
        </div>`).join("") : '<div class="profit-kpi-empty-note">Không có đơn hủy</div>'}
      ${h.section("Đơn trả hàng / hoàn tiền")}
      ${returns.length ? returns.map((row) => `
        <div class="profit-kpi-status-row">
          <span class="profit-kpi-status-label">${platformBadge(row)} ${viCount(row.total_orders)} đơn (${h.pct(row.total_orders, allOrders)})</span>
          <span class="profit-kpi-status-value profit-kpi-status-value-danger">${h.fmt(row.total_revenue || 0)}</span>
        </div>`).join("") : '<div class="profit-kpi-empty-note">Không có đơn hoàn</div>'}`
  }

  function operationCostDetail(ctx, h) {
    const costs = Array.isArray(ctx.opCosts) ? ctx.opCosts : []
    const opsComponents = Array.isArray(ctx.t1_ops_components) ? ctx.t1_ops_components : []
    if (!costs.length && !opsComponents.length) return '<div class="profit-kpi-empty">Chưa có chi phí vận hành</div>'
    const costRows = costs.map((cost) => `
      <div class="profit-kpi-cost-row">
        <div class="profit-kpi-cost-head">
          <span>${cost.cost_name || cost.cost_key}${cost.shop ? ` <span class="profit-kpi-shop-pill">${cost.shop}</span>` : ""}</span>
          <span class="profit-kpi-cost-value">${cost.actual_amount >= 1000 ? h.fmtShort(cost.actual_amount) : h.fmt(cost.actual_amount || 0)}</span>
        </div>
        <div class="profit-kpi-cost-note">
          ${h.fmtShort(cost.cost_value)}/${cost.calc_type === "per_month" ? "tháng" : "đơn"}
          ${cost.calc_type === "per_month"
            ? ` × ${Number(cost.months || 0).toFixed(1)} tháng${cost.note && cost.note !== "toàn bộ" ? ` × ${cost.note}` : ""}`
            : ` × ${viCount(cost.total_orders)} đơn = ${h.fmt(cost.actual_amount || 0)}đ`}
        </div>
      </div>`).join("")
    const opsRows = opsComponents.length
      ? `${h.section("ADS / PiShip ngoài ví")}${opsComponents.map((row) => h.row(`${row.label}${feeSourceBadge(row)}`, h.fmt(toNumber(row.value)), "", "#b45309")).join("")}`
      : ""
    return costRows + opsRows +
      `${ctx.opPackagingTotal ? `<div class="profit-kpi-detail-note profit-kpi-detail-note-warning">Phí đóng gói ${h.fmtShort(ctx.opPackagingTotal)} nằm trong phí vận hành, không phải phí sàn.</div>` : ""}
       ${h.rowBold("Tổng phí vận hành", h.fmtShort(ctx.t1_ops_total || ctx.opDisplayTotal), "", "#16a34a")}`
  }

  function tabButtons() {
    return `<div class="profit-switcher">
      <button id="tabBtn1" type="button" class="profit-switcher-button active" onclick="switchDashTab(1)">📦 Theo Đơn Import</button>
      <button id="tabBtn2" type="button" class="profit-switcher-button" onclick="switchDashTab(2)">📄 Theo Báo Cáo Sàn</button>
    </div>`
  }

  function feeSourceBadge(row) {
    const source = String(row?.source || '').toLowerCase()
    const label = financeText(
      row?.source_label
        || (source === 'api' ? 'Sàn'
          : source === 'ads_snapshot' ? 'ADS'
            : source === 'cost_setting' ? 'Cài đặt'
              : source === 'fallback' || row?.confidence === 'estimated' ? 'Ước tính'
                : 'Đã chuẩn hóa')
    )
    return `<span class="profit-kpi-source-badge${feeSourceClass(row)}">${label}</span>`
  }

  function coreFeeRows(ctx, h) {
    const rows = Array.isArray(ctx.t1_fee_components) ? ctx.t1_fee_components : []
    if (!rows.length) return ''
    return rows.map((row) => {
      const value = toNumber(row.value)
      const color = row.source === 'fallback' || row.confidence === 'estimated'
        ? '#b45309'
        : value > 0 ? '#ef4444' : '#64748b'
      return h.row(`${row.label}${feeSourceBadge(row)}`, h.fmt(value), h.pcOrder(value), color)
    }).join('')
  }

  function discountRows(ctx, h, mode) {
    const pc = mode === "report" ? h.pcReport : h.pcOrder
    if (mode === "order") {
      const rows = Array.isArray(ctx.t1_discount_components) ? ctx.t1_discount_components : []
      if (rows.length) {
        return rows.map((row) => h.row(`${row.label}${feeSourceBadge(row)}`, h.fmt(toNumber(row.value)), pc(toNumber(row.value)), "#6b7280")).join("")
      }
      return [
        ["Giảm giá của shop", ctx.t1_disc],
        ["Sàn tài trợ / Voucher sàn", ctx.t1_disc_shopee],
        ["Combo / khuyến mại khác", ctx.t1_disc_combo],
      ].filter(([, value]) => toNumber(value) > 0).map(([label, value]) => h.row(label, h.fmt(value), pc(value), "#6b7280")).join("")
    }
    return toNumber(ctx.t2_cofund) > 0
      ? h.row("Sàn tài trợ / Voucher sàn", h.fmt(ctx.t2_cofund), pc(ctx.t2_cofund), "#6b7280")
      : ""
  }

  function feeRows(ctx, h, mode) {
    const pc = mode === "report" ? h.pcReport : h.pcOrder
    if (mode === "order") {
      const rows = coreFeeRows(ctx, h)
      if (rows) return rows
    }
    const rows = mode === "report"
      ? [
          ["Phí cố định", ctx.t2_comm],
          ["Phí dịch vụ", ctx.t2_svc], ["Phí thanh toán", ctx.t2_pay], ["Tiếp thị liên kết", ctx.t2_aff],
          ["Phí ADS", ctx.t2_ads], ["PiShip", ctx.t2_pish],
        ]
      : [
          ["Phí cố định / hoa hồng", ctx.t1_comm], ["Phí dịch vụ", ctx.t1_svc], ["Phí thanh toán", ctx.t1_pay],
          ["Tiếp thị liên kết", ctx.t1_aff], ["Phí ADS", ctx.t1_ads], ["PiShip", ctx.t1_pish],
          ["Xử lý / fulfillment", ctx.t1_handling], ["Vận chuyển / logistics", ctx.t1_shipping],
          ["Thuế VAT sàn khấu trừ", ctx.t1_fee_tax_vat], ["Thuế PIT sàn khấu trừ", ctx.t1_fee_tax_pit],
        ]
    return rows.map(([label, value]) => h.row(label, h.fmt(value), pc(value))).join("")
  }

  function tab1(ctx, h) {
    const excluded = Math.max(0, ctx.allOrders - ctx.totalOrders)
    const opsTotal = toNumber(ctx.t1_ops_total ?? ctx.opTotal)
    const actualIncome = toNumber(ctx.dash?.total_actual_income || ctx.dash?.order_finance_core?.summary?.actual_income)
    const importRevenue = toNumber(ctx.dash?.total_import_revenue || ctx.dash?.revenue_normal)
    const revenueDetail = [
      h.row("Doanh thu hợp lệ", h.fmt(ctx.rev)),
      actualIncome && Math.abs(actualIncome - ctx.rev) > 1 ? h.row("Thực nhận/settlement", h.fmt(actualIncome), "", "#6b7280") : "",
      importRevenue && Math.abs(importRevenue - ctx.rev) > 1 ? h.row("DT nhập đơn", h.fmt(importRevenue), "", "#6b7280") : "",
      h.row("Đơn hủy/hoàn đã loại", `${viCount(excluded)} đơn`, "", "#6b7280"),
      shopBreakdown(ctx, "revenue", h)
    ].join("")
    return `<div id="dashTab1" class="profit-dash-tab-panel is-active">
      ${h.card("blue", "📦", "Đơn bán hợp lệ", viCount(ctx.totalOrders),
        `Tổng ${viCount(ctx.allOrders)} đơn · Hủy ${viCount(ctx.cancelOrders)} · Hoàn ${viCount(ctx.returnOrders)}`,
        shopBreakdown(ctx, "orders", h))}
      ${h.card("green", "💰", "Doanh thu hợp lệ", h.fmtShort(ctx.rev), "Đã chuẩn hóa từ dữ liệu tài chính, không phải tiền về ví",
        revenueDetail)}
      ${h.card("purple", "📄", "Lãi Hóa Đơn", h.fmtShort(ctx.t1_lhd), "DT − Vốn HĐ − Khấu trừ − Vận hành",
        `${h.row("Doanh thu", h.fmt(ctx.rev))}${h.row("− Vốn hóa đơn", h.fmt(ctx.dash.total_cost_invoice || 0), h.pcOrder(ctx.dash.total_cost_invoice || 0), "#ef4444")}${h.row("− Chi phí vận hành/ADS/PiShip", h.fmt(opsTotal), h.pcOrder(opsTotal), "#ef4444")}${h.row("− Tổng khấu trừ", h.fmt(ctx.t1_fee), h.pcOrder(ctx.t1_fee), "#ef4444")}${h.rowBold("= Lãi Hóa Đơn", h.fmt(ctx.t1_lhd), h.pcOrder(ctx.t1_lhd), ctx.t1_lhd >= 0 ? "#10b981" : "#ef4444")}`)}
      ${h.card("teal", "🏦", "Lãi Thực Tế", h.fmtShort(ctx.t1_ltt), "DT − Vốn thực − Khấu trừ − Thuế 1.5%",
        `${h.row("Doanh thu", h.fmt(ctx.rev))}${h.row("− Vốn thực tế", h.fmt(ctx.dash.total_cost_real || 0), h.pcOrder(ctx.dash.total_cost_real || 0), "#ef4444")}${h.row("− Chi phí vận hành/ADS/PiShip", h.fmt(opsTotal), h.pcOrder(opsTotal), "#ef4444")}${h.row("− Tổng khấu trừ", h.fmt(ctx.t1_fee), h.pcOrder(ctx.t1_fee), "#ef4444")}${h.row("− Thuế khoán 1.5%", h.fmt(ctx.t1_tax_flat), "1.5%", "#ef4444")}${h.rowBold("= Lãi Thực Tế", h.fmt(ctx.t1_ltt), h.pcOrder(ctx.t1_ltt), ctx.t1_ltt >= 0 ? "#10b981" : "#ef4444")}`)}
      ${h.card("teal", "💎", "Lãi TT (Thuế LN 17%)", h.fmtShort(ctx.t1_ltt_hd), "DT − Vốn thực − Khấu trừ − Thuế LN 17%",
        `${h.row("Doanh thu", h.fmt(ctx.rev))}${h.row("− Vốn thực tế", h.fmt(ctx.dash.total_cost_real || 0), h.pcOrder(ctx.dash.total_cost_real || 0), "#ef4444")}${h.row("− Chi phí vận hành/ADS/PiShip", h.fmt(opsTotal), h.pcOrder(opsTotal), "#ef4444")}${h.row("− Tổng khấu trừ", h.fmt(ctx.t1_fee), h.pcOrder(ctx.t1_fee), "#ef4444")}${h.row("− Thuế LN 17%", h.fmt(ctx.t1_tax_ln), h.pct(ctx.t1_tax_ln, ctx.rev), "#ef4444")}${h.rowBold("= Lãi sau thuế 17%", h.fmt(ctx.t1_ltt_hd), h.pcOrder(ctx.t1_ltt_hd), ctx.t1_ltt_hd >= 0 ? "#10b981" : "#ef4444")}`)}
      ${h.card("orange", "📦", "Vốn Hóa Đơn", h.fmtShort(ctx.dash.total_cost_invoice || 0), `Thực tế: ${h.fmtShort(ctx.dash.total_cost_real || 0)}`)}
      ${h.card("orange", "💵", "Vốn Thực Tế", h.fmtShort(ctx.dash.total_cost_real || 0), `HĐ: ${h.fmtShort(ctx.dash.total_cost_invoice || 0)}`)}
      ${h.card("orange", "🏪", "Tổng khấu trừ", h.fmtShort(ctx.t1_fee), ctx.t1_fee_using_fallback ? `Đã tách ${h.fmtShort(ctx.t1_fee_detail)} · còn chờ phân loại ${h.fmtShort(ctx.t1_fee_unbucketed)}` : financeText(ctx.t1_fee_source_note),
        `${h.section("Điều chỉnh doanh thu (không thuộc Phí sàn)")}${discountRows(ctx, h, "order") || '<div class="profit-kpi-empty-note">Không có voucher/giảm giá</div>'}${h.section(`Khấu trừ đã chuẩn hóa · % tính trên ${ctx.t1_fee_basis_label || "Người mua thanh toán"}`)}${feeRows(ctx, h, "order")}${h.section("Nguồn dữ liệu")}${ctx.t1_fee_core?.summary?.source_label ? h.row("Nguồn phí", financeText(ctx.t1_fee_core.summary.source_label)) : ""}${h.row("Dòng đã có chi tiết phí", `${ctx.t1_fee_detail_orders}/${ctx.t1_fee_scope_orders || ctx.t1_fee_detail_orders} đơn`)}${ctx.dash.total_ads_snapshot_rows ? h.row("Dòng chi ADS đã ghi nhận", `${ctx.dash.total_ads_snapshot_rows} dòng`) : ""}${ctx.t1_fee_using_fallback ? h.row("Khấu trừ chờ phân loại", h.fmt(ctx.t1_fee_unbucketed), h.pcOrder(ctx.t1_fee_unbucketed), "#b45309") : ""}${h.rowBold("Tổng khấu trừ", h.fmt(ctx.t1_fee), h.pcOrder(ctx.t1_fee))}`)}
      ${h.card("red", "🧾", "Thuế", h.fmtShort(ctx.t1_tax_flat), `Thuế LN 17%: ${h.fmtShort(ctx.t1_tax_ln)}`,
        `${h.row("Thuế khoán 1.5%", h.fmt(ctx.t1_tax_flat), "1.5%", "#ef4444")}${h.row("Thuế lợi nhuận 17%", h.fmt(ctx.t1_tax_ln), h.pct(ctx.t1_tax_ln, ctx.rev), "#ef4444")}${h.rowBold("Tổng thuế", h.fmt(ctx.t1_tax_flat + ctx.t1_tax_ln), "", "#ef4444")}`)}
      ${h.card("red", "⚠️", "Tỷ Lệ Hủy / Hoàn", h.pct(ctx.cancelOrders + ctx.returnOrders, ctx.allOrders), `Hủy: ${ctx.cancelOrders || 0} | Hoàn: ${ctx.returnOrders || 0}`, cancelDetail(ctx, h))}
      ${h.card("", "🏭", "Chi Phí Vận Hành", h.fmtShort(opsTotal), ctx.opPackagingTotal ? `Đóng gói ${h.fmtShort(ctx.opPackagingTotal)} nằm ngoài phí sàn` : `Kỳ này: ${(ctx.opCosts || []).length} khoản`, operationCostDetail(ctx, h))}
    </div>`
  }

  function tab2(ctx, h) {
    if (!ctx.revBC) {
      return `<div id="dashTab2" class="profit-dash-tab-panel"><div class="profit-report-empty-state"><div class="profit-report-empty-icon">📄</div><div class="profit-report-empty-title">Chưa có dữ liệu báo cáo sàn</div><div class="profit-report-empty-copy">Upload file báo cáo sàn để xem thống kê chi tiết.</div></div></div>`
    }
    return `<div id="dashTab2" class="profit-dash-tab-panel"><div class="profit-dash-tab-panel is-active">
      ${h.card("blue", "📦", "Đơn bán hợp lệ", viCount(ctx.totalOrders), `Tổng ${viCount(ctx.allOrders)} đơn · Hủy ${viCount(ctx.cancelOrders)} · Hoàn ${viCount(ctx.returnOrders)}${ctx.shippingOrders ? ` · đang giao ${viCount(ctx.shippingOrders)}` : ""}`, shopBreakdown(ctx, "orders", h))}
      ${h.card("green", "💰", "Doanh Thu (Báo Cáo)", h.fmtShort(ctx.revBC), h.fmt(ctx.revBC), `${h.row("DT báo cáo ròng", h.fmt(ctx.revBC))}${h.row("DT báo cáo gốc", h.fmt(ctx.revBCGross || ctx.revBC), "", "#6b7280")}${h.row("Hoàn/hủy đã trừ", h.fmt(ctx.t2_refund || 0), "", "#ef4444")}${h.row("DT đơn import", h.fmt(ctx.rev), "", "#6b7280")}${h.row("Chênh lệch", h.fmt(ctx.revBC - ctx.rev), "", Math.abs(ctx.revBC - ctx.rev) < 10000 ? "#10b981" : "#f59e0b")}${reportShopBreakdown(ctx, h)}`)}
      ${h.card("purple", "📄", "Lãi Hóa Đơn (BC)", h.fmtShort(ctx.t2_lhd), "DT BC − Vốn HĐ − Khấu trừ BC − Vận hành",
        `${h.row("Doanh thu BC", h.fmt(ctx.revBC))}${h.row("− Vốn hóa đơn", h.fmt(ctx.dash.total_cost_invoice || 0), h.pcReport(ctx.dash.total_cost_invoice || 0), "#ef4444")}${h.row("− Chi phí vận hành", h.fmt(ctx.opDisplayTotal), h.pcReport(ctx.opDisplayTotal), "#ef4444")}${h.row("− Tổng khấu trừ BC", h.fmt(ctx.t2_fee), h.pcReport(ctx.t2_fee), "#ef4444")}${h.rowBold("= Lãi Hóa Đơn", h.fmt(ctx.t2_lhd), h.pcReport(ctx.t2_lhd), ctx.t2_lhd >= 0 ? "#10b981" : "#ef4444")}`)}
      ${h.card("teal", "🏦", "Lãi Thực Tế (BC)", h.fmtShort(ctx.t2_ltt), "DT BC − Vốn thực − Khấu trừ − Thuế 1.5%",
        `${h.row("Doanh thu BC", h.fmt(ctx.revBC))}${h.row("− Vốn thực tế", h.fmt(ctx.dash.total_cost_real || 0), h.pcReport(ctx.dash.total_cost_real || 0), "#ef4444")}${h.row("− Chi phí vận hành", h.fmt(ctx.opDisplayTotal), h.pcReport(ctx.opDisplayTotal), "#ef4444")}${h.row("− Tổng khấu trừ BC", h.fmt(ctx.t2_fee), h.pcReport(ctx.t2_fee), "#ef4444")}${h.row("− Thuế khoán 1.5%", h.fmt(ctx.t2_tax_flat), "1.5%", "#ef4444")}${h.rowBold("= Lãi Thực Tế", h.fmt(ctx.t2_ltt), h.pcReport(ctx.t2_ltt), ctx.t2_ltt >= 0 ? "#10b981" : "#ef4444")}`)}
      ${h.card("teal", "💎", "Lãi TT (Thuế LN 17%) BC", h.fmtShort(ctx.t2_ltt_hd), "DT BC − Vốn thực − Khấu trừ − Thuế 17%", `${h.row("Doanh thu BC", h.fmt(ctx.revBC))}${h.row("− Chi phí vận hành", h.fmt(ctx.opDisplayTotal), h.pcReport(ctx.opDisplayTotal), "#ef4444")}${h.row("− Tổng khấu trừ BC", h.fmt(ctx.t2_fee), h.pcReport(ctx.t2_fee), "#ef4444")}${h.row("− Thuế LN 17%", h.fmt(ctx.t2_tax_ln), h.pct(ctx.t2_tax_ln, ctx.revBC), "#ef4444")}${h.rowBold("= Lãi sau thuế 17%", h.fmt(ctx.t2_ltt_hd), h.pcReport(ctx.t2_ltt_hd), ctx.t2_ltt_hd >= 0 ? "#10b981" : "#ef4444")}`)}
      ${h.card("orange", "📦", "Vốn Hóa Đơn", h.fmtShort(ctx.dash.total_cost_invoice || 0), `Thực tế: ${h.fmtShort(ctx.dash.total_cost_real || 0)}`)}
      ${h.card("orange", "💵", "Vốn Thực Tế", h.fmtShort(ctx.dash.total_cost_real || 0), `HĐ: ${h.fmtShort(ctx.dash.total_cost_invoice || 0)}`)}
      ${h.card("orange", "🏪", "Tổng khấu trừ (BC)", h.fmtShort(ctx.t2_fee), "Từ file báo cáo và cost setting", `${h.section("Điều chỉnh doanh thu (không thuộc Phí sàn)")}${discountRows(ctx, h, "report") || '<div class="profit-kpi-empty-note">Không có voucher sàn</div>'}${h.section("Khấu trừ/Phí sàn")}${feeRows(ctx, h, "report")}${h.rowBold("Tổng khấu trừ", h.fmt(ctx.t2_fee), h.pcReport(ctx.t2_fee))}`)}
      ${h.card("red", "🧾", "Thuế (BC)", h.fmtShort(ctx.t2_tax_flat), `Thuế LN 17%: ${h.fmtShort(ctx.t2_tax_ln)}`, `${h.row("Thuế khoán 1.5%", h.fmt(ctx.t2_tax_flat), "1.5%", "#ef4444")}${h.row("Thuế lợi nhuận 17%", h.fmt(ctx.t2_tax_ln), h.pct(ctx.t2_tax_ln, ctx.revBC), "#ef4444")}${h.rowBold("Tổng thuế", h.fmt(ctx.t2_tax_flat + ctx.t2_tax_ln), "", "#ef4444")}`)}
      ${h.card("red", "⚠️", "Tỷ Lệ Hủy / Hoàn", h.pct(ctx.cancelOrders + ctx.returnOrders, ctx.allOrders), `Hủy: ${ctx.cancelOrders || 0} | Hoàn: ${ctx.returnOrders || 0}`, cancelDetail(ctx, h))}
      ${h.card("", "🏭", "Chi Phí Vận Hành", h.fmtShort(ctx.opDisplayTotal), ctx.opPackagingTotal ? `Đóng gói ${h.fmtShort(ctx.opPackagingTotal)} nằm ngoài phí sàn` : `Kỳ này: ${(ctx.opCosts || []).length} khoản`, operationCostDetail(ctx, h))}
    </div></div>`
  }

  function render(ctx) {
    const grid = document.getElementById("kpiGrid")
    const tabs = document.getElementById("kpiTabs")
    if (!grid) return
    const helpers = makeHelpers(ctx)
    if (tabs) tabs.innerHTML = tabButtons()
    grid.innerHTML = `${tab1(ctx, helpers)}${tab2(ctx, helpers)}`
  }

  window.SHV_KPI_CARDS = { render }
})()
