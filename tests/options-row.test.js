// options.js — the blocked-row controls, and the one rule they all obey.
//
// The settings page runs tighten-free / loosen-deferred: a change that makes
// the rules stricter saves itself the moment you make it, and a change that
// makes them looser is handed to requestLoosening, which offers tomorrow or
// the coach. Both directions are covered here for every control on the row.
//
// options.js is a browser script with no exports and no test-only seams, so it
// is evaluated in a vm against a DOM thin enough to build an element tree in.
// The builders under test only ever create elements, set properties on them
// and attach handlers; nothing here needs layout, selectors or a real event
// loop, and a shim that answers exactly that is smaller and more honest about
// what is being tested than a full jsdom would be.

import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadSource, filesForContext } from './load.js';

// ---- The DOM shim ---------------------------------------------------------

function makeElement(tagName) {
  const classes = new Set();
  const attrs = {};
  const handlers = {};
  const node = {
    tagName,
    children: [],
    style: {},
    hidden: false,
    _handlers: handlers,
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      contains: (c) => classes.has(c),
      toggle: (c, on) => {
        const want = on === undefined ? !classes.has(c) : !!on;
        if (want) classes.add(c); else classes.delete(c);
        return want;
      }
    },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    parentNode: null,
    appendChild: (child) => { child.parentNode = node; node.children.push(child); return child; },
    append: (...kids) => {
      for (const kid of kids) kid.parentNode = node;
      node.children.push(...kids);
    },
    // Enough of a tree to detach from: the part picker closes itself, and the
    // chips repaint by taking away exactly the nodes they put up.
    remove: () => {
      const parent = node.parentNode;
      if (!parent) return;
      parent.children = parent.children.filter(c => c !== node);
      node.parentNode = null;
    },
    // The allowance swaps itself for an unsaved draft of the other type.
    replaceWith: (other) => {
      const parent = node.parentNode;
      if (!parent) return;
      parent.children = parent.children.map(c => (c === node ? other : c));
      other.parentNode = parent;
      node.parentNode = null;
    },
    focus() {},
    addEventListener: (type, fn) => { (handlers[type] = handlers[type] || []).push(fn); },
    querySelector: () => null
  };
  return node;
}

// Depth-first, in document order — which is the order the builders append in,
// so "the first .row-reason-input" is the first question on screen.
function findAll(node, className) {
  const out = [];
  const walk = (n) => {
    if (!n || !n.children) return;
    for (const child of n.children) {
      if (typeof child.className === 'string' && child.className.split(' ').includes(className)) out.push(child);
      walk(child);
    }
  };
  walk(node);
  return out;
}

const find = (node, className) => findAll(node, className)[0];

// Handlers here are async; every caller awaits, so a change that persists is
// settled by the time the assertion runs.
const fire = (node, type) =>
  Promise.all((node._handlers[type] || []).map(fn => fn({ target: node })));

// ---- The context ----------------------------------------------------------

let ctx;
let doc;     // the shim document, so a test can answer getElementById itself
let saved;   // every saveSettings config the page wrote, in order
let gates;   // every loosening it asked for instead (requestLoosening)
let sent;    // every other background message, in order
let config;  // what getConfig answers with

// `host` is what the page's window looks like: the Android bridge publishes
// window.intentionApps, the iOS one window.intentionScreenTime, and a browser
// neither. The section-rule control asks which of the three it is in, so the
// tests have to be able to say.
function load({ host = {} } = {}) {
  saved = [];
  gates = [];
  sent = [];

  const chrome = {
    runtime: {
      getURL: (p) => p,
      lastError: null,
      sendMessage: (msg, cb) => {
        if (msg.action === 'getConfig') return cb(structuredClone(config));
        if (msg.action === 'saveSettings') saved.push(structuredClone(msg.config));
        else sent.push(structuredClone(msg));
        cb({ ok: true });
      }
    },
    storage: { local: { get: (_k, cb) => cb && cb({}), set: (_o, cb) => cb && cb(), remove: (_k, cb) => cb && cb() } }
  };

  doc = {
    addEventListener() {},
    getElementById: () => null,
    createElement: makeElement,
    body: makeElement('body')
  };
  const document = doc;

  // options.html's own <script> list, minus the two the row builders never
  // touch (billing.js needs a paywall DOM, report.js a real event loop).
  // Stated as an exclusion, so a script added to the page reaches these
  // tests without anybody remembering to add it here.
  ctx = loadSource(filesForContext('options', { except: ['billing.js', 'report.js'] }), {
    chrome,
    extraGlobals: {
      document,
      window: host,
      navigator: { userAgent: 'Chrome/120' },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} }
    }
  });

  // Loosening opens a choice between tomorrow and the coach; all these tests
  // need to know is that it was asked for, and what for.
  ctx.requestLoosening = (args) => { gates.push(args); };
}

const noop = async () => {};

beforeEach(() => {
  config = {
    blockedDomains: ['instagram.com'],
    blockedApps: [],
    appLabels: {},
    domainLimits: { 'instagram.com': { maxGrants: 3, passMinutes: 10 } },
    appLimits: {},
    serviceReasons: {}
  };
  load();
});

// ---------------------------------------------------------------------------

describe('the intention', () => {
  const build = (entry = config.domainLimits['instagram.com'], kind = 'domain', target = 'instagram.com') => {
    const li = makeElement('li');
    const fields = makeElement('div');
    ctx.buildRowBody({
      li, fields, target, label: target, limitInfo: entry,
      kind: ctx.ROW_KINDS[kind], serviceReasons: {}, rerender: noop
    });
    return { li, fields };
  };
  const stepper = (fields) => findAll(fields, 'stepper-btn');

  it('shows opens a day and minutes each, named by micro-labels', () => {
    const { fields } = build();
    expect(findAll(fields, 'micro-label').map(l => l.textContent)).toEqual(['Daily allowance', 'Visits per day', 'Minutes per visit']);
    expect(findAll(fields, 'stepper-input').map(i => i.value)).toEqual(['3', '10']);
    expect(find(fields, 'intention-summary').textContent).toContain('30 minutes per day');
  });

  it('shows the daily maximum instead of visit-count controls in time mode', () => {
    const { fields } = build({ intentionMode: 'dailyTime', dailyTimeMinutes: 60 });
    expect(findAll(fields, 'micro-label').map(l => l.textContent))
      .toEqual(['Daily allowance', 'Total minutes per day']);
    expect(stepper(fields)).toHaveLength(2);
    expect(find(fields, 'stepper-input').value).toBe('60');
  });

  it('calls zero opens what it is', () => {
    const { fields } = build({ maxGrants: 0, passMinutes: 10 });
    expect(find(fields, 'intention-summary').textContent).toContain('Blocked outright');
    expect(stepper(fields)[0].disabled).toBe(true);
  });

  it('fewer opens is a tightening — saved directly, nothing asked', async () => {
    const { fields } = build();
    await fire(stepper(fields)[0], 'click');
    expect(gates).toEqual([]);
    expect(saved).toHaveLength(1);
    expect(saved[0].domainLimits['instagram.com']).toMatchObject({ maxGrants: 2, passMinutes: 10 });
  });

  it('shorter opens is a tightening too', async () => {
    const { fields } = build();
    await fire(stepper(fields)[2], 'click');
    expect(gates).toEqual([]);
    expect(saved[0].domainLimits['instagram.com']).toMatchObject({ maxGrants: 3, passMinutes: 9 });
  });

  it('more opens is a loosening — asked for, and not written meanwhile', async () => {
    const { fields } = build();
    await fire(stepper(fields)[1], 'click');
    expect(saved).toEqual([]);
    expect(gates).toHaveLength(1);
    expect(gates[0].changeType).toBe('increase_limit');
    expect(gates[0].currentValue).toEqual({ maxGrants: 3, passMinutes: 10 });
    expect(gates[0].newValue).toEqual({ intentionMode: 'opens', maxGrants: 4, passMinutes: 10 });
  });

  it('longer opens is a loosening too', async () => {
    const { fields } = build();
    await fire(stepper(fields)[3], 'click');
    expect(saved).toEqual([]);
    expect(gates[0].newValue).toEqual({ intentionMode: 'opens', maxGrants: 3, passMinutes: 11 });
  });

  it('accepts a custom whole-minute duration and preserves it through saving', async () => {
    const { fields } = build();
    const input = findAll(fields, 'stepper-input')[1];
    input.value = '7';
    await fire(input, 'change');
    expect(gates).toEqual([]);
    expect(saved[0].domainLimits['instagram.com'].passMinutes).toBe(7);
  });

  it('a step more of daily time is deferred while a step less saves, in fives', async () => {
    config.domainLimits['instagram.com'] = { intentionMode: 'dailyTime', dailyTimeMinutes: 47 };
    let fields = build().fields;
    await fire(stepper(fields)[1], 'click');
    expect(saved).toEqual([]);
    expect(gates[0].newValue.dailyTimeMinutes).toBe(50);
    fields = build().fields;
    await fire(stepper(fields)[0], 'click');
    expect(saved[0].domainLimits['instagram.com'].dailyTimeMinutes).toBe(45);
  });

  it('restores empty inputs and clamps custom minutes to the supported bounds', async () => {
    const { fields } = build();
    const input = findAll(fields, 'stepper-input')[1];
    input.value = '';
    await fire(input, 'change');
    expect(input.value).toBe('10');
    expect(saved).toEqual([]);
    input.value = '99';
    await fire(input, 'change');
    expect(gates[0].newValue.passMinutes).toBe(30);
    // A pending change must not look as if it has already taken effect.
    expect(input.value).toBe('10');
  });

  it('keeps the part rule on the entry when it saves a tightening', async () => {
    config.domainLimits['instagram.com'] = { maxGrants: 3, passMinutes: 10, scope: 'only', parts: ['instagram:reels'] };
    const { fields } = build(config.domainLimits['instagram.com']);
    await fire(stepper(fields)[0], 'click');
    expect(saved[0].domainLimits['instagram.com']).toEqual({
      intentionMode: 'opens', maxGrants: 2, passMinutes: 10, scope: 'only', parts: ['instagram:reels']
    });
  });

  // Same total as a flexible budget is a loosening, so the switch alone would
  // be saved for tomorrow and the row would never show the minutes to lower.
  const chip = (fields, text) => findAll(fields, 'chip').find(c => c.textContent === text);

  it('switching to a daily budget opens an unsaved draft instead of deferring', async () => {
    const { fields } = build();
    await fire(chip(fields, 'Minutes a day'), 'click');
    expect(saved).toEqual([]);
    expect(gates).toEqual([]);
    expect(findAll(fields, 'micro-label').map(l => l.textContent)).toEqual(['Daily allowance', 'Total minutes per day']);
    expect(find(fields, 'stepper-input').value).toBe('30');
    expect(findAll(fields, 'intention-summary').map(n => n.textContent).join(' ')).toContain('Not saved yet');
  });

  it('lowering the draft budget saves the switch straight away', async () => {
    const { fields } = build();
    await fire(chip(fields, 'Minutes a day'), 'click');
    await fire(stepper(fields)[0], 'click');
    expect(gates).toEqual([]);
    expect(saved[0].domainLimits['instagram.com']).toEqual({ intentionMode: 'dailyTime', dailyTimeMinutes: 25, maxGrants: 3, passMinutes: 10 });
  });

  it('saving the draft at the same total asks for it as a loosening', async () => {
    const { fields } = build();
    await fire(chip(fields, 'Minutes a day'), 'click');
    await fire(findAll(fields, 'secondary').find(b => b.textContent === 'Save'), 'click');
    expect(saved).toEqual([]);
    expect(gates[0].newValue).toEqual({ intentionMode: 'dailyTime', dailyTimeMinutes: 30 });
  });

  it('the original chip puts the draft back', async () => {
    const { fields } = build();
    await fire(chip(fields, 'Minutes a day'), 'click');
    await fire(chip(fields, 'Visits a day'), 'click');
    expect(findAll(fields, 'stepper-input').map(i => i.value)).toEqual(['3', '10']);
    expect(saved).toEqual([]);
    expect(gates).toEqual([]);
  });

  it('a switch that is already a tightening still saves at once', async () => {
    config.domainLimits['instagram.com'] = { intentionMode: 'dailyTime', dailyTimeMinutes: 30 };
    const { fields } = build();
    await fire(chip(fields, 'Visits a day'), 'click');
    expect(saved[0].domainLimits['instagram.com']).toMatchObject({ intentionMode: 'opens', maxGrants: 3, passMinutes: 10 });
  });

  it('an app row asks through the app change type', async () => {
    config.appLimits = { 'com.instagram.android': { maxGrants: 1, passMinutes: 5 } };
    const { fields } = build(config.appLimits['com.instagram.android'], 'app', 'com.instagram.android');
    await fire(stepper(fields)[1], 'click');
    expect(gates[0].changeType).toBe('increase_app_limit');
    expect(gates[0].isApp).toBe(true);
  });

  it('folds parts and purpose away under one disclosure', () => {
    const { li } = build();
    const more = find(li, 'row-more');
    expect(more.tagName).toBe('details');
    expect(more.children[0].textContent).toBe('Website rules and reasons');
    expect(find(more, 'row-reasons')).toBeDefined();
  });
});

describe('the two site-specific answers', () => {
  const build = (target = 'instagram.com', label = 'instagram.com', kind = 'domain') =>
    ctx.buildRowReasonFields(target, label, ctx.ROW_KINDS[kind], config.serviceReasons, [], noop);

  it('is two labelled boxes in the row, not a collapsed disclosure', () => {
    const wrap = build();
    const labels = findAll(wrap, 'row-reason-label').map(l => l.textContent);
    expect(labels).toEqual(["Why you're blocking it", 'Why you need it']);
    expect(findAll(wrap, 'row-reason-input')).toHaveLength(2);
    // The visible caption repeats down the page; the accessible one doesn't.
    expect(findAll(wrap, 'row-reason-input')[1].getAttribute('aria-label'))
      .toBe('Why you need it: instagram.com');
  });

  it('says where an answer is shared, because editing here edits there', () => {
    const wrap = ctx.buildRowReasonFields(
      'instagram.com', 'instagram.com', ctx.ROW_KINDS.domain, {},
      [{ target: 'com.instagram.android', label: 'the Instagram app' }], noop
    );
    expect(find(wrap, 'row-reason-shared').textContent)
      .toContain('Shared with the Instagram app');
  });

  // There is no weak moment to guard against before anything exists, which is
  // the same reason the coach-context card's first write is direct.
  it('the first write of a field is direct', async () => {
    const wrap = build();
    const purpose = findAll(wrap, 'row-reason-input')[0];
    purpose.value = 'It eats my evenings.';
    await fire(purpose, 'change');

    expect(gates).toEqual([]);
    expect(saved).toHaveLength(1);
    expect(saved[0].serviceReasons['instagram.com'].purpose).toBe('It eats my evenings.');
  });

  // They only change what the coach reads, and the coach is paid for, so an
  // edit is applied at once rather than deferred.
  it('every edit after that is applied directly', async () => {
    config.serviceReasons = { 'instagram.com': { purpose: 'It eats my evenings.', updatedAt: 1 } };
    load();

    const wrap = ctx.buildRowReasonFields(
      'instagram.com', 'instagram.com', ctx.ROW_KINDS.domain, config.serviceReasons, [], noop
    );
    const purpose = findAll(wrap, 'row-reason-input')[0];
    expect(purpose.value).toBe('It eats my evenings.');

    purpose.value = 'Actually it is fine.';
    await fire(purpose, 'change');

    expect(gates).toEqual([]);
    const change = sent.find(m => m.action === 'applySettingChange');
    expect(change).toMatchObject({
      changeType: 'edit_site_purpose', domain: 'instagram.com', newValue: 'Actually it is fine.'
    });
  });

  // The two fields are independent: an answered "why you're blocking it" must
  // not put a gate in front of a blank "why you need it".
  it('the two fields count their first write separately', async () => {
    config.serviceReasons = { 'instagram.com': { purpose: 'It eats my evenings.', updatedAt: 1 } };
    load();

    const wrap = ctx.buildRowReasonFields(
      'instagram.com', 'instagram.com', ctx.ROW_KINDS.domain, config.serviceReasons, [], noop
    );
    const legitimate = findAll(wrap, 'row-reason-input')[1];
    legitimate.value = 'One specific DM.';
    await fire(legitimate, 'change');

    expect(gates).toEqual([]);
    expect(saved[0].serviceReasons['instagram.com']).toEqual({
      purpose: 'It eats my evenings.',
      legitimateUse: 'One specific DM.',
      updatedAt: expect.any(Number)
    });
  });

  it('does nothing at all when the text comes back unchanged', async () => {
    config.serviceReasons = { 'instagram.com': { purpose: 'It eats my evenings.', updatedAt: 1 } };
    load();

    const wrap = ctx.buildRowReasonFields(
      'instagram.com', 'instagram.com', ctx.ROW_KINDS.domain, config.serviceReasons, [], noop
    );
    const purpose = findAll(wrap, 'row-reason-input')[0];
    purpose.value = '  It eats my evenings.  ';
    await fire(purpose, 'change');

    expect(gates).toEqual([]);
    expect(saved).toEqual([]);
  });

  it('reads the stored answer through the service key, not the target', () => {
    config.serviceReasons = { 'instagram.com': { legitimateUse: 'One specific DM.', updatedAt: 1 } };
    load();
    // serviceKeyFor folds the app onto the site's answer — same service.
    const wrap = ctx.buildRowReasonFields(
      'com.instagram.android', 'the Instagram app', ctx.ROW_KINDS.app,
      config.serviceReasons, [], noop
    );
    expect(findAll(wrap, 'row-reason-input')[1].value).toBe('One specific DM.');
  });
});

// The suggestion chips live in the add dialog now, but the wizard's site and
// app steps have always had a chip grid inline under their "+ Add" button — so
// opening the dialog from the wizard drew the same twelve suggestions on top
// of the twelve already on screen.
describe('the add dialog and the wizard do not both show suggestions', () => {
  function openFrom({ inWizard }) {
    const setupView = makeElement('main');
    setupView.hidden = !inWizard;
    const suggestions = makeElement('div');
    const modal = makeElement('div');
    modal.hidden = true;
    modal.querySelector = (sel) => (sel === '.add-modal-suggestions' ? suggestions : null);
    const input = makeElement('input');
    input.focus = () => {};

    doc.getElementById = (id) => ({
      'setup-view': setupView,
      'add-site-modal': modal,
      'domain-input': input
    }[id] || null);
    doc.activeElement = null;

    ctx.openAddModal('add-site-modal', 'domain-input');
    return { modal, suggestions };
  }

  it('hides the dialog copy while the wizard is on screen', () => {
    const { modal, suggestions } = openFrom({ inWizard: true });
    expect(modal.hidden).toBe(false);
    expect(suggestions.hidden).toBe(true);
  });

  it('shows them in settings, where the dialog is the only place they are', () => {
    const { suggestions } = openFrom({ inWizard: false });
    expect(suggestions.hidden).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Parts of the site.
//
// The scope toggle and the chips under it. Everything here is about the row's
// one rule applied to a control where the DIRECTION of an edit is not obvious
// from the gesture: adding a part to an 'only' list blocks MORE, and adding
// the same part to an 'except' list blocks LESS. parts.js answers that
// (partEditIsLoosening) and these assert that the row asks it rather than
// guessing.
// ---------------------------------------------------------------------------

describe('the parts-of-the-site control', () => {
  const build = (entry, label = 'instagram.com') =>
    ctx.buildRowPartsField('instagram.com', label, entry, ctx.ROW_KINDS.domain, noop);

  const scopeButtons = (field) => findAll(field, 'row-scope-btn');
  const pressed = (field) => scopeButtons(field)
    .filter(b => b.getAttribute('aria-pressed') === 'true')
    .map(b => b.textContent);
  const helperText = (field) => find(field, 'row-parts-helper').textContent;
  const chipLabels = (field) => findAll(field, 'row-part-chip')
    .map(c => c.children[0].textContent);

  it('offers the three scopes as a named group with the stored one pressed', () => {
    const field = build({ scope: 'only', parts: ['instagram:reels'] });
    const group = find(field, 'row-scope-toggle');
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-label')).toBe('Which parts of instagram.com are blocked');
    expect(scopeButtons(field).map(b => b.textContent))
      .toEqual(['Block everything', 'Block selected parts', 'Allow selected parts']);
    expect(pressed(field)).toEqual(['Block selected parts']);
  });

  it('opens on "All of it" for every row written before this existed', () => {
    const field = build({ maxGrants: 3, passMinutes: 10 });
    expect(pressed(field)).toEqual(['Block everything']);
    // Nothing to list and nothing to explain until a scope is chosen.
    expect(find(field, 'row-parts-helper').hidden).toBe(true);
  });

  it('lists the stored parts by the names parts.js gives them', () => {
    const field = build({ scope: 'except', parts: ['reddit:sub:rust', 'path:/reels/*'] });
    expect(chipLabels(field)).toEqual(['r/rust', 'address /reels/*']);
  });

  // THE copy fix. An empty 'only' list fails CLOSED — resolvePartVerdict gates
  // everything and hasPartRule answers false, so the host keeps its redirect
  // rule. The first draft of this line said "nothing on instagram.com is
  // blocked at all", which is the exact opposite of what the code does, and a
  // blocker that lies about which way it failed is worse than one that fails.
  it('tells the truth about an empty list: the site is still blocked', async () => {
    const field = build({ maxGrants: 3 });
    await fire(scopeButtons(field)[1], 'click');
    expect(helperText(field)).toBe(
      'Nothing listed yet, so all of instagram.com is still blocked. Add a part to say which bit you mean.'
    );
    // The other empty scope says the same thing, because it means the same
    // thing: nothing is carved out, so nothing is open.
    const other = build({ maxGrants: 3 });
    await fire(scopeButtons(other)[2], 'click');
    expect(helperText(other)).toBe('Nothing listed yet, so all of instagram.com is blocked.');
  });

  // Choosing a scope with nothing in it changes nothing about what is blocked,
  // so there is nothing to save and nothing to argue with the coach about.
  it('writes nothing, and asks nothing, until the scope names a part', async () => {
    const field = build({ maxGrants: 3 });
    await fire(scopeButtons(field)[1], 'click');
    expect(saved).toEqual([]);
    expect(gates).toEqual([]);
    expect(pressed(field)).toEqual(['Block selected parts']);
  });

  it.each([[1, 'only'], [2, 'except']])('opens the picker immediately for a new %s scope and requests the selected part', async (buttonIndex, scope) => {
    const field = build({ maxGrants: 3 });
    await fire(scopeButtons(field)[buttonIndex], 'click');
    const picker = doc.body.children.at(-1);
    expect(picker.className).toBe('add-modal part-picker-modal');
    const dialog = find(picker, 'add-modal-box');
    expect(dialog.getAttribute('aria-labelledby')).toBe(dialog.children[0].children[0].id);
    await fire(findAll(picker, 'part-picker-option')[0], 'click');
    expect(doc.body.children).not.toContain(picker);
    expect(gates[0].newValue).toEqual({ scope, parts: ['instagram:reels'] });
  });

  it('explains what each scope means once it has something to act on', () => {
    expect(helperText(build({ scope: 'only', parts: ['instagram:reels'] })))
      .toBe('Only the parts below are blocked. Everything else on instagram.com stays open.');
    expect(helperText(build({ scope: 'except', parts: ['instagram:dms'] })))
      .toBe('All of instagram.com is blocked except the parts below.');
  });

  describe('the direction of an edit', () => {
    // Every one of these is the same sentence applied four ways: any edit that
    // leaves LESS of the site blocked goes through the coach, and every other
    // edit saves itself.
    it('gates the first carve-out out of a fully blocked site', async () => {
      const field = build({ maxGrants: 3 });
      await fire(scopeButtons(field)[1], 'click');
      await fire(find(field, 'row-parts-add'), 'click');
      const picker = doc.body.children.at(-1);
      await fire(findAll(picker, 'part-picker-option')[0], 'click');
      // The picker closes behind the pick — it is the row's control, not a
      // panel that stays up.
      expect(doc.body.children).not.toContain(picker);

      expect(saved).toEqual([]);
      expect(gates).toHaveLength(1);
      expect(gates[0].changeType).toBe('narrow_block_scope');
      expect(gates[0].newValue).toEqual({ scope: 'only', parts: ['instagram:reels'] });
      expect(gates[0].currentValue).toEqual({ scope: 'all', parts: [] });
      expect(gates[0].title).toBe('Block less of instagram.com?');
      expect(gates[0].subtitle).toContain('Right now all of instagram.com');
      expect(gates[0].subtitle).toContain("You're asking for only Reels on instagram.com");
    });

    it('saves a part ADDED to an only list, because it blocks more', async () => {
      const field = build({ maxGrants: 3, scope: 'only', parts: ['instagram:reels'] });
      await fire(find(field, 'row-parts-add'), 'click');
      const picker = doc.body.children.at(-1);
      const explore = findAll(picker, 'part-picker-option').find(b => b.textContent === 'Explore');
      await fire(explore, 'click');

      expect(gates).toEqual([]);
      expect(saved).toHaveLength(1);
      expect(saved[0].domainLimits['instagram.com'].parts)
        .toEqual(['instagram:reels', 'instagram:explore']);
    });

    it('gates a part REMOVED from an only list, because it blocks less', async () => {
      const field = build({ maxGrants: 3, scope: 'only', parts: ['instagram:reels', 'instagram:explore'] });
      await fire(find(field, 'row-part-chip-remove'), 'click');
      expect(saved).toEqual([]);
      expect(gates).toHaveLength(1);
      expect(gates[0].newValue).toEqual({ scope: 'only', parts: ['instagram:explore'] });
      // Reverted meanwhile: nothing changes until the coach agrees.
      expect(chipLabels(field)).toEqual(['Reels', 'Explore']);
    });

    it('gates a part ADDED to an except list, and saves one removed from it', async () => {
      const added = build({ maxGrants: 3, scope: 'except', parts: ['instagram:dms'] });
      await fire(find(added, 'row-parts-add'), 'click');
      await fire(findAll(doc.body.children.at(-1), 'part-picker-option')[0], 'click');
      expect(gates).toHaveLength(1);
      expect(saved).toEqual([]);

      gates.length = 0;
      const removed = build({ maxGrants: 3, scope: 'except', parts: ['instagram:dms', 'instagram:reels'] });
      await fire(find(removed, 'row-part-chip-remove'), 'click');
      expect(gates).toEqual([]);
      expect(saved).toHaveLength(1);
      expect(saved[0].domainLimits['instagram.com'].parts).toEqual(['instagram:reels']);
    });

    // Going back to "block all of it" is the tightening every other control on
    // the row treats the same way: free, immediate, no conversation.
    it('saves a return to "All of it" and deletes both keys', async () => {
      const field = build({ maxGrants: 3, scope: 'only', parts: ['instagram:reels'] });
      await fire(scopeButtons(field)[0], 'click');
      expect(gates).toEqual([]);
      expect(saved).toHaveLength(1);
      const entry = saved[0].domainLimits['instagram.com'];
      expect('scope' in entry).toBe(false);
      expect('parts' in entry).toBe(false);
    });

    // 'only' and 'except' cannot be compared by list membership — the same two
    // ids mean opposite things on either side of the switch — so parts.js
    // answers "unprovable" and the row asks.
    it('gates a switch between only and except', async () => {
      const field = build({ maxGrants: 3, scope: 'only', parts: ['instagram:reels'] });
      await fire(scopeButtons(field)[2], 'click');
      expect(saved).toEqual([]);
      expect(gates).toHaveLength(1);
      expect(gates[0].newValue).toEqual({ scope: 'except', parts: ['instagram:reels'] });
    });
  });

  describe('the picker', () => {
    // A scope with nothing under it is not a state storage can hold — an empty
    // list collapses to no rule — so a fresh row reaches it the way the user
    // does, by choosing the scope first.
    const open = async (entry = { maxGrants: 3 }) => {
      const field = build(entry);
      if (pressed(field)[0] === 'Block everything') await fire(scopeButtons(field)[1], 'click');
      else find(field, 'row-parts-add')._handlers.click[0]({});
      return { field, picker: doc.body.children.at(-1) };
    };

    // The corollary, and the reason the picker can assume a scope: there is no
    // way to open it while the whole site is blocked.
    it('cannot be opened at all while the scope is "All of it"', () => {
      const field = build({ maxGrants: 3 });
      expect(find(field, 'row-parts-add').hidden).toBe(true);
    });

    it('offers the catalogue for the service the row is for', async () => {
      const { picker } = await open();
      const labels = findAll(picker, 'part-picker-option').map(b => b.textContent);
      expect(labels).toContain('Reels');
      expect(labels).toContain('Direct messages');
      // A parameterised part is offered under its picker name, not under a
      // label that needs an argument it does not have yet.
      expect(labels).not.toContain('undefined');
    });

    it('shows a part already on the list, disabled rather than missing', async () => {
      const { picker } = await open({ maxGrants: 3, scope: 'only', parts: ['instagram:reels'] });
      const reels = findAll(picker, 'part-picker-option').find(b => b.textContent === 'Reels');
      expect(reels.disabled).toBe(true);
      expect(reels.getAttribute('aria-disabled')).toBe('true');
    });

    it('accepts a hand-written address, and refuses something that is not one', async () => {
      const { picker } = await open();
      const custom = findAll(picker, 'input-group')[0];
      const input = custom.children.find(c => c.tagName === 'input');
      const addBtn = custom.children.find(c => c.tagName === 'button');

      input.value = 'not an address';
      await fire(addBtn, 'click');
      expect(gates).toEqual([]);
      expect(saved).toEqual([]);
      expect(doc.body.children).toContain(picker); // still open, with an error

      input.value = '/reels/*';
      await fire(addBtn, 'click');
      expect(gates).toHaveLength(1);
      expect(gates[0].newValue).toEqual({ scope: 'only', parts: ['path:/reels/*'] });
    });

    // X serves "For You" and "Following" from the same /home, so they are not
    // separate parts. Saying so in the picker is the only honest place: the
    // alternative is a part that silently never matches.
    it('says outright what X cannot distinguish', async () => {
      const field = ctx.buildRowPartsField('x.com', 'x.com', { maxGrants: 3 }, ctx.ROW_KINDS.domain, noop);
      await fire(findAll(field, 'row-scope-btn')[1], 'click');
      find(field, 'row-parts-add')._handlers.click[0]({});
      const picker = doc.body.children.at(-1);
      const note = find(picker, 'part-picker-note');
      expect(note.textContent).toContain("can't tell them apart");
    });
  });

  it('is offered on both kinds of row', () => {
    expect(ctx.ROW_KINDS.app.hasParts).toBe(true);
    expect(ctx.ROW_KINDS.domain.hasParts).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The same control on an app row
// ---------------------------------------------------------------------------
//
// The feature the user asked for by name ("removal of reels from the instagram
// app") and the reason it needs its own suite: the answer comes from reading
// somebody else's screen rather than from the address bar, so it exists on
// Android, only for the packages AppParts.kt has a table for, and never on
// iOS — and every one of those three has to be true in the UI as well as in
// the Kotlin, or the row is describing a rule that does not bind.

const ANDROID = { intentionApps: {} };
const IOS = { intentionScreenTime: {} };

// The Kotlin table, read from the file that ships it. The JS mirror in
// options-rows.js exists because the APK's table cannot be asked anything from
// a web page; this test is what stops the duplicate from drifting, which is the
// only thing that makes duplicating it acceptable at all.
function kotlinAppParts() {
  const src = readFileSync(
    new URL('../Intention Android/app/src/main/java/uk/co/maybeitssoftware/intention/AppParts.kt', import.meta.url),
    'utf8'
  );
  const table = src.slice(src.indexOf('APP_PARTS: Map<String, List<PartSignal>>'));
  const out = {};
  let current = null;
  for (const line of table.split('\n')) {
    const pkg = /^\s*"([a-z0-9_.]+)" to listOf\(/.exec(line);
    if (pkg) { current = pkg[1]; out[current] = out[current] || []; continue; }
    const part = /partId = "([^"]+)"/.exec(line);
    if (part && current && !out[current].includes(part[1])) out[current].push(part[1]);
  }
  return out;
}

// What AppParts.verdict() answers for a screen it could not name, read out of
// the file that ships that decision.
//
// The row's degradation copy is that answer written in the user's words, and
// words are the only half of it this page can hold — the behaviour itself is
// in the APK. So the sentence is checked against the behaviour rather than
// against a previous version of itself: a string pin cannot tell a sentence
// that is RIGHT from one that is merely UNCHANGED, and this table has already
// been wrong in exactly that way. It promised an unrecognised screen would let
// you through on an 'only' rule; the Kotlin stopped doing that; the test that
// pinned the promise is what kept it on screen, pointing someone at the option
// they thought was the cautious one and handing them a wholly blocked app.
//
// Returns the tail of verdict() — everything after the branch that handles a
// screen we DID recognise, which is case 4, "could not tell" — parsed for the
// two things the copy depends on: whether it gates, and whether it looks at
// the scope at all before deciding.
function kotlinUnrecognisedVerdict() {
  const src = readFileSync(
    new URL('../Intention Android/app/src/main/java/uk/co/maybeitssoftware/intention/AppParts.kt', import.meta.url),
    'utf8'
  );
  const closeOf = (text, from) => {
    let depth = 0;
    for (let i = from; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}' && --depth === 0) return i;
    }
    return -1;
  };
  const start = src.indexOf('fun verdict(rule: PartRule');
  if (start < 0) throw new Error('AppParts.kt no longer declares fun verdict(rule: PartRule ...)');
  const open = src.indexOf('{', start);
  const body = src.slice(open + 1, closeOf(src, open));
  const recognised = body.indexOf('if (detected != null)');
  if (recognised < 0) throw new Error('AppParts.kt verdict() no longer branches on a recognised screen');
  const afterRecognised = closeOf(body, body.indexOf('{', recognised));
  // Comments are prose about the decision, not the decision — and this test is
  // reading Kotlin with a regex, so it gets to look at as little of it as
  // possible.
  const tail = body
    .slice(afterRecognised + 1)
    .split('\n')
    .filter(line => !line.trim().startsWith('//'))
    .join('\n');
  return {
    gated: /gated\s*=\s*true/.test(tail),
    // Whether the answer depends on which scope was chosen. One return, no
    // branch, no scope constant: both scopes get the same answer.
    perScope: /\bif\b/.test(tail) || /SCOPE_(ONLY|EXCEPT)/.test(tail)
  };
}

describe('section rules on an app row', () => {
  const build = (target, label, entry = { maxGrants: 3 }) =>
    ctx.buildRowPartsField(target, label, entry, ctx.ROW_KINDS.app, noop);

  const scopeButtons = (field) => findAll(field, 'row-scope-btn');
  const helperText = (field) => find(field, 'row-parts-helper').textContent;

  it('offers the same three scopes for a package Android can see inside', () => {
    load({ host: ANDROID });
    const field = build('com.instagram.android', 'Instagram');
    expect(scopeButtons(field).map(b => b.textContent))
      .toEqual(['Block everything', 'Block selected parts', 'Allow selected parts']);
    expect(find(field, 'row-parts-unavailable')).toBeUndefined();
  });

  // The picker resolves a package onto its website (serviceKeyFor), so the
  // vocabulary is one list shared with the browser — "only Reels" means the
  // same thing in Chrome and in the app.
  it('offers only the sections the shipped table can actually recognise', async () => {
    load({ host: ANDROID });
    const field = build('com.instagram.android', 'Instagram');
    await fire(scopeButtons(field)[1], 'click');
    find(field, 'row-parts-add')._handlers.click[0]({});
    const picker = doc.body.children.at(-1);
    const labels = findAll(picker, 'part-picker-option').map(b => b.textContent);
    expect(labels).toEqual(['Reels', 'Explore', 'Stories', 'Direct messages', 'Home feed']);
    // Posts is in the web catalogue and NOT in the Kotlin table: nothing in
    // the app would ever answer with it, so a rule naming it could only ever
    // block the whole app.
    expect(labels).not.toContain('Posts');
  });

  // An address rule is a match against a URL, and there are no URLs inside an
  // app. Offering the box would be offering a way to blank the rule.
  it('does not offer the hand-written address box', async () => {
    load({ host: ANDROID });
    const field = build('com.instagram.android', 'Instagram');
    await fire(scopeButtons(field)[1], 'click');
    find(field, 'row-parts-add')._handlers.click[0]({});
    const picker = doc.body.children.at(-1);
    const captions = findAll(picker, 'micro-label').map(p => p.textContent);
    expect(captions).not.toContain('Or match an address yourself');
    expect(findAll(picker, 'input-group')).toHaveLength(0);
  });

  it('saves a tightening and gates a loosening, exactly as a site row does', async () => {
    load({ host: ANDROID });
    const field = build('com.instagram.android', 'Instagram', { maxGrants: 3, scope: 'only', parts: ['instagram:reels'] });
    await fire(find(field, 'row-parts-add'), 'click');
    const explore = findAll(doc.body.children.at(-1), 'part-picker-option')
      .find(b => b.textContent === 'Explore');
    await fire(explore, 'click');
    expect(gates).toEqual([]);
    expect(saved).toHaveLength(1);
    expect(saved[0].appLimits['com.instagram.android'].parts)
      .toEqual(['instagram:reels', 'instagram:explore']);

    await fire(find(field, 'row-part-chip-remove'), 'click');
    expect(gates).toHaveLength(1);
    expect(gates[0].changeType).toBe('narrow_app_block_scope');
    expect(gates[0].isApp).toBe(true);
    expect(gates[0].appLabel).toBe('Instagram');
  });

  // The copy has to match what the native side does on the day the app ships a
  // release we cannot read, and the two scopes degrade in opposite directions.
  describe('what it says about failing', () => {
    it('promises nothing an app update cannot take away', async () => {
      load({ host: ANDROID });
      const field = build('com.instagram.android', 'Instagram');
      const note = find(field, 'row-info-note');
      expect(note.textContent).toContain('best-effort');
      expect(note.textContent).toContain('depends on the version of the app');
      // The fail-closed half, in the user's words: a section this build cannot
      // recognise blocks the whole app rather than opening it.
      expect(note.textContent).toContain('blocks the whole app rather than opening it');
    });

    // Both scopes, because they used to fail in OPPOSITE directions and this
    // row said so. AppParts.verdict() now gates for either one when it cannot
    // recognise the screen, so a caveat still promising "it lets you through"
    // on an `only` rule would send someone to the softer-looking option and
    // hand them a wholly blocked app. Neither sentence may say that again, and
    // both have to name the way out — a gated app still opens the coach.
    it('says which way each scope fails, once that scope is chosen', async () => {
      load({ host: ANDROID });
      for (const [scope, parts] of [['except', ['instagram:dms']], ['only', ['instagram:reels']]]) {
        const field = build('com.instagram.android', 'Instagram', { maxGrants: 3, scope, parts });
        const caveat = find(field, 'row-parts-caveat').textContent;
        expect(caveat).toContain('the whole app stays blocked');
        expect(caveat).toContain('Your coach still opens');
        expect(caveat).not.toContain('lets you through');
        expect(caveat).not.toContain('softer');
      }
    });

    // The same claim, checked against the thing that makes it true rather than
    // against itself. verdict()'s "could not tell what this screen is" answer
    // is one return with no scope in it — both scopes gate — so both sentences
    // have to describe a blocked app, and neither may offer a way through the
    // app will not give. Fails if the copy goes back to promising one, and
    // fails if the Kotlin goes back to fail-open under copy that says
    // otherwise: either way the row would be describing a rule that does not
    // bind.
    it('agrees with what AppParts.kt does on a screen it cannot name', () => {
      const answer = kotlinUnrecognisedVerdict();
      expect(answer.gated).toBe(true);
      expect(answer.perScope).toBe(false);

      load({ host: ANDROID });
      for (const [scope, parts] of [['only', ['instagram:reels']], ['except', ['instagram:dms']]]) {
        const field = build('com.instagram.android', 'Instagram', { maxGrants: 3, scope, parts });
        const caveat = find(field, 'row-parts-caveat').textContent;
        expect(caveat).toMatch(/the whole app stays blocked/);
        expect(caveat).not.toMatch(/lets you through|stays open|opens anyway/);
      }
    });

    it('says nothing of the sort on a site row, where the address is exact', () => {
      load({ host: ANDROID });
      const field = ctx.buildRowPartsField(
        'instagram.com', 'instagram.com', { maxGrants: 3, scope: 'only', parts: ['instagram:reels'] },
        ctx.ROW_KINDS.domain, noop
      );
      expect(find(field, 'row-parts-caveat').hidden).toBe(true);
    });

    it('speaks about an app rather than a website throughout', async () => {
      load({ host: ANDROID });
      const field = build('com.google.android.youtube', 'YouTube', { maxGrants: 3, scope: 'except', parts: ['youtube:subs'] });
      expect(find(field, 'micro-label').textContent).toBe('What to block in this app');
      expect(helperText(field)).toBe('All of YouTube is blocked except the sections below.');
      expect(find(field, 'row-parts-add').textContent).toBe('Choose a section');
    });
  });

  // The two refusals. Both say why, in the field where the control would have
  // been: a control that is simply missing teaches nobody anything, and one
  // that is present and cannot bind is worse.
  it('refuses a package the shipped table cannot see inside, and says so', () => {
    load({ host: ANDROID });
    const field = build('com.zhiliaoapp.musically', 'TikTok');
    expect(scopeButtons(field)).toHaveLength(0);
    const note = find(field, 'row-parts-unavailable');
    expect(note.textContent).toContain('Sections are not available for TikTok yet');
    expect(note.textContent).toContain('All of TikTok is blocked, as before.');
  });

  // No bridge at all is the same answer as a package we cannot see inside of,
  // and deliberately so: the table is read by the Android accessibility
  // service, so without that host there is nothing on the other end of the
  // rule. An offered control that cannot bind is the one thing this field must
  // never be.
  it('refuses it with no native host at all', () => {
    load();
    const field = build('com.instagram.android', 'Instagram');
    expect(scopeButtons(field)).toHaveLength(0);
    expect(find(field, 'row-parts-unavailable')).toBeDefined();
  });

  it('never offers it on iOS, and explains that it is Screen Time, not a gap', () => {
    load({ host: IOS });
    const field = build('com.instagram.android', 'Instagram');
    expect(scopeButtons(field)).toHaveLength(0);
    const note = find(field, 'row-parts-unavailable');
    expect(note.textContent).toContain('Screen Time');
    expect(note.textContent).toContain('not possible here');
  });

  // The duplicate, kept honest. If the Kotlin grows an app or a signal and this
  // list does not, the settings page either hides a rule that would work or
  // offers one that cannot — and nothing else in the repo would notice.
  it('offers exactly what AppParts.kt can detect, package for package', () => {
    load({ host: ANDROID });
    const kotlin = kotlinAppParts();
    expect(Object.keys(kotlin).length).toBeGreaterThan(0);
    expect(Object.keys(ctx.APP_PART_IDS).sort()).toEqual(Object.keys(kotlin).sort());
    for (const [pkg, ids] of Object.entries(kotlin)) {
      expect([...ctx.APP_PART_IDS[pkg]].sort()).toEqual([...new Set(ids)].sort());
    }
  });
});

// ---------------------------------------------------------------------------

describe('always-allowed accounts', () => {
  const build = (entry, target = 'instagram.com') =>
    ctx.buildRowAccountsField(target, target, entry, noop);
  const chipLabels = (field) => findAll(field, 'row-part-chip').map(c => c.children[0].textContent);
  const typeAndAdd = async (field, text) => {
    const group = find(field, 'row-accounts-input');
    group.children[0].value = text;
    await fire(group.children[1], 'click');
  };

  it('lists the stored accounts and says what they open', () => {
    const field = build({ maxGrants: 3, allowedAccounts: ['natgeo', 'nasa'] });
    expect(chipLabels(field)).toEqual(['@natgeo', '@nasa']);
    expect(find(field, 'row-parts-helper').textContent)
      .toContain('@natgeo and @nasa are always allowed on instagram.com');
  });

  it('is only offered on a site whose addresses name an account', () => {
    const body = (target, kind) => {
      const li = makeElement('li');
      ctx.buildRowBody({
        li, fields: makeElement('div'), target, label: target,
        limitInfo: { maxGrants: 3 }, kind, serviceReasons: {}, rerender: noop
      });
      return li;
    };
    expect(find(body('instagram.com', ctx.ROW_KINDS.domain), 'row-accounts-field')).toBeTruthy();
    expect(find(body('youtube.com', ctx.ROW_KINDS.domain), 'row-accounts-field')).toBeTruthy();
    expect(find(body('reddit.com', ctx.ROW_KINDS.domain), 'row-accounts-field')).toBeUndefined();
    expect(find(body('com.instagram.android', ctx.ROW_KINDS.app), 'row-accounts-field')).toBeUndefined();
  });

  it('saves an account taken off straight away, because it blocks more', async () => {
    config.domainLimits['instagram.com'] = { maxGrants: 3, allowedAccounts: ['natgeo', 'nasa'] };
    const field = build(config.domainLimits['instagram.com']);
    await fire(findAll(field, 'row-part-chip-remove')[0], 'click');
    expect(gates).toEqual([]);
    expect(saved).toHaveLength(1);
    expect(saved[0].domainLimits['instagram.com'].allowedAccounts).toEqual(['nasa']);
  });

  it('deletes the key when the last account comes off', async () => {
    config.domainLimits['instagram.com'] = { maxGrants: 3, allowedAccounts: ['natgeo'] };
    const field = build(config.domainLimits['instagram.com']);
    await fire(find(field, 'row-part-chip-remove'), 'click');
    expect('allowedAccounts' in saved[0].domainLimits['instagram.com']).toBe(false);
  });

  it('asks before putting one on, whether typed or pasted as a link', async () => {
    const field = build({ maxGrants: 3 });
    await typeAndAdd(field, 'https://www.instagram.com/NatGeo/');
    expect(saved).toEqual([]);
    expect(gates).toHaveLength(1);
    expect(gates[0]).toMatchObject({
      changeType: 'allow_accounts',
      domain: 'instagram.com',
      currentValue: [],
      newValue: ['natgeo'],
      title: 'Always allow @natgeo?'
    });
  });

  it('carries additions already waiting for tomorrow, so a second does not cancel the first', async () => {
    config.pendingChanges = [{ changeType: 'allow_accounts', domain: 'instagram.com', newValue: ['nasa'], effectiveAt: 1 }];
    const field = build({ maxGrants: 3 });
    await typeAndAdd(field, '@natgeo');
    expect(gates[0].newValue).toEqual(['nasa', 'natgeo']);
  });

  it('refuses something that is not an account on this site, and asks nothing', async () => {
    const field = build({ maxGrants: 3 });
    await typeAndAdd(field, 'reels');
    await typeAndAdd(field, 'https://www.youtube.com/@natgeo');
    expect(gates).toEqual([]);
    expect(saved).toEqual([]);
    expect(find(field, 'int-pw-error').hidden).toBe(false);
  });
});

// Reddit's "Add subreddit" / "Add post" once sat crooked beside their boxes
// while Instagram's "Add account" lined up: the CSS that lays out the typed
// entry was keyed on the accounts list's own class, so the Reddit lists fell
// through to the bare add-button rules. Every always-allowed list now shares
// one class, and the stylesheet styles that class rather than any one list.
describe('always-allowed entry lines share one layout', () => {
  it('puts the shared class on every list, accounts and Reddit alike', () => {
    const accounts = ctx.buildRowAccountsField('instagram.com', 'instagram.com', { maxGrants: 3 }, noop);
    const reddit = ctx.buildRowRedditAllowField('reddit.com', 'Reddit', { maxGrants: 3 }, noop);
    const groups = findAll(accounts, 'input-group').concat(findAll(reddit, 'input-group'));
    expect(groups).toHaveLength(3);
    for (const group of groups) {
      expect(group.className.split(/\s+/)).toContain('row-allow-input');
    }
  });

  it('styles the shared class, not one list by name', () => {
    const css = readFileSync(new URL('../shared/options.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.row-allow-input \.row-parts-add\s*\{[^}]*align-self:\s*center/);
    expect(css).toMatch(/\.row-allow-input input\s*\{[^}]*flex:\s*1/);
    expect(css).not.toMatch(/\.row-(accounts|reddit-[a-z]+)-input\b[^{]*\{/);
  });
});

describe('Reddit allowances on the website row', () => {
  const build = entry => ctx.buildRowRedditAllowField('reddit.com', 'Reddit', entry, noop);
  const add = async (field, kind, text) => {
    const group = find(field, `row-reddit-${kind}-input`);
    group.children[0].value = text;
    await fire(group.children[1], 'click');
  };

  it('shows both lists and offers the control on Reddit web, never its app', () => {
    const field = build({ allowedSubreddits: ['rust'], allowedRedditPosts: ['cats:abc123'] });
    expect(findAll(field, 'row-part-chip').map(c => c.children[0].textContent)).toEqual(['r/rust', 'r/cats · abc123']);
    const body = (target, kind) => {
      const li = makeElement('li');
      ctx.buildRowBody({ li, fields: makeElement('div'), target, label: target,
        limitInfo: { maxGrants: 3 }, kind, serviceReasons: {}, rerender: noop });
      return li;
    };
    expect(find(body('reddit.com', ctx.ROW_KINDS.domain), 'row-reddit-field')).toBeTruthy();
    expect(find(body('com.reddit.frontpage', ctx.ROW_KINDS.app), 'row-reddit-field')).toBeUndefined();
  });

  it('removes an allowance directly and deletes the empty key', async () => {
    config.domainLimits['reddit.com'] = { maxGrants: 3, allowedSubreddits: ['rust'], allowedRedditPosts: ['cats:abc123'] };
    const field = build(config.domainLimits['reddit.com']);
    await fire(findAll(field, 'row-part-chip-remove')[0], 'click');
    expect(gates).toEqual([]);
    expect('allowedSubreddits' in saved[0].domainLimits['reddit.com']).toBe(false);
    expect(saved[0].domainLimits['reddit.com'].allowedRedditPosts).toEqual(['cats:abc123']);
  });

  it('asks for a subreddit and for a post instead of saving an addition directly', async () => {
    const field = build({ maxGrants: 3 });
    await add(field, 'subreddits', 'r/Rust');
    await add(field, 'posts', 'https://www.reddit.com/r/cats/comments/ABC123/cute_cat/');
    expect(saved).toEqual([]);
    expect(gates.map(g => g.changeType)).toEqual(['allow_reddit', 'allow_reddit']);
    expect(gates[0].newValue).toEqual({ subreddits: ['rust'], posts: [] });
    expect(gates[1].newValue).toEqual({ subreddits: [], posts: ['cats:abc123'] });
  });

  it('preserves earlier pending additions when another is requested', async () => {
    config.pendingChanges = [{ changeType: 'allow_reddit', domain: 'reddit.com', newValue: { subreddits: ['rust'], posts: [] } }];
    const field = build({ maxGrants: 3 });
    await add(field, 'posts', 'https://reddit.com/r/cats/comments/abc123/');
    expect(gates[0].newValue).toEqual({ subreddits: ['rust'], posts: ['cats:abc123'] });
  });

  it('rejects a broad feed or a post without a subreddit', async () => {
    const field = build({ maxGrants: 3 });
    await add(field, 'subreddits', 'r/all');
    await add(field, 'posts', 'https://reddit.com/comments/abc123/');
    expect(gates).toEqual([]);
    expect(saved).toEqual([]);
    expect(findAll(field, 'int-pw-error').every(e => e.hidden === false)).toBe(true);
  });
});

describe('longerAllowance and schedule row controls use dedicated change types (P0.1)', () => {
  it('requests loosen_longer_allowance / loosen_app_longer_allowance with the allowance values', async () => {
    config.domainLimits['youtube.com'] = { intentionMode: 'dailyTime', dailyTimeMinutes: 30 };
    const siteField = ctx.buildRowLongerAllowanceField(
      'youtube.com', 'YouTube', config.domainLimits['youtube.com'], ctx.ROW_KINDS.domain, noop
    );
    const saveBtn = findAll(siteField, 'secondary').find(b => b.textContent === 'Save longer allowance');
    await fire(saveBtn, 'click');
    expect(saved).toEqual([]);
    expect(gates).toHaveLength(1);
    expect(gates[0]).toMatchObject({
      changeType: 'loosen_longer_allowance',
      domain: 'youtube.com',
      currentValue: null,
      newValue: { minutes: 90, cadence: 'everyDays', everyDays: 7, midpointCheckin: true }
    });

    config.appLimits['com.google.android.youtube'] = { intentionMode: 'dailyTime', dailyTimeMinutes: 30 };
    const appField = ctx.buildRowLongerAllowanceField(
      'com.google.android.youtube', 'YouTube', config.appLimits['com.google.android.youtube'], ctx.ROW_KINDS.app, noop
    );
    const appSaveBtn = findAll(appField, 'secondary').find(b => b.textContent === 'Save longer allowance');
    await fire(appSaveBtn, 'click');
    expect(gates).toHaveLength(2);
    expect(gates[1]).toMatchObject({
      changeType: 'loosen_app_longer_allowance',
      domain: 'com.google.android.youtube',
      currentValue: null,
      newValue: { minutes: 90, cadence: 'everyDays', everyDays: 7, midpointCheckin: true }
    });
  });

  it('requests loosen_schedule / loosen_app_schedule with the schedule values', async () => {
    config.domainLimits['youtube.com'] = { intentionMode: 'dailyTime', dailyTimeMinutes: 30 };
    const siteField = ctx.buildRowScheduleField(
      'youtube.com', 'YouTube', config.domainLimits['youtube.com'], ctx.ROW_KINDS.domain, noop
    );
    const saveBtn = findAll(siteField, 'secondary').find(b => b.textContent === 'Save schedule');
    await fire(saveBtn, 'click');
    expect(saved).toEqual([]);
    expect(gates).toHaveLength(1);
    expect(gates[0]).toMatchObject({
      changeType: 'loosen_schedule',
      domain: 'youtube.com',
      currentValue: null,
      newValue: { days: [1, 2, 3, 4, 5], startMinutes: 540, endMinutes: 1020 }
    });

    config.appLimits['com.google.android.youtube'] = { intentionMode: 'dailyTime', dailyTimeMinutes: 30 };
    const appField = ctx.buildRowScheduleField(
      'com.google.android.youtube', 'YouTube', config.appLimits['com.google.android.youtube'], ctx.ROW_KINDS.app, noop
    );
    const appSaveBtn = findAll(appField, 'secondary').find(b => b.textContent === 'Save schedule');
    await fire(appSaveBtn, 'click');
    expect(gates).toHaveLength(2);
    expect(gates[1]).toMatchObject({
      changeType: 'loosen_app_schedule',
      domain: 'com.google.android.youtube',
      currentValue: null,
      newValue: { days: [1, 2, 3, 4, 5], startMinutes: 540, endMinutes: 1020 }
    });
  });
});

describe('Stage 2 options UI: YouTube UC... channel IDs, verified playlists, export/import, pending descriptions', () => {
  const UC_ID = 'UCYO_jab_esuFRV4b17AJtAw';

  it('accepts UC... channel IDs in buildRowAccountsField (loosening on add, immediate on remove)', async () => {
    config.blockedDomains = ['youtube.com'];
    config.domainLimits['youtube.com'] = { maxGrants: 0, allowedChannelIds: [] };
    const field = ctx.buildRowAccountsField('youtube.com', 'YouTube', config.domainLimits['youtube.com'], noop);
    const input = find(field, 'row-allow-input').children.find(c => c.tagName === 'input');
    const addBtn = find(field, 'row-parts-add');
    input.value = `https://www.youtube.com/channel/${UC_ID}`;
    await fire(addBtn, 'click');
    expect(saved).toEqual([]);
    expect(gates).toHaveLength(1);
    expect(gates[0]).toMatchObject({
      changeType: 'allow_channel_ids',
      domain: 'youtube.com',
      newValue: [UC_ID]
    });

    // Removing an existing channelId saves immediately without a coach gate
    config.domainLimits['youtube.com'] = { maxGrants: 0, allowedChannelIds: [UC_ID] };
    const field2 = ctx.buildRowAccountsField('youtube.com', 'YouTube', config.domainLimits['youtube.com'], noop);
    const removeBtn = find(field2, 'row-part-chip-remove');
    await fire(removeBtn, 'click');
    expect(saved).toHaveLength(1);
    expect(saved[0].domainLimits['youtube.com'].allowedChannelIds).toBeUndefined();
  });

  it('verifies playlists via fetchYouTubePlaylist in buildRowPlaylistsField and gates additions', async () => {
    const playlist = { id: 'PL_OS_2026', title: 'COMP301 2026', channelId: UC_ID, videoIds: ['vidOS010001', 'vidOS020001'] };
    config.blockedDomains = ['youtube.com'];
    config.domainLimits['youtube.com'] = { maxGrants: 0 };
    ctx.sendBg = async (msg) => {
      if (msg.action === 'getConfig') return structuredClone(config);
      if (msg.action === 'fetchYouTubePlaylist') return { ok: true, playlist };
      if (msg.action === 'saveSettings') saved.push(structuredClone(msg.config));
      return { ok: true };
    };

    const field = ctx.buildRowPlaylistsField('youtube.com', 'YouTube', config.domainLimits['youtube.com'], noop);
    const input = find(field, 'row-allow-input').children.find(c => c.tagName === 'input');
    const addBtn = find(field, 'row-parts-add');
    input.value = 'https://www.youtube.com/playlist?list=PL_OS_2026';
    await fire(addBtn, 'click');
    expect(saved).toEqual([]);
    expect(gates).toHaveLength(1);
    expect(gates[0]).toMatchObject({
      changeType: 'allow_playlists',
      domain: 'youtube.com',
      newValue: [playlist]
    });

    // Removing an existing playlist saves immediately
    config.domainLimits['youtube.com'] = { maxGrants: 0, allowedPlaylists: [playlist] };
    const field2 = ctx.buildRowPlaylistsField('youtube.com', 'YouTube', config.domainLimits['youtube.com'], noop);
    const removeBtn = find(field2, 'row-part-chip-remove');
    await fire(removeBtn, 'click');
    expect(saved).toHaveLength(1);
    expect(saved[0].domainLimits['youtube.com'].allowedPlaylists).toBeUndefined();
  });

  it('describes new Stage 2 pending changes and round-trips Stage 2 keys in backup export/import', () => {
    expect(ctx.describePendingChange({ changeType: 'allow_channel_ids', domain: 'youtube.com', newValue: [UC_ID] }, {}))
      .toContain(UC_ID);
    expect(ctx.describePendingChange({ changeType: 'allow_playlists', domain: 'youtube.com', newValue: [{ id: 'PL1', title: 'MIT OS' }] }, {}))
      .toContain('MIT OS');
    expect(ctx.describePendingChange({ changeType: 'loosen_study_profile', domain: null, newValue: { modules: [{ name: 'COMP301' }], projects: [] } }, {}))
      .toContain('COMP301');
    expect(ctx.describePendingChange({ changeType: 'enable_auto_judge_youtube', domain: null, newValue: true }, {}))
      .toContain('automatic YouTube');
    expect(ctx.describePendingChange({ changeType: 'increase_study_pass_cap', domain: null, newValue: 180 }, {}))
      .toContain('180 min');

    const exported = ctx.buildExportPayload({
      blockedDomains: ['youtube.com'],
      domainLimits: { 'youtube.com': { maxGrants: 0 } },
      blockedApps: [],
      studyProfile: { modules: [{ name: 'COMP301' }], projects: [{ name: 'Rust CLI' }] },
      plannedEvents: [],
      autoJudgeYouTube: false,
      studyPassCapMinutes: 120
    });
    const imported = ctx.importedListConfig(exported);
    expect(imported.studyProfile.modules[0].name).toBe('COMP301');
    expect(imported.autoJudgeYouTube).toBe(false);
    expect(imported.studyPassCapMinutes).toBe(120);

    // Opt-in: a backup from someone who never chose says off, an explicit yes survives.
    expect(ctx.buildExportPayload({ blockedDomains: [] }).autoJudgeYouTube).toBe(false);
    expect(ctx.buildExportPayload({ blockedDomains: [], autoJudgeYouTube: true }).autoJudgeYouTube).toBe(true);
  });

  it('toggles hideUi immediately when turning on and gates turning off via loosen_hide_ui (P2.1)', async () => {
    config.blockedDomains = ['youtube.com'];
    config.domainLimits['youtube.com'] = { maxGrants: 2, hideUi: ['youtube:sidebar'] };

    const field = ctx.buildRowHideUiField('youtube.com', 'YouTube', config.domainLimits['youtube.com'], noop);
    const chips = findAll(field, 'row-hide-ui-chip');
    const sidebarChip = chips.find(c => c.getAttribute('data-hide-id') === 'youtube:sidebar');
    const shortsChip = chips.find(c => c.getAttribute('data-hide-id') === 'youtube:shorts');
    expect(sidebarChip.className).toContain('selected');
    expect(shortsChip.className).not.toContain('selected');

    // Turning ON youtube:shorts saves immediately (tightening)
    await fire(shortsChip, 'click');
    expect(gates).toEqual([]);
    expect(saved).toHaveLength(1);
    expect(saved[0].domainLimits['youtube.com'].hideUi).toEqual(['youtube:sidebar', 'youtube:shorts']);

    // Turning OFF youtube:sidebar opens loosening gate
    saved.length = 0;
    await fire(sidebarChip, 'click');
    expect(saved).toEqual([]);
    expect(gates).toHaveLength(1);
    expect(gates[0]).toMatchObject({
      changeType: 'loosen_hide_ui',
      domain: 'youtube.com',
      currentValue: ['youtube:sidebar'],
      newValue: []
    });

    // "Hide all" turns on all YouTube hide rules immediately
    gates.length = 0;
    const hideAllBtn = find(field, 'row-hide-ui-all');
    await fire(hideAllBtn, 'click');
    expect(gates).toEqual([]);
    expect(saved).toHaveLength(1);
    expect(saved[0].domainLimits['youtube.com'].hideUi).toContain('youtube:autoplay');
    expect(saved[0].domainLimits['youtube.com'].hideUi).toContain('youtube:end_screens');

    expect(ctx.describePendingChange({
      changeType: 'loosen_hide_ui',
      domain: 'youtube.com',
      newValue: ['youtube:shorts']
    }, {})).toContain('Shorts');
  });

  it('edits multi-window weekday schedules in buildRowScheduleField (tightening immediate, loosening gated) (P1.7)', async () => {
    const weekdayOnly = { days: [1, 2, 3, 4, 5], startMinutes: 9 * 60, endMinutes: 17 * 60 };
    config.blockedDomains = ['youtube.com'];
    config.domainLimits['youtube.com'] = { maxGrants: 2, schedule: weekdayOnly };

    const field = ctx.buildRowScheduleField('youtube.com', 'YouTube', config.domainLimits['youtube.com'], ctx.ROW_KINDS.domain, noop);
    expect(findAll(field, 'schedule-window-item')).toHaveLength(1);

    // Adding a second window (Weekends 10:00-14:00) on top of weekdays is a tightening -> saves immediately!
    const addBtn = find(field, 'schedule-add-window');
    await fire(addBtn, 'click');
    expect(findAll(field, 'schedule-window-item')).toHaveLength(2);

    const saveBtn = findAll(field, 'secondary').find(b => b.textContent === 'Save schedule');
    await fire(saveBtn, 'click');
    expect(gates).toEqual([]);
    expect(saved).toHaveLength(1);
    expect(saved[0].domainLimits['youtube.com'].schedule.windows).toHaveLength(2);

    // Removing a window from a 2-window saved schedule is a loosening -> routes through requestLoosening
    const twoWindows = saved[0].domainLimits['youtube.com'].schedule;
    saved.length = 0;
    config.domainLimits['youtube.com'] = { maxGrants: 2, schedule: twoWindows };
    const field2 = ctx.buildRowScheduleField('youtube.com', 'YouTube', config.domainLimits['youtube.com'], ctx.ROW_KINDS.domain, noop);
    const removeBtns = findAll(field2, 'schedule-window-remove');
    expect(removeBtns).toHaveLength(2);
    await fire(removeBtns[1], 'click');
    expect(findAll(field2, 'schedule-window-item')).toHaveLength(1);

    const saveBtn2 = findAll(field2, 'secondary').find(b => b.textContent === 'Save schedule');
    await fire(saveBtn2, 'click');
    expect(saved).toEqual([]);
    expect(gates).toHaveLength(1);
    expect(gates[0]).toMatchObject({
      changeType: 'loosen_schedule',
      domain: 'youtube.com',
      newValue: weekdayOnly
    });
  });
});

describe('the black and white control', () => {
  const build = (entry) => {
    config.blockedDomains = ['x.com'];
    config.domainLimits = { 'x.com': entry };
    return find(ctx.buildRowGrayscaleField('x.com', 'x.com', entry, async () => {}), 'row-grayscale-select');
  };
  const HOURS = { days: [1], startMinutes: 540, endMinutes: 1020 };

  it('is on or off without a schedule, and offers the hours with one', () => {
    expect(build({ maxGrants: 2 }).children.map(o => o.textContent)).toEqual(['Off', 'On']);
    expect(build({ maxGrants: 2, schedule: HOURS }).children.map(o => o.value)).toEqual(['', 'hours', 'always']);
    // Set for the hours, then the hours were taken away: it is simply on.
    expect(build({ maxGrants: 2, grayscale: 'hours' }).value).toBe('always');
  });

  it('turns on at once and asks before turning off', async () => {
    const off = build({ maxGrants: 2 });
    off.value = 'always';
    await fire(off, 'change');
    expect(saved[0].domainLimits['x.com']).toEqual({ maxGrants: 2, grayscale: 'always' });
    expect(gates).toEqual([]);

    const on = build({ maxGrants: 2, grayscale: 'always' });
    on.value = '';
    await fire(on, 'change');
    expect(saved).toHaveLength(1);
    expect(gates[0]).toMatchObject({ changeType: 'loosen_grayscale', domain: 'x.com', currentValue: 'always', newValue: null });
    expect(on.value).toBe('always');
  });
});

describe('the never-open switch', () => {
  const build = (entry) => {
    config.blockedDomains = ['x.com'];
    config.domainLimits = { 'x.com': entry };
    return ctx.buildRowNoPassesField('x.com', 'x.com', entry, async () => {}).children[0];
  };

  it('saves at once when switched on, and asks before it comes off', async () => {
    await fire(build({ maxGrants: 2 }), 'change');
    expect(saved[0].domainLimits['x.com']).toEqual({ maxGrants: 2, noPasses: true });
    const on = build({ maxGrants: 2, noPasses: true });
    on.checked = false;
    await fire(on, 'change');
    expect(saved).toHaveLength(1);
    expect(gates[0]).toMatchObject({ changeType: 'allow_passes', domain: 'x.com', newValue: null });
    expect(on.checked).toBe(true);
  });
});

describe('Android per-app tab covers', () => {
  const buildBody = (target, label, entry, kind) => {
    const li = makeElement('li');
    const fields = makeElement('div');
    ctx.buildRowBody({
      li, fields, target, label, limitInfo: entry, kind, serviceReasons: {}, rerender: async () => {}
    });
    return li;
  };
  const allText = (node) => {
    if (!node) return '';
    return [node.textContent || '', ...(node.children || []).map(allText)].join(' ');
  };

  it('offers Hide Shorts tab and Hide Reels tab only on Android, never on iOS or the web', () => {
    // Web: no native bridge
    ctx.window.intentionApps = undefined;
    ctx.window.intentionScreenTime = undefined;
    expect(ctx.tabCoverAvailableFor('com.google.android.youtube')).toBe(false);
    expect(ctx.tabCoverAvailableFor('com.instagram.android')).toBe(false);
    expect(find(buildBody('youtube.com', 'YouTube', { maxGrants: 2 }, ctx.ROW_KINDS.domain), 'row-tab-cover')).toBeUndefined();

    // iOS: Screen Time bridge, no Android bridge
    ctx.window.intentionScreenTime = {};
    expect(ctx.tabCoverAvailableFor('com.google.android.youtube')).toBe(false);
    expect(find(buildBody('com.google.android.youtube', 'YouTube', { maxGrants: 2 }, ctx.ROW_KINDS.app), 'row-tab-cover')).toBeUndefined();

    // Android: offered for YouTube and Instagram, not for other apps or websites
    ctx.window.intentionApps = {};
    expect(ctx.tabCoverAvailableFor('com.google.android.youtube')).toBe(true);
    expect(ctx.tabCoverAvailableFor('com.instagram.android')).toBe(true);
    expect(ctx.tabCoverAvailableFor('com.reddit.frontpage')).toBe(false);
    expect(find(buildBody('com.reddit.frontpage', 'Reddit', { maxGrants: 2 }, ctx.ROW_KINDS.app), 'row-tab-cover')).toBeUndefined();
    expect(find(buildBody('youtube.com', 'YouTube', { maxGrants: 2 }, ctx.ROW_KINDS.domain), 'row-tab-cover')).toBeUndefined();

    const ytField = find(buildBody('com.google.android.youtube', 'YouTube', { maxGrants: 2 }, ctx.ROW_KINDS.app), 'row-tab-cover');
    expect(ytField).toBeDefined();
    expect(allText(ytField)).toContain('Hide Shorts tab');

    const igField = find(buildBody('com.instagram.android', 'Instagram', { maxGrants: 2 }, ctx.ROW_KINDS.app), 'row-tab-cover');
    expect(igField).toBeDefined();
    expect(allText(igField)).toContain('Hide Reels tab');
  });

  it('turns on at once (off by default) and asks before turning off', async () => {
    ctx.window.intentionApps = {};
    config.blockedApps = ['com.google.android.youtube'];
    config.appLimits = { 'com.google.android.youtube': { maxGrants: 2 } };

    const offField = ctx.buildRowTabCoverField('com.google.android.youtube', 'YouTube', config.appLimits['com.google.android.youtube'], async () => {});
    const offInput = offField.children[0].children[0];
    expect(offInput.checked).toBe(false);
    offInput.checked = true;
    await fire(offInput, 'change');
    expect(gates).toEqual([]);
    expect(saved[0].appLimits['com.google.android.youtube']).toEqual({ maxGrants: 2, hideTab: true });

    config.appLimits['com.google.android.youtube'] = { maxGrants: 2, hideTab: true };
    const onField = ctx.buildRowTabCoverField('com.google.android.youtube', 'YouTube', config.appLimits['com.google.android.youtube'], async () => {});
    const onInput = onField.children[0].children[0];
    expect(onInput.checked).toBe(true);
    onInput.checked = false;
    await fire(onInput, 'change');
    expect(saved).toHaveLength(1);
    expect(gates[0]).toMatchObject({
      isApp: true,
      changeType: 'loosen_app_tab_cover',
      domain: 'com.google.android.youtube',
      newValue: false
    });
    expect(onInput.checked).toBe(true);

    expect(ctx.describePendingChange({
      changeType: 'loosen_app_tab_cover',
      domain: 'com.google.android.youtube',
      newValue: false
    }, { 'com.google.android.youtube': 'YouTube' })).toBe('YouTube: show Shorts tab');
  });

  it('matches the package set in TabCovers.kt', () => {
    const src = readFileSync(
      new URL('../Intention Android/app/src/main/java/uk/co/maybeitssoftware/intention/TabCovers.kt', import.meta.url),
      'utf8'
    );
    const ytMatch = src.match(/YOUTUBE_PACKAGE\s*=\s*"([^"]+)"/);
    const igMatch = src.match(/INSTAGRAM_PACKAGE\s*=\s*"([^"]+)"/);
    expect([ytMatch && ytMatch[1], igMatch && igMatch[1]].sort()).toEqual(
      Object.keys(ctx.APP_TAB_COVERS).sort()
    );
  });
});
