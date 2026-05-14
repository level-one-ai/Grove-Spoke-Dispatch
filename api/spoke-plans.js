/**
 * api/spoke-plans.js
 * ──────────────────
 * GET /api/spoke-plans
 *   ?startsGte=2026-05-14   inclusive lower bound (default: today)
 *   ?startsLte=2026-06-30   inclusive upper bound (default: today + 60d)
 *
 * Lists Spoke plans within a date window. Used by the left-hand "upcoming
 * deliveries" panel in the dashboard.
 */

const { listPlans } = require('../lib/spoke');

function isoToday() {
  return new Date().toISOString().slice(0, 10);
}
function isoPlusDays(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET' });

  const startsGte = req.query.startsGte || isoToday();
  const startsLte = req.query.startsLte || isoPlusDays(60);

  try {
    const { plans } = await listPlans({ startsGte, startsLte });

    // Sort by date ascending so the UI list reads naturally
    plans.sort((a, b) => {
      const aIso = `${a.starts?.year}-${String(a.starts?.month).padStart(2,'0')}-${String(a.starts?.day).padStart(2,'0')}`;
      const bIso = `${b.starts?.year}-${String(b.starts?.month).padStart(2,'0')}-${String(b.starts?.day).padStart(2,'0')}`;
      return aIso.localeCompare(bIso);
    });

    return res.status(200).json({
      ok: true,
      count: plans.length,
      window: { startsGte, startsLte },
      plans: plans.map(p => ({
        id:           p.id,
        title:        p.title,
        starts:       p.starts,
        depot:        p.depot,
        distributed:  p.distributed,
        writable:     p.writable,
        optimization: p.optimization,
        driverIds:    Array.isArray(p.drivers) ? p.drivers.map(d => d.id) : [],
        driverNames:  Array.isArray(p.drivers) ? p.drivers.map(d => d.name || d.displayName).filter(Boolean) : [],
        routes:       p.routes || [],
      })),
    });
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      error: err.message,
    });
  }
};
