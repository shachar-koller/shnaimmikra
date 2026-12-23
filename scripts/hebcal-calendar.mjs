// The parsha calendar as Hebcal computes it. The apps ship its results as data
// (see build-calendar.mjs and build-ios-data.mjs), so neither has to load Hebcal.
import { HDate, Locale, Sedra, months } from '@hebcal/core';

export const FIRST_YEAR = 5760, LAST_YEAR = 5900;

/** Local calendar days since 1970-01-01. Hebcal's greg() is local midnight. */
export const dayNumber = date => Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);

/** A cycle starts the day after Simchas Torah. */
export const cycleStart = (year, israel = false) => dayNumber(new HDate(israel ? 23 : 24, months.TISHREI, year).greg());

export function hebcalCycleYear(date, israel = false) {
  // Simchas Torah still belongs to the cycle ending that day.
  const h = new HDate(date);
  return h.getMonth() === months.TISHREI && h.getDate() <= (israel ? 22 : 23) ? h.getFullYear() - 1 : h.getFullYear();
}

export function hebcalSchedule(year, israel = false) {
  const start = new HDate(israel ? 23 : 24, months.TISHREI, year).abs();
  const end = new HDate(israel ? 22 : 23, months.TISHREI, year + 1).abs();
  const rows = [], sedra = new Sedra(year, israel), next = new Sedra(year + 1, israel);
  for (let day = start; day < end; day += 7) {
    const h = new HDate(day);
    const r = (h.getFullYear() === year ? sedra : next).lookup(h);
    if (r.chag || r.hdate.abs() >= end) continue;
    r.parsha.forEach((name, i) => {
      if (rows.some(row => row.id === name)) return;
      rows.push({ id: name, names: [name], date: r.hdate.greg(), num: Array.isArray(r.num) ? r.num[i] : r.num });
    });
  }
  rows.push({ id: 'Vezot Haberakhah', names: ['Vezot Haberakhah'], date: new HDate(end).greg(), num: 54 });
  return rows;
}

/** Hebrew names of every single parsha, for names.js. */
export const hebrewNames = ids => Object.fromEntries([...new Set(ids.flatMap(id => [id, ...id.split('-')]))].sort()
  .map(name => [name, Locale.gettext(name, 'he-x-NoNikud').replaceAll('־', ' ')]));
