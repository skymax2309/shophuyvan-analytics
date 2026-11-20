import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ShippingLabelService } from '../../services/app/src/modules/orders/shipping-label.service.ts';
import { ManifestService } from '../../services/app/src/modules/orders/manifest.service.ts';

describe('Phase 3 Integration: Thermal Label A6 & Handover Manifests', () => {
  it('should save A6 PDF shipping label to Cloudflare R2 with immutable headers and link to D1', async () => {
    const labelService = new ShippingLabelService();

    let savedR2Key = '';
    let savedR2Bytes: Uint8Array | null = null;
    let savedR2Options: any = null;

    const mockBucket = {
      async put(key: string, bytes: Uint8Array, options: any) {
        savedR2Key = key;
        savedR2Bytes = bytes;
        savedR2Options = options;
        return {} as any;
      },
      async get(key: string) {
        if (key === savedR2Key) {
          return {
            key,
            size: savedR2Bytes?.length ?? 0,
          } as any;
        }
        return null;
      },
    } as any;

    let updatedOrderSn = '';
    let updatedR2Key = '';

    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async run() {
                updatedR2Key = args[0];
                updatedOrderSn = args[2];
                return {};
              },
            };
          },
        };
      },
    } as any;

    const pdfBytes = labelService.generateMinimalA6PdfBytes(
      '241119ORDER01',
      'SPXVN123456789',
      'Shopee Xpress'
    );
    assert.ok(pdfBytes.length > 0);

    const res = await labelService.saveLabelPdf(mockBucket, mockDb, {
      shopId: 'shop_huyvan_shopee',
      orderSn: '241119ORDER01',
      pdfBytes,
    });

    assert.equal(res.success, true);
    assert.equal(res.r2Key, 'labels/shop_huyvan_shopee/241119ORDER01.pdf');
    assert.equal(savedR2Key, 'labels/shop_huyvan_shopee/241119ORDER01.pdf');
    assert.equal(savedR2Options.httpMetadata.contentType, 'application/pdf');
    assert.equal(savedR2Options.httpMetadata.cacheControl, 'public, max-age=604800, immutable');
    assert.equal(updatedR2Key, 'labels/shop_huyvan_shopee/241119ORDER01.pdf');
    assert.equal(updatedOrderSn, '241119ORDER01');

    // Test getLabelPdf
    const retrieved = await labelService.getLabelPdf(mockBucket, res.r2Key);
    assert.ok(retrieved);
    assert.equal(retrieved?.key, res.r2Key);
  });

  it('should aggregate pick list across multiple orders and create pick_lists in D1', async () => {
    const manifestService = new ManifestService();

    let capturedR2Key = '';
    let capturedR2Payload = '';

    const mockBucket = {
      async put(key: string, payload: string) {
        capturedR2Key = key;
        capturedR2Payload = payload;
        return {} as any;
      },
    } as any;

    let insertedPickListRecord: any = null;

    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async all() {
                // Emulate SELECT * FROM order_items WHERE order_sn IN (...)
                return {
                  results: [
                    { order_sn: 'ORD_01', sku: 'SKU_NOI_COM', item_name: 'Nồi cơm điện Cuckoo', quantity: 1 },
                    { order_sn: 'ORD_02', sku: 'SKU_NOI_COM', item_name: 'Nồi cơm điện Cuckoo', quantity: 2 },
                    { order_sn: 'ORD_02', sku: 'SKU_CHAO_CHONG_DINH', item_name: 'Chảo chống dính 26cm', quantity: 1 },
                  ],
                };
              },
              async run() {
                insertedPickListRecord = {
                  id: args[0],
                  batchCode: args[1],
                  operatorId: args[2],
                  orderCount: args[3],
                  totalItems: args[4],
                  status: 'PICKING',
                  r2DetailKey: args[5],
                };
                return {};
              },
            };
          },
        };
      },
    } as any;

    const res = await manifestService.createPickList(mockDb, mockBucket, {
      orderSns: ['ORD_01', 'ORD_02'],
      operatorId: 'operator_picker_01',
    });

    assert.equal(res.success, true);
    assert.equal(res.totalOrders, 2);
    assert.equal(res.totalItems, 4); // 1 + 2 + 1 = 4 items
    assert.ok(capturedR2Key.startsWith('picklists/'));
    assert.ok(capturedR2Payload.includes('SKU_NOI_COM'));

    const parsedPayload = JSON.parse(capturedR2Payload);
    assert.equal(parsedPayload.items.length, 2); // 2 distinct SKUs
    const cuckoo = parsedPayload.items.find((i: any) => i.sku === 'SKU_NOI_COM');
    assert.equal(cuckoo.totalQuantity, 3); // 1 + 2 = 3
  });

  it('should generate carrier handover manifest PDF and create handover_manifests in D1', async () => {
    const manifestService = new ManifestService();

    let capturedManifestPdfKey = '';
    const mockBucket = {
      async put(key: string, bytes: any) {
        capturedManifestPdfKey = key;
        return {} as any;
      },
    } as any;

    let insertedManifestRecord: any = null;
    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async run() {
                insertedManifestRecord = {
                  id: args[0],
                  manifestCode: args[1],
                  carrier: args[2],
                  packageCount: args[3],
                  driverName: args[4],
                  driverPhone: args[5],
                  r2PdfKey: args[6],
                };
                return {};
              },
            };
          },
        };
      },
    } as any;

    const res = await manifestService.createHandoverManifest(mockDb, mockBucket, {
      carrier: 'Shopee Xpress',
      orderSns: ['ORD_01', 'ORD_02', 'ORD_03'],
      driverName: 'Nguyen Van Tai Xe',
      driverPhone: '0933444555',
      operatorId: 'shipper_lead_01',
    });

    assert.equal(res.success, true);
    assert.equal(res.carrier, 'Shopee Xpress');
    assert.equal(res.packageCount, 3);
    assert.ok(res.manifestCode.startsWith('MNF_Shopee_Xpress_'));
    assert.equal(capturedManifestPdfKey, res.r2PdfKey);
    assert.equal(insertedManifestRecord.packageCount, 3);
    assert.equal(insertedManifestRecord.driverName, 'Nguyen Van Tai Xe');
  });
});
