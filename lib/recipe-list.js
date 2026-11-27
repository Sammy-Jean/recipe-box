// The recipe list (what the Recipes page shows) is split into small files of up to
// 150 recipes each: index/0001.json, index/0002.json, and so on. slugs.json says which
// file each recipe is in.
//
// Why: the free Cloudflare plan allows about 10 ms of processing per request. With
// thousands of recipes, a single list file is over 1 MB, and reading and rewriting it on
// every save takes longer than that. Small files keep every save quick however big the
// collection gets.
//
// Older sites kept one index.json. It's moved into the small files automatically the
// first time anything is saved.

export const SHARD_SIZE = 150;
const pad = (n) => String(n).padStart(4, '0');
export const shardPath = (id) => `index/${id}.json`;
const SHARD_NAME = /^\d{4}\.json$/;

// Make changes to the list inside store.transaction(['slugs.json', ...], (cur, read) => ...).
export async function openList(cur, read) {
  const list = new RecipeList(read);
  await list.load(cur['slugs.json']);
  return list;
}

class RecipeList {
  constructor(read) {
    this.read = read;
    this.shards = new Map();
    this.touched = new Set();
    this.extraWrites = {};
  }

  async load(meta) {
    this.meta = meta && meta.map ? meta : { map: {}, last: null };
    if (!meta) {
      // First save on a site that still has the old single list file: move it over.
      const legacy = await this.read('index.json');
      if (legacy && Array.isArray(legacy.recipes)) {
        for (const e of legacy.recipes) if (e && e.slug && !this.meta.map[e.slug]) await this.add(e);
        this.extraWrites['index.json'] = null;
      }
    }
  }

  // Every recipe file name in use, for picking a new unique one.
  takenSlugs() {
    return new Set(Object.keys(this.meta.map));
  }

  async shard(id) {
    if (!this.shards.has(id)) {
      const data = await this.read(shardPath(id));
      this.shards.set(id, { recipes: Array.isArray(data?.recipes) ? data.recipes : [] });
    }
    return this.shards.get(id);
  }

  async add(entry) {
    let id = this.meta.last;
    let shard = id ? await this.shard(id) : null;
    if (!shard || shard.recipes.length >= SHARD_SIZE) {
      id = pad(id ? Number(id) + 1 : 1);
      shard = { recipes: [] };
      this.shards.set(id, shard);
      this.meta.last = id;
    }
    shard.recipes.push(entry);
    this.meta.map[entry.slug] = id;
    this.touched.add(id);
  }

  async replace(entry) {
    const id = this.meta.map[entry.slug];
    if (!id) return this.add(entry);
    const shard = await this.shard(id);
    const i = shard.recipes.findIndex((x) => x.slug === entry.slug);
    if (i >= 0) shard.recipes[i] = entry; else shard.recipes.push(entry);
    this.touched.add(id);
  }

  async remove(slug) {
    const id = this.meta.map[slug];
    if (!id) return;
    const shard = await this.shard(id);
    shard.recipes = shard.recipes.filter((x) => x.slug !== slug);
    delete this.meta.map[slug];
    this.touched.add(id);
  }

  // The files to save: the small list files that changed, plus slugs.json.
  writes() {
    const out = { ...this.extraWrites };
    for (const id of this.touched) {
      const shard = this.shards.get(id);
      // An emptied file is removed, except the newest one, which new recipes go into.
      out[shardPath(id)] = shard.recipes.length || id === this.meta.last ? { recipes: shard.recipes } : null;
    }
    out['slugs.json'] = this.meta;
    return out;
  }
}

// The whole list as one JSON text, for the Recipes page. The small files are joined as
// text, without unpacking them, so this stays quick with thousands of recipes.
export async function listText(store) {
  const names = (await store.list('index')).filter((n) => SHARD_NAME.test(n)).sort();
  if (!names.length) return (await store.getText('index.json')) || '{"recipes":[]}';
  const texts = await Promise.all(names.map((n) => store.getText(`index/${n}`)));
  const parts = [];
  for (const t of texts) {
    if (!t) continue;
    // Each file is {"recipes":[...]}; take what's inside the brackets.
    const a = t.indexOf('[');
    const b = t.lastIndexOf(']');
    if (a >= 0 && b > a + 1) {
      const inner = t.slice(a + 1, b).trim();
      if (inner) parts.push(inner);
    }
  }
  return '{"recipes":[' + parts.join(',') + ']}';
}

// Replace the whole list (used by "Rebuild recipe list").
export async function rebuildWrites(store, entries) {
  const out = {};
  for (const n of (await store.list('index')).filter((x) => SHARD_NAME.test(x))) out[`index/${n}`] = null;
  if ((await store.getText('index.json')) != null) out['index.json'] = null;
  const meta = { map: {}, last: null };
  for (let i = 0; i < entries.length; i += SHARD_SIZE) {
    const id = pad(i / SHARD_SIZE + 1);
    const chunk = entries.slice(i, i + SHARD_SIZE);
    out[shardPath(id)] = { recipes: chunk };
    chunk.forEach((e) => { meta.map[e.slug] = id; });
    meta.last = id;
  }
  out['slugs.json'] = meta;
  return out;
}
