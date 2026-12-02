package com.rezein.hub

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

class SoundboxShellTest {
    @Test fun opensTheShopsOwnSoundboxPage() {
        assertEquals("https://soi19.rezein.com/soundbox", SoundboxShell.startUrl("soi19.rezein.com"))
        assertEquals("https://demo.rezein.com/soundbox", SoundboxShell.startUrl(" https://demo.rezein.com/ "))
        assertEquals("http://localhost:8790/soundbox", SoundboxShell.startUrl("http://localhost:8790"))
        assertTrue(SoundboxShell.looksLikeAddress("demo.rezein.com")); assertTrue(SoundboxShell.looksLikeAddress("https://demo.rezein.com/"))
        assertFalse(SoundboxShell.looksLikeAddress("")); assertFalse(SoundboxShell.looksLikeAddress("my shop")); assertFalse(SoundboxShell.looksLikeAddress("rezein"))
    }

    @Test fun onlyTheShopsPagesStayInsideTheShell() {
        assertTrue(SoundboxShell.sameHost("demo.rezein.com", "https://demo.rezein.com"))
        assertTrue(SoundboxShell.sameHost("DEMO.rezein.com", "https://demo.rezein.com"))
        assertFalse(SoundboxShell.sameHost("evil.example.com", "https://demo.rezein.com"))
        assertFalse(SoundboxShell.sameHost(null, "https://demo.rezein.com"))
    }

    @Test fun theVoiceForALanguageWithEnglishWhenUnsure() {
        assertEquals(Locale("en", "SG"), SoundboxShell.localeFor("en-SG"))
        assertEquals(Locale("en", "SG"), SoundboxShell.localeFor(null))
        assertEquals(Locale("en", "SG"), SoundboxShell.localeFor("fr-FR"))
        assertEquals(Locale.US, SoundboxShell.localeFor("en-US"))
        assertEquals(Locale.SIMPLIFIED_CHINESE, SoundboxShell.localeFor("zh-CN"))
        assertEquals(Locale.SIMPLIFIED_CHINESE, SoundboxShell.localeFor("cmn"))
        // No Singapore English voice on the device: American English, as the handbook says. Nothing to fall back to from there.
        assertEquals(Locale.US, SoundboxShell.fallbackFor(Locale("en", "SG")))
        assertNull(SoundboxShell.fallbackFor(Locale.US))
        assertNull(SoundboxShell.fallbackFor(Locale.SIMPLIFIED_CHINESE))
    }

    @Test fun onlyTheThreeChimesAndTheSupportInformation() {
        assertTrue(SoundboxShell.knownChime("success")); assertTrue(SoundboxShell.knownChime("error")); assertTrue(SoundboxShell.knownChime("new_qr"))
        assertFalse(SoundboxShell.knownChime("alarm")); assertFalse(SoundboxShell.knownChime(null))
        val info = JSONObject(SoundboxShell.deviceInfo("samsung SM-T220", "13", "0.1.4-soundbox"))
        assertEquals("samsung SM-T220", info.getString("model")); assertEquals("13", info.getString("android")); assertEquals("0.1.4-soundbox", info.getString("app")); assertEquals("apk", info.getString("shell"))
    }
}
