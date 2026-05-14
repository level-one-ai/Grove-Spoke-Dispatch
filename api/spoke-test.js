/**
 * api/spoke-test.js
 * ─────────────────
 * GET /api/spoke-test
 *
 * Verifies that the SPOKE_API_KEY env var is set and that Spoke accepts it.
 * Calls /plans with maxPageSize=1 — the smallest possible read.
 *
 * Use this as the very first thing after adding env vars in Vercel.
 */

const { testConnection, listDrivers, listDepots } = require('../lib/spoke');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET' });

  try {
    const ping = await testConnection();
    if (!ping.ok) {
      return res.status(502).json({
        ok: false,
        stage: 'ping',
        ...ping,
      });
    }

    // If the ping worked, also fetch drivers and depots so the user can see
    // what's in their team. These are small read calls.
    const [drivers, depots] = await Promise.all([
      listDrivers().catch(e => ({ error: e.message })),
      listDepots().catch(e => ({ error: e.message })),
    ]);

    return res.status(200).json({
      ok: true,
      ping,
      drivers: Array.isArray(drivers) ? drivers.map(d => ({
        id: d.id, name: d.name, email: d.email, active: d.active,
      })) : drivers,
      depots: Array.isArray(depots) ? depots.map(d => ({
        id: d.id, name: d.name,
      })) : depots,
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err.message,
      stack: process.env.NODE_ENV === 'production' ? undefined : err.stack,
    });
  }
};
