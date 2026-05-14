/**
 * lib/firestore.js
 * ────────────────
 * Firestore client for tracking the Cin7 → Spoke push state of each
 * Purchase Order.
 *
 * Why we need it:
 *   - To avoid double-pushing the same PO to Spoke
 *   - To remember which Spoke stopId corresponds to which Cin7 PO (so we can
 *     un-push, update, or look up its current state)
 *   - To show in the dashboard which POs have been pushed, are pending,
 *     have failed, etc.
 *
 * Collection: spokeDispatch
 *   Document id = Cin7 PO id (string)
 *   Fields:
 *     cin7PoId            string
 *     cin7Reference       string   (the PO reference visible in Cin7's UI)
 *     status              string   "pending" | "pushed" | "failed" | "removed"
 *     country             string   "Scotland" | "England" | ...
 *     postcode            string
 *     spokePlanId         string|null
 *     spokeStopId         string|null
 *     etd                 string   ISO date YYYY-MM-DD
 *     pushedAt            number   epoch ms
 *     lastError           string|null
 *     updatedAt           number   epoch ms
 *
 * Firebase project:
 *   This module re-uses the existing `grove-pdf-router` Firebase project's
 *   credentials (the FIREBASE_* env vars). If you'd prefer a dedicated project,
 *   create one and override the SPOKE_FIREBASE_* env vars below.
 */

const admin = require('firebase-admin');

const COLLECTION = 'spokeDispatch';

// ── App init (defensive — won't double-init on warm Lambda) ─────────────────

function getApp() {
  // Prefer Spoke-specific creds if present, else fall back to the router's
  const projectId   = process.env.SPOKE_FIREBASE_PROJECT_ID   || process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.SPOKE_FIREBASE_CLIENT_EMAIL || process.env.FIREBASE_CLIENT_EMAIL;
  const rawKey      = process.env.SPOKE_FIREBASE_PRIVATE_KEY  || process.env.FIREBASE_PRIVATE_KEY;

  if (!projectId || !clientEmail || !rawKey) {
    throw new Error('Missing Firebase env vars (SPOKE_FIREBASE_* or FIREBASE_*)');
  }
  const privateKey = rawKey.replace(/\\n/g, '\n');

  // Use a named app to avoid clashing with other Firebase inits in shared envs
  const name = 'spoke-dispatch';
  const existing = admin.apps.find(a => a && a.name === name);
  if (existing) return existing;

  return admin.initializeApp({
    credential: admin.credential.cert({ projectId, clientEmail, privateKey }),
  }, name);
}

function db() {
  return admin.firestore(getApp());
}

// ── Read ────────────────────────────────────────────────────────────────────

async function getPushStatus(cin7PoId) {
  const doc = await db().collection(COLLECTION).doc(String(cin7PoId)).get();
  return doc.exists ? doc.data() : null;
}

async function getAllPushed() {
  const snap = await db().collection(COLLECTION)
    .where('status', '==', 'pushed')
    .get();
  return snap.docs.map(d => d.data());
}

/**
 * Get records for a specific list of Cin7 PO ids. Used by the dashboard
 * enrichment step — far cheaper than reading the entire collection when you
 * only need state for the 200-or-so POs currently visible.
 */
async function getStatusForIds(cin7PoIds) {
  if (!Array.isArray(cin7PoIds) || cin7PoIds.length === 0) return [];
  const c = db().collection(COLLECTION);
  // Firestore `in` queries are capped at 30 values — chunk if needed.
  const out = [];
  for (let i = 0; i < cin7PoIds.length; i += 30) {
    const chunk = cin7PoIds.slice(i, i + 30).map(String);
    const snap = await c.where('cin7PoId', 'in', chunk).get();
    snap.docs.forEach(d => out.push(d.data()));
  }
  return out;
}

async function getAll() {
  // Safety cap to avoid runaway reads if the collection grows huge. The
  // dashboard should prefer getStatusForIds() when it has a known list.
  const snap = await db().collection(COLLECTION).limit(5000).get();
  return snap.docs.map(d => d.data());
}

// ── Write ───────────────────────────────────────────────────────────────────

async function recordPushed({
  cin7PoId, cin7Reference, country, postcode, spokePlanId, spokeStopId, etd,
}) {
  const now = Date.now();
  await db().collection(COLLECTION).doc(String(cin7PoId)).set({
    cin7PoId:      String(cin7PoId),
    cin7Reference: cin7Reference || null,
    status:        'pushed',
    country:       country || null,
    postcode:      postcode || null,
    spokePlanId:   spokePlanId || null,
    spokeStopId:   spokeStopId || null,
    etd:           etd || null,
    pushedAt:      now,
    lastError:     null,
    updatedAt:     now,
  }, { merge: true });
}

async function recordFailed({ cin7PoId, cin7Reference, error, country, postcode, etd }) {
  const now = Date.now();
  await db().collection(COLLECTION).doc(String(cin7PoId)).set({
    cin7PoId:      String(cin7PoId),
    cin7Reference: cin7Reference || null,
    status:        'failed',
    country:       country || null,
    postcode:      postcode || null,
    etd:           etd || null,
    lastError:     String(error).slice(0, 1000),
    updatedAt:     now,
  }, { merge: true });
}

async function recordRemoved(cin7PoId) {
  const now = Date.now();
  await db().collection(COLLECTION).doc(String(cin7PoId)).set({
    status:      'removed',
    spokePlanId: null,
    spokeStopId: null,
    updatedAt:   now,
  }, { merge: true });
}

module.exports = {
  COLLECTION,
  getPushStatus,
  getAllPushed,
  getStatusForIds,
  getAll,
  recordPushed,
  recordFailed,
  recordRemoved,
};
