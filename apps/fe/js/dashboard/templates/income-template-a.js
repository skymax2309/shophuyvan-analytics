window.SHV_INCOME_TEMPLATE_PARTS = [`
<div id="tab-income" class="tab-content">
    <div class="income-page">
      <div class="income-heading">
        <div>
          <div class="income-eyebrow">Số dư doanh thu Shopee</div>
          <h2>Số dư doanh thu Shopee</h2>
          <p>Theo dõi số dư hiện tại để vận hành và đối soát nhanh. Báo cáo chính thức được quản lý tại mục Báo cáo sàn.</p>
        </div>
        <div class="income-heading-actions">
          <a class="income-report-link" href="/pages/report-upload.html">Xuất báo cáo / sao kê</a>
          <button class="income-refresh-btn" id="incomeRefreshBtn" onclick="refreshIncomeAll()">Làm mới</button>
        </div>
      </div>

      <div class="income-filters">
        <select id="incomeShop" onchange="loadIncomeForShop()">
          <option value="">Tất cả shop</option>
        </select>
        <select id="incomeStatus" onchange="loadIncomeOverview()">
          <option value="">Tất cả trạng thái</option>
          <option value="0">Chờ Shopee giải ngân</option>
          <option value="1">Đã ghi nhận</option>
          <option value="2">Chờ đơn hoàn tất</option>
        </select>
      </div>

      <div class="income-nav" id="incomeNav" role="tablist" aria-label="Nhóm chức năng số dư doanh thu">
        <button type="button" data-income-nav="overview" class="active" aria-selected="true" onclick="switchIncomeSection('overview')">Tổng quan</button>
        <button type="button" data-income-nav="reconcile" aria-selected="false" onclick="switchIncomeSection('reconcile')">Thu nhập & đối soát</button>
        <button type="button" data-income-nav="money" aria-selected="false" onclick="switchIncomeSection('money')">Ví & sàn khác</button>
      </div>

      <div class="income-subnav" id="incomeReconcileSubnav" data-income-subnav="reconcile" role="tablist" aria-label="Chi tiết thu nhập và đối soát" hidden>
        <button type="button" data-income-subnav-btn="orders" class="active" aria-selected="true" onclick="switchIncomeSubSection('reconcile', 'orders')">Theo đơn</button>
        <button type="button" data-income-subnav-btn="fees" aria-selected="false" onclick="switchIncomeSubSection('reconcile', 'fees')">Phí & TTLK</button>
      </div>

      <div class="income-subnav" id="incomeMoneySubnav" data-income-subnav="money" role="tablist" aria-label="Ví và sàn khác" hidden>
        <button type="button" data-income-subnav-btn="wallet" class="active" aria-selected="true" onclick="switchIncomeSubSection('money', 'wallet')">Ví Shopee</button>
        <button type="button" data-income-subnav-btn="lazada" aria-selected="false" onclick="switchIncomeSubSection('money', 'lazada')">Lazada</button>
      </div>

      <div id="incomeSourceCaption" class="income-source-notice income-help">
        <b>Nguồn số liệu:</b> Đang tải dữ liệu thanh toán đã đồng bộ từ sàn.
      </div>

      <div id="incomeKpiGrid" class="income-kpi-grid">
        <div class="income-empty">Đang tải số dư doanh thu...</div>
      </div>

      <section class="income-panel">
        <div class="income-panel-title">
          <span>Chi tiết từng shop</span>
          <small id="incomeShopSummary">Đang tải...</small>
        </div>
        <div id="incomeShopList" class="income-shop-list income-wallet-board">
          <div class="income-empty">Đang tải shop...</div>
        </div>
      </section>

      <section class="income-panel">
        <div class="income-panel-title">
          <span>Chi tiết thu nhập theo đơn</span>
          <small id="incomeDetailSummary">Chưa tải</small>
        </div>
        <div class="income-detail-filters">
          <select id="incomeDetailStatus" onchange="loadIncomeDetail(true)">
            <option value="2">Chờ đơn hoàn tất</option>
            <option value="1">Đã ghi nhận</option>
            <option value="0">Chờ Shopee giải ngân</option>
          </select>
          <input type="date" id="incomeDetailFrom">
          <input type="date" id="incomeDetailTo">
          <select id="incomeDetailPageSize">
            <option value="10">10 dòng</option>
            <option value="30" selected>30 dòng</option>
            <option value="50">50 dòng</option>
            <option value="100">100 dòng</option>
          </select>
          <button type="button" id="incomeDetailLoadBtn" onclick="loadIncomeDetail(true)">Tải chi tiết</button>
        </div>
        <div class="income-detail-table-wrap">
          <table class="income-detail-table">
            <thead>
              <tr>
                <th>Shop</th>
                <th>Mã đơn</th>
                <th>Phương thức</th>
                <th>Trạng thái</th>
                <th>Chờ đơn hoàn tất</th>
                <th>Chờ Shopee giải ngân</th>
                <th>Đã ghi nhận</th>
                <th>Thời gian</th>
              </tr>
            </thead>
            <tbody id="incomeDetailTable">
              <tr><td colspan="8" class="income-detail-empty">Đang tải chi tiết thu nhập...</td></tr>
            </tbody>
          </table>
        </div>
        <div class="income-detail-actions">
          <button type="button" id="incomeDetailMoreBtn" class="income-detail-more" onclick="loadIncomeDetail(false)" hidden>Tải trang tiếp</button>
        </div>
      </section>

      <section class="income-panel" data-income-section="escrow">
        <div class="income-panel-title">
          <span>Đối soát, phí và phương thức thanh toán</span>
          <small id="incomeEscrowSummary">Chưa tải</small>
        </div>
        <div class="income-detail-filters income-escrow-filters">
          <input type="date" id="incomeEscrowFrom">
          <input type="date" id="incomeEscrowTo">
          <select id="incomeEscrowPageSize">
            <option value="20">20 dòng</option>
            <option value="40" selected>40 dòng</option>
            <option value="100">100 dòng</option>
          </select>
          <input type="number" id="incomeEscrowPageNo" min="1" value="1" placeholder="Trang">
          <button type="button" id="incomeEscrowLoadBtn" onclick="loadIncomeEscrowList()">Tải đối soát</button>
        </div>
        <div class="income-source-notice compact">
          Danh sách đối soát theo ngày sàn ghi nhận tiền. Bấm “Xem phí” ở từng dòng để xem phí sàn, phí dịch vụ, phí thanh toán và SKU trong đơn.
        </div>
        <div class="income-detail-table-wrap">
          <table class="income-detail-table income-escrow-table">
            <thead>
              <tr>
                <th>Shop</th>
                <th>Mã đơn</th>
                <th>Tiền ghi nhận</th>
                <th>Thời gian ghi nhận</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody id="incomeEscrowTable">
              <tr><td colspan="5" class="income-detail-empty">Chưa tải đối soát.</td></tr>
            </tbody>
          </table>
        </div>
        <div class="income-report-box">
          <div class="income-panel-title compact-title">
            <span>Chi tiết phí theo mã đơn</span>
            <small id="incomeEscrowDetailSummary">Nhập mã đơn để kiểm tra</small>
          </div>
          <div class="income-detail-filters income-escrow-detail-filters">
            <input type="text" id="incomeEscrowOrderSn" placeholder="Mã đơn Shopee, có thể nhập nhiều mã cách nhau bằng dấu phẩy">
            <button type="button" id="incomeEscrowDetailLoadBtn" onclick="loadIncomeEscrowDetail()">Xem phí</button>
            <button type="button" id="incomePaymentMethodBtn" onclick="loadIncomePaymentMethods()">Phương thức thanh toán</button>
          </div>
          <div class="income-detail-table-wrap">
            <table class="income-detail-table income-escrow-detail-table">
              <thead>
                <tr>
                  <th>Shop</th>
                  <th>Mã đơn</th>
                  <th>Thực nhận</th>
                  <th>Hoa hồng</th>
                  <th>Dịch vụ</th>
                  <th>Thanh toán</th>
                  <th>Vận chuyển</th>
                  <th>Voucher/giảm</th>
                  <th>SKU</th>
                </tr>
              </thead>
              <tbody id="incomeEscrowDetailTable">
                <tr><td colspan="9" class="income-detail-empty">Chưa tải chi tiết phí.</td></tr>
              </tbody>
            </table>
          </div>
        </div>
        <div class="income-report-check-box">
          <div class="income-panel-title compact-title">
            <span>Phương thức thanh toán Shopee</span>
            <small id="incomePaymentMethodSummary">Chưa tải</small>
          </div>
          <div id="incomePaymentMethodList" class="income-method-list">
            <div class="income-empty">Chưa tải danh sách phương thức thanh toán.</div>
          </div>
        </div>
      </section>

      <section class="income-panel" data-income-section="fee-discounts">
        <div class="income-panel-title">
          <span>Phí TTLK và giảm giá Shopee theo đơn</span>
          <small id="incomeFeeDiscountSummary">Chưa tải</small>
        </div>
        <div class="income-detail-filters income-fee-discount-filters">
          <input type="date" id="incomeFeeDiscountFrom">
          <input type="date" id="incomeFeeDiscountTo">
          <select id="incomeFeeDiscountFilter" onchange="loadIncomeFeeDiscounts(true)">
            <option value="has_any">Có TTLK hoặc giảm Shopee</option>
            <option value="has_affiliate">Có phí TTLK</option>
            <option value="has_voucher_shopee">Có voucher Shopee</option>
            <option value="has_shopee_discount">Có giảm từ Shopee</option>
            <option value="has_coins">Có coins</option>
            <option value="has_shopee_support">Có giảm từ Shopee</option>
            <option value="all">Tất cả đối soát đã lưu</option>
          </select>
          <input type="search" id="incomeFeeDiscountSearch" placeholder="Tìm mã đơn, shop, khách">
          <select id="incomeFeeDiscountPageSize">
            <option value="20">20 dòng</option>
            <option value="50" selected>50 dòng</option>
            <option value="100">100 dòng</option>
          </select>
          <input type="number" id="incomeFeeDiscountPageNo" min="1" value="1" placeholder="Trang">
          <button type="button" id="incomeFeeDiscountLoadBtn" onclick="loadIncomeFeeDiscounts(false)">Tải dữ liệu</button>
        </div>
        <div class="income-source-notice compact">
          Dữ liệu lấy từ đối soát đã lưu: phí tiếp thị liên kết, voucher shop, voucher Shopee, giảm giá Shopee và coins. Khi sàn đã ghi nhận, hệ thống không dùng số ước tính.
        </div>
        <div class="income-detail-table-wrap">
          <table class="income-detail-table income-fee-discount-table">
            <thead>
              <tr>
                <th>Mã đơn</th>
                <th>Shop / khách</th>
                <th>Ngày đơn</th>
                <th>Doanh thu</th>
                <th>Phí TTLK</th>
                <th>Voucher shop</th>
                <th>Voucher Shopee</th>
                <th>Giảm từ Shopee</th>
                <th>Coins</th>
                <th>Thực nhận</th>
              </tr>
            </thead>
            <tbody id="incomeFeeDiscountTable">
              <tr><td colspan="10" class="income-detail-empty">Chưa tải dữ liệu TTLK / giảm Shopee.</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="income-panel">
        <div class="income-panel-title">
          <span>Giao dịch ví Shopee</span>
          <small id="incomeWalletSummary">Chưa tải</small>
        </div>
        <div class="income-detail-filters income-wallet-filters">
          <input type="date" id="incomeWalletFrom">
          <input type="date" id="incomeWalletTo">
          <select id="incomeWalletMoneyFlow" onchange="loadIncomeWallet(true)">
            <option value="">Tất cả dòng tiền</option>
            <option value="MONEY_IN">Tiền vào</option>
            <option value="MONEY_OUT">Tiền ra</option>
          </select>
          <select id="incomeWalletTabType" onchange="loadIncomeWallet(true)">
            <option value="">Tất cả tab ví</option>
            <option value="Default">Mặc định</option>
            <option value="wallet_order_income">Thu nhập đơn hàng</option>
            <option value="wallet_adjustment_filter">Điều chỉnh</option>
            <option value="wallet_wallet_payment">Thanh toán ví</option>
            <option value="wallet_refund_from_order">Hoàn tiền từ đơn</option>
            <option value="wallet_withdrawals">Rút tiền</option>
            <option value="fast_escrow_repayment">Hoàn ứng nhanh</option>
            <option value="fast_pay">Thanh toán nhanh</option>
            <option value="seller_loan">Khoản vay người bán</option>
            <option value="corporate_loan">Khoản vay doanh nghiệp</option>
          </select>
          <input type="text" id="incomeWalletTransactionType" placeholder="Loại giao dịch (nếu có)">
          <select id="incomeWalletPageSize">
            <option value="20">20 dòng</option>
            <option value="40" selected>40 dòng</option>
            <option value="100">100 dòng</option>
          </select>
          <button type="button" id="incomeWalletLoadBtn" onclick="loadIncomeWallet(true)">Tải giao dịch ví</button>
        </div>
        <div class="income-source-notice compact">
          Giao dịch ví chỉ hiển thị khi sàn trả dữ liệu cho shop và khoảng ngày phù hợp. Dữ liệu này không lấy từ đơn hàng hoặc số ước tính.
        </div>
        <div class="income-detail-table-wrap">
          <table class="income-detail-table income-wallet-table">
            <thead>
              <tr>
                <th>Shop</th>
                <th>Thời gian</th>
                <th>Dòng tiền</th>
                <th>Tab ví</th>
`]
