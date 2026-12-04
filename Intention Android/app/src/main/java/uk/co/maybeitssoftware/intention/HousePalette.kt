package uk.co.maybeitssoftware.intention

import android.content.Context
import android.content.res.Configuration

// shared/tokens.css, for the screens Android draws in code rather than in a
// WebView. Both themes: the light set is chalk paper and grape ink, the dark
// set the same grape hue pulled down. Never neutral grey in either.
//
// These screens used to hardcode the dark set, so a light-mode phone met a
// near-black gate in front of a chalk app (UX-BACKLOG 6.1).
data class HousePalette(
    val paper: String,
    val raised: String,
    val subtle: String,
    val border: String,
    val text: String,
    val muted: String,
    // Amber as TEXT. On chalk the accent's own hex is unreadable, so light
    // mode takes tokens.css's --warning-text; dark keeps the accent.
    val warningText: String,
    val dark: Boolean
) {
    companion object {
        private val LIGHT = HousePalette(
            paper = "#faf8f4",
            raised = "#ffffff",
            subtle = "#f1eff1",
            border = "#e6e4ea",
            text = "#444054",
            muted = "#6e6b7c",
            warningText = "#8a6200",
            dark = false
        )
        private val DARK = HousePalette(
            paper = "#1c1a23",
            raised = "#25232f",
            subtle = "#2d2b38",
            border = "#34313f",
            text = "#f5f4f7",
            muted = "#b6b3bf",
            warningText = "#ffbf00",
            dark = true
        )

        fun of(context: Context): HousePalette {
            val night = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
                Configuration.UI_MODE_NIGHT_YES
            return if (night) DARK else LIGHT
        }
    }
}
