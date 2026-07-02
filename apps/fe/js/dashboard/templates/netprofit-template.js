(() => {
  const slot = document.getElementById("tab-netprofit-slot")
  if (!slot) return

  slot.outerHTML = `
    <div id="tab-netprofit" class="tab-content">
      <div class="netprofit-page">
        <div class="netprofit-heading">
          <div>
            <div class="netprofit-eyebrow">Đơn hàng · Thanh toán · Quảng cáo · Hoàn trả</div>
            <h2>Đối soát lãi ròng theo đơn</h2>
            <p>Tính lãi ròng theo từng đơn, gồm giá vốn nội bộ, chi phí quảng cáo thực tế và các đơn hoàn đã xử lý xong.</p>
          </div>
          <div class="netprofit-actions">
            <button type="button" onclick="loadOrderAnalytics()">Tải dữ liệu</button>
            <button type="button" class="secondary" onclick="rebuildOrderAnalytics()">Tính lại</button>
            <button type="button" class="strong" onclick="syncPaymentAndRebuildAnalytics()">Đồng bộ & tính lại</button>
          </div>
        </div>

        <div id="orderAnalyticsStatus" class="netprofit-status">Đang chờ tải dữ liệu đối soát.</div>

        <div id="orderAnalyticsKpis" class="netprofit-kpi-grid">
          <div class="netprofit-empty">Chưa có đơn nào trong bộ lọc hiện tại.</div>
        </div>

        <div class="netprofit-layout">
          <section class="netprofit-panel">
            <div class="netprofit-panel-title">
              <span>Cảnh báo đơn lỗ</span>
              <small id="orderAnalyticsLossSummary">Chưa tải</small>
            </div>
            <div id="orderAnalyticsLossBox" class="netprofit-loss-list">
              <div class="netprofit-empty">Chưa có cảnh báo.</div>
            </div>
          </section>

          <section class="netprofit-panel">
            <div class="netprofit-panel-title">
              <span>Top SKU & đơn âm tiền</span>
              <small id="orderAnalyticsTopSkuSummary">Chưa tải</small>
            </div>
            <div id="orderAnalyticsTopSku" class="netprofit-sku-list">
              <div class="netprofit-empty">Chưa có dữ liệu SKU.</div>
            </div>
          </section>
        </div>

        <section class="netprofit-panel">
          <div class="netprofit-panel-title">
            <span>Bảng đối soát từng đơn</span>
            <div class="netprofit-table-actions">
              <small id="orderAnalyticsTableSummary">Chưa tải</small>
              <button type="button" class="secondary" onclick="exportOrderAnalyticsCsv()">Xuất dữ liệu</button>
            </div>
          </div>
          <div class="netprofit-table-wrap">
            <table class="netprofit-table profit-table">
              <thead>
                <tr>
                  <th>Ngày</th>
                  <th>Shop</th>
                  <th>Đơn</th>
                  <th>Nguồn tiền</th>
                  <th class="profit-table-num">Thực nhận</th>
                  <th class="profit-table-num">Giá vốn</th>
                  <th class="profit-table-num">Chi phí quảng cáo / đơn</th>
                  <th class="profit-table-num">Hoàn</th>
                  <th class="profit-table-num">Lãi ròng</th>
                  <th>Trạng thái</th>
                  <th>Ghi chú</th>
                </tr>
              </thead>
              <tbody id="orderAnalyticsTable">
                <tr><td colspan="11" class="netprofit-empty">Chưa tải danh sách đối soát.</td></tr>
              </tbody>
            </table>
          </div>
        </section>

        <section class="netprofit-panel">
          <div class="netprofit-panel-title">
            <span>Nguồn dữ liệu đang dùng</span>
            <small>Dữ liệu đã chuẩn hóa</small>
          </div>
          <div id="orderAnalyticsSource" class="netprofit-source">
            Nguồn: thanh toán sàn, chi phí quảng cáo đã đồng bộ, hoàn trả đã chốt và giá vốn nội bộ.
          </div>
        </section>
      </div>
    </div>
  `
})()
