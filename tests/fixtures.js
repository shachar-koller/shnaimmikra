import { wholeReadingPatch } from '../src/readings.js';

export const checkedReadings = (...readings) => Object.assign({},
  ...readings.map(reading => wholeReadingPatch(reading, true)));

// The choice sits at the bottom of the commentary's unfolded checklist.
export async function chooseCommentary(page, choice) {
  const row = page.locator('[data-expand="onkelos"], [data-expand="rashi"]').first();
  if (await row.getAttribute('aria-expanded') === 'false') await row.click();
  const button = page.locator(`[data-choice$=":${choice}"]`).first();
  // The button moves while the panel opens, so a press and release can land on different elements.
  await button.evaluate(element => Promise.allSettled(
    element.closest('.aliyah-panel').getAnimations({ subtree: true }).map(animation => animation.finished)));
  await button.click();
}

export async function chooseTheme(page, id) {
  await page.locator('#choose-theme').click();
  await page.locator(`[data-theme-choice="${id}"]`).click();
  await page.locator('#theme-done').click();
}
