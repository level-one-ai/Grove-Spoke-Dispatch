/**
 * api/spoke-stops.js
 * ──────────────────
 * GET /api/spoke-stops?planId=plans/abc123
 *
 * Returns the ordered stops on a Spoke plan, with lat/lng for map drawing.
 * Used when the user clicks a plan in the left-hand list and we need to
 * render the route on the centre map.
 */

const { listStops } = require('../lib/spoke');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET' });

  const planId = req.query.planId;
  if (!planId) return res.status(400).json({ error: 'Provide ?planId=plans/...' });

  try {
    const { stops } = await listStops(planId);

    // Order by stopPosition so the UI can draw the route in sequence
    stops.sort((a, b) => (a.stopPosition || 0) - (b.stopPosition || 0));

    return res.status(200).json({
      ok: true,
      planId,
      count: stops.length,
      stops: stops.map(s => ({
        id:           s.id,
        type:         s.type,                 // 'start' | 'end' | 'stop'
        position:     s.stopPosition,
        recipient:    s.recipient,
        address:      s.address,              // includes lat/lng
        activity:     s.activity,
        packageCount: s.packageCount,
        notes:        s.notes,
        eta:          s.eta,
        deliveryInfo: s.deliveryInfo,
        orderInfo:    s.orderInfo,
        webAppLink:   s.webAppLink,
        trackingLink: s.trackingLink,
      })),
    });
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      error: err.message,
    });
  }
};
