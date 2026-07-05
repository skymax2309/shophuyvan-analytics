import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const parser = require("../apps/fe/js/reports/tiktok-finance-parser.js");

function rowsFromPairs(pairs) {
  return pairs.map(([label, value]) => [label, value]);
}

function fullVietnameseRows(overrides = {}) {
  const values = {
    "Khoảng thời gian": "2026/05/01 - 2026/05/31",
    "Tổng số tiền quyết toán": "24.983.542đ",
    "Tổng doanh thu": "34.140.400đ",
    "Tổng phụ sau giảm giá của người bán": "34.140.400đ",
    "Tổng phụ của khoản hoàn tiền sau giảm giá của người bán": "0đ",
    "Tổng phí": "-9.174.458đ",
    "Phí vận chuyển của người bán": "-27.200đ",
    "Phí giao dịch": "-771.000đ",
    "Phí hoa hồng của TikTok Shop": "-5.123.000đ",
    "Phí xử lý đơn hàng": "-350.000đ",
    "Phí dịch vụ SFR": "-123.456đ",
    "Phí dịch vụ Flash Sale": "-654.321đ",
    "Hoa hồng liên kết": "-1.000.000đ",
    "Hoa hồng liên kết Quảng cáo cửa hàng": "0đ",
    "Hoa hồng của đối tác liên kết": "0đ",
    "Tiền cọc hoa hồng liên kết": "0đ",
    "Hoàn hoa hồng liên kết": "0đ",
    "Thuế GTGT do TikTok Shop khấu trừ": "-405.789đ",
    "Thuế TNCN do TikTok Shop khấu trừ": "-106.320đ",
    "GMV thanh toán cho Quảng bá": "0đ",
    "Điều chỉnh": "0đ",
    ...overrides,
  };
  return rowsFromPairs(Object.entries(values).filter(([, value]) => value !== undefined));
}

{
  const result = parser.parseReportRows(fullVietnameseRows(), { sheetName: "Báo cáo" });
  assert.equal(result._month, "2026-05");
  assert.equal(result._parse_status, "parsed");
  assert.equal(result._template_language, "vi");
  assert.equal(result.gross_revenue, 34140400);
  assert.equal(result.total_payout, 24983542);
  assert.equal(result.shipping_net, -27200);
  assert.equal(result.tax_total, 512109);
  assert.equal(result.fee_ads, 0);
  assert.equal(result.fee_total, 8635149);
  assert.equal(result.platform_subsidy, null);
  assert.equal(result.seller_voucher, null);
  assert.equal(result.co_funded_voucher, null);
  assert.ok(result._recognized_fields.includes("fee_ads"));
  assert.ok(!result._missing_fields.includes("fee_ads"));
}

{
  const result = parser.parseReportRows(fullVietnameseRows({
    "GMV thanh toán cho Quảng bá": undefined,
  }), { sheetName: "Báo cáo" });
  assert.equal(result._parse_status, "partial");
  assert.ok(result._missing_fields.includes("fee_ads"));
  assert.equal(result.fee_ads, null);
  assert.equal(result.fee_total, null);
}

{
  const rows = rowsFromPairs([
    ["Time period:", "2026/05/01 - 2026/05/31"],
    ["Total settlement amount", "24,983,542"],
    ["Total Revenue", "34,140,400"],
    ["Subtotal after seller discounts", "34,140,400"],
    ["Refund subtotal after seller discounts", "0"],
    ["Total Fees", "-9,174,458"],
    ["Seller shipping fee", "-27,200"],
    ["VAT withheld by TikTok Shop", "-405,789"],
    ["PIT withheld by TikTok Shop", "-106,320"],
    ["GMV Payment for TikTok Ads", "0"],
  ]);
  const result = parser.parseReportRows(rows, { sheetName: "Reports" });
  assert.equal(result._template_language, "en");
  assert.equal(result._month, "2026-05");
  assert.equal(result.fee_total, 8635149);
}

{
  const details = parser.parseDetailRows([
    [
      "ID đơn hàng/điều chỉnh",
      "Loại giao dịch",
      "Phí hoa hồng của TikTok Shop",
      "Phí giao dịch",
      "Phí dịch vụ SFR",
      "Hoa hồng liên kết",
      "Phí vận chuyển thực tế",
      "Phí xử lý đơn hàng",
      "GMV thanh toán cho Quảng bá",
      "Thuế GTGT do TikTok Shop khấu trừ",
      "Thuế TNCN do TikTok Shop khấu trừ",
      "Tổng phí",
      "Tổng số tiền quyết toán",
    ],
    ["584831876769417122", "Đơn hàng", "-1000", "-200", "0", "0", "-3000", "-400", "0", "-50", "-10", "-4660", "12345"],
    ["adjustment-only", "Điều chỉnh", "-9", "-9", "0", "0", "0", "0", "0", "0", "0", "-18", "-18"],
  ]);
  assert.equal(details.length, 1);
  assert.equal(details[0].order_id, "584831876769417122");
  assert.equal(details[0].fee_service, 0);
  assert.equal(details[0].fee_ads, 0);
  assert.equal(details[0].settlement, 12345);
}

console.log("TikTok manual report parser tests passed");
