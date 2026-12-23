import { hasPending, pendingValues, SETTING_KEYS } from './storage.js';
import { ALIYAH_FIELDS, readingPatch } from './readings.js';

const settingColumn = key => key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);

// The adapter receives its client so sync remains independent of browser/auth setup.
export function createCloudAdapter(client) {
  const revisionColumns = ['progress_revision', 'places_revision'];
  async function pullPlaces(userId) {
    // Newest first, so a limit could only ever drop parshiyos from years ago.
    const { data, error } = await client.from('reader_places')
      .select('year, parsha_id, aliyah, ref, part, at_end, commentary')
      .eq('user_id', userId).order('read_at_ms', { ascending: false }).limit(1000);
    if (error) throw error;
    return data.map(row => ({
      year: row.year, id: row.parsha_id,
      position: { aliyah: row.aliyah, ref: row.ref, part: row.part, end: row.at_end }, commentary: row.commentary,
    }));
  }
  async function pullAllProgress(userId) {
    const rows = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await client.from('progress')
        .select(['year', 'parsha_id', ...ALIYAH_FIELDS].join(', '))
        .eq('user_id', userId).order('year').order('parsha_id').range(offset, offset + 999);
      if (error) throw error;
      rows.push(...data);
      if (data.length < 1000) return rows;
    }
  }
  return {
    /**
     * Downloads progress and places only when their counters differ from `known`, and leaves
     * them undefined otherwise. The counters are read first: a change landing in between
     * shows as a newer counter next time, so it is downloaded twice rather than missed.
     */
    async pull(userId, known = {}) {
      const { data: profile, error } = await client.from('profiles')
        .select([...SETTING_KEYS.map(settingColumn), ...revisionColumns].join(', ')).eq('id', userId).maybeSingle();
      if (error) throw error;
      const revisions = { progress: profile?.progress_revision, places: profile?.places_revision };
      const unchanged = key => revisions[key] !== undefined && revisions[key] === known[key];
      const [rows, places] = await Promise.all([
        unchanged('progress') ? undefined : pullAllProgress(userId),
        unchanged('places') ? undefined : pullPlaces(userId),
      ]);
      return {
        progress: rows && Object.fromEntries(rows.map(row => [`${row.year}:${row.parsha_id}`, readingPatch(row)])),
        places, revisions,
        profile: profile && Object.fromEntries(SETTING_KEYS.map(key => [key, profile[settingColumn(key)]])),
      };
    },
    async writePlaces(userId, places) {
      const now = Date.now();
      // Only a commentary picked here is sent, so reading on doesn't undo one picked on another device.
      // A batch writes the same columns for every row, so the two kinds go separately.
      for (const picked of [false, true]) {
        const rows = places.filter(place => Boolean(place.picked) === picked).map(({ year, id, at, position, commentary }) => ({
          user_id: userId, year, parsha_id: id, age_ms: Math.max(0, now - at),
          aliyah: position.aliyah, ref: position.ref, part: position.part, at_end: position.end,
          ...(picked ? { commentary: commentary ?? null } : {}),
        }));
        if (!rows.length) continue;
        const { error } = await client.from('reader_places').upsert(rows, { onConflict: 'user_id,year,parsha_id' });
        if (error) throw error;
      }
    },
    async writeProgress(userId, key, patch) {
      const sep = key.indexOf(':');
      // Only edited columns participate in ON CONFLICT UPDATE. Unrelated readings
      // made on another device are preserved. False values are deliberate writes.
      const { error } = await client.from('progress').upsert({
        user_id: userId, year: Number(key.slice(0, sep)), parsha_id: key.slice(sep + 1), ...readingPatch(patch),
      }, { onConflict: 'user_id,year,parsha_id' });
      if (error) throw error;
    },
    async writeProfile(userId, patch) {
      const columns = Object.fromEntries(Object.entries(patch).map(([key, value]) => [settingColumn(key), value]));
      const { error } = await client.from('profiles').upsert({ id: userId, ...columns }, { onConflict: 'id' });
      if (error) throw error;
    },
    async clear(userId) {
      const { error } = await client.from('progress').delete().eq('user_id', userId);
      if (error) throw error;
    },
  };
}

// Reading moves the place every few seconds, so it uploads at a calmer pace than checkmarks.
const PLACE_DELAY_MS = 10000;

export function createSyncEngine({
  repository, cloud, userId, places = null,
  onState = () => {}, onData = () => {}, onPlaces = () => {}, lock = (_name, work) => work(),
}) {
  let active = null, timer = null, stopped = false, retryDelay = 1000, known = {};
  function schedule(delay = 400) {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; sync().catch(() => {}); }, delay);
  }
  const unsentPlaces = () => places?.unsentPlaces(userId) ?? [];
  async function pushPlaces() {
    const unsent = unsentPlaces();
    if (stopped || !unsent.length) return;
    await cloud.writePlaces(userId, unsent);
    places.acknowledgePlaces(userId, unsent);
  }
  async function drain() {
    for (;;) {
      if (stopped) return;
      const { pending } = repository.read(userId);
      if (pending.reset) {
        await cloud.clear(userId);
        repository.acknowledgeReset(userId, pending.reset);
        continue;
      }
      const first = Object.entries(pending.progress)[0];
      if (first) {
        const [key, fields] = first;
        await cloud.writeProgress(userId, key, pendingValues(fields));
        repository.acknowledge(userId, { progress: { [key]: fields } });
      } else if (Object.keys(pending.profile).length) {
        await cloud.writeProfile(userId, pendingValues(pending.profile));
        repository.acknowledge(userId, { profile: pending.profile });
      } else return;
    }
  }
  function sync() {
    if (stopped) return Promise.resolve();
    if (active) return active;
    clearTimeout(timer);
    timer = null;
    onState('syncing');
    active = lock(`shnaim-sync:${userId}`, async () => {
      if (stopped) return;
      if (hasPending(repository.read(userId))) await drain();
      if (stopped) return;
      await pushPlaces();
      if (stopped) return;
      const remote = await cloud.pull(userId, known);
      if (stopped) return;
      const record = repository.acceptRemote(userId, remote);
      onData(record.data);
      const moved = remote.places ? places?.acceptPlaces(userId, remote.places) : null;
      if (moved?.length) onPlaces(moved);
      // Only once everything is saved here may the next pull skip it.
      known = { ...remote.revisions };
      // They read on meanwhile. That place goes up next, and what the account then has is needed again.
      const movedOn = unsentPlaces().length > 0;
      if (movedOn) delete known.places;
      retryDelay = 1000;
      onState(hasPending(record) ? 'pending' : 'ok');
      if (hasPending(record)) schedule();
      else if (movedOn && !timer) schedule(PLACE_DELAY_MS);
    }).catch(error => {
      if (!stopped) {
        onState('error');
        schedule(retryDelay);
        retryDelay = Math.min(retryDelay * 2, 60000);
      }
      throw error;
    }).finally(() => { active = null; });
    return active;
  }
  return {
    sync,
    /**
     * Sends everything waiting, including what a sync already running was too early for.
     * If that one fails so does this: someone leaving shouldn't wait for a second timeout.
     */
    async flush() {
      while (active) await active;
      if (!stopped && (unsentPlaces().length || hasPending(repository.read(userId)))) await sync();
    },
    changed() { onState('pending'); schedule(); },
    // Never delays a sync that is already due.
    placeChanged() { if (!timer) schedule(PLACE_DELAY_MS); },
    async clear() {
      clearTimeout(timer);
      if (active) await active.catch(() => {});
      if (stopped) throw new Error('Account changed');
      // Persist intent before touching the server, so a crash or storage failure
      // after deletion cannot cause old pending edits to recreate the data.
      repository.requestReset(userId);
      return sync();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      if (active) await active.catch(() => {});
    },
  };
}
