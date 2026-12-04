/**
 * Monthly API budget check (food search's Serper gate).
 * Regression: the check used to receive the Firestore handle instead of the
 * amount spent, so it always said "over budget" and Serper stayed off in prod.
 */
const mockUsageDocs = new Map();

jest.mock('firebase-admin', () => {
  const makeRef = (path) => ({ path });
  const firestoreFn = jest.fn(() => ({
    collection: (name) => ({
      doc: (id) => ({
        collection: (sub) => ({
          doc: (subId) => makeRef(`${name}/${id}/${sub}/${subId}`),
        }),
      }),
    }),
    getAll: jest.fn(async (...refs) =>
      refs.map((ref) => {
        const data = mockUsageDocs.get(ref.path);
        return { exists: data != null, data: () => data };
      })
    ),
  }));
  firestoreFn.FieldValue = {
    serverTimestamp: () => 'ts',
    increment: (n) => ({ increment: n }),
  };
  return { apps: [{}], firestore: firestoreFn };
});

const { isoDateKey } = require('../lib/serverCommon');

function setSpendToday(apiName, cost) {
  mockUsageDocs.set(`analytics/api-usage/${isoDateKey()}/${apiName}`, { cost });
}

function loadBudgetCheck() {
  let checkMonthlyApiBudget;
  jest.isolateModules(() => {
    ({ checkMonthlyApiBudget } = require('../lib/llm/coachLlmProviders'));
  });
  return checkMonthlyApiBudget;
}

describe('checkMonthlyApiBudget', () => {
  beforeEach(() => {
    mockUsageDocs.clear();
    delete process.env.SERPER_MONTHLY_CAP_USD;
  });

  test('allows Serper when nothing has been spent this month', async () => {
    const checkMonthlyApiBudget = loadBudgetCheck();
    await expect(checkMonthlyApiBudget('serper')).resolves.toBe(true);
  });

  test('allows Serper while spend is under the $20 default cap', async () => {
    setSpendToday('serper', 5);
    const checkMonthlyApiBudget = loadBudgetCheck();
    await expect(checkMonthlyApiBudget('serper')).resolves.toBe(true);
  });

  test('blocks Serper once spend reaches the cap', async () => {
    setSpendToday('serper', 20);
    const checkMonthlyApiBudget = loadBudgetCheck();
    await expect(checkMonthlyApiBudget('serper')).resolves.toBe(false);
  });

  test('SERPER_MONTHLY_CAP_USD raises the cap without a code change', async () => {
    process.env.SERPER_MONTHLY_CAP_USD = '60';
    setSpendToday('serper', 25);
    let checkMonthlyApiBudget;
    jest.isolateModules(() => {
      ({ checkMonthlyApiBudget } = require('../lib/llm/coachLlmProviders'));
    });
    await expect(checkMonthlyApiBudget('serper')).resolves.toBe(true);
  });

  test('APIs without a cap are always allowed', async () => {
    const checkMonthlyApiBudget = loadBudgetCheck();
    await expect(checkMonthlyApiBudget('usda')).resolves.toBe(true);
  });
});
