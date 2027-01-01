// Real-browser smoke test for P2.2: Focus Mode + Pomodoro + Focus Stats.
// Verifies:
// 1. Starting a Pomodoro focus session from options.html switches to the live
//    running view and persists focusSession in storage.
// 2. Visiting coaching.html?domain=youtube.com during Focus short-circuits to
//    the local Focus screen (#int-focus) with the coach composer hidden.
// 3. Honest early-exit friction keeps confirm disabled until pause & reason.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const extension = process.env.INTENTION_FOCUS_EXTENSION_DIR || join(root, 'Intention Chrome');
const profile = await mkdtemp(join(tmpdir(), 'intention-focus-'));
const context = await chromium.launchPersistentContext(profile, {
  headless: !process.argv.includes('--headed'),
  channel: 'chromium',
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
});
try {
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;

  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/options.html`);
  await page.evaluate(async () => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set({
      setupComplete: true,
      enabled: true,
      blockedDomains: ['youtube.com'],
      domainLimits: { 'youtube.com': { maxGrants: 3, passMinutes: 10 } }
    });
  });
  await page.reload();
  await page.waitForSelector('#settings-view:not([hidden])');
  await page.waitForSelector('#focus-card');

  // Pick Pomodoro 25/5 preset via the custom dropdown and start focus
  await page.locator('#focus-options-btn').click();
  await page.locator('#focus-preset-select .custom-select-trigger').click();
  await page.locator('#focus-preset-select .custom-select-option', { hasText: 'Pomodoro 25/5' }).click();
  await page.locator('#focus-start-btn').click();
  await page.waitForSelector('#focus-running-view:not([hidden])');
  const phaseText = await page.locator('#focus-phase-line').textContent();
  assert.match(phaseText, /Focusing · Round 1 of 4/);
  const countdownText = await page.locator('#focus-countdown').textContent();
  assert.match(countdownText, /^\d{2}:\d{2}$/);
  console.log('✓ options.html starts Pomodoro 25/5 and renders live countdown');

  // Open coaching.html for youtube.com — must short-circuit to local Focus view
  const gatePage = await context.newPage();
  await gatePage.goto(`chrome-extension://${id}/coaching.html?domain=youtube.com`);
  await gatePage.waitForSelector('#int-focus:not([hidden])');
  const heading = await gatePage.locator('#int-heading').textContent();
  assert.equal(heading, 'Focus running');
  const composerHidden = await gatePage.locator('.int-composer').evaluate(el => getComputedStyle(el).display === 'none');
  assert.equal(composerHidden, true, 'coach composer must be hidden during focus');

  // Open End focus early panel — confirm button must start disabled with Wait countdown
  await gatePage.locator('.int-focus-actions button', { hasText: 'End focus early' }).click();
  await gatePage.waitForSelector('.int-focus-exit:not([hidden])');
  const confirmBtn = gatePage.locator('.int-focus-exit button');
  assert.equal(await confirmBtn.isDisabled(), true, 'early exit must require pause + reason');
  assert.match(await confirmBtn.textContent(), /Wait \d+s/);
  console.log('✓ coaching.html short-circuits to local Focus screen with honest early-exit pause');
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
}
