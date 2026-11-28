// Nutrition estimates and MyPlate guidance, worked out in the browser.
// Uses the built-in USDA table in nutrition-data.js. Nothing is fetched from a server.
import { NUTRITION_DATA } from './nutrition-data.js';
import { parseIngredient, ingredientKey } from './ingredients.js';

const N = NUTRITION_DATA.nutrients; // kcal, protein, fat, satFat, carbs, fiber, sugar, sodium, cholesterol
const FOODS = NUTRITION_DATA.foods.map((f) => ({ ...f, re: (f.p || []).map((s) => new RegExp(s)) }));
const BY_ID = Object.fromEntries(FOODS.map((f) => [f.id, f]));

const NUTRI_VOLUME_TSP = { tsp: 1, tbsp: 3, cup: 48, 'fl oz': 6, pint: 96, quart: 192, gallon: 768, ml: 0.202884, l: 202.884, pinch: 1 / 16, dash: 1 / 8 };
const NUTRI_WEIGHT_G = { g: 1, kg: 1000, oz: 28.3495, lb: 453.592 };

// Pick the food whose pattern matches the most of the ingredient name.
const MATCH_CACHE = new Map();
export function matchFood(key) {
  if (!key) return null;
  if (MATCH_CACHE.has(key)) return MATCH_CACHE.get(key);
  const found = findFood(key);
  if (MATCH_CACHE.size > 5000) MATCH_CACHE.clear();
  MATCH_CACHE.set(key, found);
  return found;
}
function findFood(key) {
  let best = null;
  let bestLen = 0;
  for (const f of FOODS) {
    for (const re of f.re) {
      const m = key.match(re);
      if (m && m[0].length > bestLen) { best = f; bestLen = m[0].length; }
    }
  }
  return best;
}

const PAREN_WEIGHT = /\(\s*(?:about |approx\.? |around )?(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*[-‑ ]?\s*(oz|ounces?|lbs?|pounds?|g|grams?|kg)\b/i;
function parenGrams(text) {
  const m = text.match(PAREN_WEIGHT);
  if (!m) return null;
  const u = m[3].toLowerCase();
  const amount = m[2] ? (parseFloat(m[1]) + parseFloat(m[2])) / 2 : parseFloat(m[1]);
  const per = u.startsWith('oz') || u.startsWith('ounce') ? 28.3495 : u.startsWith('lb') || u.startsWith('pound') ? 453.592 : u === 'kg' ? 1000 : 1;
  return amount * per;
}

// Things in an ingredient list that are not eaten.
const NON_FOOD = /\b(skewers?|toothpicks?|parchment|foil|twine|cheesecloth|corn husks?|banana leaf|banana leaves|food coloring)\b/i;
// "1 large head broccoli" -> "1 head broccoli" so the unit is found.
const SIZE_BEFORE_UNIT = /^(\S+(?:\s+\d\/\d)?)\s+(large|small|medium|big)\s+(heads?|bunch(?:es)?|cans?|cloves?|stalks?|ribs?|pieces?|slices?)\b/i;
// The shared key drops "hot", which matters here ("hot pepper" is not black pepper).
function nutritionKey(name) {
  const s = String(name)
    .replace(/\bhot (peppers?|chil(?:e|i)s?|chilies)\b/gi, 'chile pepper')
    .replace(/\bhot sauce\b/gi, 'pepper sauce')
    .replace(/\bhot dogs?\b(?!\s*buns?)/gi, 'frank')
    .replace(/\bsweet and sour\b/gi, 'sweet sour');
  return ingredientKey(s);
}

// Parts of the weight that are not eaten (bones, shells, heads).
const BONES = /\b(bone-in|whole chicken|wings?|drumsticks?|drumettes|leg quarters?|spare ?ribs|baby back|ribs|short ribs?|oxtails?|shanks?|ham hocks?|chops)\b/i;
const WHOLE_FISH = /\b(whole (red )?snapper|whole branzino|whole fish|whole sardines|porgy|lobster tails?|crab legs|shell-on|head-on)\b/i;
const SHELLS = /\b(mussels|clams|littleneck|oysters in shell)\b/i;

const ANY_WEIGHT = /(?:^|[\s(])(?:about |approx\.? |around )?(\d+(?:\.\d+)?(?:\s+\d\/\d)?|\d\/\d)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*[-‑]?\s*(oz|ounces?|lbs?|pounds?|g|grams?|kg)\b(\s+(?:each|apiece))?/i;
function weightIn(name) {
  const m = String(name).match(ANY_WEIGHT);
  if (!m) return null;
  const toNum = (t) => t.trim().split(/\s+/).reduce((sum, x) => sum + (x.includes('/') ? Number(x.split('/')[0]) / Number(x.split('/')[1]) : Number(x)), 0);
  const a = toNum(m[1]);
  const amount = m[2] ? (a + Number(m[2])) / 2 : a;
  const u = m[3].toLowerCase();
  const per = u.startsWith('oz') || u.startsWith('ounce') ? 28.3495 : u.startsWith('lb') || u.startsWith('pound') ? 453.592 : u === 'kg' ? 1000 : 1;
  return { grams: amount * per, perItem: Boolean(m[4]) };
}

const COOKED = /\b(cooked|leftover|day-old|steamed|shredded|rotisserie|prepared|for serving|to serve)\b/i;

const JUICE_OF = /juice (?:of|from) (\d+(?:\.\d+)?|½|half|one|two|three) (lime|lemon|orange)s?/i;
const WORD_NUM = { '½': 0.5, half: 0.5, one: 1, two: 2, three: 3 };
const JUICE_G = { lime: 30, lemon: 45, orange: 85 };

// Turn one ingredient line into { food, grams } or a reason it was skipped.
export function lineToGrams(line) {
  const text = String(line || '');
  const juice = text.match(JUICE_OF);
  if (juice) {
    const n = WORD_NUM[juice[1].toLowerCase()] ?? parseFloat(juice[1]);
    return { food: BY_ID['lime/lemon juice'], grams: n * JUICE_G[juice[2].toLowerCase()] };
  }
  if (NON_FOOD.test(text)) return { skip: 'empty' };
  const ing = parseIngredient(text.replace(SIZE_BEFORE_UNIT, '$1 $3'));
  if (!ing) return { skip: 'empty' };
  // "cod or tilapia" -> use the first choice, unless only the whole name matches.
  const first = ing.name.split(/\s+or\s+/i)[0];
  let food = matchFood(nutritionKey(first)) || matchFood(nutritionKey(ing.name));
  if (!food) return { skip: 'unknown', key: ing.key };
  // "4 cups Sushi Rice" names another recipe, so it is already cooked.
  if (food.cooked && (COOKED.test(text) || /\b(Rice|Quinoa)\b/.test(ing.name))) food = BY_ID[food.cooked];
  if (food.canned && (ing.unit === 'can' || /\bcanned\b/i.test(text))) food = BY_ID[food.canned];
  if (food.dry && /\b(dried|dry)\b/i.test(first) && ing.unit !== 'can') food = BY_ID[food.dry];
  if (/\bdried\b/i.test(first) && food.g?.[0] === 'fruit' && !/juice/.test(food.id)) food = BY_ID['dried fruit'];
  if (ing.qty == null) return { food, grams: 0, noQty: true };
  const qty = ing.qtyMax != null ? (ing.qty + ing.qtyMax) / 2 : ing.qty;
  const u = ing.unit;
  let grams = null;
  if (u && NUTRI_WEIGHT_G[u]) grams = qty * NUTRI_WEIGHT_G[u];
  else if (u && NUTRI_VOLUME_TSP[u]) grams = qty * NUTRI_VOLUME_TSP[u] * (food.cup / 48);
  else if (u === 'can' || u === 'jar' || u === 'package') {
    if (u === 'can' && food.can_drained && /drain/i.test(text)) grams = qty * food.can_drained;
    else grams = qty * (parenGrams(text) ?? food.can ?? (u === 'can' ? 425 : 300));
  } else if (u === 'clove') grams = qty * (food.clove ?? 3);
  else if (u === 'head') grams = qty * (food.head ?? (food.each ? food.each * 4 : 300));
  else if (u === 'bunch') grams = qty * (food.bunch ?? 100);
  else if (u === 'sprig') grams = qty * 1;
  else if (u === 'stick') grams = qty * (food.stick ?? food.each ?? 10);
  else if (u === 'slice') grams = qty * (food.slice ?? (food.each ? food.each / 8 : 20));
  else if (u === 'piece') grams = qty * (food.piece ?? food.each ?? 30);
  else if (!u) {
    // "1 (14 oz) block tofu" is per piece; "8 lamb chops (about 2 lb)" is the total;
    // "4 lobster tails, 6 to 8 oz each" is per piece.
    const w = weightIn(ing.name);
    if (w) grams = w.perItem || ing.name.trim().startsWith('(') ? qty * w.grams : w.grams;
    else if (/\bstalks?\b|\bribs?\b/i.test(ing.name) && food.stalk) grams = qty * food.stalk;
    else if (food.each) grams = qty * food.each * sizeFactor(text);
  }
  if (grams == null) return { food, skip: 'unit', unit: u };
  if (food.g?.[0] === 'protein') {
    if (SHELLS.test(text)) grams *= 0.35;
    else if (WHOLE_FISH.test(text)) grams *= 0.5;
    else if (BONES.test(text)) grams *= 0.7;
  }
  if (food.fry && /\bfor (deep[- ])?frying\b|\bfor frying\b|\bfor shallow frying\b/i.test(text)) grams *= food.fry;
  return { food, grams };
}

function sizeFactor(text) {
  if (/\b(extra[- ]large|jumbo)\b/i.test(text)) return 1.4;
  if (/\blarge\b/i.test(text)) return 1.2;
  if (/\bsmall\b/i.test(text)) return 0.7;
  return 1;
}

// Totals for a whole recipe, then per serving.
// Juicer recipes: the pulp is thrown away, so most fiber and some of everything else goes
// with it. MyPlate counts 100% juice by the cup of juice, and produce gives about 60% of
// its weight as juice.
const JUICE_KEEP = 0.75;
const JUICE_FIBER_KEEP = 0.1;
const JUICE_YIELD = 0.6;
export function isJuiced(tags = [], type = '') {
  return type === 'Drink' && (tags || []).some((t) => /^(juice|cold-pressed|juicing)$/i.test(t));
}

export function estimateNutrition(ingredientLines, servings, opts = {}) {
  const total = Object.fromEntries(N.map((k) => [k, 0]));
  const groups = { veg: 0, fruit: 0, grains: 0, protein: 0, dairy: 0 };
  const missed = [];
  let counted = 0;
  let considered = 0;
  for (const line of ingredientLines || []) {
    if (!String(line).trim() || /^#|:$/.test(String(line).trim())) continue;
    const r = lineToGrams(line);
    if (r.skip === 'empty') continue;
    if (r.noQty) { counted += 1; considered += 1; continue; } // "salt to taste", garnish
    considered += 1;
    if (r.skip) { missed.push(String(line)); continue; }
    counted += 1;
    const factor = r.grams / 100;
    const produce = opts.juiced && !/juice|water|salt/.test(r.food.id);
    r.food.n.forEach((v, i) => { total[N[i]] += v * factor * (produce ? (N[i] === 'fiber' ? JUICE_FIBER_KEEP : JUICE_KEEP) : 1); });
    if (r.food.g && produce && (r.food.g[0] === 'veg' || r.food.g[0] === 'fruit')) groups[r.food.g[0]] += (r.grams * JUICE_YIELD) / 240;
    else if (r.food.g) groups[r.food.g[0]] += r.food.g[1] * factor;
  }
  const s = Math.max(1, Number(servings) || 1);
  const perServing = Object.fromEntries(N.map((k) => [k, total[k] / s]));
  const groupsPerServing = Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v / s]));
  return { total, perServing, groups: groupsPerServing, counted, considered, missed };
}

// ---- MyPlate (USDA, 2020-2025 Dietary Guidelines, Healthy U.S.-Style pattern) ----
export const CALORIE_LEVELS = [1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400, 2600, 2800, 3000, 3200];
const MYPLATE_DAILY = {
  veg:     [1, 1.5, 1.5, 2, 2.5, 2.5, 3, 3, 3.5, 3.5, 4, 4],
  fruit:   [1, 1, 1.5, 1.5, 1.5, 2, 2, 2, 2, 2.5, 2.5, 2.5],
  grains:  [3, 4, 5, 5, 6, 6, 7, 8, 9, 10, 10, 10],
  protein: [2, 3, 4, 5, 5, 5.5, 6, 6.5, 6.5, 7, 7, 7],
  dairy:   [2, 2.5, 2.5, 3, 3, 3, 3, 3, 3, 3, 3, 3],
};
export const GROUP_INFO = {
  veg:     { label: 'Vegetables', unit: 'cup', color: '#3f8f3a' },
  fruit:   { label: 'Fruits', unit: 'cup', color: '#c8442f' },
  grains:  { label: 'Grains', unit: 'oz', color: '#c98a1b' },
  protein: { label: 'Protein', unit: 'oz', color: '#7a4fa3' },
  dairy:   { label: 'Dairy', unit: 'cup', color: '#2f6fb0' },
};

export function plateTargets(calories = 2000) {
  let i = CALORIE_LEVELS.indexOf(Number(calories));
  if (i < 0) i = CALORIE_LEVELS.indexOf(2000);
  const t = Object.fromEntries(Object.entries(MYPLATE_DAILY).map(([k, arr]) => [k, arr[i]]));
  // Daily limits from the Dietary Guidelines: sodium under 2,300 mg; saturated fat under 10% of calories; added sugar under 10%.
  t.sodium = 2300;
  t.satFat = Math.round((calories * 0.10) / 9);
  t.fiber = Math.round((calories / 1000) * 14);
  return t;
}

// What share of the day's calories one meal of this type usually fills.
const MEAL_SHARE = { 'Main dish': 0.3, Soup: 0.3, Breakfast: 0.25, Side: 0.1, Snack: 0.1, Dessert: 0.1, Baking: 0.1, 'Sauce & dressing': 0.05, Drink: 0.05, Basics: 0.1 };

// Sauces and basics are used as toppings or ingredients, so they get no portion advice.
export const PORTION_TYPES = ['Main dish', 'Soup', 'Breakfast', 'Side', 'Snack', 'Dessert', 'Baking', 'Drink'];

// Suggest a portion (in servings, rounded to a quarter) that fits a meal of this type:
// close to the meal's share of the day's calories, but never more than about 60% of the day's
// protein or 40% of the day's grains (so a big steak doesn't become the whole plate).
export const GROUP_MEAL_CAP = { protein: 0.6, grains: 0.4 };
export function suggestPortion(perServingKcal, type, calories = 2000, groupsPerServing = null) {
  const share = MEAL_SHARE[type] ?? 0.3;
  const budget = calories * share;
  if (!perServingKcal || perServingKcal < 5) return { servings: 1, budget, share, limitedBy: null };
  let s = budget / perServingKcal;
  let limitedBy = null;
  if (groupsPerServing) {
    const targets = plateTargets(calories);
    for (const k of ['protein', 'grains']) {
      const per = groupsPerServing[k] || 0;
      const most = (targets[k] * GROUP_MEAL_CAP[k]) / per;
      if (per > 0 && most < s) { s = most; limitedBy = k; }
    }
  }
  s = Math.round(s * 4) / 4;
  // Treats and snacks: suggest less when a serving is big, never more than one.
  const cap = ['Dessert', 'Baking', 'Snack', 'Drink'].includes(type) ? 1 : type === 'Side' ? 2 : 3;
  s = Math.min(cap, Math.max(0.25, s));
  return { servings: s, budget, share, limitedBy };
}

// Simple, friendly tips to balance the plate around this dish.
export function plateTips(groupsPerPortion, targets, type) {
  if (!['Main dish', 'Soup', 'Breakfast'].includes(type)) return [];
  const tips = [];
  const share = MEAL_SHARE[type] ?? 0.3;
  const want = (k) => targets[k] * share;
  if (groupsPerPortion.veg < want('veg') * 0.6) tips.push('Add a side of vegetables or a salad to fill half the plate with produce.');
  if (groupsPerPortion.fruit < want('fruit') * 0.3) tips.push('Have a piece of fruit with this meal or after it.');
  if (groupsPerPortion.grains < want('grains') * 0.5) tips.push('Add a gluten-free grain like rice, corn tortillas or quinoa.');
  if (groupsPerPortion.protein < want('protein') * 0.5) tips.push('Add some protein, such as beans, eggs, tofu, chicken or fish.');
  if (groupsPerPortion.dairy < want('dairy') * 0.3) tips.push('For the dairy group, a glass of fortified soy milk counts. Almond and oat milk do not.');
  return tips;
}

export const NUTRITION_SOURCE = 'Nutrient values: USDA FoodData Central (SR Legacy). Daily amounts: USDA MyPlate.';

// ---- Diet labels, worked out from the ingredients and the estimate above ----
// Added sugars and sweet sauces. Sugar-free sweeteners (monk fruit, stevia, allulose,
// erythritol) don't count, and "unsweetened" or "sugar-free" lines are fine.
const ADDED_SUGAR = /\b(sugar|honey|maple|agave|molasses|syrup|jam|jelly|preserves|marmalade|panela|piloncillo|jaggery|condensed|dulce de leche|ketchup|catsup|bbq sauce|barbecue sauce|teriyaki|hoisin|sweet chili|sweet and sour|sweet sour|kecap manis|chocolate chips?|sweetened|candied|caramel|marshmallows?|granola|graham|frosting|sprinkles|mirin|soda|lemonade|cola)\b/i;
const SUGAR_OK = /\b(sugar[- ]free|unsweetened|no sugar added|no added sugar|zero[- ]sugar|monk fruit|stevia|allulose|erythritol|sugar substitute)\b/i;
export const DIET_LABELS = ['Keto', 'Diabetic-friendly', 'No added sugar'];
// Older saves used "Diabetes-friendly"; read them as the current name.
const OLD_DIET_NAMES = { 'Diabetes-friendly': 'Diabetic-friendly' };
export function normalizeDiet(list) {
  return Array.isArray(list) ? [...new Set(list.map((d) => OLD_DIET_NAMES[d] || d))] : [];
}
const CARB_LIMIT = { 'Main dish': 45, Soup: 45, Breakfast: 45, Drink: 15 };

export function hasAddedSugar(ingredientLines) {
  return (ingredientLines || []).some((l) => {
    const t = String(l);
    if (!ADDED_SUGAR.test(t)) return false;
    // "1/2 cup unsweetened coconut" is fine; "sugar-free maple syrup" is fine.
    return !SUGAR_OK.test(t);
  });
}

// Returns the labels that fit, e.g. ['Keto', 'No added sugar']. Needs every ingredient
// counted; if some couldn't be, no carb-based label is given.
export function dietLabels(ingredientLines, servings, type = 'Main dish', est = null, tags = []) {
  const e = est || estimateNutrition(ingredientLines, servings, { juiced: isJuiced(tags, type) });
  const out = [];
  const sugarFree = !hasAddedSugar(ingredientLines);
  const complete = e.considered > 0 && e.counted === e.considered;
  if (sugarFree && complete) {
    const carbs = e.perServing.carbs;
    const net = Math.max(0, carbs - e.perServing.fiber);
    // Keto: at most 10 g net carbs a serving, and carbs no more than 20% of the calories.
    if (net <= 10 && e.perServing.kcal >= 20 && (net * 4) / e.perServing.kcal <= 0.2) out.push('Keto');
    if (carbs <= (CARB_LIMIT[type] ?? 30)) out.push('Diabetic-friendly');
  }
  if (sugarFree) out.push('No added sugar');
  return out;
}

// ---- A short nutrition summary saved with each recipe (per serving) ----
// The recipe list only carries this summary, so "Build my day" can plan without
// loading every recipe. Keys stay short because the list holds every recipe.
//   k calories, p protein g, c carbs g, f fat g, s sat fat g, fb fiber g, na sodium mg,
//   g = MyPlate amounts [veg cups, fruit cups, grains oz, protein oz, dairy cups],
//   cov = share of ingredient lines the estimate could count.
export const GROUP_KEYS = ['veg', 'fruit', 'grains', 'protein', 'dairy'];
export function nutritionSummary(est) {
  if (!est || !est.considered) return null;
  const p = est.perServing;
  const r1 = (v) => Math.round((Number(v) || 0) * 10) / 10;
  const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
  return {
    k: Math.round(p.kcal), p: r1(p.protein), c: r1(p.carbs), f: r1(p.fat), s: r1(p.satFat), fb: r1(p.fiber), na: Math.round(p.sodium),
    g: GROUP_KEYS.map((key) => r2(est.groups[key])),
    cov: r2(est.counted / est.considered),
  };
}

// ---- Build my day: 3 meals and 2 snacks that land close to the day's MyPlate amounts ----
export const DAY_SLOTS = [
  { key: 'breakfast', label: 'Breakfast', types: ['Breakfast'], share: 0.25, min: 0.5, max: 2, step: 0.25 },
  { key: 'snack1', label: 'Morning snack', types: ['Snack', 'Drink'], share: 0.075, min: 0.5, max: 1.5, step: 0.5 },
  { key: 'lunch', label: 'Lunch', types: ['Main dish', 'Soup'], share: 0.3, min: 0.5, max: 2.5, step: 0.25 },
  { key: 'snack2', label: 'Afternoon snack', types: ['Snack', 'Drink'], share: 0.075, min: 0.5, max: 1.5, step: 0.5 },
  { key: 'dinner', label: 'Dinner', types: ['Main dish', 'Soup'], share: 0.3, min: 0.5, max: 2.5, step: 0.25 },
];
const GROUP_WEIGHT = { veg: 1.2, fruit: 1, grains: 1, protein: 1, dairy: 0.6 };
export const EASY_MINUTES = 30;

// How much of a recipe to have in this slot: its share of the day's calories, but no more
// than a meal's share of protein and grains, rounded to an easy amount.
export function slotPortion(n, slot, calories) {
  if (!n || n.k < 25) return 1; // very light drinks: just have one serving
  const targets = plateTargets(calories);
  let s = (calories * slot.share) / n.k;
  ['protein', 'grains'].forEach((key) => {
    const per = n.g[GROUP_KEYS.indexOf(key)];
    if (per > 0) s = Math.min(s, (targets[key] * GROUP_MEAL_CAP[key]) / per);
  });
  s = Math.round(s / slot.step) * slot.step;
  return Math.min(slot.max, Math.max(slot.min, s));
}

// Add up the day: picks is a list of { n, portion } (n = the saved summary).
export function dayTotals(picks) {
  const t = { k: 0, p: 0, c: 0, f: 0, s: 0, fb: 0, na: 0, groups: Object.fromEntries(GROUP_KEYS.map((key) => [key, 0])) };
  for (const x of picks) {
    if (!x || !x.n) continue;
    const m = x.portion || 1;
    ['k', 'p', 'c', 'f', 's', 'fb', 'na'].forEach((key) => { t[key] += (x.n[key] || 0) * m; });
    GROUP_KEYS.forEach((key, i) => { t.groups[key] += (x.n.g[i] || 0) * m; });
  }
  return t;
}

// Lower is better: how far the day is from the MyPlate amounts and the daily limits.
// Falling short counts more than going a little over.
export function dayScore(totals, calories) {
  const tg = plateTargets(calories);
  let score = 0;
  GROUP_KEYS.forEach((key) => {
    const r = totals.groups[key] / tg[key];
    score += GROUP_WEIGHT[key] * (r < 1 ? (1 - r) ** 2 : 0.35 * (r - 1) ** 2);
  });
  score += 3 * ((totals.k - calories) / calories) ** 2;
  if (totals.na > tg.sodium) score += 2 * ((totals.na - tg.sodium) / tg.sodium) ** 2;
  if (totals.s > tg.satFat) score += 2 * ((totals.s - tg.satFat) / tg.satFat) ** 2;
  if (totals.fb < tg.fiber) score += 0.5 * (1 - totals.fb / tg.fiber) ** 2;
  return score;
}

// Which recipes can go in each slot. Easy = 30 minutes or less; if that leaves too few
// for a slot, that slot uses every recipe of the right type.
export function dayPools(recipes, opts = {}) {
  const ok = (r) => r.nutri && r.nutri.k >= 15 && (r.nutri.cov ?? 1) >= 0.75 && (!opts.filter || opts.filter(r));
  const usable = recipes.filter(ok);
  const pools = {};
  const relaxed = [];
  for (const slot of DAY_SLOTS) {
    const all = usable.filter((r) => slot.types.includes(r.type));
    const easy = opts.easy ? all.filter((r) => r.totalMinutes && r.totalMinutes <= EASY_MINUTES) : all;
    pools[slot.key] = easy.length >= 3 ? easy : all;
    if (opts.easy && easy.length < 3 && all.length) relaxed.push(slot.label);
  }
  return { pools, relaxed, usable: usable.length };
}

const sample = (arr, n, rand) => {
  if (arr.length <= n) return arr;
  const out = new Set();
  while (out.size < n) out.add(arr[Math.floor(rand() * arr.length)]);
  return [...out];
};

// Pick a recipe for every slot so the whole day lands as close to MyPlate as it can.
// current: { slotKey: recipe } to start from; locked: Set of slot keys to keep.
export function buildDay(pools, calories = 2000, opts = {}) {
  const rand = opts.random || Math.random;
  const locked = opts.locked || new Set();
  const tries = opts.tries || 4;
  const perSlot = opts.sample || 120;
  const pickOf = (slot, r) => (r ? { slot: slot.key, recipe: r, n: r.nutri, portion: slotPortion(r.nutri, slot, calories) } : null);
  const extras = opts.extras || [];
  const scoreOf = (day) => dayScore(dayTotals([...Object.values(day), ...extras]), calories);
  let best = null;
  let bestScore = Infinity;
  for (let t = 0; t < tries; t++) {
    const day = {};
    for (const slot of DAY_SLOTS) {
      const keep = opts.current && opts.current[slot.key];
      if (keep && (locked.has(slot.key) || t === 0)) day[slot.key] = pickOf(slot, keep);
      else {
        const pool = pools[slot.key] || [];
        day[slot.key] = pickOf(slot, pool.length ? pool[Math.floor(rand() * pool.length)] : null);
      }
    }
    // Improve one slot at a time, a few rounds.
    for (let round = 0; round < 3; round++) {
      let changed = false;
      for (const slot of DAY_SLOTS) {
        if (locked.has(slot.key)) continue;
        const used = new Set(Object.values(day).filter((x) => x && x.slot !== slot.key).map((x) => x.recipe.slug));
        let here = scoreOf(day);
        for (const r of sample(pools[slot.key] || [], perSlot, rand)) {
          if (used.has(r.slug) || (day[slot.key] && day[slot.key].recipe.slug === r.slug)) continue;
          const before = day[slot.key];
          day[slot.key] = pickOf(slot, r);
          const s = scoreOf(day);
          if (s < here - 1e-9) { here = s; changed = true; } else day[slot.key] = before;
        }
      }
      if (!changed) break;
    }
    const s = scoreOf(day);
    if (s < bestScore) { best = { ...day }; bestScore = s; }
  }
  return { day: best, score: bestScore };
}

// Offer a different recipe for one slot: one of the best few that isn't already in the day.
export function swapSlot(day, slotKey, pools, calories = 2000, rand = Math.random, extras = []) {
  const slot = DAY_SLOTS.find((s) => s.key === slotKey);
  const used = new Set(Object.values(day).filter(Boolean).map((x) => x.recipe.slug));
  const ranked = (pools[slotKey] || []).filter((r) => !used.has(r.slug)).map((r) => {
    const pick = { slot: slotKey, recipe: r, n: r.nutri, portion: slotPortion(r.nutri, slot, calories) };
    return { pick, s: dayScore(dayTotals([...Object.values({ ...day, [slotKey]: pick }), ...extras]), calories) };
  }).sort((a, b) => a.s - b.s).slice(0, 10);
  if (!ranked.length) return day;
  return { ...day, [slotKey]: ranked[Math.floor(rand() * ranked.length)].pick };
}

// Fortified soy milk: the dairy-free way to fill MyPlate's dairy group (1 cup counts as 1 cup of dairy).
// Values from the USDA table for 1 cup, worked out the same way as any recipe.
export function soyMilkExtra(calories = 2000) {
  const n = nutritionSummary(estimateNutrition(['1 cup unsweetened soy milk'], 1));
  return { slot: 'soymilk', n, portion: plateTargets(calories).dairy };
}

// Easy ways to close the gaps that are left.
export function dayTips(totals, calories) {
  const tg = plateTargets(calories);
  const tips = [];
  const short = (key) => totals.groups[key] < tg[key] * 0.8;
  if (short('veg')) tips.push('Vegetables: add a side salad, or a cup of raw carrots, cucumber or bell pepper with a meal.');
  if (short('fruit')) tips.push('Fruit: add an apple, a banana, an orange or a cup of berries.');
  if (short('grains')) tips.push('Grains: add a GF grain to a meal, like ½ cup of rice, a corn tortilla or a slice of GF toast.');
  if (short('protein')) tips.push('Protein: add an egg, a handful of nuts or ½ cup of beans.');
  if (short('dairy')) tips.push('Dairy: have a cup of milk or yogurt with a meal. If you\'re dairy-free, fortified soy milk or soy yogurt counts. Almond and oat milk don\'t.');
  if (totals.na > tg.sodium) tips.push(`Sodium is over ${tg.sodium.toLocaleString()} mg: go light on added salt, soy sauce and tamari.`);
  if (totals.k < calories * 0.85) tips.push('A bit low on calories: have a bigger portion or add a snack.');
  if (totals.k > calories * 1.15) tips.push('A bit over on calories: have a smaller portion at dinner.');
  return tips;
}

// ---------- Cups to grams ----------
// Shows an ingredient in grams (or ml for liquids), using the same USDA weights as the
// nutrition estimate. Spoons, cans, cloves and counts stay as they are, since metric
// recipes use those too. Returns null when there's nothing to change.
const ML_PER_TSP = 4.92892;
const LIQUID_FOODS = new Set(['water', 'broth', 'almond milk', 'soy milk', 'coconut milk', 'coconut water', 'wine', 'coffee/tea',
  'lime/lemon juice', 'pineapple juice', 'vinegar', 'cider vinegar', 'balsamic vinegar', 'oil', 'tamari', 'fish sauce',
  'worcestershire', 'hot sauce', 'maple syrup', 'tomato sauce', 'marinara', 'enchilada sauce', 'dressing', 'teriyaki sauce']);
const LIQUID_WORDS = /\b(milk|broth|stock|water|juice|wine|vinegar|oil|cream|coffee|tea|syrup|soda|sauce|aminos|beer|liqueur|rum|vodka|brine|dressing|kombucha|lemonade)\b/i;
const METRIC_VOLUME = new Set(['cup', 'fl oz', 'pint', 'quart', 'gallon']);

function roundMetric(v, kind) {
  if (kind === 'g' && v >= 1000) return { n: String(Math.round(v / 100) / 10), u: 'kg' };
  if (kind === 'ml' && v >= 1000) return { n: String(Math.round(v / 100) / 10), u: 'l' };
  let n;
  if (kind === 'ml') n = v >= 100 ? Math.round(v / 10) * 10 : v >= 10 ? Math.round(v / 5) * 5 : Math.max(1, Math.round(v));
  else n = v >= 100 ? Math.round(v / 5) * 5 : v >= 10 ? Math.round(v) : Math.max(0.5, Math.round(v * 2) / 2);
  return { n: String(n), u: kind };
}

export function metricText(line, factor = 1) {
  const ing = parseIngredient(line);
  if (!ing || ing.qty == null || !ing.unit) return null;
  const u = ing.unit;
  let perUnit = null;
  let kind = 'g';
  if (NUTRI_WEIGHT_G[u] && u !== 'g' && u !== 'kg') perUnit = NUTRI_WEIGHT_G[u];
  else if (u === 'stick' && /butter/i.test(ing.name)) perUnit = 113;
  else if (METRIC_VOLUME.has(u)) {
    const hit = lineToGrams(line);
    const liquid = (hit.food && LIQUID_FOODS.has(hit.food.id)) || (!hit.food && LIQUID_WORDS.test(ing.name));
    const mid = ing.qtyMax != null ? (ing.qty + ing.qtyMax) / 2 : ing.qty;
    if (liquid) { perUnit = NUTRI_VOLUME_TSP[u] * ML_PER_TSP; kind = 'ml'; }
    else if (hit.grams > 0 && mid > 0) perUnit = hit.grams / mid;
    // Not a liquid, and no weight on file for it: leave it in cups rather than guess.
  }
  if (!perUnit) return null;
  const a = roundMetric(ing.qty * factor * perUnit, kind);
  if (ing.qtyMax == null) return `${a.n} ${a.u} ${ing.name}`;
  const b = roundMetric(ing.qtyMax * factor * perUnit, kind);
  return a.u === b.u ? `${a.n}–${b.n} ${b.u} ${ing.name}` : `${a.n} ${a.u}–${b.n} ${b.u} ${ing.name}`;
}

// Oven temperatures in a step, in Celsius: "350°F" -> "175°C". Steps that already
// give Celsius are left alone.
const toC = (f) => Math.round(((Number(f) - 32) * 5) / 9 / 10) * 10; // to the nearest 10, the way oven dials read
export function metricTemps(text) {
  const s = String(text || '');
  if (/\d\s*°\s*C\b|degrees\s*(C|Celsius)\b/i.test(s)) return s;
  return s
    .replace(/\b(\d{3})\s*(?:-|–|to)\s*(\d{3})\s*(?:°|º|degrees)?\s*(?:F\b|Fahrenheit\b)/gi, (_, a, b) => `${toC(a)}–${toC(b)}°C`)
    .replace(/\b(\d{3})\s*(?:°|º|degrees)?\s*(?:F\b|Fahrenheit\b)/gi, (_, f) => `${toC(f)}°C`)
    .replace(/\b(\d{3})\s*(?:°|º)(?!\s*C)/g, (_, f) => `${toC(f)}°C`);
}
