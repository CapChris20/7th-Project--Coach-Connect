// Gate around the trainer app: trainers need Pro (free trial or paid) to use it.
// Flow: billing off / not iOS → skip → spinner while subscription loads → trial or paid → app;
//       never subscribed or expired → the plans paywall (Settings stays reachable on top).
// Used by TrainerMainScreen. Clients are never gated.

import React from 'react';
import { ActivityIndicator, Platform, View, StyleSheet, useColorScheme } from 'react-native';
import { useSubscription } from './ProPlanSetup';
import ProPlansPaywallScreen, { PAYWALL_VARIANT_EXPIRED, PAYWALL_VARIANT_LOCKED } from './ProPlansPaywall';
import { useTheme } from '../look-and-feel/lightDarkMode';
import { TRAINER_PLATFORM_SUBSCRIPTION_ENABLED } from './proPlanSwitches';
import { lightColors, darkColors } from '../look-and-feel/colorPalette';

// ===== NAMED CONSTANTS =====

// Manipulate here: must match the "expired" string ProPlanSetup writes into accessState.access
const ACCESS_EXPIRED = 'expired';
const IOS_PLATFORM = 'ios';
const LOADING_SPINNER_SIZE = 'large';

// ===== HELPER FUNCTIONS =====

/**
 * True when the app should not run the Pro gate at all.
 * @returns {boolean}
 */
function proBillingGateIsDisabled() {
  const subscriptionFeatureIsOff = !TRAINER_PLATFORM_SUBSCRIPTION_ENABLED;
  const deviceIsNotIos = Platform.OS !== IOS_PLATFORM;
  return subscriptionFeatureIsOff || deviceIsNotIos;
}

/**
 * True only for the Firestore access value that means "had Pro, lost it."
 * @param {{ access?: string }} accessState
 * @returns {boolean}
 */
function accessStateSaysProExpired(accessState) {
  return accessState.access === ACCESS_EXPIRED;
}

/**
 * Full-screen spinner while ProPlanSetup reads subscription state from Firestore.
 * @returns {JSX.Element}
 */
function ProGateLoadingSpinner() {
  // vocab: useColorScheme = OS light/dark; palette.nb* = Design Law ink/background tokens
  const colorScheme = useColorScheme();
  const isDarkMode = colorScheme === 'dark';
  const palette = isDarkMode ? darkColors : lightColors;

  return (
    <View style={[styles.loading, { backgroundColor: palette.nbBackground }]}>
      <ActivityIndicator size={LOADING_SPINNER_SIZE} color={palette.nbInk} />
    </View>
  );
}

// ===== MAIN FUNCTION =====

/**
 * Wraps the trainer experience. Trainers without an active trial or subscription see the paywall.
 * @param {object} props
 * @param {React.ReactNode} props.children
 * @param {Function} props.onOpenSettings
 * @param {Function} props.onOpenTerms
 * @param {Function} props.onOpenPrivacy
 * @returns {React.ReactNode}
 */
export default function ProAccessCheck({ children, onOpenSettings, onOpenTerms, onOpenPrivacy }) {
  // vocab: useSubscription = ProPlanSetup context (Firestore accessState + loading flag)
  const { firestoreLoading, accessState } = useSubscription();
  // vocab: useTheme = the app's own light/dark setting (appended after useSubscription; order kept)
  const { isDark: isDarkMode } = useTheme();

  // 1. Pro IAP is iOS-only; kill switch or Android/web skips this wrapper entirely.
  const billingGateIsOff = proBillingGateIsDisabled();
  if (billingGateIsOff) {
    return children;
  }

  // 2. Still reading the subscription doc — spinner so we do not flash the app then yank it.
  if (firestoreLoading) {
    return <ProGateLoadingSpinner />;
  }

  // 3. Trial or paid Pro → the trainer app.
  const trainerHasPro = Boolean(accessState && accessState.hasFullAccess);
  if (trainerHasPro) {
    return children;
  }

  // 4. Never subscribed or expired → the plans paywall. Account settings stays reachable
  //    (sign out, delete account) because Settings is its own screen above this one.
  const paywallVariant = accessStateSaysProExpired(accessState) ? PAYWALL_VARIANT_EXPIRED : PAYWALL_VARIANT_LOCKED;
  return <ProPlansPaywallScreen isDark={isDarkMode} variant={paywallVariant} onOpenSettings={onOpenSettings} />;
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
