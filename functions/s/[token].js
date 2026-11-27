// Old share links (/s/<token>) from before recipes were shared by their own address.
// They now send people to the recipe's permanent page, which needs a login.
import { readToken } from '../../lib/auth.js';
import { requireSecret, validSlug } from '../../lib/app.js';

export async function onRequestGet({ params, env, request }) {
  const payload = await readToken(String(params.token || ''), requireSecret(env), { ignoreExpiry: true });
  const to = payload && payload.t === 'share' && validSlug(payload.s) ? `/#/r/${payload.s}` : '/';
  return Response.redirect(new URL(to, request.url).toString(), 302);
}
