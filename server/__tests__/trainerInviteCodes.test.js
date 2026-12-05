const {
  normalizeInviteCode,
  makeInviteCode,
  trainerCodeMatches,
  uniqueTrainerInviteCode,
} = require('../lib/trainerInviteCodes');

function fakeDb(users) {
  return {
    collection: () => ({
      doc: (id) => ({
        get: async () => ({ exists: Boolean(users[id]), data: () => users[id] }),
      }),
      where: (field, op, value) => ({
        limit: () => ({
          get: async () => ({
            docs: Object.entries(users)
              .filter(([, data]) => data[field] === value)
              .map(([id]) => ({ id })),
          }),
        }),
      }),
    }),
  };
}

describe('trainer invite codes', () => {
  test('normalizes typed codes', () => {
    expect(normalizeInviteCode(' abc def ')).toBe('ABC-DEF');
    expect(normalizeInviteCode('TRAINER-abc-def')).toBe('ABC-DEF');
    expect(normalizeInviteCode('ABCDE')).toBeNull();
    expect(makeInviteCode()).toMatch(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
  });

  test('a client links only with the trainer\'s own code', async () => {
    const db = fakeDb({
      coach: { role: 'trainer', inviteCode: 'ABC-DEF' },
      someClient: { role: 'client', inviteCode: 'XYZ-123' },
    });
    expect(await trainerCodeMatches(db, 'coach', 'abc-def')).toBe(true);
    expect(await trainerCodeMatches(db, 'coach', undefined)).toBe(false);
    expect(await trainerCodeMatches(db, 'coach', 'XYZ-123')).toBe(false);
    expect(await trainerCodeMatches(db, 'someClient', 'XYZ-123')).toBe(false);
    expect(await trainerCodeMatches(db, 'missing', 'ABC-DEF')).toBe(false);
  });

  test('a trainer cannot take another trainer\'s code', async () => {
    const db = fakeDb({ coach: { role: 'trainer', inviteCode: 'ABC-DEF' } });
    expect(await uniqueTrainerInviteCode(db, 'coach', 'abc-def')).toBe('ABC-DEF');
    const copied = await uniqueTrainerInviteCode(db, 'copycat', 'ABC-DEF');
    expect(copied).not.toBe('ABC-DEF');
    expect(copied).toMatch(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
    expect(await uniqueTrainerInviteCode(db, 'newcoach', 'GHJ-KLM')).toBe('GHJ-KLM');
  });
});

describe('linkClientByInviteCode', () => {
  const { linkClientByInviteCode } = require('../lib/trainerInviteCodes');

  function db(users, links = {}) {
    const writes = [];
    return {
      writes,
      doc: (path) => ({ get: async () => ({ exists: Boolean(links[path]) }) }),
      collection: () => ({
        doc: (id) => ({
          get: async () => ({ exists: Boolean(users[id]), data: () => users[id] }),
          set: async (data) => writes.push({ id, data }),
        }),
        where: (field, op, value) => ({
          limit: () => ({
            get: async () => ({
              docs: Object.entries(users)
                .filter(([, data]) => data[field] === value)
                .map(([id, data]) => ({ id, data: () => data })),
            }),
          }),
        }),
      }),
    };
  }
  const deps = (linked) => ({ serverTimestamp: () => 'now', writeLinks: async (_db, trainerId, clientId) => linked.push([trainerId, clientId]) });

  test('links a client to the trainer who owns the code', async () => {
    const linked = [];
    const store = db({ coach: { role: 'trainer', inviteCode: 'ABC-DEF', name: 'Sam' }, me: { role: 'client' } });
    const result = await linkClientByInviteCode(store, 'me', 'abc def', deps(linked));
    expect(result).toEqual({ status: 200, body: { linked: true, trainerId: 'coach', trainerName: 'Sam' } });
    expect(linked).toEqual([['coach', 'me']]);
    expect(store.writes[0]).toEqual({ id: 'me', data: { trainerId: 'coach', trainerName: 'Sam', trainerAssignedAt: 'now' } });
  });

  test('refuses bad codes, trainers, and clients who already have a trainer', async () => {
    const linked = [];
    const users = {
      coach: { role: 'trainer', inviteCode: 'ABC-DEF' },
      other: { role: 'trainer', inviteCode: 'GHJ-KLM' },
      me: { role: 'client', trainerId: 'other' },
      t2: { role: 'trainer' },
    };
    const store = db(users, { 'trainer_clients/other/clients/me': true });
    expect((await linkClientByInviteCode(store, 'me', 'nope', deps(linked))).status).toBe(400);
    expect((await linkClientByInviteCode(store, 'me', 'ZZZ-ZZZ', deps(linked))).status).toBe(404);
    expect((await linkClientByInviteCode(store, 'me', 'ABC-DEF', deps(linked))).status).toBe(409);
    expect((await linkClientByInviteCode(store, 't2', 'ABC-DEF', deps(linked))).status).toBe(403);
    expect(linked).toEqual([]);
  });
});
