/**
 * api/unpush-po.js
 * ────────────────
 * POST /api/unpush-po
 *   { "cin7PoId": "1234" }
 *
 * Removes the corresponding Stop from Spoke and marks the Firestore record
 * as removed. The PO itself in Cin7 is untouched.
 *
 * This is what the drag-and-drop "remove from route" action calls.
 */

const { deleteStop } = require('../lib/spoke');
const { getPushStatus, recordRemoved } = require('../lib/firestore');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });

  let body;
  try { body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}); }
  catch { return res.status(400).json({ error: 'Invalid JSON body' }); }

  const cin7PoId = body.cin7PoId;
  if (!cin7PoId) return res.status(400).json({ error: 'cin7PoId is required' });

  try {
    const existing = await getPushStatus(cin7PoId);
    if (!existing || !existing.spokePlanId || !existing.spokeStopId) {
      return res.status(404).json({
        ok: false,
        reason: 'not_pushed',
        message: 'No Spoke stop recorded for this PO.',
      });
    }

    await deleteStop(existing.spokePlanId, existing.spokeStopId);
    await recordRemoved(cin7PoId);

    return res.status(200).json({
      ok: true,
      cin7PoId,
      removedPlanId: existing.spokePlanId,
      removedStopId: existing.spokeStopId,
    });
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      reason: 'unpush_failed',
      error: err.message,
    });
  }
};
