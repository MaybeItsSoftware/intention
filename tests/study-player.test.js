import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadBackground, loadSource, loadPrompts, filesForContext, makeMockFetch, REPO_ROOT } from './load.js';

const ANDROID_SENDER = { nativePlatform: 'android' };

function ytWatchHtml({ title = 'Lecture 9: Interrupts', author = 'MIT OpenCourseWare', channelId = 'UCEBb1b_L6zDS3xTUrIALZOw', lengthSeconds = 3000, category = 'Education', description = 'MIT 6.828 Operating Systems lecture on interrupts.' } = {}) {
  return `<!doctype html><html><head><title>${title} - YouTube</title></head><body><script>var ytInitialPlayerResponse = {"videoDetails":{"title":${JSON.stringify(title)},"author":${JSON.stringify(author)},"channelId":${JSON.stringify(channelId)},"lengthSeconds":"${lengthSeconds}","shortDescription":${JSON.stringify(description)}},"microformat":{"playerMicroformatRenderer":{"category":${JSON.stringify(category)},"ownerChannelName":${JSON.stringify(author)},"externalChannelId":${JSON.stringify(channelId)},"ownerProfileUrl":"https://www.youtube.com/@mitocw"}}};</script></body></html>`;
}

function makeYouTubeFetch({ oembed, watchHtml, classifyToolInput, chatToolCalls = [], chatText = 'OK' } = {}) {
  return makeMockFetch((url) => {
    const s = String(url);
    if (s.includes('youtube.com/oembed')) {
      return {
        status: 200,
        json: oembed || {
          title: 'Lecture 9: Interrupts',
          author_name: 'MIT OpenCourseWare',
          author_url: 'https://www.youtube.com/@mitocw'
        }
      };
    }
    if (s.includes('youtube.com/watch')) {
      return { status: 200, json: watchHtml != null ? watchHtml : ytWatchHtml() };
    }
    if (classifyToolInput) {
      return {
        status: 200,
        json: {
          content: [{ type: 'tool_use', id: 'tool_1', name: 'classify_video', input: classifyToolInput }]
        }
      };
    }
    return {
      status: 200,
      json: {
        content: [
          ...(chatText ? [{ type: 'text', text: chatText }] : []),
          ...chatToolCalls.map((tc, i) => ({ type: 'tool_use', id: `tc_${i}`, name: tc.name, input: tc.input }))
        ]
      }
    };
  });
}

describe('Stage 4 Study Player backend: evaluateStudyPlayerLink (Layer 0 & Layer 1)', () => {
  it('refuses content-script callers and rejects non-video URLs', async () => {
    const { ctx } = loadBackground({
      seed: { setupComplete: true, blockedDomains: ['youtube.com'] }
    });
    const fromContent = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://youtu.be/osLec900001' },
      { url: 'https://www.youtube.com/watch?v=osLec900001' }
    );
    expect(fromContent.ok).toBe(false);

    const homepage = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://www.youtube.com/' },
      ANDROID_SENDER
    );
    expect(homepage).toEqual({ ok: false, reason: 'not_video' });

    const channel = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://www.youtube.com/@mitocw' },
      ANDROID_SENDER
    );
    expect(channel).toEqual({ ok: false, reason: 'not_video' });
  });

  it('honours studyPlayerEnabled=false immediately', async () => {
    const { ctx } = loadBackground({
      seed: { setupComplete: true, blockedDomains: ['youtube.com'], studyPlayerEnabled: false }
    });
    const res = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://youtu.be/osLec900001' },
      ANDROID_SENDER
    );
    expect(res).toEqual({ ok: true, decision: 'disabled' });
  });

  it('short-circuits during Focus Mode (beats Planned Events, Trusted Channels, and active passes)', async () => {
    const now = Date.now();
    const fetch = makeYouTubeFetch();
    const { ctx } = loadBackground({
      fetch,
      seed: {
        setupComplete: true,
        blockedDomains: ['youtube.com'],
        domainLimits: { 'youtube.com': { maxGrants: 0, allowedAccounts: ['mitocw'] } },
        plannedEvents: [{
          id: 'pe-1', title: 'Movie night',
          startAt: now - 10 * 60000, endAt: now + 90 * 60000,
          declaredAt: now - 5 * 3600000, targets: ['youtube.com'], kind: 'leisure'
        }],
        focusSession: {
          id: 'focus-1', active: true, kind: 'timer', mode: 'blocklist',
          label: 'Deep study', startedAt: now - 60000, phase: 'work',
          phaseStartedAt: now - 60000, endsAt: now + 25 * 60000, durationMinutes: 25
        }
      }
    });

    const res = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://youtu.be/osLec900001' },
      ANDROID_SENDER
    );
    expect(res.ok).toBe(true);
    expect(res.decision).toBe('focus_blocked');
    expect(res.focusSession.active).toBe(true);
    expect(fetch.calls).toHaveLength(0);
  });

  it('also blocks under Focus Mode when only com.google.android.youtube is blocked or allowlist mode is on', async () => {
    const now = Date.now();
    const { ctx } = loadBackground({
      seed: {
        setupComplete: true,
        blockedDomains: [],
        blockedApps: ['com.google.android.youtube'],
        focusSession: {
          id: 'focus-app', active: true, kind: 'timer', mode: 'blocklist',
          label: 'Exam sprint', startedAt: now - 60000, phase: 'work',
          phaseStartedAt: now - 60000, endsAt: now + 30 * 60000, durationMinutes: 30
        }
      }
    });
    const res = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://youtu.be/osLec900001' },
      ANDROID_SENDER
    );
    expect(res.decision).toBe('focus_blocked');
    expect(res.targetDomain).toBe('com.google.android.youtube');
  });

  it('allows Trusted Channels (@handle and legacy UC channelId) at Layer 0 with zero AI calls even when locked', async () => {
    const fetch = makeYouTubeFetch({
      oembed: { title: 'Linear Algebra Ch 4', author_name: '3Blue1Brown', author_url: 'https://www.youtube.com/channel/UCYO_jab_esuFRV4b17AJtAw' },
      watchHtml: ytWatchHtml({ title: 'Linear Algebra Ch 4', author: '3Blue1Brown', channelId: 'UCYO_jab_esuFRV4b17AJtAw', lengthSeconds: 840 })
    });
    const { ctx } = loadBackground({
      fetch,
      seed: {
        setupComplete: true,
        blockedDomains: ['youtube.com'],
        domainLimits: {
          'youtube.com': {
            maxGrants: 0,
            allowedChannelIds: ['UCYO_jab_esuFRV4b17AJtAw']
          }
        }
      }
    });

    const res = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://youtu.be/linAlgCh004' },
      ANDROID_SENDER
    );
    expect(res.ok).toBe(true);
    expect(res.decision).toBe('allow');
    expect(res.allowReason).toBe('trusted_channel');
    expect(res.video.videoTitle).toBe('Linear Algebra Ch 4');
    expect(res.video.durationSeconds).toBe(840);
  });

  it('allows verified playlist member videos and rejects forged ?list= playlist spoofs', async () => {
    const fetch = makeYouTubeFetch();
    const { ctx } = loadBackground({
      fetch,
      seed: {
        setupComplete: true,
        blockedDomains: ['youtube.com'],
        domainLimits: {
          'youtube.com': {
            maxGrants: 0,
            allowedPlaylists: [{
              id: 'PL_OS_2026',
              title: 'OS Lectures',
              videoIds: ['vidOS000005'],
              updatedAt: Date.now() - 86400000
            }]
          }
        }
      }
    });

    const allowed = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://www.youtube.com/watch?v=vidOS000005&list=PL_OS_2026' },
      ANDROID_SENDER
    );
    expect(allowed.decision).toBe('allow');
    expect(allowed.allowReason).toBe('trusted_playlist');
    expect(allowed.trustedLabel).toBe('OS Lectures');

    const spoofed = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://www.youtube.com/watch?v=memeSpoof99&list=PL_OS_2026' },
      ANDROID_SENDER
    );
    expect(spoofed.decision).toBe('gate');
  });

  it('allows pre-declared Planned Events covering youtube.com or com.google.android.youtube and rejects <3h events', async () => {
    const now = Date.now();
    const fetch = makeYouTubeFetch();
    const { ctx } = loadBackground({
      fetch,
      seed: {
        setupComplete: true,
        blockedApps: ['com.google.android.youtube'],
        appLimits: { 'com.google.android.youtube': { maxGrants: 0 } },
        plannedEvents: [{
          id: 'pe-movie',
          title: 'Movie night',
          startAt: now - 5 * 60000,
          endAt: now + 115 * 60000,
          declaredAt: now - 4 * 3600000,
          targets: ['com.google.android.youtube'],
          kind: 'leisure'
        }]
      }
    });

    const res = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://youtu.be/movieVid123' },
      ANDROID_SENDER
    );
    expect(res.decision).toBe('allow');
    expect(res.allowReason).toBe('planned_event');
    expect(res.plannedEvent.title).toBe('Movie night');
    expect(res.expiresAt).toBe(now + 115 * 60000);

    // Spontaneous event declared 5 min before start must be ignored (gated).
    const { ctx: ctxSpont } = loadBackground({
      fetch,
      seed: {
        setupComplete: true,
        blockedDomains: ['youtube.com'],
        domainLimits: { 'youtube.com': { maxGrants: 0 } },
        plannedEvents: [{
          id: 'pe-cheat',
          title: 'Instant movie',
          startAt: now - 1 * 60000,
          endAt: now + 90 * 60000,
          declaredAt: now - 6 * 60000,
          targets: ['youtube.com'],
          kind: 'leisure'
        }]
      }
    });
    const spontRes = await ctxSpont.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://youtu.be/movieVid123' },
      ANDROID_SENDER
    );
    expect(spontRes.decision).toBe('gate');
  });

  it('uses com.google.android.youtube limits when only the YouTube app is blocked (no default-opens loophole) and marks Shorts ineligible', async () => {
    const fetch = makeYouTubeFetch();
    const { ctx } = loadBackground({
      fetch,
      seed: {
        setupComplete: true,
        blockedDomains: [],
        blockedApps: ['com.google.android.youtube'],
        appLimits: { 'com.google.android.youtube': { maxGrants: 0, passMinutes: 10 } }
      }
    });

    const videoGate = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://youtu.be/osLec900001' },
      ANDROID_SENDER
    );
    expect(videoGate.decision).toBe('gate');
    expect(videoGate.targetDomain).toBe('com.google.android.youtube');
    expect(videoGate.intention.opens).toBe(0);
    expect(videoGate.studyPassEligible).toBe(true);

    const shortGate = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://www.youtube.com/shorts/sh99abcd123' },
      ANDROID_SENDER
    );
    expect(shortGate.decision).toBe('gate');
    expect(shortGate.isShort).toBe(true);
    expect(shortGate.studyPassEligible).toBe(false);
  });

  it('allows unblocked YouTube and inactive schedules directly in the clean player', async () => {
    const fetch = makeYouTubeFetch();
    const { ctx } = loadBackground({
      fetch,
      seed: { setupComplete: true, blockedDomains: [], blockedApps: [] }
    });
    const unblocked = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://youtu.be/osLec900001' },
      ANDROID_SENDER
    );
    expect(unblocked.decision).toBe('allow');
    expect(unblocked.allowReason).toBe('unblocked');

    const now = new Date();
    const otherDay = (now.getDay() + 3) % 7;
    const { ctx: ctxSched } = loadBackground({
      fetch,
      seed: {
        setupComplete: true,
        blockedDomains: ['youtube.com'],
        domainLimits: {
          'youtube.com': {
            maxGrants: 0,
            schedule: { days: [otherDay], startMinutes: 540, endMinutes: 1020 }
          }
        }
      }
    });
    const outsideSched = await ctxSched.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://youtu.be/osLec900001' },
      ANDROID_SENDER
    );
    expect(outsideSched.decision).toBe('allow');
    expect(outsideSched.allowReason).toBe('schedule_inactive');
    expect(outsideSched.scheduleNextActiveAt).toBeGreaterThan(Date.now());
  });
});

describe('Stage 4 Study Player passes, judging, extensions, fallback & loosening guards', () => {
  it('auto-judges and claims a pinned study pass on app-only blocked YouTube without pausedAt, waste spend, or streak hit', async () => {
    const fetch = makeYouTubeFetch({
      watchHtml: ytWatchHtml({ title: 'MIT 6.828 Lecture 9: Interrupts', lengthSeconds: 4920 }), // 82 min -> ceil(82*1.1)+5 = 96 min
      classifyToolInput: {
        category: 'worthwhile',
        confidence: 0.94,
        matched_topic: 'COMP301 Operating Systems',
        rationale: 'Direct operating systems lecture on interrupts.'
      }
    });
    const { ctx, chrome } = loadBackground({
      fetch,
      seed: {
        setupComplete: true,
        autoJudgeYouTube: true, // opt-in: off unless chosen
        provider: 'anthropic',
        apiKey: 'sk-test-key',
        blockedDomains: [],
        blockedApps: ['com.google.android.youtube'],
        appLimits: { 'com.google.android.youtube': { maxGrants: 0, passMinutes: 10 } },
        studyProfile: { modules: [{ name: 'COMP301 Operating Systems' }], projects: [] }
      }
    });

    const judged = await ctx.handleMessage(
      { action: 'judgeYouTubeVideo', domain: 'com.google.android.youtube', url: 'https://www.youtube.com/watch?v=osLec900001' },
      ANDROID_SENDER
    );
    expect(judged.status).toBe('judged');
    expect(judged.action).toBe('study_pass');
    expect(judged.suggestedMinutes).toBe(96);

    const claimed = await ctx.handleMessage(
      { action: 'claimStudyPass', domain: 'com.google.android.youtube', scopeKey: judged.pageScope.key, studyPlayer: true },
      ANDROID_SENDER
    );
    expect(claimed.grantedSession).toBeTruthy();
    expect(claimed.grantedSession.intervalMinutes).toBe(96);
    expect(claimed.grantedSession.category).toBe('worthwhile');
    expect(claimed.grantedSession.source).toBe('study');
    expect(claimed.grantedSession.surface).toBe('study_player');
    expect(claimed.grantedSession.pausedAt).toBeUndefined();
    expect(claimed.grantedSession.scope.key).toBe('yt:video:osLec900001');
    expect(chrome.storage._store.activeSessions['study_player:com.google.android.youtube']).toBeTruthy();

    // Re-evaluating the same link sees the live session; a different video is still gated.
    const sameCheck = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://youtu.be/osLec900001' },
      ANDROID_SENDER
    );
    expect(sameCheck.decision).toBe('allow');
    expect(sameCheck.allowReason).toBe('active_session');

    const otherCheck = await ctx.handleMessage(
      { action: 'evaluateStudyPlayerLink', url: 'https://youtu.be/randomCat99' },
      ANDROID_SENDER
    );
    expect(otherCheck.decision).toBe('gate');

    // Study pass must not count as waste or break streak.
    const stats = await ctx.handleMessage({ action: 'getStatsForDomain', domain: 'com.google.android.youtube' }, ANDROID_SENDER);
    expect(stats.grantsToday).toBe(0);
    expect(stats.negotiatedToday).toBe(0);

    // Ending when video finishes retires the study_player session cleanly.
    await ctx.handleMessage(
      { action: 'endSession', domain: 'com.google.android.youtube', reason: 'fulfilled', studyPlayer: true },
      ANDROID_SENDER
    );
    expect(chrome.storage._store.activeSessions['study_player:com.google.android.youtube']).toBeUndefined();
  });

  it('caps unknown-duration study pass at 30 min and extends cleanly when embed reports true video length', async () => {
    const fetch = makeYouTubeFetch({
      watchHtml: '<html><head><title>YouTube</title></head><body>consent wall</body></html>',
      classifyToolInput: {
        category: 'worthwhile',
        confidence: 0.91,
        matched_topic: 'COMP301 Operating Systems',
        rationale: 'OS course lecture.'
      }
    });
    const { ctx } = loadBackground({
      fetch,
      seed: {
        setupComplete: true,
        autoJudgeYouTube: true, // opt-in: off unless chosen
        provider: 'anthropic',
        apiKey: 'sk-test',
        blockedDomains: ['youtube.com'],
        domainLimits: { 'youtube.com': { maxGrants: 0 } }
      }
    });

    const judged = await ctx.handleMessage(
      { action: 'judgeYouTubeVideo', domain: 'youtube.com', url: 'https://www.youtube.com/watch?v=nodurVid123' },
      ANDROID_SENDER
    );
    expect(judged.action).toBe('study_pass');
    expect(judged.suggestedMinutes).toBe(30);

    const claimed = await ctx.handleMessage(
      { action: 'claimStudyPass', domain: 'youtube.com', scopeKey: judged.pageScope.key, studyPlayer: true },
      ANDROID_SENDER
    );
    expect(claimed.grantedSession.intervalMinutes).toBe(30);

    // Live player reports 60 minutes (3600s) -> target = ceil(66)+5 = 71 min -> +41 min available.
    const ext = await ctx.handleMessage(
      { action: 'getExtension', domain: 'youtube.com', videoDurationSeconds: 3600, studyPlayer: true },
      ANDROID_SENDER
    );
    expect(ext.available).toBe(true);
    expect(ext.mode).toBe('study');
    expect(ext.maxMinutes).toBe(41);

    const extended = await ctx.handleMessage(
      { action: 'extendSession', domain: 'youtube.com', minutes: 41, videoDurationSeconds: 3600, studyPlayer: true },
      ANDROID_SENDER
    );
    expect(extended.extendedSession.intervalMinutes).toBe(71);
  });

  it('supports intentionGrant, coach grant_study_pass, walk-away, and embed-disabled fallback promotion', async () => {
    const fetch = makeYouTubeFetch({
      chatText: 'Opening a study pass for your lecture.',
      chatToolCalls: [{ name: 'grant_study_pass', input: { minutes: 60, reason: 'OS lecture', matched_topic: 'COMP301' } }]
    });
    const { ctx, chrome } = loadBackground({
      fetch,
      seed: {
        setupComplete: true,
        provider: 'anthropic',
        apiKey: 'sk-test',
        blockedApps: ['com.google.android.youtube'],
        appLimits: { 'com.google.android.youtube': { maxGrants: 1, passMinutes: 15 } },
        activeSessions: {
          // Prior banked target session must NOT suppress a fresh Study Player walk-away.
          'target:com.google.android.youtube': {
            domain: 'com.google.android.youtube', startTime: Date.now() - 3600000, intervalMinutes: 10, endedAt: Date.now() - 3000000
          }
        }
      }
    });

    // Walk away from Study Player records a real walk-away.
    await ctx.handleMessage(
      { action: 'endSession', domain: 'com.google.android.youtube', reason: 'walked_away', studyPlayer: true },
      ANDROID_SENDER
    );
    const afterWalk = await ctx.handleMessage({ action: 'getStatsForDomain', domain: 'com.google.android.youtube' }, ANDROID_SENDER);
    expect(afterWalk.walkedAwayToday).toBe(1);

    // Free intentionGrant from Study Player pins to video and does not stamp pausedAt.
    const free = await ctx.handleMessage({
      action: 'intentionGrant',
      domain: 'com.google.android.youtube',
      studyPlayer: true,
      url: 'https://youtu.be/intVid12345',
      minutes: 10,
      reason: 'Watch tutorial on page tables'
    }, ANDROID_SENDER);
    expect(free.grantedSession.surface).toBe('study_player');
    expect(free.grantedSession.pausedAt).toBeUndefined();
    expect(free.grantedSession.scope.key).toBe('yt:video:intVid12345');

    // Embed-disabled fallback promotes live study_player session -> target session with pausedAt & same scope.
    const wrongPromote = await ctx.handleMessage({
      action: 'promoteStudyPlayerFallback',
      domain: 'com.google.android.youtube',
      url: 'https://youtu.be/otherVid999'
    }, ANDROID_SENDER);
    expect(wrongPromote.ok).toBe(false);

    const promoted = await ctx.handleMessage({
      action: 'promoteStudyPlayerFallback',
      domain: 'com.google.android.youtube',
      url: 'https://youtu.be/intVid12345'
    }, ANDROID_SENDER);
    expect(promoted.ok).toBe(true);
    expect(promoted.promotedSession.surface).toBeUndefined();
    expect(promoted.promotedSession.pausedAt).toBeGreaterThan(0);
    expect(promoted.promotedSession.scope.key).toBe('yt:video:intVid12345');
    expect(chrome.storage._store.activeSessions['study_player:com.google.android.youtube']).toBeUndefined();
    expect(chrome.storage._store.activeSessions['target:com.google.android.youtube'].scope.key).toBe('yt:video:intVid12345');

    // Coach chat on Study Player (even for app-only blocked YouTube) can grant a pinned study pass!
    const chatRes = await ctx.handleMessage({
      action: 'chat',
      mode: 'gate',
      domain: 'com.google.android.youtube',
      isApp: false,
      studyPlayer: true,
      pageContext: { url: 'https://www.youtube.com/watch?v=osLec900001' },
      userMessage: 'This is my COMP301 operating systems lecture on interrupts'
    }, ANDROID_SENDER);
    expect(chatRes.grantedSession).toBeTruthy();
    expect(chatRes.grantedSession.category).toBe('worthwhile');
    expect(chatRes.grantedSession.surface).toBe('study_player');
    expect(chatRes.grantedSession.scope.key).toBe('yt:video:osLec900001');
    expect(chatRes.grantedSession.intervalMinutes).toBe(60); // 3000s = 50m -> ceil(55)+5 = 60m
  });

  it('enforces tightening-instant and loosening-deferred for studyPlayerEnabled including backup import', async () => {
    const { ctx, chrome } = loadBackground({
      seed: { setupComplete: true, blockedDomains: ['youtube.com'], blockedApps: [], studyPlayerEnabled: true }
    });

    // Turning OFF applies immediately.
    await ctx.handleMessage({ action: 'saveSettings', config: { studyPlayerEnabled: false } }, {});
    expect(chrome.storage._store.studyPlayerEnabled).toBe(false);

    // Direct saveSettings cannot silently turn it back ON.
    await ctx.handleMessage({ action: 'saveSettings', config: { studyPlayerEnabled: true } }, {});
    expect(chrome.storage._store.studyPlayerEnabled).toBe(false);

    // Backup import with studyPlayerEnabled: true defers to tomorrow.
    const imp = await ctx.handleMessage({
      action: 'importBlocklist',
      config: { blockedDomains: ['youtube.com'], blockedApps: [], studyPlayerEnabled: true }
    }, {});
    expect(imp.ok).toBe(true);
    expect(imp.deferredCount).toBe(1);
    expect(chrome.storage._store.studyPlayerEnabled).toBe(false);
    expect(chrome.storage._store.pendingChanges.some(p => p.changeType === 'enable_study_player')).toBe(true);

    // Coach / next-day applySettingChange enables it.
    await ctx.applySettingChange({ changeType: 'enable_study_player', domain: null, newValue: true });
    expect(chrome.storage._store.studyPlayerEnabled).toBe(true);

    // Prompt describes enable_study_player cleanly.
    const prompts = loadPrompts();
    const sys = prompts.buildSettingsGateSystemPrompt({
      domain: null,
      changeType: 'enable_study_player',
      currentValue: false,
      newValue: true
    });
    expect(sys).toMatch(/Watch with Intention/i);
  });
});

describe('Stage 4 shared/study-player.js pure helpers & live player lifecycle', () => {
  it('validates pure helper functions (params, embed URL, postMessage parsing, clock, labels)', () => {
    const ctx = loadSource(filesForContext('study-player'), {
      extraGlobals: { window: { location: { search: '', origin: 'https://maybeitssoftware.co.uk' } }, document: undefined }
    });

    expect(ctx.parseStudyPlayerParams('?url=https%3A%2F%2Fyoutu.be%2Fabc12345678&start=42', null))
      .toEqual({ url: 'https://youtu.be/abc12345678', startSeconds: 42 });
    expect(ctx.parseStudyPlayerParams('', { parsed: { canonicalUrl: 'https://www.youtube.com/watch?v=abc12345678', startSeconds: 15 } }))
      .toEqual({ url: 'https://www.youtube.com/watch?v=abc12345678', startSeconds: 15 });

    const embed = ctx.buildYouTubeEmbedUrl('osLec900001', 'https://maybeitssoftware.co.uk', 30);
    expect(embed).toContain('https://www.youtube-nocookie.com/embed/osLec900001?');
    expect(embed).toContain('enablejsapi=1');
    expect(embed).toContain('rel=0');
    expect(embed).toContain('start=30');
    expect(embed).toContain('origin=https%3A%2F%2Fmaybeitssoftware.co.uk');
    expect(ctx.buildYouTubeEmbedUrl('bad/id', 'https://maybeitssoftware.co.uk')).toBe('');

    // Rejects untrusted origins, parses valid YouTube messages.
    expect(ctx.parseYouTubePlayerMessage('https://evil.example', JSON.stringify({ event: 'onStateChange', info: 0 }))).toBeNull();
    expect(ctx.parseYouTubePlayerMessage('https://www.youtube-nocookie.com', JSON.stringify({ event: 'onStateChange', info: 0 })))
      .toEqual({ ended: true });
    expect(ctx.parseYouTubePlayerMessage('https://www.youtube-nocookie.com', JSON.stringify({ event: 'infoDelivery', info: { duration: 3600.4, playerState: 1 } })))
      .toEqual({ ready: true, durationSeconds: 3600 });
    expect(ctx.parseYouTubePlayerMessage('https://www.youtube-nocookie.com', JSON.stringify({ event: 'onError', info: 150 })))
      .toEqual({ errorCode: 150, embedDisabled: true });

    expect(ctx.formatStudyPlayerClock(125000, 30, 1675000)).toBe('02:05 / 30:00');
    expect(ctx.formatStudyPlayerClock(0, 0, 95000)).toBe('01:35 left');
    expect(ctx.formatStudyPlayerClock(0, 0, null)).toBe('');

    expect(ctx.allowReasonBadgeLabel({ allowReason: 'trusted_channel', trustedLabel: '@mitocw' }, null))
      .toContain('Trusted channel (@mitocw)');
    expect(ctx.allowReasonBadgeLabel({ allowReason: 'planned_event', plannedEvent: { title: 'Movie night' } }, null))
      .toBe('Planned: Movie night');
    expect(ctx.allowReasonBadgeLabel({}, { category: 'worthwhile', source: 'study' }))
      .toContain('Study pass');
  });

  it('wires study-player.html with all required DOM anchors and no inline scripts', () => {
    const html = readFileSync(join(REPO_ROOT, 'shared', 'study-player.html'), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    expect(html).not.toMatch(/\son\w+=/i);
    for (const id of [
      'sp-gate-shell', 'sp-player-shell', 'sp-iframe-host', 'sp-timer',
      'sp-extend-btn', 'sp-done-btn', 'sp-warn-strip', 'int-focus',
      'int-intention', 'int-judge', 'int-messages', 'int-paywall', 'int-close'
    ]) {
      expect(html, `missing #${id}`).toContain(`id="${id}"`);
    }
  });

  it('drives full playback lifecycle: mounts nocookie iframe, stops on video end, stops on pass expiry, and falls back on embed error', async () => {
    function makeEl(tag, id = '') {
      const listeners = {};
      let _text = '';
      const el = {
        tagName: tag.toUpperCase(),
        id,
        className: '',
        hidden: false,
        disabled: false,
        value: '',
        offsetHeight: 80,
        style: {},
        children: [],
        get textContent() { return _text; },
        set textContent(v) {
          _text = String(v == null ? '' : v);
          this.children = [];
        },
        classList: {
          _set: new Set(),
          add(c) { this._set.add(c); },
          remove(c) { this._set.delete(c); },
          toggle(c, force) { if (force) this._set.add(c); else this._set.delete(c); },
          contains(c) { return this._set.has(c); }
        },
        setAttribute(k, v) { this[k] = v; },
        getAttribute(k) { return this[k]; },
        appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
        append(...nodes) { for (const n of nodes) this.appendChild(n); },
        remove() {
          if (this.parentNode) {
            const idx = this.parentNode.children.indexOf(this);
            if (idx >= 0) this.parentNode.children.splice(idx, 1);
          }
        },
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        dispatch(type, evt = {}) { for (const fn of listeners[type] || []) fn(evt); },
        click() {
          if (typeof this.onclick === 'function') this.onclick();
          this.dispatch('click', { preventDefault() {} });
        },
        focus() {}
      };
      return el;
    }

    function mountHarness(messageHandler) {
      const byId = {};
      for (const id of [
        'sp-gate-shell', 'sp-player-shell', 'int-heading', 'sp-status-card',
        'sp-video-card', 'sp-video-title', 'sp-video-meta', 'int-focus',
        'int-intention', 'int-intention-count', 'int-intention-dots', 'int-intention-lede',
        'int-judge', 'int-intention-actions', 'int-usage', 'int-credit-note',
        'int-stats-row', 'int-messages', 'int-paywall', 'int-bottom-bar',
        'sp-composer', 'int-input', 'int-send', 'int-close',
        'sp-player-title', 'sp-player-badge', 'sp-timer', 'sp-extend-btn',
        'sp-done-btn', 'sp-warn-strip', 'sp-iframe-host'
      ]) {
        byId[id] = makeEl('div', id);
      }
      byId['sp-player-shell'].hidden = true;
      const winListeners = {};
      const nativeCalls = { playback: [], closed: 0, fallbackUrls: [] };
      const sentMessages = [];
      const doc = {
        hidden: false,
        activeElement: null,
        documentElement: { style: { setProperty() {} } },
        body: makeEl('body'),
        getElementById: (id) => byId[id] || null,
        createElement: (tag) => makeEl(tag),
        addEventListener: () => {}
      };
      const win = {
        location: { search: '?url=https%3A%2F%2Fyoutu.be%2FosLec900001', origin: 'https://maybeitssoftware.co.uk', href: '' },
        addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); },
        dispatch(type, evt) { for (const fn of winListeners[type] || []) fn(evt); },
        close() { nativeCalls.closed++; },
        intentionStudyPlayer: {
          getSharedPayload: () => '{}',
          setPlaybackActive: (active, vid, dom) => nativeCalls.playback.push({ active, vid, dom }),
          closePlayer: () => { nativeCalls.closed++; },
          openFallbackUrl: (u) => nativeCalls.fallbackUrls.push(u)
        }
      };
      const chrome = {
        runtime: {
          lastError: null,
          sendMessage(msg, cb) {
            sentMessages.push(msg);
            const reply = messageHandler(msg);
            if (cb) Promise.resolve(reply).then(r => cb(r));
          }
        }
      };
      const ctx = loadSource(filesForContext('study-player'), {
        chrome,
        extraGlobals: { window: win, document: doc, navigator: { userAgent: 'Android' } }
      });
      return { ctx, byId, win, nativeCalls, sentMessages };
    }

    const tick = () => new Promise(r => setTimeout(r, 15));

    // 1. Video ends naturally via YouTube postMessage -> tears down iframe, banks pass, shows finished.
    const h1 = mountHarness((msg) => {
      if (msg.action === 'evaluateStudyPlayerLink') {
        return {
          ok: true, decision: 'allow', allowReason: 'active_session',
          targetDomain: 'youtube.com', videoId: 'osLec900001',
          canonicalUrl: 'https://www.youtube.com/watch?v=osLec900001',
          video: { videoTitle: 'MIT 6.828 Lec 9' },
          session: { domain: 'youtube.com', startTime: Date.now(), intervalMinutes: 60, category: 'worthwhile', source: 'study' }
        };
      }
      if (msg.action === 'getStatsForDomain') return { minutesToday: 0 };
      if (msg.action === 'getExtension') return { available: true, mode: 'study', maxMinutes: 20 };
      if (msg.action === 'extendSession') return { extendedSession: { domain: 'youtube.com', startTime: Date.now(), intervalMinutes: 80, category: 'worthwhile', source: 'study' } };
      return { ok: true };
    });
    await tick();
    expect(h1.byId['sp-player-shell'].hidden).toBe(false);
    expect(h1.byId['sp-iframe-host'].children).toHaveLength(1);
    expect(h1.byId['sp-iframe-host'].children[0].src).toContain('https://www.youtube-nocookie.com/embed/osLec900001?');
    expect(h1.nativeCalls.playback.at(-1)).toEqual({ active: true, vid: 'osLec900001', dom: 'youtube.com' });

    // Live duration arrives -> offers +20 min extension.
    h1.win.dispatch('message', {
      origin: 'https://www.youtube-nocookie.com',
      data: JSON.stringify({ event: 'infoDelivery', info: { duration: 4200 } })
    });
    await tick();
    expect(h1.byId['sp-extend-btn'].hidden).toBe(false);
    expect(h1.byId['sp-extend-btn'].textContent).toBe('+20 min for video');

    // Video finishes -> iframe removed immediately & endSession(fulfilled) fired.
    h1.win.dispatch('message', {
      origin: 'https://www.youtube-nocookie.com',
      data: JSON.stringify({ event: 'onStateChange', info: 0 })
    });
    await tick();
    expect(h1.byId['sp-iframe-host'].children).toHaveLength(0);
    expect(h1.byId['sp-player-shell'].hidden).toBe(true);
    expect(h1.byId['int-heading'].textContent).toBe('Video finished');
    expect(h1.sentMessages.some(m => m.action === 'endSession' && m.reason === 'fulfilled' && m.studyPlayer === true)).toBe(true);

    // 2. Embed disabled error (150) -> tears down iframe and offers browser fallback via promoteStudyPlayerFallback.
    const h2 = mountHarness((msg) => {
      if (msg.action === 'evaluateStudyPlayerLink') {
        return {
          ok: true, decision: 'allow', allowReason: 'trusted_channel', trustedLabel: '@mitocw',
          targetDomain: 'youtube.com', videoId: 'osLec900001',
          canonicalUrl: 'https://www.youtube.com/watch?v=osLec900001',
          video: { videoTitle: 'MIT 6.828 Lec 9' }
        };
      }
      if (msg.action === 'promoteStudyPlayerFallback') {
        return { ok: true, url: 'https://www.youtube.com/watch?v=osLec900001' };
      }
      return { ok: true };
    });
    await tick();
    h2.win.dispatch('message', {
      origin: 'https://www.youtube-nocookie.com',
      data: JSON.stringify({ event: 'onError', info: 150 })
    });
    await tick();
    expect(h2.byId['sp-iframe-host'].children).toHaveLength(0);
    expect(h2.byId['int-heading'].textContent).toContain("can't play embedded");
    const openBtn = h2.byId['sp-status-card'].children[1].children[0];
    openBtn.click();
    await tick();
    expect(h2.sentMessages.some(m => m.action === 'promoteStudyPlayerFallback')).toBe(true);
    expect(h2.nativeCalls.fallbackUrls).toEqual(['https://www.youtube.com/watch?v=osLec900001']);

    // 3. Pass expiry stops playback immediately.
    const h3 = mountHarness((msg) => {
      if (msg.action === 'evaluateStudyPlayerLink') {
        return {
          ok: true, decision: 'allow', allowReason: 'active_session',
          targetDomain: 'youtube.com', videoId: 'osLec900001',
          canonicalUrl: 'https://www.youtube.com/watch?v=osLec900001',
          video: { videoTitle: 'Short pass video' },
          session: { domain: 'youtube.com', startTime: Date.now() - 600000, intervalMinutes: 5 }
        };
      }
      return { ok: true };
    });
    await tick();
    expect(h3.byId['sp-iframe-host'].children).toHaveLength(0);
    expect(h3.byId['int-heading'].textContent).toBe("Time's up");
    expect(h3.sentMessages.some(m => m.action === 'endSession' && m.reason === 'ended' && m.studyPlayer === true)).toBe(true);

    // 4. Gated video with autoJudgeYouTube=false does NOT auto-call judgeYouTubeVideo.
    const h4 = mountHarness((msg) => {
      if (msg.action === 'evaluateStudyPlayerLink') {
        return {
          ok: true, decision: 'gate',
          targetDomain: 'youtube.com', videoId: 'osLec900001',
          canonicalUrl: 'https://www.youtube.com/watch?v=osLec900001',
          autoJudgeYouTube: false, studyPassEligible: true, isShort: false,
          accessRoute: 'byok',
          intention: { opens: 0, minutesEach: 10, opensUsed: 0 },
          video: { videoTitle: 'MIT 6.828 Lec 9', channel: 'MIT OCW', duration: '50 minutes' }
        };
      }
      return { ok: true };
    });
    await tick();
    expect(h4.sentMessages.some(m => m.action === 'judgeYouTubeVideo')).toBe(false);
    expect(h4.byId['int-intention-actions'].children.some(b => b.textContent === 'Check if this is for study')).toBe(true);

    // 5. Gated video with autoJudgeYouTube=true auto-judges and lets 1-tap study pass start playback.
    const h5 = mountHarness((msg) => {
      if (msg.action === 'evaluateStudyPlayerLink') {
        return {
          ok: true, decision: 'gate',
          targetDomain: 'youtube.com', videoId: 'osLec900001',
          canonicalUrl: 'https://www.youtube.com/watch?v=osLec900001',
          autoJudgeYouTube: true, studyPassEligible: true, isShort: false,
          accessRoute: 'hosted',
          intention: { opens: 0, minutesEach: 10, opensUsed: 0 },
          video: { videoTitle: 'MIT 6.828 Lec 9', channel: 'MIT OCW', duration: '50 minutes' }
        };
      }
      if (msg.action === 'judgeYouTubeVideo') {
        return {
          status: 'judged', action: 'study_pass', suggestedMinutes: 60,
          matchedTopic: 'COMP301', rationale: 'Matches coursework.',
          pageScope: { kind: 'page', key: 'yt:video:osLec900001', url: 'https://www.youtube.com/watch?v=osLec900001' },
          video: { videoTitle: 'MIT 6.828 Lec 9', channel: 'MIT OCW', duration: '50 minutes' }
        };
      }
      if (msg.action === 'claimStudyPass') {
        return {
          grantedSession: {
            domain: 'youtube.com', startTime: Date.now(), intervalMinutes: 60,
            category: 'worthwhile', source: 'study', surface: 'study_player'
          }
        };
      }
      return { ok: true };
    });
    await tick();
    expect(h5.sentMessages.some(m => m.action === 'judgeYouTubeVideo' && m.manual === false)).toBe(true);
    const judgeCard = h5.byId['int-judge'].children[0];
    const studyBtn = judgeCard.children.find(c => c.className && c.className.includes('int-judge-study-btn'));
    expect(studyBtn).toBeTruthy();
    studyBtn.click();
    await tick();
    expect(h5.sentMessages.some(m => m.action === 'claimStudyPass' && m.studyPlayer === true)).toBe(true);
    expect(h5.byId['sp-player-shell'].hidden).toBe(false);
    expect(h5.byId['sp-iframe-host'].children).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it('supports async getSharedPayload() from WebMessageListener and directs locked Android users to Intention without billing/config calls', async () => {
    function makeEl(tag, id = '') {
      const listeners = {};
      let _text = '';
      return {
        tagName: tag.toUpperCase(),
        id,
        className: '',
        hidden: false,
        disabled: false,
        value: '',
        offsetHeight: 80,
        style: {},
        children: [],
        get textContent() { return _text; },
        set textContent(v) { _text = String(v == null ? '' : v); this.children = []; },
        classList: {
          _set: new Set(),
          add(c) { this._set.add(c); },
          remove(c) { this._set.delete(c); },
          toggle(c, force) { if (force) this._set.add(c); else this._set.delete(c); },
          contains(c) { return this._set.has(c); }
        },
        setAttribute(k, v) { this[k] = v; },
        getAttribute(k) { return this[k]; },
        appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
        append(...nodes) { for (const n of nodes) this.appendChild(n); },
        remove() {},
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        dispatch(type, evt = {}) { for (const fn of listeners[type] || []) fn(evt); },
        click() {
          if (typeof this.onclick === 'function') this.onclick();
          this.dispatch('click', { preventDefault() {} });
        },
        focus() {}
      };
    }

    const byId = {};
    for (const id of [
      'sp-gate-shell', 'sp-player-shell', 'int-heading', 'sp-status-card',
      'sp-video-card', 'sp-video-title', 'sp-video-meta', 'int-focus',
      'int-intention', 'int-intention-count', 'int-intention-dots', 'int-intention-lede',
      'int-judge', 'int-intention-actions', 'int-usage', 'int-credit-note',
      'int-stats-row', 'int-messages', 'int-paywall', 'int-bottom-bar',
      'sp-composer', 'int-input', 'int-send', 'int-close',
      'sp-player-title', 'sp-player-badge', 'sp-timer', 'sp-extend-btn',
      'sp-done-btn', 'sp-warn-strip', 'sp-iframe-host'
    ]) {
      byId[id] = makeEl('div', id);
    }
    byId['sp-player-shell'].hidden = true;
    const sentMessages = [];
    const doc = {
      hidden: false,
      activeElement: null,
      documentElement: { style: { setProperty() {} } },
      body: makeEl('body'),
      getElementById: (id) => byId[id] || null,
      createElement: (tag) => makeEl(tag),
      addEventListener: () => {}
    };
    const win = {
      // Empty query string: URL and startSeconds must come from async getSharedPayload().
      location: { search: '', origin: 'https://maybeitssoftware.co.uk', href: '' },
      addEventListener() {},
      close() {},
      intentionStudyPlayer: {
        getSharedPayload: () => Promise.resolve({
          parsed: { canonicalUrl: 'https://www.youtube.com/watch?v=asyncVid123', startSeconds: 45 }
        }),
        setPlaybackActive() {},
        closePlayer() {},
        openFallbackUrl() {}
      }
    };
    const chrome = {
      runtime: {
        lastError: null,
        sendMessage(msg, cb) {
          sentMessages.push(msg);
          if (msg.action === 'evaluateStudyPlayerLink') {
            Promise.resolve().then(() => cb && cb({
              ok: true,
              decision: 'gate',
              targetDomain: 'youtube.com',
              videoId: 'asyncVid123',
              canonicalUrl: 'https://www.youtube.com/watch?v=asyncVid123',
              autoJudgeYouTube: false,
              studyPassEligible: false,
              isShort: false,
              accessRoute: 'locked',
              intention: { opens: 0, minutesEach: 10, opensUsed: 0 },
              video: { videoTitle: 'Async Lecture' }
            }));
            return;
          }
          if (cb) Promise.resolve().then(() => cb({ ok: true }));
        }
      }
    };

    loadSource(filesForContext('study-player'), {
      chrome,
      extraGlobals: { window: win, document: doc, navigator: { userAgent: 'Android' } }
    });
    await new Promise(r => setTimeout(r, 20));

    // Resolved shared URL from async getSharedPayload().
    expect(sentMessages.some(m => m.action === 'evaluateStudyPlayerLink' && m.url === 'https://www.youtube.com/watch?v=asyncVid123')).toBe(true);

    // Click "Top up" on locked Android Study Player (no window.intentionBilling).
    const topUpBtn = byId['int-intention-actions'].children.find(b => b.textContent === 'Top up');
    expect(topUpBtn).toBeTruthy();
    topUpBtn.click();
    await new Promise(r => setTimeout(r, 15));

    // Must NOT call getConfig / saveEntitlement / mergeEntitlement.
    expect(sentMessages.some(m => ['getConfig', 'saveEntitlement', 'mergeEntitlement'].includes(m.action))).toBe(false);
    expect(byId['int-heading'].textContent).toBe('Coaching Credit');
    expect(byId['sp-status-card'].hidden).toBe(false);
    const bodyText = byId['sp-status-card'].children[0].textContent;
    expect(bodyText).not.toMatch(/API key/i);
    const openAppBtn = byId['sp-status-card'].children[1].children[0];
    expect(openAppBtn.textContent).toBe('Open Intention');
    openAppBtn.click();
    expect(sentMessages.some(m => m.action === 'openOptions' && m.section === 'settings')).toBe(true);
  });

  it('distinguishes not_video from missing/timed-out/failed link checks, offers Try again, keeps Close working, and never fails open', async () => {
    function makeEl(tag, id = '') {
      const listeners = {};
      let _text = '';
      return {
        tagName: tag.toUpperCase(),
        id,
        className: '',
        hidden: false,
        disabled: false,
        value: '',
        offsetHeight: 80,
        style: {},
        children: [],
        get textContent() { return _text; },
        set textContent(v) { _text = String(v == null ? '' : v); this.children = []; },
        classList: {
          _set: new Set(),
          add(c) { this._set.add(c); },
          remove(c) { this._set.delete(c); },
          toggle(c, force) { if (force) this._set.add(c); else this._set.delete(c); },
          contains(c) { return this._set.has(c); }
        },
        setAttribute(k, v) { this[k] = v; },
        getAttribute(k) { return this[k]; },
        appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
        append(...nodes) { for (const n of nodes) this.appendChild(n); },
        remove() {},
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        dispatch(type, evt = {}) { for (const fn of listeners[type] || []) fn(evt); },
        click() {
          if (typeof this.onclick === 'function') this.onclick();
          this.dispatch('click', { preventDefault() {} });
        },
        focus() {}
      };
    }

    function mountCheckHarness(sendImpl) {
      const byId = {};
      for (const id of [
        'sp-gate-shell', 'sp-player-shell', 'int-heading', 'sp-status-card',
        'sp-video-card', 'sp-video-title', 'sp-video-meta', 'int-focus',
        'int-intention', 'int-intention-count', 'int-intention-dots', 'int-intention-lede',
        'int-judge', 'int-intention-actions', 'int-usage', 'int-credit-note',
        'int-stats-row', 'int-messages', 'int-paywall', 'int-bottom-bar',
        'sp-composer', 'int-input', 'int-send', 'int-close',
        'sp-player-title', 'sp-player-badge', 'sp-timer', 'sp-extend-btn',
        'sp-done-btn', 'sp-warn-strip', 'sp-iframe-host'
      ]) {
        byId[id] = makeEl('div', id);
      }
      byId['sp-player-shell'].hidden = true;
      const sentMessages = [];
      let closedCount = 0;
      const doc = {
        hidden: false,
        activeElement: null,
        documentElement: { style: { setProperty() {} } },
        body: makeEl('body'),
        getElementById: (id) => byId[id] || null,
        createElement: (tag) => makeEl(tag),
        addEventListener: () => {}
      };
      const win = {
        location: { search: '?url=https%3A%2F%2Fyoutu.be%2FosLec900001', origin: 'https://maybeitssoftware.co.uk', href: '' },
        addEventListener() {},
        close() { closedCount++; },
        intentionStudyPlayer: {
          getSharedPayload: () => '{}',
          setPlaybackActive() {},
          closePlayer: () => { closedCount++; },
          openFallbackUrl() {}
        }
      };
      const chrome = {
        runtime: {
          lastError: null,
          sendMessage(msg, cb) {
            sentMessages.push(msg);
            sendImpl(msg, cb, chrome);
          }
        }
      };
      loadSource(filesForContext('study-player'), {
        chrome,
        extraGlobals: { window: win, document: doc, navigator: { userAgent: 'Android' } }
      });
      return { byId, sentMessages, getClosedCount: () => closedCount };
    }

    const tick = () => new Promise(r => setTimeout(r, 15));

    // 1. Explicit ok:false reason:'not_video' -> "Not a YouTube video link" (no Try again), never fails open, Close works.
    const hNotVideo = mountCheckHarness((msg, cb) => {
      if (msg.action === 'evaluateStudyPlayerLink') {
        Promise.resolve().then(() => cb && cb({ ok: false, reason: 'not_video' }));
      }
    });
    await tick();
    expect(hNotVideo.byId['int-heading'].textContent).toBe('Not a YouTube video link');
    expect(hNotVideo.byId['sp-status-card'].hidden).toBe(false);
    expect(hNotVideo.byId['sp-status-card'].children).toHaveLength(1); // body only, no Try again row
    expect(hNotVideo.byId['sp-player-shell'].hidden).toBe(true);
    expect(hNotVideo.byId['sp-iframe-host'].children).toHaveLength(0);
    hNotVideo.byId['int-close'].click();
    await tick();
    expect(hNotVideo.getClosedCount()).toBe(1);

    // 2. Null response (e.g. cold start) -> "Couldn't check this link" + Try again re-runs evaluateAndRender('gate').
    let nullAttempt = 0;
    const hNull = mountCheckHarness((msg, cb) => {
      if (msg.action === 'evaluateStudyPlayerLink') {
        nullAttempt++;
        if (nullAttempt === 1) {
          Promise.resolve().then(() => cb && cb(null));
          return;
        }
        Promise.resolve().then(() => cb && cb({
          ok: true,
          decision: 'gate',
          targetDomain: 'youtube.com',
          videoId: 'osLec900001',
          canonicalUrl: 'https://www.youtube.com/watch?v=osLec900001',
          autoJudgeYouTube: false,
          studyPassEligible: false,
          isShort: false,
          accessRoute: 'hosted',
          intention: { opens: 0, minutesEach: 10, opensUsed: 0 },
          video: { videoTitle: 'MIT 6.828 Lec 9' }
        }));
        return;
      }
      if (cb) Promise.resolve().then(() => cb({ ok: true }));
    });
    await tick();
    expect(hNull.byId['int-heading'].textContent).toBe("Couldn't check this link");
    expect(hNull.byId['sp-status-card'].hidden).toBe(false);
    expect(hNull.byId['sp-player-shell'].hidden).toBe(true);
    expect(hNull.byId['sp-iframe-host'].children).toHaveLength(0);
    const retryBtn = hNull.byId['sp-status-card'].children[1].children[0];
    expect(retryBtn.textContent).toBe('Try again');
    expect(retryBtn.className).toBe('int-solid-btn');
    retryBtn.click();
    await tick();
    expect(nullAttempt).toBe(2);
    expect(hNull.byId['sp-status-card'].hidden).toBe(true);
    expect(hNull.byId['int-intention'].hidden).toBe(false);
    expect(hNull.byId['int-heading'].textContent).toBe('YouTube');
    expect(hNull.byId['sp-player-shell'].hidden).toBe(true);

    // 3. Other ok:false error (not not_video) -> "Couldn't check this link" (not "Not a YouTube video link"), Close works.
    const hOtherErr = mountCheckHarness((msg, cb) => {
      if (msg.action === 'evaluateStudyPlayerLink') {
        Promise.resolve().then(() => cb && cb({ ok: false, error: 'Background unavailable' }));
      }
    });
    await tick();
    expect(hOtherErr.byId['int-heading'].textContent).toBe("Couldn't check this link");
    expect(hOtherErr.byId['sp-status-card'].children[1].children[0].textContent).toBe('Try again');
    expect(hOtherErr.byId['sp-player-shell'].hidden).toBe(true);
    expect(hOtherErr.byId['sp-iframe-host'].children).toHaveLength(0);
    hOtherErr.byId['int-close'].click();
    await tick();
    expect(hOtherErr.getClosedCount()).toBe(1);
    expect(hOtherErr.sentMessages.some(m => m.action === 'endSession')).toBe(false);

    // 4. Timeout (evaluateStudyPlayerLink never replies within 12s) -> "Couldn't check this link", Try again & Close work.
    vi.useFakeTimers();
    try {
      let timeoutAttempt = 0;
      const hTimeout = mountCheckHarness((msg, cb) => {
        if (msg.action === 'evaluateStudyPlayerLink') {
          timeoutAttempt++;
          // First attempt hangs until the 12s sendChatMessage timeout fires; second attempt replies cleanly.
          if (timeoutAttempt === 2) {
            Promise.resolve().then(() => cb && cb({
              ok: true,
              decision: 'disabled'
            }));
          }
        }
      });
      await vi.advanceTimersByTimeAsync(12050);
      expect(hTimeout.byId['int-heading'].textContent).toBe("Couldn't check this link");
      expect(hTimeout.byId['sp-player-shell'].hidden).toBe(true);
      expect(hTimeout.byId['sp-iframe-host'].children).toHaveLength(0);
      const timeoutRetry = hTimeout.byId['sp-status-card'].children[1].children[0];
      expect(timeoutRetry.textContent).toBe('Try again');
      timeoutRetry.click();
      await vi.advanceTimersByTimeAsync(20);
      expect(timeoutAttempt).toBe(2);
      expect(hTimeout.byId['int-heading'].textContent).toBe('Watch with Intention is off');
      hTimeout.byId['int-close'].click();
      await vi.advanceTimersByTimeAsync(20);
      expect(hTimeout.getClosedCount()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('StudyPlayerActivity never uses addJavascriptInterface and uses origin-scoped WebMessageListener', () => {
    const activity = readFileSync(
      join(REPO_ROOT, 'Intention Android', 'app', 'src', 'main', 'java',
        'uk', 'co', 'maybeitssoftware', 'intention', 'StudyPlayerActivity.kt'),
      'utf8'
    );
    const codeOnly = activity.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(codeOnly).not.toMatch(/addJavascriptInterface|JavascriptInterface|AndroidInterface|StudyPlayerInterface/);
    expect(codeOnly).toContain('WebViewCompat.addWebMessageListener');
    expect(codeOnly).toContain('WebViewFeature.WEB_MESSAGE_LISTENER');
    expect(codeOnly).toContain('setOf(PLAYER_ORIGIN)');
    expect(codeOnly).toContain('isTrustedCaller');
  });
});
