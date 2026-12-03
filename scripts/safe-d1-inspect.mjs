/**
 * ShopHuyVan Safe D1 Diagnostic Query Guard
 *
 * Prevents accidental full-table scans, correlated subqueries, unbounded SELECTs,
 * or write queries against live Cloudflare D1 production.
 *
 * Usage:
 *   node scripts/safe-d1-inspect.mjs --dry-run-local --sql "SELECT ... LIMIT 20"
 *   node scripts/safe-d1-inspect.mjs --sql "SELECT ... LIMIT 20"
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

export const DEFAULT_MAX_DIAGNOSTIC_LIMIT = 100;
export const DEFAULT_MAX_D1_ROWS_READ_PERCENT = 50;

export const PROTECTED_LARGE_D1_TABLES = Object.freeze([
  'orders',
  'order_items',
  'order_event_ledger',
  'order_logistics_timelines',
  'order_financials',
  'finance_order_observations',
  'audit_logs',
  'inventory_ledger',
]);

const FORBIDDEN_WRITE_OR_DDL_RE =
  /\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|PRAGMA|ATTACH|DETACH|VACUUM|REINDEX|BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\b/i;

const SUBQUERY_RE = /\(\s*(?:WITH\b|SELECT\b)/i;
const CROSS_JOIN_RE = /\bCROSS\s+JOIN\b/i;

function stripSqlCommentsAndLiterals(sql) {
  return String(sql || '').replace(
    /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"/g,
    (tok) => (tok.startsWith('"') ? tok : tok.startsWith("'") ? "''" : ' ')
  );
}

function hasCommaJoinInFromClause(scrubbedSql) {
  const fromMatch = /\bFROM\b/i.exec(scrubbedSql);
  if (!fromMatch) return false;
  const tail = scrubbedSql.slice(fromMatch.index + fromMatch[0].length);
  const stopMatch = /\b(WHERE|GROUP\s+BY|HAVING|WINDOW|ORDER\s+BY|LIMIT|UNION|INTERSECT|EXCEPT)\b/i.exec(tail);
  const fromBody = stopMatch ? tail.slice(0, stopMatch.index) : tail;
  let depth = 0;
  for (let i = 0; i < fromBody.length; i++) {
    const ch = fromBody[i];
    if (ch === '(') depth++;
    else if (ch === ')' && depth > 0) depth--;
    else if (ch === ',' && depth === 0) return true;
  }
  return false;
}

export function validateSafeDiagnosticSql(rawSql, options = {}) {
  const maxLimit = Number.isInteger(options.maxLimit) && options.maxLimit > 0
    ? options.maxLimit
    : DEFAULT_MAX_DIAGNOSTIC_LIMIT;

  const trimmed = String(rawSql || '').trim().replace(/;+\s*$/, '').trim();
  if (!trimmed) {
    return { ok: false, reasonCode: 'EMPTY_SQL', message: 'SQL query must not be empty.' };
  }

  const scrubbed = stripSqlCommentsAndLiterals(trimmed);
  if (scrubbed.includes(';')) {
    return {
      ok: false,
      reasonCode: 'MULTI_STATEMENT_FORBIDDEN',
      message: 'Multiple SQL statements separated by ";" are forbidden.',
    };
  }

  if (!/^\s*SELECT\b/i.test(scrubbed)) {
    return {
      ok: false,
      reasonCode: 'ONLY_SELECT_ALLOWED',
      message: 'Only single read-only SELECT statements are permitted.',
    };
  }

  const writeMatch = scrubbed.match(FORBIDDEN_WRITE_OR_DDL_RE);
  if (writeMatch) {
    return {
      ok: false,
      reasonCode: 'WRITE_OR_DDL_FORBIDDEN',
      message: `Forbidden SQL keyword "${writeMatch[1].toUpperCase()}" in diagnostic query.`,
    };
  }

  if (SUBQUERY_RE.test(scrubbed)) {
    return {
      ok: false,
      reasonCode: 'SUBQUERY_FORBIDDEN_ON_DIAGNOSTIC_D1',
      message:
        'Subqueries (including correlated scalar SELECT subqueries) are forbidden in live diagnostic SQL. Use separate single-table indexed queries.',
    };
  }

  if (CROSS_JOIN_RE.test(scrubbed) || hasCommaJoinInFromClause(scrubbed)) {
    return {
      ok: false,
      reasonCode: 'CROSS_OR_COMMA_JOIN_FORBIDDEN',
      message: 'CROSS JOIN and implicit comma joins are forbidden in live diagnostic SQL.',
    };
  }

  const limitMatch = scrubbed.match(/\bLIMIT\s+(\d+)(?:\s+OFFSET\s+\d+)?\s*$/i);
  if (!limitMatch) {
    return {
      ok: false,
      reasonCode: 'LIMIT_REQUIRED_MAX_100',
      message: `An explicit trailing LIMIT <= ${maxLimit} is mandatory.`,
    };
  }
  const limitValue = Number(limitMatch[1]);
  if (!Number.isSafeInteger(limitValue) || limitValue < 1 || limitValue > maxLimit) {
    return {
      ok: false,
      reasonCode: 'LIMIT_OUT_OF_RANGE',
      message: `LIMIT ${limitValue} must be between 1 and ${maxLimit}.`,
    };
  }

  return {
    ok: true,
    sql: trimmed,
    limit: limitValue,
  };
}

function unquoteSqlIdent(raw) {
  const s = String(raw || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith('`') && s.endsWith('`'))) {
    return s.slice(1, -1).replace(/""/g, '"');
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    return s.slice(1, -1);
  }
  return s;
}

function extractProtectedAliases(sql, protectedTables) {
  const aliases = new Set(protectedTables);
  const scrubbed = stripSqlCommentsAndLiterals(sql);
  const rx = /\b(?:FROM|JOIN)\s+("(?:""|[^"])+"|`[^`]+`|\[[^\]]+\]|[a-zA-Z0-9_]+)(?:\s+(?:AS\s+)?("(?:""|[^"])+"|`[^`]+`|\[[^\]]+\]|[a-zA-Z0-9_]+))?/gi;
  const sqlKw = new Set(['WHERE', 'ON', 'ORDER', 'GROUP', 'LIMIT', 'HAVING', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'CROSS', 'JOIN', 'SET', 'VALUES']);
  let m;
  while ((m = rx.exec(scrubbed)) !== null) {
    const tbl = unquoteSqlIdent(m[1]).toLowerCase();
    const aliasRaw = unquoteSqlIdent(m[2] || '');
    if (protectedTables.includes(tbl) && aliasRaw && !sqlKw.has(aliasRaw.toUpperCase())) {
      aliases.add(aliasRaw.toLowerCase());
    }
  }
  return Array.from(aliases);
}

export function evaluateExplainQueryPlan(planRows, options = {}) {
  const protectedTables = Array.isArray(options.protectedTables)
    ? options.protectedTables.map((t) => String(t).toLowerCase())
    : PROTECTED_LARGE_D1_TABLES;
  const allowSingleSmallScan = options.allowSingleSmallScan === true;
  const protectedTargets = options.sql
    ? extractProtectedAliases(options.sql, protectedTables)
    : protectedTables;

  const details = (Array.isArray(planRows) ? planRows : [])
    .map((r) => String(r?.detail ?? r?.Detail ?? '').trim())
    .filter(Boolean);

  if (details.length === 0) {
    return {
      ok: false,
      reasonCode: 'EXPLAIN_PLAN_EMPTY',
      details: [],
      message: 'EXPLAIN QUERY PLAN returned no rows; failing closed.',
    };
  }

  for (const d of details) {
    if (/\b(?:CORRELATED\s+)?(?:SCALAR|LIST)\s+SUBQUERY\b/i.test(d)) {
      return {
        ok: false,
        reasonCode: 'CORRELATED_SUBQUERY_DETECTED',
        details,
        message: `Blocked subquery plan: ${d}`,
      };
    }
  }

  const protectedScanRegexes = protectedTargets.map(
    (tbl) => new RegExp(`\\bSCAN\\s+(?:TABLE\\s+)?${tbl}\\b`, 'i')
  );

  const unindexedScans = [];
  const offendingProtectedScans = [];
  for (const d of details) {
    const isScan = /\bSCAN\s+/i.test(d);
    const usesIndex = /\bUSING\s+(?:COVERING\s+)?INDEX\b/i.test(d);
    if (isScan && !usesIndex) {
      unindexedScans.push(d);
      if (protectedScanRegexes.some((rx) => rx.test(d))) {
        offendingProtectedScans.push(d);
      }
    }
  }

  if (offendingProtectedScans.length > 0) {
    return {
      ok: false,
      reasonCode: 'PROTECTED_TABLE_FULL_SCAN_FORBIDDEN',
      details,
      offendingScans: offendingProtectedScans,
      message: `Blocked unindexed full-table SCAN on protected table(s): ${offendingProtectedScans.join(' | ')}`,
    };
  }

  if (unindexedScans.length > 0 && !(allowSingleSmallScan && unindexedScans.length === 1)) {
    return {
      ok: false,
      reasonCode: 'UNINDEXED_TABLE_SCAN_FORBIDDEN',
      details,
      offendingScans: unindexedScans,
      message: `Blocked unindexed table SCAN(s): ${unindexedScans.join(' | ')}`,
    };
  }

  return {
    ok: true,
    details,
  };
}

export function evaluateD1QuotaSafety(snapshot, options = {}) {
  const maxPercent =
    typeof options.maxRowsReadPercent === 'number' && Number.isFinite(options.maxRowsReadPercent)
      ? options.maxRowsReadPercent
      : DEFAULT_MAX_D1_ROWS_READ_PERCENT;
  const maxAgeMs =
    typeof options.maxAgeMs === 'number' && Number.isFinite(options.maxAgeMs)
      ? options.maxAgeMs
      : 45 * 60 * 1000;
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();

  if (!snapshot || typeof snapshot !== 'object') {
    return {
      ok: false,
      reasonCode: 'D1_QUOTA_SNAPSHOT_UNVERIFIED',
      message: 'Missing InfraGuard D1 usage snapshot; fail closed.',
    };
  }

  const checkedAtMs = Date.parse(String(snapshot.checkedAt || ''));
  if (!Number.isFinite(checkedAtMs) || Math.abs(nowMs - checkedAtMs) > maxAgeMs) {
    return {
      ok: false,
      reasonCode: 'D1_QUOTA_SNAPSHOT_STALE',
      message: `D1 usage snapshot is stale or missing checkedAt (${snapshot.checkedAt || 'none'}).`,
    };
  }

function parseFiniteNonNegativeNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : NaN;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : NaN;
  }
  return NaN;
}

  let pct = parseFiniteNonNegativeNumber(snapshot?.percentUsed?.rowsRead);
  if (!Number.isFinite(pct)) {
    const read = parseFiniteNonNegativeNumber(snapshot?.totals?.rowsRead);
    const limit = parseFiniteNonNegativeNumber(snapshot?.quotas?.rowsRead);
    if (Number.isFinite(read) && Number.isFinite(limit) && limit > 0) {
      pct = (read / limit) * 100;
    }
  }
  if (!Number.isFinite(pct) || pct < 0) {
    return {
      ok: false,
      reasonCode: 'D1_QUOTA_SNAPSHOT_UNVERIFIED',
      message: 'D1 usage snapshot missing valid rowsRead percentage.',
    };
  }

  if (pct >= maxPercent) {
    return {
      ok: false,
      reasonCode: 'D1_QUOTA_TOO_HIGH_FOR_DIAGNOSTIC',
      percentRowsRead: pct,
      maxAllowedPercent: maxPercent,
      message: `Live D1 diagnostic blocked: today's rowsRead is ${pct.toFixed(2)}% (>= ${maxPercent}% safety cap). Use Cloudflare GraphQL Analytics (0 D1 rowsRead) instead.`,
    };
  }

  return {
    ok: true,
    percentRowsRead: pct,
    maxAllowedPercent: maxPercent,
  };
}

function runLocalExplainPlan(sql) {
  const sqlite = new DatabaseSync(':memory:');
  try {
    const migrationsDir = path.resolve(import.meta.dirname, '../services/app/migrations');
    for (const file of fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
      sqlite.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
    }
    return sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
  } finally {
    sqlite.close();
  }
}

async function runCli(argv) {
  const sqlFlagIdx = argv.indexOf('--sql');
  const rawSql = sqlFlagIdx >= 0 ? argv[sqlFlagIdx + 1] : '';
  const dryRunLocal = argv.includes('--dry-run-local');
  const allowSingleSmallScan = argv.includes('--allow-single-small-scan');

  const sqlCheck = validateSafeDiagnosticSql(rawSql);
  if (!sqlCheck.ok) {
    console.error(JSON.stringify({ ok: false, stage: 'SQL_VALIDATION', ...sqlCheck }));
    process.exitCode = 2;
    return;
  }

  if (dryRunLocal) {
    const planRows = runLocalExplainPlan(sqlCheck.sql);
    const planCheck = evaluateExplainQueryPlan(planRows, { allowSingleSmallScan, sql: sqlCheck.sql });
    console.log(JSON.stringify({ ok: planCheck.ok, mode: 'dry-run-local', limit: sqlCheck.limit, ...planCheck }, null, 2));
    if (!planCheck.ok) process.exitCode = 2;
    return;
  }

  const infraRoot = process.env.INFRAGUARD_ROOT || 'D:\\InfraGuard';
  const pointerPath = path.join(infraRoot, 'OUTPUT', 'evidence', 'd1-quota', 'LATEST.json');
  let snapshot = null;
  try {
    const pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf8').replace(/^\uFEFF/, ''));
    const snapPath = path.resolve(infraRoot, pointer.snapshotPath);
    snapshot = JSON.parse(fs.readFileSync(snapPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (_) {
    snapshot = null;
  }

  const quotaCheck = evaluateD1QuotaSafety(snapshot);
  if (!quotaCheck.ok) {
    console.error(JSON.stringify({ ok: false, stage: 'QUOTA_SAFETY_GATE', ...quotaCheck }));
    process.exitCode = 2;
    return;
  }

  const credsMod = await import(pathToFileURL(path.join(infraRoot, 'src', 'cloudflare-credentials.mjs')).href);
  const accountId = 'efe50fab1dd644088d681fb14a4838ae';
  const databaseId = 'e5a38920-3418-4b6b-b82b-0b28e2554305';
  const pair = await credsMod.loadCloudflareCredentialPairAsync(infraRoot, {}, accountId);
  const d1Url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;

  try {
    const cred = [...(pair?.reads || []), ...(pair?.writes || [])].find((c) => c.accountId === accountId && c.token);
    if (!cred) {
      console.error(JSON.stringify({ ok: false, stage: 'CREDENTIAL_LOAD', reasonCode: 'CLOUDFLARE_TOKEN_MISSING' }));
      process.exitCode = 2;
      return;
    }

    const runD1 = async (queryText) => {
      const res = await fetch(d1Url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cred.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sql: queryText }),
        signal: AbortSignal.timeout(15000),
      });
      const body = await res.json();
      if (!res.ok || body?.success === false) {
        throw new Error(`D1_QUERY_FAILED:${JSON.stringify(body?.errors || res.status)}`);
      }
      return body?.result?.[0] || {};
    };

    const explainResult = await runD1(`EXPLAIN QUERY PLAN ${sqlCheck.sql}`);
    const planCheck = evaluateExplainQueryPlan(explainResult.results || [], { allowSingleSmallScan, sql: sqlCheck.sql });
    if (!planCheck.ok) {
      console.error(JSON.stringify({ ok: false, stage: 'LIVE_EXPLAIN_PLAN_GATE', ...planCheck }));
      process.exitCode = 2;
      return;
    }

    const queryResult = await runD1(sqlCheck.sql);
    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: 'live',
          rowsRead: queryResult?.meta?.rows_read ?? null,
          rowCount: Array.isArray(queryResult?.results) ? queryResult.results.length : 0,
          explainPlan: planCheck.details,
          results: queryResult?.results ?? [],
        },
        null,
        2
      )
    );
  } finally {
    for (const row of [...(pair?.reads || []), ...(pair?.writes || [])]) {
      if (row && typeof row === 'object') row.token = '';
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  runCli(process.argv.slice(2)).catch((err) => {
    console.error(JSON.stringify({ ok: false, error: String(err?.message || err) }));
    process.exitCode = 1;
  });
}
