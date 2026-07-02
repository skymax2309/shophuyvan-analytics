function calcBreakdownRowClass(row) {
  const classes = ["profit-calc-breakdown-row"]
  if (row.sub) classes.push("is-sub")
  if (row.bold) classes.push("is-strong")
  return classes.join(" ")
}

function calcBreakdownValueClass(color) {
  if (color === "#2563eb") return "profit-calc-breakdown-value is-primary"
  if (color === "#7c3aed" || color === "#8b5cf6") return "profit-calc-breakdown-value is-accent"
  if (color === "#ef4444") return "profit-calc-breakdown-value is-danger"
  if (color === "#10b981") return "profit-calc-breakdown-value is-success"
  return "profit-calc-breakdown-value is-warning"
}

function calcBreakdownBarClass(value) {
  return value > 0 ? "profit-calc-breakdown-bar is-primary" : "profit-calc-breakdown-bar"
}

function renderCalcResult(res) {
  const price = res.sell_price || 0
  const pctOf = (value) => price > 0 ? ((value / price) * 100).toFixed(1) + "%" : "—"
  const profitPct = price > 0 ? ((res.profit_real / price) * 100).toFixed(1) : 0
  const isLoss = res.is_loss || res.profit_real < 0

  const calcResult = document.getElementById("calcResult")
  calcResult.classList.remove("is-hidden")
  document.getElementById("r_price").textContent = fmt(price)

  const profitEl = document.getElementById("r_profit_real")
  profitEl.textContent = fmt(res.profit_real)
  profitEl.className = `profit-calc-summary-value ${isLoss ? "is-danger" : "is-success"}`
  document.getElementById("r_profit_pct").textContent = `${profitPct}% trên giá bán`
  document.getElementById("r_profit_pct").className = `profit-calc-summary-meta ${isLoss ? "is-danger" : "is-success"}`
  document.getElementById("r_profit_inv").textContent = fmt(res.profit_invoice)

  const rows = [
    { label: "💰 Giá bán", val: price, pct: "100%", color: "#2563eb", bold: true },
    { label: "📦 Vốn thực tế", val: -res.cost_real, pct: pctOf(res.cost_real), color: "#7c3aed" },
    { label: "📄 Vốn hóa đơn", val: -res.cost_invoice, pct: pctOf(res.cost_invoice), color: "#8b5cf6", sub: true },
    { label: "🏪 Hoa hồng sàn (Commission)", val: -(res.fee_platform || 0), pct: pctOf(res.fee_platform || 0), color: "#f59e0b" },
    { label: "💳 Phí thanh toán (TT)", val: -(res.fee_payment || 0), pct: pctOf(res.fee_payment || 0), color: "#f59e0b" },
    { label: "🤝 Affiliate", val: -(res.fee_affiliate || 0), pct: pctOf(res.fee_affiliate || 0), color: "#f59e0b" },
    { label: "📢 Quảng cáo (Ads)", val: -(res.fee_ads || 0), pct: pctOf(res.fee_ads || 0), color: "#f59e0b" },
    { label: "🚚 PiShip / SFR", val: -(res.fee_piship || 0), pct: pctOf(res.fee_piship || 0), color: "#f59e0b" },
    { label: "🧾 Thuế khoán (1.5%)", val: -(res.tax_flat || 0), pct: pctOf(res.tax_flat || 0), color: "#ef4444" },
    { label: "📑 Thuế LN (17% Lãi HĐ)", val: -(res.tax_income || 0), pct: pctOf(res.tax_income || 0), color: "#ef4444" }
  ]

  const totalFeeAmt = (res.fee_platform || 0) + (res.fee_payment || 0) + (res.fee_affiliate || 0) + (res.fee_ads || 0) + (res.fee_piship || 0)
  rows.splice(7, 0, {
    label: "↳ Tổng khấu trừ",
    val: -totalFeeAmt,
    pct: pctOf(totalFeeAmt),
    color: "#f59e0b",
    sub: true
  })

  document.getElementById("calcBreakdown").innerHTML = rows.map((row) => {
    const absValue = Math.abs(row.val)
    const barPct = price > 0 ? Math.min((absValue / price) * 100, 100) : 0
    return `
      <div class="${calcBreakdownRowClass(row)}">
        <div class="profit-calc-breakdown-head">
          <span class="profit-calc-breakdown-label">${row.label}</span>
          <div class="profit-calc-breakdown-metrics">
            <span class="profit-calc-breakdown-pct">${row.pct}</span>
            <span class="${calcBreakdownValueClass(row.color)}">${row.val >= 0 ? "" : "− "}${fmt(absValue)}</span>
          </div>
        </div>
        <div class="profit-calc-breakdown-track">
          <div class="${calcBreakdownBarClass(row.val)}" style="width:${barPct}%"></div>
        </div>
      </div>
    `
  }).join("") + `
    <div class="profit-calc-breakdown-total">
      <span class="profit-calc-breakdown-total-label">✅ Lãi thực (bỏ túi)</span>
      <div class="profit-calc-breakdown-metrics">
        <span class="profit-calc-breakdown-pct">${profitPct}%</span>
        <span class="profit-calc-breakdown-total-value ${isLoss ? "is-danger" : "is-success"}">${fmt(res.profit_real)}</span>
      </div>
    </div>
  `

  const warn = document.getElementById("warnLoss")
  if (isLoss) {
    const minPrice = Math.ceil((res.cost_real + totalFeeAmt + (res.tax_flat || 0)) / 0.97)
    document.getElementById("minPrice").textContent = Number(minPrice).toLocaleString("vi-VN")
    warn.classList.remove("is-hidden")
  } else {
    warn.classList.add("is-hidden")
  }
}

async function runCalc() {
  const sku = document.getElementById("calcSku").value
  const platform = document.getElementById("calcPlatform").value
  const price = parseFloat(document.getElementById("calcPrice").value)
  if (!sku || !price) {
    if (typeof showToast === "function") showToast("Chọn SKU và nhập giá.", 4000)
    else console.warn("Chọn SKU và nhập giá.")
    return
  }

  const res = await fetch(API + "/api/price-calc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sku, sell_price: price, platform })
  }).then((r) => r.json())

  renderCalcResult(res)
}

async function calcByTargetProfit() {
  const sku = document.getElementById("calcSku").value
  const platform = document.getElementById("calcPlatform").value
  const targetPct = parseFloat(document.getElementById("calcTargetPct").value) || 20
  if (!sku) {
    if (typeof showToast === "function") showToast("Chọn SKU trước.", 4000)
    else console.warn("Chọn SKU trước.")
    return
  }

  let lo = 1000
  let hi = 50000000
  let bestPrice = lo
  for (let i = 0; i < 40; i += 1) {
    const mid = Math.round((lo + hi) / 2)
    const res = await fetch(API + "/api/price-calc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sku, sell_price: mid, platform })
    }).then((r) => r.json())

    const actualPct = mid > 0 ? (res.profit_real / mid) * 100 : 0
    if (actualPct < targetPct) lo = mid + 1
    else {
      bestPrice = mid
      hi = mid - 1
    }
  }

  bestPrice = Math.ceil(bestPrice / 1000) * 1000
  document.getElementById("autoCalcResult").innerHTML = `→ Giá bán hợp lý: <span class="profit-auto-calc-result-value">${Number(bestPrice).toLocaleString("vi-VN")}đ</span>`

  document.getElementById("calcPrice").value = bestPrice
  const finalRes = await fetch(API + "/api/price-calc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sku, sell_price: bestPrice, platform })
  }).then((r) => r.json())
  renderCalcResult(finalRes)
}

function clearAutoCalc() {
  document.getElementById("autoCalcResult").innerHTML = ""
}
