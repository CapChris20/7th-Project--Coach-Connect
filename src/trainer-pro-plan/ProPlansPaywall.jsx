// ProPlansPaywall — the one trainer Pro paywall: yearly + monthly plans with live App Store prices.
// Flow: read products from useSubscription → ask Apple about free-trial eligibility → trainer picks a plan
//       → Start trial / Subscribe (StoreKit sheet) → Restore, Terms of Use, Privacy, Manage subscription.
// Rules it follows (App Store Review 3.1.2):
//   - the billed amount ("$589.00 / year") is the biggest price on screen; the per-month figure is small
//   - the free trial is only mentioned when Apple says this Apple ID is eligible
//   - trial length, price after the trial, and auto-renew terms sit right above the button
// Used by: TrainerProOfferStep (onboarding, embedded) and ProAccessCheck (full-screen lock).

import React, { useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useSubscription } from './ProPlanSetup';
import useTrialEligibility from './useTrialEligibility';
import {
  billedPriceText,
  freeTrialLengthText,
  monthlyEquivalentText,
  yearlySavingsPercent,
} from './paywallPrices';
import {
  APPLE_MANAGE_SUBSCRIPTIONS_URL,
  TRAINER_PLATFORM_SUBSCRIPTION_ENABLED,
  TRAINER_PRO_ANNUAL_PRODUCT_ID,
  TRAINER_PRO_MONTHLY_PRODUCT_ID,
  TRAINER_SUBSCRIPTION_TITLE,
} from './proPlanSwitches';
import { getPrivacyPolicyUrl, getSupportEmail } from '../settings/supportContact';
import { lightColors, darkColors, nb } from '../look-and-feel/colorPalette';
import NbButton from '../look-and-feel/NbButton';
import HardShadow from '../look-and-feel/HardShadow';

// ===== NAMED CONSTANTS =====

export const PAYWALL_VARIANT_ONBOARDING = 'onboarding';
export const PAYWALL_VARIANT_LOCKED = 'locked';
export const PAYWALL_VARIANT_EXPIRED = 'expired';

// Apple's standard license agreement — the Terms of Use for subscriptions sold through the App Store.
const TERMS_OF_USE_URL = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';
const IOS_PLATFORM = 'ios';
const PERIOD_YEAR = 'year';
const PERIOD_MONTH = 'month';

// Manipulate here: headline per situation.
const HEADLINE_BY_VARIANT = {
  [PAYWALL_VARIANT_ONBOARDING]: 'Run your whole coaching business in one app',
  [PAYWALL_VARIANT_LOCKED]: 'Choose a plan to start coaching',
  [PAYWALL_VARIANT_EXPIRED]: 'Your Pro plan has ended',
};

// Manipulate here: benefit rows (only features that ship in the app).
const PRO_BENEFIT_ROWS = [
  { title: 'Unlimited clients', detail: 'One flat price, no per-client fees' },
  { title: 'Get found in the marketplace', detail: 'Clients looking for a trainer can find and book you' },
  { title: 'Plans, nutrition and check-ins', detail: 'Workout builder, AI plan drafts, food logs, weekly reports' },
  { title: 'Messaging, booking and payments', detail: 'Chat, schedule sessions and get paid in one place' },
];

// Only for builds without App Store billing (local / preview): clearly labeled, never used in production.
const PREVIEW_BUILD_PRODUCTS = {
  [TRAINER_PRO_ANNUAL_PRODUCT_ID]: buildPreviewProduct(TRAINER_PRO_ANNUAL_PRODUCT_ID, '$589.00', 589, PERIOD_YEAR),
  [TRAINER_PRO_MONTHLY_PRODUCT_ID]: buildPreviewProduct(TRAINER_PRO_MONTHLY_PRODUCT_ID, '$59.99', 59.99, PERIOD_MONTH),
};

// ===== HELPER FUNCTIONS =====

/**
 * Billing period word for a product ("year" / "month"), from the store when it says so.
 * @param {object|null} product
 * @param {string} productId
 * @returns {string}
 */
function periodWordFor(product, productId) {
  const storeUnit = product && product.subscriptionInfoIOS && product.subscriptionInfoIOS.subscriptionPeriod
    ? product.subscriptionInfoIOS.subscriptionPeriod.unit
    : null;
  if (storeUnit === PERIOD_YEAR || storeUnit === PERIOD_MONTH) return storeUnit;
  if (productId === TRAINER_PRO_ANNUAL_PRODUCT_ID) return PERIOD_YEAR;
  return PERIOD_MONTH;
}

/**
 * Everything the screen says about one plan, all from the store product.
 * @param {object|null} product
 * @param {string} productId
 * @returns {{ productId: string, price: string|null, period: string, trialLength: string|null }}
 */
function describePlan(product, productId) {
  return {
    productId,
    price: billedPriceText(product),
    period: periodWordFor(product, productId),
    trialLength: freeTrialLengthText(product),
  };
}

/**
 * Auto-renewal disclosure for the selected plan, shown right above the button.
 * @param {{ price: string, period: string, trialLength: string|null }} plan
 * @param {boolean} showTrial
 * @returns {string}
 */
function buildRenewalTerms(plan, showTrial) {
  const renewalSentence = `${TRAINER_SUBSCRIPTION_TITLE} renews automatically every ${plan.period} at ${plan.price} until you cancel.`;
  let chargeSentence = 'Payment is charged to your Apple ID when you confirm the purchase.';
  if (showTrial) {
    chargeSentence = `After your ${plan.trialLength} free trial, ${plan.price} is charged to your Apple ID unless you cancel at least 24 hours before the trial ends.`;
  }
  const cancelSentence =
    'It renews unless auto-renew is turned off at least 24 hours before the end of the current period, and your account is charged for renewal within 24 hours before the period ends. Manage or cancel anytime in Settings → your name → Subscriptions.';
  return `${renewalSentence} ${chargeSentence} ${cancelSentence}`;
}

/**
 * Short line under the plans: "3-day free trial, then $589.00/year." or "$589.00/year, renews automatically."
 * @param {{ price: string, period: string, trialLength: string|null }} plan
 * @param {boolean} showTrial
 * @returns {string}
 */
function buildPriceSummary(plan, showTrial) {
  if (showTrial) return `${plan.trialLength} free trial, then ${plan.price}/${plan.period}.`;
  return `${plan.price}/${plan.period}, renews automatically.`;
}

/**
 * Primary button label.
 * @param {{ trialLength: string|null }} plan
 * @param {boolean} showTrial
 * @returns {string}
 */
function buildPrimaryLabel(plan, showTrial) {
  if (showTrial) return `Start ${plan.trialLength} free trial`;
  return 'Subscribe';
}

function openWebPage(url) {
  // vocab: Linking.openURL = hand an https:// or mailto: link to the phone
  Linking.openURL(url).catch(() => {});
}

/** One benefit row with a check. */
function BenefitRow({ row, palette, isFirst }) {
  const rowStyle = [styles.benefitRow, !isFirst && { borderTopWidth: nb.borderWidth, borderTopColor: palette.nbBorder }];
  return (
    <View style={rowStyle}>
      <View style={[styles.benefitCheck, { backgroundColor: palette.nbInk, borderColor: palette.nbBorder }]}>
        <Ionicons name="checkmark" size={14} color={palette.nbSurface} />
      </View>
      <View style={styles.benefitTextColumn}>
        <Text style={[styles.benefitTitle, { color: palette.nbInk }]}>{row.title}</Text>
        <Text style={[styles.benefitDetail, { color: palette.nbMuted }]}>{row.detail}</Text>
      </View>
    </View>
  );
}

/**
 * One selectable plan card. The billed price is the big number; any monthly figure is the small line.
 * @param {object} props
 */
function PlanOption({ title, plan, smallLine, badge, isSelected, palette, onSelect }) {
  const borderColor = isSelected ? palette.nbInk : palette.nbSoft;
  const radioIcon = isSelected ? 'radio-button-on' : 'radio-button-off';
  const cardStyle = [styles.planCard, { backgroundColor: palette.nbSurface, borderColor }];
  return (
    <TouchableOpacity
      activeOpacity={0.85}
      onPress={onSelect}
      accessibilityRole="radio"
      accessibilityState={{ selected: isSelected }}
      accessibilityLabel={`${title}, ${plan.price} per ${plan.period}`}
    >
      <HardShadow offset={isSelected ? nb.shadowOffsetCard : 0} radius={14}>
        <View style={cardStyle}>
          <View style={styles.planHeaderRow}>
            <Ionicons name={radioIcon} size={22} color={palette.nbInk} />
            <Text style={[styles.planTitle, { color: palette.nbInk }]}>{title}</Text>
            {badge ? (
              <View style={[styles.planBadge, { backgroundColor: palette.nbInk }]}>
                <Text style={[styles.planBadgeText, { color: palette.nbSurface }]}>{badge}</Text>
              </View>
            ) : null}
          </View>
          <Text style={[styles.planPrice, { color: palette.nbInk }]}>
            {plan.price}
            <Text style={[styles.planPeriod, { color: palette.nbMuted }]}> / {plan.period}</Text>
          </Text>
          {smallLine ? <Text style={[styles.planSmallLine, { color: palette.nbMuted }]}>{smallLine}</Text> : null}
        </View>
      </HardShadow>
    </TouchableOpacity>
  );
}

/** Row of small underlined links under the legal text. */
function LegalLinks({ palette }) {
  const linkStyle = [styles.legalLink, { color: palette.nbInk }];
  return (
    <View style={styles.legalLinksRow}>
      <TouchableOpacity onPress={() => openWebPage(TERMS_OF_USE_URL)} accessibilityRole="link">
        <Text style={linkStyle}>Terms of Use</Text>
      </TouchableOpacity>
      <TouchableOpacity onPress={() => openWebPage(getPrivacyPolicyUrl())} accessibilityRole="link">
        <Text style={linkStyle}>Privacy Policy</Text>
      </TouchableOpacity>
      {Platform.OS === IOS_PLATFORM ? (
        <TouchableOpacity onPress={() => openWebPage(APPLE_MANAGE_SUBSCRIPTIONS_URL)} accessibilityRole="link">
          <Text style={linkStyle}>Manage subscription</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

/** Spinner or retry while the App Store prices load. */
function PricesNotReady({ palette, loadFailed, onRetry }) {
  if (loadFailed) {
    return (
      <View style={[styles.noticeBox, { borderColor: palette.nbBorder, backgroundColor: palette.nbSurface }]}>
        <Text style={[styles.noticeText, { color: palette.nbInk }]}>
          Couldn't load prices from the App Store. Check your connection and try again.
        </Text>
        <NbButton variant="plain" onPress={onRetry}>Try again</NbButton>
      </View>
    );
  }
  return (
    <View style={styles.loadingRow}>
      <ActivityIndicator color={palette.nbInk} />
      <Text style={[styles.noticeText, { color: palette.nbMuted }]}>Loading prices from the App Store…</Text>
    </View>
  );
}

// ===== MAIN FUNCTIONS =====

/**
 * Paywall content without its own scroll view (onboarding already scrolls).
 * @param {{ isDark: boolean, variant?: string, onSkip?: Function, onOpenSettings?: Function }} props
 */
export function ProPlansPaywallContent({ isDark, variant = PAYWALL_VARIANT_ONBOARDING, onSkip, onOpenSettings }) {
  // Hook order: useState → useSubscription → useTrialEligibility.
  const [selectedProductId, setSelectedProductId] = useState(TRAINER_PRO_ANNUAL_PRODUCT_ID);
  const subscription = useSubscription();
  const liveBilling = TRAINER_PLATFORM_SUBSCRIPTION_ENABLED;
  const storeProducts = liveBilling ? subscription.storeProducts || {} : PREVIEW_BUILD_PRODUCTS;
  const trialEligibilityFromApple = useTrialEligibility(storeProducts);
  const palette = isDark ? darkColors : lightColors;

  // 1. Describe both plans from the store products.
  const yearlyProduct = storeProducts[TRAINER_PRO_ANNUAL_PRODUCT_ID] || null;
  const monthlyProduct = storeProducts[TRAINER_PRO_MONTHLY_PRODUCT_ID] || null;
  const yearlyPlan = describePlan(yearlyProduct, TRAINER_PRO_ANNUAL_PRODUCT_ID);
  const monthlyPlan = describePlan(monthlyProduct, TRAINER_PRO_MONTHLY_PRODUCT_ID);
  const bothPricesLoaded = Boolean(yearlyPlan.price && monthlyPlan.price);
  const pricesFailedToLoad = liveBilling && subscription.productsAttempted && !bothPricesLoaded;

  // 2. Small print for the yearly card: per-month figure and the real saving (never the headline).
  const savingsPercent = yearlySavingsPercent(monthlyProduct, yearlyProduct);
  const monthlyEquivalent = monthlyEquivalentText(yearlyProduct);
  let yearlySmallLine = null;
  if (monthlyEquivalent) yearlySmallLine = `About ${monthlyEquivalent} a month`;
  if (monthlyEquivalent && savingsPercent) yearlySmallLine = `About ${monthlyEquivalent} a month · save ${savingsPercent}%`;
  const yearlyBadge = savingsPercent ? 'Best value' : null;

  // 3. Free trial only when Apple says yes (preview builds assume a new subscriber).
  const selectedPlan = selectedProductId === TRAINER_PRO_MONTHLY_PRODUCT_ID ? monthlyPlan : yearlyPlan;
  const appleSaysEligible = liveBilling ? trialEligibilityFromApple === true : true;
  const showTrial = appleSaysEligible && Boolean(selectedPlan.trialLength);

  // 4. Buttons.
  const isBusy = Boolean(subscription.actionLoading);
  const handlePurchase = async () => {
    if (subscription.clearError) subscription.clearError();
    await subscription.startFreeTrial(selectedProductId);
  };
  const handleRestore = () => subscription.restorePurchases();
  const handleRetryPrices = () => subscription.refreshProducts && subscription.refreshProducts();
  const handleContactSupport = () => openWebPage(`mailto:${getSupportEmail()}?subject=Coach%20Connect%20Pro`);

  const headline = HEADLINE_BY_VARIANT[variant] || HEADLINE_BY_VARIANT[PAYWALL_VARIANT_ONBOARDING];
  const showSkip = variant === PAYWALL_VARIANT_ONBOARDING && typeof onSkip === 'function';
  const showSettingsLink = variant !== PAYWALL_VARIANT_ONBOARDING && typeof onOpenSettings === 'function';
  const lastErrorMessage = subscription.lastError && !pricesFailedToLoad ? subscription.lastError.message : null;

  return (
    <View style={styles.content}>
      <Text style={[styles.kicker, { color: palette.nbMuted }]}>{TRAINER_SUBSCRIPTION_TITLE.toUpperCase()}</Text>
      <Text style={[styles.headline, { color: palette.nbInk }]}>{headline}</Text>
      {!liveBilling ? (
        <Text style={[styles.previewNote, { color: palette.nbMuted }]}>Preview build: App Store billing is off.</Text>
      ) : null}

      <HardShadow offset={nb.shadowOffsetCard} radius={14}>
        <View style={[styles.benefitCard, { backgroundColor: palette.nbSurface, borderColor: palette.nbBorder }]}>
          {PRO_BENEFIT_ROWS.map((row, rowIndex) => (
            <BenefitRow key={row.title} row={row} palette={palette} isFirst={rowIndex === 0} />
          ))}
        </View>
      </HardShadow>

      {bothPricesLoaded ? (
        <View style={styles.planList} accessibilityRole="radiogroup">
          <PlanOption
            title="Yearly"
            plan={yearlyPlan}
            smallLine={yearlySmallLine}
            badge={yearlyBadge}
            isSelected={selectedProductId === TRAINER_PRO_ANNUAL_PRODUCT_ID}
            palette={palette}
            onSelect={() => setSelectedProductId(TRAINER_PRO_ANNUAL_PRODUCT_ID)}
          />
          <PlanOption
            title="Monthly"
            plan={monthlyPlan}
            smallLine={null}
            badge={null}
            isSelected={selectedProductId === TRAINER_PRO_MONTHLY_PRODUCT_ID}
            palette={palette}
            onSelect={() => setSelectedProductId(TRAINER_PRO_MONTHLY_PRODUCT_ID)}
          />
          <Text style={[styles.priceSummary, { color: palette.nbInk }]}>{buildPriceSummary(selectedPlan, showTrial)}</Text>
        </View>
      ) : (
        <PricesNotReady palette={palette} loadFailed={pricesFailedToLoad} onRetry={handleRetryPrices} />
      )}

      {lastErrorMessage ? (
        <View style={[styles.noticeBox, { borderColor: palette.nbBorder, backgroundColor: palette.nbSurface }]}>
          <Text style={[styles.noticeText, { color: palette.nbInk }]}>{lastErrorMessage}</Text>
        </View>
      ) : null}

      {bothPricesLoaded ? (
        <Text style={[styles.legalText, { color: palette.nbMuted }]}>{buildRenewalTerms(selectedPlan, showTrial)}</Text>
      ) : null}

      <View style={styles.buttonColumn}>
        {isBusy ? (
          <View style={styles.busyButton}>
            <ActivityIndicator color={palette.nbInk} />
          </View>
        ) : (
          <NbButton variant="brand" onPress={handlePurchase} disabled={!bothPricesLoaded} style={styles.fullWidth}>
            {buildPrimaryLabel(selectedPlan, showTrial)}
          </NbButton>
        )}
        <NbButton variant="plain" onPress={handleRestore} disabled={isBusy} style={styles.fullWidth}>
          Restore Purchases
        </NbButton>
      </View>

      <LegalLinks palette={palette} />

      <View style={styles.secondaryLinksRow}>
        {showSkip ? (
          <TouchableOpacity onPress={onSkip} disabled={isBusy} accessibilityRole="button">
            <Text style={[styles.secondaryLink, { color: palette.nbMuted }]}>Decide later</Text>
          </TouchableOpacity>
        ) : null}
        {showSettingsLink ? (
          <TouchableOpacity onPress={onOpenSettings} accessibilityRole="button">
            <Text style={[styles.secondaryLink, { color: palette.nbMuted }]}>Account settings</Text>
          </TouchableOpacity>
        ) : null}
        {variant !== PAYWALL_VARIANT_ONBOARDING ? (
          <TouchableOpacity onPress={handleContactSupport} accessibilityRole="button">
            <Text style={[styles.secondaryLink, { color: palette.nbMuted }]}>Contact support</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Full-screen version (safe area + scroll) for the trainer lock screen.
 * @param {{ isDark: boolean, variant?: string, onOpenSettings?: Function }} props
 */
export default function ProPlansPaywallScreen({ isDark, variant = PAYWALL_VARIANT_LOCKED, onOpenSettings }) {
  const palette = isDark ? darkColors : lightColors;
  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: palette.nbBackground }]} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.screenScroll} showsVerticalScrollIndicator={false}>
        <ProPlansPaywallContent isDark={isDark} variant={variant} onOpenSettings={onOpenSettings} />
      </ScrollView>
    </SafeAreaView>
  );
}

// PLUMBING — skip unless debugging

function buildPreviewProduct(productId, displayPrice, price, periodUnit) {
  return {
    id: productId,
    displayPrice,
    price,
    currency: 'USD',
    subscriptionInfoIOS: {
      subscriptionGroupId: null,
      subscriptionPeriod: { unit: periodUnit, value: 1 },
      introductoryOffer: { paymentMode: 'free-trial', period: { unit: 'day', value: 3 }, periodCount: 1 },
    },
  };
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  screenScroll: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 32 },
  content: { gap: 16, paddingBottom: 8 },
  kicker: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 12, letterSpacing: 1.2 },
  headline: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 26, lineHeight: 31, letterSpacing: -0.4 },
  previewNote: { fontFamily: 'Inter_500Medium', fontSize: 12 },
  benefitCard: { borderWidth: nb.borderWidth, borderRadius: 14, paddingHorizontal: 14 },
  benefitRow: { flexDirection: 'row', gap: 12, paddingVertical: 12 },
  benefitCheck: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: nb.borderWidth,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  benefitTextColumn: { flex: 1 },
  benefitTitle: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 15 },
  benefitDetail: { fontFamily: 'Inter_400Regular', fontSize: 13, marginTop: 2, lineHeight: 18 },
  planList: { gap: 12 },
  planCard: { borderWidth: nb.borderWidth, borderRadius: 14, padding: 14, gap: 4 },
  planHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  planTitle: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 16, flex: 1 },
  planBadge: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  planBadgeText: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 11, letterSpacing: 0.6 },
  planPrice: { fontFamily: 'SpaceGrotesk_700Bold', fontSize: 30, letterSpacing: -0.6, marginTop: 4 },
  planPeriod: { fontFamily: 'Inter_500Medium', fontSize: 16, letterSpacing: 0 },
  planSmallLine: { fontFamily: 'Inter_400Regular', fontSize: 13 },
  priceSummary: { fontFamily: 'Inter_600SemiBold', fontSize: 15, textAlign: 'center', marginTop: 2 },
  legalText: { fontFamily: 'Inter_400Regular', fontSize: 11.5, lineHeight: 17, textAlign: 'center' },
  buttonColumn: { gap: 10 },
  busyButton: { height: nb.minTouchTarget, alignItems: 'center', justifyContent: 'center' },
  fullWidth: { width: '100%' },
  legalLinksRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 14 },
  legalLink: { fontFamily: 'Inter_600SemiBold', fontSize: 12.5, textDecorationLine: 'underline' },
  secondaryLinksRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 18, marginTop: 2 },
  secondaryLink: { fontFamily: 'Inter_600SemiBold', fontSize: 13.5, paddingVertical: 6 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingVertical: 18 },
  noticeBox: { borderWidth: nb.borderWidth, borderRadius: 12, padding: 14, gap: 10 },
  noticeText: { fontFamily: 'Inter_500Medium', fontSize: 14, lineHeight: 20 },
});
