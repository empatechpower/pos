package com.rezein.hub

import org.json.JSONObject
import java.util.Locale

/**
 * The parts of the Soundbox shell that have nothing Android in them, so they are tested on a normal computer: where the web app is,
 * which voice a language asks for, and what the support screen is told about the device.
 */
object SoundboxShell {
    /** The page the shell opens: the shop's own address, at /soundbox. */
    fun startUrl(address: String): String = Enroll.normalise(address) + "/soundbox"

    /** A shop address worth trying: something with a dot (or localhost), no spaces. */
    fun looksLikeAddress(address: String): Boolean {
        val a = address.trim().removePrefix("https://").removePrefix("http://").trimEnd('/')
        return a.isNotEmpty() && !a.contains(' ') && (a.contains('.') || a.startsWith("localhost"))
    }

    /** Only the shop's own pages stay inside the shell; anything else opens in the browser. */
    fun sameHost(pageUrlHost: String?, baseUrl: String): Boolean = pageUrlHost != null && pageUrlHost.equals(java.net.URI(baseUrl).host, ignoreCase = true)

    /** The voice for a language tag from the web app ("en-SG", "zh-CN", "cmn"). English when the tag is not one we announce in. */
    fun localeFor(lang: String?): Locale = when {
        lang == null -> Locale("en", "SG")
        lang.startsWith("zh", ignoreCase = true) || lang.startsWith("cmn", ignoreCase = true) -> Locale.SIMPLIFIED_CHINESE
        lang.equals("en-US", ignoreCase = true) -> Locale.US
        else -> Locale("en", "SG")
    }

    /** What to fall back to when the device has no voice for that language (handbook 8.3: en-SG if available, else en-US). */
    fun fallbackFor(locale: Locale): Locale? = if (locale.language == "en" && locale.country != "US") Locale.US else null

    /** The chimes the web app may ask for; anything else is not played. */
    fun knownChime(kind: String?): Boolean = kind == "success" || kind == "error" || kind == "new_qr"

    /** For the Soundbox's settings screen and for support: model, Android version, app version. */
    fun deviceInfo(model: String, androidVersion: String, appVersion: String): String =
        JSONObject().put("model", model).put("android", androidVersion).put("app", appVersion).put("shell", "apk").toString()
}
