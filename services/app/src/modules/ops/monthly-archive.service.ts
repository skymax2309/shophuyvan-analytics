/**
 * Monthly 60-Day Closed-Order Portable Archive Service (Rule 22, Rule 28).
 *
 * Guarantees:
 * - Runs as an explicit/monthly job keyed idempotently by VN calendar `period_key` ('YYYY-MM').
 *   MUST NOT be wired to the 10-minute reconciliation cron.
 * - Never executes `DELETE FROM orders` (zero destructive D1 deletes).
 * - Preserves all pending orders (CHO_XAC_NHAN, CHO_IN_DON, CHO_DONG_GOI, CHO_GIAO_HANG),
 *   complaints (KHIEU_NAI), open return_orders (PENDING, RECEIVED), and non-closed statuses.
 * - Encrypts bundles portably with Web Crypto PBKDF2-SHA256 + AES-256-GCM (no DPAPI),
 *   writes to R2 REPORTS_BUCKET, immediately verifies decrypt+restore SHA-256 readback,
 *   and uploads to Google Drive ONLY when OAuth is configured (fail-closed otherwise).
 */

import {
  getVietnamCurrentMonthKey,
  resolveVietnamMonthRange,
  resolveVietnamSixtyDayCutoffMs,
} from '../orders/order-period.util.ts';
import type { OrderEntity, OrderItemEntity } from '../orders/order.service.ts';
import {
  decryptAndVerifyPortableArchive,
  encryptPortableArchive,
  PORTABLE_ARCHIVE_CIPHER,
  PORTABLE_ARCHIVE_KDF,
} from './portable-archive-crypto.ts';
import {
  isGoogleDriveArchiveConfigured,
  uploadEncryptedArchiveToGoogleDrive,
  type ArchiveSyncStatus,
  type FetchLike,
  type GoogleDriveArchiveConfig,
} from './google-drive-archive.adapter.ts';

const PENDING_WAREHOUSE_STATUSES: ReadonlySet<string> = new Set([
  'CHO_XAC_NHAN',
  'CHO_IN_DON',
  'CHO_DONG_GOI',
  'CHO_GIAO_HANG',
]);

const CLOSED_ORDER_STATUSES: ReadonlySet<string> = new Set([
  'COMPLETED',
  'DELIVERED',
  'CANCELLED',
]);

const OPEN_RETURN_STATUSES: ReadonlySet<string> = new Set([
  'PENDING',
  'RECEIVED',
]);

const ENCRYPTION_MODE = `${PORTABLE_ARCHIVE_KDF}:${PORTABLE_ARCHIVE_CIPHER}`;

export interface OrderR2Reference {
  readonly orderId: string;
  readonly orderSn: string;
  readonly shopId: string;
  readonly labelR2Key: string | null;
  readonly packProofVideoKey: string | null;
  readonly r2PayloadKey: string | null;
}

export interface MonthlyArchiveBundle {
  readonly schema: 'omihub-monthly-archive-bundle/v1';
  readonly batchId: string;
  readonly periodKey: string;
  readonly cutoffEpochMs: number;
  readonly generatedAtIso: string;
  readonly orderCount: number;
  readonly itemCount: number;
  readonly skippedPendingCount: number;
  readonly skippedComplaintCount: number;
  readonly r2ReferencesCount: number;
  readonly orders: ReadonlyArray<OrderEntity>;
  readonly items: ReadonlyArray<OrderItemEntity>;
  readonly r2References: ReadonlyArray<OrderR2Reference>;
}

export interface OrderArchiveBatchRecord {
  readonly id: string;
  readonly period_key: string;
  readonly cutoff_epoch_ms: number;
  readonly status: ArchiveSyncStatus | string;
  readonly order_count: number;
  readonly item_count: number;
  readonly skipped_pending_count: number;
  readonly skipped_complaint_count: number;
  readonly manifest_sha256: string | null;
  readonly r2_archive_key: string | null;
  readonly drive_file_id: string | null;
  readonly encryption_mode: string;
  readonly restore_verified_at: number | null;
  readonly last_error: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

export interface MonthlyArchiveRunOptions {
  readonly passphrase: string;
  readonly periodKey?: string;
  readonly referenceNowMs?: number;
  readonly driveConfig?: GoogleDriveArchiveConfig | null;
  readonly fetchImpl?: FetchLike;
}

export interface MonthlyArchiveRunResult {
  readonly batchId: string;
  readonly periodKey: string;
  readonly cutoffEpochMs: number;
  readonly status: ArchiveSyncStatus;
  readonly idempotentReplay: boolean;
  readonly retried: boolean;
  readonly orderCount: number;
  readonly itemCount: number;
  readonly skippedPendingCount: number;
  readonly skippedComplaintCount: number;
  readonly manifestSha256: string;
  readonly ciphertextSha256: string;
  readonly r2ArchiveKey: string;
  readonly driveFileId: string | null;
  readonly encryptionMode: string;
  readonly restoreVerifiedAt: number;
  readonly driveReason?: string;
}

export interface VerifyArchiveRestoreResult {
  readonly verified: boolean;
  readonly batchId: string;
  readonly periodKey: string;
  readonly orderCount: number;
  readonly itemCount: number;
  readonly archivedItemLedgerCount: number;
  readonly manifestSha256: string;
  readonly ciphertextSha256: string;
  readonly restoreVerifiedAt: number;
  readonly r2ReferencesCount: number;
}

async function readR2ObjectText(obj: R2ObjectBody): Promise<string> {
  if (typeof (obj as unknown as { text?: () => Promise<string> }).text === 'function') {
    return (obj as unknown as { text: () => Promise<string> }).text();
  }
  return new Response(obj.body).text();
}

function buildArchiveR2Key(periodKey: string, batchId: string): string {
  return `archives/monthly/${periodKey}/${batchId}.omihub.enc.json`;
}

function buildDriveFileName(periodKey: string, batchId: string): string {
  return `omihub_archive_${periodKey}_${batchId}.omihub.enc.json`;
}

async function fetchOpenReturnOrderKeys(db: D1Database): Promise<Set<string>> {
  const keys = new Set<string>();
  try {
    const res = await db
      .prepare("SELECT shop_id, order_sn, return_status FROM return_orders WHERE return_status IN ('PENDING', 'RECEIVED');")
      .all<{ shop_id: string; order_sn: string; return_status: string }>();
    for (const row of res.results ?? []) {
      const status = String(row.return_status || '').trim().toUpperCase();
      if (OPEN_RETURN_STATUSES.has(status) && row.shop_id && row.order_sn) {
        keys.add(`${row.shop_id}::${row.order_sn}`);
      }
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (!msg.includes('no such table')) {
      throw err;
    }
  }
  return keys;
}

async function fetchPreviouslyArchivedOrderIds(db: D1Database): Promise<Set<string>> {
  const archived = new Set<string>();
  const res = await db
    .prepare('SELECT order_id FROM order_archive_items;')
    .all<{ order_id: string }>();
  for (const row of res.results ?? []) {
    if (row.order_id) {
      archived.add(row.order_id);
    }
  }
  return archived;
}

async function fetchScopedOrderItems(
  db: D1Database,
  eligibleOrders: ReadonlyArray<OrderEntity>
): Promise<OrderItemEntity[]> {
  if (eligibleOrders.length === 0) {
    return [];
  }

  const orderIds = eligibleOrders.map((o) => o.id).filter(Boolean);
  const wanted = new Set(orderIds);
  const items: OrderItemEntity[] = [];
  const chunkSize = 50;

  for (let i = 0; i < orderIds.length; i += chunkSize) {
    const chunk = orderIds.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    const res = await db
      .prepare(`SELECT * FROM order_items WHERE order_id IN (${placeholders}) ORDER BY created_at ASC, id ASC;`)
      .bind(...chunk)
      .all<OrderItemEntity>();
    for (const row of res.results ?? []) {
      if (wanted.has(row.order_id)) {
        items.push(row);
      }
    }
  }

  return items;
}

async function safeInsertArchiveAudit(
  db: D1Database,
  params: {
    readonly batchId: string;
    readonly periodKey: string;
    readonly status: ArchiveSyncStatus;
    readonly orderCount: number;
    readonly itemCount: number;
    readonly skippedPendingCount: number;
    readonly skippedComplaintCount: number;
    readonly nowMs: number;
  }
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         VALUES (?, 'system_monthly_archive', 'MONTHLY_ORDER_ARCHIVE_RUN', 'ARCHIVE_BATCH', ?, ?, ?);`
      )
      .bind(
        `aud_arch_${params.batchId}_${params.nowMs}`,
        params.batchId,
        `period=${params.periodKey}, status=${params.status}, orders=${params.orderCount}, items=${params.itemCount}, skippedPending=${params.skippedPendingCount}, skippedComplaint=${params.skippedComplaintCount}`,
        params.nowMs
      )
      .run();
  } catch {
    // Do not fail archive tracking if audit_logs is absent in isolated unit mocks
  }
}

/**
 * Runs an idempotent monthly 60-day closed-order archive cycle for one Vietnam calendar month (`period_key`).
 * Never deletes rows from `orders`.
 */
export async function runMonthlyClosedOrderArchive(
  db: D1Database,
  reportsBucket: R2Bucket,
  options: MonthlyArchiveRunOptions
): Promise<MonthlyArchiveRunResult> {
  const nowMs = options.referenceNowMs ?? Date.now();
  if (!Number.isFinite(nowMs)) {
    throw new Error('INVALID_REFERENCE_TIME: referenceNowMs must be a finite epoch millisecond timestamp.');
  }

  const periodKey = options.periodKey !== undefined
    ? resolveVietnamMonthRange(options.periodKey).month
    : getVietnamCurrentMonthKey(nowMs);
  const cutoffMs = resolveVietnamSixtyDayCutoffMs(nowMs);

  // Check for existing batch for this period_key (idempotency & safe Drive retry)
  const existing = await db
    .prepare('SELECT * FROM order_archive_batches WHERE period_key = ? LIMIT 1;')
    .bind(periodKey)
    .first<OrderArchiveBatchRecord>();

  if (existing) {
    if (!existing.r2_archive_key) {
      throw new Error(`ARCHIVE_BATCH_CORRUPT: Existing batch "${existing.id}" has no r2_archive_key.`);
    }

    const r2Obj = await reportsBucket.get(existing.r2_archive_key);
    if (!r2Obj) {
      throw new Error(`ARCHIVE_R2_BLOB_MISSING: Encrypted archive "${existing.r2_archive_key}" not found in R2.`);
    }
    const storedBlob = await readR2ObjectText(r2Obj);
    const verifiedExisting = await decryptAndVerifyPortableArchive<MonthlyArchiveBundle>(
      storedBlob,
      options.passphrase
    );

    if (
      verifiedExisting.plaintextSha256 !== existing.manifest_sha256 ||
      verifiedExisting.payload.orders.length !== existing.order_count ||
      verifiedExisting.payload.items.length !== existing.item_count
    ) {
      throw new Error(
        `ARCHIVE_READBACK_MISMATCH: Existing batch "${existing.id}" failed restore integrity verification.`
      );
    }

    const driveConfiguredNow = isGoogleDriveArchiveConfigured(options.driveConfig);
    const needsDriveSync =
      existing.status === 'ARCHIVE_PENDING' ||
      (existing.status === 'DRIVE_PENDING_AUTH' && driveConfiguredNow);

    if (!needsDriveSync || !driveConfiguredNow) {
      return {
        batchId: existing.id,
        periodKey: existing.period_key,
        cutoffEpochMs: existing.cutoff_epoch_ms,
        status: existing.status as ArchiveSyncStatus,
        idempotentReplay: true,
        retried: false,
        orderCount: existing.order_count,
        itemCount: existing.item_count,
        skippedPendingCount: existing.skipped_pending_count,
        skippedComplaintCount: existing.skipped_complaint_count,
        manifestSha256: existing.manifest_sha256 ?? verifiedExisting.plaintextSha256,
        ciphertextSha256: verifiedExisting.ciphertextSha256,
        r2ArchiveKey: existing.r2_archive_key,
        driveFileId: existing.drive_file_id ?? null,
        encryptionMode: existing.encryption_mode,
        restoreVerifiedAt: existing.restore_verified_at ?? nowMs,
        ...(existing.status === 'DRIVE_PENDING_AUTH'
          ? { driveReason: 'GOOGLE_DRIVE_OAUTH_NOT_CONFIGURED' }
          : existing.last_error
            ? { driveReason: existing.last_error }
            : {}),
      };
    }

    // Retry Google Drive upload + SHA-256 readback verification for the existing R2-verified batch
    const driveRes = await uploadEncryptedArchiveToGoogleDrive(
      options.driveConfig,
      {
        fileName: buildDriveFileName(existing.period_key, existing.id),
        content: storedBlob,
        mimeType: 'application/json',
        metadataProperties: {
          batchId: existing.id,
          periodKey: existing.period_key,
          plaintextSha256: verifiedExisting.plaintextSha256,
          ciphertextSha256: verifiedExisting.ciphertextSha256,
        },
      },
      options.fetchImpl
    );

    const retryNow = Date.now();
    const nextStatus: ArchiveSyncStatus =
      driveRes.uploaded && driveRes.verified ? 'DRIVE_UPLOADED_VERIFIED' : driveRes.status;
    const nextError = driveRes.uploaded && driveRes.verified ? null : (driveRes.reason ?? 'DRIVE_UPLOAD_FAILED');
    const nextDriveFileId = driveRes.fileId ?? existing.drive_file_id ?? null;

    await db
      .prepare(
        `UPDATE order_archive_batches
         SET status = ?, drive_file_id = ?, restore_verified_at = ?, last_error = ?, updated_at = ?
         WHERE id = ?;`
      )
      .bind(nextStatus, nextDriveFileId, retryNow, nextError, retryNow, existing.id)
      .run();

    return {
      batchId: existing.id,
      periodKey: existing.period_key,
      cutoffEpochMs: existing.cutoff_epoch_ms,
      status: nextStatus,
      idempotentReplay: true,
      retried: true,
      orderCount: existing.order_count,
      itemCount: existing.item_count,
      skippedPendingCount: existing.skipped_pending_count,
      skippedComplaintCount: existing.skipped_complaint_count,
      manifestSha256: existing.manifest_sha256 ?? verifiedExisting.plaintextSha256,
      ciphertextSha256: verifiedExisting.ciphertextSha256,
      r2ArchiveKey: existing.r2_archive_key,
      driveFileId: nextDriveFileId,
      encryptionMode: existing.encryption_mode,
      restoreVerifiedAt: retryNow,
      ...(nextError ? { driveReason: nextError } : {}),
    };
  }

  // Fresh monthly batch scan: ONLY orders with verified creation time strictly before cutoffMs
  const candidateOrdersRes = await db
    .prepare('SELECT * FROM orders WHERE created_at > 0 AND created_at < ? ORDER BY created_at ASC, id ASC;')
    .bind(cutoffMs)
    .all<OrderEntity>();
  const candidateOrders = candidateOrdersRes.results ?? [];

  const [openReturnKeys, previouslyArchivedIds] = await Promise.all([
    fetchOpenReturnOrderKeys(db),
    fetchPreviouslyArchivedOrderIds(db),
  ]);

  let skippedPendingCount = 0;
  let skippedComplaintCount = 0;
  const eligibleOrders: OrderEntity[] = [];

  for (const order of candidateOrders) {
    if (previouslyArchivedIds.has(order.id)) {
      continue;
    }

    const whStatus = String(order.warehouse_status || '').trim().toUpperCase();
    const mktStatus = String(order.status || '').trim().toUpperCase();
    const hasOpenReturn = openReturnKeys.has(`${order.shop_id}::${order.order_sn}`);

    if (PENDING_WAREHOUSE_STATUSES.has(whStatus)) {
      skippedPendingCount++;
      continue;
    }

    if (
      whStatus === 'KHIEU_NAI' ||
      hasOpenReturn ||
      !CLOSED_ORDER_STATUSES.has(mktStatus) ||
      whStatus !== 'DA_GIAO_HANG'
    ) {
      skippedComplaintCount++;
      continue;
    }

    eligibleOrders.push(order);
  }

  const collectedItems = await fetchScopedOrderItems(db, eligibleOrders);
  const r2References: OrderR2Reference[] = eligibleOrders.map((o) => ({
    orderId: o.id,
    orderSn: o.order_sn,
    shopId: o.shop_id,
    labelR2Key: o.label_r2_key ?? null,
    packProofVideoKey: o.pack_proof_video_key ?? null,
    r2PayloadKey: o.r2_payload_key ?? null,
  }));

  const batchId = `arch_${periodKey.replace('-', '')}_${crypto.randomUUID().slice(0, 8)}`;
  const r2ArchiveKey = buildArchiveR2Key(periodKey, batchId);

  const bundle: MonthlyArchiveBundle = {
    schema: 'omihub-monthly-archive-bundle/v1',
    batchId,
    periodKey,
    cutoffEpochMs: cutoffMs,
    generatedAtIso: new Date(nowMs).toISOString(),
    orderCount: eligibleOrders.length,
    itemCount: collectedItems.length,
    skippedPendingCount,
    skippedComplaintCount,
    r2ReferencesCount: r2References.length,
    orders: eligibleOrders,
    items: collectedItems,
    r2References,
  };

  // Encrypt with portable PBKDF2-SHA256 + AES-256-GCM
  const encryptedJson = await encryptPortableArchive(bundle, options.passphrase);
  const parsedEnvelope = JSON.parse(encryptedJson) as {
    plaintextSha256: string;
    ciphertextSha256: string;
  };

  // Write encrypted archive to R2 reportsBucket
  await reportsBucket.put(r2ArchiveKey, encryptedJson, {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8',
    },
    customMetadata: {
      batchId,
      periodKey,
      orderCount: String(eligibleOrders.length),
      itemCount: String(collectedItems.length),
      plaintextSha256: parsedEnvelope.plaintextSha256,
      ciphertextSha256: parsedEnvelope.ciphertextSha256,
    },
  });

  // Mandatory immediate readback + decrypt + restore integrity check BEFORE recording DB batch
  const storedObj = await reportsBucket.get(r2ArchiveKey);
  if (!storedObj) {
    throw new Error(`ARCHIVE_R2_READBACK_FAILED: Unable to read back "${r2ArchiveKey}" immediately after put.`);
  }
  const storedBlob = await readR2ObjectText(storedObj);
  const restored = await decryptAndVerifyPortableArchive<MonthlyArchiveBundle>(
    storedBlob,
    options.passphrase
  );

  if (
    restored.plaintextSha256 !== parsedEnvelope.plaintextSha256 ||
    restored.ciphertextSha256 !== parsedEnvelope.ciphertextSha256 ||
    restored.payload.orderCount !== eligibleOrders.length ||
    restored.payload.itemCount !== collectedItems.length ||
    restored.payload.orders.length !== eligibleOrders.length ||
    restored.payload.items.length !== collectedItems.length
  ) {
    throw new Error(
      `ARCHIVE_RESTORE_SELF_CHECK_FAILED: Readback verification mismatch for batch "${batchId}".`
    );
  }

  const restoreVerifiedAt = Date.now();
  const driveResult = await uploadEncryptedArchiveToGoogleDrive(
    options.driveConfig,
    {
      fileName: buildDriveFileName(periodKey, batchId),
      content: storedBlob,
      mimeType: 'application/json',
      metadataProperties: {
        batchId,
        periodKey,
        plaintextSha256: restored.plaintextSha256,
        ciphertextSha256: restored.ciphertextSha256,
      },
    },
    options.fetchImpl
  );

  const finalStatus: ArchiveSyncStatus =
    !driveResult.configured
      ? 'DRIVE_PENDING_AUTH'
      : driveResult.uploaded && driveResult.verified
        ? 'DRIVE_UPLOADED_VERIFIED'
        : 'ARCHIVE_PENDING';

  const lastError =
    finalStatus === 'ARCHIVE_PENDING' ? (driveResult.reason ?? 'DRIVE_UPLOAD_FAILED') : null;
  const driveFileId = driveResult.fileId ?? null;
  const recordedAt = Date.now();

  const insertBatchStmt = db
    .prepare(
      `INSERT INTO order_archive_batches (
        id, period_key, cutoff_epoch_ms, status,
        order_count, item_count, skipped_pending_count, skipped_complaint_count,
        manifest_sha256, r2_archive_key, drive_file_id, encryption_mode,
        restore_verified_at, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
    )
    .bind(
      batchId,
      periodKey,
      cutoffMs,
      finalStatus,
      eligibleOrders.length,
      collectedItems.length,
      skippedPendingCount,
      skippedComplaintCount,
      restored.plaintextSha256,
      r2ArchiveKey,
      driveFileId,
      ENCRYPTION_MODE,
      restoreVerifiedAt,
      lastError,
      recordedAt,
      recordedAt
    );

  const itemStmts = eligibleOrders.map((order) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO order_archive_items (
          batch_id, order_id, order_sn, shop_id, warehouse_status, order_created_at, archived_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?);`
      )
      .bind(
        batchId,
        order.id,
        order.order_sn,
        order.shop_id,
        order.warehouse_status,
        order.created_at,
        recordedAt
      )
  );

  if (itemStmts.length === 0) {
    await db.batch([insertBatchStmt]);
  } else {
    const firstChunk = itemStmts.slice(0, 49);
    await db.batch([insertBatchStmt, ...firstChunk]);
    for (let i = 49; i < itemStmts.length; i += 50) {
      await db.batch(itemStmts.slice(i, i + 50));
    }
  }

  await safeInsertArchiveAudit(db, {
    batchId,
    periodKey,
    status: finalStatus,
    orderCount: eligibleOrders.length,
    itemCount: collectedItems.length,
    skippedPendingCount,
    skippedComplaintCount,
    nowMs: recordedAt,
  });

  return {
    batchId,
    periodKey,
    cutoffEpochMs: cutoffMs,
    status: finalStatus,
    idempotentReplay: false,
    retried: false,
    orderCount: eligibleOrders.length,
    itemCount: collectedItems.length,
    skippedPendingCount,
    skippedComplaintCount,
    manifestSha256: restored.plaintextSha256,
    ciphertextSha256: restored.ciphertextSha256,
    r2ArchiveKey,
    driveFileId,
    encryptionMode: ENCRYPTION_MODE,
    restoreVerifiedAt,
    ...(driveResult.reason ? { driveReason: driveResult.reason } : {}),
  };
}

/**
 * Independently reads an encrypted monthly archive from R2, decrypts it with the supplied passphrase,
 * verifies SHA-256 manifest and D1 order/item counts, and updates `restore_verified_at`.
 */
export async function verifyArchiveBatchRestore(
  db: D1Database,
  reportsBucket: R2Bucket,
  params: { readonly batchId: string; readonly passphrase: string }
): Promise<VerifyArchiveRestoreResult> {
  const batchId = typeof params.batchId === 'string' ? params.batchId.trim() : '';
  if (!batchId) {
    throw new Error('INVALID_BATCH_ID: batchId is required.');
  }

  const batch = await db
    .prepare('SELECT * FROM order_archive_batches WHERE id = ? LIMIT 1;')
    .bind(batchId)
    .first<OrderArchiveBatchRecord>();

  if (!batch) {
    throw new Error(`ARCHIVE_BATCH_NOT_FOUND: Archive batch "${batchId}" does not exist.`);
  }
  if (!batch.r2_archive_key) {
    throw new Error(`ARCHIVE_R2_BLOB_MISSING: Archive batch "${batchId}" has no R2 archive key.`);
  }

  const storedObj = await reportsBucket.get(batch.r2_archive_key);
  if (!storedObj) {
    throw new Error(`ARCHIVE_R2_BLOB_MISSING: R2 object "${batch.r2_archive_key}" not found.`);
  }

  const storedBlob = await readR2ObjectText(storedObj);
  const restored = await decryptAndVerifyPortableArchive<MonthlyArchiveBundle>(
    storedBlob,
    params.passphrase
  );

  if (batch.manifest_sha256 && restored.plaintextSha256 !== batch.manifest_sha256) {
    throw new Error(
      `ARCHIVE_MANIFEST_SHA_MISMATCH: Expected ${batch.manifest_sha256}, got ${restored.plaintextSha256}.`
    );
  }
  if (
    restored.payload.orders.length !== batch.order_count ||
    restored.payload.items.length !== batch.item_count
  ) {
    throw new Error(
      `ARCHIVE_RESTORE_COUNT_MISMATCH: Expected orders=${batch.order_count}, items=${batch.item_count}; got orders=${restored.payload.orders.length}, items=${restored.payload.items.length}.`
    );
  }

  const ledgerCountRes = await db
    .prepare('SELECT COUNT(*) as total FROM order_archive_items WHERE batch_id = ?;')
    .bind(batchId)
    .first<{ total: number }>();
  const archivedItemLedgerCount = Number(ledgerCountRes?.total ?? 0);
  if (archivedItemLedgerCount !== batch.order_count) {
    throw new Error(
      `ARCHIVE_LEDGER_COUNT_MISMATCH: Expected ${batch.order_count} ledger items, found ${archivedItemLedgerCount}.`
    );
  }

  const verifiedAt = Date.now();
  await db
    .prepare('UPDATE order_archive_batches SET restore_verified_at = ?, updated_at = ? WHERE id = ?;')
    .bind(verifiedAt, verifiedAt, batchId)
    .run();

  return {
    verified: true,
    batchId: batch.id,
    periodKey: batch.period_key,
    orderCount: batch.order_count,
    itemCount: batch.item_count,
    archivedItemLedgerCount,
    manifestSha256: restored.plaintextSha256,
    ciphertextSha256: restored.ciphertextSha256,
    restoreVerifiedAt: verifiedAt,
    r2ReferencesCount: restored.payload.r2References?.length ?? 0,
  };
}

/**
 * Lists recent monthly archive batches ordered newest first (zero secret exposure).
 */
export async function listArchiveBatches(
  db: D1Database,
  limit: number = 24
): Promise<ReadonlyArray<OrderArchiveBatchRecord>> {
  const safeLimit = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.trunc(limit))) : 24;
  const res = await db
    .prepare('SELECT * FROM order_archive_batches ORDER BY created_at DESC LIMIT ?;')
    .bind(safeLimit)
    .all<OrderArchiveBatchRecord>();
  return res.results ?? [];
}
