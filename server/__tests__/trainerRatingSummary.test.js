const { summarizeRatings, refreshTrainerRating } = require('../lib/trainerRatingSummary');

describe('summarizeRatings', () => {
  test('no reviews gives no rating', () => {
    expect(summarizeRatings([])).toEqual({ rating: null, reviewCount: 0 });
  });

  test('averages to one decimal and ignores invalid stars', () => {
    expect(summarizeRatings([5, 4, 4, 0, 9, 'x', null])).toEqual({ rating: 4.3, reviewCount: 3 });
  });
});

describe('refreshTrainerRating', () => {
  function fakeDb({ stars, listingExists, userExists }) {
    const updates = [];
    const refFor = (collection, id) => ({ path: `${collection}/${id}` });
    return {
      updates,
      collection: (name) => ({
        doc: (id) => refFor(name, id),
        where: () => ({
          get: async () => ({ docs: stars.map((rating) => ({ data: () => ({ rating }) })) }),
        }),
      }),
      getAll: async (listingRef, userRef) => [
        { ref: listingRef, exists: listingExists },
        { ref: userRef, exists: userExists },
      ],
      batch: () => ({
        update: (ref, data) => updates.push({ path: ref.path, data }),
        commit: async () => {},
      }),
    };
  }

  test('writes the average to the listing and the trainer profile', async () => {
    const db = fakeDb({ stars: [5, 3], listingExists: true, userExists: true });
    const summary = await refreshTrainerRating(db, 'trainer1');
    expect(summary).toEqual({ rating: 4, reviewCount: 2 });
    expect(db.updates.map((u) => u.path)).toEqual(['trainers/trainer1', 'users/trainer1']);
  });

  test('never creates a listing for an unknown id', async () => {
    const db = fakeDb({ stars: [], listingExists: false, userExists: false });
    await refreshTrainerRating(db, 'nobody');
    expect(db.updates).toEqual([]);
  });
});
