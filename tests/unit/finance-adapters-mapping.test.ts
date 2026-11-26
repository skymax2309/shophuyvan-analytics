import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSellerCenterMoneyVnd,
  parseSellerCenterFinanceOrderList,
  parseSellerCenterFinanceTransactionDetail,
  parseSellerCenterBuyerPayment,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import {
  LazadaOmsConnector,
  parseLazadaAmount,
  parseLazadaSignedAmount,
} from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import { readFinanceViaAuthorizedSession } from '../../services/app/src/modules/channels/tiktok/tiktok-seller-endpoint-reader.mjs';

describe('R39 Finance Adapters Mapping & Signed Arithmetic Unit Tests', () => {
  describe('1. TikTok Seller Center Money Parser', () => {
    it('parses valid numeric, string, comma-formatted, and nested money values accurately', () => {
      assert.equal(parseSellerCenterMoneyVnd(150000), 150000);
      assert.equal(parseSellerCenterMoneyVnd('250000'), 250000);
      assert.equal(parseSellerCenterMoneyVnd('1,234,567'), 1234567);
      assert.equal(parseSellerCenterMoneyVnd({ amount: '89000' }), 89000);
      assert.equal(parseSellerCenterMoneyVnd({ amount: { amount: '45000' } }), 45000);
      assert.equal(parseSellerCenterMoneyVnd({ price_val: '99000' }), 99000);
    });

    it('preserves signed negative amounts for refunds and deductions', () => {
      assert.equal(parseSellerCenterMoneyVnd(-15000), -15000);
      assert.equal(parseSellerCenterMoneyVnd('-25000'), -25000);
      assert.equal(parseSellerCenterMoneyVnd({ amount: '-7500' }), -7500);
    });

    it('returns null for missing, undefined, empty, or invalid money representations', () => {
      assert.equal(parseSellerCenterMoneyVnd(null), null);
      assert.equal(parseSellerCenterMoneyVnd(undefined), null);
      assert.equal(parseSellerCenterMoneyVnd(''), null);
      assert.equal(parseSellerCenterMoneyVnd('   '), null);
      assert.equal(parseSellerCenterMoneyVnd('invalid_number'), null);
    });
  });

  describe('2. TikTok Seller Center Statement Order List Parser', () => {
    it('extracts statement details, order numbers, amounts and cursor metadata', () => {
      const samplePayload = {
        code: 0,
        data: {
          total_record: 42,
          search_next_cursor: 'CURSOR_ABC_123',
          search_next_has_more: true,
          order_records: [
            {
              statement_detail_id: 'STMT_001',
              reference_id: 'ORDER_SN_101',
              settlement_status: 2,
              settlement_amount: { amount: '185000', currency: 'VND' },
              earning_amount: { amount: '200000', currency: 'VND' },
              fees: { amount: '-15000', currency: 'VND' },
              shipping_amount: { amount: '0', currency: 'VND' },
              placed_time: 1710000000,
              settlement_time: 1710050000,
            },
            {
              statement_detail_id: 'STMT_002',
              trade_order_id: 'ORDER_SN_102',
              settlement_status: 1,
              settlement_amount: { amount: '0', currency: 'VND' },
              earning_amount: { amount: '350000', currency: 'VND' },
              fees: { amount: '-25000', currency: 'VND' },
              shipping_amount: { amount: '0', currency: 'VND' },
              placed_time: 1710010000,
            },
          ],
        },
      };

      const result = parseSellerCenterFinanceOrderList(samplePayload);
      assert.equal(result.totalCount, 42);
      assert.equal(result.nextCursor, 'CURSOR_ABC_123');
      assert.equal(result.hasMore, true);
      assert.equal(result.orders.length, 2);

      assert.equal(result.orders[0].statementDetailId, 'STMT_001');
      assert.equal(result.orders[0].orderSn, 'ORDER_SN_101');
      assert.equal(result.orders[0].settlementStatus, 2);
      assert.equal(result.orders[0].settlementAmountVnd, 185000);
      assert.equal(result.orders[0].earningAmountVnd, 200000);

      assert.equal(result.orders[1].statementDetailId, 'STMT_002');
      assert.equal(result.orders[1].orderSn, 'ORDER_SN_102');
      assert.equal(result.orders[1].settlementStatus, 1);
    });
  });

  describe('3. TikTok Nested Fee Tree & Unsettled Placeholder Zero Suppression', () => {
    it('suppresses placeholder 0 for unsettled pending orders (status=1) so INITIAL_SETTLEMENT=0 is NEVER emitted', () => {
      const pendingRaw = {
        code: 0,
        data: {
          order_record: {
            statement_detail_id: 'STMT_PENDING_01',
            reference_id: 'ORDER_PENDING_101',
            settlement_status: 1, // PENDING
            settlement_amount: { amount: '0' }, // Placeholder 0 sent by Seller Center
            earning_amount: { amount: '120000' },
            fees: { amount: '-12000' },
            in_come: { fee_list: [] },
            out_come: { fee_list: [] },
            placed_time: 1710000000,
          },
        },
      };

      const parsed = parseSellerCenterFinanceTransactionDetail(pendingRaw);
      assert.equal(parsed.settlementStatus, 1);
      assert.equal(parsed.settlementAmountVnd, null, 'Placeholder zero must be coerced to null for unsettled pending orders');
      assert.equal(parsed.earningAmountVnd, 120000);
    });

    it('builds hierarchical feeTree without double-counting sub_fees in top-level categories', () => {
      const settledRaw = {
        code: 0,
        data: {
          order_record: {
            statement_detail_id: 'STMT_SETTLED_01',
            reference_id: 'ORDER_SETTLED_101',
            settlement_status: 2,
            settlement_amount: { amount: '183500' },
            earning_amount: { amount: '210000' },
            fees: { amount: '-26500' },
            settlement_time: 1710060000,
            in_come: {
              amount: { amount: '210000' },
              fee_list: [
                {
                  type: 'subtotal_after_discount',
                  amount: { amount: '210000' },
                  sub_fees: [
                    { type: 'subtotal_before_discount', amount: { amount: '230000' } },
                    { type: 'seller_discount', amount: { amount: '-20000' } },
                  ],
                },
              ],
            },
            out_come: {
              amount: { amount: '-26500' },
              fee_list: [
                {
                  type: 'total_transaction_fee',
                  amount: { amount: '-6000' },
                },
                {
                  type: 'platform_commission',
                  amount: { amount: '-12000' },
                },
                {
                  type: 'ID_order_processing_fee',
                  amount: { amount: '-2000' },
                },
                {
                  type: 'finance_statement_item_shipping_fee_guarantee_service_fee_tooltip',
                  amount: { amount: '-1500' },
                },
                {
                  type: 'affiliate_commission',
                  amount: { amount: '-3000' }, // Negative affiliate
                },
                {
                  type: 'withholding_vat',
                  amount: { amount: '-1200' },
                },
                {
                  type: 'withholding_pit',
                  amount: { amount: '-800' },
                },
              ],
            },
          },
        },
      };

      const parsed = parseSellerCenterFinanceTransactionDetail(settledRaw);
      assert.equal(parsed.settlementStatus, 2);
      assert.equal(parsed.settlementAmountVnd, 183500);
      assert.equal(parsed.eventKind, 'INITIAL_SETTLEMENT');

      // Check 14 categories
      const d = parsed.details;
      assert.equal(d.paymentFee, -6000);
      assert.equal(d.fixedFee, -14000, 'platform_commission (-12000) + ID_order_processing_fee (-2000)');
      assert.equal(d.serviceFee, -1500);
      assert.equal(d.affiliateFee, -3000, 'affiliate_commission must remain negative');
      assert.equal(d.vat, -1200);
      assert.equal(d.pit, -800);
      assert.equal(d.taxWithheld, -2000, 'vat + pit');

      // Check feeTree hierarchy
      assert.ok(Array.isArray(parsed.feeTree));
      // Top level nodes have parentId === null
      const topNodes = parsed.feeTree.filter(n => n.parentId === null);
      assert.equal(topNodes.length, 8, '1 income + 7 outcome top-level nodes');

      // Sub fees have parentId pointing to top-level node
      const subNodes = parsed.feeTree.filter(n => n.parentId !== null);
      assert.equal(subNodes.length, 2, 'subtotal_before_discount and seller_discount child nodes');
      assert.equal(subNodes[0].parentId, topNodes[0].id);
      assert.equal(subNodes[1].parentId, topNodes[0].id);
    });

    it('classifies negative settlement amount as ADJUSTMENT event kind', () => {
      const adjustmentRaw = {
        code: 0,
        data: {
          order_record: {
            statement_detail_id: 'STMT_ADJ_01',
            reference_id: 'ORDER_ADJ_101',
            settlement_status: 2,
            settlement_amount: { amount: '-50000' },
            earning_amount: { amount: '-50000' },
            fees: { amount: '0' },
            settlement_time: 1710080000,
            in_come: { fee_list: [] },
            out_come: {
              fee_list: [
                {
                  type: 'subtotal_after_discount_refund',
                  amount: { amount: '-50000' },
                },
              ],
            },
          },
        },
      };

      const parsed = parseSellerCenterFinanceTransactionDetail(adjustmentRaw);
      assert.equal(parsed.settlementAmountVnd, -50000);
      assert.equal(parsed.eventKind, 'ADJUSTMENT');
      assert.equal(parsed.details.refund, -50000);
    });
  });

  describe('4. TikTok Buyer Payment Extraction', () => {
    it('extracts grand_total VND from /api/fulfillment/order/get payload', () => {
      const buyerRaw = {
        code: 0,
        data: {
          main_order: [
            {
              main_order_id: 'ORDER_BUYER_01',
              price_module: {
                grand_total: {
                  price_val: '249000',
                  currency: 'VND',
                },
              },
            },
          ],
        },
      };

      const result = parseSellerCenterBuyerPayment(buyerRaw, 'ORDER_BUYER_01');
      assert.ok(result);
      assert.equal(result.orderSn, 'ORDER_BUYER_01');
      assert.equal(result.grandTotalVnd, 249000);
      assert.equal(result.currency, 'VND');
    });
  });

  describe('5. Shopee Connector Permission Probe', () => {
    it('classifies error_permission as PERMISSION_MISSING', async () => {
      const mockFetcher: typeof fetch = async () => {
        return new Response(JSON.stringify({
          error: 'error_permission',
          message: 'The partner has no permission to access payment escrow API',
        }), { status: 403, headers: { 'Content-Type': 'application/json' } });
      };

      const connector = new ShopeeConnector(mockFetcher);
      const probe = await connector.probeFinancePermission({
        channelId: 'shopee',
        shopId: 'shop_001',
        credentials: { partnerId: '2032909', partnerKey: 'test_key_0000000000000000', shopId: 'shop_001', channelId: 'shopee' },
        tokens: { accessToken: 'token_123', refreshToken: 'ref_123' },
      });

      assert.equal(probe.granted, false);
      assert.equal(probe.status, 'PERMISSION_MISSING');
      assert.equal(probe.code, 'error_permission');
    });

    it('classifies token expiration as REAUTH_REQUIRED', async () => {
      const mockFetcher: typeof fetch = async () => {
        return new Response(JSON.stringify({
          error: 'error_auth',
          message: 'Access token expired',
        }), { status: 401, headers: { 'Content-Type': 'application/json' } });
      };

      const connector = new ShopeeConnector(mockFetcher);
      const probe = await connector.probeFinancePermission({
        channelId: 'shopee',
        shopId: 'shop_001',
        credentials: { partnerId: '2032909', partnerKey: 'test_key_0000000000000000', shopId: 'shop_001', channelId: 'shopee' },
        tokens: { accessToken: 'token_123', refreshToken: 'ref_123' },
      });

      assert.equal(probe.granted, false);
      assert.equal(probe.status, 'REAUTH_REQUIRED');
    });
  });

  describe('6. Lazada Connector Permission Probe', () => {
    it('classifies test environment shops as TEST_ENV_UNVERIFIED without remote calls', async () => {
      let callCount = 0;
      const mockFetcher: typeof fetch = async () => {
        callCount++;
        return new Response(JSON.stringify({ code: '0' }), { status: 200 });
      };

      const connector = new LazadaOmsConnector(mockFetcher);
      const probe = await connector.probeFinancePermission({
        channelId: 'lazada',
        shopId: 'shop_lzd_test',
        credentials: {
          partnerId: '135731',
          partnerKey: 'test_secret_0000000000000000',
          shopId: 'shop_lzd_test',
          channelId: 'lazada',
          environment: 'test',
        },
        tokens: { accessToken: 'token_lzd', refreshToken: 'ref_lzd' },
      });

      assert.equal(probe.granted, false);
      assert.equal(probe.status, 'TEST_ENV_UNVERIFIED');
      assert.equal(callCount, 0, 'Must do zero remote calls for test environment');
    });

    it('classifies InsufficientToken / AccessDenied as PERMISSION_MISSING', async () => {
      const mockFetcher: typeof fetch = async () => {
        return new Response(JSON.stringify({
          code: 'IllegalAccessToken',
          message: 'The token does not have scope finance.payout.read',
        }), { status: 403, headers: { 'Content-Type': 'application/json' } });
      };

      const connector = new LazadaOmsConnector(mockFetcher);
      const probe = await connector.probeFinancePermission({
        channelId: 'lazada',
        shopId: 'shop_lzd_live',
        credentials: {
          partnerId: '135731',
          partnerKey: 'test_secret_0000000000000000',
          shopId: 'shop_lzd_live',
          channelId: 'lazada',
          environment: 'live',
        },
        tokens: { accessToken: 'token_lzd', refreshToken: 'ref_lzd' },
      });

      assert.equal(probe.granted, false);
      assert.equal(probe.status, 'PERMISSION_MISSING');
    });

    it('parses signed positive and negative VND amounts via parseLazadaSignedAmount without breaking parseLazadaAmount', () => {
      assert.deepEqual(parseLazadaAmount('-25000'), { present: false, value: null });
      assert.deepEqual(parseLazadaSignedAmount('-25000'), { present: true, value: -25000 });
      assert.deepEqual(parseLazadaSignedAmount('-1,500'), { present: true, value: -1500 });
      assert.deepEqual(parseLazadaSignedAmount('185,000'), { present: true, value: 185000 });
      assert.deepEqual(parseLazadaSignedAmount(0), { present: true, value: 0 });
      assert.deepEqual(parseLazadaSignedAmount(''), { present: false, value: null });
    });
  });

  describe('7. TikTok Deep FeeTree Sanitization, Cross-Shop Guard & Authorized Session Reader', () => {
    it('sanitizes spaced/Unicode fee codes for 0017 schema and recurses 3-level sub_fees without double-counting', () => {
      const detail = parseSellerCenterFinanceTransactionDetail({
        data: {
          order_record: {
            statement_detail_id: 'stmt_deep_01',
            reference_id: 'ORD_DEEP_01',
            seller_id: '74990123456',
            settlement_status: 2,
            settlement_amount: '80000',
            fees: '-20000',
            out_come: {
              fee_list: [
                {
                  type: 'platform_commission',
                  amount: '-20000',
                  sub_fees: [
                    {
                      fee_name: 'Phí nền tảng cấp 2',
                      amount: '-12000',
                      sub_fees: [
                        { fee_name: 'Chi tiết cấp 3 (VN)', amount: '-12000' },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        },
      }, '74990123456');

      assert.equal(detail.details.fixedFee, -20000, 'Must NEVER double-count sub_fees into fixedFee');
      assert.equal(detail.feeTree.length, 3);
      assert.equal(detail.feeTree[0].parentId, null);
      assert.equal(detail.feeTree[1].parentId, detail.feeTree[0].id);
      assert.equal(detail.feeTree[2].parentId, detail.feeTree[1].id);
      for (const node of detail.feeTree) {
        assert.match(node.sourceCode, /^[A-Za-z0-9._:/-]{1,128}$/, `Invalid sanitized code: ${node.sourceCode}`);
      }
    });

    it('rejects cross-shop transaction detail payload when seller_id mismatches expectedShopId', () => {
      assert.throws(() => {
        parseSellerCenterFinanceTransactionDetail({
          data: {
            order_record: {
              statement_detail_id: 'stmt_wrong_shop',
              reference_id: 'ORD_WRONG',
              seller_id: '999999999',
              settlement_status: 2,
              settlement_amount: '50000',
            },
          },
        }, '74990123456');
      }, /CROSS_SHOP_FINANCE_MISMATCH/);
    });

    it('orchestrates all 5 verified :19521 endpoints cleanly via readFinanceViaAuthorizedSession', async () => {
      const seenPaths: string[] = [];
      const mockRequest = async ({ path }: { path: string }) => {
        seenPaths.push(path);
        if (path.includes('/api/v1/seller/workbench/get_all_sellers')) {
          return {
            status: 200,
            data: {
              code: 0,
              data: {
                sellers_data: {
                  '74990123456': {
                    global_seller: {
                      seller_map: [{ seller_id: '74990123456', region: 'VN', is_visible: true, seller_name: 'HV VN' }],
                    },
                  },
                },
              },
            },
          };
        }
        if (path.includes('/api/v1/pay/settlement/settings')) {
          return { status: 200, data: { code: 0, data: { statement_version: { value: 0 } } } };
        }
        if (path.includes('/api/v1/pay/statement/order/list') && path.includes('settlement_status=2')) {
          return {
            status: 200,
            data: {
              code: 0,
              data: {
                order_records: [
                  { statement_detail_id: 'det_settled_1', reference_id: 'TT_S_1', settlement_status: 2, settlement_amount: '95000' },
                ],
              },
            },
          };
        }
        if (path.includes('/api/v1/pay/statement/order/list') && path.includes('settlement_status=1')) {
          return {
            status: 200,
            data: {
              code: 0,
              data: {
                order_records: [
                  { statement_detail_id: 'det_pending_1', reference_id: 'TT_P_1', settlement_status: 1, settlement_amount: '0' },
                ],
              },
            },
          };
        }
        if (path.includes('/api/v1/pay/statement/transaction/detail')) {
          const isPending = path.includes('det_pending_1');
          return {
            status: 200,
            data: {
              code: 0,
              data: {
                order_record: {
                  statement_detail_id: isPending ? 'det_pending_1' : 'det_settled_1',
                  reference_id: isPending ? 'TT_P_1' : 'TT_S_1',
                  settlement_status: isPending ? 1 : 2,
                  settlement_amount: isPending ? '0' : '95000',
                  fees: isPending ? '0' : '-5000',
                  out_come: {
                    fee_list: isPending ? [] : [{ type: 'total_transaction_fee', amount: '-5000' }],
                  },
                },
              },
            },
          };
        }
        if (path.includes('/api/fulfillment/order/get')) {
          return {
            status: 200,
            data: {
              code: 0,
              data: {
                main_order: [
                  { main_order_id: 'TT_S_1', price_module: { grand_total: { amount: '100000', currency: 'VND' } } },
                  { main_order_id: 'TT_P_1', price_module: { grand_total: { amount: '80000', currency: 'VND' } } },
                ],
              },
            },
          };
        }
        return { status: 404, data: {} };
      };

      const res = await readFinanceViaAuthorizedSession(mockRequest, {
        expectedShopId: '74990123456',
        limit: 10,
        includeUnsettled: true,
        includeBuyerOrders: true,
        sleepFn: async () => {},
      });

      assert.equal(res.identity.sellerId, '74990123456');
      assert.equal(res.statementVersion, 0);
      assert.equal(res.scannedRecords, 2);
      assert.equal(res.settledCount, 1);
      assert.equal(res.unsettledSkippedCount, 1, 'Pending status=1 placeholder 0 must be skipped');
      assert.equal(res.parsedTransactions.length, 1);
      assert.equal(res.parsedTransactions[0].orderSn, 'TT_S_1');
      assert.equal(res.parsedTransactions[0].details.paymentFee, -5000);
      assert.equal(res.buyerObservationsCount, 2);
      assert.ok(seenPaths.some((p) => p.includes('/api/v1/seller/workbench/get_all_sellers')));
      assert.ok(seenPaths.some((p) => p.includes('/api/v1/pay/settlement/settings')));
      assert.ok(seenPaths.some((p) => p.includes('/api/v1/pay/statement/order/list')));
      assert.ok(seenPaths.some((p) => p.includes('/api/v1/pay/statement/transaction/detail')));
      assert.ok(seenPaths.some((p) => p.includes('/api/fulfillment/order/get')));
    });

    it('P0-2: fails closed when settlement_status is missing, 0, or non-2 and omits fabricated timestamps', () => {
      const missingStatus = parseSellerCenterFinanceTransactionDetail({
        data: {
          order_record: {
            statement_detail_id: 'det_missing_st',
            reference_id: 'TT_MISSING_ST',
            settlement_amount: '0',
          },
        },
      });
      assert.equal(missingStatus.settlementStatus, null);
      assert.equal(missingStatus.settlementAmountVnd, null);
      assert.equal(missingStatus.occurredAt, null);

      const statusZero = parseSellerCenterFinanceTransactionDetail({
        data: {
          order_record: {
            statement_detail_id: 'det_zero_st',
            reference_id: 'TT_ZERO_ST',
            settlement_status: 0,
            settlement_amount: '50000',
          },
        },
      });
      assert.equal(statusZero.settlementStatus, 0);
      assert.equal(statusZero.settlementAmountVnd, null);
    });

    it('P1-3: Lazada probeFinancePermission probes /finance/transaction/details/get', async () => {
      const seenUrls: string[] = [];
      const mockFetcher: typeof fetch = async (url) => {
        seenUrls.push(url.toString());
        return new Response(JSON.stringify({ code: '0', data: [] }), { status: 200 });
      };
      const connector = new LazadaOmsConnector(mockFetcher);
      const probe = await connector.probeFinancePermission({
        channelId: 'lazada',
        shopId: 'shop_lzd_live',
        credentials: {
          partnerId: '135731',
          partnerKey: 'test_secret_0000000000000000',
          shopId: 'shop_lzd_live',
          channelId: 'lazada',
          environment: 'live',
        },
        tokens: { accessToken: 'token_lzd', refreshToken: 'ref_lzd' },
      });
      assert.equal(probe.granted, true);
      assert.ok(seenUrls.some((u) => u.includes('/finance/transaction/details/get')));
      assert.equal(seenUrls.some((u) => u.includes('/finance/payout/status/get')), false);
    });

    it('P1-4: readFinanceViaAuthorizedSession re-throws SESSION_EXPIRED, 429, and CROSS_SHOP_FINANCE_MISMATCH', async () => {
      const mkBaseRequest = (onDetail: (path: string) => any) => async ({ path }: { path: string }) => {
        if (path.includes('/api/v1/seller/workbench/get_all_sellers')) {
          return {
            status: 200,
            data: { code: 0, data: { sellers_data: { s1: { global_seller: { seller_map: [{ seller_id: '74990123456', region: 'VN' }] } } } } },
          };
        }
        if (path.includes('/api/v1/pay/settlement/settings')) {
          return { status: 200, data: { code: 0, data: { statement_version: { value: 0 } } } };
        }
        if (path.includes('/api/v1/pay/statement/order/list')) {
          return {
            status: 200,
            data: { code: 0, data: { order_records: [{ statement_detail_id: 'det_err', reference_id: 'TT_ERR', settlement_status: 2 }] } },
          };
        }
        return onDetail(path);
      };

      await assert.rejects(
        () =>
          readFinanceViaAuthorizedSession(
            mkBaseRequest(() => ({ status: 401, data: {} })),
            { expectedShopId: '74990123456', sleepFn: async () => {} }
          ),
        /SESSION_EXPIRED/
      );

      await assert.rejects(
        () =>
          readFinanceViaAuthorizedSession(
            mkBaseRequest(() => {
              throw new Error('SESSION_EXPIRED');
            }),
            { expectedShopId: '74990123456', sleepFn: async () => {} }
          ),
        /SESSION_EXPIRED/
      );

      await assert.rejects(
        () =>
          readFinanceViaAuthorizedSession(
            mkBaseRequest(() => ({ status: 429, data: {} })),
            { expectedShopId: '74990123456', sleepFn: async () => {} }
          ),
        /FINANCE_ENDPOINT_RATE_LIMITED/
      );

      await assert.rejects(
        () =>
          readFinanceViaAuthorizedSession(
            mkBaseRequest(() => {
              const e: any = new Error('FINANCE_ENDPOINT_RATE_LIMITED (429)');
              e.status = 429;
              throw e;
            }),
            { expectedShopId: '74990123456', sleepFn: async () => {} }
          ),
        /FINANCE_ENDPOINT_RATE_LIMITED|429/
      );

      await assert.rejects(
        () =>
          readFinanceViaAuthorizedSession(
            mkBaseRequest(() => ({
              status: 200,
              data: {
                code: 0,
                data: {
                  order_record: {
                    statement_detail_id: 'det_err',
                    reference_id: 'TT_ERR',
                    seller_id: '99999999999',
                    settlement_status: 2,
                    settlement_amount: '50000',
                  },
                },
              },
            })),
            { expectedShopId: '74990123456', sleepFn: async () => {} }
          ),
        /CROSS_SHOP_FINANCE_MISMATCH/
      );
    });
  });
});
