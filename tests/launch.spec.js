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
  await expect.poll(() => account.getRows().some(row => row.year !== 5786 && row.mikra1_7)).toBe(true);
});

test('an account stays open when its session cannot be renewed offline', async ({ page }) => {
  await page.goto('/');
  await mockAccount(page);
  await expire(page);
  await page.route(refreshes, route => route.abort());
  await page.reload();
  await page.locator('[data-reading="mikra1"]').click();
  await page.waitForTimeout(3000);
  await expect(page.locator('.welcome')).toHaveCount(0);
  await expect(page.locator('[data-reading="mikra1"]')).toHaveAttribute('aria-checked', 'true');
});

test('a revoked session returns to the welcome screen', async ({ page }) => {
  await page.goto('/');
  await mockAccount(page);
  await expire(page);
  await page.route(refreshes, route => route.fulfill({ status: 400, json: { code: 'refresh_token_not_found', message: 'Invalid Refresh Token' } }));
  await page.reload();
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
    '[data-sefer-tab="0"]', '[data-parsha="Noach"]', '[data-reading="mikra1"]', '[data-reading="onkelos"]', '[data-reading="mikra2"]', '[data-expand="onkelos"]', '#switch-commentary', '#aliyah-rashi-2'];
  for (const selector of steps) {
    await page.locator(selector).evaluate(element => element.click());
    const partial = (await html()).replace(' bulk"', '"');
    await fullRender();
    expect(partial, selector).toBe(await html());
  }
});
