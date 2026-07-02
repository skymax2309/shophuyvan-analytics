function topTableState(message, tone = "") {
  const toneClass = tone ? ` ${tone}` : ""
  return `<tr><td colspan="9" class="profit-table-state${toneClass}">${message}</td></tr>`
}

function topCompactRankCell(value) {
  return `<td class="profit-table-rank">${value}</td>`
}

function topCompactCodeCell(value) {
  return `<td><code class="profit-table-code">${value}</code></td>`
}

function topPlatformPills(platforms) {
  return platforms.map((platform) => {
    const normalized = String(platform || "").trim().toLowerCase()
    return `<span class="profit-platform-pill profit-platform-pill-${normalized || "unknown"}">${normalized.toUpperCase()}</span>`
  }).join("")
}

async function loadTop() {
  const qs = getFilterParams()
  const [skus, products, shops] = await Promise.all([
    fetch(API + "/api/top-sku" + qs + (qs ? "&" : "?") + "limit=20").then((r) => r.json()),
    fetch(API + "/api/top-product" + qs + (qs ? "&" : "?") + "limit=20").then((r) => r.json()),
    fetch(API + "/api/top-shop" + qs).then((r) => r.json())
  ])

  document.getElementById("topSkuTable").innerHTML = skus.map((row, index) => `
    <tr>
      ${topCompactRankCell(index + 1)}
      ${topCompactCodeCell(row.sku)}
      <td class="profit-table-center">${Number(row.total_qty || 0).toLocaleString("vi-VN")}</td>
      <td class="profit-table-num">${fmtShort(row.total_revenue)}</td>
      <td class="profit-table-num ${profitClass(row.total_profit)}">${fmtShort(row.total_profit)}</td>
    </tr>
  `).join("")

  document.getElementById("topProductTable").innerHTML = products.map((row, index) => `
    <tr>
      ${topCompactRankCell(index + 1)}
      <td class="profit-table-ellipsis" title="${row.product_name || ""}">${row.product_name || "Chưa có tên sản phẩm"}</td>
      <td class="profit-table-center">${Number(row.total_qty || 0).toLocaleString("vi-VN")}</td>
      <td class="profit-table-num">${fmtShort(row.total_revenue)}</td>
      <td class="profit-table-num ${profitClass(row.total_profit)}">${fmtShort(row.total_profit)}</td>
    </tr>
  `).join("")

  document.getElementById("topShopTable").innerHTML = shops.map((row) => `
    <tr>
      <td><span class="profit-platform-pill profit-platform-pill-${row.platform || "unknown"}">${String(row.platform || "").toUpperCase()}</span></td>
      <td>${row.shop || "Chưa rõ shop"}</td>
      <td class="profit-table-center">${Number(row.total_orders || 0).toLocaleString("vi-VN")}</td>
      <td class="profit-table-num">${fmtShort(row.total_revenue)}</td>
      <td class="profit-table-num ${profitClass(row.total_profit)}">${fmtShort(row.total_profit)}</td>
    </tr>
  `).join("")
}

let _allSkuShops = []

async function populateSkuShopFilter() {
  if (_allSkuShops.length > 0) return

  try {
    const shops = await fetch(API + "/api/top-shop").then((r) => r.json())
    _allSkuShops = shops
    const select = document.getElementById("skuFilterShop")
    const uniqueShops = [...new Map(shops.map((shop) => [shop.shop, shop])).values()]

    uniqueShops.forEach((shop) => {
      const option = document.createElement("option")
      option.value = shop.shop
      option.textContent = `[${String(shop.platform || "").toUpperCase()}] ${shop.shop}`
      select.appendChild(option)
    })
  } catch (error) {
    console.warn("Không load được shop filter", error)
  }
}

async function loadTopSkuFull() {
  const platform = document.getElementById("skuFilterPlatform").value
  const shop = document.getElementById("skuFilterShop").value
  const sort = document.getElementById("skuFilterSort").value
  const search = document.getElementById("skuFilterSearch").value.trim().toLowerCase()
  const from = document.getElementById("filterFrom").value
  const to = document.getElementById("filterTo").value

  const parts = []
  if (from) parts.push("from=" + from)
  if (to) parts.push("to=" + to)
  if (platform) parts.push("platform=" + platform)
  if (shop) parts.push("shop=" + encodeURIComponent(shop))
  if (sort) parts.push("sort=" + sort)
  const qs = parts.length ? "?" + parts.join("&") : ""

  document.getElementById("topSkuFullTable").innerHTML = topTableState("Đang tải dữ liệu Top SKU...")

  try {
    let data = await fetch(API + "/api/top-sku-full" + qs).then((r) => r.json())
    if (search) {
      data = data.filter((row) =>
        (row.sku || "").toLowerCase().includes(search) ||
        (row.product_name || "").toLowerCase().includes(search)
      )
    }

    document.getElementById("skuFilterCount").textContent = `Tìm thấy ${data.length} SKU`

    const totalQty = data.reduce((sum, row) => sum + Number(row.total_qty || 0), 0)
    const totalRevenue = data.reduce((sum, row) => sum + Number(row.total_revenue || 0), 0)
    document.getElementById("skuTotalSummary").textContent = `Tổng: ${totalQty.toLocaleString("vi-VN")} sản phẩm | ${fmt(totalRevenue)} doanh thu`

    if (!data.length) {
      document.getElementById("topSkuFullTable").innerHTML = topTableState("Không có dữ liệu trong bộ lọc hiện tại.")
      return
    }

    document.getElementById("topSkuFullTable").innerHTML = data.map((row, index) => {
      const pctProfit = Number(row.total_revenue || 0) > 0
        ? ((Number(row.total_profit || 0) / Number(row.total_revenue || 0)) * 100).toFixed(1)
        : "0.0"
      const isLoss = Number(row.total_profit || 0) < 0
      const platforms = String(row.platforms || "").split(",").filter(Boolean)
      return `
        <tr class="${isLoss ? "is-loss" : ""}">
          <td class="profit-table-rank">${index + 1}</td>
          <td class="profit-table-code-cell">${row.sku || "—"}</td>
          <td class="profit-table-ellipsis" title="${row.product_name || ""}">${(row.product_name || "—").slice(0, 40)}${String(row.product_name || "").length > 40 ? "..." : ""}</td>
          <td class="profit-table-center">${topPlatformPills(platforms)}</td>
          <td class="profit-table-center profit-table-strong">${Number(row.total_qty || 0).toLocaleString("vi-VN")}</td>
          <td class="profit-table-center profit-table-muted">${Number(row.total_orders || 0).toLocaleString("vi-VN")}</td>
          <td class="profit-table-num profit-table-revenue">${fmt(row.total_revenue)}</td>
          <td class="profit-table-num ${isLoss ? "profit-negative" : "profit-positive"} profit-table-strong">${fmt(row.total_profit)}</td>
          <td class="profit-table-num ${isLoss ? "profit-negative" : "profit-positive"}">${pctProfit}%</td>
        </tr>
      `
    }).join("")
  } catch (_error) {
    document.getElementById("topSkuFullTable").innerHTML = topTableState("Không tải được dữ liệu Top SKU. Vui lòng thử lại.", "is-error")
  }
}
