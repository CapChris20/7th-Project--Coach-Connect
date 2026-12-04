// Paywall price helpers: billed price, trial length, monthly equivalent, and honest savings.
import {
  billedPriceText,
  freeTrialLengthText,
  monthlyEquivalentText,
  yearlySavingsPercent,
  subscriptionGroupIdFromProducts,
} from '../../src/trainer-pro-plan/paywallPrices';

const threeDayTrial = { paymentMode: 'free-trial', period: { unit: 'day', value: 3 }, periodCount: 1 };
const yearlyProduct = {
  id: 'com.coachconnect.year',
  displayPrice: '$589.00',
  price: 589,
  currency: 'USD',
  subscriptionInfoIOS: { subscriptionGroupId: '21500000', introductoryOffer: threeDayTrial, subscriptionPeriod: { unit: 'year', value: 1 } },
};
const monthlyProduct = {
  id: 'com.coachconnect.month',
  displayPrice: '$59.99',
  price: 59.99,
  currency: 'USD',
  subscriptionInfoIOS: { subscriptionGroupId: '21500000', introductoryOffer: threeDayTrial, subscriptionPeriod: { unit: 'month', value: 1 } },
};

describe('paywallPrices', () => {
  it('uses the store display price as the billed amount', () => {
    expect(billedPriceText(yearlyProduct)).toBe('$589.00');
    expect(billedPriceText(null)).toBeNull();
  });

  it('reads the free-trial length from the store offer', () => {
    expect(freeTrialLengthText(yearlyProduct)).toBe('3-day');
    const paidIntro = { ...yearlyProduct, subscriptionInfoIOS: { ...yearlyProduct.subscriptionInfoIOS, introductoryOffer: { ...threeDayTrial, paymentMode: 'pay-up-front' } } };
    expect(freeTrialLengthText(paidIntro)).toBeNull();
  });

  it('rounds the monthly equivalent down to cents ($589 / 12 = $49.08)', () => {
    expect(monthlyEquivalentText(yearlyProduct)).toMatch(/49\.08/);
  });

  it('computes the real saving, rounded down (18%, not 20%)', () => {
    expect(yearlySavingsPercent(monthlyProduct, yearlyProduct)).toBe(18);
    expect(yearlySavingsPercent(monthlyProduct, { ...yearlyProduct, currency: 'CAD' })).toBeNull();
  });

  it('finds the shared subscription group id', () => {
    expect(subscriptionGroupIdFromProducts({ a: monthlyProduct })).toBe('21500000');
    expect(subscriptionGroupIdFromProducts({})).toBeNull();
  });
});
