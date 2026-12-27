package uk.co.maybeitssoftware.intention

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.TextView
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : AppCompatActivity() {

    // House neutrals for the screens drawn in code — the accessibility gate,
    // its disclosure, the overlay and battery prompts — in whichever theme the
    // phone is in. They used to be the dark set always.
    private val palette get() = HousePalette.of(this)
    private val COLOR_SURFACE get() = palette.raised
    private val COLOR_BORDER get() = palette.border
    private val COLOR_TEXT get() = palette.text
    private val COLOR_MUTED get() = palette.muted
    // Amber as text or hairline-adjacent label colour: legible on chalk too.
    private val COLOR_AMBER get() = palette.warningText

    companion object {
        // The accents keep their hex in both themes; the neutrals follow the
        // system theme (see the instance getters below and HousePalette).
        private const val COLOR_AZURE = "#007fff"
        private const val COLOR_AZURE_FILL = "#1a007fff"
        private const val COLOR_AZURE_BORDER = "#66007fff"
        // Amber is the warning role: pending, caution, "this is not working the
        // way you asked". Same tinted-fill-plus-stronger-border treatment the
        // azure card uses, never a solid block.
        private const val COLOR_AMBER_FILL = "#1affbf00"
        private const val COLOR_AMBER_BORDER = "#66ffbf00"
        private const val REQUEST_POST_NOTIFICATIONS = 0x1973
        // See refreshAccessibilityState.
        private const val GATE_RECHECK_MS = 2_000L
        private const val SETUP_STEPS = "1.  Tap the button below and agree\n\n" +
            "2.  Find Intention in the list (on Samsung it's under \"Installed apps\", on others sometimes \"Downloaded apps\") and turn it on\n\n" +
            "3.  Tap \"Allow\". Intention reopens by itself"

        // "Open the leaving conversation rather than the settings page you
        // were going to open anyway." Set by IntentionAccessibilityService
        // when it sees Settings showing Intention's own App info page or the
        // Accessibility entry for its service, and by nothing else.
        //
        // It becomes `?leave=1` on the options URL, which is the address the
        // browser build's own interposition opens (background.js's
        // interposeOnRemovalSurface). options.js reads the query string, not
        // the Intent, so there is exactly one leaving flow and this is one of
        // its two doors.
        const val EXTRA_LEAVE = "leave"

        // The section deep link, e.g. from the chat's "invalid API key" error.
        const val EXTRA_SECTION = "section"
        // Deep link from NewAppPrompt notification: prompts the user inline on
        // the Blocked apps card to put a newly installed app behind an intention.
        const val EXTRA_NEW_APP_PKG = "new_app_pkg"
        const val EXTRA_NEW_APP_LABEL = "new_app_label"

        // "Bring me back here once the switch is on." Written when the
        // disclosure's Agree sends the user to Settings, read once by
        // IntentionAccessibilityService.onServiceConnected. Native-only, so
        // kept out of intention_prefs, which the background WebView owns.
        private const val SETUP_PREFS = "intention_setup"
        private const val STATE_DISCLOSURE_SHOWN = "a11y_disclosure_shown"
        private const val KEY_RETURN_REQUESTED_AT = "a11y_return_requested_at"
        private const val RETURN_WINDOW_MS = 10 * 60 * 1000L

        fun requestReturn(context: Context) {
            context.getSharedPreferences(SETUP_PREFS, Context.MODE_PRIVATE).edit()
                .putLong(KEY_RETURN_REQUESTED_AT, System.currentTimeMillis()).apply()
        }

        // True at most once per request, and only inside the window.
        fun takeReturnRequest(context: Context): Boolean {
            val prefs = context.getSharedPreferences(SETUP_PREFS, Context.MODE_PRIVATE)
            val at = prefs.getLong(KEY_RETURN_REQUESTED_AT, 0L)
            if (at == 0L) return false
            prefs.edit().remove(KEY_RETURN_REQUESTED_AT).apply()
            val age = System.currentTimeMillis() - at
            return age in 0..RETURN_WINDOW_MS
        }
    }

    private lateinit var webView: WebView
    private lateinit var accessibilityGate: View
    // The pass timer's permission prompt. Unlike the accessibility gate this
    // blocks nothing: it is an offer, dismissible for the session, and gone for
    // good once the permission is granted.
    private lateinit var overlayPrompt: View
    private var overlayPromptDismissed = false
    // "Keep blocking on": battery optimisation still applies to this app, so
    // a phone like Samsung's can put it to sleep and switch it off. Dismissed
    // for one visit only — it is the fix for blocking silently stopping.
    private lateinit var batteryPrompt: View
    private var batteryPromptDismissed = false
    private var notificationPermissionAsked = false
    private lateinit var rootLayout: android.widget.LinearLayout

    // The "we can't tell which part of this app you're in" card. Unlike the
    // overlay prompt this is not an offer — it is a report that a rule the user
    // wrote is not being honoured the way they wrote it (see the degradation
    // rules at the head of AppParts.kt), so it is worth a permanent place above
    // the settings UI rather than a toast that vanishes.
    private lateinit var partsWarning: View
    // The gate has four faces: first-run setup (switch off), switched off by
    // the phone's battery saving, "blocking has stopped" (switch on, service
    // not running — see ServiceHealth), and "not agreed" (switch on/running,
    // user has not agreed to the current disclosure). Kept as fields so
    // onResume can turn one into another.
    private lateinit var gateTitle: TextView
    private lateinit var gateText: TextView
    private lateinit var gateSteps: TextView
    private lateinit var gateButton: Button
    private lateinit var gateRecheckBtn: Button
    private lateinit var gateShareBtn: Button
    private enum class GateFace { SETUP, OFF_BY_PHONE, STOPPED, NOT_AGREED }
    private var gateFace = GateFace.SETUP
    private val gateShowsStopped get() = gateFace == GateFace.STOPPED
    private var disclosureShownForGrandfathered = false
    private var launchedForLeave = false
    private var notifyConsentOnResume = false
    private val disclosureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        notifyConsentOnResume = true
        notifyWebConsent()
        if (result.resultCode == RESULT_OK &&
            ServiceHealth.status(this) != ServiceHealth.Status.RUNNING
        ) {
            requestReturn(this)
            openAccessibilitySettings()
        } else {
            refreshAccessibilityState()
        }
    }
    private val handler = android.os.Handler(android.os.Looper.getMainLooper())
    private val gateRecheck = Runnable { if (!isFinishing) refreshAccessibilityState() }
    private lateinit var partsWarningTitle: TextView
    private lateinit var partsWarningBody: TextView
    private var partsWarningTarget: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ServiceHealth.installCrashRecorder(this)
        enableEdgeToEdge()
        // enableEdgeToEdge lays a translucent scrim over a three-button
        // navigation bar so its icons stay legible on arbitrary content. Ours
        // is never arbitrary — paintSystemBars puts a flat colour there and
        // picks the icon shade for it — so the scrim would only be a grey band
        // across the bottom of the page.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
        }

        // Dynamic layouts are cleaner for extension wrappers
        rootLayout = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            layoutParams = android.view.ViewGroup.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                android.view.ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(paperColor())
        }

        // Full-screen gate shown until the accessibility service is enabled.
        // The rest of the app (webview) is not reachable until this passes.
        accessibilityGate = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            gravity = android.view.Gravity.CENTER_VERTICAL
            layoutParams = android.widget.LinearLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1.0f
            )
            setPadding(dp(24f), dp(24f), dp(24f), dp(24f))
            visibility = View.GONE
        }

        val alertTitle = TextView(this).apply {
            text = "Turn on Accessibility for Intention"
            setTextColor(android.graphics.Color.parseColor(COLOR_TEXT))
            textSize = 22f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
            gravity = android.view.Gravity.START
        }

        val alertText = TextView(this).apply {
            text = "Intention blocks apps and sites by noticing which one is open. " +
                "Android only allows that through the Accessibility permission."
            setTextColor(android.graphics.Color.parseColor(COLOR_MUTED))
            textSize = 16f
            gravity = android.view.Gravity.START
            setPadding(0, dp(12f), 0, dp(24f))
        }

        // Some OEM settings screens (MIUI, One UI, etc.) drop the app straight
        // into a long "Downloaded apps" list rather than Intention's toggle, so
        // name where it hides rather than assuming the deep link lands exactly.
        // No "come back here" step: the service brings the app back itself
        // (returnToSetupIfAsked).
        val stepsText = TextView(this).apply {
            text = SETUP_STEPS
            setTextColor(android.graphics.Color.parseColor(COLOR_TEXT))
            textSize = 16f
            gravity = android.view.Gravity.START
            setPadding(0, 0, 0, dp(32f))
        }

        // Never straight to Settings: Play's prominent-disclosure policy wants
        // the consent dialog first, every time, with Agree as the only way on.
        val enableServiceBtn = Button(this).apply {
            text = "Turn on Accessibility"
            isAllCaps = false
            textSize = 16f
            minHeight = dp(52f)
            stateListAnimator = null
            background = android.graphics.drawable.GradientDrawable().apply {
                cornerRadius = dp(6f).toFloat()
                setColor(android.graphics.Color.parseColor(COLOR_AZURE))
            }
            setTextColor(android.graphics.Color.WHITE)
            setOnClickListener {
                // On the STOPPED face go straight to Settings only when consent
                // is already in place; otherwise show the disclosure first.
                if (gateShowsStopped && A11yConsent.serviceAllowed(this@MainActivity)) {
                    requestReturn(this@MainActivity)
                    openAccessibilitySettings()
                } else {
                    showAccessibilityDisclosure()
                }
            }
        }

        // Only on the stopped face: the crash log and service events, as text
        // the user can send to whoever is fixing it.
        val shareDiagnosticsBtn = Button(this).apply {
            text = "Send a diagnostics report"
            isAllCaps = false
            textSize = 15f
            minHeight = dp(48f)
            stateListAnimator = null
            setBackgroundColor(android.graphics.Color.TRANSPARENT)
            setTextColor(android.graphics.Color.parseColor(COLOR_AZURE))
            visibility = View.GONE
            setOnClickListener { shareDiagnostics() }
        }

        // A fallback only: onResume already re-checks, and the service brings
        // the app back on its own, so this is for the phone where neither did.
        val recheckBtn = Button(this).apply {
            text = "Already turned it on? Check again"
            isAllCaps = false
            textSize = 15f
            minHeight = dp(48f)
            stateListAnimator = null
            setBackgroundColor(android.graphics.Color.TRANSPARENT)
            setTextColor(android.graphics.Color.parseColor(COLOR_MUTED))
            setOnClickListener {
                val status = ServiceHealth.status(this@MainActivity)
                if (status == ServiceHealth.Status.RUNNING) {
                    refreshAccessibilityState()
                } else {
                    // The stopped face may have appeared or gone since.
                    refreshAccessibilityState()
                    android.widget.Toast.makeText(
                        this@MainActivity,
                        if (status == ServiceHealth.Status.STOPPED) {
                            "Still stopped. Turn Intention off, then on again"
                        } else {
                            "Still off. Make sure the switch next to Intention is on"
                        },
                        android.widget.Toast.LENGTH_LONG
                    ).show()
                }
            }
        }

        (accessibilityGate as android.widget.LinearLayout).addView(alertTitle)
        (accessibilityGate as android.widget.LinearLayout).addView(alertText)
        (accessibilityGate as android.widget.LinearLayout).addView(stepsText)
        (accessibilityGate as android.widget.LinearLayout).addView(enableServiceBtn)
        (accessibilityGate as android.widget.LinearLayout).addView(recheckBtn)
        (accessibilityGate as android.widget.LinearLayout).addView(shareDiagnosticsBtn)
        gateTitle = alertTitle
        gateText = alertText
        gateSteps = stepsText
        gateButton = enableServiceBtn
        gateRecheckBtn = recheckBtn
        gateShareBtn = shareDiagnosticsBtn

        overlayPrompt = buildOverlayPrompt()
        batteryPrompt = buildBatteryPrompt()
        partsWarning = buildPartsWarning()

        // Options WebView — the rest of the app, hidden until accessibility is enabled
        webView = WebView(this).apply {
            layoutParams = android.widget.LinearLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1.0f
            )
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = true
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            // The page paints the same colour once it loads; this is only so
            // the first frame is not a white flash on a dark phone.
            setBackgroundColor(paperColor())
            visibility = View.GONE
            // options.html is injected with loadDataWithBaseURL, so this WebView
            // has no history to go back to. A tapped link would replace the
            // whole settings UI with a web page and leave the system back
            // button as the only way out — so anything off-app is handed to a
            // real browser instead.
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest
                ): Boolean = openExternally(request.url)
            }
        }

        rootLayout.addView(accessibilityGate)
        rootLayout.addView(batteryPrompt)
        rootLayout.addView(overlayPrompt)
        rootLayout.addView(partsWarning)
        rootLayout.addView(webView)
        setContentView(rootLayout)

        // With edge-to-edge enforced on SDK 35+, content draws behind the system
        // bars by default — pad the root so the gate/webview stay clear of them.
        // The padding shows the root's background, which paintSystemBars keeps
        // the same colour as whatever is on screen, so the app still reads as
        // filling the display edge to edge.
        //
        // The keyboard is part of this too. Edge-to-edge turns off
        // adjustResize, so without the IME inset the WebView kept its full
        // height and the keyboard simply covered the bottom of the page —
        // including the setup's pinned Continue button and whatever field was
        // being typed into. Padding by the larger of the two shrinks the
        // WebView to the space above the keyboard instead, and the page (a
        // fixed-height column, see #setup-view in options.css) fits itself
        // into that. The display cutout is folded in for phones held sideways,
        // where a notch is not a system bar.
        ViewCompat.setOnApplyWindowInsetsListener(rootLayout) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            insets
        }

        // Initialize background helper
        BackgroundJsHelper.init(applicationContext)

        // Connect to Play Billing up front so the paywall has prices ready by
        // the time onboarding reaches it.
        BillingManager.init(applicationContext)
        backgroundCredit = { announceAppActive(it) }
        BillingManager.onBackgroundCredit = backgroundCredit

        // Set up bridge
        webView.addJavascriptInterface(WebAppInterface(this, webView) {
            finish()
        }, "AndroidInterface")

        // Remember EXTRA_LEAVE before loadOptionsPage removes the one-shot extra.
        launchedForLeave = intent.getBooleanExtra(EXTRA_LEAVE, false)
        disclosureShownForGrandfathered =
            savedInstanceState?.getBoolean(STATE_DISCLOSURE_SHOWN) ?: false
        loadOptionsPage(intent)
    }

    // singleTask, so an Intent aimed at an instance that is already alive
    // arrives here instead of at onCreate — which is the normal case for both
    // deep links, since anyone with the accessibility service enabled has had
    // this activity open at least once. Without this the service's leaving
    // Intent would bring an unchanged settings page to the front and the
    // conversation would never open.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        // Only a deep link reloads the page. Bringing the task forward from
        // the launcher icon arrives here too, and reloading on that would
        // throw away whatever the WebView was holding — a half-finished setup
        // wizard keeps its draft in memory, so a free reload every time
        // somebody tapped home and came back would silently restart it.
        val leave = intent.getBooleanExtra(EXTRA_LEAVE, false)
        if (leave) launchedForLeave = true
        val section = intent.getStringExtra(EXTRA_SECTION)
        val newAppPkg = intent.getStringExtra(EXTRA_NEW_APP_PKG)
        if (leave || section != null || newAppPkg != null) loadOptionsPage(intent)
    }

    // The options page, with the native bridge script injected into <head>.
    //
    // A deep link arrives as an Intent extra rather than as a real URL, since
    // this page is injected via loadDataWithBaseURL rather than navigated to —
    // folding the extras into the base URL's query string is what lets
    // options.js read them exactly the way it would from a ?section= or
    // ?leave=1 link on the other platforms, with no Android-only branch in the
    // shared code.
    private fun loadOptionsPage(source: Intent?) {
        val html = assets.open("options.html").bufferedReader().use { it.readText() }
        val modifiedHtml = html.replace("<head>", "<head><script src=\"android-bridge.js\"></script>")
        val query = mutableListOf<String>()
        source?.getStringExtra(EXTRA_SECTION)?.let { query.add("section=${Uri.encode(it)}") }
        if (source?.getBooleanExtra(EXTRA_LEAVE, false) == true) {
            query.add("leave=1")
            // One shot. The Intent that started a singleTask activity is kept
            // by the system and handed back on every recreation, so without
            // this a rotation or a process death would reopen the leaving
            // conversation out of nowhere — a modal about removing the app,
            // raised by turning the phone sideways.
            source.removeExtra(EXTRA_LEAVE)
        }
        source?.getStringExtra(EXTRA_NEW_APP_PKG)?.let { pkg ->
            query.add("newApp=${Uri.encode(pkg)}")
            source.getStringExtra(EXTRA_NEW_APP_LABEL)?.let { label ->
                query.add("newAppLabel=${Uri.encode(label)}")
            }
            source.removeExtra(EXTRA_NEW_APP_PKG)
            source.removeExtra(EXTRA_NEW_APP_LABEL)
        }
        val baseUrl = if (query.isEmpty()) {
            "file:///android_asset/"
        } else {
            "file:///android_asset/options.html?" + query.joinToString("&")
        }
        webView.loadDataWithBaseURL(
            baseUrl,
            modifiedHtml,
            "text/html",
            "UTF-8",
            null
        )
    }

    // Hands an http(s) link to whatever browser the user actually uses.
    // Returns whether the WebView should consider the navigation handled —
    // false for anything else (file:// and the bridge's own URLs), which lets
    // the page load normally.
    private fun openExternally(uri: Uri?): Boolean {
        val scheme = uri?.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return false
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            })
        } catch (e: android.content.ActivityNotFoundException) {
            // No browser installed. Doing nothing is the right failure here —
            // the alternative is navigating the settings UI away from itself.
        }
        return true
    }

    // The offer to draw the pass timer over other apps. Same shape as the
    // accessibility gate above — a title, what it buys the user, a button into
    // the right Settings screen — but deliberately not a gate: SYSTEM_ALERT_WINDOW
    // adds a timer to a pass and nothing else, so refusing it has to leave a
    // working app rather than a dead end.
    private fun buildOverlayPrompt(): View {
        val card = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            layoutParams = android.widget.LinearLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                setMargins(dp(16f), dp(16f), dp(16f), 0)
            }
            setPadding(dp(16f), dp(14f), dp(16f), dp(14f))
            // Flat and bordered: a hairline and half a step of tone, no shadow.
            background = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.RECTANGLE
                setColor(android.graphics.Color.parseColor(COLOR_SURFACE))
                cornerRadius = dp(8f).toFloat()
                setStroke(dp(1f).coerceAtLeast(1), android.graphics.Color.parseColor(COLOR_BORDER))
            }
            visibility = View.GONE
        }

        // The micro-label: 10sp, bold, uppercase, wide tracking, muted.
        card.addView(TextView(this).apply {
            text = "OPTIONAL"
            setTextColor(android.graphics.Color.parseColor(COLOR_MUTED))
            textSize = 10f
            typeface = android.graphics.Typeface.create(android.graphics.Typeface.DEFAULT, android.graphics.Typeface.BOLD)
            letterSpacing = 0.15f
        })

        card.addView(TextView(this).apply {
            text = "Show a timer while a pass is running"
            setTextColor(android.graphics.Color.parseColor(COLOR_TEXT))
            textSize = 16f
            setPadding(0, dp(6f), 0, 0)
        })

        card.addView(TextView(this).apply {
            text = "Intention can float the time you asked for over the app you're in, " +
                "with a Finished button for when you're done early. Blocking works the " +
                "same either way."
            setTextColor(android.graphics.Color.parseColor(COLOR_MUTED))
            textSize = 13f
            setPadding(0, dp(6f), 0, dp(12f))
        })

        val actions = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.HORIZONTAL
        }

        actions.addView(Button(this).apply {
            text = "Allow"
            setTextColor(android.graphics.Color.parseColor(COLOR_TEXT))
            // Accents keep their hex in dark mode and are used as a low-alpha
            // fill behind a stronger border, never as a solid block.
            background = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.RECTANGLE
                setColor(android.graphics.Color.parseColor(COLOR_AZURE_FILL))
                cornerRadius = dp(6f).toFloat()
                setStroke(dp(1f).coerceAtLeast(1), android.graphics.Color.parseColor(COLOR_AZURE_BORDER))
            }
            minHeight = dp(44f)
            setOnClickListener { openOverlaySettings() }
        })

        actions.addView(Button(this).apply {
            text = "Not now"
            setTextColor(android.graphics.Color.parseColor(COLOR_MUTED))
            background = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.RECTANGLE
                setColor(android.graphics.Color.TRANSPARENT)
                cornerRadius = dp(6f).toFloat()
                setStroke(dp(1f).coerceAtLeast(1), android.graphics.Color.parseColor(COLOR_BORDER))
            }
            minHeight = dp(44f)
            layoutParams = android.widget.LinearLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { leftMargin = dp(8f) }
            setOnClickListener {
                overlayPromptDismissed = true
                overlayPrompt.visibility = View.GONE
                // They have turned the overlay down, so the notification is now
                // the only way a running pass can show itself — which makes this
                // the honest moment to ask for POST_NOTIFICATIONS, rather than
                // on first launch when we don't yet need it.
                requestNotificationFallback()
            }
        })

        card.addView(actions)
        return card
    }

    /**
     * "Keep blocking on": the fix for a phone that switches Intention off.
     *
     * One UI's Device care puts apps it thinks are idle to sleep, and a
     * sleeping app is force-stopped — which on Samsung also strips its
     * Accessibility switch. Other skins (MIUI, ColorOS) do much the same. The
     * cure is taking the app out of battery optimisation: "Unrestricted" on
     * Samsung, which also keeps it off the sleeping lists.
     *
     * Deliberately NOT the one-tap REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
     * dialog: that permission is restricted on Play to a short list of app
     * kinds this isn't, and asking for it is a rejection risk. App info is
     * one screen further and needs no permission at all.
     *
     * Amber, like the parts warning: blocking can stop without this, so it is a
     * caution, not an offer.
     */
    private fun buildBatteryPrompt(): View {
        val card = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            layoutParams = android.widget.LinearLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                setMargins(dp(16f), dp(16f), dp(16f), 0)
            }
            setPadding(dp(16f), dp(14f), dp(16f), dp(14f))
            background = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.RECTANGLE
                setColor(android.graphics.Color.parseColor(COLOR_SURFACE))
                cornerRadius = dp(8f).toFloat()
                setStroke(dp(1f).coerceAtLeast(1), android.graphics.Color.parseColor(COLOR_AMBER_BORDER))
            }
            visibility = View.GONE
        }

        card.addView(TextView(this).apply {
            text = "KEEP BLOCKING ON"
            setTextColor(android.graphics.Color.parseColor(COLOR_AMBER))
            textSize = 10f
            typeface = android.graphics.Typeface.create(android.graphics.Typeface.DEFAULT, android.graphics.Typeface.BOLD)
            letterSpacing = 0.15f
        })

        card.addView(TextView(this).apply {
            text = "Stop your phone switching Intention off"
            setTextColor(android.graphics.Color.parseColor(COLOR_TEXT))
            textSize = 16f
            setPadding(0, dp(6f), 0, 0)
        })

        card.addView(TextView(this).apply {
            text = if (Build.MANUFACTURER.equals("samsung", ignoreCase = true)) {
                "Samsung phones put apps to sleep to save battery, and that turns off " +
                    "Intention's Accessibility switch. In the screen that opens, tap " +
                    "Battery and choose Unrestricted."
            } else {
                "Some phones put apps to sleep to save battery, and that can turn off " +
                    "Intention's Accessibility switch. In the screen that opens, tap " +
                    "Battery and choose Unrestricted (or \"Don't optimise\")."
            }
            setTextColor(android.graphics.Color.parseColor(COLOR_MUTED))
            textSize = 13f
            setPadding(0, dp(6f), 0, dp(12f))
        })

        val actions = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.HORIZONTAL
        }

        actions.addView(Button(this).apply {
            text = "Open battery settings"
            isAllCaps = false
            setTextColor(android.graphics.Color.parseColor(COLOR_TEXT))
            background = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.RECTANGLE
                setColor(android.graphics.Color.parseColor(COLOR_AMBER_FILL))
                cornerRadius = dp(6f).toFloat()
                setStroke(dp(1f).coerceAtLeast(1), android.graphics.Color.parseColor(COLOR_AMBER_BORDER))
            }
            minHeight = dp(44f)
            setOnClickListener { openBatterySettings() }
        })

        actions.addView(Button(this).apply {
            text = "Not now"
            isAllCaps = false
            setTextColor(android.graphics.Color.parseColor(COLOR_MUTED))
            background = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.RECTANGLE
                setColor(android.graphics.Color.TRANSPARENT)
                cornerRadius = dp(6f).toFloat()
                setStroke(dp(1f).coerceAtLeast(1), android.graphics.Color.parseColor(COLOR_BORDER))
            }
            minHeight = dp(44f)
            layoutParams = android.widget.LinearLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { leftMargin = dp(8f) }
            setOnClickListener {
                batteryPromptDismissed = true
                refreshAccessibilityState()
            }
        })

        card.addView(actions)
        return card
    }

    // App info, where both One UI and AOSP keep the per-app Battery page. The
    // optimisation list is the fallback for a skin that refuses the package Uri.
    private fun openBatterySettings() {
        ServiceHealth.recordEvent(this, "opened battery settings from the keep-blocking-on card")
        try {
            startActivity(
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))
            )
        } catch (e: Exception) {
            try {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            } catch (e2: Exception) {
                android.widget.Toast.makeText(
                    this,
                    "Couldn't open battery settings on this device",
                    android.widget.Toast.LENGTH_LONG
                ).show()
            }
        }
    }

    /**
     * The in-app report that section detection has stopped working.
     *
     * In-app section detection leans on view IDs that belong to Instagram and
     * YouTube, not to us, so it will periodically stop matching and there is no
     * fix available without a new APK. AppParts degrades in ONE direction at
     * the moment of failure — both scopes block the whole target rather than
     * risk an app that quietly never blocks — and this card is the other half
     * of that bargain: the user is told, in the app, which rule is not being
     * honoured and offered the one repair that is entirely in their gift. The
     * gate says it too, for the user who never opens this screen (see
     * CoachingActivity.buildPartNotice); this card is the one that can
     * actually change the rule.
     *
     * Same construction as the overlay prompt above (flat, bordered, one
     * hairline, a micro-label eyebrow), in amber rather than azure because this
     * is a caution rather than an offer.
     */
    private fun buildPartsWarning(): View {
        val card = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            layoutParams = android.widget.LinearLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                setMargins(dp(16f), dp(16f), dp(16f), 0)
            }
            setPadding(dp(16f), dp(14f), dp(16f), dp(14f))
            background = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.RECTANGLE
                setColor(android.graphics.Color.parseColor(COLOR_SURFACE))
                cornerRadius = dp(8f).toFloat()
                setStroke(dp(1f).coerceAtLeast(1), android.graphics.Color.parseColor(COLOR_AMBER_BORDER))
            }
            visibility = View.GONE
        }

        // The micro-label, in the warning hue: this one is carrying status, so
        // it takes the accent rather than the muted neutral the optional card
        // uses.
        card.addView(TextView(this).apply {
            text = getString(R.string.part_detection_warning_eyebrow)
            setTextColor(android.graphics.Color.parseColor(COLOR_AMBER))
            textSize = 10f
            typeface = android.graphics.Typeface.create(android.graphics.Typeface.DEFAULT, android.graphics.Typeface.BOLD)
            letterSpacing = 0.15f
        })

        partsWarningTitle = TextView(this).apply {
            setTextColor(android.graphics.Color.parseColor(COLOR_TEXT))
            textSize = 16f
            setPadding(0, dp(6f), 0, 0)
        }
        card.addView(partsWarningTitle)

        partsWarningBody = TextView(this).apply {
            setTextColor(android.graphics.Color.parseColor(COLOR_MUTED))
            textSize = 13f
            setPadding(0, dp(6f), 0, dp(12f))
        }
        card.addView(partsWarningBody)

        val actions = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.HORIZONTAL
        }

        actions.addView(Button(this).apply {
            text = getString(R.string.part_detection_warning_block_all)
            setTextColor(android.graphics.Color.parseColor(COLOR_TEXT))
            background = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.RECTANGLE
                setColor(android.graphics.Color.parseColor(COLOR_AMBER_FILL))
                cornerRadius = dp(6f).toFloat()
                setStroke(dp(1f).coerceAtLeast(1), android.graphics.Color.parseColor(COLOR_AMBER_BORDER))
            }
            minHeight = dp(44f)
            setOnClickListener { blockAllOfWarnedTarget() }
        })

        actions.addView(Button(this).apply {
            text = getString(R.string.part_detection_warning_dismiss)
            setTextColor(android.graphics.Color.parseColor(COLOR_MUTED))
            background = android.graphics.drawable.GradientDrawable().apply {
                shape = android.graphics.drawable.GradientDrawable.RECTANGLE
                setColor(android.graphics.Color.TRANSPARENT)
                cornerRadius = dp(6f).toFloat()
                setStroke(dp(1f).coerceAtLeast(1), android.graphics.Color.parseColor(COLOR_BORDER))
            }
            minHeight = dp(44f)
            layoutParams = android.widget.LinearLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { leftMargin = dp(8f) }
            setOnClickListener {
                // "Keep trying" resets the run of misses rather than setting a
                // dismissed flag. The rule stays exactly as the user wrote it,
                // and if detection is still broken the card comes back after
                // another MISS_WARNING_THRESHOLD failures — which is the truth,
                // and is recoverable if the next app update fixes it.
                partsWarningTarget?.let { AppParts.clearMisses(this@MainActivity, it) }
                partsWarning.visibility = View.GONE
                partsWarningTarget = null
            }
        })

        card.addView(actions)
        return card
    }

    // Shows the card for the worst-affected target, or hides it. Cheap enough
    // to run on every resume: one SharedPreferences read of a map that is empty
    // for everyone whose rules are working.
    private fun refreshPartsWarning() {
        val warning = AppParts.pendingWarning(this)
        if (warning == null) {
            partsWarningTarget = null
            partsWarning.visibility = View.GONE
            return
        }
        val label = targetLabel(warning.target)
        partsWarningTarget = warning.target
        partsWarningTitle.text = getString(R.string.part_detection_warning_title, label)
        // Three bodies for two scopes, because an 'only' rule degrades for two
        // different reasons — a part we can never recognise, or a screen we
        // missed — and the two call for different repairs. Both block all of
        // the app, as does 'except', which is why 'except' keeps one piece of
        // copy. See DetectionWarning.refused and the head of AppParts.kt.
        partsWarningBody.text = getString(
            when {
                warning.scope == AppParts.SCOPE_EXCEPT -> R.string.part_detection_warning_body_except
                warning.refused -> R.string.part_detection_warning_body_only_refused
                else -> R.string.part_detection_warning_body_only
            },
            label
        )
        partsWarning.visibility = View.VISIBLE
    }

    private fun blockAllOfWarnedTarget() {
        val target = partsWarningTarget ?: return
        val label = targetLabel(target)
        AppParts.blockAllOf(this, target)
        partsWarning.visibility = View.GONE
        partsWarningTarget = null
        android.widget.Toast.makeText(
            this,
            getString(R.string.part_detection_warning_blocked_toast, label),
            android.widget.Toast.LENGTH_LONG
        ).show()
        // The settings UI behind this card read appLimits when it rendered and
        // will write the whole map back on its next save, so a native edit it
        // never saw would be silently undone. Reloading is the cheap, obviously
        // correct fix — the page is injected from assets and holds no state
        // worth preserving across it.
        webView.reload()
    }

    // An app's own name where the package is installed, the raw target
    // otherwise — which is also the right answer for a website, since a
    // hostname is its own best label.
    private fun targetLabel(target: String): String = try {
        packageManager.getApplicationLabel(packageManager.getApplicationInfo(target, 0)).toString()
    } catch (e: Exception) {
        target
    }

    /**
     * Coming back from the Play Store is the one moment a redeemed code can
     * have landed, and nothing used to look. The redeem poll gave up after two
     * minutes; a user who took longer than that — or who redeemed on the web
     * and came back later — had a granted purchase sitting in their Play
     * account that the app would only notice if they thought to press
     * "Recover an interrupted purchase" by hand.
     *
     * This is the same sweep that button runs, so a grant is credited whenever
     * the user returns, however long it took. It is cheap when there is
     * nothing to find: queryPurchasesAsync answers from Play's local cache and
     * no backend call happens unless an actual purchase turns up.
     *
     * The WebView is told either way, because the paywall it is showing was
     * rendered before any of this and has a stale balance on it.
     */
    private fun sweepForPurchasesOnReturn() {
        BillingManager.restore { result ->
            announceAppActive(result.takeIf { it.optString("status") == "purchased" })
        }
    }

    // A credited purchase rides along as the event's detail. Crediting it here
    // moves the backend balance but leaves the web layer holding no receipt
    // and no token, and its own recovery check is throttled to once a day —
    // so without the receipt a redeemed code stayed invisible until tomorrow.
    private fun announceAppActive(purchase: org.json.JSONObject?) {
        val event = if (purchase == null) {
            "new Event('intention-app-active')"
        } else {
            "new CustomEvent('intention-app-active', { detail: $purchase })"
        }
        runOnUiThread {
            webView.evaluateJavascript("window.dispatchEvent($event)", null)
        }
    }

    // BillingManager is an object and outlives this activity; the handler it
    // holds captures this activity, its WebView and all. Dropped on the way
    // out, so a destroyed activity is neither kept alive nor sent a credit to
    // a page that is gone — but only if it is still ours: a newer instance's
    // onCreate (a rotation, a recreate) may already have put its own there.
    private var backgroundCredit: ((org.json.JSONObject) -> Unit)? = null

    override fun onDestroy() {
        handler.removeCallbacks(gateRecheck)
        if (BillingManager.onBackgroundCredit === backgroundCredit) BillingManager.onBackgroundCredit = null
        backgroundCredit = null
        super.onDestroy()
    }

    // Survives recreation, so backing out of the disclosure after a rotation
    // does not bring it straight back.
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(STATE_DISCLOSURE_SHOWN, disclosureShownForGrandfathered)
    }

    override fun onResume() {
        super.onResume()
        sweepForPurchasesOnReturn()
        refreshAccessibilityState()
        if (notifyConsentOnResume) {
            notifyConsentOnResume = false
            notifyWebConsent()
        }
    }

    override fun onPause() {
        handler.removeCallbacks(gateRecheck)
        super.onPause()
    }

    private fun refreshAccessibilityState() {
        val status = ServiceHealth.status(this)
        if (status != ServiceHealth.Status.RUNNING) {
            setGateFace(
                when {
                    status == ServiceHealth.Status.STOPPED -> GateFace.STOPPED
                    ServiceHealth.switchedOffByPhone(this) -> GateFace.OFF_BY_PHONE
                    else -> GateFace.SETUP
                }
            )
            // Re-read every couple of seconds while the stopped face is up:
            // coming back from Settings the system may not have bound the
            // service yet, and the screen should clear itself the moment it
            // has, without a tap on "Check again".
            handler.removeCallbacks(gateRecheck)
            if (status == ServiceHealth.Status.STOPPED) handler.postDelayed(gateRecheck, GATE_RECHECK_MS)
            accessibilityGate.visibility = View.VISIBLE
            webView.visibility = View.GONE
            overlayPrompt.visibility = View.GONE
            batteryPrompt.visibility = View.GONE
            // Detection cannot have been running without the service, and the
            // gate is a hard stop: nothing else belongs on top of it.
            partsWarning.visibility = View.GONE
            paintSystemBars(gate = true)
        } else if (!A11yConsent.serviceAllowed(this)) {
            setGateFace(GateFace.NOT_AGREED)
            handler.removeCallbacks(gateRecheck)
            accessibilityGate.visibility = View.VISIBLE
            webView.visibility = View.GONE
            overlayPrompt.visibility = View.GONE
            batteryPrompt.visibility = View.GONE
            partsWarning.visibility = View.GONE
            paintSystemBars(gate = true)
        } else {
            paintSystemBars(gate = false)
            accessibilityGate.visibility = View.GONE
            webView.visibility = View.VISIBLE
            refreshPartsWarning()
            // Only once the app actually works and setup is done — arriving
            // from the accessibility switch to a second permission on top of
            // the welcome page was one ask too many — and only while there is
            // something to ask for — coming back from Settings with the
            // permission granted takes the card away for good.
            // The battery card outranks the overlay offer: one is whether
            // blocking keeps running at all, the other an optional timer. One
            // card at a time.
            val showBattery = !batteryPromptDismissed &&
                !ServiceHealth.batteryUnrestricted(this) && setupComplete()
            batteryPrompt.visibility = if (showBattery) View.VISIBLE else View.GONE
            overlayPrompt.visibility =
                if (!showBattery && !overlayPromptDismissed && !Settings.canDrawOverlays(this) && setupComplete()) {
                    View.VISIBLE
                } else {
                    View.GONE
                }
            // Existing (grandfathered) users: blocking stays on, and we ask
            // them to review and agree to the updated disclosure once per
            // activity instance (never looping after Back, and never over the
            // leaving conversation).
            if (!disclosureShownForGrandfathered &&
                !launchedForLeave &&
                A11yConsent.needsDisclosure(this) &&
                !A11yConsent.declined(this)
            ) {
                disclosureShownForGrandfathered = true
                showAccessibilityDisclosure()
            }
        }
    }

    // The page's own flag, read from the storage it shares with the
    // background. Unreadable counts as not done: the cost is an optional
    // offer shown a visit later.
    private fun setupComplete(): Boolean = try {
        org.json.JSONObject(BackgroundJsHelper.getSharedStorage(this, "[\"setupComplete\"]"))
            .optBoolean("setupComplete", false)
    } catch (e: Exception) {
        false
    }

    // Deep-links to Intention's own row in "Display over other apps". The
    // package Uri is honoured by AOSP and most skins; a device that rejects it
    // still gets the plain list rather than a crash, as with the accessibility
    // deep link above.
    private fun openOverlaySettings() {
        val intent = Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:$packageName")
        )
        try {
            startActivity(intent)
        } catch (e: Exception) {
            try {
                startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION))
            } catch (e2: Exception) {
                android.widget.Toast.makeText(
                    this,
                    "Couldn't open the overlay settings on this device",
                    android.widget.Toast.LENGTH_LONG
                ).show()
            }
        }
    }

    // Nothing here reacts to the answer: a granted permission lets
    // SessionOverlay post its fallback notification, and a refused one leaves
    // the pass invisible — which is exactly how Android behaved before the
    // timer existed. Asked at most once per visit to this screen.
    private fun requestNotificationFallback() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (notificationPermissionAsked) return
        notificationPermissionAsked = true
        val granted = ContextCompat.checkSelfPermission(
            this,
            android.Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        if (granted) return
        ActivityCompat.requestPermissions(
            this,
            arrayOf(android.Manifest.permission.POST_NOTIFICATIONS),
            REQUEST_POST_NOTIFICATIONS
        )
    }

    private fun isDarkTheme(): Boolean =
        (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES

    // The options page's --paper (shared/tokens.css) for the current theme.
    // The root layout is padded clear of the status and navigation bars, and
    // that padding shows the root's background — so unless it is the page's
    // colour, the page sits between two bands that are not part of it. It used
    // to be the gate's #0f1115: a dark strip under the status bar and another
    // behind the navigation bar, with dark icons on them on a light phone.
    private fun paperColor(): Int = ContextCompat.getColor(this, R.color.paper)

    // The strips behind the status and navigation bars belong to whatever is
    // on screen: the page's paper for the WebView, the gate's own dark grape
    // while the accessibility gate is up (its text is light-on-dark whatever
    // the system theme). The bar icons follow, so they stay legible on it.
    private fun paintSystemBars(@Suppress("UNUSED_PARAMETER") gate: Boolean) {
        // The gate is on the page's own paper now, in either theme.
        val dark = isDarkTheme()
        rootLayout.setBackgroundColor(paperColor())
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    private fun dp(value: Float): Int =
        (value * resources.displayMetrics.density).toInt()

    // Google Play's prominent disclosure for the AccessibilityService API. The
    // policy's rules, and how each is met:
    //   - shown in-app before the permission is requested: launching the
    //     full-screen AccessibilityDisclosureActivity is the only path to
    //     openAccessibilitySettings (except restarting a stopped service the
    //     user has already agreed to);
    //   - affirmative action: only tapping Agree records consent and proceeds
    //     to Settings when the service is not yet running;
    //   - leaving is not consent: System Back finishes with RESULT_CANCELED
    //     without recording consent, and "No thanks" explicitly declines;
    //   - nothing auto-dismisses or times out;
    //   - optional on-screen text starts unchecked, and the service reads
    //     nothing without consent (A11yConsent).
    // The wording lives in strings.xml beside the service description it
    // matches, so the two are edited together.
    fun showAccessibilityDisclosure() {
        if (isFinishing || isDestroyed) return
        disclosureLauncher.launch(Intent(this, AccessibilityDisclosureActivity::class.java))
    }

    private fun notifyWebConsent() {
        if (::webView.isInitialized) {
            webView.evaluateJavascript("window.dispatchEvent(new Event('intention:consent'))", null)
        }
    }

    // Deep-links to Intention's own toggle where supported; some OEM skins
    // (MIUI, One UI, etc.) reject the fragment-args extras and throw, so fall
    // back to the plain accessibility settings list rather than leaving the
    // user stuck on a crash.
    private fun openAccessibilitySettings() {
        val componentName = android.content.ComponentName(
            this,
            IntentionAccessibilityService::class.java
        )
        val deepLinkIntent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
            putExtra(":settings:fragment_args_key", componentName.flattenToString())
            putExtra(
                ":settings:show_fragment_args",
                Bundle().apply {
                    putString(":settings:fragment_args_key", componentName.flattenToString())
                }
            )
        }
        try {
            startActivity(deepLinkIntent)
        } catch (e: Exception) {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        }
    }

    private fun setGateFace(face: GateFace) {
        if (face == gateFace) return
        gateFace = face
        if (face == GateFace.NOT_AGREED) {
            gateTitle.text = "Agree before Intention can block"
            gateText.text = "Intention's Accessibility switch is on, but it isn't reading anything or blocking until you agree to how it's used."
            gateSteps.text = ""
            gateSteps.visibility = View.GONE
            gateButton.text = "Review and agree"
            gateRecheckBtn.visibility = View.GONE
            gateShareBtn.visibility = View.GONE
        } else if (face == GateFace.OFF_BY_PHONE) {
            // Still the disclosure on the button: the switch is off, so this
            // is turning it on, which Play wants consented to every time.
            gateTitle.text = "Your phone turned Intention off"
            gateText.text = "Intention's Accessibility switch was turned off without you, most " +
                "likely by your phone's battery saving, so nothing is being blocked right now."
            gateSteps.text = SETUP_STEPS + "\n\n" +
                "4.  Back here, tap \"Open battery settings\" so it doesn't happen again"
            gateSteps.visibility = View.VISIBLE
            gateButton.text = "Turn on Accessibility"
            gateRecheckBtn.visibility = View.VISIBLE
            gateShareBtn.visibility = View.VISIBLE
        } else if (face == GateFace.STOPPED) {
            gateTitle.text = "Blocking has stopped"
            gateText.text = "Android stopped Intention's Accessibility service, so nothing is being " +
                "blocked right now. The switch in Settings still shows it as on."
            gateSteps.text = "1.  Tap the button below\n\n" +
                "2.  Find Intention (on Samsung it's under \"Installed apps\"), turn it off, then on again\n\n" +
                "3.  Intention reopens by itself"
            gateSteps.visibility = View.VISIBLE
            gateButton.text = "Open Accessibility settings"
            gateRecheckBtn.visibility = View.VISIBLE
            gateShareBtn.visibility = View.VISIBLE
        } else {
            gateTitle.text = "Turn on Accessibility for Intention"
            gateText.text = "Intention blocks apps and sites by noticing which one is open. " +
                "Android only allows that through the Accessibility permission."
            gateSteps.text = SETUP_STEPS
            gateSteps.visibility = View.VISIBLE
            gateButton.text = "Turn on Accessibility"
            gateRecheckBtn.visibility = View.VISIBLE
            gateShareBtn.visibility = View.GONE
        }
    }

    // Plain text through the share sheet: mail, a chat, notes. No file
    // provider, no permissions, and readable by whoever receives it.
    private fun shareDiagnostics() {
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, "Intention diagnostics")
            putExtra(Intent.EXTRA_TEXT, ServiceHealth.report(this@MainActivity))
        }
        try {
            startActivity(Intent.createChooser(send, "Send diagnostics"))
        } catch (e: Exception) {
            android.widget.Toast.makeText(this, "No app available to send it", android.widget.Toast.LENGTH_LONG).show()
        }
    }
}
