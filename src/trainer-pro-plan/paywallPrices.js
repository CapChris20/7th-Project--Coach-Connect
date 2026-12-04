// paywallPrices — turns App Store products into the words the paywall shows.
// Flow: StoreKit product → billed price ("$589.00") + period ("year") + free-trial length ("3-day")
//       → small helpers for the monthly equivalent and the real saving between the two plans.
// Used by: ProPlansPaywall. Prices always come from the store; nothing here invents a number.

// ===== NAMED CONSTANTS =====

const MONTHS_PER_YEAR = 12;
const FREE_TRIAL_PAYMENT_MODE = 'free-trial';
const CENTS_PER_DOLLAR = 100;

// Manipulate here: how a trial period unit reads in "3-day free trial".
const TRIAL_UNIT_WORDS = { day: 'day', week: 'week', month: 'month', year: 'year' };

// ===== HELPER FUNCTIONS =====

/**
 * Round a money amount DOWN to cents, so we never overstate a saving or understate a price.
 * @param {number} amount
 * @returns {number}
 */
function roundDownToCents(amount) {
  return Math.floor(amount * CENTS_PER_DOLLAR) / CENTS_PER_DOLLAR;
}

/**
 * Format money in the product's own currency and the phone's locale ("$49.08", "CA$65.40").
 * @param {number} amount
 * @param {string} currencyCode
 * @returns {string|null}
 */
function formatMoney(amount, currencyCode) {
  try {
    // vocab: Intl.NumberFormat = built-in money formatter (handles $, CA$, decimal commas)
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currencyCode }).format(amount);
  } catch (formatError) {
    return null;
  }
}

/**
 * The introductory offer on a product, only when it is a free trial.
 * @param {object|null|undefined} product
 * @returns {object|null}
 */
function freeTrialOfferOnProduct(product) {
  const subscriptionInfo = product && product.subscriptionInfoIOS;
  const introductoryOffer = subscriptionInfo && subscriptionInfo.introductoryOffer;
  if (!introductoryOffer) return null;
  if (introductoryOffer.paymentMode !== FREE_TRIAL_PAYMENT_MODE) return null;
  return introductoryOffer;
}

// ===== MAIN FUNCTIONS =====

/**
 * The price exactly as the App Store shows it, e.g. "$589.00". Null until the store answers.
 * @param {object|null|undefined} product
 * @returns {string|null}
 */
export function billedPriceText(product) {
  if (!product || !product.displayPrice) return null;
  return String(product.displayPrice);
}

/**
 * Free-trial length from the store, e.g. "3-day". Null when the product has no free trial.
 * @param {object|null|undefined} product
 * @returns {string|null}
 */
export function freeTrialLengthText(product) {
  const trialOffer = freeTrialOfferOnProduct(product);
  if (!trialOffer || !trialOffer.period) return null;
  const totalUnits = Number(trialOffer.period.value || 1) * Number(trialOffer.periodCount || 1);
  const unitWord = TRIAL_UNIT_WORDS[trialOffer.period.unit];
  if (!unitWord) return null;
  return `${totalUnits}-${unitWord}`;
}

/**
 * What the yearly price works out to per month, e.g. "$49.08". Shown small, never as the headline.
 * @param {object|null|undefined} yearlyProduct
 * @returns {string|null}
 */
export function monthlyEquivalentText(yearlyProduct) {
  const yearlyAmount = yearlyProduct ? Number(yearlyProduct.price) : NaN;
  const currencyCode = yearlyProduct ? yearlyProduct.currency : null;
  if (!Number.isFinite(yearlyAmount) || !currencyCode) return null;
  return formatMoney(roundDownToCents(yearlyAmount / MONTHS_PER_YEAR), currencyCode);
}

/**
 * Real saving of yearly vs 12 months of monthly, rounded down (e.g. 18). Null if prices are missing.
 * @param {object|null|undefined} monthlyProduct
 * @param {object|null|undefined} yearlyProduct
 * @returns {number|null}
 */
export function yearlySavingsPercent(monthlyProduct, yearlyProduct) {
  const monthlyAmount = monthlyProduct ? Number(monthlyProduct.price) : NaN;
  const yearlyAmount = yearlyProduct ? Number(yearlyProduct.price) : NaN;
  const pricesAreUsable = Number.isFinite(monthlyAmount) && Number.isFinite(yearlyAmount) && monthlyAmount > 0;
  if (!pricesAreUsable) return null;
  const sameCurrency = monthlyProduct.currency === yearlyProduct.currency;
  if (!sameCurrency) return null;
  const savedShare = 1 - yearlyAmount / (monthlyAmount * MONTHS_PER_YEAR);
  const savedPercent = Math.floor(savedShare * CENTS_PER_DOLLAR);
  if (savedPercent <= 0) return null;
  return savedPercent;
}

/**
 * The subscription group id both plans share (needed to ask Apple about trial eligibility).
 * @param {Record<string, object>} storeProductsById
 * @returns {string|null}
 */
export function subscriptionGroupIdFromProducts(storeProductsById) {
  const products = Object.values(storeProductsById || {});
  for (const product of products) {
    const subscriptionInfo = product && product.subscriptionInfoIOS;
    if (subscriptionInfo && subscriptionInfo.subscriptionGroupId) return String(subscriptionInfo.subscriptionGroupId);
  }
  return null;
}
