/**
 * api/cin7-diag.js
 * ────────────────
 * GET /api/cin7-diag
 *
 * Deep diagnostic: fetches the most recent Purchase Orders WITHOUT a status
 * filter so we can see what status values your Cin7 tenant actually uses,
 * what field names appear, and confirm the endpoint works.
 *
 * Use this when /api/cin7-test returns ok=true but sampleCount=0.
 */

const { fetchPurchaseOrdersPage } = require('../lib/cin7');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET' });

  try {
    // Fetch the most recent 5 POs with NO filter — we want to see anything
    const sample = await fetchPurchaseOrdersPage({
      page: 1,
      // No `where` filter at all
    });

    // Collect a histogram of status / stage values so we can see what your
    // tenant uses
    const statusValues = {};
    const stageValues  = {};
    sample.forEach(po => {
      const s = po.status || po.Status || '(missing)';
      const st = po.stage || po.Stage || '(missing)';
      statusValues[s] = (statusValues[s] || 0) + 1;
      stageValues[st] = (stageValues[st] || 0) + 1;
    });

    // For the first record, expose all top-level field names so we can see
    // the schema your tenant returns
    const fieldNames = sample[0] ? Object.keys(sample[0]).sort() : [];

    return res.status(200).json({
      ok: true,
      totalReturned: sample.length,
      statusValuesSeen: statusValues,
      stageValuesSeen:  stageValues,
      fieldNamesOnFirstRecord: fieldNames,
      firstRecord:  sample[0] || null,
      secondRecord: sample[1] || null,
      thirdRecord:  sample[2] || null,
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err.message,
      stack: err.stack,
    });
  }
};
