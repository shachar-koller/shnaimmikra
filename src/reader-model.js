// Reader rules with no DOM: positions, navigation, gestures, bookmarks, completion patches.
import { ALIYAH_COUNT, aliyahField } from './readings.js';

export const READER_MODES = ['cards', 'flow', 'classic'];
export const DEFAULT_READER_MODE = 'flow';
export const PASUK_PARTS = ['first', 'targum', 'second'];
const MIKRA = ['mikra1', 'mikra2'];
export const SHNAYIM_MIKRA_READINGS = [...MIKRA, 'onkelos'];

export const startPosition = (aliyah = 0) => ({ aliyah, ref: null, part: 'first', end: false });

/** Accepts anything from storage; returns a well-formed position or a fresh start. */
export function cleanPosition(raw) {
  if (!raw || typeof raw !== 'object' || !Number.isInteger(raw.aliyah) || raw.aliyah < 0 || raw.aliyah >= ALIYAH_COUNT) {
    return startPosition();
  }
  return {
    aliyah: raw.aliyah,
    ref: typeof raw.ref === 'string' ? raw.ref : null,
    part: PASUK_PARTS.includes(raw.part) ? raw.part : 'first',
    end: raw.end === true,
  };
}

/** Fits a position to the loaded text. A verse outside the aliyah starts the aliyah over. */
export function resolvePosition(parsha, position) {
  const { aliyah, ref, part, end } = cleanPosition(position);
  const verses = parsha.aliyot[aliyah].verses;
  if (verses.some(verse => verse.ref === ref)) return { aliyah, ref, part, end };
  return { aliyah, ref: verses[0].ref, part: 'first', end: false };
}

const lastVerse = (parsha, aliyah) => parsha.aliyot[aliyah].verses.at(-1);

/** One pasuk forward or back. The returned object is the input when there is nowhere to go. */
export function stepPasuk(parsha, position, direction) {
  const { aliyah, ref, end } = position;
  const verses = parsha.aliyot[aliyah].verses;
  const index = verses.findIndex(verse => verse.ref === ref);
  if (direction > 0) {
    if (end) return position;
    if (index === verses.length - 1) return { aliyah, ref, part: 'first', end: true };
    return { aliyah, ref: verses[index + 1].ref, part: 'first', end: false };
  }
  if (end) return { aliyah, ref: verses.at(-1).ref, part: 'first', end: false };
  if (index > 0) return { aliyah, ref: verses[index - 1].ref, part: 'first', end: false };
  if (aliyah > 0) return { aliyah: aliyah - 1, ref: lastVerse(parsha, aliyah - 1).ref, part: 'first', end: false };
  return position;
}

export function pasukLocation(parsha, { aliyah, ref }) {
  const verses = parsha.aliyot[aliyah].verses;
  return { number: verses.findIndex(verse => verse.ref === ref) + 1, total: verses.length };
}

/** Position across the entire parsha, counting each reading of a pasuk separately. */
export function parshaReadingProgress(parsha, position, mode) {
  const counts = parsha.aliyot.map(aliyah => aliyah.verses.length);
  const preceding = counts.slice(0, position.aliyah).reduce((sum, count) => sum + count, 0);
  const readings = mode === 'classic' ? 1 : PASUK_PARTS.length;
  const total = counts.reduce((sum, count) => sum + count, 0) * readings;
  if (position.end) return { value: (preceding + counts[position.aliyah]) * readings, total };
  const { number } = pasukLocation(parsha, position);
  const part = mode === 'classic' ? 0 : PASUK_PARTS.indexOf(position.part);
  return { value: (preceding + number - 1) * readings + part + 1, total };
}

/**
 * A swipe is one quick, clearly horizontal touch stroke with no text being selected.
 * Hebrew pages turn rightward, so pulling the page to the right moves forward.
 */
export function swipeDirection({ dx, dy, ms, width, selecting = false }) {
  if (selecting || ms > 700) return 0;
  if (Math.abs(dx) < Math.max(56, width * .16) || Math.abs(dx) < Math.abs(dy) * 2) return 0;
  return dx > 0 ? 1 : -1;
}

export const aliyahCompletionPatch = aliyah => Object.fromEntries(
  SHNAYIM_MIKRA_READINGS.map(reading => [aliyahField(reading, aliyah), true]));
export const mikraPatch = (reading, aliyah) => {
  if (!MIKRA.includes(reading)) throw new Error(`${reading} is not a mikra reading`);
  return { [aliyahField(reading, aliyah)]: true };
};
/** Readings marked for one aliyah. Either commentary counts, as it does in the tracker's steps. */
export const aliyahMarkCount = (progress, aliyah) => ['mikra1', 'mikra2'].filter(reading => progress?.[aliyahField(reading, aliyah)] === true).length
  + (['onkelos', 'rashi'].some(reading => progress?.[aliyahField(reading, aliyah)] === true) ? 1 : 0);
export const isMarked = (progress, patch) => Object.keys(patch).every(field => progress?.[field] === true);

const POSITION_PREFIX = 'shnaim-mikra-reader-position';
const MODE_PREFIX = 'shnaim-mikra-reader-mode';
const SESSION_KEY = 'shnaim-mikra-reader-session';
const samePosition = (a, b) => ['aliyah', 'ref', 'part', 'end'].every(key => a[key] === b[key]);
const ownerOf = owner => owner || 'guest';

/**
 * Bookmarks live apart from progress, scoped to guest or account, then cycle and parsha.
 * Storage is shared with other tabs, so memory only holds what could not be written, for the current visit.
 */
export function createReaderStore(getStorage = () => localStorage, getSessionStorage = () => sessionStorage) {
  const memory = new Map();
  function keys(prefix) {
    const found = new Set([...memory.keys()].filter(key => key.startsWith(prefix)));
    try {
      const storage = getStorage();
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key?.startsWith(prefix)) found.add(key);
      }
    } catch { /* Only this page's own places, then. */ }
    return [...found];
  }
  function read(key) {
    if (memory.has(key)) return memory.get(key);
    try { return getStorage().getItem(key); } catch { return null; }
  }
  function write(key, value) {
    try { getStorage().setItem(key, value); memory.delete(key); return true; }
    catch { memory.set(key, value); return false; }
  }
  const positionKey = (owner, year, id) => `${POSITION_PREFIX}:${ownerOf(owner)}:${year}:${id}`;
  // A place is its position, when they were there (`at`), and whether the account still needs it (`unsent`).
  function place(key) {
    try {
      const saved = JSON.parse(read(key));
      if (!saved || typeof saved !== 'object') return null;
      return { position: cleanPosition(saved), at: Number.isFinite(saved.at) ? saved.at : 0, unsent: saved.unsent === true };
    } catch { return null; }
  }
  const writePlace = (key, { position, at, unsent }) =>
    write(key, JSON.stringify({ ...position, at, ...(unsent ? { unsent: true } : {}) }));
  return {
    clearMemory: () => memory.clear(),
    position(owner, year, id) {
      return place(positionKey(owner, year, id))?.position ?? startPosition();
    },
    savePosition(owner, year, id, position, now = Date.now()) {
      return writePlace(positionKey(owner, year, id), { position, at: now, unsent: Boolean(owner) });
    },
    /** Places in this account that it hasn't received yet. */
    unsentPlaces(owner) {
      const prefix = `${POSITION_PREFIX}:${ownerOf(owner)}:`;
      return keys(prefix).flatMap(key => {
        const match = /^(\d{4}):(.+)$/.exec(key.slice(prefix.length));
        const saved = match && place(key);
        return saved?.unsent ? [{ year: Number(match[1]), id: match[2], at: saved.at, position: saved.position }] : [];
      });
    },
    acknowledgePlaces(owner, sent) {
      for (const { year, id, at, position } of sent) {
        const key = positionKey(owner, year, id), saved = place(key);
        // They may have read on while it was sending.
        if (saved?.unsent && saved.at === at && samePosition(saved.position, position)) writePlace(key, { ...saved, unsent: false });
      }
    },
    /**
     * Takes the account's places, except where this device has one still to send. The account
     * decides which reading was latest, so no two devices' clocks are ever compared. Returns the ones that moved.
     */
    acceptPlaces(owner, places, now = Date.now()) {
      return places.filter(({ year, id, position: received }) => {
        const key = positionKey(owner, year, id), saved = place(key), position = cleanPosition(received);
        if (saved && (saved.unsent || samePosition(saved.position, position))) return false;
        writePlace(key, { position, at: now, unsent: false });
        return true;
      });
    },
    mode(owner) {
      const saved = read(`${MODE_PREFIX}:${ownerOf(owner)}`);
      return READER_MODES.includes(saved) ? saved : DEFAULT_READER_MODE;
    },
    saveMode(owner, mode) { return write(`${MODE_PREFIX}:${ownerOf(owner)}`, mode); },
    // Only a reload (an update can trigger one while hidden) returns to the open reader.
    remember(owner, year, id) {
      try { getSessionStorage().setItem(SESSION_KEY, JSON.stringify({ owner: ownerOf(owner), year, id })); } catch { /* Optional. */ }
    },
    forget() {
      try { getSessionStorage().removeItem(SESSION_KEY); } catch { /* Optional. */ }
    },
    resume(owner) {
      try {
        const saved = JSON.parse(getSessionStorage().getItem(SESSION_KEY));
        return saved?.owner === ownerOf(owner) && Number.isInteger(saved.year) && typeof saved.id === 'string' ? saved : null;
      } catch { return null; }
    },
  };
}
