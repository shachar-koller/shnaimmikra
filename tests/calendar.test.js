import test from 'node:test';
import assert from 'node:assert/strict';
import { FIRST_YEAR, LAST_YEAR, hebcalCycleYear, hebcalSchedule, hebrewNames } from '../scripts/hebcal-calendar.mjs';
import { currentParsha, cycleYear, formatGregorianDate, schedule } from '../src/model.js';
import { HEBREW_NAMES, PARSHA_IDS } from '../src/calendar-data.js';

test('the shipped calendar matches Hebcal for every cycle', () => {
  for (const israel of [false, true]) {
    for (let year = FIRST_YEAR; year <= LAST_YEAR; year++) assert.deepEqual(schedule(year, israel), hebcalSchedule(year, israel), `${year} ${israel}`);
  }
});

test('the shipped cycle year matches Hebcal every day for decades, at any hour', () => {
  for (const israel of [false, true]) {
    for (let day = new Date(2015, 0, 1); day.getFullYear() < 2055; day.setDate(day.getDate() + 1)) {
      const date = new Date(day.getFullYear(), day.getMonth(), day.getDate(), day.getDate() % 24, 59);
      assert.equal(cycleYear(date, israel), hebcalCycleYear(date, israel), String(date));
    }
  }
});

test('the shipped Hebrew names match Hebcal', () => {
  assert.deepEqual(HEBREW_NAMES, hebrewNames(PARSHA_IDS));
});

test('dates stay right when the time zone changes under an open app', () => {
  const original = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Jerusalem';
    schedule(5787); formatGregorianDate(new Date(2026, 9, 10));
    process.env.TZ = 'America/New_York';
    const rows = schedule(5787), shabbos = new Date(2026, 9, 10, 9);
    assert.equal(rows[0].date.getTime(), new Date(2026, 9, 10).getTime());
    assert.equal(currentParsha(rows, shabbos).id, 'Bereshit');
    assert.equal(formatGregorianDate(rows[0].date), 'October 10');
  } finally {
    if (original === undefined) delete process.env.TZ; else process.env.TZ = original;
  }
});
