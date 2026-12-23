import { test, expect } from '@playwright/test';
import { mockAccount } from './account-helper.js';
import { checkedReadings } from './fixtures.js';
import { mockText, positionKey } from './reader-fixtures.js';

const GUEST_KEY = 'shnaim-mikra-v1';
const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const progressOf = (page, id) => page.evaluate(([key, entry]) =>
  JSON.parse(localStorage.getItem(key) || '{}').progress?.[entry] ?? {}, [GUEST_KEY, `5787:${id}`]);
const seed = (page, progress) => page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify({ progress: value })), [GUEST_KEY, progress]);
const all = checkedReadings('mikra1', 'mikra2', 'onkelos');
const online = page => page.evaluate(() => window.dispatchEvent(new Event('online')));

async function open(page, date, options) {
  await page.clock.setFixedTime(new Date(date));
  await page.addInitScript(() => localStorage.setItem('shnaim-mikra-guest-choice', 'true'));
  const text = await mockText(page, {}, options);
  await page.goto('/');
  return text;
}

test.describe('catching up', () => {
  test('lists unfinished past parshiyos since the first one started, and opens one', async ({ page }) => {
    // The week of Toldos.
    await open(page, '2026-11-08T12:00:00Z');
    await expect(page.locator('.catch-up'), 'nothing was started, so nothing was missed').toHaveCount(0);
    await seed(page, { '5787:Noach': checkedReadings('mikra1'), '5787:Lech-Lecha': all });
    await page.reload();
    await expect(page.locator('.catch-up h2')).toHaveText('3 to catch up');
    await expect(page.locator('.catch-up-parsha')).toHaveText(['Noach1/3', 'Vayeira', 'Chayei Sarah']);
    await page.locator('[data-catch-up="Vayera"]').click();
    await expect(page.locator('h1')).toHaveText('Parshas Vayeira');
    await expect(page.locator('#expand-mikra1')).toBeFocused();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    for (const reading of ['mikra1', 'mikra2', 'onkelos']) await page.locator(`#reading-${reading}`).click();
    await expect(page.locator('.catch-up h2')).toHaveText('2 to catch up');
  });

  test('a long list folds, and other cycles have none', async ({ page }) => {
    await open(page, '2026-12-23T12:00:00Z');
    await seed(page, { '5787:Bereshit': { mikra1_1: true } });
    await page.reload();
    await expect(page.locator('.catch-up h2')).toHaveText('11 to catch up');
    await expect(page.locator('.catch-up-parsha')).toHaveCount(3);
    await page.locator('#catch-up-more').click();
    await expect(page.locator('.catch-up-parsha')).toHaveCount(11);
    await expect(page.locator('#catch-up-more')).toHaveText('Show fewer');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator('#settings').click();
    await page.locator('#cyear').selectOption('5786');
    await page.locator('#tracker').click();
    await expect(page.locator('.catch-up')).toHaveCount(0);
  });
});

test.describe('undo', () => {
  test('restores exactly what a whole-reading tap replaced', async ({ page }) => {
    await open(page, '2026-10-11T12:00:00Z');
    await seed(page, { '5787:Noach': { mikra1_2: true, mikra1_5: true, mikra2_1: true } });
    await page.reload();
    await page.locator('#reading-mikra1').click();
    await expect(page.locator('#undo-toast')).toContainText('Mikra I marked');
    await page.locator('#undo-action').click();
    expect(await progressOf(page, 'Noach')).toEqual({ mikra1_2: true, mikra1_5: true, mikra2_1: true });
    await expect(page.locator('#undo-toast')).toHaveCount(0);
    await expect(page.locator('#reading-mikra1')).toBeFocused();
    // A later change of its own makes the offer out of date.
    await page.locator('#reading-mikra2').click();
    await page.locator('#expand-mikra1').click();
    await page.locator('#aliyah-mikra1-0').click();
    await expect(page.locator('#undo-toast')).toHaveCount(0);
    // It can be taken back from the keyboard, without finding the button.
    const before = await progressOf(page, 'Noach');
    await page.locator('#reading-onkelos').press('Enter');
    await expect(page.locator('#announcement')).toContainText('Undo is available');
    await page.keyboard.press('Control+z');
    expect(await progressOf(page, 'Noach')).toMatchObject(before);
    await expect(page.locator('#reading-onkelos')).toHaveAttribute('aria-checked', 'false');
  });

  test('the offer sits above the tab bar and leaves by itself', async ({ page }) => {
    await open(page, '2026-10-11T12:00:00Z');
    await page.locator('#reading-mikra1').click();
    const toast = await page.locator('#undo-toast').boundingBox(), bar = await page.locator('.tabbar').boundingBox();
    expect(toast.y + toast.height).toBeLessThanOrEqual(bar.y);
    await page.mouse.move(5, 5);
    await expect(page.locator('#undo-toast')).toHaveCount(0, { timeout: 12000 });
    expect(await progressOf(page, 'Noach')).toEqual(checkedReadings('mikra1'));
  });

  test('the reader undoes a completed aliyah and unchecks one reading', async ({ page }) => {
    await open(page, '2026-10-11T12:00:00Z');
    await seed(page, { '5787:Noach': { mikra1_1: true } });
    await page.reload();
    await page.locator('#chumash').click();
    await page.locator('#reader-complete').click();
    await expect(page.locator('#undo-toast')).toContainText('Rishon marked complete');
    await page.locator('#undo-action').click();
    expect(await progressOf(page, 'Noach')).toEqual({ mikra1_1: true });
    await expect(page.locator('#reader-complete')).toHaveText('Mark aliyah complete');
    await expect(page.locator('#reader-complete')).toBeFocused();
    await page.locator('#reader-complete').click();
    await page.locator('#reader-check-mikra1').click();
    await expect(page.locator('#undo-toast'), 'a newer change ends the offer').toHaveCount(0);
    for (const reading of ['mikra2', 'onkelos']) await page.locator(`#reader-check-${reading}`).click();
    expect(await progressOf(page, 'Noach')).toEqual({});
    await expect(page.locator('#reader-check-mikra1')).toHaveAttribute('aria-checked', 'false');
    await page.locator('#reader-check-onkelos').click();
    expect(await progressOf(page, 'Noach')).toEqual({ onkelos_1: true });
  });
});

test('this week’s and next week’s text is saved before the reader is opened', async ({ page }) => {
  const text = await open(page, '2026-10-11T12:00:00Z', { prefetch: true });
  await expect.poll(() => [...text.requests].sort()).toEqual(['lech-lecha', 'noach']);
  text.fail('noach');
  await page.locator('#chumash').click();
  await expect(page.locator('.flow')).toBeVisible();
});

test.describe('syncing', () => {
  test('the reading place goes to the account, and a later one elsewhere is followed', async ({ page }) => {
    await open(page, '2026-10-11T12:00:00Z');
    const cloud = await mockAccount(page, { initialRows: [], initialPlaces: [
      { year: 5787, parsha_id: 'Noach', aliyah: 1, ref: '2:1', part: 'targum', at_end: false, read_at_ms: 1000 },
    ] });
    await page.locator('#chumash').click();
    await expect(page.locator('#reader-location')).toHaveText('Aliyah 2 · Pasuk 3 of 5');
    await page.locator('#reader-aliyah-3').click();
    await online(page);
    await expect.poll(() => cloud.getPlaces()[0]).toMatchObject({ aliyah: 3, ref: '2:6', part: 'first', at_end: false });
    const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), positionKey('Noach', ACCOUNT));
    await expect.poll(async () => (await saved()).unsent ?? false).toBe(false);

    cloud.setPlace({ year: 5787, parsha_id: 'Noach', aliyah: 6, ref: '2:10', part: 'second', at_end: false, read_at_ms: Date.parse('2026-10-11T13:00:00Z') });
    await online(page);
    await expect(page.locator('#reader-location')).toHaveText('Aliyah 7 · Pasuk 2 of 2');
  });

  test('a check with nothing new downloads neither progress nor places', async ({ page }) => {
    await open(page, '2026-10-11T12:00:00Z');
    const cloud = await mockAccount(page, { initialRows: [] });
    const count = table => cloud.requests.filter(({ method, url }) => method === 'GET' && url.includes(`/rest/v1/${table}`)).length;
    const [profiles, progress, places] = ['profiles', 'progress', 'reader_places'].map(count);
    await online(page);
    await expect.poll(() => count('profiles')).toBe(profiles + 1);
    await page.waitForTimeout(200);
    expect([count('progress'), count('reader_places')]).toEqual([progress, places]);
    await page.locator('#reading-mikra1').click();
    await expect.poll(() => count('progress')).toBe(progress + 1);
    await expect(page.locator('#reading-mikra1')).toHaveAttribute('aria-checked', 'true');
  });

  test('the Account tab shows a dot while syncing keeps failing', async ({ page }) => {
    await open(page, '2026-10-11T12:00:00Z');
    const cloud = await mockAccount(page, { initialRows: [] });
    const account = page.locator('#account');
    await expect(account).not.toHaveAttribute('data-alert');
    cloud.setOffline(true);
    await page.locator('#reading-mikra1').click();
    await expect(account).toHaveAttribute('data-alert', '', { timeout: 10000 });
    await expect(account).toHaveAccessibleName('Account, reader@example.com, not synced');
    cloud.setOffline(false);
    await online(page);
    await expect(account).not.toHaveAttribute('data-alert');
    await expect(account).toHaveAccessibleName('Account, reader@example.com');
  });
});
