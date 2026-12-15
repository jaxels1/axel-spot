package com.jaxels.spot;

import android.content.Intent;
import android.media.AudioManager;
import android.os.Bundle;
import android.os.PowerManager;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Log;
import android.webkit.JavascriptInterface;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * `window.JaxelsSpot` in the page. Only the Spot's own page (localhost) is ever loaded, so these calls stay local.
 * Methods run on a WebView binder thread; anything touching views goes through HomeActivity, which posts to the UI thread.
 */
final class SpotBridge {
    private final HomeActivity home;
    private final TextToSpeech tts;
    private final WakeWord wake;
    private final PcMic pcMic;
    private final WifiPicker wifi;
    private final BtSpeaker bt;
    private volatile boolean ttsReady;

    SpotBridge(HomeActivity home) {
        this.home = home;
        wake = new WakeWord(home);
        pcMic = new PcMic(home);
        wifi = new WifiPicker(home);
        bt = new BtSpeaker(home);
        tts = new TextToSpeech(home, (status) -> ttsReady = status == TextToSpeech.SUCCESS);
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) { speech(id, "start", -1, null); }
            @Override public void onDone(String id) { speech(id, "end", -1, null); }
            @Override public void onError(String id) { speech(id, "error", -1, "synthesis-failed"); }
            @Override public void onError(String id, int code) { speech(id, "error", -1, "synthesis-failed-" + code); }
            @Override public void onStop(String id, boolean interrupted) { speech(id, "end", -1, null); }
            // Each word as the engine starts it, so the eyes react on the word being spoken.
            @Override public void onRangeStart(String id, int start, int end, int frame) { speech(id, "boundary", start, null); }
        });
    }

    private void speech(String id, String event, int charIndex, String error) {
        try {
            JSONObject data = new JSONObject().put("id", id).put("event", event);
            if (charIndex >= 0) data.put("charIndex", charIndex);
            if (error != null) data.put("error", error);
            home.send("tts", data);
        } catch (JSONException ignored) { }
    }

    @JavascriptInterface public boolean ttsReady() { return ttsReady; }

    @JavascriptInterface
    public void speak(String id, String text, double rate, double pitch, double volume) {
        if (!ttsReady) { speech(id, "error", -1, "synthesis-unavailable"); return; }
        tts.setSpeechRate((float) Math.max(.3, Math.min(3, rate)));
        tts.setPitch((float) Math.max(.3, Math.min(2.5, pitch)));
        Bundle params = new Bundle();
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, (float) Math.max(0, Math.min(1, volume)));
        params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC);
        if (tts.speak(text, TextToSpeech.QUEUE_ADD, params, id) != TextToSpeech.SUCCESS) speech(id, "error", -1, "synthesis-failed");
    }

    @JavascriptInterface public void stopSpeaking() { tts.stop(); }

    /** The reply language (a tag like de or pt-BR) for the Android voice; it keeps its own when it has no voice for it. */
    @JavascriptInterface public void voiceLanguage(String tag) {
        if (!ttsReady || tag == null || tag.trim().isEmpty()) return;
        java.util.Locale locale = java.util.Locale.forLanguageTag(tag.trim());
        int result = tts.isLanguageAvailable(locale);
        if (result >= TextToSpeech.LANG_AVAILABLE) tts.setLanguage(locale);
        else android.util.Log.i(HomeActivity.TAG, "no Android voice for " + tag);
    }

    /** Listen for the wake word on the Spot (WakeWord) while the phrase is set; "" stops listening and lets the microphone go. */
    @JavascriptInterface public void wakeListen(String phrase) { wake.listen(phrase != null && !phrase.trim().isEmpty()); }

    /** True while music plays: the wake word must then score higher (WakeWord.strict). */
    @JavascriptInterface public void wakeStrict(boolean on) { wake.strict(on); }

    /** "Stop" with no wake word, while an alarm or timer rings (WakeWord.stopWord). */
    @JavascriptInterface public void stopWord(boolean on) { wake.stopWord(on); }

    /** The wake word sensitivity setting: low, normal or high (WakeWord.sensitivity). */
    @JavascriptInterface public void wakeSensitivity(String level) { wake.sensitivity(level); }
    /** A surer wake word for a while, after false wakes (WakeWord.backoff). */
    @JavascriptInterface public void wakeBackoff(int seconds) { wake.backoff(seconds); }
    /** Echo cancellation on the wake word's microphone (WakeWord.echo), and what it last was: on, off, not available. */
    @JavascriptInterface public void wakeEcho(boolean on) { wake.echo(on); }
    @JavascriptInterface public String echoState() { return wake.echoState(); }

    /** Bedtime (settings, Bedtime): "off" turns the screen fully off, "dark" leaves it on black at its lowest level, "on"
     * lights it again, "night:<0..1>" shows the page (the night clock) at that backlight level. jaxels keeps listening for the wake word, ringing alarms and playing music either way. */
    @JavascriptInterface public void screen(String mode) {
        if ("on".equals(mode)) home.wake();
        else if (mode != null && mode.startsWith("night:")) {
            try { home.night(Float.parseFloat(mode.substring(6))); } catch (NumberFormatException e) { home.sleep(false); }
        }
        else home.sleep("off".equals(mode));
    }
    /** The room's light in lux (the Spot's light sensor), -1 if unknown: the night clock's Auto brightness. */
    @JavascriptInterface public double roomLight() { return home.roomLight(); }
    @JavascriptInterface public String screenState() { return home.screenState(); }

    /** True: only "hey computer" wakes jaxels; false: plain "computer" does too (WakeWord.needsHey). */
    @JavascriptInterface public void wakeHey(boolean on) { wake.needsHey(on); }
    /** The wake words chosen in settings, up to two model names joined by commas (WakeWord.words); empty for the "hey computer" setting. */
    @JavascriptInterface public void wakeWords(String list) { wake.words(list); }
    /** The baby monitor (see WakeWord.monitor): on while a phone listens; detect off when only the monitor wants the mic. */
    @JavascriptInterface public void monitor(boolean on) { wake.monitor(on); }
    @JavascriptInterface public void wakeDetect(boolean on) { wake.detect(on); }

    /** Microphone mode (PcMic): the Spot's microphone as a microphone of the computer it is plugged into, through the
     * jaxels relay there. Its progress comes back as "mic" events: connecting, on, off, failed (with a reason). */
    @JavascriptInterface public void micMode(boolean on, boolean silent, int seconds) { if (on) pcMic.start(silent, seconds); else pcMic.stop(); }
    @JavascriptInterface public void micMute(boolean on) { pcMic.mute(on); }

    /** "wifi" opens Android's Wi-Fi screen; anything else opens Android settings. Home always returns to jaxels. */
    @JavascriptInterface public void openSettings(String kind) { home.openSettings(kind); }

    /** The settings page's Wi-Fi picker (WifiPicker): the networks nearby, joining one and forgetting one, as JSON. */
    @JavascriptInterface public String wifiNetworks() { return wifi.networks(); }
    @JavascriptInterface public String wifiJoin(String ssid, String password) { return wifi.join(ssid, password); }
    @JavascriptInterface public String wifiForget(String ssid) { return wifi.forget(ssid); }

    @JavascriptInterface public void pageReady() { home.pageReady(); }

    @JavascriptInterface public double loadingPhase() { return home.loadingPhase(); }

    /** The sliders in quick settings: the speaker volume and the screen brightness, both 0 to 100. */
    @JavascriptInterface public void setVolume(double percent) { home.setVolume(percent); }
    @JavascriptInterface public void setBrightness(double percent) { home.setBrightness(percent); }
    @JavascriptInterface public double brightness() { return home.systemBrightness(); }

    /** The power menu drawn in the eyes: sleep (backlight off, still listening), restart or off. */
    @JavascriptInterface
    public void power(String action) {
        Log.i(HomeActivity.TAG, "power " + action);
        if ("sleep".equals(action)) { home.sleep(false); return; }
        PowerManager power = home.getSystemService(PowerManager.class);
        if ("restart".equals(action)) { power.reboot(null); return; }
        if ("off".equals(action)) {
            try {
                Intent off = new Intent("com.android.internal.intent.action.REQUEST_SHUTDOWN");
                off.putExtra("android.intent.extra.KEY_CONFIRM", false);
                off.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                home.startActivity(off);
            } catch (Exception e) {
                try { PowerManager.class.getMethod("shutdown", boolean.class, String.class, boolean.class).invoke(power, false, "jaxels", false); }
                catch (Exception again) { Log.e(HomeActivity.TAG, "power off", again); }
            }
        }
    }

    /** Version and update state for the settings page. */
    @JavascriptInterface
    public String info() {
        try {
            return new JSONObject().put("version", BuildInfo.VERSION_NAME).put("versionCode", BuildInfo.VERSION_CODE)
                .put("repo", BuildInfo.REPO).put("update", Updater.status(home)).toString();
        } catch (JSONException e) { return "{}"; }
    }

    @JavascriptInterface public void checkForUpdates() { Updater.checkNow(home); }

    // The Spot as a Bluetooth speaker (BtSpeaker): state as JSON, pairing for some seconds, the phone's playback.
    @JavascriptInterface public String btState() { return bt.state(); }
    @JavascriptInterface public String btPair(int seconds) { return bt.pair(seconds); }
    @JavascriptInterface public void btControl(String what) { bt.control(what == null ? "" : what); }
    @JavascriptInterface public void btDisconnect() { bt.disconnect(); }

    void close() { wake.close(); pcMic.stop(); bt.close(); tts.stop(); tts.shutdown(); }
}
