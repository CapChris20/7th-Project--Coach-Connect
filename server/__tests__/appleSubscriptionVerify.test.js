// Apple subscription verification: forged tokens must be rejected; verified transactions map to the right status.
const {
  verifyApplePurchaseToken,
  verifyAppleRestoredPurchases,
  verifyAppStoreServerNotification,
  buildSubscriptionFromTransaction,
} = require('../lib/appleSubscriptionVerify');

function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function forgedToken(payload) {
  const fakeHeader = base64UrlJson({ alg: 'ES256', x5c: ['AAAA', 'BBBB', 'CCCC'] });
  return `${fakeHeader}.${base64UrlJson(payload)}.${'x'.repeat(86)}`;
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const validLookingPayload = {
  bundleId: 'com.coachconnect',
  productId: 'com.coachconnect.year',
  transactionId: '2000000000000001',
  originalTransactionId: '2000000000000001',
  expiresDate: Date.now() + 365 * ONE_DAY_MS,
  environment: 'Production',
};

describe('verifyApplePurchaseToken', () => {
  it('rejects a forged production token even when the payload looks valid', async () => {
    await expect(verifyApplePurchaseToken(forgedToken(validLookingPayload))).rejects.toMatchObject({ code: 'verification_failed' });
  });

  it('rejects a forged sandbox token', async () => {
    const sandboxPayload = { ...validLookingPayload, environment: 'Sandbox' };
    await expect(verifyApplePurchaseToken(forgedToken(sandboxPayload))).rejects.toMatchObject({ code: 'verification_failed' });
  });

  it('rejects garbage and missing tokens as invalid', async () => {
    await expect(verifyApplePurchaseToken('not-a-jws')).rejects.toMatchObject({ code: 'verification_failed' });
    await expect(verifyApplePurchaseToken('')).rejects.toMatchObject({ code: 'invalid_token' });
  });
});

describe('verifyAppleRestoredPurchases', () => {
  it('finds nothing to restore when every token is forged', async () => {
    await expect(verifyAppleRestoredPurchases([{ purchaseToken: forgedToken(validLookingPayload) }])).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('verifyAppStoreServerNotification', () => {
  it('rejects a forged notification', async () => {
    const forgedNotification = forgedToken({ notificationType: 'DID_RENEW', data: { environment: 'Production' } });
    await expect(verifyAppStoreServerNotification(forgedNotification)).rejects.toMatchObject({ code: 'verification_failed' });
  });
});

describe('buildSubscriptionFromTransaction', () => {
  const now = new Date();
  const baseTransaction = {
    productId: 'com.coachconnect.month',
    transactionId: '2',
    originalTransactionId: '1',
    expiresDateMs: now.getTime() + ONE_DAY_MS,
    environment: 'Sandbox',
  };

  it('marks an introductory offer as a free trial with trialEndsAt', () => {
    const subscription = buildSubscriptionFromTransaction({ ...baseTransaction, offerType: 1 }, now);
    expect(subscription.status).toBe('free_trial');
    expect(subscription.trialEndsAt).toBe(subscription.expiresAt);
  });

  it('marks a paid, renewing transaction as active', () => {
    expect(buildSubscriptionFromTransaction(baseTransaction, now).status).toBe('active');
  });

  it('marks auto-renew turned off as cancelled but keeps the expiry', () => {
    const subscription = buildSubscriptionFromTransaction(baseTransaction, now, { autoRenewTurnedOff: true });
    expect(subscription.status).toBe('cancelled');
    expect(subscription.expiresAt).not.toBeNull();
    expect(subscription.nextBillingDate).toBeNull();
  });

  it('marks past expiry or a refund (revocation) as expired', () => {
    expect(buildSubscriptionFromTransaction({ ...baseTransaction, expiresDateMs: now.getTime() - 1000 }, now).status).toBe('expired');
    expect(buildSubscriptionFromTransaction({ ...baseTransaction, revocationDateMs: now.getTime() - 1000 }, now).status).toBe('expired');
  });
});
