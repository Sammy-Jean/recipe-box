// Shared server logic: who is logged in, permissions, and building recipe records.
import { readToken, getCookie, SESSION_COOKIE, safeEquals, verifyPassword, hashPassword, b64url } from './auth.js';
import { getStore, readJSON } from './store.js';
import { parseIngredient, glutenFlags, dairyFlags, slugify, RECIPE_TYPES, guessType } from '../public/shared/ingredients.js';

export const ROLES = ['owner', 'contributor', 'viewer'];

export function requireSecret(env) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 24) {
    throw new Error('SESSION_SECRET is missing or too short. Set a long random value in your Cloudflare settings.');
  }
  return env.SESSION_SECRET;
}

export function ownerAccount(env) {
  if (!env.OWNER_USERNAME || !env.OWNER_PASSWORD) return null;
  return { username: env.OWNER_USERNAME.trim().toLowerCase(), name: (env.OWNER_NAME || env.OWNER_USERNAME).trim(), role: 'owner', builtIn: true };
}

export async function loadUsers(store, { fresh = false } = {}) {
  let data;
  if (fresh && store.getLatest) {
    const cur = await store.getLatest('users.json');
    data = (cur && cur.data) || { users: [] };
  } else data = await readJSON(store, 'users.json', { users: [] });
  return Array.isArray(data.users) ? data.users : [];
}

export async function findUser(env, store, username, opts = {}) {
  const u = String(username || '').trim().toLowerCase();
  const owner = ownerAccount(env);
  if (owner && u === owner.username) return owner;
  const users = await loadUsers(store, opts);
  return users.find((x) => x.username === u) || null;
}

// A short fingerprint of the password, stored in the login cookie.
// Changing someone's password changes it, which logs them out everywhere.
export async function passwordVersion(user, env) {
  if (user.builtIn) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.OWNER_PASSWORD + '|' + env.SESSION_SECRET));
    return 'o' + b64url(d).slice(0, 10);
  }
  return (user.hash || '').slice(0, 10);
}

export async function checkLogin(env, store, username, password) {
  const user = await findUser(env, store, username);
  if (!user) {
    await hashPassword(password || 'x'); // same work either way, so timing doesn't reveal usernames
    return null;
  }
  const ok = user.builtIn ? await safeEquals(password, env.OWNER_PASSWORD) : await verifyPassword(password, user);
  return ok ? user : null;
}

export async function currentUser(request, env) {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const payload = await readToken(token, requireSecret(env));
  if (!payload || payload.t !== 'session') return null;
  const store = getStore(env);
  let user = await findUser(env, store, payload.u);
  // Someone who just joined or changed their password may not be in a briefly cached copy yet,
  // so check the latest saved list before turning them away.
  if (!user || payload.pv !== (await passwordVersion(user, env))) user = await findUser(env, store, payload.u, { fresh: true });
  if (!user || payload.pv !== (await passwordVersion(user, env))) return null;
  return publicUser(user);
}

export function publicUser(u) {
  return { username: u.username, name: u.name, role: u.role };
}

export const can = {
  addRecipes: (u) => u && (u.role === 'owner' || u.role === 'contributor'),
  editRecipe: (u, recipe) => u && (u.role === 'owner' || (u.role === 'contributor' && recipe.addedBy === u.username)),
  addPeople: (u) => !!u,
  managePeople: (u) => u && u.role === 'owner',
};

const str = (v, max = 500) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const lines = (v, maxItems = 200, maxLen = 2000) => {
  const arr = Array.isArray(v) ? v : String(v ?? '').split('\n');
  return arr.map((x) => (typeof x === 'string' ? x : x && x.text) || '').map((x) => String(x).replace(/\s+/g, ' ').trim().slice(0, maxLen)).filter(Boolean).slice(0, maxItems);
};
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};

// Turn whatever the browser sent into a clean recipe record.
// Worked out in the browser (public/shared/nutrition.js) and only checked here.
const DIET_LABELS = ['Keto', 'Diabetic-friendly', 'No added sugar'];
const OLD_DIET_NAMES = { 'Diabetes-friendly': 'Diabetic-friendly' }; // older saves
const dietName = (d) => OLD_DIET_NAMES[d] || d;

export function buildRecipe(input, { slug, user, existing }) {
  const ingredientLines = lines(input.ingredients);
  const steps = lines(input.steps, 100, 4000);
  const title = str(input.title, 160);
  if (!title) throw httpError(400, 'Give the recipe a title.');
  if (!ingredientLines.length && !steps.length) throw httpError(400, 'Add at least one ingredient or step.');
  const flags = glutenFlags(ingredientLines);
  const gluten = ['gf', 'contains'].includes(input.gluten) ? input.gluten : (flags.length ? 'contains' : 'gf');
  const dFlags = dairyFlags(ingredientLines);
  const dairy = ['df', 'contains'].includes(input.dairy) ? input.dairy : (dFlags.length ? 'contains' : 'df');
  const now = new Date().toISOString();
  const tags = [...new Set((Array.isArray(input.tags) ? input.tags : String(input.tags || '').split(','))
    .map((t) => str(t, 40)).filter(Boolean))].slice(0, 20);
  let image = str(input.image, 1000);
  if (image && !/^https?:\/\//i.test(image)) image = '';
  let source = str(input.source, 1000);
  if (source && !/^https?:\/\//i.test(source)) source = '';
  return {
    slug,
    title,
    description: str(input.description, 600),
    image,
    totalMinutes: num(input.totalMinutes),
    servings: num(input.servings),
    yieldText: str(input.yieldText, 80),
    tags,
    type: RECIPE_TYPES.includes(input.type) ? input.type : guessType(title, tags),
    goesWith: [...new Set((Array.isArray(input.goesWith) ? input.goesWith : []).filter((s) => validSlug(s) && s !== slug))].slice(0, 12),
    gluten,
    glutenFlags: flags,
    dairy,
    dairyFlags: dFlags,
    diet: [...new Set((Array.isArray(input.diet) ? input.diet : (existing?.diet || [])).map(dietName).filter((d) => DIET_LABELS.includes(d)))],
    nutri: input.nutri === undefined ? (existing?.nutri || null) : cleanNutri(input.nutri),
    ingredients: ingredientLines.map(parseIngredient).filter(Boolean),
    steps,
    notes: String(input.notes ?? '').trim().slice(0, 4000),
    source,
    site: str(input.site, 120) || (source ? safeHost(source) : ''),
    addedBy: existing ? existing.addedBy : user.username,
    addedByName: existing ? existing.addedByName : user.name,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
    updatedBy: user.username,
  };
}

// The short per-serving nutrition summary the browser works out (see nutritionSummary in
// public/shared/nutrition.js). Only known keys and plain numbers are kept.
const NUTRI_KEYS = ['k', 'p', 'c', 'f', 's', 'fb', 'na', 'cov'];
export function cleanNutri(n) {
  if (!n || typeof n !== 'object' || !Array.isArray(n.g) || n.g.length !== 5) return null;
  const okNum = (v, max) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v * 100) / 100 : null);
  const out = {};
  for (const k of NUTRI_KEYS) {
    const v = okNum(n[k], k === 'na' || k === 'k' ? 100000 : k === 'cov' ? 1 : 10000);
    if (v === null) return null;
    out[k] = v;
  }
  out.g = n.g.map((v) => okNum(v, 1000));
  if (out.g.includes(null)) return null;
  return out;
}

function safeHost(u) {
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; }
}

export function indexEntry(r) {
  return {
    slug: r.slug,
    title: r.title,
    image: r.image,
    totalMinutes: r.totalMinutes,
    servings: r.servings,
    tags: r.tags,
    type: r.type || 'Main dish',
    goesWith: r.goesWith || [],
    gluten: r.gluten,
    dairy: r.dairy,
    diet: r.diet || [],
    nutri: r.nutri || null,
    addedBy: r.addedBy,
    addedByName: r.addedByName,
    site: r.site,
    source: r.source,
    createdAt: r.createdAt,
    ingredientKeys: [...new Set(r.ingredients.map((i) => i.key).filter(Boolean))],
  };
}

// Pick a file name that isn't used yet. Checks the recipe list instead of asking GitHub
// about each name, because the free plan allows only 50 outside calls per request.
export function uniqueSlug(title, taken) {
  const base = slugify(title);
  for (let i = 1; i < 500; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (!taken.has(slug)) {
      taken.add(slug);
      return slug;
    }
  }
  return `${base}-${Date.now()}`;
}

export function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

export function validSlug(s) {
  return /^[a-z0-9][a-z0-9-]{0,80}$/.test(String(s || ''));
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
