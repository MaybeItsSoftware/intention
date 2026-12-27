package uk.co.maybeitssoftware.intention

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayInputStream

/**
 * Android "Watch with Intention" share target (`ACTION_SEND`, `text/plain`).
 *
 * Receives a shared YouTube link, serves `shared/study-player.html` from APK
 * assets on a real HTTPS origin (so YouTube's `youtube-nocookie.com/embed`
 * accepts the Referer/origin header and `postMessage` API without Error 153),
 * and runs the exact same Layer 0 / Layer 1 / Layer 2 / Layer 3 judging and
 * pass rules as the web extension through `BackgroundJsHelper`.
 *
 * Security boundary: this WebView embeds third-party YouTube iframes, so it
 * NEVER calls `addJavascriptInterface`. All communication with the local
 * player page goes over `WebViewCompat.addWebMessageListener` scoped to
 * [PLAYER_ORIGIN] and verified to come from the main frame, with every
 * operation, background action, and fallback URL validated by
 * [StudyPlayerBridgePolicy]. If `WEB_MESSAGE_LISTENER` is unsupported on the
 * device's WebView, the activity fails closed by opening the video in the
 * browser and finishing.
 */
class StudyPlayerActivity : AppCompatActivity() {

    companion object {
        private const val TAG = "StudyPlayerActivity"
        private const val PLAYER_HOST = "maybeitssoftware.co.uk"
        private const val PLAYER_ORIGIN = "https://$PLAYER_HOST"
        private const val PLAYER_PATH_PREFIX = "/intention-study-player/"
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var rootContainer: FrameLayout? = null
    private var webView: WebView? = null
    private var fullscreenContainer: FrameLayout? = null

    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null

    @Volatile private var activeVideoId: String = ""
    @Volatile private var activeSessionDomain: String = ""
    @Volatile private var promotedToFallback: Boolean = false
    @Volatile private var sharedPayloadJson: String = "{}"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Fail closed on WebView builds that lack origin-scoped WebMessageListener:
        // never fall back to addJavascriptInterface, which would expose bridges
        // to the embedded YouTube iframe.
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            Log.w(TAG, "WEB_MESSAGE_LISTENER unsupported; opening shared video in browser and finishing")
            failClosedToBrowser(intent)
            return
        }

        enableEdgeToEdge()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
        }

        val palette = HousePalette.of(this)
        val paperColor = Color.parseColor(palette.paper)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !palette.dark
            isAppearanceLightNavigationBars = !palette.dark
        }

        val root = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(paperColor)
        }

        val wv = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(paperColor)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.mediaPlaybackRequiresUserGesture = false
            settings.setSupportMultipleWindows(true)
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.cacheMode = WebSettings.LOAD_DEFAULT
        }

        val fsContainer = FrameLayout(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.BLACK)
            visibility = View.GONE
        }

        root.addView(wv)
        root.addView(fsContainer)
        rootContainer = root
        webView = wv
        fullscreenContainer = fsContainer
        setContentView(root)

        // Pad the root FrameLayout rather than the WebView itself: Android
        // WebView ignores View padding when rendering web content, so padding
        // the WebView left the header behind the status bar. The root holds
        // the page's paper colour in both themes so the bar strips match, and
        // drops its padding while fullscreen video hides the system bars.
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            if (customView != null) {
                view.setPadding(0, 0, 0, 0)
            } else {
                val bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
                )
                val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
                view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            }
            insets
        }

        BackgroundJsHelper.init(applicationContext)

        WebViewCompat.addWebMessageListener(
            wv,
            StudyPlayerBridgePolicy.BRIDGE_OBJECT_NAME,
            setOf(PLAYER_ORIGIN)
        ) { _, message, sourceOrigin, isMainFrame, replyProxy ->
            if (!StudyPlayerBridgePolicy.isTrustedCaller(
                    sourceOrigin = sourceOrigin.toString(),
                    isMainFrame = isMainFrame,
                    expectedOrigin = PLAYER_ORIGIN
                )
            ) {
                Log.w(TAG, "Rejected bridge message from untrusted frame: origin=$sourceOrigin main=$isMainFrame")
                return@addWebMessageListener
            }
            handleBridgeMessage(message.data, replyProxy)
        }

        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val url = request?.url?.toString() ?: return null
                val assetPath = StudyPlayerLink.assetPathForLocalUrl(url, PLAYER_HOST, PLAYER_PATH_PREFIX)
                if (assetPath != null) return serveLocalAsset(assetPath) ?: notFound()
                // Anything else on the trusted origin is answered here, never
                // fetched from the live site (the bridge trusts this origin).
                return if (StudyPlayerLink.isPlayerHost(url, PLAYER_HOST)) notFound() else null
            }

            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val url = request?.url?.toString()
                val allowed = StudyPlayerLink.isAllowedEmbedNavigation(
                    url = url,
                    isMainFrame = request?.isForMainFrame == true,
                    currentVideoId = activeVideoId,
                    playerOrigin = PLAYER_ORIGIN,
                    playerPathPrefix = PLAYER_PATH_PREFIX
                )
                return !allowed
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: android.os.Message?
            ): Boolean {
                // Block target="_blank" links out of the embedded YouTube player
                // (e.g. "Watch on YouTube" logo taps) so playback stays inside
                // Intention's distraction-free player.
                return false
            }

            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (view == null) return
                if (customView != null) {
                    callback?.onCustomViewHidden()
                    return
                }
                customView = view
                customViewCallback = callback
                rootContainer?.setPadding(0, 0, 0, 0)
                fullscreenContainer?.apply {
                    removeAllViews()
                    addView(
                        view,
                        FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                        )
                    )
                    visibility = View.VISIBLE
                }
                webView?.visibility = View.GONE
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    hide(WindowInsetsCompat.Type.systemBars())
                    systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                }
            }

            override fun onHideCustomView() {
                exitCustomView()
            }
        }

        onBackPressedDispatcher.addCallback(this) {
            if (customView != null) {
                exitCustomView()
            } else {
                val currentWebView = webView
                if (currentWebView == null) {
                    closePlayerNow()
                } else {
                    currentWebView.evaluateJavascript("window.onStudyPlayerBack ? (window.onStudyPlayerBack(), true) : false") { result ->
                        if (result != "true") closePlayerNow()
                    }
                }
            }
        }

        loadSharedIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (webView == null) {
            failClosedToBrowser(intent)
            return
        }
        exitCustomView()
        endActiveSessionIfNeeded()
        loadSharedIntent(intent)
    }

    override fun onStart() {
        super.onStart()
        SessionOverlay.hide(applicationContext)
    }

    override fun onResume() {
        super.onResume()
        webView?.onResume()
        webView?.evaluateJavascript("window.onStudyPlayerResume && window.onStudyPlayerResume()", null)
    }

    override fun onPause() {
        webView?.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        exitCustomView()
        endActiveSessionIfNeeded()
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        webView?.let { wv ->
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                try {
                    WebViewCompat.removeWebMessageListener(wv, StudyPlayerBridgePolicy.BRIDGE_OBJECT_NAME)
                } catch (e: Exception) {
                    Log.w(TAG, "Error removing StudyPlayer WebMessageListener", e)
                }
            }
            try {
                wv.loadUrl("about:blank")
                wv.destroy()
            } catch (e: Exception) {
                Log.w(TAG, "Error destroying StudyPlayer WebView", e)
            }
        }
        webView = null
        super.onDestroy()
    }

    private fun failClosedToBrowser(source: Intent?) {
        val parsed = StudyPlayerLink.extractFromSharedText(
            source?.getStringExtra(Intent.EXTRA_TEXT),
            source?.getStringExtra(Intent.EXTRA_SUBJECT)
        )
        if (parsed == null || !openFallbackInBrowser(parsed.canonicalUrl)) {
            finish()
        }
    }

    private fun handleBridgeMessage(rawJson: String?, replyProxy: JavaScriptReplyProxy) {
        when (val req = StudyPlayerBridgePolicy.parseBridgeRequest(rawJson)) {
            is StudyPlayerBridgePolicy.BridgeRequest.GetSharedPayload -> {
                val data = try {
                    JSONObject(sharedPayloadJson)
                } catch (e: Exception) {
                    JSONObject()
                }
                sendReply(
                    replyProxy,
                    JSONObject()
                        .put("id", req.id)
                        .put("ok", true)
                        .put("data", data)
                )
            }
            is StudyPlayerBridgePolicy.BridgeRequest.SetPlaybackActive -> {
                activeVideoId = if (req.active) req.videoId else ""
                activeSessionDomain = if (req.active) req.domain else ""
                mainHandler.post {
                    if (req.active) {
                        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    } else {
                        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    }
                }
            }
            is StudyPlayerBridgePolicy.BridgeRequest.ClosePlayer -> {
                closePlayerNow()
            }
            is StudyPlayerBridgePolicy.BridgeRequest.OpenFallbackUrl -> {
                val opened = openFallbackInBrowser(req.safeUrl)
                if (req.id != null) {
                    sendReply(
                        replyProxy,
                        JSONObject()
                            .put("id", req.id)
                            .put("ok", opened)
                            .apply { if (!opened) put("error", "Could not open fallback URL") }
                    )
                }
            }
            is StudyPlayerBridgePolicy.BridgeRequest.SendMessage -> {
                handleRuntimeDecision(req.id, req.decision, replyProxy)
            }
            is StudyPlayerBridgePolicy.BridgeRequest.Rejected -> {
                Log.w(TAG, "Rejected study player bridge request: ${req.reason}")
                if (req.id != null) {
                    sendReply(
                        replyProxy,
                        JSONObject()
                            .put("id", req.id)
                            .put("ok", false)
                            .put("error", req.reason)
                    )
                }
            }
        }
    }

    private fun handleRuntimeDecision(
        id: String?,
        decision: StudyPlayerBridgePolicy.RuntimeDecision,
        replyProxy: JavaScriptReplyProxy
    ) {
        when (decision) {
            is StudyPlayerBridgePolicy.RuntimeDecision.ClosePlayer -> {
                closePlayerNow()
                if (id != null) {
                    sendReply(
                        replyProxy,
                        JSONObject()
                            .put("id", id)
                            .put("ok", true)
                            .put("data", JSONObject().put("ok", true))
                    )
                }
            }
            is StudyPlayerBridgePolicy.RuntimeDecision.OpenOptions -> {
                openOptions(decision.section)
                if (id != null) {
                    sendReply(
                        replyProxy,
                        JSONObject()
                            .put("id", id)
                            .put("ok", true)
                            .put("data", JSONObject().put("ok", true))
                    )
                }
            }
            is StudyPlayerBridgePolicy.RuntimeDecision.ForwardToBackground -> {
                BackgroundJsHelper.sendMessage(decision.messageJson) { response ->
                    if (id != null) {
                        val sanitized = StudyPlayerBridgePolicy.sanitizeBackgroundResponse(
                            action = decision.action,
                            responseJson = response
                        )
                        sendReply(
                            replyProxy,
                            JSONObject()
                                .put("id", id)
                                .put("ok", true)
                                .put("data", sanitized)
                        )
                    }
                }
            }
            is StudyPlayerBridgePolicy.RuntimeDecision.Reject -> {
                Log.w(TAG, "Rejected study player runtime message: ${decision.reason}")
                if (id != null) {
                    sendReply(
                        replyProxy,
                        JSONObject()
                            .put("id", id)
                            .put("ok", false)
                            .put("error", decision.reason)
                    )
                }
            }
        }
    }

    private fun sendReply(replyProxy: JavaScriptReplyProxy, payload: JSONObject) {
        val serialized = payload.toString()
        val deliver = {
            if (!isFinishing && !isDestroyed) {
                try {
                    replyProxy.postMessage(serialized)
                } catch (e: Exception) {
                    Log.w(TAG, "Could not post bridge reply", e)
                }
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            deliver()
        } else {
            mainHandler.post(deliver)
        }
    }

    private fun loadSharedIntent(source: Intent?) {
        activeVideoId = ""
        activeSessionDomain = ""
        promotedToFallback = false
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val sharedText = source?.getStringExtra(Intent.EXTRA_TEXT)
        val subject = source?.getStringExtra(Intent.EXTRA_SUBJECT)
        val parsed = StudyPlayerLink.extractFromSharedText(sharedText, subject)

        val payload = JSONObject().apply {
            put("rawText", sharedText ?: "")
            put("subject", subject ?: "")
            if (parsed != null) put("parsed", parsed.toJson())
        }
        sharedPayloadJson = payload.toString()

        val pageUrl = buildString {
            append(PLAYER_ORIGIN).append(PLAYER_PATH_PREFIX).append("study-player.html")
            if (parsed != null) {
                append("?url=").append(Uri.encode(parsed.canonicalUrl))
                if (parsed.startSeconds > 0) append("&start=").append(parsed.startSeconds)
            }
        }
        webView?.loadUrl(pageUrl)
    }

    private fun serveLocalAsset(assetPath: String): WebResourceResponse? {
        return try {
            val mime = mimeTypeFor(assetPath)
            val encoding = if (mime.startsWith("text/") || mime == "application/javascript" || mime == "image/svg+xml") {
                "UTF-8"
            } else {
                null
            }
            val stream = if (assetPath == "study-player.html") {
                val html = assets.open(assetPath).bufferedReader().use { it.readText() }
                val injected = html.replace("<head>", "<head><script src=\"study-player-bridge.js\"></script>")
                ByteArrayInputStream(injected.toByteArray(Charsets.UTF_8))
            } else {
                assets.open(assetPath)
            }
            WebResourceResponse(mime, encoding, 200, "OK", mapOf("Cache-Control" to "no-store"), stream)
        } catch (e: Exception) {
            Log.w(TAG, "Missing study player asset: $assetPath", e)
            null
        }
    }

    private fun notFound(): WebResourceResponse =
        WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(ByteArray(0)))

    private fun mimeTypeFor(path: String): String = when (path.substringAfterLast('.', "").lowercase()) {
        "html" -> "text/html"
        "js" -> "application/javascript"
        "css" -> "text/css"
        "woff2" -> "font/woff2"
        "png" -> "image/png"
        "svg" -> "image/svg+xml"
        else -> "application/octet-stream"
    }

    private fun exitCustomView() {
        val current = customView ?: return
        customView = null
        fullscreenContainer?.removeView(current)
        fullscreenContainer?.visibility = View.GONE
        webView?.visibility = View.VISIBLE
        try {
            customViewCallback?.onCustomViewHidden()
        } catch (e: Exception) {
            Log.w(TAG, "Error hiding custom fullscreen view", e)
        }
        customViewCallback = null
        WindowCompat.getInsetsController(window, window.decorView).show(WindowInsetsCompat.Type.systemBars())
        rootContainer?.let { ViewCompat.requestApplyInsets(it) }
    }

    private fun endActiveSessionIfNeeded() {
        val domain = activeSessionDomain
        if (domain.isEmpty() || promotedToFallback) return
        activeSessionDomain = ""
        activeVideoId = ""
        val message = JSONObject()
            .put("action", "endSession")
            .put("domain", domain)
            .put("reason", "fulfilled")
            .put("studyPlayer", true)
            .toString()
        BackgroundJsHelper.sendMessage(message) {}
    }

    private fun closePlayerNow() {
        mainHandler.post {
            exitCustomView()
            activeSessionDomain = ""
            activeVideoId = ""
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            finish()
        }
    }

    private fun openOptions(section: String?) {
        val target = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (!section.isNullOrEmpty()) putExtra(MainActivity.EXTRA_SECTION, section)
        }
        mainHandler.post {
            exitCustomView()
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            try {
                startActivity(target)
            } catch (e: Exception) {
                Log.w(TAG, "Could not open MainActivity", e)
            }
            finish()
        }
    }

    private fun openFallbackInBrowser(rawUrl: String): Boolean {
        val safeUrl = StudyPlayerBridgePolicy.validateFallbackUrl(rawUrl) ?: return false
        val uri = Uri.parse(safeUrl)
        promotedToFallback = true
        activeSessionDomain = ""
        activeVideoId = ""
        val launch = {
            exitCustomView()
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            val browserIntent = Intent(Intent.ACTION_VIEW, uri).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            // Prefer a real web browser over the native YouTube app when one
            // is available so PassScope.kt can still enforce per-video pinning.
            val probe = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com"))
            val browserPkg = packageManager.queryIntentActivities(probe, 0)
                .map { it.activityInfo.packageName }
                .firstOrNull { it != packageName && it != "com.google.android.youtube" }
            if (browserPkg != null) browserIntent.`package` = browserPkg
            try {
                startActivity(browserIntent)
            } catch (e: Exception) {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } catch (e2: Exception) {
                    Log.w(TAG, "Could not open fallback URL", e2)
                }
            }
            finish()
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            launch()
        } else {
            mainHandler.post(launch)
        }
        return true
    }
}
