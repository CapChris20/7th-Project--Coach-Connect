// Regression tests for the 6 tester-reported bugs.
// Covers: meal-row mapping, grams edit save, "1 serving • 242 g" label,
// brand guesser (no "Creamy Peanut", no brand == name), and coach photo follow-up history.

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  StyleSheet: { create: (styles) => styles },
  TouchableOpacity: 'TouchableOpacity',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Modal: 'Modal',
  TextInput: 'TextInput',
  KeyboardAvoidingView: 'KeyboardAvoidingView',
  Platform: { OS: 'ios' },
}));

jest.mock('expo-linear-gradient', () => ({
  LinearGradient: 'LinearGradient',
}));

jest.mock('@expo/vector-icons', () => ({
  Ionicons: 'Ionicons',
}));

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('../../src/look-and-feel/lightDarkMode', () => ({
  useTheme: () => ({
    isDark: false,
    colors: {
      nbSurface: '#fff',
      nbBorder: '#000',
      nbInk: '#000',
      nbMuted: '#666',
      nbBackground: '#fff',
      error: '#ff3b30',
    },
  }),
}));

jest.mock('../../src/app-start/cloudConnection', () => ({
  auth: { currentUser: null },
  db: null,
}));

jest.mock('../../src/for-both/online-connection/whereToConnect', () => ({
  getResilientApiBases: () => ['https://api.example.com'],
}));

jest.mock('../../src/for-both/online-connection/attachLoginProof', () => ({
  getApiAuthHeaders: async () => ({ Authorization: 'Bearer test' }),
}));

jest.mock('../../src/ai-coach/conversation/preparePhotosToSend', () => ({
  preparePhotosToSendForApi: async (atts) => atts || [],
}));

jest.mock('../../src/assets/icons/handoff/apple.png', () => 1);
jest.mock('../../src/assets/icons/handoff/protein.png', () => 2);
jest.mock('../../src/assets/icons/handoff/scales.png', () => 3);
jest.mock('../../src/assets/icons/handoff/supp.png', () => 4);

const { foodCardShapeFromLogRow } = require('../../src/nutrition/daily-log/MealCard');
const { computeEditedFoodPatch } = require('../../src/nutrition/daily-log/editServingMath');
const {
  formatServingSizeDisplayLine,
  normalizeServingUnitWord,
} = require('../../src/nutrition/food-details/servingSizeMath');
const {
  resolveFoodBrandLabel,
  inferBrandFromFoodName,
} = require('../../src/nutrition/food-details/tidyBrandName');
const { readableFoodTitle } = require('../../src/nutrition/food-search/readableFoodTitle');
const {
  collectRecentImageAttachments,
  conversationHistoryForApi,
} = require('../../src/ai-coach/conversation/sendMessageToCoach');

describe('Bug 1: meal-row mapping (saved fields beat metadata)', () => {
  test('top-level edited calories, serving_size, serving_grams, and food_name beat stale metadata', () => {
    const logRow = {
      id: 'log-1',
      food_name: 'Honey',
      calories: 64,
      protein: 0.1,
      carbs: 17.3,
      fat: 0,
      serving_size: 1,
      serving_grams: 21,
      serving_label: '21 g',
      brand_name: '',
      metadata: {
        name: 'Old Honey Snapshot',
        calories: 312,
        protein: 0.3,
        carbs: 82.4,
        fat: 0,
        servingSize: 1,
        serving_grams: 100,
        serving_label: '1 serving',
        brand: 'Honey',
      },
    };

    const card = foodCardShapeFromLogRow(logRow);
    expect(card.calories).toBe(64);
    expect(card.carbs).toBe(17.3);
    expect(card.servingSize).toBe(1);
    expect(card.serving_grams).toBe(21);
    expect(card.serving_description).toBe('21 g');
    expect(card.name).toBe('Honey');
  });
});

describe('Bug 1: grams edit save', () => {
  test('scales calories and macros directly from grams without oz conversion', () => {
    const editingLog = {
      id: 'log-honey',
      serving_grams: 100,
      serving_size: 1,
      calories: 312,
      protein: 0.3,
      carbs: 82.4,
      fat: 0,
      fiber: 0.2,
      sugar: 82,
      sodium: 4,
    };

    const patch = computeEditedFoodPatch(editingLog, 21, 1);
    expect(patch.serving_grams).toBe(21);
    expect(patch.serving_size).toBe(1);
    expect(patch.calories).toBe(65.5);
    expect(patch.carbs).toBe(17.3);
  });
});

describe('Bug 3: barcode serving label "1 serving • 242 g"', () => {
  test('replaces measuring units (g, grams, ml, oz) with "serving"', () => {
    expect(normalizeServingUnitWord('g')).toBe('serving');
    expect(normalizeServingUnitWord('grams')).toBe('serving');
    expect(normalizeServingUnitWord('ml')).toBe('serving');
    expect(normalizeServingUnitWord('oz')).toBe('serving');
    expect(formatServingSizeDisplayLine('g', 242)).toBe('1 serving • 242 g');
    expect(formatServingSizeDisplayLine('grams', 242)).toBe('1 serving • 242 g');
    expect(formatServingSizeDisplayLine('cup', 240)).toBe('1 cup • 240 g');
  });
});

describe('Bug 5: brand guesser', () => {
  test('does not guess "Creamy Peanut" or "Jiffy Peanut" from capitalized words', () => {
    expect(inferBrandFromFoodName('Creamy Peanut Butter')).toBe('');
    expect(inferBrandFromFoodName('Jiffy Peanut Butter')).toBe('');
    expect(resolveFoodBrandLabel('Creamy Peanut Butter', '')).toBe('');
  });

  test('never returns a brand equal to the food name (Eggs, Honey, Bananas)', () => {
    expect(resolveFoodBrandLabel('Eggs', 'Eggs')).toBe('');
    expect(resolveFoodBrandLabel('Honey', '')).toBe('');
    expect(resolveFoodBrandLabel('Bananas', 'Bananas')).toBe('');

    const titleResult = readableFoodTitle({ name: 'Creamy Peanut Butter', brand: '' });
    expect(titleResult.name).toBe('Creamy Peanut Butter');
    expect(titleResult.brand).toBe('');
  });

  test('keeps known consumer brands from title or explicit brand fields', () => {
    expect(resolveFoodBrandLabel('Quest Protein Bar', '')).toBe('Quest');
    expect(resolveFoodBrandLabel('Creamy Peanut Butter', 'Skippy')).toBe('Skippy');
  });
});

describe('Bug 4: AI coach history keeping photos for follow-ups', () => {
  test('collects up to 4 recent image attachments from the last ~6 turns', () => {
    const messages = [
      { role: 'user', text: 'old', attachments: [{ id: 'old1', type: 'image', preview: 'p0' }] },
      { role: 'ai', text: 'ok' },
      { role: 'user', text: 'meal 1', attachments: [{ id: 'a1', type: 'image', preview: 'p1' }] },
      { role: 'ai', text: 'looks good', photoNotes: 'Grilled chicken with rice' },
      { role: 'user', text: 'meal 2', attachments: [{ id: 'a2', type: 'image', preview: 'p2' }] },
      { role: 'ai', text: 'nice' },
      { role: 'user', text: 'follow up' },
    ];

    const recent = collectRecentImageAttachments(messages, [], 6, 4);
    expect(recent.map((a) => a.id)).toEqual(['a2', 'a1']);

    const history = conversationHistoryForApi(messages);
    const assistantWithNotes = history.find((m) => m.photoNotes);
    expect(assistantWithNotes).toBeTruthy();
    expect(assistantWithNotes.content).toContain('Grilled chicken with rice');
  });
});
