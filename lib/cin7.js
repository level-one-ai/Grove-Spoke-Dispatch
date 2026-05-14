/**
 * lib/cin7.js
 * ───────────
 * Cin7 Omni API client for the Grove Spoke Dispatch system.
 *
 * Purpose:
 *   Fetches Purchase Orders from Cin7 Omni and exposes a list of those that
 *   are "Open" (the Status field in Cin7's UI maps to the API's Status field).
 *
 * Endpoint used:
 *   GET https://api.cin7.com/api/v1/PurchaseOrders
 *
 * Auth:
 *   HTTP Basic. Username + key from env vars CIN7_API_USERNAME, CIN7_API_KEY.
 *   These are the same credentials the PDF Router uses.
 *
 * Notes:
 *   - Cin7 paginates at 250 records per page by default; we follow `page=` until
 *     we get fewer than 250 back.
 *   - We filter to status=Open server-side (where=status='Open').
 *   - We accept an optional `since` filter (ISO date) for incremental fetches.
 */

const axios = require('axios');

const CIN7_BASE = 'https://api.cin7.com/api/v1';
const PAGE_SIZE = 250;

// ── Auth ────────────────────────────────────────────────────────────────────

function cin7Auth() {
  const user = process.env.CIN7_API_USERNAME;
  const key  = process.env.CIN7_API_KEY;
  if (!user || !key) {
    throw new Error('Missing CIN7_API_USERNAME or CIN7_API_KEY env var');
  }
  return 'Basic ' + Buffer.from(`${user}:${key}`).toString('base64');
}

function cin7Headers() {
  return {
    'Authorization': cin7Auth(),
    'Content-Type':  'application/json',
  };
}

// ── Purchase Orders ─────────────────────────────────────────────────────────

/**
 * Fetch a single page of Purchase Orders.
 *
 * @param {object} opts
 * @param {number} opts.page         Page number, 1-indexed
 * @param {string} opts.where        Optional Cin7 WHERE clause (e.g. "status='Open'")
 * @param {string} opts.fields       Optional comma-separated field list to limit payload
 * @returns {Promise<Array>}         Array of PurchaseOrder objects
 */
async function fetchPurchaseOrdersPage({ page = 1, where = null, fields = null } = {}) {
  const params = {
    page,
    rows: PAGE_SIZE,
  };
  if (where)  params.where  = where;
  if (fields) params.fields = fields;

  const url = `${CIN7_BASE}/PurchaseOrders`;
  const res = await axios.get(url, {
    headers: cin7Headers(),
    params,
    timeout: 30000,
    validateStatus: (s) => s < 500, // throw only on server errors
  });

  if (res.status === 429) {
    const retry = res.headers['retry-after'] || 30;
    throw new Error(`Cin7 rate-limited (429). Retry after ${retry}s`);
  }
  if (res.status >= 400) {
    throw new Error(`Cin7 PurchaseOrders error ${res.status}: ${JSON.stringify(res.data)}`);
  }

  return Array.isArray(res.data) ? res.data : [];
}

/**
 * Fetch ALL Open Purchase Orders, following pagination until exhausted.
 *
 * @param {object} opts
 * @param {number} opts.maxPages    Safety cap on pages fetched (default 20 = 5,000 POs)
 * @returns {Promise<Array>}
 */
async function fetchOpenPurchaseOrders({ maxPages = 20 } = {}) {
  const all = [];
  for (let page = 1; page <= maxPages; page++) {
    const batch = await fetchPurchaseOrdersPage({
      page,
      where: "status='Open'",
    });
    all.push(...batch);
    if (batch.length < PAGE_SIZE) break; // last page
  }
  return all;
}

/**
 * Fetch a single Purchase Order by its Cin7 id.
 * Used when pushing one PO to Spoke — we want the full record, not just the
 * fields returned by the list endpoint.
 */
async function fetchPurchaseOrderById(id) {
  const url = `${CIN7_BASE}/PurchaseOrders`;
  const res = await axios.get(url, {
    headers: cin7Headers(),
    params: { where: `id=${id}`, page: 1, rows: 1 },
    timeout: 30000,
    validateStatus: (s) => s < 500,
  });
  if (res.status >= 400) {
    throw new Error(`Cin7 PurchaseOrder lookup ${id} failed ${res.status}: ${JSON.stringify(res.data)}`);
  }
  const arr = Array.isArray(res.data) ? res.data : [];
  return arr[0] || null;
}

// ── Helpers for the transform layer ─────────────────────────────────────────

/**
 * Pull the delivery postcode out of a Cin7 PurchaseOrder object.
 * Cin7 uses `deliveryPostalCode` on PurchaseOrder records.
 * Returns the raw string, uppercase, trimmed. Empty/null if not present.
 */
function getDeliveryPostcode(po) {
  if (!po) return '';
  const raw = po.deliveryPostalCode || po.deliveryPostCode || '';
  return String(raw).toUpperCase().trim();
}

/**
 * Pull the ETD from a Cin7 PurchaseOrder.
 * Cin7 stores estimated delivery as `estimatedDeliveryDate` (ISO).
 * Returns the raw ISO string or null.
 */
function getEtd(po) {
  if (!po) return null;
  return po.estimatedDeliveryDate || null;
}

module.exports = {
  cin7Headers,
  fetchPurchaseOrdersPage,
  fetchOpenPurchaseOrders,
  fetchPurchaseOrderById,
  getDeliveryPostcode,
  getEtd,
};
