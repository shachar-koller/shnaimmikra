import { DIASPORA, FIRST_YEAR, ISRAEL, PARSHA_IDS, PATTERNS } from './calendar-data.js';
import { hasReadingProgress, readingComplete } from './readings.js';
export const complete = p => steps(p) === 3;
export const steps = p => Number(readingComplete(p, 'mikra1')) + Number(readingComplete(p, 'mikra2'))
  + Number(readingComplete(p, 'onkelos') || readingComplete(p, 'rashi'));
// Explicit pairs keep single names such as Lech-Lecha intact.
export const DOUBLE_PARSHIYOS = [
 ['Vayakhel', 'Pekudei'],
 ['Tazria', 'Metzora'],
 ['Achrei Mot', 'Kedoshim'],
 ['Behar', 'Bechukotai'],
 ['Chukat', 'Balak'],
 ['Matot', 'Masei'],
 ['Nitzavim', 'Vayeilech'],
];
const DAY = 86400000;
const dayNumber = date => Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY);
// Local midnight of a day counted from 1970-01-01.
const localDate = number => { const day = new Date(number * DAY); return new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()); };
const cyclesFor = israel => israel ? ISRAEL : DIASPORA;
export function cycleYear(date = new Date(), israel = false) {
 // Simchas Torah still belongs to the cycle ending that day.
 const day = dayNumber(date), next = cyclesFor(israel).findIndex(([start]) => start > day);
 return FIRST_YEAR + Math.max(0, (next < 0 ? cyclesFor(israel).length : next) - 1);
}
const schedules = new Map();
/** The parshiyos of a cycle. Rows are shared between calls, so callers must not change them. */
export function schedule(year, israel = false) {
 const cycles = cyclesFor(israel);
 const index = Math.min(Math.max(year - FIRST_YEAR, 0), cycles.length - 1);
 const key = `${index}:${Boolean(israel)}`;
 if (!schedules.has(key)) {
  const [start, pattern] = cycles[index];
  schedules.set(key, PARSHA_IDS.map((id, i) => ({ id, names: [id], date: localDate(start + PATTERNS[pattern][i]), num: i + 1 })));
 }
 return schedules.get(key);
}
export function localShabbosDate(gregDate) {
 // Hebcal greg() returns local midnight, not a UTC date.
 return new Date(gregDate.getFullYear(), gregDate.getMonth(), gregDate.getDate());
}
export function currentParsha(rows, now = new Date()) {
 const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
 return rows.find(r => localShabbosDate(r.date) >= today) || rows.at(-1);
}
/** This week's parshiyos and next week's, across the end of a cycle. */
export function upcomingParshiyos(now = new Date(), israel = false) {
 const year = cycleYear(now, israel);
 const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
 const ahead = [...schedule(year, israel), ...schedule(year + 1, israel)].filter(r => localShabbosDate(r.date) >= today);
 const weeks = [...new Set(ahead.map(r => r.date.getTime()))].slice(0, 2);
 return ahead.filter(r => weeks.includes(r.date.getTime())).map(r => r.id);
}
/**
 * Parshiyos whose Shabbos passed unfinished. Someone who starts partway through a cycle
 * hasn't missed what came before, so it counts from the first parsha with any checks.
 */
export function catchUpRows(rows, progressOf, week) {
 const passed = rows.filter(r => r.date < week.date);
 const first = passed.findIndex(r => hasReadingProgress(progressOf(r.id)));
 return first < 0 ? [] : passed.slice(first).filter(r => !complete(progressOf(r.id)));
}
export function shabbosCountdown(targetDate, now = new Date()) {
 const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
 const target = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());
 const diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));
 if (diffDays <= 0) return 'Today';
 if (diffDays === 1) return '1 day away';
 return `${diffDays} days away`;
}
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric' });
const longDate = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
export const formatGregorianDate = (date, withYear = false) => (withYear ? longDate : shortDate).format(date);
