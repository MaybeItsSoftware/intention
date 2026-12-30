// sync-merge.js — how two copies of the block list become one.
//
// Sync must never be a way round blocking, so the whole of that promise lives
// here as pure functions with no storage, no network and no `chrome`:
//
//   * A tightening from another device applies at once.
//   * A loosening from another device is never applied by the merge. It is
//     returned in `queue`, and the caller puts it through the same
//     wait-until-tomorrow queue a loosening made on this device goes through.
//   * Where both sides changed, or nothing says which came first, the stricter
//     value wins.
//
// The config is flattened to one value per (target, rule), so two devices
// editing different rules of one site do not fight over the whole entry:
//
//   site:<domain>|<rule>        websites, shared by every device
//   app:android:<package>|<rule>   read and written by Android only
//   app:ios:apps|<rule>         the Screen Time selection's one intention
//   set:<name>                  install-wide settings
//
// Keys a device does not own are carried through untouched.
//
// Loaded as a plain script after parts.js and rules.js.

const SYNC_SITE_RULES = [
  'blocked', 'intention', 'schedule', 'longer', 'parts', 'accounts', 'channels',
  'playlists', 'subreddits', 'posts', 'hideUi', 'grayscale', 'noPasses'
];
const SYNC_APP_RULES = ['blocked', 'intention', 'schedule', 'longer', 'parts', 'hideTab', 'label'];

// Settings that cross devices. Deliberately absent: aiMode, the provider and
// API key, the coaching entitlement, anything that consents to sending data
// (autoJudgeYouTube, coachReadsScreen), free text about the person (userContext,
// study profile, reasons), planned events and Focus.
const SYNC_SETTING_KEYS = [
  'leaveDelayMinutes', 'reasonFreeMinutes', 'gatePauseSeconds', 'studyPassCapMinutes',
  'studyPlayerEnabled', 'gateLine', 'coachPersonality'
];

// The storage keys a sync reads and may write.
const SYNC_STORAGE_KEYS = [
  'blockedDomains', 'domainLimits', 'blockedApps', 'appLimits', 'appLabels',
  ...SYNC_SETTING_KEYS
];

const SYNC_DOMAIN_RE = /^[a-z0-9\u00a1-\uffff_-]+(\.[a-z0-9\u00a1-\uffff_-]+)+$/i;
const SYNC_PACKAGE_RE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/;
const SYNC_MAX_TARGETS = 1000;

function syncEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function syncOwns(key, platform) {
  if (key.startsWith('set:')) return SYNC_SETTING_KEYS.includes(key.slice(4));
  const bar = key.lastIndexOf('|');
  if (bar < 0) return false;
  const rule = key.slice(bar + 1);
  if (key.startsWith('site:')) return SYNC_SITE_RULES.includes(rule);
  if (!SYNC_APP_RULES.includes(rule)) return false;
  if (key.startsWith('app:android:')) return platform === 'android';
  if (key.startsWith('app:ios:')) return platform === 'apple';
  return false;
}

// ---------------------------------------------------------------------------
// Canonical values
// ---------------------------------------------------------------------------

const syncSorted = (list) => [...list].sort();

function syncIntention(entry) {
  const r = resolveIntention(entry);
  return r.mode === 'dailyTime'
    ? { intentionMode: 'dailyTime', dailyTimeMinutes: r.dailyMinutes }
    : { intentionMode: 'opens', maxGrants: r.opens, passMinutes: r.minutesEach };
}

function syncPartRule(raw) {
  const part = sanitizePartRule(raw);
  return part.scope === 'all' ? null : { scope: part.scope, parts: syncSorted(part.parts) };
}

function syncPlaylists(raw) {
  return sanitizeAllowedPlaylists(raw)
    .map(p => {
      const out = { id: p.id, title: p.title, videoIds: syncSorted(p.videoIds) };
      if (p.channelId) out.channelId = p.channelId;
      return out;
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// One canonical value for a rule, from whatever was handed in. `undefined`
// means "says nothing", which is what an unreadable value from the cloud gets.
function syncCanon(key, value) {
  if (value === undefined) return undefined;
  if (key.startsWith('set:')) {
    switch (key.slice(4)) {
      case 'leaveDelayMinutes': return normalizeLeaveDelay(value);
      case 'reasonFreeMinutes': return normalizeReasonFreeMinutes(value);
      case 'gatePauseSeconds': return normalizeGatePause(value);
      case 'studyPassCapMinutes': return normalizeStudyPassCap(value);
      case 'studyPlayerEnabled': return value !== false;
      case 'gateLine': return sanitizeGateLine(value);
      case 'coachPersonality': return normalizeCoachPersonality(value);
      default: return undefined;
    }
  }
  const target = key.slice(key.indexOf(':') + 1, key.lastIndexOf('|')).replace(/^(android|ios):/, '');
  switch (key.slice(key.lastIndexOf('|') + 1)) {
    case 'blocked': return value === true ? true : undefined;
    case 'intention': return value && typeof value === 'object' ? syncIntention(value) : undefined;
    case 'schedule': return sanitizeSchedule(value);
    case 'longer': return sanitizeLongerAllowance(value);
    case 'parts': return syncPartRule(value);
    case 'accounts': return syncSorted(sanitizeAllowedAccounts(value));
    case 'channels': return syncSorted(sanitizeAllowedChannelIds(value));
    case 'playlists': return syncPlaylists(value);
    case 'subreddits': return syncSorted(sanitizeAllowedSubreddits(value));
    case 'posts': return syncSorted(sanitizeAllowedRedditPosts(value));
    case 'hideUi': return syncSorted(sanitizeHideUi(value, target));
    case 'grayscale': return grayscaleOf({ grayscale: value });
    case 'noPasses': return value === true;
    case 'hideTab': return value === true;
    case 'label': return typeof value === 'string' ? value.slice(0, 120) : '';
    default: return undefined;
  }
}

// ---------------------------------------------------------------------------
// Strictness
// ---------------------------------------------------------------------------

// Settings with no stricter side: the newest edit wins.
function syncIsFree(key) {
  return key === 'set:gateLine' || key === 'set:coachPersonality' || key.endsWith('|label');
}

const syncIntersect = (a, b) => a.filter(x => b.includes(x));
const syncUnion = (a, b) => syncSorted([...new Set([...a, ...b])]);

// A value at least as strict as both. Where `b` is already at least as strict
// as `a`, the answer is `b`. For a free setting it is `b`.
function syncMeet(key, a, b) {
  if (syncIsFree(key)) return b;
  if (key.startsWith('set:')) {
    switch (key.slice(4)) {
      case 'leaveDelayMinutes':
      case 'gatePauseSeconds': return Math.max(a, b);
      case 'studyPlayerEnabled': return a && b;
      default: return Math.min(a, b);
    }
  }
  switch (key.slice(key.lastIndexOf('|') + 1)) {
    case 'blocked': return true;
    case 'intention': {
      if (!isBaseIntentionLoosening(a, b)) return b;
      if (!isBaseIntentionLoosening(b, a)) return a;
      return syncIntention({
        maxGrants: Math.min(a.maxGrants, b.maxGrants),
        passMinutes: Math.min(a.passMinutes, b.passMinutes)
      });
    }
    case 'schedule': {
      // null is "always on", the strictest there is.
      if (!a || !b) return null;
      if (!isScheduleLoosening(a, b)) return b;
      if (!isScheduleLoosening(b, a)) return a;
      const windows = [...scheduleWindowsOf(a), ...scheduleWindowsOf(b)];
      // Past the cap the extra windows would be dropped, which would unblock
      // hours. Always on instead.
      if (windows.length > MAX_SCHEDULE_WINDOWS) return null;
      return sanitizeSchedule({ windows });
    }
    case 'longer': {
      // null is "no longer allowance".
      if (!a || !b) return null;
      if (!isLongerAllowanceLoosening(a, b)) return b;
      if (!isLongerAllowanceLoosening(b, a)) return a;
      if (a.cadence !== b.cadence) return null;
      const merged = {
        minutes: Math.min(a.minutes, b.minutes),
        cadence: a.cadence,
        midpointCheckin: a.midpointCheckin || b.midpointCheckin
      };
      if (a.cadence === 'daysOfWeek') merged.days = syncIntersect(a.days, b.days);
      else merged.everyDays = Math.max(a.everyDays, b.everyDays);
      return sanitizeLongerAllowance(merged);
    }
    case 'parts': return syncPartRule(strictestPartRule(a, b));
    case 'accounts':
    case 'channels':
    case 'subreddits':
    case 'posts': return syncIntersect(b, a);
    case 'playlists': {
      const out = [];
      for (const p of b) {
        const other = a.find(x => x.id === p.id);
        if (!other) continue;
        const videoIds = syncIntersect(p.videoIds, other.videoIds);
        if (videoIds.length) out.push({ ...p, videoIds });
      }
      return out;
    }
    case 'hideUi': return syncUnion(a, b);
    case 'grayscale': return isGrayscaleLoosening(a, b) ? a : b;
    case 'noPasses':
    case 'hideTab': return a || b;
    default: return b;
  }
}

// ---------------------------------------------------------------------------
// Flatten and rebuild
// ---------------------------------------------------------------------------

function syncAppPrefix(target, platform) {
  if (target === IOS_APPS_TARGET) return platform === 'apple' ? 'app:ios:' : null;
  return platform === 'android' ? 'app:android:' : null;
}

function syncEntryRules(prefix, entry, isApp, out) {
  const put = (rule, value) => { out[`${prefix}|${rule}`] = syncCanon(`${prefix}|${rule}`, value); };
  put('intention', entry || {});
  // Absent is a value here, not silence: no schedule is "always on" and no
  // longer allowance is none at all, both the strictest there is. Left out, the
  // account's looser rule would be taken at once.
  put('schedule', (entry && entry.schedule) || null);
  put('longer', (entry && entry.longerAllowance) || null);
  put('parts', entry);
  if (isApp) {
    put('hideTab', !!entry && entry.hideTab === true);
    return;
  }
  put('accounts', (entry && entry.allowedAccounts) || []);
  put('channels', (entry && entry.allowedChannelIds) || []);
  put('playlists', (entry && entry.allowedPlaylists) || []);
  put('subreddits', (entry && entry.allowedSubreddits) || []);
  put('posts', (entry && entry.allowedRedditPosts) || []);
  put('hideUi', (entry && entry.hideUi) || []);
  put('grayscale', (entry && entry.grayscale) || null);
  put('noPasses', !!entry && entry.noPasses === true);
}

// `stored` is the raw storage values. Returns { flat, explicit }, where
// `explicit` names the settings this device has actually set: a default is not
// a choice, and must not be imposed on the account by a new install.
function syncFlatten(stored, platform) {
  const flat = {};
  const explicit = new Set();
  const domainLimits = stored.domainLimits || {};
  for (const domain of stored.blockedDomains || []) {
    if (typeof domain !== 'string' || !domain || domain.includes('|')) continue;
    const prefix = `site:${domain}`;
    flat[`${prefix}|blocked`] = true;
    syncEntryRules(prefix, domainLimits[domain], false, flat);
  }
  const appLimits = stored.appLimits || {};
  const apps = [...(stored.blockedApps || [])];
  // The iOS selection has an intention but is never in blockedApps.
  if (appLimits[IOS_APPS_TARGET] && !apps.includes(IOS_APPS_TARGET)) apps.push(IOS_APPS_TARGET);
  for (const app of apps) {
    const start = typeof app === 'string' && !app.includes('|') ? syncAppPrefix(app, platform) : null;
    if (!start) continue;
    const prefix = start + app;
    flat[`${prefix}|blocked`] = true;
    syncEntryRules(prefix, appLimits[app], true, flat);
    flat[`${prefix}|label`] = syncCanon(`${prefix}|label`, (stored.appLabels || {})[app] || '');
  }
  for (const name of SYNC_SETTING_KEYS) {
    const key = `set:${name}`;
    if (stored[name] !== undefined) explicit.add(key);
    // An untouched setting still has a value, the default, and a looser one
    // from the account has to wait against it like any other.
    flat[key] = syncCanon(key, stored[name] === undefined ? null : stored[name]);
  }
  return { flat, explicit };
}

// Whatever the cloud holds, reduced to values this code would have written.
// Unowned and unknown keys are kept as they are.
function syncCleanRemote(raw, platform) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let targets = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (!syncOwns(key, platform)) {
      if (/^(site:|app:|set:)/.test(key)) out[key] = value;
      continue;
    }
    if (!key.startsWith('set:')) {
      const target = key.slice(key.indexOf(':') + 1, key.lastIndexOf('|'));
      const ok = key.startsWith('site:') ? SYNC_DOMAIN_RE.test(target) && target.length <= 253
        : key.startsWith('app:ios:') ? target === `ios:${IOS_APPS_TARGET}`
          : SYNC_PACKAGE_RE.test(target.slice('android:'.length)) && target.length <= 263;
      if (!ok) continue;
      if (key.endsWith('|blocked') && ++targets > SYNC_MAX_TARGETS) continue;
    }
    const clean = syncCanon(key, value);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

function syncUnit(key) {
  return key.startsWith('set:') ? key : key.slice(0, key.lastIndexOf('|'));
}

// ---------------------------------------------------------------------------
// The merge
// ---------------------------------------------------------------------------
//
//   local, explicit   from syncFlatten
//   remote            from syncCleanRemote; {} when the account holds nothing
//   base              { local, remote } as they stood after the last sync, or
//                     null the first time
//
// Returns:
//   local    the values this device should hold now (never looser than before)
//   cloud    the values the account should hold
//   queue    loosenings asked for elsewhere:
//            { key, from, to } for one rule, { key: <unit>, from, remove: true }
//            for a target another device stopped blocking
function syncMerge({ local, explicit = new Set(), remote, base = null, platform }) {
  const next = { ...local };
  const cloud = {};
  const queue = [];
  const units = new Map();
  const note = (map) => {
    for (const key of Object.keys(map)) {
      if (!syncOwns(key, platform)) continue;
      const unit = syncUnit(key);
      if (!units.has(unit)) units.set(unit, new Set());
      units.get(unit).add(key);
    }
  };
  note(local);
  note(remote);
  if (base) { note(base.local); note(base.remote); }
  for (const [key, value] of Object.entries(remote)) {
    if (!syncOwns(key, platform)) cloud[key] = value;
  }

  const bl = base ? base.local : {};
  const br = base ? base.remote : {};
  const put = (map, key, value) => { if (value !== undefined) map[key] = value; };

  // Both sides hold a value: decide by who changed it since the last sync.
  const both = (key) => {
    const l = local[key];
    const r = remote[key];
    const known = base && bl[key] !== undefined && br[key] !== undefined;
    const localChanged = !known || !syncEqual(l, bl[key]);
    const remoteChanged = !known || !syncEqual(r, br[key]);
    if (!localChanged && !remoteChanged) { cloud[key] = r; return; }
    if (localChanged && !remoteChanged) { cloud[key] = l; return; }
    const met = syncMeet(key, l, r);
    if (!localChanged) {
      next[key] = met;
      cloud[key] = r;
      if (!syncEqual(met, r)) queue.push({ key, from: met, to: r });
      return;
    }
    // Both changed, or nothing to compare against. A free setting has no
    // stricter side: a first sync takes the account's (unless it is blank),
    // and a later clash keeps this device's.
    const value = syncIsFree(key) ? ((known || r === '') ? l : r) : met;
    next[key] = value;
    cloud[key] = value;
  };

  for (const [unit, keys] of units) {
    if (unit.startsWith('set:')) {
      const l = local[unit];
      const r = remote[unit];
      if (r === undefined) {
        // Only a real choice goes up.
        if (l !== undefined && (explicit.has(unit) || (base && !syncEqual(l, bl[unit])))) cloud[unit] = l;
        continue;
      }
      if (l === undefined) { next[unit] = r; cloud[unit] = r; continue; }
      const untouchedDefault = !explicit.has(unit) && (!base || syncEqual(l, bl[unit]));
      if (untouchedDefault) {
        const met = syncMeet(unit, l, r);
        next[unit] = met;
        cloud[unit] = r;
        // Once seen and queued, or cancelled, it is not asked for again.
        const seen = base && syncEqual(r, br[unit]);
        if (seen) next[unit] = l;
        else if (!syncEqual(met, r)) queue.push({ key: unit, from: met, to: r });
        continue;
      }
      both(unit);
      continue;
    }

    const marker = `${unit}|blocked`;
    // The iOS selection is never in a blocked list; its intention marks it.
    const here = local[marker] === true;
    const there = remote[marker] === true;
    const wasHere = bl[marker] === true;
    const wasThere = br[marker] === true;
    const localChanged = here !== wasHere || [...keys].some(k => !syncEqual(local[k], bl[k]));
    const remoteChanged = there !== wasThere || [...keys].some(k => !syncEqual(remote[k], br[k]));
    const push = () => { for (const k of keys) put(cloud, k, local[k]); };
    const pull = () => {
      for (const k of keys) { put(next, k, remote[k]); put(cloud, k, remote[k]); }
    };

    if (here && there) {
      for (const k of keys) {
        if (local[k] === undefined) { put(next, k, remote[k]); put(cloud, k, remote[k]); }
        else if (remote[k] === undefined) put(cloud, k, local[k]);
        else both(k);
      }
    } else if (here) {
      if (base && wasThere && !localChanged) {
        const from = {};
        for (const k of keys) put(from, k, local[k]);
        queue.push({ key: unit, from, remove: true });
      } else if (!base || !wasHere || localChanged) {
        push();
      }
      // else: removed elsewhere and already dealt with here. Stay blocked,
      // and say nothing to the account.
    } else if (there) {
      // Removed here (through this device's own gate) and unchanged there:
      // the removal goes up. Anything else adds it, which only tightens.
      if (!base || !wasHere || remoteChanged) pull();
    }
  }
  return { local: next, cloud, queue };
}

// Raw storage values carrying `flat`, changing only what differs from what is
// stored now, so untouched entries stay byte-identical. Returns only the keys
// that changed. `removed` lists units to drop outright.
function syncApply(stored, flat, platform, removed = []) {
  const current = syncFlatten(stored, platform).flat;
  const write = {};
  const lists = {
    blockedDomains: [...(stored.blockedDomains || [])],
    blockedApps: [...(stored.blockedApps || [])]
  };
  const maps = {
    domainLimits: { ...(stored.domainLimits || {}) },
    appLimits: { ...(stored.appLimits || {}) },
    appLabels: { ...(stored.appLabels || {}) }
  };
  const touched = new Set();
  const FIELD = {
    longer: 'longerAllowance', schedule: 'schedule', accounts: 'allowedAccounts',
    channels: 'allowedChannelIds', playlists: 'allowedPlaylists', subreddits: 'allowedSubreddits',
    posts: 'allowedRedditPosts', hideUi: 'hideUi', grayscale: 'grayscale', noPasses: 'noPasses',
    hideTab: 'hideTab'
  };

  for (const [key, value] of Object.entries(flat)) {
    if (!syncOwns(key, platform) || syncEqual(value, current[key])) continue;
    if (key.startsWith('set:')) {
      write[key.slice(4)] = value;
      continue;
    }
    const isApp = key.startsWith('app:');
    const target = syncUnit(key).replace(/^(site:|app:android:|app:ios:)/, '');
    const rule = key.slice(key.lastIndexOf('|') + 1);
    const mapName = isApp ? 'appLimits' : 'domainLimits';
    const listName = isApp ? 'blockedApps' : 'blockedDomains';
    if (rule === 'blocked') {
      if (target !== IOS_APPS_TARGET && !lists[listName].includes(target)) {
        lists[listName].push(target);
        touched.add(listName);
      }
      continue;
    }
    if (rule === 'label') {
      if (value) { maps.appLabels[target] = value; touched.add('appLabels'); }
      continue;
    }
    const entry = { ...(maps[mapName][target] || {}) };
    if (rule === 'intention') {
      delete entry.intentionMode;
      delete entry.dailyTimeMinutes;
      delete entry.maxGrants;
      delete entry.passMinutes;
      Object.assign(entry, value);
      if (value.intentionMode === 'opens') delete entry.intentionMode;
    } else if (rule === 'parts') {
      if (value) { entry.scope = value.scope; entry.parts = value.parts; }
      else { delete entry.scope; delete entry.parts; }
    } else {
      const field = FIELD[rule];
      const empty = value === null || value === false || (Array.isArray(value) && !value.length);
      if (empty) delete entry[field];
      else entry[field] = value;
    }
    maps[mapName][target] = entry;
    touched.add(mapName);
  }

  for (const unit of removed) {
    const isApp = unit.startsWith('app:');
    const target = unit.replace(/^(site:|app:android:|app:ios:)/, '');
    const mapName = isApp ? 'appLimits' : 'domainLimits';
    const listName = isApp ? 'blockedApps' : 'blockedDomains';
    lists[listName] = lists[listName].filter(t => t !== target);
    delete maps[mapName][target];
    touched.add(listName);
    touched.add(mapName);
    if (isApp) { delete maps.appLabels[target]; touched.add('appLabels'); }
  }

  for (const name of touched) write[name] = lists[name] || maps[name];
  return write;
}
