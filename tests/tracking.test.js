import { describe, it, expect } from 'vitest';
import { loadTracking, makeMockChrome, loadSource } from './load.js';

// Helper: load tracking with fresh empty storage.
function fresh(seed = {}) {
  return loadTracking({ seed });
}

describe('dateKey / daysAgoKeys', () => {
  it('dateKey formats YYYY-MM-DD with zero padding', () => {
    const { ctx } = fresh();
    expect(ctx.dateKey(new Date(2026, 0, 5))).toBe('2026-01-05');
    expect(ctx.dateKey(new Date(2026, 11, 31))).toBe('2026-12-31');
  });

  it('dateKey defaults to today', () => {
    const { ctx } = fresh();
    const now = new Date();
    const expected = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    expect(ctx.dateKey()).toBe(expected);
  });

  it('daysAgoKeys returns n descending consecutive day keys ending today', () => {
    const { ctx } = fresh();
    const keys = ctx.daysAgoKeys(7);
    expect(keys).toHaveLength(7);
    expect(keys[0]).toBe(ctx.dateKey()); // today first
    // each key is one day before the previous
    for (let i = 1; i < keys.length; i++) {
      const prev = new Date(keys[i - 1] + 'T00:00:00');
      const cur = new Date(keys[i] + 'T00:00:00');
      expect((prev - cur) / 86400000).toBe(1);
    }
    // all unique
    expect(new Set(keys).size).toBe(7);
  });
});

describe('recordGrant -> getStatsForDomain', () => {
  it('reflects grantsToday and reasonsToday', async () => {
    const { ctx } = fresh();
    await ctx.recordGrant('twitter.com', 10, 'check DMs');
    await ctx.recordGrant('twitter.com', 5, 'reply to friend');

    const stats = await ctx.getStatsForDomain('twitter.com');
    expect(stats.grantsToday).toBe(2);
    expect(stats.reasonsToday).toEqual(['check DMs', 'reply to friend']);
  });

  it('filters out blank reasons from reasonsToday', async () => {
    const { ctx } = fresh();
    await ctx.recordGrant('x.com', 10, '   ');
    await ctx.recordGrant('x.com', 10, 'real reason');
    const stats = await ctx.getStatsForDomain('x.com');
    expect(stats.grantsToday).toBe(2);
    expect(stats.reasonsToday).toEqual(['real reason']);
  });

  // The quick check is a separate lane: it must never consume one of the
  // day's grants, or the "free glance" would drain the negotiation budget.
  it('a quick check counts in its own lane, not against grants', async () => {
    const { ctx } = fresh();
    await ctx.recordGrant('twitter.com', 3, 'check delivery', { quickCheck: true });

    const stats = await ctx.getStatsForDomain('twitter.com');
    expect(stats.grantsToday).toBe(0);
    expect(stats.quickChecksToday).toBe(1);
    expect(stats.reasonsToday).toEqual(['check delivery']);
    const [session] = stats.sessionsToday;
    expect(session.quickCheck).toBe(true);
  });

  it('mixed day counts each lane separately and normal sessions are unflagged', async () => {
    const { ctx } = fresh();
    await ctx.recordGrant('twitter.com', 10, 'reply to friend');
    await ctx.recordGrant('twitter.com', 3, 'check DMs', { quickCheck: true });

    const stats = await ctx.getStatsForDomain('twitter.com');
    expect(stats.grantsToday).toBe(1);
    expect(stats.quickChecksToday).toBe(1);
    expect(stats.sessionsToday.map(s => s.quickCheck)).toEqual([false, true]);
  });

  it('recentDays carries the quickChecks tally', async () => {
    const { ctx } = fresh();
    const yesterday = ctx.daysAgoKeys(2)[1];
    const { ctx: seeded } = fresh({
      dailyStats: {
        [yesterday]: { 'twitter.com': { minutes: 3, grants: 0, quickChecks: 2, sessions: [] } }
      }
    });
    const stats = await seeded.getStatsForDomain('twitter.com');
    expect(stats.recentDays[0].quickChecks).toBe(2);
  });
});

// Minutes alone cannot tell "asked for 10, left after 4" from "asked for 10
// and had to be interrupted at 10" — and that is the only real evidence for
// how many minutes the next grant deserves.
describe('session outcomes', () => {
  it('stamps the outcome onto the grant that opened the session', async () => {
    const { ctx } = fresh();
    await ctx.recordGrant('twitter.com', 10, 'check DMs');
    await ctx.recordSessionMinutes('twitter.com', 4, 'closed_early');

    const [session] = (await ctx.getStatsForDomain('twitter.com')).sessionsToday;
    expect(session.outcome).toBe('closed_early');
    expect(session.usedMinutes).toBe(4);
    expect(session.grantedMinutes).toBe(10);
  });

  it('stamps each grant separately, oldest open one first', async () => {
    const { ctx } = fresh();
    await ctx.recordGrant('twitter.com', 10, 'first');
    await ctx.recordSessionMinutes('twitter.com', 10, 'ran_out');
    await ctx.recordGrant('twitter.com', 5, 'second');
    await ctx.recordSessionMinutes('twitter.com', 2, 'closed_early');

    const sessions = (await ctx.getStatsForDomain('twitter.com')).sessionsToday;
    expect(sessions.map(s => [s.reason, s.outcome])).toEqual([
      ['first', 'ran_out'],
      ['second', 'closed_early']
    ]);
  });

  it('leaves a still-running session unstamped', async () => {
    const { ctx } = fresh();
    await ctx.recordGrant('twitter.com', 10, 'in progress');
    const [session] = (await ctx.getStatsForDomain('twitter.com')).sessionsToday;
    expect(session.outcome).toBeNull();
    expect(session.usedMinutes).toBeNull();
  });

  it('records an outcome even when the pass earned no minutes at all', async () => {
    const { ctx } = fresh();
    await ctx.recordGrant('twitter.com', 10, 'check DMs');
    await ctx.recordSessionMinutes('twitter.com', 0, 'closed_early');

    const stats = await ctx.getStatsForDomain('twitter.com');
    expect(stats.minutesToday).toBe(0);
    expect(stats.sessionsToday[0].outcome).toBe('closed_early');
  });

  it('banks minutes as before when no outcome is given', async () => {
    const { ctx } = fresh();
    await ctx.recordGrant('twitter.com', 10, 'check DMs');
    await ctx.recordSessionMinutes('twitter.com', 6);
    const stats = await ctx.getStatsForDomain('twitter.com');
    expect(stats.minutesToday).toBe(6);
    expect(stats.sessionsToday[0].outcome).toBeNull();
  });
});

// A pattern is only visible across days. The coach used to see today and
// nothing else, so "fourth evening running" was unsayable.
describe('recentDays', () => {
  const dayKey = (ctx, back) => ctx.daysAgoKeys(back + 1)[back];

  it('reports earlier days for this site, most recent first, excluding today', async () => {
    const probe = loadSource('tracking.js');
    const seed = {
      dailyStats: {
        [dayKey(probe, 0)]: { 'reddit.com': { minutes: 5, grants: 1, sessions: [{ reason: 'today' }] } },
        [dayKey(probe, 1)]: { 'reddit.com': { minutes: 30, grants: 2, sessions: [{ reason: 'yesterday' }] } },
        [dayKey(probe, 3)]: { 'reddit.com': { minutes: 12, grants: 1, sessions: [{ reason: 'three days ago' }] } }
      }
    };
    const { ctx } = loadTracking({ seed });
    const { recentDays } = await ctx.getStatsForDomain('reddit.com');

    expect(recentDays.map(d => d.date)).toEqual([dayKey(ctx, 1), dayKey(ctx, 3)]);
    expect(recentDays[0]).toMatchObject({ minutes: 30, grants: 2, reasons: ['yesterday'] });
  });

  it('ignores other domains and days beyond the week', async () => {
    const probe = loadSource('tracking.js');
    const seed = {
      dailyStats: {
        [dayKey(probe, 1)]: { 'twitter.com': { minutes: 10, grants: 1, sessions: [] } },
        [dayKey(probe, 20)]: { 'reddit.com': { minutes: 90, grants: 5, sessions: [] } }
      }
    };
    const { ctx } = loadTracking({ seed });
    expect((await ctx.getStatsForDomain('reddit.com')).recentDays).toEqual([]);
  });

  it('tallies how each earlier day\'s passes ended', async () => {
    const probe = loadSource('tracking.js');
    const seed = {
      dailyStats: {
        [dayKey(probe, 1)]: {
          'reddit.com': {
            minutes: 30, grants: 3,
            sessions: [
              { reason: 'a', outcome: 'ran_out' },
              { reason: 'b', outcome: 'ran_out' },
              { reason: 'c', outcome: 'closed_early' },
              { reason: 'd' } // never stamped — not a completed pass
            ]
          }
        }
      }
    };
    const { ctx } = loadTracking({ seed });
    const { recentDays } = await ctx.getStatsForDomain('reddit.com');
    expect(recentDays[0].outcomes).toEqual({ ran_out: 2, closed_early: 1 });
    expect(recentDays[0].walkedAway).toBe(0);
  });
});

// The gate's seven-day strip reads this series. Unlike recentDays it keeps
// today and the empty days, because a strip needs every day in its place.
describe('getStatsForDomain dailyMinutes', () => {
  const dayKey = (ctx, back) => ctx.daysAgoKeys(back + 1)[back];

  it('is seven days oldest first, ending today, with empty days as zero', async () => {
    const probe = loadSource('tracking.js');
    const seed = {
      dailyStats: {
        [dayKey(probe, 0)]: { 'reddit.com': { minutes: 12.4, grants: 1, sessions: [] } },
        [dayKey(probe, 2)]: { 'reddit.com': { minutes: 40, grants: 2, sessions: [] }, 'x.com': { minutes: 99 } },
        [dayKey(probe, 6)]: { 'reddit.com': { minutes: 5, grants: 1, sessions: [] } },
        // Outside the week: not in the series.
        [dayKey(probe, 7)]: { 'reddit.com': { minutes: 300, grants: 9, sessions: [] } }
      }
    };
    const { ctx } = loadTracking({ seed });
    const { dailyMinutes } = await ctx.getStatsForDomain('reddit.com');
    expect(dailyMinutes.map(d => d.date)).toEqual(probe.daysAgoKeys(7).reverse());
    expect(dailyMinutes.map(d => d.minutes)).toEqual([5, 0, 0, 0, 40, 0, 12]);
  });

  it('is seven zeros for a target with no history', async () => {
    const { ctx } = fresh();
    const { dailyMinutes } = await ctx.getStatsForDomain('nothing.example');
    expect(dailyMinutes).toHaveLength(7);
    expect(dailyMinutes.every(d => d.minutes === 0)).toBe(true);
  });
});

// Walking away from the gate is the habit the whole tool exists to build, and
// until now it left no record at all: gated 12 times / granted 0 looked the
// same as never having visited.
describe('recordWalkAway', () => {
  it('creates the domain entry and counts, touching nothing else', async () => {
    const { ctx } = fresh();
    await ctx.recordWalkAway('twitter.com');
    await ctx.recordWalkAway('twitter.com');
    const stats = await ctx.getStatsForDomain('twitter.com');
    expect(stats.walkedAwayToday).toBe(2);
    expect(stats.minutesToday).toBe(0);
    expect(stats.grantsToday).toBe(0);
    expect(stats.sessionsToday).toEqual([]);
  });

  it('increments alongside an existing record without disturbing it', async () => {
    const { ctx } = fresh();
    await ctx.recordGrant('twitter.com', 10, 'check DMs');
    await ctx.recordSessionMinutes('twitter.com', 4, 'closed_early');
    await ctx.recordWalkAway('twitter.com');
    const stats = await ctx.getStatsForDomain('twitter.com');
    expect(stats.walkedAwayToday).toBe(1);
    expect(stats.grantsToday).toBe(1);
    expect(stats.minutesToday).toBe(4);
    expect(stats.reasonsToday).toEqual(['check DMs']);
    expect(stats.sessionsToday[0].outcome).toBe('closed_early');
  });

  it('ignores a missing domain', async () => {
    const { ctx, chrome } = fresh();
    await ctx.recordWalkAway('');
    expect(chrome.storage._store.dailyStats).toBeUndefined();
  });

  it('sums the week including today and excludes days beyond it', async () => {
    const probe = loadSource('tracking.js');
    const dayKey = (back) => probe.daysAgoKeys(back + 1)[back];
    const seed = {
      dailyStats: {
        [dayKey(0)]: { 'reddit.com': { minutes: 0, grants: 0, sessions: [], walkedAway: 1 } },
        [dayKey(3)]: { 'reddit.com': { minutes: 5, grants: 1, sessions: [], walkedAway: 2 } },
        [dayKey(20)]: { 'reddit.com': { minutes: 5, grants: 1, sessions: [], walkedAway: 9 } }
      }
    };
    const { ctx } = loadTracking({ seed });
    const stats = await ctx.getStatsForDomain('reddit.com');
    expect(stats.walkedAwayToday).toBe(1);
    expect(stats.walkedAwayWeek).toBe(3); // today's 1 + three-days-ago's 2
  });
});

describe('recordSessionMinutes', () => {
  it('banks a paused visit on the day it began after midnight', async () => {
    const { ctx, chrome } = fresh();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    yesterday.setHours(12, 0, 0, 0);
    await ctx.recordSessionMinutes('twitter.com', 2, 'ran_out', yesterday.getTime());
    expect(chrome.storage._store.dailyStats[ctx.dateKey(yesterday)]['twitter.com'].minutes).toBe(2);
    expect((await ctx.getStatsForDomain('twitter.com')).minutesToday).toBe(0);
  });

  it('accumulates minutesToday and minutesTodayAll', async () => {
    const { ctx } = fresh();
    await ctx.recordSessionMinutes('twitter.com', 7);
    await ctx.recordSessionMinutes('twitter.com', 3);
    await ctx.recordSessionMinutes('reddit.com', 5);

    const twitter = await ctx.getStatsForDomain('twitter.com');
    expect(twitter.minutesToday).toBe(10);
    expect(twitter.minutesTodayAll).toBe(15); // 10 twitter + 5 reddit

    const reddit = await ctx.getStatsForDomain('reddit.com');
    expect(reddit.minutesToday).toBe(5);
    expect(reddit.minutesTodayAll).toBe(15);
  });

  it('ignores zero / negative / missing domain', async () => {
    const { ctx } = fresh();
    await ctx.recordSessionMinutes('twitter.com', 0);
    await ctx.recordSessionMinutes('', 5);
    await ctx.recordSessionMinutes('twitter.com', -3);
    const stats = await ctx.getStatsForDomain('twitter.com');
    expect(stats.minutesToday).toBe(0);
  });

  it('maintains allTimeStats across sessions', async () => {
    const { ctx, chrome } = fresh();
    await ctx.recordSessionMinutes('twitter.com', 8);
    await ctx.recordSessionMinutes('twitter.com', 4);
    expect(chrome.storage._store.allTimeStats['twitter.com']).toBe(12);
    const stats = await ctx.getStatsForDomain('twitter.com');
    expect(stats.minutesAllTime).toBe(12);
  });
});

describe('aggregation across days and domains', () => {
  it('sums week/month/year correctly when seeded with prior days', async () => {
    // Build a seed using a tracking ctx to get correct day keys.
    const probe = loadSource('tracking.js', { chrome: makeMockChrome() });
    const keys = probe.daysAgoKeys(40); // 0..39 days ago
    const today = keys[0];
    const threeAgo = keys[3];
    const tenAgo = keys[10];
    const fortyAgo = keys[39];

    const dailyStats = {
      [today]: { 'twitter.com': { minutes: 10, grants: 1, sessions: [{ reason: 'a' }] } },
      [threeAgo]: { 'twitter.com': { minutes: 20, grants: 0, sessions: [] } },
      [tenAgo]: { 'twitter.com': { minutes: 30, grants: 0, sessions: [] } },
      [fortyAgo]: { 'twitter.com': { minutes: 40, grants: 0, sessions: [] } }
    };

    const { ctx } = fresh({ dailyStats });
    const stats = await ctx.getStatsForDomain('twitter.com');

    expect(stats.minutesToday).toBe(10);
    // week = today + 3-ago (both within last 7 days) = 30
    expect(stats.minutesWeek).toBe(30);
    // month = within last 30 days = today + 3 + 10 = 60
    expect(stats.minutesMonth).toBe(60);
    // year = all four = 100
    expect(stats.minutesYear).toBe(100);
    // allTime falls back to sum of daily when allTimeStats absent = 100
    expect(stats.minutesAllTime).toBe(100);
    // today's reason surfaced
    expect(stats.reasonsToday).toEqual(['a']);
  });

  it('getStatsSummary gives the Today tab opens as well as minutes, per target', async () => {
    const { ctx } = fresh();
    await ctx.recordGrant('twitter.com', 10, 'a');
    await ctx.recordGrant('twitter.com', 10, 'b');
    await ctx.recordGrant('twitter.com', 5, 'more', { negotiated: true });
    await ctx.recordSessionMinutes('twitter.com', 24);
    const summary = await ctx.getStatsSummary();
    expect(summary.perTargetToday['twitter.com']).toEqual({ minutes: 24, grants: 3, negotiated: 1 });
  });

  it('getStatsSummary lays out the week oldest first, with empty days and days before setup', async () => {
    const twoDaysAgo = new Date();
    twoDaysAgo.setDate(twoDaysAgo.getDate() - 2);
    const { ctx } = fresh({ setupCompletedAt: twoDaysAgo.getTime() });
    const keys = ctx.daysAgoKeys(7);
    await ctx.recordSessionMinutes('reddit.com', 12);
    const summary = await ctx.getStatsSummary();
    expect(summary.week.map(d => d.date)).toEqual(keys.slice().reverse());
    expect(summary.week[6]).toEqual({ date: keys[0], minutes: 12, kept: true, counted: true });
    expect(summary.week[5].minutes).toBe(0);
    expect(summary.week.filter(d => d.counted)).toHaveLength(3);
  });

  it('getStatsSummary marks a day with a negotiated pass as not kept', async () => {
    const { ctx } = fresh();
    await ctx.recordGrant('reddit.com', 5, 'please', { negotiated: true });
    const summary = await ctx.getStatsSummary();
    expect(summary.week[6].kept).toBe(false);
  });

  it('getStatsSummary aggregates today across sites', async () => {
    const { ctx } = fresh();
    await ctx.recordSessionMinutes('twitter.com', 10);
    await ctx.recordSessionMinutes('reddit.com', 6);
    const summary = await ctx.getStatsSummary();
    expect(summary.minutesToday).toBe(16);
    expect(summary.perSiteToday['twitter.com']).toBe(10);
    expect(summary.perSiteToday['reddit.com']).toBe(6);
  });
});

// A streak day is a day every intention was kept: nothing needed a pass
// negotiated past it. One miss in any seven days is forgiven.
describe('computeStreak', () => {
  const key = (ctx, d) => ctx.dateKey(new Date(2026, 8, d));
  const START = new Date(2026, 8, 1).getTime();
  const missOn = (ctx, ...days) => Object.fromEntries(days.map(d => [key(ctx, d), { 'x.com': { grants: 4, negotiated: 1 } }]));

  it('counts every clean day since setup, today included', () => {
    const { ctx } = fresh();
    expect(ctx.computeStreak({}, key(ctx, 13), START)).toEqual({ days: 13, todayKept: true, graceLeft: 1 });
  });

  it('does not count a day with free opens as a miss', () => {
    const { ctx } = fresh();
    const stats = { [key(ctx, 12)]: { 'x.com': { grants: 3, minutes: 30 } } };
    expect(ctx.computeStreak(stats, key(ctx, 13), START).days).toBe(13);
  });

  it('forgives one miss in seven days, and says the grace is used', () => {
    const { ctx } = fresh();
    const out = ctx.computeStreak(missOn(ctx, 10), key(ctx, 13), START);
    expect(out.days).toBe(12);
    expect(out.graceLeft).toBe(0);
  });

  it('ends at a second miss inside the same seven days', () => {
    const { ctx } = fresh();
    const out = ctx.computeStreak(missOn(ctx, 12, 9), key(ctx, 13), START);
    // 13 and 11-10 are clean; 12 is forgiven; 9 is the second miss in seven days.
    expect(out.days).toBe(3);
  });

  it('forgives misses a week or more apart', () => {
    const { ctx } = fresh();
    const out = ctx.computeStreak(missOn(ctx, 12, 4), key(ctx, 13), START);
    expect(out.days).toBe(11);
  });

  it('shows today as missed without ending the run', () => {
    const { ctx } = fresh();
    const out = ctx.computeStreak(missOn(ctx, 13), key(ctx, 13), START);
    expect(out.todayKept).toBe(false);
    expect(out.days).toBe(12);
  });

  it('counts nothing before setup', () => {
    const { ctx } = fresh();
    expect(ctx.computeStreak({}, key(ctx, 13), new Date(2026, 8, 11).getTime()).days).toBe(3);
  });
});

// Safari's website time reaches the iPhone and Mac apps one way: the extension
// pushes numbers under its own source id, the app adds every source into what
// it shows and never writes any of it back.
describe('website activity bridge', () => {
  function withNative({ seed = {}, userAgent } = {}) {
    const chrome = makeMockChrome(seed);
    const sent = [];
    const extraGlobals = {
      browser: { runtime: { sendNativeMessage: async (_id, msg) => { sent.push(msg); return { ok: true }; } } }
    };
    if (userAgent !== undefined) extraGlobals.IS_APPLE_BUILD = userAgent === 'safari';
    const ctx = loadSource('tracking.js', { chrome, extraGlobals });
    return { ctx, chrome, sent };
  }

  it('mergeDailyStats sums every source into the local days', () => {
    const { ctx } = fresh();
    const today = ctx.dateKey();
    const local = { [today]: { 'reddit.com': { minutes: 4, grants: 1, sessions: [{ reason: 'kept here' }] } } };
    const merged = ctx.mergeDailyStats(local, {
      mac: { updatedAt: 1, days: { [today]: { 'reddit.com': { minutes: 10, negotiated: 1 }, 'x.com': { minutes: 3 } } } },
      work: { updatedAt: 1, days: { [today]: { 'x.com': { minutes: 2 } } } }
    });
    expect(merged[today]['reddit.com']).toMatchObject({ minutes: 14, grants: 1, negotiated: 1 });
    expect(merged[today]['reddit.com'].sessions).toEqual([{ reason: 'kept here' }]);
    expect(merged[today]['x.com'].minutes).toBe(5);
    // The stored object is never mutated by a read.
    expect(local[today]['reddit.com'].minutes).toBe(4);
  });

  it('mergeDailyStats hands back local untouched when nothing was pushed', () => {
    const { ctx } = fresh();
    const local = { '2026-09-01': { 'a.com': { minutes: 1 } } };
    expect(ctx.mergeDailyStats(local, undefined)).toBe(local);
    expect(ctx.mergeDailyStats(local, {})).toBe(local);
  });

  it('getStatsSummary and getUsageLog include pushed website time', async () => {
    const today = new Date();
    const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const { ctx } = fresh({
      dailyStats: { [key]: { 'com.app': { minutes: 5 } } },
      webActivity: { safari: { updatedAt: Date.now(), days: { [key]: { 'reddit.com': { minutes: 12 } } } } }
    });
    const summary = await ctx.getStatsSummary();
    expect(summary.minutesToday).toBe(17);
    expect(summary.perSiteToday['reddit.com']).toBe(12);
    const log = await ctx.getUsageLog(7);
    expect(log.map(e => e.domain)).toEqual(['reddit.com', 'com.app']);
  });

  it('streak starts from the earliest pushed setup when the app has none of its own', async () => {
    const started = Date.now() - 5 * 86400000;
    const { ctx } = fresh({ webActivity: { safari: { updatedAt: Date.now(), startedAt: started, days: {} } } });
    const summary = await ctx.getStatsSummary();
    expect(summary.streak.days).toBe(6);
  });

  it('pushes slimmed numbers only, under a stable source id', async () => {
    const { ctx, chrome, sent } = withNative();
    const key = ctx.dateKey();
    await chrome.storage.local.set({
      dailyStats: { [key]: { 'reddit.com': { minutes: 7, grants: 1, sessions: [{ reason: 'private' }] } } },
      setupCompletedAt: 1234
    });
    await ctx.pushActivityToNative();
    await ctx.pushActivityToNative();
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ action: 'pushActivity', startedAt: 1234 });
    expect(sent[0].days).toEqual({ [key]: { 'reddit.com': { minutes: 7, grants: 1 } } });
    expect(sent[0].sourceId).toBeTruthy();
    expect(sent[1].sourceId).toBe(sent[0].sourceId);
  });

  it('throttles pushes after stats writes', async () => {
    const { ctx, sent } = withNative();
    await ctx.recordSessionMinutes('reddit.com', 3);
    await ctx.recordSessionMinutes('reddit.com', 2);
    await new Promise(r => setTimeout(r, 10));
    expect(sent.filter(m => m.action === 'pushActivity')).toHaveLength(1);
  });

  it('never pushes without native messaging, or on a non-Apple build that has it', async () => {
    const { ctx } = fresh();
    await ctx.recordSessionMinutes('reddit.com', 3);
    const firefox = withNative({ userAgent: 'firefox' });
    await firefox.ctx.recordSessionMinutes('reddit.com', 3);
    await firefox.ctx.pushActivityToNative();
    expect(firefox.sent.filter(m => m.action === 'pushActivity')).toHaveLength(0);
  });
});

describe('three-category accounting (P1.1: worthwhile / leisure / waste)', () => {
  it('keeps worthwhile and leisure sessions out of waste limits, negotiated counts, and streaks', async () => {
    const { ctx } = fresh({
      setupCompletedAt: Date.now() - 3 * 86400000,
      domainLimits: { 'youtube.com': { maxGrants: 0, passMinutes: 10 } }
    });

    // Record a 55-min worthwhile lecture pass and a 90-min planned leisure pass
    await ctx.recordGrant('youtube.com', 55, 'COMP301 lecture', { negotiated: true, category: 'worthwhile' });
    await ctx.recordSessionMinutes('youtube.com', 55, 'fulfilled', Date.now(), 'worthwhile');
    await ctx.recordGrant('youtube.com', 90, 'Planned film night', { negotiated: false, category: 'leisure' });
    await ctx.recordSessionMinutes('youtube.com', 90, 'fulfilled', Date.now(), 'leisure');

    const domainStats = await ctx.getStatsForDomain('youtube.com');
    expect(domainStats.minutesToday).toBe(0);
    expect(domainStats.grantsToday).toBe(0);
    expect(domainStats.negotiatedToday).toBe(0);
    expect(domainStats.worthwhileMinutesToday).toBe(55);
    expect(domainStats.leisureMinutesToday).toBe(90);
    expect(domainStats.reasonsToday).toEqual([]);

    const summary = await ctx.getStatsSummary();
    expect(summary.minutesToday).toBe(0);
    expect(summary.worthwhileMinutesToday).toBe(55);
    expect(summary.worthwhileMinutesWeek).toBe(55);
    expect(summary.leisureMinutesToday).toBe(90);
    expect(summary.leisureMinutesWeek).toBe(90);
    expect(summary.streak.todayKept).toBe(true);
    expect(summary.perTargetToday['youtube.com']).toMatchObject({
      minutes: 0,
      grants: 0,
      negotiated: 0,
      worthwhileMinutes: 55,
      leisureMinutes: 90
    });
  });

  it('still counts waste sessions normally alongside worthwhile sessions on the same day', async () => {
    const { ctx } = fresh({
      setupCompletedAt: Date.now() - 2 * 86400000,
      domainLimits: { 'youtube.com': { maxGrants: 0, passMinutes: 10 } }
    });

    await ctx.recordGrant('youtube.com', 40, 'Lecture', { negotiated: false, category: 'worthwhile' });
    await ctx.recordSessionMinutes('youtube.com', 40, 'fulfilled', Date.now(), 'worthwhile');
    await ctx.recordGrant('youtube.com', 12, 'Wanted a distraction', { negotiated: true, category: 'waste' });
    await ctx.recordSessionMinutes('youtube.com', 12, 'fulfilled', Date.now(), 'waste');

    const domainStats = await ctx.getStatsForDomain('youtube.com');
    expect(domainStats.minutesToday).toBe(12);
    expect(domainStats.grantsToday).toBe(1);
    expect(domainStats.negotiatedToday).toBe(1);
    expect(domainStats.worthwhileMinutesToday).toBe(40);
    expect(domainStats.reasonsToday).toEqual(['Wanted a distraction']);

    const summary = await ctx.getStatsSummary();
    expect(summary.minutesToday).toBe(12);
    expect(summary.worthwhileMinutesToday).toBe(40);
    expect(summary.streak.todayKept).toBe(false);
  });
});

describe('getUsageExport', () => {
  it('lists every kept day oldest first, with numbers and no reasons', async () => {
    const { ctx } = loadTracking({ seed: { dailyStats: {
      '2026-03-02': { 'x.com': { minutes: 4.26, grants: 2, negotiated: 1, sessions: [{ reason: 'private words' }] } },
      '2025-11-30': { 'reddit.com': { minutes: 0, grants: 0, walkedAway: 2, sessions: [] },
        'idle.com': { minutes: 0, grants: 0, sessions: [] } }
    } } });
    const rows = await ctx.getUsageExport();
    expect(rows.map(r => `${r.date} ${r.target}`)).toEqual(['2025-11-30 reddit.com', '2026-03-02 x.com']);
    expect(rows[1]).toEqual({ date: '2026-03-02', target: 'x.com', minutes: 4.3, visits: 2, coachPasses: 1,
      walkedAway: 0, studyMinutes: 0, leisureMinutes: 0 });
    expect(JSON.stringify(rows)).not.toContain('private words');
  });
});
