// useTrialEligibility — asks Apple whether this Apple ID can still get the free trial.
// Flow: find the subscription group id on the loaded products → isEligibleForIntroOfferIOS(groupId)
//       → true / false. Stays null (unknown) until Apple answers, and the paywall only mentions
//       the free trial when the answer is true.
// Used by: ProPlansPaywall.

import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { isEligibleForIntroOfferIOS } from 'expo-iap';
import { subscriptionGroupIdFromProducts } from './paywallPrices';

// ===== NAMED CONSTANTS =====

const IOS_PLATFORM = 'ios';

// ===== MAIN FUNCTION =====

/**
 * @param {Record<string, object>} storeProductsById - products keyed by product id (from useSubscription)
 * @returns {boolean|null} true = eligible, false = not eligible, null = not known yet
 */
export default function useTrialEligibility(storeProductsById) {
  const [isEligibleForTrial, setIsEligibleForTrial] = useState(null);
  const subscriptionGroupId = subscriptionGroupIdFromProducts(storeProductsById);

  useEffect(() => {
    // 1. Only iOS can answer, and only once we know the group id.
    const canAskApple = Platform.OS === IOS_PLATFORM && Boolean(subscriptionGroupId);
    if (!canAskApple) return undefined;

    // 2. Ask; if the question itself fails, treat it as "not eligible" (never promise a trial we can't give).
    let screenStillShowing = true;
    isEligibleForIntroOfferIOS(subscriptionGroupId)
      .then((answer) => {
        if (screenStillShowing) setIsEligibleForTrial(answer === true);
      })
      .catch(() => {
        if (screenStillShowing) setIsEligibleForTrial(false);
      });

    // 3. Ignore a late answer if the paywall closed first.
    return () => {
      screenStillShowing = false;
    };
  }, [subscriptionGroupId]);

  return isEligibleForTrial;
}
