/**
 * AI Coach vision — OpenAI sees the image, DeepSeek writes coach voice.
 *
 * api.deepseek.com chat models are TEXT-ONLY on this path — it rejects image_url.
 *
 * Preferred setup:
 *   OPENAI_API_KEY + DEEPSEEK_API_KEY
 *
 * Legacy fallback setup:
 *   1. REPLICATE_API_TOKEN — hosted deepseek-ai/deepseek-vl2
 *   2. DEEPSEEK_VISION_BASE_URL — OpenAI-compatible host for deepseek-ai/deepseek-vl2
 */
const axios = require('axios');
const logger = require('./logger');

// Manipulate here: cap at 4 images so follow-up turns stay under the request size limit.
const MAX_IMAGES = 4;
const MAX_DATA_URL_CHARS = 5_500_000;
const MAX_PHOTO_NOTES_CHARS = 600;

function buildPhotoNotesFromAnalysis(visualText) {
  const cleaned = String(visualText || '').trim();
  if (!cleaned) return null;
  if (cleaned.length <= MAX_PHOTO_NOTES_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_PHOTO_NOTES_CHARS - 1)}…`;
}

const VISION_SYSTEM_ADDENDUM = `
PHOTO ANALYSIS (this turn):
The user attached photo(s). Describe ONLY what is actually visible.
- Never invent details. Do not mention people, gym equipment, exercises, or physique unless clearly visible.
- Only if the photo analysis says a photo is blurry, too dark, or UNREADABLE, say that clearly and ask for a clearer re-send. Never claim a photo failed to load otherwise.
- If unsure about a detail, say you are unsure.
- Start with a short "What I can see" section listing 3–8 concrete observable things (e.g. flowers, green leaves, a countertop).
- Progress / physique: only when a person is clearly visible — note posture, lighting, angle limits; no exact body-fat % or medical diagnoses.
- Food: describe the meal; estimate macros only if they ask or it fits the question.
- Form / exercise: only when exercise setup is clearly visible; flag what you cannot see from the angle.`;

function resolveDeepSeekKey() {
  return process.env.DEEPSEEK_API_KEY || null;
}

function resolveDeepSeekVisionBaseUrl() {
  const raw = String(process.env.DEEPSEEK_VISION_BASE_URL || '').trim();
  return raw ? raw.replace(/\/$/, '') : null;
}

function resolveDeepSeekVisionApiKey() {
  return process.env.DEEPSEEK_VISION_API_KEY || process.env.DEEPSEEK_API_KEY || null;
}

function resolveOpenAIKey() {
  return process.env.OPENAI_API_KEY || null;
}

function resolveOpenAIVisionModel() {
  return process.env.OPENAI_VISION_MODEL || 'gpt-4o-mini';
}

function resolveAnthropicKey() {
  return process.env.ANTHROPIC_API_KEY || process.env.EXPO_PUBLIC_CLAUDE_API_KEY || null;
}

function resolveAnthropicVisionModel() {
  return process.env.ANTHROPIC_VISION_MODEL || 'claude-sonnet-4-6';
}

function resolveGeminiKey() {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY || null;
}

function resolveGeminiVisionModel() {
  return process.env.GEMINI_VISION_MODEL || 'gemini-3.5-flash-lite';
}

function resolveReplicateToken() {
  return process.env.REPLICATE_API_TOKEN || process.env.REPLICATE_API_KEY || null;
}

function replicateAuthHeader(token) {
  return { Authorization: `Token ${token}` };
}

let cachedReplicateVl2Version = null;

async function resolveReplicateDeepSeekVL2Version(token) {
  const fromEnv = String(process.env.REPLICATE_DEEPSEEK_VL2_VERSION || '').trim();
  if (fromEnv) return fromEnv;
  if (cachedReplicateVl2Version) return cachedReplicateVl2Version;

  const modelSlug = process.env.REPLICATE_DEEPSEEK_VL2_MODEL || 'deepseek-ai/deepseek-vl2';
  const resp = await axios.get(`https://api.replicate.com/v1/models/${modelSlug}`, {
    headers: { ...replicateAuthHeader(token), 'Content-Type': 'application/json' },
    timeout: 20000,
    validateStatus: () => true,
  });
  if (resp.status < 200 || resp.status >= 300) {
    const msg = resp?.data?.detail || resp?.data?.title || '';
    throw new Error(`Replicate model lookup HTTP ${resp.status}${msg ? `: ${msg}` : ''}`);
  }
  const version = resp?.data?.latest_version?.id;
  if (!version) throw new Error(`Replicate model ${modelSlug} has no latest_version`);
  cachedReplicateVl2Version = version;
  return version;
}

function formatReplicateError(resp) {
  const status = resp?.status;
  const detail = resp?.data?.detail || resp?.data?.title || resp?.data?.error || '';
  if (status === 402) {
    return `Replicate billing: add credit at replicate.com/account/billing — ${detail || 'insufficient credit'}`;
  }
  if (status === 401 || status === 403) {
    return `Replicate auth failed — check REPLICATE_API_TOKEN — ${detail || 'unauthorized'}`;
  }
  if (status === 429) {
    return `Replicate rate limit — wait a minute or add a payment method — ${detail || 'throttled'}`;
  }
  return `Replicate DeepSeek-VL2 HTTP ${status}${detail ? `: ${detail}` : ''}`;
}

function stripDataUrlPrefix(dataUrl) {
  const s = String(dataUrl || '');
  const m = s.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  if (m) return { mediaType: m[1], data: m[2] };
  return { mediaType: 'image/jpeg', data: s.replace(/^data:[^;]+;base64,/, '') };
}

function sanitizeCoachImageAttachments(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((a) => a && a.type === 'image' && typeof a.dataUrl === 'string')
    .filter((a) => a.dataUrl.startsWith('data:image'))
    .filter((a) => a.dataUrl.length <= MAX_DATA_URL_CHARS)
    .slice(0, MAX_IMAGES)
    .map((a) => ({
      type: 'image',
      name: String(a.name || 'photo.jpg').slice(0, 120),
      dataUrl: a.dataUrl,
    }));
}

function buildVisionUserContent(text, imageDataUrls) {
  const userText =
    String(text || '').trim() ||
    'Please analyze the attached photo(s) and give helpful fitness or nutrition coaching feedback.';
  const parts = [{ type: 'text', text: userText }];
  for (const url of imageDataUrls) {
    parts.push({
      type: 'image_url',
      image_url: { url, detail: 'low' },
    });
  }
  return parts;
}

function injectVisionIntoMessages(textMessages, imageDataUrls) {
  const msgs = Array.isArray(textMessages) ? [...textMessages] : [];
  const lastUserIdx = [...msgs].reverse().findIndex((m) => m.role === 'user');
  if (lastUserIdx < 0) {
    msgs.push({ role: 'user', content: buildVisionUserContent('', imageDataUrls) });
    return msgs;
  }
  const idx = msgs.length - 1 - lastUserIdx;
  const last = msgs[idx];
  msgs[idx] = {
    role: 'user',
    content: buildVisionUserContent(last.content, imageDataUrls),
  };
  return msgs;
}

// The client's own photos, shared on purpose for coaching. The wording keeps the vision model
// describing a visible body (pose, posture, visible muscle) instead of declining, which the coach
// reply used to turn into "your image did not load".
function buildVLAnalysisPrompt(userText, photoCount = 1) {
  const clientQuestion = String(userText || '').trim() || 'Give coaching feedback on these photos.';
  const photoWord = photoCount === 1 ? 'photo' : `${photoCount} photos`;
  return [
    `You are the eyes for a fitness coaching app. The client attached ${photoWord} of themselves, their food, or their training, on purpose, for coaching.`,
    `Client question: ${clientQuestion}`,
    '',
    `Describe each photo separately as "Photo 1:", "Photo 2:" and so on. Be concrete and factual:`,
    '- A person: camera angle and pose, lighting, posture, which muscle groups are visible and how defined they look, and anything that limits the read (clothing, distance, blur).',
    '- Food: each item and a rough portion size.',
    '- Equipment or exercise: what it is and the setup.',
    'Do not estimate body-fat percentage or weight, and make no medical claims. Do not refuse to describe a clearly visible body in this fitness context.',
    'Only if a photo is literally blank, solid black, or corrupted, write UNREADABLE for that photo. A clear photo of a person is never UNREADABLE: describe it.',
  ].join('\n');
}

// A second, plainer ask when the first answer is a refusal.
function buildNeutralDescriptionPrompt(photoCount = 1) {
  const photoWord = photoCount === 1 ? 'this photo' : `these ${photoCount} photos`;
  return `Describe ${photoWord} objectively for a fitness coach: what is shown, pose, camera angle, lighting, and posture. Label each "Photo 1:", "Photo 2:" and so on. No judgements, no body-fat or weight estimates.`;
}

// True when the vision model declined instead of describing. It shows up two ways:
// a short "I'm sorry, I can't…", or a bare "Photo 1: UNREADABLE" for a perfectly clear photo
// (seen in testing on a shirtless progress photo — the exact bug users hit).
const VISION_REFUSAL_PATTERN =
  /\b(i['’]?m sorry|i (?:can(?:no|['’])t|am unable to|won['’]t) (?:help|assist|provide|analy[sz]e|comment|identify|describe|evaluate|assess|see)|unable to (?:help|assist|analy[sz]e|provide|evaluate|assess|see)|not enough (?:detail|information|to give))\b/i;
const REFUSAL_MAX_CHARS = 700;
// Manipulate here: a real description of even one photo runs far past this many characters.
const TOO_SHORT_TO_BE_A_DESCRIPTION = 80;
const UNREADABLE_LABEL_PATTERN = /^\s*(photo\s*\d+\s*:)?\s*unreadable\.?\s*$/i;

function everyLineSaysUnreadable(trimmedText) {
  const contentLines = trimmedText.split('\n').filter((line) => line.trim() !== '');
  return contentLines.every((line) => UNREADABLE_LABEL_PATTERN.test(line));
}

function analysisLooksLikeRefusal(analysisText) {
  const trimmedText = String(analysisText || '').trim();
  if (!trimmedText) return true;
  if (trimmedText.length < TOO_SHORT_TO_BE_A_DESCRIPTION) return true;
  if (everyLineSaysUnreadable(trimmedText)) return true;
  if (trimmedText.length > REFUSAL_MAX_CHARS) return false;
  return VISION_REFUSAL_PATTERN.test(trimmedText);
}

async function callDeepSeekChat({ apiKey, systemPrompt, messages, maxTokens = 900 }) {
  const url = process.env.DEEPSEEK_URL || 'https://api.deepseek.com/chat/completions';
  const model = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
  const payload = {
    model,
    messages: [{ role: 'system', content: systemPrompt }, ...(Array.isArray(messages) ? messages : [])],
    temperature: 0.6,
    max_tokens: maxTokens,
  };
  const resp = await axios.post(url, payload, {
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    timeout: 45000,
    validateStatus: () => true,
  });
  if (resp.status < 200 || resp.status >= 300) {
    const msg = resp?.data?.error?.message || resp?.data?.message || '';
    throw new Error(`DeepSeek HTTP ${resp.status}${msg ? `: ${msg}` : ''}`);
  }
  const text = resp?.data?.choices?.[0]?.message?.content;
  if (!text || !String(text).trim()) throw new Error('DeepSeek returned empty response');
  return String(text);
}

async function callDeepSeekVLViaOpenAICompat({ baseUrl, apiKey, systemPrompt, messages, imageDataUrls }) {
  const model = process.env.DEEPSEEK_VISION_MODEL || 'deepseek-ai/deepseek-vl2';
  const visionMessages = injectVisionIntoMessages(messages, imageDataUrls);
  const openAiMessages = visionMessages.map((m) => ({
    role: m.role,
    content: Array.isArray(m.content) ? m.content : String(m.content || ''),
  }));

  const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
  const payload = {
    model,
    messages: [{ role: 'system', content: systemPrompt }, ...openAiMessages],
    temperature: 0.6,
    max_tokens: 900,
  };

  const resp = await axios.post(url, payload, {
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    timeout: 90000,
    validateStatus: () => true,
  });

  if (resp.status < 200 || resp.status >= 300) {
    const msg =
      resp?.data?.error?.message ||
      resp?.data?.message ||
      (typeof resp?.data === 'string' ? resp.data.slice(0, 300) : null);
    throw new Error(`DeepSeek-VL HTTP ${resp.status}${msg ? `: ${msg}` : ''}`);
  }

  const text = resp?.data?.choices?.[0]?.message?.content;
  if (!text || !String(text).trim()) throw new Error('DeepSeek-VL returned empty response');
  return { text: String(text), source: 'deepseek-vl', model };
}

// Every attached photo goes in (it used to send only the first one), each labeled in order.
function buildOpenAIVisionContent(prompt, imageDataUrls) {
  const contentParts = [{ type: 'text', text: prompt }];
  imageDataUrls.forEach((imageUrl, photoIndex) => {
    contentParts.push({ type: 'text', text: `Photo ${photoIndex + 1}:` });
    contentParts.push({ type: 'image_url', image_url: { url: imageUrl, detail: 'high' } });
  });
  return contentParts;
}

async function callOpenAIVisionForAnalysis({ apiKey, userText, imageDataUrls, promptOverride = null }) {
  const model = resolveOpenAIVisionModel();
  const photoCount = Array.isArray(imageDataUrls) ? imageDataUrls.length : 0;
  if (photoCount === 0) throw new Error('No image for OpenAI vision');
  const prompt = promptOverride || buildVLAnalysisPrompt(userText, photoCount);

  const url = process.env.OPENAI_URL || 'https://api.openai.com/v1/chat/completions';
  const payload = {
    model,
    max_tokens: 1024,
    temperature: 0.2,
    messages: [
      {
        role: 'user',
        content: buildOpenAIVisionContent(prompt, imageDataUrls),
      },
    ],
  };

  const resp = await axios.post(url, payload, {
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    timeout: 120000,
    validateStatus: () => true,
  });

  if (resp.status < 200 || resp.status >= 300) {
    const msg =
      resp?.data?.error?.message ||
      resp?.data?.message ||
      (typeof resp?.data === 'string' ? resp.data.slice(0, 300) : null);
    throw new Error(`OpenAI vision HTTP ${resp.status}${msg ? `: ${msg}` : ''}`);
  }

  const text = resp?.data?.choices?.[0]?.message?.content;
  if (!text || !String(text).trim()) throw new Error('OpenAI vision returned empty response');
  return { text: String(text), source: 'openai-vision', model };
}

function normalizeAnthropicMediaType(rawType) {
  const lowered = String(rawType || '').toLowerCase();
  if (lowered === 'image/png' || lowered === 'image/gif' || lowered === 'image/webp') {
    return lowered;
  }
  return 'image/jpeg';
}

function buildAnthropicVisionContent(prompt, imageDataUrls) {
  const contentParts = [];
  imageDataUrls.forEach((imageUrl, photoIndex) => {
    const { mediaType, data } = stripDataUrlPrefix(imageUrl);
    contentParts.push({ type: 'text', text: `Photo ${photoIndex + 1}:` });
    contentParts.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: normalizeAnthropicMediaType(mediaType),
        data,
      },
    });
  });
  contentParts.push({ type: 'text', text: prompt });
  return contentParts;
}

async function callAnthropicVisionForAnalysis({ apiKey, userText, imageDataUrls, promptOverride = null }) {
  const model = resolveAnthropicVisionModel();
  const photoCount = Array.isArray(imageDataUrls) ? imageDataUrls.length : 0;
  if (photoCount === 0) throw new Error('No image for Anthropic vision');
  const prompt = promptOverride || buildVLAnalysisPrompt(userText, photoCount);

  const url = process.env.ANTHROPIC_URL || 'https://api.anthropic.com/v1/messages';
  const payload = {
    model,
    max_tokens: 1024,
    temperature: 0.2,
    messages: [
      {
        role: 'user',
        content: buildAnthropicVisionContent(prompt, imageDataUrls),
      },
    ],
  };

  const resp = await axios.post(url, payload, {
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    timeout: 120000,
    validateStatus: () => true,
  });

  if (resp.status < 200 || resp.status >= 300) {
    const msg =
      resp?.data?.error?.message ||
      resp?.data?.message ||
      (typeof resp?.data === 'string' ? resp.data.slice(0, 300) : null);
    throw new Error(`Anthropic vision HTTP ${resp.status}${msg ? `: ${msg}` : ''}`);
  }

  const blocks = Array.isArray(resp?.data?.content) ? resp.data.content : [];
  const text = blocks
    .filter((b) => b && b.type === 'text' && b.text)
    .map((b) => b.text)
    .join('\n')
    .trim();
  if (!text) throw new Error('Anthropic vision returned empty response');
  return { text, source: 'anthropic-vision', model };
}

function buildGeminiVisionParts(prompt, imageDataUrls) {
  const parts = [];
  imageDataUrls.forEach((imageUrl, photoIndex) => {
    const { mediaType, data } = stripDataUrlPrefix(imageUrl);
    parts.push({ text: `Photo ${photoIndex + 1}:` });
    parts.push({
      inlineData: {
        mimeType: normalizeAnthropicMediaType(mediaType),
        data,
      },
    });
  });
  parts.push({ text: prompt });
  return parts;
}

async function callGeminiVisionForAnalysis({ apiKey, userText, imageDataUrls, promptOverride = null }) {
  const model = resolveGeminiVisionModel();
  const photoCount = Array.isArray(imageDataUrls) ? imageDataUrls.length : 0;
  if (photoCount === 0) throw new Error('No image for Gemini vision');
  const prompt = promptOverride || buildVLAnalysisPrompt(userText, photoCount);

  const baseUrl = (process.env.GEMINI_API_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
  const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
  const payload = {
    contents: [
      {
        role: 'user',
        parts: buildGeminiVisionParts(prompt, imageDataUrls),
      },
    ],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 1024,
    },
  };

  const resp = await axios.post(url, payload, {
    headers: {
      'x-goog-api-key': apiKey,
      'Content-Type': 'application/json',
    },
    timeout: 120000,
    validateStatus: () => true,
  });

  if (resp.status < 200 || resp.status >= 300) {
    const msg =
      resp?.data?.error?.message ||
      resp?.data?.message ||
      (typeof resp?.data === 'string' ? resp.data.slice(0, 300) : null);
    throw new Error(`Gemini vision HTTP ${resp.status}${msg ? `: ${msg}` : ''}`);
  }

  const parts = resp?.data?.candidates?.[0]?.content?.parts || [];
  const text = parts
    .filter((p) => p && p.text)
    .map((p) => p.text)
    .join('\n')
    .trim();
  if (!text) throw new Error('Gemini vision returned empty response');
  return { text, source: 'gemini-vision', model };
}

function extractReplicateOutput(data) {
  const out = data?.output;
  const text = Array.isArray(out) ? out.join('') : typeof out === 'string' ? out : '';
  return String(text || '').trim();
}

async function pollReplicatePrediction({ token, predictionId, maxWaitMs = 110000, intervalMs = 1500 }) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const resp = await axios.get(`https://api.replicate.com/v1/predictions/${predictionId}`, {
      headers: { ...replicateAuthHeader(token), 'Content-Type': 'application/json' },
      timeout: 20000,
      validateStatus: () => true,
    });
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(formatReplicateError(resp));
    }
    const status = String(resp?.data?.status || '').toLowerCase();
    if (status === 'succeeded') {
      const text = extractReplicateOutput(resp.data);
      if (!text) {
        throw new Error(
          'Photo analysis failed to read the image. Please resend as a clear JPEG/PNG (not HEIC/Live Photo).'
        );
      }
      return text;
    }
    if (status === 'failed' || status === 'canceled') {
      const err = resp?.data?.error || status;
      throw new Error(`Replicate DeepSeek-VL2 ${status}${err ? `: ${err}` : ''}`);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('Replicate DeepSeek-VL2 timed out waiting for vision output. Try again in a moment.');
}

async function callDeepSeekVLViaReplicate({ token, userText, imageDataUrls }) {
  const prompt = buildVLAnalysisPrompt(userText);
  const version = await resolveReplicateDeepSeekVL2Version(token);
  const input = {
    prompt,
    image: imageDataUrls[0],
    temperature: 0.4,
    max_length_tokens: 1024,
  };

  const resp = await axios.post(
    'https://api.replicate.com/v1/predictions',
    { version, input },
    {
      headers: {
        ...replicateAuthHeader(token),
        'Content-Type': 'application/json',
        Prefer: 'wait',
      },
      timeout: 120000,
      validateStatus: () => true,
    }
  );

  if (resp.status < 200 || resp.status >= 300) {
    throw new Error(formatReplicateError(resp));
  }

  const pred = resp?.data || {};
  const status = String(pred.status || '').toLowerCase();
  let text = extractReplicateOutput(pred);

  if (!text && pred.id && (status === 'starting' || status === 'processing' || status === 'queued' || !pred.output)) {
    text = await pollReplicatePrediction({ token, predictionId: pred.id });
  }

  if (!text) {
    const err = pred.error;
    throw new Error(
      err
        ? `Replicate DeepSeek-VL2 failed: ${err}`
        : 'Photo analysis failed to read the image. Please resend as a clear JPEG/PNG (not HEIC/Live Photo).'
    );
  }
  return { text, source: 'deepseek-vl2-replicate', model: 'deepseek-ai/deepseek-vl2' };
}

// What the coach is told about delivery, so it never blames the photo format by mistake.
function photoDeliveryNote(photoCount, analysisWasRefused) {
  const photoWord = photoCount === 1 ? '1 photo' : `${photoCount} photos`;
  if (analysisWasRefused) {
    return `DELIVERY: ${photoWord} arrived fine, but the photo reader would not describe them in detail. Do NOT say a photo failed to load, was blank, or needs to be a JPEG/PNG. Say plainly you could not get a detailed read on this one, and give the client the most useful next step.`;
  }
  return `DELIVERY: ${photoWord} arrived and were read. Do not say a photo failed to load unless the analysis marks it UNREADABLE.`;
}

async function polishVisionWithDeepSeekCoach({ apiKey, systemPrompt, messages, visualAnalysis, photoCount = 1, analysisWasRefused = false }) {
  const lastUserMsg = [...(Array.isArray(messages) ? messages : [])].reverse().find((m) => m.role === 'user');
  const question =
    (typeof lastUserMsg?.content === 'string' ? lastUserMsg.content : '') ||
    'Give coaching feedback on this photo.';

  const instructionLine = analysisWasRefused
    ? 'Respond as their CoachConnect coach. Do NOT claim the photo was blank, corrupted, or needs to be resent as JPEG/PNG. Tell them plainly you need a clearer, well-lit full-frame shot and give practical posing/lighting guidance.'
    : 'Respond as their CoachConnect coach. Start with "What I can see:" and list only observable details. When there is more than one photo, cover each one. Never invent people, gym scenes, or exercises unless clearly described above. Do not mention VL, Replicate, or internal tools.';

  const coachMessages = [
    {
      role: 'user',
      content: `PHOTO ANALYSIS (from vision model — treat as what you saw in the image):\n${visualAnalysis}\n\n${photoDeliveryNote(photoCount, analysisWasRefused)}\n\nClient question: ${question}\n\n${instructionLine}`,
    },
  ];

  const text = await callDeepSeekChat({
    apiKey,
    systemPrompt: `${systemPrompt}${VISION_SYSTEM_ADDENDUM}`,
    messages: coachMessages,
  });
  return { text, source: 'deepseek-vision', model: process.env.DEEPSEEK_MODEL || 'deepseek-flash' };
}

/**
 * Run a vision turn — OpenAI / Anthropic for eyes, DeepSeek for coach voice.
 */
async function runCoachVisionTurn({
  systemPrompt,
  messages,
  attachments,
  logAPIUsage,
  targetUid,
}) {
  const images = sanitizeCoachImageAttachments(attachments);
  if (!images.length) {
    throw new Error('No valid image attachments');
  }

  const imageDataUrls = images.map((i) => i.dataUrl);
  const lastUserMsg = [...(Array.isArray(messages) ? messages : [])].reverse().find((m) => m.role === 'user');
  const userText = typeof lastUserMsg?.content === 'string' ? lastUserMsg.content : '';

  const visionBaseUrl = resolveDeepSeekVisionBaseUrl();
  const visionApiKey = resolveDeepSeekVisionApiKey();
  const replicateToken = resolveReplicateToken();
  const deepSeekKey = resolveDeepSeekKey();
  const geminiKey = resolveGeminiKey();
  const openAIKey = resolveOpenAIKey();
  const anthropicKey = resolveAnthropicKey();

  let lastErr = null;
  const prompt = `${systemPrompt}${VISION_SYSTEM_ADDENDUM}`;

  // Preferred: Gemini vision first (fast, free-tier/low-cost, reliable on fitness photos),
  // with automatic fallback to Anthropic Claude Vision and OpenAI Vision.
  if ((geminiKey || anthropicKey || openAIKey) && deepSeekKey) {
    let vl = null;
    let analysisWasRefused = false;
    let primaryErr = null;

    if (geminiKey) {
      try {
        vl = await callGeminiVisionForAnalysis({
          apiKey: geminiKey,
          userText,
          imageDataUrls,
        });
        analysisWasRefused = analysisLooksLikeRefusal(vl.text);
        if (analysisWasRefused && !anthropicKey && !openAIKey) {
          vl = await callGeminiVisionForAnalysis({
            apiKey: geminiKey,
            userText,
            imageDataUrls,
            promptOverride: buildNeutralDescriptionPrompt(imageDataUrls.length),
          });
          analysisWasRefused = analysisLooksLikeRefusal(vl.text);
        }
      } catch (e) {
        primaryErr = e;
        logger.warn('Gemini vision failed:', e?.message || e);
      }
    }

    if (anthropicKey && (!vl || analysisWasRefused)) {
      try {
        const claudeVl = await callAnthropicVisionForAnalysis({
          apiKey: anthropicKey,
          userText,
          imageDataUrls,
        });
        const claudeRefused = analysisLooksLikeRefusal(claudeVl.text);
        if (!claudeRefused || !vl) {
          vl = claudeVl;
          analysisWasRefused = claudeRefused;
        }
      } catch (e) {
        logger.warn('Anthropic vision fallback failed:', e?.message || e);
        if (!primaryErr) primaryErr = e;
      }
    }

    if (openAIKey && (!vl || analysisWasRefused)) {
      try {
        let openAiVl = await callOpenAIVisionForAnalysis({
          apiKey: openAIKey,
          userText,
          imageDataUrls,
        });
        let openAiRefused = analysisLooksLikeRefusal(openAiVl.text);
        if (openAiRefused) {
          openAiVl = await callOpenAIVisionForAnalysis({
            apiKey: openAIKey,
            userText,
            imageDataUrls,
            promptOverride: buildNeutralDescriptionPrompt(imageDataUrls.length),
          });
          openAiRefused = analysisLooksLikeRefusal(openAiVl.text);
        }
        if (!openAiRefused || !vl) {
          vl = openAiVl;
          analysisWasRefused = openAiRefused;
        }
      } catch (e) {
        logger.warn('OpenAI vision fallback failed:', e?.message || e);
        if (!primaryErr) primaryErr = e;
      }
    }

    if (vl) {
      // Log the shape of the read (never its words: these are people's photos).
      logger.info('[coachVision] photo analysis', {
        photoCount: imageDataUrls.length,
        analysisChars: vl.text.length,
        analysisWasRefused,
        source: vl.source,
      });
      // Coach voice, told the photos arrived so it never blames the file format.
      const polished = await polishVisionWithDeepSeekCoach({
        apiKey: deepSeekKey,
        systemPrompt,
        messages,
        visualAnalysis: vl.text,
        photoCount: imageDataUrls.length,
        analysisWasRefused,
      });
      if (logAPIUsage) {
        const inputTokens = Math.ceil((prompt.length + vl.text.length) / 4) + 850 * images.length;
        const outputTokens = Math.ceil(String(polished.text).length / 4);
        await logAPIUsage('deepseek', targetUid || null, inputTokens, outputTokens, 'vision');
      }
      return {
        ...polished,
        source: vl.source || 'gemini-vision',
        model: vl.model,
        photoNotes: buildPhotoNotesFromAnalysis(vl.text),
      };
    }

    if (primaryErr) {
      throw new Error(
        primaryErr?.message?.includes('HTTP')
          ? `Photo analysis failed (${primaryErr.message}). Check GEMINI_API_KEY / ANTHROPIC_API_KEY / OPENAI_API_KEY on Cloud Run.`
          : primaryErr?.message || 'Photo analysis failed. Try again in a moment.'
      );
    }
  }

  // Legacy fallback: Replicate DeepSeek-VL2 + DeepSeek coach polish.
  if (replicateToken && deepSeekKey) {
    try {
      const vl = await callDeepSeekVLViaReplicate({
        token: replicateToken,
        userText,
        imageDataUrls,
      });
      const polished = await polishVisionWithDeepSeekCoach({
        apiKey: deepSeekKey,
        systemPrompt,
        messages,
        visualAnalysis: vl.text,
      });
      if (logAPIUsage) {
        const inputTokens = Math.ceil((prompt.length + vl.text.length) / 4) + 850 * images.length;
        const outputTokens = Math.ceil(String(polished.text).length / 4);
        await logAPIUsage('deepseek', targetUid || null, inputTokens, outputTokens, 'vision');
      }
      return {
        ...polished,
        photoNotes: buildPhotoNotesFromAnalysis(vl.text),
      };
    } catch (e) {
      logger.warn('DeepSeek-VL2 via Replicate failed:', e?.message || e);
      lastErr = e;
    }
  }

  if (visionBaseUrl && visionApiKey) {
    try {
      const response = await callDeepSeekVLViaOpenAICompat({
        baseUrl: visionBaseUrl,
        apiKey: visionApiKey,
        systemPrompt: prompt,
        messages,
        imageDataUrls,
      });
      if (logAPIUsage) {
        const inputTokens = Math.ceil((prompt.length + JSON.stringify(messages).length) / 4) + 850 * images.length;
        const outputTokens = Math.ceil(String(response.text).length / 4);
        await logAPIUsage('deepseek', targetUid || null, inputTokens, outputTokens, 'vision-vl');
      }
      return response;
    } catch (e) {
      logger.warn('DeepSeek-VL (OpenAI-compat) failed:', e?.message || e);
      lastErr = e;
    }
  }

  const hint = !openAIKey && !replicateToken && !visionBaseUrl
    ? 'DeepSeek chat (api.deepseek.com) is text-only. For progress photos add OPENAI_API_KEY (recommended), REPLICATE_API_TOKEN (legacy), or set DEEPSEEK_VISION_BASE_URL.'
    : !deepSeekKey
      ? 'DEEPSEEK_API_KEY is required to polish photo analysis into coach replies.'
      : lastErr?.message || 'DeepSeek vision request failed';

  throw new Error(hint);
}

function isCoachVisionConfigured() {
  const deepSeekKey = resolveDeepSeekKey();
  return Boolean(
    (resolveGeminiKey() && deepSeekKey) ||
    (resolveOpenAIKey() && deepSeekKey) ||
    (resolveAnthropicKey() && deepSeekKey) ||
    (resolveDeepSeekVisionBaseUrl() && resolveDeepSeekVisionApiKey()) ||
      (resolveReplicateToken() && deepSeekKey)
  );
}

module.exports = {
  VISION_SYSTEM_ADDENDUM,
  analysisLooksLikeRefusal,
  buildOpenAIVisionContent,
  sanitizeCoachImageAttachments,
  runCoachVisionTurn,
  isCoachVisionConfigured,
};
