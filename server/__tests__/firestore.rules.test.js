/**
 * Firestore security rules — payments + locked user fields.
 * Uses @firebase/rules-unit-testing (in-process rules evaluator).
 */
const fs = require('fs');
const path = require('path');
const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require('@firebase/rules-unit-testing');
const {
  ensureFirestoreEmulatorRunning,
  stopManagedFirestoreEmulator,
} = require('./helpers/firestoreEmulator');

const PROJECT_ID = 'coachconnect-rules-test';
const firestoreRules = fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8');

const CLIENT_ID = 'client123';
const OTHER_CLIENT_ID = 'client456';
const TRAINER_ID = 'trainer456';
const PAYMENT_ID = 'charge123';

let testEnv;

beforeAll(async () => {
  const { host, port } = await ensureFirestoreEmulatorRunning();
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: firestoreRules,
      host,
      port,
    },
  });
}, 120000);

afterAll(async () => {
  if (testEnv) await testEnv.cleanup();
  await stopManagedFirestoreEmulator();
});

beforeEach(async () => {
  await testEnv.clearFirestore();

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.collection('users').doc(CLIENT_ID).set({
      role: 'client',
      firstName: 'Client',
      bio: 'Old bio',
    });
    await db.collection('users').doc(OTHER_CLIENT_ID).set({
      role: 'client',
      firstName: 'Other',
    });
    await db.collection('users').doc(TRAINER_ID).set({
      role: 'trainer',
      firstName: 'Coach',
      bio: 'Trainer bio',
    });
    await db.collection('payments').doc(PAYMENT_ID).set({
      client_id: CLIENT_ID,
      trainer_id: TRAINER_ID,
      amount: 100,
      status: 'succeeded',
    });
  });
});

describe('Firestore security rules — payments', () => {
  test('Test 1: Client CANNOT Write to payments/{id}', async () => {
    const db = testEnv.authenticatedContext(CLIENT_ID).firestore();
    await assertFails(
      db.collection('payments').doc('test').set({ amount: 100, client_id: CLIENT_ID }),
    );
  });

  test('Test 2: Trainer CANNOT Write to payments/{id}', async () => {
    const db = testEnv.authenticatedContext(TRAINER_ID).firestore();
    await assertFails(
      db.collection('payments').doc('test').set({ amount: 100, trainer_id: TRAINER_ID }),
    );
  });

  test('Test 3: Server CAN Write to payments/{id}', async () => {
    await assertSucceeds(
      testEnv.withSecurityRulesDisabled(async (ctx) => {
        await ctx.firestore().collection('payments').doc('admin_charge').set({
          client_id: CLIENT_ID,
          trainer_id: TRAINER_ID,
          amount: 100,
        });
      }),
    );
  });

  test('Test 4: Client CAN Read Own payments', async () => {
    const db = testEnv.authenticatedContext(CLIENT_ID).firestore();
    await assertSucceeds(db.collection('payments').doc(PAYMENT_ID).get());
  });

  test('Test 5: Client CANNOT Read Other Client payments', async () => {
    const db = testEnv.authenticatedContext(OTHER_CLIENT_ID).firestore();
    await assertFails(db.collection('payments').doc(PAYMENT_ID).get());
  });

  test('Test 6: Trainer CAN Read Own payments', async () => {
    const db = testEnv.authenticatedContext(TRAINER_ID).firestore();
    await assertSucceeds(db.collection('payments').doc(PAYMENT_ID).get());
  });
});

describe('Firestore security rules — users locked fields', () => {
  test('Test 7: Client CANNOT Write subscription Field', async () => {
    const db = testEnv.authenticatedContext(CLIENT_ID).firestore();
    await assertFails(
      db.collection('users').doc(CLIENT_ID).update({ subscription: 'active' }),
    );
  });

  test('Test 8: Trainer CANNOT Write stripeAccountId', async () => {
    const db = testEnv.authenticatedContext(TRAINER_ID).firestore();
    await assertFails(
      db.collection('users').doc(TRAINER_ID).update({ stripeAccountId: 'fake' }),
    );
  });

  test('Test 9: Server CAN Write subscription', async () => {
    await assertSucceeds(
      testEnv.withSecurityRulesDisabled(async (ctx) => {
        await ctx.firestore().collection('users').doc(CLIENT_ID).update({
          subscription: 'active',
        });
      }),
    );
  });

  test('Test 10: Trainer CAN Write bio (non-locked field)', async () => {
    const db = testEnv.authenticatedContext(TRAINER_ID).firestore();
    await assertSucceeds(
      db.collection('users').doc(TRAINER_ID).update({ bio: 'New bio' }),
    );
  });

  test('Trainer CANNOT set trainerId on another user', async () => {
    const db = testEnv.authenticatedContext(TRAINER_ID).firestore();
    await assertFails(
      db.collection('users').doc(OTHER_CLIENT_ID).update({ trainerId: TRAINER_ID }),
    );
  });
});

describe('Firestore security rules — marketplace connection request', () => {
  // Mirrors getOrCreateConversation + sendClientRequest in alertTrainer.js:
  // probe conv_{clientId}_{trainerId} in a transaction, create it if missing,
  // then batch the pending request message + conversation preview bump.
  const CONVERSATION_ID = `conv_${CLIENT_ID}_${TRAINER_ID}`;

  test('client can probe a missing conversation, create it, and send a connection request', async () => {
    const db = testEnv.authenticatedContext(CLIENT_ID).firestore();
    const conversationRef = db.collection('conversations').doc(CONVERSATION_ID);

    // The probe that used to fail permission-denied (resource == null regression).
    await assertSucceeds(conversationRef.get());

    await assertSucceeds(
      conversationRef.set({
        id: CONVERSATION_ID,
        participants: [CLIENT_ID, TRAINER_ID],
        clientId: CLIENT_ID,
        trainerId: TRAINER_ID,
        type: 'client-trainer',
        createdAt: new Date(),
        updatedAt: new Date(),
        lastMessage: null,
        lastMessageTime: null,
      }),
    );

    const batch = db.batch();
    batch.set(db.collection('messages').doc('msg_connect_1'), {
      id: 'msg_connect_1',
      conversationId: CONVERSATION_ID,
      senderId: CLIENT_ID,
      text: "Hi! I'd like to work with you as my trainer.",
      timestamp: new Date(),
      read: false,
      status: 'pending',
      requestType: 'connection',
    });
    batch.update(conversationRef, {
      lastMessage: "Hi! I'd like to work with you as my trainer.",
      lastMessageTime: new Date(),
      updatedAt: new Date(),
    });
    await assertSucceeds(batch.commit());
  });

  test('non-participant cannot read an existing conversation', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx
        .firestore()
        .collection('conversations')
        .doc(CONVERSATION_ID)
        .set({ participants: [CLIENT_ID, TRAINER_ID] });
    });
    const db = testEnv.authenticatedContext(OTHER_CLIENT_ID).firestore();
    await assertFails(db.collection('conversations').doc(CONVERSATION_ID).get());
  });

  test('unauthenticated user cannot probe a missing conversation', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(db.collection('conversations').doc(CONVERSATION_ID).get());
  });
});

describe('Firestore security rules — AI coach chat', () => {
  const SESSION_ID = 'aiChat_test_session';

  test('owner can write aiChats session + messages subcollection', async () => {
    const db = testEnv.authenticatedContext(CLIENT_ID).firestore();
    const sessionRef = db
      .collection('users')
      .doc(CLIENT_ID)
      .collection('aiChats')
      .doc(SESSION_ID);

    await assertSucceeds(
      sessionRef.set({
        sessionId: SESSION_ID,
        title: 'New Chat',
        updatedAt: new Date(),
      }),
    );

    await assertSucceeds(
      sessionRef.collection('messages').doc('msg_1').set({
        id: 'msg_1',
        role: 'user',
        text: 'Hello coach',
        createdAt: Date.now(),
      }),
    );
  });

  test('other user cannot write aiChats messages subcollection', async () => {
    const db = testEnv.authenticatedContext(OTHER_CLIENT_ID).firestore();
    await assertFails(
      db
        .collection('users')
        .doc(CLIENT_ID)
        .collection('aiChats')
        .doc(SESSION_ID)
        .collection('messages')
        .doc('msg_1')
        .set({
          id: 'msg_1',
          role: 'user',
          text: 'nope',
          createdAt: Date.now(),
        }),
    );
  });
});

// Queries are checked against the read rules. A signed-in stranger must not be able to list
// other people's private data, while the queries the app sends keep working.
describe('Private collections cannot be listed by strangers', () => {
  const CONVERSATION_ID = `conv_${CLIENT_ID}_${TRAINER_ID}`;

  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await db.doc(`trainer_clients/${TRAINER_ID}/clients/${CLIENT_ID}`).set({ clientId: CLIENT_ID });
      await db.doc(`conversations/${CONVERSATION_ID}`).set({ participants: [CLIENT_ID, TRAINER_ID] });
      await db.doc('messages/msg_private').set({ conversationId: CONVERSATION_ID, senderId: CLIENT_ID, text: 'hi' });
      await db.doc('nutrition_logs/log_1').set({ user_id: CLIENT_ID, date: '2026-12-01', calories: 500 });
      await db.doc(`daily_logs/${CLIENT_ID}_2026-12-01`).set({ userId: CLIENT_ID, weight: 180 });
      await db.doc('completedWorkouts/done_1').set({ userId: CLIENT_ID });
    });
  });

  test.each(['users', 'conversations', 'messages', 'nutrition_logs', 'daily_logs', 'completedWorkouts', 'events', 'notifications'])(
    'stranger cannot list %s',
    async (collectionName) => {
      const db = testEnv.authenticatedContext(OTHER_CLIENT_ID).firestore();
      await assertFails(db.collection(collectionName).get());
    },
  );

  test('stranger cannot query another user\'s food logs or messages', async () => {
    const db = testEnv.authenticatedContext(OTHER_CLIENT_ID).firestore();
    await assertFails(db.collection('nutrition_logs').where('user_id', '==', CLIENT_ID).get());
    await assertFails(db.collection('messages').where('conversationId', '==', CONVERSATION_ID).get());
    await assertFails(db.collection('users').where('role', '==', 'trainer').get());
  });

  test('owner, conversation participant and linked trainer queries still work', async () => {
    const client = testEnv.authenticatedContext(CLIENT_ID).firestore();
    const trainer = testEnv.authenticatedContext(TRAINER_ID).firestore();
    await assertSucceeds(client.collection('nutrition_logs').where('user_id', '==', CLIENT_ID).get());
    await assertSucceeds(client.collection('completedWorkouts').where('userId', '==', CLIENT_ID).get());
    await assertSucceeds(client.collection('conversations').where('participants', 'array-contains', CLIENT_ID).get());
    await assertSucceeds(trainer.collection('messages').where('conversationId', '==', CONVERSATION_ID).get());
    await assertSucceeds(trainer.collection('nutrition_logs').where('user_id', '==', CLIENT_ID).get());
  });
});

describe('Trainer listing trust signals and client reviews', () => {
  const REVIEW_ID = `${TRAINER_ID}_${CLIENT_ID}`;

  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await db.doc(`trainers/${TRAINER_ID}`).set({ name: 'Coach', isVerified: false });
      await db.doc(`trainer_clients/${TRAINER_ID}/clients/${CLIENT_ID}`).set({ clientId: CLIENT_ID });
    });
  });

  test('trainer can edit their listing but not give themselves a badge or rating', async () => {
    const listing = testEnv.authenticatedContext(TRAINER_ID).firestore().doc(`trainers/${TRAINER_ID}`);
    await assertSucceeds(listing.set({ bio: 'New bio' }, { merge: true }));
    await assertSucceeds(listing.set({ isVerified: false, faceVerificationStatus: 'pending' }, { merge: true }));
    await assertFails(listing.set({ isVerified: true }, { merge: true }));
    await assertFails(listing.set({ verified: true }, { merge: true }));
    await assertFails(listing.set({ rating: 5, reviewCount: 300 }, { merge: true }));
  });

  test('new trainer listing cannot start out verified', async () => {
    const db = testEnv.authenticatedContext(OTHER_CLIENT_ID).firestore();
    await assertSucceeds(db.doc(`trainers/${OTHER_CLIENT_ID}`).set({ name: 'New', isVerified: false }));
    await assertFails(testEnv.authenticatedContext('trainer999').firestore().doc('trainers/trainer999').set({ name: 'Fake', isVerified: true }));
  });

  test('linked client can save, edit and delete their own review', async () => {
    const review = testEnv.authenticatedContext(CLIENT_ID).firestore().doc(`reviews/${REVIEW_ID}`);
    const payload = { trainerId: TRAINER_ID, clientId: CLIENT_ID, clientFirstName: 'Client', rating: 5, text: 'Great coach' };
    await assertSucceeds(review.set(payload));
    await assertSucceeds(review.set({ ...payload, rating: 4, text: null }));
    await assertSucceeds(review.delete());
  });

  test('reviews are limited to linked clients, their own id and 1-5 stars', async () => {
    const stranger = testEnv.authenticatedContext(OTHER_CLIENT_ID).firestore();
    const client = testEnv.authenticatedContext(CLIENT_ID).firestore();
    const base = { trainerId: TRAINER_ID, clientId: CLIENT_ID, rating: 5, text: 'ok' };
    await assertFails(stranger.doc(`reviews/${TRAINER_ID}_${OTHER_CLIENT_ID}`).set({ ...base, clientId: OTHER_CLIENT_ID }));
    await assertFails(stranger.doc(`reviews/${REVIEW_ID}`).set(base));
    await assertFails(client.doc(`reviews/${REVIEW_ID}`).set({ ...base, rating: 6 }));
    await assertFails(client.doc(`reviews/${REVIEW_ID}`).set({ ...base, text: 'x'.repeat(501) }));
    await assertSucceeds(stranger.collection('reviews').where('trainerId', '==', TRAINER_ID).get());
  });
});
