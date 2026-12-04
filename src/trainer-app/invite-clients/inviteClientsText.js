// Invite text for trainers bringing clients over from another coaching app.
// Flow: build the invite message → pull emails out of a pasted client list → open one Mail draft (BCC).
// Used by: InviteClientsScreen.

// Manipulate here: swap to the App Store link once Coach Connect is live there.
const APP_DOWNLOAD_URL = 'https://testflight.apple.com/join/rArzZF5v';
// Mail drafts with hundreds of recipients get slow or fail to open; send in batches.
const MAX_EMAILS_PER_DRAFT = 50;
const INVITE_SUBJECT = 'Join me on Coach Connect';
const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/**
 * The message clients receive. Works for Share, Messages and Mail.
 * @param {string} inviteCode e.g. ABC-DEF
 * @returns {string}
 */
function buildInviteMessage(inviteCode) {
  return [
    "I'm moving our coaching to Coach Connect. Your workouts, nutrition, check-ins and our messages will all be in one app.",
    '',
    `1. Download it (iPhone): ${APP_DOWNLOAD_URL}`,
    '2. Sign up as a client',
    `3. Enter my code: ${inviteCode}`,
    '',
    "You'll be connected to me right away.",
  ].join('\n');
}

/**
 * Every distinct email address in pasted text: a CSV export, a column copied
 * from a spreadsheet, or a typed list.
 * @param {string} pastedText
 * @returns {string[]}
 */
function findClientEmails(pastedText) {
  const found = String(pastedText || '').match(EMAIL_PATTERN) || [];
  const seen = new Set();
  const emails = [];
  found.forEach((email) => {
    const key = email.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    emails.push(key);
  });
  return emails;
}

/**
 * mailto: link with clients in BCC, so they do not see each other's addresses.
 * @param {string[]} emails
 * @param {string} message
 * @returns {string}
 */
function buildInviteMailUrl(emails, message) {
  const bcc = emails.map((email) => encodeURIComponent(email)).join(',');
  return `mailto:?bcc=${bcc}&subject=${encodeURIComponent(INVITE_SUBJECT)}&body=${encodeURIComponent(message)}`;
}

export {
  APP_DOWNLOAD_URL,
  MAX_EMAILS_PER_DRAFT,
  INVITE_SUBJECT,
  buildInviteMessage,
  findClientEmails,
  buildInviteMailUrl,
};
