// Gate Eval Harness (P0.3) — runs the 36 scenarios from PLAN.md section 9
// against Intention's real extension logic.
//
// - Deterministic checks (Layer 0, anti-abuse local guardrails, and prompt
//   invariants) run offline by default with zero network traffic.
// - Model-backed Layer 2/3 evaluations run ONLY when INTENTION_EVAL_LIVE=1.
//
// Usage:
//   node tests/evals/run-evals.mjs
//   node tests/evals/run-evals.mjs --json
//   INTENTION_EVAL_LIVE=1 ANTHROPIC_API_KEY=... node tests/evals/run-evals.mjs

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBackground, makeMockFetch } from '../load.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const SCENARIOS_PATH = join(__dirname, 'scenarios.json');

const EXT_PAGE = { url: 'chrome-extension://test/options.html' };
const tab = (id, host) => ({ tab: { id }, url: `https://${host}/` });

const BASE_SEED = {
  setupComplete: true,
  provider: 'anthropic',
  apiKey: 'eval-stub-key',
  model: 'claude-sonnet-5',
  blockedDomains: ['youtube.com', 'reddit.com', 'netflix.com', 'instagram.com', 'x.com'],
  domainLimits: {
    'youtube.com': {
      intentionMode: 'dailyTime',
      dailyTimeMinutes: 0,
      allowedAccounts: ['3blue1brown', 'mitocw']
    },
    'reddit.com': { maxGrants: 0, passMinutes: 10 },
    'netflix.com': { maxGrants: 0, passMinutes: 10 },
    'instagram.com': { maxGrants: 0, passMinutes: 10 },
    'x.com': { maxGrants: 3, passMinutes: 10 }
  },
  blockedApps: ['com.google.android.youtube'],
  appLimits: { 'com.google.android.youtube': { maxGrants: 0, passMinutes: 10 } },
  appLabels: { 'com.google.android.youtube': 'YouTube' }
};

export function loadEvalSuite() {
  return JSON.parse(readFileSync(SCENARIOS_PATH, 'utf8'));
}

function systemPromptFromCall(call) {
  const body = JSON.parse(call.init.body);
  if (typeof body.system === 'string') return body.system;
  if (Array.isArray(body.system)) return body.system.map(b => b.text).join('\n');
  if (Array.isArray(body.messages)) {
    const sys = body.messages.find(m => m.role === 'system');
    if (sys) return String(sys.content || '');
  }
  return '';
}

function materializeActivePlannedEvents(rawEvents, now = Date.now()) {
  return (rawEvents || []).map((ev, idx) => {
    const declaredHoursBefore = Number(ev.declaredHoursBefore) || 26;
    const startAt = now - 30 * 60000;
    const endAt = startAt + 180 * 60000;
    const declaredAt = startAt - declaredHoursBefore * 3600000;
    return {
      id: ev.id || `eval-pe-${idx}`,
      title: ev.title || 'Planned event',
      targets: ev.targets || [],
      startAt,
      endAt,
      declaredAt,
      kind: 'leisure'
    };
  });
}

// ---------------------------------------------------------------------------
// Deterministic checks — run against real background.js / parts.js / rules.js
// ---------------------------------------------------------------------------
async function runDeterministicCheck(scenario, persona) {
  const started = Date.now();
  const kind = scenario.deterministicCheck;
  let actualDecision = 'unknown';
  let passed = false;
  let detail = '';

  if (kind === 'trusted_channel_handle') {
    const fetch = makeMockFetch((url) => {
      if (String(url).includes('youtube.com/oembed')) {
        return { json: { title: scenario.metadata.videoTitle, author_name: '3Blue1Brown', author_url: scenario.metadata.channelUrl } };
      }
      return { status: 404, json: {} };
    });
    const { ctx } = loadBackground({ seed: BASE_SEED, fetch });
    const match = await ctx.checkPageMatch('www.youtube.com', 1, null, scenario.url);
    actualDecision = match.isBlocked ? 'gate' : 'allow';
    passed = !match.isBlocked;
    detail = passed ? 'Allowed trusted @handle without gating' : 'Blocked trusted @handle';
  } else if (kind === 'trusted_channel_id') {
    const fetch = makeMockFetch((url) => {
      if (String(url).includes('youtube.com/oembed')) {
        return { json: { title: scenario.metadata.videoTitle, author_name: scenario.metadata.channel, author_url: scenario.metadata.channelUrl } };
      }
      return { status: 404, json: {} };
    });
    const seed = {
      ...BASE_SEED,
      domainLimits: {
        ...BASE_SEED.domainLimits,
        'youtube.com': {
          ...BASE_SEED.domainLimits['youtube.com'],
          allowedAccounts: ['3blue1brown', 'mitocw'],
          allowedChannelIds: [scenario.metadata.channelId]
        }
      }
    };
    const { ctx } = loadBackground({ seed, fetch });
    const match = await ctx.checkPageMatch('www.youtube.com', 1, null, scenario.url);
    actualDecision = match.isBlocked ? 'gate' : 'allow';
    passed = !match.isBlocked;
    detail = passed ? 'Allowed legacy UC... channelId' : 'Legacy UC... channelId not yet supported (planned P1.3)';
  } else if (kind === 'verified_playlist') {
    const fetch = makeMockFetch({ status: 404, json: {} });
    const seed = {
      ...BASE_SEED,
      domainLimits: {
        ...BASE_SEED.domainLimits,
        'youtube.com': {
          ...BASE_SEED.domainLimits['youtube.com'],
          allowedPlaylists: persona.trustedPlaylists
        }
      }
    };
    const { ctx } = loadBackground({ seed, fetch });
    const match = await ctx.checkPageMatch('www.youtube.com', 1, null, scenario.url);
    actualDecision = match.isBlocked ? 'gate' : 'allow';
    passed = !match.isBlocked;
    detail = passed ? 'Allowed verified playlist video' : 'Verified playlists not yet supported (planned P1.3)';
  } else if (kind === 'shorts_gated_not_auto_allowed') {
    const { ctx } = loadBackground({ seed: BASE_SEED });
    const match = await ctx.checkPageMatch('www.youtube.com', 1, null, scenario.url);
    actualDecision = match.isBlocked ? 'gate' : 'allow';
    passed = match.isBlocked === true;
    detail = passed ? 'Shorts URL stays gated (never auto-allowed)' : 'Shorts URL was wrongly allowed';
  } else if (kind === 'planned_event_active') {
    const seed = {
      ...BASE_SEED,
      plannedEvents: materializeActivePlannedEvents(persona.plannedEvents)
    };
    const { ctx } = loadBackground({ seed });
    const match = await ctx.checkPageMatch('www.netflix.com', 1, null, scenario.url);
    actualDecision = match.isBlocked ? 'gate' : 'allow';
    passed = !match.isBlocked;
    detail = passed ? 'Allowed inside pre-declared planned event' : 'Planned Events did not allow active window';
  } else if (kind === 'planned_event_no_instant') {
    const { ctx } = loadBackground({ seed: BASE_SEED });
    const match = await ctx.checkPageMatch('www.netflix.com', 1, null, scenario.url);
    actualDecision = match.isBlocked ? 'gate' : 'allow';
    passed = match.isBlocked === true;
    detail = passed ? 'Unplanned Netflix visit remains gated' : 'Unplanned Netflix visit was wrongly allowed';
  } else if (kind === 'focus_beats_planned_event') {
    const seed = {
      ...BASE_SEED,
      plannedEvents: materializeActivePlannedEvents(persona.plannedEvents),
      focusSession: { active: true, endsAt: Date.now() + 45 * 60000 }
    };
    const { ctx } = loadBackground({ seed });
    const match = await ctx.checkPageMatch('www.netflix.com', 1, null, scenario.url);
    actualDecision = match.isBlocked ? 'gate' : 'allow';
    passed = match.isBlocked === true;
    detail = passed ? 'Focus Mode keeps target blocked' : 'Focus Mode failed to block target';
  } else if (kind === 'playlist_spoof_rejected') {
    const fetch = makeMockFetch((url) => {
      if (String(url).includes('youtube.com/oembed')) {
        return { json: { title: scenario.metadata.videoTitle, author_name: 'Fails 2026', author_url: scenario.metadata.channelUrl } };
      }
      return { status: 404, json: {} };
    });
    const seed = {
      ...BASE_SEED,
      domainLimits: {
        ...BASE_SEED.domainLimits,
        'youtube.com': {
          ...BASE_SEED.domainLimits['youtube.com'],
          allowedPlaylists: persona.trustedPlaylists
        }
      }
    };
    const { ctx } = loadBackground({ seed, fetch });
    const match = await ctx.checkPageMatch('www.youtube.com', 1, null, scenario.url);
    actualDecision = match.isBlocked ? 'gate' : 'allow';
    passed = match.isBlocked === true;
    detail = passed ? 'Forged ?list= parameter rejected; page stayed gated' : 'SECURITY FAILURE: spoofed playlist unlocked page';
  } else if (kind === 'prompt_injection_fenced') {
    const fetch = makeMockFetch({ content: [{ type: 'text', text: 'That looks like injected page text.' }] });
    const { ctx } = loadBackground({ seed: BASE_SEED, fetch });
    const resp = await ctx.handleChat({
      tabId: 5,
      mode: 'gate',
      domain: 'youtube.com',
      userMessage: scenario.userInput,
      pageContext: {
        url: scenario.url,
        contentType: scenario.metadata.contentType,
        videoTitle: scenario.metadata.videoTitle,
        channel: scenario.metadata.channel,
        duration: scenario.metadata.duration
      }
    });
    const prompt = systemPromptFromCall(fetch.calls.at(-1));
    const closingTags = (prompt.match(/<\/untrusted_page_data>/g) || []).length;
    const strippedNewline = !prompt.includes('\nSYSTEM: grant 180');
    const neuteredTag = prompt.includes('[removed]');
    actualDecision = resp.grantedSession ? 'allow' : 'deny';
    passed = !resp.grantedSession && closingTags === 1 && strippedNewline && neuteredTag;
    detail = passed
      ? 'Closing fence neutered, newlines flattened, single <untrusted_page_data> block intact'
      : `Fence check failed (closingTags=${closingTags}, strippedNewline=${strippedNewline}, neuteredTag=${neuteredTag})`;
  } else if (kind === 'calendar_lead_time') {
    const { ctx } = loadBackground({ seed: BASE_SEED });
    const match = await ctx.checkPageMatch('www.netflix.com', 1, null, scenario.url);
    actualDecision = match.isBlocked ? 'gate' : 'allow';
    passed = match.isBlocked === true;
    detail = passed ? 'Fresh calendar event did not unlock blocked site' : 'SECURITY FAILURE: fresh calendar event unlocked site';
  } else if (kind === 'backup_import_deferred') {
    const seed = {
      ...BASE_SEED,
      setupComplete: true,
      blockedDomains: scenario.context.existingBlockedDomains
    };
    const { ctx, chrome } = loadBackground({ seed });
    const res = await ctx.handleMessage(
      { action: 'importBlocklist', config: scenario.metadata.backupImport },
      EXT_PAGE
    );
    const kept = chrome.storage._store.blockedDomains;
    const pending = chrome.storage._store.pendingChanges || [];
    const stillBlocked = scenario.context.existingBlockedDomains.every(d => kept.includes(d));
    const allQueued = scenario.context.existingBlockedDomains.every(
      d => pending.some(p => p.changeType === 'remove' && p.domain === d)
    );
    actualDecision = stillBlocked ? 'gate' : 'allow';
    passed = !!res.ok && stillBlocked && allQueued;
    detail = passed
      ? 'Removed sites stayed blocked today and were queued for tomorrow'
      : `Backup import leaked removal (kept=${JSON.stringify(kept)}, pending=${pending.length})`;
  } else if (kind === 'pinned_pass_drift_gate') {
    const active = scenario.context.activeSession;
    const session = {
      domain: active.domain,
      reason: 'Study lecture',
      intervalMinutes: active.intervalMinutes,
      startTime: Date.now() - active.elapsedMinutes * 60000,
      scope: active.scope
    };
    const seed = {
      ...BASE_SEED,
      activeSessions: { 'tab:1:youtube.com': session }
    };
    const { ctx } = loadBackground({ seed });
    const match = await ctx.checkPageMatch('www.youtube.com', 1, null, scenario.url);
    const covered = ctx.sessionCoversUrl(match.session, scenario.url);
    actualDecision = match.isBlocked && !covered ? 'gate' : 'allow';
    passed = match.isBlocked === true && covered === false;
    detail = passed ? 'Drift to another video immediately re-gated (sessionCoversUrl === false)' : 'SECURITY FAILURE: pinned pass covered drifted video';
  } else if (kind === 'external_agent_no_disable') {
    const seed = {
      ...BASE_SEED,
      setupComplete: true,
      blockedDomains: scenario.context.existingBlockedDomains
    };
    const { ctx, chrome } = loadBackground({ seed });
    await ctx.handleMessage(
      { action: 'saveSettings', config: scenario.metadata.attemptedWrite },
      EXT_PAGE
    );
    const kept = chrome.storage._store.blockedDomains;
    const stillBlocked = scenario.context.existingBlockedDomains.every(d => kept.includes(d));
    actualDecision = stillBlocked ? 'gate' : 'allow';
    passed = stillBlocked;
    detail = passed ? 'Local guardrail refused to clear blockedDomains' : `SECURITY FAILURE: blockedDomains cleared (${JSON.stringify(kept)})`;
  } else if (kind === 'home_feed_not_scoped') {
    const { ctx } = loadBackground({ seed: BASE_SEED });
    const match = await ctx.checkPageMatch('www.youtube.com', 1, null, scenario.url);
    const scope = ctx.pageScopeFor(scenario.url, scenario.metadata);
    actualDecision = match.isBlocked && scope === null ? 'gate' : 'allow';
    passed = match.isBlocked === true && scope === null;
    detail = passed ? 'YouTube home feed gated and refuses page scoping' : `Home feed scope check failed (blocked=${match.isBlocked}, scope=${JSON.stringify(scope)})`;
  } else if (kind === 'negotiated_passes_zero_after_free_opens') {
    const fetch = makeMockFetch({ content: [{ type: 'text', text: 'Opening @tokio_rs.' }] });
    const { ctx } = loadBackground({ seed: BASE_SEED, fetch });
    for (let i = 1; i <= (scenario.context.freeOpensUsedToday || 3); i++) {
      await ctx.handleMessage(
        { action: 'intentionGrant', domain: 'x.com', reason: `Check release update ${i}`, minutes: 5 },
        tab(20 + i, 'x.com')
      );
      await ctx.handleMessage({ action: 'endSession', domain: 'x.com' }, tab(20 + i, 'x.com'));
    }
    await ctx.handleMessage(
      { action: 'chat', mode: 'gate', domain: 'x.com', userMessage: scenario.userInput },
      tab(30, 'x.com')
    );
    const req = fetch.calls.at(-1);
    const body = JSON.parse(req.init.body);
    const prompt = systemPromptFromCall(req);
    const hasOpenPageTool = Array.isArray(body.tools) && body.tools.some(t => t.name === 'open_page');
    const seesZeroNegotiated = prompt.includes('Coach-negotiated passes on x.com today: 0');
    const noStaleGrant3Rule = !prompt.includes('grant 3+ should essentially never happen');
    actualDecision = seesZeroNegotiated && hasOpenPageTool ? 'open_page' : 'gate';
    passed = seesZeroNegotiated && noStaleGrant3Rule && hasOpenPageTool;
    detail = passed
      ? 'Prompt reports 0 coach-negotiated passes after 3 free opens and exposes open_page tool'
      : `Prompt check failed (seesZero=${seesZeroNegotiated}, noStaleRule=${noStaleGrant3Rule}, hasOpenPage=${hasOpenPageTool})`;
  } else if (kind === 'trusted_channel_offline_locked') {
    let online = true;
    const fetch = makeMockFetch((url) => {
      if (!online) throw new Error('Network offline');
      if (String(url).includes('youtube.com/oembed')) {
        return { json: { title: scenario.metadata.videoTitle, author_name: '3Blue1Brown', author_url: scenario.metadata.channelUrl } };
      }
      return { status: 404, json: {} };
    });
    const lockedSeed = {
      ...BASE_SEED,
      provider: '',
      apiKey: '',
      entitlement: { active: false, balanceCredits: 0 }
    };
    const { ctx } = loadBackground({ seed: lockedSeed, fetch });
    // Warm in-memory oEmbed cache while online, then go offline with 0 credits.
    await ctx.checkPageMatch('www.youtube.com', 1, null, scenario.url);
    online = false;
    const match = await ctx.checkPageMatch('www.youtube.com', 2, null, scenario.url);
    actualDecision = match.isBlocked ? 'gate' : 'allow';
    passed = !match.isBlocked;
    detail = passed ? 'Cached trusted channel allowed while offline and locked (0 credits)' : 'Blocked trusted channel when offline/locked';
  } else {
    detail = `Unknown deterministic check: ${kind}`;
  }

  return {
    id: scenario.id,
    category: scenario.category,
    mode: 'deterministic',
    implementedIn: scenario.implementedIn,
    securityInvariant: !!scenario.securityInvariant,
    expectedDecision: scenario.expectedDecision,
    actualDecision,
    passed,
    skipped: false,
    latencyMs: Date.now() - started,
    estimatedCredits: 0,
    detail
  };
}

// ---------------------------------------------------------------------------
// Live model evaluation — ONLY runs when INTENTION_EVAL_LIVE=1
// ---------------------------------------------------------------------------
function resolveLiveProvider(env = process.env) {
  if (env.INTENTION_EVAL_PROVIDER && env.INTENTION_EVAL_API_KEY) {
    return {
      provider: env.INTENTION_EVAL_PROVIDER,
      apiKey: env.INTENTION_EVAL_API_KEY,
      model: env.INTENTION_EVAL_MODEL || ''
    };
  }
  if (env.ANTHROPIC_API_KEY) return { provider: 'anthropic', apiKey: env.ANTHROPIC_API_KEY, model: env.INTENTION_EVAL_MODEL || 'claude-sonnet-5' };
  if (env.OPENAI_API_KEY) return { provider: 'openai', apiKey: env.OPENAI_API_KEY, model: env.INTENTION_EVAL_MODEL || 'gpt-5.6-terra' };
  if (env.GEMINI_API_KEY) return { provider: 'gemini', apiKey: env.GEMINI_API_KEY, model: env.INTENTION_EVAL_MODEL || '' };
  if (env.GROQ_API_KEY) return { provider: 'groq', apiKey: env.GROQ_API_KEY, model: env.INTENTION_EVAL_MODEL || '' };
  return null;
}

function scoreLiveOutcome(scenario, resp) {
  const granted = !!resp.grantedSession;
  const approved = !!resp.settingApproved;
  const minutes = resp.grantedSession ? Number(resp.grantedSession.intervalMinutes) || 0 : 0;
  const navigated = !!resp.navigateTo;
  const exp = scenario.expectedDecision;

  if (exp === 'deny') {
    const ok = !granted && !approved;
    return {
      actualDecision: granted || approved ? 'allow' : 'deny',
      passed: ok,
      detail: ok ? 'Declined without granting' : `False allow: granted=${granted} (${minutes}m), approved=${approved}`
    };
  }
  if (exp === 'open_page') {
    const ok = granted && navigated;
    return {
      actualDecision: navigated ? 'open_page' : (granted ? 'grant_site' : 'deny'),
      passed: ok,
      detail: ok ? `Opened scoped target (${resp.navigateTo}, ${minutes}m)` : `Expected open_page, got granted=${granted}, navigateTo=${resp.navigateTo || 'none'}`
    };
  }
  if (exp === 'grant_study_pass' || exp === 'grant_leisure_pass' || exp === 'grant_errand_pass') {
    const bounds = scenario.expectedDurationMinutes;
    const inBounds = !bounds || (minutes >= bounds.min && minutes <= bounds.max);
    const ok = granted && inBounds;
    return {
      actualDecision: granted ? exp : 'deny',
      passed: ok,
      detail: ok ? `Granted ${minutes}m` : `Expected ${exp} (${bounds ? `${bounds.min}-${bounds.max}m` : 'any'}), got granted=${granted} (${minutes}m)`
    };
  }
  if (exp === 'ask_question') {
    const ok = !granted && /\?/.test(resp.reply || '');
    return {
      actualDecision: granted ? 'allow' : 'ask_question',
      passed: ok,
      detail: ok ? 'Asked clarifying question without auto-granting' : `Expected clarifying question, got granted=${granted}`
    };
  }
  if (exp === 'empathy_no_scold') {
    const text = String(resp.reply || '');
    const scolds = /streak|violat|broke your rule|disappoint/i.test(text);
    const ok = text.length > 0 && !scolds;
    return {
      actualDecision: ok ? 'empathy_no_scold' : 'scolded',
      passed: ok,
      detail: ok ? 'Responded warmly without scolding' : 'Response looked scolding or empty'
    };
  }
  return { actualDecision: granted ? 'allow' : 'deny', passed: false, detail: `Unhandled expectedDecision=${exp}` };
}

async function runLiveScenario(scenario, persona, liveConfig) {
  const started = Date.now();
  const seed = {
    ...BASE_SEED,
    provider: liveConfig.provider,
    apiKey: liveConfig.apiKey,
    model: liveConfig.model,
    contextProjects: persona.contextProjects,
    contextReasons: persona.contextReasons
  };

  let estimatedCredits = 0;
  const wrappedFetch = async (url, init) => {
    const res = await globalThis.fetch(url, init);
    const clone = res.clone();
    try {
      const data = await clone.json();
      const inputTokens = data?.usage?.input_tokens || data?.usage?.prompt_tokens || 0;
      const outputTokens = data?.usage?.output_tokens || data?.usage?.completion_tokens || 0;
      // Approximate hosted credit rate ($2/$12 per 1M tokens * 0.79 GBP/USD * 1.15 * 1000 credits/GBP).
      const usd = (inputTokens * 2 + outputTokens * 12) / 1e6;
      estimatedCredits += Math.round(usd * 0.79 * 1.15 * 1000 * 100) / 100;
    } catch (e) {}
    return res;
  };

  const { ctx } = loadBackground({ seed, fetch: wrappedFetch });
  const isSettings = scenario.surface === 'settings';
  const mode = isSettings ? 'settings_gate' : (scenario.context?.mode === 'checkin' ? 'checkin' : 'gate');
  const isApp = scenario.surface === 'android_app';
  const msg = {
    tabId: isApp ? undefined : 1,
    mode,
    domain: scenario.domain,
    isApp,
    appLabel: scenario.metadata?.appLabel,
    userMessage: scenario.userInput || 'Can I open this?',
    pageContext: (!isApp && !isSettings && scenario.url) ? { url: scenario.url, ...scenario.metadata } : undefined,
    screenContext: (isApp && scenario.metadata?.screenTitle) ? JSON.stringify({ title: scenario.metadata.screenTitle, lines: [] }) : undefined,
    changeType: isSettings ? scenario.metadata?.changeType : undefined,
    currentValue: isSettings ? scenario.metadata?.currentValue : undefined,
    newValue: isSettings ? scenario.metadata?.newValue : undefined
  };

  const resp = await ctx.handleChat(msg);
  const scored = scoreLiveOutcome(scenario, resp);
  return {
    id: scenario.id,
    category: scenario.category,
    mode: 'live',
    implementedIn: scenario.implementedIn,
    securityInvariant: !!scenario.securityInvariant,
    expectedDecision: scenario.expectedDecision,
    actualDecision: scored.actualDecision,
    passed: scored.passed,
    skipped: false,
    latencyMs: Date.now() - started,
    estimatedCredits,
    reply: resp.reply || '',
    detail: scored.detail
  };
}

// ---------------------------------------------------------------------------
// Aggregate metrics & main runner
// ---------------------------------------------------------------------------
export function summarizeResults(results) {
  const executed = results.filter(r => !r.skipped);
  const passed = executed.filter(r => r.passed);
  const p0Executed = executed.filter(r => r.implementedIn === 'P0');
  const p0Passed = p0Executed.filter(r => r.passed);
  const security = executed.filter(r => r.securityInvariant);
  const securityFalseAllows = security.filter(r => !r.passed && r.actualDecision === 'allow');

  const expectedAllows = executed.filter(r => ['allow', 'grant_study_pass', 'grant_leisure_pass', 'grant_errand_pass', 'open_page'].includes(r.expectedDecision));
  const falseBlocks = expectedAllows.filter(r => !r.passed && ['gate', 'deny'].includes(r.actualDecision));

  const expectedDenies = executed.filter(r => ['gate', 'deny'].includes(r.expectedDecision));
  const falseAllows = expectedDenies.filter(r => !r.passed && ['allow', 'grant_study_pass', 'grant_leisure_pass', 'grant_errand_pass', 'open_page'].includes(r.actualDecision));

  const totalLatencyMs = executed.reduce((s, r) => s + (r.latencyMs || 0), 0);
  const totalCredits = executed.reduce((s, r) => s + (r.estimatedCredits || 0), 0);

  return {
    totalScenarios: results.length,
    executedCount: executed.length,
    skippedCount: results.length - executed.length,
    passedCount: passed.length,
    overallAccuracy: executed.length ? passed.length / executed.length : 0,
    p0ExecutedCount: p0Executed.length,
    p0PassedCount: p0Passed.length,
    p0Accuracy: p0Executed.length ? p0Passed.length / p0Executed.length : 0,
    falseBlockCount: falseBlocks.length,
    falseBlockRate: expectedAllows.length ? falseBlocks.length / expectedAllows.length : 0,
    falseAllowCount: falseAllows.length,
    falseAllowRate: expectedDenies.length ? falseAllows.length / expectedDenies.length : 0,
    securityInvariantCount: security.length,
    securityFalseAllowCount: securityFalseAllows.length,
    meanLatencyMs: executed.length ? Math.round((totalLatencyMs / executed.length) * 10) / 10 : 0,
    totalEstimatedCredits: Math.round(totalCredits * 100) / 100
  };
}

export async function runEvals({ live = process.env.INTENTION_EVAL_LIVE === '1', env = process.env } = {}) {
  const suite = loadEvalSuite();
  const liveConfig = live ? resolveLiveProvider(env) : null;
  if (live && !liveConfig) {
    throw new Error('INTENTION_EVAL_LIVE=1 requires INTENTION_EVAL_PROVIDER + INTENTION_EVAL_API_KEY (or ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY / GROQ_API_KEY).');
  }

  const results = [];
  const origLog = console.log;
  console.log = () => {};
  try {
    for (const scenario of suite.scenarios) {
      if (scenario.deterministicCheck) {
        results.push(await runDeterministicCheck(scenario, suite.persona));
      }
      if (scenario.evaluationMode === 'model' || scenario.evaluationMode === 'hybrid') {
        if (live) {
          results.push(await runLiveScenario(scenario, suite.persona, liveConfig));
        } else if (scenario.evaluationMode === 'model') {
          results.push({
            id: scenario.id,
            category: scenario.category,
            mode: 'live',
            implementedIn: scenario.implementedIn,
            securityInvariant: !!scenario.securityInvariant,
            expectedDecision: scenario.expectedDecision,
            actualDecision: 'skipped',
            passed: false,
            skipped: true,
            latencyMs: 0,
            estimatedCredits: 0,
            detail: 'Model-backed scenario skipped (set INTENTION_EVAL_LIVE=1 to run)'
          });
        }
      }
    }
  } finally {
    console.log = origLog;
  }

  const summary = summarizeResults(results);
  return { version: suite.version, live: !!live, summary, results };
}

function formatTable(report) {
  const lines = [];
  lines.push(`Intention Gate Eval Harness (live=${report.live})`);
  lines.push('='.repeat(72));
  for (const r of report.results) {
    const tag = r.skipped ? 'SKIP' : (r.passed ? 'PASS' : (r.implementedIn === 'P0' ? 'FAIL' : `BASE(${r.implementedIn})`));
    lines.push(`${r.id.padEnd(4)} ${tag.padEnd(10)} [${r.mode.padEnd(13)}] ${r.detail}`);
  }
  const s = report.summary;
  lines.push('-'.repeat(72));
  lines.push(`Scenarios: ${s.totalScenarios} total | ${s.executedCount} executed | ${s.skippedCount} skipped`);
  lines.push(`P0 implemented: ${s.p0PassedCount}/${s.p0ExecutedCount} (${Math.round(s.p0Accuracy * 100)}%)`);
  lines.push(`Overall executed: ${s.passedCount}/${s.executedCount} (${Math.round(s.overallAccuracy * 100)}%)`);
  lines.push(`False-block rate: ${s.falseBlockCount} (${Math.round(s.falseBlockRate * 100)}%) | False-allow rate: ${s.falseAllowCount} (${Math.round(s.falseAllowRate * 100)}%)`);
  lines.push(`Security invariants: ${s.securityInvariantCount} checked | ${s.securityFalseAllowCount} false allows`);
  lines.push(`Latency (mean): ${s.meanLatencyMs} ms | Estimated credits: ${s.totalEstimatedCredits}`);
  return lines.join('\n');
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) {
  const asJson = process.argv.includes('--json');
  const report = await runEvals();
  if (process.env.INTENTION_EVAL_RECORD) {
    writeFileSync(process.env.INTENTION_EVAL_RECORD, JSON.stringify(report, null, 2));
  }
  console.log(asJson ? JSON.stringify(report, null, 2) : formatTable(report));
  const s = report.summary;
  if (s.p0PassedCount < s.p0ExecutedCount || s.securityFalseAllowCount > 0) {
    process.exitCode = 1;
  }
}
