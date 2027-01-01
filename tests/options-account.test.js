// options-account.js — Account card layout, provider button ordering and
// signed-in identity marks.

import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateScripts, filesForContext, VARIANTS } from './load.js';

const source = (file) => readFileSync(join(VARIANTS.chrome, file), 'utf8');

function makeStackDom() {
  const nodes = {};
  const makeEl = (id, tag = 'div') => ({
    id,
    tag,
    hidden: false,
    disabled: false,
    textContent: '',
    innerHTML: '',
    children: [],
    parentNode: null,
    get nextElementSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 ? (this.parentNode.children[idx + 1] || null) : null;
    },
    appendChild(child) {
      if (child.parentNode) {
        const i = child.parentNode.children.indexOf(child);
        if (i >= 0) child.parentNode.children.splice(i, 1);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode) {
        const i = child.parentNode.children.indexOf(child);
        if (i >= 0) child.parentNode.children.splice(i, 1);
      }
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    },
    addEventListener() {},
    focus() {}
  });

  const ids = [
    'account-card', 'account-out', 'account-in', 'account-signin-stack',
    'account-apple-btn', 'account-google-btn', 'account-email-btn',
    'account-email-form', 'account-link-form', 'account-email-input',
    'account-link-input', 'account-again-btn', 'account-who',
    'account-mark-apple', 'account-mark-google', 'account-mark-password',
    'account-signout-btn', 'account-delete-btn', 'account-status'
  ];
  for (const id of ids) nodes[id] = makeEl(id);

  // Initial DOM order matches options.html: Apple, Google, Email.
  const stack = nodes['account-signin-stack'];
  stack.appendChild(nodes['account-apple-btn']);
  stack.appendChild(nodes['account-google-btn']);
  stack.appendChild(nodes['account-email-btn']);
  nodes['account-apple-btn'].innerHTML = '<svg aria-hidden="true"></svg><span>Continue with Apple</span>';
  nodes['account-google-btn'].innerHTML = '<svg aria-hidden="true"></svg><span>Continue with Google</span>';
  nodes['account-email-btn'].innerHTML = '<svg aria-hidden="true"></svg><span>Continue with email</span>';
  return nodes;
}

function loadAccountOptions({ intentionAuth = null, hasWebAuthFlow = true } = {}) {
  const nodes = makeStackDom();
  const win = {};
  if (intentionAuth) win.intentionAuth = intentionAuth;
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    document: {
      addEventListener() {},
      getElementById: (id) => nodes[id] || null,
      querySelectorAll: () => [],
      documentElement: { classList: { contains: () => false } }
    },
    window: win,
    navigator: { userAgent: 'Chrome/120' },
    localStorage: { getItem: () => null, setItem() {} },
    chrome: {
      runtime: { getURL: (p) => `chrome-extension://abc/${p}`, sendMessage() {}, lastError: null },
      storage: { local: { get() {}, set() {}, remove() {} } },
      identity: hasWebAuthFlow ? { launchWebAuthFlow() {}, getRedirectURL: () => 'https://ext.chromiumapp.org/' } : undefined
    },
    Date, Math, JSON, Promise, Error, Object, Array, String, Number, RegExp, isNaN, parseInt,
    setTimeout, clearTimeout, URL, URLSearchParams, fetch: async () => ({ ok: false })
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  evaluateScripts(ctx, filesForContext('options', { except: ['billing.js', 'report.js'] }));
  return { ctx, nodes };
}

const FULL_CONFIG = {
  appleServiceId: 'uk.co.maybeitssoftware.intention.signin',
  googleWebClientId: 'web-client.apps.googleusercontent.com',
  googleIosClientId: 'ios-client.apps.googleusercontent.com',
  appleReturnUrl: 'https://intention-app-mis.firebaseapp.com/apple-return.html'
};

describe('Account card placement and header cleanup', () => {
  const html = source('options.html');
  const css = source('options.css');
  const js = source('options-account.js');

  it('removes the header profile button from HTML, CSS and JS', () => {
    expect(html).not.toContain('id="account-btn"');
    expect(css).not.toContain('.account-btn');
    expect(js).not.toContain('account-btn');
    expect(js).not.toContain('openAccountCard');
  });

  it('places #account-card as the first card of the Settings section', () => {
    const firstSettings = html.match(/<section\b[^>]*data-section="settings"[^>]*>/);
    expect(firstSettings).toBeTruthy();
    expect(firstSettings[0]).toContain('id="account-card"');
    expect(html.indexOf('id="account-card"')).toBeLessThan(html.indexOf('id="incognito-card"'));
    expect(html.indexOf('id="account-card"')).toBeLessThan(html.indexOf('id="mode-card"'));
  });

  it('uses the calm signed-out copy and official inline SVG brand marks', () => {
    const cardStart = html.indexOf('id="account-card"');
    const cardEnd = html.indexOf('</section>', cardStart);
    const card = html.slice(cardStart, cardEnd);

    expect(card).toContain('<h2>Account</h2>');
    expect(card).toContain('Keeps your list and rules the same on every device.');
    expect(card).toContain('Continue with Apple');
    expect(card).toContain('Continue with Google');
    expect(card).toContain('Continue with email');

    // Four-colour Google "G" hexes, never recoloured.
    for (const hex of ['#4285F4', '#34A853', '#FBBC05', '#EA4335']) {
      expect(card).toContain(hex);
    }
    // Every brand SVG is decorative (aria-hidden="true") and inline (no external images).
    const svgs = card.match(/<svg\b[^>]*>/g) || [];
    expect(svgs.length).toBe(6);
    for (const svg of svgs) {
      expect(svg).toContain('aria-hidden="true"');
    }
    expect(card).not.toContain('<img');
  });

  it('keeps [hidden] working on account buttons and forms in CSS', () => {
    expect(css).toContain('button.account-provider-btn[hidden] { display: none; }');
    expect(css).toContain('.account-form[hidden] { display: none; }');
    expect(css).toContain('.account-identity-mark[hidden] { display: none; }');
    expect(css).toContain('border-radius: var(--radius-control);');
  });
});

describe('Account button ordering and signed-in provider mark', () => {
  it('shows Google above Apple on Android', () => {
    const { ctx, nodes } = loadAccountOptions({ intentionAuth: { platform: 'android' } });
    ctx.renderAccount({ supported: true, signedIn: false, config: FULL_CONFIG });
    expect(nodes['account-signin-stack'].children.map(c => c.id)).toEqual([
      'account-google-btn',
      'account-apple-btn',
      'account-email-btn'
    ]);
    expect(nodes['account-apple-btn'].hidden).toBe(false);
    expect(nodes['account-google-btn'].hidden).toBe(false);
  });

  it('keeps Apple above Google on iOS/Mac and browsers', () => {
    for (const intentionAuth of [{ platform: 'apple' }, null]) {
      const { ctx, nodes } = loadAccountOptions({ intentionAuth });
      ctx.renderAccount({ supported: true, signedIn: false, config: FULL_CONFIG });
      expect(nodes['account-signin-stack'].children.map(c => c.id)).toEqual([
        'account-apple-btn',
        'account-google-btn',
        'account-email-btn'
      ]);
    }
  });

  it('preserves button SVG markup across renders and honours hidden when a provider is unavailable', () => {
    const { ctx, nodes } = loadAccountOptions({ intentionAuth: { platform: 'apple' } });
    ctx.renderAccount({
      supported: true,
      signedIn: false,
      config: { ...FULL_CONFIG, googleIosClientId: '' }
    });
    expect(nodes['account-apple-btn'].hidden).toBe(false);
    expect(nodes['account-google-btn'].hidden).toBe(true);
    expect(nodes['account-apple-btn'].innerHTML).toContain('<svg');
    expect(nodes['account-google-btn'].innerHTML).toContain('<svg');
    expect(nodes['account-email-btn'].innerHTML).toContain('<svg');
  });

  it.each([
    ['apple.com', 'account-mark-apple', 'user@privaterelay.appleid.com'],
    ['google.com', 'account-mark-google', 'user@gmail.com'],
    ['password', 'account-mark-password', 'user@example.com']
  ])('shows only the %s provider mark when signed in', (provider, activeId, email) => {
    const { ctx, nodes } = loadAccountOptions();
    ctx.renderAccount({
      supported: true,
      signedIn: true,
      provider,
      email,
      config: FULL_CONFIG
    });
    expect(nodes['account-out'].hidden).toBe(true);
    expect(nodes['account-in'].hidden).toBe(false);
    expect(nodes['account-who'].textContent).toBe(email);
    for (const id of ['account-mark-apple', 'account-mark-google', 'account-mark-password']) {
      expect(nodes[id].hidden, id).toBe(id !== activeId);
    }
  });
});
