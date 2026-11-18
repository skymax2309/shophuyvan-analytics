(() => {
  const slot = document.getElementById("tab-netprofit-slot")
  if (!slot) return

  slot.outerHTML = `
    <div id="tab-netprofit" class="tab-content">
      <div class="netprofit-page">
        <section class="netprofit-hero">
          <div class="netprofit-hero-copy">
            <div class="netprofit-eyebrow">Đơn hàng · Thanh toán · ADS · Hoàn trả</div>
            <h2>Quản lý lãi ròng từng đơn</h2>
            <p>Ưu tiên đơn âm tiền, lý do thất thoát và việc cần làm. Số liệu lấy từ dữ liệu thanh toán, ADS, hoàn trả và giá vốn đã chuẩn hóa.</p>
          </div>
          <div class="netprofit-actions">
            <button type="button" onclick="loadOrderAnalytics()">Tải dữ liệu</button>
            <button type="button" data-requires-permission="orders.sync" class="secondary" onclick="rebuildOrderAnalytics()">Tính lại</button>
            <button type="button" data-requires-permission="orders.sync" class="strong" onclick="syncPaymentAndRebuildAnalytics()">Đồng bộ & tính lại</button>
          </div>
        </section>

        <div id="orderAnalyticsStatus" class="netprofit-status">Đang chờ tải dữ liệu lãi ròng.</div>
        <div id="orderAnalyticsKpis" class="netprofit-kpi-grid">
          <div class="netprofit-empty">Chưa có dữ liệu trong bộ lọc hiện tại.</div>
        </div>
        <div id="orderAnalyticsActionCards" class="netprofit-action-grid"></div>

        <div class="netprofit-workbench">
          <section class="netprofit-panel netprofit-risk-panel">
            <div class="netprofit-panel-title">
              <span>Đơn cần xử lý ngay</span>
              <small id="orderAnalyticsLossSummary">Chưa tải</small>
            </div>
            <div id="orderAnalyticsLossBox" class="netprofit-loss-list">
              <div class="netprofit-empty">Chưa có cảnh báo.</div>
            </div>
          </section>

          <section class="netprofit-panel netprofit-order-panel">
            <div class="netprofit-panel-title">
              <span>Bảng kiểm lãi từng đơn</span>
              <div class="netprofit-table-actions">
                <small id="orderAnalyticsTableSummary">Chưa tải</small>
                <button type="button" class="secondary" onclick="exportOrderAnalyticsCsv()">Xuất dữ liệu</button>
              </div>
            </div>
            <div class="netprofit-table-wrap">
              <table class="netprofit-table profit-table">
                <thead>
                  <tr>
                    <th>Đơn / sản phẩm</th>
                    <th>Vấn đề</th>
                    <th class="profit-table-num">Sàn trả</th>
                    <th class="profit-table-num">Vốn</th>
                    <th class="profit-table-num">ADS</th>
                    <th class="profit-table-num">Lãi</th>
                    <th>Cần làm</th>
                    <th>Chi tiết</th>
                  </tr>
                </thead>
                <tbody id="orderAnalyticsTable">
                  <tr><td colspan="8" class="netprofit-empty">Chưa tải danh sách đối soát.</td></tr>
                </tbody>
              </table>
            </div>
            <div id="orderAnalyticsCards" class="netprofit-card-list">
              <div class="netprofit-empty">Chưa tải danh sách đối soát.</div>
            </div>
          </section>
        </div>

        <section class="netprofit-panel">
          <div class="netprofit-panel-title">
            <span>SKU và đơn âm tiền</span>
            <small id="orderAnalyticsTopSkuSummary">Chưa tải</small>
          </div>
          <div id="orderAnalyticsTopSku" class="netprofit-sku-list">
            <div class="netprofit-empty">Chưa có dữ liệu SKU.</div>
          </div>
        </section>

        <section class="netprofit-panel">
          <div class="netprofit-panel-title">
            <span>Nguồn số liệu</span>
            <small>Hiển thị cho người vận hành</small>
          </div>
          <div id="orderAnalyticsSource" class="netprofit-source">
            Số liệu lấy từ thanh toán sàn, chi phí quảng cáo đã đồng bộ, hoàn trả đã chốt và giá vốn nội bộ.
          </div>
        </section>
      </div>
    </div>
  `
})()
