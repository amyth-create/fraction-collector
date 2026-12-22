package dev.secondbrain.m0

import android.content.Intent
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity

/** Launcher for the two on-device M0 spikes. The Notion spike is a Python script. */
class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

        root.addView(TextView(this).apply {
            text = "Second-Brain Reader: M0 spikes"
            textSize = 22f
        })
        root.addView(TextView(this).apply {
            text = "A: PDF.js text selection in a WebView.\nB: vault write through the Storage Access Framework."
            textSize = 15f
            setPadding(0, dp(8), 0, dp(24))
        })
        root.addView(Button(this).apply {
            text = "Spike A: reader and highlights"
            setOnClickListener { startActivity(Intent(this@MainActivity, PdfSpikeActivity::class.java)) }
        })
        root.addView(Button(this).apply {
            text = "Spike B: vault write"
            setOnClickListener { startActivity(Intent(this@MainActivity, VaultSpikeActivity::class.java)) }
        })

        setContentView(root)
        root.padForSystemBars(extra = dp(24))
    }
}
