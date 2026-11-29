// Joining with an invite link: /join#<code>. The person picks their own username and password.
const form = document.getElementById('joinForm');
const err = document.getElementById('err');
const go = document.getElementById('go');
const code = location.hash.replace(/^#/, '');
const showError = (msg) => { err.textContent = msg; err.classList.remove('hidden'); };

// Whoever joins next shouldn't see the last person's offline copy.
if ('caches' in window) caches.keys().then((keys) => keys.forEach((k) => caches.delete(k))).catch(() => {});

async function check() {
  try {
    const res = await fetch('/api/join?code=' + encodeURIComponent(code));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'This invite link isn\'t working.');
    document.getElementById('hello').textContent = `${data.invitedBy} invited you to Recipe Box. Set up your login below.`;
    form.name.value = data.name || '';
    form.username.value = String(data.name || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '').slice(0, 20);
    document.getElementById('fields').hidden = false;
    go.hidden = false;
    form.password.focus();
  } catch (e) {
    document.getElementById('hello').textContent = 'Something is wrong with this invite.';
    showError(e.message);
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  err.classList.add('hidden');
  const name = form.name.value.trim();
  const username = form.username.value.trim().toLowerCase();
  const password = form.password.value;
  if (!username) return showError('Pick a username.');
  if (password.length < 8) return showError('Your password needs at least 8 characters.');
  go.disabled = true;
  go.textContent = 'Setting you up…';
  try {
    const res = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name, username, password }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'That didn\'t work. Try again.');
    location.href = '/';
  } catch (ex) {
    showError(ex.message);
    go.disabled = false;
    go.textContent = 'Join';
  }
});

check();
