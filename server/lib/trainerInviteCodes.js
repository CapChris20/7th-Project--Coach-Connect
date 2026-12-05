// Trainer invite codes: the only way a client links to a trainer without the trainer accepting.
// Flow: normalize a typed code → (client) link only when it matches that trainer's own code;
// (trainer) keep a code no one else has, else issue a fresh one.
// Used by: POST /api/onboarding/complete. Trainer ids are public on the marketplace, so an id
// alone must never link, and two trainers must never share a code.

const crypto = require('crypto');

const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I look-alikes
const CODE_LENGTH = 6;
const MAX_NEW_CODE_TRIES = 8;

/**
 * "abc def", "ABC-DEF", "TRAINER-ABCDEF" → "ABC-DEF". Anything not 6 letters/digits → null.
 * @param {unknown} raw
 * @returns {string|null}
 */
function normalizeInviteCode(raw) {
  let text = String(raw || '').trim();
  if (!text) return null;
  if (/^trainer/i.test(text)) text = text.replace(/^trainer[-\s]*/i, '').trim();
  const cleaned = text.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (cleaned.length !== CODE_LENGTH) return null;
  return `${cleaned.slice(0, 3)}-${cleaned.slice(3)}`;
}

function makeInviteCode() {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let code = '';
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    code += CODE_LETTERS[bytes[index] % CODE_LETTERS.length];
  }
  return `${code.slice(0, 3)}-${code.slice(3)}`;
}

async function codeOwnerIds(db, code) {
  const snap = await db.collection('users').where('inviteCode', '==', code).limit(5).get();
  return snap.docs.map((ownerDoc) => ownerDoc.id);
}

/**
 * True only when trainerId is a trainer whose own invite code matches the typed one.
 * @param {FirebaseFirestore.Firestore} db
 * @param {string} trainerId
 * @param {unknown} typedCode
 * @returns {Promise<boolean>}
 */
async function trainerCodeMatches(db, trainerId, typedCode) {
  const typed = normalizeInviteCode(typedCode);
  if (!trainerId || !typed) return false;
  const trainerSnap = await db.collection('users').doc(String(trainerId)).get();
  if (!trainerSnap.exists) return false;
  const trainer = trainerSnap.data() || {};
  return trainer.role === 'trainer' && normalizeInviteCode(trainer.inviteCode) === typed;
}

/**
 * The code this trainer keeps: their requested one if no one else has it, else a fresh one.
 * @param {FirebaseFirestore.Firestore} db
 * @param {string} trainerUid
 * @param {unknown} requestedCode
 * @returns {Promise<string>}
 */
async function uniqueTrainerInviteCode(db, trainerUid, requestedCode) {
  const requested = normalizeInviteCode(requestedCode);
  if (requested) {
    const owners = await codeOwnerIds(db, requested);
    if (owners.every((ownerId) => ownerId === trainerUid)) return requested;
  }
  for (let attempt = 0; attempt < MAX_NEW_CODE_TRIES; attempt += 1) {
    const candidate = makeInviteCode();
    if ((await codeOwnerIds(db, candidate)).length === 0) return candidate;
  }
  throw new Error('Could not create a unique invite code');
}

/**
 * A signed-up client enters their trainer's code later (not during setup).
 * @param {FirebaseFirestore.Firestore} db
 * @param {string} clientUid
 * @param {unknown} typedCode
 * @param {{ serverTimestamp: Function, writeLinks: Function }} deps
 * @returns {Promise<{ status: number, body: object }>}
 */
async function linkClientByInviteCode(db, clientUid, typedCode, { serverTimestamp, writeLinks }) {
  const code = normalizeInviteCode(typedCode);
  if (!code) return { status: 400, body: { error: 'Codes look like ABC-DEF. Check the code and try again.' } };

  const clientSnap = await db.collection('users').doc(clientUid).get();
  const client = clientSnap.exists ? clientSnap.data() || {} : {};
  if (client.role !== 'client') {
    return { status: 403, body: { error: 'Only client accounts can join a trainer with a code.' } };
  }

  const ownerSnap = await db.collection('users').where('inviteCode', '==', code).limit(5).get();
  const trainers = ownerSnap.docs.filter((ownerDoc) => (ownerDoc.data() || {}).role === 'trainer');
  if (trainers.length !== 1) {
    return { status: 404, body: { error: 'No trainer has that code. Check it with your trainer.' } };
  }
  const trainerDoc = trainers[0];
  const trainer = trainerDoc.data() || {};
  const trainerName = trainer.name || trainer.displayName || trainer.firstName || 'your trainer';

  const currentTrainerId = String(client.trainerId || '');
  if (currentTrainerId === trainerDoc.id) {
    return { status: 200, body: { linked: true, trainerId: trainerDoc.id, trainerName } };
  }
  if (currentTrainerId) {
    const currentLink = await db.doc(`trainer_clients/${currentTrainerId}/clients/${clientUid}`).get();
    if (currentLink.exists) {
      return {
        status: 409,
        body: { error: 'You already have a trainer. Remove your current trainer first, then enter the new code.' },
      };
    }
  }

  await writeLinks(db, trainerDoc.id, clientUid, { serverTimestamp, merge: true });
  await db.collection('users').doc(clientUid).set(
    { trainerId: trainerDoc.id, trainerName, trainerAssignedAt: serverTimestamp() },
    { merge: true },
  );
  return { status: 200, body: { linked: true, trainerId: trainerDoc.id, trainerName } };
}

module.exports = {
  normalizeInviteCode,
  makeInviteCode,
  trainerCodeMatches,
  uniqueTrainerInviteCode,
  linkClientByInviteCode,
};
