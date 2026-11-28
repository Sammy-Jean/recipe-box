// Whoever logs in next shouldn't see the last person's offline copy.
if ('caches' in window) caches.keys().then((keys) => keys.forEach((k) => caches.delete(k))).catch(() => {});
const form = document.getElementById('loginForm');
const err = document.getElementById('err');
const go = document.getElementById('go');
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  err.classList.add('hidden');
  const username = form.username.value.trim();
  const password = form.password.value;
  if (!username || !password) {
    err.textContent = 'Enter your username and password.';
    err.classList.remove('hidden');
    return;
  }
  go.disabled = true;
  go.textContent = 'Logging in…';
  try {
    const res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Login failed.');
    // Go on to the recipe they were opening (from a shared link), or the home page.
    location.href = '/' + (location.hash.startsWith('#/') ? location.hash : '');
  } catch (ex) {
    err.textContent = ex.message;
    err.classList.remove('hidden');
    form.password.select();
  } finally {
    go.disabled = false;
    go.textContent = 'Log in';
  }
});
