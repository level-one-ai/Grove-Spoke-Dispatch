/**
 * api/cin7-pos.js
 * ───────────────
 * GET /api/cin7-pos
 *   ?onlyScottish=true     — return only POs with a Scottish postcode (default false)
 *   ?onlyWithEtd=true      — return only POs with a populated ETD (default false)
 *   ?onlyOpen=true         — Cin7 status='Open' filter (default true)
 *   ?max=500               — safety cap (default 1000)
 *
 * Returns an array of purchase orders enriched with:
 *   - geocode  (lat/lng from postcodes.io)
 *   - country  (Scotland | England | Wales | Northern Ireland | null)
 *   - scottish (boolean)
 *   - etdIso   (YYYY-MM-DD or null)
 *   - pushStatus (from Firestore: 'pushed' | 'failed' | 'removed' | null)
 *
 * This is the workhorse endpoint for the right-hand PO list and the centre
 * map pins. It does the heavy lifting once per request and caches postcode
 * lookups within the invocation.
 */

const { fetchOpenPurchaseOrders, fetchPurchaseOrdersPage, getDeliveryPostcode, getEtd } = require('../lib/cin7');
const { bulkLookup, normalisePostcode, isScottish } = require('../lib/postcodes');
const { etdToIsoDate } = require('../lib/transform');
const { getStatusForIds } = require('../lib/firestore');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET' });

  const onlyScottish = req.query.onlyScottish === 'true';
  const onlyWithEtd  = req.query.onlyWithEtd  === 'true';
  const onlyOpen     = req.query.onlyOpen !== 'false'; // default true
  const max          = Math.min(parseInt(req.query.max || '1000', 10), 5000);

  try {
    // 1. Fetch raw POs from Cin7
    let pos;
    if (onlyOpen) {
      pos = await fetchOpenPurchaseOrders({ maxPages: Math.ceil(max / 250) });
    } else {
      pos = [];
      for (let page = 1; pos.length < max; page++) {
        const batch = await fetchPurchaseOrdersPage({ page });
        if (batch.length === 0) break;
        pos.push(...batch);
        if (batch.length < 250) break;
      }
    }
    pos = pos.slice(0, max);

    // 2. Bulk-resolve postcodes (one API call per 100 unique postcodes)
    const postcodes = pos.map(getDeliveryPostcode).filter(Boolean);
    const geoMap = await bulkLookup(postcodes);

    // 3. Fetch push-status map from Firestore (best-effort — don't fail the
    //    whole request if Firestore is unavailable). We pass only the ids we
    //    need, so this scales with what's visible, not the whole collection.
    let statusByPoId = {};
    try {
      const ids = pos.map(p => p.id).filter(Boolean);
      const docs = await getStatusForIds(ids);
      statusByPoId = Object.fromEntries(docs.map(d => [String(d.cin7PoId), d]));
    } catch (e) {
      // Firestore optional — log and continue
      console.warn('[cin7-pos] Firestore unavailable:', e.message);
    }

    // 4. Enrich
    const enriched = pos.map(po => {
      const postcode = getDeliveryPostcode(po);
      const norm     = normalisePostcode(postcode);
      const geo      = geoMap.get(norm) || null;
      const etdRaw   = getEtd(po);
      const push     = statusByPoId[String(po.id)] || null;

      return {
        // ─ Core identifiers
        id:            po.id,
        reference:     po.reference || po.Reference || null,
        memberId:      po.memberId || po.MemberId || null,
        // ─ Status & dates
        status:        po.status || po.Status || null,
        createdDate:   po.createdDate || po.CreatedDate || null,
        etd:           etdRaw,
        etdIso:        etdToIsoDate(etdRaw),
        // ─ Customer / delivery
        company:       po.deliveryCompany || po.company || po.Company || null,
        firstName:     po.deliveryFirstName || po.firstName || null,
        lastName:      po.deliveryLastName || po.lastName || null,
        phone:         po.phone || po.mobile || null,
        email:         po.email || null,
        address1:      po.deliveryAddress1 || po.deliveryAddress || null,
        address2:      po.deliveryAddress2 || null,
        city:          po.deliveryCity || null,
        state:         po.deliveryState || po.deliveryCounty || null,
        country:       po.deliveryCountry || null,
        postcode:      postcode || null,
        // ─ Geocode + Scotland flag (from postcodes.io)
        geocode:       geo ? { latitude: geo.latitude, longitude: geo.longitude } : null,
        postcodeCountry: geo?.country || null,
        scottish:      isScottish(geo),
        adminDistrict: geo?.admin_district || null,
        // ─ Order body
        lineItemCount: Array.isArray(po.lineItems) ? po.lineItems.length
                     : Array.isArray(po.LineItems) ? po.LineItems.length : 0,
        total:         po.total ?? po.Total ?? null,
        internalComments: po.internalComments || null,
        // ─ Spoke push status (from Firestore)
        pushStatus:    push?.status || null,
        spokePlanId:   push?.spokePlanId || null,
        spokeStopId:   push?.spokeStopId || null,
        pushedAt:      push?.pushedAt || null,
        lastError:     push?.lastError || null,
      };
    });

    // 5. Apply filters
    let out = enriched;
    if (onlyWithEtd)  out = out.filter(p => !!p.etdIso);
    if (onlyScottish) out = out.filter(p => p.scottish);

    return res.status(200).json({
      ok: true,
      count: out.length,
      totalFetched: pos.length,
      filters: { onlyScottish, onlyWithEtd, onlyOpen, max },
      pos: out,
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err.message,
      stack: process.env.NODE_ENV === 'production' ? undefined : err.stack,
    });
  }
};
