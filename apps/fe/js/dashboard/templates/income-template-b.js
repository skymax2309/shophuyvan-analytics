(() => {
  window.SHV_INCOME_TEMPLATE_PARTS = window.SHV_INCOME_TEMPLATE_PARTS || [];
  window.SHV_INCOME_TEMPLATE_PARTS.push(`
                <th>Loại giao dịch</th>
                <th>Số tiền</th>
                <th>Số dư</th>
                <th>Đơn/ghi chú</th>
                <th>Trạng thái</th>
              </tr>
            </thead>
            <tbody id="incomeWalletTable">
              <tr><td colspan="9" class="income-detail-empty">Chưa tải giao dịch ví.</td></tr>
            </tbody>
          </table>
        </div>
        <div class="income-detail-actions">
          <button type="button" id="incomeWalletMoreBtn" class="income-detail-more" onclick="loadIncomeWallet(false)" hidden>Tải trang tiếp</button>
        </div>
      </section>

      <section class="income-panel income-legacy-panel" data-income-section="payout" data-income-advanced="hidden" hidden>
        <div class="income-panel-title">
          <span>Chi trả Shopee</span>
          <small id="incomePayoutSummary">Chưa tải</small>
        </div>
        <div class="income-detail-filters income-payout-filters">
          <input type="date" id="incomePayoutFrom">
          <input type="date" id="incomePayoutTo">
          <select id="incomePayoutPageSize">
            <option value="10" selected>10 dòng</option>
            <option value="30">30 dòng</option>
            <option value="50">50 dòng</option>
            <option value="100">100 dòng</option>
          </select>
          <button type="button" id="incomePayoutLoadBtn" onclick="loadIncomePayout(true)">Tải chi trả</button>
          <button type="button" id="incomePayoutDetailLoadBtn" onclick="loadIncomePayoutDetail()">Tải chi tiết chi trả</button>
        </div>
        <div class="income-source-notice compact">
          Dành cho shop có dữ liệu chi trả từ sàn. Shop chưa có dữ liệu sẽ hiển thị trạng thái trống, không tạo số ước tính.
        </div>
        <div class="income-detail-table-wrap">
          <table class="income-detail-table income-payout-table">
            <thead>
              <tr>
                <th>Shop</th>
                <th>Thời gian chi trả</th>
                <th>Số tiền gốc</th>
                <th>Số tiền chi trả</th>
                <th>Tỷ giá</th>
                <th>Dịch vụ</th>
                <th>Người nhận</th>
                <th>Mã chi trả</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody id="incomePayoutTable">
              <tr><td colspan="9" class="income-detail-empty">Chưa tải chi trả.</td></tr>
            </tbody>
          </table>
        </div>
        <div class="income-detail-actions">
          <button type="button" id="incomePayoutMoreBtn" class="income-detail-more" onclick="loadIncomePayout(false)" hidden>Tải trang tiếp</button>
        </div>
      </section>

      <section class="income-panel income-legacy-panel" data-income-section="payout" data-income-advanced="hidden" hidden>
        <div class="income-panel-title">
          <span>Khoản ghi nhận Shopee</span>
          <small id="incomeBillingSummary">Chưa tải</small>
        </div>
        <div class="income-detail-filters income-billing-filters">
          <select id="incomeBillingType" onchange="loadIncomeBilling(true)">
            <option value="1">Chờ Shopee giải ngân</option>
            <option value="2">Đã ghi nhận</option>
          </select>
          <input type="text" id="incomeBillingPayoutIds" placeholder="Mã chi trả, cách nhau bằng dấu phẩy">
          <select id="incomeBillingPageSize">
            <option value="20">20 dòng</option>
            <option value="50">50 dòng</option>
            <option value="100" selected>100 dòng</option>
          </select>
          <button type="button" id="incomeBillingLoadBtn" onclick="loadIncomeBilling(true)">Tải khoản ghi nhận</button>
        </div>
        <div class="income-source-notice compact">
          Dành cho shop có khoản ghi nhận từ sàn. Nếu shop chưa có dữ liệu, bảng sẽ để trống và không tạo doanh thu ước tính.
        </div>
        <div class="income-detail-table-wrap">
          <table class="income-detail-table income-billing-table">
            <thead>
              <tr>
                <th>Shop</th>
                <th>Mã đơn</th>
                <th>Nhóm chi phí</th>
                <th>Kịch bản</th>
                <th>Loại</th>
                <th>Trạng thái</th>
                <th>Số tiền</th>
                <th>Ghi chú</th>
              </tr>
            </thead>
            <tbody id="incomeBillingTable">
              <tr><td colspan="8" class="income-detail-empty">Chưa tải khoản ghi nhận.</td></tr>
            </tbody>
          </table>
        </div>
        <div class="income-detail-actions">
          <button type="button" id="incomeBillingMoreBtn" class="income-detail-more" onclick="loadIncomeBilling(false)" hidden>Tải trang tiếp</button>
        </div>
      </section>

      <section class="income-panel income-legacy-panel" data-income-section="reports" data-income-advanced="hidden" hidden>
        <div class="income-panel-title">
          <span>Báo cáo thu nhập Shopee</span>
          <small id="incomeStatementSummary">Chọn dòng để kiểm tra</small>
        </div>
        <div class="income-report-box">
          <div class="income-panel-title compact-title">
            <span>Tạo file báo cáo thu nhập</span>
            <small id="incomeReportSummary">Chưa tạo</small>
          </div>
          <div class="income-detail-filters income-report-filters">
            <input type="date" id="incomeReportFrom">
            <input type="date" id="incomeReportTo">
            <button type="button" id="incomeReportGenerateBtn" onclick="generateIncomeReport()" disabled style="opacity:0.5;cursor:not-allowed;" title="Đã chuyển sang dự án S2A">Tạo báo cáo (Đã chuyển S2A)</button>
          </div>
          <div class="income-source-notice compact">
            Tính năng tạo báo cáo doanh thu Shopee đã được chuyển sang dự án S2A. Bảng bên dưới hỗ trợ kiểm tra và xem các báo cáo đã tạo lịch sử.
          </div>
          <div class="income-detail-table-wrap">
            <table class="income-detail-table income-report-table">
              <thead>
                <tr>
                  <th>Shop</th>
                  <th>Khoảng ghi nhận</th>
                  <th>Mã báo cáo</th>
                  <th>Kết quả</th>
                  <th>Yêu cầu</th>
                  <th>Thao tác</th>
                </tr>
              </thead>
              <tbody id="incomeReportTable">
                <tr><td colspan="6" class="income-detail-empty">Chưa tạo báo cáo.</td></tr>
              </tbody>
            </table>
          </div>
        </div>
        <div class="income-report-check-box">
          <div class="income-panel-title compact-title">
            <span>Kiểm tra file báo cáo thu nhập</span>
            <small id="incomeReportCheckSummary">Chọn dòng để kiểm tra</small>
          </div>
          <div class="income-detail-filters income-report-check-filters">
            <input type="text" id="incomeReportId" inputmode="numeric" placeholder="Mã báo cáo vừa tạo">
            <button type="button" id="incomeReportLoadBtn" onclick="loadIncomeReport()">Kiểm tra báo cáo</button>
          </div>
          <div class="income-source-notice compact">
            Chỉ kiểm tra mã đã được tạo ở bước trên. Nút Kiểm tra báo cáo trong bảng sẽ tự chọn đúng shop để tránh lỗi kiểm tra nhầm shop.
          </div>
          <div class="income-detail-table-wrap">
            <table class="income-detail-table income-report-check-table">
              <thead>
                <tr>
                  <th>Shop</th>
                  <th>Mã báo cáo</th>
                  <th>Tên file</th>
                  <th>Trạng thái</th>
                  <th>Thời gian tạo</th>
                  <th>Link tải</th>
                  <th>Yêu cầu</th>
                </tr>
              </thead>
              <tbody id="incomeReportCheckTable">
                <tr><td colspan="7" class="income-detail-empty">Chưa kiểm tra báo cáo.</td></tr>
              </tbody>
            </table>
          </div>
        </div>
        <div class="income-statement-generate-box">
          <div class="income-panel-title compact-title">
            <span>Tạo file sao kê thu nhập</span>
            <small id="incomeStatementGenerateSummary">Chưa tạo</small>
          </div>
          <div class="income-detail-filters income-statement-generate-filters">
            <select id="incomeStatementType" onchange="incomeApplyStatementTypeDates()">
              <option value="1">Theo tuần</option>
              <option value="2">Theo tháng</option>
            </select>
            <input type="date" id="incomeStatementFrom">
            <input type="date" id="incomeStatementTo">
            <button type="button" id="incomeStatementGenerateBtn" onclick="generateIncomeStatement()" disabled style="opacity:0.5;cursor:not-allowed;" title="Đã chuyển sang dự án S2A">Tạo sao kê (Đã chuyển S2A)</button>
          </div>
          <div class="income-source-notice compact">
            Tính năng tạo file sao kê thu nhập Shopee đã được chuyển sang dự án S2A. Bảng bên dưới hỗ trợ kiểm tra và xem các sao kê đã tạo lịch sử.
          </div>
          <div class="income-detail-table-wrap">
            <table class="income-detail-table income-statement-generate-table">
              <thead>
                <tr>
                  <th>Shop</th>
                  <th>Loại</th>
                  <th>Khoảng ghi nhận</th>
                  <th>Mã sao kê</th>
                  <th>Kết quả</th>
                  <th>Yêu cầu</th>
                  <th>Thao tác</th>
                </tr>
              </thead>
              <tbody id="incomeStatementGenerateTable">
                <tr><td colspan="7" class="income-detail-empty">Chưa tạo sao kê thu nhập.</td></tr>
              </tbody>
            </table>
          </div>
        </div>
        <div class="income-detail-filters income-statement-filters">
          <input type="text" id="incomeStatementId" inputmode="numeric" placeholder="Mã sao kê để kiểm tra file">
          <button type="button" id="incomeStatementLoadBtn" onclick="loadIncomeStatement()">Kiểm tra sao kê</button>
        </div>
        <div class="income-source-notice compact">
          Chỉ kiểm tra file đã yêu cầu tạo trước đó. Nút Kiểm tra file trong bảng tạo sao kê sẽ tự chọn đúng shop để tránh lỗi không tìm thấy file do kiểm tra nhầm shop.
        </div>
        <div class="income-detail-table-wrap">
          <table class="income-detail-table income-statement-table">
            <thead>
              <tr>
                <th>Shop</th>
                <th>Mã sao kê</th>
                <th>Tên file</th>
                <th>Trạng thái</th>
                <th>Thời gian tạo</th>
                <th>Link tải</th>
                <th>Yêu cầu</th>
              </tr>
            </thead>
            <tbody id="incomeStatementTable">
              <tr><td colspan="7" class="income-detail-empty">Chưa kiểm tra sao kê.</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="income-panel" data-income-section="money" data-income-subsection="lazada">
        <div class="income-panel-title">
          <span>Lazada</span>
          <small id="incomeLazadaSummary">Chưa tải</small>
        </div>
        <div class="income-detail-filters income-lazada-filters">
          <input type="date" id="incomeLazadaFrom">
          <input type="date" id="incomeLazadaTo">
          <select id="incomeLazadaPageSize">
            <option value="20">20 dòng</option>
            <option value="100" selected>100 dòng</option>
            <option value="300">300 dòng</option>
          </select>
          <select id="incomeLazadaMaxPages">
            <option value="1" selected>1 trang</option>
            <option value="3">3 trang</option>
            <option value="5">5 trang</option>
          </select>
          <button type="button" id="incomeLazadaDetailLoadBtn" onclick="loadIncomeLazadaTransactions()">Tải giao dịch</button>
          <button type="button" id="incomeLazadaAccountLoadBtn" onclick="loadIncomeLazadaAccountTransactions()">Tải giao dịch tài khoản</button>
          <button type="button" id="incomeLazadaPayoutLoadBtn" onclick="loadIncomeLazadaPayoutStatus()">Tải trạng thái chi trả</button>
        </div>
        <div class="income-source-notice compact">
          Lazada hiển thị giao dịch, giao dịch tài khoản và trạng thái chi trả khi shop có đủ quyền dữ liệu. Shop thiếu quyền sẽ báo trạng thái rõ ràng, không tạo số ước tính.
        </div>
        <div class="income-detail-table-wrap">
          <table class="income-detail-table income-lazada-table">
            <thead>
              <tr>
                <th>Shop</th>
                <th>Thời gian</th>
                <th>Mã giao dịch</th>
                <th>Đơn hàng</th>
                <th>Loại</th>
                <th>Nhóm phụ</th>
                <th>Số tiền</th>
                <th>Trạng thái / tham chiếu</th>
              </tr>
            </thead>
            <tbody id="incomeLazadaTable">
              <tr><td colspan="8" class="income-detail-empty">Chưa tải dữ liệu Lazada.</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  </div>`);
  const slot = document.getElementById('tab-income-slot');
  if (slot) slot.outerHTML = window.SHV_INCOME_TEMPLATE_PARTS.join('');
})();
