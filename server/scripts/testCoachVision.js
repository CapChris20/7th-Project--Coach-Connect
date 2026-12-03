// testCoachVision — sends real photos through the AI Coach photo pipeline and checks the
// coach actually saw them. Uses the same code the server runs (runCoachVisionTurn), with the
// real OpenAI + DeepSeek keys from the repo's .env. Costs a few cents per run.
// Flow: build each test case → shrink the photo to a 1024px JPEG like the app does → run the
//       vision turn → check the reply names what is in the photo and never claims the photo
//       failed to load → print a pass/fail table.
// Run:  node server/scripts/testCoachVision.js
//       node server/scripts/testCoachVision.js ~/Desktop/my-photo.jpg "muscle"   (your own photo)
// Needs: macOS (uses `sips` to make the JPEG), OPENAI_API_KEY and DEEPSEEK_API_KEY in .env.

const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const { runCoachVisionTurn, isCoachVisionConfigured } = require('../lib/coachVision');

// ===== NAMED CONSTANTS =====

const REPO_ROOT = path.join(__dirname, '..', '..');
const APP_ASSETS = path.join(REPO_ROOT, 'src', 'assets');

// Same size and quality the app uses before upload (choosePhoto.js).
const PHONE_RESIZE_PIXELS = 1024;
const PHONE_JPEG_QUALITY = 72;

const TEST_SYSTEM_PROMPT = 'You are CoachConnect AI Coach, a direct, practical fitness and nutrition coach.';

// Words that mean the coach blamed the photo instead of reading it — the reported bug.
const PHOTO_FAILURE_PHRASES = [
  'failed to load',
  'did not load',
  "didn't load",
  'came through without',
  "didn't come through",
  'did not come through',
  'unreadable',
  'blank image',
  'as a jpeg',
  'jpeg or png',
  're-send it',
  'resend it',
];

// Each case: photos, the client's message, and words the reply must contain (any one per group).
const DEFAULT_TEST_CASES = [
  {
    name: 'Physique photo (the reported bug)',
    photos: [path.join(APP_ASSETS, 'IMG_2562.png')],
    message: 'Give me physique feedback from this progress photo',
    mustMentionOneOfEach: [['muscle', 'muscular', 'chest', 'arms', 'shoulder', 'abs', 'physique']],
  },
  {
    name: 'Food photo',
    photos: [path.join(APP_ASSETS, 'icons', 'burger.png')],
    message: 'What is in this meal and is it a good choice for cutting?',
    mustMentionOneOfEach: [['burger'], ['fries', 'french fries']],
  },
  {
    name: 'Equipment photo',
    photos: [path.join(APP_ASSETS, 'onboarding-consolidated', 'full_gym.png')],
    message: 'What equipment is this and what workout could I do with it?',
    mustMentionOneOfEach: [['kettlebell', 'dumbbell', 'barbell']],
  },
  {
    name: 'Two photos in one message (second photo used to be dropped)',
    photos: [path.join(APP_ASSETS, 'icons', 'burger.png'), path.join(APP_ASSETS, 'onboarding-consolidated', 'full_gym.png')],
    message: 'Look at both photos: my lunch and my home gym. Thoughts?',
    mustMentionOneOfEach: [['burger', 'fries'], ['kettlebell', 'dumbbell', 'barbell']],
  },
];

// ===== HELPERS =====

/**
 * Turn any photo into a JPEG data URL the way the phone does (1024px wide, ~72% quality).
 * @param {string} photoPath
 * @returns {string} data:image/jpeg;base64,...
 */
function photoToPhoneJpegDataUrl(photoPath) {
  const tempJpegPath = path.join(os.tmpdir(), `coach-vision-test-${crypto.randomUUID()}.jpg`);
  try {
    execFileSync('sips', [
      '-s', 'format', 'jpeg',
      '-s', 'formatOptions', String(PHONE_JPEG_QUALITY),
      '-Z', String(PHONE_RESIZE_PIXELS),
      photoPath,
      '--out', tempJpegPath,
    ], { stdio: 'ignore' });
    const jpegBase64 = fs.readFileSync(tempJpegPath).toString('base64');
    return `data:image/jpeg;base64,${jpegBase64}`;
  } finally {
    fs.rmSync(tempJpegPath, { force: true });
  }
}

/**
 * The test cases to run: the user's own photo if one was passed, otherwise the defaults.
 * @param {string[]} commandArguments
 * @returns {Array<Object>}
 */
function testCasesFromArguments(commandArguments) {
  const ownPhotoPath = commandArguments[0];
  if (!ownPhotoPath) return DEFAULT_TEST_CASES;
  const expectedWord = commandArguments[1];
  const expectedGroups = expectedWord ? [[expectedWord.toLowerCase()]] : [];
  return [
    {
      name: `Your photo: ${path.basename(ownPhotoPath)}`,
      photos: [path.resolve(ownPhotoPath.replace(/^~(?=\/)/, os.homedir()))],
      message: 'Give me physique feedback from this progress photo',
      mustMentionOneOfEach: expectedGroups,
    },
  ];
}

/**
 * Check one coach reply against its case.
 * @param {string} replyText
 * @param {Object} testCase
 * @returns {{ passed: boolean, problems: string[] }}
 */
function checkReply(replyText, testCase) {
  const lowerReply = String(replyText || '').toLowerCase();
  const problems = [];

  // 1. Every group needs at least one of its words.
  testCase.mustMentionOneOfEach.forEach((wordGroup) => {
    const groupIsMentioned = wordGroup.some((word) => lowerReply.includes(word));
    if (!groupIsMentioned) problems.push(`never mentions any of: ${wordGroup.join(', ')}`);
  });

  // 2. It must not blame the photo.
  PHOTO_FAILURE_PHRASES.forEach((failurePhrase) => {
    if (lowerReply.includes(failurePhrase)) problems.push(`says "${failurePhrase}"`);
  });

  return { passed: problems.length === 0, problems };
}

/**
 * Run one case through the real vision pipeline.
 * @param {Object} testCase
 * @returns {Promise<{ name: string, passed: boolean, problems: string[], replyText: string, seconds: number }>}
 */
async function runOneCase(testCase) {
  const startedAt = Date.now();
  const missingPhoto = testCase.photos.find((photoPath) => !fs.existsSync(photoPath));
  if (missingPhoto) {
    return { name: testCase.name, passed: false, problems: [`photo not found: ${missingPhoto}`], replyText: '', seconds: 0 };
  }

  const attachments = testCase.photos.map((photoPath) => ({
    type: 'image',
    name: path.basename(photoPath),
    dataUrl: photoToPhoneJpegDataUrl(photoPath),
  }));

  try {
    const visionResult = await runCoachVisionTurn({
      systemPrompt: TEST_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: testCase.message }],
      attachments,
      logAPIUsage: null,
      targetUid: null,
    });
    const verdict = checkReply(visionResult.text, testCase);
    const seconds = Math.round((Date.now() - startedAt) / 100) / 10;
    return { name: testCase.name, passed: verdict.passed, problems: verdict.problems, replyText: visionResult.text, seconds };
  } catch (visionError) {
    const seconds = Math.round((Date.now() - startedAt) / 100) / 10;
    return { name: testCase.name, passed: false, problems: [`pipeline error: ${visionError.message}`], replyText: '', seconds };
  }
}

// ===== MAIN FUNCTION =====

async function main() {
  // 1. Stop early if the keys the server needs are not set.
  if (!isCoachVisionConfigured()) {
    console.error('Vision is not configured: set OPENAI_API_KEY and DEEPSEEK_API_KEY in the repo .env.');
    process.exit(2);
  }

  // 2. Pick the cases (your own photo, or the built-in set).
  const testCases = testCasesFromArguments(process.argv.slice(2));

  // 3. Run them one at a time and print each reply so a person can read what the coach said.
  const results = [];
  for (const testCase of testCases) {
    console.log(`\n▶ ${testCase.name}`);
    const result = await runOneCase(testCase);
    results.push(result);
    console.log(result.replyText ? result.replyText.trim() : '(no reply)');
    console.log(result.passed ? `✅ PASS (${result.seconds}s)` : `❌ FAIL (${result.seconds}s): ${result.problems.join('; ')}`);
  }

  // 4. Summary, and a failing exit code if anything failed.
  const passedCount = results.filter((result) => result.passed).length;
  console.log(`\n${passedCount}/${results.length} passed`);
  process.exit(passedCount === results.length ? 0 : 1);
}

main();
