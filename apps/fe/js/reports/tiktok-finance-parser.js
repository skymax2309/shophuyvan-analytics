(function(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.TiktokFinanceParser = api;
})(typeof window !== "undefined" ? window : globalThis, function() {
  const LABELS = {
    period: ["Khoảng thời gian", "Time period:"],
    total_settlement: ["Tổng số tiền quyết toán", "Total settlement amount"],
    gross_revenue: ["Tổng doanh thu", "Total Revenue"],
    subtotal_after: ["Tổng phụ sau giảm giá của người bán", "Subtotal after seller discounts"],
    refund_subtotal: [
      "Tổng phụ của khoản hoàn tiền sau giảm giá của người bán",
      "Refund subtotal after seller discounts",
    ],
    source_total_fees: ["Tổng phí", "Total Fees"],
    shipping_net: ["Phí vận chuyển của người bán", "Seller shipping fee"],
    transaction_fee: ["Phí giao dịch", "Transaction fee"],
    commission_fee: ["Phí hoa hồng của TikTok Shop", "TikTok Shop commission fee"],
    order_handling_fee: ["Phí xử lý đơn hàng", "Order processing fee"],
    sfr_service_fee: ["Phí dịch vụ SFR", "SFR service fee"],
    flash_sale_fee: ["Phí dịch vụ Flash Sale", "Flash Sale service fee"],
    affiliate_main: ["Hoa hồng liên kết", "Affiliate Commission"],
    affiliate_ads: ["Hoa hồng liên kết Quảng cáo cửa hàng", "Affiliate Shop Ads commission"],
    affiliate_partner: ["Hoa hồng của đối tác liên kết", "Affiliate partner commission"],
    affiliate_deposit: ["Tiền cọc hoa hồng liên kết", "Affiliate commission deposit"],
    affiliate_refund: ["Hoàn hoa hồng liên kết", "Affiliate commission refund"],
    tax_vat: ["Thuế GTGT do TikTok Shop khấu trừ", "VAT withheld by TikTok Shop"],
    tax_pit: ["Thuế TNCN do TikTok Shop khấu trừ", "PIT withheld by TikTok Shop"],
    fee_ads: ["GMV thanh toán cho Quảng bá", "GMV Payment for TikTok Ads"],
    adjustments: ["Điều chỉnh", "Total adjustments"],
  };

  const REQUIRED_FIELDS = [
    "total_settlement",
    "gross_revenue",
    "subtotal_after",
    "refund_subtotal",
    "source_total_fees",
    "shipping_net",
    "tax_vat",
    "tax_pit",
    "fee_ads",
  ];

  function normalizeText(value) {
    return String(value ?? "").normalize("NFC").trim().toLowerCase();
  }

  function moneyNumber(value) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "boolean" || value == null) return null;
    let text = String(value)
      .normalize("NFC")
      .replace(/[₫đĐ]/g, "")
      .replace(/\s+/g, "")
      .trim();
    if (!text) return null;
    if (/^-?\d+$/.test(text)) return Number(text);
    if (/^-?\d{1,3}([.,]\d{3})+$/.test(text)) return Number(text.replace(/[.,]/g, ""));
    text = text.replace(/,/g, "");
    const parsed = Number(text);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function findRowValue(rows, aliases, options = {}) {
    const aliasSet = new Set(aliases.map(normalizeText));
    const numeric = options.numeric !== false;
    for (const row of rows || []) {
      for (let index = 0; index < row.length; index += 1) {
        if (!aliasSet.has(normalizeText(row[index]))) continue;
        for (const candidate of row.slice(index + 1)) {
          if (candidate == null || candidate === "") continue;
          if (!numeric) return { value: candidate, found: true };
          const number = moneyNumber(candidate);
          if (number !== null) return { value: number, found: true };
        }
      }
    }
    return { value: null, found: false };
  }

  function inferTemplateLanguage(sheetName, recognizedFields) {
    const normalizedName = normalizeText(sheetName);
    if (normalizedName === normalizeText("Báo cáo")) return "vi";
    if (normalizedName === normalizeText("Reports")) return "en";
    return recognizedFields.some((field) => LABELS[field] && field !== "period" && LABELS[field][0])
      ? "unknown"
      : "unknown";
  }

  function extractMonth(periodValue) {
    const text = String(periodValue || "");
    let match = text.match(/(\d{4})[/-](\d{2})/);
    if (match) return `${match[1]}-${match[2]}`;
    match = text.match(/\b\d{1,2}[/-](\d{2})[/-](\d{4})\b/);
    if (match) return `${match[2]}-${match[1]}`;
    return "";
  }

  function completeAbsSum(values, recognized, fields) {
    if (!fields.every((field) => recognized[field])) return null;
    return Math.abs(fields.reduce((sum, field) => sum + values[field], 0));
  }

  function absIfFound(values, recognized, field) {
    return recognized[field] ? Math.abs(values[field]) : null;
  }

  function parseReportRows(rows, options = {}) {
    const values = {};
    const recognized = {};
    for (const [field, aliases] of Object.entries(LABELS)) {
      const result = findRowValue(rows, aliases, { numeric: field !== "period" });
      values[field] = result.value;
      recognized[field] = result.found;
    }

    const recognizedFields = Object.keys(recognized).filter((field) => recognized[field]).sort();
    const missingFields = Object.keys(recognized).filter((field) => !recognized[field]).sort();
    const missingRequired = REQUIRED_FIELDS.filter((field) => !recognized[field]).sort();
    const refundAmount = recognized.refund_subtotal ? Math.abs(values.refund_subtotal) : null;
    const taxVat = absIfFound(values, recognized, "tax_vat");
    const taxPit = absIfFound(values, recognized, "tax_pit");
    const taxTotal = taxVat !== null && taxPit !== null ? taxVat + taxPit : null;
    const feeAds = absIfFound(values, recognized, "fee_ads");
    const shippingNet = recognized.shipping_net ? values.shipping_net : null;

    let feeTotal = null;
    if (
      recognized.source_total_fees &&
      shippingNet !== null &&
      taxTotal !== null &&
      feeAds !== null
    ) {
      feeTotal = Math.max(0, Math.abs(values.source_total_fees) - Math.abs(shippingNet) - taxTotal - feeAds);
    }

    return {
      _month: extractMonth(values.period),
      _parse_status: missingFields.length ? "partial" : "parsed",
      _template_language: inferTemplateLanguage(options.sheetName, recognizedFields),
      _recognized_fields: recognizedFields,
      _missing_fields: missingFields,
      _missing_required_fields: missingRequired,
      _source_total_fees: recognized.source_total_fees ? Math.abs(values.source_total_fees) : null,
      order_details: Array.isArray(options.orderDetails) ? options.orderDetails : [],
      gross_revenue: recognized.gross_revenue ? values.gross_revenue : null,
      refund_amount: refundAmount,
      net_product_revenue:
        recognized.subtotal_after && refundAmount !== null ? values.subtotal_after - refundAmount : null,
      platform_subsidy: null,
      seller_voucher: null,
      co_funded_voucher: null,
      shipping_net: shippingNet,
      fee_commission: absIfFound(values, recognized, "commission_fee"),
      fee_payment: absIfFound(values, recognized, "transaction_fee"),
      fee_service: completeAbsSum(values, recognized, ["sfr_service_fee", "flash_sale_fee"]),
      fee_affiliate: completeAbsSum(values, recognized, [
        "affiliate_main",
        "affiliate_ads",
        "affiliate_partner",
        "affiliate_deposit",
        "affiliate_refund",
      ]),
      fee_piship_sfr: absIfFound(values, recognized, "sfr_service_fee"),
      fee_handling: absIfFound(values, recognized, "order_handling_fee"),
      fee_ads: feeAds,
      fee_total: feeTotal,
      compensation: recognized.adjustments ? Math.max(0, values.adjustments) : null,
      tax_vat: taxVat,
      tax_pit: taxPit,
      tax_total: taxTotal,
      total_payout: recognized.total_settlement ? values.total_settlement : null,
    };
  }

  function rowValue(rowMap, aliases) {
    for (const alias of aliases) {
      const key = normalizeText(alias);
      if (Object.prototype.hasOwnProperty.call(rowMap, key)) {
        return { value: rowMap[key], found: true };
      }
    }
    return { value: null, found: false };
  }

  function detailValue(rowMap, aliases, options = {}) {
    const found = rowValue(rowMap, aliases);
    const number = moneyNumber(found.value);
    if (!found.found || number === null) return null;
    return options.absolute === false ? number : Math.abs(number);
  }

  function parseDetailRows(rows) {
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const headers = rows[0].map(normalizeText);
    const details = [];
    for (const row of rows.slice(1)) {
      const rowMap = {};
      headers.forEach((header, index) => {
        if (header) rowMap[header] = row[index];
      });
      const id = rowValue(rowMap, ["ID đơn hàng/điều chỉnh", "Order/adjustment ID"]);
      const type = rowValue(rowMap, ["Loại giao dịch", "Type"]);
      const orderId = String(id.value || "").trim();
      const rowType = normalizeText(type.value);
      if (!id.found || !type.found || orderId.length < 5) continue;
      if (rowType !== normalizeText("Đơn hàng") && rowType !== normalizeText("Order")) continue;
      details.push({
        order_id: orderId,
        fee_commission: detailValue(rowMap, LABELS.commission_fee),
        fee_payment: detailValue(rowMap, LABELS.transaction_fee),
        fee_service: detailValue(rowMap, LABELS.sfr_service_fee),
        fee_affiliate: detailValue(rowMap, LABELS.affiliate_main),
        fee_piship: detailValue(rowMap, ["Phí vận chuyển thực tế", "Actual shipping fee"]),
        fee_handling: detailValue(rowMap, LABELS.order_handling_fee),
        fee_ads: detailValue(rowMap, LABELS.fee_ads),
        tax_vat: detailValue(rowMap, LABELS.tax_vat),
        tax_pit: detailValue(rowMap, LABELS.tax_pit),
        total_fees: detailValue(rowMap, LABELS.source_total_fees),
        settlement: detailValue(rowMap, LABELS.total_settlement, { absolute: false }),
      });
    }
    return details;
  }

  function findSheet(workbook, aliases) {
    const aliasSet = new Set(aliases.map(normalizeText));
    for (const name of workbook.SheetNames || []) {
      if (aliasSet.has(normalizeText(name))) return { name, sheet: workbook.Sheets[name] };
    }
    return null;
  }

  function sheetRows(xlsx, sheet) {
    return xlsx.utils.sheet_to_json(sheet, { header: 1, defval: "" });
  }

  function parseWorkbook(workbook, xlsx) {
    const report = findSheet(workbook, ["Reports", "Báo cáo"]);
    if (!report) throw new Error("Không tìm thấy sheet Báo cáo/Reports trong file TikTok.");
    const detail = findSheet(workbook, ["Order details", "Chi tiết đơn hàng"]);
    const orderDetails = detail ? parseDetailRows(sheetRows(xlsx, detail.sheet)) : [];
    return parseReportRows(sheetRows(xlsx, report.sheet), {
      sheetName: report.name,
      orderDetails,
    });
  }

  async function parseFile(file, xlsx) {
    if (!xlsx || typeof xlsx.read !== "function" || !xlsx.utils) {
      throw new Error("Chưa tải được thư viện đọc Excel. Vui lòng tải lại trang.");
    }
    const buffer = await file.arrayBuffer();
    const workbook = xlsx.read(buffer);
    return parseWorkbook(workbook, xlsx);
  }

  return {
    LABELS,
    REQUIRED_FIELDS,
    moneyNumber,
    parseDetailRows,
    parseFile,
    parseReportRows,
    parseWorkbook,
  };
});
