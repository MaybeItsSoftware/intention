(function() {
  if (window.chrome && window.chrome.runtime && window.chrome.runtime.sendMessage) {
    return; // Already injected (or running in a real browser extension)
  }

  // Origin- and main-frame-scoped WebMessageListener injected by
  // StudyPlayerActivity via WebViewCompat.addWebMessageListener. Never present
  // in cross-origin iframes (such as the embedded YouTube player).
  const port = typeof IntentionStudyPlayerPort !== 'undefined'
    ? IntentionStudyPlayerPort
    : window.IntentionStudyPlayerPort;
  if (!port || typeof port.postMessage !== 'function') {
    return;
  }

  let nextId = 1;
  const pending = Object.create(null);

  function handlePortMessage(event) {
    let payload;
    try {
      const raw = event && event.data;
      payload = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) {
      return;
    }
    if (!payload || typeof payload !== 'object') return;
    const id = payload.id;
    if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(pending, id)) return;
    const cb = pending[id];
    delete pending[id];
    try {
      cb(payload);
    } catch (e) {
      console.error('[StudyPlayerBridge] Callback error for ' + id, e);
    }
  }

  if (typeof port.addEventListener === 'function') {
    port.addEventListener('message', handlePortMessage);
  } else {
    port.onmessage = handlePortMessage;
  }

  function postWithReply(body, onReply) {
    const id = 'sp_' + (nextId++);
    if (typeof onReply === 'function') {
      pending[id] = onReply;
    }
    port.postMessage(JSON.stringify({ ...body, id }));
  }

  function postOneWay(body) {
    port.postMessage(JSON.stringify(body));
  }

  // Minimal chrome.runtime shim for study-player.html (study-player.js,
  // gate-ui.js, report.js). Deliberately omits chrome.storage, chrome.alarms,
  // window.intentionBilling, and window.intentionApps.
  window.chrome = {
    runtime: {
      lastError: null,
      sendMessage: function(message, callback) {
        if (typeof callback === 'function') {
          postWithReply({ op: 'sendMessage', message: message }, function(reply) {
            if (!reply || reply.ok === false) {
              const errMsg = (reply && reply.error) || 'Message rejected';
              window.chrome.runtime.lastError = { message: errMsg };
              try {
                callback(undefined);
              } finally {
                window.chrome.runtime.lastError = null;
              }
              return;
            }
            window.chrome.runtime.lastError = null;
            callback(reply.data);
          });
        } else {
          postOneWay({ op: 'sendMessage', message: message });
        }
      }
    }
  };

  window.intentionStudyPlayer = {
    getSharedPayload: function() {
      return new Promise(function(resolve) {
        postWithReply({ op: 'getSharedPayload' }, function(reply) {
          resolve(reply && reply.ok ? reply.data : null);
        });
      });
    },
    setPlaybackActive: function(active, videoId, domain) {
      postOneWay({
        op: 'setPlaybackActive',
        active: !!active,
        videoId: String(videoId || ''),
        domain: String(domain || '')
      });
    },
    closePlayer: function() {
      postOneWay({ op: 'closePlayer' });
    },
    openFallbackUrl: function(url) {
      postOneWay({ op: 'openFallbackUrl', url: String(url || '') });
    }
  };
})();
