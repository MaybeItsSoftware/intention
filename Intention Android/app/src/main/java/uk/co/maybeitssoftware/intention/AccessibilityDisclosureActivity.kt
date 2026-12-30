package uk.co.maybeitssoftware.intention

import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.CompoundButtonCompat

// Full-screen prominent disclosure for Android's AccessibilityService API.
//
// Shown in-app before any request to turn on Accessibility (and to users who
// set up under an earlier disclosure, or when opting into on-screen text from
// Settings). Agree records consent to A11yConsent.VERSION together with the
// opt-in checkbox; "No thanks" records a decline (see
// A11yConsent.declineRevokes); System Back finishes with
// RESULT_CANCELED without recording consent.
class AccessibilityDisclosureActivity : AppCompatActivity() {

    companion object {
        private const val COLOR_AZURE = "#007fff"
        private const val PRIVACY_URL = "https://maybeitssoftware.co.uk/intention/privacy"
    }

    private lateinit var screenTextCheckbox: CheckBox

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
        }

        val palette = HousePalette.of(this)
        val paperColor = Color.parseColor(palette.paper)
        val textColor = Color.parseColor(palette.text)
        val mutedColor = Color.parseColor(palette.muted)
        val borderColor = Color.parseColor(palette.border)
        val azureColor = Color.parseColor(COLOR_AZURE)

        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !palette.dark
            isAppearanceLightNavigationBars = !palette.dark
        }

        // System Back is NOT consent. No callback of our own, so the system's
        // back gesture works as usual: the result stays RESULT_CANCELED and
        // nothing is recorded.
        val alreadyAgreed = !A11yConsent.needsDisclosure(this)
        val revokes = A11yConsent.declineRevokes(
            alreadyAgreed,
            ServiceHealth.status(this) == ServiceHealth.Status.RUNNING
        )

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(paperColor)
        }

        val scrollContent = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            setPadding(dp(24f), dp(24f), dp(24f), dp(16f))
        }

        fun makeHeading(textRes: Int, sizeSp: Float, topMarginDp: Float): TextView =
            TextView(this).apply {
                text = getString(textRes)
                textSize = sizeSp
                setTypeface(typeface, Typeface.BOLD)
                setTextColor(textColor)
                setLineSpacing(0f, 1.2f)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    isAccessibilityHeading = true
                }
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply {
                    topMargin = dp(topMarginDp)
                }
            }

        fun makeBody(textRes: Int, topMarginDp: Float, color: Int = textColor): TextView =
            TextView(this).apply {
                text = getString(textRes)
                textSize = 15f
                setTextColor(color)
                setLineSpacing(0f, 1.25f)
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply {
                    topMargin = dp(topMarginDp)
                }
            }

        fun makeBullet(textRes: Int): LinearLayout =
            LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply {
                    topMargin = dp(6f)
                }
                addView(TextView(this@AccessibilityDisclosureActivity).apply {
                    text = "\u2022"
                    textSize = 15f
                    setTextColor(mutedColor)
                    setPadding(0, 0, dp(10f), 0)
                    setLineSpacing(0f, 1.25f)
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    )
                })
                addView(TextView(this@AccessibilityDisclosureActivity).apply {
                    text = getString(textRes)
                    textSize = 15f
                    setTextColor(textColor)
                    setLineSpacing(0f, 1.25f)
                    layoutParams = LinearLayout.LayoutParams(
                        0,
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        1f
                    )
                })
            }

        scrollContent.addView(makeHeading(R.string.a11y_disclosure_title, 22f, 0f))
        scrollContent.addView(makeBody(R.string.a11y_disclosure_intro, 12f))

        scrollContent.addView(makeHeading(R.string.a11y_disclosure_reads_heading, 16f, 20f))
        scrollContent.addView(makeBullet(R.string.a11y_disclosure_reads_app))
        scrollContent.addView(makeBullet(R.string.a11y_disclosure_reads_browser))
        scrollContent.addView(makeBullet(R.string.a11y_disclosure_reads_parts))
        scrollContent.addView(makeBullet(R.string.a11y_disclosure_reads_tab_covers))
        scrollContent.addView(makeBullet(R.string.a11y_disclosure_reads_settings))
        scrollContent.addView(makeBullet(R.string.a11y_disclosure_reads_installs))

        scrollContent.addView(makeHeading(R.string.a11y_disclosure_saved_heading, 16f, 20f))
        scrollContent.addView(makeBody(R.string.a11y_disclosure_saved_body, 6f))

        scrollContent.addView(makeHeading(R.string.a11y_disclosure_leaves_heading, 16f, 20f))
        scrollContent.addView(makeBody(R.string.a11y_disclosure_leaves_body, 6f))

        scrollContent.addView(makeHeading(R.string.a11y_disclosure_screen_heading, 16f, 20f))
        scrollContent.addView(makeBody(R.string.a11y_disclosure_screen_p1, 6f))
        scrollContent.addView(makeBody(R.string.a11y_disclosure_screen_p2, 10f))

        screenTextCheckbox = CheckBox(this).apply {
            id = R.id.a11y_disclosure_screen_checkbox
            text = getString(R.string.a11y_disclosure_screen_checkbox)
            textSize = 15f
            setTextColor(textColor)
            // Unticked until the user ticks it. Someone who already agreed
            // sees their current choice, so Agree cannot silently undo it.
            isChecked = A11yConsent.screenTextAllowed(this@AccessibilityDisclosureActivity)
            minHeight = dp(48f)
            setPadding(dp(8f), dp(8f), 0, dp(8f))
            CompoundButtonCompat.setButtonTintList(
                this,
                ColorStateList(
                    arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()),
                    intArrayOf(azureColor, mutedColor)
                )
            )
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(10f)
            }
        }
        scrollContent.addView(screenTextCheckbox)
        scrollContent.addView(makeBody(R.string.a11y_disclosure_screen_note, 4f, mutedColor))

        val privacyLink = TextView(this).apply {
            text = getString(R.string.a11y_disclosure_privacy_link)
            textSize = 15f
            setTextColor(azureColor)
            paintFlags = paintFlags or Paint.UNDERLINE_TEXT_FLAG
            minHeight = dp(48f)
            gravity = Gravity.CENTER_VERTICAL or Gravity.START
            isClickable = true
            isFocusable = true
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(12f)
            }
            setOnClickListener { openPrivacyPolicy() }
        }
        scrollContent.addView(privacyLink)
        scrollContent.addView(makeBody(
            if (revokes) R.string.a11y_disclosure_closing else R.string.a11y_disclosure_closing_agreed,
            8f, mutedColor
        ))

        val scrollView = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
            addView(scrollContent)
        }

        val divider = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(1f).coerceAtLeast(1)
            )
            setBackgroundColor(borderColor)
        }

        val buttonArea = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            setPadding(dp(24f), dp(12f), dp(24f), dp(16f))
        }

        val agreeButton = Button(this).apply {
            text = getString(R.string.a11y_disclosure_agree)
            isAllCaps = false
            textSize = 16f
            minHeight = dp(52f)
            stateListAnimator = null
            background = GradientDrawable().apply {
                cornerRadius = dp(6f).toFloat()
                setColor(azureColor)
            }
            setTextColor(Color.WHITE)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            setOnClickListener {
                A11yConsent.recordAgreed(
                    this@AccessibilityDisclosureActivity,
                    screenTextCheckbox.isChecked
                )
                setResult(RESULT_OK)
                finish()
            }
        }

        val declineButton = Button(this).apply {
            text = getString(R.string.a11y_disclosure_decline)
            isAllCaps = false
            textSize = 15f
            minHeight = dp(48f)
            stateListAnimator = null
            setBackgroundColor(Color.TRANSPARENT)
            setTextColor(textColor)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(4f)
            }
            setOnClickListener {
                if (revokes) {
                    A11yConsent.recordDeclined(this@AccessibilityDisclosureActivity)
                    Toast.makeText(
                        this@AccessibilityDisclosureActivity,
                        R.string.a11y_declined_notice,
                        Toast.LENGTH_LONG
                    ).show()
                }
                setResult(RESULT_CANCELED)
                finish()
            }
        }

        buttonArea.addView(agreeButton)
        buttonArea.addView(declineButton)

        root.addView(scrollView)
        root.addView(divider)
        root.addView(buttonArea)
        setContentView(root)

        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
    }

    private fun openPrivacyPolicy() {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(PRIVACY_URL)))
        } catch (_: ActivityNotFoundException) {
            // No browser installed; stay on the disclosure screen.
        }
    }

    private fun dp(value: Float): Int =
        (value * resources.displayMetrics.density).toInt()
}
