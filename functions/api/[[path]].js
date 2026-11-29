// All the server endpoints the web app talks to, under /api/...
import { openList, listText, rebuildWrites } from '../../lib/recipe-list.js';
import { signToken, sessionCookie, SESSION_DAYS, hashPassword, randomToken } from '../../lib/auth.js';
import { getStore, readJSON, updateJSON } from '../../lib/store.js';
import { importLink, fetchPreviewImage } from '../../lib/scrape.js';
import {
  requireSecret, checkLogin, passwordVersion, publicUser, can, buildRecipe, indexEntry,
  uniqueSlug, httpError, validSlug, loadUsers, ownerAccount, ROLES,
} from '../../lib/app.js';

const json = (data, status = 200, headers = {}) => Response.json(data, { status, headers });

async function body(request) {
  try {
    return await request.json();
  } catch {
    throw httpError(400, 'The request was not valid JSON.');
  }
}

function needUser(ctx) {
  const u = ctx.data && ctx.data.user;
  if (!u) throw httpError(401, 'Please log in.');
  return u;
}

const weekRe = /^\d{4}-\d{2}-\d{2}$/;
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const MINE_MAX = 3000;
const MENUS_MAX = 50;
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
const cleanSlugs = (list) => [...new Set((Array.isArray(list) ? list : []).filter(validSlug))].slice(0, MINE_MAX);
// A collection or menu name: plain text, 1 to 40 characters.
const cleanName = (v) => String(v || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
function cleanMine(data) {
  const seen = new Set();
  const collections = (Array.isArray(data && data.collections) ? data.collections : [])
    .map((c) => ({ name: cleanName(c && c.name), slugs: cleanSlugs(c && c.slugs) }))
    .filter((c) => c.name && !seen.has(c.name.toLowerCase()) && seen.add(c.name.toLowerCase()))
    .slice(0, 60)
    .sort(byName);
  return { slugs: cleanSlugs(data && data.slugs), collections };
}
// Count everyone's favorites from their files. Only needed once, before the tally file exists.
async function tallyFavorites(store) {
  const files = (await store.list('mine')).filter((n) => /^[a-z0-9._-]+\.json$/i.test(n)).slice(0, 40);
  const texts = await Promise.all(files.map((n) => store.getText(`mine/${n}`)));
  const counts = {};
  for (const t of texts) {
    let data = null;
    try { data = JSON.parse(t); } catch { continue; }
    for (const s of cleanMine(data).slugs) counts[s] = (counts[s] || 0) + 1;
  }
  return counts;
}
function cleanMade(data) {
  const log = {};
  const src = data && typeof data.log === 'object' && data.log ? data.log : {};
  for (const [slug, list] of Object.entries(src)) {
    if (!validSlug(slug) || !Array.isArray(list)) continue;
    const clean = list.filter((e) => e && typeof e.u === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(String(e.d)))
      .map((e) => ({ u: e.u.slice(0, 40), n: String(e.n || e.u).slice(0, 60), d: e.d }));
    if (clean.length) log[slug] = clean;
  }
  return { log };
}
function cleanMenus(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .map((m) => ({ name: cleanName(m && m.name), days: cleanPlan({ days: m && m.days }, '').days }))
    .filter((m) => m.name && !seen.has(m.name.toLowerCase()) && seen.add(m.name.toLowerCase()))
    .slice(0, MENUS_MAX)
    .sort(byName);
}

function cleanPlan(input, week) {
  const days = {};
  for (const d of DAYS) {
    const list = Array.isArray(input?.days?.[d]) ? input.days[d] : [];
    days[d] = list.slice(0, 20).map((e) => ({
      id: String(e.id || '').slice(0, 40) || Math.random().toString(36).slice(2, 10),
      slug: validSlug(e.slug) ? e.slug : null,
      title: String(e.title || '').slice(0, 160),
      servings: Number(e.servings) > 0 ? Math.min(Number(e.servings), 100) : null,
    })).filter((e) => e.slug || e.title);
  }
  return {
    week,
    days,
    checked: (Array.isArray(input?.checked) ? input.checked : []).map((x) => String(x).slice(0, 200)).slice(0, 500),
    extras: (Array.isArray(input?.extras) ? input.extras : []).slice(0, 100).map((x) => ({
      id: String(x.id || Math.random().toString(36).slice(2, 10)).slice(0, 40),
      text: String(x.text || '').slice(0, 200),
    })).filter((x) => x.text),
  };
}

// If a recipe has an original link but no photo, use the preview picture from that page.
async function fillMissingPhoto(input) {
  if (input && !input.image && /^https?:\/\//i.test(String(input.source || ''))) {
    input.image = await fetchPreviewImage(String(input.source));
  }
}

// (Links between recipes, like "1 cup Salsa Verde", are found by the app when you open a
// recipe, so the server doesn't need to work them out when saving.)

// Save new recipes and add them to the recipe list, all in one commit.
// Returns { saved: [recipe], failed: [{ title, error }] }.
async function addRecipes(store, inputs, user, message) {
  return store.transaction(['slugs.json'], async (cur, read) => {
    const list = await openList(cur, read);
    const taken = list.takenSlugs();
    const writes = {};
    const saved = [];
    const failed = [];
    for (const input of inputs) {
      try {
        const recipe = buildRecipe(input, { slug: uniqueSlug(input.title || 'recipe', taken), user });
        writes[`recipes/${recipe.slug}.json`] = recipe;
        await list.add(indexEntry(recipe));
        saved.push(recipe);
      } catch (e) {
        failed.push({ title: String(input?.title || 'Untitled').slice(0, 160), error: e.message });
      }
    }
    return { writes: saved.length ? { ...writes, ...list.writes() } : {}, value: { saved, failed } };
  }, message);
}

// The login cookie for a person.
async function loginCookie(user, env) {
  const exp = Date.now() + SESSION_DAYS * 86400000;
  const token = await signToken({ t: 'session', u: user.username, pv: await passwordVersion(user, env), exp }, requireSecret(env));
  return sessionCookie(token, SESSION_DAYS * 86400);
}
const INVITE_DAYS = 14;
const cleanInvites = (data) => (Array.isArray(data && data.invites) ? data.invites : []);
// Invites still waiting: not used, not cancelled, not too old.
const openInvites = (list) => list.filter((i) => !i.usedBy && !i.cancelled && Date.parse(i.expires) > Date.now());
const USERNAME_RULE = /^[a-z0-9._-]{2,32}$/;

async function handle(ctx) {
  const { request, env } = ctx;
  const method = request.method;
  const parts = (Array.isArray(ctx.params.path) ? ctx.params.path : [ctx.params.path]).filter(Boolean);
  const route = parts.join('/');

  // Block cross-site form posts: every change must be sent as JSON by our own app.
  if (method !== 'GET' && method !== 'HEAD') {
    const type = request.headers.get('Content-Type') || '';
    if (!type.includes('application/json')) throw httpError(415, 'Send JSON.');
  }

  const store = getStore(env);

  // ---------- login ----------
  if (route === 'login' && method === 'POST') {
    const { username, password } = await body(request);
    if (!username || !password) throw httpError(400, 'Enter your username and password.');
    const user = await checkLogin(env, store, username, password);
    if (!user) {
      await new Promise((r) => setTimeout(r, 400));
      throw httpError(401, "That username and password don't match.");
    }
    return json({ user: publicUser(user) }, 200, { 'Set-Cookie': await loginCookie(user, env) });
  }

  // ---------- joining with an invite link (no login needed) ----------
  if (route === 'join') {
    const input = method === 'POST' ? await body(request) : {};
    const code = String(method === 'POST' ? input.code || '' : new URL(request.url).searchParams.get('code') || '');
    const gone = () => httpError(400, 'This invite link has expired, was already used, or was cancelled. Ask for a new one.');
    if (!/^[A-Za-z0-9_-]{12,40}$/.test(code)) throw gone();
    if (method === 'GET') {
      const cur = await store.getLatest('invites.json');
      const inv = openInvites(cleanInvites(cur && cur.data)).find((i) => i.id === code);
      if (!inv) throw gone();
      return json({ name: inv.name, invitedBy: inv.byName });
    }
    if (method === 'POST') {
      const owner = ownerAccount(env);
      const username = String(input.username || '').trim().toLowerCase();
      const name = String(input.name || '').trim().slice(0, 60);
      if (!USERNAME_RULE.test(username)) throw httpError(400, 'Usernames are 2 to 32 letters, numbers, dots, dashes or underscores.');
      if (owner && username === owner.username) throw httpError(400, 'That username is taken. Try another.');
      if (String(input.password || '').length < 8) throw httpError(400, 'Passwords need at least 8 characters.');
      const pw = await hashPassword(String(input.password));
      const created = await store.transaction(['users.json', 'invites.json'], (cur) => {
        const invites = cleanInvites(cur['invites.json']);
        const inv = openInvites(invites).find((i) => i.id === code);
        if (!inv) throw gone();
        const users = Array.isArray(cur['users.json'] && cur['users.json'].users) ? cur['users.json'].users : [];
        if (users.some((u) => u.username === username)) throw httpError(400, 'That username is taken. Try another.');
        const person = { username, name: name || inv.name, role: inv.role, ...pw, addedBy: inv.by, createdAt: new Date().toISOString() };
        inv.usedBy = username;
        inv.usedAt = person.createdAt;
        return { writes: { 'users.json': { ...(cur['users.json'] || {}), users: [...users, person] }, 'invites.json': { invites } }, value: person };
      }, `Joined with an invite: ${username}`);
      return json({ user: publicUser(created) }, 201, { 'Set-Cookie': await loginCookie(created, env) });
    }
  }
  if (route === 'logout' && method === 'POST') {
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
  }

  const user = needUser(ctx);

  if (route === 'me' && method === 'GET') return json({ user });

  // ---------- change your own password ----------
  if (route === 'me/password' && method === 'POST') {
    const owner = ownerAccount(env);
    if (owner && user.username === owner.username) throw httpError(400, "Your password is the OWNER_PASSWORD setting in Cloudflare. Change it there.");
    const { current, password } = await body(request);
    if (String(password || '').length < 8) throw httpError(400, 'Your new password needs at least 8 characters.');
    if (!(await checkLogin(env, store, user.username, String(current || '')))) throw httpError(400, "Your current password isn't right.");
    const pw = await hashPassword(String(password));
    let updated = null;
    await updateJSON(store, 'users.json', (data) => {
      const u = (data.users || []).find((x) => x.username === user.username);
      if (!u) throw httpError(404, 'Person not found.');
      Object.assign(u, pw);
      updated = u;
      return data;
    }, `Password change: ${user.username}`, { users: [] });
    // A new password logs out other devices. Keep this one logged in.
    return json({ ok: true }, 200, { 'Set-Cookie': await loginCookie(updated, env) });
  }

  // ---------- invite links ----------
  if (route === 'invites' || route.startsWith('invites/')) {
    if (!can.addPeople(user)) throw httpError(403, "You can't invite people.");
    const isOwner = can.managePeople(user);
    const mine = (i) => isOwner || i.by === user.username;
    const show = (i) => ({ id: i.id, name: i.name, role: i.role, by: i.by, byName: i.byName, expires: i.expires });
    if (route === 'invites' && method === 'GET') {
      const cur = await store.getLatest('invites.json');
      return json({ invites: openInvites(cleanInvites(cur && cur.data)).filter(mine).map(show) });
    }
    if (route === 'invites' && method === 'POST') {
      const input = await body(request);
      const name = String(input.name || '').trim().slice(0, 60);
      if (!name) throw httpError(400, 'Add their name.');
      if (!ROLES.includes(input.role) || input.role === 'owner') throw httpError(400, 'Pick contributor or viewer.');
      const invite = { id: randomToken(12), name, role: input.role, by: user.username, byName: user.name || user.username, createdAt: new Date().toISOString(), expires: new Date(Date.now() + INVITE_DAYS * 86400000).toISOString() };
      await updateJSON(store, 'invites.json', (data) => {
        // Keep the file small: drop invites that ended more than 60 days ago.
        const keep = cleanInvites(data).filter((i) => Date.parse(i.expires) > Date.now() - 60 * 86400000);
        if (openInvites(keep).filter((i) => i.by === user.username).length >= 20) throw httpError(400, 'You have 20 invites waiting. Cancel some first.');
        return { invites: [...keep, invite] };
      }, `Invite: ${name} (by ${user.username})`, { invites: [] });
      return json({ invite: show(invite), path: `/join#${invite.id}` }, 201);
    }
    if (parts.length === 2 && method === 'DELETE') {
      await updateJSON(store, 'invites.json', (data) => {
        const invites = cleanInvites(data);
        const inv = invites.find((i) => i.id === parts[1]);
        if (!inv || !mine(inv)) throw httpError(404, 'Invite not found.');
        inv.cancelled = true;
        return { invites };
      }, `Cancel invite (${user.username})`, { invites: [] });
      return json({ ok: true });
    }
  }

  // ---------- recipes ----------
  if (route === 'recipes' && method === 'GET') {
    // Join the small list files as text without unpacking them (keeps this fast with thousands of recipes).
    return new Response(await listText(store), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  }

  if (route === 'recipes' && method === 'POST') {
    if (!can.addRecipes(user)) throw httpError(403, "Your account can view recipes but can't add them.");
    const input = await body(request);
    await fillMissingPhoto(input);
    const { saved, failed } = await addRecipes(store, [input], user, `Add recipe: ${String(input.title || '').slice(0, 80)} (by ${user.username})`);
    if (!saved.length) throw httpError(400, failed[0].error);
    const recipe = saved[0];
    return json({ recipe }, 201);
  }

  if (route === 'recipes/bulk' && method === 'POST') {
    if (!can.addRecipes(user)) throw httpError(403, "Your account can view recipes but can't add them.");
    const { recipes } = await body(request);
    if (!Array.isArray(recipes) || !recipes.length) throw httpError(400, 'Nothing to save.');
    if (recipes.length > 25) throw httpError(400, 'Save at most 25 recipes at a time.');
    // Recipes with a link but no photo: borrow the page's preview picture (a few at a time).
    const needPhoto = recipes.filter((r) => r && !r.image && r.source).slice(0, 10);
    await Promise.all(needPhoto.map(fillMissingPhoto));
    const { saved, failed } = await addRecipes(store, recipes.filter((x) => x && typeof x === 'object'), user, `Add ${recipes.length} recipes (by ${user.username})`);
    return json({ saved: saved.map((r) => ({ slug: r.slug, title: r.title })), failed }, 201);
  }

  if (parts[0] === 'recipes' && parts.length === 2 && parts[1] !== 'bulk') {
    const slug = parts[1];
    if (!validSlug(slug)) throw httpError(404, 'Recipe not found.');
    const path = `recipes/${slug}.json`;
    if (method === 'GET') {
      const cur = await store.get(path);
      if (!cur) throw httpError(404, 'Recipe not found.');
      return json({ recipe: cur.data });
    }
    const input = method === 'PUT' ? await body(request) : null;
    if (input) {
      const existing = await store.get(path);
      if (existing && input.source && input.source !== existing.data.source) await fillMissingPhoto(input);
    }
    const result = await store.transaction([path, 'slugs.json'], async (cur, read) => {
      const old = cur[path];
      if (!old) throw httpError(404, 'Recipe not found.');
      if (!can.editRecipe(user, old)) throw httpError(403, 'Only the person who added this recipe (or the owner) can change it.');
      const list = await openList(cur, read);
      if (method === 'DELETE') {
        await list.remove(slug);
        return { writes: { [path]: null, ...list.writes() }, value: { ok: true } };
      }
      if (method === 'PUT') {
        const recipe = buildRecipe(input, { slug, user, existing: old });
        await list.replace(indexEntry(recipe));
        return { writes: { [path]: recipe, ...list.writes() }, value: { recipe } };
      }
      throw httpError(405, 'Not allowed.');
    }, `${method === 'DELETE' ? 'Delete' : 'Edit'} recipe: ${slug} (by ${user.username})`);
    return json(result);
  }

  // ---------- scraping ----------
  if (route === 'scrape' && method === 'POST') {
    if (!can.addRecipes(user)) throw httpError(403, "Your account can view recipes but can't add them.");
    const { url } = await body(request);
    try {
      const recipe = await importLink(String(url || '').trim());
      return json({ recipe });
    } catch (e) {
      throw httpError(422, e.message);
    }
  }

  // ---------- meal plans (one per person per week) ----------
  if (route === 'plan' || route === 'plan/add') {
    const week = new URL(request.url).searchParams.get('week') || '';
    if (!weekRe.test(week)) throw httpError(400, 'Pick a week.');
    const path = `plans/${user.username}/${week}.json`;
    // Always the latest saved copy, never a cached one.
    if (method === 'GET' && route === 'plan') {
      const cur = await store.getLatest(path);
      return json({ plan: cleanPlan(cur ? cur.data : {}, week) });
    }
    // Add meals to one day. Done here, on top of the latest saved plan, so adding never
    // brings back a meal that was just removed (or drops one that was just added).
    if (method === 'POST' && route === 'plan/add') {
      const { day, items } = await body(request);
      if (!DAYS.includes(day)) throw httpError(400, 'Pick a day.');
      if (!Array.isArray(items) || !items.length || items.length > 10) throw httpError(400, 'Nothing to add.');
      const plan = await store.transaction([path], (cur) => {
        const next = cleanPlan(cur[path] || {}, week);
        const added = cleanPlan({ days: { [day]: items } }, week).days[day];
        if (next.days[day].length + added.length > 20) throw httpError(400, 'That day already has 20 meals. Remove some first.');
        next.days[day].push(...added);
        return { writes: { [path]: next }, value: next };
      }, `Meal plan ${week} (${user.username})`);
      return json({ plan });
    }
    if (method === 'PUT' && route === 'plan') {
      const input = await body(request);
      const plan = cleanPlan(input, week);
      await updateJSON(store, path, () => plan, `Meal plan ${week} (${user.username})`, {});
      return json({ plan });
    }
  }

  // ---------- my favorites (each person's own list, with their own collections) ----------
  if (route === 'mine') {
    const path = `mine/${user.username}.json`;
    if (method === 'GET') {
      const cur = await store.getLatest(path);
      return json(cleanMine(cur && cur.data));
    }
    // Every change is made on top of the latest saved list, so nothing gets lost.
    if (method === 'POST') {
      const input = await body(request);
      const add = cleanSlugs(input.add);
      const remove = new Set(cleanSlugs(input.remove));
      const collect = input.collect && validSlug(input.collect.slug)
        ? { slug: input.collect.slug, names: [...new Set((Array.isArray(input.collect.names) ? input.collect.names : []).map(cleanName).filter(Boolean))].slice(0, 20) }
        : null;
      const rename = input.rename ? { from: cleanName(input.rename.from), to: cleanName(input.rename.to) } : null;
      const drop = cleanName(input.drop);
      if (!add.length && !remove.size && !collect && !(rename && rename.from && rename.to) && !drop) throw httpError(400, 'Nothing to change.');
      const value = await store.transaction([path, 'favcounts.json'], async (cur) => {
        const m = cleanMine(cur[path]);
        const before = new Set(m.slugs);
        const same = (a, b) => a.toLowerCase() === b.toLowerCase();
        if (remove.size) {
          m.slugs = m.slugs.filter((x) => !remove.has(x));
          m.collections.forEach((c) => { c.slugs = c.slugs.filter((x) => !remove.has(x)); });
        }
        if (add.length) m.slugs = [...add, ...m.slugs.filter((x) => !add.includes(x))];
        if (collect) {
          // Putting a recipe in a collection also makes it a favorite.
          if (!m.slugs.includes(collect.slug)) m.slugs.unshift(collect.slug);
          for (const name of collect.names) if (!m.collections.some((c) => same(c.name, name))) m.collections.push({ name, slugs: [] });
          m.collections.forEach((c) => {
            const want = collect.names.some((n) => same(n, c.name));
            c.slugs = c.slugs.filter((x) => x !== collect.slug);
            if (want) c.slugs.unshift(collect.slug);
          });
        }
        if (rename && rename.from && rename.to) {
          const from = m.collections.find((c) => same(c.name, rename.from));
          const into = m.collections.find((c) => same(c.name, rename.to) && c !== from);
          if (from && into) { into.slugs = [...new Set([...into.slugs, ...from.slugs])]; m.collections = m.collections.filter((c) => c !== from); }
          else if (from) from.name = rename.to;
        }
        if (drop) m.collections = m.collections.filter((c) => !same(c.name, drop));
        const next = cleanMine(m);
        // Keep the family tally in step, so the home page reads one small file however many people there are.
        const counts = cur['favcounts.json'] && cur['favcounts.json'].counts ? { ...cur['favcounts.json'].counts } : await tallyFavorites(store);
        const after = new Set(next.slugs);
        for (const s of after) if (!before.has(s)) counts[s] = (counts[s] || 0) + 1;
        for (const s of before) if (!after.has(s)) { counts[s] = (counts[s] || 0) - 1; if (counts[s] <= 0) delete counts[s]; }
        return { writes: { [path]: next, 'favcounts.json': { counts } }, value: next };
      }, `Favorites (${user.username})`);
      return json(value);
    }
  }

  // ---------- "Made it": one shared list for the whole family ----------
  if (route.startsWith('made/')) {
    const slug = route.slice(5);
    if (!validSlug(slug)) throw httpError(400, 'Unknown recipe.');
    if (method === 'GET') {
      const cur = await store.getLatest('made.json');
      return json({ entries: cleanMade(cur && cur.data).log[slug] || [] });
    }
    if (method === 'POST') {
      const { date, on } = await body(request);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw httpError(400, 'Bad date.');
      const entries = await store.transaction(['made.json'], (cur) => {
        const data = cleanMade(cur['made.json']);
        const list = (data.log[slug] || []).filter((e) => !(e.u === user.username && e.d === date));
        if (on) list.push({ u: user.username, n: String(user.name || user.username).slice(0, 60), d: date });
        list.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
        if (list.length) data.log[slug] = list.slice(-200);
        else delete data.log[slug];
        return { writes: { 'made.json': data }, value: data.log[slug] || [] };
      }, `${on ? 'Made' : 'Not made'}: ${slug} (${user.username})`);
      return json({ entries });
    }
  }

  // ---------- family favorites and "made it" counts, for the home page ----------
  if (route === 'family' && method === 'GET') {
    const [tallyText, madeText] = await Promise.all([store.getText('favcounts.json'), store.getText('made.json')]);
    let favorites = null;
    try { favorites = JSON.parse(tallyText).counts; } catch { /* no tally yet */ }
    if (!favorites) favorites = await tallyFavorites(store);
    let madeData = null;
    try { madeData = JSON.parse(madeText); } catch { /* nothing made yet */ }
    const made = {};
    for (const [s, list] of Object.entries(cleanMade(madeData).log)) made[s] = { n: list.length, last: list[list.length - 1].d };
    return json({ favorites, made });
  }

  // ---------- saved menus (each person's own) ----------
  if (route === 'menus') {
    const path = `menus/${user.username}.json`;
    if (method === 'GET') {
      const cur = await store.getLatest(path);
      return json({ menus: cleanMenus(cur && cur.data && cur.data.menus) });
    }
    if (method === 'POST') {
      const input = await body(request);
      const drop = cleanName(input.drop);
      const save = input.save ? { name: cleanName(input.save.name), days: cleanPlan({ days: input.save.days }, '').days } : null;
      if (save && !save.name) throw httpError(400, 'Give the menu a name.');
      if (save && !DAYS.some((d) => save.days[d].length)) throw httpError(400, 'That menu has no meals.');
      if (!save && !drop) throw httpError(400, 'Nothing to change.');
      const menus = await store.transaction([path], (cur) => {
        let list = cleanMenus(cur[path] && cur[path].menus);
        const same = (m, name) => m.name.toLowerCase() === name.toLowerCase();
        if (drop) list = list.filter((m) => !same(m, drop));
        if (save) {
          list = list.filter((m) => !same(m, save.name));
          if (list.length >= MENUS_MAX) throw httpError(400, `You can keep up to ${MENUS_MAX} menus. Delete one first.`);
          list.push(save);
        }
        const next = cleanMenus(list);
        return { writes: { [path]: { menus: next } }, value: next };
      }, `Menus (${user.username})`);
      return json({ menus });
    }
  }

  // ---------- what's in your kitchen ----------
  if (route === 'pantry') {
    const path = `pantry/${user.username}.json`;
    if (method === 'GET') return json(await readJSON(store, path, { items: [] }));
    if (method === 'PUT') {
      const input = await body(request);
      const items = [...new Set((Array.isArray(input.items) ? input.items : [])
        .map((x) => String(x).replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean))].slice(0, 300);
      await updateJSON(store, path, () => ({ items }), `Kitchen list (${user.username})`, { items: [] });
      return json({ items });
    }
  }

  // ---------- people ----------
  // Anyone who is logged in can add a person. Only the owner can see the list,
  // change someone, or remove them.
  if (parts[0] === 'users') {
    const owner = ownerAccount(env);
    if (!(route === 'users' && method === 'POST') && !can.managePeople(user)) throw httpError(403, 'Only the owner can see or change the people list.');
    if (route === 'users' && method === 'GET') {
      const users = await loadUsers(store);
      return json({ users: [owner, ...users].filter(Boolean).map((u) => ({ ...publicUser(u), addedBy: u.addedBy || null })) });
    }
    if (route === 'users' && method === 'POST') {
      const input = await body(request);
      const username = String(input.username || '').trim().toLowerCase();
      if (!/^[a-z0-9._-]{2,32}$/.test(username)) throw httpError(400, 'Usernames are 2 to 32 letters, numbers, dots, dashes or underscores.');
      if (owner && username === owner.username) throw httpError(400, 'That username is taken.');
      if (!ROLES.includes(input.role) || input.role === 'owner') throw httpError(400, 'Pick contributor or viewer.');
      if (String(input.password || '').length < 8) throw httpError(400, 'Passwords need at least 8 characters.');
      const pw = await hashPassword(String(input.password));
      await updateJSON(store, 'users.json', (data) => {
        data.users = Array.isArray(data.users) ? data.users : [];
        if (data.users.some((u) => u.username === username)) throw httpError(400, 'That username is taken.');
        data.users.push({ username, name: String(input.name || username).trim().slice(0, 60), role: input.role, ...pw, addedBy: user.username, createdAt: new Date().toISOString() });
        return data;
      }, `Add person: ${username}`, { users: [] });
      return json({ ok: true }, 201);
    }
    if (parts.length === 2) {
      const username = parts[1].toLowerCase();
      if (owner && username === owner.username) throw httpError(400, "The owner account is set in Cloudflare settings and can't be changed here.");
      if (method === 'PUT') {
        const input = await body(request);
        if (input.role && (!ROLES.includes(input.role) || input.role === 'owner')) throw httpError(400, 'Pick contributor or viewer.');
        if (input.password != null && String(input.password).length < 8) throw httpError(400, 'Passwords need at least 8 characters.');
        const pw = input.password ? await hashPassword(String(input.password)) : null;
        await updateJSON(store, 'users.json', (data) => {
          const u = (data.users || []).find((x) => x.username === username);
          if (!u) throw httpError(404, 'Person not found.');
          if (input.role) u.role = input.role;
          if (input.name) u.name = String(input.name).trim().slice(0, 60);
          if (pw) Object.assign(u, pw);
          return data;
        }, `Update person: ${username}`, { users: [] });
        return json({ ok: true });
      }
      if (method === 'DELETE') {
        await updateJSON(store, 'users.json', (data) => {
          data.users = (data.users || []).filter((x) => x.username !== username);
          return data;
        }, `Remove person: ${username}`, { users: [] });
        return json({ ok: true });
      }
    }
  }

  // ---------- rebuild the recipe list from the files (owner only) ----------
  if (route === 'admin/rebuild-index' && method === 'POST') {
    if (!can.managePeople(user)) throw httpError(403, 'Only the owner can do this.');
    const names = (await store.list('recipes')).filter((n) => n.endsWith('.json'));
    if (names.length > 40) throw httpError(400, 'Too many recipes to rebuild in one go on the free plan. Ask for help to run this from GitHub instead.');
    const entries = [];
    for (const n of names) {
      const f = await store.get(`recipes/${n}`);
      if (f && f.data && f.data.slug) entries.push(indexEntry(f.data));
    }
    const writes = await rebuildWrites(store, entries);
    await store.transaction([], () => ({ writes }), 'Rebuild recipe list');
    return json({ count: entries.length });
  }

  throw httpError(404, 'Not found.');
}

export async function onRequest(ctx) {
  try {
    return await handle(ctx);
  } catch (e) {
    const status = e.status || 500;
    return json({ error: status === 500 ? 'Something went wrong: ' + e.message : e.message }, status);
  }
}
