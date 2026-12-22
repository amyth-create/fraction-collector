package dev.secondbrain.m0

import android.content.Context
import android.graphics.Rect
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.webkit.WebView

/**
 * WebView that adds the four highlight colours to Android's own text-selection
 * toolbar (the floating bar with Copy / Share). Experiment for M0: if this works
 * on the target device, M2 does not need a separate highlight button.
 */
class ReaderWebView(context: Context) : WebView(context) {

    /** Called with a colour name from [COLOURS] when the user picks one. */
    var onHighlightColour: ((String) -> Unit)? = null

    override fun startActionMode(callback: ActionMode.Callback, type: Int): ActionMode? =
        super.startActionMode(HighlightMenu(callback), type)

    private inner class HighlightMenu(private val inner: ActionMode.Callback) : ActionMode.Callback2() {

        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
            val created = inner.onCreateActionMode(mode, menu)
            addColours(menu)
            return created
        }

        override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
            val changed = inner.onPrepareActionMode(mode, menu)
            // The WebView may rebuild its menu here, which would drop our items.
            return addColours(menu) || changed
        }

        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
            val index = item.itemId - ID_BASE
            if (index in COLOURS.indices) {
                onHighlightColour?.invoke(COLOURS[index].first)
                mode.finish()
                return true
            }
            return inner.onActionItemClicked(mode, item)
        }

        override fun onDestroyActionMode(mode: ActionMode) = inner.onDestroyActionMode(mode)

        override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) {
            if (inner is ActionMode.Callback2) {
                inner.onGetContentRect(mode, view, outRect)
            } else {
                super.onGetContentRect(mode, view, outRect)
            }
        }

        private fun addColours(menu: Menu): Boolean {
            if (menu.findItem(ID_BASE) != null) return false
            COLOURS.forEachIndexed { i, (_, label) ->
                menu.add(Menu.NONE, ID_BASE + i, i, label)
                    .setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
            }
            return true
        }
    }

    companion object {
        private const val ID_BASE = 0x4D30
        /** Colour name sent to the page, and the label shown in the toolbar (plan 7.3). */
        val COLOURS = listOf(
            "yellow" to "Method",
            "green" to "Result",
            "red" to "Disagree",
            "blue" to "Follow up",
        )
    }
}
