// Recalculates a trainer's star rating from the saved client reviews.
// Flow: read reviews where trainerId == id → average the 1–5 stars → write rating + reviewCount
// onto trainers/{id} (marketplace card) and users/{id} (trainer's own profile), if they exist.
// Used by: POST /api/trainers/:id/refresh-rating. Clients cannot write trainer docs (rules).

const REVIEWS_COLLECTION = 'reviews';
const MIN_STARS = 1;
const MAX_STARS = 5;

/**
 * Average of valid star values, rounded to one decimal. No reviews → rating null.
 * @param {unknown[]} starValues
 * @returns {{ rating: number|null, reviewCount: number }}
 */
function summarizeRatings(starValues) {
  const validStars = (starValues || [])
    .map(Number)
    .filter((stars) => Number.isFinite(stars) && stars >= MIN_STARS && stars <= MAX_STARS);
  if (!validStars.length) return { rating: null, reviewCount: 0 };
  const total = validStars.reduce((sum, stars) => sum + stars, 0);
  return {
    rating: Math.round((total / validStars.length) * 10) / 10,
    reviewCount: validStars.length,
  };
}

/**
 * @param {FirebaseFirestore.Firestore} db
 * @param {string} trainerId
 * @returns {Promise<{ rating: number|null, reviewCount: number }>}
 */
async function refreshTrainerRating(db, trainerId) {
  const reviewsSnap = await db.collection(REVIEWS_COLLECTION).where('trainerId', '==', trainerId).get();
  const summary = summarizeRatings(reviewsSnap.docs.map((reviewDoc) => reviewDoc.data()?.rating));

  // Only update docs that exist, so an unknown id never creates an empty listing.
  const listingRef = db.collection('trainers').doc(trainerId);
  const userRef = db.collection('users').doc(trainerId);
  const [listingSnap, userSnap] = await db.getAll(listingRef, userRef);
  const batch = db.batch();
  if (listingSnap.exists) batch.update(listingRef, summary);
  if (userSnap.exists) batch.update(userRef, summary);
  await batch.commit();
  return summary;
}

module.exports = { summarizeRatings, refreshTrainerRating };
