// Memoised for the life of the page: env.txt cannot change under a running
// page, and every caller (the key card, each paywall render) used to fetch and
// re-parse it.
let loadEnvOnce = null;

function loadEnv() {
  if (!loadEnvOnce) loadEnvOnce = readEnvFile();
  return loadEnvOnce;
}

async function readEnvFile() {
  try {
    const res = await fetch(chrome.runtime.getURL('env.txt'));
    if (!res.ok) return {};
    const text = await res.text();
    const env = {};
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const index = trimmed.indexOf('=');
      if (index !== -1) {
        const key = trimmed.substring(0, index).trim();
        const value = trimmed.substring(index + 1).trim().replace(/^["']|["']$/g, '');
        env[key] = value;
      }
    }
    return env;
  } catch (e) {
    return {};
  }
}

function sendBg(msg) {
  return new Promise(resolve => chrome.runtime.sendMessage(msg, resolve));
}

// Chat calls (coach/settings-gate modals) can hang if the background worker
// is busy or the LLM request stalls, so unlike sendBg above they get a
// bounded timeout — above TWO of providers.js's 30s fetch timeouts, since a
// clamped grant adds a second honesty-turn call, and the background's own
// error classification should win the race — and reject on
// chrome.runtime.lastError instead of silently resolving with undefined.
function sendBgChat(msg, timeoutMs = 75000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    try {
      chrome.runtime.sendMessage(msg, (resp) => {
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(resp);
      });
    } catch (e) {
      clearTimeout(timer);
      reject(e);
    }
  });
}

// The blocklist as of the last getConfig, used for one thing only: telling a
// settings row that another row is the same service, so editing one visibly
// edits the other. Not a cache — read it for display, never to decide a write.
let lastKnownBlocked = { domains: [], apps: [], appLabels: {} };

async function getConfig() {
  const state = await sendBg({ action: 'getConfig' });
  if (state) {
    lastKnownBlocked = {
      domains: state.blockedDomains || [],
      apps: state.blockedApps || [],
      appLabels: state.appLabels || {}
    };
  }
  return state;
}

// Everything currently blocked, sites and apps together, named the way the
// user would recognise them — a package name in a sentence about their own
// settings reads as a bug.
function allBlockedTargets() {
  return [
    ...lastKnownBlocked.domains.map(d => ({ target: d, label: d })),
    ...lastKnownBlocked.apps.map(p => ({
      target: p,
      label: lastKnownBlocked.appLabels[p] ? `the ${lastKnownBlocked.appLabels[p]} app` : p
    }))
  ];
}

document.addEventListener('DOMContentLoaded', async () => {
  bindOnce('boot-retry-btn', 'click', () => window.location.reload());
  // The last line of defence against a blank screen: if no view has put
  // anything up by now, say so and offer the one thing that can help.
  setTimeout(() => {
    if (!document.getElementById('boot-view').hidden) bootFailed();
  }, BOOT_WATCHDOG_MS);
  try {
    await renderCurrentView();
  } catch (e) {
    console.error('[Intention] first render failed', e);
    bootFailed();
  }
});

// How long the first screen waits on the background before it stops waiting.
// The extensions answer in milliseconds; the native hosts have to start a web
// view first, which is usually well under this.
const BOOT_CONFIG_TIMEOUT_MS = 4000;
const BOOT_WATCHDOG_MS = 15000;
// Named rather than "everything": not every native bridge reads a null key list
// as the whole store.
const BOOT_STORAGE_KEYS = [
  'aiMode', 'setupComplete', 'setupCompletedAt', 'blockedDomains', 'domainLimits', 'blockedApps',
  'appLimits', 'appLabels', 'serviceReasons', 'pendingChanges', 'userContext',
  'contextProjects', 'contextReasons', 'studyProfile', 'plannedEvents', 'autoJudgeYouTube',
  'studyPassCapMinutes', 'studyPlayerEnabled', 'coachInstructions', 'coachPersonality', 'provider', 'model',
  'apiKey', 'entitlement', 'leaveDelayMinutes', 'reasonFreeMinutes', 'gatePauseSeconds', 'gateLine', 'promptNewApps',
  'coachReadsScreen'
];

// The first read of the config, with a way round a background that is slow or
// gone. Storage itself does not go through the background in any build — in
// the apps it is the App Group, answered natively — so it can always say
// whether setup is done, which is all the first screen needs to pick a view.
// Later reads go through getConfig as normal.
async function getBootConfig() {
  const timedOut = Symbol('timeout');
  const state = await Promise.race([
    getConfig(),
    new Promise(resolve => setTimeout(() => resolve(timedOut), BOOT_CONFIG_TIMEOUT_MS))
  ]);
  if (state && state !== timedOut) return state;
  console.warn('[Intention] background did not answer getConfig; reading storage directly');
  return new Promise(resolve => {
    try {
      chrome.storage.local.get(BOOT_STORAGE_KEYS, (stored) => resolve(stored || {}));
    } catch (e) {
      resolve({});
    }
  });
}

// Called by whichever view has just put real content on screen — not when the
// view is merely chosen, since the wizard's pages are all hidden until its
// first showStep, and hiding this any earlier left a gap with nothing on it.
function hideBootView() {
  const boot = document.getElementById('boot-view');
  if (boot) boot.hidden = true;
}

function bootFailed() {
  const boot = document.getElementById('boot-view');
  if (!boot) return;
  document.getElementById('setup-view').hidden = true;
  document.getElementById('settings-view').hidden = true;
  boot.hidden = false;
  document.getElementById('boot-status').textContent = 'Intention didn’t start properly. Try again, and if it keeps happening, restart the app.';
  document.getElementById('boot-retry-btn').hidden = false;
}

async function renderCurrentView() {
  const state = await getBootConfig();
  const setupComplete = !!state?.setupComplete;
  // The iOS host shows its own "turn on the Safari extension" banner, which
  // would otherwise sit on top of the wizard step that says the same thing at
  // greater length. Hand over while the wizard is running, take it back after.
  if (HAS_SAFARI_EXTENSION) window.intentionExtension.setSetupComplete(setupComplete);
  // Setting up in Safari first is the common way onto a Mac, and it marks
  // setup complete before the app has ever opened — so the app would have
  // skipped straight past anything that explained it. It gets its own short
  // welcome instead, once.
  if (setupComplete && IS_MAC_APP && !(await macOnboarded())) showSetupView('mac-tour');
  else if (setupComplete) showSettingsView(state);
  else showSetupView();
}

// In the App Group, not CONFIG_KEYS: it is about this app on this Mac, and the
// extension has no reason to see it.
async function macOnboarded() {
  try {
    const stored = await new Promise(resolve => chrome.storage.local.get(['macOnboardedAt'], resolve));
    return !!(stored && stored.macOnboardedAt);
  } catch (e) {
    return true;
  }
}

function markMacOnboarded() {
  return new Promise(resolve => {
    try { chrome.storage.local.set({ macOnboardedAt: Date.now() }, () => resolve()); } catch (e) { resolve(); }
  });
}

// The "Start Intention at login" switch, in the Mac welcome and the This Mac
// card. A login launch runs as an accessory — see the macOS AppDelegate — so
// what this buys is the extension-state check after every restart, not a
// window. SMAppService (macOS 13+) owns the real state, so every paint reads it
// back rather than trusting the click: macOS can answer "needs approval", and
// the user can change it in System Settings behind our back.
async function wireLoginSwitch(btnId, subId, approveId) {
  if (!IS_MAC_APP || !window.intentionExtension.loginItem) return;
  const btn = document.getElementById(btnId);
  const sub = document.getElementById(subId);
  const approve = document.getElementById(approveId);
  if (!btn || !sub || !approve) return;

  const paint = (st) => {
    const available = !!(st && st.available);
    const pending = !!(st && st.requiresApproval);
    const on = !!(st && st.enabled) || pending;
    btn.disabled = !available;
    btn.setAttribute('aria-checked', String(on));
    approve.hidden = !pending;
    sub.textContent = !available
      ? 'Needs macOS 13 or later.'
      : pending
        ? 'macOS wants you to allow it in Login Items first.'
        : on ? 'On. Intention checks the extension in the background, out of sight.' : 'Off.';
  };
  const read = () => new Promise(resolve => window.intentionExtension.loginItem(resolve)).then(paint);

  if (!btn.dataset.wired) {
    btn.dataset.wired = '1';
    btn.addEventListener('click', async () => {
      const on = btn.getAttribute('aria-checked') === 'true';
      btn.disabled = true;
      const st = await new Promise(resolve => window.intentionExtension.setLoginItem(!on, resolve));
      paint(st);
    });
    approve.addEventListener('click', () => window.intentionExtension.openLoginItemsSettings());
    // Back from System Settings is when an approval lands.
    window.addEventListener('intention-app-active', read);
  }
  await read();
}

// Only the bring-your-own-key providers are listed: the hosted provider isn't
// something the user picks, it's what a coaching-credit balance routes to.
const HAS_APP_BLOCKING = !!window.intentionApps;
// iOS app blocking goes through the native Screen Time bridge instead of a
// package list — the FamilyActivitySelection is opaque, so the web layer only
// sees counts and drives the native picker.
const HAS_IOS_APP_BLOCKING = !HAS_APP_BLOCKING && !!window.intentionScreenTime;
// Only the iOS host app can walk someone through Safari's extension toggle:
// iOS has no API to flip it and no deep link to the page it lives on, so the
// most an app can do is say exactly where it is and watch for the extension
// waking up. Absent everywhere else — on Chrome/Firefox/macOS the extension is
// already running by the time this page is open.
const HAS_SAFARI_EXTENSION = !!window.intentionExtension;
// The Mac app specifically (ios-bridge.js marks the root before any script
// here runs). It gets its own welcome, a login-item switch, and no Screen Time.
const IS_MAC_APP = HAS_SAFARI_EXTENSION && document.documentElement.classList.contains('platform-mac');


// ---- Private windows -------------------------------------------------------
//
// Every browser runs extensions in private windows only when told to, so out
// of the box an incognito / private window is a browser with no gate in it at
// all — the one-keystroke way round every intention someone has just set. We
// cannot switch it on (no browser lets an extension grant itself that), but we
// can say so and say where the switch is.
//
// Browser extension builds only. In the Android and iOS/macOS apps this page
// runs in the app's own WebView, where there is no private mode to speak of
// and no extension API to ask; those are told apart by their bridges, the same
// flags as above. Anywhere the question cannot be asked, or throws, the answer
// is "say nothing" — a false alarm about a setting the user cannot find would
// be worse than the silence it replaces.
function incognitoInstructions() {
  let base = '';
  try { base = chrome.runtime.getURL(''); } catch (e) {}
  if (/^moz-extension:/.test(base)) {
    return 'To fix it, open Add-ons and themes, choose Intention, and set Run in Private Windows to Allow.';
  }
  if (/^safari-web-extension:/.test(base) || IS_APPLE_BUILD) {
    return 'To fix it, open Safari Settings, go to Extensions, choose Intention, and tick Allow in Private Browsing.';
  }
  return 'To fix it, open Extensions, choose Details under Intention, and turn on Allow in Incognito.';
}

let incognitoAllowedAnswer = null;

function incognitoAccessAllowed() {
  if (incognitoAllowedAnswer) return incognitoAllowedAnswer;
  incognitoAllowedAnswer = new Promise((resolve) => {
    if (HAS_APP_BLOCKING || HAS_IOS_APP_BLOCKING || HAS_SAFARI_EXTENSION) {
      resolve(true);
      return;
    }
    try {
      // Firefox's and Safari's `browser` namespace answers with a promise;
      // Chrome's `chrome` answers a callback. Prefer the former where it exists.
      if (typeof browser !== 'undefined' && typeof browser?.extension?.isAllowedIncognitoAccess === 'function') {
        Promise.resolve(browser.extension.isAllowedIncognitoAccess())
          .then((allowed) => resolve(allowed !== false), () => resolve(true));
        return;
      }
      if (typeof chrome?.extension?.isAllowedIncognitoAccess !== 'function') {
        resolve(true);
        return;
      }
      chrome.extension.isAllowedIncognitoAccess((allowed) => {
        resolve(chrome.runtime?.lastError ? true : allowed !== false);
      });
    } catch (e) {
      resolve(true);
    }
  });
  return incognitoAllowedAnswer;
}

// Fills (or hides) one of the two places the note appears: the card at the
// top of Settings and the last page of setup.
async function renderIncognitoNote(id) {
  const note = document.getElementById(id);
  if (!note) return;
  const allowed = await incognitoAccessAllowed();
  note.hidden = allowed;
  if (allowed) return;
  const how = note.querySelector('[data-incognito-how]');
  if (how) how.textContent = incognitoInstructions();
}

// ---- Mobile Apps/Websites tab toggle ----

let activeSettingsTab = 'apps'; // apps shown first, per spec

function initSettingsTabs() {
  const tabsEl = document.getElementById('settings-tabs');
  const showTabs = HAS_APP_BLOCKING || HAS_IOS_APP_BLOCKING;
  tabsEl.hidden = !showTabs;
  if (!showTabs) return;
  document.getElementById('tab-apps-btn').addEventListener('click', () => setSettingsTab('apps'));
  document.getElementById('tab-websites-btn').addEventListener('click', () => setSettingsTab('websites'));
  applySettingsTab();
}

function setSettingsTab(tab) {
  activeSettingsTab = tab;
  applySettingsTab();
}

function applySettingsTab() {
  for (const [id, tab] of [['tab-apps-btn', 'apps'], ['tab-websites-btn', 'websites']]) {
    const btn = document.getElementById(id);
    btn.classList.toggle('selected', activeSettingsTab === tab);
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(activeSettingsTab === tab));
  }
  document.getElementById('apps-card').classList.toggle('tab-hidden', activeSettingsTab !== 'apps');
  document.getElementById('websites-card').classList.toggle('tab-hidden', activeSettingsTab !== 'websites');
}

// ---- Reusable custom dropdown (replaces bare <select>) --------------------
// Designed app-style dropdown with keyboard/ARIA support and bottom-sheet
// presentation on phones (options.css @media (max-width: 600px)).
let openCustomSelectClose = null;

function createCustomSelect(host, { options = [], value = '', ariaLabel = '', onChange = null } = {}) {
  const wrap = host || document.createElement('div');
  if (!wrap.className) wrap.className = 'custom-select';
  else if (!String(wrap.className).split(' ').includes('custom-select')) wrap.className += ' custom-select';

  let items = [];
  let currentValue = '';
  let isOpen = false;
  let changeHandler = onChange;
  const externalChangeListeners = [];

  wrap.textContent = '';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'custom-select-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  if (ariaLabel) trigger.setAttribute('aria-label', ariaLabel);

  const labelEl = document.createElement('span');
  labelEl.className = 'custom-select-label';
  const caret = document.createElement('span');
  caret.className = 'custom-select-caret';
  caret.setAttribute('aria-hidden', 'true');
  if (typeof document.createElementNS === 'function') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M4 6l4 4 4-4');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    caret.appendChild(svg);
  }
  trigger.append(labelEl, caret);

  const backdrop = document.createElement('div');
  backdrop.className = 'custom-select-backdrop';
  backdrop.hidden = true;

  const menu = document.createElement('div');
  menu.className = 'custom-select-menu';
  menu.setAttribute('role', 'listbox');
  if (ariaLabel) menu.setAttribute('aria-label', ariaLabel);
  menu.hidden = true;

  wrap.append(trigger, backdrop, menu);

  const close = (restoreFocus = false) => {
    if (!isOpen) return;
    isOpen = false;
    menu.hidden = true;
    backdrop.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    wrap.classList.remove('open');
    if (openCustomSelectClose === close) openCustomSelectClose = null;
    if (restoreFocus && typeof trigger.focus === 'function') trigger.focus();
  };

  const open = () => {
    if (isOpen) return;
    if (openCustomSelectClose && openCustomSelectClose !== close) openCustomSelectClose(false);
    isOpen = true;
    openCustomSelectClose = close;
    menu.hidden = false;
    backdrop.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    wrap.classList.add('open');
    const activeBtn = menu.children && [...menu.children].find(b => b.getAttribute('aria-selected') === 'true');
    if (activeBtn && typeof activeBtn.focus === 'function') activeBtn.focus();
  };

  const syncDisplay = () => {
    const found = items.find(o => o.value === currentValue) || items[0] || null;
    labelEl.textContent = found ? found.label : '';
    if (menu.children) {
      for (const btn of menu.children) {
        const selected = btn.value === currentValue;
        btn.classList.toggle('selected', selected);
        btn.setAttribute('aria-selected', String(selected));
      }
    }
  };

  const pick = (nextVal) => {
    const changed = nextVal !== currentValue;
    currentValue = String(nextVal);
    syncDisplay();
    close(true);
    if (!changed) return;
    if (typeof changeHandler === 'function') changeHandler(currentValue, wrap);
    for (const fn of externalChangeListeners) fn({ target: wrap, currentTarget: wrap });
    if (typeof wrap.dispatchEvent === 'function' && typeof Event === 'function') {
      wrap.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };

  const setOptions = (nextOptions, selectedValue) => {
    items = (nextOptions || []).map(o => Array.isArray(o)
      ? { value: String(o[0]), label: String(o[1]) }
      : { value: String(o.value), label: String(o.label) });
    menu.textContent = '';
    for (const opt of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'custom-select-option';
      btn.setAttribute('role', 'option');
      btn.setAttribute('data-value', opt.value);
      btn.value = opt.value;
      btn.textContent = opt.label;
      btn.addEventListener('click', () => pick(opt.value));
      btn.addEventListener('keydown', (e) => {
        const opts = [...menu.children];
        const idx = opts.indexOf(btn);
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          opts[(idx + 1) % opts.length]?.focus();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          opts[(idx - 1 + opts.length) % opts.length]?.focus();
        } else if (e.key === 'Home') {
          e.preventDefault();
          opts[0]?.focus();
        } else if (e.key === 'End') {
          e.preventDefault();
          opts[opts.length - 1]?.focus();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          close(true);
        }
      });
      menu.appendChild(btn);
    }
    const targetVal = selectedValue !== undefined ? String(selectedValue) : currentValue;
    currentValue = items.some(o => o.value === targetVal)
      ? targetVal
      : (items[0] ? items[0].value : '');
    syncDisplay();
  };

  trigger.addEventListener('click', () => {
    if (isOpen) close(false);
    else open();
  });
  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    } else if (e.key === 'Escape') {
      close(false);
    }
  });
  backdrop.addEventListener('click', () => close(true));
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('click', (e) => {
      if (!isOpen) return;
      if (typeof wrap.contains === 'function' && !wrap.contains(e.target)) close(false);
    });
  }

  Object.defineProperty(wrap, 'value', {
    configurable: true,
    get: () => currentValue,
    set: (v) => {
      currentValue = String(v == null ? '' : v);
      syncDisplay();
    }
  });
  Object.defineProperty(wrap, 'options', {
    configurable: true,
    get: () => items.map(o => ({ value: o.value, textContent: o.label }))
  });
  wrap.setOptions = setOptions;
  wrap.setOnChange = (fn) => { changeHandler = fn; };
  wrap.onValueChange = (fn) => { externalChangeListeners.push(fn); };

  setOptions(options, value);
  return wrap;
}

// ---- Section tabs (Today / Intentions / Coach / Settings) ----
//
// Today used to be split across Blocking (the streak, what starts tomorrow),
// Activity (three lines of minutes and a log) and, on iPhone, a separate Unlock
// tab. It is one page now, and the page someone lands on. The old names still
// resolve — a remembered tab from before, a notification, the chat's
// "?section=" button, Android's deep-link extra — so nothing that links here
// has to change with it.
const SETTINGS_SECTIONS = ['today', 'intentions', 'coach', 'settings'];
const SECTION_ALIASES = { blocking: 'intentions', activity: 'today', unlock: 'today' };
const SECTION_TITLES = { today: 'Today', intentions: 'Intentions', coach: 'Coach', settings: 'Settings' };
let currentAiMode = true;

function resolveSection(name) {
  const section = SECTION_ALIASES[name] || name;
  if (!currentAiMode && section === 'coach') return 'today';
  return SETTINGS_SECTIONS.includes(section) ? section : null;
}

function applyAiModeUI(enabled) {
  currentAiMode = enabled !== false;
  const coachTab = document.querySelector('#section-tabs [data-section-tab="coach"]');
  if (coachTab) coachTab.hidden = !currentAiMode;
  const todayCoach = document.getElementById('today-coach-card');
  if (todayCoach) todayCoach.hidden = !currentAiMode;
  const aiAccess = document.getElementById('ai-access-card');
  if (aiAccess) aiAccess.hidden = !currentAiMode;
  const chip = document.getElementById('credit-chip');
  if (chip && !currentAiMode) chip.hidden = true;
  for (const [id, val] of [['settings-mode-normal-btn', false], ['settings-mode-ai-btn', true]]) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    const active = currentAiMode === val;
    btn.classList.toggle('selected', active);
    btn.setAttribute('aria-checked', String(active));
  }
  if (!currentAiMode && activeSettingsSection === 'coach') {
    setSettingsSection('today');
  }
}

let activeSettingsSection = (() => {
  try {
    return resolveSection(localStorage.getItem('activeSettingsSection')) || 'today';
  } catch (e) { return 'today'; }
})();

function initSectionTabs() {
  document.querySelectorAll('#section-tabs [data-section-tab]').forEach(btn => {
    btn.addEventListener('click', () => setSettingsSection(btn.dataset.sectionTab));
  });
  applySettingsSection();
  applyIOSUnlockLanding();
  applyDeepLinkSection();
}

// On iOS a blocked app's shield can't open this app — Apple only lets it close
// the app the user was in — so the whole intervention ends with them arriving
// here having been told to find "Unlock". Opening on the tab they were sent to
// beats restoring whichever one they last used. A deep link still wins, and so
// does any later tap.
function applyIOSUnlockLanding() {
  if (!HAS_IOS_APP_BLOCKING) return;
  iosScreenTimeStatus().then(st => {
    if (!st || !st.authorized || !(st.selectionCount > 0)) return;
    if (new URLSearchParams(window.location.search).get('section')) return;
    setSettingsSection('today');
  });
}

// A `?section=` query param (e.g. from the chat's "invalid API key" error
// button) overrides whatever tab localStorage last remembered, so the user
// actually lands where the link promised instead of wherever they left off.
function applyDeepLinkSection() {
  const requested = new URLSearchParams(window.location.search).get('section');
  const section = resolveSection(requested);
  if (!section) return;
  setSettingsSection(section);
  // An old "?section=unlock" still means the card, not just the page it is on.
  const target = requested === 'unlock'
    ? document.getElementById('unlock-card')
    : document.querySelector(`#settings-view [data-section="${section}"]`);
  target?.scrollIntoView({ block: 'start' });
  if (section === 'settings') {
    const keyFlow = document.getElementById('int-pw-key-route');
    if (keyFlow) keyFlow.open = true;
    document.getElementById('int-pw-key')?.focus();
  }
}

// The header credit chip: the balance, on every tab, on every settings open.
//
// It reads the background's own numbers rather than the stored entitlement,
// because the two exclusions that make the chip honest are decided there and
// must not be re-derived here — `lowCredit` is already false at zero (that is
// locked, not low) and false on a custom key.
//
// Hidden outright on the 'byok' route. A user pointing the coach at their own
// provider account has no balance with us at all, so a chip reading "0" would
// not be a small inaccuracy, it would be the wrong mental model: it would tell
// them they had run out of something they never bought.
async function refreshCreditChip() {
  const chip = document.getElementById('credit-chip');
  if (!chip) return;
  if (!currentAiMode) {
    chip.hidden = true;
    return;
  }
  const access = await getAccessState();
  // Chrome and Firefox run on the user's own key and nothing else, so there is
  // no balance to show even before a key is saved — "Credit 0" in the sidebar
  // would offer them something those builds cannot sell.
  if (!access || access.route === 'disabled' || access.route === 'byok' || BILLING_MODE === 'byok') {
    chip.hidden = true;
    return;
  }
  const credits = Number(access.balanceCredits || 0);
  const shown = credits.toLocaleString();
  document.getElementById('credit-chip-value').textContent = `${shown} credits`;
  chip.classList.toggle('credit-chip-low', !!access.lowCredit);
  chip.setAttribute('aria-label', `Coaching credit: ${shown}. Open AI access.`);
  chip.title = `Coaching credit: ${shown}. Open AI access.`;
  chip.hidden = false;
}

function setSettingsSection(name) {
  const section = resolveSection(name) || 'today';
  activeSettingsSection = section;
  try { localStorage.setItem('activeSettingsSection', section); } catch (e) {}
  applySettingsSection();
  // A conversation may have happened since the page loaded; re-read on the
  // way in rather than keep a storage listener for a read-only card.
  if (section === 'coach') {
    renderChatLogs().catch((e) => console.warn('Intention: could not read conversations', e));
  }
}

function applySettingsSection() {
  // .selected is the only thing that used to mark the current tab, which a
  // screen reader can't see — these are tabs, so they should say so.
  document.querySelectorAll('#section-tabs [data-section-tab]').forEach(btn => {
    const on = btn.dataset.sectionTab === activeSettingsSection;
    btn.classList.toggle('selected', on);
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('#settings-view [data-section]').forEach(el => {
    el.classList.toggle('section-hidden', el.dataset.section !== activeSettingsSection);
  });
  document.getElementById('section-title').textContent = SECTION_TITLES[activeSettingsSection];
  const dateEl = document.getElementById('section-date');
  dateEl.textContent = activeSettingsSection === 'today'
    ? new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
    : '';
}

// ---- Add-item popup modals ----

// What had focus when the dialog opened, per modal, so closing hands it back
// to the button that opened it instead of dropping the caret onto <body> —
// which on a phone leaves the next Tab starting from the top of the page.
const addModalReturnFocus = {};

// The suggestion chips moved into these dialogs because they belong to the act
// of adding. The wizard's own site and app steps have always had a chip grid
// inline, right under the "+ Add website" button — so opening the dialog from
// the wizard put the same twelve suggestions on top of the twelve already on
// screen. Both are correct in their own view; only their overlap is wrong.
//
// The wizard keeps the inline grid, because during onboarding the chips ARE
// the step: an empty list with tappable suggestions under it is the whole
// instruction, and hiding them behind a dialog turns a one-tap start into two.
// So the dialog drops its copy while the wizard is on screen, and is what it
// says on the button there — the place you go to type an address the
// suggestions don't cover.
function openAddModal(modalId, focusInputId) {
  addModalReturnFocus[modalId] = document.activeElement;
  const inWizard = !document.getElementById('setup-view').hidden;
  const suggestions = document.getElementById(modalId).querySelector('.add-modal-suggestions');
  if (suggestions) suggestions.hidden = inWizard;
  document.getElementById(modalId).hidden = false;
  document.getElementById(focusInputId)?.focus();
}

function closeAddModal(modalId) {
  document.getElementById(modalId).hidden = true;
  const opener = addModalReturnFocus[modalId];
  delete addModalReturnFocus[modalId];
  // The opener can have been re-rendered away underneath us (adding a site
  // rebuilds the list), so only restore focus to something still on the page.
  if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
}

// Anything a Tab can land on. Kept in one place because the trap below has to
// agree with the browser about what "focusable" means, or it wraps early and
// makes controls unreachable.
const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// These dialogs are plain divs toggled with the `hidden` attribute rather than
// <dialog>, because they're shared singletons driven from both the wizard and
// the settings view and they have to behave the same inside the Android
// WebView. Nothing <dialog> gives you for free comes for free here, so the
// three things a modal owes you are spelled out: a scrim you can click, an
// Escape that closes, and a Tab that can't walk out into the page behind.
//
// `extraIds` names containers that belong to the dialog but live elsewhere in
// the DOM — wireAppSearch detaches its results popup to <body> so it can
// escape the stacking context of .card — and would otherwise be trapped out.
function wireModalDismissal(modalId, onClose, extraIds = []) {
  const modal = document.getElementById(modalId);
  if (!modal) return;

  // Only a press that both starts and ends on the scrim dismisses. A drag that
  // begins inside the box and releases outside it is a text selection, and
  // closing on it would throw away whatever had been typed.
  let pressedScrim = false;
  modal.addEventListener('mousedown', (e) => { pressedScrim = e.target === modal; });
  modal.addEventListener('click', (e) => {
    const dismiss = e.target === modal && pressedScrim;
    pressedScrim = false;
    if (dismiss) onClose();
  });

  // Bound to the document, not the dialog: a click on the scrim leaves focus
  // on <body>, and the results popup lives outside the dialog's subtree, so a
  // listener on the modal itself would miss both.
  document.addEventListener('keydown', (e) => {
    if (modal.hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const roots = [modal, ...extraIds.map(id => document.getElementById(id))];
    const items = roots
      .filter(root => root && !root.hidden)
      .flatMap(root => [...root.querySelectorAll(FOCUSABLE_SELECTOR)])
      // offsetParent is null for anything display:none'd by an ancestor, which
      // is how the folded-away suggestion chips and the empty results list
      // hide — a wrap onto one of those would look like focus vanishing.
      .filter(el => el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
}

// The "+ Add website"/"+ Add app" modals are shared singletons used by both
// the setup wizard and the settings view, so they're wired once; addDomain()
// and addApp() branch on which view is currently active.
let addModalsWired = false;
function wireAddModals() {
  if (addModalsWired) return;
  addModalsWired = true;

  document.getElementById('open-add-site-btn')?.addEventListener('click', () => openAddModal('add-site-modal', 'domain-input'));
  document.getElementById('setup-open-add-site-btn')?.addEventListener('click', () => openAddModal('add-site-modal', 'domain-input'));
  // Every route out of the dialog runs the same teardown — the error line has
  // to go with it, or it is still sitting there the next time it opens.
  const dismissSiteModal = () => {
    setAddSiteError('');
    closeAddModal('add-site-modal');
  };
  document.getElementById('close-add-site-btn').addEventListener('click', dismissSiteModal);
  wireModalDismissal('add-site-modal', dismissSiteModal);
  // The modal only closes on a successful add now — closing it on a rejected
  // one would take the error message away with it.
  const submitDomain = async () => {
    if (await addDomain()) closeAddModal('add-site-modal');
  };
  document.getElementById('add-btn').addEventListener('click', submitDomain);
  document.getElementById('domain-input').addEventListener('keydown', async e => {
    if (e.key === 'Enter') await submitDomain();
  });

  if (HAS_APP_BLOCKING) {
    document.getElementById('open-add-app-btn')?.addEventListener('click', () => openAddModal('add-app-modal', 'app-search-input'));
    document.getElementById('setup-open-add-app-btn')?.addEventListener('click', () => openAddModal('add-app-modal', 'app-search-input'));
    const dismissAppModal = () => closeAddModal('add-app-modal');
    document.getElementById('close-add-app-btn').addEventListener('click', dismissAppModal);
    // The search results are detached to <body>, so they have to be named here
    // to stay inside the trap. See wireAppSearch.
    wireModalDismissal('add-app-modal', dismissAppModal, ['app-search-results']);
    wireAppSearch(
      'app-search-input',
      'app-search-results',
      pkg => (document.getElementById('setup-view').hidden ? settingsBlockedApps : setupBlockedApps).includes(pkg),
      app => { addApp(app); closeAddModal('add-app-modal'); }
    );
  } else if (HAS_IOS_APP_BLOCKING) {
    document.getElementById('setup-open-add-app-btn')?.addEventListener('click', () => {
      window.intentionScreenTime.pickApps(() => refreshSetupIOSApps());
    });
    document.getElementById('setup-ios-settings-btn')?.addEventListener('click', openIOSScreenTimeSettings);
  }
}

// Once context exists, it's chat-only by design (see subtitle copy) — but
// there's no "weak moment" to guard against before it exists in the first
// place, so the very first write can happen directly.
function renderContextCard(userContext) {
  const contextDisplay = document.getElementById('context-display');
  const contextEditInput = document.getElementById('context-edit-input');
  const contextSubtitle = document.getElementById('context-subtitle');
  const saveContextBtn = document.getElementById('save-context-btn');
  const hasContext = !!(userContext && userContext.trim());
  contextDisplay.hidden = !hasContext;
  contextEditInput.hidden = hasContext;
  saveContextBtn.hidden = hasContext;
  if (contextSubtitle) {
    contextSubtitle.textContent = '';
    contextSubtitle.hidden = true;
  }
  if (hasContext) {
    contextDisplay.textContent = userContext;
  } else {
    contextEditInput.value = '';
  }
  const todayContext = document.getElementById('today-coach-context');
  if (todayContext) {
    todayContext.hidden = !hasContext;
    todayContext.textContent = hasContext ? userContext.trim() : '';
    const todayEmpty = document.getElementById('today-coach-empty');
    if (todayEmpty) todayEmpty.hidden = true;
  }
}

// The coach's cross-day notepad (see note_observation in background.js).
// Readable and clearable here because a memory the user can't inspect would
// be a dossier, not a notepad.
async function renderCoachObservations() {
  const list = document.getElementById('coach-observations-list');
  const stored = await new Promise(resolve => chrome.storage.local.get('coachObservations', resolve));
  const observations = stored.coachObservations || [];
  list.innerHTML = '';
  if (!observations.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = '(nothing yet)';
    list.appendChild(li);
    return;
  }
  for (const obs of observations) {
    const li = document.createElement('li');
    // Model-authored text: textContent only, never innerHTML.
    li.textContent = (obs && obs.text) || '';
    list.appendChild(li);
  }
}

// The "Conversations" card: the past month's per-site transcripts, read back,
// grouped under one heading per day (Today, Yesterday, then dates). The
// background owns the filtering (synthetic turns out, anything past retention
// out, content senders refused) and the order (newest day first); this only
// lays it out. Each site is a closed <details> so a long month doesn't push
// the rest of the Coach section off the page.
async function renderChatLogs() {
  const list = document.getElementById('chat-logs-list');
  if (!list) return;
  const res = await sendBg({ action: 'listChatLogs' });
  const logs = Array.isArray(res?.logs) ? res.logs : [];
  const clearBtn = document.getElementById('clear-chat-logs-btn');
  if (clearBtn) clearBtn.hidden = !logs.length;
  list.textContent = '';
  if (!logs.length) {
    const empty = document.createElement('p');
    empty.className = 'muted chat-logs-empty';
    empty.textContent = 'No conversations in the past 30 days.';
    list.appendChild(empty);
    return;
  }
  let dayList = null;
  let currentDate = null;
  for (const log of logs) {
    if (log.date !== currentDate) {
      currentDate = log.date;
      const group = document.createElement('section');
      group.className = 'chat-logs-group';
      const heading = document.createElement('h3');
      heading.className = 'micro-label chat-logs-day-label';
      heading.textContent = formatLogDate(log.date);
      dayList = document.createElement('ul');
      dayList.className = 'chat-logs-day';
      group.append(heading, dayList);
      list.appendChild(group);
    }
    const li = document.createElement('li');
    const details = document.createElement('details');
    details.className = 'chat-log';
    const summary = document.createElement('summary');
    const name = document.createElement('span');
    name.className = 'chat-log-name';
    name.textContent = log.label || log.domain;
    const meta = document.createElement('span');
    meta.className = 'micro-label';
    const count = log.turns.length;
    meta.textContent = `${count} message${count === 1 ? '' : 's'}`;
    summary.append(name, meta);
    const messages = document.createElement('div');
    messages.className = 'chat-log-messages';
    for (const turn of log.turns) {
      const msg = document.createElement('div');
      msg.className = `int-msg int-msg-${turn.role === 'user' ? 'user' : 'assistant'}`;
      // Model-authored (and user-typed) text: textContent only.
      msg.textContent = turn.content;
      messages.appendChild(msg);
    }
    details.append(summary, messages);
    li.appendChild(details);
    dayList.appendChild(li);
  }
}

// "Clear conversations": every stored transcript, after a confirm. Through
// the background so it lands under the same storage lock a chat being saved
// in another tab writes under.
async function clearChatLogsFlow() {
  const ok = window.confirm('Clear all your coach conversations?\n\n' +
    'This deletes every conversation kept on this device, and your coach will no longer remember them. It can’t be undone.');
  if (!ok) return;
  const res = await sendBg({ action: 'clearChatLogs' });
  if (!res?.ok) {
    setStatus('chat-logs-status', 'Couldn’t clear your conversations. Try again.', 'error');
    return;
  }
  await renderChatLogs();
  setStatus('chat-logs-status', 'Cleared.', 'success');
}

// default hard/pass behavior + pass length. The per-row Coach/Simple toggle
// (buildRowModeToggle) lets individual sites/apps override this global default
// — and picking the mode that already matches it drops the override again.

// showSettingsView re-runs whenever the view is re-rendered (finishing the
// wizard lands here, and so does the paywall's jump to the key field), but the
// controls below are static markup that only needs binding once. Binding on
// every pass stacked handlers — two "turn off all blocking" listeners means two
// coach gates for one click. wireAddModals/wireBlockingModeCard already guard
// themselves; this does the same for the rest.
const boundOnce = new Set();
function bindOnce(id, event, handler) {
  const key = `${id}:${event}`;
  if (boundOnce.has(key)) return;
  boundOnce.add(key);
  document.getElementById(id)?.addEventListener(event, handler);
}

async function showSettingsView(state) {
  document.getElementById('setup-view').hidden = true;
  document.getElementById('settings-view').hidden = false;
  // Lets the wide layout take the whole window for its sidebar; the wizard
  // keeps the centred column it was designed in.
  document.body.classList.add('in-settings');
  hideBootView();
  if (IS_MAC_APP) {
    document.getElementById('mac-app-card').hidden = false;
    wireLoginSwitch('mac-login-btn', 'mac-login-sub', 'mac-login-approve-btn');
  }
  // Not awaited: a browser that never answers must not hold up the page.
  renderIncognitoNote('incognito-card')
    .catch((e) => console.warn('Intention: could not check private-window access', e));

function renderCoachPersonalityCard(currentPersonality) {
  const grid = document.getElementById('coach-personality-grid');
  if (!grid || typeof COACH_PERSONALITIES === 'undefined') return;
  const active = normalizeCoachPersonality(currentPersonality);
  grid.replaceChildren();
  for (const preset of COACH_PERSONALITIES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'personality-option' + (preset.id === active ? ' active' : '');
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(preset.id === active));
    btn.dataset.personality = preset.id;

    const title = document.createElement('span');
    title.className = 'personality-title';
    title.textContent = preset.label;

    const desc = document.createElement('span');
    desc.className = 'personality-desc';
    desc.textContent = preset.summary;

    btn.append(title, desc);
    btn.addEventListener('click', async () => {
      if (btn.getAttribute('aria-checked') === 'true') return;
      await sendBg({ action: 'saveSettings', config: { coachPersonality: preset.id } });
      renderCoachPersonalityCard(preset.id);
      setStatus('coach-personality-status', `Coach style set to ${preset.label}.`, 'success');
    });
    grid.appendChild(btn);
  }
}

  renderCoachPersonalityCard(state.coachPersonality);
  renderContextCard(state.userContext);
  await renderCoachObservations();
  renderChatLogs().catch((e) => console.warn('Intention: could not read conversations', e));
  bindOnce('clear-chat-logs-btn', 'click', () => {
    clearChatLogsFlow().catch((e) => setStatus('chat-logs-status', `Couldn’t clear your conversations: ${e?.message || e}`, 'error'));
  });

  bindOnce('clear-observations-btn', 'click', async () => {
    await new Promise(resolve => chrome.storage.local.set({ coachObservations: [] }, resolve));
    await renderCoachObservations();
    setStatus('observations-status', 'Cleared.', 'success');
  });

  bindOnce('save-context-btn', 'click', async () => {
    const contextEditInput = document.getElementById('context-edit-input');
    const value = contextEditInput.value.trim();
    if (!value) return;
    await sendBg({ action: 'saveSettings', config: { userContext: value } });
    renderContextCard(value);
  });

  // Configurable coach instructions (system prompt) + the two settings questions.
  const instructionsInput = document.getElementById('coach-instructions-input');
  const projectsInput = document.getElementById('settings-projects-input');
  const reasonsInput = document.getElementById('settings-reasons-input');
  instructionsInput.value = state.coachInstructions || '';
  projectsInput.value = state.contextProjects || '';
  reasonsInput.value = state.contextReasons || '';

  const savePromptFields = async (announce) => {
    await sendBg({
      action: 'saveSettings',
      config: {
        coachInstructions: instructionsInput.value.trim(),
        contextProjects: projectsInput.value.trim(),
        contextReasons: reasonsInput.value.trim()
      }
    });
    if (announce) setStatus('prompt-status', 'Saved.', 'success');
  };

  bindOnce('save-prompt-btn', 'click', () => savePromptFields(true));

  // These three sit inside a collapsed <details> in the Coach section, and
  // every other control on the page saves itself — so typing here, switching
  // tab and coming back used to lose the lot with nothing said. Saving on the
  // way out costs nothing and the button still works for anyone who wants it.
  for (const field of [instructionsInput, projectsInput, reasonsInput]) {
    bindOnce(field.id, 'blur', () => savePromptFields(false));
  }

  bindOnce('reset-prompt-btn', 'click', async () => {
    instructionsInput.value = state.defaultCoachInstructions || '';
    await sendBg({ action: 'saveSettings', config: { coachInstructions: '' } });
    const fresh = await getConfig();
    instructionsInput.value = fresh.coachInstructions || '';
    setStatus('prompt-status', 'Reset to default.', 'success');
  });

  // The actual protection controls must not wait behind the optional
  // paywall/credit refreshes below. On a fresh install those can involve a
  // native bridge or a slow backend check; showing Settings while its lists
  // are still empty looks like the rules vanished just after setup.
  currentAiMode = state.aiMode !== false;
  applyAiModeUI(currentAiMode);

  const switchMode = async (nextAiMode) => {
    if (currentAiMode === nextAiMode) return;
    await sendBg({ action: 'saveSettings', config: { aiMode: nextAiMode } });
    const fresh = await getConfig();
    applyAiModeUI(fresh?.aiMode !== false);
    renderDomains(fresh.blockedDomains || [], fresh.domainLimits || {}, fresh.serviceReasons || {});
    if (HAS_APP_BLOCKING) {
      renderApps(fresh.blockedApps || [], fresh.appLimits || {}, fresh.appLabels || {}, fresh.serviceReasons || {});
    }
    if (currentAiMode) {
      refreshAccessUI('access-paywall').catch(() => {});
      refreshCreditChip().catch(() => {});
    }
    setStatus('mode-status', currentAiMode ? 'AI mode enabled.' : 'Normal mode enabled.', 'success');
  };
  bindOnce('settings-mode-normal-btn', 'click', () => switchMode(false));
  bindOnce('settings-mode-ai-btn', 'click', () => switchMode(true));

  renderDomains(state.blockedDomains || [], state.domainLimits || {}, state.serviceReasons || {});
  renderPendingChanges(state);
  renderReasonFreeMinutes(state);
  renderGateCard(state);
  renderPlannedEventsCard(state);
  wirePlannedEventsCard();
  renderFocusCard(state);
  wireFocusCard();
  renderStudyProfileCard(state);
  wireStudyProfileCard();
  renderAutoJudgeCard(state);
  wireAutoJudgeCard();
  refreshToday(state);
  wireAddModals();

  if (HAS_APP_BLOCKING) {
    document.getElementById('apps-card').hidden = false;
    renderApps(state.blockedApps || [], state.appLimits || {}, state.appLabels || {}, state.serviceReasons || {});
    wireAndroidNewAppPrompt(state);
    wireCoachReadsScreen(state);
  } else if (HAS_IOS_APP_BLOCKING) {
    wireIOSAppsCard();
  }

  // Not awaited, for the same reason as the lists above. refreshAccessUI asks
  // the native bridge for products and the account id and may make a backend
  // round trip to reconcile a pending purchase; awaiting it here held the
  // settings tabs, the usage log and every button bound below hostage to all of
  // that — a slow store or backend left a page that looked loaded and did
  // nothing when tapped. It catches its own failures (see the end of
  // refreshAccessUI); the .catch is for anything that slips past.
  if (currentAiMode) {
    refreshAccessUI('access-paywall')
      .catch((e) => console.warn('Intention: could not render AI access', e));
    refreshCreditChip()
      .catch((e) => console.warn('Intention: could not refresh the credit chip', e));
  }
  wireAccessRefreshOnReturn('access-paywall');
  bindOnce('credit-chip', 'click', () => {
    setSettingsSection('settings');
    document.getElementById('ai-access-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  initSettingsTabs();
  initSectionTabs();
  initAccountCard();

  bindOnce('today-coach-btn', 'click', async () => {
    if (await requireAccess()) openCoachModal();
  });
  bindOnce('usage-log-more', 'click', () => {
    usageLogExpanded = !usageLogExpanded;
    applyUsageLogExpanded();
  });
  wireTodayRefresh();
  refreshSideNote();
  await refreshUsageLog(state);

  bindOnce('open-coach-btn', 'click', async () => {
    if (await requireAccess()) openCoachModal();
  });
  bindOnce('close-coach-btn', 'click', closeCoachModal);
  bindOnce('paywall-close-btn', 'click', () => {
    document.getElementById('paywall-modal').hidden = true;
  });

  const deleteBlock = document.getElementById('delete-data-block');
  if (deleteBlock) deleteBlock.hidden = BILLING_MODE !== 'store';
  bindOnce('delete-data-btn', 'click', deleteCoachingDataFlow);
  bindOnce('export-list-btn', 'click', exportBlocklistFile);
  bindOnce('usage-csv-btn', 'click', exportUsageCsv);
  bindOnce('import-list-btn', 'click', () => document.getElementById('import-list-input')?.click());
  bindOnce('import-list-input', 'change', importBlocklistFile);
  applyLeaveDeepLink();
}

// The native/browser uninstall deep link and the coach's always-live exit
// work independently of Settings cards.
async function openLeaveConversation() {
  const cfg = await getConfig();
  requestLoosening({
    changeType: 'uninstall',
    domain: null,
    currentValue: cfg.leaveDelayMinutes || 0,
    title: 'Before you remove Intention',
    subtitle: 'Tell your coach what’s going on. You can go ahead and remove it whichever way this conversation goes. The button below stays live the whole time.',
    onApproved: async () => {
      const leave = await sendBg({ action: 'getLeaveState' });
      if (leave && (!leave.leaveRequest || leave.ready)) {
        await finishRemoval();
        return;
      }
      if (leave && leave.leaveRequest) {
        const available = new Date(leave.leaveRequest.availableAt).toLocaleString();
        window.alert(`Your cool-off ends ${available}. You can still uninstall at any time. ${removalDirections()}`);
      }
    }
  });
}

function removalDirections() {
  if (IS_APPLE_BUILD) {
    return 'On iPhone or iPad, touch and hold Intention, then choose Remove App. On Mac, move Intention from Applications to the Bin.';
  }
  if (HAS_APP_BLOCKING) return 'Open Settings → Apps → Intention → Uninstall.';
  return 'Remove Intention from your browser’s Extensions settings.';
}

async function finishRemoval() {
  const result = await sendBg({ action: 'completeRemoval' });
  if (result && result.reason === 'unsupported') {
    window.alert(removalDirections());
  }
}

// Opening the link starts a conversation; it never uninstalls on its own.
function applyLeaveDeepLink() {
  if (new URLSearchParams(window.location.search).get('leave') !== '1') return;
  openLeaveConversation();
}

// The list, as a file the user keeps.
//
// An explicit allowlist, never a filtered copy of getConfig(): a field added
// to the config later must not silently end up in a file people email to
// themselves. What is deliberately NOT in here — the API key, the coaching
// entitlement, every stat, every transcript, the coach's observations — is as
// much a part of the format as what is.
const EXPORT_VERSION = 2;
const IMPORTABLE_LIST_KEYS = [
  'aiMode', 'blockedDomains', 'domainLimits', 'blockedApps', 'appLimits', 'appLabels',
  'serviceReasons', 'userContext', 'contextProjects', 'contextReasons',
  'studyProfile', 'plannedEvents', 'autoJudgeYouTube', 'studyPassCapMinutes', 'studyPlayerEnabled',
  'focusPresets', 'coachInstructions', 'coachPersonality', 'leaveDelayMinutes', 'gatePauseSeconds', 'gateLine'
];

function buildExportPayload(state) {
  return {
    v: EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    aiMode: state.aiMode !== false,
    blockedDomains: state.blockedDomains || [],
    domainLimits: state.domainLimits || {},
    blockedApps: state.blockedApps || [],
    appLimits: state.appLimits || {},
    appLabels: state.appLabels || {},
    serviceReasons: state.serviceReasons || {},
    userContext: state.userContext || '',
    contextProjects: state.contextProjects || '',
    contextReasons: state.contextReasons || '',
    studyProfile: sanitizeStudyProfile(state.studyProfile),
    plannedEvents: sanitizePlannedEvents(state.plannedEvents),
    autoJudgeYouTube: state.autoJudgeYouTube === true,
    studyPassCapMinutes: normalizeStudyPassCap(state.studyPassCapMinutes),
    studyPlayerEnabled: state.studyPlayerEnabled !== false,
    focusPresets: sanitizeFocusPresets(state.focusPresets),
    coachInstructions: state.coachInstructions || '',
    coachPersonality: normalizeCoachPersonality(state.coachPersonality),
    leaveDelayMinutes: normalizeLeaveDelay(state.leaveDelayMinutes),
    gatePauseSeconds: normalizeGatePause(state.gatePauseSeconds),
    gateLine: sanitizeGateLine(state.gateLine)
  };
}

function importedListConfig(payload) {
  if (!payload || typeof payload !== 'object' || ![1, EXPORT_VERSION].includes(payload.v)) {
    throw new Error('Choose an Intention list backup made by a supported version of the app.');
  }
  // A backup is user-provided data, not a trusted config snapshot. Copy only
  // the explicit format fields; API keys, entitlements, activity and any
  // surprise property in a JSON file never cross this boundary.
  const config = {};
  for (const key of IMPORTABLE_LIST_KEYS) {
    if (Object.prototype.hasOwnProperty.call(payload, key)) config[key] = payload[key];
  }
  if (!Array.isArray(config.blockedDomains) || !Array.isArray(config.blockedApps)
    || (config.domainLimits !== undefined && typeof config.domainLimits !== 'object')
    || (config.appLimits !== undefined && typeof config.appLimits !== 'object')) {
    throw new Error('That file does not contain a valid Intention list.');
  }
  return config;
}

async function importBlocklistFile(event) {
  const input = event.target;
  const file = input?.files?.[0];
  if (!file) return;
  try {
    const config = importedListConfig(JSON.parse(await file.text()));
    if (!window.confirm('Restore this list? Tighter rules apply now; any removals or looser limits wait until tomorrow. API keys, credit and activity history stay untouched.')) return;
    const result = await sendBg({ action: 'importBlocklist', config });
    if (result?.error) throw new Error(result.error);
    await renderCurrentView();
    const message = result?.deferredCount > 0
      ? 'Tighter rules restored now. Removals and looser limits are queued for tomorrow.'
      : 'List restored. API keys, credit and history were left on this device.';
    const kept = result?.contextKept
      ? ' What your coach knows about you was left as it is; talk to your coach to change it.' : '';
    setStatus('backup-status', message + kept, 'success');
  } catch (e) {
    setStatus('backup-status', String(e.message || e), 'error');
  } finally {
    // Selecting the same file later must raise another change event.
    input.value = '';
  }
}

// The user's own deletion request (Privacy card, store builds only). It
// removes what lives on the server, plus the coach conversations and the
// coach's notes kept on this device; settings and usage stay until the app is
// removed, and the confirm says which is which so nobody is surprised either
// way.
async function deleteCoachingDataFlow() {
  const btn = document.getElementById('delete-data-btn');
  const ok = window.confirm('Delete your coaching data from the developer’s server?\n\n' +
    'This removes your coaching credit balance, the purchase records linked to it, and any coach messages you reported. ' +
    'Any unused credit is lost and can’t be restored or refunded.\n\n' +
    'Your coach conversations and what your coach has noticed about you, kept on this device, are deleted too. ' +
    'Your blocked sites, apps and usage history stay on this device until you remove Intention.');
  if (!ok) return;
  if (btn) btn.disabled = true;
  setStatus('delete-data-status', 'Deleting…', '');
  // The local transcripts and the coach's notes go first and regardless of
  // the server: they are coaching data too, and an offline device must not
  // keep them just because the request below could not reach the developer.
  // Separate steps, so one failing does not leave the other behind.
  try {
    await sendBg({ action: 'clearChatLogs' });
    renderChatLogs().catch(() => {});
  } catch (e) {
    console.warn('Intention: could not clear local conversations', e);
  }
  try {
    await sendBg({ action: 'clearCoachObservations' });
    renderCoachObservations().catch(() => {});
  } catch (e) {
    console.warn('Intention: could not clear the coach notes', e);
  }
  try {
    const result = await deleteCoachingData(await currentBackendUrl());
    // Cleared locally whatever the server held: the token is revoked either
    // way, and the marker stops the paywall re-asking recovery straight away
    // for a balance that is no longer there.
    await persistEntitlement({ active: false, source: '', recoveryCheckedAt: Date.now() });
    await onAccessChanged(await refreshAccessUI('access-paywall'));
    setStatus('delete-data-status', result?.deleted
      ? 'Done. Your coaching data has been deleted from the developer’s server.'
      : 'Done. The developer’s server held no coaching data for this device.', 'success');
  } catch (e) {
    setStatus('delete-data-status', `Couldn’t delete your data: ${e?.message || e}. Check your connection and try again, or email privacy@maybeitssoftware.co.uk.`, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function downloadTextFile(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked on a turn of the event loop rather than immediately: Safari has
  // not always started the download by the time click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function exportBlocklistFile() {
  const state = await getConfig();
  const payload = buildExportPayload(state);
  const stamp = new Date().toISOString().slice(0, 10);
  downloadTextFile(`intention-list-${stamp}.json`, JSON.stringify(payload, null, 2), 'application/json');
  setStatus('backup-status', 'Saved. Keep it somewhere you’ll find it.', 'success');
}

const USAGE_CSV_COLUMNS = [
  ['Date', 'date'], ['Site or app', 'name'], ['Minutes', 'minutes'], ['Visits', 'visits'],
  ['Of which from the coach', 'coachPasses'], ['Walked away', 'walkedAway'],
  ['Study minutes', 'studyMinutes'], ['Planned leisure minutes', 'leisureMinutes']
];

// An app's label comes from whoever published the app, and a spreadsheet runs
// a cell that opens with one of these as a formula. The leading quote is how
// spreadsheets themselves mark a cell as plain text.
function csvCell(value) {
  let text = String(value == null ? '' : value);
  if (typeof value !== 'number' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function usageCsv(rows, appLabels = {}) {
  const lines = [USAGE_CSV_COLUMNS.map(([heading]) => csvCell(heading))];
  for (const row of rows || []) {
    const named = { ...row, name: appLabels[row.target] || row.target };
    lines.push(USAGE_CSV_COLUMNS.map(([, key]) => csvCell(named[key])));
  }
  return lines.map(cells => cells.join(',')).join('\r\n') + '\r\n';
}

async function exportUsageCsv() {
  const rows = await sendBg({ action: 'getUsageExport' });
  if (!Array.isArray(rows)) {
    setStatus('usage-csv-status', 'Couldn’t read your usage. Please try again.', 'error');
    return;
  }
  const { appLabels = {} } = await getConfig();
  const stamp = new Date().toISOString().slice(0, 10);
  // The byte-order mark is what makes Excel read the file as UTF-8.
  downloadTextFile(`intention-usage-${stamp}.csv`, '\ufeff' + usageCsv(rows, appLabels), 'text/csv;charset=utf-8');
  setStatus('usage-csv-status', 'Saved.', 'success');
}

// ---- iOS Screen Time apps card ----

function iosScreenTimeStatus() {
  return new Promise(resolve => window.intentionScreenTime.status(resolve));
}

// After a declined Screen Time prompt iOS may never ask again, so the way back
// is Settings. Older app builds have no bridge call for it; the guidance text
// spells out the path either way.
function openIOSScreenTimeSettings() {
  if (window.intentionScreenTime.openSettings) window.intentionScreenTime.openSettings(() => {});
}

function wireIOSAppsCard() {
  document.getElementById('apps-card').hidden = false;
  document.getElementById('apps-card-subtitle').textContent =
    'Block distracting apps on this device with Screen Time. Tap "Choose apps to block" to open Screen Time\'s picker; your coach can grant you time here.';
  document.getElementById('ios-apps-controls').hidden = false;

  const openAppBtn = document.getElementById('open-add-app-btn');
  openAppBtn.textContent = 'Choose apps to block';
  openAppBtn.addEventListener('click', () => {
    // Adding apps only ever tightens the rules, so no coach gate here;
    // clearing them goes through the gated "Disable all blocking" flow.
    window.intentionScreenTime.pickApps(() => refreshIOSAppsCard());
  });

  // Only shown after the Screen Time prompt was declined. Nothing here asks
  // for access ahead of iOS: "Choose apps to block" goes straight to the
  // system request when it is needed.
  bindOnce('ios-settings-btn', 'click', openIOSScreenTimeSettings);
  // Coming back from Settings is when that answer may have changed.
  if (!boundOnce.has('ios-apps-card:app-active')) {
    boundOnce.add('ios-apps-card:app-active');
    window.addEventListener('intention-app-active', () => {
      if (!document.getElementById('settings-view').hidden) refreshIOSAppsCard();
    });
  }

  document.getElementById('unlock-card').hidden = false;
  bindOnce('ios-request-time-btn', 'click', () => {
    window.location.href = 'coaching.html?domain=apps&app=1';
  });
  // iOS cannot see someone leave a blocked app, so a pass there only ends
  // early when they say so. Shields first, then the record: if the worker is
  // slow the apps are already blocked, which is the half that matters.
  bindOnce('ios-end-pass-btn', 'click', () => {
    window.intentionScreenTime.endPass(async () => {
      await sendBg({ action: 'endSession', domain: 'apps', reason: 'fulfilled' });
      refreshIOSAppsCard();
    });
  });

  refreshIOSAppsCard();
}

// "You block Instagram and YouTube on the web…" — or '' when none of the
// blocked sites has an app. See appNamesForSites for why iOS needs asking.
function iosAppReminderText(domains) {
  const names = appNamesForSites(domains);
  if (!names.length) return '';
  const list = new Intl.ListFormat('en', { type: 'conjunction' }).format(names);
  const one = names.length === 1;
  return `You block ${list} on the web. iOS doesn't let Intention see which apps are on this iPhone, ` +
    `so if you have ${one ? 'its app' : 'their apps'}, or install ${one ? 'it' : 'them'} later, ` +
    `choose ${one ? 'it' : 'them'} here too.`;
}

async function refreshIOSAppsCard() {
  const reminderEl = document.getElementById('ios-apps-reminder');
  const { blockedDomains = [], screenTimeClearPending = false } = await getConfig();
  // "Disable all blocking" was approved, now or as a change that came due:
  // take the Screen Time selection with it, or the apps stay shielded.
  if (screenTimeClearPending && window.intentionScreenTime.clear) {
    await new Promise(resolve => window.intentionScreenTime.clear(resolve));
    await sendBg({ action: 'saveSettings', config: { screenTimeClearPending: false } });
  }
  reminderEl.textContent = iosAppReminderText(blockedDomains);
  reminderEl.hidden = !reminderEl.textContent;

  const statusEl = document.getElementById('ios-apps-status');
  const settingsBtn = document.getElementById('ios-settings-btn');
  const unlockStatusEl = document.getElementById('unlock-status');
  const requestBtn = document.getElementById('ios-request-time-btn');
  const endPassBtn = document.getElementById('ios-end-pass-btn');
  const st = await iosScreenTimeStatus();
  endPassBtn.hidden = !(st && st.authorized && st.selectionCount && st.passEndsAt);

  if (!st || !st.available) {
    statusEl.textContent = 'App blocking needs iOS 16 or later.';
    settingsBtn.hidden = true;
    unlockStatusEl.textContent = 'App blocking needs iOS 16 or later.';
    requestBtn.hidden = true;
    return;
  }
  if (!st.authorized) {
    statusEl.textContent = iosAuthGuidance(st);
    settingsBtn.hidden = st.authorizationStatus !== 'denied';
    unlockStatusEl.textContent = 'App blocking needs Screen Time access. Choose apps under Intentions first.';
    requestBtn.hidden = true;
    return;
  }
  settingsBtn.hidden = true;
  const n = st.selectionCount || 0;
  if (n === 0) {
    statusEl.textContent = 'No apps blocked yet.';
    unlockStatusEl.textContent = 'No apps blocked yet. Choose some under Intentions first.';
    requestBtn.hidden = true;
  } else {
    const passNote = st.passEndsAt
      ? ` A pass is active until ${new Date(st.passEndsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
      : '';
    statusEl.textContent = `${n} app${n === 1 ? '' : 's or categories'} blocked.${passNote}`;
    unlockStatusEl.textContent = `${n} app${n === 1 ? '' : 's or categories'} blocked.${passNote}`;
    // Not while a pass runs: there is nothing to ask for, and closing the
    // gate from here would end the pass in the worker with the apps still
    // unshielded. "I'm finished" is the way out of a live pass.
    requestBtn.hidden = !!st.passEndsAt;
  }
  renderIOSAppsIntention(n > 0);
}

// The one allowance every Screen Time app shares (IOS_APPS_TARGET): iOS never
// says which app is which, so there is one budget for the lot of them.
async function renderIOSAppsIntention(show) {
  const wrap = document.getElementById('ios-apps-intention');
  wrap.hidden = !show;
  wrap.textContent = '';
  if (!show) return;
  const config = await getConfig();
  wrap.appendChild(buildSavedIntentionField({
    target: IOS_APPS_TARGET,
    label: 'your blocked apps',
    limitInfo: limitEntryFor(IOS_APPS_TARGET, config),
    kind: ROW_KINDS.app,
    rerender: () => renderIOSAppsIntention(true)
  }));
}

// Adding tightens the rules, so it's applied immediately: during setup that
// means the local setup accumulator, otherwise it saves straight to the
// background config.
// Returns false when the domain was already on the list, so the caller can say
// so — silently doing nothing reads as the Add button being broken.
async function addDomainToBlocklist(domain) {
  if (!document.getElementById('setup-view').hidden) {
    if (setupBlockedDomains.includes(domain)) return false;
    setupBlockedDomains.push(domain);
    setupDomainLimits[domain] = { ...NEW_TARGET_INTENTION };
    renderSetupDomains();
    return true;
  }
  const state = await getConfig();
  const domains = state.blockedDomains || [];
  const limits = state.domainLimits || {};
  if (domains.includes(domain)) return false;
  domains.push(domain);
  limits[domain] = { ...NEW_TARGET_INTENTION };
  await sendBg({ action: 'saveSettings', config: { blockedDomains: domains, domainLimits: limits } });
  renderDomains(domains, limits, state.serviceReasons || {});
  renderPlannedEventsCard({ ...state, blockedDomains: domains, domainLimits: limits });
  refreshAndroidAppReminder();
  return true;
}

// Normalisation only ever stripped a scheme, a www. and a path, so anything at
// all survived as a "domain" — "asdf" was accepted and then quietly never
// matched a page for the rest of the install. A hostname needs at least one dot
// and a plausible TLD to be worth adding.
function isBlockableDomain(domain) {
  return /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(domain);
}

function normalizeDomainInput(raw) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .split('?')[0]
    .split('#')[0]
    .replace(/:\d+$/, '');
}

function setAddSiteError(message) {
  const el = document.getElementById('add-site-error');
  if (!el) return;
  el.textContent = message || '';
  el.hidden = !message;
}

// Resolves true when the modal should close.
async function addDomain() {
  const input = document.getElementById('domain-input');
  const raw = input.value.trim();
  if (!raw) {
    setAddSiteError('Type a website address first.');
    return false;
  }

  const domain = normalizeDomainInput(raw);
  if (!isBlockableDomain(domain)) {
    setAddSiteError(`"${raw}" doesn't look like a website address. Try something like twitter.com.`);
    return false;
  }

  const added = await addDomainToBlocklist(domain);
  if (!added) {
    setAddSiteError(`${domain} is already on your list.`);
    return false;
  }
  setAddSiteError('');
  input.value = '';
  return true;
}

// Loosening a rule — removing a block, more opens or longer ones, blocking
// less of a site, turning everything off, shortening the cool-off — never
// applies on the spot. The user chooses between having it tomorrow, for free,
// and asking the coach for it now. Leaving is the one exception: it is always
// the leaving conversation, with its exit button live throughout.
//
// `isApp`/`appLabel` only say what the target IS, so the coach can call it "the
// Instagram app" rather than reciting a package name.
async function requestLoosening({ isApp, appLabel, changeType, domain, newValue, currentValue, title, subtitle, onApproved }) {
  const modal = document.getElementById('loosen-modal');
  const later = document.getElementById('loosen-later-btn');
  const now = document.getElementById('loosen-now-btn');
  const cancel = document.getElementById('loosen-cancel-btn');
  const close = () => { modal.hidden = true; };

  if (changeType === 'uninstall') {
    if (currentAiMode) {
      openGateModal({ changeType, domain, isApp, appLabel, currentValue, newValue, title, subtitle, onApproved });
      return;
    }
    document.getElementById('loosen-title').textContent = 'Remove Intention';
    document.getElementById('loosen-subtitle').textContent = '';
    document.getElementById('loosen-when').textContent = 'Removing Intention stops all blocking.';
    later.textContent = 'Remove Intention';
    now.hidden = true;
    cancel.hidden = false;
    later.onclick = async () => {
      close();
      await sendBg({ action: 'beginLeave', reason: 'anyway' });
      await finishRemoval();
    };
    cancel.onclick = async () => {
      close();
      await sendBg({ action: 'beginLeave', reason: 'declined' });
    };
    modal.hidden = false;
    later.focus();
    return;
  }

  document.getElementById('loosen-title').textContent = title;
  document.getElementById('loosen-subtitle').textContent = subtitle || '';
  document.getElementById('loosen-when').textContent = changeType === 'decrease_leave_delay'
    ? 'Starts after your current wait ends.'
    : 'Starts tomorrow.';
  later.textContent = changeType === 'decrease_leave_delay' ? 'Save for later' : 'Save for tomorrow';
  now.hidden = !currentAiMode;
  cancel.hidden = false;
  later.onclick = async () => {
    later.disabled = true;
    now.disabled = true;
    cancel.disabled = true;
    try {
      const result = await sendBg({ action: 'applySettingChange', changeType, domain, newValue });
      if (!result || result.error || !result.scheduled) {
        document.getElementById('loosen-when').textContent = result?.error || 'Could not save this change. Try again.';
        return;
      }
      const state = await getConfig();
      await onApproved?.();
      renderPendingChanges(state);
      document.getElementById('loosen-title').textContent = changeType === 'decrease_leave_delay'
        ? 'Saved for later' : 'Saved for tomorrow';
      document.getElementById('loosen-subtitle').textContent = describePendingChange(result.pending, state.appLabels || {});
      document.getElementById('loosen-when').textContent = `Starts ${formatPendingWhen(result.pending.effectiveAt)}. Your current rules stay in place until then.`;
      later.textContent = 'Done';
      later.onclick = close;
      now.hidden = true;
      cancel.hidden = true;
    } catch (e) {
      console.warn('Intention: could not save scheduled change', e);
      document.getElementById('loosen-when').textContent = 'Could not save this change. Try again.';
    } finally {
      later.disabled = false;
      now.disabled = false;
      cancel.disabled = false;
    }
  };
  now.onclick = () => {
    if (!currentAiMode) return;
    close();
    openGateModal({ changeType, domain, isApp, appLabel, currentValue, newValue, title, subtitle, onApproved });
  };
  cancel.onclick = close;
  modal.hidden = false;
  later.focus();
}

// How long a visit can be before the gate asks what it is for. Asking sooner
// is a tightening and saves at once; asking later is a loosening and goes the
// way every other one does. The stepper keeps showing the rule in force until
// it is repainted, so a loosening saved for tomorrow does not look applied.
function renderReasonFreeMinutes(state) {
  const host = document.getElementById('reason-free-control');
  if (!host || !state) return;
  const current = normalizeReasonFreeMinutes(state.reasonFreeMinutes);
  const repaint = async () => renderReasonFreeMinutes(await getConfig());
  host.textContent = '';
  host.appendChild(buildIntentionStepper({
    value: current, min: 0, max: MAX_REASON_FREE_MINUTES,
    label: 'Minutes before a reason is needed', unit: 'min without a reason',
    onChange: async (next) => {
      if (next < current) {
        await sendBg({ action: 'saveSettings', config: { reasonFreeMinutes: next } });
        return repaint();
      }
      requestLoosening({
        changeType: 'increase_reason_free_minutes',
        domain: null,
        currentValue: current,
        newValue: next,
        title: `Open visits up to ${next} min without a reason?`,
        subtitle: 'Longer visits with nothing said about why is a loosening.',
        onApproved: repaint
      });
    }
  }));
}

// The wait and the user's own line, both shown by every gate.
function renderGateCard(state) {
  const select = document.getElementById('gate-pause-select');
  const line = document.getElementById('gate-line-input');
  if (!select || !line || !state) return;
  const current = normalizeGatePause(state.gatePauseSeconds);
  const options = GATE_PAUSE_CHOICES.map(seconds => [String(seconds), seconds ? `${seconds} seconds` : 'No wait']);
  const handleChange = async (rawNext) => {
    const next = normalizeGatePause(rawNext);
    const repaint = async () => renderGateCard(await getConfig());
    if (next > current) {
      await sendBg({ action: 'saveSettings', config: { gatePauseSeconds: next } });
      await repaint();
      return;
    }
    select.value = String(current);
    requestLoosening({
      changeType: 'shorten_gate_pause',
      domain: null,
      currentValue: current,
      newValue: next,
      title: next ? `Shorten the wait to ${next} seconds?` : 'Take away the wait?',
      subtitle: `Currently ${current} seconds.`,
      onApproved: repaint
    });
  };
  if (typeof select.setOptions === 'function') {
    select.setOptions(options, String(current));
    select.setOnChange(handleChange);
  } else {
    createCustomSelect(select, {
      options,
      value: String(current),
      ariaLabel: 'Wait before opening',
      onChange: handleChange
    });
  }
  if (document.activeElement !== line) line.value = state.gateLine || '';
  line.onchange = async () => {
    line.value = sanitizeGateLine(line.value);
    await sendBg({ action: 'saveSettings', config: { gateLine: line.value } });
    setStatus('gate-status', 'Saved.', 'success');
  };
}

// What is waiting for tomorrow, and a way to take it back. Taking one back is
// a tightening, so it is free and immediate.
function renderPendingChanges(state) {
  renderPendingList(state, 'pending-card', 'pending-list');
  renderPendingList(state, 'intentions-pending-card', 'intentions-pending-list');
}

function renderPendingList(state, cardId, listId) {
  const card = document.getElementById(cardId);
  const list = document.getElementById(listId);
  if (!card || !list) return;
  const pending = (state && state.pendingChanges) || [];
  list.textContent = '';
  card.hidden = pending.length === 0;
  const labels = (state && state.appLabels) || {};
  for (const p of pending) {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.className = 'pending-text';
    text.textContent = describePendingChange(p, labels);
    const when = document.createElement('span');
    when.className = 'micro-label pending-when';
    when.textContent = formatPendingWhen(p.effectiveAt);
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.className = 'secondary pending-undo';
    undo.textContent = 'Cancel';
    undo.addEventListener('click', async () => {
      await sendBg({ action: 'cancelPendingChange', changeType: p.changeType, domain: p.domain });
      renderPendingChanges(await getConfig());
    });
    li.append(text, when, undo);
    list.appendChild(li);
  }
}

// A loosening another device asked for, waiting here like one of our own.
function describeSyncChange(change, labels = {}) {
  const key = (change && change.key) || '';
  if (key.startsWith('set:')) {
    const value = change.to;
    switch (key.slice(4)) {
      case 'leaveDelayMinutes': return value ? `Wait ${formatLeaveDelay(value)} before leaving` : 'No wait before leaving';
      case 'reasonFreeMinutes': return `Reasons for visits over ${value} min`;
      case 'gatePauseSeconds': return value ? `Wait ${value} seconds at the gate` : 'No wait at the gate';
      case 'studyPassCapMinutes': return `Study passes up to ${value} min`;
      case 'studyPlayerEnabled': return 'Turn on Watch with Intention';
      default: return 'Change a setting';
    }
  }
  const unit = change && change.remove ? key : key.slice(0, key.lastIndexOf('|'));
  const target = unit.replace(/^(site:|app:android:|app:ios:)/, '');
  const name = labels[target] || (target === IOS_APPS_TARGET ? 'Blocked apps' : target);
  if (change.remove) return `Stop blocking ${name}`;
  switch (key.slice(key.lastIndexOf('|') + 1)) {
    case 'intention': return `${name}: ${describeIntention(resolveIntention(change.to))}`;
    case 'schedule': return `${name}: schedule (${describeSchedule(change.to)})`;
    case 'longer': return `${name}: longer allowance (${describeLongerAllowance(change.to)})`;
    case 'parts': return `Block less of ${name}`;
    case 'noPasses': return `Allow passes on ${name}`;
    case 'hideTab': return `Show the tab in ${name}`;
    case 'hideUi': return `Show more of ${name}`;
    case 'grayscale': return `${name}: ${describeGrayscale(change.to)}`;
    default: return `Always allow more on ${name}`;
  }
}

function describePendingChange(p, labels) {
  const name = (p.domain && labels[p.domain]) ||
    (p.domain === IOS_APPS_TARGET ? 'Blocked apps' : p.domain) || '';
  switch (p.changeType) {
    case 'sync_loosen': return `${describeSyncChange(p.newValue, labels)}, from another device`;
    case 'remove':
    case 'remove_app': return `Stop blocking ${name}`;
    case 'increase_limit':
    case 'increase_app_limit': return `${name}: ${describeIntention(resolveIntention(p.newValue))}`;
    case 'loosen_longer_allowance':
    case 'loosen_app_longer_allowance': return `${name}: longer allowance (${describeLongerAllowance(p.newValue)})`;
    case 'loosen_schedule':
    case 'loosen_app_schedule': return `${name}: schedule (${describeSchedule(p.newValue)})`;
    case 'narrow_block_scope':
    case 'narrow_app_block_scope': return `Block less of ${name}`;
    case 'allow_accounts': {
      const handles = (Array.isArray(p.newValue) ? p.newValue : []).map(h => `@${h}`);
      return `Always allow ${handles.join(', ') || 'an account'} on ${name}`;
    }
    case 'allow_channel_ids': {
      const ids = Array.isArray(p.newValue) ? p.newValue : [];
      return `Always allow ${ids.join(', ') || 'a channel'} on ${name}`;
    }
    case 'allow_playlists': {
      const pls = Array.isArray(p.newValue) ? p.newValue : [];
      const names = pls.map(pl => (pl && (pl.title || pl.id)) || '').filter(Boolean);
      return `Always allow playlist${names.length === 1 ? '' : 's'} ${names.join(', ') || ''} on ${name}`;
    }
    case 'allow_reddit': {
      const value = p.newValue || {};
      return `Reddit: ${describeRedditAllowForHuman(value)}`;
    }
    case 'allow_passes': return `${name} can be opened again`;
    case 'loosen_grayscale': return `${name}: ${describeGrayscale(p.newValue)}`;
    case 'loosen_hide_ui': return `${name}: ${describeHideUiForHuman(p.newValue, name, p.domain)}`;
    case 'loosen_app_tab_cover': {
      const cover = tabCoverForApp(p.domain);
      return `${name}: show ${cover ? cover.tabName : 'hidden tab'}`;
    }
    case 'disable_all': return 'Clear all blocking rules';
    case 'decrease_leave_delay': return `Cool-off: ${formatLeaveDelay(p.newValue) || 'none'}`;
    case 'shorten_gate_pause': return normalizeGatePause(p.newValue)
      ? `Wait ${normalizeGatePause(p.newValue)} seconds at the gate` : 'No wait at the gate';
    case 'increase_reason_free_minutes': return `Visits up to ${normalizeReasonFreeMinutes(p.newValue)} min open without a reason`;
    case 'loosen_study_profile': return `Study profile: ${describeStudyProfileForHuman(p.newValue)}`;
    case 'enable_auto_judge_youtube': return 'Turn on automatic YouTube checking';
    case 'enable_study_player': return 'Turn Watch with Intention back on';
    case 'increase_study_pass_cap': return `Maximum study pass length: ${normalizeStudyPassCap(p.newValue)} min`;
    default: return 'A change to your rules';
  }
}

function formatPendingWhen(effectiveAt) {
  const at = new Date(Number(effectiveAt) || 0);
  const tomorrow = new Date(nextDayStart());
  if (at.getTime() === tomorrow.getTime()) return 'tomorrow at ' + at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return at.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' +
    at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// ---- Today ----------------------------------------------------------------
//
// One summary read feeds the streak, the week and the per-target rows, so the
// three can never disagree about a number. Everything user-supplied (domains,
// app labels) goes in as textContent.

async function refreshToday(state) {
  let summary = null;
  try { summary = await sendBg({ action: 'getStatsSummary' }); } catch (e) { summary = null; }
  const config = state || await getConfig();
  renderStreak(summary);
  renderWeek(summary, config);
  renderTodayTargets(summary, config);
}

// Apps can't rely on visibilitychange for an app switch, so the hosts fire
// intention-app-active; a desktop browser tab gets the ordinary event. Either
// way, coming back is when Safari may have pushed new minutes.
let todayRefreshAt = 0;
function wireTodayRefresh() {
  const again = async () => {
    if (document.getElementById('settings-view').hidden) return;
    if (Date.now() - todayRefreshAt < 5000) return;
    todayRefreshAt = Date.now();
    const state = await getConfig();
    refreshToday(state);
    renderPendingChanges(state);
    renderPlannedEventsCard(state);
    renderFocusCard(state);
    renderStudyProfileCard(state);
    renderAutoJudgeCard(state);
    refreshUsageLog(state);
    refreshSideNote();
  };
  window.addEventListener('intention-app-active', again);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') again();
  });
}

function shortDay(key, style = 'short') {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: style });
}

function renderStreak(summary) {
  const el = document.getElementById('streak-line');
  if (!el) return;
  const streak = summary && summary.streak;
  if (!streak) { el.hidden = true; return; }
  const days = Number(streak.days) || 0;
  document.getElementById('streak-value').textContent = String(days);
  document.getElementById('streak-unit').textContent = days === 1 ? 'day kept' : 'days kept';

  const tag = document.getElementById('streak-today');
  tag.className = `status-tag ${streak.todayKept ? 'ok' : 'warn'}`;
  tag.textContent = streak.todayKept ? 'Today kept so far' : 'Today needed more';

  const list = document.getElementById('streak-days');
  list.textContent = '';
  const week = (summary.week || []);
  week.forEach((day, i) => {
    const li = document.createElement('li');
    const isToday = i === week.length - 1;
    const state = !day.counted ? 'uncounted' : (day.kept ? 'kept' : 'missed');
    li.className = `${state}${isToday ? ' today' : ''}`;
    const mark = document.createElement('span');
    mark.className = 'day-mark';
    const label = document.createElement('span');
    label.textContent = shortDay(day.date, 'narrow');
    li.setAttribute('aria-label', `${shortDay(day.date, 'long')}: ${
      state === 'uncounted' ? 'before you started' : state === 'kept' ? (isToday ? 'kept so far' : 'kept') : 'needed more than intended'}`);
    li.append(mark, label);
    list.appendChild(li);
  });

  const missed = week.filter(d => d.counted && !d.kept);
  const graceEl = document.getElementById('streak-grace');
  if (streak.graceLeft > 0) {
    graceEl.textContent = '';
    graceEl.hidden = true;
  } else {
    const last = missed[missed.length - 1];
    const when = last ? shortDay(last.date, 'long') : 'this week';
    graceEl.textContent = `Grace used on ${when}.`;
    graceEl.hidden = false;
  }
  el.hidden = false;
}

// Every blocked target the page can put a number against: websites
// everywhere, and packages on Android. iOS app time is one opaque total from
// Screen Time, so it appears in Recent days rather than here.
function todayTargets(config) {
  const labels = config.appLabels || {};
  const targets = (config.blockedDomains || []).map(t => ({ id: t, label: t, kind: 'Website' }));
  if (HAS_APP_BLOCKING) {
    for (const pkg of (config.blockedApps || [])) targets.push({ id: pkg, label: labels[pkg] || pkg, kind: 'App' });
  }
  return targets.map(t => {
    const entry = limitEntryFor(t.id, config);
    return { ...t, entry, intention: intentionInForce(entry) };
  });
}

const dismissedStepDownTargets = new Set();

async function quickTightenFromToday(targetId, isApp, next) {
  const state = await getConfig();
  const persistKey = isApp ? 'appLimits' : 'domainLimits';
  const currentLimits = state[persistKey] || {};
  const before = currentLimits[targetId] || limitEntryFor(targetId, state);
  if (isLoosening(before, next)) return;
  currentLimits[targetId] = { ...(currentLimits[targetId] || {}), ...next };
  await sendBg({ action: 'saveSettings', config: { [persistKey]: currentLimits } });
  const fresh = await getConfig();
  const summary = await sendBg({ action: 'getStatsSummary' });
  renderTodayTargets(summary, fresh);
  renderWeek(summary, fresh);
  renderDomains(fresh.blockedDomains || [], fresh.domainLimits || {}, fresh.serviceReasons || {});
  if (HAS_APP_BLOCKING) {
    renderApps(fresh.blockedApps || [], fresh.appLimits || {}, fresh.appLabels || {}, fresh.serviceReasons || {});
  }
}

function intendedMinutesPerDay(targets) {
  return targets.reduce((sum, t) => sum + (t.intention.mode === 'dailyTime'
    ? t.intention.dailyMinutes
    : t.intention.opens * t.intention.minutesEach), 0);
}

function renderWeek(summary, config) {
  const figures = document.getElementById('week-figures');
  const chart = document.getElementById('week-chart');
  if (!figures || !chart) return;
  const week = (summary && summary.week) || [];
  const counted = week.filter(d => d.counted);
  const total = counted.reduce((sum, d) => sum + d.minutes, 0);
  const average = counted.length ? Math.round(total / counted.length) : 0;
  const intended = intendedMinutesPerDay(todayTargets(config));

  const items = [
    ['Today', `${(summary && summary.minutesToday) || 0} min`],
    ['Daily average', `${average} min`],
    ['Intended per day', intended ? `${intended} min` : 'none']
  ];
  const studyToday = Number(summary && summary.worthwhileMinutesToday) || 0;
  const studyWeek = Number(summary && summary.worthwhileMinutesWeek) || 0;
  if (studyToday > 0 || studyWeek > 0) {
    items.push(['Study (not counted)', studyWeek > studyToday ? `${studyToday}m today · ${studyWeek}m wk` : `${studyToday} min`]);
  }
  const leisureToday = Number(summary && summary.leisureMinutesToday) || 0;
  const leisureWeek = Number(summary && summary.leisureMinutesWeek) || 0;
  if (leisureToday > 0 || leisureWeek > 0) {
    items.push(['Planned leisure', leisureWeek > leisureToday ? `${leisureToday}m today · ${leisureWeek}m wk` : `${leisureToday} min`]);
  }

  figures.textContent = '';
  for (const [label, value] of items) {
    const item = document.createElement('div');
    const dt = document.createElement('dt');
    dt.className = 'micro-label';
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    item.append(dt, dd);
    figures.appendChild(item);
  }
  drawWeekChart(chart, week, intended);
}

// Bars, not a line: seven separate days, each its own amount. The dashed rule
// is the day's intended total — every open of every target used in full — so
// a bar above it is a day that went past what was meant.
function drawWeekChart(chart, week, intended) {
  const NS = 'http://www.w3.org/2000/svg';
  const node = (name, attrs, text) => {
    const n = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    if (text != null) n.textContent = text;
    return n;
  };
  chart.textContent = '';
  if (!week.length) return;
  const W = Math.max(260, Math.round(chart.clientWidth || 520));
  const H = 150;
  const pad = { l: 34, r: 6, t: 14, b: 22 };
  const peak = Math.max(10, intended, ...week.map(d => d.minutes));
  const step = [10, 15, 30, 60, 120, 180, 240].find(s => peak / s <= 3) || Math.ceil(peak / 3 / 60) * 60;
  const max = step * Math.ceil(peak / step);
  const y = v => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const band = (W - pad.l - pad.r) / week.length;
  const barW = Math.min(28, band * 0.55);

  const svg = node('svg', {
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': 'Minutes per day, last seven days: ' +
      week.map(d => `${shortDay(d.date, 'long')} ${d.minutes}`).join(', ') +
      (intended ? `. Intended: ${intended} a day.` : '')
  });
  for (let v = 0; v <= max; v += step) {
    svg.appendChild(node('line', { class: v === 0 ? 'base-line' : 'grid-line', x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }));
    svg.appendChild(node('text', { class: 'tick', x: pad.l - 8, y: y(v) + 3, 'text-anchor': 'end' }, v));
  }
  if (intended > 0) {
    svg.appendChild(node('line', { class: 'intent-line', x1: pad.l, x2: W - pad.r, y1: y(intended), y2: y(intended) }));
    svg.appendChild(node('text', { class: 'tick', x: W - pad.r, y: y(intended) - 5, 'text-anchor': 'end' }, `intended ${intended}`));
  }

  const tip = document.createElement('div');
  tip.className = 'chart-tip';
  tip.hidden = true;
  week.forEach((day, i) => {
    const isToday = i === week.length - 1;
    const cx = pad.l + band * i + band / 2;
    const top = y(day.minutes);
    const base = y(0);
    const r = Math.min(4, barW / 2, base - top);
    const x0 = cx - barW / 2;
    const x1 = cx + barW / 2;
    const hit = node('rect', { class: 'hit', x: pad.l + band * i, y: pad.t, width: band, height: H - pad.t - pad.b });
    svg.appendChild(hit);
    let bar = null;
    if (day.minutes > 0) {
      bar = node('path', {
        class: `bar${isToday ? ' is-today' : ''}`,
        d: `M${x0},${base} V${top + r} Q${x0},${top} ${x0 + r},${top} H${x1 - r} Q${x1},${top} ${x1},${top + r} V${base} Z`
      });
      svg.appendChild(bar);
    }
    if (isToday && day.minutes > 0) {
      svg.appendChild(node('text', { class: 'tick tick-strong', x: cx, y: top - 5, 'text-anchor': 'middle' }, day.minutes));
    }
    svg.appendChild(node('text', { class: 'tick', x: cx, y: H - 6, 'text-anchor': 'middle' }, shortDay(day.date, 'narrow')));
    hit.addEventListener('mouseenter', () => {
      bar?.classList.add('is-hover');
      tip.textContent = `${isToday ? 'Today' : shortDay(day.date, 'long')} · ${day.minutes} min`;
      tip.style.left = `${(cx / W) * 100}%`;
      tip.style.top = `${(top / H) * chart.clientHeight - 6}px`;
      tip.hidden = false;
    });
    hit.addEventListener('mouseleave', () => {
      bar?.classList.remove('is-hover');
      tip.hidden = true;
    });
  });
  chart.append(svg, tip);

  // Redrawn to the card's real width, once, when that width changes — the
  // viewBox is in pixels so the ticks stay 10px at every size.
  if (!chart._observed && typeof ResizeObserver === 'function') {
    chart._observed = true;
    chart._width = chart.clientWidth;
    new ResizeObserver(() => {
      if (chart.clientWidth === chart._width) return;
      chart._width = chart.clientWidth;
      if (chart._args) drawWeekChart(chart, ...chart._args);
    }).observe(chart);
  }
  chart._args = [week, intended];
}

function renderTodayTargets(summary, config) {
  const list = document.getElementById('today-targets');
  const quiet = document.getElementById('today-quiet');
  if (!list || !quiet) return;
  const perTarget = (summary && summary.perTargetToday) || {};
  const targets = todayTargets(config);
  list.textContent = '';

  if (!targets.length) {
    quiet.hidden = false;
    quiet.textContent = 'Nothing on your list yet. Add a website under Intentions.';
    return;
  }

  const withStats = targets.map(t => {
    const stat = perTarget[t.id] || {};
    const minutes = Number(stat.minutes) || 0;
    const negotiated = Number(stat.negotiated) || 0;
    const worthwhileMinutes = Number(stat.worthwhileMinutes) || 0;
    const leisureMinutes = Number(stat.leisureMinutes) || 0;
    const opensUsed = Math.min(t.intention.opens, Math.max(0, (Number(stat.grants) || 0) - negotiated));
    return { ...t, minutes, negotiated, opensUsed, worthwhileMinutes, leisureMinutes };
  });
  const active = withStats.filter(t => t.minutes > 0 || t.opensUsed > 0 || t.negotiated > 0 || t.worthwhileMinutes > 0 || t.leisureMinutes > 0)
    .sort((a, b) => (b.minutes - a.minutes) || ((b.worthwhileMinutes + b.leisureMinutes) - (a.worthwhileMinutes + a.leisureMinutes)));
  const idle = withStats.filter(t => !active.includes(t));

  for (const t of active) {
    const { opens, minutesEach, mode, dailyMinutes } = t.intention;
    const allowed = mode === 'dailyTime' ? dailyMinutes : opens * minutesEach;
    const ratio = allowed > 0 ? t.minutes / allowed : (t.minutes > 0 ? 1 : 0);
    let tone = 'ok', tagText = 'On track';
    if (t.negotiated > 0) { tone = 'bad'; tagText = `${t.negotiated} past intention`; }
    else if (mode !== 'dailyTime' && opens === 0) { tone = 'info'; tagText = 'Blocked'; }
    else if (ratio >= 1 || (mode !== 'dailyTime' && t.opensUsed >= opens)) { tone = 'warn'; tagText = 'Used up'; }
    else if (ratio >= 0.8) { tone = 'warn'; tagText = 'Nearly used'; }

    const li = document.createElement('li');
    li.className = 'today-target';

    const name = document.createElement('div');
    name.className = 'today-target-name';
    const strong = document.createElement('strong');
    strong.textContent = t.label;
    name.append(usageMark({ domain: t.id, label: t.label }), strong);

    const meter = document.createElement('div');
    meter.className = 'today-meter';
    meter.setAttribute('role', 'img');
    meter.setAttribute('aria-label', allowed ? `${t.minutes} of ${allowed} minutes` : `${t.minutes} minutes`);
    const fill = document.createElement('span');
    fill.className = tone === 'info' ? 'ok' : tone;
    fill.style.width = `${Math.min(100, Math.round(ratio * 100))}%`;
    meter.appendChild(fill);

    const fig = document.createElement('div');
    fig.className = 'today-target-fig';
    const figValue = document.createElement('strong');
    figValue.textContent = String(t.minutes);
    fig.append(figValue, document.createTextNode(allowed ? ` / ${allowed} min` : ' min'));

    const foot = document.createElement('div');
    foot.className = 'today-target-foot';
    if (mode === 'dailyTime') {
      const budget = document.createElement('span');
      budget.textContent = `${Math.max(0, allowed - t.minutes)} min left`;
      foot.appendChild(budget);
    } else if (opens > 0) {
      const dots = document.createElement('span');
      dots.className = 'opens-dots';
      dots.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < opens; i++) {
        const dot = document.createElement('i');
        if (i < t.opensUsed) dot.className = 'used';
        dots.appendChild(dot);
      }
      const opensText = document.createElement('span');
      opensText.textContent = `${t.opensUsed} of ${opens} × ${minutesEach} min`;
      foot.append(dots, opensText);
    } else {
      const blocked = document.createElement('span');
      blocked.textContent = 'Blocked';
      foot.appendChild(blocked);
    }
    if (tagText !== 'On track' && tagText !== 'Blocked') {
      const tag = document.createElement('span');
      tag.className = `status-tag ${tone}`;
      tag.textContent = tagText;
      foot.appendChild(tag);
    }

    if (t.worthwhileMinutes > 0 || t.leisureMinutes > 0) {
      const extraBits = [];
      if (t.worthwhileMinutes > 0) extraBits.push(`${t.worthwhileMinutes} min study`);
      if (t.leisureMinutes > 0) extraBits.push(`${t.leisureMinutes} min planned`);
      const extraNote = document.createElement('span');
      extraNote.className = 'today-nonwaste-note';
      extraNote.textContent = extraBits.join(', ');
      foot.appendChild(extraNote);
    }

    li.append(name, meter, fig, foot);
    list.appendChild(li);
  }

  quiet.hidden = !idle.length;
  if (idle.length) {
    const names = idle.map(t => t.label);
    const shown = names.slice(0, 6).join(', ') + (names.length > 6 ? ` and ${names.length - 6} more` : '');
    quiet.textContent = active.length
      ? `Unused today: ${shown}`
      : `No time used today: ${shown}`;
  }

  const nudgeWrap = document.getElementById('today-stepdown-nudges');
  if (nudgeWrap && typeof stepDownSuggestion === 'function') {
    nudgeWrap.replaceChildren();
    const completedDays = Number(summary && summary.completedDaysCount) || 0;
    const perTargetWeek = (summary && summary.perTargetWeekMinutes) || {};
    const nudges = [];
    if (completedDays >= 5) {
      for (const t of targets) {
        if (dismissedStepDownTargets.has(t.id)) continue;
        const series = perTargetWeek[t.id] || Array(completedDays).fill(0);
        const suggestion = !neverOpens(t.entry) && stepDownSuggestion(t.entry, series);
        if (suggestion) nudges.push({ target: t, suggestion });
      }
    }
    nudgeWrap.hidden = !nudges.length;
    for (const { target: t, suggestion } of nudges.slice(0, 2)) {
      const box = document.createElement('div');
      box.className = 'stepdown-nudge';
      const copy = document.createElement('p');
      copy.className = 'stepdown-nudge-text';
      copy.textContent = suggestion.maxUsed === 0
        ? `${t.label} unused for ${suggestion.days} days.`
        : `${t.label} stayed under ${suggestion.maxUsed} min.`;
      const actions = document.createElement('div');
      actions.className = 'stepdown-nudge-actions';
      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'secondary stepdown-apply-btn';
      applyBtn.textContent = `Set to ${suggestion.label}`;
      applyBtn.addEventListener('click', () => {
        applyBtn.disabled = true;
        quickTightenFromToday(t.id, t.kind === 'App', suggestion.next).catch(() => { applyBtn.disabled = false; });
      });
      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'secondary stepdown-dismiss-btn';
      dismissBtn.textContent = 'Dismiss';
      dismissBtn.addEventListener('click', () => {
        dismissedStepDownTargets.add(t.id);
        box.remove();
        if (!nudgeWrap.children.length) nudgeWrap.hidden = true;
      });
      actions.append(applyBtn, dismissBtn);
      box.append(copy, actions);
      nudgeWrap.appendChild(box);
    }
  }
}

// The apps' sidebar footer: whether Safari is actually running the extension.
// On the Mac that is the real switch; on iPhone, a heartbeat within the day.
async function refreshSideNote() {
  const el = document.getElementById('settings-side-note');
  if (!el || !HAS_SAFARI_EXTENSION) return;
  const st = await new Promise(resolve => window.intentionExtension.status(resolve));
  if (!st) { el.hidden = true; return; }
  const seen = Number(st.lastSeenAt) || 0;
  let when = '';
  if (seen) {
    const mins = Math.max(0, Math.round((Date.now() - seen) / 60000));
    when = mins < 1 ? 'just now'
      : mins < 60 ? `${mins} min ago`
      : mins < 60 * 24 ? `${Math.round(mins / 60)} h ago`
      : new Date(seen).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }
  el.textContent = st.active
    ? `Safari extension on.${when ? ` Last heard from Safari ${when}.` : ''}`
    : 'Safari extension off, so websites aren’t being blocked.';
  el.classList.toggle('is-off', !st.active);
  el.hidden = false;
}

function removeDomain(d) {
  requestLoosening({
    changeType: 'remove',
    domain: d,
    title: `Stop blocking ${d}?`,
    subtitle: `${d} won't be blocked any more.`,
    onApproved: async () => {
      const state = await getConfig();
      renderDomains(state.blockedDomains || [], state.domainLimits || {}, state.serviceReasons || {});
      renderPlannedEventsCard(state);
    }
  });
}

// ---- Blocked apps (settings view, Android only) ----
// Mirrors the domain list above: adding/tightening is free, any loosening
// (removing an app, raising its limit, lengthening its lenient window,
// rewriting what you told the coach it is for) goes through the coach gate.
let settingsBlockedApps = [];

async function addApp(app) {
  if (!document.getElementById('setup-view').hidden) {
    addSetupApp(app);
    return;
  }
  const state = await getConfig();
  const apps = state.blockedApps || [];
  const limits = state.appLimits || {};
  const labels = state.appLabels || {};
  if (!apps.includes(app.packageName)) {
    apps.push(app.packageName);
    limits[app.packageName] = { ...NEW_TARGET_INTENTION };
    labels[app.packageName] = app.label;
    await sendBg({ action: 'saveSettings', config: { blockedApps: apps, appLimits: limits, appLabels: labels } });
    renderApps(apps, limits, labels, state.serviceReasons || {});
    renderPlannedEventsCard({ ...state, blockedApps: apps, appLimits: limits, appLabels: labels });
  }
}

function removeApp(pkg, label) {
  const name = label || pkg;
  requestLoosening({
    isApp: true,
    appLabel: name,
    changeType: 'remove_app',
    domain: pkg,
    title: `Stop blocking ${name}?`,
    subtitle: `${name} won't be blocked any more.`,
    onApproved: async () => {
      const state = await getConfig();
      renderApps(state.blockedApps || [], state.appLimits || {}, state.appLabels || {}, state.serviceReasons || {});
      renderPlannedEventsCard(state);
    }
  });
}

// Android only: the accessibility service is what reads the screen, so the
// browser builds (whose page reading is part of what an extension does) have
// no switch to show. Turning it ON opens the full-screen Accessibility
// disclosure rather than saving directly; the switch reflects the saved value
// once MainActivity dispatches intention:consent.
function wireCoachReadsScreen(state) {
  const card = document.getElementById('screen-read-card');
  const btn = document.getElementById('coach-reads-screen-btn');
  if (!card || !btn) return;
  card.hidden = false;
  btn.setAttribute('aria-checked', String(state.coachReadsScreen === true));
  bindOnce('coach-reads-screen-btn', 'click', async () => {
    const currentlyOn = btn.getAttribute('aria-checked') === 'true';
    if (currentlyOn) {
      btn.setAttribute('aria-checked', 'false');
      await sendBg({ action: 'saveSettings', config: { coachReadsScreen: false } });
      return;
    }
    if (window.intentionApps && typeof window.intentionApps.openAccessibilityDisclosure === 'function') {
      window.intentionApps.openAccessibilityDisclosure();
      return;
    }
    btn.setAttribute('aria-checked', 'true');
    await sendBg({ action: 'saveSettings', config: { coachReadsScreen: true } });
  });
  if (!boundOnce.has('coach-reads-screen-btn:consent')) {
    boundOnce.add('coach-reads-screen-btn:consent');
    window.addEventListener('intention:consent', async () => {
      const fresh = await getConfig();
      if (fresh) btn.setAttribute('aria-checked', String(fresh.coachReadsScreen === true));
    });
  }
}

function wireAndroidNewAppPrompt(state) {
  const row = document.getElementById('android-new-app-prompt-row');
  const toggleBtn = document.getElementById('android-new-app-prompt-btn');
  if (row && toggleBtn) {
    row.hidden = false;
    let enabled = state.promptNewApps !== false;
    toggleBtn.setAttribute('aria-checked', String(enabled));
    bindOnce('android-new-app-prompt-btn', 'click', async () => {
      enabled = !enabled;
      toggleBtn.setAttribute('aria-checked', String(enabled));
      await sendBg({ action: 'saveSettings', config: { promptNewApps: enabled } });
    });
  }

  const params = new URLSearchParams(window.location.search);
  const pkg = (params.get('newApp') || '').trim();
  const label = (params.get('newAppLabel') || pkg).trim();
  const banner = document.getElementById('new-app-prompt-banner');
  if (!banner || !pkg || (state.blockedApps || []).includes(pkg)) return;

  const text = document.getElementById('new-app-prompt-text');
  if (text) text.textContent = `You just installed ${label}. Put it behind an intention?`;
  banner.hidden = false;

  const addBtn = document.getElementById('new-app-prompt-add');
  const dismissBtn = document.getElementById('new-app-prompt-dismiss');
  if (addBtn) {
    addBtn.onclick = async () => {
      addBtn.disabled = true;
      await sendBg({ action: 'addNewAppIntention', packageName: pkg, label });
      banner.hidden = true;
      const fresh = await getConfig();
      renderApps(fresh.blockedApps || [], fresh.appLimits || {}, fresh.appLabels || {}, fresh.serviceReasons || {});
    };
  }
  if (dismissBtn) {
    dismissBtn.onclick = async () => {
      dismissBtn.disabled = true;
      await sendBg({ action: 'dismissNewAppPrompt', packageName: pkg });
      banner.hidden = true;
    };
  }
}

// Android: a blocked site whose app is on the phone but not blocked is a way
// round the site. Installs after setup are linked by the background on their
// own (linkInstalledApps); one that was already here is offered instead.
async function refreshAndroidAppReminder() {
  if (!HAS_APP_BLOCKING) return;
  const text = document.getElementById('android-app-reminder');
  const btn = document.getElementById('android-app-reminder-btn');
  const { blockedDomains = [], blockedApps = [] } = await getConfig();
  const missing = unblockedAppsForSites(blockedDomains, await getInstalledApps(), blockedApps);
  text.hidden = btn.hidden = !missing.length;
  if (!missing.length) return;
  const one = missing.length === 1;
  text.textContent = `${appListPhrase(missing)} ${one ? 'is' : 'are'} blocked on the web, but ` +
    `${one ? 'its app' : 'their apps'} on this phone ${one ? 'isn’t' : 'aren’t'}.`;
  btn.textContent = one ? `Block the ${missing[0].label || 'app'} app too` : 'Block these apps too';
  btn.onclick = async () => {
    btn.disabled = true;
    for (const app of missing) await addApp(app);
    btn.disabled = false;
    refreshAndroidAppReminder();
  };
}

function renderApps(apps, limits = {}, labels = {}, serviceReasons = {}) {
  settingsBlockedApps = apps;
  refreshAndroidAppReminder();
  renderAppRecommendations('apps-recommend-grid', 'apps-recommend-more', apps);
  const list = document.getElementById('app-list');
  list.innerHTML = '';
  if (!apps.length) {
    renderEmptyList(list, 'No apps blocked yet.');
    return;
  }
  const rerender = async () => {
    const state = await getConfig();
    renderApps(state.blockedApps || [], state.appLimits || {}, state.appLabels || {}, state.serviceReasons || {});
    renderPendingChanges(state);
  };
  for (const pkg of apps) {
    const name = labels[pkg] || pkg;
    const limitInfo = limits[pkg] || { ...INTENTION_DEFAULTS };

    const { li, fields } = buildBlockedRow({
      target: pkg,
      label: name,
      onRemove: () => removeApp(pkg, labels[pkg])
    });

    buildRowBody({
      li, fields, target: pkg, label: name, limitInfo,
      kind: ROW_KINDS.app, serviceReasons, rerender
    });
    list.appendChild(li);
  }
}

function formatLogDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((startOfToday - date) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// entries: [{ date: 'YYYY-MM-DD', domain, minutes, label? }], already sorted
// by date desc then minutes desc (see getUsageLog in tracking.js and any
// native app-usage merges added alongside it). One row per day: where the time
// went, and the day's total. The three most recent show; the rest wait behind
// "Show all" so Today stays a glance.
const USAGE_LOG_COLLAPSED_DAYS = 3;
let usageLogExpanded = false;

function formatUsageMinutes(minutes) {
  const rounded = Math.round(minutes || 0);
  if (rounded < 60) return `${rounded} min`;
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
}

function usageMark(entry, appIcons) {
  const mark = document.createElement('span');
  mark.className = 'usage-mark';
  mark.setAttribute('aria-hidden', 'true');
  const appIcon = appIcons && appIcons[entry.domain];
  if (appIcon && /^data:image\//.test(appIcon)) {
    const img = document.createElement('img');
    img.src = appIcon;
    img.alt = '';
    mark.appendChild(img);
    return mark;
  }
  const siteKey = APP_ICON_SITE[entry.domain] || entry.domain;
  const meta = entry.domain === 'ios-apps' ? null : serviceIconFor(siteKey);
  if (meta && meta.icon) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', meta.color || 'currentColor');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', meta.icon);
    svg.appendChild(path);
    mark.appendChild(svg);
  } else {
    mark.textContent = entry.domain === 'ios-apps' ? '▦' : (entry.label || entry.domain).slice(0, 1).toUpperCase();
  }
  return mark;
}

function renderUsageTotals(entries, appIcons) {
  const list = document.getElementById('usage-target-totals');
  const totalEl = document.getElementById('usage-total');
  list.textContent = '';
  const byTarget = new Map();
  for (const entry of entries || []) {
    if (!entry || !Number.isFinite(Number(entry.minutes)) || Number(entry.minutes) <= 0) continue;
    const current = byTarget.get(entry.domain) || { ...entry, minutes: 0 };
    current.minutes += Number(entry.minutes);
    byTarget.set(entry.domain, current);
  }
  const targets = [...byTarget.values()].sort((a, b) => b.minutes - a.minutes || String(a.label || a.domain).localeCompare(String(b.label || b.domain)));
  if (!targets.length) {
    totalEl.hidden = true;
    return;
  }
  const grandTotal = targets.reduce((sum, target) => sum + target.minutes, 0);
  totalEl.textContent = `${formatUsageMinutes(grandTotal)} total in the last 30 days`;
  totalEl.hidden = false;
  for (const target of targets) {
    const li = document.createElement('li');
    li.className = 'usage-target-row';
    const name = document.createElement('span');
    name.className = 'usage-target-name';
    name.append(usageMark(target, appIcons), document.createTextNode(target.label || target.domain));
    const time = document.createElement('span');
    time.className = 'usage-target-time';
    time.textContent = formatUsageMinutes(target.minutes);
    li.append(name, time);
    list.appendChild(li);
  }
}

function renderUsageLog(entries, appIcons) {
  const list = document.getElementById('usage-log-list');
  const more = document.getElementById('usage-log-more');
  list.textContent = '';
  renderUsageTotals(entries, appIcons);
  // Browsers only. The apps' web views have nothing to receive a download, and
  // a phone's app minutes come from the system rather than from here.
  const csvBtn = document.getElementById('usage-csv-btn');
  if (csvBtn) csvBtn.hidden = !entries || !entries.length || HAS_APP_BLOCKING || HAS_IOS_APP_BLOCKING || HAS_SAFARI_EXTENSION;
  if (!entries || !entries.length) {
    const li = document.createElement('li');
    li.className = 'muted history-empty';
    li.textContent = 'No usage recorded yet.';
    list.appendChild(li);
    if (more) more.hidden = true;
    return;
  }

  const days = [];
  for (const entry of entries) {
    let day = days[days.length - 1];
    if (!day || day.date !== entry.date) {
      day = { date: entry.date, items: [], total: 0 };
      days.push(day);
    }
    day.items.push(entry);
    day.total += entry.minutes;
  }

  days.forEach((day, i) => {
    const li = document.createElement('li');
    li.className = 'history-day';
    if (i >= USAGE_LOG_COLLAPSED_DAYS) li.dataset.extra = '1';
    const date = document.createElement('span');
    date.className = 'history-date';
    date.textContent = formatLogDate(day.date);
    const items = document.createElement('span');
    items.className = 'history-items';
    items.textContent = day.items.map(e => `${e.label || e.domain} ${e.minutes}m`).join(', ');
    const total = document.createElement('span');
    total.className = 'history-total';
    total.textContent = `${day.total} min`;
    li.append(date, items, total);
    list.appendChild(li);
  });

  if (more) {
    more.hidden = days.length <= USAGE_LOG_COLLAPSED_DAYS;
    more.dataset.count = String(days.length);
  }
  applyUsageLogExpanded();
}

function applyUsageLogExpanded() {
  const more = document.getElementById('usage-log-more');
  document.querySelectorAll('#usage-log-list [data-extra]').forEach(li => { li.hidden = !usageLogExpanded; });
  if (more) {
    more.textContent = usageLogExpanded ? 'Show fewer' : `Show all ${more.dataset.count || ''} days`.replace('  ', ' ');
    more.setAttribute('aria-expanded', String(usageLogExpanded));
  }
}

// Merges website usage (always available) with native per-app usage (Android
// via UsageStatsManager, iOS via the DeviceActivityReport bridge) when the
// native layer exposes it. Both native sources are optional/feature-detected
// since most builds (Chrome/Firefox/Safari extension pages) have neither.
async function refreshUsageLog(state) {
  const days = 30;
  const entries = await sendBg({ action: 'getUsageLog', days });

  const accessEl = document.getElementById('usage-log-access');
  accessEl.hidden = true;
  accessEl.innerHTML = '';

  if (HAS_APP_BLOCKING && window.intentionApps.getAppUsageStats) {
    const hasAccess = window.intentionApps.hasUsageAccess ? window.intentionApps.hasUsageAccess() : true;
    if (!hasAccess) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'secondary';
      btn.style.width = '100%';
      btn.textContent = 'Grant usage access to log app time';
      btn.addEventListener('click', () => window.intentionApps.requestUsageAccess());
      accessEl.appendChild(btn);
      accessEl.hidden = false;
    } else {
      const labels = state.appLabels || {};
      const appEntries = await new Promise(resolve => window.intentionApps.getAppUsageStats(days, resolve));
      for (const e of (appEntries || [])) {
        entries.push({ date: e.date, domain: e.packageName, minutes: e.minutes, label: labels[e.packageName] || e.packageName });
      }
    }
  }

  let appIcons = {};
  if (HAS_APP_BLOCKING && window.intentionApps.getInstalledApps) {
    const installed = await getInstalledApps();
    appIcons = Object.fromEntries(installed.filter(a => a && a.icon).map(a => [a.packageName, a.icon]));
  }

  let iosReportNote = '';
  if (HAS_IOS_APP_BLOCKING && window.intentionScreenTime.getAppUsageReport) {
    const report = await new Promise(resolve => window.intentionScreenTime.getAppUsageReport(resolve));
    for (const [date, minutes] of Object.entries((report && report.minutesByDate) || {})) {
      const m = Math.round(minutes);
      if (m > 0) entries.push({ date, domain: 'ios-apps', minutes: m, label: 'Blocked apps (this device)' });
    }
    // Screen Time answers through a sandboxed report extension that can be
    // slow or silent. An empty map on its own would read as "no app use",
    // which is a claim the app can't make, so say what actually happened.
    const status = report && report.status;
    if (status === 'unavailable') {
      iosReportNote = 'Screen Time didn\'t send app usage this time, so blocked apps aren\'t counted here.';
    } else if (status === 'stale' && report.writtenAt) {
      const when = new Date(report.writtenAt);
      if (!Number.isNaN(when.getTime())) {
        iosReportNote = `Blocked apps as of ${when.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.`;
      }
    }
  }

  entries.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.minutes - a.minutes));
  renderUsageLog(entries, appIcons);
  if (iosReportNote) {
    const li = document.createElement('li');
    li.className = 'muted history-empty';
    li.textContent = iosReportNote;
    document.getElementById('usage-log-list').appendChild(li);
  }
}

// ---- Planned events (P1.6) -------------------------------------------------
//
// Pre-declared leisure or scheduled events (minimum 3 hours' notice, up to 3 a
// week). Cancelling an event is immediate; scheduling enforces the lead time
// and weekly cap in background.js via rules.js.

function parseTimeInputMinutes(val, fallback) {
  const m = String(val || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return fallback;
  return hh * 60 + mm;
}

function defaultPlannedDateTimeInputs() {
  const target = new Date(Date.now() + (DEFAULT_PLANNED_EVENT_LEAD_MINUTES + 60) * 60000);
  target.setMinutes(Math.ceil(target.getMinutes() / 15) * 15, 0, 0);
  const pad = n => String(n).padStart(2, '0');
  return {
    date: `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}`,
    time: `${pad(target.getHours())}:${pad(target.getMinutes())}`
  };
}

function formatPlannedWindow(startAt, endAt) {
  const s = new Date(startAt);
  const e = new Date(endAt);
  const day = s.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const startStr = s.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const endStr = e.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `${day} · ${startStr}–${endStr}`;
}

function renderPlannedEventsCard(state) {
  const list = document.getElementById('planned-events-list');
  const targetsWrap = document.getElementById('planned-event-targets');
  if (!list || !targetsWrap) return;

  const now = Date.now();
  const labels = (state && state.appLabels) || {};
  const events = sanitizePlannedEvents((state && state.plannedEvents) || [], { now })
    .filter(ev => ev.endAt > now);

  list.textContent = '';
  if (!events.length) {
    const empty = document.createElement('li');
    empty.className = 'muted planned-events-empty';
    empty.textContent = 'No upcoming planned events.';
    list.appendChild(empty);
  } else {
    for (const ev of events) {
      const li = document.createElement('li');
      li.className = 'planned-event-item';
      const active = now >= ev.startAt && now < ev.endAt;

      const info = document.createElement('div');
      info.className = 'planned-event-info';

      const top = document.createElement('div');
      top.className = 'planned-event-top';
      const titleEl = document.createElement('strong');
      titleEl.textContent = ev.title;
      top.appendChild(titleEl);
      if (active) {
        const badge = document.createElement('span');
        badge.className = 'status-tag ok';
        badge.textContent = 'Active now';
        top.appendChild(badge);
      }

      const meta = document.createElement('div');
      meta.className = 'planned-event-meta';
      const targetNames = ev.targets.map(t => labels[t] || t).join(', ');
      meta.textContent = `${formatPlannedWindow(ev.startAt, ev.endAt)} · ${targetNames}`;

      info.append(top, meta);

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'secondary planned-event-cancel';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.setAttribute('aria-label', `Cancel planned event ${ev.title}`);
      cancelBtn.addEventListener('click', async () => {
        cancelBtn.disabled = true;
        await sendBg({ action: 'removePlannedEvent', id: ev.id });
        renderPlannedEventsCard(await getConfig());
        setStatus('planned-event-status', 'Planned event cancelled.', 'success');
      });

      li.append(info, cancelBtn);
      list.appendChild(li);
    }
  }

  // Remember already-checked boxes across re-renders so user picks aren't wiped.
  const checked = new Set(
    [...targetsWrap.querySelectorAll('input[type="checkbox"]:checked')].map(el => el.value)
  );
  targetsWrap.textContent = '';

  const targetChoices = [
    ...((state && state.blockedDomains) || []).map(d => ({ id: d, label: d })),
    ...(HAS_APP_BLOCKING ? ((state && state.blockedApps) || []).map(p => ({ id: p, label: labels[p] || p })) : [])
  ];
  if (!targetChoices.length) {
    const note = document.createElement('p');
    note.className = 'muted planned-targets-empty';
    note.textContent = 'Add a blocked website or app first.';
    targetsWrap.appendChild(note);
  } else {
    for (const choice of targetChoices) {
      const wrap = document.createElement('label');
      wrap.className = 'planned-target-chip';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = choice.id;
      box.checked = checked.has(choice.id);
      const span = document.createElement('span');
      span.textContent = choice.label;
      wrap.append(box, span);
      targetsWrap.appendChild(wrap);
    }
  }

  const dateInput = document.getElementById('planned-event-date');
  const startInput = document.getElementById('planned-event-start');
  const durationSelect = document.getElementById('planned-event-duration');
  if (durationSelect && typeof durationSelect.setOptions !== 'function') {
    createCustomSelect(durationSelect, {
      options: [
        ['30', '30 min'],
        ['60', '1 hour'],
        ['90', '1 hr 30 min'],
        ['120', '2 hours'],
        ['180', '3 hours'],
        ['240', '4 hours']
      ],
      value: '120',
      ariaLabel: 'Duration'
    });
  }
  if (dateInput && startInput && !dateInput.value && !startInput.value) {
    const def = defaultPlannedDateTimeInputs();
    dateInput.value = def.date;
    startInput.value = def.time;
  }
}

function wirePlannedEventsCard() {
  bindOnce('add-planned-event-btn', 'click', async () => {
    const titleInput = document.getElementById('planned-event-title');
    const dateInput = document.getElementById('planned-event-date');
    const startInput = document.getElementById('planned-event-start');
    const durationSelect = document.getElementById('planned-event-duration');
    const targetsWrap = document.getElementById('planned-event-targets');
    const btn = document.getElementById('add-planned-event-btn');
    if (!titleInput || !dateInput || !startInput || !durationSelect || !targetsWrap) return;

    const title = titleInput.value.trim();
    const dateParts = String(dateInput.value || '').split('-').map(Number);
    const timeParts = String(startInput.value || '').split(':').map(Number);
    if (dateParts.length !== 3 || timeParts.length < 2 || dateParts.some(Number.isNaN) || timeParts.some(Number.isNaN)) {
      setStatus('planned-event-status', 'Choose a date and start time.', 'error');
      return;
    }
    const startAt = new Date(dateParts[0], dateParts[1] - 1, dateParts[2], timeParts[0], timeParts[1], 0, 0).getTime();
    const durationMins = Number(durationSelect.value) || 120;
    const endAt = startAt + durationMins * 60000;
    const targets = [...targetsWrap.querySelectorAll('input[type="checkbox"]:checked')].map(el => el.value);

    if (btn) btn.disabled = true;
    try {
      const res = await sendBg({
        action: 'addPlannedEvent',
        event: { title, startAt, endAt, targets, kind: 'leisure' }
      });
      if (!res || res.error) {
        setStatus('planned-event-status', (res && res.error) || 'Could not schedule planned event.', 'error');
        return;
      }
      titleInput.value = '';
      targetsWrap.querySelectorAll('input[type="checkbox"]').forEach(el => { el.checked = false; });
      renderPlannedEventsCard(await getConfig());
      setStatus('planned-event-status', 'Planned event scheduled.', 'success');
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

// ---- Focus Mode + Pomodoro + Focus Stats (P2.2) -------------------------

let focusTickInterval = null;
let focusEarlyExitReadyAt = 0;
let focusDraftKind = 'timer';
let focusDraftMode = 'blocklist';
let focusCurrentSession = null;

function stopFocusTick() {
  if (focusTickInterval != null) {
    clearInterval(focusTickInterval);
    focusTickInterval = null;
  }
}

function updateFocusDraftVisibility() {
  const timerBtn = document.getElementById('focus-kind-timer');
  const pomoBtn = document.getElementById('focus-kind-pomodoro');
  const blockBtn = document.getElementById('focus-mode-blocklist');
  const allowBtn = document.getElementById('focus-mode-allowlist');
  const timerFields = document.getElementById('focus-timer-fields');
  const pomoFields = document.getElementById('focus-pomodoro-fields');
  const allowWrap = document.getElementById('focus-allowlist-wrap');
  if (timerBtn) {
    timerBtn.classList.toggle('selected', focusDraftKind === 'timer');
    timerBtn.setAttribute('aria-pressed', String(focusDraftKind === 'timer'));
  }
  if (pomoBtn) {
    pomoBtn.classList.toggle('selected', focusDraftKind === 'pomodoro');
    pomoBtn.setAttribute('aria-pressed', String(focusDraftKind === 'pomodoro'));
  }
  if (blockBtn) {
    blockBtn.classList.toggle('selected', focusDraftMode === 'blocklist');
    blockBtn.setAttribute('aria-pressed', String(focusDraftMode === 'blocklist'));
  }
  if (allowBtn) {
    allowBtn.classList.toggle('selected', focusDraftMode === 'allowlist');
    allowBtn.setAttribute('aria-pressed', String(focusDraftMode === 'allowlist'));
  }
  if (timerFields) timerFields.hidden = focusDraftKind !== 'timer';
  if (pomoFields) pomoFields.hidden = focusDraftKind !== 'pomodoro';
  if (allowWrap) allowWrap.hidden = focusDraftMode !== 'allowlist';
}

function updateFocusEarlyExitButton() {
  const confirmBtn = document.getElementById('focus-early-exit-confirm');
  const reasonInput = document.getElementById('focus-early-exit-reason');
  if (!confirmBtn) return;
  const session = focusCurrentSession;
  if (!session) return;
  if (session.phase === 'break') {
    confirmBtn.disabled = false;
    confirmBtn.textContent = 'Stop Pomodoro';
    return;
  }
  const remSec = focusEarlyExitReadyAt ? Math.max(0, Math.ceil((focusEarlyExitReadyAt - Date.now()) / 1000)) : FOCUS_EARLY_EXIT_WAIT_SECONDS;
  if (remSec > 0) {
    confirmBtn.disabled = true;
    confirmBtn.textContent = `Wait ${remSec}s\u2026`;
    return;
  }
  const reason = (reasonInput && reasonInput.value.trim()) || '';
  confirmBtn.disabled = reason.length < 3;
  confirmBtn.textContent = 'End focus session';
}

function renderFocusCard(state) {
  const idleView = document.getElementById('focus-idle-view');
  const runningView = document.getElementById('focus-running-view');
  const presetSelect = document.getElementById('focus-preset-select');
  const statsWrap = document.getElementById('focus-stats-wrap');
  const statsSummary = document.getElementById('focus-stats-summary');
  const historyList = document.getElementById('focus-history-list');
  if (!idleView || !runningView) return;

  const now = Date.now();
  const session = typeof getFocusState === 'function' ? getFocusState(state && state.focusSession, now) : (state && state.focusSession);
  focusCurrentSession = session || null;

  if (presetSelect) {
    const presets = sanitizeFocusPresets(state && state.focusPresets);
    const options = [['', 'Custom'], ...presets.map((p, idx) => [String(idx), p.name])];
    const applyPreset = (val) => {
      if (val === '') return;
      const preset = presets[Number(val)];
      if (!preset) return;
      focusDraftKind = preset.kind === 'pomodoro' ? 'pomodoro' : 'timer';
      focusDraftMode = preset.mode === 'allowlist' ? 'allowlist' : 'blocklist';
      const durIn = document.getElementById('focus-duration-input');
      const workIn = document.getElementById('focus-work-input');
      const breakIn = document.getElementById('focus-break-input');
      const roundsIn = document.getElementById('focus-rounds-input');
      const allowIn = document.getElementById('focus-allowlist-input');
      const labelIn = document.getElementById('focus-label-input');
      if (durIn && preset.durationMinutes) durIn.value = String(preset.durationMinutes);
      if (workIn && preset.workMinutes) workIn.value = String(preset.workMinutes);
      if (breakIn && preset.breakMinutes) breakIn.value = String(preset.breakMinutes);
      if (roundsIn && preset.rounds) roundsIn.value = String(preset.rounds);
      if (allowIn && Array.isArray(preset.allowedDomains)) allowIn.value = preset.allowedDomains.join(', ');
      if (labelIn) labelIn.value = preset.name;
      updateFocusDraftVisibility();
    };
    if (typeof presetSelect.setOptions === 'function') {
      presetSelect.setOptions(options, presetSelect.value || '');
      presetSelect.setOnChange(applyPreset);
    } else {
      createCustomSelect(presetSelect, {
        options,
        value: '',
        ariaLabel: 'Focus preset',
        onChange: applyPreset
      });
    }
  }

  const stats = (state && state.focusStats) || summarizeFocusStats([], now);
  if (statsWrap && statsSummary && historyList) {
    const hasStats = stats.weekMinutes > 0 || stats.totalCompletedSessions > 0 || stats.totalEarlyExits > 0 || (stats.recent && stats.recent.length > 0);
    statsWrap.hidden = !hasStats;
    if (hasStats) {
      statsSummary.textContent = `Today ${stats.todayMinutes} min, week ${stats.weekMinutes} min, ${stats.totalCompletedSessions} completed`;
      historyList.textContent = '';
      for (const item of (stats.recent || []).slice(0, 4)) {
        const li = document.createElement('li');
        li.className = 'focus-history-item';
        const tag = item.outcome === 'completed' ? 'Completed' : 'Ended early';
        const roundsStr = item.kind === 'pomodoro' ? ` (${item.roundsCompleted}/${item.roundsPlanned} rounds)` : '';
        li.textContent = `${item.label}, ${item.completedMinutes} min${roundsStr} — ${tag}`;
        historyList.appendChild(li);
      }
    }
  }

  stopFocusTick();
  if (!session) {
    idleView.hidden = false;
    runningView.hidden = true;
    focusEarlyExitReadyAt = 0;
    const exitPanel = document.getElementById('focus-early-exit-panel');
    if (exitPanel) exitPanel.hidden = true;
    updateFocusDraftVisibility();
    return;
  }

  idleView.hidden = true;
  runningView.hidden = false;
  const phaseLine = document.getElementById('focus-phase-line');
  const countdownEl = document.getElementById('focus-countdown');
  const runningMeta = document.getElementById('focus-running-meta');
  const skipBreakBtn = document.getElementById('focus-skip-break-btn');
  const endEarlyToggle = document.getElementById('focus-end-early-toggle');
  const isBreak = session.phase === 'break';

  if (phaseLine) {
    phaseLine.textContent = session.kind === 'pomodoro'
      ? `${isBreak ? 'Break' : 'Focusing'} · Round ${session.currentRound} of ${session.rounds}`
      : 'Focusing';
  }
  if (runningMeta) {
    const modeDesc = session.mode === 'allowlist'
      ? (session.allowedDomains.length ? `Allowlist (${session.allowedDomains.join(', ')})` : 'Allowlist (all blocked)')
      : 'Blocking your list';
    runningMeta.textContent = isBreak
      ? `${session.label}, break before round ${Math.min(session.rounds, session.currentRound + 1)}.`
      : `${session.label}, ${modeDesc}.`;
  }
  if (skipBreakBtn) skipBreakBtn.hidden = !isBreak;
  if (endEarlyToggle) endEarlyToggle.textContent = isBreak ? 'Stop Pomodoro' : 'End early';

  const paintCountdown = () => {
    const rem = Math.max(0, Number(session.endsAt) - Date.now());
    if (countdownEl) countdownEl.textContent = formatFocusCountdown(rem);
    const exitPanel = document.getElementById('focus-early-exit-panel');
    if (exitPanel && !exitPanel.hidden) updateFocusEarlyExitButton();
    if (rem <= 0) {
      stopFocusTick();
      sendBg({ action: 'getFocusState' }).then((fresh) => {
        if (fresh) renderFocusCard(fresh);
      }).catch(() => {});
    }
  };
  paintCountdown();
  focusTickInterval = setInterval(paintCountdown, 1000);
}

function wireFocusCard() {
  bindOnce('focus-kind-timer', 'click', () => {
    focusDraftKind = 'timer';
    updateFocusDraftVisibility();
  });
  bindOnce('focus-kind-pomodoro', 'click', () => {
    focusDraftKind = 'pomodoro';
    updateFocusDraftVisibility();
  });
  bindOnce('focus-mode-blocklist', 'click', () => {
    focusDraftMode = 'blocklist';
    updateFocusDraftVisibility();
  });
  bindOnce('focus-mode-allowlist', 'click', () => {
    focusDraftMode = 'allowlist';
    updateFocusDraftVisibility();
  });

  bindOnce('focus-start-btn', 'click', async () => {
    const btn = document.getElementById('focus-start-btn');
    const durIn = document.getElementById('focus-duration-input');
    const workIn = document.getElementById('focus-work-input');
    const breakIn = document.getElementById('focus-break-input');
    const roundsIn = document.getElementById('focus-rounds-input');
    const allowIn = document.getElementById('focus-allowlist-input');
    const labelIn = document.getElementById('focus-label-input');
    if (btn) btn.disabled = true;
    try {
      const res = await sendBg({
        action: 'startFocusSession',
        config: {
          kind: focusDraftKind,
          mode: focusDraftMode,
          durationMinutes: Number(durIn && durIn.value) || 45,
          workMinutes: Number(workIn && workIn.value) || 25,
          breakMinutes: Number(breakIn && breakIn.value) || 5,
          rounds: Number(roundsIn && roundsIn.value) || 4,
          allowedDomains: allowIn ? allowIn.value : '',
          label: labelIn ? labelIn.value.trim() : ''
        }
      });
      if (!res || res.error) {
        setStatus('focus-status', (res && res.error) || 'Could not start focus mode.', 'error');
        return;
      }
      renderFocusCard(res);
      setStatus('focus-status', 'Focus mode started.', 'success');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  bindOnce('focus-skip-break-btn', 'click', async () => {
    const res = await sendBg({ action: 'skipFocusBreak' });
    if (res && res.ok) {
      renderFocusCard(res);
      setStatus('focus-status', 'Next focus round started.', 'success');
    }
  });

  bindOnce('focus-end-early-toggle', 'click', async () => {
    if (focusCurrentSession && focusCurrentSession.phase === 'break') {
      const res = await sendBg({ action: 'stopFocusSession', reason: 'Ended during break' });
      if (res && res.ok) {
        renderFocusCard(res);
        setStatus('focus-status', 'Pomodoro stopped.', 'success');
      }
      return;
    }
    const panel = document.getElementById('focus-early-exit-panel');
    const reasonInput = document.getElementById('focus-early-exit-reason');
    if (!panel) return;
    panel.hidden = false;
    focusEarlyExitReadyAt = Date.now() + FOCUS_EARLY_EXIT_WAIT_SECONDS * 1000;
    updateFocusEarlyExitButton();
    try {
      const res = await sendBg({ action: 'requestFocusEarlyExit' });
      if (res && Number.isFinite(Number(res.readyAt))) {
        focusEarlyExitReadyAt = Number(res.readyAt);
        updateFocusEarlyExitButton();
      }
    } catch (e) {}
    if (reasonInput) reasonInput.focus();
  });

  bindOnce('focus-early-exit-reason', 'input', () => {
    updateFocusEarlyExitButton();
  });

  bindOnce('focus-early-exit-confirm', 'click', async () => {
    const reasonInput = document.getElementById('focus-early-exit-reason');
    const confirmBtn = document.getElementById('focus-early-exit-confirm');
    const reason = (reasonInput && reasonInput.value.trim()) || '';
    if (confirmBtn) confirmBtn.disabled = true;
    try {
      const res = await sendBg({ action: 'stopFocusSession', reason });
      if (!res || res.error) {
        setStatus('focus-status', (res && res.error) || 'Could not end focus early.', 'error');
        updateFocusEarlyExitButton();
        return;
      }
      if (reasonInput) reasonInput.value = '';
      const panel = document.getElementById('focus-early-exit-panel');
      if (panel) panel.hidden = true;
      renderFocusCard(res);
      setStatus('focus-status', 'Focus session ended early and logged.', 'success');
    } catch (e) {
      updateFocusEarlyExitButton();
    }
  });
}

// ---- Modules & projects (study profile) + quiet hours (P1.5) --------------
//
// First-time setup (when modules and projects are empty), removing topics, and
// tightening quiet hours save straight away. Adding topics once populated, or
// loosening quiet hours, goes through requestLoosening (tomorrow or coach).

function renderStudyTopicList(listEl, items, kindLabel, onRemove) {
  listEl.textContent = '';
  if (!items.length) {
    const empty = document.createElement('span');
    empty.className = 'muted study-topics-empty';
    empty.textContent = `No ${kindLabel} added yet.`;
    listEl.appendChild(empty);
    return;
  }
  for (const item of items) {
    const chip = document.createElement('span');
    chip.className = 'row-part-chip';
    const text = document.createElement('span');
    text.textContent = item.notes ? `${item.name} · ${item.notes}` : item.name;
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'row-part-chip-remove';
    removeBtn.textContent = '×';
    removeBtn.setAttribute('aria-label', `Remove ${item.name}`);
    removeBtn.addEventListener('click', () => onRemove(item.name));
    chip.append(text, removeBtn);
    listEl.appendChild(chip);
  }
}

async function applyStudyProfileUpdate(nextProfile, successMessage, onApplied) {
  const state = await getConfig();
  const current = sanitizeStudyProfile(state && state.studyProfile);
  const next = sanitizeStudyProfile(nextProfile);
  if (!studyProfileEditIsLoosening(current, next)) {
    await sendBg({ action: 'saveSettings', config: { studyProfile: next } });
    renderStudyProfileCard(await getConfig());
    if (onApplied) onApplied();
    if (successMessage) setStatus('study-profile-status', successMessage, 'success');
    return true;
  }
  renderStudyProfileCard(state);
  requestLoosening({
    changeType: 'loosen_study_profile',
    domain: null,
    currentValue: current,
    newValue: next,
    title: 'Update your modules & projects?',
    subtitle: `Changing your study profile to ${describeStudyProfileForHuman(next)} widens what Intention treats as study.`,
    onApproved: async () => {
      renderStudyProfileCard(await getConfig());
      if (onApplied) onApplied();
      setStatus('study-profile-status', 'Study profile updated.', 'success');
    }
  });
  return false;
}

function renderStudyProfileCard(state) {
  const modsEl = document.getElementById('study-modules-list');
  const projsEl = document.getElementById('study-projects-list');
  const quietBtn = document.getElementById('study-quiet-hours-btn');
  const quietTimes = document.getElementById('study-quiet-times');
  const quietStart = document.getElementById('study-quiet-start');
  const quietEnd = document.getElementById('study-quiet-end');
  if (!modsEl || !projsEl) return;

  const profile = sanitizeStudyProfile(state && state.studyProfile);
  renderStudyTopicList(modsEl, profile.modules, 'modules', async (name) => {
    const fresh = sanitizeStudyProfile((await getConfig())?.studyProfile);
    const next = { ...fresh, modules: fresh.modules.filter(m => m.name.toLowerCase() !== name.toLowerCase()) };
    await applyStudyProfileUpdate(next, `Removed ${name}.`);
  });
  renderStudyTopicList(projsEl, profile.projects, 'projects', async (name) => {
    const fresh = sanitizeStudyProfile((await getConfig())?.studyProfile);
    const next = { ...fresh, projects: fresh.projects.filter(p => p.name.toLowerCase() !== name.toLowerCase()) };
    await applyStudyProfileUpdate(next, `Removed ${name}.`);
  });

  if (quietBtn) quietBtn.setAttribute('aria-checked', String(!!profile.quietHours.enabled));
  if (quietTimes) quietTimes.hidden = !profile.quietHours.enabled;
  if (quietStart) quietStart.value = formatClockMinutes(profile.quietHours.startMinutes);
  if (quietEnd) quietEnd.value = formatClockMinutes(profile.quietHours.endMinutes);
}

function wireStudyProfileCard() {
  const addTopic = async (field, nameId, notesId, label) => {
    const nameInput = document.getElementById(nameId);
    const notesInput = document.getElementById(notesId);
    if (!nameInput) return;
    const name = nameInput.value.trim();
    const notes = notesInput ? notesInput.value.trim() : '';
    if (!name) {
      setStatus('study-profile-status', `Type a ${label} name first.`, 'error');
      return;
    }
    const fresh = sanitizeStudyProfile((await getConfig())?.studyProfile);
    const list = fresh[field] || [];
    if (list.some(item => item.name.toLowerCase() === name.toLowerCase())) {
      setStatus('study-profile-status', `"${name}" is already on your list.`, 'error');
      return;
    }
    const entry = notes ? { name, notes } : { name };
    const next = { ...fresh, [field]: [...list, entry] };
    await applyStudyProfileUpdate(next, `Added ${name}.`, () => {
      nameInput.value = '';
      if (notesInput) notesInput.value = '';
    });
  };

  bindOnce('add-study-module-btn', 'click', () => addTopic('modules', 'study-module-input', 'study-module-notes-input', 'module'));
  bindOnce('study-module-input', 'keydown', (e) => {
    if (e.key === 'Enter') addTopic('modules', 'study-module-input', 'study-module-notes-input', 'module');
  });
  bindOnce('add-study-project-btn', 'click', () => addTopic('projects', 'study-project-input', 'study-project-notes-input', 'project'));
  bindOnce('study-project-input', 'keydown', (e) => {
    if (e.key === 'Enter') addTopic('projects', 'study-project-input', 'study-project-notes-input', 'project');
  });

  bindOnce('study-quiet-hours-btn', 'click', async () => {
    const fresh = sanitizeStudyProfile((await getConfig())?.studyProfile);
    const startInput = document.getElementById('study-quiet-start');
    const endInput = document.getElementById('study-quiet-end');
    const nextEnabled = !fresh.quietHours.enabled;
    const startMinutes = parseTimeInputMinutes(startInput?.value, fresh.quietHours.startMinutes);
    const endMinutes = parseTimeInputMinutes(endInput?.value, fresh.quietHours.endMinutes);
    const next = { ...fresh, quietHours: { enabled: nextEnabled, startMinutes, endMinutes } };
    await applyStudyProfileUpdate(next, nextEnabled ? 'Quiet hours enabled.' : 'Quiet hours turned off.');
  });

  bindOnce('study-quiet-save-btn', 'click', async () => {
    const fresh = sanitizeStudyProfile((await getConfig())?.studyProfile);
    const startInput = document.getElementById('study-quiet-start');
    const endInput = document.getElementById('study-quiet-end');
    const startMinutes = parseTimeInputMinutes(startInput?.value, fresh.quietHours.startMinutes);
    const endMinutes = parseTimeInputMinutes(endInput?.value, fresh.quietHours.endMinutes);
    if (startMinutes === endMinutes) {
      setStatus('study-profile-status', 'Start and end time must be different.', 'error');
      return;
    }
    const next = { ...fresh, quietHours: { enabled: true, startMinutes, endMinutes } };
    await applyStudyProfileUpdate(next, 'Quiet hours saved.');
  });
}

// ---- Automatic YouTube check & study pass cap (P1.4, P3.2) ----------------

const STUDY_PASS_CAP_OPTIONS = [
  ['60', '60 min'],
  ['90', '90 min'],
  ['120', '120 min'],
  ['150', '150 min (default)'],
  ['180', '180 min'],
  ['240', '240 min']
];

function renderAutoJudgeCard(state) {
  const btn = document.getElementById('auto-judge-yt-btn');
  const capSelect = document.getElementById('study-pass-cap-select');
  const spBtn = document.getElementById('study-player-enabled-btn');
  if (btn) btn.setAttribute('aria-checked', String(state?.autoJudgeYouTube === true));
  if (capSelect) {
    const cap = normalizeStudyPassCap(state?.studyPassCapMinutes);
    const val = STUDY_PASS_CAP_OPTIONS.some(([v]) => Number(v) === cap)
      ? String(cap)
      : String(DEFAULT_STUDY_PASS_CAP_MINUTES);
    if (typeof capSelect.setOptions === 'function') {
      capSelect.setOptions(STUDY_PASS_CAP_OPTIONS, val);
    } else {
      createCustomSelect(capSelect, {
        options: STUDY_PASS_CAP_OPTIONS,
        value: val,
        ariaLabel: 'Maximum study pass length'
      });
    }
  }
  if (spBtn) {
    spBtn.hidden = !window.intentionApps;
    spBtn.setAttribute('aria-checked', String(state?.studyPlayerEnabled !== false));
  }
}

function wireAutoJudgeCard() {
  bindOnce('study-player-enabled-btn', 'click', async () => {
    const state = await getConfig();
    const cur = state?.studyPlayerEnabled !== false;
    if (cur) {
      await sendBg({ action: 'saveSettings', config: { studyPlayerEnabled: false } });
      renderAutoJudgeCard(await getConfig());
      setStatus('auto-judge-status', 'Watch with Intention turned off.', 'success');
      return;
    }
    requestLoosening({
      changeType: 'enable_study_player',
      domain: null,
      currentValue: false,
      newValue: true,
      title: 'Turn Watch with Intention back on?',
      subtitle: 'Re-enabling lets shared YouTube links open in Intention\u2019s in-app player under your normal judging and pass rules.',
      onApproved: async () => {
        renderAutoJudgeCard(await getConfig());
        setStatus('auto-judge-status', 'Watch with Intention turned on.', 'success');
      }
    });
  });

  bindOnce('auto-judge-yt-btn', 'click', async () => {
    const state = await getConfig();
    const cur = state?.autoJudgeYouTube === true;
    if (cur) {
      await sendBg({ action: 'saveSettings', config: { autoJudgeYouTube: false } });
      renderAutoJudgeCard(await getConfig());
      setStatus('auto-judge-status', 'Automatic YouTube checking turned off.', 'success');
      return;
    }
    requestLoosening({
      changeType: 'enable_auto_judge_youtube',
      domain: null,
      currentValue: false,
      newValue: true,
      title: 'Turn on automatic YouTube checking?',
      subtitle: 'Blocked YouTube videos\u2019 details and your study notes will be sent to an AI model, so lectures can open with a 1-tap study pass without talking to the coach first.',
      onApproved: async () => {
        renderAutoJudgeCard(await getConfig());
        setStatus('auto-judge-status', 'Automatic YouTube checking turned on.', 'success');
      }
    });
  });

  bindOnce('study-pass-cap-select', 'change', async (e) => {
    const select = e.target;
    const state = await getConfig();
    const cur = normalizeStudyPassCap(state?.studyPassCapMinutes);
    const next = normalizeStudyPassCap(select.value);
    if (next <= cur) {
      await sendBg({ action: 'saveSettings', config: { studyPassCapMinutes: next } });
      renderAutoJudgeCard(await getConfig());
      setStatus('auto-judge-status', `Maximum study pass set to ${next} min.`, 'success');
      return;
    }
    select.value = String(cur);
    requestLoosening({
      changeType: 'increase_study_pass_cap',
      domain: null,
      currentValue: cur,
      newValue: next,
      title: `Raise maximum study pass to ${next} min?`,
      subtitle: `Currently capped at ${cur} min per video.`,
      onApproved: async () => {
        renderAutoJudgeCard(await getConfig());
        setStatus('auto-judge-status', `Maximum study pass set to ${next} min.`, 'success');
      }
    });
  });
}

// Shared by the coach and settings-gate modals below.
function addRetryButton(container, onRetry) {
  const row = document.createElement('div');
  row.className = 'int-retry-row';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'secondary';
  btn.textContent = 'Try again';
  btn.addEventListener('click', () => {
    row.remove();
    onRetry();
  });
  row.appendChild(btn);
  container.appendChild(row);
  container.scrollTop = container.scrollHeight;
  return row;
}


function setStatus(id, text, variant = '') {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text;
  el.className = 'status ' + variant;
  // Confirmations can disappear on their own — the user saw the thing they
  // asked for happen. An error is the one message they may still need on
  // screen while they work out what to do about it, so it stays until the
  // next action replaces it.
  if (text && variant !== 'error') {
    setTimeout(() => { el.textContent = ''; el.className = 'status'; }, 3000);
  }
}
