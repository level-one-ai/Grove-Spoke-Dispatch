/**
 * api/cin7-po-fields.js
 * ─────────────────────
 * GET /api/cin7-po-fields?id=41573
 *
 * Deep diagnostic for a single Purchase Order. Returns the entire PO record
 * unedited so we can see:
 *   - Every top-level field name and value
 *   - Every line item with all its fields (especially anything that looks
 *     like a Transaction Link / Sales Order reference)
 *   - The fullyReceivedDate value (populated or not)
 *   - Whether allocation data is returned via the line item, or only via
 *     a separate endpoint
 *
 * Use this to discover the shape of "Transaction Links" before we build
 * the auto-label-print system.
 */

const { fetchPurchaseOrderById, fetchPurchaseOrdersPage } = require('../lib/cin7');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET' });

  const id = req.query.id;
  if (!id) {
    return res.status(400).json({
      error: 'Provide ?id=<PO id>. E.g. /api/cin7-po-fields?id=41573',
    });
  }

  try {
    const po = await fetchPurchaseOrderById(id);
    if (!po) {
      return res.status(404).json({ ok: false, error: `PO ${id} not found` });
    }

    // Top-level fields summary
    const topLevelKeys = Object.keys(po).sort();

    // Line item field names (union across all line items, in case some have
    // fields others don't)
    const lineItems = po.lineItems || po.LineItems || [];
    const lineItemKeys = new Set();
    lineItems.forEach(li => Object.keys(li).forEach(k => lineItemKeys.add(k)));

    // Look for ANY field on the PO or its line items whose name or value
    // hints at Sales Order linkage
    const suspectFields = {};
    const suspectPatterns = /sale|allocate|link|transaction|reference|fulfil|fulfill|customer/i;
    for (const [key, value] of Object.entries(po)) {
      if (suspectPatterns.test(key)) {
        suspectFields[`po.${key}`] = value;
      }
    }
    lineItems.forEach((li, idx) => {
      for (const [key, value] of Object.entries(li)) {
        if (suspectPatterns.test(key) && value !== null && value !== '' && value !== 0) {
          suspectFields[`lineItems[${idx}].${key}`] = value;
        }
      }
    });

    return res.status(200).json({
      ok: true,
      poId: id,
      reference: po.reference || po.Reference,
      status:    po.status    || po.Status,
      stage:     po.stage     || po.Stage,
      fullyReceivedDate: po.fullyReceivedDate || null,
      fullyReceivedDate_isPopulated: !!po.fullyReceivedDate,

      topLevelFieldCount: topLevelKeys.length,
      topLevelKeys,

      lineItemCount: lineItems.length,
      lineItemKeys:  Array.from(lineItemKeys).sort(),

      // Likely-relevant fields, surfaced for easy reading
      suspectFields: Object.keys(suspectFields).length > 0
        ? suspectFields
        : '(no fields matched sale/allocate/link/transaction/reference/fulfil/customer)',

      // Each line item shown in full so we can spot the transaction links data
      lineItemsFullDump: lineItems,

      // The PO record minus its line items (already shown above)
      poRecord_minus_lineItems: Object.fromEntries(
        Object.entries(po).filter(([k]) => k !== 'lineItems' && k !== 'LineItems')
      ),
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err.message,
      stack: err.stack,
    });
  }
};
