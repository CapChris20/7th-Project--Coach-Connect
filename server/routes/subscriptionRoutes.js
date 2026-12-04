// subscriptionRoutes — Apple in-app subscription endpoints for trainer Pro.
// Flow: app sends a signed StoreKit transaction → we verify Apple's signature → save users/{uid}.subscription.
//       Apple also POSTs renewals / cancellations / refunds / expiry to /notifications → we update the
//       user who owns that originalTransactionId.
// Used by: server/index.js. Paths and Firestore field names are frozen (the app reads them).

const admin = require('firebase-admin');
const {
  verifyApplePurchaseToken,
  verifyAppleRestoredPurchases,
  verifyAppStoreServerNotification,
} = require('../lib/appleSubscriptionVerify');

// ===== NAMED CONSTANTS =====

const USERS_COLLECTION = 'users';
const ORIGINAL_TRANSACTION_FIELD = 'subscription.originalTransactionId';
// Manipulate here: the URL to paste into App Store Connect → App Information → App Store Server Notifications (V2).
const NOTIFICATIONS_PATH = '/api/subscription/apple/notifications';
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;

// ===== HELPER FUNCTIONS =====

/**
 * Merge the subscription record into users/{uid}.
 * @param {string} uid
 * @param {object} subscription
 */
async function persistSubscription(uid, subscription) {
  await admin.firestore().collection(USERS_COLLECTION).doc(uid).set({ subscription }, { merge: true });
  return subscription;
}

/**
 * Every user doc whose saved subscription came from this Apple originalTransactionId.
 * @param {string} originalTransactionId
 * @returns {Promise<string[]>} user ids
 */
async function findUserIdsForOriginalTransaction(originalTransactionId) {
  const matchingUsers = await admin
    .firestore()
    .collection(USERS_COLLECTION)
    .where(ORIGINAL_TRANSACTION_FIELD, '==', originalTransactionId)
    .get();
  return matchingUsers.docs.map((userDoc) => userDoc.id);
}

/**
 * Send the right HTTP status for a verify/restore failure.
 * @param {object} res
 * @param {Error & { code?: string }} error
 * @param {string} routeName
 */
function sendVerificationFailure(res, error, routeName) {
  const errorCode = (error && error.code) || 'verification_failed';
  if (errorCode === 'invalid_token') {
    return res.status(HTTP_BAD_REQUEST).json({ error: error.message, code: errorCode });
  }
  if (errorCode === 'not_found') {
    return res.status(HTTP_NOT_FOUND).json({ error: error.message, code: errorCode });
  }
  if (errorCode === 'verification_failed') {
    console.warn(`${routeName} rejected:`, error.message);
    return res.status(HTTP_FORBIDDEN).json({
      error: 'Purchase verification failed. Contact support if this continues.',
      code: errorCode,
    });
  }
  console.error(`${routeName} failed:`, (error && error.message) || error);
  return res.status(HTTP_SERVER_ERROR).json({ error: 'Verification failed', code: 'server_error' });
}

// ===== MAIN FUNCTION =====

function registerSubscriptionRoutes(app, deps) {
  const { verifyFirebaseBearerToken } = deps;

  // 1. A purchase just happened in the app: verify it and save it on the signed-in user.
  app.post('/api/subscription/apple/verify', verifyFirebaseBearerToken, async (req, res) => {
    try {
      const uid = req.firebaseAuth?.uid;
      if (!uid) return res.status(HTTP_UNAUTHORIZED).json({ error: 'Unauthorized' });

      const purchaseToken = (req.body || {}).purchaseToken;
      if (!purchaseToken) {
        return res.status(HTTP_BAD_REQUEST).json({ error: 'purchaseToken is required', code: 'invalid_token' });
      }

      const { subscription } = await verifyApplePurchaseToken(purchaseToken);
      await persistSubscription(uid, subscription);
      return res.json({ ok: true, subscription });
    } catch (error) {
      return sendVerificationFailure(res, error, 'POST /api/subscription/apple/verify');
    }
  });

  // 2. Restore (and the silent refresh on app launch): keep the latest active subscription.
  app.post('/api/subscription/apple/restore', verifyFirebaseBearerToken, async (req, res) => {
    try {
      const uid = req.firebaseAuth?.uid;
      if (!uid) return res.status(HTTP_UNAUTHORIZED).json({ error: 'Unauthorized' });

      const purchases = Array.isArray(req.body?.purchases) ? req.body.purchases : [];
      if (!purchases.length) {
        return res.status(HTTP_BAD_REQUEST).json({ error: 'No purchases to restore', code: 'not_found' });
      }

      const subscription = await verifyAppleRestoredPurchases(purchases);
      await persistSubscription(uid, subscription);
      return res.json({ ok: true, subscription });
    } catch (error) {
      return sendVerificationFailure(res, error, 'POST /api/subscription/apple/restore');
    }
  });

  // 3. Apple tells us about renewals, cancellations, refunds and expiry. No login: Apple's signature is the proof.
  app.post(NOTIFICATIONS_PATH, async (req, res) => {
    const signedPayload = (req.body || {}).signedPayload;
    if (!signedPayload) return res.status(HTTP_BAD_REQUEST).json({ error: 'signedPayload is required' });

    let verifiedNotification;
    try {
      verifiedNotification = await verifyAppStoreServerNotification(signedPayload);
    } catch (error) {
      console.warn('App Store notification rejected:', error.message);
      return res.status(HTTP_BAD_REQUEST).json({ error: 'Invalid notification' });
    }

    try {
      const userIds = await findUserIdsForOriginalTransaction(verifiedNotification.originalTransactionId);
      for (const userId of userIds) {
        await persistSubscription(userId, verifiedNotification.subscription);
      }
      console.log(
        `App Store notification ${verifiedNotification.notificationType}${verifiedNotification.subtype ? `/${verifiedNotification.subtype}` : ''} → ${userIds.length} user(s), status ${verifiedNotification.subscription.status}`,
      );
      // Apple retries anything that is not 2xx; an unknown transaction is still a delivered notification.
      return res.status(200).json({ ok: true });
    } catch (error) {
      console.error('App Store notification save failed:', error.message || error);
      return res.status(HTTP_SERVER_ERROR).json({ error: 'Could not save notification' });
    }
  });
}

module.exports = { registerSubscriptionRoutes };
