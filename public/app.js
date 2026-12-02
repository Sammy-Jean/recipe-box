import {
  scaleIngredient, formatQty, buildShoppingList, matchRecipes, glutenFlags, dairyFlags, suggestSwaps,
  RECIPE_TYPES, guessType, findUsedRecipes, ingredientKey,
} from './shared/ingredients.js';
import {
  estimateNutrition, plateTargets, suggestPortion, plateTips, CALORIE_LEVELS, GROUP_INFO, PORTION_TYPES,
  dietLabels, DIET_LABELS, normalizeDiet, isJuiced, nutritionSummary, GROUP_KEYS, DAY_SLOTS, EASY_MINUTES, dayPools, buildDay,
  swapSlot, dayTotals, dayTips, slotPortion, metricText, metricTemps,
} from './shared/nutrition.js';
import { parseRecipeText, recipeLinksIn } from './shared/paste.js';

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

// ---------- offline ----------
// With no signal, the site shows the copy kept on this device (see sw.js) and says so.
function setOffline(on) {
  let bar = document.getElementById('offlineBar');
  if (!bar && on) {
    bar = document.createElement('div');
    bar.id = 'offlineBar';
    bar.className = 'offline-bar no-print';
    bar.setAttribute('role', 'status');
    bar.textContent = "You're offline. You can still see your meal plan, shopping list and the recipes you've opened. Changes need a connection.";
    document.getElementById('view').before(bar);
  }
  if (bar) bar.hidden = !on;
}
// Meal plan changes made with no signal (like ticking off the shopping list) are kept on
// this device and saved as soon as the connection comes back.
function pendingPlan() { try { return JSON.parse(readMine('pendingPlan') || 'null'); } catch { return null; } }
async function flushPendingPlan() {
  const p = pendingPlan();
  if (!p || !p.week) return;
  try {
    await savePlan(p);
    writeMine('pendingPlan', '');
    toast("Back online. Your meal plan changes are saved.");
  } catch { /* still offline */ }
}
window.addEventListener('online', () => { setOffline(false); flushPendingPlan(); });
window.addEventListener('offline', () => setOffline(true));

async function api(method, path, body) {
  const init = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch('/api/' + path, init);
  } catch {
    // No connection, and no copy of this page on the device.
    setOffline(true);
    const err = new Error(method === 'GET'
      ? "You're offline, and this wasn't saved on this device yet. It will load when you're back online."
      : "You're offline, so this change couldn't be saved. Try again when you have a connection.");
    err.offline = true;
    throw err;
  }
  setOffline(res.headers.get('X-Offline-Copy') === '1');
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

// My favorites: each person's own list, with their own collections. Kept on the server,
// so they follow you to any device.
let favCache = null;
const NO_FAVS = { slugs: [], collections: [] };
async function loadFavs() {
  if (!favCache) favCache = await api('GET', 'mine');
  return favCache;
}
async function changeFavs(change) {
  favCache = await api('POST', 'mine', change);
  return favCache;
}
const collectionsWith = (favs, slug) => favs.collections.filter((c) => c.slugs.includes(slug)).map((c) => c.name);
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
function nutritionPanel(r, est, calories, diet = [], fold = null) {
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
  // On the recipe page it folds up into one line, so the page is mostly the recipe.
  const quick = [['kcal', 'cal'], ['carbs', 'g carbs'], ['protein', 'g protein'], ['fat', 'g fat']]
    .map(([k, unit]) => `${roundNutrient(k, per[k]).toLocaleString()} ${unit}`).join(' · ');
  const open = fold ? `<details class="panel nutri-panel fold" id="nutrition" ${fold.open ? 'open' : ''}>
    <summary><span class="fold-title">Nutrition</span><span class="fold-line">${per.kcal >= 5 ? `${esc(quick)}${servings ? ' a serving' : ''}` : 'Not enough to count'}</span></summary>`
    : `<section class="panel nutri-panel" id="nutrition">`;
  return `${open}
    <div class="nutri-head">${fold ? '' : '<h2>Nutrition</h2>'}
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
  </${fold ? 'details' : 'section'}>`;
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

/* ---------- putting the site on the Home Screen ---------- */
// iPhones have no install button for websites, so we show the taps. Android's Chrome
// offers a real Install prompt, which we hold on to until someone taps our button.
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
window.addEventListener('appinstalled', () => { installPrompt = null; try { localStorage.setItem('homeScreenDone', '1'); } catch { /* fine */ } });
const onHomeScreen = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const SHARE_ICON = '<svg class="ios-share" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M8 7l4-4 4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M6 11H5v9h14v-9h-1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function homeScreenSteps() {
  if (onHomeScreen()) return '<p>Recipe Box is already on this Home Screen. 🎉</p>';
  if (IS_IOS) return `<ol class="hs-steps">
      <li>Tap <strong>Share</strong> ${SHARE_ICON} in Safari. (If you don't see it, tap <strong>•••</strong> first.)</li>
      <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
      <li>Tap <strong>Add</strong>. Recipe Box shows up with your apps.</li></ol>`;
  if (IS_ANDROID) return installPrompt
    ? '<p>Tap <strong>Install</strong> and Recipe Box shows up with your apps.</p><button class="btn" type="button" data-install>Install</button>'
    : `<ol class="hs-steps"><li>In Chrome, tap the <strong>⋮</strong> menu (top right).</li><li>Tap <strong>Add to Home screen</strong> or <strong>Install app</strong>.</li></ol>`;
  return '<p>On your phone, open this site and come back to this page. It shows the two or three taps to put Recipe Box on your Home Screen, next to your apps.</p>';
}
function bindInstall(box, onDone) {
  $$('[data-install]', box).forEach((b) => b.addEventListener('click', async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice.catch(() => ({ outcome: 'dismissed' }));
    installPrompt = null;
    if (outcome === 'accepted' && onDone) onDone();
  }));
}
// The one-time card on the home page: phones only, not already added, and gone for good after "Got it".
function homeScreenCard() {
  let done = false;
  try { done = localStorage.getItem('homeScreenDone') === '1'; } catch { /* storage off */ }
  if (done || onHomeScreen() || !(IS_IOS || IS_ANDROID)) return '';
  return `<section class="hs-card" id="hsCard" aria-label="Add to your Home Screen">
      <svg class="hs-logo" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#1F3A2E"/><circle cx="32" cy="34" r="17" fill="none" stroke="#FF8A65" stroke-width="4"/><circle cx="32" cy="34" r="8" fill="#FF8A65"/><path d="M20 12h24" stroke="#fff" stroke-width="4" stroke-linecap="round"/></svg>
      <div class="grow"><h2>Put Recipe Box on your Home Screen</h2>${homeScreenSteps()}
        <button class="btn secondary small" type="button" id="hsDone">Got it</button></div>
    </section>`;
}

/* Read aloud in cooking mode, with the phone's own voice (nothing is sent anywhere). */
const CAN_SPEAK = typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
let readAloud = (() => { try { return localStorage.getItem('readAloud') === '1'; } catch { return false; } })();
const FRACTION_WORDS = { '1/2': 'a half', '1/4': 'a quarter', '3/4': 'three quarters', '1/3': 'a third', '2/3': 'two thirds', '1/8': 'an eighth' };
const SPEAK_FIXES = [
  [/½/g, ' 1/2'], [/⅓/g, ' 1/3'], [/⅔/g, ' 2/3'], [/¼/g, ' 1/4'], [/¾/g, ' 3/4'], [/⅛/g, ' 1/8'],
  [/(\d)\s*°\s*F\b/g, '$1 degrees'], [/(\d)\s*°\s*C\b/g, '$1 degrees Celsius'], [/°/g, ' degrees'],
  [/(\d)\s*[-–]\s*(\d)/g, '$1 to $2'], [/(\d)\s*(?:"|”|-inch\b)/g, '$1 inch'],
  [/\btbsp\b(?!-)/gi, 'tablespoons'], [/\btsp\b(?!-)/gi, 'teaspoons'], [/\boz\b(?!-)/gi, 'ounces'],
  [/\blbs?\b(?!-)/gi, 'pounds'], [/\bmins?\b(?!-)/gi, 'minutes'], [/\bhrs?\b(?!-)/gi, 'hours'],
  [/(\d+)\s+(1\/2|1\/4|3\/4|1\/3|2\/3|1\/8)\b/g, (m, w, f) => `${w} and ${FRACTION_WORDS[f]}`],
  [/(^|[^\d/])1\/2\s+(cup|teaspoon|tablespoon|pound|ounce|inch)/g, '$1half a $2'],
  [/(^|[^\d/])(1\/2|1\/4|3\/4|1\/3|2\/3|1\/8)(?![\d/])/g, (m, pre, f) => pre + FRACTION_WORDS[f].replace(/^a half$/, 'half')],
  [/\b1 (tablespoon|teaspoon|ounce|pound|minute|hour)s\b/g, '1 $1'],
];
function speakable(text) {
  let t = String(text);
  for (const [re, to] of SPEAK_FIXES) t = t.replace(re, to);
  return t.replace(/\s+/g, ' ').trim();
}
function pickVoice() {
  const voices = speechSynthesis.getVoices() || [];
  const lang = (navigator.language || 'en-US').toLowerCase();
  const mine = voices.filter((v) => v.lang && v.lang.toLowerCase().replace('_', '-') === lang);
  const english = voices.filter((v) => v.lang && v.lang.toLowerCase().startsWith('en'));
  return mine.find((v) => v.default) || mine.find((v) => v.localService) || mine[0] || english.find((v) => v.localService) || english[0] || null;
}
function speak(text) {
  if (!CAN_SPEAK) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(speakable(text));
  const v = pickVoice();
  if (v) { u.voice = v; u.lang = v.lang; } else u.lang = navigator.language || 'en-US';
  u.rate = 0.95;
  speechSynthesis.speak(u);
}
function stopSpeaking() { if (CAN_SPEAK) speechSynthesis.cancel(); }
if (CAN_SPEAK) addEventListener('hashchange', stopSpeaking);

/* Light or dark. 'auto' follows the phone. Saved on this device; the pages also read it before
   drawing anything (a line in each page's <head>), so there's no flash of the wrong colors. */
const THEMES = { auto: 'Auto', light: 'Light', dark: 'Dark' };
function readTheme() { try { const t = localStorage.getItem('theme'); return t === 'light' || t === 'dark' ? t : 'auto'; } catch { return 'auto'; } }
function applyTheme(t = readTheme()) {
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  // The phone's status bar matches the header.
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--green').trim() || '#1F3A2E');
}
function saveTheme(t) {
  try { if (t === 'auto') localStorage.removeItem('theme'); else localStorage.setItem('theme', t); } catch { /* storage off */ }
  applyTheme(t);
}
applyTheme();
try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme()); } catch { /* older Safari */ }

/* The tour: offered once on the home page, and anytime from Settings → Take the tour.
   Each step dims the page and rings the thing it's talking about. */
const tourKey = () => 'tour:' + (me ? me.username : '');
const tipKey = () => 'moreTip:' + (me ? me.username : '');
const seen = (key) => { try { return localStorage.getItem(key) === '1'; } catch { return true; } };
const markSeen = (key) => { try { localStorage.setItem(key, '1'); } catch { /* storage off */ } };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
let tour = null;

// The first of these that's on screen (the phone and computer menus differ).
function visibleOne(selectors) {
  for (const sel of [].concat(selectors)) {
    const el = document.querySelector(sel);
    if (el && el.getClientRects().length && el.getBoundingClientRect().width > 0) return el;
  }
  return null;
}

function tourSteps(slug) {
  const home = '#/';
  const recipe = '#/r/' + slug;
  return [
    { route: home, ready: '.tiles', target: '#hq', title: 'Search', text: 'Find any recipe by name or ingredient. Try "tacos" or "chicken".' },
    { route: home, ready: '.tiles', target: '.tiles', title: 'Shortcuts', text: 'Browse recipes, build a day of meals, plan your week, see the shopping list, or find what you can make with what you have.' },
    { route: home, ready: '.tiles', target: ['[aria-label="My favorites"] .sec-head', '[aria-label="My favorites"] .coll-chips, [aria-label="My favorites"] .home-empty, [aria-label="My favorites"] .mini'], title: 'Your favorites', text: 'Tap the heart on any recipe to keep it here. You can sort favorites into collections, like "Thanksgiving".' },
    { route: home, ready: '.tiles', target: 'a[data-nav="plan"]', title: 'Meal plan', text: 'Pick meals for each day. The shopping list adds itself up from your plan.' },
    { route: home, ready: '.tiles', target: '#navAdd', skip: () => !canAdd(), title: 'Add recipes', text: 'Paste a link from a recipe website, TikTok or Instagram, or paste a text or an email.' },
    { route: home, ready: '.tiles', target: '#navYou', title: 'Settings', text: 'Cups or grams, your password, inviting friends, and this tour again.' },
    { route: recipe, ready: '#cook', center: true, title: 'Now a recipe', text: "Here's what you'll find when you open one." },
    { route: recipe, ready: '#cook', target: '#cook', title: 'Start cooking', text: 'Big steps, one at a time, and your screen stays on while you cook. Tap Read aloud to hear each step.' },
    { route: recipe, ready: '#cook', target: '#favBtn', title: 'Favorite', text: 'Tap the heart to save it to My favorites.' },
    { route: recipe, ready: '#cook', target: '#moreBtn', glow: '#moreBtn', title: 'More options are here', text: 'Tap ⋯ for Add to meal plan, Made it, Text it, Save as PDF, collections and Edit.' },
    { route: recipe, ready: '#cook', target: '.recipe-tabs', phoneOnly: true, title: 'Ingredients and steps', text: 'Tap to switch between them. While you cook, Steps keeps your place, so you can check an amount and come right back.' },
    { route: recipe, ready: '#cook', before: '#tabIng', target: ['.ing-head', '.ing-tools'], title: 'Servings and grams', text: 'Tap − or + and every amount changes. Switch to Grams if you weigh things.' },
    { route: recipe, ready: '#cook', before: '#tabSteps', target: '.steps-panel .tmr', skip: () => !visibleOne('.steps-panel .tmr'), title: 'Timers', text: 'Tap a time in a step to start a timer. It keeps going while you look around.' },
    { route: recipe, ready: '#cook', target: '#nutrition', title: 'Nutrition', text: 'Calories, carbs, protein and fat, folded up at the bottom. Tap to see more.' },
    { route: recipe, ready: '#cook', center: true, last: true, title: "That's the tour!", text: 'You can take it again anytime from Settings. Enjoy cooking!' },
  ];
}

async function startTour({ offer = false } = {}) {
  if (tour) return;
  tour = { end: () => {} }; // claimed, so a double tap doesn't start two
  markSeen(tourKey());
  const [recipes, favs] = await Promise.all([loadIndex(), loadFavs().catch(() => NO_FAVS)]);
  const have = new Set(recipes.map((r) => r.slug));
  const pick = favs.slugs.find((s) => have.has(s))
    || (recipes.find((r) => r.servings && r.totalMinutes && r.totalMinutes <= 60) || recipes[0] || {}).slug;
  const phone = matchMedia('(max-width: 600px)').matches;
  let steps = tourSteps(pick).filter((s) => phone || !s.phoneOnly);
  if (!pick) steps = steps.filter((s) => !s.route.startsWith('#/r/'));
  if (offer) {
    const first = String(me.name || me.username).trim().split(' ')[0];
    steps.unshift({ route: '#/', ready: '#hq', center: true, offer: true, title: `Welcome, ${first}!`, text: 'Want a quick tour? It takes about a minute.' });
  }
  const box = document.createElement('div');
  box.className = 'tour';
  box.innerHTML = `<div class="tour-block"></div><div class="tour-spot"></div>
    <div class="tour-tip bubble" role="dialog" aria-modal="true" aria-labelledby="tourTitle" aria-describedby="tourText">
      <p class="tour-count" id="tourCount"></p><h2 id="tourTitle"></h2><p id="tourText"></p>
      <div class="tour-btns" id="tourBtns"></div></div>`;
  document.body.appendChild(box);
  const spot = box.querySelector('.tour-spot');
  const tip = box.querySelector('.tour-tip');
  let at = visibleOne('#hq') ? '#/' : null; // the page we're on
  let i = 0;
  let els = [];
  let glowing = null;
  let ring = null;
  const numbered = (s) => !s.offer && !s.center && !s.skipped;

  const place = () => {
    const step = steps[i];
    els = step.center ? [] : [].concat(step.target).map((t) => visibleOne(t)).filter(Boolean);
    box.classList.toggle('center', !els.length);
    if (!els.length) { ring = null; tip.removeAttribute('style'); tip.className = 'tour-tip bubble'; return; }
    const rs = els.map((e) => e.getBoundingClientRect());
    const pad = 6;
    let top = Math.min(...rs.map((r) => r.top)) - pad;
    let bottom = Math.max(...rs.map((r) => r.bottom)) + pad;
    const left = Math.min(...rs.map((r) => r.left)) - pad;
    const right = Math.max(...rs.map((r) => r.right)) + pad;
    top = Math.max(top, 4);
    bottom = Math.min(bottom, innerHeight - 4);
    ring = { top, bottom, left, right };
    Object.assign(spot.style, { top: top + 'px', left: left + 'px', width: right - left + 'px', height: Math.max(bottom - top, 0) + 'px' });
    positionBubble(tip, { top, bottom, left, right }, true);
  };

  const overlapping = () => {
    if (box.classList.contains('center') || !ring) return false;
    const sr = ring; // the ring slides between steps, so use where it's going, not where it is
    const tr = tip.getBoundingClientRect();
    return tr.bottom > sr.top + 1 && tr.top < sr.bottom - 1 && tr.right > sr.left + 1 && tr.left < sr.right - 1;
  };
  const show = async () => {
    const step = steps[i];
    if (step.route !== at) {
      location.hash = step.route;
      at = step.route;
      box.classList.add('moving');
      await wait(60);
      for (let t = 0; t < 60 && !visibleOne(step.ready); t++) await wait(80);
      box.classList.remove('moving');
    }
    if (step.before) { const b = visibleOne(step.before); if (b && b.getAttribute('aria-selected') !== 'true') b.click(); }
    if (step.skip && step.skip()) { step.skipped = true; return go(dir); }
    if (glowing) glowing.classList.remove('glow');
    glowing = step.glow ? visibleOne(step.glow) : null;
    if (glowing) { glowing.classList.add('glow'); markSeen(tipKey()); }
    const el = step.center ? null : visibleOne([].concat(step.target)[0]);
    if (el && !el.closest('.nav')) el.scrollIntoView({ block: 'center' });
    const n = steps.slice(0, i + 1).filter(numbered).length;
    box.querySelector('#tourCount').textContent = step.offer || step.center ? '' : `${n} of ${steps.filter(numbered).length}`;
    box.querySelector('#tourTitle').textContent = step.title;
    box.querySelector('#tourText').textContent = step.text;
    const btns = box.querySelector('#tourBtns');
    btns.innerHTML = step.offer
      ? '<button class="btn" type="button" data-t="next">Take the tour</button><button class="btn secondary" type="button" data-t="end">No thanks</button>'
      : step.last
        ? '<button class="btn" type="button" data-t="end">Done</button>'
        : `<button class="link-btn" type="button" data-t="end">Skip tour</button><span class="grow"></span>
           ${i > (steps[0].offer ? 1 : 0) ? '<button class="btn secondary small" type="button" data-t="back">Back</button>' : ''}
           <button class="btn small" type="button" data-t="next">Next</button>`;
    tip.querySelector('.tour-foot')?.remove();
    if (step.offer) tip.insertAdjacentHTML('beforeend', '<p class="fine tour-foot">You can take it anytime from Settings.</p>');
    requestAnimationFrame(() => {
      place();
      // Short screen and a tall item: scroll it up under the header so the bubble fits below.
      if (el && !el.closest('.nav') && overlapping()) {
        el.style.scrollMarginTop = ($('.topbar') ? $('.topbar').offsetHeight : 0) + 12 + 'px';
        el.scrollIntoView({ block: 'start' });
        place();
      }
      btns.querySelector('[data-t="next"], [data-t="end"]').focus({ preventScroll: true });
    });
  };
  let dir = 1;
  const go = (d) => {
    dir = d;
    i += d;
    if (i < 0) i = 0;
    if (i >= steps.length) return end();
    return show();
  };
  const end = () => {
    if (glowing) glowing.classList.remove('glow');
    removeEventListener('resize', place);
    removeEventListener('scroll', place, true);
    document.removeEventListener('keydown', onKey, true);
    box.remove();
    tour = null;
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); end(); }
    else if (e.key === 'ArrowRight' && !steps[i].offer && !steps[i].last) go(1);
    else if (e.key === 'ArrowLeft' && i > (steps[0].offer ? 1 : 0)) go(-1);
    else if (e.key === 'Tab') { // keep focus inside the tour box
      const f = [...tip.querySelectorAll('button')];
      const k = f.indexOf(document.activeElement);
      if (e.shiftKey ? k <= 0 : k === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
    }
  };
  tip.addEventListener('click', (e) => {
    const b = e.target.closest('[data-t]');
    if (!b) return;
    if (b.dataset.t === 'next') go(1);
    else if (b.dataset.t === 'back') go(-1);
    else end();
  });
  addEventListener('resize', place);
  addEventListener('scroll', place, true);
  document.addEventListener('keydown', onKey, true);
  tour = { end };
  show();
}

// Put a speech bubble above or below a box (in screen coordinates), with its arrow pointing at it.
function positionBubble(b, r, fixed) {
  const w = Math.min(340, innerWidth - 24);
  b.style.width = w + 'px';
  const h = b.offsetHeight;
  const gap = 12;
  const fitsBelow = innerHeight - r.bottom - gap - 8 >= h;
  const fitsAbove = r.top - gap - 8 >= h;
  // No room above or below: sit beside it if there's room there.
  if (!fitsBelow && !fitsAbove && (innerWidth - r.right - gap - 12 >= w || r.left - gap - 12 >= w)) {
    const right = innerWidth - r.right - gap - 12 >= w;
    const top = Math.max(8, Math.min((r.top + r.bottom) / 2 - h / 2, innerHeight - h - 8));
    b.classList.remove('below', 'above');
    b.classList.add('side');
    b.style.left = (right ? r.right + gap : r.left - gap - w) + (fixed ? 0 : scrollX) + 'px';
    b.style.top = top + (fixed ? 0 : scrollY) + 'px';
    return;
  }
  b.classList.remove('side');
  const below = fitsBelow || (!fitsAbove && r.top < innerHeight / 2);
  let top = below ? r.bottom + gap : r.top - gap - h;
  top = Math.max(8, Math.min(top, innerHeight - h - 8));
  const mid = (r.left + r.right) / 2;
  const left = Math.max(12, Math.min(mid - w / 2, innerWidth - w - 12));
  b.classList.toggle('below', below);
  b.classList.toggle('above', !below);
  b.style.left = left + (fixed ? 0 : scrollX) + 'px';
  b.style.top = top + (fixed ? 0 : scrollY) + 'px';
  b.style.setProperty('--ax', Math.max(18, Math.min(mid - left, w - 18)) + 'px');
}

// Offered once per person on each device, the first time the home page opens.
function maybeOfferTour() {
  if (tour || seen(tourKey()) || $('#modalRoot').children.length) return;
  setTimeout(() => { if (visibleOne('#hq') && !tour && !seen(tourKey())) startTour({ offer: true }); }, 400);
}

// For anyone who skipped the tour: point out ⋯ the first time they open a recipe.
function maybeMoreTip() {
  if (tour || seen(tipKey())) return;
  const btn = $('#moreBtn');
  if (!btn) return;
  markSeen(tipKey());
  const b = document.createElement('div');
  b.className = 'tip-bubble bubble';
  b.setAttribute('role', 'status');
  b.innerHTML = '<p><strong>More options are here.</strong> Tap ⋯ for Add to meal plan, Made it, Text it, Save as PDF and Edit.</p><button class="btn small" type="button">Got it</button>';
  document.body.appendChild(b);
  btn.classList.add('glow');
  const place = () => {
    const now = $('#moreBtn');
    if (!now) return done();
    const r = now.getBoundingClientRect();
    positionBubble(b, { top: r.top - 4, bottom: r.bottom + 4, left: r.left, right: r.right }, false);
  };
  const done = () => {
    b.remove();
    $$('.glow').forEach((x) => x.classList.remove('glow'));
    removeEventListener('resize', place);
    removeEventListener('hashchange', done);
    document.removeEventListener('click', onDoc, true);
  };
  const onDoc = (e) => { if (e.target.closest('#moreBtn') || e.target.closest('.tip-bubble button')) done(); };
  b.querySelector('button').addEventListener('click', done);
  addEventListener('resize', place);
  addEventListener('hashchange', done);
  document.addEventListener('click', onDoc, true);
  place();
}

/* Updates. A Home Screen app can stay open in the background for days, still running the
   version it started with. When it comes back to the screen, check which version is live
   (public/version.json, the same text as the ?v= on app.css) and switch to it. If you're in the
   middle of something (cooking, a timer, a form), show an Update bar instead of reloading. */
const RUNNING_VERSION = (() => {
  try { return new URL(document.querySelector('link[rel="stylesheet"][href*="app.css"]').href).searchParams.get('v') || ''; } catch { return ''; }
})();
let lastUpdateCheck = 0;
const busy = () => !!($('#timers .timer') || $('.cook-bar') || /^#\/(add|edit)/.test(location.hash) || $('#modalRoot').children.length || $('.tour'));
async function checkForUpdate() {
  if (!RUNNING_VERSION || !navigator.onLine || Date.now() - lastUpdateCheck < 60000) return;
  lastUpdateCheck = Date.now();
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return;
    const live = (await res.json()).version;
    if (!live || live === RUNNING_VERSION) return;
    let tried = '';
    try { tried = sessionStorage.getItem('updatedTo') || ''; } catch { /* storage off */ }
    if (!busy() && tried !== live) {
      try { sessionStorage.setItem('updatedTo', live); } catch { /* storage off */ }
      location.reload();
    } else showUpdateBar();
  } catch { /* offline or a hiccup: try again next time */ }
}
function showUpdateBar() {
  if ($('#updateBar')) return;
  const bar = document.createElement('div');
  bar.id = 'updateBar';
  bar.className = 'update-bar no-print';
  bar.setAttribute('role', 'status');
  bar.innerHTML = '<span>A new version of Recipe Box is ready.</span><button class="btn small" type="button">Update</button>';
  bar.querySelector('button').addEventListener('click', () => location.reload());
  document.body.appendChild(bar);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
addEventListener('pageshow', (e) => { if (e.persisted) checkForUpdate(); });
setInterval(checkForUpdate, 30 * 60 * 1000);
setTimeout(checkForUpdate, 5000);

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
  [/^#\/mine(?:\/(.+))?$/, (m) => viewMine(m[1] ? decodeURIComponent(m[1]) : ''), 'home'],
  [/^#\/r\/([a-z0-9-]+)$/, (m) => viewRecipe(m[1]), 'recipes'],
  [/^#\/edit\/([a-z0-9-]+)$/, (m) => viewEdit(m[1]), 'recipes'],
  [/^#\/add(?:\/(link|paste|bulk|sheet|type))?$/, (m) => viewAdd(m[1] || 'link'), 'add'],
  [/^#\/plan$/, () => viewPlan(), 'plan'],
  // The shopping list for this week: the meal plan page, scrolled down to the list.
  [/^#\/shop$/, () => { planWeek = mondayOf(); history.replaceState(null, '', '#/plan'); return viewPlan(true); }, 'plan'],
  [/^#\/day$/, () => viewDay(), 'plan'],
  [/^#\/kitchen$/, () => viewKitchen(), 'kitchen'],
  [/^#\/people$/, () => viewPeople(), 'you'],
  [/^#\/you$/, () => viewYou(), 'you'],
];

// Where a recipe's "Back" link goes: the page you opened it from.
const BACK_LABELS = { '#/you': 'Settings', '#/': 'Home', '#/recipes': 'All recipes', '#/mine': 'My favorites', '#/plan': 'Meal plan', '#/shop': 'Shopping list', '#/day': 'Build my day', '#/kitchen': 'What can I make?' };
const backLabel = (h) => BACK_LABELS[h] || (h.startsWith('#/mine/') ? decodeURIComponent(h.slice(7)) : 'Home');
let currentHash = '';
let recipeBack = '#/';

async function route() {
  keepAwake(false);
  if (!/^#\/r\//.test(location.hash || '')) trail.length = 0; // left the recipes: start a fresh trail
  document.body.classList.remove('print-shopping', 'recipe-print');
  const hash = location.hash || '#/';
  const onRecipe = (h) => /^#\/(r|edit)\//.test(h);
  if (onRecipe(hash) && !onRecipe(currentHash)) recipeBack = BACK_LABELS[currentHash] || currentHash.startsWith('#/mine/') ? currentHash : '#/';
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
const lib = { q: '', type: 'All', cuisine: '', diet: '', show: '', by: '', sort: 'az', limit: 60 };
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

// Easy: 30 minutes or less, with 10 ingredients or fewer.
const isEasy = (r) => !!r.totalMinutes && r.totalMinutes <= EASY_MINUTES && (r.ingredientKeys || []).length <= 10;
// Kid-friendly: a best guess. Mild recipes with no hot peppers, alcohol or strong flavors.
// Tag a recipe "Kid-friendly" to always count it, or "Not for kids" to leave it out.
const NOT_FOR_KIDS = /\b(jalape|serrano|habanero|scotch bonnet|ghost pepper|thai chil|bird'?s eye|chipotle|cayenne|red pepper flake|chil[ei] flake|crushed red pepper|hot sauce|sriracha|gochujang|sambal|harissa|chil[ei] oil|wasabi|horseradish|curry paste|piment|pikliz|beer|rum|vodka|tequila|bourbon|whiske?y|brandy|sake|mezcal|liqueur|anchov|sardine|liver|tripe|oyster|octopus|squid|clam|mussel|oxtail)/i;
const SPICY_TITLE = /\b(spicy|hot|fiery|diablo|vindaloo|jerk|buffalo|nashville)\b/i;
function isKidFriendly(r) {
  const tags = (r.tags || []).map((t) => t.toLowerCase());
  if (tags.includes('kid-friendly') || tags.includes('kids')) return true;
  if (tags.includes('not for kids')) return false;
  if (['Sauce & dressing', 'Basics'].includes(r.type)) return false;
  const text = [r.title, ...(r.ingredientKeys || [])].join(' ');
  if (/\bwine\b(?!\s*vinegar)/i.test(text)) return false;
  return !NOT_FOR_KIDS.test(text) && !SPICY_TITLE.test(r.title);
}
const SHOW_CHOICES = [['', 'Any recipe'], ['easy', 'Easy'], ['easy-kids', 'Easy & kid-friendly'], ['kids', 'Kid-friendly']];
const matchesShow = (r, show) => (!show.includes('easy') || isEasy(r)) && (!show.includes('kids') || isKidFriendly(r));
// Meals for "What can I make?". Lunch leans on soups, salads, sandwiches, bowls and quick mains.
const LUNCH_WORDS = /\b(salad|sandwich|wrap|bowl|soup|taco|quesadilla|burger|slider|pita|toast|burrito|nacho|lettuce cup|poke|noodle|fried rice|chili|stew|melt|panini|flatbread|pizza)\b/i;
const MEAL_CHOICES = [['', 'Any meal'], ['breakfast', 'Breakfast'], ['dinner', 'Dinner'], ['lunch', 'Lunch'], ['snacks', 'Snacks']];
function matchesMeal(r, meal) {
  const type = r.type || 'Main dish';
  const tags = (r.tags || []).map((t) => t.toLowerCase());
  if (!meal) return !['Sauce & dressing', 'Basics'].includes(type);
  if (meal === 'breakfast') return type === 'Breakfast' || tags.includes('breakfast') || tags.includes('brunch');
  if (meal === 'dinner') return type === 'Main dish' || type === 'Soup';
  if (meal === 'lunch') return type === 'Soup' || (type === 'Main dish' && (LUNCH_WORDS.test(r.title) || (r.totalMinutes && r.totalMinutes <= 30) || tags.includes('no cook') || tags.includes('make ahead') || tags.includes('meal prep')));
  if (meal === 'snacks') return type === 'Snack' || type === 'Dessert';
  return true;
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
        <label class="pick"><span>Show</span><select id="show">
          ${SHOW_CHOICES.map(([v, l]) => `<option value="${v}" ${lib.show === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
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
      matchesShow(r, lib.show) &&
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
  const filtersActive = () => Boolean(lib.q.trim() || lib.diet || lib.show || lib.cuisine || lib.by || lib.type !== 'All');
  // Clear all: search, cuisine, diet, person and type back to the start.
  function clearAll() {
    Object.assign(lib, { q: '', diet: '', show: '', cuisine: '', by: '', type: 'All' });
    $('#q').value = '';
    $('#diet').value = '';
    $('#show').value = '';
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
  $('#show').addEventListener('change', (e) => { lib.show = e.target.value; resetPage(); draw(); });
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
// A small card for the rows on the home page, with an optional little label ("♥ 3", "New").
function miniCard(r, badge = '') {
  return `<a class="mini" href="#/r/${esc(r.slug)}">${thumb(r)}${badge ? `<span class="mini-badge">${badge}</span>` : ''}<span class="mini-title">${esc(r.title)}</span></a>`;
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

/* ================= the one-page recipe PDF ================= */
// "Save as PDF" prints this card instead of the page: big title, quick facts, what you
// need and how to make it, shrunk to fit one page.
const PAGE_W = 816; // 8.5 inches
const PAGE_H = 1056; // 11 inches
function splitAmount(shown, ing) {
  const name = ing.name || '';
  if (ing.qty != null && name && shown.endsWith(name) && shown.length > name.length) return [shown.slice(0, -name.length).trim(), name];
  return ['', shown];
}
// "Make the ranch. In a bowl..." -> a bold "Make the ranch" and the rest.
function stepTitle(text) {
  const m = String(text).match(/^([A-Z][^.!?:]{2,38})[.!:]\s+(\S.*)$/);
  if (!m || m[1].split(/\s+/).length > 6 || /,/.test(m[1])) return ['', text];
  return [m[1], m[2]];
}
function printCard(r, { factor, units, nutrition, servings }) {
  const metric = units === 'metric';
  const steps = r.steps.map((s) => (metric ? metricTemps(s) : s));
  // The oven temperature: from a sentence about the oven, not a "cook to 165°F inside" check.
  const sentences = steps.join(' ').replace(/([.!?])\s+/g, '$1\n').split('\n');
  const ovenLine = sentences.find((x) => /\b(oven|bake|baking|roast|preheat|broil)/i.test(x) && !/\b(inside|internal|thermometer|reads?|reaches)\b/i.test(x) && /\d{3}\s*°\s*[FC]/.test(x));
  const oven = ovenLine ? ovenLine.match(/\d{3}\s*°\s*[FC]/)[0] : '';
  const kcal = nutrition.perServing.kcal >= 5 && r.servings ? Math.round(nutrition.perServing.kcal / 10) * 10 : null;
  const facts = [
    r.totalMinutes && ['Total time', minutes(r.totalMinutes)],
    servings && ['Serves', String(servings)],
    oven && ['Oven', oven.replace(/\s+/g, '')],
    kcal && ['Calories', `About ${kcal} a serving`],
  ].filter(Boolean);
  const desc = r.description || ((r.notes || '').split(/\n\s*\n/)[0].length <= 260 ? (r.notes || '').split(/\n\s*\n/)[0] : '');
  const img = safeUrl(r.image);
  let n = 0;
  return `<div class="print-card" aria-hidden="true"><div class="pc-page">
    <header class="pc-head">
      <div class="pc-titles">
        <div class="pc-badges">
          ${r.gluten === 'gf' ? '<span class="pc-badge fill">Gluten-free</span>' : ''}
          ${r.dairy === 'df' ? '<span class="pc-badge fill">Dairy-free</span>' : ''}
          <span class="pc-badge">${esc(r.type || 'Main dish')}</span></div>
        <h1 class="pc-title">${esc(r.title)}</h1>
        ${desc ? `<p class="pc-desc">${esc(desc)}</p>` : ''}
      </div>
      ${img ? `<div class="pc-photo"><img src="${esc(img)}" alt="" referrerpolicy="no-referrer" onerror="this.parentNode.remove()"></div>` : ''}
    </header>
    ${facts.length ? `<div class="pc-facts">${facts.map(([k, v]) => `<div class="pc-fact"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join('')}</div>` : ''}
    <div class="pc-cols">
      <section class="pc-need"><h2>You'll need</h2>
        ${r.ingredients.map((ing) => {
          const shown = (metric && metricText(ing.text, factor)) || scaleIngredient(ing, factor);
          const [amt, name] = splitAmount(shown, ing);
          return `<div class="pc-ing">${amt ? `<span class="amt">${esc(amt)}</span>` : ''}<span class="nm">${esc(name)}</span></div>`;
        }).join('')}
      </section>
      <section class="pc-how"><h2>How to make it</h2>
        ${steps.map((s) => {
          if (/:$/.test(s) && s.length < 60) return `<h3 class="pc-sub">${esc(s.replace(/:$/, ''))}</h3>`;
          const [title, rest] = stepTitle(s);
          return `<div class="pc-step"><span class="n">${++n}</span><div>${title ? `<strong>${esc(title)}</strong>` : ''}<p>${esc(rest)}</p></div></div>`;
        }).join('')}
      </section>
    </div>
    <footer class="pc-foot">Recipe Box${r.site ? ` · from ${esc(r.site)}` : ''}</footer>
  </div></div>`;
}
// Shrink the card until it fits on one page. Text gets a bit smaller; the page stays full width.
function fitPrintCard() {
  const page = $('.print-card .pc-page');
  if (!page) return;
  const heightAt = (scale) => {
    page.style.zoom = '1';
    page.style.width = PAGE_W / scale + 'px';
    page.style.minHeight = '0px';
    return page.scrollHeight;
  };
  let scale = 1;
  if (heightAt(1) > PAGE_H) {
    let lo = 0.55;
    let hi = 1;
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) / 2;
      if (heightAt(mid) * mid <= PAGE_H) lo = mid; else hi = mid;
    }
    scale = lo;
  }
  page.style.width = PAGE_W / scale + 'px';
  page.style.minHeight = PAGE_H / scale + 'px';
  page.style.zoom = String(scale);
}
window.addEventListener('beforeprint', fitPrintCard);

/* ================= kitchen timers ================= */
// Times written in a step ("bake 25 minutes") become buttons that start a timer.
// Timers keep running while you move around the site.
const CHECK_ICON = '<svg class="check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const NUM_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, 'forty-five': 45, forty: 40, sixty: 60, ninety: 90 };
const FRACTIONS = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3 };
const TIME_NUM = String.raw`(?:\d+(?:\.\d+)?(?:\s*[½¼¾⅓⅔]|\s+1\/2)?|[½¼¾]|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|forty-five|forty|sixty|ninety)`;
const TIME_RE = new RegExp(String.raw`(^|[^\w./-])(${TIME_NUM})(?:\s*(?:-|–|to|or)\s*${TIME_NUM})?\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\b(?:,?\s*(?:and\s*)?(\d+)\s*(?:minutes?|mins?)\b)?`, 'gi');
function timeValue(s) {
  const t = s.toLowerCase().trim();
  if (NUM_WORDS[t] != null) return NUM_WORDS[t];
  if (FRACTIONS[t] != null) return FRACTIONS[t];
  const m = t.match(/^(\d+(?:\.\d+)?)(?:\s*([½¼¾⅓⅔])|\s+(1\/2))?$/);
  if (!m) return NaN;
  return parseFloat(m[1]) + (m[2] ? FRACTIONS[m[2]] : m[3] ? 0.5 : 0);
}
// Only touches plain text, never the inside of a link to another recipe.
function addTimerButtons(html, label) {
  let inLink = 0;
  return html.split(/(<[^>]+>)/).map((part) => {
    if (part.startsWith('<')) {
      if (/^<a[\s>]/i.test(part)) inLink++;
      else if (/^<\/a>/i.test(part)) inLink = Math.max(0, inLink - 1);
      return part;
    }
    if (inLink) return part;
    return part.replace(TIME_RE, (all, pre, num, unit, extra) => {
      const per = /^s/i.test(unit) ? 1 : /^h/i.test(unit) ? 3600 : 60;
      const secs = Math.round(timeValue(num) * per + (extra ? Number(extra) * 60 : 0));
      if (!(secs >= 5 && secs <= 12 * 3600)) return all;
      return `${pre}<button type="button" class="tmr" data-secs="${secs}" data-label="${esc(label)}">${all.slice(pre.length)}</button>`;
    });
  }).join('');
}

const timers = [];
let timerTick = null;
let audio = null;
const clock = (secs) => {
  const s = Math.max(0, Math.ceil(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};
function startTimer(secs, label, said) {
  // Sound has to be switched on by a tap, so get it ready now.
  try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch { audio = null; }
  timers.push({ id: uid(), label, end: Date.now() + secs * 1000, done: false });
  toast(`Timer started: ${said.trim()}.`);
  drawTimers();
  if (!timerTick) timerTick = setInterval(tickTimers, 500);
}
function beep() {
  if (!audio) return;
  const t0 = audio.currentTime;
  [0, 0.35, 0.7, 1.4, 1.75, 2.1].forEach((at) => {
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, t0 + at);
    g.gain.exponentialRampToValueAtTime(0.4, t0 + at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.25);
    o.connect(g).connect(audio.destination);
    o.start(t0 + at);
    o.stop(t0 + at + 0.3);
  });
}
function tickTimers() {
  const now = Date.now();
  for (const t of timers) {
    const el = document.querySelector(`[data-timer="${t.id}"] .t-time`);
    if (!t.done && now >= t.end) {
      t.done = true;
      beep();
      if (navigator.vibrate) navigator.vibrate([400, 150, 400, 150, 400]);
      toast(`Time's up: ${t.label}`);
      drawTimers();
    } else if (el && !t.done) el.textContent = clock((t.end - now) / 1000);
  }
  if (!timers.length) { clearInterval(timerTick); timerTick = null; }
}
function drawTimers() {
  let box = $('#timers');
  if (!box) {
    box = document.createElement('div');
    box.id = 'timers';
    box.className = 'timers no-print';
    box.setAttribute('aria-live', 'polite');
    document.body.appendChild(box);
  }
  document.body.classList.toggle('has-timers', timers.length > 0);
  box.innerHTML = timers.map((t) => `<div class="timer ${t.done ? 'done' : ''}" data-timer="${t.id}">
      <span class="t-label">${esc(t.label)}</span>
      <span class="t-time">${t.done ? "Time's up!" : clock((t.end - Date.now()) / 1000)}</span>
      ${t.done ? '' : `<button type="button" data-tadd="${t.id}" aria-label="Add a minute">+1 min</button>`}
      <button type="button" data-tstop="${t.id}" aria-label="${t.done ? 'Dismiss' : 'Stop'} timer">${t.done ? 'OK' : '×'}</button>
    </div>`).join('');
  $$('[data-tadd]', box).forEach((b) => b.addEventListener('click', () => {
    const t = timers.find((x) => x.id === b.dataset.tadd);
    if (t) { t.end += 60000; tickTimers(); }
  }));
  $$('[data-tstop]', box).forEach((b) => b.addEventListener('click', () => {
    const i = timers.findIndex((x) => x.id === b.dataset.tstop);
    if (i >= 0) timers.splice(i, 1);
    drawTimers();
  }));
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
const SPEAKER_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/><path d="M19 6a8.5 8.5 0 0 1 0 12"/></svg>';
const MORE_ICON = '<svg class="more" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2.2"/><circle cx="12" cy="12" r="2.2"/><circle cx="19" cy="12" r="2.2"/></svg>';
const HEART = '<svg class="heart" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.3s-7.8-4.7-7.8-10.6A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.8 2.5c0 5.9-7.8 10.6-7.8 10.6z"/></svg>';
const SEARCH_ICON = '<svg class="search-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M16.5 16.5L21 21" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';

// Home: a search box and a short "what do you want to do?" menu. Recipes only show
// up once you search, so there isn't a wall of 1,900 cards to look at first.
let homeQ = '';
let homePick = ''; // 'fav' or 'new': which of the two shared rows you looked at last
async function viewHome() {
  const [recipes, favs, plan, family] = await Promise.all([
    loadIndex(),
    loadFavs().catch(() => NO_FAVS),
    getPlan(mondayOf()).catch(() => null),
    api('GET', 'family').catch(() => ({ favorites: {}, made: {} })),
  ]);
  const bySlug = new Map(recipes.map((r) => [r.slug, r]));
  const myList = favs.slugs.map((s) => bySlug.get(s)).filter(Boolean).sort((x, y) => abc(x.title, y.title));
  const recent = recentSlugs().map((s) => bySlug.get(s)).filter(Boolean).slice(0, 8);
  const today = plan ? plan.days[todayKey()] || [] : [];
  const name = String(me.name || me.username).trim(); // the name as it was typed in on the People page
  // Everyone's favorites: the recipes the most people picked as a favorite, then the most made.
  const madeN = (s) => (family.made[s] ? family.made[s].n : 0);
  const famList = Object.entries(family.favorites)
    .filter(([s]) => bySlug.has(s))
    .sort(([a, x], [b, y]) => y - x || madeN(b) - madeN(a) || abc(bySlug.get(a).title, bySlug.get(b).title))
    .slice(0, 8)
    .map(([s, n]) => [bySlug.get(s), n]);
  // New this week: added in the last 7 days, newest first.
  const weekAgo = Date.now() - 7 * 864e5;
  const newList = recipes.filter((r) => r.createdAt && Date.parse(r.createdAt) >= weekAgo)
    .sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt)));
  if (!homePick || (homePick === 'fav' && !famList.length) || (homePick === 'new' && !newList.length)) homePick = famList.length ? 'fav' : 'new';
  // A to Z, like the other menus.
  const tiles = [
    canAdd() && ['#/add', 'Add a recipe', 'Paste a link or text', MENU_ICONS.add],
    ['#/recipes', 'Browse recipes', 'By meal, cuisine or diet', MENU_ICONS.book],
    ['#/day', 'Build my day', 'Meals that reach MyPlate', MENU_ICONS.plate],
    ['#/plan', 'Plan my week', 'Pick meals for each day', MENU_ICONS.week],
    ['#/shop', 'Shopping list', "For this week's meals", MENU_ICONS.cart],
    ['#/kitchen', 'What can I make?', 'From what you have', MENU_ICONS.pot],
  ].filter(Boolean);

  view.innerHTML = `
    <div class="home">
      <h1 class="home-hi">Hi ${esc(name)}. What do you want to do?</h1>
      <div class="searchbox home-search">${SEARCH_ICON}
        <input id="hq" type="search" placeholder="Search ${recipes.length.toLocaleString()} recipes" aria-label="Search recipes" value="${esc(homeQ)}" autocomplete="off" enterkeyhint="search">
        <button type="button" class="clear-q" id="hClear" aria-label="Clear search" ${homeQ ? '' : 'hidden'}>×</button>
      </div>
      ${homeScreenCard()}
      <div id="homeBody"></div>
    </div>`;
  const hs = $('#hsCard');
  if (hs) {
    const hideCard = () => { try { localStorage.setItem('homeScreenDone', '1'); } catch { /* fine */ } hs.remove(); };
    $('#hsDone').addEventListener('click', hideCard);
    bindInstall(hs, hideCard);
  }

  const familyRow = () => {
    if (!famList.length && !newList.length) return '';
    const showFav = homePick === 'fav';
    const items = showFav
      ? famList.map(([r, n]) => miniCard(r, `${HEART}${n}`))
      : newList.slice(0, 8).map((r) => miniCard(r, r.addedBy === me.username ? 'You added' : esc(String(r.addedByName || r.addedBy || 'New').split(' ')[0])));
    return `<section class="home-sec" aria-label="From everyone">
      <div class="sec-head">
        <div class="seg" role="group" aria-label="Show">
          ${famList.length ? `<button type="button" data-pick="fav" aria-pressed="${showFav}">Everyone's favorites</button>` : ''}
          ${newList.length ? `<button type="button" data-pick="new" aria-pressed="${!showFav}">New this week</button>` : ''}
        </div>
        ${!showFav && newList.length > 8 ? '<a href="#/recipes" id="seeNew">See all</a>' : ''}
      </div>
      <div class="mini-row">${items.join('')}</div>
    </section>`;
  };

  const menu = () => `
    <nav class="tiles" aria-label="What do you want to do?">
      ${tiles.map(([href, title, sub, svg]) => `<a class="tile" href="${href}">${svg}<span><strong>${esc(title)}</strong><small>${esc(sub)}</small></span></a>`).join('')}
    </nav>
    ${today.length ? `<section class="home-sec" aria-label="Today">
      <div class="sec-head"><h2>Today</h2><a href="#/plan">Meal plan</a></div>
      <div class="mini-row">${today.map((m) => (m.slug && bySlug.has(m.slug) ? miniCard(bySlug.get(m.slug)) : `<div class="mini note"><span class="mini-title">${esc(m.title)}</span></div>`)).join('')}</div>
    </section>` : ''}
    <section class="home-sec" aria-label="My favorites">
      <div class="sec-head"><h2>My favorites</h2>${myList.length ? `<a href="#/mine">See all${myList.length > 8 ? ' ' + myList.length : ''}</a>` : ''}</div>
      ${favs.collections.length ? `<div class="chips coll-chips">${favs.collections.map((c) => `<a class="chip" href="#/mine/${encodeURIComponent(c.name)}">${esc(c.name)} <span class="count">${c.slugs.filter((x) => bySlug.has(x)).length}</span></a>`).join('')}</div>` : ''}
      ${myList.length ? `<div class="mini-row">${myList.slice(0, 8).map((r) => miniCard(r)).join('')}</div>`
        : `<p class="home-empty">Tap the <strong>${HEART}</strong> on any recipe to keep it here.</p>`}
    </section>
    ${familyRow()}
    ${recent.length ? `<section class="home-sec" aria-label="Recently viewed">
      <div class="sec-head"><h2>Recently viewed</h2></div>
      <div class="mini-row">${recent.map((r) => miniCard(r)).join('')}</div>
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
    if (toBrowse) toBrowse.addEventListener('click', () => Object.assign(lib, { q: homeQ.trim(), type: 'All', cuisine: '', diet: '', show: '', by: '', limit: 60 }));
    const seeNew = $('#seeNew');
    if (seeNew) seeNew.addEventListener('click', () => Object.assign(lib, { q: '', type: 'All', cuisine: '', diet: '', show: '', by: '', sort: 'new', limit: 60 }));
    $$('[data-pick]', box).forEach((b) => b.addEventListener('click', () => { homePick = b.dataset.pick; draw(); }));
  };
  draw();
  const typed = debounce(draw, 120);
  $('#hq').addEventListener('input', (e) => { homeQ = e.target.value; typed(); });
  $('#hClear').addEventListener('click', () => { homeQ = ''; $('#hq').value = ''; draw(); $('#hq').focus(); });
  if (!homeQ.trim()) maybeOfferTour();
}

// My favorites, A to Z, with your collections along the top.
async function viewMine(collection = '') {
  const [recipes, favs] = await Promise.all([loadIndex(), loadFavs()]);
  const bySlug = new Map(recipes.map((r) => [r.slug, r]));
  const coll = collection ? favs.collections.find((c) => c.name.toLowerCase() === collection.toLowerCase()) : null;
  const slugs = coll ? coll.slugs : favs.slugs;
  const list = slugs.map((s) => bySlug.get(s)).filter(Boolean).sort((x, y) => abc(x.title, y.title));
  const countOf = (c) => c.slugs.filter((x) => bySlug.has(x)).length;
  view.innerHTML = `
    <a class="back" href="#/">← Home</a>
    <div class="page-head"><div><h1>${coll ? esc(coll.name) : 'My favorites'}</h1>${list.length ? `<p>${list.length.toLocaleString()} recipe${list.length === 1 ? '' : 's'}, A to Z</p>` : ''}</div>
      ${favs.collections.length ? '<button class="btn secondary small" type="button" id="editColls">Edit collections</button>' : ''}</div>
    ${favs.collections.length ? `<div class="chips coll-chips">
      <a class="chip" href="#/mine" aria-current="${coll ? 'false' : 'page'}">All favorites <span class="count">${favs.slugs.filter((x) => bySlug.has(x)).length}</span></a>
      ${favs.collections.map((c) => `<a class="chip" href="#/mine/${encodeURIComponent(c.name)}" aria-current="${coll === c ? 'page' : 'false'}">${esc(c.name)} <span class="count">${countOf(c)}</span></a>`).join('')}
    </div>` : ''}
    ${collection && !coll ? `<div class="empty">There's no collection called "${esc(collection)}" anymore. <a href="#/mine">See all favorites</a></div>`
      : list.length ? `<div class="grid compact-list">${list.map(recipeCard).join('')}</div>`
      : coll ? `<div class="empty">Nothing in this collection yet. Open a favorite and tap <strong>Collections</strong> to add it.</div>`
      : `<div class="empty">Nothing here yet. Tap <strong>${HEART} Favorite</strong> on any recipe to keep it here. To sort favorites into groups like "Thanksgiving" or "Quick lunches", tap <strong>Collections</strong> on the recipe. <a href="#/recipes">Browse recipes</a></div>`}`;
  fixBrokenImages(view);
  const edit = $('#editColls');
  if (edit) edit.addEventListener('click', () => editCollections(favs));
}

function editCollections(favs) {
  openModal({
    title: 'Edit collections',
    body: `<p class="muted">Rename a collection, or delete it. Deleting a collection keeps the recipes in your favorites.</p>
      <div class="stack" id="collRows">${favs.collections.map((c, i) => `<div class="coll-row">
        <label class="sr-only" for="cn${i}">Name for ${esc(c.name)}</label>
        <input id="cn${i}" value="${esc(c.name)}" maxlength="40" data-old="${esc(c.name)}">
        <button class="btn secondary small" type="button" data-rename="${i}">Rename</button>
        <button class="btn ghost small" type="button" data-drop="${esc(c.name)}">Delete</button></div>`).join('')}</div>`,
    actions: [{ label: 'Done', kind: 'secondary', onClick: (close) => { close(); route(); } }],
    onOpen: (body) => {
      $$('[data-rename]', body).forEach((b) => b.addEventListener('click', async () => {
        const input = $('#cn' + b.dataset.rename, body);
        const to = input.value.trim();
        if (!to || to === input.dataset.old) return;
        try {
          await changeFavs({ rename: { from: input.dataset.old, to } });
          input.dataset.old = to;
          toast('Renamed.');
        } catch (e) { toast(e.message); }
      }));
      $$('[data-drop]', body).forEach((b) => b.addEventListener('click', async () => {
        try {
          await changeFavs({ drop: b.dataset.drop });
          b.closest('.coll-row').remove();
          toast('Collection deleted.');
        } catch (e) { toast(e.message); }
      }));
    },
  });
}

// Pick which of your collections a recipe is in, or start a new one.
function collectionsModal(r, onDone) {
  const favs = favCache || NO_FAVS;
  const inNow = new Set(collectionsWith(favs, r.slug).map((n) => n.toLowerCase()));
  const names = favs.collections.map((c) => c.name);
  openModal({
    title: 'Collections',
    body: `<p><strong>${esc(r.title)}</strong></p>
      <div class="stack" id="collList">${names.map((n, i) => `<label class="check-row"><input type="checkbox" id="cc${i}" value="${esc(n)}" ${inNow.has(n.toLowerCase()) ? 'checked' : ''}> ${esc(n)}</label>`).join('') || '<p class="muted" id="noColl">No collections yet. Start one below, like "Thanksgiving" or "Quick lunches".</p>'}</div>
      <form class="row" id="newColl"><div class="field"><label for="ccNew">New collection</label><input id="ccNew" maxlength="40" placeholder="Thanksgiving"></div><button class="btn secondary" type="submit">Add</button></form>`,
    onOpen: (body) => {
      $('#newColl', body).addEventListener('submit', (e) => {
        e.preventDefault();
        const v = $('#ccNew', body).value.replace(/\s+/g, ' ').trim().slice(0, 40);
        if (!v) return;
        const list = $('#collList', body);
        const have = $$('input[type=checkbox]', list).find((x) => x.value.toLowerCase() === v.toLowerCase());
        if (have) have.checked = true;
        else {
          const none = $('#noColl', body);
          if (none) none.remove();
          list.insertAdjacentHTML('beforeend', `<label class="check-row"><input type="checkbox" value="${esc(v)}" checked> ${esc(v)}</label>`);
        }
        $('#ccNew', body).value = '';
      });
    },
    actions: [
      {
        label: 'Save',
        onClick: async (close) => {
          const pending = $('#ccNew').value.trim();
          const chosen = $$('#collList input[type=checkbox]').filter((x) => x.checked).map((x) => x.value);
          if (pending && !chosen.some((n) => n.toLowerCase() === pending.toLowerCase())) chosen.push(pending);
          await changeFavs({ collect: { slug: r.slug, names: chosen } });
          close();
          toast(chosen.length ? 'Collections saved.' : 'Taken out of your collections.');
          if (onDone) onDone();
        },
      },
      { label: 'Cancel', kind: 'secondary' },
    ],
  });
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
  const [r, all, favs, made] = await Promise.all([
    getRecipe(slug, true),
    loadIndex(),
    loadFavs().catch(() => NO_FAVS),
    api('GET', 'made/' + slug).then((x) => x.entries).catch(() => null),
  ]);
  let isFav = favs.slugs.includes(r.slug);
  let madeLog = made; // null if it couldn't be loaded
  let units = readMine('units') === 'metric' ? 'metric' : 'us';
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
  // Phones show Ingredients or Steps, one at a time. Each keeps its own scroll spot,
  // and in cooking mode Steps always comes back to the step you're on.
  let tab = 'ing';
  const tabScroll = { ing: null, steps: null };
  const swaps = suggestSwaps(r.ingredients.map((i) => i.text));
  const hasGf = swaps.some((s) => s.diet === 'gf');
  const hasDf = swaps.some((s) => s.diet === 'df');
  const nutrition = estimateNutrition(r.ingredients.map((i) => i.text), r.servings, { juiced: isJuiced(r.tags, r.type) });
  const diet = dietLabels(r.ingredients.map((i) => i.text), r.servings, r.type || 'Main dish', nutrition);
  let calories = loadCalories();
  const madeToday = () => !!madeLog && madeLog.some((e) => e.u === me.username && e.d === ymd(new Date()));
  let nutriOpen = false;
  const sayStep = () => {
    if (!readAloud || cookStep < 0 || !r.steps[cookStep]) return;
    const text = units === 'metric' ? metricTemps(r.steps[cookStep]) : r.steps[cookStep];
    speak(`Step ${cookStep + 1}. ${text}`);
  };
  const markMade = async (on) => {
    try {
      madeLog = (await api('POST', 'made/' + r.slug, { date: ymd(new Date()), on })).entries;
      toast(on ? 'Marked as made today.' : "Took off today's Made it.");
    } catch (e) {
      toast(e.message);
    }
  };
  // Everything that isn't cooking lives behind the ⋯ button, so the page opens on the recipe.
  const moreSheet = () => {
    let madeLine = '';
    if (madeLog && madeLog.length) {
      const last = madeLog[madeLog.length - 1];
      const who = last.u === me.username ? 'you' : last.n || last.u;
      const when = last.d === ymd(new Date()) ? 'today' : `on ${niceDate(last.d)}`;
      madeLine = `Made ${madeLog.length === 1 ? 'once' : madeLog.length + ' times'} · last ${when} by ${who}`;
    }
    const colls = isFav ? collectionsWith(favCache || NO_FAVS, r.slug) : [];
    const from = [`Added by ${r.addedBy === me.username ? 'you' : r.addedByName || r.addedBy}`, r.type || 'Main dish'];
    openModal({
      title: r.title,
      body: `<div class="sheet-list">
          <button class="btn secondary" type="button" data-do="plan">Add to meal plan</button>
          ${madeLog ? `<button class="btn secondary" type="button" data-do="made">${madeToday() ? 'Undo Made it today' : 'Made it today'}${madeLine ? `<small>${esc(madeLine)}</small>` : ''}</button>` : ''}
          <button class="btn secondary" type="button" data-do="share">${IS_PHONE ? 'Text it' : 'Share'}</button>
          <button class="btn secondary" type="button" data-do="pdf">Save as PDF</button>
          ${isFav ? `<button class="btn secondary" type="button" data-do="coll">${colls.length ? 'Change collections' : 'Add to a collection'}${colls.length ? `<small>In ${esc(colls.join(', '))}</small>` : ''}</button>` : ''}
          ${canEdit(r) ? `<a class="btn secondary" href="#/edit/${esc(r.slug)}" data-do="edit">Edit recipe</a>` : ''}
        </div>
        <p class="fine">${from.map(esc).join(' · ')}${safeUrl(r.source) ? ` · <a href="${esc(r.source)}" target="_blank" rel="noopener noreferrer">${esc(r.site || 'Original recipe')}</a>` : ''}</p>`,
      actions: [{ label: 'Close', kind: 'secondary' }],
      onOpen: (body, close) => {
        $$('[data-do]', body).forEach((b) => b.addEventListener('click', () => {
          const what = b.dataset.do;
          close();
          if (what === 'plan') addToPlanModal(r);
          else if (what === 'made') markMade(!madeToday());
          else if (what === 'share') shareRecipe(r);
          else if (what === 'pdf') { fitPrintCard(); window.print(); }
          else if (what === 'coll') collectionsModal(r, () => {});
        }));
      },
    });
  };
  const timerLabel = (k) => `Step ${k + 1} · ${r.title}`;

  const draw = () => {
    const cooking = cookStep >= 0;
    const servings = r.servings ? Math.round(r.servings * factor * 10) / 10 : null;
    const img = safeUrl(r.image);
    const facts = [minutes(r.totalMinutes), r.servings ? `Serves ${r.servings}` : r.yieldText].filter(Boolean);
    const stepTotal = r.steps.filter((x) => !(/:$/.test(x) && x.length < 60)).length;
    const calFact = nutrition.perServing.kcal >= 5 ? `<button type="button" class="link-btn" id="toNutri">${Math.round(nutrition.perServing.kcal / 10) * 10} cal${r.servings ? ' a serving' : ''}</button>` : '';
    let stepNo = 0;
    view.innerHTML = `
      ${backTo ? `<a class="back" href="#/r/${esc(backTo.slug)}">← Back to ${esc(backTo.title)}</a>` : `<a class="back" href="${esc(recipeBack)}">← ${esc(backLabel(recipeBack))}</a>`}
      <header class="recipe-hero with-image">
        <div class="hero-text">
          <div class="badges">${glutenBadge(r)}${diet.map((d) => `<span class="badge diet">${esc(d)}</span>`).join('')}</div>
          <h1>${esc(r.title)}</h1>
          <p class="print-only print-meta">${[servings ? `Serves ${servings}` : r.yieldText, minutes(r.totalMinutes)].filter(Boolean).map(esc).join(' · ')}</p>
          <p class="hero-meta">${[...facts.map(esc), calFact].filter(Boolean).join(' · ')}</p>
          <div class="actions">
            <button class="btn peach" type="button" id="cook">${cooking ? 'Stop cooking' : 'Start cooking'}</button>
            <button class="btn secondary round-btn fav-btn" type="button" id="favBtn" aria-pressed="${isFav}" aria-label="Favorite" title="Favorite">${HEART}</button>
            <button class="btn secondary round-btn" type="button" id="moreBtn" aria-haspopup="dialog" aria-label="More: meal plan, made it, share, PDF${canEdit(r) ? ', edit' : ''}" title="More">${MORE_ICON}</button>
          </div>
        </div>
        <div class="hero-img ${img ? '' : 'no-photo'}">${coverArt(r)}${img ? `<img class="photo" src="${esc(img)}" alt="" referrerpolicy="no-referrer">${photoLabel(r)}` : ''}</div>
      </header>
      ${r.description ? `<p class="lede">${esc(r.description)}</p>` : ''}
      ${makeFirst.length ? `<div class="make-first"><strong>Make first:</strong> ${makeFirst.map((x) => `<a class="prep-link" href="#/r/${esc(x.slug)}" data-from-slug="${esc(r.slug)}" data-from-title="${esc(r.title)}">${esc(x.title)}</a>${x.totalMinutes ? ` <span class="muted">(${esc(minutes(x.totalMinutes))})</span>` : ''}`).join(', ')}</div>` : ''}
      <div class="recipe-tabs-wrap no-print"><div class="recipe-tabs" role="tablist" aria-label="Ingredients or steps">
        <button type="button" role="tab" id="tabIng" data-tab="ing" aria-selected="${tab === 'ing'}">Ingredients <span class="tab-n">${r.ingredients.length}</span></button>
        <button type="button" role="tab" id="tabSteps" data-tab="steps" aria-selected="${tab === 'steps'}">Steps <span class="tab-n">${cooking ? `on ${cookStep + 1} of ${r.steps.length}` : stepTotal}</span></button>
      </div></div>
      <div class="cols ${cooking ? 'cook-on' : ''} show-${tab}">
        <section class="panel ing-panel">
          ${cooking ? `<button type="button" class="back-to-step no-print" data-tab="steps">Back to step ${cookStep + 1} <span aria-hidden="true">→</span></button>` : ''}
          <div class="ing-head">
            <h2>Ingredients</h2>
            <div class="unit-switch no-print" role="group" aria-label="Measurements">
              <button type="button" data-units="us" aria-pressed="${units === 'us'}">Cups</button>
              <button type="button" data-units="metric" aria-pressed="${units === 'metric'}">Grams</button></div>
          </div>
          <div class="ing-tools">
            <div class="scaler">
              <button type="button" id="less" aria-label="Make less">−</button>
              <output aria-live="polite">${servings ? 'Serves ' + esc(String(servings)) : 'Batch ×' + esc(formatQty(factor))}</output>
              <button type="button" id="more" aria-label="Make more">+</button></div>
          </div>
          ${hasGf || hasDf ? `<div class="swap-row no-print"><span class="muted">Show swaps</span>
            ${hasGf ? `<button type="button" class="chip" id="swGf" aria-pressed="${swapPrefs.gf}">Gluten-free</button>` : ''}
            ${hasDf ? `<button type="button" class="chip" id="swDf" aria-pressed="${swapPrefs.df}">Dairy-free</button>` : ''}</div>` : ''}
          ${r.ingredients.map((ing, k) => {
            const mine = swaps.filter((s) => s.index === k && swapPrefs[s.diet]);
            const shown = (units === 'metric' && metricText(ing.text, factor)) || scaleIngredient(ing, factor);
            return `<div class="ing"><input type="checkbox" id="ing${k}" ${checked.has(k) ? 'checked' : ''}><label for="ing${k}">${linkRecipes(shown, goesWith, r)}
              ${mine.map((s) => `<span class="swap"><span class="swap-tag">${s.diet.toUpperCase()} swap</span> ${esc(s.swap)}${s.tip ? `<span class="swap-tip">${esc(s.tip)}</span>` : ''}</span>`).join('')}</label></div>`;
          }).join('')}
        </section>
        <section class="panel steps-panel">
          <h2>Steps</h2>
          ${cooking ? `<div class="cook-bar"><span>Step ${cookStep + 1} of ${r.steps.length} · <span id="awakeNote">${wakeLock ? 'screen stays on' : 'keeping screen on…'}</span></span>
            <button class="btn small" type="button" id="prev" ${cookStep === 0 ? 'disabled' : ''}>Back</button>
            <button class="btn small" type="button" id="next">${cookStep === r.steps.length - 1 ? 'Done' : 'Next step'}</button>
            ${CAN_SPEAK ? `<button class="btn small read-btn" type="button" id="readBtn" aria-pressed="${readAloud}" title="Read each step out loud">${SPEAKER_ICON}<span>${readAloud ? 'Reading' : 'Read aloud'}</span></button>` : ''}</div>` : ''}
          ${r.steps.map((s, k) => (/:$/.test(s) && s.length < 60
            ? `<div class="step section">${esc(s)}</div>`
            : `<div class="step ${k === cookStep ? 'current' : ''}" data-step="${k}" role="button" tabindex="0"><span class="n">${++stepNo}</span><span>${addTimerButtons(linkRecipes(units === 'metric' ? metricTemps(s) : s, goesWith, r), timerLabel(stepNo - 1))}</span></div>`)).join('')}
          ${r.notes ? `<div class="notes-box"><h3>Notes</h3><p class="notes">${esc(r.notes)}</p></div>` : ''}
          ${goesWith.length || usedIn.length ? `<div class="goes-with">
            ${goesWith.length ? `<h3>Goes with</h3><div class="chips">${goesWith.map((x) => `<a class="chip" href="#/r/${esc(x.slug)}" data-from-slug="${esc(r.slug)}" data-from-title="${esc(r.title)}">${esc(x.title)}</a>`).join('')}</div>` : ''}
            ${usedIn.length ? `<h3>Used in</h3><div class="chips">${usedIn.map((x) => `<a class="chip" href="#/r/${esc(x.slug)}" data-from-slug="${esc(r.slug)}" data-from-title="${esc(r.title)}">${esc(x.title)}</a>`).join('')}</div>` : ''}
          </div>` : ''}
        </section>
      </div>
      ${nutritionPanel(r, nutrition, calories, diet, { open: nutriOpen })}`;
    fixBrokenImages(view);
    const calPick = $('#calPick');
    if (calPick) calPick.addEventListener('change', () => {
      calories = Number(calPick.value); saveCalories(calories);
      const y = window.scrollY; draw(); window.scrollTo(0, y);
      $('#calPick').focus();
    });
    const toNutri = $('#toNutri');
    if (toNutri) toNutri.addEventListener('click', () => { nutriOpen = true; $('#nutrition').open = true; $('#nutrition').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    $('#nutrition').addEventListener('toggle', () => { nutriOpen = $('#nutrition').open; });

    $$('.ing input').forEach((c, k) => c.addEventListener('change', () => { c.checked ? checked.add(k) : checked.delete(k); }));
    const showTab = (next) => {
      if (next === tab) return;
      tabScroll[tab] = window.scrollY;
      tab = next;
      const cols = $('.cols');
      cols.classList.toggle('show-ing', tab === 'ing');
      cols.classList.toggle('show-steps', tab === 'steps');
      $$('.recipe-tabs [role="tab"]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
      const cur = $('.step.current');
      const barH = $('.recipe-tabs-wrap').offsetHeight;
      if (tab === 'steps' && cooking && cur) cur.scrollIntoView({ block: 'center' });
      else if (tabScroll[tab] != null) window.scrollTo(0, tabScroll[tab]);
      else if (cols.getBoundingClientRect().top < barH) window.scrollTo(0, window.scrollY + cols.getBoundingClientRect().top - barH - 8);
    };
    $$('[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
    $$('.recipe-tabs [role="tab"]').forEach((b) => b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      showTab(tab === 'ing' ? 'steps' : 'ing');
      $(`.recipe-tabs [data-tab="${tab}"]`).focus();
    }));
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
    $('#cook').addEventListener('click', () => {
      cookStep = cooking ? -1 : 0;
      keepAwake(cookStep >= 0);
      if (cookStep >= 0) { tab = 'steps'; tabScroll.steps = null; }
      draw();
      if (cookStep >= 0) sayStep(); else stopSpeaking();
      const cur = $('.step.current');
      if (cur) cur.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    $$('[data-step]').forEach((b) => b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); b.click(); } }));
    $$('.tmr').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      startTimer(Number(b.dataset.secs), b.dataset.label, b.textContent);
    }));
    $$('[data-units]').forEach((b) => b.addEventListener('click', () => {
      units = b.dataset.units;
      writeMine('units', units);
      const y = window.scrollY; draw(); window.scrollTo(0, y);
    }));
    $$('[data-step]').forEach((b) => b.addEventListener('click', (e) => {
      if (e.target.closest('a, .tmr')) return; // a recipe link or a timer inside the step
      cookStep = Number(b.dataset.step);
      keepAwake(true);
      draw();
      sayStep();
      const cur = $('.step.current');
      if (cur) cur.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }));
    if (cooking) {
      $('#prev').addEventListener('click', () => { cookStep--; draw(); sayStep(); $('.step.current').scrollIntoView({ block: 'center', behavior: 'smooth' }); });
      const readBtn = $('#readBtn');
      if (readBtn) readBtn.addEventListener('click', () => {
        readAloud = !readAloud;
        try { localStorage.setItem('readAloud', readAloud ? '1' : '0'); } catch { /* storage off */ }
        readBtn.setAttribute('aria-pressed', String(readAloud));
        readBtn.lastElementChild.textContent = readAloud ? 'Reading' : 'Read aloud';
        if (readAloud) sayStep(); else stopSpeaking();
      });
      $('#next').addEventListener('click', () => {
        if (cookStep === r.steps.length - 1) {
          cookStep = -1;
          keepAwake(false);
          stopSpeaking();
          draw();
          if (madeLog && !madeToday()) {
            openModal({ title: 'Enjoy!', body: '<p>Mark it as made today?</p>', actions: [
              { label: 'Made it', onClick: (close) => { close(); markMade(true); } },
              { label: 'Not now', kind: 'secondary' }] });
          } else toast('Enjoy!');
          return;
        }
        cookStep++;
        draw();
        sayStep();
        const cur = $('.step.current');
        if (cur) cur.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    }
    $('#moreBtn').addEventListener('click', moreSheet);
    // The one-page PDF version, ready for "Save as PDF".
    view.insertAdjacentHTML('beforeend', printCard(r, { factor, units, nutrition, servings }));
    document.body.classList.add('recipe-print');
    fitPrintCard();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitPrintCard);
    $('#favBtn').addEventListener('click', async () => {
      const btn = $('#favBtn');
      const show = () => btn.setAttribute('aria-pressed', isFav);
      isFav = !isFav;
      show();
      btn.disabled = true;
      try {
        await changeFavs(isFav ? { add: [r.slug] } : { remove: [r.slug] });
        toast(isFav ? 'Added to My favorites.' : 'Taken out of My favorites.');
      } catch (e) {
        isFav = !isFav;
        show();
        toast(e.message);
      } finally {
        btn.disabled = false;
      }
    });
  };
  draw();
  maybeMoreTip();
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
      <div class="row"><button class="btn" type="submit" id="eSave">Save recipe</button><a class="btn secondary" href="${r.slug ? '#/r/' + esc(r.slug) : '#/'}">Cancel</a>
        ${r.slug ? '<button class="btn ghost danger-text" type="button" id="eDel">Delete recipe</button>' : ''}</div>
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
  $('#eDel').addEventListener('click', async () => {
    if (!(await confirmBox('Delete this recipe?', `"${r.title}" will be removed for everyone. It stays in your GitHub history if you ever need it back.`, 'Delete', true))) return;
    try {
      await api('DELETE', 'recipes/' + r.slug, {});
    } catch (e) { toast(e.message); return; }
    forgetRecipe(r.slug);
    if (favCache && favCache.slugs.includes(r.slug)) changeFavs({ remove: [r.slug] }).catch(() => {});
    toast('Recipe deleted.');
    location.hash = '#/';
  });
}

/* ================= add recipes ================= */
async function viewAdd(tab) {
  if (!canAdd()) throw new Error("Your account can view recipes but can't add them.");
  const tabs = [['link', 'From a link'], ['paste', 'Paste text'], ['bulk', 'Lots of links'], ['sheet', 'Spreadsheet'], ['type', 'Type it in']];
  view.innerHTML = `<div class="narrow-page">
    <div class="page-head"><div><h1>Add recipes</h1><p>Paste a link or the text of a recipe, upload a spreadsheet, or type in your own.</p></div></div>
    <nav class="tabs" aria-label="Ways to add">${tabs.map(([k, l]) => `<a href="#/add/${k}" aria-current="${tab === k ? 'page' : 'false'}">${l}</a>`).join('')}</nav>
    <div id="addBody"></div></div>`;
  const body = $('#addBody');
  const saveOne = async (data) => {
    const { recipe } = await api('POST', 'recipes', withDiet(data));
    indexCache = null;
    toast('Saved.');
    location.hash = '#/r/' + recipe.slug;
  };

  if (tab === 'link') {
    body.innerHTML = `<form id="linkForm" class="row" novalidate>
        <div class="field"><label for="url">Recipe link</label><input id="url" type="url" inputmode="url" placeholder="https://www.example.com/best-tacos" required>
          <span class="help">A recipe website, or a TikTok, Instagram or Facebook post. For a post, Recipe Box follows the recipe link in the caption if there is one, or sorts out the caption itself.</span></div>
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
        const how = recipe.fromCaption
          ? `Sorted from the ${esc(recipe.via)} caption. Check that each ingredient and step landed in the right box, add a title if it's missing, then save.`
          : recipe.via ? `The ${esc(recipe.via)} post linked to the full recipe on ${esc(recipe.site)}, so it came from there. Check it over, then save.`
          : 'Check it over, fix anything that looks off, then save.';
        $('#editorWrap').innerHTML = `${dupe ? `<div class="hint warn" style="margin-bottom:16px">You already saved this one: <a href="#/r/${esc(dupe.slug)}">${esc(dupe.title)}</a>.</div>` : ''}
          <div class="hint" style="margin-bottom:16px">${how}</div>${editorHTML(recipe)}`;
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

  // Instagram, TikTok, Facebook, a text from Grandma: paste it in and it gets sorted into
  // ingredients and steps for you to check.
  if (tab === 'paste') {
    body.innerHTML = `<form id="pasteForm" class="stack" novalidate>
        <div class="field"><label for="pasteText">Recipe text</label>
          <textarea id="pasteText" rows="12" placeholder="Copy the caption from Instagram, TikTok or Facebook, or a recipe someone texted or emailed you, and paste it here."></textarea>
          <span class="help">On Instagram or TikTok, open the post, press and hold the caption (or tap "more" first), choose Copy, then paste here. For TikTok you can also paste the video's link under <a href="#/add/link">From a link</a>.</span></div>
        <div class="field"><label for="pasteSrc">Link to the post (optional)</label>
          <input id="pasteSrc" type="url" inputmode="url" placeholder="https://www.instagram.com/p/…">
          <span class="help">So you can find the video again. Use Share → Copy link on the post.</span></div>
        <div class="row"><button class="btn" type="submit">Sort it into a recipe</button></div>
      </form>
      <p class="error hidden" id="pasteErr" role="alert" style="margin-top:12px"></p>
      <div id="editorWrap" style="margin-top:22px"></div>`;
    $('#pasteForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const err = $('#pasteErr');
      err.classList.add('hidden');
      const parsed = parseRecipeText($('#pasteText').value);
      if (!parsed.ingredients.length && !parsed.steps.length) {
        err.innerHTML = `I couldn't find ingredients or steps in that text. Check that the whole recipe was copied, or <a href="#/add/type">type it in</a>.`;
        err.classList.remove('hidden');
        return;
      }
      const source = $('#pasteSrc').value.trim();
      let site = '';
      try { site = source ? new URL(source).hostname.replace(/^www\./, '') : ''; } catch { /* not a link */ }
      // A link to the recipe on a website? That page has the full recipe and a photo.
      const link = recipeLinksIn($('#pasteText').value)[0];
      let linkHost = '';
      try { linkHost = link ? new URL(link).hostname.replace(/^www\./, '') : ''; } catch { /* not a link */ }
      $('#editorWrap').innerHTML = `${link ? `<div class="hint" style="margin-bottom:12px">This text links to <strong>${esc(linkHost)}</strong>, which may have the full recipe and a photo.
          <div class="row" style="margin-top:10px"><button class="btn small" type="button" id="useLink">Get it from ${esc(linkHost)}</button></div></div>` : ''}
        <div class="hint" style="margin-bottom:16px">Here's my best guess. Check that each ingredient and step landed in the right box, add a title if it's missing, then save.</div>
        ${editorHTML({ ...parsed, source })}`;
      bindEditor({ site }, saveOne);
      const useLink = $('#useLink');
      if (useLink) useLink.addEventListener('click', async () => {
        useLink.disabled = true;
        useLink.textContent = 'Reading the page…';
        try {
          const { recipe } = await api('POST', 'scrape', { url: link });
          const dupe = await findBySource(recipe.source);
          $('#editorWrap').innerHTML = `${dupe ? `<div class="hint warn" style="margin-bottom:16px">You already saved this one: <a href="#/r/${esc(dupe.slug)}">${esc(dupe.title)}</a>.</div>` : ''}
            <div class="hint" style="margin-bottom:16px">Got the full recipe from ${esc(recipe.site || linkHost)}. Check it over, then save.</div>${editorHTML({ ...recipe, notes: [recipe.notes, source ? 'Post: ' + source : ''].filter(Boolean).join('\n') })}`;
          bindEditor({ description: recipe.description, yieldText: recipe.yieldText, site: recipe.site }, saveOne);
        } catch (ex) {
          useLink.disabled = false;
          useLink.textContent = `Get it from ${linkHost}`;
          toast(`${ex.message} The text version below still works.`);
        }
      });
      $('#editorWrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (!parsed.title) $('#eTitle').focus({ preventScroll: true });
    });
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
      const problems = [];
      try {
        for (let i = 0; i < queue.length; i += 25) {
          const chunk = queue.slice(i, i + 25);
          const res = await api('POST', 'recipes/bulk', { recipes: chunk.map((x) => withDiet(x.recipe)) });
          saved += res.saved.length;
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
  const waiting = pendingPlan();
  if (waiting && waiting.week === plan.week) Object.assign(plan, { days: waiting.days, checked: waiting.checked, extras: waiting.extras });
  let toldOffline = false;
  const save = async () => {
    try {
      await savePlan(plan);
      if (pendingPlan()) writeMine('pendingPlan', '');
    } catch (e) {
      if (!e.offline) { toast(e.message); return; }
      writeMine('pendingPlan', JSON.stringify(plan));
      if (!toldOffline) toast("No signal. Your changes are kept on this device and saved when you're back online.");
      toldOffline = true;
    }
  };
  const saveSoon = debounce(save, 600);

  const drawWeek = () => {
    $('#weekGrid').innerHTML = DAYS.map((d, i) => {
      const date = addDays(planWeek, i);
      const isToday = date === ymd(new Date());
      return `<section class="day ${isToday ? 'today' : ''}" aria-label="${DAY_NAMES[d]}">
        <h3>${DAY_NAMES[d].slice(0, 3)} <small>${esc(niceDate(date))}</small></h3>
        ${plan.days[d].map((m) => `<div class="meal">
          ${m.slug ? `<a href="#/r/${esc(m.slug)}">${esc(m.title)}</a>` : `<strong>${esc(m.title)}</strong>`}
          <div class="meal-row"><span>${m.servings ? (Number.isInteger(m.servings) && m.servings > 1 ? 'Serves ' + esc(m.servings) : esc(formatQty(m.servings)) + (m.servings > 1 ? ' servings' : ' serving')) : ''}</span><span class="meal-btns"><button type="button" data-move="${d}|${esc(m.id)}" aria-label="Move ${esc(m.title)} to another day">Move</button><button type="button" data-remove="${d}|${esc(m.id)}" aria-label="Remove ${esc(m.title)}">Remove</button></span></div></div>`).join('')}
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
    $$('[data-move]').forEach((b) => b.addEventListener('click', () => { const [d, id] = b.dataset.move.split('|'); moveMeal(d, id); }));
  };

  const weekName = (w) => (w === thisWeek ? 'this week' : w === addDays(thisWeek, 7) ? 'next week' : 'the week of ' + niceDate(w));

  // Move a meal to another day this week, or to next week.
  const moveMeal = (fromDay, id) => {
    const meal = plan.days[fromDay].find((m) => m.id === id);
    if (!meal) return;
    const weeks = [planWeek, addDays(planWeek, 7)];
    openModal({
      title: 'Move to another day',
      body: `<p><strong>${esc(meal.title)}</strong></p>
        <div class="row">
          <div class="field"><label for="mvW">Week</label><select id="mvW">${weeks.map((w) => `<option value="${w}">${esc(weekName(w).replace(/^./, (c) => c.toUpperCase()))}</option>`).join('')}</select></div>
          <div class="field"><label for="mvD">Day</label><select id="mvD">${DAYS.map((d) => `<option value="${d}" ${d === fromDay ? 'selected' : ''}>${DAY_NAMES[d]}</option>`).join('')}</select></div>
        </div>`,
      actions: [
        {
          label: 'Move',
          onClick: async (close) => {
            const week = $('#mvW').value;
            const day = $('#mvD').value;
            if (week === planWeek && day === fromDay) { close(); return; }
            const before = JSON.stringify(plan.days);
            try {
              // Put it on the other week first, so a hiccup never loses the meal.
              if (week !== planWeek) await addToPlan(week, day, [{ ...meal, id: uid() }]);
              plan.days[fromDay] = plan.days[fromDay].filter((m) => m.id !== id);
              if (week === planWeek) plan.days[day].push(meal);
              await savePlan(plan);
            } catch (e) {
              plan.days = JSON.parse(before);
              throw e;
            }
            close();
            drawWeek();
            drawShopping();
            toast(`Moved to ${DAY_NAMES[day]}${week !== planWeek ? ', ' + weekName(week) : ''}.`);
          },
        },
        { label: 'Cancel', kind: 'secondary' },
      ],
    });
  };

  // Saved menus: save a week you liked, and add it (or last week) to any week.
  const mealCount = (days) => DAYS.reduce((n, d) => n + ((days && days[d]) || []).length, 0);
  const menusModal = async () => {
    let menus;
    let last;
    try {
      [menus, last] = await Promise.all([api('GET', 'menus').then((x) => x.menus), getPlan(addDays(planWeek, -7)).catch(() => null)]);
    } catch (e) { toast(e.message); return; }
    const lastCount = last ? mealCount(last.days) : 0;
    const thisCount = mealCount(plan.days);
    const plural = (n) => `${n} meal${n === 1 ? '' : 's'}`;
    openModal({
      title: 'Menus',
      body: `
        <h3 class="modal-sub">Add to ${esc(weekName(planWeek))}</h3>
        <div class="stack menu-list">
          ${lastCount ? `<label class="check-row"><input type="radio" name="menuPick" value="-1"> <span><strong>The week before</strong> <span class="muted">${plural(lastCount)}</span></span></label>` : ''}
          ${menus.map((m, i) => `<div class="menu-row"><label class="check-row"><input type="radio" name="menuPick" value="${i}"> <span><strong>${esc(m.name)}</strong> <span class="muted">${plural(mealCount(m.days))}</span></span></label>
            <button class="btn ghost small" type="button" data-delmenu="${esc(m.name)}" aria-label="Delete ${esc(m.name)}">Delete</button></div>`).join('')}
          ${!lastCount && !menus.length ? '<p class="muted">No saved menus yet. Plan a week you like, then save it below.</p>' : ''}
        </div>
        ${lastCount || menus.length ? `<div class="row"><button class="btn" type="button" id="useMenu">Add these meals</button></div>` : ''}
        <h3 class="modal-sub">Save this week's meals as a menu</h3>
        ${thisCount ? `<form class="row" id="saveMenu"><div class="field"><label for="menuName">Menu name</label><input id="menuName" maxlength="40" placeholder="Taco week"></div><button class="btn secondary" type="submit">Save menu</button></form>
          <p class="fine">Using a name you already have replaces that menu.</p>`
          : '<p class="muted">Add some meals to this week first.</p>'}`,
      actions: [{ label: 'Close', kind: 'secondary' }],
      onOpen: (body, close) => {
        const use = $('#useMenu', body);
        if (use) use.addEventListener('click', async () => {
          const pick = $('input[name=menuPick]:checked', body);
          if (!pick) { toast('Pick a menu first.'); return; }
          const days = pick.value === '-1' ? last.days : menus[Number(pick.value)].days;
          const before = JSON.stringify(plan.days);
          DAYS.forEach((d) => (days[d] || []).forEach((m) => { if (plan.days[d].length < 20) plan.days[d].push({ ...m, id: uid() }); }));
          use.disabled = true;
          try {
            await savePlan(plan);
          } catch (e) {
            plan.days = JSON.parse(before);
            use.disabled = false;
            toast(e.message);
            return;
          }
          close();
          drawWeek();
          drawShopping();
          toast(`Added ${plural(mealCount(days))}.`);
        });
        $$('[data-delmenu]', body).forEach((b) => b.addEventListener('click', async () => {
          if (!(await confirmBox('Delete this menu?', `"${b.dataset.delmenu}" will be deleted. Meals already on your plan stay.`, 'Delete', true))) { menusModal(); return; }
          try { await api('POST', 'menus', { drop: b.dataset.delmenu }); toast('Menu deleted.'); } catch (e) { toast(e.message); }
          menusModal();
        }));
        const form = $('#saveMenu', body);
        if (form) form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = $('#menuName', body).value.trim();
          if (!name) { toast('Give the menu a name.'); $('#menuName', body).focus(); return; }
          try {
            await api('POST', 'menus', { save: { name, days: plan.days } });
            close();
            toast(`Saved "${name}".`);
          } catch (ex) { toast(ex.message); }
        });
      },
    });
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
        <button class="btn secondary small" type="button" id="menusBtn">Menus</button>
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
  $('#menusBtn').addEventListener('click', menusModal);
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

const kitchenFilters = { meal: '', show: '', diet: '' };
async function viewKitchen() {
  const [{ items: saved }, recipes] = await Promise.all([api('GET', 'pantry'), loadIndex()]);
  const items = [...saved];
  let onlyReady = false;
  const kf = kitchenFilters; // remembered while the site is open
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
        <h2 style="font-size:26px;color:var(--green);margin-bottom:10px">You could make</h2>
        <div class="filter-row kitchen-filters">
          <label class="pick"><span>Meal</span><select id="kMeal">${MEAL_CHOICES.map(([v, l]) => `<option value="${v}" ${kf.meal === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="pick"><span>Show</span><select id="kShow">${SHOW_CHOICES.map(([v, l]) => `<option value="${v}" ${kf.show === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="pick"><span>Diet</span><select id="kDiet">${[['', 'Any diet'], ...DIET_CHOICES.map((d) => [d, d])].map(([v, l]) => `<option value="${esc(v)}" ${kf.diet === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        </div>
        <div class="chips" style="margin:0 0 12px"><button type="button" class="chip" id="onlyReady" aria-pressed="false">Only what I can make now</button></div>
        <div class="match-list" id="matches"></div>
      </section>
    </div>`;

  const draw = () => {
    items.sort(abc); // your kitchen list stays A to Z
    $('#have').innerHTML = items.length ? items.map((it, k) => `<button type="button" class="chip" data-del="${k}" aria-label="Remove ${esc(it)}">${esc(it)} <span class="x" aria-hidden="true">×</span></button>`).join('') : '<p class="muted">Nothing yet.</p>';
    $('#quick').innerHTML = [...QUICK_ITEMS].sort(abc).filter((q) => !items.some((i) => i.toLowerCase() === q.toLowerCase())).map((q) => `<button type="button" class="chip" data-quick="${esc(q)}">+ ${esc(q)}</button>`).join('');
    $$('[data-del]').forEach((b) => b.addEventListener('click', () => { items.splice(Number(b.dataset.del), 1); save(); draw(); }));
    $$('[data-quick]').forEach((b) => b.addEventListener('click', () => { items.push(b.dataset.quick); save(); draw(); }));
    const pool = recipes.filter((r) => matchesMeal(r, kf.meal) && matchesShow(r, kf.show) && matchesDiet(r, kf.diet));
    let list = items.length ? matchRecipes(pool, items) : [];
    if (onlyReady) list = list.filter((r) => r.missing.length === 0);
    $('#matches').innerHTML = !items.length
      ? '<div class="empty">Add a few things you have and matching recipes show up here.</div>'
      : !list.length ? `<div class="empty">${onlyReady ? 'Nothing you can make with only these yet. Turn off "Only what I can make now" to see close matches.' : kf.meal || kf.show || kf.diet ? 'Nothing matches with these filters. Try "Any meal" or "Any recipe".' : 'No recipes use these yet.'}</div>`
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
  $('#kMeal').addEventListener('change', (e) => { kf.meal = e.target.value; draw(); });
  $('#kShow').addEventListener('change', (e) => { kf.show = e.target.value; draw(); });
  $('#kDiet').addEventListener('change', (e) => { kf.diet = e.target.value; draw(); });
  draw();
}

/* ================= people ================= */
// Anyone can add a person. Only the owner sees the whole list and can change or remove people.
const ROLE_TEXT = { owner: 'Everything (owner)', contributor: 'Add and edit own recipes', viewer: 'View and cook only' };
function addPersonForm(isOwner) {
  return `<section class="panel" ${isOwner ? 'style="margin-top:22px"' : ''}><h2>Or set up their login yourself</h2>
      <form id="addUser" class="stack" novalidate>
        <div class="row">
          <div class="field"><label for="uName">Name</label><input id="uName" placeholder="Sam"></div>
          <div class="field"><label for="uUser">Username</label><input id="uUser" autocapitalize="none" spellcheck="false" placeholder="sam"></div>
        </div>
        <div class="row">
          <div class="field"><label for="uRole">They can</label><select id="uRole"><option value="contributor">${ROLE_TEXT.contributor}</option><option value="viewer">${ROLE_TEXT.viewer}</option></select></div>
          <div class="field"><label for="uPw">Password</label><input id="uPw" type="text" autocomplete="new-password" placeholder="At least 8 characters"></div>
        </div>
        <p class="help muted">Send them the site address, their username and this password. They can change the password later under <strong>Settings</strong>.${isOwner ? '' : ' If they ever need a new password or should be removed, ask the owner.'}</p>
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

    <section class="panel" style="margin-top:22px"><h2>Invite someone</h2>
      <p>Send a link. They pick their own username and password.</p>
      <div style="margin-top:12px"><button class="btn" type="button" id="invite">Invite someone</button></div></section>

    ${addPersonForm(true)}

    <section class="panel" style="margin-top:22px"><h2>Fix the recipe list</h2>
      <p>If you edited or deleted recipe files directly on GitHub, this rebuilds the list from the files.</p>
      <div style="margin-top:12px"><button class="btn secondary" type="button" id="rebuild">Rebuild recipe list</button></div></section></div>`
    : `<div class="narrow-page" style="max-width:720px">
    <a class="back" href="#/you">← Settings</a>
    <div class="page-head"><div><h1>Add people</h1><p>The easiest way is an invite link: they pick their own username and password.</p></div></div>
    <div class="row" style="margin-bottom:22px"><button class="btn" type="button" id="invite">Invite someone</button></div>
    ${addPersonForm(false)}</div>`;

  $('#invite').addEventListener('click', inviteModal);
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

/* ================= you (your account) ================= */
async function viewYou() {
  const isOwner = me.role === 'owner';
  const invites = await api('GET', 'invites').then((x) => x.invites).catch(() => []);
  let units = readMine('units') === 'metric' ? 'metric' : 'us';
  const calories = loadCalories();
  view.innerHTML = `<div class="narrow-page you-page">
    <div class="page-head"><div><h1>Settings</h1><p>${esc(me.name || me.username)} · username <strong>${esc(me.username)}</strong> · ${esc(ROLE_TEXT[me.role] || me.role)}</p></div></div>

    <section class="panel"><h2>Home Screen</h2><div id="hsBox">${homeScreenSteps()}</div></section>

    <section class="panel"><h2>Tour</h2>
      <p>A one-minute look around the home page and a recipe.</p>
      <div class="row"><button class="btn" type="button" id="takeTour">Take the tour</button></div>
    </section>

    <section class="panel"><h2>Preferences</h2>
      <p class="muted">Saved on this device.</p>
      <div class="setting"><span class="label">Appearance</span>
        <div class="unit-switch" role="group" aria-label="Appearance">
          ${Object.entries(THEMES).map(([k, label]) => `<button type="button" data-theme-pick="${k}" aria-pressed="${readTheme() === k}">${label}</button>`).join('')}</div>
        <span class="fine">Auto matches your phone's light or dark setting.</span></div>
      <div class="setting"><span class="label">Measurements</span>
        <div class="unit-switch" role="group" aria-label="Measurements">
          <button type="button" data-units="us" aria-pressed="${units === 'us'}">Cups</button>
          <button type="button" data-units="metric" aria-pressed="${units === 'metric'}">Grams</button></div></div>
      <div class="setting"><label class="label" for="yCal">Daily calories</label>
        <select id="yCal">${CALORIE_LEVELS.filter((c) => c >= 1200).map((c) => `<option value="${c}" ${c === calories ? 'selected' : ''}>${c.toLocaleString()}${c === 2000 ? ' (most adults)' : ''}</option>`).join('')}</select></div>
      <div class="setting"><span class="label">Swaps to show</span>
        <label class="check-row"><input type="checkbox" id="ySwapDf" ${swapPrefs.df ? 'checked' : ''}> Dairy-free swaps</label>
        <label class="check-row"><input type="checkbox" id="ySwapGf" ${swapPrefs.gf ? 'checked' : ''}> Gluten-free swaps</label></div>
    </section>

    <section class="panel"><h2>Password</h2>
      ${isOwner ? '<p>Your password is the <strong>OWNER_PASSWORD</strong> setting in Cloudflare. Change it there, then redeploy.</p>'
        : `<form id="pwForm" class="stack" novalidate>
          <div class="field"><label for="pwOld">Current password</label><input id="pwOld" type="password" autocomplete="current-password"></div>
          <div class="field"><label for="pwNew">New password</label><input id="pwNew" type="password" autocomplete="new-password" placeholder="At least 8 characters"></div>
          <div class="field"><label for="pwNew2">New password again</label><input id="pwNew2" type="password" autocomplete="new-password"></div>
          <p class="error hidden" id="pwErr" role="alert"></p>
          <div><button class="btn" type="submit">Change password</button></div>
          <p class="fine">You stay logged in here. Other phones and computers will ask for the new password.</p>
        </form>`}
    </section>

    <section class="panel"><h2>People</h2>
      <p>Invite friends. They get a link, pick their own username and password, and they're in.</p>
      <div class="row"><button class="btn" type="button" id="invite">Invite someone</button>
        <a class="btn secondary" href="#/people">${isOwner ? 'See everyone' : 'Set up a login for someone'}</a></div>
      ${invites.length ? `<h3 class="modal-sub" style="margin-top:16px">Waiting to join</h3>
        <ul class="invite-list">${invites.map((i) => `<li><span class="grow"><strong>${esc(i.name)}</strong> <span class="muted">· ${esc(ROLE_TEXT[i.role])}${isOwner && i.by !== me.username ? ` · invited by ${esc(i.byName)}` : ''} · link works until ${esc(niceDate(i.expires.slice(0, 10)))}</span></span>
          <button class="btn ghost small" type="button" data-cancel="${esc(i.id)}">Cancel</button></li>`).join('')}</ul>` : ''}
    </section>

    <div class="row" style="margin-top:18px"><button class="btn secondary" type="button" id="logout2">Log out</button></div>
  </div>`;

  bindInstall($('#hsBox'), () => { $('#hsBox').innerHTML = '<p>Added. 🎉</p>'; });
  $('#takeTour').addEventListener('click', () => { homeQ = ''; startTour(); });
  $$('[data-theme-pick]').forEach((b) => b.addEventListener('click', () => {
    saveTheme(b.dataset.themePick);
    $$('[data-theme-pick]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.themePick === b.dataset.themePick)));
  }));
  $$('[data-units]').forEach((b) => b.addEventListener('click', () => {
    units = b.dataset.units;
    writeMine('units', units);
    $$('[data-units]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.units === units));
    toast(units === 'metric' ? 'Recipes will show grams.' : 'Recipes will show cups.');
  }));
  $('#yCal').addEventListener('change', (e) => { saveCalories(Number(e.target.value)); toast('Saved.'); });
  const saveSwaps = () => { swapPrefs.gf = $('#ySwapGf').checked; swapPrefs.df = $('#ySwapDf').checked; writeMine('swapPrefs', JSON.stringify(swapPrefs)); toast('Saved.'); };
  $('#ySwapGf').addEventListener('change', saveSwaps);
  $('#ySwapDf').addEventListener('change', saveSwaps);
  const pw = $('#pwForm');
  if (pw) pw.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#pwErr');
    err.classList.add('hidden');
    const show = (m) => { err.textContent = m; err.classList.remove('hidden'); };
    if ($('#pwNew').value.length < 8) return show('Your new password needs at least 8 characters.');
    if ($('#pwNew').value !== $('#pwNew2').value) return show("The two new passwords don't match.");
    try {
      await api('POST', 'me/password', { current: $('#pwOld').value, password: $('#pwNew').value });
      pw.reset();
      toast('Password changed.');
    } catch (ex) { show(ex.message); }
  });
  $('#invite').addEventListener('click', inviteModal);
  $$('[data-cancel]').forEach((b) => b.addEventListener('click', async () => {
    try { await api('DELETE', 'invites/' + b.dataset.cancel, {}); toast('Invite cancelled.'); viewYou(); } catch (e) { toast(e.message); }
  }));
  $('#logout2').addEventListener('click', () => $('#logout').click());
}

// Make an invite link and send it.
function inviteModal() {
  openModal({
    title: 'Invite someone',
    body: `<form id="invForm" class="stack" novalidate>
        <div class="field"><label for="invName">Their name</label><input id="invName" placeholder="Aunt Marie" maxlength="60"></div>
        <div class="field"><label for="invRole">They can</label><select id="invRole"><option value="contributor">${ROLE_TEXT.contributor}</option><option value="viewer">${ROLE_TEXT.viewer}</option></select></div>
        <p class="fine">The link works once, for 14 days. They pick their own username and password.</p>
      </form><div id="invOut"></div>`,
    actions: [
      {
        label: 'Make the link',
        onClick: async (close) => {
          const name = $('#invName').value.trim();
          if (!name) { $('#invName').focus(); throw new Error('Add their name first.'); }
          const { path } = await api('POST', 'invites', { name, role: $('#invRole').value });
          const link = location.origin + path;
          const text = `Hi ${name}! Here's your invite to our Recipe Box: ${link} Tap it to pick your username and password.`;
          $('#invForm').hidden = true;
          $('#mActions').hidden = true;
          $('#invOut').innerHTML = `<p>Send this link to <strong>${esc(name)}</strong>:</p>
            <a class="link-box" href="${esc(link)}" target="_blank" rel="noopener">${esc(link)}</a>
            <div class="row" style="margin-top:12px">
              ${IS_PHONE ? '<button class="btn" type="button" id="invText">Text it</button>' : '<a class="btn" id="invEmail">Email it</a>'}
              <button class="btn secondary" type="button" id="invCopy">Copy link</button>
              <button class="btn ghost" type="button" data-close>Done</button></div>`;
          const t = $('#invText');
          if (t) t.addEventListener('click', () => shareText('Recipe Box invite', text));
          const em = $('#invEmail');
          if (em) em.href = `mailto:?subject=${encodeURIComponent('Your invite to our Recipe Box')}&body=${encodeURIComponent(text)}`;
          $('#invCopy').addEventListener('click', async () => {
            try { await navigator.clipboard.writeText(link); toast('Copied.'); } catch { toast('Select the link and copy it.'); }
          });
          $('[data-close]', $('#invOut')).addEventListener('click', () => { close(); if (currentHash === '#/you') viewYou(); });
        },
      },
      { label: 'Cancel', kind: 'secondary' },
    ],
  });
}

/* ================= start ================= */
// The device's offline copy belongs to whoever is logged in, so it goes when they log out.
async function clearOfflineCopies() {
  try { if ('caches' in window) await Promise.all((await caches.keys()).map((k) => caches.delete(k))); } catch { /* nothing kept */ }
}

async function start() {
  try {
    me = (await api('GET', 'me')).user;
    loadSwapPrefs();
  } catch {
    return;
  }
  $('#whoName').textContent = me.name;
  $('#navAdd').classList.toggle('hidden', !canAdd());
  $('#logout').addEventListener('click', async () => {
    try { await api('POST', 'logout', {}); } catch { /* offline: still clear this device */ }
    await clearOfflineCopies();
    location.href = '/login';
  });
  if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(() => {});
  if (navigator.onLine) flushPendingPlan();
  window.addEventListener('hashchange', () => { route(); view.focus({ preventScroll: true }); window.scrollTo(0, 0); });
  route();
}
start();
