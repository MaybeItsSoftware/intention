// gate-ui.js — the pieces of the coaching conversation that are the same
// wherever it is shown.
//
// The gate has two homes. On Chrome, Firefox and Safari it is an overlay
// injected into the blocked page by content.js; on Android and iOS, and
// whenever the background's gate backstop fires, it is coaching.html driven by
// coaching.js. Same conversation, two hosts.
//
// The two files had grown their own copies of the small things: the message
// bubble, the typing reveal, the walk-away moment, the stats strip, the chat
// timeout. Line-for-line identical in most cases, and in one — typeMessage —
// identical only after one of them had been fixed and the other followed by
// hand. That is the shape of a bug waiting: the next fix reaches one home.
//
// The request loop each host wrapped around them is here too, as
// createGateConversation. It resisted the first pass because the two copies
// differ in more than transport — one lives in a closure inside renderChatUI
// and talks to the background about a tab, the other is module-level with no
// tab at all — but every one of those differences turned out to be an *edge*
// of the loop rather than a step inside it: where the request goes, and what
// a locked account, a granted pass or a "Fix API key" click mean locally. So
// the loop takes them as a `host` and keeps the rest.
//
// Nothing here reaches for anything only one host has: no window.intention*,
// no tab id, no page context, and no ids beyond `int-stats-row` and
// `int-usage`, which both hosts render. What only one host can read (the
// device's own usage record) arrives as an argument, never by reaching for it. chrome.runtime.sendMessage is the one exception — it is the
// only way to ask the background anything, and it exists in both.

// Above providers.js's 30s per-request fetch timeout, so the background
// worker's own timeout/error classification wins the race and reaches the UI
// as a friendly message rather than the UI giving up first on a request that
// was about to fail cleanly. A clamped grant makes TWO sequential LLM calls
// (the honesty turn), so the budget covers both: giving up between them would
// leave a granted pass with nobody following it.
const CHAT_TIMEOUT_MS = 75000;

// One bubble in the transcript. Assistant bubbles get report.js's press-and-
// hold handler, bound even while the bubble is still the typing indicator,
// because that same node is what the reply gets typed into.
function addMessage(container, role, text, isThinking) {
  const div = document.createElement('div');
  div.className = `int-msg int-msg-${role}` + (isThinking ? ' int-thinking' : '');
  div.textContent = text;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
  if (role === 'assistant') attachReportPress(div);
  return div;
}

// Short user-facing note from the background (a clamped grant, a cap hit):
// machinery speaking, not the coach, so it renders as a centered aside and
// gets no report affordance.
function addSystemNote(container, text) {
  const div = document.createElement('div');
  div.className = 'int-msg int-system';
  div.textContent = text;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
  return div;
}

// Reveal `text` into `el` a few characters at a time. Clicking anywhere skips
// to the full text. `onDone` fires exactly once when the reveal completes.
function typeMessage(el, container, text, onDone) {
  el.textContent = '';
  let i = 0;
  let finished = false;
  // Reveal the whole message in ~290ms (24 steps × 12ms) regardless of
  // length — the old 2.5s length-independent crawl was self-inflicted latency
  // at the impulse moment.
  const step = Math.max(1, Math.ceil(text.length / 24));

  function finish() {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    el.textContent = text;
    if (container) container.scrollTop = container.scrollHeight;
    document.removeEventListener('click', skip, true);
    if (onDone) onDone();
  }
  function skip() { finish(); }

  const timer = setInterval(() => {
    i += step;
    el.textContent = text.slice(0, i);
    if (container) container.scrollTop = container.scrollHeight;
    if (i >= text.length) finish();
  }, 12);

  document.addEventListener('click', skip, true);
}

// Spoken at the moment of walking away. Deliberately not an LLM call and not
// awaited on anything: the whole point of the moment is that it costs nothing
// and leaves fast.
const WALK_AWAY_LINES = [
  'Closed. That is the whole game.',
  'You looked at the urge and left. Strong.',
  'Nothing here you needed. Well spotted.',
  'That urge just lost one.',
  'Walking away is the rep. You just did one.'
];

// A ~1s full-screen affirmation before the tab or page goes, skippable with a
// click (same capture-phase idiom as typeMessage). onDone fires exactly once,
// whether the timer or the skip gets there first.
//
// `stats` is what the host already fetched at load — the line must render
// instantly, so it never asks anything at close time. The +1 is the walk-away
// that just happened, which those stats predate.
// `line` overrides the walk-away copy, for the one other ending worth marking
// the same way: finishing a pass on time (the check-in's "Yes, done").
function showWalkAwayMoment(onDone, stats, line) {
  const overlay = document.createElement('div');
  overlay.className = 'int-walkaway';
  const weekCount = ((stats && stats.walkedAwayWeek) || 0) + 1;
  const copy = typeof coachPersonalityCopy === 'function'
    ? coachPersonalityCopy(stats && stats.coachPersonality)
    : null;
  const lines = (copy && copy.walkAwayLines) || WALK_AWAY_LINES;
  overlay.textContent = line ? line : weekCount >= 2
    ? (copy && copy.walkAwayStreak ? copy.walkAwayStreak(weekCount) : `That's ${weekCount} times this week you've walked away. That streak is the real work.`)
    : lines[Math.floor(Math.random() * lines.length)];
  // In the overlay host it goes inside the extension's own root, so the
  // injected styles and Arvo reach it; on the coaching page there is no such
  // root and the body is the right parent anyway.
  const root = document.getElementById('intention-root');
  (root || document.body).appendChild(overlay);

  let finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    document.removeEventListener('click', skip, true);
    onDone();
  }
  function skip() { finish(); }

  const timer = setTimeout(finish, 950);
  document.addEventListener('click', skip, true);
}

// The five-figure strip above the conversation.
function renderStatsRow(stats) {
  const statsRow = document.getElementById('int-stats-row');
  if (!statsRow) return;
  statsRow.textContent = '';
  const items = [
    [`${stats.minutesToday || 0}m`, 'Today'],
    [`${stats.minutesWeek || 0}m`, 'Week'],
    [`${stats.minutesYear || 0}m`, 'Year'],
    [`${stats.minutesAllTime || 0}m`, 'All Time'],
    [stats.walkedAwayWeek || 0, 'Walked away (wk)']
  ];
  if (Number(stats.worthwhileMinutesToday) > 0) {
    items.push([`${stats.worthwhileMinutesToday}m`, 'Study today']);
  }
  if (Number(stats.leisureMinutesToday) > 0) {
    items.push([`${stats.leisureMinutesToday}m`, 'Planned leisure']);
  }
  for (const [value, label] of items) {
    const cell = document.createElement('div');
    cell.className = 'int-stat';
    const figure = document.createElement('div');
    figure.className = 'int-stat-value';
    figure.textContent = value;
    const caption = document.createElement('div');
    caption.className = 'int-stat-label';
    caption.textContent = label;
    cell.append(figure, caption);
    statsRow.appendChild(cell);
  }
  statsRow.style.display = 'flex';
}

// ---------------------------------------------------------------------------
// Usage history: the last seven days on the thing being gated.
//
// Shown on the gate itself, under its actions, because the moment someone
// reaches for an app is the moment "you spent 2h 14m here today" means the
// most. Calm on purpose: one line of fact, a flat strip of seven bars with
// today in the one accent, and nothing that asks for anything.
//
// Two sources, and the renderer cannot tell them apart except by the label:
//
//   device     the operating system's own record of foreground time. Only a
//              host that can read one supplies it (the Android app, through
//              UsageStatsManager), as `deviceUsage` below.
//   intention  Intention's own tracking -- minutes spent on passes it granted.
//              Everywhere else, and the fallback when the device source is
//              unavailable or not permitted.
//
// `deviceUsage` is the host's edge, not a branch on which host this is:
//   read(days, done)  done({ granted: true, days: [{ date, minutes }] }) with
//                     days oldest first ending today, or { granted: false }
//   requestAccess()   send the user wherever that permission is granted
// A host without one simply passes nothing.
const USAGE_DAYS = 7;
const USAGE_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// "0m", "45m", "2h", "2h 14m".
function formatUsageMinutes(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

// The one sentence above the bars. The average is over the seven days shown,
// so it agrees with what the strip draws. When nothing before today has any
// time on it, an average would only restate today at a seventh of its size,
// so it is left off.
function summariseUsage(days) {
  const list = Array.isArray(days) ? days : [];
  const minutesOf = (d) => Math.max(0, Number(d && d.minutes) || 0);
  const today = list.length ? minutesOf(list[list.length - 1]) : 0;
  const total = list.reduce((sum, d) => sum + minutesOf(d), 0);
  const earlier = total - today;
  if (total <= 0) return 'Nothing in the last 7 days';
  const todayText = `${formatUsageMinutes(today)} today`;
  if (earlier <= 0) return todayText;
  return `${todayText} · ${formatUsageMinutes(total / Math.max(1, list.length))}/day this week`;
}

function usageWeekday(dateKey) {
  const parts = String(dateKey || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return '';
  return USAGE_WEEKDAYS[new Date(parts[0], parts[1] - 1, parts[2]).getDay()];
}

// Paint `history` into `el`:
//   { source: 'device' | 'intention', days: [{ date, minutes }], onRequestAccess? }
// Built node by node rather than as markup: the numbers are ours, but the
// element sits inside third-party pages in the overlay host, and there is no
// reason to hand innerHTML anything.
function renderUsageHistory(el, history) {
  if (!el) return;
  const days = (history && Array.isArray(history.days) ? history.days : []).slice(-USAGE_DAYS);
  const device = history && history.source === 'device';
  const total = days.reduce((sum, d) => sum + Math.max(0, Number(d && d.minutes) || 0), 0);
  const onRequestAccess = history && history.onRequestAccess;
  el.textContent = '';

  // Intention's own record with nothing in it is not worth a strip of empty
  // bars on a screen that is already asking something of them. Real device
  // data at zero is a fact, and is drawn.
  const drawStrip = days.length > 0 && (device || total > 0);
  if (!drawStrip && !onRequestAccess) {
    el.hidden = true;
    return;
  }

  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    el.appendChild(node);
    return node;
  };

  if (drawStrip) {
    const label = device ? 'Screen time' : 'Time on passes';
    make('p', 'int-usage-label', `${label} · last 7 days`);
    make('p', 'int-usage-summary', summariseUsage(days));

    const bars = make('div', 'int-usage-bars');
    const max = days.reduce((m, d) => Math.max(m, Number(d && d.minutes) || 0), 0);
    const spoken = [];
    days.forEach((day, i) => {
      const minutes = Math.max(0, Number(day && day.minutes) || 0);
      const isToday = i === days.length - 1;
      const weekday = isToday ? 'Today' : usageWeekday(day && day.date);
      spoken.push(`${weekday} ${formatUsageMinutes(minutes)}`);

      const col = document.createElement('div');
      col.className = 'int-usage-day' + (isToday ? ' int-usage-today' : '');
      const track = document.createElement('div');
      track.className = 'int-usage-track';
      const bar = document.createElement('div');
      bar.className = 'int-usage-bar';
      const pct = max > 0 ? Math.round((minutes / max) * 100) : 0;
      // A day with any time at all keeps a visible sliver; a day with none
      // is the baseline hairline and nothing else.
      bar.style.height = minutes > 0 ? `max(2px, ${pct}%)` : '0';
      track.appendChild(bar);
      col.appendChild(track);
      const dow = document.createElement('span');
      dow.className = 'int-usage-dow';
      dow.textContent = isToday ? 'Today' : weekday;
      col.appendChild(dow);
      bars.appendChild(col);
    });
    if (bars.setAttribute) {
      bars.setAttribute('role', 'img');
      bars.setAttribute('aria-label', `${device ? 'Screen time' : 'Time on passes'}, last 7 days: ${spoken.join(', ')}`);
    }
  }

  // The device record is readable but not permitted. One quiet line, once, at
  // the bottom -- never a banner, never repeated in the conversation.
  if (onRequestAccess) {
    const grant = make('button', 'int-usage-grant', 'Show full screen time for this app');
    grant.type = 'button';
    grant.addEventListener('click', onRequestAccess);
  }
  el.hidden = false;
}

// Fetch and paint. Best-effort for the same reason as the stats strip: a gate
// without its history is still a gate.
function loadUsageHistory(domain, deviceUsage) {
  const el = document.getElementById('int-usage');
  if (!el) return;

  const requestAccess = deviceUsage && typeof deviceUsage.requestAccess === 'function'
    ? () => {
        // Coming back from the system's settings is the only moment the answer
        // can have changed, so that is when to look again -- once.
        const onVisible = () => {
          if (document.hidden) return;
          document.removeEventListener('visibilitychange', onVisible);
          loadUsageHistory(domain, deviceUsage);
        };
        document.addEventListener('visibilitychange', onVisible);
        deviceUsage.requestAccess();
      }
    : null;

  const fromIntention = (offerAccess) => {
    const onRequestAccess = offerAccess ? requestAccess : null;
    try {
      chrome.runtime.sendMessage({ action: 'getStatsForDomain', domain }, (stats) => {
        const failed = chrome.runtime.lastError || !stats;
        renderUsageHistory(el, {
          source: 'intention',
          days: failed ? [] : (stats.dailyMinutes || []),
          onRequestAccess
        });
      });
    } catch (e) {
      console.warn('[Intention]', 'usage history message threw:', e);
      renderUsageHistory(el, { source: 'intention', days: [], onRequestAccess });
    }
  };

  if (!deviceUsage || typeof deviceUsage.read !== 'function') {
    fromIntention(false);
    return;
  }
  try {
    deviceUsage.read(USAGE_DAYS, (result) => {
      if (result && result.granted && Array.isArray(result.days)) {
        renderUsageHistory(el, { source: 'device', days: result.days });
        return;
      }
      // Only an explicit "not granted" earns the offer. A read that failed for
      // any other reason would not be fixed by a trip to settings.
      fromIntention(!!(result && result.granted === false));
    });
  } catch (e) {
    console.warn('[Intention]', 'device usage read threw:', e);
    fromIntention(false);
  }
}

// The credit line above the conversation.
//
// It answers a complaint that was never about the gate at all — "there seems
// to be no means to see credit balance" — by putting the number on the one
// screen a paying user reliably reaches. Settings is where the balance
// belongs; the gate is where it is actually looked at.
//
// Two voices, one element. A low balance is a warning and says so. A healthy
// balance is a fact and reads like one, so it is only shown where the gate is
// the whole screen (the app's own coaching page, which marks its div
// `data-persistent`) and stays out of the way in the content overlay, where a
// blocked page is already carrying a conversation the user did not ask for.
// The host declares that in its own markup rather than this file asking which
// host it is running in.
//
// `credits` is only ever a number the background computed. `lowCredit` is a
// boolean, which is why the content script never needs the threshold itself.
//
// `route` is the third argument and not an optional one, because the balance
// alone cannot say whether it means anything. getAccess hands back the stored
// number on every route, so a user who bought credit, spent some of it and then
// pointed the coach at their own Anthropic key was being told "830 coaching
// credits left" on every blocked page while every message was billed to that
// key. The settings chip goes to explicit lengths to hide itself on 'byok' for
// exactly this reason — a balance shown for a route that does not spend it is
// not a small inaccuracy, it is the wrong mental model — and this is the same
// rule on the other surface. An unknown route says nothing, which is the safe
// direction to be wrong in.
function renderCreditNote(lowCredit, credits, route) {
  const note = document.getElementById('int-credit-note');
  if (!note) return;
  const remaining = Number(credits || 0);
  const persistent = note.dataset && note.dataset.persistent !== undefined;
  if (route !== 'hosted') {
    note.hidden = true;
    return;
  }
  // Nothing to say at zero either — zero is locked, and the paywall is already
  // saying that louder.
  if (!lowCredit && !(persistent && remaining > 0)) {
    note.hidden = true;
    return;
  }
  note.classList.toggle('int-credit-note-low', !!lowCredit);
  note.textContent = lowCredit
    ? `Coaching credit is running low: ${remaining.toLocaleString()} credits left.`
    : `${remaining.toLocaleString()} coaching credits left.`;
  note.hidden = false;
}

// Same line, from a cold start. Best-effort throughout, for the reason the
// stats strip is: a gate that failed to stand up because a balance could not
// be fetched would be a far worse bug than a gate with no balance on it.
function loadCreditNote() {
  try {
    chrome.runtime.sendMessage({ action: 'getAccess' }, (access) => {
      if (chrome.runtime.lastError || !access) return;
      renderCreditNote(access.lowCredit, access.balanceCredits, access.route);
    });
  } catch (e) {
    console.warn('[Intention]', 'getAccess message threw:', e);
  }
}

// Ask the background for this domain's numbers, render them, and hand them
// back to the caller — which keeps them for showWalkAwayMoment. Best-effort
// throughout: a gate with no stats strip is a gate; a gate that failed to
// stand up because a statistic was unavailable is not.
function loadStatsRow(domain, onStats) {
  try {
    chrome.runtime.sendMessage({ action: 'getStatsForDomain', domain }, (stats) => {
      if (chrome.runtime.lastError) {
        console.warn('[Intention]', 'getStatsForDomain lastError:', chrome.runtime.lastError.message);
        return;
      }
      if (!stats) return;
      if (onStats) onStats(stats);
      renderStatsRow(stats);
      if (stats.coachPersonality && typeof coachPersonalityCopy === 'function') {
        const inputEl = document.getElementById('int-input');
        const copy = coachPersonalityCopy(stats.coachPersonality);
        if (inputEl && copy && copy.inputPlaceholder) inputEl.placeholder = copy.inputPlaceholder;
      }
    });
  } catch (e) {
    console.warn('[Intention]', 'getStatsForDomain message threw:', e);
  }
}

// One round-trip to the background, as a promise with a deadline. The reply
// arrives on a callback and `lastError` has to be read inside it, so this is
// the shape both hosts need; the timeout is the outer bound described above.
// A throw from sendMessage itself (a torn-down worker on some ports) rejects
// like any other failure rather than escaping as a synchronous error.
function sendChatMessage(message, timeoutMs = CHAT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    try {
      chrome.runtime.sendMessage(message, (resp) => {
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(resp);
      });
    } catch (e) {
      clearTimeout(timer);
      reject(e);
    }
  });
}

// The free intention visit. Its length is picked with a stepper, whose
// number is also a field for typing a length straight in. A daily time
// budget starts it at one minute and lets it run to whatever is left today.
// A fixed-length open starts at the full length of an open and can be cut
// shorter: a shorter open is still one open, it just ends sooner. Either way
// the reason field only appears once the visit is longer than the user's
// reason-free minutes (rules.js), so stepping an open down under that line
// skips the reason too. What is typed there has to be words rather than a
// keyboard mash. Both the page overlay and the native/redirect gate use this
// same form before spending an open.
function createIntentionVisitForm(container, intention, draft, onChange) {
  const fields = document.createElement('div');
  fields.className = 'int-visit-fields';
  const reasonFree = normalizeReasonFreeMinutes(intention.reasonFreeMinutes);
  const isDailyTime = intention.mode === 'dailyTime';
  const longer = intention.longerAllowance && intention.longerAllowance.enabled ? intention.longerAllowance : null;
  const opensLeft = intention.opensLeft != null
    ? intention.opensLeft
    : Math.max(0, (intention.opens || 0) - (intention.opensUsed || 0));
  const regularLeft = isDailyTime
    ? (Number(intention.visitMinutesMax) > 0 ? Math.min(intention.minutesLeft, intention.visitMinutesMax) : (intention.minutesLeft || 0))
    : (opensLeft > 0 ? intention.minutesEach : 0);
  let useLonger = !!(longer && longer.available && (regularLeft <= 0 || draft.useLongerAllowance));

  const currentMax = () => useLonger ? longer.minutes : regularLeft;
  const currentStart = () => useLonger ? Math.min(longer.minutes, 60) : (isDailyTime ? 1 : regularLeft);

  let minutes = currentStart();
  let maxMinutes = currentMax();
  let paintStepper = () => {};
  if (draft.minutes != null && Number(draft.minutes) >= 1) {
    minutes = Math.min(maxMinutes, Math.max(1, Math.floor(Number(draft.minutes)) || currentStart()));
  }

  let longerBtn = null;
  if (longer && longer.available && regularLeft > 0) {
    longerBtn = document.createElement('button');
    longerBtn.type = 'button';
    longerBtn.className = 'int-retry-btn';
    longerBtn.setAttribute('aria-pressed', String(useLonger));
    longerBtn.addEventListener('click', () => {
      useLonger = !useLonger;
      draft.useLongerAllowance = useLonger;
      maxMinutes = currentMax();
      minutes = currentStart();
      longerBtn.setAttribute('aria-pressed', String(useLonger));
      changed();
    });
    fields.appendChild(longerBtn);
  } else if (longer && !longer.available && longer.reason) {
    const cooldownNote = document.createElement('p');
    cooldownNote.className = 'int-visit-note';
    cooldownNote.textContent = `Longer allowance (${longer.minutes} min): ${longer.reason.toLowerCase()}.`;
    fields.appendChild(cooldownNote);
  }
  // "Same again": the last visit they gave a reason for, offered back in their
  // own words. Most visits are routine, and a routine visit should cost a tap,
  // not retyping the same sentence. Hidden once they start typing something
  // else, and never on the longer allowance, which asks for a fresh reflection.
  const last = intention.lastVisit && typeof intention.lastVisit.reason === 'string'
    ? intention.lastVisit : null;
  let sameAgain = null;
  if (last && last.reason.trim() && regularLeft > 0) {
    sameAgain = document.createElement('button');
    sameAgain.type = 'button';
    sameAgain.className = 'int-same-again';
    const eyebrow = document.createElement('span');
    eyebrow.className = 'int-same-again-label';
    eyebrow.textContent = 'Same as last time';
    const quote = document.createElement('span');
    quote.className = 'int-same-again-reason';
    const lastMinutes = Number(last.minutes) > 0 ? Math.min(regularLeft, Math.floor(Number(last.minutes))) : null;
    quote.textContent = `\u201c${last.reason.trim()}\u201d${lastMinutes ? ` \u00b7 ${lastMinutes} min` : ''}`;
    sameAgain.appendChild(eyebrow);
    sameAgain.appendChild(quote);
    sameAgain.addEventListener('click', () => {
      useLonger = false;
      draft.useLongerAllowance = false;
      if (longerBtn) longerBtn.setAttribute('aria-pressed', 'false');
      maxMinutes = currentMax();
      if (lastMinutes) minutes = Math.min(maxMinutes, lastMinutes);
      reasonInput.value = last.reason.trim();
      changed();
    });
    fields.appendChild(sameAgain);
  }

  // A one-minute open has nothing to choose between.
  if (isDailyTime || maxMinutes > 1 || (longer && longer.available)) {
    // One minute at a time up to five, then fives: the short visits are the
    // ones worth fine control, and thirty taps to reach half an hour is not.
    const up = m => Math.min(maxMinutes, m < 5 ? m + 1 : m < 60 ? m - (m % 5) + 5 : m - (m % 15) + 15);
    const down = m => Math.max(1, m <= 5 ? m - 1 : m <= 60 ? (m % 5 ? m - (m % 5) : m - 5) : (m % 15 ? m - (m % 15) : m - 15));

    const stepper = document.createElement('div');
    stepper.className = 'int-visit-stepper';
    stepper.setAttribute('role', 'group');
    stepper.setAttribute('aria-label', 'Visit length');
    const less = document.createElement('button');
    less.type = 'button';
    less.className = 'int-step-btn';
    less.textContent = '\u2212';
    less.setAttribute('aria-label', 'Shorter');
    // The number is also a field, for when the length you want is a long way
    // from one minute. Text rather than type=number: no spinner arrows
    // doubling the buttons beside it, and no scroll wheel nudging it by
    // accident. The numeric keypad still comes up on phones.
    const value = document.createElement('label');
    value.className = 'int-step-value';
    const typed = document.createElement('input');
    typed.className = 'int-step-input';
    typed.type = 'text';
    typed.inputMode = 'numeric';
    typed.autocomplete = 'off';
    typed.maxLength = 4;
    typed.setAttribute('aria-label', 'Visit length in minutes');
    const unit = document.createElement('span');
    unit.className = 'int-step-unit';
    unit.textContent = 'min';
    unit.setAttribute('aria-hidden', 'true');
    value.appendChild(typed);
    value.appendChild(unit);
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'int-step-btn';
    more.textContent = '+';
    more.setAttribute('aria-label', 'Longer');
    stepper.appendChild(less);
    stepper.appendChild(value);
    stepper.appendChild(more);
    fields.appendChild(stepper);

    // While someone is typing, the field keeps exactly what they typed (an
    // empty box, or 90 with 45 left) and the take button stays disabled until
    // it is a length they can have. Leaving the field puts it back in range.
    let editing = false;
    paintStepper = () => {
      if (!editing) typed.value = String(minutes);
      less.disabled = !(minutes > 1);
      more.disabled = !(minutes < maxMinutes);
    };
    // An emptied field falls back to where the stepper starts: one minute of
    // a budget, or the whole of an open.
    const clamp = m => Math.min(maxMinutes, Math.max(1, Number.isInteger(m) ? m : currentStart()));
    const step = by => { editing = false; minutes = by(clamp(minutes)); changed(); };
    less.addEventListener('click', () => step(down));
    more.addEventListener('click', () => step(up));
    typed.addEventListener('input', () => {
      editing = true;
      typed.value = typed.value.replace(/\D/g, '');
      minutes = typed.value ? parseInt(typed.value, 10) : NaN;
      changed();
    });
    typed.addEventListener('blur', () => {
      editing = false;
      minutes = clamp(minutes);
      changed();
    });
  }

  const note = document.createElement('p');
  note.className = 'int-visit-note';
  fields.appendChild(note);

  // What this visit costs, before they commit to it: where it leaves today.
  // The usage strip under the actions has the history; this is the one
  // number that belongs next to the button.
  const cost = document.createElement('p');
  cost.className = 'int-visit-note int-visit-cost';
  fields.appendChild(cost);

  const reasonLabel = document.createElement('label');
  reasonLabel.className = 'int-visit-label';
  reasonLabel.textContent = 'What is this visit for?';
  const reasonInput = document.createElement('input');
  reasonInput.className = 'int-visit-input int-visit-reason';
  reasonInput.type = 'text';
  reasonInput.maxLength = 500;
  reasonInput.placeholder = 'Give a specific reason';
  reasonInput.value = draft.reason || '';
  reasonLabel.appendChild(reasonInput);
  fields.appendChild(reasonLabel);

  const hint = document.createElement('p');
  hint.className = 'int-visit-hint';
  hint.setAttribute('aria-live', 'polite');
  fields.appendChild(hint);

  const read = () => {
    maxMinutes = currentMax();
    const needsReason = useLonger || visitNeedsReason(minutes, reasonFree);
    const reason = needsReason ? reasonInput.value.trim() : '';
    const problem = needsReason
      ? (useLonger ? longerAllowanceReflectionProblem(reason) : visitReasonProblem(reason))
      : '';
    const validMinutes = Number.isInteger(minutes) && minutes >= 1 && minutes <= maxMinutes;
    return { reason, minutes, needsReason, useLongerAllowance: useLonger, problem, valid: validMinutes && !problem };
  };
  const paint = () => {
    const state = read();
    paintStepper();
    if (longerBtn) {
      longerBtn.textContent = useLonger
        ? 'Back to regular allowance'
        : `Use longer allowance (up to ${longer.minutes} min)`;
    }
    reasonLabel.hidden = !state.needsReason;
    reasonInput.placeholder = useLonger
      ? 'Spell out what this longer session is for and when you will stop'
      : 'Give a specific reason';
    // Only complain once something has been typed. An empty field already
    // says what it wants, and the disabled button says the rest.
    hint.textContent = state.needsReason && reasonInput.value.trim() ? state.problem : '';
    hint.hidden = !hint.textContent;
    note.textContent = minutes > maxMinutes
      ? useLonger
        ? `Up to ${maxMinutes} min for a longer allowance.`
        : isDailyTime ? `Up to ${maxMinutes} min this time.` : `Up to ${maxMinutes} min an open.`
      : useLonger
        ? (longer && longer.midpointCheckin && minutes > 30
          ? `Longer allowance: requires a fuller reflection, with a coach check-in halfway (${Math.floor(minutes / 2)} min).`
          : 'Longer allowance: requires a fuller reflection before opening.')
        : state.needsReason
          ? `Over ${reasonFree} min needs a reason.`
          : reasonFree > 0 && isDailyTime
            ? `Up to ${reasonFree} min without a reason.`
            : !isDailyTime && minutes < maxMinutes
              ? 'A shorter visit still uses one open.'
              : '';
    note.hidden = !note.textContent;
    cost.textContent = visitCostLine(intention, state.minutes, useLonger);
    cost.hidden = !cost.textContent;
    if (sameAgain) sameAgain.hidden = !!reasonInput.value.trim() && reasonInput.value.trim() !== last.reason.trim();
    return state;
  };
  const changed = () => {
    draft.reason = reasonInput.value;
    draft.minutes = minutes;
    onChange(paint());
  };
  reasonInput.addEventListener('input', changed);
  paint();
  container.appendChild(fields);
  return { read, reasonInput };
}

// The check-in's first question, asked before anything is offered. A pass
// running out is not the same moment as being stopped at the door: they kept
// to what they set, and the useful question is whether it worked, not "more?".
// "Yes, done" is the ending this tool is for and gets the same weight the
// gate gives leaving; more time is one honest tap away, never hidden.
function renderCheckinQuestion(container, { reason, onDone, onMore }) {
  const wrap = document.createElement('div');
  wrap.className = 'int-checkin';
  const said = typeof reason === 'string' ? reason.trim() : '';
  if (said) {
    const quote = document.createElement('p');
    quote.className = 'int-checkin-reason';
    const label = document.createElement('span');
    label.className = 'int-checkin-label';
    label.textContent = 'You came to';
    const text = document.createElement('span');
    text.textContent = `\u201c${said}\u201d`;
    quote.appendChild(label);
    quote.appendChild(text);
    wrap.appendChild(quote);
  }
  const question = document.createElement('p');
  question.className = 'int-checkin-question';
  question.textContent = 'Did you get what you came for?';
  wrap.appendChild(question);
  const row = document.createElement('div');
  row.className = 'int-choice-row';
  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'int-solid-btn';
  done.textContent = 'Yes, done';
  done.addEventListener('click', onDone);
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'int-outline-btn';
  more.textContent = 'I need a bit more';
  more.addEventListener('click', () => { wrap.remove(); onMore(); });
  row.appendChild(done);
  row.appendChild(more);
  wrap.appendChild(row);
  container.appendChild(wrap);
  return wrap;
}

const ON_TIME_LINE = 'Finished on time. That is the intention, kept.';

// One line on what the chosen visit does to today's intention.
function visitCostLine(intention, minutes, useLonger) {
  if (useLonger || !Number.isInteger(minutes) || minutes < 1) return '';
  if (intention.mode === 'dailyTime') {
    const total = Number(intention.dailyMinutes) || 0;
    const used = Math.max(0, total - (Number(intention.minutesLeft) || 0));
    if (!total) return '';
    const after = Math.min(total, used + minutes);
    const leftAfter = Math.max(0, total - after);
    return `Brings today to ${after} of ${total} min${leftAfter ? ` \u00b7 ${leftAfter} left after` : ' \u00b7 none left after'}.`;
  }
  // An opens intention already says which open this is in the count above the
  // form; the only thing worth adding is that it is the last one.
  const opens = Number(intention.opens) || 0;
  const used = Math.min(opens, Number(intention.opensUsed) || 0);
  return opens > 1 && used + 1 === opens ? 'This is your last open today.' : '';
}

// The take button's words, which follow the stepper.
function intentionTakeLabel(intention, mode, minutes) {
  // Mid-edit the field can be empty; the button waits for a number.
  const chosen = Number.isInteger(minutes) && minutes >= 1;
  const length = chosen ? `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}` : '';
  if (intention.mode === 'dailyTime') return chosen ? `Unlock for ${length}` : 'Unlock';
  if (mode === 'checkin') {
    // The full length is what "another open" already means.
    return chosen && minutes !== intention.minutesEach ? `Use another open for ${length}` : 'Use another open';
  }
  return chosen ? `Open for ${length}` : 'Open';
}

// Today so far on this target, for the badge that stays up during a pass.
// `sinceFetch` is the minutes gone since the background answered, so the line
// keeps counting without asking it again.
function todaySoFarLine(intention, sinceFetch = 0) {
  if (!intention || intention.noPasses) return '';
  const used = Math.floor((Number(intention.minutesUsed) || 0) + Math.max(0, sinceFetch));
  if (intention.mode === 'dailyTime') {
    const total = Number(intention.dailyMinutes) || 0;
    return total > 0 ? `${Math.min(used, total)} of ${total} min used today` : '';
  }
  return `${used} min today, ${leftTodayLabel(intention)} left`;
}

// The wait the user put in front of opening anything (gatePauseSeconds). One
// deadline for the life of the gate, so a repaint does not start it again.
let gatePauseEndsAt = 0;

function gatePauseLeft(seconds) {
  const total = normalizeGatePause(seconds);
  if (!total) return 0;
  if (!gatePauseEndsAt) gatePauseEndsAt = Date.now() + total * 1000;
  return Math.max(0, Math.ceil((gatePauseEndsAt - Date.now()) / 1000));
}

// Holds `button` until the wait is over, then hands it back to `release`,
// which gives it its own words and state again.
function holdForGatePause(button, seconds, release) {
  const left = gatePauseLeft(seconds);
  if (left <= 0) {
    release();
    return;
  }
  button.disabled = true;
  button.textContent = `Wait ${left} s`;
  setTimeout(() => holdForGatePause(button, seconds, release), 250);
}

// The conversation itself: a thinking bubble, a request, and a reply typed
// into that same bubble — plus everything that can go wrong on the way.
//
// Both hosts run exactly this loop. What they don't share is where the
// request goes and what a result means locally, so those arrive as `host`:
//
//   messages / input / sendButton  the elements, already in the document
//   openerFallback                 the line to speak if the opener can't be fetched
//   sendChat(userMessage|null)     one round-trip; null means "open the conversation"
//   onLocked()                     no coaching credit left — the host takes the screen
//   onGranted(session)             a pass was granted; the host gets the user through
//   onOpenSettings()               the "Fix API key" route
//
// Everything else — the retry row, the stale-response guard, the phrasing of
// each failure — is the same conversation wherever it is shown, and lives
// here so that fixing it once fixes it in both places.
function createGateConversation(host) {
  const messages = host.messages;
  let sending = false;
  // Exactly once per gate, in both hosts — this is constructed when the gate
  // stands up and never again. Deliberately not hung off attemptOpen(): a
  // resumed conversation skips that, and a returning user is precisely who the
  // balance is for.
  loadCreditNote();
  // Only the most recent request's result is allowed to touch the DOM, so a
  // stale response arriving after a timeout and a retry can't double-render.
  let requestSeq = 0;

  function addActionRow(actions) {
    const row = document.createElement('div');
    row.className = 'int-retry-row';
    for (const action of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'int-retry-btn';
      btn.textContent = action.label;
      btn.addEventListener('click', () => {
        if (!action.keepOpen) row.remove();
        action.onClick();
      });
      row.appendChild(btn);
    }
    messages.appendChild(row);
    messages.scrollTop = messages.scrollHeight;
    return row;
  }

  function showRetryableError(message, text, errorCode) {
    const errorEl = addMessage(messages, 'assistant', message);
    const actions = [];
    if (errorCode === 'auth') {
      // Left open (not dismissed on click) so the user can still hit "Try
      // again" here after fixing the key in the settings tab this opens.
      actions.push({ label: 'Fix API key', keepOpen: true, onClick: () => host.onOpenSettings() });
    }
    actions.push({
      label: 'Try again',
      onClick: () => {
        errorEl.remove();
        attemptSend(text);
      }
    });
    addActionRow(actions);
  }

  // The turn both entry points share. `onFailure` receives a message that is
  // already user-facing; by the time it runs the thinking bubble is gone and
  // the composer is live again.
  async function run(userMessage, fallbackText, onFailure) {
    const seq = ++requestSeq;
    sending = true;
    const thinking = addMessage(messages, 'assistant', '…', true);

    const stop = () => {
      thinking.remove();
      sending = false;
    };
    const fail = (message, errorCode) => {
      stop();
      onFailure(message, errorCode);
    };

    let resp;
    try {
      resp = await host.sendChat(userMessage);
    } catch (e) {
      if (seq !== requestSeq) return;
      fail(e && e.message === 'timeout'
        ? "That's taking too long to answer. Check your connection and try again."
        : '[no response: background worker may be offline]');
      return;
    }

    if (seq !== requestSeq) return;

    if (!resp || resp.error) {
      if (resp && resp.locked) {
        stop();
        host.onLocked();
        return;
      }
      if (!resp) {
        fail('[no response: background worker may be offline]');
        return;
      }
      fail(resp.networkError ? "Can't reach the coach. Check your connection." : resp.error,
        resp.errorCode);
      return;
    }

    // Reuse the "…" placeholder and reveal the reply gradually so it reads as
    // if the coach is speaking, rather than snapping in all at once.
    thinking.classList.remove('int-thinking');
    typeMessage(thinking, messages, resp.assistantText || fallbackText, () => {
      if (seq !== requestSeq) return;
      sending = false;
      // The background computed this while spending the credit, so the line
      // stays honest turn by turn without a second round trip. Absent on a
      // route with no balance, where the note has nothing to say anyway —
      // applyHostedBalance returns null off the hosted route and the field
      // never rides along, so its presence IS the route.
      if (resp.balanceCredits !== undefined) {
        renderCreditNote(resp.lowCredit, resp.balanceCredits, 'hosted');
      }
      if (resp.systemNote) addSystemNote(messages, resp.systemNote);
      // The reveal above has already finished, so the host's hand-off pause is
      // just long enough to register the grant line before the pass starts.
      if (resp.grantedSession) host.onGranted(resp.grantedSession);
    });
  }

  function attemptSend(text) {
    return run(text, '(no reply)', (message, errorCode) =>
      showRetryableError(message, text, errorCode));
  }

  // attemptSend minus the user bubble: asks the background for the coach's
  // opening line. No userMessage — the background records its own marker turn.
  // No retry row either: the composer stays live, so the user's first reply
  // retries naturally through attemptSend.
  function attemptOpen() {
    return run(null, host.openerFallback, () => {
      addMessage(messages, 'assistant', host.openerFallback);
    });
  }

  function send() {
    const text = host.input.value.trim();
    if (!text || sending) return;
    addMessage(messages, 'user', text);
    host.input.value = '';
    attemptSend(text);
  }

  function wireComposer() {
    host.sendButton.addEventListener('click', send);
    host.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
  }

  return { send, attemptSend, attemptOpen, wireComposer };
}

// Both gate hosts use bundled service marks; a native host can replace the
// fallback with the installed app's icon without exposing bridge APIs here.
function renderTargetHeading(element, { domain, label, loadAppIcon }) {
  element.textContent = '';
  const mark = document.createElement('span');
  mark.className = 'int-target-icon';
  mark.setAttribute('aria-hidden', 'true');
  const meta = serviceIconFor(domain);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', meta.color || 'currentColor');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', meta.icon);
  svg.appendChild(path);
  mark.appendChild(svg);
  element.appendChild(mark);
  const name = document.createElement('span');
  name.textContent = label;
  element.appendChild(name);
  if (loadAppIcon) {
    loadAppIcon(domain, (icon) => {
      if (mark.parentNode !== element || !/^data:image\//.test(icon || '')) return;
      const image = document.createElement('img');
      image.alt = '';
      image.onload = () => {
        mark.textContent = '';
        mark.appendChild(image);
      };
      image.src = icon;
    });
  }
}

// Renders the fast-model YouTube video judgement card on both gate hosts
// (content overlay and coaching.html). Built purely via textContent so
// untrusted video metadata can never inject markup.
function renderVideoJudgeCard(container, verdict, { onStartStudyPass, onAskCoach } = {}) {
  if (!container) return;
  container.textContent = '';
  if (!verdict || typeof verdict !== 'object') {
    container.hidden = true;
    return;
  }

  if (verdict.status === 'checking') {
    const box = document.createElement('div');
    box.className = 'int-judge-card int-judge-checking';
    const p = document.createElement('p');
    p.className = 'int-judge-status';
    p.textContent = 'Checking whether this video is study or work\u2026';
    box.appendChild(p);
    container.appendChild(box);
    container.hidden = false;
    return;
  }

  if (verdict.status !== 'judged') {
    container.hidden = true;
    return;
  }

  const video = verdict.video || {};
  const metaParts = [];
  if (video.duration) metaParts.push(video.duration);
  if (video.channel) metaParts.push(video.channel);
  if (video.category) metaParts.push(video.category);

  const box = document.createElement('div');
  box.className = `int-judge-card int-judge-${verdict.action || 'gate'}`;

  if (verdict.action === 'study_pass') {
    const eyebrow = document.createElement('p');
    eyebrow.className = 'int-judge-eyebrow';
    eyebrow.textContent = verdict.matchedTopic
      ? `Study pass \u00b7 ${verdict.matchedTopic}`
      : 'Worthwhile \u00b7 Study pass';
    box.appendChild(eyebrow);

    if (video.videoTitle) {
      const title = document.createElement('p');
      title.className = 'int-judge-title';
      title.textContent = video.videoTitle;
      box.appendChild(title);
    }
    if (metaParts.length) {
      const meta = document.createElement('p');
      meta.className = 'int-judge-meta';
      meta.textContent = metaParts.join(' \u00b7 ');
      box.appendChild(meta);
    }
    if (verdict.rationale) {
      const why = document.createElement('p');
      why.className = 'int-judge-rationale';
      why.textContent = verdict.rationale;
      box.appendChild(why);
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'int-solid-btn int-judge-study-btn';
    btn.textContent = `Watch pinned for ${verdict.suggestedMinutes} min (not waste)`;
    btn.addEventListener('click', () => {
      if (typeof onStartStudyPass === 'function') onStartStudyPass(verdict, btn);
    });
    box.appendChild(btn);

    const note = document.createElement('p');
    note.className = 'int-judge-footnote';
    note.textContent = 'Pinned to this video only. Does not count against your daily limit or streak.';
    box.appendChild(note);

    container.appendChild(box);
    container.hidden = false;
    return;
  }

  if (verdict.action === 'ask') {
    const eyebrow = document.createElement('p');
    eyebrow.className = 'int-judge-eyebrow';
    eyebrow.textContent = verdict.quietHours
      ? 'Quiet hours \u00b7 Study check'
      : 'Borderline \u00b7 Quick check';
    box.appendChild(eyebrow);

    if (video.videoTitle) {
      const title = document.createElement('p');
      title.className = 'int-judge-title';
      title.textContent = video.videoTitle;
      box.appendChild(title);
    }
    if (metaParts.length) {
      const meta = document.createElement('p');
      meta.className = 'int-judge-meta';
      meta.textContent = metaParts.join(' \u00b7 ');
      box.appendChild(meta);
    }
    const q = document.createElement('p');
    q.className = 'int-judge-question';
    q.textContent = verdict.clarifyingQuestion || 'Is this directly for one of your current modules or projects right now?';
    box.appendChild(q);

    if (typeof onAskCoach === 'function') {
      const askBtn = document.createElement('button');
      askBtn.type = 'button';
      askBtn.className = 'int-outline-btn';
      askBtn.textContent = 'Answer the coach';
      askBtn.addEventListener('click', () => onAskCoach(verdict));
      box.appendChild(askBtn);
    }

    container.appendChild(box);
    container.hidden = false;
    return;
  }

  // Standard gate ('gate'): only show a calm one-line note when there is a
  // rationale or injection warning; otherwise stay out of the way.
  if (!verdict.rationale && !verdict.injectionDetected) {
    container.hidden = true;
    return;
  }
  const eyebrow = document.createElement('p');
  eyebrow.className = 'int-judge-eyebrow';
  eyebrow.textContent = verdict.injectionDetected
    ? 'Standard gate'
    : (verdict.category === 'leisure' ? 'Leisure \u00b7 Not a study pass' : 'Standard gate');
  box.appendChild(eyebrow);
  if (verdict.rationale) {
    const why = document.createElement('p');
    why.className = 'int-judge-rationale';
    why.textContent = verdict.rationale;
    box.appendChild(why);
  }
  container.appendChild(box);
  container.hidden = false;
}

// ===========================================================================
// FOCUS MODE GATE VIEW (P2.2) — shared by content.js and coaching.js
// ===========================================================================
//
// Local Layer-0 screen shown during an active Focus or Pomodoro work block.
// Zero coach calls, zero credit cost. Ending early is always reachable via
// honest friction (10 s pause + short reason, logged as an incomplete session)
// so Focus Mode respects docs/LEAVING.md and never traps the user.
function renderFocusGateView(container, focusSession, {
  targetLabel = '',
  closeLabel = 'Back to work',
  onWalkAway,
  onRequestEarlyExit,
  onStopEarly,
  onFocusEnded
} = {}) {
  if (!container) return () => {};
  container.textContent = '';

  const card = document.createElement('div');
  card.className = 'int-focus-card';

  const eyebrow = document.createElement('p');
  eyebrow.className = 'int-focus-eyebrow';
  eyebrow.textContent = focusSession && focusSession.kind === 'pomodoro'
    ? `Pomodoro \u00b7 Round ${focusSession.currentRound} of ${focusSession.rounds}`
    : 'Focus mode';
  card.appendChild(eyebrow);

  const timerEl = document.createElement('p');
  timerEl.className = 'int-focus-timer';
  card.appendChild(timerEl);

  const meta = document.createElement('p');
  meta.className = 'int-focus-meta';
  const sessionName = (focusSession && focusSession.label) || 'Focus session';
  const scopeText = focusSession && focusSession.mode === 'allowlist'
    ? 'Only your allowed sites stay open right now.'
    : (targetLabel ? `${targetLabel} stays closed until this focus block finishes.` : 'Distracting sites stay closed until this focus block finishes.');
  meta.textContent = `${sessionName}. ${scopeText} No coaching credit is used during focus.`;
  card.appendChild(meta);

  const actions = document.createElement('div');
  actions.className = 'int-focus-actions';

  const walkBtn = document.createElement('button');
  walkBtn.type = 'button';
  walkBtn.className = 'int-solid-btn';
  walkBtn.textContent = closeLabel;
  walkBtn.addEventListener('click', () => {
    teardown();
    if (typeof onWalkAway === 'function') onWalkAway();
  });
  actions.appendChild(walkBtn);

  const exitToggle = document.createElement('button');
  exitToggle.type = 'button';
  exitToggle.className = 'int-outline-btn';
  exitToggle.textContent = 'End focus early';
  actions.appendChild(exitToggle);

  card.appendChild(actions);

  // Honest early-exit panel: 10-second calm pause + short reason.
  const exitPanel = document.createElement('div');
  exitPanel.className = 'int-focus-exit';
  exitPanel.hidden = true;

  const exitNote = document.createElement('p');
  exitNote.className = 'int-focus-exit-note';
  exitNote.textContent = 'Take a short breath and note why you are ending this focus block early. It will be logged as incomplete.';
  exitPanel.appendChild(exitNote);

  const reasonInput = document.createElement('input');
  reasonInput.type = 'text';
  reasonInput.className = 'int-focus-exit-input';
  reasonInput.placeholder = 'Short reason (e.g. urgent call, finished task)';
  reasonInput.setAttribute('aria-label', 'Reason for ending focus early');
  exitPanel.appendChild(reasonInput);

  const errorEl = document.createElement('p');
  errorEl.className = 'int-focus-exit-error';
  errorEl.hidden = true;
  exitPanel.appendChild(errorEl);

  const confirmBtn = document.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className = 'int-outline-btn';
  confirmBtn.disabled = true;
  const waitSecDefault = typeof FOCUS_EARLY_EXIT_WAIT_SECONDS === 'number' ? FOCUS_EARLY_EXIT_WAIT_SECONDS : 10;
  confirmBtn.textContent = `Wait ${waitSecDefault}s\u2026`;
  exitPanel.appendChild(confirmBtn);

  card.appendChild(exitPanel);
  container.appendChild(card);
  container.hidden = false;

  let exitReadyAt = 0;
  let submitting = false;
  let finished = false;

  function updateEarlyExitButton() {
    if (submitting) {
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Ending focus\u2026';
      return;
    }
    const remSec = exitReadyAt ? Math.max(0, Math.ceil((exitReadyAt - Date.now()) / 1000)) : waitSecDefault;
    if (remSec > 0) {
      confirmBtn.disabled = true;
      confirmBtn.textContent = `Wait ${remSec}s\u2026`;
      return;
    }
    const hasReason = reasonInput.value.trim().length >= 3;
    confirmBtn.disabled = !hasReason;
    confirmBtn.textContent = 'End focus session';
  }

  reasonInput.addEventListener('input', () => {
    errorEl.hidden = true;
    updateEarlyExitButton();
  });

  exitToggle.addEventListener('click', async () => {
    if (!exitPanel.hidden) return;
    exitPanel.hidden = false;
    exitReadyAt = Date.now() + waitSecDefault * 1000;
    updateEarlyExitButton();
    if (typeof onRequestEarlyExit === 'function') {
      try {
        const res = await onRequestEarlyExit();
        if (res && Number.isFinite(Number(res.readyAt))) {
          exitReadyAt = Number(res.readyAt);
          updateEarlyExitButton();
        }
      } catch (e) {}
    }
    try { reasonInput.focus(); } catch (e) {}
  });

  confirmBtn.addEventListener('click', async () => {
    if (submitting) return;
    const reason = reasonInput.value.trim();
    if (reason.length < 3) {
      errorEl.textContent = 'Write a short reason first.';
      errorEl.hidden = false;
      return;
    }
    submitting = true;
    errorEl.hidden = true;
    updateEarlyExitButton();
    try {
      const res = typeof onStopEarly === 'function' ? await onStopEarly(reason) : { ok: true };
      if (!res || res.error) {
        submitting = false;
        errorEl.textContent = (res && res.error) || 'Could not end focus right now.';
        errorEl.hidden = false;
        updateEarlyExitButton();
        return;
      }
      teardown();
      if (typeof onFocusEnded === 'function') onFocusEnded();
    } catch (e) {
      submitting = false;
      errorEl.textContent = 'Could not reach Intention to end focus.';
      errorEl.hidden = false;
      updateEarlyExitButton();
    }
  });

  function tick() {
    if (finished) return;
    const remaining = Math.max(0, Number(focusSession && focusSession.endsAt) - Date.now());
    const text = typeof formatFocusCountdown === 'function'
      ? formatFocusCountdown(remaining)
      : `${Math.ceil(remaining / 60000)}m`;
    timerEl.textContent = `${text} left`;
    if (!exitPanel.hidden) updateEarlyExitButton();
    if (remaining <= 0) {
      teardown();
      if (typeof onFocusEnded === 'function') onFocusEnded();
    }
  }

  tick();
  const intervalId = setInterval(tick, 1000);

  function teardown() {
    if (finished) return;
    finished = true;
    clearInterval(intervalId);
  }
  return teardown;
}
