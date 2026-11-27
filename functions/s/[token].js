// Public view of one shared recipe: /s/<token>. Works without logging in until the link expires.
import { readToken } from '../../lib/auth.js';
import { getStore } from '../../lib/store.js';
import { requireSecret, escapeHtml as e, validSlug } from '../../lib/app.js';
import { suggestSwaps } from '../../public/shared/ingredients.js';

function page(title, body, meta = '') {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${e(title)}</title>${meta}
<link rel="stylesheet" href="/app.css">
</head><body class="share-page">${body}</body></html>`;
}

function minutes(m) {
  if (!m) return '';
  const h = Math.floor(m / 60), r = Math.round(m % 60);
  return h ? `${h} hr${r ? ' ' + r + ' min' : ''}` : `${r} min`;
}

export async function onRequestGet({ params, env }) {
  const payload = await readToken(String(params.token || ''), requireSecret(env));
  const headers = { 'Content-Type': 'text/html; charset=utf-8' };
  if (!payload || payload.t !== 'share' || !validSlug(payload.s)) {
    return new Response(page('Link expired', `<main class="share-wrap"><div class="panel"><h1>This link has expired</h1><p>Ask the person who sent it for a new one.</p></div></main>`), { status: 404, headers });
  }
  const file = await getStore(env).get(`recipes/${payload.s}.json`);
  if (!file) {
    return new Response(page('Recipe not found', `<main class="share-wrap"><div class="panel"><h1>This recipe was removed</h1></div></main>`), { status: 404, headers });
  }
  const r = file.data;
  const img = /^https:\/\//i.test(String(r.image || '')) ? r.image : '';
  const swaps = suggestSwaps(r.ingredients.map((i) => i.text));
  const facts = [minutes(r.totalMinutes), r.servings ? `Serves ${r.servings}` : r.yieldText, r.gluten === 'gf' ? 'Gluten-free' : '', r.dairy === 'df' ? 'Dairy-free' : ''].filter(Boolean);
  const meta = `
<meta property="og:title" content="${e(r.title)}">
<meta property="og:description" content="${e(facts.join(' · ') || 'A recipe from our recipe box')}">
${r.image ? `<meta property="og:image" content="${e(r.image)}">` : ''}`;
  const body = `
<main class="share-wrap">
  <header class="recipe-hero${img ? ' with-image' : ''}">
    <div class="hero-text">
      ${r.tags && r.tags.length ? `<div class="badges">${r.tags.slice(0, 6).map((t) => `<span class="badge">${e(t)}</span>`).join('')}</div>` : ''}
      <h1>${e(r.title)}</h1>
      <p class="print-only print-meta">${e([r.servings ? `Serves ${r.servings}` : r.yieldText, minutes(r.totalMinutes)].filter(Boolean).join(' · '))}</p>
      ${facts.length ? `<p class="hero-meta">${facts.map(e).join(' · ')}</p>` : ''}
      <div class="actions no-print"><button class="btn peach" type="button" onclick="window.print()">Save as PDF or print</button></div>
    </div>
    ${img ? `<div class="hero-img"><img class="photo" src="${e(img)}" alt="" referrerpolicy="no-referrer" onerror="this.closest('header').classList.remove('with-image');this.parentNode.remove()"></div>` : ''}
  </header>
  ${r.description ? `<p class="lede">${e(r.description)}</p>` : ''}
  <div class="cols">
    <section class="panel ing-panel"><h2>Ingredients</h2>
      <ul class="plain-list">${r.ingredients.map((i, k) => `<li>${e(i.text)}${swaps.filter((s) => s.index === k).map((s) => `<span class="swap"><span class="swap-tag">${s.diet.toUpperCase()} swap</span> ${e(s.swap)}</span>`).join('')}</li>`).join('')}</ul>
    </section>
    <section class="panel steps-panel"><h2>Steps</h2>
      ${r.steps.map((s, k) => `<div class="step"><span class="n">${k + 1}</span><div>${e(s)}</div></div>`).join('')}
      ${r.notes ? `<div class="notes-box"><h3>Notes</h3><p>${e(r.notes)}</p></div>` : ''}
      ${r.source ? `<p class="source">Original recipe: ${e(r.site || r.source)}</p>` : ''}
    </section>
  </div>
  <p class="share-foot no-print">Shared from a private recipe box. This link stops working on ${new Date(payload.exp).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}.</p>
</main>`;
  return new Response(page(r.title, body, meta), { headers });
}
