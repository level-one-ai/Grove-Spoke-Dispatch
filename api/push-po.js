/**
 * api/push-po.js
 * ──────────────
 * POST /api/push-po
 *   { "cin7PoId": "1234"  }                     — push by Cin7 PO id
 *   { "cin7PoId": "1234", "force": true }       — bypass duplicate check
 *
 * Flow:
 *   1. Fetch the PO from Cin7
 *   2. Validate: must have ETD, must have Scottish postcode (postcodes.io)
 *   3. Check Firestore — refuse if already pushed (unless force=true)
 *   4. Find or create the Spoke Plan for the ETD date
 *   5. Create the Stop on that plan
 *   6. Record success in Firestore
 *
 * Returns the new spokeStopId on success, or a structured error on failure.
 */

const { fetchPurchaseOrderById, getDeliveryPostcode, getEtd } = require('../lib/cin7');
const { lookupPostcode, isScottish } = require('../lib/postcodes');
const { listPlans, createPlan, createStop } = require('../lib/spoke');
const { buildSpokeStop, parseEtd, etdToIsoDate, buildPlanTitle } = require('../lib/transform');
const { getPushStatus, recordPushed, recordFailed } = require('../lib/firestore');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });

  let body;
  try { body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}); }
  catch { return res.status(400).json({ error: 'Invalid JSON body' }); }

  const cin7PoId = body.cin7PoId;
  const force    = !!body.force;
  if (!cin7PoId) return res.status(400).json({ error: 'cin7PoId is required' });

  try {
    // 1. Idempotency check (unless force=true)
    if (!force) {
      const existing = await getPushStatus(cin7PoId).catch(() => null);
      if (existing?.status === 'pushed' && existing?.spokeStopId) {
        return res.status(409).json({
          ok: false,
          reason: 'already_pushed',
          message: 'This PO has already been pushed. Pass {"force":true} to push again.',
          existing,
        });
      }
    }

    // 2. Fetch the PO
    const po = await fetchPurchaseOrderById(cin7PoId);
    if (!po) return res.status(404).json({ ok: false, reason: 'po_not_found' });

    const reference = po.reference || po.Reference || null;
    const etdRaw    = getEtd(po);
    const etdIso    = etdToIsoDate(etdRaw);
    const postcode  = getDeliveryPostcode(po);

    // 3. ETD required
    const starts = parseEtd(etdRaw);
    if (!starts || !etdIso) {
      await recordFailed({ cin7PoId, cin7Reference: reference, postcode, error: 'no_etd' });
      return res.status(422).json({
        ok: false, reason: 'no_etd',
        message: 'This PO has no Estimated Delivery Date in Cin7. Cannot schedule.',
      });
    }

    // 4. Postcode required + must be Scottish
    if (!postcode) {
      await recordFailed({ cin7PoId, cin7Reference: reference, etd: etdIso, error: 'no_postcode' });
      return res.status(422).json({
        ok: false, reason: 'no_postcode',
        message: 'This PO has no delivery postcode.',
      });
    }
    const geo = await lookupPostcode(postcode);
    if (!isScottish(geo)) {
      await recordFailed({
        cin7PoId, cin7Reference: reference, etd: etdIso, postcode,
        country: geo?.country || 'unknown',
        error: 'not_scottish',
      });
      return res.status(422).json({
        ok: false, reason: 'not_scottish',
        message: `Postcode ${postcode} is ${geo?.country || 'unresolved'}. Spoke push is Scotland-only.`,
        postcode, country: geo?.country || null,
      });
    }

    // 5. Find or create the Plan for this ETD
    const { plans } = await listPlans({ startsGte: etdIso, startsLte: etdIso });
    const wantTitle = buildPlanTitle(etdRaw);
    let plan = plans.find(p => p.title === wantTitle && p.writable !== false);
    if (!plan) {
      plan = await createPlan({ title: wantTitle, starts });
    }

    // 6. Build & create the Stop
    const stopBody = buildSpokeStop(po, geo);
    const created  = await createStop(plan.id, stopBody);

    // 7. Record success
    await recordPushed({
      cin7PoId,
      cin7Reference: reference,
      country:       geo?.country,
      postcode,
      spokePlanId:   plan.id,
      spokeStopId:   created.id,
      etd:           etdIso,
    });

    return res.status(200).json({
      ok: true,
      cin7PoId,
      cin7Reference: reference,
      spokePlanId:   plan.id,
      spokePlanTitle: plan.title,
      spokeStopId:   created.id,
      etd:           etdIso,
      country:       geo?.country,
      postcode,
    });
  } catch (err) {
    // Attempt to record the failure but don't mask the original error
    try {
      await recordFailed({
        cin7PoId,
        error: err.message,
      });
    } catch { /* ignore */ }

    return res.status(err.status || 500).json({
      ok: false,
      reason: 'push_failed',
      error: err.message,
    });
  }
};
