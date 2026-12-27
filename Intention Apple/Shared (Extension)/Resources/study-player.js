// Watch with Intention — clean in-app YouTube player (Android Share Target).
//
// Evaluates a shared YouTube link through the exact same Layer 0 / Layer 1 /
// Layer 2 / Layer 3 rules as the web extension (Focus Mode, schedules, Planned
// Events, Trusted Channels & Verified Playlists, automatic study video judging,
// daily intention, and AI coach), then plays approved videos inside a
// distraction-free youtube-nocookie.com embed that ends immediately when the
// video finishes or the pass expires.

const SP_TRUSTED_YT_ORIGINS = new Set([
  'https://www.youtube-nocookie.com',
  'https://www.youtube.com'
]);

const SP_EMBED_ERROR_CODES = new Set([100, 101, 150, 152, 153]);
const SP_AUTO_CLOSE_MS = 2500;

function parseStudyPlayerParams(search, nativePayload) {
  const params = new URLSearchParams(search || '');
  let url = (params.get('url') || '').trim();
  let startSeconds = Math.max(0, Math.floor(Number(params.get('start')) || 0));
  if (nativePayload && typeof nativePayload === 'object') {
    const parsed = nativePayload.parsed && typeof nativePayload.parsed === 'object' ? nativePayload.parsed : null;
    if (!url && parsed && typeof parsed.canonicalUrl === 'string') {
      url = parsed.canonicalUrl.trim();
    }
    if (!startSeconds && parsed && Number.isFinite(Number(parsed.startSeconds))) {
      startSeconds = Math.max(0, Math.floor(Number(parsed.startSeconds)));
    }
  }
  return { url, startSeconds };
}

function buildYouTubeEmbedUrl(videoId, origin, startSeconds = 0) {
  const id = typeof videoId === 'string' ? videoId.trim() : '';
  if (!/^[A-Za-z0-9_-]{3,32}$/.test(id)) return '';
  const query = new URLSearchParams({
    enablejsapi: '1',
    rel: '0',
    modestbranding: '1',
    playsinline: '1',
    iv_load_policy: '3',
    fs: '1',
    autoplay: '1'
  });
  if (typeof origin === 'string' && /^https:\/\/[^/\s]+$/i.test(origin)) {
    query.set('origin', origin);
  }
  const start = Math.floor(Number(startSeconds) || 0);
  if (start > 0 && start <= 86400) {
    query.set('start', String(start));
  }
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?${query.toString()}`;
}

function isEmbedDisabledError(code) {
  return SP_EMBED_ERROR_CODES.has(Number(code));
}

function parseYouTubePlayerMessage(eventOrigin, rawData) {
  if (!SP_TRUSTED_YT_ORIGINS.has(String(eventOrigin || ''))) return null;
  let data = rawData;
  if (typeof rawData === 'string') {
    try { data = JSON.parse(rawData); } catch (e) { return null; }
  }
  if (!data || typeof data !== 'object') return null;

  const out = {};
  if (data.event === 'onReady') {
    out.ready = true;
  } else if (data.event === 'onStateChange') {
    const state = Number(data.info);
    if (state === 0) out.ended = true;
    else if (Number.isFinite(state)) out.playerState = state;
  } else if (data.event === 'infoDelivery' && data.info && typeof data.info === 'object') {
    out.ready = true;
    if (Number(data.info.playerState) === 0) out.ended = true;
    const dur = Number(data.info.duration);
    if (Number.isFinite(dur) && dur > 0) out.durationSeconds = Math.floor(dur);
  } else if (data.event === 'onError') {
    const code = Number(data.info);
    if (Number.isFinite(code)) {
      out.errorCode = code;
      out.embedDisabled = isEmbedDisabledError(code);
    }
  }
  return Object.keys(out).length ? out : null;
}

function formatStudyPlayerClock(elapsedMs, totalMinutes, remainingMs) {
  if (Number(totalMinutes) > 0) {
    const totalSec = Math.max(0, Math.round(Number(elapsedMs || 0) / 1000));
    const em = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const es = String(totalSec % 60).padStart(2, '0');
    const tm = String(Math.floor(Number(totalMinutes))).padStart(2, '0');
    return `${em}:${es} / ${tm}:00`;
  }
  if (remainingMs != null && Number.isFinite(Number(remainingMs))) {
    return `${formatFocusCountdown(Math.max(0, Number(remainingMs)))} left`;
  }
  return '';
}

function allowReasonBadgeLabel(evaluation, activeSession) {
  if (activeSession) {
    if (activeSession.category === 'worthwhile' || activeSession.source === 'study') {
      return 'Study pass \u00b7 not waste';
    }
    return 'Timed pass \u00b7 this video only';
  }
  if (!evaluation) return 'Distraction-free player';
  switch (evaluation.allowReason) {
    case 'trusted_channel':
      return evaluation.trustedLabel
        ? `Trusted channel (${evaluation.trustedLabel}) \u00b7 not waste`
        : 'Trusted channel \u00b7 not waste';
    case 'trusted_playlist':
      return evaluation.trustedLabel
        ? `Verified playlist (${evaluation.trustedLabel}) \u00b7 not waste`
        : 'Verified playlist \u00b7 not waste';
    case 'planned_event':
      return evaluation.plannedEvent && evaluation.plannedEvent.title
        ? `Planned: ${evaluation.plannedEvent.title}`
        : 'Planned leisure';
    case 'schedule_inactive':
      return 'Outside blocking hours';
    case 'allowed_part':
      return 'Allowed by your rules';
    default:
      return 'Distraction-free player';
  }
}

async function readNativeSharedPayload() {
  try {
    if (window.intentionStudyPlayer && typeof window.intentionStudyPlayer.getSharedPayload === 'function') {
      const rawOrPromise = window.intentionStudyPlayer.getSharedPayload();
      let raw = rawOrPromise;
      if (rawOrPromise && typeof rawOrPromise.then === 'function') {
        let timer = null;
        try {
          raw = await Promise.race([
            rawOrPromise,
            new Promise((resolve) => { timer = setTimeout(() => resolve(null), 2000); })
          ]);
        } finally {
          if (timer !== null) clearTimeout(timer);
        }
      }
      if (typeof raw === 'string' && raw) return JSON.parse(raw);
      if (raw && typeof raw === 'object') return raw;
    }
  } catch (e) {}
  return null;
}

function notifyNativePlayback(active, videoId, domain) {
  try {
    if (window.intentionStudyPlayer && typeof window.intentionStudyPlayer.setPlaybackActive === 'function') {
      window.intentionStudyPlayer.setPlaybackActive(!!active, String(videoId || ''), String(domain || ''));
    }
  } catch (e) {}
}

function closeStudyPlayerHost() {
  notifyNativePlayback(false, '', '');
  try {
    if (window.intentionStudyPlayer && typeof window.intentionStudyPlayer.closePlayer === 'function') {
      window.intentionStudyPlayer.closePlayer();
      return;
    }
  } catch (e) {}
  try {
    chrome.runtime.sendMessage({ action: 'closeCurrentTab' });
  } catch (e) {}
  try { window.close(); } catch (e) {}
}

function initStudyPlayer() {
  const gateShell = document.getElementById('sp-gate-shell');
  const playerShell = document.getElementById('sp-player-shell');
  const headingEl = document.getElementById('int-heading');
  const statusCard = document.getElementById('sp-status-card');
  const videoCard = document.getElementById('sp-video-card');
  const videoTitleEl = document.getElementById('sp-video-title');
  const videoMetaEl = document.getElementById('sp-video-meta');
  const focusEl = document.getElementById('int-focus');
  const intentionEl = document.getElementById('int-intention');
  const countEl = document.getElementById('int-intention-count');
  const dotsEl = document.getElementById('int-intention-dots');
  const ledeEl = document.getElementById('int-intention-lede');
  const judgeEl = document.getElementById('int-judge');
  const actionsEl = document.getElementById('int-intention-actions');
  const messagesEl = document.getElementById('int-messages');
  const paywallEl = document.getElementById('int-paywall');
  const statsRowEl = document.getElementById('int-stats-row');
  const composerEl = document.getElementById('sp-composer');
  const inputEl = document.getElementById('int-input');
  const sendBtn = document.getElementById('int-send');
  const closeBtn = document.getElementById('int-close');
  const bottomBar = document.getElementById('int-bottom-bar');

  const playerTitleEl = document.getElementById('sp-player-title');
  const playerBadgeEl = document.getElementById('sp-player-badge');
  const timerEl = document.getElementById('sp-timer');
  const extendBtn = document.getElementById('sp-extend-btn');
  const doneBtn = document.getElementById('sp-done-btn');
  const warnStripEl = document.getElementById('sp-warn-strip');
  const iframeHost = document.getElementById('sp-iframe-host');

  if (!gateShell || !playerShell) return null;

  let { url: sharedUrl, startSeconds } = parseStudyPlayerParams(window.location.search, null);
  let nativePayloadResolved = false;

  let currentEval = null;
  let targetDomain = 'youtube.com';
  let activeSession = null;
  let playbackExpiresAt = null;
  let playbackMode = 'gate'; // 'gate' | 'playing' | 'ended'
  let chatMode = 'gate';
  let domainStats = null;
  let closing = false;
  let tickTimer = null;
  let handshakeTimer = null;
  let autoCloseTimer = null;
  let checkedLiveDuration = 0;
  let focusTeardown = null;
  const intentionVisitDraft = { reason: '', minutes: null };

  function updateBarHeightVar() {
    if (bottomBar) {
      document.documentElement.style.setProperty('--int-bar-height', `${bottomBar.offsetHeight}px`);
    }
  }
  if (window.ResizeObserver && bottomBar) {
    new ResizeObserver(updateBarHeightVar).observe(bottomBar);
  }
  updateBarHeightVar();

  function updateBottomBarOffset() {
    const vv = window.visualViewport;
    if (!vv || !bottomBar) return;
    bottomBar.style.bottom = `${Math.max(0, window.innerHeight - vv.height - vv.offsetTop)}px`;
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', updateBottomBarOffset);
    window.visualViewport.addEventListener('scroll', updateBottomBarOffset);
    updateBottomBarOffset();
  }

  sendBtn.addEventListener('mousedown', (e) => {
    if (document.activeElement === inputEl) e.preventDefault();
  });

  function clearTimers() {
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    if (handshakeTimer) { clearInterval(handshakeTimer); handshakeTimer = null; }
    if (autoCloseTimer) { clearTimeout(autoCloseTimer); autoCloseTimer = null; }
    if (focusTeardown) { focusTeardown(); focusTeardown = null; }
  }

  function teardownIframe() {
    if (handshakeTimer) { clearInterval(handshakeTimer); handshakeTimer = null; }
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    iframeHost.textContent = '';
    warnStripEl.hidden = true;
    extendBtn.hidden = true;
    timerEl.hidden = true;
    timerEl.classList.remove('sp-timer-warn');
  }

  function resetGatePanels() {
    statusCard.hidden = true;
    statusCard.textContent = '';
    focusEl.hidden = true;
    focusEl.textContent = '';
    intentionEl.hidden = true;
    judgeEl.hidden = true;
    judgeEl.textContent = '';
    paywallEl.hidden = true;
    paywallEl.textContent = '';
    messagesEl.style.display = 'none';
    statsRowEl.style.display = 'none';
    composerEl.style.display = 'none';
    if (focusTeardown) { focusTeardown(); focusTeardown = null; }
  }

  function renderVideoSummary(video) {
    if (!video || (!video.videoTitle && !video.channel && !video.duration)) {
      videoCard.hidden = true;
      return;
    }
    videoTitleEl.textContent = video.videoTitle || 'YouTube video';
    const meta = [video.channel, video.duration, video.category].filter(Boolean);
    videoMetaEl.textContent = meta.join(' \u00b7 ');
    videoCard.hidden = false;
  }

  function showStatusScreen(title, bodyText, buttons = []) {
    clearTimers();
    teardownIframe();
    playbackMode = 'ended';
    playerShell.hidden = true;
    gateShell.hidden = false;
    resetGatePanels();
    headingEl.textContent = title;
    closeBtn.textContent = 'Close';

    statusCard.textContent = '';
    const p = document.createElement('p');
    p.className = 'sp-status-body';
    p.textContent = bodyText;
    statusCard.appendChild(p);

    if (buttons.length) {
      const row = document.createElement('div');
      row.className = 'sp-status-actions';
      for (const spec of buttons) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = spec.primary ? 'int-solid-btn' : 'int-outline-btn';
        btn.textContent = spec.label;
        btn.addEventListener('click', () => spec.onClick(btn));
        row.appendChild(btn);
      }
      statusCard.appendChild(row);
    }
    statusCard.hidden = false;
    updateBarHeightVar();
  }

  const conversation = createGateConversation({
    messages: messagesEl,
    input: inputEl,
    sendButton: sendBtn,
    openerFallback: "Hey. I see you shared a YouTube video. What's going on? What are you hoping to get out of it?",
    sendChat: (userMessage) => sendChatMessage({
      action: 'chat',
      mode: chatMode,
      domain: targetDomain,
      isApp: false,
      studyPlayer: true,
      pageContext: currentEval && currentEval.pageContext ? currentEval.pageContext : undefined,
      ...(userMessage ? { userMessage } : {})
    }),
    onLocked: showPaywall,
    onGranted: (grantedSession) => {
      startPlayback(currentEval, grantedSession);
    },
    onOpenSettings: () => {
      chrome.runtime.sendMessage({ action: 'openOptions', section: 'settings' });
    }
  });

  async function showPaywall() {
    // StudyPlayerActivity embeds third-party YouTube iframes and deliberately
    // omits the billing bridge and config/entitlement messages. Send the user
    // to the Intention app's settings screen to top up instead.
    if (window.intentionStudyPlayer && !window.intentionBilling) {
      showStatusScreen(
        'Coaching Credit',
        'Top up coaching credit in the Intention app to keep talking to your coach.',
        [
          {
            label: 'Open Intention',
            primary: true,
            onClick: () => {
              chrome.runtime.sendMessage({ action: 'openOptions', section: 'settings' });
            }
          }
        ]
      );
      return;
    }
    resetGatePanels();
    headingEl.textContent = 'Coaching Credit';
    paywallEl.hidden = false;
    updateBarHeightVar();

    const config = await new Promise(resolve => {
      chrome.runtime.sendMessage({ action: 'getConfig' }, resolve);
    });
    const persist = (entitlement) => new Promise(resolve => {
      chrome.runtime.sendMessage({ action: 'saveEntitlement', entitlement }, resolve);
    });
    const patch = (entitlement) => new Promise(resolve => {
      chrome.runtime.sendMessage({ action: 'mergeEntitlement', entitlement }, resolve);
    });
    const verifyAndUnlock = async (result) => {
      const platform = result.platform || (window.intentionApps ? 'google' : 'apple');
      let entitlement;
      try {
        entitlement = await verifyPurchase({ platform, receipt: result.receipt, backendUrl: config?.backendUrl });
      } catch (e) {
        await patch(pendingReceiptPatch(platform, result.receipt, e));
        throw new Error(PENDING_VERIFICATION_MESSAGE);
      }
      await persist(entitlement);
      evaluateAndRender();
    };

    await renderPaywall(paywallEl, {
      entitlement: config?.entitlement || null,
      compact: true,
      onPurchase: async (productId) => {
        const result = await purchaseProduct(productId);
        if (!result || result.status === 'cancelled') return;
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
    });
  }

  function openCoachChat(mode = 'gate') {
    chatMode = mode;
    resetGatePanels();
    headingEl.textContent = mode === 'checkin' ? "Time's up." : 'Why are you here?';
    messagesEl.style.display = 'flex';
    statsRowEl.style.display = '';
    composerEl.style.display = 'flex';
    closeBtn.textContent = mode === 'checkin' ? "I'm done" : 'Not now';
    updateBarHeightVar();
    conversation.wireComposer();
    inputEl.focus();
    conversation.attemptOpen();
  }

  async function runStudyJudge(manual = false) {
    if (!currentEval || !currentEval.studyPassEligible) return;
    renderVideoJudgeCard(judgeEl, { status: 'checking' });
    let verdict = null;
    try {
      verdict = await sendChatMessage({
        action: 'judgeYouTubeVideo',
        domain: targetDomain,
        url: currentEval.canonicalUrl,
        pageContext: currentEval.pageContext,
        manual
      }, 15000);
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
          resp = await sendChatMessage({
            action: 'claimStudyPass',
            domain: targetDomain,
            scopeKey: v.pageScope.key,
            studyPlayer: true
          }, 10000);
        } catch (e) {
          resp = null;
        }
        if (resp && resp.grantedSession) {
          startPlayback(currentEval, resp.grantedSession);
          return;
        }
        if (resp && resp.focusActive && resp.focusSession) {
          renderFocusBlocked(resp.focusSession);
          return;
        }
        if (btn) btn.disabled = false;
      },
      onAskCoach: () => openCoachChat('gate')
    });
  }

  function renderFocusBlocked(focusSession) {
    resetGatePanels();
    playbackMode = 'gate';
    playerShell.hidden = true;
    gateShell.hidden = false;
    headingEl.textContent = 'Focus running';
    closeBtn.textContent = 'Back to work';
    updateBarHeightVar();
    focusTeardown = renderFocusGateView(focusEl, focusSession, {
      targetLabel: 'YouTube',
      closeLabel: 'Back to work',
      onWalkAway: () => closeStudyPlayerHost(),
      onRequestEarlyExit: () => sendChatMessage({ action: 'requestFocusEarlyExit' }, 5000).catch(() => null),
      onStopEarly: (reason) => sendChatMessage({ action: 'stopFocusSession', reason }, 5000),
      onFocusEnded: () => evaluateAndRender()
    });
  }

  function renderGateScreen(evaluation, mode = 'gate') {
    resetGatePanels();
    playbackMode = 'gate';
    chatMode = mode;
    playerShell.hidden = true;
    gateShell.hidden = false;
    renderVideoSummary(evaluation.video);
    headingEl.textContent = mode === 'checkin' ? "Time's up on this video" : 'YouTube';
    closeBtn.textContent = mode === 'checkin' ? "I'm done" : 'Not now';
    intentionEl.hidden = false;

    const intention = evaluation.intention || { opens: 0, minutesEach: 10, opensUsed: 0 };
    const { opens, minutesEach } = intention;
    const isDailyTime = intention.mode === 'dailyTime';
    const used = Math.min(opens, Math.max(0, Number(intention.opensUsed) || 0));
    const left = isDailyTime
      ? Math.max(0, Math.min(Number(intention.minutesLeft) || 0,
        intention.visitMinutesMax == null ? Infinity : Number(intention.visitMinutesMax) || 0))
      : Math.max(0, opens - used);

    dotsEl.textContent = '';
    for (let i = 0; i < opens; i++) {
      const dot = document.createElement('span');
      dot.className = i < used ? 'int-dot int-dot-used' : 'int-dot';
      dotsEl.appendChild(dot);
    }
    actionsEl.textContent = '';

    const addButton = (label, cls, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = cls;
      btn.textContent = label;
      btn.addEventListener('click', onClick);
      actionsEl.appendChild(btn);
      return btn;
    };

    if (evaluation.isShort) {
      const note = document.createElement('p');
      note.className = 'sp-note';
      note.textContent = 'YouTube Shorts are not eligible for study passes.';
      actionsEl.appendChild(note);
    } else if (evaluation.studyPassEligible && !evaluation.autoJudgeYouTube && mode === 'gate') {
      addButton('Check if this is for study', 'int-outline-btn', () => runStudyJudge(true));
    }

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
        ? (isDailyTime ? "Done, or use some of today's remaining time?" : 'Done, or another open?')
        : 'You set this intention yourself. Watch this one video?';

      let takeBtn;
      const form = createIntentionVisitForm(actionsEl, intention, intentionVisitDraft, (state) => {
        if (!takeBtn) return;
        takeBtn.disabled = !state.valid;
        takeBtn.textContent = intentionTakeLabel(intention, mode, state.minutes);
      });
      takeBtn = addButton(intentionTakeLabel(intention, mode, form.read().minutes), 'int-outline-btn', async () => {
        const visit = form.read();
        if (!visit.valid) return;
        takeBtn.disabled = true;
        let resp = null;
        try {
          resp = await sendChatMessage({
            action: 'intentionGrant',
            domain: targetDomain,
            isApp: false,
            studyPlayer: true,
            url: evaluation.canonicalUrl,
            reason: visit.reason,
            minutes: visit.minutes,
            useLongerAllowance: !!visit.useLongerAllowance,
            startedOn: (evaluation.video && evaluation.video.videoTitle) || undefined
          }, 10000);
        } catch (e) {
          resp = null;
        }
        if (resp && resp.grantedSession) {
          startPlayback(evaluation, resp.grantedSession);
          return;
        }
        if (resp && resp.focusActive && resp.focusSession) {
          renderFocusBlocked(resp.focusSession);
          return;
        }
        if (resp && resp.intention) {
          renderGateScreen({ ...evaluation, intention: resp.intention }, mode);
          return;
        }
        takeBtn.disabled = !form.read().valid;
        ledeEl.textContent = "Couldn't open a pass. Please try again.";
      });
      takeBtn.disabled = !form.read().valid;
    } else {
      countEl.textContent = isDailyTime
        ? (intention.visitMinutesMax === 0 && intention.minutesLeft > 0
          ? 'No time left for a visit today'
          : `All ${intention.dailyMinutes} minutes used today`)
        : opens === 0
          ? 'Blocked \u00b7 no opens'
          : `All ${opens} ${opens === 1 ? 'open' : 'opens'} used today`;

      if (evaluation.accessRoute === 'locked') {
        ledeEl.textContent = isDailyTime
          ? "Today's time is used. More time means talking to the coach, which needs coaching credit."
          : opens === 0
            ? 'You chose not to open this at all. Getting past that means talking to the coach, which needs coaching credit.'
            : "That was today's intention. More time today means talking to the coach, which needs coaching credit.";
        addButton('Top up', 'int-solid-btn', () => showPaywall());
      } else {
        ledeEl.textContent = isDailyTime
          ? "Today's time is used. If this video genuinely needs watching, make your case to the coach."
          : opens === 0
            ? 'You chose not to open this at all. If this video is genuinely needed, make your case to the coach.'
            : "That was today's intention. If this video genuinely needs watching, make your case to the coach.";
        addButton('Ask the coach', 'int-solid-btn', () => openCoachChat(mode));
      }
    }

    updateBarHeightVar();
    if (mode === 'gate' && evaluation.studyPassEligible && evaluation.autoJudgeYouTube) {
      runStudyJudge(false);
    }
  }

  function updatePlaybackTimer() {
    if (playbackMode !== 'playing') return;
    const now = Date.now();
    if (playbackExpiresAt != null && now >= playbackExpiresAt) {
      handlePassExpired();
      return;
    }

    const totalMinutes = activeSession ? Number(activeSession.intervalMinutes || 0) : 0;
    const elapsedMs = activeSession
      ? Math.max(0, now - Number(activeSession.startTime || now) - Math.max(0, Number(activeSession.pausedDurationMs) || 0))
      : 0;
    const remainingMs = playbackExpiresAt != null ? Math.max(0, playbackExpiresAt - now) : null;
    const clock = formatStudyPlayerClock(elapsedMs, totalMinutes, remainingMs);
    if (clock) {
      timerEl.textContent = clock;
      timerEl.hidden = false;
    } else {
      timerEl.hidden = true;
    }

    const warnAt = totalMinutes > 0 && totalMinutes <= 2 ? 30000 : 60000;
    const warning = remainingMs != null && remainingMs <= warnAt;
    timerEl.classList.toggle('sp-timer-warn', warning);
    warnStripEl.hidden = !warning;
  }

  async function maybeOfferDurationExtension(durationSeconds) {
    if (playbackMode !== 'playing' || !activeSession) return;
    if (!(activeSession.source === 'study' || activeSession.category === 'worthwhile')) return;
    if (durationSeconds <= 0 || durationSeconds === checkedLiveDuration) return;
    checkedLiveDuration = durationSeconds;
    let ext = null;
    try {
      ext = await sendChatMessage({
        action: 'getExtension',
        domain: targetDomain,
        videoDurationSeconds: durationSeconds,
        studyPlayer: true
      }, 5000);
    } catch (e) {
      ext = null;
    }
    if (!ext || !ext.available || !(ext.maxMinutes >= 1) || playbackMode !== 'playing') {
      extendBtn.hidden = true;
      return;
    }
    extendBtn.textContent = `+${ext.maxMinutes} min for video`;
    extendBtn.disabled = false;
    extendBtn.hidden = false;
    extendBtn.onclick = async () => {
      extendBtn.disabled = true;
      let resp = null;
      try {
        resp = await sendChatMessage({
          action: 'extendSession',
          domain: targetDomain,
          minutes: ext.maxMinutes,
          videoDurationSeconds: durationSeconds,
          studyPlayer: true
        }, 5000);
      } catch (e) {
        resp = null;
      }
      if (resp && resp.extendedSession) {
        activeSession = resp.extendedSession;
        playbackExpiresAt = Number(activeSession.startTime) + Number(activeSession.intervalMinutes) * 60000 +
          Math.max(0, Number(activeSession.pausedDurationMs) || 0);
        extendBtn.hidden = true;
        updatePlaybackTimer();
      } else {
        extendBtn.disabled = false;
      }
    };
  }

  function startPlayback(evaluation, session) {
    clearTimers();
    resetGatePanels();
    currentEval = evaluation;
    activeSession = session || (evaluation && evaluation.session) || null;
    playbackMode = 'playing';
    checkedLiveDuration = 0;

    if (activeSession) {
      const fgExpiry = Number(activeSession.startTime) + Number(activeSession.intervalMinutes) * 60000 +
        Math.max(0, Number(activeSession.pausedDurationMs) || 0);
      const wall = Number(activeSession.wallExpiresAt) || 0;
      playbackExpiresAt = wall > 0 ? Math.min(fgExpiry, wall) : fgExpiry;
    } else if (evaluation && Number.isFinite(Number(evaluation.expiresAt)) && Number(evaluation.expiresAt) > 0) {
      playbackExpiresAt = Number(evaluation.expiresAt);
    } else {
      playbackExpiresAt = null;
    }

    const videoId = evaluation && evaluation.videoId;
    const origin = /^https:\/\//i.test(window.location.origin || '') ? window.location.origin : '';
    const embedUrl = buildYouTubeEmbedUrl(videoId, origin, startSeconds);
    if (!embedUrl) {
      showStatusScreen('Could not load video', 'That link did not contain a playable YouTube video ID.');
      return;
    }

    playerTitleEl.textContent = (evaluation.video && evaluation.video.videoTitle) || 'YouTube';
    playerBadgeEl.textContent = allowReasonBadgeLabel(evaluation, activeSession);
    extendBtn.hidden = true;
    warnStripEl.hidden = true;

    gateShell.hidden = true;
    playerShell.hidden = false;

    const iframe = document.createElement('iframe');
    iframe.id = 'sp-iframe';
    iframe.src = embedUrl;
    iframe.title = playerTitleEl.textContent;
    iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen';
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframeHost.textContent = '';
    iframeHost.appendChild(iframe);

    const postHandshake = () => {
      try {
        if (!iframe.contentWindow) return;
        iframe.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), 'https://www.youtube-nocookie.com');
        iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'addEventListener', args: ['onStateChange'] }), 'https://www.youtube-nocookie.com');
        iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'addEventListener', args: ['onError'] }), 'https://www.youtube-nocookie.com');
      } catch (e) {}
    };

    iframe.addEventListener('load', () => {
      postHandshake();
      let tries = 0;
      if (handshakeTimer) clearInterval(handshakeTimer);
      handshakeTimer = setInterval(() => {
        if (playbackMode !== 'playing' || ++tries > 20) {
          clearInterval(handshakeTimer);
          handshakeTimer = null;
          return;
        }
        postHandshake();
      }, 500);
    });

    notifyNativePlayback(true, videoId, activeSession ? targetDomain : '');
    updatePlaybackTimer();
    tickTimer = setInterval(updatePlaybackTimer, 1000);
  }

  async function endActiveSession(reason) {
    if (!activeSession) return;
    const endedDomain = activeSession.domain || targetDomain;
    activeSession = null;
    notifyNativePlayback(false, '', '');
    try {
      await sendChatMessage({
        action: 'endSession',
        domain: endedDomain,
        reason,
        studyPlayer: true
      }, 5000);
    } catch (e) {}
  }

  async function handleVideoEnded() {
    if (playbackMode !== 'playing') return;
    playbackMode = 'ended';
    teardownIframe();
    await endActiveSession('fulfilled');
    showStatusScreen(
      'Video finished',
      'Clean finish \u2014 no recommendations, no autoplay. Closing now.',
      [{ label: 'Close now', primary: true, onClick: () => closeStudyPlayerHost() }]
    );
    autoCloseTimer = setTimeout(() => closeStudyPlayerHost(), SP_AUTO_CLOSE_MS);
  }

  async function handlePassExpired() {
    if (playbackMode !== 'playing') return;
    playbackMode = 'ended';
    teardownIframe();
    const hadSession = !!activeSession;
    await endActiveSession('ended');
    const buttons = [
      { label: "I'm done", primary: true, onClick: () => closeStudyPlayerHost() }
    ];
    if (hadSession) {
      buttons.push({
        label: 'Need more time',
        primary: false,
        onClick: () => evaluateAndRender('checkin')
      });
    }
    showStatusScreen(
      "Time's up",
      hadSession
        ? 'Your pass for this video has ended. Did you get what you came for?'
        : 'Your planned window for this video has ended.',
      buttons
    );
  }

  function handleEmbedDisabled() {
    if (playbackMode !== 'playing') return;
    playbackMode = 'ended';
    teardownIframe();
    const canFallback = !!(currentEval && currentEval.canonicalUrl);
    const buttons = [];
    if (canFallback) {
      buttons.push({
        label: 'Open in browser',
        primary: true,
        onClick: async (btn) => {
          btn.disabled = true;
          let resp = null;
          try {
            resp = await sendChatMessage({
              action: 'promoteStudyPlayerFallback',
              domain: (activeSession && activeSession.domain) || targetDomain,
              url: currentEval.canonicalUrl
            }, 8000);
          } catch (e) {
            resp = null;
          }
          if (resp && resp.ok && resp.url) {
            activeSession = null;
            if (window.intentionStudyPlayer && typeof window.intentionStudyPlayer.openFallbackUrl === 'function') {
              window.intentionStudyPlayer.openFallbackUrl(resp.url);
              return;
            }
            window.location.href = resp.url;
            return;
          }
          btn.disabled = false;
        }
      });
    }
    buttons.push({
      label: 'Close',
      primary: !canFallback,
      onClick: async () => {
        await endActiveSession('fulfilled');
        closeStudyPlayerHost();
      }
    });
    showStatusScreen(
      "This video can't play embedded",
      "The video's creator disabled third-party embedding. You can open it in your browser under this same pass, or close it.",
      buttons
    );
  }

  async function handleFinishEarly() {
    if (closing) return;
    closing = true;
    teardownIframe();
    await endActiveSession('fulfilled');
    showWalkAwayMoment(() => closeStudyPlayerHost(), domainStats, ON_TIME_LINE);
  }

  async function handleCloseOrWalkAway() {
    if (closing) return;
    closing = true;
    clearTimers();
    if (playbackMode === 'playing') {
      teardownIframe();
      await endActiveSession('fulfilled');
      showWalkAwayMoment(() => closeStudyPlayerHost(), domainStats, ON_TIME_LINE);
      return;
    }
    if (currentEval && currentEval.decision === 'gate' && !activeSession) {
      try {
        await sendChatMessage({
          action: 'endSession',
          domain: targetDomain,
          reason: 'walked_away',
          studyPlayer: true
        }, 4000);
      } catch (e) {}
      showWalkAwayMoment(() => closeStudyPlayerHost(), domainStats);
      return;
    }
    closeStudyPlayerHost();
  }

  doneBtn.addEventListener('click', handleFinishEarly);
  closeBtn.addEventListener('click', handleCloseOrWalkAway);

  window.addEventListener('message', (event) => {
    if (playbackMode !== 'playing') return;
    const parsed = parseYouTubePlayerMessage(event.origin, event.data);
    if (!parsed) return;
    if (parsed.ready && handshakeTimer) {
      clearInterval(handshakeTimer);
      handshakeTimer = null;
    }
    if (parsed.embedDisabled) {
      handleEmbedDisabled();
      return;
    }
    if (parsed.ended) {
      handleVideoEnded();
      return;
    }
    if (parsed.durationSeconds) {
      maybeOfferDurationExtension(parsed.durationSeconds);
    }
  });

  async function checkOnResume() {
    if (playbackMode !== 'playing') return;
    if (playbackExpiresAt != null && Date.now() >= playbackExpiresAt) {
      handlePassExpired();
      return;
    }
    try {
      const focusResp = await sendChatMessage({ action: 'getFocusState' }, 4000);
      const focusSession = focusResp && focusResp.focusSession;
      if (focusSession && focusSession.active && focusSession.phase === 'work') {
        const recheck = await sendChatMessage({ action: 'evaluateStudyPlayerLink', url: sharedUrl }, 5000);
        if (recheck && recheck.decision === 'focus_blocked' && recheck.focusSession) {
          teardownIframe();
          await endActiveSession('ended');
          renderFocusBlocked(recheck.focusSession);
        }
      }
    } catch (e) {}
  }

  window.onStudyPlayerResume = () => { checkOnResume(); };
  window.onStudyPlayerBack = () => { handleCloseOrWalkAway(); };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkOnResume();
  });

  async function evaluateAndRender(gateMode = 'gate') {
    if (!nativePayloadResolved) {
      nativePayloadResolved = true;
      const nativePayload = await readNativeSharedPayload();
      if (nativePayload) {
        const merged = parseStudyPlayerParams(window.location.search, nativePayload);
        sharedUrl = merged.url;
        startSeconds = merged.startSeconds;
      }
    }

    if (!sharedUrl) {
      showStatusScreen(
        'Share a YouTube video link',
        'Watch with Intention opens individual YouTube videos (not home feeds, channel pages, or other websites) in a distraction-free player.'
      );
      return;
    }

    currentEval = null;
    resetGatePanels();
    playbackMode = 'gate';
    playerShell.hidden = true;
    gateShell.hidden = false;
    headingEl.textContent = 'Checking link\u2026';
    closeBtn.textContent = 'Close';

    let resp = null;
    try {
      resp = await sendChatMessage({ action: 'evaluateStudyPlayerLink', url: sharedUrl }, 12000);
    } catch (e) {
      resp = null;
    }

    if (resp && resp.ok === false && resp.reason === 'not_video') {
      showStatusScreen(
        'Not a YouTube video link',
        'Share an individual YouTube video link (like youtube.com/watch?v=... or youtu.be/...) to watch it here without recommendations.'
      );
      return;
    }

    if (!resp || resp.ok !== true) {
      showStatusScreen(
        "Couldn't check this link",
        "Intention couldn't finish checking this link right now. Please try again in a moment.",
        [{ label: 'Try again', primary: true, onClick: () => evaluateAndRender('gate') }]
      );
      return;
    }

    currentEval = resp;
    targetDomain = resp.targetDomain || 'youtube.com';
    loadStatsRow(targetDomain, (stats) => { domainStats = stats; });

    if (resp.decision === 'disabled') {
      showStatusScreen(
        'Watch with Intention is off',
        'You turned off Watch with Intention in Settings. Re-enabling it can be requested from Settings \u2192 Coach.'
      );
      return;
    }

    if (resp.decision === 'focus_blocked' && resp.focusSession) {
      renderFocusBlocked(resp.focusSession);
      return;
    }

    if (resp.decision === 'allow') {
      startPlayback(resp, resp.session || null);
      return;
    }

    renderGateScreen(resp, gateMode);
  }

  evaluateAndRender('gate');

  return {
    evaluateAndRender,
    handleVideoEnded,
    handlePassExpired,
    handleEmbedDisabled,
    handleFinishEarly,
    handleCloseOrWalkAway,
    checkOnResume,
    getState: () => ({ playbackMode, targetDomain, activeSession, playbackExpiresAt, currentEval })
  };
}

if (typeof document !== 'undefined' && document.getElementById('sp-gate-shell')) {
  initStudyPlayer();
}
