package dev.secondbrain.m0

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.IntentCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.IOException

/**
 * Spike A: PDF.js in a WebView, text selection passed to Kotlin.
 *
 * What it proves:
 *  - PDF.js loads from bundled assets with no network access.
 *  - A text selection reaches Kotlin as quote + page + rectangles in PDF points.
 *  - Kotlin can hand stored highlights back and the page redraws them at any zoom.
 */
class PdfSpikeActivity : ComponentActivity() {

    private lateinit var webView: ReaderWebView
    private lateinit var status: TextView
    private lateinit var titleView: TextView

    /** null means the bundled sample. */
    private var currentUri: Uri? = null
    private var loadCounter = 0

    private val openPdf = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) loadPdf(uri)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

        val bar = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        bar.addView(Button(this).apply {
            text = "Open PDF"
            setOnClickListener { openPdf.launch(arrayOf("application/pdf")) }
        })
        bar.addView(Button(this).apply {
            text = "Sample"
            setOnClickListener { loadPdf(null) }
        })
        titleView = TextView(this).apply {
            textSize = 14f
            setPadding(dp(12), 0, 0, 0)
            maxLines = 1
        }
        bar.addView(titleView, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        root.addView(bar, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))

        webView = ReaderWebView(this)
        root.addView(webView, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))

        status = TextView(this).apply {
            typeface = Typeface.MONOSPACE
            textSize = 12f
            maxLines = 5
            setPadding(dp(8), dp(4), dp(8), dp(4))
            text = "Kotlin side: waiting for the viewer."
        }
        root.addView(status, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))

        setContentView(root)
        root.padForSystemBars()

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", ModuleAwareAssets(WebViewAssetLoader.AssetsPathHandler(this)))
            .addPathHandler("/doc/", DocumentHandler())
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
        }
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                assetLoader.shouldInterceptRequest(request.url)
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                Log.d(TAG, "${message.messageLevel()} ${message.sourceId()}:${message.lineNumber()} ${message.message()}")
                return true
            }
        }
        webView.addJavascriptInterface(Bridge(), "AndroidBridge")
        webView.onHighlightColour = { colour ->
            webView.evaluateJavascript("window.readerApi && window.readerApi.highlightSelection('$colour')", null)
        }

        loadPdf(sharedPdf(intent))
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        sharedPdf(intent)?.let { loadPdf(it) }
    }

    /** A PDF handed over by "Share" or "Open with" from another app. */
    private fun sharedPdf(intent: Intent?): Uri? = when (intent?.action) {
        Intent.ACTION_VIEW -> intent.data
        Intent.ACTION_SEND -> IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
        else -> null
    }

    private fun loadPdf(uri: Uri?) {
        currentUri = uri
        loadCounter++
        val docKey = uri?.toString() ?: "sample"
        titleView.text = uri?.lastPathSegment ?: "Bundled sample PDF"
        val url = Uri.parse("https://$ASSET_HOST/assets/reader/index.html").buildUpon()
            .appendQueryParameter("file", "/doc/current.pdf?n=$loadCounter")
            .appendQueryParameter("doc", docKey)
            .build()
        webView.loadUrl(url.toString())
    }

    /** Serves the PDF being read at https://appassets.androidplatform.net/doc/... */
    private inner class DocumentHandler : WebViewAssetLoader.PathHandler {
        override fun handle(path: String): WebResourceResponse? {
            val uri = currentUri
            return try {
                val stream = if (uri != null) contentResolver.openInputStream(uri) else assets.open("sample/sample.pdf")
                if (stream == null) null else WebResourceResponse("application/pdf", null, stream)
            } catch (e: IOException) {
                Log.e(TAG, "Cannot open PDF", e)
                null
            } catch (e: SecurityException) {
                Log.e(TAG, "No permission for PDF", e)
                null
            }
        }
    }

    /**
     * The stock assets handler does not know the .mjs extension, and a WebView refuses
     * to run a JavaScript module that is not served with a JavaScript MIME type.
     */
    private class ModuleAwareAssets(
        private val delegate: WebViewAssetLoader.PathHandler,
    ) : WebViewAssetLoader.PathHandler {
        override fun handle(path: String): WebResourceResponse? {
            val response = delegate.handle(path) ?: return null
            when {
                path.endsWith(".mjs") || path.endsWith(".js") -> response.mimeType = "text/javascript"
                path.endsWith(".wasm") -> response.mimeType = "application/wasm"
                path.endsWith(".ftl") -> response.mimeType = "text/plain"
            }
            return response
        }
    }

    /** Methods the page calls. They run on a WebView thread, not the UI thread. */
    private inner class Bridge {

        @JavascriptInterface
        fun onReady(json: String) {
            show("Viewer ready: $json")
        }

        @JavascriptInterface
        fun onHighlight(docKey: String, json: String) {
            HighlightStore.add(docKey, json)
            val h = JSONObject(json)
            val quote = h.optString("quote")
            show(
                "Received ${h.optString("id")}  page ${h.optInt("page")}  ${h.optString("colour")}  " +
                    "${h.optJSONArray("rects")?.length() ?: 0} rects  #${h.optJSONArray("tags")?.optString(0)}\n" +
                    "\"${quote.take(160)}${if (quote.length > 160) "..." else ""}\"\n" +
                    "Stored for this document: ${HighlightStore.count(docKey)}"
            )
        }

        @JavascriptInterface
        fun getHighlights(docKey: String): String = HighlightStore.json(docKey)

        @JavascriptInterface
        fun clearHighlights(docKey: String) {
            HighlightStore.clear(docKey)
            show("Cleared highlights for this document.")
        }

        @JavascriptInterface
        fun onError(message: String) {
            Log.e(TAG, message)
            show("ERROR from page: $message")
        }
    }

    private fun show(text: String) = runOnUiThread { status.text = text }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }

    companion object {
        private const val TAG = "M0Reader"
        private const val ASSET_HOST = WebViewAssetLoader.DEFAULT_DOMAIN
    }
}

/**
 * Stand-in for the Room database of M2. Holds highlight JSON in memory so the
 * round trip Kotlin -> page can be tested by reloading the document.
 */
object HighlightStore {
    private val byDoc = mutableMapOf<String, MutableList<String>>()

    @Synchronized fun add(docKey: String, json: String) {
        byDoc.getOrPut(docKey) { mutableListOf() }.add(json)
    }

    @Synchronized fun json(docKey: String): String = byDoc[docKey]?.joinToString(",", "[", "]") ?: "[]"

    @Synchronized fun count(docKey: String): Int = byDoc[docKey]?.size ?: 0

    @Synchronized fun clear(docKey: String) {
        byDoc.remove(docKey)
    }
}
