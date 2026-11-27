import {
  scaleIngredient, formatQty, buildShoppingList, matchRecipes, glutenFlags, dairyFlags, suggestSwaps,
  RECIPE_TYPES, guessType, findUsedRecipes, ingredientKey,
} from './shared/ingredients.js';
import {
  estimateNutrition, plateTargets, suggestPortion, plateTips, CALORIE_LEVELS, GROUP_INFO, PORTION_TYPES,
  dietLabels, DIET_LABELS, normalizeDiet, isJuiced, nutritionSummary, GROUP_KEYS, DAY_SLOTS, EASY_MINUTES, dayPools, buildDay,
  swapSlot, dayTotals, dayTips, slotPortion,
} from './shared/nutrition.js';

/* ================= helpers ================= */
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '');
const uid = () => Math.random().toString(36).slice(2, 10);
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

let me = null;

// Settings this browser remembers (Build my day picks, calories, diet, swaps) are kept per
// person, so two people who share a phone or tablet each get their own.
function myKey(name) { return me ? `${name}:${me.username}` : name; }
function readMine(name) { try { return localStorage.getItem(myKey(name)); } catch { return null; } }
function writeMine(name, value) { try { localStorage.setItem(myKey(name), value); } catch { /* storage off */ } }
let indexCache = null;
const recipeCache = new Map();

async function api(method, path, body) {
  const init = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch('/api/' + path, init);
  if (res.status === 401) {
    location.href = '/login' + (location.hash.startsWith('#/') ? location.hash : '');
    throw new Error('Please log in.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
  return data;
}

async function loadIndex(force = false) {
  if (!indexCache || force) {
    indexCache = (await api('GET', 'recipes')).recipes;
    indexCache.forEach((r) => { r.diet = normalizeDiet(r.diet); });
  }
  return indexCache;
}

async function getRecipe(slug, force = false) {
  if (!recipeCache.has(slug) || force) recipeCache.set(slug, (await api('GET', 'recipes/' + slug)).recipe);
  return recipeCache.get(slug);
}

function forgetRecipe(slug) {
  recipeCache.delete(slug);
  indexCache = null;
}

// My recipes: the ones each person saved. Kept on the server, so they follow you to any device.
let mineCache = null;
async function loadMine() {
  if (!mineCache) mineCache = (await api('GET', 'mine')).slugs;
  return mineCache;
}
async function changeMine(add = [], remove = []) {
  mineCache = (await api('POST', 'mine', { add, remove })).slugs;
  return mineCache;
}
// Recipes you opened lately (remembered on this device only).
function recentSlugs() { try { return JSON.parse(readMine('recent')) || []; } catch { return []; } }
function noteRecent(slug) { writeMine('recent', JSON.stringify([slug, ...recentSlugs().filter((s) => s !== slug)].slice(0, 12))); }

const canAdd = () => me && (me.role === 'owner' || me.role === 'contributor');
const canEdit = (r) => me && (me.role === 'owner' || (me.role === 'contributor' && r.addedBy === me.username));

function minutes(m) {
  if (!m) return '';
  const h = Math.floor(m / 60);
  const r = Math.round(m % 60);
  return h ? `${h} hr${r ? ' ' + r + ' min' : ''}` : `${r} min`;
}

const PLATE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4.5"/><path d="M2 4v6M4 4v6M3 10v10M22 4c-2 1-2.5 4-2.5 6.5H22V20"/></svg>';

/* ---- Cover art: drawn in code for recipes without a photo (no files, no storage) ---- */
const COVER_GROUPS = [
  [['Mexican', 'Tex-Mex'], '#B5432A'],
  [['Haitian', 'Jamaican', 'Trinidadian', 'Caribbean', 'Bahamian', 'French Caribbean'], '#0E6E8C'],
  [['Latin', 'Peruvian', 'Cuban', 'Puerto Rican', 'Dominican', 'Colombian', 'Brazilian', 'Argentine', 'Venezuelan', 'Salvadoran', 'Guatemalan'], '#8E3757'],
  [['Chinese', 'Asian', 'Thai', 'Japanese', 'Korean', 'Vietnamese', 'Filipino', 'Indonesian', 'Malaysian', 'Hawaiian', 'Indian', 'Taiwanese', 'Burmese', 'Lao', 'Cambodian'], '#9E2B2B'],
  [['Italian', 'Italian-American'], '#2F6B3A'],
  [['Spanish', 'Portuguese', 'Greek', 'Middle Eastern', 'Moroccan', 'Turkish', 'Lebanese'], '#6E5414'],
  [['American', 'Southern', 'Cajun'], '#2C4A6E'],
];
// The cuisine buttons above the recipes: a few broad groups instead of every country.
// "Latin" covers Mexican, Central and South American, and Caribbean food (Haitian, Jamaican...).
const CUISINE_GROUPS = [
  ['American', ['American', 'Southern', 'Cajun', 'Creole', 'Soul food', 'Southwestern', 'New England', 'Irish-American']],
  ['Asian', ['Asian', 'Chinese', 'Chinese-American', 'Thai', 'Japanese', 'Korean', 'Vietnamese', 'Filipino', 'Indonesian', 'Malaysian', 'Hawaiian', 'Indian', 'Taiwanese', 'Burmese', 'Lao', 'Cambodian', 'Singaporean', 'Pakistani', 'Nepali', 'Sri Lankan', 'Bangladeshi', 'Mongolian']],
  ['European', ['French', 'British', 'Irish', 'Scottish', 'German', 'Austrian', 'Swiss', 'Dutch', 'Belgian', 'Polish', 'Hungarian', 'Czech', 'Russian', 'Ukrainian', 'Eastern European', 'Swedish', 'Scandinavian', 'Norwegian', 'Danish']],
  ['Italian', ['Italian', 'Italian-American']],
  ['Latin', ['Latin', 'Mexican', 'Tex-Mex', 'Peruvian', 'Cuban', 'Puerto Rican', 'Dominican', 'Colombian', 'Brazilian', 'Argentine', 'Venezuelan', 'Salvadoran', 'Guatemalan', 'Honduran', 'Nicaraguan', 'Costa Rican', 'Panamanian', 'Chilean', 'Ecuadorian', 'Bolivian', 'Uruguayan', 'Paraguayan', 'Belizean', 'Haitian', 'Jamaican', 'Trinidadian', 'Caribbean', 'Bahamian', 'French Caribbean', 'Guyanese', 'Barbadian', 'Grenadian']],
  ['Mediterranean', ['Mediterranean', 'Spanish', 'Portuguese', 'Greek', 'Middle Eastern', 'Moroccan', 'Turkish', 'Lebanese', 'Israeli', 'Egyptian', 'Persian']],
];
const inCuisine = (r, group) => {
  const names = (CUISINE_GROUPS.find(([g]) => g === group) || [, []])[1];
  return (r.tags || []).some((t) => names.includes(t));
};
const ICONS = {
  drink: 'M18 18h28l-4 36H22z M20 30h24 M36 18l7-12',
  mug: 'M14 24h30v18a10 10 0 0 1-10 10H24a10 10 0 0 1-10-10z M44 28h4a6 6 0 0 1 0 12h-4 M22 18c-2-3 2-5 0-8 M30 18c-2-3 2-5 0-8 M38 18c-2-3 2-5 0-8',
  cake: 'M16 32h32l-4 20H20z M14 32c0-10 8-15 18-15s18 5 18 15 M32 17v-6',
  bread: 'M12 30c0-8 8-12 20-12s20 4 20 12v20H12z M24 24l-4 8 M34 24l-4 8 M44 24l-4 8',
  jar: 'M20 24h24v26a4 4 0 0 1-4 4H24a4 4 0 0 1-4-4z M22 14h20v10H22z M24 36h16',
  soup: 'M10 32h44a22 22 0 0 1-44 0z M24 24c-3-4 3-6 0-10 M32 24c-3-4 3-6 0-10 M40 24c-3-4 3-6 0-10',
  noodles: 'M10 34h44a22 22 0 0 1-44 0z M40 8L24 32 M48 10L32 33 M18 34c4-6 8 6 12 0s8 6 12 0',
  chicken: 'M46 10c8 3 11 13 7 20s-14 10-21 6L22 46 M22 46a4 4 0 1 1-6 2 M22 46a4 4 0 1 0-2 6',
  fish: 'M8 32c10-12 28-14 40 0-12 14-30 12-40 0z M48 32l10-8v16z M20 30h0.1',
  meat: 'M12 28c4-10 22-15 33-9s11 21 0 27-27 6-33-2-4-10 0-16z M42 32a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  egg: 'M12 32c0-11 12-16 21-13s17 9 15 19-13 13-21 11-15-7-15-17z M38 32a6 6 0 1 1-12 0 6 6 0 1 1 12 0',
  leaf: 'M14 50C14 26 30 14 52 12c-2 22-14 38-38 38z M14 50l20-20',
  taco: 'M8 46a24 24 0 0 1 48 0z M14 40c4-5 8 2 12-2s8 2 12-2 8 2 12-2',
  pizza: 'M32 8L10 54h44z M28 30h0.1 M36 40h0.1 M26 46h0.1',
  burger: 'M12 30a20 14 0 0 1 40 0z M10 37h44 M12 43h40v4a4 4 0 0 1-4 4H16a4 4 0 0 1-4-4z',
  fries: 'M18 30h28l-4 24H22z M22 30l-2-18 M28 30v-20 M34 30l1-19 M40 30l3-16',
  citrus: 'M32 12a20 20 0 1 1 0 40 20 20 0 1 1 0-40 M32 12v40 M14.7 22l34.6 20 M14.7 42l34.6-20',
  plate: 'M32 16a16 16 0 1 1 0 32 16 16 0 1 1 0-32 M32 23a9 9 0 1 1 0 18 9 9 0 1 1 0-18 M8 14v12 M5 14v8a3 3 0 0 0 6 0v-8 M8 26v24 M56 14c-3 3-4 8-4 14h4v22',
};
function coverIcon(r) {
  const t = (r.title || '').toLowerCase();
  const tags = r.tags || [];
  const type = r.type || 'Main dish';
  const pick = [
    [/\b(taco|tostada|quesadilla|burrito|enchilada|fajita|nacho)/, 'taco'], [/pizza|flatbread/, 'pizza'], [/burger|slider/, 'burger'],
    [/\bfries\b|tots\b/, 'fries'], [/coffee|latte|\btea\b|mocha|cafe|café|chai|matcha|cocoa|chocolate caliente|hot chocolate|golden milk/, 'mug'],
    [/noodle|pad thai|pasta|spaghetti|penne|ramen|\bpho\b|lo mein|chow mein|linguine|lasagna|zoodle|pancit/, 'noodles'],
    [/soup|stew|chili|caldo|pozole|gumbo|bisque|chowder|sopa|curry/, 'soup'],
  ].find(([re]) => re.test(t));
  if (pick) return pick[1];
  if (type === 'Drink') return /lemon|lime|limonada|limeade|citrus|orange|naranja|grapefruit/.test(t) ? 'citrus' : 'drink';
  if (type === 'Dessert') return 'cake';
  if (type === 'Baking') return /bread|muffin|biscuit|roll|loaf|tortilla|crust|dough/.test(t) ? 'bread' : 'cake';
  if (type === 'Sauce & dressing' || type === 'Basics') return 'jar';
  if (type === 'Soup') return 'soup';
  if (type === 'Breakfast' || tags.includes('Eggs')) return 'egg';
  if (tags.includes('Chicken') || tags.includes('Turkey')) return 'chicken';
  if (tags.includes('Seafood')) return 'fish';
  if (tags.some((x) => ['Beef', 'Pork', 'Lamb'].includes(x))) return 'meat';
  if (tags.some((x) => ['Vegan', 'Vegetarian', 'Tofu'].includes(x)) || type === 'Side') return 'leaf';
  return 'plate';
}
function hashStr(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function cuisineLabel(r) {
  const tags = r.tags || [];
  const group = COVER_GROUPS.find(([names]) => names.some((n) => tags.includes(n)));
  return group ? group[0].find((n) => tags.includes(n)) : '';
}
// A photo gets the same cuisine label as the cover, on a dark pill so it reads on any picture.
function photoLabel(r) {
  const label = cuisineLabel(r);
  return label ? `<span class="photo-label">${esc(label)}</span>` : '';
}

function coverArt(r) {
  const tags = r.tags || [];
  const group = COVER_GROUPS.find(([names]) => names.some((n) => tags.includes(n)));
  const color = group ? group[1] : '#1F3A2E';
  const label = group ? group[0].find((n) => tags.includes(n)) : (r.type || '');
  let h = hashStr(r.slug || r.title);
  const dots = Array.from({ length: 7 }, () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    return `<circle cx="${h % 320}" cy="${(h >>> 9) % 160}" r="${8 + ((h >>> 18) % 26)}"/>`;
  }).join('');
  const shade = (0.84 + ((hashStr(r.title) % 17) / 100)).toFixed(2);
  return `<div class="cover" style="background:${color};--shade:${shade}" role="img" aria-label="${esc(label)} ${esc((r.type || '').toLowerCase())}">
    <svg class="cover-dots" viewBox="0 0 320 160" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><g fill="#fff" fill-opacity="0.08">${dots}</g></svg>
    <svg class="cover-icon" viewBox="0 0 64 64" aria-hidden="true"><path d="${ICONS[coverIcon(r)]}" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>
    <span class="cover-label">${esc(label)}</span>
  </div>`;
}

function thumb(r) {
  const src = safeUrl(r.image);
  // The cover art is always drawn underneath, so a broken photo link just shows the cover.
  return `<div class="thumb">${coverArt(r)}${src ? `<img class="photo" src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer">${photoLabel(r)}` : ''}</div>`;
}
function fixBrokenImages(root) {
  $$('img', root).forEach((img) => img.addEventListener('error', () => {
    if (img.classList.contains('photo')) { img.nextElementSibling?.classList.contains('photo-label') && img.nextElementSibling.remove(); img.remove(); } // the cover art underneath shows instead
    else img.replaceWith(document.createRange().createContextualFragment(PLATE));
  }, { once: true }));
}

function glutenBadge(r) {
  const gf = r.gluten === 'gf' ? '<span class="badge gf">Gluten-free</span>' : '<span class="badge need">Needs GF swap</span>';
  const df = r.dairy === 'df' ? '<span class="badge gf">Dairy-free</span>' : r.dairy === 'contains' ? '<span class="badge need">Needs DF swap</span>' : '';
  return gf + df;
}

// Which swaps to show (remembered on this device).
const swapPrefs = { gf: true, df: false };
function loadSwapPrefs() {
  let saved = null;
  try { saved = JSON.parse(readMine('swapPrefs')); } catch { /* not saved yet */ }
  Object.assign(swapPrefs, { gf: true, df: false }, saved || {});
}
function loadCalories() {
  const n = Number(readMine('dailyCalories'));
  return CALORIE_LEVELS.includes(n) ? n : 2000;
}
function saveCalories(n) { writeMine('dailyCalories', String(n)); }

/* ================= nutrition panel (all worked out in the browser) ================= */
const DAILY_VALUE = { fat: 78, satFat: 20, cholesterol: 300, sodium: 2300, carbs: 275, fiber: 28, protein: 50 };
const NUTRI_ROWS = [
  ['kcal', 'Calories', '', false], ['fat', 'Total fat', 'g', false], ['satFat', 'Saturated fat', 'g', true],
  ['cholesterol', 'Cholesterol', 'mg', false], ['sodium', 'Sodium', 'mg', false], ['carbs', 'Total carbs', 'g', false],
  ['fiber', 'Fiber', 'g', true], ['sugar', 'Total sugars', 'g', true], ['protein', 'Protein', 'g', false],
];
function roundNutrient(key, v) {
  if (key === 'kcal') return Math.round(v / 5) * 5;
  if (key === 'sodium' || key === 'cholesterol') return Math.round(v / 5) * 5;
  return v < 1 ? Math.round(v * 2) / 2 : Math.round(v);
}
function groupAmount(v, unit) {
  if (v < 0.06) return 'none';
  if (v < 0.125) return 'a little';
  return formatQty(v) + ' ' + (unit === 'cup' ? (v > 1.1 ? 'cups' : 'cup') : 'oz');
}
// The classic MyPlate: fruits, grains, vegetables and protein on the plate, dairy on the side.
function plateSvg(fill) {
  const shade = (k) => Math.min(1, fill[k] || 0);
  const part = (k, d, x, y, label) => {
    const f = shade(k);
    const c = GROUP_INFO[k].color;
    return `<path d="${d}" fill="${c}" fill-opacity="${(0.18 + 0.82 * f).toFixed(2)}" stroke="#fff" stroke-width="4"/>
      <text x="${x}" y="${y}" text-anchor="middle" font-size="13" font-weight="800" fill="${f > 0.55 ? '#fff' : '#1A1A1A'}">${label}</text>`;
  };
  return `<svg class="plate" viewBox="0 0 250 200" role="img" aria-label="MyPlate showing how much of each food group one portion covers">
    <circle cx="100" cy="100" r="96" fill="#fff" stroke="#D9E2DC" stroke-width="3"/>
    ${part('fruit', 'M100 100 L100 14 A86 86 0 0 0 18 76 Z', 68, 62, 'Fruits')}
    ${part('grains', 'M100 100 L100 14 A86 86 0 0 1 184 86 Z', 136, 58, 'Grains')}
    ${part('veg', 'M100 100 L18 76 A86 86 0 0 0 112 185 Z', 60, 134, 'Veggies')}
    ${part('protein', 'M100 100 L112 185 A86 86 0 0 0 184 86 Z', 142, 140, 'Protein')}
    ${part('dairy', 'M222 40 m-24 0 a24 24 0 1 0 48 0 a24 24 0 1 0 -48 0', 222, 45, 'Dairy')}
  </svg>`;
}
function nutritionPanel(r, est, calories, diet = []) {
  const servings = Number(r.servings) || 0;
  const per = est.perServing;
  const targets = plateTargets(calories);
  const type = r.type || 'Main dish';
  const portion = suggestPortion(per.kcal, type, calories, est.groups);
  const amt = portion.servings;
  const atPortion = Object.fromEntries(Object.entries(est.groups).map(([k, v]) => [k, v * amt]));
  const share = { 'Main dish': 0.3, Soup: 0.3, Breakfast: 0.25 }[type] || 0.1;
  const fill = Object.fromEntries(Object.keys(GROUP_INFO).map((k) => [k, atPortion[k] / (targets[k] * share)]));
  const tips = plateTips(atPortion, targets, type);
  const perLabel = servings ? 'Per serving' : 'For the whole recipe';
  const rows = NUTRI_ROWS.map(([k, label, unit, sub]) => {
    const v = roundNutrient(k, per[k]);
    const dv = DAILY_VALUE[k] ? Math.round((per[k] / DAILY_VALUE[k]) * 100) + '%' : '';
    return `<tr class="${sub ? 'sub' : ''} ${k === 'kcal' ? 'cal' : ''}"><th scope="row">${label}</th><td>${v.toLocaleString()}${unit ? ' ' + unit : ''}</td><td>${dv}</td></tr>`;
  }).join('');
  const bars = Object.entries(GROUP_INFO).map(([k, g]) => {
    const have = est.groups[k];
    const pct = Math.min(100, Math.round((have / targets[k]) * 100));
    return `<div class="fg"><div class="fg-top"><span class="swatch" style="background:${g.color}"></span><strong>${g.label}</strong>
        <span class="fg-amt">${groupAmount(have, g.unit)} of ${formatQty(targets[k])} ${g.unit === 'cup' ? (targets[k] > 1 ? 'cups' : 'cup') : 'oz'} a day</span></div>
      <div class="fg-bar" role="img" aria-label="${g.label}: ${pct}% of the day"><span style="width:${Math.max(pct, have >= 0.06 ? 3 : 0)}%;background:${g.color}"></span></div></div>`;
  }).join('');
  const portionText = !servings ? '' : amt === 1
    ? `One serving is about right`
    : `Have about <strong>${formatQty(amt)} ${amt > 1 ? 'servings' : 'of a serving'}</strong>`;
  const shareWord = { 'Main dish': 'a main meal', Soup: 'a main meal', Breakfast: 'breakfast', Side: 'a side', Snack: 'a snack', Dessert: 'a dessert', Baking: 'a bread or baked treat', Drink: 'a drink', 'Sauce & dressing': 'a sauce', Basics: 'a side' }[type] || 'a meal';
  return `<section class="panel nutri-panel" id="nutrition">
    <div class="nutri-head"><h2>Nutrition</h2>
      <label class="cal-pick no-print">My daily calories
        <select id="calPick">${CALORIE_LEVELS.filter((c) => c >= 1200).map((c) => `<option value="${c}" ${c === calories ? 'selected' : ''}>${c.toLocaleString()}${c === 2000 ? ' (most adults)' : ''}</option>`).join('')}</select></label></div>
    <div class="nutri-grid">
      <div>
        <table class="nutri-table"><caption>${perLabel} <span class="muted">(estimate)</span></caption>
          <thead><tr><th scope="col"></th><th scope="col">Amount</th><th scope="col">Daily value</th></tr></thead>
          <tbody>${rows}</tbody></table>
        <p class="fine">Daily values are for a 2,000-calorie diet.</p>
      </div>
      <div class="plate-box">
        <h3>MyPlate: how much to have</h3>
        ${!servings || per.kcal < 5 ? '' : PORTION_TYPES.includes(type) ? `<p class="portion">${portionText} for ${shareWord} (about ${Math.round((per.kcal * amt) / 10) * 10} calories). ${portion.limitedBy ? `That's about ${formatQty(est.groups[portion.limitedBy] * amt)} oz of ${portion.limitedBy}, a meal's share on MyPlate. Fill the rest of the plate with vegetables${portion.limitedBy === 'protein' ? ' and a grain' : ''}.` : `On ${calories.toLocaleString()} calories a day, ${shareWord} is around ${Math.round(portion.budget / 10) * 10}.`}</p>` : `<p class="portion">This is usually part of another dish, so count it with the meal you serve it with.</p>`}
        <div class="plate-row">${plateSvg(fill)}<p class="plate-note">The plate fills in as this ${servings ? 'portion' : 'recipe'} covers more of a meal's share of each group.</p></div>
        <h3 class="fg-title">One ${servings ? 'serving' : 'batch'} gives you</h3>
        ${bars}
        ${tips.length ? `<h3>To round out the plate</h3><ul class="tips">${tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
      </div>
    </div>
    ${diet.length ? `<p class="fine"><strong>About the labels:</strong> No added sugar means no sugar, honey, syrup or sweet sauce in the list (monk fruit, stevia and allulose are fine). Keto means 10 g or less of net carbs a serving, with carbs under 20% of the calories. Diabetic-friendly means no added sugar and ${({ 'Main dish': 45, Soup: 45, Breakfast: 45, Drink: 15 })[type] ?? 30} g of carbs or less a serving. These are estimates to help you choose, not medical advice. Follow your own doctor's or dietitian's plan.</p>` : ''}
    <p class="fine">Counted ${est.counted} of ${est.considered} ingredients${est.missed.length ? ` (left out: ${est.missed.map(esc).join('; ')})` : ''}. Nutrition is estimated from USDA FoodData Central. Daily amounts follow USDA MyPlate. Brands and exact sizes will change the numbers.</p>
  </section>`;
}

// Diet labels (Keto, Diabetic-friendly, No added sugar) are worked out here in the browser
// and sent along with the recipe, so the server never has to do the nutrition math.
function withDiet(data) {
  const lines = Array.isArray(data.ingredients) ? data.ingredients.map((x) => (typeof x === 'string' ? x : x.text)) : String(data.ingredients || '').split('\n');
  const type = RECIPE_TYPES.includes(data.type) ? data.type : guessType(data.title || '', data.tags || []);
  const tags = Array.isArray(data.tags) ? data.tags : String(data.tags || '').split(',').map((t) => t.trim());
  const clean = lines.filter((l) => String(l).trim());
  const est = estimateNutrition(clean, data.servings, { juiced: isJuiced(tags, type) });
  // The per-serving summary is only useful when we know how many servings the recipe makes.
  const nutri = Number(data.servings) > 0 ? nutritionSummary(est) : null;
  return { ...data, diet: dietLabels(clean, data.servings, type, est, tags), nutri };
}

function saveSwapPrefs() { writeMine('swapPrefs', JSON.stringify(swapPrefs)); }

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 3500);
}

function openModal({ title, body, actions = [], onOpen }) {
  const root = $('#modalRoot');
  const before = document.activeElement;
  root.innerHTML = `<div class="scrim"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="mTitle">
    <h2 id="mTitle">${esc(title)}</h2><div class="stack" id="mBody">${body}</div>
    <div class="row" id="mActions"></div></div></div>`;
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const close = () => {
    document.removeEventListener('keydown', onKey);
    root.innerHTML = '';
    if (before && before.focus) before.focus();
  };
  document.addEventListener('keydown', onKey);
  const bar = $('#mActions', root);
  const all = actions.length ? actions : [{ label: 'Close', kind: 'secondary', onClick: close }];
  all.forEach((a) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ' + (a.kind || '');
    b.textContent = a.label;
    b.addEventListener('click', async () => {
      if (!a.onClick) return close();
      b.disabled = true;
      try { await a.onClick(close); } catch (e) { toast(e.message); } finally { b.disabled = false; }
    });
    bar.appendChild(b);
  });
  $('.scrim', root).addEventListener('click', (e) => { if (e.target.classList.contains('scrim')) close(); });
  if (onOpen) onOpen($('#mBody', root), close);
  const first = $('input, select, textarea, button', $('.modal', root));
  if (first) first.focus();
  return close;
}

function confirmBox(title, text, okLabel = 'Yes', danger = false) {
  return new Promise((resolve) => {
    openModal({
      title,
      body: `<p>${esc(text)}</p>`,
      actions: [
        { label: okLabel, kind: danger ? 'danger' : '', onClick: (close) => { close(); resolve(true); } },
        { label: 'Cancel', kind: 'secondary', onClick: (close) => { close(); resolve(false); } },
      ],
    });
  });
}

// Phones and tablets can send a text; computers can't, so they get Copy link and Email instead.
const IS_PHONE = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
const IS_APPLE = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
function smsHref(text) {
  return `sms:${IS_APPLE ? '&' : '?'}body=${encodeURIComponent(text)}`;
}

// Open the phone's share sheet (Messages, WhatsApp...) or, failing that, a new text message.
async function shareText(title, text) {
  if (navigator.share) {
    try { await navigator.share({ title, text }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  if (IS_PHONE) { location.href = smsHref(text); return; }
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied. Paste it into a message or email.');
  } catch {
    toast('Select the link above and copy it.');
  }
}

/* dates for meal plans (weeks start Monday, in your own time zone) */
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_NAMES = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
function ymd(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function parseYmd(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
function mondayOf(date = new Date()) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return ymd(d);
}
function addDays(s, n) { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); }
function niceDate(s, opts = { month: 'short', day: 'numeric' }) { return parseYmd(s).toLocaleDateString(undefined, opts); }
function todayKey() { return DAYS[(new Date().getDay() + 6) % 7]; }

async function getPlan(week) { return (await api('GET', 'plan?week=' + week)).plan; }
async function savePlan(plan) { return (await api('PUT', 'plan?week=' + plan.week, plan)).plan; }
// Add meals to one day of a week's plan (done on the server, on top of the latest saved plan).
async function addToPlan(week, day, items) { return (await api('POST', 'plan/add?week=' + week, { day, items })).plan; }

/* keep the screen on while cooking */
let wakeLock = null;
let wantAwake = false;
async function keepAwake(on) {
  wantAwake = on;
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch { /* not allowed right now */ }
  const note = document.getElementById('awakeNote');
  if (note) note.textContent = wakeLock ? 'screen stays on' : 'screen may turn off';
  // Older phones and some in-app browsers can't keep the screen on: say so once.
  if (on && !wakeLock && !awakeWarned) {
    awakeWarned = true;
    toast('This browser can\'t keep your screen on. Open the site in Safari or Chrome, or set Auto-Lock to Never while you cook.');
  }
}
let awakeWarned = false;
document.addEventListener('visibilitychange', () => { if (wantAwake && document.visibilityState === 'visible') keepAwake(true); });

/* ================= router ================= */
const routes = [
  [/^#?\/?$/, () => viewHome(), 'home'],
  [/^#\/recipes$/, () => viewLibrary(), 'recipes'],
  [/^#\/mine$/, () => viewMine(), 'home'],
  [/^#\/r\/([a-z0-9-]+)$/, (m) => viewRecipe(m[1]), 'recipes'],
  [/^#\/edit\/([a-z0-9-]+)$/, (m) => viewEdit(m[1]), 'recipes'],
  [/^#\/add(?:\/(link|bulk|sheet|type))?$/, (m) => viewAdd(m[1] || 'link'), 'add'],
  [/^#\/plan$/, () => viewPlan(), 'plan'],
  // The shopping list for this week: the meal plan page, scrolled down to the list.
  [/^#\/shop$/, () => { planWeek = mondayOf(); history.replaceState(null, '', '#/plan'); return viewPlan(true); }, 'plan'],
  [/^#\/day$/, () => viewDay(), 'plan'],
  [/^#\/kitchen$/, () => viewKitchen(), 'kitchen'],
  [/^#\/people$/, () => viewPeople(), 'people'],
];

// Where a recipe's "Back" link goes: the page you opened it from.
const BACK_LABELS = { '#/': 'Home', '#/recipes': 'All recipes', '#/mine': 'My recipes', '#/plan': 'Meal plan', '#/shop': 'Shopping list', '#/day': 'Build my day', '#/kitchen': 'What can I make?' };
let currentHash = '';
let recipeBack = '#/';

async function route() {
  keepAwake(false);
  if (!/^#\/r\//.test(location.hash || '')) trail.length = 0; // left the recipes: start a fresh trail
  document.body.classList.remove('print-shopping');
  const hash = location.hash || '#/';
  const onRecipe = (h) => /^#\/(r|edit)\//.test(h);
  if (onRecipe(hash) && !onRecipe(currentHash)) recipeBack = BACK_LABELS[currentHash] ? currentHash : '#/';
  currentHash = hash;
  for (const [re, fn, nav] of routes) {
    const m = hash.match(re);
    if (m) {
      $$('#nav a').forEach((a) => a.setAttribute('aria-current', a.dataset.nav === nav ? 'page' : 'false'));
      // Phones have no Recipes tab, so Home stays lit while you look at recipes.
      $('#navHome').classList.toggle('sub-current', nav === 'recipes');
      view.innerHTML = '<div class="loading">Loading…</div>';
      try {
        await fn(m);
      } catch (e) {
        view.innerHTML = `<div class="empty"><p>${esc(e.message)}</p><p><a href="#/">Back home</a></p></div>`;
      }
      return;
    }
  }
  location.hash = '#/';
}

/* ================= library ================= */
const lib = { q: '', type: 'All', cuisine: '', diet: '', by: '', sort: 'az', limit: 60 };
// A to Z, ignoring upper/lower case and accents (so "Ají" sorts with "Aji").
const abc = (x, y) => String(x).localeCompare(String(y), undefined, { sensitivity: 'base', numeric: true });
const TYPE_LABELS = { 'Main dish': 'Mains', Side: 'Sides', 'Sauce & dressing': 'Sauces & dressings', Soup: 'Soups', Breakfast: 'Breakfast', Baking: 'Baking', Dessert: 'Desserts', Snack: 'Snacks', Drink: 'Drinks', Basics: 'Basics' };

// The Diet menu: gluten-free and dairy-free come from the ingredient checks; the rest
// are the nutrition labels worked out in the browser.
const DIET_CHOICES = ['Gluten-free', 'Dairy-free', ...DIET_LABELS].sort(abc);
function matchesDiet(r, diet) {
  if (!diet) return true;
  if (diet === 'Gluten-free') return r.gluten === 'gf';
  if (diet === 'Dairy-free') return r.dairy === 'df';
  return (r.diet || []).includes(diet);
}

async function viewLibrary() {
  const recipes = await loadIndex();
  const cuisines = CUISINE_GROUPS.map(([g]) => g).filter((g) => recipes.some((r) => inCuisine(r, g)));
  if (lib.cuisine && !cuisines.includes(lib.cuisine)) lib.cuisine = '';
  const people = [...new Map(recipes.map((r) => [r.addedBy, r.addedByName || r.addedBy])).entries()].sort((x, y) => abc(x[1], y[1]));
  const typesHere = RECIPE_TYPES.filter((t) => recipes.some((r) => (r.type || 'Main dish') === t)).sort((x, y) => abc(TYPE_LABELS[x], TYPE_LABELS[y]));

  view.innerHTML = `
    <div class="page-head">
      <div><h1>Recipes</h1></div>
      ${canAdd() ? '<a class="btn" href="#/add">Add a recipe</a>' : ''}
    </div>
    <section class="finder" aria-label="Find a recipe">
      <div class="searchbox">
        <svg class="search-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M16.5 16.5L21 21" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>
        <input id="q" type="search" placeholder="${matchMedia('(max-width: 480px)').matches ? 'Search recipes' : 'Recipe, ingredient or tag'}" aria-label="Search recipes" value="${esc(lib.q)}" autocomplete="off">
        <button type="button" class="clear-q" id="clearQ" aria-label="Clear search" ${lib.q ? '' : 'hidden'}>×</button>
      </div>
      <div class="filter-row">
        <label class="pick"><span>Diet</span><select id="diet">
          ${[['', 'Any diet'], ...DIET_CHOICES.map((d) => [d, d])].map(([v, l]) => `<option value="${esc(v)}" ${lib.diet === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        ${people.length > 1 ? `<label class="pick"><span>Added by</span><select id="by"><option value="">Everyone</option>
          ${people.map(([u, n]) => `<option value="${esc(u)}" ${lib.by === u ? 'selected' : ''}>${esc(u === me.username ? 'Me' : n)}</option>`).join('')}</select></label>` : ''}
        <label class="pick"><span>Sort</span><select id="sort">
          ${[['az', 'A to Z'], ['za', 'Z to A'], ['new', 'Newest first'], ['quick', 'Quickest first']].map(([v, l]) => `<option value="${v}" ${lib.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <p class="result-count" id="count" aria-live="polite"></p>
        <button type="button" class="clear-all" id="clearAll" hidden>Clear all</button>
      </div>
      ${typesHere.length > 1 ? `<div class="type-tabs" role="group" aria-label="Filter by type">
        ${['All', ...typesHere].map((t) => `<button type="button" class="type-tab" data-type="${esc(t)}" aria-pressed="${lib.type === t}">${esc(t === 'All' ? 'Everything' : TYPE_LABELS[t])}</button>`).join('')}</div>` : ''}
      ${cuisines.length > 1 ? `<div class="chips" role="group" aria-label="Filter by cuisine">
        ${['', ...cuisines].map((c) => `<button type="button" class="chip" data-cuisine="${esc(c)}" aria-pressed="${lib.cuisine === c}">${esc(c || 'All cuisines')}</button>`).join('')}
      </div>` : ''}
    </section>
    <div class="grid" id="grid"></div>`;

  const draw = () => {
    const words = searchWords(lib.q);
    const list = recipes.filter((r) =>
      (lib.type === 'All' || (r.type || 'Main dish') === lib.type) &&
      (!lib.cuisine || inCuisine(r, lib.cuisine)) &&
      matchesDiet(r, lib.diet) &&
      (!lib.by || r.addedBy === lib.by) &&
      matchesWords(r, words));
    const by = {
      az: (x, y) => abc(x.title, y.title),
      za: (x, y) => abc(y.title, x.title),
      new: (x, y) => String(y.createdAt).localeCompare(String(x.createdAt)) || abc(x.title, y.title),
      quick: (x, y) => (x.totalMinutes || 9999) - (y.totalMinutes || 9999) || abc(x.title, y.title),
    }[lib.sort] || ((x, y) => abc(x.title, y.title));
    list.sort(by);
    const active = filtersActive();
    $('#count').textContent = !recipes.length ? '' : active
      ? `Showing ${list.length.toLocaleString()} of ${recipes.length.toLocaleString()}`
      : `${recipes.length.toLocaleString()} recipes`;
    $('#clearAll').hidden = !active;
    $('#clearQ').hidden = !lib.q;
    const grid = $('#grid');
    if (!recipes.length) {
      grid.innerHTML = `<div class="empty">No recipes yet. ${canAdd() ? '<a href="#/add">Add your first one</a>.' : 'Check back soon.'}</div>`;
      return;
    }
    if (!list.length) { grid.innerHTML = '<div class="empty">Nothing matches that. Try another word, or <button type="button" class="link-btn" id="clearAll2">clear all filters</button>.</div>'; $('#clearAll2').addEventListener('click', clearAll); return; }
    // Show recipes in pages so a big collection stays fast.
    const shown = list.slice(0, lib.limit);
    grid.innerHTML = shown.map(recipeCard).join('') +
      (list.length > shown.length ? `<div class="more-row"><button type="button" class="btn secondary" id="showMore">Show ${Math.min(60, list.length - shown.length)} more (${list.length - shown.length} left)</button></div>` : '');
    fixBrokenImages(grid);
    const more = $('#showMore');
    if (more) more.addEventListener('click', () => { lib.limit += 60; draw(); });
  };
  const resetPage = () => { lib.limit = 60; };
  const filtersActive = () => Boolean(lib.q.trim() || lib.diet || lib.cuisine || lib.by || lib.type !== 'All');
  // Clear all: search, cuisine, diet, person and type back to the start.
  function clearAll() {
    Object.assign(lib, { q: '', diet: '', cuisine: '', by: '', type: 'All' });
    $('#q').value = '';
    $('#diet').value = '';
    if ($('#by')) $('#by').value = '';
    $$('[data-type]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.type === 'All'));
    $$('[data-cuisine]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.cuisine === ''));
    resetPage(); draw();
    $('#q').focus();
  }
  draw();
  $('#q').addEventListener('input', (e) => { lib.q = e.target.value; resetPage(); draw(); });
  $('#clearQ').addEventListener('click', () => { lib.q = ''; $('#q').value = ''; resetPage(); draw(); $('#q').focus(); });
  $('#clearAll').addEventListener('click', clearAll);
  if ($('#by')) $('#by').addEventListener('change', (e) => { lib.by = e.target.value; resetPage(); draw(); });
  $('#diet').addEventListener('change', (e) => { lib.diet = e.target.value; resetPage(); draw(); });
  $('#sort').addEventListener('change', (e) => { lib.sort = e.target.value; resetPage(); draw(); });
  $$('[data-type]').forEach((b) => b.addEventListener('click', () => {
    lib.type = b.dataset.type;
    resetPage();
    $$('[data-type]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.type === lib.type));
    draw();
  }));
  $$('[data-cuisine]').forEach((b) => b.addEventListener('click', () => {
    lib.cuisine = b.dataset.cuisine;
    resetPage();
    $$('[data-cuisine]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.cuisine === lib.cuisine));
    draw();
  }));
}

/* ================= recipe cards and search (shared) ================= */
function recipeCard(r) {
  return `<a class="card" href="#/r/${esc(r.slug)}">${thumb(r)}
    <div class="card-body"><h3>${esc(r.title)}</h3>
      <div class="badges">${glutenBadge(r)}${r.totalMinutes ? `<span class="badge">${esc(minutes(r.totalMinutes))}</span>` : ''}</div>
      <div class="meta">${esc(r.type || 'Main dish')} · Added by ${esc(r.addedBy === me.username ? 'you' : r.addedByName || r.addedBy)}</div>
    </div></a>`;
}
// A small card for the rows on the home page.
function miniCard(r) {
  return `<a class="mini" href="#/r/${esc(r.slug)}">${thumb(r)}<span class="mini-title">${esc(r.title)}</span></a>`;
}
// Every word has to match somewhere: the name, a tag, an ingredient or the website.
function searchWords(q) { return String(q || '').toLowerCase().split(/\s+/).filter(Boolean); }
function matchesWords(r, words) {
  if (!words.length) return true;
  const text = [r.title, ...(r.tags || []), ...(r.ingredientKeys || []), r.site].join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
}
// Search for the home page: recipes with the words in their name first, then the rest, each A to Z.
function searchRecipes(recipes, q) {
  const words = searchWords(q);
  if (!words.length) return [];
  const inName = (r) => (words.every((w) => r.title.toLowerCase().includes(w)) ? 1 : 0);
  return recipes.filter((r) => matchesWords(r, words)).sort((x, y) => inName(y) - inName(x) || abc(x.title, y.title));
}

/* ================= home ================= */
const icon = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const MENU_ICONS = {
  add: icon('<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>'),
  book: icon('<path d="M5 5a2 2 0 0 1 2-2h12v15H7a2 2 0 0 0-2 2z"/><path d="M5 20a2 2 0 0 0 2 1h12v-3"/><path d="M9 7h6M9 11h4"/>'),
  plate: icon('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/>'),
  week: icon('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M7.5 14h2M11 14h2M14.5 14h2M7.5 17.5h2"/>'),
  cart: icon('<path d="M3 4h2.2l2.3 10.5h10.3L20 7.5H6.4"/><circle cx="9" cy="19" r="1.6"/><circle cx="17" cy="19" r="1.6"/>'),
  pot: icon('<path d="M4 10h16v4a6 6 0 0 1-6 6h-4a6 6 0 0 1-6-6z"/><path d="M2 10h20M10 4.5c0 1.5-1 1.5-1 3M15 4.5c0 1.5-1 1.5-1 3"/>'),
};
const HEART = '<svg class="heart" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.3s-7.8-4.7-7.8-10.6A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.8 2.5c0 5.9-7.8 10.6-7.8 10.6z"/></svg>';
const SEARCH_ICON = '<svg class="search-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M16.5 16.5L21 21" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';

// Home: a search box and a short "what do you want to do?" menu. Recipes only show
// up once you search, so there isn't a wall of 1,900 cards to look at first.
let homeQ = '';
async function viewHome() {
  const [recipes, mine, plan] = await Promise.all([
    loadIndex(),
    loadMine().catch(() => []),
    getPlan(mondayOf()).catch(() => null),
  ]);
  const bySlug = new Map(recipes.map((r) => [r.slug, r]));
  const myList = mine.map((s) => bySlug.get(s)).filter(Boolean).sort((x, y) => abc(x.title, y.title));
  const recent = recentSlugs().map((s) => bySlug.get(s)).filter(Boolean).slice(0, 8);
  const today = plan ? plan.days[todayKey()] || [] : [];
  const firstName = String(me.name || me.username).trim().split(/\s+/)[0];
  // A to Z, like the other menus.
  const tiles = [
    canAdd() && ['#/add', 'Add a recipe', 'Paste a link or type it in', MENU_ICONS.add],
    ['#/recipes', 'Browse recipes', 'By meal, cuisine or diet', MENU_ICONS.book],
    ['#/day', 'Build my day', 'Meals that reach MyPlate', MENU_ICONS.plate],
    ['#/plan', 'Plan my week', 'Pick meals for each day', MENU_ICONS.week],
    ['#/shop', 'Shopping list', "For this week's meals", MENU_ICONS.cart],
    ['#/kitchen', 'What can I make?', 'From what you have', MENU_ICONS.pot],
  ].filter(Boolean);

  view.innerHTML = `
    <div class="home">
      <h1 class="home-hi">Hi ${esc(firstName)}. What do you want to do?</h1>
      <div class="searchbox home-search">${SEARCH_ICON}
        <input id="hq" type="search" placeholder="Search ${recipes.length.toLocaleString()} recipes" aria-label="Search recipes" value="${esc(homeQ)}" autocomplete="off" enterkeyhint="search">
        <button type="button" class="clear-q" id="hClear" aria-label="Clear search" ${homeQ ? '' : 'hidden'}>×</button>
      </div>
      <div id="homeBody"></div>
    </div>`;

  const menu = () => `
    <nav class="tiles" aria-label="What do you want to do?">
      ${tiles.map(([href, title, sub, svg]) => `<a class="tile" href="${href}">${svg}<span><strong>${esc(title)}</strong><small>${esc(sub)}</small></span></a>`).join('')}
    </nav>
    ${today.length ? `<section class="home-sec" aria-label="Today">
      <div class="sec-head"><h2>Today</h2><a href="#/plan">Meal plan</a></div>
      <div class="mini-row">${today.map((m) => (m.slug && bySlug.has(m.slug) ? miniCard(bySlug.get(m.slug)) : `<div class="mini note"><span class="mini-title">${esc(m.title)}</span></div>`)).join('')}</div>
    </section>` : ''}
    <section class="home-sec" aria-label="My recipes">
      <div class="sec-head"><h2>My recipes</h2>${myList.length > 8 ? `<a href="#/mine">See all ${myList.length}</a>` : ''}</div>
      ${myList.length ? `<div class="mini-row">${myList.slice(0, 8).map(miniCard).join('')}</div>`
        : `<p class="home-empty">Tap <strong>${HEART} Add to My recipes</strong> on any recipe to keep it here.${canAdd() ? ' Recipes you add show up here too.' : ''}</p>`}
    </section>
    ${recent.length ? `<section class="home-sec" aria-label="Recently viewed">
      <div class="sec-head"><h2>Recently viewed</h2></div>
      <div class="mini-row">${recent.map(miniCard).join('')}</div>
    </section>` : ''}`;

  const results = () => {
    const hits = searchRecipes(recipes, homeQ);
    const shown = hits.slice(0, 24);
    if (!hits.length) return `<div class="empty">Nothing matches "${esc(homeQ.trim())}". Try another word, or <a href="#/recipes">browse all recipes</a>.</div>`;
    return `<p class="home-count" aria-live="polite">${hits.length.toLocaleString()} recipe${hits.length === 1 ? '' : 's'}</p>
      <div class="grid compact-list">${shown.map(recipeCard).join('')}</div>
      <p class="home-more"><a class="btn secondary" href="#/recipes" id="toBrowse">${hits.length > shown.length ? `See all ${hits.length.toLocaleString()} and filter them` : 'Filter by diet, meal or cuisine'}</a></p>`;
  };

  const draw = () => {
    const box = $('#homeBody');
    box.innerHTML = homeQ.trim() ? results() : menu();
    $('#hClear').hidden = !homeQ;
    fixBrokenImages(box);
    const toBrowse = $('#toBrowse');
    // Carry the search over to the full recipe list, with the other filters cleared.
    if (toBrowse) toBrowse.addEventListener('click', () => Object.assign(lib, { q: homeQ.trim(), type: 'All', cuisine: '', diet: '', by: '', limit: 60 }));
  };
  draw();
  const typed = debounce(draw, 120);
  $('#hq').addEventListener('input', (e) => { homeQ = e.target.value; typed(); });
  $('#hClear').addEventListener('click', () => { homeQ = ''; $('#hq').value = ''; draw(); $('#hq').focus(); });
}

async function viewMine() {
  const [recipes, mine] = await Promise.all([loadIndex(), loadMine()]);
  const bySlug = new Map(recipes.map((r) => [r.slug, r]));
  const list = mine.map((s) => bySlug.get(s)).filter(Boolean).sort((x, y) => abc(x.title, y.title));
  view.innerHTML = `
    <a class="back" href="#/">← Home</a>
    <div class="page-head"><div><h1>My recipes</h1>${list.length ? `<p>${list.length.toLocaleString()} saved, A to Z</p>` : ''}</div></div>
    ${list.length ? `<div class="grid compact-list">${list.map(recipeCard).join('')}</div>`
      : `<div class="empty">Nothing here yet. Tap <strong>Add to My recipes</strong> on any recipe to keep it here. <a href="#/recipes">Browse recipes</a></div>`}`;
  fixBrokenImages(view);
}

/* ================= one recipe ================= */
// Recipes you jumped through ("Griot" -> "Haitian Epis"), so you can get back.
const trail = [];
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[data-from-slug]');
  if (a) trail.push({ slug: a.dataset.fromSlug, title: a.dataset.fromTitle });
});

// Turn the names of your saved recipes inside a line of text into links.
function linkRecipes(text, linked, from) {
  let html = esc(text);
  const sorted = [...linked].sort((a, b) => b.title.length - a.title.length);
  for (const x of sorted) {
    const re = new RegExp('(' + esc(x.title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'i');
    if (re.test(html)) {
      html = html.replace(re, `<a class="prep-link" href="#/r/${esc(x.slug)}" data-from-slug="${esc(from.slug)}" data-from-title="${esc(from.title)}">$1</a>`);
    }
  }
  return html;
}
async function viewRecipe(slug) {
  const [r, all, mine] = await Promise.all([getRecipe(slug, true), loadIndex(), loadMine().catch(() => [])]);
  let inMine = mine.includes(r.slug);
  noteRecent(r.slug);
  const titleOf = new Map(all.map((x) => [x.slug, x]));
  // Saved recipes this one mentions by name ("2 cups Salsa Verde"), found fresh each time,
  // so it doesn't matter which recipe was uploaded first.
  const mentioned = findUsedRecipes([...r.ingredients.map((i) => i.text), ...r.steps], all, r.slug);
  const goesWith = [...new Set([...(r.goesWith || []), ...mentioned])].map((s) => titleOf.get(s)).filter(Boolean);
  // Came back to this recipe? Drop it from the trail. Whatever's left on top is where "Back" goes.
  if (trail.length && trail[trail.length - 1].slug === r.slug) trail.pop();
  const backTo = trail.length ? trail[trail.length - 1] : null;
  const ingText = r.ingredients.map((i) => i.text.toLowerCase()).join(' ');
  const makeFirst = goesWith.filter((x) => ingText.includes(x.title.toLowerCase()));
  const titleKey = ingredientKey(r.title);
  const usedIn = all.filter((x) => x.slug !== r.slug && !goesWith.some((g) => g.slug === x.slug) &&
    ((x.goesWith || []).includes(r.slug) || (titleKey.includes(' ') && (x.ingredientKeys || []).includes(titleKey))));
  let factor = 1;
  let cookStep = -1;
  const checked = new Set();
  const swaps = suggestSwaps(r.ingredients.map((i) => i.text));
  const hasGf = swaps.some((s) => s.diet === 'gf');
  const hasDf = swaps.some((s) => s.diet === 'df');
  const nutrition = estimateNutrition(r.ingredients.map((i) => i.text), r.servings, { juiced: isJuiced(r.tags, r.type) });
  const diet = dietLabels(r.ingredients.map((i) => i.text), r.servings, r.type || 'Main dish', nutrition);
  let calories = loadCalories();

  const draw = () => {
    const cooking = cookStep >= 0;
    const servings = r.servings ? Math.round(r.servings * factor * 10) / 10 : null;
    const img = safeUrl(r.image);
    const facts = [r.type || 'Main dish', minutes(r.totalMinutes), r.servings ? `Serves ${r.servings}` : r.yieldText, `Added by ${r.addedBy === me.username ? 'you' : r.addedByName || r.addedBy}`].filter(Boolean);
    const calFact = nutrition.perServing.kcal >= 5 ? ` · <button type="button" class="link-btn" id="toNutri">About ${Math.round(nutrition.perServing.kcal / 10) * 10} calories${r.servings ? ' a serving' : ''}</button>` : '';
    let stepNo = 0;
    view.innerHTML = `
      ${backTo ? `<a class="back" href="#/r/${esc(backTo.slug)}">← Back to ${esc(backTo.title)}</a>` : `<a class="back" href="${recipeBack}">← ${esc(BACK_LABELS[recipeBack] || 'Home')}</a>`}
      <header class="recipe-hero with-image">
        <div class="hero-text">
          <div class="badges">${glutenBadge(r)}${diet.map((d) => `<span class="badge diet">${esc(d)}</span>`).join('')}${(r.tags || []).map((t) => `<span class="badge">${esc(t)}</span>`).join('')}</div>
          <h1>${esc(r.title)}</h1>
          <p class="print-only print-meta">${[servings ? `Serves ${servings}` : r.yieldText, minutes(r.totalMinutes)].filter(Boolean).map(esc).join(' · ')}</p>
          <p class="hero-meta">${facts.map(esc).join(' · ')}${safeUrl(r.source) ? ` · <a href="${esc(r.source)}" target="_blank" rel="noopener noreferrer">${esc(r.site || 'Original recipe')}</a>` : ''}${calFact}</p>
          <div class="actions">
            <button class="btn peach" type="button" id="cook">${cooking ? 'Stop cooking mode' : 'Start cooking mode'}</button>
            <button class="btn secondary mine-btn" type="button" id="mineBtn" aria-pressed="${inMine}">${HEART}<span>${inMine ? 'In My recipes' : 'Add to My recipes'}</span></button>
            <button class="btn secondary" type="button" id="share">${IS_PHONE ? 'Text it' : 'Share'}</button>
            <button class="btn secondary" type="button" id="toPlan">Add to meal plan</button>
            <button class="btn secondary" type="button" id="print">Save as PDF</button>
            ${canEdit(r) ? '<a class="btn secondary" href="#/edit/' + esc(r.slug) + '">Edit</a><button class="btn secondary" type="button" id="del">Delete</button>' : ''}
          </div>
        </div>
        <div class="hero-img">${coverArt(r)}${img ? `<img class="photo" src="${esc(img)}" alt="" referrerpolicy="no-referrer">${photoLabel(r)}` : ''}</div>
      </header>
      ${hasGf || hasDf ? `<div class="hint no-print swap-bar" style="margin-bottom:18px">
          <span><strong>Swaps:</strong> ${[hasGf ? 'has gluten (' + esc(glutenFlags(r.ingredients.map((i) => i.text)).join(', ')) + ')' : '', hasDf ? 'has dairy (' + esc(dairyFlags(r.ingredients.map((i) => i.text)).join(', ')) + ')' : ''].filter(Boolean).join(' and ')}. Turn on swaps to see what to use instead.</span>
          <span class="chips" style="margin:0">
            ${hasGf ? `<button type="button" class="chip" id="swGf" aria-pressed="${swapPrefs.gf}">Show GF swaps</button>` : ''}
            ${hasDf ? `<button type="button" class="chip" id="swDf" aria-pressed="${swapPrefs.df}">Show DF swaps</button>` : ''}</span></div>`
        : r.gluten !== 'gf' ? '<div class="hint warn no-print" style="margin-bottom:18px"><strong>Check for gluten:</strong> marked as needing a gluten-free swap.</div>' : ''}
      ${r.description ? `<p class="lede">${esc(r.description)}</p>` : ''}
      ${makeFirst.length ? `<div class="make-first"><strong>Make first:</strong> this recipe uses ${makeFirst.map((x) => `<a class="prep-link" href="#/r/${esc(x.slug)}" data-from-slug="${esc(r.slug)}" data-from-title="${esc(r.title)}">${esc(x.title)}</a>${x.totalMinutes ? ` <span class="muted">(${esc(minutes(x.totalMinutes))})</span>` : ''}`).join(', ')}. Tap to open it. You'll get a button back to this recipe.</div>` : ''}
      <div class="cols ${cooking ? 'cook-on' : ''}">
        <section class="panel ing-panel">
          <h2>Ingredients</h2>
          <div class="scaler"><span class="label">${servings ? 'Servings' : 'Batch size'}</span>
            <button type="button" id="less" aria-label="Make less">−</button>
            <output aria-live="polite">${servings ? esc(String(servings)) : '×' + esc(formatQty(factor))}</output>
            <button type="button" id="more" aria-label="Make more">+</button></div>
          ${r.ingredients.map((ing, k) => {
            const mine = swaps.filter((s) => s.index === k && swapPrefs[s.diet]);
            return `<div class="ing"><input type="checkbox" id="ing${k}" ${checked.has(k) ? 'checked' : ''}><label for="ing${k}">${linkRecipes(scaleIngredient(ing, factor), goesWith, r)}
              ${mine.map((s) => `<span class="swap"><span class="swap-tag">${s.diet.toUpperCase()} swap</span> ${esc(s.swap)}${s.tip ? `<span class="swap-tip">${esc(s.tip)}</span>` : ''}</span>`).join('')}</label></div>`;
          }).join('')}
        </section>
        <section class="panel steps-panel">
          <h2>Steps</h2>
          ${cooking ? `<div class="cook-bar"><span>Step ${cookStep + 1} of ${r.steps.length} · <span id="awakeNote">${wakeLock ? 'screen stays on' : 'keeping screen on…'}</span></span>
            <button class="btn small" type="button" id="prev" ${cookStep === 0 ? 'disabled' : ''}>Back</button>
            <button class="btn small" type="button" id="next">${cookStep === r.steps.length - 1 ? 'Done' : 'Next step'}</button></div>` : ''}
          ${r.steps.map((s, k) => (/:$/.test(s) && s.length < 60
            ? `<div class="step section">${esc(s)}</div>`
            : `<div class="step ${k === cookStep ? 'current' : ''}" data-step="${k}" role="button" tabindex="0"><span class="n">${++stepNo}</span><span>${linkRecipes(s, goesWith, r)}</span></div>`)).join('')}
          ${r.notes ? `<div class="notes-box"><h3>Notes</h3><p class="notes">${esc(r.notes)}</p></div>` : ''}
          ${goesWith.length || usedIn.length ? `<div class="goes-with">
            ${goesWith.length ? `<h3>Goes with</h3><div class="chips">${goesWith.map((x) => `<a class="chip" href="#/r/${esc(x.slug)}" data-from-slug="${esc(r.slug)}" data-from-title="${esc(r.title)}">${esc(x.title)}</a>`).join('')}</div>` : ''}
            ${usedIn.length ? `<h3>Used in</h3><div class="chips">${usedIn.map((x) => `<a class="chip" href="#/r/${esc(x.slug)}" data-from-slug="${esc(r.slug)}" data-from-title="${esc(r.title)}">${esc(x.title)}</a>`).join('')}</div>` : ''}
          </div>` : ''}
        </section>
      </div>
      ${nutritionPanel(r, nutrition, calories, diet)}`;
    fixBrokenImages(view);
    const calPick = $('#calPick');
    if (calPick) calPick.addEventListener('change', () => {
      calories = Number(calPick.value); saveCalories(calories);
      const y = window.scrollY; draw(); window.scrollTo(0, y);
      $('#calPick').focus();
    });
    const toNutri = $('#toNutri');
    if (toNutri) toNutri.addEventListener('click', () => $('#nutrition').scrollIntoView({ behavior: 'smooth', block: 'start' }));

    $$('.ing input').forEach((c, k) => c.addEventListener('change', () => { c.checked ? checked.add(k) : checked.delete(k); }));
    const swGf = $('#swGf');
    if (swGf) swGf.addEventListener('click', () => { swapPrefs.gf = !swapPrefs.gf; saveSwapPrefs(); draw(); });
    const swDf = $('#swDf');
    if (swDf) swDf.addEventListener('click', () => { swapPrefs.df = !swapPrefs.df; saveSwapPrefs(); draw(); });
    $('#less').addEventListener('click', () => {
      if (r.servings) factor = Math.max(1 / r.servings, (Math.round(r.servings * factor) - 1) / r.servings);
      else factor = Math.max(0.5, factor - 0.5);
      draw();
    });
    $('#more').addEventListener('click', () => {
      factor = r.servings ? (Math.round(r.servings * factor) + 1) / r.servings : factor + 0.5;
      draw();
    });
    $('#cook').addEventListener('click', () => { cookStep = cooking ? -1 : 0; keepAwake(cookStep >= 0); draw(); });
    $$('[data-step]').forEach((b) => b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); b.click(); } }));
    $$('[data-step]').forEach((b) => b.addEventListener('click', (e) => {
      if (e.target.closest('a')) return; // a recipe link inside the step
      cookStep = Number(b.dataset.step);
      keepAwake(true);
      draw();
      const cur = $('.step.current');
      if (cur) cur.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }));
    if (cooking) {
      $('#prev').addEventListener('click', () => { cookStep--; draw(); $('.step.current').scrollIntoView({ block: 'center', behavior: 'smooth' }); });
      $('#next').addEventListener('click', () => {
        if (cookStep === r.steps.length - 1) { cookStep = -1; keepAwake(false); toast('Enjoy!'); } else cookStep++;
        draw();
        const cur = $('.step.current');
        if (cur) cur.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    }
    $('#print').addEventListener('click', () => window.print());
    $('#mineBtn').addEventListener('click', async () => {
      const btn = $('#mineBtn');
      const show = () => { btn.setAttribute('aria-pressed', inMine); btn.lastElementChild.textContent = inMine ? 'In My recipes' : 'Add to My recipes'; };
      inMine = !inMine;
      show();
      btn.disabled = true;
      try {
        await changeMine(inMine ? [r.slug] : [], inMine ? [] : [r.slug]);
        toast(inMine ? 'Added to My recipes.' : 'Taken out of My recipes.');
      } catch (e) {
        inMine = !inMine;
        show();
        toast(e.message);
      } finally {
        btn.disabled = false;
      }
    });
    $('#share').addEventListener('click', () => shareRecipe(r));
    $('#toPlan').addEventListener('click', () => addToPlanModal(r));
    const del = $('#del');
    if (del) del.addEventListener('click', async () => {
      if (!(await confirmBox('Delete this recipe?', `"${r.title}" will be removed for everyone. It stays in your GitHub history if you ever need it back.`, 'Delete', true))) return;
      await api('DELETE', 'recipes/' + r.slug, {});
      forgetRecipe(r.slug);
      if (inMine) changeMine([], [r.slug]).catch(() => {});
      toast('Recipe deleted.');
      location.hash = '#/';
    });
  };
  draw();
}

// A recipe's permanent address. Only people with a login can open it; anyone who isn't
// logged in goes to the login page first and then straight to the recipe.
function recipeLink(slug) {
  return `${location.origin}/#/r/${encodeURIComponent(slug)}`;
}

function shareRecipe(r) {
  const url = recipeLink(r.slug);
  const text = `${r.title}: ${url}`;
  // Phones: straight to the share sheet (Messages, WhatsApp, email...).
  if (IS_PHONE && navigator.share) {
    navigator.share({ title: r.title, text: r.title, url }).catch(() => {});
    return;
  }
  openModal({
    title: IS_PHONE ? 'Text this recipe' : 'Share this recipe',
    body: `<p>This is the recipe's own link. Only people with a login to your recipe box can open it. If they're not logged in, they log in first and then land on the recipe.</p>
      <a class="link-box" href="${esc(url)}">${esc(url)}</a>
      <div class="row">
        ${IS_PHONE ? `<a class="btn" href="${esc(smsHref(text))}">Text it</a>` : ''}
        <button class="btn ${IS_PHONE ? 'secondary' : ''}" type="button" id="copyIt">Copy link</button>
        ${IS_PHONE ? '' : `<a class="btn secondary" href="mailto:?subject=${esc(encodeURIComponent(r.title))}&amp;body=${esc(encodeURIComponent(text))}">Email it</a>`}
      </div>
      ${IS_PHONE ? '' : '<p class="fine">To text it from a computer, copy the link and paste it into a message on your phone, or use Messages on a Mac.</p>'}`,
    actions: [{ label: 'Close', kind: 'secondary' }],
    onOpen: (body) => {
      $('#copyIt', body).addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(url); toast('Link copied.'); } catch { toast('Press and hold the link above to copy it.'); }
      });
    },
  });
}

function addToPlanModal(r, preset = {}) {
  const thisWeek = mondayOf();
  const weeks = [0, 1, 2, 3].map((n) => addDays(thisWeek, n * 7));
  openModal({
    title: 'Add to meal plan',
    body: `<p><strong>${esc(r.title)}</strong></p>
      <div class="row">
        <div class="field"><label for="pw">Week</label><select id="pw">${weeks.map((w, i) => `<option value="${w}" ${preset.week === w ? 'selected' : ''}>${i === 0 ? 'This week' : i === 1 ? 'Next week' : 'Week of ' + esc(niceDate(w))}</option>`).join('')}</select></div>
        <div class="field"><label for="pd">Day</label><select id="pd">${DAYS.map((d) => `<option value="${d}" ${(preset.day || todayKey()) === d ? 'selected' : ''}>${DAY_NAMES[d]}</option>`).join('')}</select></div>
        <div class="field"><label for="ps">Servings</label><input id="ps" type="number" min="1" max="100" inputmode="numeric" value="${esc(r.servings || '')}" placeholder="As written"></div>
      </div>`,
    actions: [
      {
        label: 'Add',
        onClick: async (close) => {
          const day = $('#pd').value;
          await addToPlan($('#pw').value, day, [{ id: uid(), slug: r.slug, title: r.title, servings: Number($('#ps').value) || null }]);
          close();
          toast(`Added to ${DAY_NAMES[day]}.`);
        },
      },
      { label: 'Cancel', kind: 'secondary' },
    ],
  });
}

/* ================= recipe editor ================= */
function editorHTML(r = {}) {
  const type = r.type || guessType(r.title, r.tags);
  const ingText = (r.ingredients || []).map((i) => (typeof i === 'string' ? i : i.text)).join('\n');
  return `
    <form id="editor" class="stack" novalidate>
      <div class="field"><label for="eTitle">Title</label><input id="eTitle" value="${esc(r.title || '')}" required></div>
      <div class="row">
        <div class="field"><label for="eServ">Servings</label><input id="eServ" type="number" min="1" inputmode="numeric" value="${esc(r.servings || '')}"></div>
        <div class="field"><label for="eMin">Total time (minutes)</label><input id="eMin" type="number" min="1" inputmode="numeric" value="${esc(r.totalMinutes || '')}"></div>
        <div class="field"><label for="eGf">Gluten</label><select id="eGf">
          <option value="" ${!r.gluten ? 'selected' : ''}>Decide from ingredients</option>
          <option value="gf" ${r.gluten === 'gf' ? 'selected' : ''}>Gluten-free</option>
          <option value="contains" ${r.gluten === 'contains' ? 'selected' : ''}>Needs GF swap</option></select></div>
        <div class="field"><label for="eDf">Dairy</label><select id="eDf">
          <option value="" ${!r.dairy ? 'selected' : ''}>Decide from ingredients</option>
          <option value="df" ${r.dairy === 'df' ? 'selected' : ''}>Dairy-free</option>
          <option value="contains" ${r.dairy === 'contains' ? 'selected' : ''}>Needs DF swap</option></select></div>
      </div>
      <div class="row">
        <div class="field"><label for="eType">Type</label><select id="eType">${[...RECIPE_TYPES].sort(abc).map((t) => `<option ${t === type ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
        <div class="field"><label for="eGoes">Goes with</label>
          <div class="row" style="flex-wrap:nowrap;gap:8px"><input id="eGoes" list="eGoesList" placeholder="Search your recipes"><button class="btn secondary small" type="button" id="eGoesAdd">Add</button></div>
          <datalist id="eGoesList"></datalist></div>
      </div>
      <div class="chips" id="eGoesChips" style="margin:-6px 0 0"></div>
      <div class="field"><label for="eTags">Tags</label><input id="eTags" value="${esc((r.tags || []).join(', '))}" placeholder="Dinner, Quick, Chicken"><span class="help">Separate with commas.</span></div>
      <div class="field"><label for="eIng">Ingredients</label><textarea id="eIng" rows="9" placeholder="2 cups GF flour&#10;1 tsp salt">${esc(ingText)}</textarea><span class="help">One per line.</span></div>
      <div class="hint warn hidden" id="eGfNote"></div>
      <div class="field"><label for="eSteps">Steps</label><textarea id="eSteps" rows="9">${esc((r.steps || []).join('\n'))}</textarea><span class="help">One step per line.</span></div>
      <div class="field"><label for="eNotes">Notes</label><textarea id="eNotes" rows="3" style="min-height:90px">${esc(r.notes || '')}</textarea></div>
      <div class="row">
        <div class="field"><label for="eImg">Photo link</label><input id="eImg" type="url" value="${esc(r.image || '')}" placeholder="https://"></div>
        <div class="field"><label for="eSrc">Original recipe link</label><input id="eSrc" type="url" value="${esc(r.source || '')}" placeholder="https://"></div>
      </div>
      <p class="error hidden" id="eErr" role="alert"></p>
      <div class="row"><button class="btn" type="submit" id="eSave">Save recipe</button><a class="btn secondary" href="${r.slug ? '#/r/' + esc(r.slug) : '#/'}">Cancel</a></div>
    </form>`;
}

function bindEditor(base, onSave) {
  const form = $('#editor');
  // "Goes with" picker
  const goes = new Set(base.goesWith || []);
  let all = [];
  const drawGoes = () => {
    $('#eGoesChips').innerHTML = [...goes].map((s) => {
      const r = all.find((x) => x.slug === s);
      return r ? `<button type="button" class="chip" data-ungo="${esc(s)}" aria-label="Remove ${esc(r.title)}">${esc(r.title)} <span class="x" aria-hidden="true">×</span></button>` : '';
    }).join('');
    $$('[data-ungo]').forEach((b) => b.addEventListener('click', () => { goes.delete(b.dataset.ungo); drawGoes(); }));
  };
  loadIndex().then((list) => {
    all = list.filter((x) => x.slug !== base.slug);
    $('#eGoesList').innerHTML = [...all].sort((x, y) => abc(x.title, y.title)).map((x) => `<option value="${esc(x.title)}"></option>`).join('');
    drawGoes();
  }).catch(() => {});
  const addGoes = () => {
    const v = $('#eGoes').value.trim().toLowerCase();
    const hit = all.find((x) => x.title.toLowerCase() === v) || all.find((x) => x.title.toLowerCase().includes(v));
    if (!v) return;
    if (!hit) { toast('No saved recipe by that name.'); return; }
    goes.add(hit.slug);
    $('#eGoes').value = '';
    drawGoes();
  };
  $('#eGoesAdd').addEventListener('click', addGoes);
  $('#eGoes').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addGoes(); } });
  const note = $('#eGfNote');
  const checkGf = () => {
    // The check is delayed while typing; skip it if the editor is already gone (saved or left).
    if (!note.isConnected || !$('#eIng')) return;
    const lines = $('#eIng').value.split('\n');
    const g = glutenFlags(lines);
    const d = dairyFlags(lines);
    note.classList.toggle('hidden', !g.length && !d.length);
    note.innerHTML = [g.length ? `<strong>Possible gluten:</strong> ${esc(g.join(', '))}.` : '', d.length ? `<strong>Possible dairy:</strong> ${esc(d.join(', '))}.` : '']
      .filter(Boolean).join(' ') + ' Swaps will show on the recipe page.';
  };
  checkGf();
  $('#eIng').addEventListener('input', debounce(checkGf, 300));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#eErr');
    err.classList.add('hidden');
    const data = {
      ...base,
      title: $('#eTitle').value.trim(),
      servings: Number($('#eServ').value) || null,
      totalMinutes: Number($('#eMin').value) || null,
      type: $('#eType').value,
      goesWith: [...goes],
      gluten: $('#eGf').value || undefined,
      dairy: $('#eDf').value || undefined,
      tags: $('#eTags').value.split(',').map((t) => t.trim()).filter(Boolean),
      ingredients: $('#eIng').value.split('\n').map((x) => x.trim()).filter(Boolean),
      steps: $('#eSteps').value.split('\n').map((x) => x.trim()).filter(Boolean),
      notes: $('#eNotes').value,
      image: $('#eImg').value.trim(),
      source: $('#eSrc').value.trim(),
    };
    if (!data.title) { err.textContent = 'Give the recipe a title.'; err.classList.remove('hidden'); $('#eTitle').focus(); return; }
    const btn = $('#eSave');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      await onSave(data);
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save recipe';
    }
  });
}

async function viewEdit(slug) {
  const r = await getRecipe(slug, true);
  if (!canEdit(r)) throw new Error('Only the person who added this recipe, or the owner, can edit it.');
  view.innerHTML = `<div class="narrow-page"><a class="back" href="#/r/${esc(slug)}">← Back to recipe</a>
    <div class="page-head"><h1>Edit recipe</h1></div>${editorHTML(r)}</div>`;
  const base = { slug: r.slug, description: r.description, yieldText: r.yieldText, site: r.site, goesWith: r.goesWith || [] };
  bindEditor(base, async (data) => {
    await api('PUT', 'recipes/' + slug, withDiet(data));
    forgetRecipe(slug);
    toast('Saved.');
    location.hash = '#/r/' + slug;
  });
}

/* ================= add recipes ================= */
async function viewAdd(tab) {
  if (!canAdd()) throw new Error("Your account can view recipes but can't add them.");
  const tabs = [['link', 'From a link'], ['bulk', 'Lots of links'], ['sheet', 'Spreadsheet'], ['type', 'Type it in']];
  view.innerHTML = `<div class="narrow-page">
    <div class="page-head"><div><h1>Add recipes</h1><p>Paste links from recipe sites, upload a spreadsheet, or type in your own.</p></div></div>
    <nav class="tabs" aria-label="Ways to add">${tabs.map(([k, l]) => `<a href="#/add/${k}" aria-current="${tab === k ? 'page' : 'false'}">${l}</a>`).join('')}</nav>
    <div id="addBody"></div></div>`;
  const body = $('#addBody');
  const saveOne = async (data) => {
    const { recipe } = await api('POST', 'recipes', withDiet(data));
    indexCache = null;
    changeMine([recipe.slug]).catch(() => {}); // recipes you add go into My recipes
    toast('Saved.');
    location.hash = '#/r/' + recipe.slug;
  };

  if (tab === 'link') {
    body.innerHTML = `<form id="linkForm" class="row" novalidate>
        <div class="field"><label for="url">Recipe link</label><input id="url" type="url" inputmode="url" placeholder="https://www.example.com/best-tacos" required></div>
        <button class="btn" type="submit" id="go">Get recipe</button></form>
      <p class="error hidden" id="linkErr" role="alert" style="margin-top:12px"></p>
      <div id="editorWrap" style="margin-top:22px"></div>`;
    $('#linkForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = $('#url').value.trim();
      const err = $('#linkErr');
      err.classList.add('hidden');
      if (!url) return;
      const go = $('#go');
      go.disabled = true;
      go.textContent = 'Reading the page…';
      try {
        const { recipe } = await api('POST', 'scrape', { url });
        const dupe = await findBySource(recipe.source);
        $('#editorWrap').innerHTML = `${dupe ? `<div class="hint warn" style="margin-bottom:16px">You already saved this one: <a href="#/r/${esc(dupe.slug)}">${esc(dupe.title)}</a>.</div>` : ''}
          <div class="hint" style="margin-bottom:16px">Check it over, fix anything that looks off, then save.</div>${editorHTML(recipe)}`;
        bindEditor({ description: recipe.description, yieldText: recipe.yieldText, site: recipe.site }, saveOne);
      } catch (ex) {
        err.innerHTML = `${esc(ex.message)} <a href="#/add/type">Type it in</a>`;
        err.classList.remove('hidden');
      } finally {
        go.disabled = false;
        go.textContent = 'Get recipe';
      }
    });
  }

  if (tab === 'type') {
    body.innerHTML = editorHTML({});
    bindEditor({}, saveOne);
  }

  if (tab === 'bulk') {
    body.innerHTML = `<div class="stack">
      <div class="field"><label for="links">Recipe links</label><textarea id="links" rows="8" placeholder="Paste one link per line"></textarea>
        <span class="help">Up to 50 at a time. Each one takes a few seconds.</span></div>
      <div class="row"><button class="btn" type="button" id="startBulk">Get recipes</button></div>
      <div id="batch"></div></div>`;
    $('#startBulk').addEventListener('click', async () => {
      const urls = [...new Set($('#links').value.split(/\s+/).map((x) => x.trim()).filter((x) => /^https?:\/\//i.test(x)))].slice(0, 50);
      if (!urls.length) { toast('Paste at least one link that starts with http.'); return; }
      $('#startBulk').disabled = true;
      const items = urls.map((url) => ({ url, state: 'wait', include: false }));
      const batch = createBatch($('#batch'), items);
      for (const item of items) {
        item.state = 'working';
        batch.draw();
        try {
          const { recipe } = await api('POST', 'scrape', { url: item.url });
          item.recipe = recipe;
          item.dupe = await findBySource(recipe.source);
          item.state = 'ready';
          item.include = !item.dupe;
        } catch (e) {
          item.state = 'failed';
          item.error = e.message;
        }
        batch.draw();
      }
      $('#startBulk').disabled = false;
    });
  }

  if (tab === 'sheet') {
    body.innerHTML = `<div class="stack">
      <div class="hint">Use one row per recipe. Columns: <strong>title, type, ingredients, steps, tags, servings, minutes, source, notes</strong>.
        Put each ingredient and step on its own line inside the cell, or separate them with <strong>|</strong>. Save as CSV from Excel, Numbers or Google Sheets.</div>
      <div class="row"><button class="btn secondary" type="button" id="tpl">Download template</button></div>
      <div class="field"><label for="csv">Spreadsheet file (.csv)</label><input id="csv" type="file" accept=".csv,text/csv"></div>
      <div id="batch"></div></div>`;
    $('#tpl').addEventListener('click', () => {
      const csv = 'title,ingredients,steps,tags,servings,minutes,source,notes\n' +
        '"Easy Black Bean Tacos","8 corn tortillas|2 cans black beans|1 tsp cumin|1 cup shredded cheese","Warm the beans with the cumin.|Fill the tortillas and add cheese.","Dinner, Quick",4,20,,\n';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      a.download = 'recipe-template.csv';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    });
    $('#csv').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const rows = parseCSV(await file.text());
      if (rows.length < 2) { toast("That file doesn't have any recipe rows."); return; }
      const head = rows[0].map((h) => h.trim().toLowerCase());
      const col = (names) => head.findIndex((h) => names.includes(h));
      const c = {
        title: col(['title', 'name', 'recipe']), ing: col(['ingredients', 'ingredient']), steps: col(['steps', 'instructions', 'directions', 'method']),
        tags: col(['tags', 'tag', 'category', 'categories']), serv: col(['servings', 'serves', 'yield']), min: col(['minutes', 'time', 'total minutes', 'total time']),
        src: col(['source', 'url', 'link']), notes: col(['notes', 'note']), type: col(['type', 'course', 'recipe type']),
        photo: col(['photo', 'photo link', 'image', 'image url', 'picture']),
      };
      if (c.title < 0) { toast('The first row needs a "title" column.'); return; }
      const split = (v) => String(v || '').split(/\r?\n|\s*\|\s*/).map((x) => x.trim()).filter(Boolean);
      const get = (row, i) => (i >= 0 ? (row[i] || '').trim() : '');
      const items = rows.slice(1).filter((row) => row.some((x) => x.trim())).slice(0, 2000).map((row) => {
        const recipe = {
          title: get(row, c.title), ingredients: split(get(row, c.ing)), steps: split(get(row, c.steps)),
          tags: get(row, c.tags).split(',').map((t) => t.trim()).filter(Boolean),
          servings: parseInt(get(row, c.serv), 10) || null, totalMinutes: parseInt(get(row, c.min), 10) || null,
          source: get(row, c.src), notes: get(row, c.notes), image: safeUrl(get(row, c.photo)),
          type: RECIPE_TYPES.find((t) => t.toLowerCase() === get(row, c.type).toLowerCase()) || undefined,
        };
        const ok = recipe.title && (recipe.ingredients.length || recipe.steps.length);
        return { url: file.name, recipe, state: ok ? 'ready' : 'failed', error: ok ? '' : 'Needs a title and ingredients or steps', include: !!ok };
      });
      createBatch($('#batch'), items).draw();
    });
  }
}

async function findBySource(source) {
  if (!source) return null;
  const norm = (u) => String(u || '').replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/$/, '');
  return (await loadIndex()).find((r) => r.source && norm(r.source) === norm(source)) || null;
}

// A list of recipes waiting to be saved together (from links or a spreadsheet).
function createBatch(container, items) {
  const draw = () => {
    const ready = items.filter((i) => i.state === 'ready' && i.include);
    const done = items.filter((i) => i.state === 'ready' || i.state === 'failed' || i.state === 'saved').length;
    container.innerHTML = `
      <p class="muted">${done} of ${items.length} checked · ${ready.length} selected to save</p>
      <ul class="bulk-list">${items.map((it, k) => {
        const label = { wait: ['Waiting', 'wait'], working: ['Reading…', 'wait'], ready: [it.dupe ? 'Already saved' : 'Ready', it.dupe ? 'bad' : ''], failed: ['Failed', 'bad'], saved: ['Saved', ''] }[it.state];
        return `<li>
          ${it.state === 'ready' ? `<input type="checkbox" data-k="${k}" ${it.include ? 'checked' : ''} aria-label="Save ${esc(it.recipe.title)}">` : '<span style="width:22px"></span>'}
          <div class="grow"><div class="title">${esc(it.recipe ? it.recipe.title : it.url)}</div>
            <div class="url">${esc(it.state === 'failed' ? it.error : it.recipe ? `${it.recipe.ingredients.length} ingredients · ${it.recipe.steps.length} steps${it.recipe.tags.length ? ' · ' + it.recipe.tags.slice(0, 4).join(', ') : ''}` : it.url)}</div></div>
          <span class="status ${label[1]}">${label[0]}</span></li>`;
      }).join('')}</ul>
      ${ready.length ? `<button class="btn" type="button" id="saveBatch">Save ${ready.length} recipe${ready.length === 1 ? '' : 's'}</button>` : ''}`;
    $$('[data-k]', container).forEach((cb) => cb.addEventListener('change', () => { items[Number(cb.dataset.k)].include = cb.checked; draw(); }));
    const btn = $('#saveBatch', container);
    if (btn) btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Saving…';
      const queue = items.filter((i) => i.state === 'ready' && i.include);
      let saved = 0;
      const newSlugs = [];
      const problems = [];
      try {
        for (let i = 0; i < queue.length; i += 25) {
          const chunk = queue.slice(i, i + 25);
          const res = await api('POST', 'recipes/bulk', { recipes: chunk.map((x) => withDiet(x.recipe)) });
          saved += res.saved.length;
          newSlugs.push(...res.saved.map((x) => x.slug));
          problems.push(...res.failed);
          chunk.forEach((x) => {
            const bad = res.failed.find((f) => f.title === x.recipe.title);
            if (bad) { x.state = 'failed'; x.error = bad.error; } else { x.state = 'saved'; }
          });
        }
      } catch (e) {
        problems.push({ error: e.message });
      }
      indexCache = null;
      if (newSlugs.length) changeMine(newSlugs).catch(() => {}); // recipes you add go into My recipes
      draw();
      toast(`Saved ${saved} recipe${saved === 1 ? '' : 's'}${problems.length ? `, ${problems.length} had problems` : ''}.`);
    });
  };
  return { draw };
}

function parseCSV(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/* ================= meal plan ================= */
let planWeek = mondayOf();

async function viewPlan(toShopping = false) {
  const [plan, recipes] = await Promise.all([getPlan(planWeek), loadIndex()]);
  const thisWeek = mondayOf();
  const save = async () => { try { await savePlan(plan); } catch (e) { toast(e.message); } };
  const saveSoon = debounce(save, 600);

  const drawWeek = () => {
    $('#weekGrid').innerHTML = DAYS.map((d, i) => {
      const date = addDays(planWeek, i);
      const isToday = date === ymd(new Date());
      return `<section class="day ${isToday ? 'today' : ''}" aria-label="${DAY_NAMES[d]}">
        <h3>${DAY_NAMES[d].slice(0, 3)} <small>${esc(niceDate(date))}</small></h3>
        ${plan.days[d].map((m) => `<div class="meal">
          ${m.slug ? `<a href="#/r/${esc(m.slug)}">${esc(m.title)}</a>` : `<strong>${esc(m.title)}</strong>`}
          <div class="meal-row"><span>${m.servings ? (Number.isInteger(m.servings) && m.servings > 1 ? 'Serves ' + esc(m.servings) : esc(formatQty(m.servings)) + (m.servings > 1 ? ' servings' : ' serving')) : ''}</span><button type="button" data-remove="${d}|${esc(m.id)}" aria-label="Remove ${esc(m.title)}">Remove</button></div></div>`).join('')}
        <button class="btn ghost small add-meal" type="button" data-add="${d}">+ Add</button></section>`;
    }).join('');
    $$('[data-remove]').forEach((b) => b.addEventListener('click', async () => {
      const [d, id] = b.dataset.remove.split('|');
      plan.days[d] = plan.days[d].filter((m) => m.id !== id);
      drawWeek();
      await save();
      drawShopping();
    }));
    $$('[data-add]').forEach((b) => b.addEventListener('click', () => pickMeal(b.dataset.add)));
  };

  const pickMeal = (day) => {
    let chosen = null;
    openModal({
      title: `Add to ${DAY_NAMES[day]}`,
      body: `<div class="field"><label for="pq">Find a recipe</label><input id="pq" type="search" placeholder="Search your recipes"></div>
        <div class="picker-list" id="pl"></div>
        <div class="field"><label for="pfree">Or just write something</label><input id="pfree" placeholder="Leftovers, pizza night out…"></div>
        <div class="field"><label for="pserv">Servings</label><input id="pserv" type="number" min="1" inputmode="numeric" placeholder="As written"></div>`,
      onOpen: (body) => {
        const list = $('#pl', body);
        const draw = () => {
          const q = $('#pq', body).value.trim().toLowerCase();
          const hits = recipes.filter((r) => !q || r.title.toLowerCase().includes(q) || (r.tags || []).join(' ').toLowerCase().includes(q)).slice(0, 40);
          list.innerHTML = hits.length ? hits.map((r) => `<button type="button" data-slug="${esc(r.slug)}" aria-pressed="${chosen && chosen.slug === r.slug}">${esc(r.title)}</button>`).join('') : '<p class="muted">No recipes match.</p>';
          $$('[data-slug]', list).forEach((b) => b.addEventListener('click', () => {
            chosen = recipes.find((r) => r.slug === b.dataset.slug);
            $('#pserv', body).value = chosen.servings || '';
            $('#pfree', body).value = '';
            draw();
          }));
        };
        $('#pq', body).addEventListener('input', draw);
        $('#pfree', body).addEventListener('input', () => { if ($('#pfree', body).value) { chosen = null; draw(); } });
        draw();
      },
      actions: [
        {
          label: 'Add',
          onClick: async (close) => {
            const free = $('#pfree').value.trim();
            if (!chosen && !free) { toast('Pick a recipe or type something.'); return; }
            plan.days[day].push({ id: uid(), slug: chosen ? chosen.slug : null, title: chosen ? chosen.title : free, servings: Number($('#pserv').value) || null });
            close();
            drawWeek();
            await save();
            drawShopping();
          },
        },
        { label: 'Cancel', kind: 'secondary' },
      ],
    });
  };

  let lastList = [];
  const drawShopping = async () => {
    const box = $('#shopping');
    const entries = DAYS.flatMap((d) => plan.days[d]).filter((m) => m.slug);
    const items = [];
    const missing = [];
    for (const m of entries) {
      try {
        const r = await getRecipe(m.slug);
        const factor = m.servings && r.servings ? m.servings / r.servings : 1;
        r.ingredients.forEach((ing) => items.push({ ing, factor, recipe: r.title }));
      } catch {
        missing.push(m.title);
      }
    }
    lastList = buildShoppingList(items);
    const checked = new Set(plan.checked);
    box.innerHTML = `
      ${!entries.length && !plan.extras.length ? '<p class="muted">Add recipes to the week and their ingredients show up here, combined and sorted by aisle.</p>' : ''}
      ${missing.length ? `<p class="hint warn">Couldn't load: ${esc(missing.join(', '))}. They may have been deleted.</p>` : ''}
      <div class="shop">
        ${lastList.map((g, gi) => `<div class="shop-group"><h3>${esc(g.category)}</h3>
          ${g.items.map((it, ii) => `<div class="shop-item"><input type="checkbox" id="s-${gi}-${ii}" data-id="${esc(it.id)}" ${checked.has(it.id) ? 'checked' : ''}>
            <label for="s-${gi}-${ii}">${esc(it.label)}<span class="from">${esc(it.sources.join(', '))}</span></label></div>`).join('')}</div>`).join('')}
        ${plan.extras.length ? `<div class="shop-group"><h3>Extras</h3>${plan.extras.map((x) => `<div class="shop-item"><input type="checkbox" id="x-${esc(x.id)}" data-id="x:${esc(x.id)}" ${checked.has('x:' + x.id) ? 'checked' : ''}>
          <label for="x-${esc(x.id)}">${esc(x.text)}</label><button type="button" class="btn ghost small no-print" data-delx="${esc(x.id)}" aria-label="Remove ${esc(x.text)}">Remove</button></div>`).join('')}</div>` : ''}
      </div>
      <form id="extraForm" class="row no-print" style="margin-top:8px"><div class="field"><label for="extra">Add something else</label><input id="extra" placeholder="Paper towels, coffee…"></div><button class="btn secondary" type="submit">Add</button></form>`;
    $$('[data-id]', box).forEach((cb) => cb.addEventListener('change', () => {
      const s = new Set(plan.checked);
      cb.checked ? s.add(cb.dataset.id) : s.delete(cb.dataset.id);
      plan.checked = [...s];
      saveSoon();
    }));
    $$('[data-delx]', box).forEach((b) => b.addEventListener('click', async () => {
      plan.extras = plan.extras.filter((x) => x.id !== b.dataset.delx);
      await save();
      drawShopping();
    }));
    $('#extraForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = $('#extra').value.trim();
      if (!text) return;
      plan.extras.push({ id: uid(), text });
      await save();
      await drawShopping();
      $('#extra').focus();
    });
  };

  view.innerHTML = `
    <div class="page-head">
      <div><h1>Meal plan</h1><p>${planWeek === thisWeek ? 'This week' : 'Week of ' + esc(niceDate(planWeek, { month: 'long', day: 'numeric' }))}</p></div>
      <div class="week-nav">
        <button class="btn secondary small" type="button" id="prevW">← Previous</button>
        ${planWeek !== thisWeek ? '<button class="btn secondary small" type="button" id="nowW">This week</button>' : ''}
        <button class="btn secondary small" type="button" id="nextW">Next →</button>
        <button class="btn secondary small" type="button" id="copyW">Copy last week</button>
        <a class="btn small" href="#/day">Build my day</a>
        <label class="sr-only" for="jump">Go to any date</label>
        <input class="input" id="jump" type="date" value="${planWeek}" style="min-height:40px;width:auto;padding:6px 10px" title="Go to any date">
      </div>
    </div>
    <div class="week-grid" id="weekGrid"></div>
    <section class="panel" id="shopPanel">
      <div class="page-head" style="margin-bottom:12px"><h2 style="margin:0">Shopping list</h2>
        <div class="actions no-print">
          <button class="btn small" type="button" id="textList">Text list</button>
          <button class="btn secondary small" type="button" id="printList">Print list</button>
          <button class="btn secondary small" type="button" id="clearChecked">Uncheck all</button>
        </div></div>
      <div id="shopping"><p class="muted">Building your list…</p></div>
    </section>`;

  drawWeek();
  drawShopping();
  if (toShopping) $('#shopPanel').scrollIntoView({ block: 'start' });
  $('#prevW').addEventListener('click', () => { planWeek = addDays(planWeek, -7); route(); });
  $('#nextW').addEventListener('click', () => { planWeek = addDays(planWeek, 7); route(); });
  $('#jump').addEventListener('change', (e) => { if (e.target.value) { planWeek = mondayOf(parseYmd(e.target.value)); route(); } });
  const now = $('#nowW');
  if (now) now.addEventListener('click', () => { planWeek = thisWeek; route(); });
  $('#copyW').addEventListener('click', async () => {
    const last = await getPlan(addDays(planWeek, -7));
    const count = DAYS.reduce((n, d) => n + last.days[d].length, 0);
    if (!count) { toast('Last week is empty.'); return; }
    if (!(await confirmBox('Copy last week?', `This adds last week's ${count} meal${count === 1 ? '' : 's'} to the same days this week.`, 'Copy'))) return;
    DAYS.forEach((d) => last.days[d].forEach((m) => plan.days[d].push({ ...m, id: uid() })));
    await save();
    drawWeek();
    drawShopping();
  });
  $('#textList').addEventListener('click', () => {
    const checked = new Set(plan.checked);
    const lines = [];
    lastList.forEach((g) => {
      const left = g.items.filter((i) => !checked.has(i.id));
      if (left.length) lines.push(g.category.toUpperCase(), ...left.map((i) => '- ' + i.label), '');
    });
    const extras = plan.extras.filter((x) => !checked.has('x:' + x.id));
    if (extras.length) lines.push('EXTRAS', ...extras.map((x) => '- ' + x.text));
    if (!lines.length) { toast('Nothing left on the list.'); return; }
    shareText('Shopping list', 'Shopping list\n\n' + lines.join('\n').trim());
  });
  $('#printList').addEventListener('click', () => {
    document.body.classList.add('print-shopping');
    window.print();
    setTimeout(() => document.body.classList.remove('print-shopping'), 500);
  });
  $('#clearChecked').addEventListener('click', async () => { plan.checked = []; await save(); drawShopping(); });
}

/* ================= build my day ================= */
// 3 meals and 2 snacks from your recipes that land close to the day's MyPlate amounts.
// Everything is worked out here in the browser from the nutrition summary in the recipe list.
const dayPrefs = { easy: true, diet: '' };
function loadDayPrefs() {
  let saved = null;
  try { saved = JSON.parse(readMine('dayPrefs')); } catch { /* not saved yet */ }
  Object.assign(dayPrefs, { easy: true, diet: '' }, saved || {});
  dayPrefs.diet = normalizeDiet([dayPrefs.diet])[0] || '';
}
function saveDayPrefs() { writeMine('dayPrefs', JSON.stringify(dayPrefs)); }
function loadSavedDay() {
  try { return JSON.parse(readMine('myDay')) || { slugs: {}, locked: [] }; } catch { return { slugs: {}, locked: [] }; }
}
function saveDay(day, locked) {
  writeMine('myDay', JSON.stringify({ slugs: Object.fromEntries(Object.entries(day).filter(([, x]) => x).map(([k, x]) => [k, x.recipe.slug])), locked: [...locked] }));
}
function portionText(p) {
  return p === 1 ? '1 serving' : `${formatQty(p)} ${p > 1 ? 'servings' : 'of a serving'}`;
}
function groupLine(n, portion) {
  return GROUP_KEYS.map((k, i) => [k, n.g[i] * portion]).filter(([, v]) => v >= 0.125)
    .map(([k, v]) => `${GROUP_INFO[k].label} ${groupAmount(v, GROUP_INFO[k].unit)}`).join(' · ');
}

async function viewDay() {
  loadDayPrefs();
  const recipes = await loadIndex();
  let calories = loadCalories();
  const saved = loadSavedDay();
  const locked = new Set(saved.locked || []);
  let day = {};
  let pools = {};
  let note = '';

  const extras = () => [];
  const makePools = () => {
    const res = dayPools(recipes, { easy: dayPrefs.easy, filter: (r) => matchesDiet(r, dayPrefs.diet) });
    pools = res.pools;
    const missing = recipes.filter((r) => !r.nutri && !['Sauce & dressing', 'Basics'].includes(r.type)).length;
    note = [
      res.relaxed.length ? `Not enough easy recipes for ${res.relaxed.join(' and ').toLowerCase()}, so those use all your recipes.` : '',
      missing ? `${missing.toLocaleString()} recipe${missing === 1 ? '' : 's'} don't have nutrition saved yet, so they're left out. Opening one and saving it adds it.` : '',
    ].filter(Boolean).join(' ');
  };
  // Re-work out portions (calories may have changed) and keep only picks that still fit.
  const refit = (current) => Object.fromEntries(DAY_SLOTS.map((slot) => {
    const r = current[slot.key] && recipes.find((x) => x.slug === current[slot.key]);
    return [slot.key, r && r.nutri ? { slot: slot.key, recipe: r, n: r.nutri, portion: slotPortion(r.nutri, slot, calories) } : null];
  }));
  const fresh = () => {
    const current = Object.fromEntries(Object.entries(day).filter(([k, x]) => x && locked.has(k)).map(([k, x]) => [k, x.recipe]));
    day = buildDay(pools, calories, { locked, current, extras: extras() }).day || {};
    saveDay(day, locked);
  };

  view.innerHTML = `
    <a class="back" href="#/plan">← Meal plan</a>
    <div class="page-head"><div><h1>Build my day</h1>
      <p>Three meals and two snacks from your recipes, picked to land close to <abbr title="USDA's guide to how much of each food group to have each day">MyPlate</abbr> for the day.</p></div>
      <div class="actions"><button class="btn" type="button" id="newDay">New day</button></div></div>
    <div class="finder day-controls">
      <div class="finder-row">
        <label class="pick">Daily calories <select id="dCal">${CALORIE_LEVELS.filter((c) => c >= 1200).map((c) => `<option value="${c}" ${c === calories ? 'selected' : ''}>${c.toLocaleString()}${c === 2000 ? ' (most adults)' : ''}</option>`).join('')}</select></label>
        <label class="pick">Diet <select id="dDiet"><option value="">Any</option>${DIET_CHOICES.map((d) => `<option ${d === dayPrefs.diet ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select></label>
        <label class="check"><input type="checkbox" id="dEasy" ${dayPrefs.easy ? 'checked' : ''}> Easy only (${EASY_MINUTES} min or less)</label>
      </div>
      <p class="fine" id="dNote"></p>
    </div>
    <div class="day-list" id="dayList"></div>
    <section class="panel day-sum" id="daySum"></section>`;

  const draw = () => {
    $('#dNote').textContent = note;
    $('#dNote').hidden = !note;
    const list = $('#dayList');
    const ex = extras();
    if (!DAY_SLOTS.some((s) => day[s.key])) {
      list.innerHTML = `<div class="empty">There aren't enough recipes with nutrition to build a day${dayPrefs.diet || dayPrefs.easy ? ' with these choices. Try turning off Easy only or changing the diet' : ''}.</div>`;
      $('#daySum').hidden = true;
      return;
    }
    $('#daySum').hidden = false;
    list.innerHTML = DAY_SLOTS.map((slot) => {
      const x = day[slot.key];
      if (!x) return `<div class="day-slot empty-slot"><div class="slot-name">${esc(slot.label)}</div><p class="muted">No recipe fits this slot with these choices.</p></div>`;
      const r = x.recipe;
      const isLocked = locked.has(slot.key);
      return `<div class="day-slot ${isLocked ? 'locked' : ''}">
        <a class="slot-thumb" href="#/r/${esc(r.slug)}" tabindex="-1" aria-hidden="true">${thumb(r)}</a>
        <div class="slot-body">
          <div class="slot-name">${esc(slot.label)}</div>
          <h3><a href="#/r/${esc(r.slug)}">${esc(r.title)}</a></h3>
          <p class="slot-meta">Have <strong>${portionText(x.portion)}</strong> · about ${Math.round((x.n.k * x.portion) / 10) * 10} calories${r.totalMinutes ? ' · ' + esc(minutes(r.totalMinutes)) : ''}</p>
          <p class="slot-groups">${esc(groupLine(x.n, x.portion)) || 'Mostly a treat: little from the food groups.'}</p>
        </div>
        <div class="slot-actions">
          <button class="btn secondary small" type="button" data-swap="${slot.key}" ${isLocked ? 'disabled' : ''} aria-label="Swap ${esc(slot.label)}">Swap</button>
          <button class="btn ${isLocked ? '' : 'ghost'} small" type="button" data-lock="${slot.key}" aria-pressed="${isLocked}" aria-label="Keep ${esc(slot.label)} when making a new day">${isLocked ? 'Kept' : 'Keep'}</button>
        </div></div>`;
    }).join('');

    const tot = dayTotals([...Object.values(day), ...ex]);
    const tg = plateTargets(calories);
    const fill = Object.fromEntries(GROUP_KEYS.map((k) => [k, tot.groups[k] / tg[k]]));
    const bars = GROUP_KEYS.map((k) => {
      const g = GROUP_INFO[k];
      const pct = Math.round((tot.groups[k] / tg[k]) * 100);
      return `<div class="fg"><div class="fg-top"><span class="swatch" style="background:${g.color}"></span><strong>${g.label}</strong>
        <span class="fg-amt">${groupAmount(tot.groups[k], g.unit)} of ${formatQty(tg[k])} ${g.unit === 'cup' ? (tg[k] > 1 ? 'cups' : 'cup') : 'oz'} <span class="pct ${pct >= 85 && pct <= 130 ? 'good' : ''}">${pct}%</span></span></div>
        <div class="fg-bar" role="img" aria-label="${g.label}: ${pct}% of the day"><span style="width:${Math.min(100, Math.max(pct, tot.groups[k] >= 0.06 ? 3 : 0))}%;background:${g.color}"></span></div></div>`;
    }).join('');
    const met = GROUP_KEYS.filter((k) => tot.groups[k] >= tg[k] * 0.85).length;
    const limit = (v, max, unit) => `<span class="${v > max ? 'over' : ''}">${Math.round(v).toLocaleString()} ${unit}</span> <span class="muted">(limit ${max.toLocaleString()})</span>`;
    const tips = dayTips(tot, calories);
    $('#daySum').innerHTML = `
      <h2>How the day adds up</h2>
      <p class="day-verdict">${met === 5 ? 'All five food groups are covered.' : `${met} of 5 food groups are covered.`} About <strong>${(Math.round(tot.k / 10) * 10).toLocaleString()}</strong> of your ${calories.toLocaleString()} calories.</p>
      <div class="nutri-grid">
        <div class="plate-box"><div class="plate-row">${plateSvg(fill)}<p class="plate-note">The plate fills in as the day covers each food group.</p></div>${bars}</div>
        <div>
          <table class="nutri-table day-table"><caption>The whole day <span class="muted">(estimate)</span></caption><tbody>
            <tr class="cal"><th scope="row">Calories</th><td>${(Math.round(tot.k / 10) * 10).toLocaleString()} <span class="muted">of ${calories.toLocaleString()}</span></td></tr>
            <tr><th scope="row">Protein</th><td>${Math.round(tot.p)} g</td></tr>
            <tr><th scope="row">Carbs</th><td>${Math.round(tot.c)} g</td></tr>
            <tr><th scope="row">Fiber</th><td>${Math.round(tot.fb)} g <span class="muted">(aim for ${tg.fiber})</span></td></tr>
            <tr><th scope="row">Sodium</th><td>${limit(tot.na, tg.sodium, 'mg')}</td></tr>
            <tr><th scope="row">Saturated fat</th><td>${limit(tot.s, tg.satFat, 'g')}</td></tr>
          </tbody></table>
          ${tips.length ? `<h3>To get even closer</h3><ul class="tips">${tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : '<p class="portion">Nice and balanced. Nothing to add.</p>'}
          ${canAdd() ? `<h3>Put it on the meal plan</h3>
          <form class="row day-add" id="dayAdd">
            <div class="field"><label for="dDate">Day</label><input id="dDate" type="date" value="${ymd(new Date())}" required></div>
            <div class="field"><label for="dPeople">People</label><input id="dPeople" type="number" min="1" max="20" value="1" inputmode="numeric"></div>
            <button class="btn" type="submit">Add to meal plan</button></form>` : ''}
        </div>
      </div>
      <p class="fine">Portions are sized to each meal's share of your calories. Nutrition is estimated from USDA FoodData Central and daily amounts follow USDA MyPlate. This is a guide to help you plan, not medical advice.</p>`;

    fixBrokenImages(list);
    $$('[data-swap]', list).forEach((b) => b.addEventListener('click', () => {
      day = swapSlot(day, b.dataset.swap, pools, calories, Math.random, extras());
      saveDay(day, locked);
      draw();
    }));
    $$('[data-lock]', list).forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.lock;
      locked.has(k) ? locked.delete(k) : locked.add(k);
      saveDay(day, locked);
      draw();
    }));
    const form = $('#dayAdd');
    if (form) form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const date = $('#dDate').value;
      if (!date) return;
      const people = Math.max(1, Math.min(20, Number($('#dPeople').value) || 1));
      const week = mondayOf(parseYmd(date));
      const d = DAYS[(parseYmd(date).getDay() + 6) % 7];
      try {
        const items = DAY_SLOTS.map((slot) => day[slot.key]).filter(Boolean)
          .map((x) => ({ id: uid(), slug: x.recipe.slug, title: x.recipe.title, servings: Math.round(x.portion * people * 4) / 4 }));
        await addToPlan(week, d, items);
        planWeek = week;
        toast(`Added to ${DAY_NAMES[d]}, ${niceDate(date)}. The shopping list is updated.`);
      } catch (ex) { toast(ex.message); }
    });
  };

  const rebuild = (keepPicks) => {
    makePools();
    if (keepPicks) {
      day = refit(keepPicks);
      // Keep only picks that still fit the choices; fill any empty slot.
      DAY_SLOTS.forEach((s) => { if (day[s.key] && !(pools[s.key] || []).some((r) => r.slug === day[s.key].recipe.slug)) { day[s.key] = null; locked.delete(s.key); } });
      if (DAY_SLOTS.some((s) => !day[s.key])) {
        const current = Object.fromEntries(Object.entries(day).filter(([, x]) => x).map(([k, x]) => [k, x.recipe]));
        day = buildDay(pools, calories, { locked: new Set(Object.keys(current)), current, extras: extras() }).day || {};
      }
      saveDay(day, locked);
    } else fresh();
    draw();
  };

  $('#newDay').addEventListener('click', () => rebuild(null));
  $('#dCal').addEventListener('change', (e) => { calories = Number(e.target.value); saveCalories(calories); rebuild(null); });
  $('#dDiet').addEventListener('change', (e) => { dayPrefs.diet = e.target.value; saveDayPrefs(); rebuild(null); });
  $('#dEasy').addEventListener('change', (e) => { dayPrefs.easy = e.target.checked; saveDayPrefs(); rebuild(null); });
  rebuild(Object.keys(saved.slugs || {}).length ? saved.slugs : null);
}

/* ================= what can I make ================= */
const QUICK_ITEMS = ['eggs', 'butter', 'milk', 'cheese', 'chicken', 'ground beef', 'rice', 'potatoes', 'onion', 'garlic', 'tomatoes', 'black beans', 'corn tortillas', 'lemon', 'GF pasta', 'GF flour', 'olive oil', 'sugar'];

async function viewKitchen() {
  const [{ items: saved }, recipes] = await Promise.all([api('GET', 'pantry'), loadIndex()]);
  const items = [...saved];
  let onlyReady = false;
  let mealsOnly = true;
  const MEAL_TYPES = ['Main dish', 'Soup', 'Breakfast'];
  const save = debounce(async () => { try { await api('PUT', 'pantry', { items }); } catch (e) { toast(e.message); } }, 700);

  view.innerHTML = `
    <div class="page-head"><div><h1>What can I make?</h1><p>List what you have. Your recipes are ranked by how much of each you already have.</p></div></div>
    <div class="cols">
      <section class="panel ing-panel">
        <h2>In my kitchen</h2>
        <form id="addItem" class="row"><div class="field"><label for="item">Add items</label><input id="item" placeholder="eggs, spinach, feta"></div><button class="btn" type="submit">Add</button></form>
        <div class="chips" id="have" style="margin-top:14px"></div>
        <p class="label">Quick add</p>
        <div class="chips" id="quick"></div>
        <p class="help muted">Salt, pepper and water are always assumed.</p>
      </section>
      <section class="steps-panel">
        <div class="row" style="justify-content:space-between;margin-bottom:12px"><h2 style="font-size:26px;color:var(--green)">You could make</h2>
          <span class="chips" style="margin:0"><button type="button" class="chip" id="mealsOnly" aria-pressed="true">Meals only</button>
          <button type="button" class="chip" id="onlyReady" aria-pressed="false">Only what I can make now</button></span></div>
        <div class="match-list" id="matches"></div>
      </section>
    </div>`;

  const draw = () => {
    items.sort(abc); // your kitchen list stays A to Z
    $('#have').innerHTML = items.length ? items.map((it, k) => `<button type="button" class="chip" data-del="${k}" aria-label="Remove ${esc(it)}">${esc(it)} <span class="x" aria-hidden="true">×</span></button>`).join('') : '<p class="muted">Nothing yet.</p>';
    $('#quick').innerHTML = [...QUICK_ITEMS].sort(abc).filter((q) => !items.some((i) => i.toLowerCase() === q.toLowerCase())).map((q) => `<button type="button" class="chip" data-quick="${esc(q)}">+ ${esc(q)}</button>`).join('');
    $$('[data-del]').forEach((b) => b.addEventListener('click', () => { items.splice(Number(b.dataset.del), 1); save(); draw(); }));
    $$('[data-quick]').forEach((b) => b.addEventListener('click', () => { items.push(b.dataset.quick); save(); draw(); }));
    const pool = mealsOnly ? recipes.filter((r) => MEAL_TYPES.includes(r.type || 'Main dish')) : recipes;
    let list = items.length ? matchRecipes(pool, items) : [];
    if (onlyReady) list = list.filter((r) => r.missing.length === 0);
    $('#matches').innerHTML = !items.length
      ? '<div class="empty">Add a few things you have and matching recipes show up here.</div>'
      : !list.length ? `<div class="empty">${onlyReady ? 'Nothing you can make with only these yet. Turn off the filter to see close matches.' : 'No recipes use these yet.'}</div>`
        : list.slice(0, 60).map((r) => `<div class="match">
            <div class="score">${r.have}/${r.total}</div>
            <div class="grow"><h3><a href="#/r/${esc(r.slug)}">${esc(r.title)}</a></h3>
              <div class="meta">${r.missing.length ? 'Missing: ' + esc(r.missing.join(', ')) : 'You have everything.'}</div></div>
            ${r.missing.length ? `<button type="button" class="btn secondary small" data-shop="${esc(r.slug)}">Add missing to list</button>` : ''}</div>`).join('');
    $$('[data-shop]').forEach((b) => b.addEventListener('click', async () => {
      const r = list.find((x) => x.slug === b.dataset.shop);
      const plan = await getPlan(mondayOf());
      r.missing.forEach((m) => { if (!plan.extras.some((x) => x.text === m)) plan.extras.push({ id: uid(), text: m }); });
      await savePlan(plan);
      toast(`Added ${r.missing.length} item${r.missing.length === 1 ? '' : 's'} to this week's shopping list.`);
    }));
  };
  $('#addItem').addEventListener('submit', (e) => {
    e.preventDefault();
    const add = $('#item').value.split(',').map((x) => x.trim()).filter(Boolean);
    add.forEach((a) => { if (!items.some((i) => i.toLowerCase() === a.toLowerCase())) items.push(a); });
    $('#item').value = '';
    save();
    draw();
  });
  $('#onlyReady').addEventListener('click', (e) => { onlyReady = !onlyReady; e.currentTarget.setAttribute('aria-pressed', onlyReady); draw(); });
  $('#mealsOnly').addEventListener('click', (e) => { mealsOnly = !mealsOnly; e.currentTarget.setAttribute('aria-pressed', mealsOnly); draw(); });
  draw();
}

/* ================= people ================= */
// Anyone can add a person. Only the owner sees the whole list and can change or remove people.
const ROLE_TEXT = { owner: 'Everything (owner)', contributor: 'Add and edit own recipes', viewer: 'View and cook only' };
function addPersonForm(isOwner) {
  return `<section class="panel" ${isOwner ? 'style="margin-top:22px"' : ''}><h2>Add someone</h2>
      <form id="addUser" class="stack" novalidate>
        <div class="row">
          <div class="field"><label for="uName">Name</label><input id="uName" placeholder="Sam"></div>
          <div class="field"><label for="uUser">Username</label><input id="uUser" autocapitalize="none" spellcheck="false" placeholder="sam"></div>
        </div>
        <div class="row">
          <div class="field"><label for="uRole">They can</label><select id="uRole"><option value="contributor">${ROLE_TEXT.contributor}</option><option value="viewer">${ROLE_TEXT.viewer}</option></select></div>
          <div class="field"><label for="uPw">Password</label><input id="uPw" type="text" autocomplete="new-password" placeholder="At least 8 characters"></div>
        </div>
        <p class="help muted">Send them the site address, their username and this password. They can't change it themselves yet, so pick something they'll remember.${isOwner ? '' : ' If they ever need a new password or should be removed, ask the owner.'}</p>
        <p class="error hidden" id="uErr" role="alert"></p>
        <div><button class="btn" type="submit">Add person</button></div>
      </form></section>`;
}

async function viewPeople() {
  if (!me) throw new Error('Log in first.');
  const isOwner = me.role === 'owner';
  const users = isOwner ? (await api('GET', 'users')).users : [];
  const nameOf = Object.fromEntries(users.map((u) => [u.username, u.name || u.username]));

  view.innerHTML = isOwner ? `<div class="narrow-page" style="max-width:960px">
    <div class="page-head"><div><h1>People</h1><p>Who can get in and what they can do. Only you can see this list. Everyone can add people, but only you can change or remove them. Removing someone locks them out right away. Their recipes stay.</p></div></div>
    <div class="table-wrap people-wrap"><table class="people-table">
      <thead><tr><th scope="col">Name</th><th scope="col">Username</th><th scope="col">Can</th><th scope="col">Added by</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${[...users].sort((x, y) => abc(x.name || x.username, y.name || y.username)).map((u) => `<tr>
        <td class="p-name">${esc(u.name)}</td><td class="p-user" data-label="Username">${esc(u.username)}</td>
        <td data-label="Can">${u.role === 'owner' ? ROLE_TEXT.owner : `<label class="sr-only" for="role-${esc(u.username)}">Role for ${esc(u.name)}</label>
          <select id="role-${esc(u.username)}" data-role="${esc(u.username)}">
            <option value="contributor" ${u.role === 'contributor' ? 'selected' : ''}>${ROLE_TEXT.contributor}</option>
            <option value="viewer" ${u.role === 'viewer' ? 'selected' : ''}>${ROLE_TEXT.viewer}</option></select>`}</td>
        <td data-label="Added by" class="${u.role === 'owner' ? 'p-empty' : ''}">${u.role === 'owner' ? '' : u.addedBy ? (u.addedBy === me.username ? 'You' : esc(nameOf[u.addedBy] || u.addedBy)) : '<span class="muted">You</span>'}</td>
        <td class="p-actions">${u.role === 'owner' ? '<span class="muted">Set in Cloudflare</span>' : `<div class="row" style="gap:6px;flex-wrap:nowrap">
          <button class="btn secondary small" type="button" data-pw="${esc(u.username)}">New password</button>
          <button class="btn danger small" type="button" data-rm="${esc(u.username)}">Remove</button></div>`}</td></tr>`).join('')}</tbody></table></div>

    ${addPersonForm(true)}

    <section class="panel" style="margin-top:22px"><h2>Fix the recipe list</h2>
      <p>If you edited or deleted recipe files directly on GitHub, this rebuilds the list from the files.</p>
      <div style="margin-top:12px"><button class="btn secondary" type="button" id="rebuild">Rebuild recipe list</button></div></section></div>`
    : `<div class="narrow-page" style="max-width:720px">
    <div class="page-head"><div><h1>Add people</h1><p>Give a friend or family member their own login to the recipes.</p></div></div>
    ${addPersonForm(false)}</div>`;

  $$('[data-role]').forEach((s) => s.addEventListener('change', async () => {
    try { await api('PUT', 'users/' + s.dataset.role, { role: s.value }); toast('Updated.'); } catch (e) { toast(e.message); }
  }));
  $$('[data-rm]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmBox('Remove this person?', `${b.dataset.rm} won't be able to log in anymore. Their recipes stay.`, 'Remove', true))) return;
    try { await api('DELETE', 'users/' + b.dataset.rm, {}); toast('Removed.'); viewPeople(); } catch (e) { toast(e.message); }
  }));
  $$('[data-pw]').forEach((b) => b.addEventListener('click', () => openModal({
    title: `New password for ${b.dataset.pw}`,
    body: '<div class="field"><label for="npw">New password</label><input id="npw" type="text" autocomplete="new-password" placeholder="At least 8 characters"></div><p class="muted">This logs them out everywhere until they use the new one.</p>',
    actions: [
      { label: 'Save', onClick: async (close) => { await api('PUT', 'users/' + b.dataset.pw, { password: $('#npw').value }); close(); toast('Password changed.'); } },
      { label: 'Cancel', kind: 'secondary' },
    ],
  })));
  $('#addUser').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#uErr');
    err.classList.add('hidden');
    const name = $('#uName').value.trim();
    const username = $('#uUser').value.trim().toLowerCase();
    try {
      await api('POST', 'users', { name, username, role: $('#uRole').value, password: $('#uPw').value });
      if (isOwner) { toast('Added.'); viewPeople(); return; }
      toast(`Added ${name || username}. Send them the site address, username "${username}" and the password.`);
      $('#addUser').reset();
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
    }
  });
  const rebuild = $('#rebuild');
  if (rebuild) rebuild.addEventListener('click', async () => {
    try { const { count } = await api('POST', 'admin/rebuild-index', {}); indexCache = null; toast(`Rebuilt: ${count} recipes.`); } catch (e) { toast(e.message); }
  });
}

/* ================= start ================= */
async function start() {
  try {
    me = (await api('GET', 'me')).user;
    loadSwapPrefs();
  } catch {
    return;
  }
  $('#whoName').textContent = me.name;
  $('#navAdd').classList.toggle('hidden', !canAdd());
  $('#navPeople').classList.remove('hidden');
  $('#logout').addEventListener('click', async () => {
    try { await api('POST', 'logout', {}); } finally { location.href = '/login'; }
  });
  window.addEventListener('hashchange', () => { route(); view.focus({ preventScroll: true }); window.scrollTo(0, 0); });
  route();
}
start();
