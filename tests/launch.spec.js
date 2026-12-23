import { test, expect } from '@playwright/test';
import { mockAccount } from './account-helper.js';

const SESSION = 'sb-auth-test-auth-token';
const expire = page => page.evaluate(key => {
  const session = JSON.parse(localStorage.getItem(key));
  localStorage.setItem(key, JSON.stringify({ ...session, expires_at: Math.floor(Date.now() / 1000) - 600 }));
}, SESSION);
const refreshes = '**/auth/v1/token?grant_type=refresh_token';

test('an account opens from this device while its session is still being renewed', async ({ page }) => {
  await page.goto('/');
  const account = await mockAccount(page);
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), SESSION);
  await expire(page);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(refreshes, async route => { await held; await route.fulfill({ json: { ...saved, expires_in: 3600 } }); });
  await page.reload();
  await expect(page.locator('#account')).toHaveAccessibleName('Account, reader@example.com');
  await page.locator('[data-reading="mikra1"]').click();
  await page.locator('[data-expand="mikra2"]').click();
  release();
  // Confirming the session keeps what they did and where they were, then syncs it.
  await expect(page.locator('#announcement')).toContainText('Progress synced');
  await expect(page.locator('[data-reading="mikra1"]')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('[data-expand="mikra2"]')).toHaveAttribute('aria-expanded', 'true');
  const parsha = await page.locator('.parsharow.selected').getAttribute('data-parsha');
  await expect.poll(() => account.getRows().some(row => row.parsha_id === parsha && row.mikra1_7)).toBe(true);
});

test('an account stays open when its session cannot be renewed offline, and syncs once it can', async ({ page }) => {
  test.setTimeout(75000);
  await page.goto('/');
  const account = await mockAccount(page);
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), SESSION);
  await expire(page);
  await page.route(refreshes, route => route.abort());
  await page.reload();
  await page.locator('[data-reading="mikra1"]').click();
  const parsha = await page.locator('.parsharow.selected').getAttribute('data-parsha');
  await page.locator('#account').click();
  // Supabase keeps trying for about half a minute before it gives up.
  await expect(page.locator('#sync-status')).toContainText('Could not sync', { timeout: 45000 });
  await expect(page.locator('#account')).toHaveAccessibleName('Account, reader@example.com, not synced');
  await page.reload();
  await expect(page.locator('[data-reading="mikra1"]')).toHaveAttribute('aria-checked', 'true');
  await page.unroute(refreshes);
  await page.route(refreshes, route => route.fulfill({ json: { ...saved, expires_in: 3600 } }));
  await page.reload();
  await expect.poll(() => account.getRows().some(row => row.parsha_id === parsha && row.mikra1_7), { timeout: 15000 }).toBe(true);
});

test('a revoked session returns to the welcome screen', async ({ page }) => {
  await page.goto('/');
  await mockAccount(page);
  await expire(page);
  await page.route(refreshes, route => route.fulfill({ status: 400, json: { code: 'refresh_token_not_found', message: 'Invalid Refresh Token' } }));
  await page.reload();
  await expect(page.locator('.welcome')).toBeVisible();
});

test('deleting account progress never touches guest progress if the account closes first', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await page.locator('[data-reading="mikra1"]').click();
  const guest = () => page.evaluate(() => localStorage.getItem('shnaim-mikra-v1'));
  const before = await guest();
  await mockAccount(page);
  await expire(page);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(refreshes, async route => { await held; await route.fulfill({ status: 400, json: { code: 'refresh_token_not_found', message: 'Invalid Refresh Token' } }); });
  await page.reload();
  await page.locator('#settings').click();
  await page.locator('#delete-progress').click();
  await page.locator('#confirm-delete').click();
  release();
  await expect(page.locator('.welcome')).toBeVisible();
  await page.waitForTimeout(300);
  expect(await guest()).toBe(before);
  expect(JSON.parse(before).progress).not.toEqual({});
});

test('signing out offline with an expired session is quick and lasts', async ({ page }) => {
  await page.goto('/');
  await mockAccount(page);
  await expire(page);
  await page.route(refreshes, route => route.abort());
  await page.reload();
  await page.locator('[data-reading="mikra1"]').click();
  await page.locator('#account').click();
  await page.locator('#settings-signout').click();
  await expect(page.locator('.welcome')).toBeVisible({ timeout: 3000 });
  expect(await page.evaluate(key => localStorage.getItem(key), SESSION)).toBeNull();
  const pending = await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes(':account:')).map(key => JSON.parse(localStorage.getItem(key)).pending.progress));
  expect(Object.keys(pending[0])).toHaveLength(1);
  await page.reload();
  await expect(page.locator('.welcome')).toBeVisible();
});

test('sign-out is still noticed after the first Supabase download fails', async ({ page }) => {
  await page.goto('/');
  await mockAccount(page);
  let failed = 0;
  await page.route('**/*supabase-js*', route => failed++ ? route.fallback() : route.abort());
  await page.reload();
  await page.locator('#account').click();
  await expect(page.locator('#sync-status')).toContainText('Could not sync');
  expect(failed).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.locator('#sync-status')).toContainText('Saved to your account');
  await page.evaluate(async () => { await (await (await import('/src/auth.js')).getClient()).auth.signOut({ scope: 'local' }); });
  await expect(page.locator('.welcome')).toBeVisible();
});

test('a check redraws exactly what a full render would', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('shnaim-mikra-guest-choice', 'true'));
  await page.goto('/');
  const html = () => page.evaluate(() => {
    const copy = document.querySelector('main').cloneNode(true);
    return copy.innerHTML.replace(/ class=""/g, '').replace(/>\s+/g, '>').replace(/\s+</g, '<');
  });
  // Another tab's change makes the page render in full.
  const fullRender = () => page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'shnaim-mikra-v1' })));
  const steps = ['[data-expand="mikra1"]', '#aliyah-mikra1-0', '#aliyah-mikra1-3', '#aliyah-mikra1-0', '[data-reading="mikra2"]',
    '[data-expand="mikra2"]', '#aliyah-mikra2-6', '[data-reading="onkelos"]', '[data-sefer-tab="3"]', '[data-reading="mikra1"]',
    '[data-sefer-tab="0"]', '[data-parsha="Noach"]', '[data-reading="mikra1"]', '[data-reading="onkelos"]', '[data-reading="mikra2"]', '[data-expand="onkelos"]', '#choice-onkelos-rashi', '#aliyah-rashi-2',
    // Clearing the one that finished the parsha also takes its row away.
    '[data-reading="onkelos"]', '[data-expand="rashi"]'];
  for (const selector of steps) {
    await page.locator(selector).evaluate(element => element.click());
    const partial = (await html()).replace(' bulk"', '"');
    await fullRender();
    expect(partial, selector).toBe(await html());
  }
  // The same again without the full renders between, which would hide a stale handler or piece.
  for (const selector of ['#aliyah-rashi-2', '#aliyah-mikra1-0', '[data-expand="mikra1"]', '#aliyah-mikra1-0', '[data-reading="mikra2"]', '[data-reading="mikra2"]', '#aliyah-mikra2-1', '[data-reading="mikra1"]']) {
    await page.locator(selector).evaluate(element => element.click());
  }
  const partial = (await html()).replaceAll(' bulk"', '"');
  await fullRender();
  expect(partial).toBe(await html());
});

test('a check after midnight refreshes the countdown too', async ({ page }) => {
  await page.clock.install({ time: new Date(2026, 11, 23, 23, 59, 50) });
  await page.addInitScript(() => localStorage.setItem('shnaim-mikra-guest-choice', 'true'));
  await page.goto('/');
  await expect(page.locator('.shabbos-count')).toHaveText('3 days away');
  await page.clock.setFixedTime(new Date(2026, 11, 24, 0, 0, 5));
  await page.locator('[data-reading="mikra1"]').click();
  await expect(page.locator('.shabbos-count')).toHaveText('2 days away');
});
