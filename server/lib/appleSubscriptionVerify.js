// appleSubscriptionVerify — proves a StoreKit 2 purchase really came from Apple, then turns it into
// the users/{uid}.subscription record the app reads.
// Flow: signed transaction (JWS) → Apple's library checks the signature against Apple's root certs
//       (production first, then sandbox for TestFlight / App Review) → bundle + product checks
//       → { status, expiresAt, ... } for Firestore.
// Also decodes App Store Server Notifications V2 (renewals, cancellations, refunds, expiry).
// Used by: routes/subscriptionRoutes.js. Export names are frozen.

const fs = require('fs');
const path = require('path');
const { SignedDataVerifier, Environment } = require('@apple/app-store-server-library');

// ===== NAMED CONSTANTS =====

const EXPECTED_BUNDLE_ID = process.env.APPLE_BUNDLE_ID || 'com.coachconnect';
const EXPECTED_PRODUCT_ID = process.env.APPLE_SUBSCRIPTION_PRODUCT_ID || 'com.coachconnect.month';
/** All product IDs the app can sell (monthly + annual paywall plans). */
const EXPECTED_PRODUCT_IDS = (
  process.env.APPLE_SUBSCRIPTION_PRODUCT_IDS ||
  `${EXPECTED_PRODUCT_ID},com.coachconnect.year`
)
  .split(',')
  .map((id) => id.trim())
  .filter(Boolean);

// Manipulate here: the numeric App Store app id (App Store Connect → App Information → Apple ID).
// Apple requires it to verify production transactions. Same value as eas.json submit.ascAppId.
const APP_APPLE_ID = Number(process.env.APPLE_APP_APPLE_ID || 6783980862);

// Apple's public root certificates, downloaded from https://www.apple.com/certificateauthority/
const APPLE_ROOT_CERT_FOLDER = path.join(__dirname, 'apple-root-certs');
// vocab: OCSP online check = ask Apple whether a signing certificate was revoked
const CHECK_CERTIFICATE_REVOCATION_ONLINE = true;
const SANDBOX_ENVIRONMENT_NAME = 'Sandbox';
// StoreKit offerType 1 = introductory offer (our free trial), 2 = promotional, 3 = offer code.
const TRIAL_OFFER_TYPES = new Set([1, 2, 3]);
// Renewal info autoRenewStatus 0 = the user turned off auto-renew (canceled, still paid until expiry).
const AUTO_RENEW_TURNED_OFF = 0;

// ===== HELPER FUNCTIONS =====

/**
 * Read Apple's root certificates once (DER bytes).
 * @returns {Buffer[]}
 */
function loadAppleRootCertificates() {
  const certificateFileNames = fs.readdirSync(APPLE_ROOT_CERT_FOLDER).filter((fileName) => fileName.endsWith('.cer'));
  return certificateFileNames.map((fileName) => fs.readFileSync(path.join(APPLE_ROOT_CERT_FOLDER, fileName)));
}

const appleRootCertificates = loadAppleRootCertificates();
const productionVerifier = new SignedDataVerifier(
  appleRootCertificates,
  CHECK_CERTIFICATE_REVOCATION_ONLINE,
  Environment.PRODUCTION,
  EXPECTED_BUNDLE_ID,
  APP_APPLE_ID,
);
const sandboxVerifier = new SignedDataVerifier(
  appleRootCertificates,
  CHECK_CERTIFICATE_REVOCATION_ONLINE,
  Environment.SANDBOX,
  EXPECTED_BUNDLE_ID,
);

/**
 * Read the middle part of a JWS WITHOUT checking the signature.
 * Only used to see which environment (Production / Sandbox) a token claims, so we pick the
 * right verifier. The verifier then does the real signature check. Never trust this alone.
 * @param {string} jws
 * @returns {Record<string, unknown>}
 */
function decodeJwsPayload(jws) {
  const parts = String(jws || '').split('.');
  const hasThreeParts = parts.length === 3 && parts[0] && parts[1] && parts[2];
  if (!hasThreeParts) {
    throw codedError('Invalid JWS format', 'invalid_token');
  }
  const json = Buffer.from(parts[1], 'base64url').toString('utf8');
  return JSON.parse(json);
}

/**
 * Pick the production or sandbox verifier from what the token says about itself.
 * App Review and TestFlight purchases are Sandbox, so a production server must accept both.
 * @param {string} jws
 * @returns {SignedDataVerifier}
 */
function verifierForToken(jws) {
  const claimedPayload = decodeJwsPayload(jws);
  const claimedEnvironment = String(claimedPayload.environment || '');
  const nestedEnvironment = String((claimedPayload.data && claimedPayload.data.environment) || '');
  const saysSandbox = claimedEnvironment === SANDBOX_ENVIRONMENT_NAME || nestedEnvironment === SANDBOX_ENVIRONMENT_NAME;
  if (saysSandbox) return sandboxVerifier;
  return productionVerifier;
}

/**
 * Error with a code the routes already understand (invalid_token / verification_failed / not_found).
 * @param {string} message
 * @param {string} code
 * @returns {Error}
 */
function codedError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Check Apple's signature on one signed transaction and return the decoded payload.
 * @param {string} signedTransaction
 * @returns {Promise<Record<string, unknown>>}
 */
async function verifySignedTransaction(signedTransaction) {
  try {
    const verifier = verifierForToken(signedTransaction);
    return await verifier.verifyAndDecodeTransaction(signedTransaction);
  } catch (error) {
    throw codedError(`Apple signature check failed: ${error.message || error}`, 'verification_failed');
  }
}

/**
 * Check Apple's signature on renewal info (only present in server notifications).
 * @param {string|undefined} signedRenewalInfo
 * @returns {Promise<Record<string, unknown>|null>}
 */
async function verifySignedRenewalInfo(signedRenewalInfo) {
  if (!signedRenewalInfo) return null;
  const verifier = verifierForToken(signedRenewalInfo);
  return verifier.verifyAndDecodeRenewalInfo(signedRenewalInfo);
}

/**
 * Pull the fields we use out of Apple's decoded transaction.
 * @param {Record<string, unknown>} payload
 */
function normalizeAppleTransaction(payload) {
  const transactionId = String(payload.transactionId || '');
  return {
    productId: String(payload.productId || ''),
    bundleId: String(payload.bundleId || ''),
    transactionId,
    originalTransactionId: String(payload.originalTransactionId || transactionId),
    purchaseDateMs: Number(payload.purchaseDate || 0) || null,
    expiresDateMs: Number(payload.expiresDate || 0) || null,
    revocationDateMs: Number(payload.revocationDate || 0) || null,
    offerType: payload.offerType ?? null,
    environment: String(payload.environment || 'Production'),
  };
}

/**
 * Refuse transactions for another app or a product we do not sell.
 * @param {ReturnType<typeof normalizeAppleTransaction>} transaction
 */
function checkTransactionBelongsToUs(transaction) {
  if (transaction.bundleId !== EXPECTED_BUNDLE_ID) {
    throw codedError('Bundle ID mismatch', 'verification_failed');
  }
  if (!transaction.transactionId) {
    throw codedError('Missing transaction ID in purchase token', 'verification_failed');
  }
  if (!EXPECTED_PRODUCT_IDS.includes(transaction.productId)) {
    throw codedError('Product ID mismatch', 'verification_failed');
  }
}

/**
 * Turn a verified transaction into the Firestore subscription record.
 * Status: expired (revoked or past expiry) → free_trial (intro offer) → cancelled (auto-renew off) → active.
 * @param {ReturnType<typeof normalizeAppleTransaction>} tx
 * @param {Date} now
 * @param {{ autoRenewTurnedOff?: boolean }} renewal
 */
function buildSubscriptionFromTransaction(tx, now = new Date(), renewal = {}) {
  const nowMs = now.getTime();
  const expiresMs = tx.expiresDateMs;
  const purchaseMs = tx.purchaseDateMs || nowMs;
  const isRevoked = Boolean(tx.revocationDateMs && tx.revocationDateMs <= nowMs);
  const isExpired = !expiresMs || expiresMs <= nowMs;
  const isTrialOffer = TRIAL_OFFER_TYPES.has(Number(tx.offerType));
  const autoRenewTurnedOff = renewal.autoRenewTurnedOff === true;

  let status = 'active';
  if (autoRenewTurnedOff) status = 'cancelled';
  if (isTrialOffer) status = 'free_trial';
  if (isRevoked || isExpired) status = 'expired';

  const expiresAt = expiresMs ? new Date(expiresMs).toISOString() : null;
  const trialEndsAt = status === 'free_trial' ? expiresAt : null;

  return {
    status,
    productId: tx.productId || EXPECTED_PRODUCT_ID,
    expiresAt,
    nextBillingDate: autoRenewTurnedOff ? null : expiresAt,
    trialEndsAt,
    autoRenew: !autoRenewTurnedOff,
    platform: 'ios',
    verifiedAt: now.toISOString(),
    environment: tx.environment,
    originalTransactionId: tx.originalTransactionId,
    transactionId: tx.transactionId,
    purchaseDate: new Date(purchaseMs).toISOString(),
  };
}

// ===== MAIN FUNCTIONS =====

/**
 * Verify one StoreKit 2 signed transaction (JWS) from the app and map it to Firestore.
 * @param {string} purchaseToken - signed transaction JWS from StoreKit 2
 * @returns {Promise<{ transaction: object, subscription: object }>}
 */
async function verifyApplePurchaseToken(purchaseToken) {
  // 1. No token, nothing to check.
  if (!purchaseToken) throw codedError('Missing purchase token', 'invalid_token');

  // 2. Apple's library checks the signature chain back to Apple's root certificate.
  const verifiedPayload = await verifySignedTransaction(purchaseToken);

  // 3. Make sure it is our app and one of our two subscriptions.
  const transaction = normalizeAppleTransaction(verifiedPayload);
  checkTransactionBelongsToUs(transaction);

  // 4. Build the record the app reads.
  const subscription = buildSubscriptionFromTransaction(transaction);
  return { transaction, subscription };
}

/**
 * Pick the subscription with the latest expiry from several restored purchases.
 * @param {Array<{ purchaseToken?: string }>} purchases
 * @returns {Promise<object>}
 */
async function verifyAppleRestoredPurchases(purchases = []) {
  // 1. Verify each one; skip any that fail.
  const nowMs = Date.now();
  let bestSubscription = null;
  let bestExpiresMs = 0;
  for (const purchase of purchases) {
    const subscription = await subscriptionOrNullFromPurchase(purchase);
    const expiresMs = subscription && subscription.expiresAt ? new Date(subscription.expiresAt).getTime() : 0;
    const isActiveAndLatest = expiresMs > nowMs && expiresMs >= bestExpiresMs;
    if (isActiveAndLatest) {
      bestExpiresMs = expiresMs;
      bestSubscription = subscription;
    }
  }

  // 2. Nothing active → tell the app there was nothing to restore.
  if (!bestSubscription) throw codedError('No active subscription found to restore', 'not_found');
  return bestSubscription;
}

/**
 * Verify an App Store Server Notification V2 (renewal, cancel, refund, expiry).
 * @param {string} signedPayload - the body Apple POSTs to our notification URL
 * @returns {Promise<{ notificationType: string, subtype: string|null, originalTransactionId: string, subscription: object }>}
 */
async function verifyAppStoreServerNotification(signedPayload) {
  // 1. Check Apple's signature on the notification itself.
  let notification;
  try {
    notification = await verifierForToken(signedPayload).verifyAndDecodeNotification(signedPayload);
  } catch (error) {
    throw codedError(`Notification signature check failed: ${error.message || error}`, 'verification_failed');
  }

  // 2. The notification carries the latest signed transaction (and renewal info); verify both.
  const notificationData = notification.data || {};
  if (!notificationData.signedTransactionInfo) {
    throw codedError('Notification has no transaction', 'not_found');
  }
  const verifiedTransaction = await verifySignedTransaction(notificationData.signedTransactionInfo);
  const renewalInfo = await verifySignedRenewalInfo(notificationData.signedRenewalInfo);

  // 3. Same app/product checks as a purchase, then the up-to-date record.
  const transaction = normalizeAppleTransaction(verifiedTransaction);
  checkTransactionBelongsToUs(transaction);
  const autoRenewTurnedOff = Boolean(renewalInfo) && Number(renewalInfo.autoRenewStatus) === AUTO_RENEW_TURNED_OFF;
  const subscription = buildSubscriptionFromTransaction(transaction, new Date(), { autoRenewTurnedOff });

  return {
    notificationType: String(notification.notificationType || ''),
    subtype: notification.subtype ? String(notification.subtype) : null,
    originalTransactionId: transaction.originalTransactionId,
    subscription,
  };
}

// PLUMBING — skip unless debugging

async function subscriptionOrNullFromPurchase(purchase) {
  if (!purchase || !purchase.purchaseToken) return null;
  try {
    const { subscription } = await verifyApplePurchaseToken(purchase.purchaseToken);
    return subscription;
  } catch (ignoredError) {
    return null;
  }
}

module.exports = {
  EXPECTED_BUNDLE_ID,
  EXPECTED_PRODUCT_ID,
  EXPECTED_PRODUCT_IDS,
  verifyApplePurchaseToken,
  verifyAppleRestoredPurchases,
  verifyAppStoreServerNotification,
  buildSubscriptionFromTransaction,
  decodeJwsPayload,
};
