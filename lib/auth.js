// Passwords, login sessions and share links. Uses the Web Crypto API built into Cloudflare.

const enc = new TextEncoder();
// Cloudflare's free plan gives each request about 10 ms of computing time, so password
// hashing is kept light. Each saved password remembers its own setting, so you can raise
// PASSWORD_ITERATIONS later (up to 100000) on a paid plan without breaking old logins.
export const DEFAULT_ITERATIONS = 10000;

export function b64url(bytes) {
  let s = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64url(str) {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function randomToken(bytes = 16) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function hashPassword(password, salt = randomToken(16), iterations = DEFAULT_ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations }, key, 256);
  return { salt, hash: b64url(bits), iterations };
}

export async function verifyPassword(password, record) {
  if (!record || !record.salt || !record.hash) return false;
  const check = await hashPassword(password, record.salt, record.iterations || DEFAULT_ITERATIONS);
  return timingSafeEqual(check.hash, record.hash);
}

// Compare two strings without leaking how much of them matched.
export async function safeEquals(a, b) {
  const [x, y] = await Promise.all([a, b].map(async (v) => b64url(await crypto.subtle.digest('SHA-256', enc.encode(String(v))))));
  return timingSafeEqual(x, y);
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

// A signed token: base64url(JSON payload) + "." + signature. Used for login cookies and share links.
export async function signToken(payload, secret) {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  return body + '.' + (await hmac(secret, body));
}

export async function readToken(token, secret, { ignoreExpiry = false } = {}) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  if (!timingSafeEqual(await hmac(secret, body), sig || '')) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(body)));
    if (!ignoreExpiry && payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export const SESSION_COOKIE = 'rb_session';
export const SESSION_DAYS = 30;

export function getCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

export function sessionCookie(value, maxAgeSeconds) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}
