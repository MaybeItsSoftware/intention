// Real-browser smoke test for P2.1: Comprehensive Web UI Hider & Autoplay Killer.
// 1. Verifies generated YouTube hide CSS actually hides home feed, watch sidebar,
//    end screens, comments, Shorts, live chat, and notifications in Chromium while
//    leaving the video player visible.
// 2. Verifies the real options.html row controls turn hide rules ON immediately
//    (tightening) and route turning active hide rules OFF through #loosen-modal.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSource } from '../load.js';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const extension = process.env.INTENTION_UI_HIDER_EXTENSION_DIR || join(root, 'Intention Chrome');
const parts = loadSource('parts.js');

const YOUTUBE_MOCK_PAGE = `<!doctype html><html><body>
  <div id="player"><video width="640" height="360"></video></div>
  <ytd-browse page-subtype="home">
    <div id="chips-wrapper">Chips</div>
    <ytd-rich-grid-renderer id="home-grid">Home recommendations</ytd-rich-grid-renderer>
  </ytd-browse>
  <ytd-watch-flexy>
    <div id="secondary">Watch sidebar recommendations</div>
  </ytd-watch-flexy>
  <div class="ytp-endscreen-content" id="endscreen">End screen wall</div>
  <div class="ytp-ce-element" id="ce-card">End screen card</div>
  <ytd-comments id="comments">Comments section</ytd-comments>
  <ytd-reel-shelf-renderer id="shorts-shelf">Shorts shelf</ytd-reel-shelf-renderer>
  <a href="/shorts/abc" title="Shorts" id="shorts-link">Shorts</a>
  <ytd-live-chat-frame id="live-chat">Live chat</ytd-live-chat-frame>
  <ytd-notification-topbar-button-renderer id="notif-bell">Bell</ytd-notification-topbar-button-renderer>
</body></html>`;

const profile = await mkdtemp(join(tmpdir(), 'intention-ui-hider-'));
const context = await chromium.launchPersistentContext(profile, {
  headless: !process.argv.includes('--headed'),
  channel: 'chromium',
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
});
try {
  // Part 1: Verify CSS selectors really hide every YouTube distraction surface
  // in Chromium while preserving the main player.
  const ytPage = await context.newPage();
  await ytPage.setContent(YOUTUBE_MOCK_PAGE);
  const allYtIds = parts.hideUiOptionsFor('youtube.com').map(o => o.id);
  const css = parts.hideCssForUi(allYtIds, 'youtube.com');
  assert(css.length > 0, 'hideCssForUi must emit CSS for YouTube');
  await ytPage.addStyleTag({ content: css });

  const visibility = await ytPage.evaluate(() => {
    const disp = (sel) => getComputedStyle(document.querySelector(sel)).display;
    return {
      player: disp('#player'),
      homeGrid: disp('#home-grid'),
      sidebar: disp('#secondary'),
      endscreen: disp('#endscreen'),
      ceCard: disp('#ce-card'),
      comments: disp('#comments'),
      shortsShelf: disp('#shorts-shelf'),
      shortsLink: disp('#shorts-link'),
      liveChat: disp('#live-chat'),
      notifBell: disp('#notif-bell')
    };
  });
  assert.notEqual(visibility.player, 'none', 'video player must stay visible');
  for (const key of ['homeGrid', 'sidebar', 'endscreen', 'ceCard', 'comments', 'shortsShelf', 'shortsLink', 'liveChat', 'notifBell']) {
    assert.equal(visibility[key], 'none', `expected ${key} to be display:none`);
  }
  console.log('✓ YouTube hide CSS hides home feed, sidebar, end screens, comments, Shorts, live chat and bell while keeping the player visible');

  // Part 2: Verify real options.html row UI tightening vs loosening flow.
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
      domainLimits: { 'youtube.com': { maxGrants: 2, passMinutes: 10 } }
    });
  });
  await page.reload();
  await page.waitForSelector('#settings-view:not([hidden])');
  await page.locator('[data-section-tab="intentions"]').click();

  const row = page.locator('#domain-list > li').first();
  await row.locator('summary').click();

  // Turning ON Watch sidebar saves immediately without opening #loosen-modal
  await row.locator('[data-hide-id="youtube:sidebar"]').click();
  await page.waitForFunction(async () => {
    const dl = (await chrome.storage.local.get('domainLimits')).domainLimits || {};
    return Array.isArray(dl['youtube.com']?.hideUi) && dl['youtube.com'].hideUi.includes('youtube:sidebar');
  });
  assert.equal(await page.locator('#loosen-modal').isHidden(), true, 'turning ON a hide rule must save immediately');

  // Re-open disclosure (rerender rebuilds row) and turn OFF Watch sidebar -> must open #loosen-modal
  const row2 = page.locator('#domain-list > li').first();
  await row2.locator('summary').click();
  await row2.locator('[data-hide-id="youtube:sidebar"]').click();
  await page.waitForSelector('#loosen-modal:not([hidden])');
  await page.locator('#loosen-later-btn').click();
  await page.waitForFunction(() => document.getElementById('loosen-title').textContent === 'Saved for tomorrow');

  const stored = await page.evaluate(async () => chrome.storage.local.get(['domainLimits', 'pendingChanges']));
  assert.deepEqual(stored.domainLimits['youtube.com'].hideUi, ['youtube:sidebar'], 'today keeps Watch sidebar hidden');
  assert.equal(stored.pendingChanges[0].changeType, 'loosen_hide_ui');
  assert.deepEqual(stored.pendingChanges[0].newValue, []);
  console.log('✓ options.html Hide distractions control tightens immediately and schedules loosening for tomorrow');
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
}
