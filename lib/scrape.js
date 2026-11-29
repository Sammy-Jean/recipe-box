// Reads a recipe from a web page.
// Almost every recipe site includes a hidden, structured copy of the recipe
// (schema.org "Recipe" data) for Google. We read that instead of the page layout.

import { parseRecipeText, recipeLinksIn } from '../public/shared/paste.js';

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml',
  'Accept-Language': 'en-US,en;q=0.9',
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', deg: '°', frac12: '½', frac14: '¼', frac34: '¾', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', eacute: 'é', egrave: 'è', ntilde: 'ñ', reg: '®', trade: '™', copy: '©' };

export function cleanText(s) {
  if (s == null) return '';
  return String(s)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z0-9]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/<\/?[a-z][^>]*>/gi, '') // tags that were hidden as &lt;b&gt;
    .replace(/\s+/g, ' ')
    .trim();
}

function asArray(v) {
  return v == null ? [] : Array.isArray(v) ? v : [v];
}

function isRecipe(node) {
  return node && typeof node === 'object' && asArray(node['@type']).some((t) => String(t).toLowerCase() === 'recipe');
}

function findRecipe(node, depth = 0) {
  if (!node || depth > 6) return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const r = findRecipe(n, depth + 1);
      if (r) return r;
    }
    return null;
  }
  if (typeof node !== 'object') return null;
  if (isRecipe(node)) return node;
  for (const key of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']) {
    if (node[key]) {
      const r = findRecipe(node[key], depth + 1);
      if (r) return r;
    }
  }
  return null;
}

export function extractJsonLd(html) {
  const blocks = [];
  const re = /<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    let raw = m[1].trim().replace(/^<!--/, '').replace(/-->$/, '').trim();
    try {
      blocks.push(JSON.parse(raw));
    } catch {
      try {
        // Some sites leave raw line breaks inside strings.
        blocks.push(JSON.parse(raw.replace(/[\u0000-\u001F]+/g, ' ')));
      } catch {
        /* skip unreadable block */
      }
    }
  }
  return blocks;
}

// "PT1H30M" -> 90
export function isoMinutes(v) {
  if (!v) return null;
  if (typeof v === 'number') return v;
  const m = String(v).match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/i);
  if (!m) return null;
  const total = (Number(m[1] || 0) * 1440) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
  return total || null;
}

function readSteps(instr) {
  const steps = [];
  const walk = (node) => {
    if (node == null) return;
    if (typeof node === 'string') {
      const t = cleanText(node);
      // A single block of text: split on line breaks or numbered steps.
      t.split(/\n+|(?:^|\s)(?=\d+[.)]\s)/).map((x) => x.replace(/^\d+[.)]\s*/, '').trim()).filter(Boolean).forEach((x) => steps.push(x));
      return;
    }
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node === 'object') {
      const type = asArray(node['@type']).join(' ');
      if (/HowToSection/i.test(type) || node.itemListElement) {
        if (node.name) steps.push(`${cleanText(node.name)}:`);
        return walk(node.itemListElement);
      }
      const text = node.text || node.description || node.name;
      if (text) steps.push(cleanText(text));
    }
  };
  if (typeof instr === 'string') {
    // Keep paragraph breaks from HTML before cleaning.
    const withBreaks = instr.replace(/<\/(p|li)>|<br\s*\/?>/gi, '\n');
    withBreaks.split(/\n+/).forEach((part) => walk(part));
  } else {
    walk(instr);
  }
  return steps.filter((s) => s && s.length > 1);
}

function readImage(img) {
  const first = asArray(img)[0];
  if (!first) return '';
  if (typeof first === 'string') return first;
  return first.url || first.contentUrl || '';
}

function readYield(y) {
  const list = asArray(y).map((x) => cleanText(x)).filter(Boolean);
  if (!list.length) return { servings: null, yieldText: '' };
  const text = list.find((x) => /[a-z]/i.test(x)) || list[0];
  const num = list.map((x) => parseInt(x, 10)).find((n) => !isNaN(n));
  return { servings: num || null, yieldText: text };
}

function readTags(r) {
  const tags = [];
  const add = (v) => {
    for (const piece of asArray(v)) {
      for (const t of String(piece).split(',')) {
        const clean = cleanText(t);
        if (clean && clean.length < 40 && !tags.some((x) => x.toLowerCase() === clean.toLowerCase())) tags.push(clean);
      }
    }
  };
  add(r.recipeCategory);
  add(r.recipeCuisine);
  add(r.keywords);
  return tags.slice(0, 12);
}

// The preview picture a page shows when its link is shared (og:image / twitter:image).
export function findPreviewImage(html, pageUrl) {
  const metas = html.match(/<meta\b[^>]*>/gi) || [];
  for (const want of ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']) {
    for (const tag of metas) {
      const key = (tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i) || [])[1];
      if (!key || key.toLowerCase() !== want) continue;
      const content = (tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i) || [])[1];
      if (!content) continue;
      try {
        const abs = new URL(cleanText(content), pageUrl).toString();
        if (/^https?:\/\//i.test(abs)) return abs;
      } catch { /* skip bad links */ }
    }
  }
  const linkTag = (html.match(/<link\b[^>]*rel=["']image_src["'][^>]*>/i) || [])[0];
  const href = linkTag && (linkTag.match(/\bhref\s*=\s*["']([^"']+)["']/i) || [])[1];
  if (href) {
    try { return new URL(href, pageUrl).toString(); } catch { /* ignore */ }
  }
  return '';
}

// Look up a page's preview picture. Gives up quietly after a few seconds.
export async function fetchPreviewImage(pageUrl) {
  try {
    const u = new URL(pageUrl);
    if (!/^https?:$/.test(u.protocol)) return '';
    const res = await fetch(u.toString(), { headers: BROWSER_HEADERS, redirect: 'follow', signal: AbortSignal.timeout(6000) });
    if (!res.ok) return '';
    const html = (await res.text()).slice(0, 400000); // the tags are near the top
    return findPreviewImage(html, res.url || u.toString());
  } catch {
    return '';
  }
}

export function parseRecipeFromHtml(html, url) {
  const recipe = extractJsonLd(html).map((b) => findRecipe(b)).find(Boolean);
  if (!recipe) return null;
  const ingredients = asArray(recipe.recipeIngredient || recipe.ingredients).map(cleanText).filter(Boolean);
  const steps = readSteps(recipe.recipeInstructions);
  if (!ingredients.length && !steps.length) return null;
  const { servings, yieldText } = readYield(recipe.recipeYield);
  const total = isoMinutes(recipe.totalTime) || ((isoMinutes(recipe.prepTime) || 0) + (isoMinutes(recipe.cookTime) || 0)) || null;
  let site = '';
  try { site = new URL(url).hostname.replace(/^www\./, ''); } catch { /* ignore */ }
  // Photos are never downloaded or stored: only a link is saved. The page's og:image
  // (its share preview) comes first; the recipe data's own image is the fallback.
  let image = findPreviewImage(html, url) || readImage(recipe.image);
  if (image) {
    try { image = new URL(image, url).toString(); } catch { image = ''; }
  }
  return {
    title: cleanText(recipe.name) || 'Untitled recipe',
    description: cleanText(recipe.description).slice(0, 400),
    image,
    totalMinutes: total,
    servings,
    yieldText,
    tags: readTags(recipe),
    ingredients,
    steps,
    source: url,
    site,
  };
}

// ---------- posts on TikTok, Instagram and Facebook ----------
// Their public embed info (what a website gets when it shows a post) includes the
// caption. If the caption links to the recipe on a website, that page is used, since it
// has the full recipe. Otherwise the caption is sorted into ingredients and steps.
const SOCIAL = [
  ['TikTok', /(^|\.)tiktok\.com$/i],
  ['Instagram', /(^|\.)instagram\.com$/i],
  ['Facebook', /(^|\.)(facebook\.com|fb\.watch|fb\.com)$/i],
];
export function socialPlatform(url) {
  try {
    const host = new URL(url).hostname;
    const hit = SOCIAL.find(([, re]) => re.test(host));
    return hit ? hit[0] : null;
  } catch {
    return null;
  }
}
// The embed's HTML, as plain text with its line breaks kept.
function embedText(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .split('\n')
    .map(cleanText)
    .filter((l) => l && !/^(View this (post|video|reel) on (Instagram|Facebook)|A post shared by|Posted by|Watch on Facebook)/i.test(l))
    .join('\n');
}
async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': BROWSER_HEADERS['User-Agent'] } });
  if (!res.ok) throw new Error(`error ${res.status}`);
  return res.json();
}
export async function socialCaption(platform, url) {
  if (platform === 'TikTok') {
    let full = url;
    // Short share links (vm.tiktok.com/…) lead to the full video address.
    if (/^(vm|vt)\.tiktok\.com$/i.test(new URL(url).hostname) || /^\/t\//.test(new URL(url).pathname)) {
      const res = await fetch(url, { headers: BROWSER_HEADERS, redirect: 'follow' });
      full = res.url || url;
    }
    const d = await getJson('https://www.tiktok.com/oembed?url=' + encodeURIComponent(full));
    return { text: String(d.title || ''), author: String(d.author_name || ''), postUrl: full };
  }
  // Meta's embed info has needed no key since June 2026. It may not include every caption.
  const endpoint = platform === 'Instagram' ? 'instagram_oembed' : /\/(videos|reel|watch)\b|fb\.watch/i.test(url) ? 'oembed_video' : 'oembed_post';
  const d = await getJson(`https://graph.facebook.com/v25.0/${endpoint}?omitscript=true&url=${encodeURIComponent(url)}`);
  return { text: String(d.title || '') || embedText(d.html), author: String(d.author_name || ''), postUrl: url };
}
export async function importLink(url) {
  const platform = socialPlatform(url);
  if (!platform) return scrapeUrl(url);
  let post;
  try {
    post = await socialCaption(platform, url);
  } catch {
    throw new Error(`${platform} didn't share this post's caption. Open the post, copy the caption, and use Paste text instead.`);
  }
  const from = `From ${platform}${post.author ? ` (${post.author})` : ''}: ${post.postUrl}`;
  for (const link of recipeLinksIn(post.text)) {
    try {
      const recipe = await scrapeUrl(link);
      return { ...recipe, notes: from, via: platform };
    } catch { /* try the next link, then the caption itself */ }
  }
  const p = parseRecipeText(post.text);
  if (!p.ingredients.length && !p.steps.length) {
    const bio = /link in (my |the )?bio/i.test(post.text);
    throw new Error(`This ${platform} post doesn't have the recipe in its caption${bio ? ' (it says "link in bio")' : ''}. Find the recipe link on their profile, then paste that link here.`);
  }
  return {
    title: p.title || (post.author ? `Recipe from ${post.author}` : 'Untitled recipe'),
    description: '',
    image: '',
    totalMinutes: p.totalMinutes,
    servings: p.servings,
    yieldText: '',
    tags: [],
    ingredients: p.ingredients,
    steps: p.steps,
    notes: [p.notes, from].filter(Boolean).join('\n\n'),
    source: post.postUrl,
    site: platform.toLowerCase() + '.com',
    via: platform,
    fromCaption: true,
  };
}

export async function scrapeUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("That doesn't look like a web link.");
  }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('Only http and https links work.');
  const res = await fetch(parsed.toString(), { headers: BROWSER_HEADERS, redirect: 'follow' });
  if (!res.ok) throw new Error(`The site said no (error ${res.status}). Some sites block automatic imports; add this one by hand.`);
  const html = await res.text();
  const recipe = parseRecipeFromHtml(html, res.url || parsed.toString());
  if (!recipe) throw new Error("Couldn't find recipe data on that page. You can add it by hand instead.");
  return recipe;
}
