// Where everything is saved: JSON files in your private GitHub data repo.
// For local testing, set STORAGE=memory to keep data in memory instead.
//
// Every change is one Git commit made with GitHub's Git Data API:
//   - several files (a batch of recipes plus the recipe list) go in ONE commit,
//     which keeps you well under GitHub's limits on saves per hour;
//   - file contents are sent as plain text, which is much lighter on Cloudflare's
//     free-plan computing allowance than the older base64 file API;
//   - if two people save at the same moment, the second save is retried on top of
//     the first, so nothing is lost.

const CACHE_MS = 15000;

export class ConflictError extends Error {}

function json(data, pretty) {
  return JSON.stringify(data, null, pretty ? 2 : 0) + '\n';
}
// The recipe list files are saved compact (no spaces) so they stay small; everything else is easy to read.
const compact = (path) => path === 'index.json' || path === 'slugs.json' || path.startsWith('index/');

class GitHubStore {
  constructor(env) {
    if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) {
      throw new Error('GITHUB_TOKEN and GITHUB_REPO must be set in your Cloudflare settings.');
    }
    this.token = env.GITHUB_TOKEN;
    this.repo = env.GITHUB_REPO.trim();
    this.branch = (env.GITHUB_BRANCH || 'main').trim();
    this.api = `https://api.github.com/repos/${this.repo}`;
  }

  headers(accept = 'application/vnd.github+json') {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: accept,
      'User-Agent': 'recipe-box',
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }

  async call(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { ...this.headers(), 'Content-Type': 'application/json' } : this.headers(),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const text = (await res.text()).slice(0, 200);
      const err = new Error(`GitHub ${method} failed (${res.status}): ${text}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  contentsUrl(path, ref) {
    const clean = path.split('/').map(encodeURIComponent).join('/');
    return `${this.api}/contents/${clean}?ref=${encodeURIComponent(ref || this.branch)}`;
  }

  // A file's text, or null if it doesn't exist. Read as raw text (no base64).
  async getText(path, { fresh = false, ref } = {}) {
    const cacheKey = this.repo + ':' + path;
    if (!fresh && !ref) {
      const hit = GitHubStore.cache.get(cacheKey);
      if (hit && Date.now() - hit.at < CACHE_MS) return hit.text;
    }
    const res = await fetch(this.contentsUrl(path, ref), { headers: this.headers('application/vnd.github.raw+json') });
    let text = null;
    if (res.status === 404) text = null;
    else if (!res.ok) throw new Error(`GitHub read failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    else text = await res.text();
    if (!ref) GitHubStore.cache.set(cacheKey, { at: Date.now(), text });
    return text;
  }

  async get(path, fresh = false) {
    const text = await this.getText(path, { fresh });
    return text == null ? null : { data: JSON.parse(text) };
  }

  // The file exactly as of the latest save, skipping every cache (for things people change
  // often, like meal plans, where an old copy would bring back what they just removed).
  async getLatest(path) {
    const head = await this.call('GET', `${this.api}/commits/${encodeURIComponent(this.branch)}`);
    const text = await this.getText(path, { ref: head.sha });
    return text == null ? null : { data: JSON.parse(text) };
  }

  // List the file names in a folder.
  async list(dir) {
    const res = await fetch(this.contentsUrl(dir), { headers: this.headers() });
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`GitHub list failed (${res.status})`);
    const items = await res.json();
    return Array.isArray(items) ? items.filter((i) => i.type === 'file').map((i) => i.name) : [];
  }

  // Read some files, decide on changes, and save them all as one commit.
  // change(current, read) gets { path: data-or-null } and returns { path: newData-or-null-to-delete }.
  // read(path) loads one more file from the same moment in history, for when which file to
  // change depends on what's in the first ones.
  async transaction(paths, change, message) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const head = await this.call('GET', `${this.api}/commits/${encodeURIComponent(this.branch)}`);
      const current = {};
      for (const p of paths) {
        const text = await this.getText(p, { ref: head.sha });
        current[p] = text == null ? null : JSON.parse(text);
      }
      const read = async (p) => {
        const text = await this.getText(p, { ref: head.sha });
        return text == null ? null : JSON.parse(text);
      };
      const result = await change(current, read);
      const writes = result.writes || {};
      const tree = Object.entries(writes).map(([path, data]) => (data === null
        ? { path, mode: '100644', type: 'blob', sha: null }
        : { path, mode: '100644', type: 'blob', content: json(data, !compact(path)) }));
      if (!tree.length) return result.value;
      const newTree = await this.call('POST', `${this.api}/git/trees`, { base_tree: head.commit.tree.sha, tree });
      const commit = await this.call('POST', `${this.api}/git/commits`, { message, tree: newTree.sha, parents: [head.sha] });
      try {
        await this.call('PATCH', `${this.api}/git/refs/heads/${encodeURIComponent(this.branch)}`, { sha: commit.sha, force: false });
      } catch (e) {
        if (e.status === 422 || e.status === 409) { // someone else saved first: start over on top of theirs
          await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
          continue;
        }
        throw e;
      }
      for (const p of Object.keys(writes)) GitHubStore.cache.delete(this.repo + ':' + p);
      return result.value;
    }
    throw new ConflictError('Too many people saving at once. Please try again.');
  }
}
GitHubStore.cache = new Map();

class MemoryStore {
  async getText(path) {
    return MemoryStore.files.has(path) ? MemoryStore.files.get(path) : null;
  }
  async get(path) {
    const t = await this.getText(path);
    return t == null ? null : { data: JSON.parse(t) };
  }
  async getLatest(path) {
    return this.get(path);
  }
  async list(dir) {
    const prefix = dir.replace(/\/$/, '') + '/';
    return [...MemoryStore.files.keys()].filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/')).map((k) => k.slice(prefix.length));
  }
  async transaction(paths, change) {
    const current = {};
    const read = async (p) => (MemoryStore.files.has(p) ? JSON.parse(MemoryStore.files.get(p)) : null);
    for (const p of paths) current[p] = await read(p);
    const result = await change(current, read);
    for (const [p, data] of Object.entries(result.writes || {})) {
      if (data === null) MemoryStore.files.delete(p);
      else MemoryStore.files.set(p, json(data, !compact(p)));
    }
    return result.value;
  }
}
MemoryStore.files = new Map();

export function getStore(env) {
  return env.STORAGE === 'memory' ? new MemoryStore() : new GitHubStore(env);
}

// Change one JSON file and save it.
export async function updateJSON(store, path, change, message, fallback) {
  return store.transaction([path], async (cur) => {
    const data = cur[path] ?? structuredClone(fallback);
    const next = await change(data);
    return { writes: { [path]: next }, value: next };
  }, message);
}

export async function readJSON(store, path, fallback) {
  const cur = await store.get(path);
  return cur ? cur.data : structuredClone(fallback);
}
