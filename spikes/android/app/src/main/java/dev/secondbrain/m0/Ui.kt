package dev.secondbrain.m0

import android.content.Context
import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

fun Context.dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

/**
 * Apps that target Android 15 or later draw behind the system bars. This keeps
 * the root view's content clear of the status bar, navigation bar, cutout and keyboard.
 */
fun View.padForSystemBars(extra: Int = 0) {
    ViewCompat.setOnApplyWindowInsetsListener(this) { view, insets ->
        val bars = insets.getInsets(
            WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or
                WindowInsetsCompat.Type.ime()
        )
        view.setPadding(bars.left + extra, bars.top + extra, bars.right + extra, bars.bottom + extra)
        insets
    }
    ViewCompat.requestApplyInsets(this)
}
