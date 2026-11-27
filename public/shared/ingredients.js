// Ingredient parsing, scaling, shopping lists and "what can I make" matching.
// Shared by the browser (public/app.js) and the server (functions/).

const UNICODE_FRACTIONS = {
  '¼': 0.25, '½': 0.5, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125, '⅜': 0.375,
  '⅝': 0.625, '⅞': 0.875, '⅕': 0.2, '⅖': 0.4, '⅗': 0.6, '⅘': 0.8, '⅙': 1 / 6, '⅚': 5 / 6,
};

// canonical unit -> aliases
const UNIT_ALIASES = {
  tsp: ['teaspoons', 'teaspoon', 'tsps', 'tsp', 't'],
  tbsp: ['tablespoons', 'tablespoon', 'tbsps', 'tbsp', 'tbs', 'tbl', 'T'],
  cup: ['cups', 'cup', 'c'],
  'fl oz': ['fluid ounces', 'fluid ounce', 'fl oz', 'fl. oz.', 'fl. oz'],
  pint: ['pints', 'pint', 'pt'],
  quart: ['quarts', 'quart', 'qt'],
  gallon: ['gallons', 'gallon', 'gal'],
  ml: ['milliliters', 'milliliter', 'millilitres', 'millilitre', 'ml'],
  l: ['liters', 'liter', 'litres', 'litre', 'l'],
  oz: ['ounces', 'ounce', 'oz'],
  lb: ['pounds', 'pound', 'lbs', 'lb'],
  g: ['grams', 'gram', 'g'],
  kg: ['kilograms', 'kilogram', 'kg'],
  clove: ['cloves', 'clove'],
  can: ['cans', 'can'],
  jar: ['jars', 'jar'],
  package: ['packages', 'package', 'pkg', 'packets', 'packet', 'envelopes', 'envelope'],
  stick: ['sticks', 'stick'],
  slice: ['slices', 'slice'],
  bunch: ['bunches', 'bunch'],
  head: ['heads', 'head'],
  sprig: ['sprigs', 'sprig'],
  pinch: ['pinches', 'pinch'],
  dash: ['dashes', 'dash'],
  piece: ['pieces', 'piece'],
};
const UNIT_LOOKUP = {};
for (const [canon, list] of Object.entries(UNIT_ALIASES)) {
  for (const a of list) UNIT_LOOKUP[a.toLowerCase()] = canon;
}
// 't' and 'T' are ambiguous once lowercased; resolve case-sensitively.
const CASE_SENSITIVE = { t: 'tsp', T: 'tbsp' };

const VOLUME_TSP = { tsp: 1, tbsp: 3, cup: 48, 'fl oz': 6, pint: 96, quart: 192, gallon: 768, ml: 0.202884, l: 202.884 };
const WEIGHT_G = { g: 1, kg: 1000, oz: 28.3495, lb: 453.592 };

const DESCRIPTORS = new Set([
  'chopped', 'minced', 'diced', 'sliced', 'grated', 'shredded', 'crushed', 'peeled', 'fresh',
  'freshly', 'large', 'small', 'medium', 'finely', 'roughly', 'thinly', 'coarsely', 'packed',
  'softened', 'melted', 'cold', 'warm', 'hot', 'room', 'temperature', 'divided', 'optional',
  'to', 'taste', 'about', 'plus', 'more', 'for', 'serving', 'garnish', 'trimmed', 'halved',
  'quartered', 'cubed', 'drained', 'rinsed', 'beaten', 'lightly', 'heaping', 'level', 'whole',
  'boneless', 'skinless', 'ripe', 'very', 'and', 'or', 'of', 'a', 'an', 'the', 'into', 'pieces',
  'cut', 'inch', 'thick', 'thin', 'extra', 'virgin', 'unsalted', 'salted', 'dried', 'frozen',
  'canned', 'cooked', 'uncooked', 'raw', 'organic', 'pitted', 'seeded', 'stemmed', 'zested',
  'juiced', 'squeezed', 'loosely', 'firmly', 'well', 'such', 'as', 'like', 'your', 'favorite',
  'store', 'bought', 'homemade', 'good', 'quality', 'lukewarm', 'toasted',
]);
// Words that stay even though they look like descriptors when they are the main item.
const KEEP_IF_ALONE = new Set(['ground']);

// Never count these as "missing" when matching what you have.
export const STAPLES = ['salt', 'pepper', 'black pepper', 'kosher salt', 'sea salt', 'water', 'ice', 'cooking spray'];
const STAPLE_WORDS = new Set(['salt', 'pepper', 'black', 'kosher', 'sea', 'water', 'ice', 'cooking', 'spray']);
export function isStaple(key) {
  const words = String(key || '').split(' ').filter(Boolean);
  return words.length > 0 && words.every((w) => STAPLE_WORDS.has(w));
}
function plural(word) {
  if (/(s|x|ch|sh)$/.test(word)) return word;
  if (/(tomato|potato)$/.test(word)) return word + 'es';
  if (/[^aeiou]y$/.test(word)) return word.slice(0, -1) + 'ies';
  return word + 's';
}

const CATEGORIES = [
  ['Produce', ['apple', 'avocado', 'banana', 'basil', 'bean sprout', 'bell pepper', 'berr', 'broccoli', 'cabbage', 'carrot', 'cauliflower', 'celery', 'cilantro', 'corn', 'cucumber', 'dill', 'eggplant', 'garlic', 'ginger', 'grape', 'green bean', 'green onion', 'herb', 'jalapeno', 'jalapeño', 'kale', 'leek', 'lemon', 'lettuce', 'lime', 'mango', 'mint', 'mushroom', 'onion', 'orange', 'parsley', 'pea', 'peach', 'pear', 'pineapple', 'potato', 'pumpkin', 'radish', 'rosemary', 'sage', 'scallion', 'shallot', 'spinach', 'squash', 'strawberr', 'sweet potato', 'thyme', 'tomato', 'zucchini', 'arugula', 'chive', 'blueberr', 'raspberr']],
  ['Meat & seafood', ['bacon', 'beef', 'chicken', 'chorizo', 'cod', 'fish', 'ham', 'lamb', 'pork', 'prosciutto', 'salmon', 'sausage', 'shrimp', 'steak', 'tilapia', 'tuna', 'turkey', 'pepperoni', 'meatball']],
  ['Dairy & eggs', ['butter', 'buttermilk', 'cheddar', 'cheese', 'cream', 'egg', 'feta', 'half and half', 'milk', 'mozzarella', 'parmesan', 'ricotta', 'sour cream', 'yogurt', 'ghee']],
  ['Bakery & bread', ['bagel', 'bread', 'bun', 'pita', 'roll', 'tortilla', 'naan', 'croissant']],
  ['Spices & seasonings', ['allspice', 'bay leaf', 'cardamom', 'cayenne', 'chili powder', 'cinnamon', 'clove', 'coriander', 'cumin', 'curry', 'garlic powder', 'italian seasoning', 'nutmeg', 'onion powder', 'oregano', 'paprika', 'pepper flake', 'red pepper flake', 'seasoning', 'turmeric', 'vanilla', 'black pepper', 'salt']],
  ['Frozen', ['frozen', 'ice cream']],
  ['Pantry', ['baking powder', 'baking soda', 'bean', 'broth', 'chickpea', 'chocolate', 'cocoa', 'coconut milk', 'cornstarch', 'flour', 'honey', 'jam', 'ketchup', 'lentil', 'maple', 'mayonnaise', 'mustard', 'noodle', 'nut', 'oat', 'oil', 'olive', 'pasta', 'spaghetti', 'macaroni', 'penne', 'linguine', 'fettuccine', 'lasagna', 'peanut butter', 'quinoa', 'rice', 'salsa', 'sauce', 'stock', 'sugar', 'syrup', 'tomato paste', 'vinegar', 'yeast', 'xanthan', 'almond', 'walnut', 'pecan', 'raisin', 'crumb', 'cracker', 'chip']],
];
export const CATEGORY_ORDER = ['Produce', 'Meat & seafood', 'Dairy & eggs', 'Bakery & bread', 'Frozen', 'Pantry', 'Spices & seasonings', 'Other'];

function replaceUnicodeFractions(s) {
  return s.replace(/(\d)?\s*([¼½¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚])/g, (_, whole, frac) => {
    const v = (whole ? Number(whole) : 0) + UNICODE_FRACTIONS[frac];
    return ' ' + String(Math.round(v * 1000) / 1000);
  }).replace(/⁄/g, '/');
}

function parseNumberToken(tok) {
  if (/^\d+\/\d+$/.test(tok)) {
    const [a, b] = tok.split('/').map(Number);
    return b ? a / b : null;
  }
  if (/^\d*\.?\d+$/.test(tok)) return Number(tok);
  return null;
}

// Read a leading quantity like "1", "1 1/2", "1.5", "1/2", "2-3", "2 to 3".
function readQuantity(text) {
  const m = text.match(/^\s*(\d+\s+\d+\/\d+|\d+\/\d+|\d*\.?\d+)(\s*(?:-|–|—|to)\s*(\d+\s+\d+\/\d+|\d+\/\d+|\d*\.?\d+))?/);
  if (!m) return { qty: null, rest: text.trim() };
  const toNum = (s) => s.trim().split(/\s+/).reduce((sum, t) => sum + (parseNumberToken(t) || 0), 0);
  const qty = toNum(m[1]);
  const qtyMax = m[3] ? toNum(m[3]) : null;
  return { qty, qtyMax, rest: text.slice(m[0].length).trim() };
}

function singular(word) {
  if (word.length <= 3) return word;
  if (/(ss|us|is)$/.test(word)) return word;
  if (/ies$/.test(word)) return word.slice(0, -3) + 'y';
  if (/(tomato|potato)es$/.test(word)) return word.slice(0, -2);
  if (/(ch|sh|x)es$/.test(word)) return word.slice(0, -2);
  if (/oes$/.test(word)) return word.slice(0, -1);
  if (/leaves$/.test(word)) return word.slice(0, -6) + 'leaf';
  if (/s$/.test(word)) return word.slice(0, -1);
  return word;
}

// The simplified name used to compare ingredients ("2 large Tomatoes, diced" -> "tomato").
export function ingredientKey(name) {
  let s = String(name || '').toLowerCase();
  s = s.replace(/\([^)]*\)/g, ' ');           // drop parentheses
  s = s.split(/[,;]/)[0];                     // drop notes after a comma
  s = s.replace(/[^a-zÀ-ɏ\s-]/g, ' ');
  const words = s.split(/\s+/).filter(Boolean);
  let kept = words.filter((w) => !DESCRIPTORS.has(w));
  if (!kept.length) kept = words.filter((w) => KEEP_IF_ALONE.has(w));
  return kept.map(singular).join(' ').trim();
}

// "1 1/2 cups all-purpose flour, sifted" ->
// { text, qty: 1.5, qtyMax: null, unit: 'cup', name: 'all-purpose flour, sifted', key: 'all-purpose flour' }
export function parseIngredient(line) {
  const text = String(line || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  let work = replaceUnicodeFractions(text).trim();
  const { qty, qtyMax, rest } = readQuantity(work);
  work = rest;
  let unit = null;
  // size in parentheses after the number, e.g. "1 (15 oz) can beans"
  const paren = work.match(/^\(([^)]*)\)\s*/);
  let parenNote = '';
  if (paren) { parenNote = paren[0]; work = work.slice(paren[0].length); }
  const um = work.match(/^([A-Za-z.]+(?:\s+oz\.?)?)\b\.?\s*/);
  if (um) {
    const raw = um[1].replace(/\.$/, '');
    const canon = CASE_SENSITIVE[raw] || UNIT_LOOKUP[raw.toLowerCase()];
    if (canon && !(raw.length === 1 && qty == null)) {
      unit = canon;
      work = work.slice(um[0].length);
    }
  }
  work = work.replace(/^of\s+/i, '');
  const name = (parenNote + work).trim() || text;
  return { text, qty: qty ?? null, qtyMax: qtyMax ?? null, unit, name, key: ingredientKey(work || text) };
}

const NICE_FRACTIONS = [[0, ''], [0.125, '⅛'], [0.25, '¼'], [1 / 3, '⅓'], [0.5, '½'], [2 / 3, '⅔'], [0.75, '¾'], [1, '']];

export function formatQty(n) {
  if (n == null || isNaN(n)) return '';
  if (n >= 20) return String(Math.round(n));
  if (n >= 10) return String(Math.round(n * 2) / 2).replace('.5', '½');
  let whole = Math.floor(n + 1e-9);
  const frac = n - whole;
  let best = NICE_FRACTIONS[0];
  let diff = Infinity;
  for (const f of NICE_FRACTIONS) {
    const d = Math.abs(frac - f[0]);
    if (d < diff) { diff = d; best = f; }
  }
  if (best[0] === 1) whole += 1;
  const out = (whole ? String(whole) : '') + best[1];
  return out || (n > 0 ? '⅛' : '0');
}

const UNIT_PLURAL = { cup: 'cups', clove: 'cloves', can: 'cans', jar: 'jars', package: 'packages', stick: 'sticks', slice: 'slices', bunch: 'bunches', head: 'heads', sprig: 'sprigs', pinch: 'pinches', dash: 'dashes', piece: 'pieces', pint: 'pints', quart: 'quarts', gallon: 'gallons' };
export function unitLabel(unit, qty) {
  if (!unit) return '';
  return qty != null && qty > 1 && UNIT_PLURAL[unit] ? UNIT_PLURAL[unit] : unit;
}

// Show an ingredient at a different scale. Falls back to the original text.
export function scaleIngredient(ing, factor) {
  if (!ing) return '';
  if (ing.qty == null || factor === 1) return ing.text;
  const q = formatQty(ing.qty * factor);
  const qMax = ing.qtyMax != null ? '–' + formatQty(ing.qtyMax * factor) : '';
  const u = unitLabel(ing.unit, ing.qty * factor);
  return [q + qMax, u, ing.name].filter(Boolean).join(' ');
}

export function categoryFor(key) {
  const k = ' ' + (key || '') + ' ';
  // Check these first so "cornstarch" isn't filed with corn, or "garlic powder" with garlic.
  if (/starch|baking powder|baking soda|sauce|broth|stock|paste|flour|yeast|sugar|honey|syrup|vinegar|oil\b/.test(k)) return 'Pantry';
  if (/powder|dried|ground (cumin|cinnamon|ginger|nutmeg|coriander|cloves?)|seasoning|flake|\bspice/.test(k)) return 'Spices & seasonings';
  for (const [cat, words] of CATEGORIES) {
    if (words.some((w) => k.includes(' ' + w) || k.includes(w + ' ') || k.includes(w))) return cat;
  }
  return 'Other';
}

function toBase(qty, unit) {
  if (unit && VOLUME_TSP[unit] != null) return { family: 'volume', amount: qty * VOLUME_TSP[unit] };
  if (unit && WEIGHT_G[unit] != null) return { family: 'weight', amount: qty * WEIGHT_G[unit] };
  return { family: unit || 'count', amount: qty };
}

function prettyVolume(tsp) {
  if (tsp >= 48 / 4) return { qty: tsp / 48, unit: 'cup' };
  if (tsp >= 3) return { qty: tsp / 3, unit: 'tbsp' };
  return { qty: tsp, unit: 'tsp' };
}
function prettyWeight(g, metric) {
  if (metric) return g >= 1000 ? { qty: g / 1000, unit: 'kg' } : { qty: g, unit: 'g' };
  const oz = g / 28.3495;
  return oz >= 16 ? { qty: oz / 16, unit: 'lb' } : { qty: oz, unit: 'oz' };
}

// "(15 oz) black beans, drained" -> "black beans"
function displayName(ing) {
  const n = String(ing.name || '').replace(/\([^)]*\)/g, ' ').split(/[,;]/)[0].replace(/\s+/g, ' ').trim();
  return n || ing.key;
}

// items: [{ ing: parsedIngredient, factor, recipe: title }]
// Returns [{ category, items: [{ id, label, sources: [titles] }] }]
export function buildShoppingList(items) {
  const groups = new Map();
  for (const { ing, factor = 1, recipe } of items) {
    if (!ing || !ing.key) continue;
    if (isStaple(ing.key)) continue;
    const base = ing.qty != null ? toBase(ing.qty * factor, ing.unit) : null;
    const id = ing.key + '|' + (base ? base.family : 'none');
    if (!groups.has(id)) {
      groups.set(id, { key: ing.key, name: displayName(ing), family: base ? base.family : null, amount: 0, metric: false, noQty: !base, sources: new Set(), samples: [] });
    }
    const g = groups.get(id);
    if (base) g.amount += base.amount;
    if (ing.unit === 'g' || ing.unit === 'kg') g.metric = true;
    g.sources.add(recipe);
    g.samples.push(ing.name);
  }
  const cats = new Map();
  for (const g of groups.values()) {
    let label;
    if (g.noQty) {
      label = g.samples[0];
    } else if (g.family === 'volume') {
      const p = prettyVolume(g.amount);
      label = `${formatQty(p.qty)} ${unitLabel(p.unit, p.qty)} ${g.name}`;
    } else if (g.family === 'weight') {
      const p = prettyWeight(g.amount, g.metric);
      label = `${p.unit === 'g' ? Math.round(p.qty) : formatQty(p.qty)} ${p.unit} ${g.name}`;
    } else if (g.family === 'count') {
      label = `${formatQty(g.amount)} ${g.amount > 1 && g.name === g.key ? plural(g.name) : g.name}`;
    } else {
      label = `${formatQty(g.amount)} ${unitLabel(g.family, g.amount)} ${g.name}`;
    }
    const cat = categoryFor(g.key);
    if (!cats.has(cat)) cats.set(cat, []);
    cats.get(cat).push({ id: g.key + '|' + (g.family || 'none'), label, sources: [...g.sources] });
  }
  return CATEGORY_ORDER.filter((c) => cats.has(c)).map((c) => ({
    category: c,
    items: cats.get(c).sort((a, b) => a.label.localeCompare(b.label)),
  }));
}

function haveIt(key, pantryKeys) {
  const words = key.split(' ');
  return pantryKeys.some((p) => {
    if (!p) return false;
    if (p === key) return true;
    const pw = p.split(' ');
    // "chicken" in your kitchen covers "chicken thigh"; "cheddar cheese" covers "cheese".
    return pw.every((w) => words.includes(w)) || words.every((w) => pw.includes(w));
  });
}

// recipes: [{ slug, title, ingredientKeys: [...] }], pantry: ['eggs', 'butter', ...]
// Returns recipes sorted by how much you already have.
export function matchRecipes(recipes, pantry) {
  const pantryKeys = pantry.map(ingredientKey).filter(Boolean);
  return recipes.map((r) => {
    const keys = [...new Set((r.ingredientKeys || []).filter((k) => k && !isStaple(k)))];
    const missing = keys.filter((k) => !haveIt(k, pantryKeys));
    const have = keys.length - missing.length;
    return { ...r, have, total: keys.length, missing, score: keys.length ? have / keys.length : 0 };
  }).filter((r) => r.total > 0 && r.have > 0)
    // Fewest missing first, then the ones that use the most of what you have.
    .sort((a, b) => a.missing.length - b.missing.length || b.have - a.have || a.title.localeCompare(b.title));
}

// ---------- Gluten-free (GF) and dairy-free (DF) swaps ----------
// Each rule: what to look for, what not to confuse it with, and what to use instead.
// Matching is by words in the ingredient line, so treat results as reminders, not guarantees.
const NOT_GF_SAFE = /gluten[- ]free|\bgf\b/;
const NOT_DF_SAFE = /dairy[- ]free|non[- ]?dairy|\bvegan\b|plant[- ]based|\bdf\b/;
const ALT_FLOURS = /(almond|coconut|rice|tapioca|oat|corn|potato|chickpea|cassava|sorghum|buckwheat|teff|millet|arrowroot|quinoa|banana|tiger ?nut)\s+(flour|meal|starch)/;
const PLANT_MILKS = /(coconut|almond|oat|soy|rice|cashew|hemp|pea|macadamia|flax)\s*(milk|cream|yogurt|creamer|butter)/;

export const SWAP_RULES = [
  // gluten
  { diet: 'gf', name: 'soy sauce', test: /soy sauce|shoyu/, swap: 'Tamari, coconut aminos or gluten-free soy sauce', tip: 'Tamari tastes closest. Coconut aminos is sweeter and less salty.' },
  { diet: 'gf', name: 'teriyaki/hoisin/oyster sauce', test: /teriyaki|hoisin|oyster sauce|worcestershire/, not: /tamari|coconut aminos|homemade/, swap: 'A bottle labeled gluten-free', tip: 'Many of these are made with wheat or soy sauce. Check the label.' },
  { diet: 'gf', name: 'breadcrumbs', test: /bread ?crumbs?|panko|crouton|stuffing mix/, swap: 'GF breadcrumbs or panko, crushed GF crackers, or almond flour' },
  { diet: 'gf', name: 'pasta', test: /\b(pasta|spaghetti|macaroni|penne|linguine|fettuccine|rigatoni|lasagna|lasagne|ziti|rotini|fusilli|orzo|egg noodles?|ramen|udon|gnocchi)\b/, not: /rice noodle|soba.*100%|zucchini|squash/, swap: 'GF pasta (rice, corn, chickpea or lentil)', tip: 'Cook it a minute or two less than the box says so it stays firm.' },
  { diet: 'gf', name: 'couscous/bulgur/farro', test: /couscous|bulgur|farro|freekeh|wheat berr|seitan/, swap: 'Quinoa, millet or rice' },
  { diet: 'gf', name: 'flour tortillas', test: /tortilla|wraps?\b/, not: /corn tortilla/, swap: 'Corn tortillas or GF wraps' },
  { diet: 'gf', name: 'bread', test: /\b(bread|buns?|rolls?|baguette|pita|naan|bagels?|english muffins?|croissants?|brioche|hamburger buns?)\b/, not: /bread ?crumb|cornbread|egg rolls?|spring rolls?|rice paper/, swap: 'GF bread or buns' },
  { diet: 'gf', name: 'crackers', test: /cracker|graham|pretzel|cookie crumb|wafer/, swap: 'GF crackers, graham crackers or cookies' },
  { diet: 'gf', name: 'pie crust/pastry', test: /pie crust|pie shell|puff pastry|phyllo|filo|pizza dough|biscuit dough|crescent/, swap: 'A GF pie crust, pastry or pizza dough' },
  { diet: 'gf', name: 'beer', test: /\b(beer|ale|lager|stout)\b/, not: /ginger ale/, swap: 'GF beer, or broth in savory dishes' },
  { diet: 'gf', name: 'malt', test: /\bmalt\b|malted/, swap: 'Cider vinegar for malt vinegar; skip malted milk powder' },
  { diet: 'gf', name: 'oats', test: /\boats?\b|oatmeal/, not: /oat milk|oat flour/, swap: 'Oats labeled gluten-free', tip: 'Regular oats are often processed alongside wheat.' },
  { diet: 'gf', name: 'flour', test: /\bflour\b|semolina|durum|spelt|\brye\b|barley|wheat/, not: ALT_FLOURS, swap: '1:1 gluten-free flour blend (one with xanthan gum)', tip: 'Weigh it if you can. GF flours vary in how much a cup weighs. To thicken a sauce, cornstarch or arrowroot also works.' },
  // dairy
  { diet: 'df', name: 'buttermilk', test: /buttermilk/, swap: 'Plant milk with 1 tbsp lemon juice or vinegar per cup', tip: 'Let it sit 5 to 10 minutes before using.' },
  { diet: 'df', name: 'butter', test: /\bbutter\b/, not: /(peanut|almond|cashew|nut|seed|sunflower|apple|pumpkin|cocoa|cacao|shea|coconut|vegan) butter|butter ?(beans?|lettuce|nut|scotch|milk)|butternut/, swap: 'Dairy-free butter, or about ¾ as much oil', tip: 'Use stick-style dairy-free butter for baking.' },
  { diet: 'df', name: 'ghee', test: /\bghee\b/, swap: 'Oil or dairy-free butter', tip: 'Ghee has very little milk protein but is not dairy-free.' },
  { diet: 'df', name: 'cream cheese', test: /cream cheese/, swap: 'Dairy-free cream cheese' },
  { diet: 'df', name: 'sour cream', test: /sour cream|crème fraîche|creme fraiche/, swap: 'Dairy-free sour cream, or DF yogurt with a squeeze of lemon' },
  { diet: 'df', name: 'cream', test: /heavy cream|whipping cream|light cream|half[- ]and[- ]half|half & half|double cream|single cream|\bcream\b/, not: /coconut cream|cream of tartar|ice cream|cream cheese|sour cream|cream of (mushroom|chicken|celery)|creamed corn|cream sherry/, swap: 'Full-fat canned coconut milk or a dairy-free creamer' },
  { diet: 'df', name: 'cream soup', test: /cream of (mushroom|chicken|celery)/, swap: 'A dairy-free (and GF) condensed soup', tip: 'These usually have wheat flour too.' },
  { diet: 'df', name: 'evaporated or condensed milk', test: /evaporated milk|condensed milk/, swap: 'Canned coconut milk (or sweetened condensed coconut milk)' },
  { diet: 'df', name: 'milk', test: /\bmilk\b|milk powder/, not: /buttermilk|evaporated milk|condensed milk|coconut milk|milk chocolate/, swap: 'Unsweetened oat, almond or soy milk' },
  { diet: 'df', name: 'yogurt', test: /yogh?urt|kefir/, swap: 'Dairy-free yogurt (coconut, almond or oat)' },
  { diet: 'df', name: 'parmesan', test: /parmesan|parmigiano|pecorino|romano cheese|grana padano/, swap: 'Nutritional yeast or a dairy-free parmesan' },
  { diet: 'df', name: 'ricotta/cottage cheese', test: /ricotta|cottage cheese|mascarpone/, swap: 'Dairy-free ricotta or blended firm tofu' },
  { diet: 'df', name: 'cheese', test: /cheese|cheddar|mozzarella|feta|monterey|pepper jack|provolone|gouda|brie|swiss cheese|gruyere|gruyère|colby|queso|paneer|burrata|halloumi|goat cheese/, not: /cream cheese|ricotta|cottage cheese|parmesan|mascarpone|nutritional yeast/, swap: 'Dairy-free cheese', tip: 'Shreds made to melt work best on pizza and in casseroles.' },
  { diet: 'df', name: 'ice cream', test: /ice cream|gelato/, swap: 'Dairy-free ice cream' },
  { diet: 'df', name: 'chocolate', test: /milk chocolate|white chocolate|chocolate chips?|chocolate chunks?/, swap: 'Dairy-free chocolate chips', tip: 'Plain dark chocolate is often dairy-free, but check the label.' },
  { diet: 'df', name: 'whey/casein', test: /\bwhey\b|casein/, swap: 'A plant protein powder' },
];

function rulesFor(line, diet) {
  const t = ' ' + String(line || '').toLowerCase() + ' ';
  if (diet === 'gf' && NOT_GF_SAFE.test(t)) return null;
  if (diet === 'df' && (NOT_DF_SAFE.test(t) || PLANT_MILKS.test(t))) {
    // "coconut milk" is fine, but "coconut milk and 1 cup cheddar" still has cheese.
    const stripped = t.replace(PLANT_MILKS, ' ');
    if (NOT_DF_SAFE.test(t)) return null;
    return SWAP_RULES.find((r) => r.diet === diet && r.test.test(stripped) && !(r.not && r.not.test(stripped))) || null;
  }
  return SWAP_RULES.find((r) => r.diet === diet && r.test.test(t) && !(r.not && r.not.test(t))) || null;
}

// For each ingredient line, the GF and DF swaps that apply.
// Returns [{ index, line, diet: 'gf'|'df', name, swap, tip }]
export function suggestSwaps(ingredientLines) {
  const out = [];
  ingredientLines.forEach((line, index) => {
    for (const diet of ['gf', 'df']) {
      const r = rulesFor(line, diet);
      if (r) out.push({ index, line, diet, name: r.name, swap: r.swap, tip: r.tip || '' });
    }
  });
  return out;
}

// Names of ingredients that probably contain gluten (empty = probably gluten-free).
export function glutenFlags(ingredientLines) {
  return [...new Set(ingredientLines.map((l) => rulesFor(l, 'gf')).filter(Boolean).map((r) => r.name))];
}

// Names of ingredients that probably contain dairy (empty = probably dairy-free).
export function dairyFlags(ingredientLines) {
  return [...new Set(ingredientLines.map((l) => rulesFor(l, 'df')).filter(Boolean).map((r) => r.name))];
}

// ---------- Recipe types ----------
export const RECIPE_TYPES = ['Main dish', 'Side', 'Sauce & dressing', 'Soup', 'Breakfast', 'Baking', 'Dessert', 'Snack', 'Drink', 'Basics'];
const TYPE_WORDS = [
  ['Sauce & dressing', /\b(sauces?|dressings?|vinaigrette|pesto|gravy|salsa|aioli|marinade|glaze|chimichurri|condiments?|dips?|hummus|tzatziki|guacamole|relish|chutney|mayo|mayonnaise|spread|syrup|frosting|icing|compote|jam|ranch|teriyaki|bbq|barbecue)\b/],
  ['Basics', /\b(basics?|seasoning mix|spice blend|stock|pizza crust|pie crust|flour blend)\b/],
  ['Drink', /\b(drinks?|smoothies?|cocktails?|mocktails?|lemonade|latte|beverages?|punch|shake)\b/],
  ['Soup', /\b(soups?|chili|stew|chowder|bisque|broth|gumbo|pho|ramen)\b/],
  ['Dessert', /\b(desserts?|cookies?|cakes?|cupcakes?|pies?|brownies?|blondies?|ice cream|pudding|crisp|cobbler|fudge|tart|cheesecake|candy|truffles?)\b/],
  ['Breakfast', /\b(breakfast|brunch|pancakes?|waffles?|omelets?|omelettes?|oatmeal|granola|frittata|french toast|eggs benedict|hash)\b/],
  ['Baking', /\b(baking|breads?|muffins?|biscuits?|scones?|rolls|buns|focaccia|loaf|crackers?|dough)\b/],
  ['Snack', /\b(snacks?|appetizers?|starters?|bites|nachos|popcorn|energy balls?|trail mix)\b/],
  ['Side', /\b(sides?|side dish|slaw|coleslaw|mashed|roasted vegetables|rice pilaf|salad)\b/],
];

// Guess a recipe's type from its title first, then its tags.
export function guessType(title, tags = []) {
  const name = String(title || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z\s&-]/g, ' ').trim();
  const lastWord = name.split(/\s+/).pop() || '';
  // A sauce word only counts if the name ends with it: "Basil Pesto" is a sauce,
  // "Pesto Chicken Pasta" is a main dish.
  for (const [type, re] of TYPE_WORDS) {
    if (type === 'Sauce & dressing' ? re.test(lastWord) : re.test(name)) return type;
  }
  const tagText = (tags || []).join(' ').toLowerCase();
  for (const [type, re] of TYPE_WORDS) if (re.test(tagText)) return type;
  return 'Main dish';
}

// Saved recipes whose names appear in this recipe's ingredients
// ("1 cup Basil Pesto" links to your Basil Pesto recipe).
export function findUsedRecipes(ingredientLines, recipes, selfSlug) {
  const text = ' ' + ingredientLines.join(' \n ').toLowerCase().replace(/[^a-z0-9\s]/g, ' ') + ' ';
  return recipes.filter((r) => {
    if (r.slug === selfSlug) return false;
    const name = String(r.title || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    return name.length >= 5 && name.includes(' ') && text.includes(' ' + name + ' ');
  }).map((r) => r.slug);
}

export function slugify(text) {
  return String(text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70) || 'recipe';
}
