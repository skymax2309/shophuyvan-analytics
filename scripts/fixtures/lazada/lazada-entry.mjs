// TEST-ONLY entry for SHV-LAZADA-REALTIME-20261116 (Workstream A).
// Deny-by-default fetch shim: the Lazada vendor host is rewritten to the LOCAL
// mock server; every other external host THROWS (fail closed, no egress).
// Then the REAL Worker src/index.js is dynamically imported unmodified.
// Nothing in production source is changed. No secrets are embedded.
const MOCK_PORT = 18983;

const VENDOR_REWRITE = new Map([
  ['api.lazada.vn', `http://127.0.0.1:${MOCK_PORT}/lazada`],
]);

const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  const rewrite = VENDOR_REWRITE.get(url.hostname);
  if (rewrite) {
    const rewritten = rewrite + url.pathname + url.search;
    return realFetch(rewritten, init);
  }
  if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
    return realFetch(input, init);
  }
  throw new Error('LAZADA_E2E_EGRESS_BLOCKED: ' + url.hostname);
};

// Resolve production Worker from the committed analytics tree, not an evidence directory.
const worker = await import('../../../apps/worker-api/src/index.js');
export default worker.default;
