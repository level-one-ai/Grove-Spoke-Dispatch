/**
 * lib/postcodes.js
 * ────────────────
 * UK postcode lookup via postcodes.io (free, no auth required, Royal Mail
 * derived data).
 *
 * Why postcodes.io rather than a hand-curated Scottish postcode list:
 *   - It is authoritative (uses Office for National Statistics + Royal Mail data)
 *   - It returns a `country` field directly ("England" | "Scotland" | "Wales"
 *     | "Northern Ireland") — no edge cases for border postcodes
 *   - It also returns latitude/longitude, so we get geocoding free
 *
 * Endpoints used:
 *   GET  https://api.postcodes.io/postcodes/{postcode}    — single lookup
 *   POST https://api.postcodes.io/postcodes               — bulk lookup
 *
 * Border note: TD postcodes (Borders/Berwickshire) straddle the Scotland/England
 * line. postcodes.io assigns each postcode to a country based on its centroid,
 * so e.g. TD15 (Berwick-upon-Tweed) reports as England, TD1-TD14 mostly as
 * Scotland. Trust the API — do not hard-code prefixes.
 */

const POSTCODES_BASE = 'https://api.postcodes.io';

// In-memory cache for the lifetime of a serverless invocation. Multiple POs
// from the same customer often share postcodes, and Vercel warm starts reuse
// the same module instance.
const cache = new Map();

// ── Normalisation ───────────────────────────────────────────────────────────

/**
 * Normalise a postcode for lookup: uppercase, strip spaces, then add the
 * canonical space before the inward code if missing.
 * "eh4 3lu" → "EH4 3LU"
 * "EH43LU"  → "EH4 3LU"
 */
function normalisePostcode(raw) {
  if (!raw) return '';
  const clean = String(raw).toUpperCase().replace(/\s+/g, '');
  if (clean.length < 5) return clean; // probably invalid
  return `${clean.slice(0, -3)} ${clean.slice(-3)}`;
}

// ── Single postcode lookup ──────────────────────────────────────────────────

/**
 * Look up a single postcode.
 * Returns null if the postcode is invalid / not found.
 *
 * Shape on success:
 *   {
 *     postcode: "EH4 3LU",
 *     country:  "Scotland",
 *     latitude: 55.961,
 *     longitude: -3.250,
 *     admin_district: "City of Edinburgh",
 *     region:   null  (Scotland/Wales/NI have null region; only England uses it)
 *   }
 */
async function lookupPostcode(rawPostcode) {
  const pc = normalisePostcode(rawPostcode);
  if (!pc) return null;

  if (cache.has(pc)) return cache.get(pc);

  const url = `${POSTCODES_BASE}/postcodes/${encodeURIComponent(pc)}`;
  let res;
  try {
    res = await fetch(url);
  } catch (err) {
    // Network failure — return null and let caller decide
    return null;
  }

  if (res.status === 404) {
    cache.set(pc, null);
    return null;
  }
  if (!res.ok) {
    // Don't cache transient failures
    return null;
  }

  const data = await res.json();
  const r = data?.result;
  if (!r) {
    cache.set(pc, null);
    return null;
  }

  const out = {
    postcode:       r.postcode,
    country:        r.country,
    latitude:       r.latitude,
    longitude:      r.longitude,
    admin_district: r.admin_district,
    region:         r.region,
    outcode:        r.outcode,
  };
  cache.set(pc, out);
  return out;
}

// ── Bulk lookup ─────────────────────────────────────────────────────────────

/**
 * Look up many postcodes in one call. Max 100 per request (postcodes.io limit).
 * Returns a Map of <normalised-postcode> → <result object or null>.
 */
async function bulkLookup(rawPostcodes) {
  const list = (rawPostcodes || []).map(normalisePostcode).filter(Boolean);
  if (!list.length) return new Map();

  const unique = Array.from(new Set(list));
  const out = new Map();

  // Postcodes.io bulk endpoint limit is 100 per POST
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);

    // Use cache first
    const needLookup = chunk.filter(p => !cache.has(p));
    chunk.filter(p => cache.has(p)).forEach(p => out.set(p, cache.get(p)));

    if (needLookup.length === 0) continue;

    let res;
    try {
      res = await fetch(`${POSTCODES_BASE}/postcodes`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ postcodes: needLookup }),
      });
    } catch {
      needLookup.forEach(p => out.set(p, null));
      continue;
    }
    if (!res.ok) {
      needLookup.forEach(p => out.set(p, null));
      continue;
    }
    const data = await res.json();
    const arr = Array.isArray(data?.result) ? data.result : [];

    for (const row of arr) {
      const q = normalisePostcode(row.query);
      const r = row.result;
      if (!r) {
        cache.set(q, null);
        out.set(q, null);
        continue;
      }
      const parsed = {
        postcode:       r.postcode,
        country:        r.country,
        latitude:       r.latitude,
        longitude:      r.longitude,
        admin_district: r.admin_district,
        region:         r.region,
        outcode:        r.outcode,
      };
      cache.set(q, parsed);
      out.set(q, parsed);
    }
  }

  return out;
}

// ── Scotland filter ─────────────────────────────────────────────────────────

/**
 * The single source of truth for "is this postcode in Scotland".
 * Returns true ONLY when postcodes.io reports country === "Scotland".
 * Returns false for England, Wales, Northern Ireland, Channel Islands,
 * Isle of Man, AND for postcodes that fail to resolve. Conservative by design:
 * we'd rather not push a delivery to Spoke than push one that crosses the
 * border by mistake.
 */
function isScottish(pcRecord) {
  return !!pcRecord && pcRecord.country === 'Scotland';
}

/**
 * Convenience: given a raw postcode string, return { scottish, ...details }.
 */
async function checkPostcode(rawPostcode) {
  const record = await lookupPostcode(rawPostcode);
  return {
    input:    rawPostcode,
    normalised: normalisePostcode(rawPostcode),
    found:    !!record,
    scottish: isScottish(record),
    country:  record?.country || null,
    latitude:  record?.latitude  ?? null,
    longitude: record?.longitude ?? null,
    admin_district: record?.admin_district || null,
  };
}

module.exports = {
  normalisePostcode,
  lookupPostcode,
  bulkLookup,
  isScottish,
  checkPostcode,
};
