/**
 * lib/transform.js
 * ────────────────
 * Transforms a Cin7 PurchaseOrder record into the shape Spoke expects for a
 * Stop, and helpers for building the matching Plan title and date.
 *
 * Spoke Stop schema (only the bits we populate — see Spoke docs for full list):
 *
 *   address: {
 *     addressName:    optional, single-line summary (e.g. customer name)
 *     addressLineOne: street
 *     addressLineTwo: extra street info
 *     city:           town/city
 *     state:          county (optional)
 *     zip:            postcode  ← this is the key field
 *     country:        ISO country (or descriptive)
 *     latitude:       optional — Spoke will geocode if absent, but providing
 *                     it makes life better
 *     longitude:      optional
 *   }
 *   recipient: {
 *     name, phone, email, externalId   ← we put the Cin7 PO id in externalId
 *   }
 *   orderInfo: {
 *     products:      string[]    (we'll summarise SKUs/qty)
 *     sellerOrderId: string      (the Cin7 PO reference)
 *     sellerName:    string      ("Grove Bedding")
 *     sellerWebsite: optional
 *   }
 *   packageCount, notes, customProperties
 */

// ── ETD → date object for Spoke Plan / Stop scheduling ──────────────────────

/**
 * Take an ISO datetime like "2026-05-15T00:00:00" (Cin7 sometimes returns
 * "/Date(1715731200000)/" style — handle both) and return Spoke's date shape
 * { day, month, year } in UTC.
 * Returns null if the input is unparseable.
 */
function parseEtd(raw) {
  if (!raw) return null;

  let d;
  // Cin7's old-style ".NET" date wrapper
  const dotnetMatch = /\/Date\((-?\d+)\)\//.exec(String(raw));
  if (dotnetMatch) {
    d = new Date(parseInt(dotnetMatch[1], 10));
  } else {
    d = new Date(raw);
  }
  if (isNaN(d.getTime())) return null;

  return {
    day:   d.getUTCDate(),
    month: d.getUTCMonth() + 1, // JS months are 0-indexed
    year:  d.getUTCFullYear(),
  };
}

/**
 * Format an ETD as an ISO date string YYYY-MM-DD (for filtering Spoke plans
 * and for the plan title).
 */
function etdToIsoDate(raw) {
  const p = parseEtd(raw);
  if (!p) return null;
  const mm = String(p.month).padStart(2, '0');
  const dd = String(p.day).padStart(2, '0');
  return `${p.year}-${mm}-${dd}`;
}

// ── Plan title convention ───────────────────────────────────────────────────

/**
 * Plans need human-readable titles. We use one plan per ETD date, scoped to
 * Scotland. Pattern: "Scotland 2026-05-15".
 *
 * Why one plan per date: matches the user's mental model ("the calendar for
 * Thursday"), keeps stop counts manageable, and lets Spoke optimise each day
 * independently.
 */
function buildPlanTitle(etdRaw) {
  const iso = etdToIsoDate(etdRaw);
  if (!iso) return 'Scotland — undated';
  return `Scotland ${iso}`;
}

// ── Order info → human summary ──────────────────────────────────────────────

function buildOrderInfo(po) {
  const lines = Array.isArray(po.lineItems) ? po.lineItems : (po.LineItems || []);
  const products = lines.map(line => {
    const qty  = line.qty || line.Qty || line.quantity || '';
    const code = line.code || line.Code || line.productCode || '';
    const name = line.name || line.Name || line.productName || '';
    return [qty && `${qty}x`, code, name].filter(Boolean).join(' ').trim();
  }).filter(Boolean);

  return {
    products:      products.length ? products : ['(no line items returned)'],
    sellerOrderId: String(po.reference || po.Reference || po.id || ''),
    sellerName:    'Grove Bedding',
  };
}

// ── Recipient ───────────────────────────────────────────────────────────────

function buildRecipient(po) {
  // Spoke requires a recipient name. We prefer:
  //   1. Delivery company name (commercial deliveries — most common for Grove)
  //   2. Delivery first + last name (residential or named contact)
  //   3. Top-level company/contact fields
  //   4. Empty fallback "Unknown recipient"
  // NEVER concatenate company AND person — Spoke shows the recipient on the
  // driver's app and "The Designer Rooms Mark Smith" reads as garbage.
  const personName = [po.deliveryFirstName, po.deliveryLastName]
    .filter(Boolean).join(' ').trim();
  const name =
       po.deliveryCompany
    || personName
    || po.company
    || [po.firstName, po.lastName].filter(Boolean).join(' ').trim()
    || 'Unknown recipient';

  return {
    name,
    phone:      po.phone || po.mobile || null,
    email:      po.email || null,
    externalId: String(po.id || ''),
  };
}

// ── Address ─────────────────────────────────────────────────────────────────

/**
 * Build the address block. If `geocode` is supplied (a postcodes.io result
 * record) we attach lat/lng — saves Spoke from geocoding again.
 */
function buildAddress(po, geocode = null) {
  return {
    addressName:    po.deliveryCompany || po.company || '',
    addressLineOne: po.deliveryAddress1 || po.deliveryAddress || '',
    addressLineTwo: po.deliveryAddress2 || '',
    city:           po.deliveryCity || '',
    state:          po.deliveryState || po.deliveryCounty || '',
    zip:            po.deliveryPostalCode || po.deliveryPostCode || '',
    country:        po.deliveryCountry || 'United Kingdom',
    latitude:       geocode?.latitude  ?? undefined,
    longitude:      geocode?.longitude ?? undefined,
  };
}

// ── Full Stop builder ───────────────────────────────────────────────────────

/**
 * Build the request body for POST /plans/{planId}/stops.
 *
 * @param {object} po        The Cin7 PurchaseOrder record
 * @param {object} geocode   Optional postcodes.io result (latitude, longitude)
 */
function buildSpokeStop(po, geocode = null) {
  const address   = buildAddress(po, geocode);
  const recipient = buildRecipient(po);
  const orderInfo = buildOrderInfo(po);

  // Custom properties capture Cin7-specific bits Spoke doesn't know about.
  // Note: every key must be defined as a custom stop property in your Spoke
  // team settings before Spoke will accept it. For now we keep them in the
  // notes field as a fallback.
  //
  // Spoke caps notes at 2000 chars — truncate to fit, prioritising the most
  // important pieces (delivery instructions first, then PO ref).
  const noteParts = [
    po.deliveryInstructions && `${po.deliveryInstructions}`,
    `Cin7 PO: ${po.reference || po.id || ''}`,
    po.internalComments && `Internal: ${po.internalComments}`,
    po.productionNotes  && `Production: ${po.productionNotes}`,
  ].filter(Boolean);
  let notes = noteParts.join('\n');
  if (notes.length > 1990) notes = notes.slice(0, 1990) + '…';

  const lineCount = Array.isArray(po.lineItems) ? po.lineItems.length
                 : Array.isArray(po.LineItems) ? po.LineItems.length
                 : 1;

  return {
    address,
    recipient,
    orderInfo,
    activity:     'delivery',
    packageCount: Math.max(1, Math.min(10000, lineCount)),
    notes:        notes || undefined,
  };
}

module.exports = {
  parseEtd,
  etdToIsoDate,
  buildPlanTitle,
  buildOrderInfo,
  buildRecipient,
  buildAddress,
  buildSpokeStop,
};
