// Storage: the ledger is tracker/expenses.json in this repo. Reading is public;
// writing goes through the GitHub Contents API with the visitor's own token, so
// every change is a commit with their name on it — a free audit log.

export const REPO = {
  owner: 'tangbryan',
  repo: 'btang-ryu-smay-winter-trip',
  branch: 'main',
  path: 'tracker/expenses.json',
};

// GitHub login → name used in the ledger.
export const LOGINS = {
  tangbryan: 'btang',
  ryanqaz123: 'ryu',
  seanpatrickmay: 'smay',
};

const API = 'https://api.github.com';
const TOKEN_KEY = 'winter-trip-tracker.token';

export const getToken = () => localStorage.getItem(TOKEN_KEY) || '';
export const setToken = (t) => localStorage.setItem(TOKEN_KEY, t.trim());
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

export class ConflictError extends Error {}
export class AuthError extends Error {}

function headers(token) {
  const h = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

const contentsUrl = () => `${API}/repos/${REPO.owner}/${REPO.repo}/contents/${REPO.path}`;

// UTF-8 safe base64 (descriptions can contain ฿, ₫, emoji, Thai script…).
function encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function decode(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

async function fail(res) {
  let msg = `${res.status} ${res.statusText}`;
  try { msg = (await res.json()).message || msg; } catch { /* not json */ }
  if (res.status === 401) throw new AuthError('GitHub rejected the token. It may be expired or mistyped.');
  if (res.status === 403 && /rate limit/i.test(msg)) throw new Error('GitHub rate limit hit. Connect your token for a higher limit, or wait a few minutes.');
  if (res.status === 403 || res.status === 404) throw new AuthError(`GitHub said "${msg}". The token needs write access to ${REPO.owner}/${REPO.repo}.`);
  if (res.status === 409 || res.status === 422) throw new ConflictError(msg);
  throw new Error(`GitHub error: ${msg}`);
}

// → { data, sha }. Falls back to the Pages-served copy if the API is unreachable
// (e.g. rate-limited anonymous visitor), which can lag a commit by a minute.
export async function load(token = getToken()) {
  try {
    const res = await fetch(`${contentsUrl()}?ref=${REPO.branch}&t=${Date.now()}`, { headers: headers(token), cache: 'no-store' });
    if (!res.ok) await fail(res);
    const body = await res.json();
    return { data: JSON.parse(decode(body.content)), sha: body.sha, source: 'github' };
  } catch (err) {
    if (token) throw err;
    const res = await fetch(`./expenses.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw err;
    return { data: await res.json(), sha: null, source: 'pages' };
  }
}

async function save(data, sha, message, token) {
  const res = await fetch(contentsUrl(), {
    method: 'PUT',
    headers: { ...headers(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message,
      content: encode(`${JSON.stringify(data, null, 2)}\n`),
      sha,
      branch: REPO.branch,
    }),
  });
  if (!res.ok) await fail(res);
  return (await res.json()).content.sha;
}

// Apply `change(data)` to the latest ledger and commit it. If someone else
// committed in between, GitHub rejects our stale sha; we re-read and re-apply
// the same change, so two people adding at once both land.
export async function mutate(change, message, token = getToken()) {
  if (!token) throw new AuthError('Connect your GitHub token to make changes.');
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, sha } = await load(token);
    change(data);
    try {
      const newSha = await save(data, sha, message, token);
      return { data, sha: newSha };
    } catch (err) {
      if (!(err instanceof ConflictError) || attempt === 3) throw err;
    }
  }
  throw new Error('unreachable');
}

// → { login, person } where person is null if the login isn't one of us.
export async function whoAmI(token = getToken()) {
  const res = await fetch(`${API}/user`, { headers: headers(token) });
  if (!res.ok) await fail(res);
  const { login } = await res.json();
  return { login, person: LOGINS[login.toLowerCase()] || null };
}
