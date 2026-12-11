// Spotify Authorization Code flow with PKCE — runs fully client-side, no secret.
export const SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-library-read',
  'playlist-modify-private',
  'playlist-modify-public',
];

/** Does the stored token carry a scope? (older logins may lack newer scopes) */
export function hasScope(scope) {
  const tok = getStoredToken();
  if (!tok) return false;
  if (!tok.scope) return true; // unknown: assume yes and let the API decide
  return tok.scope.split(' ').includes(scope);
}

export const AUTH_URL = 'https://accounts.spotify.com/authorize';
export const TOKEN_URL = 'https://accounts.spotify.com/api/token';

const K_TOKEN = 'spotiamp.token';
const K_CLIENT = 'spotiamp.clientId';
const K_VERIFIER = 'spotiamp.pkce.verifier';
const K_STATE = 'spotiamp.pkce.state';

const store = () => globalThis.localStorage;

export function redirectUri(loc = globalThis.location) {
  return loc.origin + loc.pathname.replace(/index\.html$/, '');
}

export function getClientId() {
  return (store()?.getItem(K_CLIENT) || globalThis.SPOTIAMP_CONFIG?.clientId || '').trim();
}
export function setClientId(id) {
  if (id) store().setItem(K_CLIENT, id.trim()); else store().removeItem(K_CLIENT);
}

export function base64url(bytes) {
  let s = '';
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomString(len = 64) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const rnd = crypto.getRandomValues(new Uint8Array(len));
  let out = '';
  for (const r of rnd) out += chars[r % chars.length];
  return out;
}

export async function codeChallenge(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(digest);
}

export async function buildAuthUrl(clientId, redirect) {
  const verifier = randomString(64);
  const state = randomString(16);
  store().setItem(K_VERIFIER, verifier);
  store().setItem(K_STATE, state);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    scope: SCOPES.join(' '),
    redirect_uri: redirect,
    state,
    code_challenge_method: 'S256',
    code_challenge: await codeChallenge(verifier),
  });
  return `${AUTH_URL}?${params}`;
}

export async function login() {
  const clientId = getClientId();
  if (!clientId) throw new Error('No Spotify Client ID configured');
  globalThis.location.assign(await buildAuthUrl(clientId, redirectUri()));
}

function saveToken(json, prev = {}) {
  const tok = {
    access_token: json.access_token,
    refresh_token: json.refresh_token || prev.refresh_token,
    expires_at: Date.now() + (json.expires_in || 3600) * 1000 - 60_000,
    scope: json.scope || prev.scope,
  };
  store().setItem(K_TOKEN, JSON.stringify(tok));
  return tok;
}

export function getStoredToken() {
  try { return JSON.parse(store().getItem(K_TOKEN) || 'null'); } catch { return null; }
}

export function isLoggedIn() { return !!getStoredToken()?.access_token; }

/**
 * If the current URL is a Spotify redirect (?code=… or ?error=…), complete the
 * login. Returns 'ok', 'error:<reason>' or null when not a redirect.
 */
export async function handleRedirect() {
  const url = new URL(globalThis.location.href);
  const code = url.searchParams.get('code');
  const err = url.searchParams.get('error');
  if (!code && !err) return null;
  const clean = () => globalThis.history.replaceState(null, '', redirectUri());
  if (err) { clean(); return 'error:' + err; }
  const state = url.searchParams.get('state');
  const expected = store().getItem(K_STATE);
  const verifier = store().getItem(K_VERIFIER);
  store().removeItem(K_STATE);
  store().removeItem(K_VERIFIER);
  if (!expected || state !== expected || !verifier) { clean(); return 'error:state_mismatch'; }
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri(),
      client_id: getClientId(),
      code_verifier: verifier,
    }),
  });
  clean();
  if (!res.ok) return 'error:token_exchange_failed (' + res.status + ')';
  saveToken(await res.json());
  return 'ok';
}

let refreshing = null;
export async function refreshToken() {
  const tok = getStoredToken();
  if (!tok?.refresh_token) throw new Error('Not logged in');
  if (!refreshing) {
    refreshing = (async () => {
      const res = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: getClientId() }),
      });
      if (!res.ok) {
        if (res.status === 400 || res.status === 401) logout();
        throw new Error('Session expired - please log in again');
      }
      return saveToken(await res.json(), tok);
    })().finally(() => { refreshing = null; });
  }
  return refreshing;
}

export async function getAccessToken(force = false) {
  const tok = getStoredToken();
  if (!tok) throw new Error('Not logged in');
  if (force || Date.now() >= tok.expires_at) return (await refreshToken()).access_token;
  return tok.access_token;
}

export function logout() {
  store().removeItem(K_TOKEN);
}
