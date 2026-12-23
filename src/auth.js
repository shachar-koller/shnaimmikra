const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;

export const cloudEnabled = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
export const googleNativeEnabled = Boolean(cloudEnabled && GOOGLE_CLIENT_ID);

// The client's own default, named here so savedUser can read it.
export const SESSION_KEY = cloudEnabled ? `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token` : '';

// A stalled request can stay open for minutes, and sync and sign-out wait on them.
const REQUEST_TIMEOUT_MS = 15000;
const boundedFetch = (input, init = {}) => fetch(input, {
  ...init, signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
});

// Loaded after the first paint: saved progress can be shown and changed without it.
let client = null;
const authListeners = [];
export function getClient() {
  client ||= import('@supabase/supabase-js').then(({ createClient }) => {
    const created = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { fetch: boundedFetch },
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: SESSION_KEY,
      },
    });
    created.auth.onAuthStateChange((_event, session) => { for (const listener of authListeners) listener(session); });
    return created;
  }).catch(error => { client = null; throw error; });
  return client;
}

/** Listeners hear from the client whenever it loads, even if the first attempts fail. */
export function onAuthChange(listener) { authListeners.push(listener); }

/** True while the URL carries the result of a sign-in, which only the client can read. */
export function signInReturning() {
  const hash = new URLSearchParams(location.hash.slice(1)), search = new URLSearchParams(location.search);
  return ['access_token', 'error', 'error_description', 'code'].some(key => hash.has(key) || search.has(key));
}

/**
 * The account signed in on this device, read without the network. Its saved progress can be shown
 * at once. Whether the session is still valid is for getSession to say.
 */
export const savedUser = () => savedSession()?.user ?? null;

function savedSession() {
  if (!cloudEnabled) return null;
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY));
    return session?.refresh_token && session.user?.id ? session : null;
  } catch { return null; }
}

function randomNonce() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}

function waitForGoogleIdentity(timeoutMs = 4000) {
  if (!document.querySelector('#google-identity')) {
    const script = document.createElement('script');
    script.id = 'google-identity';
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    document.head.append(script);
  }
  if (typeof window !== 'undefined' && window.google?.accounts?.id) {
    return Promise.resolve(window.google.accounts.id);
  }
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const interval = setInterval(() => {
      if (window.google?.accounts?.id) {
        clearInterval(interval);
        resolve(window.google.accounts.id);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(interval);
        reject(new Error('Google Identity Services script did not load'));
      }
    }, 50);
  });
}

export function renderGoogleButton(el) {
  if (!googleNativeEnabled || !el) return Promise.reject(new Error('Native Google sign-in not configured'));
  return new Promise(async (resolve, reject) => {
    try {
      await waitForGoogleIdentity();
      const nonce = randomNonce();
      const hashedNonce = await sha256(nonce);
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        nonce: hashedNonce,
        use_fedcm_for_prompt: true,
        callback: async res => {
          try {
            const { data, error } = await (await getClient()).auth.signInWithIdToken({ provider: 'google', token: res.credential, nonce });
            if (error) reject(error);
            else resolve(data.session);
          } catch (error) { reject(error); }
        },
      });
      window.google.accounts.id.renderButton(el, {
        theme: 'outline',
        size: 'large',
        shape: 'pill',
        text: 'continue_with',
        width: Math.min(el.clientWidth || 280, 400),
      });
    } catch (e) {
      reject(e);
    }
  });
}

export async function getSession() {
  const { data } = await (await getClient()).auth.getSession();
  return data.session;
}

export async function signInWithGoogle() {
  if (!cloudEnabled) throw new Error('Cloud sync not configured (missing Supabase env keys)');
  const redirectTo = typeof window !== 'undefined' ? window.location.origin : undefined;
  const { data, error } = await (await getClient()).auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo },
  });
  if (error) throw error;
  return data;
}

const EXPIRY_MARGIN_MS = 2 * 60 * 1000;

/** Always ends the session on this device. Ending it on the server too is best effort. */
export async function signOut() {
  const session = savedSession();
  if (!session) return;
  // Supabase renews an expired session before ending it, which offline takes half a minute and then
  // keeps the session. Without a usable token, forget it here instead. Supabase drops any renewal
  // still under way once the saved session is gone.
  if (session.expires_at * 1000 - Date.now() > EXPIRY_MARGIN_MS) {
    try { await (await getClient()).auth.signOut({ scope: 'local' }); } catch { /* Forgotten below. */ }
  }
  if (savedSession()?.refresh_token === session.refresh_token) localStorage.removeItem(SESSION_KEY);
}
