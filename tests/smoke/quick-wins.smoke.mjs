// The phase 1 features, in a real Chromium with the real extension:
// tabs open before a site was blocked, sites outside their hours, black and
// white, the wait and line at the gate, "never open", the badge's numbers and
// the CSV download. Each of these ends in something only a browser decides: a
// tab's address, a computed style, a file on disk.
//
// Run: node tests/smoke/quick-wins.smoke.mjs [--headed] [--shots=DIR]

import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { mkdtemp, rm, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const EXTENSION_DIR = join(REPO_ROOT, 'Intention Chrome');
const SHOTS = (process.argv.find(a => a.startsWith('--shots=')) || '').slice('--shots='.length);

let failed = 0;
let total = 0;
const record = (name, pass, detail = '') => {
  total += 1;
  if (!pass) failed += 1;
  console.log(`${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m'} ${name}${detail && !pass ? `\n    ${detail}` : ''}`);
};

const until = async (fn, timeoutMs = 8000) => {
  const start = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v || Date.now() - start > timeoutMs) return v;
    await new Promise(r => setTimeout(r, 100));
  }
};

async function main() {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Fixture</title><body style="margin:40px;font:16px sans-serif">' +
      '<h1 style="color:#d6336c">A colourful page</h1><div style="width:320px;height:160px;background:#1c7ed6"></div></body>');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const site = `http://localhost:${server.address().port}/`;
  const profile = await mkdtemp(join(tmpdir(), 'intention-quick-'));
  const context = await chromium.launchPersistentContext(profile, {
    headless: !process.argv.includes('--headed'),
    channel: 'chromium',
    acceptDownloads: true,
    args: [`--disable-extensions-except=${EXTENSION_DIR}`, `--load-extension=${EXTENSION_DIR}`]
  });

  try {
    if (SHOTS) await mkdir(SHOTS, { recursive: true });
    const shot = async (page, name, locator) => {
      if (!SHOTS) return;
      await page.waitForTimeout(900); // past the entrance animation
      await (locator || page).screenshot({ path: join(SHOTS, `${name}.png`) });
    };
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15000 });
    const id = new URL(worker.url()).host;
    const gate = `chrome-extension://${id}/coaching.html`;
    const settings = await context.newPage();
    await settings.goto(`chrome-extension://${id}/options.html`);
    const send = (message) => settings.evaluate((m) => new Promise(done => chrome.runtime.sendMessage(m, done)), message);
    // Straight to storage, past the direction guards: each part starts from a
    // state of its own rather than from what the one before it left.
    const setUp = async (entry, extra = {}) => {
      await settings.evaluate(async (s) => {
        await chrome.storage.local.clear();
        await chrome.storage.local.set(s);
      }, { setupComplete: true, blockedDomains: ['localhost'], domainLimits: { localhost: entry }, ...extra });
      await worker.evaluate(() => syncBlockingRules());
    };
    const filterOf = (page) => page.evaluate(() => getComputedStyle(document.documentElement).filter);

    // ── Tabs that were open before the site was blocked.
    await settings.evaluate(() => chrome.storage.local.clear());
    const behind = await context.newPage();
    await behind.goto(site);
    const inFront = await context.newPage();
    await inFront.goto(site);
    await inFront.bringToFront();
    await send({ action: 'saveSetup', config: { blockedDomains: ['localhost'], blockedApps: [], domainLimits: { localhost: { maxGrants: 2, passMinutes: 5 } } } });
    record('finishing setup gates the tab already in front of you',
      !!await until(async () => inFront.url().startsWith(gate)), inFront.url());
    await inFront.waitForTimeout(500);
    record('and leaves the one behind it where it was', behind.url() === site, behind.url());
    // With the first gate still open: a second gate for a site normally closes
    // itself, which here would take a page the user had open with it.
    await settings.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find(t => t.url === url);
      await chrome.tabs.update(tab.id, { active: true });
    }, site);
    record('until you go back to it', !!await until(async () => behind.url().startsWith(gate)), behind.url());
    await settings.waitForTimeout(2000); // long enough for the duplicate check
    record('where it stays open, though the first gate is too', !behind.isClosed() && !inFront.isClosed(),
      `second closed: ${behind.isClosed()}, first closed: ${inFront.isClosed()}`);
    const active = await settings.evaluate(async () => (await chrome.tabs.query({ active: true }))[0]?.id);
    const second = behind.isClosed() ? null : await behind.evaluate(async () => (await chrome.tabs.getCurrent()).id);
    record('and you are still on it', second !== null && active === second, `active ${active}, second ${second}`);
    await inFront.close();
    if (!behind.isClosed()) await behind.close();

    // ── Outside its hours a site stays open, past the backstop's grace.
    const farOff = { days: [(new Date().getDay() + 3) % 7], startMinutes: 540, endMinutes: 1020 };
    await setUp({ maxGrants: 2, schedule: farOff, grayscale: 'always' });
    const page = await context.newPage();
    await page.goto(site);
    await page.waitForTimeout(4000);
    record('a site outside its blocking hours is still open four seconds later', page.url() === site, page.url());
    record('black and white all the time covers it there', (await filterOf(page)) === 'grayscale(1)', await filterOf(page));
    await shot(page, 'page-black-and-white');
    await setUp({ maxGrants: 2, schedule: farOff, grayscale: 'hours' });
    await page.reload();
    await page.waitForTimeout(600);
    record('black and white during blocking hours does not', (await filterOf(page)) === 'none', await filterOf(page));

    // ── The wait and the line at the gate.
    const day = await worker.evaluate(() => dateKey());
    const stats = { [day]: { localhost: { minutes: 14, grants: 1, sessions: [] } } };
    await setUp({ maxGrants: 3, passMinutes: 3, grayscale: 'hours' }, {
      dailyStats: stats, gatePauseSeconds: 10, gateLine: 'You have had {used_today} today. Ring Mum instead?'
    });
    await page.goto(site);
    await page.waitForSelector('.int-outline-btn');
    const take = page.locator('.int-outline-btn');
    record('the open button waits', (await take.isDisabled()) && /^Wait \d+ s$/.test(await take.textContent()), await take.textContent());
    record("the line has today's number in it",
      (await page.textContent('#int-intention-lede')) === 'You have had 14 min today. Ring Mum instead?', await page.textContent('#int-intention-lede'));
    record('the gate itself keeps its colour', (await filterOf(page)) === 'none');
    await shot(page, 'gate-wait');
    record('and then opens', !!await until(async () => !(await take.isDisabled()), 15000), await take.textContent());
    await take.click();
    await page.waitForURL(site);
    await page.waitForSelector('#intention-badge-today:not([hidden])');
    record('the badge says where today stands',
      /^1[45] min today, 1 open left$/.test(await page.textContent('#intention-badge-today')), await page.textContent('#intention-badge-today'));
    record('and the page behind it is black and white', (await filterOf(page)) === 'grayscale(1)');
    await shot(page, 'badge-today');

    // ── Never open.
    // A tab of its own: the last one still holds the allow rule of its pass.
    await page.close();
    await setUp({ maxGrants: 3, passMinutes: 3, noPasses: true });
    const shut = await context.newPage();
    await shut.goto(site);
    await shut.waitForFunction(() => document.getElementById('int-intention-count')?.textContent === 'Never opens');
    record('a site set to never open offers no way in',
      (await shut.locator('#int-intention-actions button').count()) === 0);
    await shot(shut, 'gate-never-opens');
    await shut.close();

    // ── Settings, and the file.
    await setUp({ maxGrants: 3, passMinutes: 10 }, { dailyStats: stats, setupCompletedAt: Date.now() });
    await settings.bringToFront();
    await settings.setViewportSize({ width: 1180, height: 900 });
    await settings.reload();
    await settings.waitForSelector('#usage-csv-btn:not([hidden])', { state: 'attached' });
    await settings.evaluate(() => setSettingsSection('today'));
    const [download] = await Promise.all([settings.waitForEvent('download'), settings.click('#usage-csv-btn')]);
    const csv = await readFile(await download.path(), 'utf8');
    record('the CSV is named for the day and holds the day\'s row',
      /^intention-usage-\d{4}-\d\d-\d\d\.csv$/.test(download.suggestedFilename()) && csv.includes(`${day},localhost,14,1,0,0,0,0`), csv);
    await shot(settings, 'settings-usage-csv', settings.locator('#usage-log-card'));

    // Account is the first card of Settings, reached via the Settings tab.
    for (const width of [390, 1180]) {
      await settings.setViewportSize({ width, height: 800 });
      await settings.click('[data-section-tab="today"]');
      await settings.evaluate(() => window.scrollTo(0, 0));
      await settings.click('[data-section-tab="settings"]');
      const landed = await until(() => settings.evaluate(() => {
        const card = document.getElementById('account-card');
        if (!card || card.hidden) return false;
        const firstSettingsCard = [...document.querySelectorAll('.settings-grid > [data-section="settings"]')]
          .find(el => !el.hidden);
        const r = card.getBoundingClientRect();
        return activeSettingsSection === 'settings'
          && !document.getElementById('account-btn')
          && firstSettingsCard === card
          && r.top >= 0 && r.top < innerHeight - 100;
      }));
      record(`Settings tab opens with Account first at ${width}px`, !!landed);
    }

    await settings.evaluate(() => setSettingsSection('intentions'));
    await settings.locator('#gate-pause-select .custom-select-trigger').click();
    await settings.locator('#gate-pause-select .custom-select-option[data-value="10"]').click();
    await settings.fill('#gate-line-input', 'Is this what you sat down to do?');
    await settings.locator('#gate-line-input').blur();
    await settings.locator('#domain-list details.row-more > summary').first().click();
    await settings.locator('.row-grayscale-select .custom-select-trigger').click();
    await settings.locator('.row-grayscale-select .custom-select-option[data-value="always"]').click();
    const saved = await until(() => settings.evaluate(async () => {
      const s = await chrome.storage.local.get(['gatePauseSeconds', 'gateLine', 'domainLimits']);
      return s.gatePauseSeconds === 10 && s.gateLine === 'Is this what you sat down to do?' && s.domainLimits.localhost.grayscale === 'always';
    }));
    record('the settings controls save what they show', !!saved);
    if (SHOTS) {
      for (const [name, width] of [['desktop', 1180], ['phone', 390]]) {
        await settings.setViewportSize({ width, height: 900 });
        const row = settings.locator('#domain-list details.row-more').first();
        if (!await row.evaluate(el => el.open)) await row.locator('summary').first().click();
        await settings.waitForTimeout(200);
        await shot(settings, `settings-site-${name}`, settings.locator('#websites-card'));
        await shot(settings, `settings-gate-${name}`, settings.locator('#gate-card'));
      }
      await settings.evaluate(() => chrome.storage.local.clear());
      for (const [name, width, height] of [['desktop', 1180, 800], ['phone', 390, 760]]) {
        await settings.setViewportSize({ width, height });
        await settings.reload();
        await settings.waitForSelector('#setup-view:not([hidden])');
        await settings.evaluate(async () => { await addDomainToBlocklist('reddit.com'); setupTimePerDay = 120; showSetupStep(setupStepOrder.indexOf('setup-step-time') + 1); });
        await settings.waitForTimeout(500);
        await shot(settings, `setup-time-${name}`);
        await settings.waitForTimeout(600);
        await settings.evaluate(() => chrome.storage.local.clear());
      }
    }
  } finally {
    await context.close();
    server.close();
    await rm(profile, { recursive: true, force: true });
  }
  console.log(`\n${total - failed}/${total} checks passed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error('quick wins smoke test crashed:', e);
  process.exit(1);
});
