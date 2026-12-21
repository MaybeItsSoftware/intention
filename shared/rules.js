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
// PER-RULE SCHEDULES — time-based blocking windows (#18)
// ===========================================================================
//
// Optional per-target schedule: intentions only apply during the chosen days
// and hours. Absence means always on (zero migration for existing entries).
// Supports overnight windows (e.g. 22:00-07:00) and evaluates against local
// wall time so timezone and DST changes take effect automatically.

function sanitizeSchedule(raw) {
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
  // Full day, every day is identical to always-on.
  if (days.length === 7 && startMinutes === 0 && endMinutes === 1440) return null;
  return { days, startMinutes, endMinutes };
}

function scheduleActiveAtSlot(schedule, dow, mins) {
  if (!schedule) return true;
  if (schedule.startMinutes < schedule.endMinutes) {
    return schedule.days.includes(dow) && mins >= schedule.startMinutes && mins < schedule.endMinutes;
  }
  // Overnight window: evening half on `dow`, or morning spillover from yesterday.
  const prevDow = (dow + 6) % 7;
  return (schedule.days.includes(dow) && mins >= schedule.startMinutes) ||
    (schedule.days.includes(prevDow) && mins < schedule.endMinutes);
}

function isScheduleActive(entry, now = Date.now()) {
  const schedule = sanitizeSchedule(entry && entry.schedule);
  if (!schedule) return true;
  const d = new Date(now);
  return scheduleActiveAtSlot(schedule, d.getDay(), d.getHours() * 60 + d.getMinutes());
}

// Moving from always-on to a partial schedule, or leaving any previously
// blocked minute unblocked, is a loosening. Expanding blocked hours or
// removing the schedule (back to always-on) is a tightening.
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

function describeSchedule(raw) {
  const schedule = sanitizeSchedule(raw);
  if (!schedule) return 'Always on';
  const key = schedule.days.join(',');
  const daysLabel = key === '0,1,2,3,4,5,6' ? 'Every day'
    : key === '1,2,3,4,5' ? 'Weekdays'
      : key === '0,6' ? 'Weekends'
        : schedule.days.map(d => DAY_SHORT_NAMES[d]).join(', ');
  return `${daysLabel}, ${formatClockMinutes(schedule.startMinutes)}\u2013${formatClockMinutes(schedule.endMinutes)}`;
}
