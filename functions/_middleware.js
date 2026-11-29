// Runs before every request: blocks anyone who isn't logged in, and keeps search engines out.
import { currentUser } from '../lib/app.js';

const PUBLIC_PATHS = new Set(['/login', '/login.html', '/api/login', '/join', '/join.html', '/join.js', '/api/join', '/robots.txt', '/icon.svg', '/manifest.webmanifest', '/app.css', '/login.js', '/sw.js']);

const PREVIEW_PAGES = new Set(['/', '/index.html', '/login', '/login.html', '/join', '/join.html']);

function isPublic(path) {
  return PUBLIC_PATHS.has(path) || path.startsWith('/s/') || path.startsWith('/icons/');
}

function withSecurityHeaders(res, path) {
  const out = new Response(res.body, res);
  const h = out.headers;
  h.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet, noimageindex');
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('X-Frame-Options', 'DENY');
  h.set('Referrer-Policy', 'no-referrer');
  h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (path.startsWith('/api/') || path === '/' || path.endsWith('.html') || path === '/login' || path === '/join' || path.startsWith('/s/')) {
    h.set('Cache-Control', 'private, no-store');
  }
  return out;
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname;

  let user = null;
  try {
    user = await currentUser(request, env);
  } catch (e) {
    const msg = 'Server setup problem: ' + e.message;
    return withSecurityHeaders(path.startsWith('/api/')
      ? Response.json({ error: msg }, { status: 500 })
      : new Response(msg, { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }), path);
  }
  context.data = context.data || {};
  context.data.user = user;

  if (!user && !isPublic(path)) {
    if (path.startsWith('/api/')) {
      return withSecurityHeaders(Response.json({ error: 'Please log in.' }, { status: 401 }), path);
    }
    return withSecurityHeaders(Response.redirect(new URL('/login', url).toString(), 302), path);
  }
  if (user && (path === '/login' || path === '/login.html')) {
    return withSecurityHeaders(Response.redirect(new URL('/', url).toString(), 302), path);
  }

  let res = await context.next();
  // Link previews (iMessage, WhatsApp, Facebook...) need the full address of the preview
  // picture, so fill in this site's address, whatever domain it's on.
  if (PREVIEW_PAGES.has(path) && res.status === 200 && (res.headers.get('Content-Type') || '').includes('text/html')) {
    const html = (await res.text()).replaceAll('__ORIGIN__', url.origin);
    const headers = new Headers(res.headers);
    headers.delete('Content-Length');
    headers.delete('ETag');
    res = new Response(html, { status: 200, headers });
  }
  return withSecurityHeaders(res, path);
}
