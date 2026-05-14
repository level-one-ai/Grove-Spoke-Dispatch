/**
 * api/cin7-test.js
 * ────────────────
 * GET /api/cin7-test
 *
 * Quick check that Cin7 credentials work and PurchaseOrders endpoint is reachable.
 * Fetches one page of one record and reports basic info.
 */

const { fetchPurchaseOrdersPage } = require('../lib/cin7');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET' });

  try {
    // Smallest possible call: one row, latest page
    const sample = await fetchPurchaseOrdersPage({
      page: 1,
      where: "status='Open'",
      fields: 'id,reference,status,deliveryPostalCode,estimatedDeliveryDate,deliveryCompany',
    });

    return res.status(200).json({
      ok: true,
      sampleCount: sample.length,
      firstRecord: sample[0] || null,
      message: sample.length
        ? `Found ${sample.length} open PO(s) on page 1 — connection working.`
        : 'Connection works but no open POs returned.',
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err.message,
    });
  }
};
