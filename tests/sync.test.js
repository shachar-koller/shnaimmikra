import test from 'node:test';
import assert from 'node:assert/strict';
import { catchUpRows, currentParsha, schedule, upcomingParshiyos } from '../src/model.js';
import { createTextLoader } from '../src/chumash-text.js';
import { createReaderStore } from '../src/reader-model.js';
import { createRepository } from '../src/storage.js';
import { createCloudAdapter, createSyncEngine } from '../src/sync.js';
import { checkedReadings } from './fixtures.js';

function memoryStorage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), key: index => [...values.keys()][index], get length() { return values.size; } };
}
const at = (aliyah, ref) => ({ aliyah, ref, part: 'first', end: false });

test('catching up starts at the first parsha with checks and skips finished ones', () => {
  const rows = schedule(5787);
  const week = currentParsha(rows, new Date(2026, 10, 8));
  const ids = progress => catchUpRows(rows, id => progress[id] || {}, week).map(row => row.id);
  assert.equal(week.id, 'Toldot');
  assert.deepEqual(ids({}), []);
  assert.deepEqual(ids({ Toldot: { mikra1_1: true } }), []);
  assert.deepEqual(ids({ Noach: { rashi_4: true }, Vayera: checkedReadings('mikra1', 'mikra2', 'rashi') }), ['Noach', 'Lech-Lecha', 'Chayei Sara']);
});

test('upcoming parshiyos include both halves of a double week and cross into the next cycle', () => {
  assert.deepEqual(upcomingParshiyos(new Date(2026, 9, 11)), ['Noach', 'Lech-Lecha']);
  assert.deepEqual(upcomingParshiyos(new Date(2026, 3, 12)), ['Tazria', 'Metzora', 'Achrei Mot', 'Kedoshim']);
  assert.deepEqual(upcomingParshiyos(new Date(2026, 9, 4)), ['Vezot Haberakhah', 'Bereshit']);
});

test('places upload once, keep moves made meanwhile, and otherwise follow the account', () => {
  const storage = memoryStorage(), store = createReaderStore(() => storage);
  store.savePosition(null, 5787, 'Noach', at(1, '7:1'), 100);
  store.savePosition('alice', 5787, 'Noach', at(2, '7:17'), 100);
  store.savePosition('alice-2', 5787, 'Noach', at(3, '8:1'), 100);
  const sent = store.unsentPlaces('alice');
  assert.deepEqual(sent, [{ year: 5787, id: 'Noach', at: 100, position: at(2, '7:17'), commentary: null, picked: false }]);
  store.savePosition('alice', 5787, 'Noach', at(2, '7:18'), 100);
  store.acknowledgePlaces('alice', sent);
  assert.deepEqual(store.unsentPlaces('alice')[0].position, at(2, '7:18'), 'moved within the same moment');
  const remote = position => [{ year: 5787, id: 'Noach', position }];
  assert.deepEqual(store.acceptPlaces('alice', remote(at(0, '6:9'))), [], 'it has yet to be sent');
  store.acknowledgePlaces('alice', store.unsentPlaces('alice'));
  assert.deepEqual(store.unsentPlaces('alice'), []);
  assert.deepEqual(store.acceptPlaces('alice', remote(at(2, '7:18'))), []);
  assert.equal(store.acceptPlaces('alice', remote(at(5, '9:8'))).length, 1, 'whatever either clock says');
  assert.deepEqual(store.position('alice', 5787, 'Noach'), at(5, '9:8'));
  store.savePosition('alice', 5787, 'Noach', at(5, '9:9'), 200);
  assert.deepEqual(createReaderStore(() => storage).unsentPlaces('alice').length, 1, 'waiting places survive a restart');
});

test('an unchanged account keeps saved progress and pending edits, and a failed save is pulled again', async () => {
  const storage = memoryStorage(), repository = createRepository(storage);
  const asked = [];
  let revision = 1, remote = { '5787:Noach': { mikra1_1: true } }, breakPull = false;
  const cloud = {
    async pull(_user, known) {
      asked.push({ ...known });
      const fresh = known.progress !== revision;
      if (breakPull) throw new Error('offline');
      return { progress: fresh ? structuredClone(remote) : undefined, profile: null, revisions: { progress: revision, places: 0 } };
    },
    async writeProgress(_user, key, patch) { remote[key] = { ...remote[key], ...patch }; revision += 1; },
    async writeProfile() {}, async clear() {},
  };
  const engine = createSyncEngine({ repository, cloud, userId: 'alice' });
  try {
    await engine.sync();
    await engine.sync();
    assert.deepEqual(asked, [{}, { progress: 1, places: 0 }]);
    assert.deepEqual(repository.read('alice').data.progress, { '5787:Noach': { mikra1_1: true } });
    repository.reading('alice', '5787:Noach', { mikra2_1: true });
    breakPull = true;
    await assert.rejects(engine.sync());
    breakPull = false;
    await engine.sync();
    assert.deepEqual(asked.at(-1), { progress: 1, places: 0 });
    assert.deepEqual(repository.read('alice').data.progress, { '5787:Noach': { mikra1_1: true, mikra2_1: true } });
  } finally { await engine.stop(); }
});

test('another tab\'s newer place survives this one\'s acknowledgement', () => {
  const storage = memoryStorage(), a = createReaderStore(() => storage), b = createReaderStore(() => storage);
  a.savePosition('alice', 5787, 'Noach', at(1, '7:1'), 100);
  const sent = a.unsentPlaces('alice');
  b.savePosition('alice', 5787, 'Noach', at(2, '7:17'), 200);
  a.acknowledgePlaces('alice', sent);
  assert.deepEqual(createReaderStore(() => storage).unsentPlaces('alice')[0].position, at(2, '7:17'));
});

test('leaving sends a place saved after the running sync uploaded, and never one twice', async () => {
  const storage = memoryStorage(), places = createReaderStore(() => storage), written = [];
  let release, pulling;
  const started = new Promise(resolve => { pulling = resolve; });
  const cloud = {
    async pull() {
      if (!release) await new Promise(resolve => { release = resolve; pulling(); });
      return { profile: null, revisions: { progress: 0, places: 0 } };
    },
    async writePlaces(_user, sent) { written.push(...sent.map(({ position }) => position)); },
  };
  const engine = createSyncEngine({ repository: createRepository(storage), cloud, userId: 'alice', places });
  try {
    const first = engine.sync();
    await started;
    places.savePosition('alice', 5787, 'Noach', at(3, '8:1'));
    engine.placeChanged();
    const leaving = engine.flush();
    release();
    await Promise.all([first, leaving]);
    assert.deepEqual(written, [at(3, '8:1')]);
    await engine.flush();
    assert.equal(written.length, 1);
  } finally { await engine.stop(); }
});

test('leaving does not try again after the running sync fails', async () => {
  const storage = memoryStorage(), places = createReaderStore(() => storage);
  let pulls = 0;
  const cloud = { async pull() { pulls += 1; throw new Error('offline'); }, async writePlaces() {} };
  const engine = createSyncEngine({ repository: createRepository(storage), cloud, userId: 'alice', places });
  try {
    const first = engine.sync();
    places.savePosition('alice', 5787, 'Noach', at(3, '8:1'));
    await Promise.all([assert.rejects(first), assert.rejects(engine.flush())]);
    assert.equal(pulls, 1);
    assert.equal(places.unsentPlaces('alice').length, 1);
  } finally { await engine.stop(); }
});

test('places upload with their age, so the device\'s clock does not matter', async () => {
  let rows;
  const cloud = createCloudAdapter({ from: () => ({ async upsert(sent) { rows = sent; return {}; } }) });
  const ages = [Date.now() - 60000, Date.now() + 86400000].map(time => ({ year: 5787, id: 'Noach', at: time, position: at(0, '6:9') }));
  await cloud.writePlaces('alice', ages);
  assert.ok(rows[0].age_ms >= 60000 && rows[0].age_ms < 65000);
  assert.equal(rows[1].age_ms, 0);
  assert.ok(!('read_at_ms' in rows[0]));
});

test('a commentary is uploaded only from where it was picked', async () => {
  const batches = [];
  const cloud = createCloudAdapter({ from: () => ({ async upsert(sent) { batches.push(sent); return {}; } }) });
  const place = (id, extra) => ({ year: 5787, id, at: Date.now(), position: at(0, '6:9'), ...extra });
  await cloud.writePlaces('alice', [
    place('Noach', { commentary: 'both', picked: true }),
    place('Vayera', { commentary: 'rashi', picked: false }),
    place('Toldot', { commentary: null, picked: true }),
  ]);
  assert.deepEqual(batches.map(rows => rows.map(row => [row.parsha_id, row.commentary])),
    [[['Vayera', undefined]], [['Noach', 'both'], ['Toldot', null]]]);
  assert.ok(!('commentary' in batches[0][0]));
});

test('a commentary picked for a parsha keeps its place, survives reading on, and reaches other devices', () => {
  const [first, storage] = [memoryStorage(), memoryStorage()], a = createReaderStore(() => first), b = createReaderStore(() => storage);
  b.savePosition('alice', 5787, 'Noach', at(2, '7:17'), 100);
  b.saveCommentary('alice', 5787, 'Noach', 'both', 200);
  assert.deepEqual(b.position('alice', 5787, 'Noach'), at(2, '7:17'));
  b.savePosition('alice', 5787, 'Noach', at(2, '7:18'), 300);
  const sent = b.unsentPlaces('alice');
  assert.equal(sent[0].commentary, 'both');
  assert.equal(sent[0].picked, true, 'still to be sent after reading on');
  b.acknowledgePlaces('alice', sent);
  b.savePosition('alice', 5787, 'Noach', at(2, '7:19'), 400);
  assert.equal(b.unsentPlaces('alice')[0].picked, false, 'the pick is sent once');
  assert.equal(b.commentary('alice', 5787, 'Noach'), 'both');
  const received = [{ year: 5787, id: 'Noach', position: at(2, '7:18'), commentary: 'both' }];
  assert.equal(a.acceptPlaces('alice', received).length, 1);
  assert.equal(a.commentary('alice', 5787, 'Noach'), 'both');
  assert.equal(a.acceptPlaces('alice', [{ ...received[0], commentary: 'rashi' }]).length, 1, 'a new pick alone counts as a change');
  a.clearCommentaries('alice');
  assert.equal(a.commentary('alice', 5787, 'Noach'), null);
  assert.equal(a.unsentPlaces('alice')[0].picked, true, 'clearing is sent too');
});

test('text that could not be stored is stored on the next try', async () => {
  const saved = new Map();
  let full = true, requests = 0;
  const cache = {
    async match(url) { return saved.get(url); }, async delete(url) { saved.delete(url); },
    async put(url, response) { if (full) throw new Error('full'); saved.set(url, response); },
  };
  const raw = { format: 2, id: 'Noach', book: 'Genesis', verseCounts: { 6: 7 }, torah: [['6:1', 'x']], onkelos: [], rashi: [],
    aliyot: Array.from({ length: 7 }, (_, index) => [`6:${index + 1}`, `6:${index + 1}`]) };
  const response = { ok: true, status: 200, json: async () => raw, clone() { return this; } };
  const loader = createTextLoader({ cacheStorage: { open: async () => cache }, request: async () => { requests += 1; return response; } });
  await assert.rejects(loader.save('Noach'));
  assert.equal(loader.peek('Noach').saved, false, 'still readable for this visit');
  full = false;
  await loader.save('Noach');
  assert.equal(saved.size, 1);
  const before = requests;
  await loader.save('Noach');
  assert.equal(requests, before);
});
