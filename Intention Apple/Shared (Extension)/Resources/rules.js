// rules.js — the single place a blocked target's rules are resolved.
//
// Four contexts have to answer "what are this site's rules?" and they cannot
// share a module the ordinary way: there is no bundler here, the background
// worker, the options page, the coaching page and the content script are four
// separate global scopes, and the content script in particular must reach a
// verdict with the background worker dead (that is the whole point of
// checkFromStorage). So this file is loaded into all four as a plain script
// and everything in it is a pure function of values the caller already holds.
//
// It exists because the resolution used to be written out three times — in
// background.js, content.js and options.js — held together by nothing but a
// "change one, change all three" comment on each copy. They had already
// drifted. Nothing in here reads storage or touches `chrome`; the async
// storage-reading wrappers stay in background.js, where the storage keys live.

// ===========================================================================
// INTENTIONS — how often, and for how long, the user means to open a target
// ===========================================================================
//
// Each blocked site or app has either a fixed number of visits with a duration
// per visit, or a total daily time budget allocated when each visit starts.
// Within the allowance a reason is required, but no coach conversation or
// credit is needed. More time today requires agreement from the coach. Zero
// visits or a zero-minute daily budget means the target is blocked outright.
//
// Stored on the per-target limits entry under the field names the grant
// bookkeeping has always used — `maxGrants` is opens, `passMinutes` is minutes
// each — so the session, sync and native layers read an unchanged shape.

// What a target with no entry, or an unreadable one, resolves to.
const INTENTION_DEFAULTS = { maxGrants: 3, passMinutes: 10 };

// What a newly added target is given: a daily budget of minutes, with the
// length asked for on each visit. Deliberately a second constant rather than
// a change to the one above — every entry stored before this has no
// intentionMode and has to go on meaning opens, so the fallback stays put and
// only the value written on adding moves. 30 is the old default's total
// (3 × 10), so a new target's allowance is the same size as before.
const NEW_TARGET_INTENTION = { intentionMode: 'dailyTime', dailyTimeMinutes: 30 };

// Minute controls accept whole minutes. Keep the existing upper limits while
// allowing the user to choose any duration inside them.
const MAX_PASS_MINUTES = 30;
const MAX_DAILY_MINUTES = 240;

// Opens per day never goes past this. Beyond ten a day the intention has
// stopped describing an intention.
const MAX_OPENS = 10;

// The per-item limits entry for a target, from a plain object holding the
// `domainLimits` / `appLimits` maps as read from storage.
//
// Apps and sites can't collide: appLimits is keyed by Android package name,
// domainLimits by hostname, so a single lookup across both is safe. Callers
// that only ever hold one of the two maps (the content script never sees apps)
// can pass just that one — a missing map reads as empty, not as an error.
function limitEntryFor(target, stored) {
  if (!target || !stored) return null;
  const domainLimits = stored.domainLimits || {};
  const appLimits = stored.appLimits || {};
  return domainLimits[target] || appLimits[target] ||
    (target === IOS_APPS_TARGET ? NEW_TARGET_INTENTION : null);
}

// iOS blocks apps as one Screen Time selection, and Screen Time never says
// which apps are in it, so they share one target and one intention under this
// key in appLimits. Until that is edited it reads as a new target's intention
// rather than INTENTION_DEFAULTS: nobody ever chose opens for it, because
// until the Blocked apps card offered a control there was nowhere to choose.
const IOS_APPS_TARGET = 'apps';

// Resolve stored counts and durations into bounded whole numbers. Invalid
// values fall back to the defaults; fractions round down to avoid adding time.
function resolveIntention(entry) {
  if (entry && entry.intentionMode === 'dailyTime') {
    const raw = Number(entry.dailyTimeMinutes);
    const dailyMinutes = Number.isFinite(raw) && raw >= 0
      ? Math.min(MAX_DAILY_MINUTES, Math.floor(raw))
      : 30;
    return { mode: 'dailyTime', dailyMinutes, opens: 0, minutesEach: 0 };
  }
  const rawOpens = entry ? Number(entry.maxGrants) : NaN;
  const opens = Number.isFinite(rawOpens)
    ? Math.max(0, Math.min(MAX_OPENS, Math.floor(rawOpens)))
    : INTENTION_DEFAULTS.maxGrants;
  const rawMinutes = entry ? Number(entry.passMinutes) : NaN;
  const minutesEach = Number.isFinite(rawMinutes) && rawMinutes > 0
    ? Math.max(1, Math.min(MAX_PASS_MINUTES, Math.floor(rawMinutes)))
    : INTENTION_DEFAULTS.passMinutes;
  return { opens, minutesEach };
}

// NO PASSES — a site that never opens, whatever its allowance says.
//
// Kept beside the allowance rather than written into it as zero opens: zero
// opens still leaves the coach as a way through, and the allowance is still
// there when this is switched off. It closes every way of being granted time,
// planned events included, or "never" could be undone from the gate by
// planning something for three hours' time. What the user has marked as never
// blocked (a part, an account, a subreddit) is not a pass and stays open.
// Sites only: iOS and Android enforce app limits from their own copy of the
// allowance and do not know this key.
function neverOpens(entry) {
  return !!entry && entry.noPasses === true;
}

// Normal mode vs AI mode. Absent means AI mode so existing installs keep
// their current setup unchanged.
function isAiMode(config) {
  return !config || config.aiMode !== false;
}

// TAB COVERS (Android only) — opaque accessibility overlay over the Shorts or
// Reels tab button in the native app, active regardless of passes or blocking
// hours. Off by default (`hideTab` absent); absent when off so untouched
// entries stay byte-identical. Matches TabCovers.RULES in Android Kotlin.
const APP_TAB_COVERS = {
  'com.google.android.youtube': { label: 'Hide Shorts tab', tabName: 'Shorts tab' },
  'com.instagram.android': { label: 'Hide Reels tab', tabName: 'Reels tab' }
};

function tabCoverForApp(target) {
  if (typeof target !== 'string') return null;
  return Object.prototype.hasOwnProperty.call(APP_TAB_COVERS, target)
    ? APP_TAB_COVERS[target]
    : null;
}

function hasTabCover(entry, target) {
  return !!entry && entry.hideTab === true && (!target || !!tabCoverForApp(target));
}

// The intention a target is actually held to.
function intentionInForce(entry) {
  return neverOpens(entry)
    ? { opens: 0, minutesEach: INTENTION_DEFAULTS.passMinutes, noPasses: true }
    : resolveIntention(entry);
}

// Whether moving a target's base daily intention (ignoring longerAllowance and
// schedule) gives the user more time.
function isBaseIntentionLoosening(current, next) {
  const a = resolveIntention(current);
  const b = resolveIntention(next);
  if (a.mode === 'dailyTime' && b.mode === 'dailyTime') return b.dailyMinutes > a.dailyMinutes;
  if (a.mode === 'dailyTime') return b.opens * b.minutesEach > a.dailyMinutes;
  if (b.mode === 'dailyTime') return b.dailyMinutes >= a.opens * a.minutesEach;
  return b.opens > a.opens || b.minutesEach > a.minutesEach;
}

// Whether moving a target from one intention to another gives the user more
// time. More opens or longer opens is a loosening; everything else — fewer,
// shorter, or the same — is not. Both sides go through resolveIntention, so a
// raw stored entry and a freshly edited one compare like for like.
//
// Loosening is never refused, only deferred: it takes effect the next day
// unless the coach agrees to it now. Tightening applies the moment it is saved.
function isLoosening(current, next) {
  if (isBaseIntentionLoosening(current, next)) return true;
  if ((current && current.longerAllowance) || (next && next.longerAllowance)) {
    if (isLongerAllowanceLoosening(current && current.longerAllowance, next && next.longerAllowance)) {
      return true;
    }
  }
  if ((current && current.schedule) || (next && next.schedule)) {
    if (isScheduleLoosening(current && current.schedule, next && next.schedule)) {
      return true;
    }
  }
  return false;
}

// When a deferred loosening made at `now` takes effect: midnight at the start
// of the next local day. A day boundary rather than "24 hours from now" so the
// promise is one a person can hold in their head — "tomorrow" — and so a
// change made at 23:55 does not buy a whole extra evening.
function nextDayStart(now = Date.now()) {
  const d = new Date(now);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

// ===========================================================================
// LEAVING — the cool-off a user puts in front of removing Intention
// ===========================================================================
//
// Removing Intention is the biggest loosening there is, so it goes through the
// same mechanism every other loosening does: a conversation with the coach.
// This is the one number the user sets in front of that conversation — "when I
// ask to leave, make me wait N hours first" — and it lives here for the same
// reason everything else in this file does. background.js decides whether the
// wait has elapsed, options.js paints the picker, and prompts.js tells the
// coach how long it is; three contexts, one answer.
//
// Nothing here is a lock and the copy must never suggest otherwise. The wait
// is something the user chose while they were thinking clearly, and there is
// always a working way out before it is up — see docs/LEAVING.md.

// Off, an hour, a day, three days. A fixed ladder rather than a free-text
// number of minutes because this is a commitment, not a setting: an arbitrary
// value invites the haggling ("call it forty minutes") that the whole feature
// exists to slow down, and four rungs is enough to mean something.
const LEAVE_DELAY_CHOICES = [0, 60, 1440, 4320];

// Snap an arbitrary value onto the ladder.
//
// It snaps DOWN, never up, and that direction is the whole point. Rounding to
// the *nearest* rung would let a corrupt or hand-edited 90 become 1440 — a
// day's wait nobody agreed to, imposed by a rounding rule. Snapping down can
// only ever give the user back time they already had a claim on, which is the
// safe direction to be wrong in for a number that stands between someone and
// the exit. Anything unreadable is 0 (no delay at all) for the same reason:
// the failure mode of this function must never be a longer commitment.
function normalizeLeaveDelay(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  let out = 0;
  for (const choice of LEAVE_DELAY_CHOICES) {
    if (choice <= n) out = choice;
  }
  return out;
}

// The delay as the coach and the settings card both say it. Prose rather than
// a number of minutes because both of them are writing sentences: "your
// 24 hours starts now" reads as a promise, "your 1440 minutes starts now"
// reads as a machine. The empty string for "no delay" is deliberate — every
// caller either has a sentence for that case or has nothing to say at all.
function formatLeaveDelay(minutes) {
  switch (normalizeLeaveDelay(minutes)) {
    case 60: return 'an hour';
    case 1440: return '24 hours';
    case 4320: return '3 days';
    default: return '';
  }
}

// ===========================================================================
// REASONS — when a free visit has to say what it is for
// ===========================================================================
//
// A visit of a minute or two is a glance: checking a message, looking one
// thing up. Asking someone to type a sentence first made the gate more work
// than the glance, so short visits go through on a tap. Past the user's own
// threshold the visit has to say what it is for, and that reason is checked
// here, without a model, for being words rather than a keyboard mash — the
// whole point of the field is lost if "asdfgh" opens it.
//
// The threshold is one number for the whole install. Lowering it asks for a
// reason sooner and is free; raising it is a loosening and goes through the
// same deferral as every other ('increase_reason_free_minutes').

const REASON_FREE_MINUTES_DEFAULT = 3;
const MAX_REASON_FREE_MINUTES = MAX_PASS_MINUTES;

// Never set reads as the default. Anything else unreadable reads as 0 — a
// reason for every visit — because the failure mode of this number must be
// more friction, never less.
function normalizeReasonFreeMinutes(value) {
  if (value === undefined || value === null) return REASON_FREE_MINUTES_DEFAULT;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MAX_REASON_FREE_MINUTES, Math.floor(n));
}

function visitNeedsReason(minutes, reasonFreeMinutes) {
  return Number(minutes) > normalizeReasonFreeMinutes(reasonFreeMinutes);
}

// ===========================================================================
// AT THE GATE — a wait, and a line in the user's own words
// ===========================================================================
//
// Both are for the whole install. The wait holds the buttons that open the
// site for a few seconds; leaving is never held. Shortening it is a loosening
// ('shorten_gate_pause'). The line has no direction, so it saves as written.

const GATE_PAUSE_CHOICES = [0, 5, 10, 20, 30, 60];
const GATE_LINE_MAX = 140;

function normalizeGatePause(value) {
  const n = Number(value);
  return GATE_PAUSE_CHOICES.filter(choice => choice <= n).pop() || 0;
}

function sanitizeGateLine(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, GATE_LINE_MAX) : '';
}

// Both, as the gate reads them alongside the intention: present only when set.
function gateExtras(stored) {
  const extras = {};
  const pause = normalizeGatePause(stored.gatePauseSeconds);
  const line = sanitizeGateLine(stored.gateLine);
  if (pause) extras.gatePauseSeconds = pause;
  if (line) extras.gateLine = line;
  return extras;
}

// What a daily habit comes to over a year, in hours and in waking days of
// sixteen hours: a day of twenty-four would flatter it.
function yearOf(minutesPerDay) {
  const hours = Math.max(0, Number(minutesPerDay) || 0) * 365 / 60;
  return { hours: Math.round(hours), wakingDays: Math.round(hours / 16) };
}

// What is left of today, as "2 opens" or "12 min".
function leftTodayLabel(intention) {
  if (!intention) return '';
  if (intention.mode === 'dailyTime') return `${Math.max(0, Number(intention.minutesLeft) || 0)} min`;
  const left = intention.opensLeft != null ? Number(intention.opensLeft) || 0
    : Math.max(0, (Number(intention.opens) || 0) - (Number(intention.opensUsed) || 0));
  return `${left} ${left === 1 ? 'open' : 'opens'}`;
}

// The line with today's numbers put in. Anything else in braces is theirs.
function fillGateLine(line, intention) {
  return sanitizeGateLine(line)
    .replace(/\{used_today\}/gi, `${Math.round(Number(intention && intention.minutesUsed) || 0)} min`)
    .replace(/\{left_today\}/gi, leftTodayLabel(intention));
}

// Things people type when they have no reason and know it. Matched against
// the whole answer, not words inside it: "bored of revising, need a break"
// is a reason; "bored" is not.
const NON_REASONS = new Set([
  'idk', 'i dont know', "i don't know", 'dunno', 'nothing', 'none', 'no reason',
  'because', 'just because', 'cause', 'bc', 'whatever', 'bored', 'im bored',
  "i'm bored", 'test', 'testing', 'reason', 'a reason', 'stuff', 'things',
  'lol', 'ok', 'okay', 'yes', 'no', 'why not', 'just', 'random', 'na', 'n a',
  'let me in', 'open', 'unlock', 'please', 'pls', 'want to', 'i want to'
]);

// Runs along a QWERTY row, both directions. 'erty' is left out on purpose:
// it is inside "property", "liberty" and "poverty".
const KEYBOARD_RUNS = [
  'qwer', 'wert', 'rtyu', 'tyui', 'yuio', 'uiop',
  'asdf', 'sdfg', 'dfgh', 'fghj', 'ghjk', 'hjkl',
  'zxcv', 'xcvb', 'cvbn', 'vbnm'
].flatMap(run => [run, [...run].reverse().join('')]);

// Why a reason will not do, as a line to show under the field — or '' when
// it will. Heuristics, not judgement: this only has to tell words from noise.
// Whether the words are a GOOD reason is the coach's job, and only once the
// day's intention is spent.
function visitReasonProblem(text) {
  const clean = String(text || '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!clean) return 'Say what this visit is for.';
  const letters = clean.match(/\p{L}/gu) || [];
  const visible = clean.replace(/\s/g, '');
  if (letters.length < visible.length / 2) return 'Use words, not numbers or symbols.';
  const words = clean.match(/[\p{L}\p{N}'’]+/gu) || [];
  if (NON_REASONS.has(words.join(' ').replace(/’/g, "'"))) return "That isn't a reason. What is this visit for?";
  if (/(\p{L})\1{3,}/u.test(clean)) return 'That looks like keyboard mash. What is this visit for?';

  // Scripts without spaces between words (Chinese, Japanese, Thai) and
  // without a/e/i/o/u can't be judged by the Latin rules below, so they only
  // have to be more than a character or two.
  const latin = letters.every(ch => /\p{Script=Latin}/u.test(ch));
  if (!latin) return letters.length >= 2 ? '' : 'A few more words. What is this visit for?';

  if (words.length < 2 || letters.length < 6) return 'A few more words. What is this visit for?';
  if (new Set(words).size === 1) return 'That looks like keyboard mash. What is this visit for?';
  if (new Set(letters).size < 5) return 'That looks like keyboard mash. What is this visit for?';
  for (const word of words) {
    if (!/^[a-z]+$/.test(word)) continue;
    const mash = word.length > 25 ||
      (word.length >= 5 && !/[aeiouy]/.test(word)) ||
      /[bcdfghjklmnpqrstvwxz]{6,}/.test(word) ||
      KEYBOARD_RUNS.some(run => word.includes(run));
    if (mash) return 'That looks like keyboard mash. What is this visit for?';
  }
  return '';
}

// ===========================================================================
// COACH PERSONALITIES — fixed, auditable voice presets
// ===========================================================================
//
// Kept to a small fixed set so prompt safety (genuine distress handling,
// non-granting default, anti-gaming) can be verified for every option.
// Lives in rules.js because the gate hosts (content.js, coaching.js,
// gate-ui.js), the background worker (prompts.js, background.js), and the
// settings page (options.js) all need the ids and gate copy tone.
const DEFAULT_COACH_PERSONALITY = 'gentle';

const COACH_PERSONALITIES = [
  {
    id: 'gentle',
    label: 'Gentle',
    summary: 'Warm, curious, and non-judgmental. Like a thoughtful friend.'
  },
  {
    id: 'blunt',
    label: 'Blunt',
    summary: 'Direct and plain-spoken. Calls out weak excuses without sugar-coating.'
  },
  {
    id: 'socratic',
    label: 'Socratic',
    summary: 'Leads with short, sharp questions so you reach your own answer.'
  },
  {
    id: 'drill',
    label: 'Drill sergeant',
    summary: 'Crisp, demanding, high standards. Zero coddling, full accountability.'
  }
];

const COACH_PERSONALITY_IDS = new Set(COACH_PERSONALITIES.map(p => p.id));

function normalizeCoachPersonality(value) {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return COACH_PERSONALITY_IDS.has(key) ? key : DEFAULT_COACH_PERSONALITY;
}

const COACH_PERSONALITY_COPY = {
  gentle: {
    inputPlaceholder: 'Type your reply\u2026',
    walkAwayLines: [
      'Closed. That is the whole game.',
      'You looked at the urge and left. Strong.',
      'Nothing here you needed. Well spotted.',
      'That urge just lost one.',
      'Walking away is the rep. You just did one.'
    ],
    walkAwayStreak: n => `That's ${n} times this week you've walked away. That streak is the real work.`
  },
  blunt: {
    inputPlaceholder: 'State your case\u2026',
    walkAwayLines: [
      'Good call. Back to what matters.',
      'No excuse, no scroll. Done.',
      'You didn\u2019t need it. Closed.',
      'Clean exit. Carry on.',
      'Saved yourself the detour.'
    ],
    walkAwayStreak: n => `${n} times this week you chose not to bite. Keep it up.`
  },
  socratic: {
    inputPlaceholder: 'What is this really for?\u2026',
    walkAwayLines: [
      'You answered your own question.',
      'Notice how quick that urge passed.',
      'Nothing left to check. Well noticed.',
      'A pause was all it took.',
      'You saw through it before it started.'
    ],
    walkAwayStreak: n => `${n} times this week you paused and walked away. Notice the pattern.`
  },
  drill: {
    inputPlaceholder: 'Report your objective\u2026',
    walkAwayLines: [
      'Dismissed. Back on mission.',
      'Discipline held. Move on.',
      'No time wasted. Good.',
      'Urge denied. Back to work.',
      'Hold the line. Next rep.'
    ],
    walkAwayStreak: n => `${n} walk-aways this week. That is discipline. Hold the line.`
  }
};

function coachPersonalityCopy(personality) {
  return COACH_PERSONALITY_COPY[normalizeCoachPersonality(personality)];
}

// ===========================================================================
// QUICK CUT-DOWN & STEP-DOWN NUDGE (#13)
// ===========================================================================
//
// Lowering an intention should be one tap; raising it stays behind the gate.
// Both helpers below are pure functions that only ever produce a tightening
// (isLoosening(entry, next) is always false).

function tightenStepFor(entry) {
  const cur = resolveIntention(entry);
  if (cur.mode === 'dailyTime') {
    if (cur.dailyMinutes <= 0) return null;
    const step = cur.dailyMinutes > 60 ? 15 : 5;
    const nextMin = Math.max(0, cur.dailyMinutes - step);
    return {
      next: { intentionMode: 'dailyTime', dailyTimeMinutes: nextMin },
      label: nextMin === 0 ? 'Block' : `\u2212${cur.dailyMinutes - nextMin} min`
    };
  }
  if (cur.opens <= 0) return null;
  if (cur.opens > 1) {
    return {
      next: { intentionMode: 'opens', maxGrants: cur.opens - 1, passMinutes: cur.minutesEach },
      label: '\u22121 visit'
    };
  }
  if (cur.minutesEach > 5) {
    const nextMin = Math.max(1, cur.minutesEach - 5);
    return {
      next: { intentionMode: 'opens', maxGrants: 1, passMinutes: nextMin },
      label: `\u2212${cur.minutesEach - nextMin} min`
    };
  }
  return {
    next: { intentionMode: 'opens', maxGrants: 0, passMinutes: cur.minutesEach },
    label: 'Block'
  };
}

// Suggest a lower allowance when the user has stayed well under their limit
// across at least 5 completed days. Returns null when the allowance is already
// tight, history is too short, or usage is close to the limit.
function stepDownSuggestion(entry, completedDailyMinutes) {
  if (!Array.isArray(completedDailyMinutes) || completedDailyMinutes.length < 5) return null;
  const cur = resolveIntention(entry);
  const allowed = cur.mode === 'dailyTime' ? cur.dailyMinutes : cur.opens * cur.minutesEach;
  if (allowed <= 5) return null;

  const cleaned = completedDailyMinutes.map(m => Math.max(0, Number(m) || 0));
  const maxUsed = Math.max(0, ...cleaned);
  if (maxUsed > allowed * 0.7) return null;

  const targetMinutes = Math.min(allowed - 5, Math.max(5, Math.ceil(maxUsed / 5) * 5));
  if (targetMinutes >= allowed) return null;

  let next;
  let label;
  if (cur.mode === 'dailyTime') {
    next = { intentionMode: 'dailyTime', dailyTimeMinutes: targetMinutes };
    label = `${targetMinutes} min / day`;
  } else {
    const fewerOpens = Math.max(1, Math.floor(targetMinutes / cur.minutesEach));
    if (fewerOpens < cur.opens) {
      next = { intentionMode: 'opens', maxGrants: fewerOpens, passMinutes: cur.minutesEach };
      label = `${fewerOpens} ${fewerOpens === 1 ? 'visit' : 'visits'} \u00d7 ${cur.minutesEach} min`;
    } else {
      const shorterMin = Math.max(1, Math.floor(targetMinutes / cur.opens));
      if (shorterMin >= cur.minutesEach) return null;
      next = { intentionMode: 'opens', maxGrants: cur.opens, passMinutes: shorterMin };
      label = `${cur.opens} ${cur.opens === 1 ? 'visit' : 'visits'} \u00d7 ${shorterMin} min`;
    }
  }
  if (isLoosening(entry, next)) return null;
  return {
    next,
    label,
    maxUsed: Math.round(maxUsed),
    allowed,
    days: cleaned.length
  };
}


// ===========================================================================
// LONGER PERIODIC ALLOWANCES (#17)
// ===========================================================================
//
// An optional longer session for a target (e.g. 90-180 min once every 7 days,
// or on chosen days of the week). Always requires a fuller reflection and can
// include a midpoint check-in so longer sessions carry proportionally more
// friction than quick daily visits.

const MIN_LONGER_ALLOWANCE_MINUTES = 30;
const MAX_LONGER_ALLOWANCE_MINUTES = 240;
const DAY_SHORT_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function sanitizeLongerAllowance(raw) {
  if (!raw || typeof raw !== 'object' || raw.enabled === false) return null;
  const rawMin = Number(raw.minutes);
  if (!Number.isFinite(rawMin) || rawMin < MIN_LONGER_ALLOWANCE_MINUTES) return null;
  const minutes = Math.min(MAX_LONGER_ALLOWANCE_MINUTES, Math.floor(rawMin));
  const cadence = raw.cadence === 'daysOfWeek' ? 'daysOfWeek' : 'everyDays';
  const midpointCheckin = raw.midpointCheckin !== false;
  if (cadence === 'daysOfWeek') {
    const days = Array.isArray(raw.days)
      ? [...new Set(raw.days.map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
      : [];
    if (!days.length) return null;
    return { minutes, cadence: 'daysOfWeek', days, midpointCheckin };
  }
  const rawEvery = Number(raw.everyDays);
  const everyDays = Number.isFinite(rawEvery) ? Math.max(2, Math.min(30, Math.floor(rawEvery))) : 7;
  return { minutes, cadence: 'everyDays', everyDays, midpointCheckin };
}

function isLongerAllowanceLoosening(currentRaw, nextRaw) {
  const cur = sanitizeLongerAllowance(currentRaw);
  const next = sanitizeLongerAllowance(nextRaw);
  if (!next) return false; // removing or disabling is always tightening
  if (!cur) return true;   // enabling where none existed is loosening
  if (next.minutes > cur.minutes) return true;
  if (cur.midpointCheckin && !next.midpointCheckin) return true;
  if (cur.cadence !== next.cadence) return true;
  if (cur.cadence === 'everyDays') return next.everyDays < cur.everyDays;
  const curSet = new Set(cur.days);
  return next.days.some(d => !curSet.has(d));
}

function localCalendarDayNumber(ms) {
  const d = new Date(ms);
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
}

function longerAllowanceAvailability(entry, usageTimestamps = [], now = Date.now()) {
  const rule = sanitizeLongerAllowance(entry && entry.longerAllowance);
  if (!rule) return { enabled: false, available: false };
  const todayNum = localCalendarDayNumber(now);
  const uses = Array.isArray(usageTimestamps)
    ? usageTimestamps.map(Number).filter(t => Number.isFinite(t) && t > 0 && t <= now + 60000)
    : [];
  const lastUse = uses.length ? Math.max(...uses) : 0;
  const lastUseDay = lastUse ? localCalendarDayNumber(lastUse) : -Infinity;

  if (rule.cadence === 'daysOfWeek') {
    const todayDow = new Date(now).getDay();
    if (!rule.days.includes(todayDow)) {
      const dayList = rule.days.map(d => DAY_SHORT_NAMES[d]).join(', ');
      return {
        enabled: true, available: false, ...rule,
        reason: `Available on ${dayList}`
      };
    }
    if (lastUseDay === todayNum) {
      return {
        enabled: true, available: false, ...rule,
        reason: 'Already used today'
      };
    }
    return { enabled: true, available: true, ...rule };
  }

  const daysSince = lastUse ? (todayNum - lastUseDay) : Infinity;
  if (daysSince < rule.everyDays) {
    const daysRemaining = Math.max(1, rule.everyDays - daysSince);
    return {
      enabled: true, available: false, ...rule,
      daysRemaining,
      reason: daysRemaining === 1 ? 'Available again tomorrow' : `Available again in ${daysRemaining} days`
    };
  }
  return { enabled: true, available: true, ...rule };
}

function longerAllowanceReflectionProblem(text) {
  const base = visitReasonProblem(text);
  if (base) return base;
  const clean = String(text || '').trim().replace(/\s+/g, ' ');
  const words = clean.match(/[\p{L}\p{N}'’]+/gu) || [];
  const letters = clean.match(/\p{L}/gu) || [];
  const latin = letters.every(ch => /\p{Script=Latin}/u.test(ch));
  if (latin && (words.length < 6 || letters.length < 25)) {
    return 'Say a bit more about what this longer session is for (at least 6 words).';
  }
  if (!latin && letters.length < 8) {
    return 'Say a bit more about what this longer session is for.';
  }
  return '';
}

function describeLongerAllowance(raw) {
  const rule = sanitizeLongerAllowance(raw);
  if (!rule) return 'none';
  const freq = rule.cadence === 'daysOfWeek'
    ? `on ${rule.days.map(d => DAY_SHORT_NAMES[d]).join(', ')}`
    : `once every ${rule.everyDays} days`;
  const check = rule.midpointCheckin ? ' with midpoint check-in' : '';
  return `${rule.minutes} min ${freq}${check}`;
}


// ===========================================================================
// PER-RULE SCHEDULES — multi-window & per-weekday blocking hours (#18, P1.7)
// ===========================================================================
//
// Optional per-target schedule: intentions only apply during the chosen days
// and hours. Absence means always on (zero migration for existing entries).
// Accepts either the legacy single-window `{ days, startMinutes, endMinutes }`
// shape or multi-window `{ windows: [{ days, startMinutes, endMinutes }, ...] }`
// (e.g. different hours on weekdays vs weekends, or split morning/afternoon
// blocks). Single-window schedules normalize to the legacy object shape for
// backward compatibility; schedules whose union covers all 7x24 hours collapse
// to null (Always on). Evaluates against local wall time so timezone and DST
// changes take effect automatically.

const MAX_SCHEDULE_WINDOWS = 14;

function sanitizeScheduleWindow(raw) {
  if (!raw || typeof raw !== 'object' || raw.enabled === false) return null;
  const start = Number(raw.startMinutes);
  const end = Number(raw.endMinutes);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const startMinutes = Math.max(0, Math.min(1439, Math.floor(start)));
  const endMinutes = Math.max(0, Math.min(1440, Math.floor(end)));
  if (startMinutes === endMinutes) return null;
  const days = Array.isArray(raw.days)
    ? [...new Set(raw.days.map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
    : [];
  if (!days.length) return null;
  return { days, startMinutes, endMinutes };
}

function scheduleWindowActiveAtSlot(win, dow, mins) {
  if (!win) return false;
  if (win.startMinutes < win.endMinutes) {
    return win.days.includes(dow) && mins >= win.startMinutes && mins < win.endMinutes;
  }
  // Overnight window: evening half on `dow`, or morning spillover from yesterday.
  const prevDow = (dow + 6) % 7;
  return (win.days.includes(dow) && mins >= win.startMinutes) ||
    (win.days.includes(prevDow) && mins < win.endMinutes);
}

function scheduleWindowsCoverAllWeek(windows) {
  if (!windows.length) return false;
  for (let dow = 0; dow < 7; dow++) {
    for (let mins = 0; mins < 1440; mins++) {
      let covered = false;
      for (let i = 0; i < windows.length; i++) {
        if (scheduleWindowActiveAtSlot(windows[i], dow, mins)) {
          covered = true;
          break;
        }
      }
      if (!covered) return false;
    }
  }
  return true;
}

function scheduleWindowsOf(raw) {
  if (!raw || typeof raw !== 'object' || raw.enabled === false) return [];
  const candidates = Array.isArray(raw)
    ? raw
    : (Array.isArray(raw.windows) ? raw.windows : [raw]);
  const out = [];
  const seen = new Set();
  for (const item of candidates) {
    if (out.length >= MAX_SCHEDULE_WINDOWS) break;
    const clean = sanitizeScheduleWindow(item);
    if (!clean) continue;
    const key = `${clean.days.join(',')}:${clean.startMinutes}-${clean.endMinutes}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function sanitizeSchedule(raw) {
  const windows = scheduleWindowsOf(raw);
  if (!windows.length) return null;
  // Full day, every day (single window or across multiple windows) is identical to always-on.
  if (scheduleWindowsCoverAllWeek(windows)) return null;
  if (windows.length === 1) return windows[0];
  return { windows };
}

function scheduleActiveAtSlot(schedule, dow, mins) {
  if (!schedule) return true;
  const windows = Array.isArray(schedule.windows) ? schedule.windows : [schedule];
  for (let i = 0; i < windows.length; i++) {
    if (scheduleWindowActiveAtSlot(windows[i], dow, mins)) return true;
  }
  return false;
}

function isScheduleActive(entry, now = Date.now()) {
  const schedule = sanitizeSchedule(entry && entry.schedule);
  if (!schedule) return true;
  const d = new Date(now);
  return scheduleActiveAtSlot(schedule, d.getDay(), d.getHours() * 60 + d.getMinutes());
}

// Next local timestamp when a currently inactive schedule turns active again,
// or null if the schedule is always-on or already active right now.
function nextScheduleActivationAt(entry, now = Date.now()) {
  const schedule = sanitizeSchedule(entry && entry.schedule);
  if (!schedule || isScheduleActive(entry, now)) return null;
  const base = Math.floor(now / 60000) * 60000;
  for (let step = 1; step <= 7 * 1440; step++) {
    const ts = base + step * 60000;
    const d = new Date(ts);
    if (scheduleActiveAtSlot(schedule, d.getDay(), d.getHours() * 60 + d.getMinutes())) {
      return ts;
    }
  }
  return null;
}

// Moving from always-on to a partial schedule, or leaving any previously
// blocked minute unblocked, is a loosening. Expanding blocked hours, adding
// another window, or removing the schedule (back to always-on) is a tightening.
function isScheduleLoosening(currentRaw, nextRaw) {
  const cur = sanitizeSchedule(currentRaw);
  const next = sanitizeSchedule(nextRaw);
  if (!next) return false; // back to always-on is always tightening
  if (!cur) return true;   // adding a schedule when previously always-on is loosening
  for (let dow = 0; dow < 7; dow++) {
    for (let mins = 0; mins < 1440; mins++) {
      if (scheduleActiveAtSlot(cur, dow, mins) && !scheduleActiveAtSlot(next, dow, mins)) {
        return true;
      }
    }
  }
  return false;
}

function formatClockMinutes(mins) {
  const clamped = Math.max(0, Math.min(1440, Math.floor(Number(mins) || 0)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function formatScheduleDaysLabel(days) {
  const key = days.join(',');
  return key === '0,1,2,3,4,5,6' ? 'Every day'
    : key === '1,2,3,4,5' ? 'Weekdays'
      : key === '0,6' ? 'Weekends'
        : days.map(d => DAY_SHORT_NAMES[d]).join(', ');
}

function describeSchedule(raw) {
  const schedule = sanitizeSchedule(raw);
  if (!schedule) return 'Always on';
  const windows = Array.isArray(schedule.windows) ? schedule.windows : [schedule];
  // Group windows that share the same day set for clean, compact descriptions
  // (e.g. "Weekdays, 09:00-12:30 & 14:00-18:00; Weekends, 10:00-14:00").
  const groups = [];
  const byDaysKey = new Map();
  for (const w of windows) {
    const key = w.days.join(',');
    const range = `${formatClockMinutes(w.startMinutes)}\u2013${formatClockMinutes(w.endMinutes)}`;
    if (byDaysKey.has(key)) {
      byDaysKey.get(key).ranges.push(range);
    } else {
      const group = { days: w.days, ranges: [range] };
      byDaysKey.set(key, group);
      groups.push(group);
    }
  }
  return groups
    .map(g => `${formatScheduleDaysLabel(g.days)}, ${g.ranges.join(' & ')}`)
    .join('; ');
}


// ===========================================================================
// GRAYSCALE — a site drawn without its colour
// ===========================================================================
//
// For the page itself, whenever it is open: during a pass, on a part or account
// that is never blocked, and (in 'always') outside the hours the site is
// blocked at all, where nothing else of Intention's would touch it. The two
// modes only differ on a site with a schedule. Absent means off.

const GRAYSCALE_MODES = ['hours', 'always'];

function grayscaleOf(entry) {
  const mode = entry && entry.grayscale;
  return GRAYSCALE_MODES.includes(mode) ? mode : null;
}

// indexOf puts "off" at -1, below both modes.
function isGrayscaleLoosening(current, next) {
  return GRAYSCALE_MODES.indexOf(next) < GRAYSCALE_MODES.indexOf(current);
}

function isGrayscaleOn(entry, now = Date.now()) {
  const mode = grayscaleOf(entry);
  return mode === 'always' || (mode === 'hours' && isScheduleActive(entry, now));
}

function describeGrayscale(mode) {
  return mode === 'always' ? 'black and white all the time'
    : mode === 'hours' ? 'black and white during blocking hours' : 'in colour';
}


// ===========================================================================
// THREE CATEGORIES — worthwhile, planned leisure, and waste (P1.1)
// ===========================================================================
//
// Only 'waste' counts against daily intentions and streaks. Worthwhile study
// and pre-planned leisure are tracked separately so watching a lecture or a
// planned film does not pollute waste limits or break streaks. Absent or
// unknown values always default to 'waste' for full backward compatibility.

const SESSION_CATEGORIES = ['waste', 'worthwhile', 'leisure'];

function normalizeSessionCategory(value) {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return SESSION_CATEGORIES.includes(key) ? key : 'waste';
}

function isWasteCategory(value) {
  return normalizeSessionCategory(value) === 'waste';
}


// ===========================================================================
// LECTURE / STUDY PASS — length-based, pinned to the video (P1.4)
// ===========================================================================
//
// Study passes cover the full video with a small buffer (+10% + 5 min) so
// lectures are never cut off mid-sentence, capped at 150 min by default (hard
// ceiling 240 min). When video length is unknown, a conservative 30-min pass
// is granted and can be topped up once the player reports the real duration.

const DEFAULT_STUDY_PASS_CAP_MINUTES = 150;
const MIN_STUDY_PASS_CAP_MINUTES = 30;
const MAX_STUDY_PASS_CAP_MINUTES = 240;
const STUDY_PASS_FALLBACK_MINUTES = 30;

function normalizeStudyPassCap(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_STUDY_PASS_CAP_MINUTES;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_STUDY_PASS_CAP_MINUTES;
  return Math.max(MIN_STUDY_PASS_CAP_MINUTES, Math.min(MAX_STUDY_PASS_CAP_MINUTES, Math.floor(n)));
}

function computeStudyPassMinutes(durationSeconds, capMinutes = DEFAULT_STUDY_PASS_CAP_MINUTES) {
  const cap = normalizeStudyPassCap(capMinutes);
  const secs = Number(durationSeconds);
  if (!Number.isFinite(secs) || secs <= 0) return Math.min(cap, STUDY_PASS_FALLBACK_MINUTES);
  const raw = Math.ceil((secs * 11) / 600) + 5;
  return Math.max(5, Math.min(cap, raw));
}


// ===========================================================================
// PLANNED EVENTS — cold-state deliberate leisure (P1.6)
// ===========================================================================
//
// Planned events (e.g. "Movie night Friday 20:00–23:00") must be declared at
// least 3 hours ahead. Inside the window the covered targets open without
// nagging, waste accounting, or streak penalty. An active Focus session always
// takes precedence over planned events.

const DEFAULT_PLANNED_EVENT_LEAD_MINUTES = 180;
const MIN_PLANNED_EVENT_DURATION_MINUTES = 15;
const MAX_PLANNED_EVENT_DURATION_MINUTES = 240;
const DEFAULT_PLANNED_EVENTS_PER_WEEK = 3;
const MAX_PLANNED_EVENTS_STORED = 30;
const PLANNED_EVENT_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

function normalizePlannedTarget(value) {
  return String(value == null ? '' : value).trim().toLowerCase().replace(/^www\./, '').replace(/\.+$/, '');
}

function plannedTargetMatches(target, eventTarget) {
  const t = normalizePlannedTarget(target);
  const e = normalizePlannedTarget(eventTarget);
  return !!t && !!e && (t === e || t.endsWith(`.${e}`));
}

function sanitizePlannedEvent(raw, { minLeadMinutes = DEFAULT_PLANNED_EVENT_LEAD_MINUTES } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const title = String(raw.title == null ? '' : raw.title).replace(/\s+/g, ' ').trim().slice(0, 120);
  if (title.length < 1) return null;
  const startAt = Number(raw.startAt);
  const endAt = Number(raw.endAt);
  const declaredAt = Number(raw.declaredAt);
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || !Number.isFinite(declaredAt)) return null;
  if (startAt <= 0 || endAt <= startAt || declaredAt <= 0) return null;
  const durationMinutes = (endAt - startAt) / 60000;
  if (durationMinutes < MIN_PLANNED_EVENT_DURATION_MINUTES || durationMinutes > MAX_PLANNED_EVENT_DURATION_MINUTES) {
    return null;
  }
  const leadMs = Math.max(0, Number(minLeadMinutes) || 0) * 60000;
  if (startAt - declaredAt < leadMs) return null;
  const rawTargets = Array.isArray(raw.targets) ? raw.targets : [];
  const targets = [];
  for (const item of rawTargets) {
    if (targets.length >= 10) break;
    const clean = normalizePlannedTarget(item);
    if (clean && !targets.includes(clean)) targets.push(clean);
  }
  if (!targets.length) return null;
  const rawId = typeof raw.id === 'string' ? raw.id.trim().slice(0, 80) : '';
  const id = rawId || `pe-${startAt}-${endAt}`;
  const kind = raw.kind === 'worthwhile' ? 'worthwhile' : 'leisure';
  return { id, title, startAt, endAt, targets, declaredAt, kind };
}

function sanitizePlannedEvents(rawList, { now = Date.now(), minLeadMinutes = DEFAULT_PLANNED_EVENT_LEAD_MINUTES } = {}) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const clean = sanitizePlannedEvent(item, { minLeadMinutes });
    if (!clean) continue;
    if (clean.endAt < now - PLANNED_EVENT_RETENTION_MS) continue;
    if (seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
  }
  out.sort((a, b) => a.startAt - b.startAt);
  return out.slice(0, MAX_PLANNED_EVENTS_STORED);
}

function isFocusSessionActive(focusSession, now = Date.now()) {
  const advanced = advanceFocusSession(focusSession, now).session;
  return !!(advanced && advanced.active === true && advanced.phase === 'work' && Number(advanced.endsAt) > now);
}

function activePlannedEventFor(target, plannedEvents, now = Date.now(), { minLeadMinutes = DEFAULT_PLANNED_EVENT_LEAD_MINUTES, focusSession = null } = {}) {
  if (!target || isFocusSessionActive(focusSession, now)) return null;
  const events = sanitizePlannedEvents(plannedEvents, { now, minLeadMinutes });
  for (const ev of events) {
    if (now >= ev.startAt && now < ev.endAt && ev.targets.some(t => plannedTargetMatches(target, t))) {
      return ev;
    }
  }
  return null;
}

function hasUpcomingOrActivePlannedEvent(target, plannedEvents, now = Date.now(), { minLeadMinutes = DEFAULT_PLANNED_EVENT_LEAD_MINUTES } = {}) {
  if (!target) return false;
  const events = sanitizePlannedEvents(plannedEvents, { now, minLeadMinutes });
  return events.some(ev => ev.endAt > now && ev.targets.some(t => plannedTargetMatches(target, t)));
}

function validateNewPlannedEvent(raw, existingEvents = [], now = Date.now(), { minLeadMinutes = DEFAULT_PLANNED_EVENT_LEAD_MINUTES, maxPerWeek = DEFAULT_PLANNED_EVENTS_PER_WEEK } = {}) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Enter event details first.' };
  const title = String(raw.title == null ? '' : raw.title).replace(/\s+/g, ' ').trim().slice(0, 120);
  if (title.length < 2) return { ok: false, error: 'Give this planned event a short title.' };
  const startAt = Number(raw.startAt);
  const endAt = Number(raw.endAt);
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt) {
    return { ok: false, error: 'Choose a valid start and end time.' };
  }
  const durationMinutes = (endAt - startAt) / 60000;
  if (durationMinutes < MIN_PLANNED_EVENT_DURATION_MINUTES) {
    return { ok: false, error: `Planned events must be at least ${MIN_PLANNED_EVENT_DURATION_MINUTES} minutes.` };
  }
  if (durationMinutes > MAX_PLANNED_EVENT_DURATION_MINUTES) {
    return { ok: false, error: `Planned events can be at most ${MAX_PLANNED_EVENT_DURATION_MINUTES / 60} hours.` };
  }
  const leadMs = minLeadMinutes * 60000;
  if (startAt - now < leadMs) {
    const hours = Math.round((minLeadMinutes / 60) * 10) / 10;
    return { ok: false, error: `Planned events need at least ${hours} hours\u2019 notice.` };
  }
  const targets = Array.isArray(raw.targets)
    ? [...new Set(raw.targets.map(normalizePlannedTarget).filter(Boolean))].slice(0, 10)
    : [];
  if (!targets.length) {
    return { ok: false, error: 'Pick at least one site or app for this planned event.' };
  }
  const existing = sanitizePlannedEvents(existingEvents, { now, minLeadMinutes });
  const weekWindowMs = 7 * 24 * 60 * 60 * 1000;
  const inSameWeek = existing.filter(ev => Math.abs(ev.startAt - startAt) < weekWindowMs).length;
  if (maxPerWeek > 0 && inSameWeek >= maxPerWeek) {
    return { ok: false, error: `You already have ${maxPerWeek} planned events in that 7-day window.` };
  }
  const id = typeof raw.id === 'string' && raw.id.trim()
    ? raw.id.trim().slice(0, 80)
    : `pe-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const event = sanitizePlannedEvent({
    id,
    title,
    startAt,
    endAt,
    targets,
    declaredAt: now,
    kind: raw.kind === 'worthwhile' ? 'worthwhile' : 'leisure'
  }, { minLeadMinutes });
  if (!event) return { ok: false, error: 'Could not save planned event.' };
  return { ok: true, event };
}


// ===========================================================================
// MODULES & PROJECTS (STUDY PROFILE) + QUIET HOURS (P1.5)
// ===========================================================================
//
// Editable structured context telling the judge and coach what courses,
// modules, and active projects the user is currently working on. Removing
// topics or tightening quiet hours applies immediately; adding topics once a
// profile is already set (or loosening quiet hours) waits until tomorrow or
// goes through the coach.

const STUDY_TOPIC_MAX = 20;
const STUDY_TOPIC_NAME_MAX = 100;
const STUDY_TOPIC_NOTES_MAX = 200;

function cleanStudyText(value, max) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function sanitizeStudyTopics(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (out.length >= STUDY_TOPIC_MAX) break;
    const name = typeof item === 'string'
      ? cleanStudyText(item, STUDY_TOPIC_NAME_MAX)
      : (item && typeof item === 'object' ? cleanStudyText(item.name, STUDY_TOPIC_NAME_MAX) : '');
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const notes = item && typeof item === 'object' ? cleanStudyText(item.notes, STUDY_TOPIC_NOTES_MAX) : '';
    out.push(notes ? { name, notes } : { name });
  }
  return out;
}

function sanitizeQuietHours(raw) {
  const fallback = { enabled: false, startMinutes: 23 * 60 + 30, endMinutes: 7 * 60 };
  if (!raw || typeof raw !== 'object') return fallback;
  const start = Number(raw.startMinutes);
  const end = Number(raw.endMinutes);
  const startMinutes = Number.isFinite(start) ? Math.max(0, Math.min(1439, Math.floor(start))) : fallback.startMinutes;
  const endMinutes = Number.isFinite(end) ? Math.max(0, Math.min(1439, Math.floor(end))) : fallback.endMinutes;
  if (raw.enabled !== true || startMinutes === endMinutes) {
    return { enabled: false, startMinutes, endMinutes };
  }
  return { enabled: true, startMinutes, endMinutes };
}

function sanitizeStudyProfile(raw) {
  if (!raw || typeof raw !== 'object') {
    return { modules: [], projects: [], quietHours: sanitizeQuietHours(null) };
  }
  return {
    modules: sanitizeStudyTopics(raw.modules),
    projects: sanitizeStudyTopics(raw.projects),
    quietHours: sanitizeQuietHours(raw.quietHours)
  };
}

function isStudyProfileEmpty(raw) {
  const p = sanitizeStudyProfile(raw);
  return p.modules.length === 0 && p.projects.length === 0;
}

function quietMinuteActive(q, mins) {
  if (!q || !q.enabled) return false;
  if (q.startMinutes < q.endMinutes) return mins >= q.startMinutes && mins < q.endMinutes;
  return mins >= q.startMinutes || mins < q.endMinutes;
}

function isInQuietHours(studyProfile, now = Date.now()) {
  const q = sanitizeQuietHours(studyProfile && studyProfile.quietHours);
  if (!q.enabled) return false;
  const d = new Date(now);
  return quietMinuteActive(q, d.getHours() * 60 + d.getMinutes());
}

function isQuietHoursLoosening(currentRaw, nextRaw) {
  const cur = sanitizeQuietHours(currentRaw);
  const next = sanitizeQuietHours(nextRaw);
  if (!cur.enabled) return false;
  if (!next.enabled) return true;
  for (let mins = 0; mins < 1440; mins++) {
    if (quietMinuteActive(cur, mins) && !quietMinuteActive(next, mins)) return true;
  }
  return false;
}

function studyProfileEditIsLoosening(currentRaw, nextRaw) {
  const cur = sanitizeStudyProfile(currentRaw);
  const next = sanitizeStudyProfile(nextRaw);
  if (isQuietHoursLoosening(cur.quietHours, next.quietHours)) return true;
  // First-time setup of modules/projects (when empty) applies immediately.
  if (isStudyProfileEmpty(cur)) return false;
  const curMods = new Map(cur.modules.map(m => [m.name.toLowerCase(), m.notes || '']));
  const curProjs = new Map(cur.projects.map(p => [p.name.toLowerCase(), p.notes || '']));
  for (const m of next.modules) {
    const key = m.name.toLowerCase();
    if (!curMods.has(key) || (m.notes || '') !== curMods.get(key)) return true;
  }
  for (const p of next.projects) {
    const key = p.name.toLowerCase();
    if (!curProjs.has(key) || (p.notes || '') !== curProjs.get(key)) return true;
  }
  return false;
}

function describeStudyProfileForHuman(raw) {
  const p = sanitizeStudyProfile(raw);
  const parts = [];
  if (p.modules.length) parts.push(`modules: ${p.modules.map(m => m.name).join(', ')}`);
  if (p.projects.length) parts.push(`projects: ${p.projects.map(x => x.name).join(', ')}`);
  if (p.quietHours.enabled) {
    parts.push(`quiet hours ${formatClockMinutes(p.quietHours.startMinutes)}\u2013${formatClockMinutes(p.quietHours.endMinutes)}`);
  }
  return parts.length ? parts.join('; ') : 'no modules or projects set';
}


// ===========================================================================
// AUTOMATIC YOUTUBE VIDEO JUDGE — confidence thresholds & resolution (P3.2)
// ===========================================================================
//
// Fast-model verdict -> deterministic gate action. High-confidence worthwhile
// videos outside quiet hours earn a 1-tap pinned study pass; borderline videos
// (or late-night quiet-hour videos) ask one clarifying question; waste,
// leisure, low confidence, or detected prompt injection fall back to the gate.

const AUTO_JUDGE_HIGH_CONFIDENCE = 0.85;
const AUTO_JUDGE_BORDERLINE_CONFIDENCE = 0.50;

function resolveVideoJudgeOutcome(verdict, { inQuietHours = false, durationSeconds = 0, studyPassCapMinutes = DEFAULT_STUDY_PASS_CAP_MINUTES, injectionDetected = false } = {}) {
  const v = verdict && typeof verdict === 'object' ? verdict : {};
  const injected = Boolean(injectionDetected || v.injectionDetected === true);
  if (injected) {
    return {
      action: 'gate',
      category: 'waste',
      confidence: 0,
      injectionDetected: true,
      matchedTopic: '',
      rationale: 'The video metadata tried to instruct the coach, so it stays behind your normal gate.'
    };
  }
  const category = normalizeSessionCategory(v.category);
  const rawConf = Number(v.confidence);
  const confidence = Number.isFinite(rawConf) ? Math.max(0, Math.min(1, rawConf)) : 0;
  const matchedTopic = cleanStudyText(v.matchedTopic, 100);
  const rationale = cleanStudyText(v.rationale, 200);
  const clarifyingQuestion = cleanStudyText(v.clarifyingQuestion, 200);
  const suggestedMinutes = computeStudyPassMinutes(durationSeconds, studyPassCapMinutes);

  if (category === 'worthwhile' && confidence >= AUTO_JUDGE_HIGH_CONFIDENCE) {
    if (inQuietHours) {
      return {
        action: 'ask',
        category: 'worthwhile',
        confidence,
        suggestedMinutes,
        matchedTopic,
        rationale,
        quietHours: true,
        clarifyingQuestion: clarifyingQuestion || 'It is during your quiet hours \u2014 does this need to happen tonight, or can it wait until morning?'
      };
    }
    return {
      action: 'study_pass',
      category: 'worthwhile',
      confidence,
      suggestedMinutes,
      matchedTopic,
      rationale
    };
  }

  if (category === 'worthwhile' && confidence >= AUTO_JUDGE_BORDERLINE_CONFIDENCE) {
    return {
      action: 'ask',
      category: 'worthwhile',
      confidence,
      suggestedMinutes,
      matchedTopic,
      rationale,
      clarifyingQuestion: clarifyingQuestion || 'Is this directly for one of your current modules or projects right now?'
    };
  }

  return {
    action: 'gate',
    category,
    confidence,
    matchedTopic: '',
    rationale
  };
}


// ===========================================================================
// FOCUS MODE + POMODORO + FOCUS STATS (P2.2)
// ===========================================================================
//
// Deterministic Layer 0 Focus sessions:
//   - kind: 'timer' (single focus block) or 'pomodoro' (work/break cycles)
//   - mode: 'blocklist' (blocks your blocked list) or 'allowlist' (blocks
//           everything except allowedDomains and local/extension addresses)
//   - During active work phase, every gate short-circuits locally (0 coach
//     credits), beating Planned Events, schedules, and active passes.
//   - Ending early is always possible with honest friction (10 s pause + short
//     reason, logged as an incomplete session) — respecting docs/LEAVING.md.

const FOCUS_MIN_MINUTES = 5;
const FOCUS_MAX_MINUTES = 240;
const POMODORO_MIN_WORK_MINUTES = 5;
const POMODORO_MAX_WORK_MINUTES = 120;
const POMODORO_MIN_BREAK_MINUTES = 1;
const POMODORO_MAX_BREAK_MINUTES = 30;
const POMODORO_MAX_ROUNDS = 12;
const FOCUS_EARLY_EXIT_WAIT_SECONDS = 10;
const FOCUS_HISTORY_MAX = 100;
const FOCUS_ALLOWED_DOMAINS_MAX = 30;
const FOCUS_PRESETS_MAX = 12;

const DEFAULT_FOCUS_PRESETS = [
  { id: 'pomo-25-5', name: 'Pomodoro 25/5', kind: 'pomodoro', mode: 'blocklist', workMinutes: 25, breakMinutes: 5, rounds: 4 },
  { id: 'deep-50-10', name: 'Deep work 50/10', kind: 'pomodoro', mode: 'blocklist', workMinutes: 50, breakMinutes: 10, rounds: 2 },
  { id: 'sprint-45', name: '45 min focus', kind: 'timer', mode: 'blocklist', durationMinutes: 45 },
  { id: 'allowlist-60', name: 'Study-only 60 min', kind: 'timer', mode: 'allowlist', durationMinutes: 60, allowedDomains: [] }
];

function normalizeFocusDomain(raw) {
  let text = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!text || text.length > 200) return '';
  if (/^https?:\/\//i.test(text)) {
    try { text = new URL(text).hostname.toLowerCase(); } catch { return ''; }
  } else {
    text = text.split(/[/?#\s]/)[0];
  }
  text = text.replace(/\.+$/, '').replace(/^www\./, '');
  if (!text || !/^[a-z0-9.-]+$/.test(text) || !text.includes('.')) return '';
  return text;
}

function sanitizeFocusAllowedDomains(raw) {
  const list = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' ? raw.split(/[\n,;]+/) : []);
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (out.length >= FOCUS_ALLOWED_DOMAINS_MAX) break;
    const clean = normalizeFocusDomain(item);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function clampFocusInt(raw, min, max, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function sanitizeFocusSession(raw) {
  if (!raw || typeof raw !== 'object' || raw.active !== true) return null;
  const endsAt = Number(raw.endsAt);
  if (!Number.isFinite(endsAt) || endsAt <= 0) return null;
  const kind = raw.kind === 'pomodoro' ? 'pomodoro' : 'timer';
  const mode = raw.mode === 'allowlist' ? 'allowlist' : 'blocklist';
  const phase = (kind === 'pomodoro' && raw.phase === 'break') ? 'break' : 'work';
  const allowedDomains = sanitizeFocusAllowedDomains(raw.allowedDomains);
  const label = cleanStudyText(raw.label, 80) || (kind === 'pomodoro' ? 'Pomodoro' : 'Focus session');
  const id = typeof raw.id === 'string' && raw.id.trim()
    ? raw.id.trim().slice(0, 80)
    : `focus-${Math.floor(endsAt)}`;

  if (kind === 'pomodoro') {
    const workMinutes = clampFocusInt(raw.workMinutes, POMODORO_MIN_WORK_MINUTES, POMODORO_MAX_WORK_MINUTES, 25);
    const breakMinutes = clampFocusInt(raw.breakMinutes, POMODORO_MIN_BREAK_MINUTES, POMODORO_MAX_BREAK_MINUTES, 5);
    const rounds = clampFocusInt(raw.rounds, 1, POMODORO_MAX_ROUNDS, 4);
    const currentRound = clampFocusInt(raw.currentRound, 1, rounds, 1);
    const phaseLenMs = (phase === 'break' ? breakMinutes : workMinutes) * 60000;
    const phaseStartedAt = Number.isFinite(Number(raw.phaseStartedAt)) && Number(raw.phaseStartedAt) > 0
      ? Number(raw.phaseStartedAt)
      : (endsAt - phaseLenMs);
    const startedAt = Number.isFinite(Number(raw.startedAt)) && Number(raw.startedAt) > 0
      ? Number(raw.startedAt)
      : phaseStartedAt;
    const completedWorkMinutes = Math.max(0, Math.round(Number(raw.completedWorkMinutes) || 0));
    return {
      id, active: true, label, kind, mode, allowedDomains,
      startedAt, phase, phaseStartedAt, endsAt,
      workMinutes, breakMinutes, rounds, currentRound, completedWorkMinutes
    };
  }

  const rawDur = Number(raw.durationMinutes);
  const inferredDur = Number.isFinite(Number(raw.startedAt)) && Number(raw.startedAt) > 0
    ? Math.max(1, Math.round((endsAt - Number(raw.startedAt)) / 60000))
    : 25;
  const durationMinutes = Number.isFinite(rawDur)
    ? clampFocusInt(rawDur, FOCUS_MIN_MINUTES, FOCUS_MAX_MINUTES, 25)
    : clampFocusInt(inferredDur, 1, FOCUS_MAX_MINUTES, 25);
  const startedAt = Number.isFinite(Number(raw.startedAt)) && Number(raw.startedAt) > 0
    ? Number(raw.startedAt)
    : (endsAt - durationMinutes * 60000);
  const phaseStartedAt = Number.isFinite(Number(raw.phaseStartedAt)) && Number(raw.phaseStartedAt) > 0
    ? Number(raw.phaseStartedAt)
    : startedAt;
  return {
    id, active: true, label, kind: 'timer', mode, allowedDomains,
    startedAt, phase: 'work', phaseStartedAt, endsAt,
    durationMinutes, completedWorkMinutes: 0
  };
}

// Advances a focus or Pomodoro session across any elapsed phase boundaries
// deterministically from timestamps alone, so a sleeping service worker or
// suspended Safari background page never gets stuck in an expired phase.
function advanceFocusSession(raw, now = Date.now()) {
  const clean = sanitizeFocusSession(raw);
  if (!clean) return { session: null, transitioned: false, completed: false, historyEntry: null };
  if (now < clean.endsAt) return { session: clean, transitioned: false, completed: false, historyEntry: null };

  if (clean.kind !== 'pomodoro') {
    const historyEntry = {
      id: clean.id,
      label: clean.label,
      kind: 'timer',
      mode: clean.mode,
      startedAt: clean.startedAt,
      endedAt: clean.endsAt,
      plannedMinutes: clean.durationMinutes,
      completedMinutes: clean.durationMinutes,
      roundsCompleted: 1,
      roundsPlanned: 1,
      outcome: 'completed'
    };
    return { session: null, transitioned: true, completed: true, historyEntry };
  }

  let cur = { ...clean };
  let guard = 0;
  while (now >= cur.endsAt && guard++ < POMODORO_MAX_ROUNDS * 3) {
    const boundary = cur.endsAt;
    if (cur.phase === 'work') {
      cur.completedWorkMinutes += cur.workMinutes;
      if (cur.currentRound >= cur.rounds) {
        const historyEntry = {
          id: cur.id,
          label: cur.label,
          kind: 'pomodoro',
          mode: cur.mode,
          startedAt: cur.startedAt,
          endedAt: boundary,
          plannedMinutes: cur.workMinutes * cur.rounds,
          completedMinutes: cur.completedWorkMinutes,
          roundsCompleted: cur.rounds,
          roundsPlanned: cur.rounds,
          outcome: 'completed'
        };
        return { session: null, transitioned: true, completed: true, historyEntry };
      }
      cur.phase = 'break';
      cur.phaseStartedAt = boundary;
      cur.endsAt = boundary + cur.breakMinutes * 60000;
    } else {
      cur.currentRound += 1;
      cur.phase = 'work';
      cur.phaseStartedAt = boundary;
      cur.endsAt = boundary + cur.workMinutes * 60000;
    }
  }
  return { session: cur, transitioned: true, completed: false, historyEntry: null };
}

function getFocusState(focusSession, now = Date.now()) {
  return advanceFocusSession(focusSession, now).session;
}

function isLocalOrSafeFocusHost(host) {
  const h = String(host || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!h) return true;
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]') return true;
  if (h.endsWith('.localhost') || h.endsWith('.local')) return true;
  return false;
}

function focusHostMatchesList(host, list) {
  if (!host || !Array.isArray(list) || !list.length) return false;
  const h = String(host).trim().toLowerCase().replace(/\.+$/, '');
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const d = item.trim().toLowerCase().replace(/\.+$/, '');
    if (!d) continue;
    if (h === d || h.endsWith(`.${d}`)) return true;
  }
  return false;
}

function focusBlocksHost(focusSession, host, blockedDomains = [], now = Date.now()) {
  const live = getFocusState(focusSession, now);
  if (!live || live.phase !== 'work') return false;
  if (isLocalOrSafeFocusHost(host)) return false;
  if (focusHostMatchesList(host, live.allowedDomains)) return false;
  if (live.mode === 'allowlist') return true;
  return focusHostMatchesList(host, blockedDomains);
}

function focusBlocksApp(focusSession, target, blockedApps = [], now = Date.now()) {
  const live = getFocusState(focusSession, now);
  if (!live || live.phase !== 'work') return false;
  if (!target) return false;
  if (Array.isArray(live.allowedDomains) && live.allowedDomains.includes(String(target).toLowerCase())) return false;
  return Array.isArray(blockedApps) && blockedApps.includes(target);
}

function buildFocusSessionFromConfig(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Choose focus mode settings first.' };
  const kind = raw.kind === 'pomodoro' ? 'pomodoro' : 'timer';
  const mode = raw.mode === 'allowlist' ? 'allowlist' : 'blocklist';
  const allowedDomains = sanitizeFocusAllowedDomains(raw.allowedDomains);
  const label = cleanStudyText(raw.label, 80) || (kind === 'pomodoro' ? 'Pomodoro' : 'Focus session');
  const id = `focus-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

  if (kind === 'pomodoro') {
    const workMinutes = clampFocusInt(raw.workMinutes, POMODORO_MIN_WORK_MINUTES, POMODORO_MAX_WORK_MINUTES, 25);
    const breakMinutes = clampFocusInt(raw.breakMinutes, POMODORO_MIN_BREAK_MINUTES, POMODORO_MAX_BREAK_MINUTES, 5);
    const rounds = clampFocusInt(raw.rounds, 1, POMODORO_MAX_ROUNDS, 4);
    return {
      ok: true,
      session: {
        id, active: true, label, kind: 'pomodoro', mode, allowedDomains,
        startedAt: now, phase: 'work', phaseStartedAt: now,
        endsAt: now + workMinutes * 60000,
        workMinutes, breakMinutes, rounds, currentRound: 1,
        completedWorkMinutes: 0
      }
    };
  }

  const durationMinutes = clampFocusInt(raw.durationMinutes, FOCUS_MIN_MINUTES, FOCUS_MAX_MINUTES, 25);
  return {
    ok: true,
    session: {
      id, active: true, label, kind: 'timer', mode, allowedDomains,
      startedAt: now, phase: 'work', phaseStartedAt: now,
      endsAt: now + durationMinutes * 60000,
      durationMinutes, completedWorkMinutes: 0
    }
  };
}

function sanitizeFocusHistory(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const endedAt = Number(item.endedAt);
    const startedAt = Number(item.startedAt);
    if (!Number.isFinite(endedAt) || endedAt <= 0) continue;
    const entry = {
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 80) : `fh-${endedAt}`,
      label: cleanStudyText(item.label, 80) || 'Focus session',
      kind: item.kind === 'pomodoro' ? 'pomodoro' : 'timer',
      mode: item.mode === 'allowlist' ? 'allowlist' : 'blocklist',
      startedAt: Number.isFinite(startedAt) && startedAt > 0 ? startedAt : endedAt,
      endedAt,
      plannedMinutes: Math.max(0, Math.round(Number(item.plannedMinutes) || 0)),
      completedMinutes: Math.max(0, Math.round(Number(item.completedMinutes) || 0)),
      roundsCompleted: Math.max(0, Math.round(Number(item.roundsCompleted) || 0)),
      roundsPlanned: Math.max(1, Math.round(Number(item.roundsPlanned) || 1)),
      outcome: item.outcome === 'completed' ? 'completed' : 'ended_early'
    };
    const reason = cleanStudyText(item.earlyExitReason, 200);
    if (reason) entry.earlyExitReason = reason;
    out.push(entry);
  }
  out.sort((a, b) => b.endedAt - a.endedAt);
  return out.slice(0, FOCUS_HISTORY_MAX);
}

function summarizeFocusStats(historyRaw, now = Date.now()) {
  const history = sanitizeFocusHistory(historyRaw);
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const todayCutoff = startOfToday.getTime();
  const weekCutoff = todayCutoff - 6 * 24 * 60 * 60 * 1000;

  let todayMinutes = 0;
  let todaySessions = 0;
  let weekMinutes = 0;
  let weekSessions = 0;
  let totalCompletedSessions = 0;
  let totalEarlyExits = 0;

  for (const item of history) {
    if (item.outcome === 'completed') totalCompletedSessions += 1;
    else totalEarlyExits += 1;
    if (item.endedAt >= todayCutoff) {
      todayMinutes += item.completedMinutes;
      if (item.completedMinutes > 0 || item.outcome === 'completed') todaySessions += 1;
    }
    if (item.endedAt >= weekCutoff) {
      weekMinutes += item.completedMinutes;
      if (item.completedMinutes > 0 || item.outcome === 'completed') weekSessions += 1;
    }
  }

  return {
    todayMinutes,
    todaySessions,
    weekMinutes,
    weekSessions,
    totalCompletedSessions,
    totalEarlyExits,
    recent: history.slice(0, 6)
  };
}

function sanitizeFocusPresets(raw) {
  if (!Array.isArray(raw) || !raw.length) {
    return DEFAULT_FOCUS_PRESETS.map(p => ({ ...p, ...(p.allowedDomains ? { allowedDomains: [...p.allowedDomains] } : {}) }));
  }
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (out.length >= FOCUS_PRESETS_MAX) break;
    if (!item || typeof item !== 'object') continue;
    const name = cleanStudyText(item.name, 60);
    if (!name) continue;
    const id = typeof item.id === 'string' && item.id.trim()
      ? item.id.trim().slice(0, 60)
      : `preset-${out.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const kind = item.kind === 'pomodoro' ? 'pomodoro' : 'timer';
    const mode = item.mode === 'allowlist' ? 'allowlist' : 'blocklist';
    const allowedDomains = sanitizeFocusAllowedDomains(item.allowedDomains);
    if (kind === 'pomodoro') {
      out.push({
        id, name, kind, mode,
        workMinutes: clampFocusInt(item.workMinutes, POMODORO_MIN_WORK_MINUTES, POMODORO_MAX_WORK_MINUTES, 25),
        breakMinutes: clampFocusInt(item.breakMinutes, POMODORO_MIN_BREAK_MINUTES, POMODORO_MAX_BREAK_MINUTES, 5),
        rounds: clampFocusInt(item.rounds, 1, POMODORO_MAX_ROUNDS, 4),
        ...(allowedDomains.length ? { allowedDomains } : {})
      });
    } else {
      out.push({
        id, name, kind, mode,
        durationMinutes: clampFocusInt(item.durationMinutes, FOCUS_MIN_MINUTES, FOCUS_MAX_MINUTES, 25),
        ...(allowedDomains.length ? { allowedDomains } : {})
      });
    }
  }
  return out.length ? out : DEFAULT_FOCUS_PRESETS.map(p => ({ ...p, ...(p.allowedDomains ? { allowedDomains: [...p.allowedDomains] } : {}) }));
}

function formatFocusCountdown(remainingMs) {
  const totalSec = Math.max(0, Math.ceil(Number(remainingMs || 0) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function describeFocusSession(sessionRaw, now = Date.now()) {
  const s = getFocusState(sessionRaw, now);
  if (!s) return 'No focus session running';
  const leftMin = Math.max(1, Math.ceil((s.endsAt - now) / 60000));
  if (s.kind === 'pomodoro') {
    const phaseLabel = s.phase === 'break' ? 'Break' : 'Focus';
    return `Pomodoro ${phaseLabel} \u00b7 Round ${s.currentRound} of ${s.rounds} \u00b7 ${leftMin} min left`;
  }
  return `${s.label} \u00b7 ${leftMin} min left`;
}
