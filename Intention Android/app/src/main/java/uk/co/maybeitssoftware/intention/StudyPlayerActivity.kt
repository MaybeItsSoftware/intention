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
import android.webkit.JavascriptInterface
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
 */
class StudyPlayerActivity : AppCompatActivity() {

    companion object {
        private const val TAG = "StudyPlayerActivity"
        private const val PLAYER_HOST = "maybeitssoftware.co.uk"
        private const val PLAYER_ORIGIN = "https://$PLAYER_HOST"
        private const val PLAYER_PATH_PREFIX = "/intention-study-player/"
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var fullscreenContainer: FrameLayout

    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null

    @Volatile private var activeVideoId: String = ""
    @Volatile private var activeSessionDomain: String = ""
    @Volatile private var promotedToFallback: Boolean = false
    @Volatile private var sharedPayloadJson: String = "{}"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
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

        rootContainer = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(paperColor)
        }

        webView = WebView(this).apply {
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

        fullscreenContainer = FrameLayout(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.BLACK)
            visibility = View.GONE
        }

        rootContainer.addView(webView)
        rootContainer.addView(fullscreenContainer)
        setContentView(rootContainer)

        ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            insets
        }

        BackgroundJsHelper.init(applicationContext)
        BillingManager.init(applicationContext)

        webView.addJavascriptInterface(WebAppInterface(this, webView) {
            closePlayerNow()
        }, "AndroidInterface")
        webView.addJavascriptInterface(StudyPlayerBridge(), "StudyPlayerInterface")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val url = request?.url?.toString() ?: return null
                val assetPath = StudyPlayerLink.assetPathForLocalUrl(url, PLAYER_HOST, PLAYER_PATH_PREFIX)
                    ?: return null
                return serveLocalAsset(assetPath)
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

        webView.webChromeClient = object : WebChromeClient() {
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
                fullscreenContainer.removeAllViews()
                fullscreenContainer.addView(
                    view,
                    FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                )
                fullscreenContainer.visibility = View.VISIBLE
                webView.visibility = View.GONE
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
                webView.evaluateJavascript("window.onStudyPlayerBack ? (window.onStudyPlayerBack(), true) : false") { result ->
                    if (result != "true") closePlayerNow()
                }
            }
        }

        loadSharedIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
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
        webView.onResume()
        webView.evaluateJavascript("window.onStudyPlayerResume && window.onStudyPlayerResume()", null)
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        exitCustomView()
        endActiveSessionIfNeeded()
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        try {
            webView.loadUrl("about:blank")
            webView.destroy()
        } catch (e: Exception) {
            Log.w(TAG, "Error destroying StudyPlayer WebView", e)
        }
        super.onDestroy()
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
        webView.loadUrl(pageUrl)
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
                val injected = html.replace("<head>", "<head><script src=\"android-bridge.js\"></script>")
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
        fullscreenContainer.removeView(current)
        fullscreenContainer.visibility = View.GONE
        webView.visibility = View.VISIBLE
        try {
            customViewCallback?.onCustomViewHidden()
        } catch (e: Exception) {
            Log.w(TAG, "Error hiding custom fullscreen view", e)
        }
        customViewCallback = null
        WindowCompat.getInsetsController(window, window.decorView).show(WindowInsetsCompat.Type.systemBars())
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

    private fun openFallbackInBrowser(rawUrl: String) {
        val parsed = StudyPlayerLink.parseYouTubeVideoUrl(rawUrl) ?: return
        val uri = Uri.parse(parsed.canonicalUrl)
        promotedToFallback = true
        activeSessionDomain = ""
        activeVideoId = ""
        mainHandler.post {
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
    }

    private inner class StudyPlayerBridge {
        @JavascriptInterface
        fun getSharedPayload(): String = sharedPayloadJson

        @JavascriptInterface
        fun setPlaybackActive(active: Boolean, videoId: String, domain: String) {
            activeVideoId = if (active) videoId.trim() else ""
            activeSessionDomain = if (active) domain.trim() else ""
            mainHandler.post {
                if (active) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }
        }

        @JavascriptInterface
        fun closePlayer() {
            closePlayerNow()
        }

        @JavascriptInterface
        fun openFallbackUrl(url: String) {
            openFallbackInBrowser(url)
        }
    }
}
