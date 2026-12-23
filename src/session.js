import { SESSION_KEY, cloudEnabled, getClient, getSession, onAuthChange, savedUser, signInReturning, signOut } from './auth.js';
import { createRepository, emptyData, storageKey, hasPending } from './storage.js';
import { createCloudAdapter, createSyncEngine } from './sync.js';
import { createReaderStore } from './reader-model.js';

export function createSessionController() {
  const repository = createRepository(localStorage);
  const places = createReaderStore();
  const listeners = new Set(), placeListeners = new Set();
  // The last account's saved progress shows right away; activate() then confirms who is signed in.
  let user = signInReturning() ? null : savedUser();
  let data = emptyData(), status = user ? 'pending' : 'local', storageOK = true;
  let engine = null, chain = Promise.resolve(), initialized = false, ready = !cloudEnabled || !signInReturning();
  let reconnecting = false;
  let failures = 0; // Syncs failed in a row. One is usually a phone waking up, and fixes itself.
  const lock = (name, work) => navigator.locks ? navigator.locks.request(name, work) : Promise.resolve().then(work);
  const snapshot = () => ({ user, data, status, storageOK, ready, syncProblem: !storageOK || failures > 1 });
  const emit = (refresh = false, accountChanged = false) => {
    for (const listener of listeners) listener(snapshot(), { refresh, accountChanged });
  };
  function load() {
    try { data = repository.read(user?.id).data; storageOK = true; }
    catch { data = emptyData(); storageOK = false; }
  }
  load();
  function mutate(work) {
    try {
      const record = work(user?.id);
      data = record.data;
      storageOK = true;
      if (hasPending(record)) engine?.changed();
      emit();
      return data;
    } catch (error) {
      storageOK = false;
      emit();
      throw error;
    }
  }
  async function activate(session) {
    const next = session?.user || null;
    const same = (next?.id || null) === (user?.id || null);
    if (initialized && same) return;
    // No session, yet its token is still saved: it could not be renewed, most likely offline.
    // The account stays open on this device's copy until it can be.
    if (!next && user && savedUser()?.id === user.id) {
      if (!engine) { status = 'error'; failures += 1; emit(); }
      return;
    }
    // The person may already be reading or checking things off, so don't reset what's on screen.
    const confirmed = same && ready;
    initialized = true;
    await engine?.stop();
    engine = null;
    user = next;
    failures = 0;
    ready = true;
    load();
    status = user ? 'pending' : 'local';
    emit(!confirmed, !confirmed);
    if (!user || !cloudEnabled) return;
    const owner = user.id, client = await getClient();
    if (user?.id !== owner) return; // Signed out while the client was loading.
    engine = createSyncEngine({
      repository, cloud: createCloudAdapter(client), userId: owner, places, lock,
      onState(value) {
        if (user?.id !== owner) return;
        if (value === 'ok') failures = 0;
        else if (value === 'error') failures += 1;
        status = value; emit();
      },
      onPlaces(moved) { if (user?.id === owner) for (const listener of placeListeners) listener(moved); },
      onData(value) {
        if (user?.id !== owner) return;
        const changed = JSON.stringify(data) !== JSON.stringify(value);
        data = value; storageOK = true; emit(changed);
      },
    });
    await engine.sync().catch(() => {});
  }
  function enqueueSession(session) {
    chain = chain.catch(() => {}).then(() => activate(session));
    return chain;
  }
  /** Starts syncing an account that opened from this device's copy, once its session can be renewed. */
  async function connect() {
    if (engine || !user || reconnecting) return;
    reconnecting = true;
    try { await enqueueSession(await getSession()); } finally { reconnecting = false; }
  }
  /** Waits for account changes under way, and refuses to act on a different account than was asked. */
  async function settled() {
    const owner = user?.id;
    await chain;
    if (user?.id !== owner) throw new Error('Account changed');
  }
  const retry = () => (engine ? engine.sync() : connect()).catch(() => {});
  return {
    snapshot,
    places,
    /** The reader saved a new place. It waits its turn rather than syncing at once. */
    placeSaved() { engine?.placeChanged(); },
    /** A deliberate choice, so it goes up as promptly as a check. */
    pickSaved() { engine?.changed(); },
    onPlaces(listener) { placeListeners.add(listener); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    reading(key, patch) { return mutate(owner => repository.reading(owner, key, patch)); },
    settings(patch) { return mutate(owner => repository.settings(owner, patch)); },
    async refresh() {
      await chain;
      if (!engine) await connect();
      if (engine) await engine.sync();
      else if (user) throw new Error('Not connected');
      return data;
    },
    async clear() {
      await settled();
      if (engine) await engine.clear();
      else if (user) {
        // Saved now, and sent to the account as soon as it can be reached.
        mutate(owner => repository.requestReset(owner));
        throw new Error('Not connected');
      }
      else mutate(owner => repository.clear(owner));
    },
    async logout() {
      const owner = user?.id;
      // Pending changes are already durable and belong only to this account.
      // A network failure must not discard them or prevent a local sign-out.
      if (engine) {
        await settled();
        await engine?.flush().catch(() => {});
        if (user?.id !== owner) throw new Error('Account changed');
      }
      await signOut();
      if (savedUser()) return; // Another account signed in meanwhile, and its own event opens it.
      // Without an engine, the queue may still be waiting for a session that can't be renewed.
      await (engine ? enqueueSession(null) : activate(null));
    },
    guestData() { return repository.read(null).data; },
    importData(imported, owner, settings = true) {
      if ((user?.id || null) !== owner) throw new Error('The account changed. Open the preview again.');
      return mutate(id => repository.importData(id, imported, settings));
    },
    start() {
      if (cloudEnabled) {
        onAuthChange(session => {
          // Supabase calls must run outside its auth callback.
          setTimeout(() => enqueueSession(session), 0);
        });
        chain = getSession().then(activate).catch(() => { ready = true; status = 'error'; failures = 2; emit(true); });
      }
      window.addEventListener('online', retry);
      document.addEventListener('visibilitychange', () => {
        // Leaving is the last chance to send the place before they pick up another device.
        if (document.visibilityState === 'visible') retry();
        else engine?.flush().catch(() => {});
      });
      window.addEventListener('storage', event => {
        if (event.key === storageKey(user?.id)) {
          load(); emit(true); retry();
        }
        if (cloudEnabled && event.key === SESSION_KEY && !event.newValue) enqueueSession(null); // Signed out in another tab.
      });
      // Also reconcile two devices left open without a focus or network event.
      setInterval(() => { if (document.visibilityState === 'visible') retry(); }, 60000);
    },
  };
}
