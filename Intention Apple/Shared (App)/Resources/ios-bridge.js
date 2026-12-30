(function() {
  if (window.chrome && window.chrome.runtime && window.chrome.runtime.sendMessage) {
    return; // Already injected
  }

  // Injected into the visible options.html WKWebView (see ViewController.swift's
  // setUpNativeBridge()) — in the iPhone app and the Mac app alike. Only needs to shim chrome.runtime.sendMessage/getURL —
  // options.js never touches chrome.storage directly, it always goes through
  // sendBg() -> chrome.runtime.sendMessage() to background.js, which in this
  // app-hosted context runs in the hidden WKWebView owned by BackgroundJSHost.
  // Set by ViewController just before this script runs. The class lets
  // options.css size the page for a resizable desktop window rather than a
  // phone, without any shared JS needing to know which app it is in.
  const platform = window.__intentionPlatform === 'mac' ? 'mac' : 'ios';
  document.documentElement.classList.add('platform-' + platform);

  window.IntentionCallbacks = {
    _nextId: 1,
    _registry: {},
    register: function(callback) {
      if (!callback) return "";
      const id = "cb_" + (this._nextId++);
      this._registry[id] = callback;
      return id;
    },
    invoke: function(id, payloadJson) {
      if (this._registry[id]) {
        try {
          const parsed = payloadJson ? JSON.parse(payloadJson).value : null;
          this._registry[id](parsed);
        } catch (e) {
          console.error("[IntentionBridge] Error invoking callback " + id, e);
          this._registry[id](null);
        }
        delete this._registry[id];
      }
    }
  };

  function storageCall(type, payload, callback) {
    const cbId = window.IntentionCallbacks.register(callback);
    window.webkit.messageHandlers.intentionNative.postMessage(Object.assign({
      type: type,
      callbackId: cbId
    }, payload || {}));
  }

  window.chrome = {
    storage: {
      local: {
        get: function(keys, callback) {
          const k = typeof keys === 'string' ? [keys] : (Array.isArray(keys) ? keys : []);
          storageCall('getStorage', { keys: k }, callback);
        },
        set: function(items, callback) {
          storageCall('setStorage', { items: items || {} }, callback);
        },
        remove: function(keys, callback) {
          const k = typeof keys === 'string' ? [keys] : (Array.isArray(keys) ? keys : []);
          storageCall('removeStorage', { keys: k }, callback);
        },
        clear: function(callback) {
          storageCall('clearStorage', null, callback);
        }
      }
    },
    runtime: {
      sendMessage: function(message, callback) {
        const cbId = window.IntentionCallbacks.register(callback);
        window.webkit.messageHandlers.intentionNative.postMessage({
          type: 'sendMessage',
          message: message,
          callbackId: cbId
        });
      },
      getURL: function(path) {
        return path;
      },
      lastError: null
    }
  };

  // Native Screen Time app blocking (FamilyControls). The selection itself is
  // opaque and stays native; the web layer only sees counts and status.
  function screenTimeCall(action, extra, callback) {
    const cbId = window.IntentionCallbacks.register(callback);
    window.webkit.messageHandlers.intentionNative.postMessage(Object.assign({
      type: 'screenTime',
      action: action,
      callbackId: cbId
    }, extra || {}));
  }

  // In-app purchases (StoreKit 2, IntentionStore.swift). The presence of this
  // object is what puts billing.js into 'store' mode, where the subscription is
  // the only thing on offer and it can only be bought through Apple.
  function billingCall(action, extra, callback) {
    const cbId = window.IntentionCallbacks.register(callback);
    window.webkit.messageHandlers.intentionNative.postMessage(Object.assign({
      type: 'billing',
      action: action,
      callbackId: cbId
    }, extra || {}));
  }

  // Safari Web Extension enablement. iOS can neither flip that switch nor
  // link straight to the page it lives on, so this exposes: "has Safari
  // actually run the extension recently" (a heartbeat, see ViewController),
  // the exact Settings path for this iOS version, a way to jump to the
  // Settings app (openSettingsURLString — close, not exact), and a way out to
  // Safari to trigger the heartbeat once it's on — enough for the setup
  // wizard to guide the steps it can't perform itself.
  function extensionCall(action, extra, callback) {
    const cbId = window.IntentionCallbacks.register(callback);
    window.webkit.messageHandlers.intentionNative.postMessage(Object.assign({
      type: 'extension',
      action: action,
      callbackId: cbId
    }, extra || {}));
  }

  window.intentionExtension = {
    // Resolves { active, platform: 'ios' | 'mac', settingsPath, lastSeenAt }.
    status: function(callback) { extensionCall('status', null, callback); },
    openSettings: function(callback) { extensionCall('openSettings', null, callback); },
    openSafari: function(callback) { extensionCall('openSafari', null, callback); },
    // Lets the web layer own the enable-the-extension prompt during setup, so
    // the native banner doesn't say the same thing over the top of it.
    setSetupComplete: function(value, callback) { extensionCall('setSetupComplete', { value: !!value }, callback); },
    // Mac only: "Open Intention at login" (SMAppService). Each resolves
    // { available, enabled, requiresApproval }.
    loginItem: function(callback) { extensionCall('loginItem', null, callback); },
    setLoginItem: function(enabled, callback) { extensionCall('setLoginItem', { enabled: !!enabled }, callback); },
    openLoginItemsSettings: function(callback) { extensionCall('openLoginItemsSettings', null, callback); }
  };

  // Signing in: Sign in with Apple's sheet, and the system's authentication
  // session for Google. Never this web view.
  function authCall(action, extra, callback) {
    const cbId = window.IntentionCallbacks.register(callback);
    window.webkit.messageHandlers.intentionNative.postMessage(Object.assign({
      type: 'auth',
      action: action,
      callbackId: cbId
    }, extra || {}));
  }

  window.intentionAuth = {
    platform: 'apple',
    apple: function(args, callback) { authCall('apple', { nonce: args.nonce }, callback); },
    webAuth: function(args, callback) { authCall('webAuth', { url: args.url, scheme: args.scheme }, callback); }
  };

  window.intentionBilling = {
    products: function(callback) { billingCall('products', null, callback); },
    purchase: function(productId, callback) { billingCall('purchase', { productId: productId }, callback); },
    restore: function(callback) { billingCall('restore', null, callback); },
    redeem: function(callback) { billingCall('redeem', null, callback); },
    accountToken: function(callback) { billingCall('accountToken', null, callback); },
    status: function(callback) { billingCall('status', null, callback); },
    manage: function(callback) { billingCall('manage', null, callback); }
  };

  // The Mac has no Screen Time API for third-party apps. Leaving this object
  // off is what keeps every app-blocking card and wizard step out of the Mac
  // window (HAS_IOS_APP_BLOCKING in options.js).
  if (platform === 'mac') return;

  window.intentionScreenTime = {
    status: function(callback) { screenTimeCall('status', null, callback); },
    authorize: function(callback) { screenTimeCall('authorize', null, callback); },
    pickApps: function(callback) { screenTimeCall('pickApps', null, callback); },
    // This app's page in Settings, for after the Screen Time prompt was declined.
    openSettings: function(callback) { screenTimeCall('openSettings', null, callback); },
    grantPass: function(minutes, callback) { screenTimeCall('grantPass', { minutes: minutes }, callback); },
    // Puts the shields back before the pass runs out. The caller ends the
    // session in the shared worker, which is what records it.
    endPass: function(callback) { screenTimeCall('endPass', null, callback); },
    clear: function(callback) { screenTimeCall('clear', null, callback); },
    // Aggregate-only (no per-app breakdown -- Family Controls keeps app
    // identity opaque outside Apple's own UI). Resolves { minutesByDate }.
    getAppUsageReport: function(callback) { screenTimeCall('getAppUsageReport', null, callback); }
  };
})();
