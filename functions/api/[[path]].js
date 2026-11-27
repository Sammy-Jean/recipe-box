// All the server endpoints the web app talks to, under /api/...
import { openList, listText, rebuildWrites } from '../../lib/recipe-list.js';
import { signToken, sessionCookie, SESSION_DAYS, hashPassword } from '../../lib/auth.js';
import { getStore, readJSON, updateJSON } from '../../lib/store.js';
import { scrapeUrl, fetchPreviewImage } from '../../lib/scrape.js';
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
    const exp = Date.now() + SESSION_DAYS * 86400000;
    const token = await signToken({ t: 'session', u: user.username, pv: await passwordVersion(user, env), exp }, requireSecret(env));
    return json({ user: publicUser(user) }, 200, { 'Set-Cookie': sessionCookie(token, SESSION_DAYS * 86400) });
  }
  if (route === 'logout' && method === 'POST') {
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
  }

  const user = needUser(ctx);

  if (route === 'me' && method === 'GET') return json({ user });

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
      const recipe = await scrapeUrl(String(url || '').trim());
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

  // ---------- my recipes (each person's own saved list) ----------
  if (route === 'mine') {
    const path = `mine/${user.username}.json`;
    const clean = (list) => [...new Set((Array.isArray(list) ? list : []).filter(validSlug))].slice(0, MINE_MAX);
    if (method === 'GET') {
      const cur = await store.getLatest(path);
      return json({ slugs: clean(cur && cur.data && cur.data.slugs) });
    }
    // Add or take out recipes, on top of the latest saved list.
    if (method === 'POST') {
      const input = await body(request);
      const add = clean(input.add);
      const remove = new Set(clean(input.remove));
      if (!add.length && !remove.size) throw httpError(400, 'Nothing to change.');
      const slugs = await store.transaction([path], (cur) => {
        const old = clean(cur[path] && cur[path].slugs).filter((s) => !remove.has(s) && !add.includes(s));
        const next = [...add, ...old].slice(0, MINE_MAX);
        return { writes: { [path]: { slugs: next } }, value: next };
      }, `My recipes (${user.username})`);
      return json({ slugs });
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
