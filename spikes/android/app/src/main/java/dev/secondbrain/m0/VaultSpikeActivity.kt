package dev.secondbrain.m0

import android.content.Intent
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.documentfile.provider.DocumentFile
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.concurrent.Executors

/**
 * Spike B: write the vault through the Storage Access Framework.
 *
 * What it proves:
 *  - A folder picked once stays writable after the app restarts.
 *  - The app can create the vault layout of plan section 7.1 and write a note,
 *    a PDF and the write log.
 *  - Re-exporting highlights replaces only the app's own section (plan 7.4).
 *  - How long it takes to walk the vault, which sets the search-index design.
 *
 * Opening the result in Obsidian is a manual step: in Obsidian choose
 * "Open folder as vault" and pick the same folder.
 */
class VaultSpikeActivity : ComponentActivity() {

    private val prefs by lazy { getSharedPreferences("m0", MODE_PRIVATE) }
    private val io = Executors.newSingleThreadExecutor()
    private lateinit var log: TextView

    private val pickTree = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) onTreePicked(uri)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

        fun button(label: String, action: () -> Unit) = Button(this).apply {
            text = label
            setOnClickListener { action() }
        }.also { root.addView(it, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)) }

        button("1. Pick vault folder") { pickTree.launch(null) }
        button("2. Write test note, PDF and log") { background { writeTestFiles(it) } }
        button("3. Re-export highlights only") { background { reExportHighlights(it) } }
        button("4. Walk the vault and time it") { background { walkVault(it) } }

        log = TextView(this).apply {
            typeface = Typeface.MONOSPACE
            textSize = 13f
            setTextIsSelectable(true)
            setPadding(0, dp(12), 0, 0)
        }
        root.addView(ScrollView(this).apply { addView(log) }, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))

        setContentView(root)
        root.padForSystemBars(extra = dp(16))

        reportSavedFolder()
    }

    // ------------------------------------------------------------ folder

    private fun onTreePicked(uri: Uri) {
        contentResolver.takePersistableUriPermission(
            uri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
        )
        prefs.edit().putString(KEY_VAULT, uri.toString()).apply()
        say("Picked: $uri")
        reportSavedFolder()
    }

    private fun savedUri(): Uri? = prefs.getString(KEY_VAULT, null)?.let(Uri::parse)

    private fun reportSavedFolder() {
        val uri = savedUri()
        if (uri == null) {
            say("No vault folder yet. Create a folder such as Documents/ReaderVault in the picker and choose it.")
            return
        }
        val grant = contentResolver.persistedUriPermissions.firstOrNull { it.uri == uri }
        val ok = grant != null && grant.isReadPermission && grant.isWritePermission
        say("Saved folder: ${DocumentFile.fromTreeUri(this, uri)?.name}")
        say(if (ok) "[PASS] permission persisted (read + write)" else "[FAIL] permission is gone; pick the folder again")
    }

    private fun vaultRoot(): DocumentFile? {
        val uri = savedUri() ?: return null
        return DocumentFile.fromTreeUri(this, uri)?.takeIf { it.canWrite() }
    }

    // ------------------------------------------------------------ steps

    private fun writeTestFiles(root: DocumentFile) {
        val t0 = System.nanoTime()
        val papers = dir(root, "papers")
        val pdfDir = dir(papers, "pdf")
        dir(root, "concepts")
        val logDir = dir(root, "_log")
        say("[PASS] folders papers/, papers/pdf/, concepts/, _log/  (${ms(t0)} ms)")

        val t1 = System.nanoTime()
        val note = file(papers, NOTE_NAME)
        val existed = note.length() > 0
        if (existed) {
            say("Note already exists; left as it is. Use step 3 to test re-export.")
        } else {
            writeText(note, newNote())
            say("[PASS] wrote papers/$NOTE_NAME  (${ms(t1)} ms)")
        }

        val t2 = System.nanoTime()
        val pdf = file(pdfDir, PDF_NAME)
        contentResolver.openOutputStream(pdf.uri, "wt")!!.use { out ->
            assets.open("sample/sample.pdf").use { it.copyTo(out) }
        }
        say("[PASS] wrote papers/pdf/$PDF_NAME, ${pdf.length()} bytes  (${ms(t2)} ms)")

        val t3 = System.nanoTime()
        val writeLog = file(logDir, "notion-writes.md")
        val before = if (writeLog.length() > 0) readText(writeLog) else "# Notion write log\n\n"
        val line = "- ${now()} | M0 spike test | Status | Unread -> Reading\n"
        writeText(writeLog, before + line)
        say("[PASS] appended to _log/notion-writes.md  (${ms(t3)} ms)")

        val back = readText(note)
        say(if (back.contains("## Highlights")) "[PASS] note reads back, ${back.length} chars" else "[FAIL] note did not read back")
        say("Now open this folder as a vault in Obsidian and type something under '## My notes'.")
    }

    private fun reExportHighlights(root: DocumentFile) {
        val note = root.findFile("papers")?.findFile(NOTE_NAME)
        if (note == null) {
            say("Run step 2 first.")
            return
        }
        val t0 = System.nanoTime()
        val before = readText(note)
        val stamp = now()
        val highlights = """
            |- "Resolution of the critical pair improved from 0.8 to 1.9." (p. 1) #result ^h-0001
            |  - Note: re-exported at $stamp
            |- "Peak tracking between runs remains the main obstacle." (p. 2) #method ^h-0002
            |- "Limitations include a single stationary phase." (p. 3) #disagree ^h-0003
            |
        """.trimMargin()
        val after = replaceSection(before, "## Highlights", highlights)
        writeText(note, after)

        val myNotesBefore = sectionBody(before, "## My notes")
        val myNotesAfter = sectionBody(readText(note), "## My notes")
        say("re-export took ${ms(t0)} ms")
        say(
            if (myNotesBefore == myNotesAfter) "[PASS] '## My notes' unchanged (${myNotesBefore.trim().length} chars of your text kept)"
            else "[FAIL] '## My notes' changed during re-export"
        )
    }

    private fun walkVault(root: DocumentFile) {
        val treeUri = savedUri() ?: return
        val t0 = System.nanoTime()
        var files = 0
        var folders = 0
        val stack = ArrayDeque<String>()
        stack.add(DocumentsContract.getTreeDocumentId(treeUri))
        val columns = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        )
        while (stack.isNotEmpty()) {
            val children = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, stack.removeLast())
            contentResolver.query(children, columns, null, null, null)?.use { cursor ->
                while (cursor.moveToNext()) {
                    if (cursor.getString(1) == DocumentsContract.Document.MIME_TYPE_DIR) {
                        folders++
                        stack.add(cursor.getString(0))
                    } else {
                        files++
                    }
                }
            }
        }
        val fast = ms(t0)

        val t1 = System.nanoTime()
        val viaDocumentFile = countWithDocumentFile(root)
        val slow = ms(t1)

        say("vault holds $files files in $folders folders")
        say("walk with one query per folder: $fast ms")
        say("walk with DocumentFile.listFiles: $slow ms ($viaDocumentFile files)")
        say("The index should use the first method and compare last-modified times.")
    }

    private fun countWithDocumentFile(folder: DocumentFile): Int {
        var count = 0
        for (child in folder.listFiles()) {
            count += if (child.isDirectory) countWithDocumentFile(child) else 1
        }
        return count
    }

    // ------------------------------------------------------------ helpers

    private fun background(step: (DocumentFile) -> Unit) {
        val root = vaultRoot()
        if (root == null) {
            say("Pick a vault folder first (step 1).")
            return
        }
        io.execute {
            try {
                step(root)
            } catch (e: Exception) {
                say("[FAIL] ${e.javaClass.simpleName}: ${e.message}")
            }
        }
    }

    private fun dir(parent: DocumentFile, name: String): DocumentFile =
        parent.findFile(name)?.takeIf { it.isDirectory }
            ?: parent.createDirectory(name)
            ?: error("cannot create folder $name")

    /** A generic MIME type keeps the file name exactly as given, extension included. */
    private fun file(parent: DocumentFile, name: String): DocumentFile =
        parent.findFile(name)
            ?: parent.createFile("application/octet-stream", name)
            ?: error("cannot create file $name")

    private fun writeText(target: DocumentFile, text: String) {
        contentResolver.openOutputStream(target.uri, "wt")!!.use { it.write(text.toByteArray(Charsets.UTF_8)) }
    }

    private fun readText(source: DocumentFile): String =
        contentResolver.openInputStream(source.uri)!!.use { it.readBytes().toString(Charsets.UTF_8) }

    private fun newNote(): String = """
        |---
        |title: "Closed-loop Bayesian optimisation of HPLC methods: an M0 test document"
        |authors: [Spike A, Spike B]
        |year: 2026
        |venue: "M0"
        |doi: 10.0000/m0.spike
        |notion_url: https://app.notion.com/p/example
        |status: Reading
        |relevance: Core
        |concepts: ["[[Bayesian optimisation]]"]
        |build_component: [Surrogate model]
        |source_pdf: papers/pdf/$PDF_NAME
        |tags: [paper]
        |---
        |
        |## Highlights
        |
        |- "Resolution of the critical pair improved from 0.8 to 1.9." (p. 1) #result ^h-0001
        |
        |## My notes
        |
        |## AI notes
        |
    """.trimMargin()

    private fun now(): String = LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"))

    private fun ms(startNanos: Long): Long = (System.nanoTime() - startNanos) / 1_000_000

    private fun say(line: String) = runOnUiThread { log.append(line + "\n") }

    override fun onDestroy() {
        io.shutdown()
        super.onDestroy()
    }

    companion object {
        private const val KEY_VAULT = "vault_tree_uri"
        private const val NOTE_NAME = "m0-spike-test.md"
        private const val PDF_NAME = "m0-sample.pdf"

        /** Index range of a section body: after its heading line, up to the next "## " heading or the end. */
        private fun sectionRange(markdown: String, heading: String): IntRange? {
            val start = Regex("(?m)^" + Regex.escape(heading) + "[ \\t]*\\r?$").find(markdown) ?: return null
            val bodyStart = (start.range.last + 1).coerceAtMost(markdown.length)
            val next = Regex("(?m)^## ").find(markdown, bodyStart)
            val bodyEnd = next?.range?.first ?: markdown.length
            return bodyStart until bodyEnd
        }

        fun sectionBody(markdown: String, heading: String): String =
            sectionRange(markdown, heading)?.let { markdown.substring(it) } ?: ""

        /** Replaces one section's body and leaves every other character of the note alone. */
        fun replaceSection(markdown: String, heading: String, newBody: String): String {
            val range = sectionRange(markdown, heading)
                ?: return markdown.trimEnd() + "\n\n$heading\n\n$newBody\n"
            return markdown.substring(0, range.first) + "\n\n" + newBody.trim('\n') + "\n\n" + markdown.substring(range.last + 1)
        }
    }
}
