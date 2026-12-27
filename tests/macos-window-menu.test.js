// App Review rejected Intention for macOS 0.24.4 (39) on 20 Nov 2026 under
// Guideline 4: once the main window was closed, no menu item reopened it.
// The fix lives in AppDelegate.swift (Swift can't be compiled in this test
// run; CI's "Apple compiles" job builds it). This is a source-level guard
// that the Window menu stays installed and wired to the main window.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = readFileSync(
  new URL('../Intention Apple/macOS (App)/AppDelegate.swift', import.meta.url),
  'utf8',
);
const storyboard = readFileSync(
  new URL('../Intention Apple/macOS (App)/Base.lproj/Main.storyboard', import.meta.url),
  'utf8',
);

function body(name) {
  const at = src.indexOf(`func ${name}(`);
  expect(at, `${name} not found`).toBeGreaterThan(-1);
  const open = src.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1);
  }
  throw new Error(`unbalanced braces in ${name}`);
}

describe('macOS Window menu (App Review Guideline 4)', () => {
  it('is installed at launch', () => {
    expect(body('applicationDidFinishLaunching')).toMatch(/installWindowMenu\(\)/);
  });

  it('becomes the app\'s Windows menu, ahead of Help', () => {
    const fn = body('installWindowMenu');
    expect(fn).toMatch(/NSApp\.windowsMenu = menu/);
    expect(fn).toMatch(/NSApp\.helpMenu/);
  });

  it('has an item that reopens the main window', () => {
    const fn = body('installWindowMenu');
    expect(fn).toMatch(/#selector\(showMainWindow\(_:\)\)/);
    expect(fn).toMatch(/show\.target = self/);
    const show = body('showMainWindow');
    expect(show).toMatch(/leaveBackgroundLaunch\(\)/);
    expect(show).toMatch(/mainWindow\?\.makeKeyAndOrderFront/);
  });

  it('keeps the window alive when closed, so there is something to reopen', () => {
    expect(storyboard).toMatch(/<window key="window"[^>]*releasedWhenClosed="NO"/);
  });

  it('does not quit when the last window closes', () => {
    expect(body('applicationShouldTerminateAfterLastWindowClosed')).toMatch(/return false/);
  });
});
