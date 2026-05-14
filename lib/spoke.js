/**
 * lib/spoke.js
 * ────────────
 * Spoke Dispatch API client.
 *
 * Note: Spoke Dispatch is Circuit for Teams under a different brand. The API
 * lives at api.getcircuit.com but the auth, model and endpoints are documented
 * at https://developer.dispatch.spoke.com/api.
 *
 * Auth:
 *   Bearer token (the "API key" generated in Spoke Settings → Integrations → API).
 *   Stored in env var SPOKE_API_KEY.
 *
 * Rate limits (per Spoke docs):
 *   - Read endpoints:  10 req/sec
 *   - Write endpoints:  5 req/sec
 *   - Optimization:     3 req/min
 *   - Batch import:    10 req/min (but up to 1000 stops/minute)
 *
 * Resources used by this system:
 *   Plans      — one per delivery date (e.g. "2026-05-15 Scotland")
 *   Stops      — one per delivery (a Cin7 PO becomes a Spoke Stop)
 *   Drivers    — drivers in the team (read-only for now)
 *   Depots     — depots in the team (read-only)
 */

const SPOKE_BASE = 'https://api.getcircuit.com/public/v0.2b';

// ── Auth ────────────────────────────────────────────────────────────────────

function spokeApiKey() {
  const key = process.env.SPOKE_API_KEY;
  if (!key) throw new Error('Missing SPOKE_API_KEY env var');
  return key;
}

function spokeHeaders() {
  return {
    'Authorization': `Bearer ${spokeApiKey()}`,
    'Content-Type':  'application/json',
  };
}

// ── Generic fetcher with error handling ─────────────────────────────────────

async function spokeFetch(path, opts = {}) {
  const url = path.startsWith('http') ? path : `${SPOKE_BASE}${path}`;
  const res = await fetch(url, {
    ...opts,
    headers: { ...spokeHeaders(), ...(opts.headers || {}) },
  });

  // Read body once for both success and error paths
  let body;
  const text = await res.text();
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }

  if (!res.ok) {
    const msg = typeof body === 'string'
      ? body
      : (body?.message || JSON.stringify(body));
    const err = new Error(`Spoke API ${res.status} on ${path}: ${msg}`);
    err.status = res.status;
    err.body   = body;
    throw err;
  }
  return body;
}

// ── Plans ───────────────────────────────────────────────────────────────────

/**
 * List plans. Supports date filtering and pagination.
 *
 * @param {object} opts
 * @param {string} opts.startsGte    ISO date "YYYY-MM-DD" (inclusive lower bound)
 * @param {string} opts.startsLte    ISO date "YYYY-MM-DD" (inclusive upper bound)
 * @param {number} opts.maxPageSize  Default 10, max 20
 * @returns {Promise<{plans: Array, nextPageToken: string|null}>}
 */
async function listPlans({ startsGte = null, startsLte = null, maxPageSize = 20 } = {}) {
  const params = new URLSearchParams();
  params.set('maxPageSize', String(maxPageSize));
  if (startsGte) params.set('filter.startsGte', startsGte);
  if (startsLte) params.set('filter.startsLte', startsLte);

  const allPlans = [];
  let pageToken = null;
  let safety = 0;

  do {
    if (pageToken) params.set('pageToken', pageToken);
    const result = await spokeFetch(`/plans?${params.toString()}`);
    if (Array.isArray(result?.plans)) allPlans.push(...result.plans);
    pageToken = result?.nextPageToken || null;
    safety++;
  } while (pageToken && safety < 50);

  return { plans: allPlans, nextPageToken: null };
}

/**
 * Retrieve a single plan.
 * @param {string} planId  full id like "plans/abc123" OR just "abc123"
 */
async function getPlan(planId) {
  const id = planId.startsWith('plans/') ? planId : `plans/${planId}`;
  return spokeFetch(`/${id}`);
}

/**
 * Create a new plan for a given date.
 * @param {object} opts
 * @param {string} opts.title    Required, 1-255 chars
 * @param {object} opts.starts   Required: { day, month, year }
 * @param {Array<string>} opts.drivers  Optional driver IDs (format "drivers/<id>")
 * @param {string} opts.depot    Optional depot ID (format "depots/<id>")
 */
async function createPlan({ title, starts, drivers = [], depot = null }) {
  if (!title)  throw new Error('createPlan: title is required');
  if (!starts) throw new Error('createPlan: starts is required');
  const body = { title, starts, drivers };
  if (depot) body.depot = depot;
  return spokeFetch('/plans', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

// ── Stops ───────────────────────────────────────────────────────────────────

/**
 * List stops on a plan.
 * @param {string} planId  full id like "plans/abc123" OR just "abc123"
 */
async function listStops(planId) {
  const id = planId.startsWith('plans/') ? planId : `plans/${planId}`;
  const params = new URLSearchParams({ maxPageSize: '10' });

  const allStops = [];
  let pageToken = null;
  let safety = 0;

  do {
    if (pageToken) params.set('pageToken', pageToken);
    const result = await spokeFetch(`/${id}/stops?${params.toString()}`);
    if (Array.isArray(result?.stops)) allStops.push(...result.stops);
    pageToken = result?.nextPageToken || null;
    safety++;
  } while (pageToken && safety < 100);

  return { stops: allStops };
}

/**
 * Create a single stop on a plan.
 * @param {string} planId
 * @param {object} stop  Per Spoke's Stop schema (see transform.js for builder)
 */
async function createStop(planId, stop) {
  const id = planId.startsWith('plans/') ? planId : `plans/${planId}`;
  return spokeFetch(`/${id}/stops`, {
    method: 'POST',
    body: JSON.stringify(stop),
  });
}

/**
 * Delete a stop from a plan.
 */
async function deleteStop(planId, stopId) {
  const pid = planId.startsWith('plans/') ? planId : `plans/${planId}`;
  const sid = stopId.includes('/') ? stopId.split('/').pop() : stopId;
  return spokeFetch(`/${pid}/stops/${sid}`, { method: 'DELETE' });
}

// ── Drivers & Depots (read-only helpers) ────────────────────────────────────

async function listDrivers() {
  const result = await spokeFetch('/drivers?maxPageSize=20');
  return result?.drivers || [];
}

async function listDepots() {
  const result = await spokeFetch('/depots');
  return result?.depots || [];
}

// ── Connection test ─────────────────────────────────────────────────────────

/**
 * Lightweight ping to confirm the API key works. Calls /plans with the
 * smallest possible payload.
 */
async function testConnection() {
  try {
    const result = await spokeFetch('/plans?maxPageSize=1');
    return {
      ok: true,
      planCount: Array.isArray(result?.plans) ? result.plans.length : 0,
      hasNextPage: !!result?.nextPageToken,
    };
  } catch (err) {
    return {
      ok: false,
      status: err.status || null,
      error: err.message,
    };
  }
}

module.exports = {
  SPOKE_BASE,
  spokeHeaders,
  spokeFetch,
  listPlans,
  getPlan,
  createPlan,
  listStops,
  createStop,
  deleteStop,
  listDrivers,
  listDepots,
  testConnection,
};
