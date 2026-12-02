package com.rezein.hub

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.media.AudioManager
import android.media.ToneGenerator
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

/**
 * The Rezein Soundbox as an Android app (Virtual Soundbox handbook v1.0, section 4): a thin shell around the shop's web app at
 * /soundbox. What it adds is what a browser cannot promise: a voice that speaks with no tap after the device starts, a screen that
 * stays on, and full screen. Everything about payments stays in the web app and on the server; nothing secret is kept here beyond
 * what the web app keeps itself (its own device token, in this app's private storage).
 *
 * The web app finds `soundboxNative` and uses it; it exposes exactly the five calls the handbook lists.
 */
class SoundboxActivity : Activity() {
    private var web: WebView? = null
    private var tts: TextToSpeech? = null
    @Volatile private var ttsReady = false
    private val prefs by lazy { getSharedPreferences("soundbox", Context.MODE_PRIVATE) }

    /** What the web app can call. Only the shop's own pages are loaded here, so only the shop can reach it. */
    private inner class Native {
        /** Say it now, replacing anything still being said. Throws when the device has no voice, so the web app falls back to chimes and a longer screen. */
        @JavascriptInterface fun speak(text: String, lang: String?) {
            val t = tts
            if (t == null || !ttsReady) throw IllegalStateException("no voice on this device")
            val want = SoundboxShell.localeFor(lang)
            if (t.setLanguage(want) < TextToSpeech.LANG_AVAILABLE) SoundboxShell.fallbackFor(want)?.let { t.setLanguage(it) }
            if (t.speak(text, TextToSpeech.QUEUE_FLUSH, null, "rz-" + System.nanoTime()) != TextToSpeech.SUCCESS) throw IllegalStateException("the voice refused")
        }
        @JavascriptInterface fun chime(kind: String?) {
            if (!SoundboxShell.knownChime(kind)) return
            val tone = when (kind) { "error" -> ToneGenerator.TONE_PROP_NACK; "new_qr" -> ToneGenerator.TONE_PROP_BEEP; else -> ToneGenerator.TONE_PROP_ACK }
            try { ToneGenerator(AudioManager.STREAM_MUSIC, 100).also { g -> g.startTone(tone, 400); web?.postDelayed({ g.release() }, 700) } } catch (_: Exception) { /* no tone on this device */ }
        }
        /** The announcement must be heard: the media volume goes to its top before speaking. It is not put back during a shift. */
        @JavascriptInterface fun setVolumeToMax() {
            try { val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager; am.setStreamVolume(AudioManager.STREAM_MUSIC, am.getStreamMaxVolume(AudioManager.STREAM_MUSIC), 0) } catch (_: Exception) {}
        }
        @JavascriptInterface fun keepAwake(on: Boolean) {
            runOnUiThread { if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
        }
        @JavascriptInterface fun getDeviceInfo(): String = SoundboxShell.deviceInfo("${Build.MANUFACTURER} ${Build.MODEL}", Build.VERSION.RELEASE ?: "", BuildConfig.VERSION_NAME)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        actionBar?.hide() // no title strip: the whole screen is the Soundbox
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) // a counter screen: on from the start, whatever the page asks later
        volumeControlStream = AudioManager.STREAM_MUSIC
        tts = TextToSpeech(applicationContext) { status -> ttsReady = status == TextToSpeech.SUCCESS }
        val base = prefs.getString("baseUrl", null)
        if (base == null) askAddress(null) else open(base)
    }

    /** First run (or the page could not be reached): which shop is this Soundbox for? */
    private fun askAddress(problem: String?) {
        val pad = (24 * resources.displayMetrics.density).toInt()
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER; setPadding(pad, pad, pad, pad); setBackgroundColor(Color.rgb(11, 20, 70)) }
        val title = TextView(this).apply { text = "Rezein Soundbox"; textSize = 28f; setTextColor(Color.WHITE); gravity = Gravity.CENTER }
        val help = TextView(this).apply { text = problem ?: "Type the shop's web address, the one its POS is opened at."; textSize = 16f; setTextColor(Color.WHITE); gravity = Gravity.CENTER; setPadding(0, pad / 2, 0, pad / 2) }
        val field = EditText(this).apply {
            hint = "yourshop.rezein.com"; setText(prefs.getString("baseUrl", "")?.removePrefix("https://") ?: "")
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI; setSingleLine(); setTextColor(Color.BLACK); setBackgroundColor(Color.WHITE); setPadding(pad / 2, pad / 2, pad / 2, pad / 2)
        }
        val go = Button(this).apply { text = "Open"; textSize = 18f }
        go.setOnClickListener {
            val typed = field.text.toString()
            if (!SoundboxShell.looksLikeAddress(typed)) { help.text = "That does not look like a web address. For example: yourshop.rezein.com"; return@setOnClickListener }
            val b = Enroll.normalise(typed)
            prefs.edit().putString("baseUrl", b).apply()
            open(b)
        }
        box.addView(title); box.addView(help); box.addView(field, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)); box.addView(go)
        setContentView(box)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun open(base: String) {
        val w = WebView(this)
        w.settings.javaScriptEnabled = true
        w.settings.domStorageEnabled = true
        w.settings.mediaPlaybackRequiresUserGesture = false // chimes made by the page play without a tap as well
        w.setBackgroundColor(Color.rgb(11, 20, 70))
        w.addJavascriptInterface(Native(), "soundboxNative")
        w.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (SoundboxShell.sameHost(request.url.host, base)) return false
                startActivity(Intent(Intent.ACTION_VIEW, request.url))
                return true
            }
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                // Only when the Soundbox page itself cannot be opened (no internet at start, or a wrong address). The web app shows its own
                // "offline" screen once it has loaded, so a later drop never lands here.
                if (request.isForMainFrame && view.url?.let { Uri.parse(it).path }?.startsWith("/soundbox") != false && view.progress < 100) {
                    runOnUiThread { askAddress("Could not open ${Uri.parse(base).host}. Check the internet connection and the address, then press Open.") }
                }
            }
        }
        web = w
        setContentView(w)
        immersive()
        w.loadUrl(SoundboxShell.startUrl(base))
    }

    private fun immersive() {
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
    }
    override fun onWindowFocusChanged(hasFocus: Boolean) { super.onWindowFocusChanged(hasFocus); if (hasFocus && web != null) immersive() }
    @Deprecated("Deprecated in Java") override fun onBackPressed() { /* a counter device: Back does not leave the Soundbox */ }
    override fun onDestroy() { try { tts?.shutdown() } catch (_: Exception) {}; web?.destroy(); super.onDestroy() }
}
