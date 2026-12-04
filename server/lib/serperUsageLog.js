/**
 * Counts Serper web searches so the monthly Serper budget in config/apiCosts.js
 * can be checked against real usage.
 *
 * Writes to the same daily doc as logAPIUsage (analytics/api-usage/{date}/serper).
 * Uses increments instead of a transaction so busy food searches don't contend
 * on one doc. Never throws: a failed count must not break a search.
 */
const admin = require('firebase-admin');
const { estimateSerperCost } = require('../config/apiCosts');
const { isoDateKey, serverTs } = require('./serverCommon');

function recordSerperQuery(label = 'search') {
  try {
    if (!admin.apps.length) return;
    const db = admin.firestore();
    const date = isoDateKey();
    const increment = admin.firestore.FieldValue.increment;
    db.collection('analytics')
      .doc('api-usage')
      .collection(date)
      .doc('serper')
      .set(
        {
          apiName: 'serper',
          date,
          calls: increment(1),
          cost: increment(estimateSerperCost(1)),
          lastStatus: String(label),
          updatedAt: serverTs(),
        },
        { merge: true }
      )
      .catch((e) => console.warn('recordSerperQuery failed:', e?.message || e));
  } catch (e) {
    console.warn('recordSerperQuery failed:', e?.message || e);
  }
}

module.exports = { recordSerperQuery };
