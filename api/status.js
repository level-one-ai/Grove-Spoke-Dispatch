/**
 * api/status.js
 * ─────────────
 * GET /api/status
 * Returns which env vars are configured. Does NOT call out to Cin7 or Spoke —
 * use /api/cin7-test and /api/spoke-test for that.
 */

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET' });

  return res.status(200).json({
    service:    'grove-spoke-dispatch',
    version:    '0.1.0',
    timestamp:  new Date().toISOString(),
    env: {
      CIN7_API_USERNAME:        !!process.env.CIN7_API_USERNAME,
      CIN7_API_KEY:             !!process.env.CIN7_API_KEY,
      SPOKE_API_KEY:            !!process.env.SPOKE_API_KEY,
      FIREBASE_PROJECT_ID:      !!process.env.FIREBASE_PROJECT_ID || !!process.env.SPOKE_FIREBASE_PROJECT_ID,
      FIREBASE_CLIENT_EMAIL:    !!process.env.FIREBASE_CLIENT_EMAIL || !!process.env.SPOKE_FIREBASE_CLIENT_EMAIL,
      FIREBASE_PRIVATE_KEY:     !!process.env.FIREBASE_PRIVATE_KEY || !!process.env.SPOKE_FIREBASE_PRIVATE_KEY,
    },
  });
};
