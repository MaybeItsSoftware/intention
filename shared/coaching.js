const INT_LOG = '[Intention]';

// coaching.html has to be web-accessible (it is where a blocked site is
// redirected to), and that also means any page can put it in an iframe. A
// framed gate is a clickjacking surface: an invisible "Close tab" or opens
// button under someone else's cursor spends a pass or closes a tab they never
// meant to, and the duplicate check below would focus other tabs on a
// stranger's behalf. A real gate is always a whole tab — the extensions
// redirect the tab itself, and the Android/iOS apps load this page top-level in
// their own WebView, where window.top is the page — so a framed copy has no
// legitimate use. Blank it and stop: throwing ends this script before a single
// message is sent to the background. Comparing window.top is allowed across
// origins; only reading its properties is not.
if (window.top !== window.self) {
  document.documentElement.innerHTML = '';
  throw new Error('Intention: the gate will not run inside a frame.');
}

console.log(INT_LOG, 'coaching.js loaded');

// Parse domain from query parameter. On Android, the coaching overlay is also
// used for blocked apps: `domain` carries the package name, app=1 marks it,
// and `label` carries the human-readable app name.
const urlParams = new URLSearchParams(window.location.search);
const domain = urlParams.get('domain') || window.location.hostname;
const isApp = urlParams.get('app') === '1';
const appLabel = urlParams.get('label') || '';
// Android only: the browser package that opened the blocked site, so a
// website grant can return to that browser instead of navigating our WebView.
const browserPackage = urlParams.get('browserPackage') || '';
// The extensions run their check-in inside the page (content.js); the native
// ports have no content script, so the platform relaunches this page with
// mode=checkin when a granted session runs out.
const mode = urlParams.get('mode') === 'checkin' ? 'checkin' : 'gate';
// What Android's accessibility service read off the app or page this gate is
// covering (ScreenReader.kt), as JSON. Sent along with each coach message;
// the background uses it only if the user has allowed it (coachReadsScreen).
const screenContext = (() => {
  try {
    const raw = urlParams.get('screen');
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (e) {
    return null;
  }
})();
const screenTitle = screenContext && typeof screenContext.title === 'string'
  ? screenContext.title.slice(0, 200) : '';
// The check-in asks whether the pass worked before offering more; these hold
// the answer and the reason the pass was opened for, which it quotes.
let checkinAnswered = false;
let lastPassReason = '';
let screenConsent = 'off';
// The pinned pass they wandered off, if that is why this gate is up.
let driftedScope = null;
// On iOS the coach grants a pass across all shielded apps (the Screen Time
// selection is opaque), so there is no per-app label — use a generic name.
const displayName = isApp ? (appLabel || 'a blocked app') : domain;

// Safari doesn't populate `sender.tab` for extension pages the way Chrome
// does, so from the background's point of view this gate belongs to no tab:
// the pass it grants is filed under a different key than the one the site's
// content script reads (so the site re-gates the instant it's granted), no
// per-tab allow rule is registered, and "Close tab" closes nothing. Resolve
// our own tab id up front and send it with anything the background keys by
// tab — a real `sender.tab` still wins over it there.
let selfTabId = null;
const selfTabReady = new Promise((resolve) => {
  try {
    if (!chrome.tabs || !chrome.tabs.getCurrent) {
      resolve();
      return;
    }
    chrome.tabs.getCurrent((tab) => {
      if (!chrome.runtime.lastError && tab && typeof tab.id === 'number') selfTabId = tab.id;
      resolve();
    });
  } catch (e) {
    resolve();
  }
});

async function sendTabMessage(message, timeoutMs) {
  await selfTabReady;
  return sendChatMessage(withTabId(message), timeoutMs);
}

function withTabId(message) {
  return selfTabId == null ? message : { ...message, tabId: selfTabId };
}

// Fire-and-forget counterpart to sendTabMessage, for the messages sent on the
// way out of this page: waiting on a reply that may never come would only
// delay the close.
function postTabMessage(message) {
  try {
    const sent = chrome.runtime.sendMessage(withTabId(message));
    if (sent && typeof sent.catch === 'function') sent.catch(() => {});
  } catch (e) {}
}

// The deep link this gate stood in front of, once the background has told us
// what it was — see `getIntendedUrl`.
let intendedUrl = '';

// Check for duplicate coaching tab for same domain. The verdict is stored so
// renderCoachUI can wait for it before opening the conversation — an opener
// fired into a tab that is about to close itself would burn a request for
// nothing. Resolves true when this tab is the duplicate (window.close()
// already called); a hung check falls through as false via the timeout.
// A gate put over a tab that was already open (`kept`) is never the duplicate:
// closing it would close the user's own tab.
const dupCheckPromise = urlParams.get('kept') === '1' ? Promise.resolve(false) : sendTabMessage({ action: 'checkDuplicateCoaching', domain }, 10000)
  .then((resp) => {
    if (resp?.duplicate) {
      window.close();
      return true;
    }
    return false;
  })
  .catch(() => false);

const intendedUrlReady = isApp
  ? Promise.resolve()
  : sendTabMessage({ action: 'getIntendedUrl', domain }, 10000)
      .then((resp) => {
        if (resp?.url) intendedUrl = resp.url;
      })
      .catch(() => {});

const messagesEl = document.getElementById('int-messages');
const inputEl = document.getElementById('int-input');
const sendBtn = document.getElementById('int-send');
const closeBtn = document.getElementById('int-close');
const bottomBar = document.getElementById('int-bottom-bar');

// In check-in mode the session is already over, so the button ends it rather
// than declining anything. Otherwise: on Android, declining a website doesn't
// close the tab (no public API can target a specific tab in another app) — it
// opens a blank tab in front of it instead, leaving the original open, so
// "Close tab" would be inaccurate there.
closeBtn.textContent = mode === 'checkin'
  ? "I'm done"
  : (isApp ? 'Close app' : (window.intentionApps ? 'Not now' : 'Close tab'));
closeBtn.classList.add('int-block');

// Pressing Send must not take the keyboard away. Left to itself the press moves
// focus to the button, the keyboard drops, the page grows back underneath the
// finger and the bar jumps — so the next tap (the follow-up, or Close) lands
// on whatever slid under it. Keeping focus in the field keeps the layout still
// and the keyboard up for the reply that usually comes next. mousedown, not
// pointerdown: moving focus is mousedown's default action, and a tap still
// synthesises one.
sendBtn.addEventListener('mousedown', (e) => {
  if (document.activeElement === inputEl) e.preventDefault();
});

// Keep .int-column's bottom padding in sync with the bar's real rendered
// height (font swap, text wrap, and safe-area insets can all change it).
function updateBarHeightVar() {
  document.documentElement.style.setProperty('--int-bar-height', `${bottomBar.offsetHeight}px`);
}
if (window.ResizeObserver) {
  new ResizeObserver(updateBarHeightVar).observe(bottomBar);
} else {
  window.addEventListener('resize', updateBarHeightVar);
}
updateBarHeightVar();

// Keyboard avoidance: reposition the fixed bottom bar above the on-screen
// keyboard using the visualViewport API. No-op fallback: if unavailable,
// the bar simply stays at its CSS-default bottom: 0.
function updateBottomBarOffset() {
  const vv = window.visualViewport;
  if (!vv) return;
  bottomBar.style.bottom = `${Math.max(0, window.innerHeight - vv.height - vv.offsetTop)}px`;
}
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', updateBottomBarOffset);
  window.visualViewport.addEventListener('scroll', updateBottomBarOffset);
  updateBottomBarOffset();
}

// No AI access on this device: swap the conversation for the purchase flow.
// The block itself doesn't lift — this page is still standing in front of the
// site or app — there's just no coach to make a case to until it's sorted.
async function showPaywall() {
  const paywallEl = document.getElementById('int-paywall');
  // Same reason as the composer below: these carry their own `display`, so
  // `hidden` would be ignored.
  document.getElementById('int-messages').style.display = 'none';
  document.getElementById('int-stats-row').style.display = 'none';
  document.getElementById('int-heading').textContent = 'Coaching Credit';
  // The composer goes (there's nobody to talk to), but the close button stays:
  // inside the app's WebView it is the only way off this page. `hidden` alone
  // wouldn't do it — .int-composer's own `display: flex` outranks it.
  const composer = document.querySelector('.int-composer');
  if (composer) composer.style.display = 'none';
  paywallEl.hidden = false;
  updateBarHeightVar();

  const config = await new Promise(resolve => {
    chrome.runtime.sendMessage({ action: 'getConfig' }, resolve);
  });

  const persist = (entitlement) => new Promise(resolve => {
    chrome.runtime.sendMessage({ action: 'saveEntitlement', entitlement }, resolve);
  });

  // The merge counterpart of `persist`, for the failure path below.
  const patch = (entitlement) => new Promise(resolve => {
    chrome.runtime.sendMessage({ action: 'mergeEntitlement', entitlement }, resolve);
  });

  const afterUnlock = async (entitlement) => {
    await persist(entitlement);
    // Back to a working gate: reload so the coach opens with a clean history.
    window.location.reload();
  };

  // By the time the store answers 'purchased' the money is taken and the
  // native side has already credited and consumed the purchase, so the receipt
  // in hand is the only proof left. These used to call verifyPurchase bare: a
  // backend that was down or slow threw, nothing was saved, and a paying user
  // stayed locked out until the 24-hour recovery check happened to find the
  // balance. Now a failed verify keeps the receipt as pending — merged over
  // whatever is stored, the same as options-access.js's verifyAndStore — and
  // the next access check in Settings retries it.
  const verifyAndUnlock = async (result) => {
    const platform = result.platform || (window.intentionApps ? 'google' : 'apple');
    let entitlement;
    try {
      entitlement = await verifyPurchase({ platform, receipt: result.receipt, backendUrl: config?.backendUrl });
    } catch (e) {
      await patch(pendingReceiptPatch(platform, result.receipt, e));
      throw new Error(PENDING_VERIFICATION_MESSAGE);
    }
    await afterUnlock(entitlement);
  };

  await renderPaywall(paywallEl, {
    entitlement: config?.entitlement || null,
    compact: true,
    onPurchase: async (productId) => {
      const result = await purchaseProduct(productId);
      if (!result || result.status === 'cancelled') return;
      // Ask-to-Buy and Play's slow payment methods answer 'pending': nothing
      // has failed, it is waiting on someone else. Reporting that as "didn't
      // complete" sent people back to buy it a second time.
      if (result.status === 'pending') {
        throw new Error('Your purchase is pending approval. It will unlock automatically once approved.');
      }
      if (result.status !== 'purchased') throw new Error(result.error || "The purchase didn't complete.");
      await verifyAndUnlock(result);
    },
    onRestore: async () => {
      const result = await restorePurchases();
      if (!result || !result.receipt) throw new Error(result?.error || 'No pending purchase found.');
      await verifyAndUnlock(result);
    }
    // Deliberately no onRedeemStoreCode here. This paywall is always compact
    // (see above), and renderPaywall only offers the store's redemption sheet
    // on the full-size one — a blocked page is the worst possible moment to
    // send someone off to the App Store to fetch a code, the same reason the
    // key field is withheld here. Settings -> AI access is where that route
    // lives; passing a handler in would be dead code.
  });
}

// The intention decides what this page offers; the coach is one of the
// answers, not the default. See renderIntentionUI.
init();

async function init() {
  if (await passThroughIfGranted()) return;

  let intention = null;
  let focusBlocked = false;
  let focusSession = null;
  try {
    const resp = await sendChatMessage({ action: 'getBlockInfo', domain, isApp });
    intention = resp?.intention || null;
    if (resp?.lastPass?.reason) lastPassReason = resp.lastPass.reason;
    if (resp?.screenConsent) screenConsent = resp.screenConsent;
    if (resp?.focusBlocked && resp?.focusSession) {
      focusBlocked = true;
      focusSession = resp.focusSession;
    }
  } catch (e) {
    intention = null;
  }

  // Layer 0 Focus Mode: short-circuit locally without starting a coach chat or
  // spending credit.
  if (focusBlocked && focusSession) {
    renderFocusBlockedPage(focusSession);
    return;
  }

  // No answer at all: the worker is unreachable, and the safe reading is an
  // intention with nothing left in it — which offers the coach, and the coach
  // path already knows how to report an unreachable background.
  renderIntentionUI(intention || { opens: 0, minutesEach: 10, opensUsed: 0 });
  maybeAutoJudgeYouTube();
}

function renderFocusBlockedPage(focusSession) {
  const focusEl = document.getElementById('int-focus');
  const heading = document.getElementById('int-heading');
  const panel = document.getElementById('int-intention');
  const composer = document.querySelector('.int-composer');
  if (heading) heading.textContent = 'Focus running';
  if (panel) panel.hidden = true;
  if (composer) composer.style.display = 'none';
  document.getElementById('int-messages').style.display = 'none';
  document.getElementById('int-stats-row').style.display = 'none';
  updateBarHeightVar();
  if (!focusEl || typeof renderFocusGateView !== 'function') return;
  renderFocusGateView(focusEl, focusSession, {
    targetLabel: displayName,
    closeLabel: isApp ? 'Close app' : (window.intentionApps ? 'Not now' : 'Back to work'),
    onWalkAway: () => {
      if (isApp && window.intentionApps && typeof window.intentionApps.goHome === 'function') {
        window.intentionApps.goHome();
        return;
      }
      postTabMessage({ action: 'closeCurrentTab' });
      window.close();
    },
    onRequestEarlyExit: () => sendTabMessage({ action: 'requestFocusEarlyExit' }, 5000).catch(() => null),
    onStopEarly: (reason) => sendTabMessage({ action: 'stopFocusSession', reason }, 5000),
    onFocusEnded: async () => {
      await intendedUrlReady;
      if (!isApp && intendedUrl) {
        window.location.href = intendedUrl;
      } else {
        window.location.reload();
      }
    }
  });
}

async function maybeAutoJudgeYouTube() {
  if (isApp || mode !== 'gate') return;
  const host = String(domain || '').toLowerCase();
  if (!(host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be')) return;
  const judgeEl = document.getElementById('int-judge');
  if (!judgeEl || typeof renderVideoJudgeCard !== 'function') return;
  await intendedUrlReady;
  if (!intendedUrl || /\/shorts(?:\/|$)/i.test(intendedUrl)) return;
  if (!/(?:youtube\.com\/(?:watch\?.*v=|live\/)|youtu\.be\/)/i.test(intendedUrl)) return;
  renderVideoJudgeCard(judgeEl, { status: 'checking' });
  let verdict = null;
  try {
    verdict = await sendTabMessage({ action: 'judgeYouTubeVideo', domain, url: intendedUrl }, 15000);
  } catch (e) {
    verdict = null;
  }
  if (verdict && verdict.balanceCredits !== undefined) {
    renderCreditNote(verdict.lowCredit, verdict.balanceCredits, 'hosted');
  }
  renderVideoJudgeCard(judgeEl, verdict, {
    onStartStudyPass: async (v, btn) => {
      if (!v || !v.pageScope || !v.pageScope.key) return;
      if (btn) btn.disabled = true;
      let resp = null;
      try {
        resp = await sendTabMessage({ action: 'claimStudyPass', domain, scopeKey: v.pageScope.key }, 10000);
      } catch (e) {
        resp = null;
      }
      if (resp && resp.grantedSession) {
        followGrantedSession(resp.grantedSession, 300);
        return;
      }
      if (btn) btn.disabled = false;
    },
    onAskCoach: () => {
      const panel = document.getElementById('int-intention');
      const heading = document.getElementById('int-heading');
      const composer = document.querySelector('.int-composer');
      if (panel) panel.hidden = true;
      if (heading) heading.textContent = 'Why are you here?';
      if (composer) composer.style.display = '';
      document.getElementById('int-stats-row').style.display = '';
      renderCoachUI();
    }
  });
}

// A gate that opens on a domain the user already holds a pass for has nothing
// to ask. The domain's redirect rule is dropped for the life of a pass, so
// this only happens on a race (the pass was granted seconds ago) or after the
// background was suspended and restarted — but when it does happen the user is
// stuck arguing for time they already have, and every fresh grant re-arms the
// same trap. Send them through instead. The marker keeps it to one automatic
// hop per pass, so a redirect rule that somehow outlives the grant can't
// ping-pong the tab.
async function passThroughIfGranted() {
  if (isApp || mode === 'checkin') return false;
  // The destination is needed BEFORE the question is asked now, not just after
  // it is answered: a page-scoped pass only passes them through to the page it
  // was granted for, so the background has to be told where they were going.
  await intendedUrlReady;
  let session = null;
  let covers = true;
  try {
    const resp = await sendTabMessage({ action: 'getSession', domain, url: intendedUrl }, 10000);
    session = resp?.session || null;
    covers = resp?.covers !== false;
  } catch (e) {
    return false;
  }
  if (!session) return false;
  // A live pass for a DIFFERENT page is not a reason to skip the gate — it is
  // the reason the gate is there. Hopping anyway would take someone who
  // clicked through to a second page and silently put them back on the first,
  // which is a worse answer than the coach they were expecting. Also covers
  // the case where the address they were heading for was never recorded: with
  // nowhere to check the scope against, the gate is the safe answer.
  if (!covers) {
    // Android: the pass is pinned (one account, one video) and they wandered
    // off it. Offer the way back alongside the gate.
    if (session.scope && session.scope.url && window.intentionApps && browserPackage) driftedScope = session.scope;
    return false;
  }

  const marker = `intention:passed:${domain}:${session.startTime}`;
  try {
    if (sessionStorage.getItem(marker)) return false;
    sessionStorage.setItem(marker, '1');
  } catch (e) {
    // No session storage (private browsing): the hop is still worth making.
  }
  // Same rule as followGrantedSession: a scoped pass only covers one page, so
  // that page is where the hop has to land.
  window.location.href = session.scope?.url || intendedUrl || `https://${domain}`;
  return true;
}

// "Yes, done" at a check-in: the pass is over and they say it did its job.
function finishOnTime() {
  postTabMessage({ action: 'endSession', domain, reason: 'fulfilled' });
  showWalkAwayMoment(() => {
    postTabMessage({ action: 'closeCurrentTab' });
    if (isApp && !window.intentionApps) {
      window.location.href = 'options.html';
      return;
    }
    window.close();
  }, domainStats, ON_TIME_LINE);
}

async function renderCoachUI() {
  conversation.wireComposer();
  inputEl.focus();

  // Bail if this tab is the duplicate — window.close() is already on its way.
  if (await dupCheckPromise) return;

  // The first time there is something on screen to read, ask before the coach
  // reads it — the answer is kept (Settings has the switch), so this is asked
  // once per install, never per visit.
  if (screenContext && screenConsent === 'unasked') {
    await askScreenConsent();
  }

  // Every visit opens on an empty chat and the coach speaks first. The day's
  // earlier conversation is still in the transcript the background sends the
  // model (keyed per target and day, see transcriptKeyFor), so the coach
  // remembers it; it just isn't replayed on screen, where a reopened gate
  // read as one conversation that never reset.
  conversation.attemptOpen();
}

function askScreenConsent() {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'int-consent';
    const label = document.createElement('p');
    label.className = 'int-checkin-label';
    label.textContent = 'Before you talk';
    const text = document.createElement('p');
    text.className = 'int-consent-text';
    text.textContent = 'Let the coach see what was on screen? It reads the title and visible text of ' +
      (isApp ? (appLabel || 'the app') : domain) +
      ' as this opened (a video name, a post), never what you type, and sends it with your messages. You can change this in Settings.';
    const row = document.createElement('div');
    row.className = 'int-choice-row';
    const answer = (on) => {
      screenConsent = on ? 'on' : 'off';
      postTabMessage({ action: 'saveSettings', config: { coachReadsScreen: on } });
      wrap.remove();
      resolve();
    };
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'int-solid-btn';
    yes.textContent = 'Yes, let it see';
    yes.addEventListener('click', () => answer(true));
    const no = document.createElement('button');
    no.type = 'button';
    no.className = 'int-outline-btn';
    no.textContent = 'No';
    no.addEventListener('click', () => answer(false));
    row.append(yes, no);
    wrap.append(label, text, row);
    messagesEl.parentNode.insertBefore(wrap, messagesEl);
  });
}

// The gate, before any conversation. Three states, decided by the intention:
// opens left (one tap, free), spent with a coach to ask (offered, never
// started unasked — it spends credit), and spent with no credit (the paywall,
// because the coach is the only way past).
const intentionVisitDraft = { reason: '', minutes: null };
function renderIntentionUI(intention) {
  const panel = document.getElementById('int-intention');
  const heading = document.getElementById('int-heading');
  const countEl = document.getElementById('int-intention-count');
  const dotsEl = document.getElementById('int-intention-dots');
  const ledeEl = document.getElementById('int-intention-lede');
  const actionsEl = document.getElementById('int-intention-actions');
  const composer = document.querySelector('.int-composer');
  if (composer) composer.style.display = 'none';
  document.getElementById('int-stats-row').style.display = 'none';

  const { opens, minutesEach } = intention;
  const isDailyTime = intention.mode === 'dailyTime';
  const used = Math.min(opens, Math.max(0, Number(intention.opensUsed) || 0));
  const left = isDailyTime
    ? Math.max(0, Math.min(Number(intention.minutesLeft) || 0,
      intention.visitMinutesMax == null ? Infinity : Number(intention.visitMinutesMax) || 0))
    : Math.max(0, opens - used);

  renderTargetHeading(heading, {
    domain,
    label: mode === 'checkin' ? `Time's up on ${displayName}` : displayName,
    loadAppIcon: isApp && window.intentionApps?.getInstalledApps
      ? (packageName, done) => window.intentionApps.getInstalledApps(apps => {
          done((apps || []).find(app => app.packageName === packageName)?.icon);
        })
      : null,
  });
  panel.hidden = false;
  dotsEl.textContent = '';
  for (let i = 0; i < opens; i++) {
    const dot = document.createElement('span');
    dot.className = i < used ? 'int-dot int-dot-used' : 'int-dot';
    dotsEl.appendChild(dot);
  }
  actionsEl.textContent = '';
  const button = (label, className, onClick) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = className;
    el.textContent = label;
    el.addEventListener('click', onClick);
    actionsEl.appendChild(el);
    return el;
  };

  if (driftedScope && mode !== 'checkin') {
    const back = button(`Back to ${driftedScope.label || 'your page'}`, 'int-solid-btn', () => {
      window.intentionApps.openUrlInBrowser(browserPackage, driftedScope.url);
    });
    back.title = 'Your pass is still running there.';
    const note = document.createElement('p');
    note.className = 'int-visit-note';
    note.textContent = `Your pass is for ${driftedScope.label || 'one page'} only. Anything else on ${domain} needs its own time.`;
    actionsEl.appendChild(note);
  }

  // Check-in: ask whether it worked before offering anything. The bottom bar's
  // "I'm done" stays as it was; this is the question in the page's own voice.
  if (mode === 'checkin' && !checkinAnswered) {
    countEl.textContent = '';
    ledeEl.textContent = '';
    renderCheckinQuestion(actionsEl, {
      reason: lastPassReason,
      onDone: finishOnTime,
      onMore: () => {
        checkinAnswered = true;
        renderIntentionUI(intention);
      },
    });
    return;
  }

  const pause = mode === 'checkin' ? 0 : intention.gatePauseSeconds;
  const ownLine = mode === 'checkin' ? '' : fillGateLine(intention.gateLine, intention);
  const longerAvailable = !!(intention.longerAllowance && intention.longerAllowance.available);
  if (left > 0 || longerAvailable) {
    countEl.textContent = left <= 0 && longerAvailable
      ? `Longer allowance available \u00b7 up to ${intention.longerAllowance.minutes} min`
      : isDailyTime
        ? `${left} of ${intention.dailyMinutes} minutes left today`
        : mode === 'checkin'
          ? `${left} of ${opens} ${opens === 1 ? 'open' : 'opens'} left today \u00b7 ${minutesEach} min`
          : `Open ${used + 1} of ${opens} today \u00b7 ${minutesEach} min`;
    ledeEl.textContent = mode === 'checkin'
      ? isDailyTime ? "Done, or use some of today's remaining time?" : 'Done, or another open?'
      : ownLine || 'You set this intention yourself. Is this one of those times?';
    let take;
    const paintTake = (state) => {
      if (!take || gatePauseLeft(pause) > 0) return;
      take.disabled = !state.valid;
      take.textContent = intentionTakeLabel(intention, mode, state.minutes);
    };
    const form = createIntentionVisitForm(actionsEl, intention, intentionVisitDraft, paintTake);
    // The bottom bar's Leave is the weighted button on this page; taking the
    // time is the quieter one, as it is on the browser gate.
    take = button(intentionTakeLabel(intention, mode, form.read().minutes), 'int-outline-btn', async () => {
      const visit = form.read();
      if (!visit.valid) return;
      take.disabled = true;
      let resp;
      try {
        resp = await sendTabMessage({ action: 'intentionGrant', domain, isApp, appLabel: isApp ? appLabel : undefined, reason: visit.reason, minutes: visit.minutes, useLongerAllowance: !!visit.useLongerAllowance, startedOn: screenTitle || undefined });
      } catch (e) {
        resp = null;
      }
      if (resp && resp.grantedSession) {
        followGrantedSession(resp.grantedSession, 300);
        return;
      }
      if (resp && resp.intention) {
        renderIntentionUI(resp.intention);
        return;
      }
      take.disabled = !form.read().valid;
      ledeEl.textContent = "Couldn't open a pass. Please try again.";
    });
    holdForGatePause(take, pause, () => paintTake(form.read()));
    return;
  }

  // The bottom bar's Leave is the only thing to do here.
  if (intention.noPasses) {
    countEl.textContent = 'Never opens';
    ledeEl.textContent = ownLine || 'You set this site to stay closed.';
    return;
  }

  countEl.textContent = isDailyTime
    ? intention.visitMinutesMax === 0 && intention.minutesLeft > 0
      ? 'No time left for a visit today'
      : `All ${intention.dailyMinutes} minutes used today`
    : opens === 0
    ? 'Blocked \u00b7 no opens'
    : `All ${opens} ${opens === 1 ? 'open' : 'opens'} used today`;

  chrome.runtime.sendMessage({ action: 'getAccess' }, (access) => {
    if (chrome.runtime.lastError) access = null;
    if (access && access.route === 'locked') {
      ledeEl.textContent = isDailyTime
        ? "Today's time is used. More time means talking to the coach, which needs coaching credit."
        : opens === 0
        ? 'You chose not to open this at all. Getting past that means talking to the coach, which needs coaching credit.'
        : "That was today's intention. More time today means talking to the coach, which needs coaching credit.";
      button('Top up', 'int-solid-btn', () => {
        panel.hidden = true;
        showPaywall();
      });
      return;
    }
    ledeEl.textContent = ownLine ? ownLine : isDailyTime
      ? "Today's time is used. If something genuinely needs more, you can make your case to the coach."
      : opens === 0
      ? 'You chose not to open this at all. If something genuinely needs it, you can make your case to the coach.'
      : "That was today's intention. If something genuinely needs more, you can make your case to the coach.";
    const ask = button('Ask the coach', 'int-solid-btn', () => {
      panel.hidden = true;
      heading.textContent = mode === 'checkin' ? "Time's up." : 'Why are you here?';
      if (composer) composer.style.display = '';
      document.getElementById('int-stats-row').style.display = '';
      renderCoachUI();
    });
    holdForGatePause(ask, pause, () => {
      ask.disabled = false;
      ask.textContent = 'Ask the coach';
    });
  });
}

// Today's stats for this domain, kept for showWalkAwayMoment below: the
// walk-away line must render instantly, so it reads what was already fetched
// at load rather than asking anything at close time.
let domainStats = null;

loadStatsRow(domain, (stats) => { domainStats = stats; });

// The last seven days on this target, drawn on the gate under its actions.
// An app gate on Android can read the device's own record of foreground time,
// so it hands that in as the source; everything else (sites, iOS, where the
// Screen Time report cannot be read as data per app) gets Intention's own
// tracking from gate-ui.js's fallback.
loadUsageHistory(domain, isApp && window.intentionApps && window.intentionApps.getAppUsageHistory
  ? {
      read: (days, done) => window.intentionApps.getAppUsageHistory(domain, days, done),
      requestAccess: () => window.intentionApps.requestUsageAccess()
    }
  : null);

// The hardcoded greetings the gate used to open with, kept as the offline
// fallback: if the LLM opener can't be fetched, this line still stands the
// gate up.
const OPENER_FALLBACK = mode === 'checkin'
  ? `Time check. Your time on ${displayName} is up. Did you get what you came for?`
  : `Hey. I see you've opened ${displayName}. What's going on? What are you hoping to get out of it?`;

// The loop itself is gate-ui.js's, shared with content.js. What is
// host-specific is here: the transport — this gate is an extension page, so
// every message carries the tab id resolved at the top of this file, and an
// app gate has a package name and a label rather than a page to describe —
// and what a locked account or a granted pass means when the gate is the
// whole screen rather than an overlay on the thing being gated.
const conversation = createGateConversation({
  messages: messagesEl,
  input: inputEl,
  sendButton: sendBtn,
  openerFallback: OPENER_FALLBACK,
  sendChat: (userMessage) => sendTabMessage({
    action: 'chat',
    mode,
    domain,
    isApp,
    appLabel: isApp ? appLabel : undefined,
    ...(screenContext ? { screenContext } : {}),
    // Absent rather than empty when opening the conversation: the background
    // reads the missing key as "no user turn yet" and records its own marker
    // turn instead.
    ...(userMessage ? { userMessage } : {})
  }),
  onLocked: showPaywall,
  onGranted: followGrantedSession,
  onOpenSettings: () => openOptionsSection('settings')
});

// Shared by the coach chat flow and the free intention pass button: once a
// session is granted, get the user through to what they asked for. The pause
// is just long enough to register the grant line — the reveal above has
// already finished, so anything longer is dead air.
function followGrantedSession(grantedSession, delayMs = 600) {
  setTimeout(() => {
    if (isApp && window.intentionApps) {
      // Android: launch the granted app; the native bridge closes this overlay.
      window.intentionApps.launchApp(domain);
    } else if (isApp && window.intentionScreenTime) {
      // iOS: lift the Screen Time shields for the granted window.
      window.intentionScreenTime.grantPass(grantedSession.intervalMinutes, (res) => {
        // Screen Time refused the schedule that ends the pass, so nothing was
        // lifted. End the worker's pass as well, which gives its time back.
        if (res && res.ok === false) postTabMessage({ action: 'endSession', domain, reason: 'fulfilled' });
        window.location.href = 'options.html';
      });
    } else if (!isApp && window.intentionApps && browserPackage) {
      // Android website: bring the real browser (which still holds the
      // blocked tab) back to the foreground and close this overlay — on the
      // page the coach pinned the pass to, when it did (open_page).
      const pinned = grantedSession?.scope?.url || '';
      if (pinned && window.intentionApps.openUrlInBrowser) {
        window.intentionApps.openUrlInBrowser(browserPackage, pinned);
      } else {
        window.intentionApps.launchApp(browserPackage);
      }
    } else {
      // Chrome/Firefox/Safari: coaching.html IS the blocked tab, so redirect it
      // — back to whatever was asked for, if the background still knows it.
      //
      // A page-scoped pass names its own destination and that one wins: it is
      // the exact address the pass was granted for, canonicalised, and it is
      // the only address the narrowed allow rule will let past the domain's
      // redirect. Sending them to the recorded intended URL instead would work
      // most of the time and, whenever the two differ by so much as a
      // fragment, land them straight back on the gate they just talked
      // through.
      window.location.href = grantedSession?.scope?.url || intendedUrl || `https://${domain}`;
    }
  }, delayMs);
}

// Native ports have no background page (chrome.tabs doesn't exist), except
// Android, which intercepts the "openOptions" message before it ever gets
// there — see WebAppInterface.sendMessage. iOS has neither, so it has to
// navigate its own WebView directly, same as the "Close tab" button already
// does when window.close() is a no-op there.
function openOptionsSection(section) {
  if (isApp && !window.intentionApps) {
    window.location.href = `options.html?section=${encodeURIComponent(section)}`;
    return;
  }
  chrome.runtime.sendMessage({ action: 'openOptions', section });
}

// A double-click can get both clicks past the awaits below before the
// walk-away overlay exists to swallow the second one — which would record
// two walk-aways for a single exit.
let closingGate = false;
closeBtn.addEventListener('click', async () => {
  if (closingGate) return;
  closingGate = true;
  // End session and close the current tab (extensions) or hand off to the
  // native bridge, which opens a blank tab over the blocked one and dismisses
  // this overlay (Android — see closeBtn.textContent above). `domain` is what
  // keys the session on the native ports, which have no tab id to key on.
  // Only the local tab-id lookup is waited on — window.close() below would
  // otherwise tear the page down before either message was posted.
  await selfTabReady;

  const leave = () => {
    postTabMessage({ action: 'closeCurrentTab' });
    if (isApp && !window.intentionApps) {
      // iOS app WebView: window.close() is a no-op — go back to settings.
      window.location.href = 'options.html';
      return;
    }
    window.close();
  };

  if (mode === 'checkin') {
    postTabMessage({ action: 'endSession', domain, reason: 'fulfilled' });
    leave();
    return;
  }

  // Gate mode (intention or coach — same button): closing without taking time
  // is a walk-away, the exact habit this tool exists to build. Record it
  // immediately — 'walked_away' doesn't close the tab on the background side,
  // so the moment below owns the close timing.
  postTabMessage({ action: 'endSession', domain, reason: 'walked_away' });
  // iOS: a walk-away retires any pass the worker still holds for the apps, so
  // Screen Time has to put the shields back with it — otherwise the worker
  // says the pass is over while the apps stay open until it would have ended.
  if (isApp && window.intentionScreenTime && window.intentionScreenTime.endPass) {
    window.intentionScreenTime.endPass(() => {});
  }
  showWalkAwayMoment(leave, domainStats);
});
