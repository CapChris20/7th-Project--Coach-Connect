// createAppReviewDemoAccount — makes the demo trainer login that Apple's App Review signs in with.
// Flow: dry run by default (prints the plan, writes nothing) → with --confirm-production:
//       create or update the Firebase Auth login with a fresh random password → trainer profile
//       marked "onboarding finished" with NO subscription (so the app opens on the Pro paywall)
//       → 3 fake sample clients on the trainer's roster → password saved to a gitignored local file.
// The password is never printed and never committed. Re-running resets it and refreshes the sample data.
// Usage:
//   node scripts/createAppReviewDemoAccount.js                         (dry run, safe)
//   node scripts/createAppReviewDemoAccount.js --confirm-production    (writes to project anatrox-auth)

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { admin, ROOT, ensureFirebaseAdminInitialized } = require('./lib/ensureFirebaseAdmin');
require('dotenv').config({ path: path.join(ROOT, '.env') });

// ===== NAMED CONSTANTS =====

const CONFIRM_PRODUCTION_FLAG = '--confirm-production';
// Manipulate here: the login App Review types in. A fake address on our own domain (no inbox needed).
const DEMO_TRAINER_EMAIL = 'appreview.trainer@coachconnect.live';
const DEMO_TRAINER_UID = 'appreview-demo-trainer';
// Gitignored. Holds the email + password for pasting into App Store Connect → App Review Information.
const CREDENTIALS_FILE = path.join(ROOT, '.app-review-demo.local.json');
const OWNER_READ_WRITE_ONLY = 0o600;
const PASSWORD_RANDOM_BYTES = 18;

const USERS_COLLECTION = 'users';
const TRAINER_CLIENTS_ROOT = 'trainer_clients';
const CLIENTS_SUBCOLLECTION = 'clients';

const DEMO_TRAINER_PROFILE = {
  role: 'trainer',
  firstName: 'Jordan',
  lastName: 'Demo',
  displayName: 'Jordan Demo',
  bio: 'Demo trainer account for App Review. Strength and fat-loss coaching, online and in person.',
  specialties: ['Strength Training', 'Fat Loss', 'Nutrition'],
  experience: '6 years',
  location: 'Austin, TX',
  isDemoAccount: true,
};

// Fake people only. Ids are prefixed so they are easy to find and remove.
const DEMO_CLIENTS = [
  { uid: 'appreview-demo-client-1', firstName: 'Taylor', lastName: 'Brooks', goal: 'Lose fat and get stronger', experienceLevel: 'Beginner' },
  { uid: 'appreview-demo-client-2', firstName: 'Riley', lastName: 'Harper', goal: 'Build muscle', experienceLevel: 'Intermediate' },
  { uid: 'appreview-demo-client-3', firstName: 'Avery', lastName: 'Quinn', goal: 'Train for a half marathon', experienceLevel: 'Advanced' },
];

// ===== HELPER FUNCTIONS =====

/**
 * Strong random password from crypto (never Math.random). Example shape: "Cc-9fK2…-Rv".
 * @returns {string}
 */
function makeRandomPassword() {
  const randomPart = crypto.randomBytes(PASSWORD_RANDOM_BYTES).toString('base64url');
  return `Cc-${randomPart}-9`;
}

/**
 * Create the Auth login, or reset the password if it already exists. Returns the uid.
 * @param {string} password
 * @returns {Promise<string>}
 */
async function createOrResetDemoLogin(password) {
  try {
    const existingUser = await admin.auth().getUserByEmail(DEMO_TRAINER_EMAIL);
    await admin.auth().updateUser(existingUser.uid, { password, emailVerified: true, disabled: false });
    return existingUser.uid;
  } catch (lookupError) {
    if (lookupError.code !== 'auth/user-not-found') throw lookupError;
  }
  const newUser = await admin.auth().createUser({
    uid: DEMO_TRAINER_UID,
    email: DEMO_TRAINER_EMAIL,
    password,
    emailVerified: true,
    displayName: DEMO_TRAINER_PROFILE.displayName,
  });
  return newUser.uid;
}

/**
 * Trainer profile: onboarding finished, and the subscription field removed so the paywall shows.
 * @param {string} trainerUid
 */
async function writeDemoTrainerProfile(trainerUid) {
  const FieldValue = admin.firestore.FieldValue;
  await admin.firestore().collection(USERS_COLLECTION).doc(trainerUid).set(
    {
      ...DEMO_TRAINER_PROFILE,
      email: DEMO_TRAINER_EMAIL,
      onboardingCompleted: true,
      onboardingCompletedAt: FieldValue.serverTimestamp(),
      subscription: FieldValue.delete(),
      createdAt: FieldValue.serverTimestamp(),
      lastActivity: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
}

/**
 * One fake client: a users/{uid} profile plus the roster link trainer_clients/{trainer}/clients/{client}.
 * @param {string} trainerUid
 * @param {typeof DEMO_CLIENTS[number]} client
 */
async function writeDemoClient(trainerUid, client) {
  const FieldValue = admin.firestore.FieldValue;
  const displayName = `${client.firstName} ${client.lastName}`;
  await admin.firestore().collection(USERS_COLLECTION).doc(client.uid).set(
    {
      role: 'client',
      firstName: client.firstName,
      lastName: client.lastName,
      displayName,
      email: `${client.uid}@example.com`,
      goals: client.goal,
      experienceLevel: client.experienceLevel,
      trainerId: trainerUid,
      onboardingCompleted: true,
      isDemoAccount: true,
      createdAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
  await admin.firestore().collection(TRAINER_CLIENTS_ROOT).doc(trainerUid).collection(CLIENTS_SUBCOLLECTION).doc(client.uid).set(
    {
      clientId: client.uid,
      trainerId: trainerUid,
      firstName: client.firstName,
      lastName: client.lastName,
      displayName,
      name: displayName,
      goal: client.goal,
      status: 'active',
      isDemoAccount: true,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
}

/**
 * Save the login to the gitignored file, readable only by you.
 * @param {string} trainerUid
 * @param {string} password
 */
function saveCredentialsLocally(trainerUid, password) {
  const credentials = {
    purpose: 'Coach Connect App Review demo trainer. Paste into App Store Connect → App Review Information.',
    email: DEMO_TRAINER_EMAIL,
    password,
    uid: trainerUid,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(CREDENTIALS_FILE, `${JSON.stringify(credentials, null, 2)}\n`, { mode: OWNER_READ_WRITE_ONLY });
}

function printPlan(isRealRun) {
  console.log(isRealRun ? 'Writing App Review demo account:' : 'DRY RUN (nothing written). Plan:');
  console.log(`  • Login: ${DEMO_TRAINER_EMAIL} (password: new random, saved only to ${path.basename(CREDENTIALS_FILE)})`);
  console.log('  • Trainer profile: onboarding finished, no subscription → app opens on the Pro paywall');
  console.log(`  • ${DEMO_CLIENTS.length} fake sample clients on the roster: ${DEMO_CLIENTS.map((client) => client.firstName).join(', ')}`);
}

// ===== MAIN FUNCTION =====

async function createAppReviewDemoAccount() {
  // 1. Dry run unless the production flag is passed on purpose.
  const isRealRun = process.argv.includes(CONFIRM_PRODUCTION_FLAG);
  printPlan(isRealRun);
  if (!isRealRun) {
    console.log(`\nTo write to Firebase project anatrox-auth, run again with ${CONFIRM_PRODUCTION_FLAG}`);
    return;
  }

  // 2. Connect with the Firebase Admin credentials already used by the other scripts.
  await ensureFirebaseAdminInitialized();

  // 3. Login with a fresh random password.
  const password = makeRandomPassword();
  const trainerUid = await createOrResetDemoLogin(password);

  // 4. Trainer profile (paywall-ready) and the fake sample clients.
  await writeDemoTrainerProfile(trainerUid);
  for (const client of DEMO_CLIENTS) {
    await writeDemoClient(trainerUid, client);
  }

  // 5. Save the login locally; never print the password.
  saveCredentialsLocally(trainerUid, password);
  console.log(`\nDone. Login saved to ${path.basename(CREDENTIALS_FILE)} (gitignored). The password was not printed.`);
}

createAppReviewDemoAccount().catch((error) => {
  console.error('Demo account setup failed:', error.message || error);
  process.exit(1);
});
