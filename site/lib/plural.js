// Plural forms as Qt defines them (qttools src/linguist/shared/numerus.cpp).
// The file's own numerusform count wins when it has one; this table is the
// fallback and supplies human-readable labels for each form.

const ONE = { count: 1, labels: ['any n'] };
const TWO = { count: 2, labels: ['n = 1', 'n ≠ 1'] };
const FRENCH = { count: 2, labels: ['n = 0 or 1', 'n ≥ 2'] };
const SLAVIC = {
  count: 3,
  labels: ['n ends in 1 (not 11)', 'n ends in 2–4 (not 12–14)', 'other n'],
};
const CZECH = { count: 3, labels: ['n = 1', 'n = 2–4', 'other n'] };
const POLISH = { count: 3, labels: ['n = 1', 'n ends in 2–4 (not 12–14)', 'other n'] };

const RULES = {
  ja: ONE, zh: ONE, ko: ONE, tr: ONE, vi: ONE, th: ONE, id: ONE, ms: ONE, hu: ONE, fa: ONE,
  fr: FRENCH, pt_BR: FRENCH,
  cs: CZECH, sk: CZECH,
  pl: POLISH,
  ru: SLAVIC, uk: SLAVIC, be: SLAVIC, hr: SLAVIC, sr: SLAVIC, bs: SLAVIC,
};

export function pluralInfo(code, detectedCount) {
  const base = code.split(/[_-]/)[0];
  const rule = RULES[code] ?? RULES[base] ?? TWO;
  const count = detectedCount || rule.count;
  const labels = rule.count === count
    ? rule.labels
    : Array.from({ length: count }, (_, i) => `form ${i + 1}`);
  return { count, labels };
}
