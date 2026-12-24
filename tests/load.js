// vm-based loader for the Intention extension source files.
//
// The extension's source files are plain scripts that attach functions and
// consts to the global scope (no module.exports / export). They must stay
// byte-identical across the three browser variants, so we DO NOT add exports.
// Instead we read a source file and evaluate it inside a fresh `vm` context
// with mocked globals (`chrome`, `fetch`, ...), then read the functions and
// consts back off that context's global object.

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, isAbsolute } from 'node:path';
import vm from 'node:vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(__dirname, '..');

// The three variant directories that hold byte-identical shared source files.
export const VARIANTS = {
  chrome: join(REPO_ROOT, 'Intention Chrome'),
  firefox: join(REPO_ROOT, 'Intention Firefox'),
  apple: join(REPO_ROOT, 'Intention Apple', 'Shared (Extension)', 'Resources')
};

// Resolve a source file. `file` is a bare filename like 'prompts.js'.
// `variant` may be a key of VARIANTS ('chrome' default) or an absolute dir path.
function resolveSourcePath(file, variant = 'chrome') {
  if (isAbsolute(file)) return file;
  const dir = VARIANTS[variant] || (isAbsolute(variant) ? variant : VARIANTS.chrome);
  return join(dir, file);
}

// ---------------------------------------------------------------------------
// Mock chrome.storage.local backed by an in-memory object.
// ---------------------------------------------------------------------------
//
// Supports the call shapes the extension actually uses:
//   chrome.storage.local.get(keys, cb)   keys: string | string[] | object | null
//   chrome.storage.local.set(obj, cb)
//   chrome.storage.local.remove(keys, cb)
export function makeStorageArea(store) {
  return {
    get(keys, cb) {
      let result = {};
      if (keys == null) {
        result = structuredClone(store);
      } else if (typeof keys === 'string') {
        if (keys in store) result[keys] = structuredClone(store[keys]);
      } else if (Array.isArray(keys)) {
        for (const k of keys) if (k in store) result[k] = structuredClone(store[k]);
      } else if (typeof keys === 'object') {
        // object form: keys are names, values are defaults
        for (const [k, def] of Object.entries(keys)) {
          result[k] = k in store ? structuredClone(store[k]) : structuredClone(def);
        }
      }
      // chrome's API is async-callback; emulate that ordering.
      Promise.resolve().then(() => cb && cb(result));
    },
    set(obj, cb) {
      for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
      Promise.resolve().then(() => cb && cb());
    },
    remove(keys, cb) {
      const arr = Array.isArray(keys) ? keys : [keys];
      for (const k of arr) delete store[k];
      Promise.resolve().then(() => cb && cb());
    },
    clear(cb) {
      for (const k of Object.keys(store)) delete store[k];
      Promise.resolve().then(() => cb && cb());
    }
  };
}

export function makeMockChrome(seed = {}) {
  const store = structuredClone(seed);

  const listeners = [];

  const local = makeStorageArea(store);

  // Storage-change listeners. Only content.js registers one today (a part rule
  // edited in another tab, which nothing else can deliver to an open page),
  // and nothing fires it by itself — `chrome.storage._fireChange(changes,
  // area)` is how a test plays the browser's part.
  const changeListeners = [];

  const chrome = {
    storage: {
      local,
      onChanged: { addListener: (fn) => changeListeners.push(fn) },
      _changeListeners: changeListeners,
      _fireChange: (changes, area = 'local') => {
        for (const fn of changeListeners) fn(changes, area);
      },
      // expose the raw backing store for assertions
      _store: store
    },
    runtime: {
      lastError: null,
      sendMessage: (..._args) => {},
      onMessage: { addListener: (fn) => listeners.push(fn) },
      _listeners: listeners,
      getURL: (p) => `chrome-extension://test/${p}`
    },
    tabs: { query: () => {}, sendMessage: () => {} },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } }
  };
  return chrome;
}

// ---------------------------------------------------------------------------
// Mock fetch returning canned provider responses.
// ---------------------------------------------------------------------------
//
// Usage: makeMockFetch(handler) where handler(url, init) -> {status?, json?, text?}
// or a plain object/array used as the JSON body of a 200 response.
export function makeMockFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    let res = typeof handler === 'function' ? handler(url, init) : handler;
    if (res && typeof res.then === 'function') res = await res;
    res = res || {};
    const status = res.status ?? 200;
    const body = 'json' in res ? res.json : res;
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() { return body; },
      async text() { return typeof body === 'string' ? body : JSON.stringify(body); }
    };
  };
  fn.calls = calls;
  return fn;
}

// ---------------------------------------------------------------------------
// Core loader: evaluate a source file in a fresh vm context.
// ---------------------------------------------------------------------------
//
// Returns the context's global object, on which all top-level functions and
// `const`/`var` declarations from the source are visible (vm hoists top-level
// declarations onto the context global).
// `source` overrides reading from disk (used by loadBackground to evaluate
// several files as one script); `file` then only names the vm frame.
// `file` may be one filename or a list of them. A list is evaluated one script
// at a time into the same context, the way the browser loads a page's <script>
// tags: same shared global scope, but each file keeps its own identity — see
// runScript for why that matters.
export function loadSource(file, { variant = 'chrome', chrome, fetch, extraGlobals = {}, source } = {}) {
  const files = Array.isArray(file) ? file : [file];

  const sandbox = {
    chrome: chrome || makeMockChrome(),
    fetch: fetch || makeMockFetch({}),
    console,
    Date,
    Math,
    JSON,
    Promise,
    structuredClone,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    encodeURIComponent,
    decodeURIComponent,
    URL,
    URLSearchParams,
    String,
    Number,
    Object,
    Array,
    Error,
    AbortController,
    ...extraGlobals
  };
  // self-reference so `globalThis`/`self` style access works if needed
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const context = vm.createContext(sandbox);
  if (source !== undefined) {
    runScript(context, resolveSourcePath(files[0], variant), source);
  } else {
    evaluateScripts(context, files, { variant });
  }
  return context;
}

// Evaluate each file as its own script into an existing context, in order.
// `expose: false` skips the globalThis epilogue below — for tests that read
// their subject out of the context by running more code in it rather than off
// the global object.
export function evaluateScripts(context, files, { variant = 'chrome', expose = true } = {}) {
  for (const file of files) {
    const path = resolveSourcePath(file, variant);
    runScript(context, path, readFileSync(path, 'utf8'), expose);
  }
  return context;
}

// One script, under its own name.
//
// That name has to be a file: URL. V8 records coverage per script keyed by it,
// and the reporter drops anything it cannot resolve to a path — which is why
// the whole extension read as 0% covered while seven hundred tests drove it.
// Evaluating the files separately rather than as one concatenated string is
// the other half: a bundle can only be attributed to one file, so everything
// after the first would be counted against the wrong line numbers.
//
// The epilogue: top-level `function` and `var` declarations are hoisted onto
// the vm context's global object, but top-level `const`/`let` are NOT — they
// live in the script's lexical scope. The source files declare their consts
// (GRANT_TOOL, PROVIDERS, ...) with `const`, so we append — in the SAME
// script, where those bindings are still in scope — a copy of every top-level
// declared name onto `globalThis`. It goes after the last line of the file so
// it cannot shift the line numbers the coverage above is keyed to. We do NOT
// modify the source file on disk.
function runScript(context, path, code, expose = true) {
  const declared = expose ? topLevelDeclaredNames(code) : [];
  const epilogue = declared.length
    ? `\n;(function(){${declared
        .map(n => `try{globalThis[${JSON.stringify(n)}]=${n}}catch(e){}`)
        .join('')}})();`
    : '';
  vm.runInContext(code + epilogue, context, { filename: pathToFileURL(path).href });
}

// Find top-level (column-0) const/let/var/function declaration names so we can
// re-expose lexical consts onto globalThis after the script runs. Conservative
// on purpose: only matches declarations starting at the beginning of a line.
function topLevelDeclaredNames(code) {
  const names = new Set();
  const re = /^(?:const|let|var|function|async function)\s+([A-Za-z_$][\w$]*)/gm;
  let m;
  while ((m = re.exec(code)) !== null) names.add(m[1]);
  return [...names];
}

// ---------------------------------------------------------------------------
// Which files load into which context
// ---------------------------------------------------------------------------
//
// Read out of the shipped manifests and HTML rather than hand-listed here. The
// lists used to be written out a third time in this file, so adding a shared
// file to the extension left every vm context in the suite one script short —
// the tests then failed on a ReferenceError that says nothing about the real
// mistake. Derive them, and a script added to the manifest is a script the
// tests load.
//
// Chrome's manifest names only `service_worker`, with the rest pulled in by
// background.js's own importScripts() call; Firefox and Apple spell the whole
// list out, and it is the same set, so the Firefox overlay is what gets read.
export function scriptsForContext(context, variant = 'chrome') {
  const dir = VARIANTS[variant] || VARIANTS.chrome;
  if (context === 'content') {
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    return manifest.content_scripts[0].js.slice();
  }
  if (context === 'background') {
    const manifest = JSON.parse(
      readFileSync(join(VARIANTS.firefox, 'manifest.json'), 'utf8')
    );
    return manifest.background.scripts.slice();
  }
  if (context === 'options' || context === 'coaching' || context === 'study-player') {
    const html = readFileSync(join(dir, `${context}.html`), 'utf8');
    return [...html.matchAll(/<script\s+src="([^"]+)"/g)].map(m => m[1]);
  }
  throw new Error(`unknown script context: ${context}`);
}

// Read a context's scripts and join them into one source string, the way the
// browser evaluates them into one shared global scope.
//
// `except` drops the files a given test's stubs cannot support — prefer it to
// `only`, because it keeps picking up anything new the context starts loading.
// `only` is there for the inverse case, where a test wants a deliberately
// minimal context (the content tests run with and without page_context.js).
export function filesForContext(context, { variant = 'chrome', only = null, except = null } = {}) {
  let files = scriptsForContext(context, variant);
  if (only) files = files.filter(f => only.includes(f));
  if (except) files = files.filter(f => !except.includes(f));
  return files;
}

// The same list, read and joined into one string. For tests that assert about
// the source *text* — the ids the page looks up, the strings it must not
// contain. To run a context, pass filesForContext() to loadSource or
// evaluateScripts instead, so each file keeps its own identity.
export function bundleForContext(context, opts = {}) {
  const dir = VARIANTS[opts.variant] || VARIANTS.chrome;
  return filesForContext(context, opts).map(f => readFileSync(join(dir, f), 'utf8')).join('\n;\n');
}

// Convenience: load prompts.js for a variant, over rules.js — the loose/strict
// split reads its stored field through normalizeLooseUntil rather than parsing
// it a second time, and every context that loads prompts.js loads rules.js too.
export function loadPrompts({ variant = 'chrome', ...opts } = {}) {
  return loadSource(['rules.js', 'prompts.js'], { variant, ...opts });
}

// Convenience: load tracking.js for a variant with seeded storage.
// Returns { ctx, chrome } so tests can inspect the backing store.
export function loadTracking({ variant = 'chrome', seed = {} } = {}) {
  const chrome = makeMockChrome(seed);
  const ctx = loadSource('tracking.js', { variant, chrome });
  return { ctx, chrome };
}

// Convenience: load the whole background worker — every script the manifest
// lists for it — into ONE vm context, the way the service worker
// (importScripts) and the native background WebViews (<script> tags) both load
// them. Concatenating is safe because no top-level name is declared in more
// than one of them.
//
// Returns { ctx, chrome, fetch, listeners } where `listeners` exposes the
// handlers background.js registers, so tests can fire an alarm or a tab close
// the way the browser would. Call ctx.handleMessage(msg, sender) to drive the
// message API — `sender` is {tab:{id}} in the extensions and {} on the native
// ports, which is exactly what the session keying turns on.
export function loadBackground({ seed = {}, fetch, sessionArea = false, native = false, userAgent } = {}) {
  const chrome = makeMockChrome(seed);
  const mockFetch = fetch || makeMockFetch({ content: [{ type: 'text', text: 'ok' }] });

  // Opt-in chrome.storage.session (Chrome MV3 / Firefox 140+ / Safari 16.4+);
  // without it background.js takes its .local fallback path, like old Safari.
  if (sessionArea) {
    const sessionStore = {};
    chrome.storage.session = makeStorageArea(sessionStore);
    chrome.storage._sessionStore = sessionStore;
  }

  const listeners = { alarm: null, tabRemoved: null, message: null, beforeNavigate: null, committed: null, historyStateUpdated: null, tabUpdated: null };
  chrome.webNavigation = {
    onBeforeNavigate: { addListener: (fn) => { listeners.beforeNavigate = fn; } },
    onCommitted: { addListener: (fn) => { listeners.committed = fn; } },
    // The in-page navigation an SPA makes with history.pushState: no request,
    // nothing commits, and onCommitted never fires. It is the navigation a
    // page-scoped pass exists to notice, so a mock without it would let a
    // test believe the background had told the tab something it never did.
    onHistoryStateUpdated: { addListener: (fn) => { listeners.historyStateUpdated = fn; } }
  };
  const alarms = [];
  chrome.alarms = {
    create: (name, info) => alarms.push({ name, info }),
    clear: (name) => {
      const i = alarms.findIndex(a => a.name === name);
      if (i !== -1) alarms.splice(i, 1);
    },
    _created: alarms,
    onAlarm: { addListener: (fn) => { listeners.alarm = fn; } }
  };
  // background.js registers more than one onRemoved handler (nav-context
  // cleanup and the session sweep); fire them all, as the browser would.
  const tabRemovedListeners = [];
  listeners.tabRemoved = async (tabId) => {
    for (const fn of tabRemovedListeners) await fn(tabId);
  };
  // Tabs the gate backstop can look up, and the navigations it performs.
  // `_byId` is what chrome.tabs.get answers from — a tab missing from it reads
  // as closed, which is one of the cases the backstop has to stand down for.
  const tabsById = {};
  const tabUpdates = [];
  const tabMessages = [];
  const tabCreates = [];
  // What chrome.tabs.query answers. Empty by default, which is what
  // focusOrCreateTab's "no tab like this is open" path needs; a test that
  // wants the other path pushes a tab onto it.
  const queryResults = [];
  chrome.tabs = {
    query: async () => queryResults.slice(),
    get: async (id) => {
      if (!(id in tabsById)) throw new Error('No tab with id: ' + id);
      return tabsById[id];
    },
    update: async (id, props) => { tabUpdates.push({ id, props }); },
    create: async (props) => { tabCreates.push(props); return { id: 900 + tabCreates.length, ...props }; },
    remove: () => {},
    // Recorded rather than thrown away: the SPA-navigation listener fires a
    // message at the tab, and whether it did is the assertion.
    //
    // The two call shapes answer differently, as the real API does. Awaited
    // with no callback, it rejects — that is a tab with no content script,
    // which the check-in path has to survive. Called with a callback, it
    // reports the same failure through runtime.lastError instead of throwing,
    // so the callback simply fires; that is the fire-and-forget shape.
    sendMessage: (id, message, cb) => {
      tabMessages.push({ id, message });
      if (typeof cb === 'function') {
        cb();
        return Promise.resolve();
      }
      return Promise.reject(new Error('no content script'));
    },
    onRemoved: { addListener: (fn) => { tabRemovedListeners.push(fn); } },
    // The signal the leaving interposition runs on. webNavigation does not
    // fire for chrome:// URLs, so this is the ONLY event that can tell the
    // worker the user is looking at the page they remove us from — a mock
    // without it would let a test believe the listener had been offered a
    // navigation it never saw.
    onUpdated: { addListener: (fn) => { listeners.tabUpdated = fn; } },
    _byId: tabsById,
    _updates: tabUpdates,
    _messages: tabMessages,
    _creates: tabCreates,
    _queryResults: queryResults
  };
  chrome.windows = { update: async () => {} };
  chrome.action = { onClicked: { addListener: () => {} } };
  // Present without the "management" permission, which is the whole reason
  // this is the removal route we can use: uninstallSelf() needs no permission,
  // while management.onDisabled/onUninstalled (which would need one, and would
  // add an install-time warning) can never observe our own removal anyway.
  const uninstallCalls = [];
  chrome.management = {
    uninstallSelf: async (options) => { uninstallCalls.push(options ?? null); },
    _uninstallCalls: uninstallCalls
  };
  // Fire-and-forget in the browser; recorded here so a test can assert the
  // farewell page is registered and, more importantly, that it is not pointed
  // at Intention's own backend (which would make it an uninstall ping).
  chrome.runtime.setUninstallURL = (url) => { chrome.runtime._uninstallURL = url; };
  chrome.runtime.onInstalled = { addListener: () => {} };
  chrome.runtime.onMessage = { addListener: (fn) => { listeners.message = fn; } };
  chrome.runtime.openOptionsPage = () => {};
  // Session (allow) rules are recorded rather than dropped: they are keyed by
  // tab id alone, so a tab holding a pass on two blocked sites has one rule
  // covering one of them, and tests need to see which.
  const sessionRules = [];
  chrome.declarativeNetRequest = {
    getDynamicRules: async () => [],
    updateDynamicRules: async () => {},
    updateSessionRules: async ({ removeRuleIds = [], addRules = [] } = {}) => {
      for (const id of removeRuleIds) {
        const i = sessionRules.findIndex(r => r.id === id);
        if (i !== -1) sessionRules.splice(i, 1);
      }
      sessionRules.push(...addRules);
    },
    _sessionRules: sessionRules
  };

  // `runtime.sendNativeMessage` exists only where a native host is listening —
  // the Safari Web Extension and the iOS/Android WebViews — and that is how the
  // shared background code tells it is running there. Answering nothing keeps
  // the config pull inert, so `native: true` changes only the runtime's shape.
  const extraGlobals = native
    ? { browser: { runtime: { sendNativeMessage: async () => ({}) } } }
    : {};

  // The worker reads navigator.userAgent for one thing only: IS_APPLE_BUILD in
  // providers.js, which decides whether a stored provider key may be honoured.
  // Left absent by default, so the unspecified case is a non-Apple build.
  if (userAgent) extraGlobals.navigator = { userAgent };

  const ctx = loadSource(filesForContext('background'), {
    chrome,
    fetch: mockFetch,
    extraGlobals
  });
  return { ctx, chrome, fetch: mockFetch, listeners };
}

// Convenience: load billing.js the way a page does — after providers.js, whose
// entitlementIsActive/DEFAULT_INTENTION_BACKEND_URL it builds on (options.html
// and coaching.html load them in that order).
//
// `window` decides what the module thinks this build is: a native store bridge
// present means 'store' mode, a Safari user agent with no bridge means
// 'managed', anything else 'byok'. Pass `window` to pick.
export function loadBilling({ variant = 'chrome', fetch, window: win = {}, userAgent = 'Chrome/120' } = {}) {
  const mockFetch = fetch || makeMockFetch({});
  const navigator = { userAgent };

  const ctx = loadSource(['providers.js', 'billing.js'], {
    variant,
    fetch: mockFetch,
    extraGlobals: { window: { ...win, navigator }, navigator, document: undefined }
  });
  return { ctx, fetch: mockFetch };
}

// Convenience: load providers.js with a mock fetch.
// Returns { ctx, fetch } so tests can inspect captured requests.
export function loadProviders({ variant = 'chrome', fetch } = {}) {
  const mockFetch = fetch || makeMockFetch({});
  const ctx = loadSource('providers.js', { variant, fetch: mockFetch });
  return { ctx, fetch: mockFetch };
}
