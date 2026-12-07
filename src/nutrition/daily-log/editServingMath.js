// Pure math helper for editing a logged food's serving amount in grams.
// Used by DailyLogContent when saving edits from EditServingPopup.

const DEFAULT_SERVING_GRAMS = 100;
const MACRO_ROUND_TENTHS = 10;
const MAX_EDIT_RATIO = 10;
const MIN_EDIT_RATIO = 0.01;

function roundTenths(value) {
  const numeric = Number(value);
  const safe = Number.isFinite(numeric) ? numeric : 0;
  return Math.round(safe * MACRO_ROUND_TENTHS) / MACRO_ROUND_TENTHS;
}

/**
 * Compute the Firestore patch for an edited grams amount + serving quantity.
 * @param {object} editingLog
 * @param {number} gramsEntered
 * @param {number|null} typedQuantity
 * @returns {object}
 */
export function computeEditedFoodPatch(editingLog, gramsEntered, typedQuantity) {
  const currentGrams = Number(editingLog.serving_grams) || DEFAULT_SERVING_GRAMS;
  const typedQuantityIsValid =
    typedQuantity != null && !Number.isNaN(typedQuantity) && typedQuantity > 0;
  let finalQuantity = Number(editingLog.serving_size) || 1;
  if (typedQuantityIsValid) {
    finalQuantity = typedQuantity;
  }

  const newAmountGrams = Math.round(gramsEntered * MACRO_ROUND_TENTHS) / MACRO_ROUND_TENTHS;
  const rawRatio = newAmountGrams / currentGrams;
  const ratio = Math.min(MAX_EDIT_RATIO, Math.max(MIN_EDIT_RATIO, rawRatio));

  return {
    serving_grams: newAmountGrams,
    serving_size: roundTenths(finalQuantity),
    calories: roundTenths((Number(editingLog.calories) || 0) * ratio),
    protein: roundTenths((Number(editingLog.protein) || 0) * ratio),
    carbs: roundTenths((Number(editingLog.carbs) || 0) * ratio),
    fat: roundTenths((Number(editingLog.fat) || 0) * ratio),
    fiber: roundTenths((Number(editingLog.fiber) || 0) * ratio),
    sugar: roundTenths((Number(editingLog.sugar) || 0) * ratio),
    sodium: roundTenths((Number(editingLog.sodium) || 0) * ratio),
  };
}

