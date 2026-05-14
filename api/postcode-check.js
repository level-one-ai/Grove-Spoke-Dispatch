/**
 * api/postcode-check.js
 * ─────────────────────
 * GET  /api/postcode-check?postcode=EH4+3LU
 * POST /api/postcode-check   { "postcodes": ["EH4 3LU", "G1 1XX"] }
 *
 * Returns { input, normalised, found, country, scottish, latitude, longitude }
 * for one or many postcodes. Useful for testing the Scottish filter without
 * hitting Cin7.
 */

const { checkPostcode, bulkLookup, normalisePostcode, isScottish } = require('../lib/postcodes');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    if (req.method === 'GET') {
      const postcode = req.query.postcode || '';
      if (!postcode) return res.status(400).json({ error: 'Provide ?postcode=' });
      const result = await checkPostcode(postcode);
      return res.status(200).json(result);
    }

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
      const list = Array.isArray(body.postcodes) ? body.postcodes : [];
      if (!list.length) return res.status(400).json({ error: 'Provide {"postcodes":[...]}' });

      const map = await bulkLookup(list);
      const results = list.map(raw => {
        const norm = normalisePostcode(raw);
        const r = map.get(norm) || null;
        return {
          input: raw,
          normalised: norm,
          found: !!r,
          country: r?.country || null,
          scottish: isScottish(r),
          latitude: r?.latitude ?? null,
          longitude: r?.longitude ?? null,
          admin_district: r?.admin_district || null,
        };
      });

      return res.status(200).json({
        ok: true,
        count: results.length,
        scottishCount: results.filter(r => r.scottish).length,
        results,
      });
    }

    return res.status(405).json({ error: 'Use GET or POST' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
