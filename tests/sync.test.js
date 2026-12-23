import test from 'node:test';
import assert from 'node:assert/strict';
import { catchUpRows, currentParsha, schedule, upcomingParshiyos } from '../src/model.js';
import { createReaderStore } from '../src/reader-model.js';
import { createRepository } from '../src/storage.js';
import { createSyncEngine } from '../src/sync.js';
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

test('places upload once, keep moves made meanwhile, and only accept later ones', () => {
  const storage = memoryStorage(), store = createReaderStore(() => storage);
  store.savePosition(null, 5787, 'Noach', at(1, '7:1'), 100);
  store.savePosition('alice', 5787, 'Noach', at(2, '7:17'), 100);
  store.savePosition('alice-2', 5787, 'Noach', at(3, '8:1'), 100);
  const sent = store.unsentPlaces('alice');
  assert.deepEqual(sent, [{ year: 5787, id: 'Noach', at: 100, position: at(2, '7:17') }]);
  store.savePosition('alice', 5787, 'Noach', at(2, '7:18'), 100);
  store.acknowledgePlaces('alice', sent);
  assert.equal(store.unsentPlaces('alice')[0].at, 101, 'a slow clock still moves forward');
  store.acknowledgePlaces('alice', store.unsentPlaces('alice'));
  assert.deepEqual(store.unsentPlaces('alice'), []);
  const remote = (time, position) => [{ year: 5787, id: 'Noach', at: time, position }];
  assert.deepEqual(store.acceptPlaces('alice', remote(101, at(0, '6:9'))), []);
  assert.equal(store.acceptPlaces('alice', remote(5000, at(5, '9:8'))).length, 1);
  assert.deepEqual(store.position('alice', 5787, 'Noach'), at(5, '9:8'));
  store.savePosition('alice', 5787, 'Noach', at(5, '9:9'), 200);
  assert.equal(store.unsentPlaces('alice')[0].at, 5001);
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
