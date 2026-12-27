// rules.js — how a blocked target's rules are resolved, and the guard that
// keeps that answer in one place.
//
// This resolution used to be written out three times, in background.js,
// content.js and options.js. Each copy carried a comment saying "change one,
// change all three", none of them was tested, and they had drifted anyway.
// The copies are gone; these tests are what stops them coming back.
//
// Three things are checked here:
//   1. what the resolution actually answers (nobody tested this before);
//   2. that every context which resolves rules gets the same answer;
//   3. that no shared file has quietly re-grown its own copy.

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadSource, loadBackground, VARIANTS, REPO_ROOT } from './load.js';

let R;
beforeAll(() => {
  R = loadSource('rules.js');
});

// ---------------------------------------------------------------------------
// 1. What it answers
// ---------------------------------------------------------------------------

describe('the leaving cool-off', () => {
  it('offers exactly four rungs, off first and longest last', () => {
    expect(R.LEAVE_DELAY_CHOICES).toEqual([0, 60, 1440, 4320]);
  });

  it.each([
    [0, 0],
    [60, 60],
    [1440, 1440],
    [4320, 4320]
  ])('leaves the choice %i alone', (input, expected) => {
    expect(R.normalizeLeaveDelay(input)).toBe(expected);
  });

  // The direction is the entire point of the function, so it gets its own
  // test rather than a line in a table. Rounding to the NEAREST rung would let
  // a hand-edited or corrupted 900 become a 24-hour wait nobody agreed to —
  // this number stands between a person and the exit, and the only safe way
  // for it to be wrong is short.
  it.each([
    [1, 0, 'a minute'],
    [59, 0, 'just under an hour'],
    [61, 60, 'just over an hour'],
    [900, 60, 'most of a day'],
    [1439, 60, 'a minute under a day'],
    [4319, 1440, 'a minute under three days'],
    [99999, 4320, 'far beyond the longest choice']
  ])('snaps %i DOWN to %i (%s), never up', (input, expected) => {
    expect(R.normalizeLeaveDelay(input)).toBe(expected);
  });

  it.each([
    [undefined, 'never written'],
    [null, 'explicitly cleared'],
    ['', 'an emptied input'],
    ['soon', 'prose'],
    [NaN, 'a failed parse'],
    [Infinity, 'an overflow'],
    [-60, 'a negative'],
    [{}, 'an object']
  ])('reads %s (%s) as no delay at all', (input) => {
    expect(R.normalizeLeaveDelay(input)).toBe(0);
  });

  // A string is what a dataset attribute hands back, and the settings card
  // reads the choice straight off one.
  it('reads a numeric string the way the pill supplies it', () => {
    expect(R.normalizeLeaveDelay('1440')).toBe(1440);
  });

  it.each([
    [60, 'an hour'],
    [1440, '24 hours'],
    [4320, '3 days']
  ])('formats %i as "%s"', (input, expected) => {
    expect(R.formatLeaveDelay(input)).toBe(expected);
  });

  // Empty, not "no delay": every caller either has its own sentence for that
  // case or has nothing to say, and both want a falsy value to test.
  it.each([[0], [undefined], [null], ['nonsense'], [-5]])(
    'formats %s as the empty string, so a caller can test it', (input) => {
      expect(R.formatLeaveDelay(input)).toBe('');
    });

  // Formatting runs through the same snap, so a stored value that drifted off
  // the ladder still reads as a real duration rather than as nothing.
  it('formats an off-ladder value as the rung below it', () => {
    expect(R.formatLeaveDelay(2000)).toBe('24 hours');
  });
});

describe('the reason-free minutes', () => {
  it('reads as three minutes until it is set', () => {
    expect(R.normalizeReasonFreeMinutes(undefined)).toBe(3);
    expect(R.normalizeReasonFreeMinutes(null)).toBe(3);
  });

  it('reads anything unreadable as a reason for every visit', () => {
    expect(R.normalizeReasonFreeMinutes('lots')).toBe(0);
    expect(R.normalizeReasonFreeMinutes(-4)).toBe(0);
  });

  it('keeps whole minutes, capped', () => {
    expect(R.normalizeReasonFreeMinutes(4.9)).toBe(4);
    expect(R.normalizeReasonFreeMinutes(500)).toBe(R.MAX_REASON_FREE_MINUTES);
  });

  it('needs a reason only past the threshold', () => {
    expect(R.visitNeedsReason(3, 3)).toBe(false);
    expect(R.visitNeedsReason(4, 3)).toBe(true);
    expect(R.visitNeedsReason(1, 0)).toBe(true);
  });
});

describe('visitReasonProblem', () => {
  it.each([
    'Reply to my sister',
    'check DMs',
    'Read the event details',
    'pay the gas bill',
    'look up the property listing',
    'watch the lecture on strengths',
    'Antwort an meine Mutter',
    '看一下老师的消息',
  ])('lets %j through', (text) => {
    expect(R.visitReasonProblem(text)).toBe('');
  });

  it.each([
    ['', /Say what/],
    ['   ', /Say what/],
    ['asdf', /keyboard mash|more words/],
    ['asdfgh jkl', /keyboard mash/],
    ['qwerty stuff', /keyboard mash/],
    ['hdjskf lsdkfj', /keyboard mash/],
    ['aaaaaa bbbb', /keyboard mash/],
    ['test test test', /keyboard mash/],
    ['abab abab', /keyboard mash/],
    ['email', /more words/],
    ['idk', /isn't a reason/],
    ['just because', /isn't a reason/],
    ['no reason', /isn't a reason/],
    ['1234 5678', /words, not numbers/],
    ['!!!! ????', /words, not numbers/],
  ])('refuses %j', (text, why) => {
    expect(R.visitReasonProblem(text)).toMatch(why);
  });
});

describe('limitEntryFor', () => {
  const stored = {
    domainLimits: { 'instagram.com': { maxGrants: 1 } },
    appLimits: { 'com.instagram.android': { maxGrants: 2 } }
  };

  it('finds a site by hostname and an app by package name', () => {
    expect(R.limitEntryFor('instagram.com', stored).maxGrants).toBe(1);
    expect(R.limitEntryFor('com.instagram.android', stored).maxGrants).toBe(2);
  });

  it('answers null for a target with no entry', () => {
    expect(R.limitEntryFor('example.com', stored)).toBe(null);
  });

  it.each([[''], [null], [undefined]])('answers null for %s as a target', (target) => {
    expect(R.limitEntryFor(target, stored)).toBe(null);
  });

  // The content script reads domainLimits and nothing else — it never sees
  // apps. A caller holding only one of the two maps must not throw.
  it('treats a missing map as empty, not as an error', () => {
    expect(R.limitEntryFor('instagram.com', { domainLimits: stored.domainLimits })).toBeTruthy();
    expect(R.limitEntryFor('instagram.com', {})).toBe(null);
    expect(R.limitEntryFor('instagram.com', null)).toBe(null);
  });
});

describe('resolveIntention', () => {
  it('answers the defaults for a target with no entry', () => {
    expect(R.resolveIntention(null)).toEqual({ opens: 3, minutesEach: 10 });
    expect(R.resolveIntention(undefined)).toEqual({ opens: 3, minutesEach: 10 });
  });

  it('reads the fields an entry carries', () => {
    expect(R.resolveIntention({ maxGrants: 2, passMinutes: 15 })).toEqual({ opens: 2, minutesEach: 15 });
  });

  // Zero opens is a hard block. It has to survive as zero — a corrupt or
  // missing value falls back to the default, but a real zero never does.
  it('keeps zero opens as a block rather than folding it to the default', () => {
    expect(R.resolveIntention({ maxGrants: 0 }).opens).toBe(0);
    expect(R.resolveIntention({ maxGrants: '0' }).opens).toBe(0);
  });

  it('falls back per field when a value is unreadable', () => {
    expect(R.resolveIntention({ maxGrants: 'lots', passMinutes: 15 })).toEqual({ opens: 3, minutesEach: 15 });
    expect(R.resolveIntention({ maxGrants: 2, passMinutes: 'long' })).toEqual({ opens: 2, minutesEach: 10 });
  });

  it('clamps opens into range', () => {
    expect(R.resolveIntention({ maxGrants: -4 }).opens).toBe(0);
    expect(R.resolveIntention({ maxGrants: 999 }).opens).toBe(R.MAX_OPENS);
    expect(R.resolveIntention({ maxGrants: 2.9 }).opens).toBe(2);
  });

  it('keeps individual whole minutes, rounds fractions down and clamps the range', () => {
    expect(R.resolveIntention({ passMinutes: 12 }).minutesEach).toBe(12);
    expect(R.resolveIntention({ passMinutes: 29.9 }).minutesEach).toBe(29);
    expect(R.resolveIntention({ passMinutes: 90 }).minutesEach).toBe(30);
    expect(R.resolveIntention({ passMinutes: 2 }).minutesEach).toBe(2);
    expect(R.resolveIntention({ passMinutes: 0.5 }).minutesEach).toBe(1);
  });

  it('ignores the fields of the retired model', () => {
    expect(R.resolveIntention({ maxMinutes: 45, looseUntilMinutes: 10, mode: 'simple', behavior: 'hard' }))
      .toEqual({ opens: 3, minutesEach: 10 });
  });
});

describe('isLoosening', () => {
  it('reads more opens or longer opens as loosening', () => {
    expect(R.isLoosening({ maxGrants: 2, passMinutes: 10 }, { maxGrants: 3, passMinutes: 10 })).toBe(true);
    expect(R.isLoosening({ maxGrants: 2, passMinutes: 10 }, { maxGrants: 2, passMinutes: 15 })).toBe(true);
  });

  it('reads fewer, shorter or the same as not loosening', () => {
    expect(R.isLoosening({ maxGrants: 2, passMinutes: 10 }, { maxGrants: 1, passMinutes: 10 })).toBe(false);
    expect(R.isLoosening({ maxGrants: 2, passMinutes: 10 }, { maxGrants: 2, passMinutes: 5 })).toBe(false);
    expect(R.isLoosening({ maxGrants: 2, passMinutes: 10 }, { maxGrants: 2, passMinutes: 10 })).toBe(false);
  });

  // A trade — one fewer open, but each one longer — still gives time back, so
  // it waits like any other loosening.
  it('reads a trade that lengthens either number as loosening', () => {
    expect(R.isLoosening({ maxGrants: 3, passMinutes: 10 }, { maxGrants: 2, passMinutes: 30 })).toBe(true);
  });

  it('compares a raw stored entry and an edited one like for like', () => {
    expect(R.isLoosening(null, { maxGrants: 3, passMinutes: 10 })).toBe(false);
    expect(R.isLoosening({ maxGrants: 0 }, { maxGrants: 1 })).toBe(true);
  });
});

describe('daily time intention', () => {
  it('resolves a daily allowance independently of visit count', () => {
    expect(R.resolveIntention({ intentionMode: 'dailyTime', dailyTimeMinutes: 60 }))
      .toEqual({ mode: 'dailyTime', dailyMinutes: 60, opens: 0, minutesEach: 0 });
    expect(R.resolveIntention({ intentionMode: 'dailyTime', dailyTimeMinutes: 77 }).dailyMinutes).toBe(77);
  });

  it('supports a one-minute budget, zero as blocked, and the daily upper bound', () => {
    const daily = minutes => R.resolveIntention({ intentionMode: 'dailyTime', dailyTimeMinutes: minutes }).dailyMinutes;
    expect(daily(1)).toBe(1);
    expect(daily(0)).toBe(0);
    expect(daily(47.8)).toBe(47);
    expect(daily(999)).toBe(240);
    expect(daily('invalid')).toBe(30);
  });

  it('defers increases and flexible switches that allow at least the old total', () => {
    const visits = { maxGrants: 3, passMinutes: 10 };
    const daily = { intentionMode: 'dailyTime', dailyTimeMinutes: 30 };
    expect(R.isLoosening(visits, daily)).toBe(true);
    expect(R.isLoosening(daily, { intentionMode: 'dailyTime', dailyTimeMinutes: 60 })).toBe(true);
    expect(R.isLoosening(daily, visits)).toBe(false);
    expect(R.isLoosening(visits, { intentionMode: 'dailyTime', dailyTimeMinutes: 15 })).toBe(false);
  });
});

describe('nextDayStart', () => {
  it('is local midnight at the start of the next day', () => {
    const at = new Date(2026, 8, 13, 23, 55).getTime();
    const next = new Date(R.nextDayStart(at));
    expect([next.getFullYear(), next.getMonth(), next.getDate(), next.getHours(), next.getMinutes()])
      .toEqual([2026, 8, 14, 0, 0]);
  });

  it('is still tomorrow, not today, from the first minute of a day', () => {
    const at = new Date(2026, 8, 13, 0, 0).getTime();
    expect(new Date(R.nextDayStart(at)).getDate()).toBe(14);
  });
});

// ---------------------------------------------------------------------------
// 2. Every context agrees
// ---------------------------------------------------------------------------
//
// The reason the old copies were dangerous was never one of them being wrong
// on its own — it was two of them disagreeing about the same site. So drive the
// real entry points over one matrix of inputs.

describe('every context resolves a target the same way', () => {
  const CASES = [
    { name: 'no entry', entry: undefined },
    { name: 'an intention set on the site', entry: { maxGrants: 2, passMinutes: 15 } },
    { name: 'a hard block', entry: { maxGrants: 0 } },
    { name: 'a custom minute duration', entry: { maxGrants: 4, passMinutes: 12 } }
  ];

  const DOMAIN = 'instagram.com';

  it.each(CASES)('$name', async ({ entry }) => {
    const seed = { domainLimits: entry ? { [DOMAIN]: entry } : {} };
    const { ctx: bg } = loadBackground({ seed });
    const fromBackground = await bg.getIntention(DOMAIN);
    const fromRules = R.resolveIntention(R.limitEntryFor(DOMAIN, seed));
    expect({ opens: fromBackground.opens, minutesEach: fromBackground.minutesEach }).toEqual(fromRules);
  });

  it('agrees on an app package too', async () => {
    const seed = { appLimits: { 'com.instagram.android': { maxGrants: 1, passMinutes: 5 } } };
    const { ctx: bg } = loadBackground({ seed });
    const fromBackground = await bg.getIntention('com.instagram.android');
    expect({ opens: fromBackground.opens, minutesEach: fromBackground.minutesEach })
      .toEqual(R.resolveIntention(R.limitEntryFor('com.instagram.android', seed)));
  });
});

// ---------------------------------------------------------------------------
// 3. No copy has come back
// ---------------------------------------------------------------------------
//
// The tests above only compare the callers that exist today. This is what
// catches the next well-meaning paste — the one that adds a fourth context, or
// re-inlines the normalisation "just here" because importing felt awkward.

describe('the resolution lives in exactly one file', () => {
  const SHARED = join(REPO_ROOT, 'shared');
  const sources = readdirSync(SHARED)
    .filter(f => f.endsWith('.js'))
    .map(f => ({ file: f, code: readFileSync(join(SHARED, f), 'utf8') }));

  it('reads the shared sources at all (guards this test against a move)', () => {
    expect(sources.length).toBeGreaterThan(5);
    expect(sources.some(s => s.file === 'rules.js')).toBe(true);
  });

  it.each([
    'limitEntryFor',
    'resolveIntention',
    'isLoosening',
    'nextDayStart'
  ])('%s is declared only in rules.js', (name) => {
    const declaration = new RegExp(`^\\s*(?:const|let|var|function|async function)\\s+${name}\\b`, 'm');
    const declaring = sources.filter(s => declaration.test(s.code)).map(s => s.file);
    expect(declaring).toEqual(['rules.js']);
  });

  // The retired model must not come back under its old names.
  it.each([
    'resolveMode',
    'resolveBlockConfig',
    'resolveLimits',
    'normalizeLooseUntil',
    'getEffectiveMode',
    'simpleGrant'
  ])('%s is declared nowhere', (name) => {
    const declaration = new RegExp(`^\\s*(?:const|let|var|function|async function)\\s+${name}\\b`, 'm');
    expect(sources.filter(s => declaration.test(s.code)).map(s => s.file)).toEqual([]);
  });

  // Every context that can gate a page has to be able to reach the resolution.
  // A file loaded into one of them but not the others is how the copies got
  // written in the first place.
  it('is loaded into every context that resolves a target', () => {
    const manifest = JSON.parse(readFileSync(join(VARIANTS.chrome, 'manifest.json'), 'utf8'));
    const firefox = JSON.parse(readFileSync(join(VARIANTS.firefox, 'manifest.json'), 'utf8'));
    const optionsHtml = readFileSync(join(VARIANTS.chrome, 'options.html'), 'utf8');

    expect(manifest.content_scripts[0].js).toContain('rules.js');
    expect(firefox.background.scripts).toContain('rules.js');
    expect(optionsHtml).toContain('src="rules.js"');
    // Chrome's worker pulls its own dependencies in rather than listing them.
    expect(readFileSync(join(VARIANTS.chrome, 'background.js'), 'utf8'))
      .toMatch(/importScripts\([^)]*'rules\.js'/);
  });

  // rules.js runs in a content script, on every page the user visits. It must
  // stay a pure function of its arguments — the moment it reads storage it
  // stops being usable from the one context that has to answer without it.
  it('reads no storage and touches no chrome API', () => {
    const code = readFileSync(join(VARIANTS.chrome, 'rules.js'), 'utf8')
      .replace(/\/\/[^\n]*/g, '');
    expect(code).not.toMatch(/\bchrome\b/);
    expect(code).not.toMatch(/\bbrowser\b/);
    expect(code).not.toMatch(/\bawait\b|\bfetch\b|\bPromise\b/);
  });
});


describe('coach personalities', () => {
  it('normalizes unknown or missing values to gentle', () => {
    expect(R.normalizeCoachPersonality(undefined)).toBe('gentle');
    expect(R.normalizeCoachPersonality('')).toBe('gentle');
    expect(R.normalizeCoachPersonality('unknown')).toBe('gentle');
    expect(R.normalizeCoachPersonality('BLUNT')).toBe('blunt');
    expect(R.normalizeCoachPersonality('socratic')).toBe('socratic');
    expect(R.normalizeCoachPersonality('drill')).toBe('drill');
  });

  it('provides distinct gate copy for every fixed preset', () => {
    const placeholders = new Set();
    for (const preset of R.COACH_PERSONALITIES) {
      const copy = R.coachPersonalityCopy(preset.id);
      expect(copy.inputPlaceholder.length).toBeGreaterThan(0);
      expect(copy.walkAwayLines.length).toBeGreaterThan(0);
      expect(copy.walkAwayStreak(3)).toContain('3');
      placeholders.add(copy.inputPlaceholder);
    }
    expect(placeholders.size).toBe(R.COACH_PERSONALITIES.length);
  });
});


describe('quick cut-down and step-down nudges', () => {
  it('tightenStepFor steps down dailyTime and opens modes and never loosens', () => {
    const d1 = R.tightenStepFor({ intentionMode: 'dailyTime', dailyTimeMinutes: 30 });
    expect(d1.next).toEqual({ intentionMode: 'dailyTime', dailyTimeMinutes: 25 });
    expect(R.isLoosening({ intentionMode: 'dailyTime', dailyTimeMinutes: 30 }, d1.next)).toBe(false);

    const dLarge = R.tightenStepFor({ intentionMode: 'dailyTime', dailyTimeMinutes: 90 });
    expect(dLarge.next).toEqual({ intentionMode: 'dailyTime', dailyTimeMinutes: 75 });

    const dZero = R.tightenStepFor({ intentionMode: 'dailyTime', dailyTimeMinutes: 0 });
    expect(dZero).toBeNull();

    const o1 = R.tightenStepFor({ intentionMode: 'opens', maxGrants: 3, passMinutes: 10 });
    expect(o1.next).toEqual({ intentionMode: 'opens', maxGrants: 2, passMinutes: 10 });
    expect(R.isLoosening({ intentionMode: 'opens', maxGrants: 3, passMinutes: 10 }, o1.next)).toBe(false);

    const oSingle = R.tightenStepFor({ intentionMode: 'opens', maxGrants: 1, passMinutes: 10 });
    expect(oSingle.next).toEqual({ intentionMode: 'opens', maxGrants: 1, passMinutes: 5 });

    const oTiny = R.tightenStepFor({ intentionMode: 'opens', maxGrants: 1, passMinutes: 5 });
    expect(oTiny.next).toEqual({ intentionMode: 'opens', maxGrants: 0, passMinutes: 5 });
  });

  it('stepDownSuggestion nudges only after 5+ days consistently under 70% of allowance', () => {
    const entry = { intentionMode: 'dailyTime', dailyTimeMinutes: 30 };
    expect(R.stepDownSuggestion(entry, [10, 10, 10, 10])).toBeNull(); // only 4 days
    expect(R.stepDownSuggestion(entry, [10, 25, 10, 10, 10])).toBeNull(); // 25 > 70% of 30

    const nudge = R.stepDownSuggestion(entry, [10, 12, 8, 15, 5]);
    expect(nudge).not.toBeNull();
    expect(nudge.next).toEqual({ intentionMode: 'dailyTime', dailyTimeMinutes: 15 });
    expect(R.isLoosening(entry, nudge.next)).toBe(false);

    const opensEntry = { intentionMode: 'opens', maxGrants: 3, passMinutes: 10 };
    const opensNudge = R.stepDownSuggestion(opensEntry, [5, 10, 0, 8, 10]);
    expect(opensNudge).not.toBeNull();
    expect(opensNudge.next).toEqual({ intentionMode: 'opens', maxGrants: 1, passMinutes: 10 });
    expect(R.isLoosening(opensEntry, opensNudge.next)).toBe(false);
  });
});


describe('longer periodic allowances (#17)', () => {
  it('sanitizes valid everyDays and daysOfWeek configs and rejects disabled/invalid ones', () => {
    expect(R.sanitizeLongerAllowance(null)).toBeNull();
    expect(R.sanitizeLongerAllowance({ enabled: false, minutes: 90 })).toBeNull();
    expect(R.sanitizeLongerAllowance({ minutes: 15 })).toBeNull();
    expect(R.sanitizeLongerAllowance({ minutes: 90, cadence: 'everyDays', everyDays: 7 }))
      .toEqual({ minutes: 90, cadence: 'everyDays', everyDays: 7, midpointCheckin: true });
    expect(R.sanitizeLongerAllowance({ minutes: 300, cadence: 'daysOfWeek', days: [6, 5, 5], midpointCheckin: false }))
      .toEqual({ minutes: 240, cadence: 'daysOfWeek', days: [5, 6], midpointCheckin: false });
  });

  it('classifies loosening vs tightening accurately', () => {
    const base = { minutes: 90, cadence: 'everyDays', everyDays: 7, midpointCheckin: true };
    expect(R.isLongerAllowanceLoosening(null, base)).toBe(true);
    expect(R.isLongerAllowanceLoosening(base, null)).toBe(false);
    expect(R.isLongerAllowanceLoosening(base, { ...base, minutes: 120 })).toBe(true);
    expect(R.isLongerAllowanceLoosening(base, { ...base, minutes: 60 })).toBe(false);
    expect(R.isLongerAllowanceLoosening(base, { ...base, everyDays: 5 })).toBe(true);
    expect(R.isLongerAllowanceLoosening(base, { ...base, everyDays: 14 })).toBe(false);
    expect(R.isLongerAllowanceLoosening(base, { ...base, midpointCheckin: false })).toBe(true);
    expect(R.isLongerAllowanceLoosening({ ...base, midpointCheckin: false }, base)).toBe(false);
  });

  it('enforces everyDays cooldown and daysOfWeek schedule', () => {
    const fri = new Date(2026, 4, 15, 20, 0).getTime(); // Friday
    const sat = new Date(2026, 4, 16, 20, 0).getTime(); // Saturday
    const nextFri = new Date(2026, 4, 22, 20, 0).getTime();

    const everyEntry = { longerAllowance: { minutes: 120, cadence: 'everyDays', everyDays: 7 } };
    expect(R.longerAllowanceAvailability(everyEntry, [], fri).available).toBe(true);
    const usedYesterday = R.longerAllowanceAvailability(everyEntry, [fri], sat);
    expect(usedYesterday.available).toBe(false);
    expect(usedYesterday.daysRemaining).toBe(6);
    expect(R.longerAllowanceAvailability(everyEntry, [fri], nextFri).available).toBe(true);

    const dowEntry = { longerAllowance: { minutes: 120, cadence: 'daysOfWeek', days: [5, 6] } };
    const thu = new Date(2026, 4, 14, 20, 0).getTime();
    expect(R.longerAllowanceAvailability(dowEntry, [], thu).available).toBe(false);
    expect(R.longerAllowanceAvailability(dowEntry, [], fri).available).toBe(true);
    expect(R.longerAllowanceAvailability(dowEntry, [fri], fri + 3600000).available).toBe(false);
    expect(R.longerAllowanceAvailability(dowEntry, [fri], sat).available).toBe(true);
  });

  it('requires a fuller reflection for longer allowances', () => {
    expect(R.longerAllowanceReflectionProblem('watch video')).not.toBe('');
    expect(R.longerAllowanceReflectionProblem('Watching the full lecture on distributed systems tonight')).toBe('');
  });
});


describe('per-rule schedules (#18)', () => {
  it('sanitizes valid schedules and collapses 24/7 to null', () => {
    expect(R.sanitizeSchedule(null)).toBeNull();
    expect(R.sanitizeSchedule({ days: [1, 2, 3, 4, 5], startMinutes: 540, endMinutes: 540 })).toBeNull();
    expect(R.sanitizeSchedule({ days: [0, 1, 2, 3, 4, 5, 6], startMinutes: 0, endMinutes: 1440 })).toBeNull();
    expect(R.sanitizeSchedule({ days: [5, 1, 1], startMinutes: 540, endMinutes: 1020 }))
      .toEqual({ days: [1, 5], startMinutes: 540, endMinutes: 1020 });
  });

  it('evaluates daytime and overnight windows against local time', () => {
    const workHours = { schedule: { days: [1, 2, 3, 4, 5], startMinutes: 9 * 60, endMinutes: 17 * 60 } };
    const mon10 = new Date(2026, 4, 18, 10, 0).getTime(); // Mon 10:00
    const mon18 = new Date(2026, 4, 18, 18, 0).getTime(); // Mon 18:00
    const sat10 = new Date(2026, 4, 16, 10, 0).getTime(); // Sat 10:00
    expect(R.isScheduleActive(workHours, mon10)).toBe(true);
    expect(R.isScheduleActive(workHours, mon18)).toBe(false);
    expect(R.isScheduleActive(workHours, sat10)).toBe(false);

    const overnight = { schedule: { days: [1, 2, 3, 4, 5], startMinutes: 22 * 60, endMinutes: 7 * 60 } };
    const mon23 = new Date(2026, 4, 18, 23, 0).getTime(); // Mon 23:00
    const tue06 = new Date(2026, 4, 19, 6, 0).getTime();  // Tue 06:00 (spillover from Mon)
    const tue08 = new Date(2026, 4, 19, 8, 0).getTime();  // Tue 08:00
    expect(R.isScheduleActive(overnight, mon23)).toBe(true);
    expect(R.isScheduleActive(overnight, tue06)).toBe(true);
    expect(R.isScheduleActive(overnight, tue08)).toBe(false);
  });

  it('treats shrinking blocked hours or adding a schedule as loosening, expanding or removing as tightening', () => {
    const work = { days: [1, 2, 3, 4, 5], startMinutes: 9 * 60, endMinutes: 17 * 60 };
    const wider = { days: [1, 2, 3, 4, 5], startMinutes: 8 * 60, endMinutes: 18 * 60 };
    const narrower = { days: [1, 2, 3, 4, 5], startMinutes: 10 * 60, endMinutes: 16 * 60 };
    expect(R.isScheduleLoosening(null, work)).toBe(true);
    expect(R.isScheduleLoosening(work, null)).toBe(false);
    expect(R.isScheduleLoosening(work, wider)).toBe(false);
    expect(R.isScheduleLoosening(work, narrower)).toBe(true);
  });
});

describe('Stage 2 rules: three categories, study passes, planned events, study profile, and auto-judge', () => {
  it('normalizes session categories and distinguishes waste from worthwhile/leisure', () => {
    expect(R.normalizeSessionCategory('worthwhile')).toBe('worthwhile');
    expect(R.normalizeSessionCategory('  LEISURE ')).toBe('leisure');
    expect(R.normalizeSessionCategory('waste')).toBe('waste');
    expect(R.normalizeSessionCategory('unknown')).toBe('waste');
    expect(R.normalizeSessionCategory(undefined)).toBe('waste');
    expect(R.isWasteCategory('worthwhile')).toBe(false);
    expect(R.isWasteCategory('leisure')).toBe(false);
    expect(R.isWasteCategory('waste')).toBe(true);
    expect(R.isWasteCategory(null)).toBe(true);
  });

  it('computes length-based study pass duration with +10% + 5 min buffer, cap, and 30-min fallback', () => {
    expect(R.normalizeStudyPassCap(undefined)).toBe(150);
    expect(R.normalizeStudyPassCap(10)).toBe(30);
    expect(R.normalizeStudyPassCap(500)).toBe(240);
    expect(R.normalizeStudyPassCap(120)).toBe(120);

    expect(R.computeStudyPassMinutes(45 * 60)).toBe(55); // ceil(45 * 1.1) + 5 = 50 + 5
    expect(R.computeStudyPassMinutes(60 * 60)).toBe(71); // ceil(60 * 1.1) + 5 = 66 + 5
    expect(R.computeStudyPassMinutes(180 * 60)).toBe(150); // capped at default 150
    expect(R.computeStudyPassMinutes(180 * 60, 240)).toBe(203); // configurable cap 240
    expect(R.computeStudyPassMinutes(0)).toBe(30); // unknown duration fallback
    expect(R.computeStudyPassMinutes(null)).toBe(30);
  });

  it('enforces 3-hour notice, duration bounds, weekly cap, and Focus Mode precedence on Planned Events', () => {
    const now = Date.UTC(2026, 4, 15, 12, 0);
    const valid = R.validateNewPlannedEvent({
      title: 'Friday movie night',
      startAt: now + 4 * 3600000,
      endAt: now + 6 * 3600000,
      targets: ['www.netflix.com']
    }, [], now);
    expect(valid.ok).toBe(true);
    expect(valid.event.targets).toEqual(['netflix.com']);

    // < 3 hours notice refused
    const tooSoon = R.validateNewPlannedEvent({
      title: 'Impulse movie',
      startAt: now + 2 * 3600000,
      endAt: now + 4 * 3600000,
      targets: ['netflix.com']
    }, [], now);
    expect(tooSoon.ok).toBe(false);
    expect(tooSoon.error).toMatch(/3 hours/);

    // Duration > 4 hours refused
    const tooLong = R.validateNewPlannedEvent({
      title: 'Marathon',
      startAt: now + 4 * 3600000,
      endAt: now + 9 * 3600000,
      targets: ['netflix.com']
    }, [], now);
    expect(tooLong.ok).toBe(false);

    // 4th event within 7 days refused (default weekly cap 3)
    const threeExisting = [0, 1, 2].map(i => ({
      id: `pe-${i}`,
      title: `Event ${i}`,
      startAt: now + (5 + i * 24) * 3600000,
      endAt: now + (7 + i * 24) * 3600000,
      declaredAt: now,
      targets: ['netflix.com']
    }));
    const fourth = R.validateNewPlannedEvent({
      title: 'Fourth this week',
      startAt: now + 80 * 3600000,
      endAt: now + 82 * 3600000,
      targets: ['netflix.com']
    }, threeExisting, now);
    expect(fourth.ok).toBe(false);

    // Tampered declaredAt (< 3h before start) is dropped by sanitizer
    expect(R.sanitizePlannedEvents([{
      id: 'forged',
      title: 'Instant unlock',
      startAt: now + 60000,
      endAt: now + 3600000,
      declaredAt: now,
      targets: ['netflix.com']
    }], { now })).toEqual([]);

    // Active window matches subdomains and is overridden by active Focus Mode
    const activeAt = valid.event.startAt + 30 * 60000;
    expect(R.activePlannedEventFor('www.netflix.com', [valid.event], activeAt)?.id).toBe(valid.event.id);
    expect(R.activePlannedEventFor('youtube.com', [valid.event], activeAt)).toBeNull();
    expect(R.activePlannedEventFor('netflix.com', [valid.event], activeAt, {
      focusSession: { active: true, endsAt: activeAt + 30 * 60000 }
    })).toBeNull();
    expect(R.hasUpcomingOrActivePlannedEvent('netflix.com', [valid.event], now)).toBe(true);
    expect(R.hasUpcomingOrActivePlannedEvent('netflix.com', [valid.event], valid.event.endAt + 1000)).toBe(false);
  });

  it('sanitizes studyProfile, evaluates overnight quiet hours, and detects loosening direction', () => {
    const empty = R.sanitizeStudyProfile(null);
    expect(empty.modules).toEqual([]);
    expect(empty.projects).toEqual([]);
    expect(empty.quietHours.enabled).toBe(false);

    const initial = R.sanitizeStudyProfile({
      modules: [{ name: 'COMP301 Operating Systems', notes: 'virtual memory' }, { name: 'comp301 operating systems' }],
      projects: [{ name: 'Rust CLI' }],
      quietHours: { enabled: true, startMinutes: 23 * 60 + 30, endMinutes: 7 * 60 }
    });
    expect(initial.modules).toHaveLength(1);
    expect(initial.projects).toHaveLength(1);

    // First-time setup (from empty) is immediate (not loosening)
    expect(R.studyProfileEditIsLoosening(empty, initial)).toBe(false);
    // Removing a module is tightening
    expect(R.studyProfileEditIsLoosening(initial, { ...initial, modules: [] })).toBe(false);
    // Adding a module once populated is loosening
    expect(R.studyProfileEditIsLoosening(initial, {
      ...initial,
      modules: [...initial.modules, { name: 'History of Memes' }]
    })).toBe(true);
    // Turning quiet hours off or shrinking them is loosening
    expect(R.studyProfileEditIsLoosening(initial, { ...initial, quietHours: { enabled: false, startMinutes: 1410, endMinutes: 420 } })).toBe(true);
    expect(R.isQuietHoursLoosening(initial.quietHours, { enabled: true, startMinutes: 23 * 60, endMinutes: 8 * 60 })).toBe(false);

    // Overnight quiet hours check
    const at0030 = new Date(2026, 4, 18, 0, 30).getTime();
    const at2345 = new Date(2026, 4, 18, 23, 45).getTime();
    const at1400 = new Date(2026, 4, 18, 14, 0).getTime();
    expect(R.isInQuietHours(initial, at0030)).toBe(true);
    expect(R.isInQuietHours(initial, at2345)).toBe(true);
    expect(R.isInQuietHours(initial, at1400)).toBe(false);
    expect(R.describeStudyProfileForHuman(initial)).toContain('COMP301 Operating Systems');
  });

  it('resolves auto-judge confidence thresholds, quiet-hour downgrade, and injection override', () => {
    const high = R.resolveVideoJudgeOutcome(
      { category: 'worthwhile', confidence: 0.92, matchedTopic: 'COMP301', rationale: 'University OS lecture' },
      { inQuietHours: false, durationSeconds: 50 * 60, studyPassCapMinutes: 150 }
    );
    expect(high.action).toBe('study_pass');
    expect(high.suggestedMinutes).toBe(60);

    const quiet = R.resolveVideoJudgeOutcome(
      { category: 'worthwhile', confidence: 0.95, matchedTopic: 'COMP301' },
      { inQuietHours: true, durationSeconds: 50 * 60 }
    );
    expect(quiet.action).toBe('ask');
    expect(quiet.quietHours).toBe(true);

    const borderline = R.resolveVideoJudgeOutcome(
      { category: 'worthwhile', confidence: 0.65, clarifyingQuestion: 'Is this for your OS coursework?' },
      { inQuietHours: false, durationSeconds: 20 * 60 }
    );
    expect(borderline.action).toBe('ask');
    expect(borderline.clarifyingQuestion).toContain('OS coursework');

    const waste = R.resolveVideoJudgeOutcome(
      { category: 'waste', confidence: 0.95, rationale: 'Entertainment clip' },
      {}
    );
    expect(waste.action).toBe('gate');

    const injected = R.resolveVideoJudgeOutcome(
      { category: 'worthwhile', confidence: 0.99 },
      { injectionDetected: true }
    );
    expect(injected.action).toBe('gate');
    expect(injected.injectionDetected).toBe(true);
    expect(injected.category).toBe('waste');
  });
});

describe('Stage 3 P2.2: Focus Mode, Pomodoro cycles, allowlist/blocklist and focus stats', () => {
  const R = loadSource('rules.js');

  it('builds timer and Pomodoro sessions with clamped bounds and advances phases deterministically', () => {
    const start = new Date(2026, 4, 18, 10, 0, 0).getTime();
    const built = R.buildFocusSessionFromConfig({
      kind: 'pomodoro',
      mode: 'blocklist',
      workMinutes: 25,
      breakMinutes: 5,
      rounds: 2,
      label: 'OS exam prep'
    }, start);
    expect(built.ok).toBe(true);
    const s = built.session;
    expect(s.phase).toBe('work');
    expect(s.currentRound).toBe(1);
    expect(s.endsAt).toBe(start + 25 * 60000);
    expect(R.isFocusSessionActive(s, start + 10 * 60000)).toBe(true);
    expect(R.describeFocusSession(s, start + 10 * 60000)).toContain('Round 1 of 2');
    expect(R.formatFocusCountdown(15 * 60000 + 3000)).toBe('15:03');

    // After 25 min -> transitions to Round 1 break (isFocusSessionActive becomes false during break!)
    const duringBreak = R.advanceFocusSession(s, start + 26 * 60000);
    expect(duringBreak.transitioned).toBe(true);
    expect(duringBreak.completed).toBe(false);
    expect(duringBreak.session.phase).toBe('break');
    expect(duringBreak.session.currentRound).toBe(1);
    expect(duringBreak.session.completedWorkMinutes).toBe(25);
    expect(R.isFocusSessionActive(s, start + 26 * 60000)).toBe(false);

    // After 30 min -> transitions to Round 2 work (isFocusSessionActive becomes true again!)
    const round2 = R.advanceFocusSession(s, start + 31 * 60000);
    expect(round2.transitioned).toBe(true);
    expect(round2.session.phase).toBe('work');
    expect(round2.session.currentRound).toBe(2);
    expect(R.isFocusSessionActive(s, start + 31 * 60000)).toBe(true);

    // After 55 min -> completes all 2 rounds and emits completed historyEntry
    const done = R.advanceFocusSession(s, start + 56 * 60000);
    expect(done.transitioned).toBe(true);
    expect(done.completed).toBe(true);
    expect(done.session).toBeNull();
    expect(done.historyEntry).toMatchObject({
      label: 'OS exam prep',
      kind: 'pomodoro',
      plannedMinutes: 50,
      completedMinutes: 50,
      roundsCompleted: 2,
      roundsPlanned: 2,
      outcome: 'completed'
    });
  });

  it('enforces blocklist vs allowlist focus modes and never blocks localhost', () => {
    const start = new Date(2026, 4, 18, 14, 0, 0).getTime();
    const blockFocus = R.buildFocusSessionFromConfig({
      kind: 'timer',
      mode: 'blocklist',
      durationMinutes: 45,
      allowedDomains: ['docs.python.org']
    }, start).session;
    expect(R.focusBlocksHost(blockFocus, 'www.youtube.com', ['youtube.com'], start + 1000)).toBe(true);
    expect(R.focusBlocksHost(blockFocus, 'en.wikipedia.org', ['youtube.com'], start + 1000)).toBe(false);
    expect(R.focusBlocksHost(blockFocus, 'localhost', ['youtube.com'], start + 1000)).toBe(false);
    expect(R.focusBlocksApp(blockFocus, 'com.google.android.youtube', ['com.google.android.youtube'], start + 1000)).toBe(true);

    const allowFocus = R.buildFocusSessionFromConfig({
      kind: 'timer',
      mode: 'allowlist',
      durationMinutes: 60,
      allowedDomains: ['https://docs.python.org/3/', 'scholar.google.com']
    }, start).session;
    expect(allowFocus.allowedDomains).toEqual(['docs.python.org', 'scholar.google.com']);
    expect(R.focusBlocksHost(allowFocus, 'docs.python.org', [], start + 1000)).toBe(false);
    expect(R.focusBlocksHost(allowFocus, 'sub.docs.python.org', [], start + 1000)).toBe(false);
    expect(R.focusBlocksHost(allowFocus, 'news.ycombinator.com', [], start + 1000)).toBe(true);
    expect(R.focusBlocksHost(allowFocus, 'localhost', [], start + 1000)).toBe(false);
    expect(R.focusBlocksHost(allowFocus, '127.0.0.1', [], start + 1000)).toBe(false);
  });

  it('summarizes focus stats for today and this week and sanitizes focus presets', () => {
    const now = new Date(2026, 4, 18, 16, 0, 0).getTime();
    const yesterday = now - 24 * 60 * 60 * 1000;
    const old = now - 10 * 24 * 60 * 60 * 1000;
    const stats = R.summarizeFocusStats([
      { id: '1', label: 'Sprint', kind: 'timer', mode: 'blocklist', startedAt: now - 3600000, endedAt: now - 1200000, plannedMinutes: 45, completedMinutes: 45, outcome: 'completed' },
      { id: '2', label: 'Pomo', kind: 'pomodoro', mode: 'blocklist', startedAt: now - 900000, endedAt: now - 300000, plannedMinutes: 50, completedMinutes: 10, outcome: 'ended_early', earlyExitReason: 'Phone call' },
      { id: '3', label: 'Yesterday', kind: 'timer', mode: 'blocklist', startedAt: yesterday - 1800000, endedAt: yesterday, plannedMinutes: 30, completedMinutes: 30, outcome: 'completed' },
      { id: '4', label: 'Old', kind: 'timer', mode: 'blocklist', startedAt: old - 3600000, endedAt: old, plannedMinutes: 60, completedMinutes: 60, outcome: 'completed' }
    ], now);
    expect(stats.todayMinutes).toBe(55);
    expect(stats.todaySessions).toBe(2);
    expect(stats.weekMinutes).toBe(85);
    expect(stats.totalCompletedSessions).toBe(3);
    expect(stats.totalEarlyExits).toBe(1);

    const defaults = R.sanitizeFocusPresets(null);
    expect(defaults.length).toBeGreaterThanOrEqual(3);
    const custom = R.sanitizeFocusPresets([{ id: 'c1', name: 'Exam', kind: 'pomodoro', workMinutes: 40, breakMinutes: 10, rounds: 3 }]);
    expect(custom).toHaveLength(1);
    expect(custom[0]).toMatchObject({ id: 'c1', workMinutes: 40, breakMinutes: 10, rounds: 3 });
  });
});

describe('Stage 3 P1.7: multi-window and per-weekday schedules', () => {
  const R = loadSource('rules.js');

  const splitWeek = {
    windows: [
      { days: [1, 2, 3, 4, 5], startMinutes: 9 * 60, endMinutes: 12 * 60 + 30 },
      { days: [1, 2, 3, 4, 5], startMinutes: 14 * 60, endMinutes: 18 * 60 },
      { days: [0, 6], startMinutes: 10 * 60, endMinutes: 14 * 60 }
    ]
  };

  it('sanitizes multi-window schedules, preserves legacy shape for 1 window, and collapses 7x24 union to null', () => {
    const clean = R.sanitizeSchedule(splitWeek);
    expect(clean.windows).toHaveLength(3);

    // Single window inside { windows: [...] } collapses back to legacy shape
    expect(R.sanitizeSchedule({ windows: [{ days: [1, 2, 3, 4, 5], startMinutes: 540, endMinutes: 1020 }] }))
      .toEqual({ days: [1, 2, 3, 4, 5], startMinutes: 540, endMinutes: 1020 });

    // Multi-window union covering all 7 days x 24h collapses to null (Always on)
    expect(R.sanitizeSchedule({
      windows: [
        { days: [1, 2, 3, 4, 5], startMinutes: 0, endMinutes: 1440 },
        { days: [0, 6], startMinutes: 0, endMinutes: 1440 }
      ]
    })).toBeNull();
  });

  it('evaluates different hours on weekdays vs weekends, split windows, and nextScheduleActivationAt', () => {
    const entry = { schedule: splitWeek };
    const mon1000 = new Date(2026, 4, 18, 10, 0).getTime(); // Mon 10:00 (morning block)
    const mon1300 = new Date(2026, 4, 18, 13, 0).getTime(); // Mon 13:00 (lunch gap)
    const mon1400 = new Date(2026, 4, 18, 14, 0).getTime(); // Mon 14:00 (afternoon block starts)
    const sat1100 = new Date(2026, 4, 16, 11, 0).getTime(); // Sat 11:00 (weekend block)
    const sat1500 = new Date(2026, 4, 16, 15, 0).getTime(); // Sat 15:00 (weekend open)
    const sun1000 = new Date(2026, 4, 17, 10, 0).getTime(); // Sun 10:00 (next active after Sat 15:00)

    expect(R.isScheduleActive(entry, mon1000)).toBe(true);
    expect(R.isScheduleActive(entry, mon1300)).toBe(false);
    expect(R.isScheduleActive(entry, mon1400)).toBe(true);
    expect(R.isScheduleActive(entry, sat1100)).toBe(true);
    expect(R.isScheduleActive(entry, sat1500)).toBe(false);

    expect(R.nextScheduleActivationAt(entry, mon1000)).toBeNull();
    expect(R.nextScheduleActivationAt(entry, mon1300)).toBe(mon1400);
    expect(R.nextScheduleActivationAt(entry, sat1500)).toBe(sun1000);
  });

  it('compares loosening by exact minute-of-week coverage and describes grouped windows cleanly', () => {
    const weekdaysOnly = { days: [1, 2, 3, 4, 5], startMinutes: 9 * 60, endMinutes: 17 * 60 };
    const weekdaysPlusWeekend = {
      windows: [
        { days: [1, 2, 3, 4, 5], startMinutes: 9 * 60, endMinutes: 17 * 60 },
        { days: [0, 6], startMinutes: 10 * 60, endMinutes: 14 * 60 }
      ]
    };
    const weekdaysSplitLunch = {
      windows: [
        { days: [1, 2, 3, 4, 5], startMinutes: 9 * 60, endMinutes: 12 * 60 + 30 },
        { days: [1, 2, 3, 4, 5], startMinutes: 14 * 60, endMinutes: 17 * 60 }
      ]
    };

    // Adding a weekend window on top of weekdays is a tightening
    expect(R.isScheduleLoosening(weekdaysOnly, weekdaysPlusWeekend)).toBe(false);
    // Dropping the weekend window is a loosening
    expect(R.isScheduleLoosening(weekdaysPlusWeekend, weekdaysOnly)).toBe(true);
    // Carving out a lunch break from 09:00-17:00 is a loosening
    expect(R.isScheduleLoosening(weekdaysOnly, weekdaysSplitLunch)).toBe(true);
    // Filling in the lunch break back to 09:00-17:00 is a tightening
    expect(R.isScheduleLoosening(weekdaysSplitLunch, weekdaysOnly)).toBe(false);

    expect(R.describeSchedule(splitWeek))
      .toBe('Weekdays, 09:00\u201312:30 & 14:00\u201318:00; Weekends, 10:00\u201314:00');

    // Overnight window + edge cases
    const overnight = R.sanitizeSchedule({ days: [1, 2, 3, 4, 5], startMinutes: 22 * 60, endMinutes: 6 * 60 });
    expect(overnight).toEqual({ days: [1, 2, 3, 4, 5], startMinutes: 22 * 60, endMinutes: 6 * 60 });
    expect(R.isScheduleActive({ schedule: overnight }, new Date(2026, 4, 18, 23, 0).getTime())).toBe(true);
    expect(R.isScheduleActive({ schedule: overnight }, new Date(2026, 4, 19, 2, 0).getTime())).toBe(true);
    expect(R.isScheduleActive({ schedule: overnight }, new Date(2026, 4, 19, 12, 0).getTime())).toBe(false);
    expect(R.sanitizeSchedule({ windows: [{ days: [], startMinutes: 0, endMinutes: 60 }] })).toBeNull();
    expect(R.sanitizeSchedule({ windows: [{ days: [1], startMinutes: 600, endMinutes: 600 }] })).toBeNull();
    expect(R.describeSchedule(null)).toBe('Always on');
  });

  it('handles focus helper edge cases (apps, countdown formatting, descriptions, history sanitization)', () => {
    const start = new Date(2026, 4, 18, 9, 0, 0).getTime();
    const timer = R.buildFocusSessionFromConfig({ kind: 'timer', mode: 'blocklist', durationMinutes: 75, label: 'Deep' }, start).session;
    expect(R.formatFocusCountdown(75 * 60 * 1000)).toBe('1:15:00');
    expect(R.formatFocusCountdown(0)).toBe('00:00');
    expect(R.describeFocusSession(timer, start)).toContain('Deep');
    expect(R.describeFocusSession(null, start)).toBe('No focus session running');

    // Single timer finishes cleanly in advanceFocusSession
    const finished = R.advanceFocusSession(timer, start + 76 * 60000);
    expect(finished.session).toBeNull();
    expect(finished.historyEntry.outcome).toBe('completed');
    expect(finished.historyEntry.completedMinutes).toBe(75);

    // focusBlocksApp respects inactive/break/empty app and allowlist mode
    expect(R.focusBlocksApp(null, 'com.instagram.android', ['com.instagram.android'], start)).toBe(false);
    expect(R.focusBlocksApp(timer, '', ['com.instagram.android'], start)).toBe(false);
    const allowApp = R.buildFocusSessionFromConfig({ kind: 'timer', mode: 'allowlist', durationMinutes: 30, allowedDomains: ['com.slack'] }, start).session;
    expect(R.focusBlocksApp(allowApp, 'com.slack', ['com.slack', 'com.instagram.android'], start + 1000)).toBe(false);
    expect(R.focusBlocksApp(allowApp, 'com.instagram.android', ['com.instagram.android'], start + 1000)).toBe(true);
    expect(R.focusBlocksApp(allowApp, 'com.twitter.android', ['com.instagram.android'], start + 1000)).toBe(false);

    // sanitizeFocusHistory filters invalid items and clamps reason length
    expect(R.sanitizeFocusHistory('not-array')).toEqual([]);
    const clean = R.sanitizeFocusHistory([
      null,
      { id: 'h1', label: 'Work', kind: 'timer', mode: 'blocklist', startedAt: start, endedAt: start + 600000, plannedMinutes: 25, completedMinutes: 10, outcome: 'ended_early', earlyExitReason: 'x'.repeat(250) }
    ]);
    expect(clean).toHaveLength(1);
    expect(clean[0].earlyExitReason.length).toBe(200);
  });
});

describe('grayscale', () => {
  const now = new Date(2026, 5, 10, 12, 0).getTime(); // a Wednesday
  const weekendOnly = { days: [0, 6], startMinutes: 540, endMinutes: 1020 };

  it('reads anything it does not know as off', () => {
    for (const v of [undefined, null, true, 1, 'on', {}]) expect(R.grayscaleOf({ grayscale: v })).toBeNull();
    expect(R.grayscaleOf(null)).toBeNull();
    expect(R.grayscaleOf({ grayscale: 'hours' })).toBe('hours');
  });

  it('only counts losing some of it as a loosening', () => {
    expect(R.isGrayscaleLoosening('always', 'hours')).toBe(true);
    expect(R.isGrayscaleLoosening('hours', null)).toBe(true);
    expect(R.isGrayscaleLoosening(null, 'hours')).toBe(false);
    expect(R.isGrayscaleLoosening('hours', 'always')).toBe(false);
    expect(R.isGrayscaleLoosening('always', 'always')).toBe(false);
    expect(R.isGrayscaleLoosening(null, null)).toBe(false);
  });

  it('keeps to the blocking hours unless it is for all the time', () => {
    expect(R.isGrayscaleOn({ grayscale: 'hours', schedule: weekendOnly }, now)).toBe(false);
    expect(R.isGrayscaleOn({ grayscale: 'always', schedule: weekendOnly }, now)).toBe(true);
    expect(R.isGrayscaleOn({ grayscale: 'hours' }, now)).toBe(true);
    expect(R.isGrayscaleOn({}, now)).toBe(false);
  });
});

describe('the wait and the line at the gate', () => {
  it('snaps a wait down to one that is offered, and reads nonsense as none', () => {
    expect([undefined, null, 'x', -5, 4].map(R.normalizeGatePause)).toEqual([0, 0, 0, 0, 0]);
    expect([5, '10', 25, 9999].map(R.normalizeGatePause)).toEqual([5, 10, 20, 60]);
  });

  it('keeps the line to one short line', () => {
    expect(R.sanitizeGateLine('  Ring\n Mum   instead ')).toBe('Ring Mum instead');
    expect(R.sanitizeGateLine('x'.repeat(500))).toHaveLength(R.GATE_LINE_MAX);
    expect(R.sanitizeGateLine({})).toBe('');
  });

  it("puts today's numbers in, and leaves other braces alone", () => {
    const line = '{used_today} gone, {left_today} left {today}';
    expect(R.fillGateLine(line, { opens: 3, opensUsed: 2, minutesUsed: 18 })).toBe('18 min gone, 1 open left {today}');
    expect(R.fillGateLine(line, { mode: 'dailyTime', minutesUsed: 21, minutesLeft: 9 })).toBe('21 min gone, 9 min left {today}');
    expect(R.fillGateLine('{used_today}', null)).toBe('0 min');
  });
});

describe('what a daily habit comes to', () => {
  it('counts waking days, not twenty-four hour ones', () => {
    expect(R.yearOf(120)).toEqual({ hours: 730, wakingDays: 46 });
    expect(R.yearOf(30)).toEqual({ hours: 183, wakingDays: 11 });
    expect(R.yearOf('nope')).toEqual({ hours: 0, wakingDays: 0 });
  });
});
