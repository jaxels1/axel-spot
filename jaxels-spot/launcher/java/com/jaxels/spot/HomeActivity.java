package com.jaxels.spot;

import android.Manifest;
import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.AudioManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONException;
import org.json.JSONObject;

import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;

/**
 * The Spot's home screen: the jaxels page fullscreen, edge to edge on the round display.
 * The brain (BrainService) serves the page on localhost; until it answers, the loading lights keep playing.
 * Hardware buttons are handled here: volume changes the real volume and the eyes show it; the mute button
 * (remapped to F12 by the flash zip) mutes the mics on a tap and opens the power menu when held for 3 seconds.
 */
public final class HomeActivity extends Activity {
    static final String TAG = "jaxels";
    static final String PAGE = "http://localhost:" + BrainService.PORT + "/";
    private static final long HOLD_FOR_POWER_MS = 3000;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private WebView web;
    private LoadingView loading;
    private View sleepCover;
    private SpotBridge bridge;
    private AudioManager audio;
    private boolean pageLoaded, asleep, powerFired, waiting;
    /** The brightness slider in quick settings (a window override, so it needs no permission); none until it is moved. */
    private float brightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
    private final Runnable powerHold = () -> { powerFired = true; send("power-menu", new JSONObject()); };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setDecorFitsSystemWindows(false);
        audio = getSystemService(AudioManager.class);
        restoreScreen(); // after a crash during bedtime: the screen stays on by day again
        registerReceiver(zoneChanged, new IntentFilter(Intent.ACTION_TIMEZONE_CHANGED));
        // The Spot has no lock: jaxels shows over Android's lock screen and dismisses it, so a boot lands on the eyes.
        android.app.KeyguardManager keyguard = getSystemService(android.app.KeyguardManager.class);
        if (keyguard != null && !keyguard.isDeviceSecure()) keyguard.requestDismissKeyguard(this, null);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        web = new WebView(this);
        loading = new LoadingView(this);
        sleepCover = new View(this);
        sleepCover.setBackgroundColor(Color.BLACK);
        sleepCover.setVisibility(View.GONE);
        sleepCover.setOnClickListener((v) -> wake());
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        root.addView(loading, new FrameLayout.LayoutParams(-1, -1));
        root.addView(sleepCover, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        // Android shows its bars for a few seconds after a swipe from the screen's edge, even in full screen (no app can
        // turn that off): the moment they come up, they are put away again. While jaxels is in front they are empty
        // anyway (SystemUi.lock: no back, home or recents buttons, no clock or icons).
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (hasWindowFocus() && insets.isVisible(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars())) view.post(this::hideSystemBars);
            return view.onApplyWindowInsets(insets);
        });

        configureWeb();
        bridge = new SpotBridge(this);
        web.addJavascriptInterface(bridge, "JaxelsSpot");
        startForegroundService(new Intent(this, BrainService.class));
        Updater.schedule(this);
        askForPermissions();
        waitForBrain();
        FirstRun.start(this); // Wi-Fi and key left by the web flasher, once
        watchRoomLight();
    }

    /** The room's light in lux from the Spot's light sensor, or -1 before the first reading (or without a sensor). The
     * night clock's Auto brightness follows it. Reading a light sensor needs no permission. */
    private volatile float roomLux = -1;
    private void watchRoomLight() {
        android.hardware.SensorManager sensors = getSystemService(android.hardware.SensorManager.class);
        android.hardware.Sensor light = sensors == null ? null : sensors.getDefaultSensor(android.hardware.Sensor.TYPE_LIGHT);
        if (light == null) return;
        sensors.registerListener(new android.hardware.SensorEventListener() {
            @Override public void onSensorChanged(android.hardware.SensorEvent event) { roomLux = event.values[0]; }
            @Override public void onAccuracyChanged(android.hardware.Sensor sensor, int accuracy) { }
        }, light, android.hardware.SensorManager.SENSOR_DELAY_NORMAL);
    }
    /** The sensor sends a reading only when the light changes (measured Dec 9 2026: after a restart in a steady dark room,
     * no event for minutes), so until the first one this reads the sensor driver's own value (world-readable). */
    float roomLight() {
        if (roomLux >= 0) return roomLux;
        try (java.io.BufferedReader in = new java.io.BufferedReader(new java.io.FileReader("/sys/bus/iio/devices/iio:device1/in_illuminance_input"))) {
            float lux = Float.parseFloat(in.readLine().trim());
            return lux >= 0 ? lux : -1;
        } catch (Exception e) { return -1; }
    }

    private void configureWeb() {
        WebView.setWebContentsDebuggingEnabled(true); // chrome://inspect over USB debugging, for diagnosing the Spot
        web.setBackgroundColor(Color.BLACK);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setLongClickable(false);
        web.setOnLongClickListener((v) -> true);
        web.setHapticFeedbackEnabled(false);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // replies play without a tap
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !request.getUrl().toString().startsWith(PAGE); // the Spot only ever shows its own page
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (url.startsWith(PAGE)) { pageLoaded = true; sendVolume(false); ui.postDelayed(() -> { if (pageLoaded) pageReady(); }, 20_000); }
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) { pageLoaded = false; showLoading(); ui.postDelayed(() -> waitForBrain(), 1500); }
            }
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                Log.e(TAG, "WebView renderer gone; restarting the page");
                recreate();
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                if (!request.getOrigin().toString().startsWith(PAGE.substring(0, PAGE.length() - 1))) { request.deny(); return; }
                List<String> granted = new ArrayList<>();
                for (String resource : request.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource) && has(Manifest.permission.RECORD_AUDIO)) granted.add(resource);
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource) && has(Manifest.permission.CAMERA)) granted.add(resource);
                }
                if (granted.isEmpty()) request.deny(); else request.grant(granted.toArray(new String[0]));
            }
            @Override public boolean onConsoleMessage(ConsoleMessage message) {
                Log.i(TAG, "page: " + message.message() + " (" + message.sourceId() + ":" + message.lineNumber() + ")");
                return true;
            }
        });
    }

    /** Polls the brain until it answers, then opens the page. The loading lights play meanwhile. */
    private void waitForBrain() {
        if (waiting) return;
        waiting = true;
        new Thread(() -> {
            while (!isDestroyed()) {
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(PAGE + "api/state").openConnection();
                    c.setConnectTimeout(800); c.setReadTimeout(2500);
                    int code = c.getResponseCode(); c.disconnect();
                    if (code == 200) break;
                } catch (Exception ignored) { }
                try { Thread.sleep(400); } catch (InterruptedException e) { return; }
            }
            ui.post(() -> { waiting = false; if (!isDestroyed()) web.loadUrl(PAGE); });
        }, "jaxels-wait").start();
    }

    void showLoading() { loading.animate().cancel(); loading.setAlpha(1f); loading.setVisibility(View.VISIBLE); loading.start(); }

    /** The page calls this once its eyes are on screen; the loading lights hand over to the page's own. */
    void pageReady() {
        ui.post(() -> loading.animate().alpha(0f).setDuration(220).withEndAction(() -> { loading.setVisibility(View.GONE); loading.stop(); }));
    }

    float loadingPhase() { return loading.phase(); }

    /** The Spot is always on mains power and its mute key no longer acts as a power key, so the screen never sleeps by
     *  itself, even in Android's own settings screens. "Sleep the screen" in the power menu dims it instead. */
    private void stayAwake() {
        try { android.provider.Settings.Global.putInt(getContentResolver(), android.provider.Settings.Global.STAY_ON_WHILE_PLUGGED_IN, 7); }
        catch (SecurityException e) { Log.w(TAG, "cannot keep the screen on while plugged in", e); }
    }

    boolean has(String permission) { return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED; }

    /** Asks for one permission on the Spot's screen (the Wi-Fi list needs location), once until it is answered. */
    private volatile boolean asking;
    void askFor(String permission) {
        if (asking || has(permission)) return;
        asking = true;
        ui.post(() -> requestPermissions(new String[] { permission }, 2));
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        if (code == 2) asking = false;
    }

    private void askForPermissions() {
        List<String> missing = new ArrayList<>();
        for (String p : new String[] { Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA }) if (!has(p)) missing.add(p);
        if (!missing.isEmpty()) requestPermissions(missing.toArray(new String[0]), 1);
    }

    /** Sends an event to the page as a `jaxels-spot` DOM event. */
    void send(String type, JSONObject data) {
        ui.post(() -> {
            if (!pageLoaded || web == null) return;
            try {
                data.put("type", type);
                web.evaluateJavascript("window.dispatchEvent(new CustomEvent('jaxels-spot',{detail:" + data + "}))", null);
            } catch (JSONException e) { Log.e(TAG, "event", e); }
        });
    }

    /** The baby monitor: the wake word's 80 ms pieces gathered into 200 ms (3,200 samples, 16 kHz) and handed to the page
     * as 16-bit little-endian PCM in base64; the page sends them on to the listening phone. Called on the wake thread. */
    private final short[] monitorBuffer = new short[3200];
    private int monitorFill;
    void monitorSound(short[] chunk) {
        for (short sample : chunk) {
            monitorBuffer[monitorFill++] = sample;
            if (monitorFill == monitorBuffer.length) {
                java.nio.ByteBuffer bytes = java.nio.ByteBuffer.allocate(monitorBuffer.length * 2).order(java.nio.ByteOrder.LITTLE_ENDIAN);
                for (short s : monitorBuffer) bytes.putShort(s);
                monitorFill = 0;
                try { send("monitor-sound", new JSONObject().put("pcm", android.util.Base64.encodeToString(bytes.array(), android.util.Base64.NO_WRAP))); }
                catch (JSONException ignored) { }
            }
        }
    }

    private void sendVolume(boolean show) {
        int max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC), now = audio.getStreamVolume(AudioManager.STREAM_MUSIC);
        try { send("volume", new JSONObject().put("value", Math.round(100f * now / Math.max(1, max))).put("show", show)); } catch (JSONException ignored) { }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        boolean down = event.getAction() == KeyEvent.ACTION_DOWN;
        if (code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN) {
            if (down && asleep) { wake(); return true; }
            if (down) {
                audio.adjustStreamVolume(AudioManager.STREAM_MUSIC,
                    code == KeyEvent.KEYCODE_VOLUME_UP ? AudioManager.ADJUST_RAISE : AudioManager.ADJUST_LOWER, 0);
                sendVolume(true);
            }
            return true; // never show Android's volume bar
        }
        if (code == KeyEvent.KEYCODE_F12 || code == KeyEvent.KEYCODE_MUTE) {
            if (down && event.getRepeatCount() == 0) { powerFired = false; ui.postDelayed(powerHold, HOLD_FOR_POWER_MS); }
            else if (!down) {
                ui.removeCallbacks(powerHold);
                if (!powerFired) { if (asleep) wake(); else send("key", keyEvent("mute")); }
            }
            return true;
        }
        if (asleep && down) { wake(); return true; }
        return super.dispatchKeyEvent(event);
    }

    private static JSONObject keyEvent(String key) {
        try { return new JSONObject().put("key", key); } catch (JSONException e) { return new JSONObject(); }
    }

    @Override public void onBackPressed() { /* the Spot is always home */ }

    /**
     * "Sleep the screen" from the power menu, and bedtime: black at the lowest backlight, or (off) the screen fully off,
     * which Android allows a launcher only by letting the screen time out: "stay on while plugged in" goes off and the
     * timeout to its shortest (10 s) until the screen wakes again. Either way jaxels keeps listening, ringing and updating.
     * The settings it changes are noted first and put back on wake and on every start, so a crash cannot leave the Spot
     * timing out by day. A tap, a button or the wake word lights the screen again.
     */
    void sleep(boolean off) {
        ui.post(() -> {
            asleep = true;
            sleepCover.setVisibility(View.VISIBLE);
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            // The panel's lowest level. Measured on the Spot (Dec 9 2026): a window brightness under 0.04, 0 included, is
            // ignored and the backlight stays at the day level (166), so "black" was lit from behind; 0.04 gives 11.
            lp.screenBrightness = LOWEST;
            getWindow().setAttributes(lp);
            if (off && offWorks && !screenOff) turnScreenOff();
        });
    }

    private volatile boolean screenOff;
    /** False after the microphone went silent with the screen off (WakeWord): from then on bedtime stays "dark". */
    private volatile boolean offWorks = true;
    private static final String PREFS = "screen", SAVED_TIMEOUT = "timeout";

    private void turnScreenOff() {
        try {
            android.content.SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            int timeout = android.provider.Settings.System.getInt(getContentResolver(), android.provider.Settings.System.SCREEN_OFF_TIMEOUT, 60000);
            if (!prefs.contains(SAVED_TIMEOUT)) prefs.edit().putInt(SAVED_TIMEOUT, timeout).commit();
            android.provider.Settings.Global.putInt(getContentResolver(), android.provider.Settings.Global.STAY_ON_WHILE_PLUGGED_IN, 0);
            android.provider.Settings.System.putInt(getContentResolver(), android.provider.Settings.System.SCREEN_OFF_TIMEOUT, 10000);
            // The Spot's Android shows an always-on ambient screen (SystemUI's doze) when the screen goes off: measured
            // Dec 9 2026, the panel stayed on at backlight 160. Off means off: always-on is turned off here.
            android.provider.Settings.Secure.putInt(getContentResolver(), "doze_always_on", 0);
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            screenOff = true;
            Log.i(TAG, "bedtime: screen turning off");
        } catch (Exception e) {
            Log.w(TAG, "bedtime: the screen cannot turn off, staying dark", e);
            offWorks = false;
            restoreScreen();
        }
    }

    /** Puts back what turnScreenOff changed (also on every start). */
    private void restoreScreen() {
        screenOff = false;
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        stayAwake();
        android.content.SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        if (prefs.contains(SAVED_TIMEOUT)) {
            try { android.provider.Settings.System.putInt(getContentResolver(), android.provider.Settings.System.SCREEN_OFF_TIMEOUT, prefs.getInt(SAVED_TIMEOUT, 60000)); }
            catch (Exception e) { Log.w(TAG, "screen timeout not restored", e); }
            prefs.edit().remove(SAVED_TIMEOUT).commit();
        }
    }

    boolean screenIsOff() { return screenOff; }

    /** The microphone heard only silence with the screen off (WakeWord): light it again as a black screen instead. */
    void screenOffFailed() {
        if (!screenOff) return;
        offWorks = false;
        Log.w(TAG, "bedtime: the microphone was silent with the screen off; staying dark instead");
        ui.post(() -> { restoreScreen(); lightUp(); });
        try { send("bedtime", new JSONObject().put("fallback", "dark")); } catch (JSONException ignored) { }
    }

    String screenState() { return screenOff ? "off" : asleep ? "dark" : night ? "night" : "on"; }

    /** Bedtime's night clock: the page shows the clock itself; the backlight goes to `level` (0 = the panel's lowest)
     * instead of the day brightness. wake() puts the day brightness back. */
    private volatile boolean night;
    static final float LOWEST = 0.04f;
    void night(float level) {
        ui.post(() -> {
            if (screenOff) { restoreScreen(); lightUp(); }
            asleep = false; night = true;
            sleepCover.setVisibility(View.GONE);
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.screenBrightness = Math.max(LOWEST, Math.min(1f, level));
            getWindow().setAttributes(lp);
        });
    }

    /** Turns the screen itself back on (it may be off, not only black). */
    private void lightUp() {
        android.os.PowerManager power = getSystemService(android.os.PowerManager.class);
        @SuppressWarnings("deprecation")
        android.os.PowerManager.WakeLock bright = power.newWakeLock(android.os.PowerManager.SCREEN_BRIGHT_WAKE_LOCK
            | android.os.PowerManager.ACQUIRE_CAUSES_WAKEUP | android.os.PowerManager.ON_AFTER_RELEASE, "jaxels:wake");
        bright.acquire(3000);
    }

    void wake() {
        ui.post(() -> {
            if (screenOff) { restoreScreen(); lightUp(); }
            if (night && !asleep) {
                night = false;
                WindowManager.LayoutParams lp = getWindow().getAttributes();
                lp.screenBrightness = brightness;
                getWindow().setAttributes(lp);
                return;
            }
            if (!asleep) return;
            asleep = false; night = false;
            sleepCover.setVisibility(View.GONE);
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.screenBrightness = brightness;
            getWindow().setAttributes(lp);
            send("resume", new JSONObject());
        });
    }

    /** The volume slider in quick settings, 0 to 100. The page already shows the level, so nothing is sent back. */
    void setVolume(double percent) {
        int max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
        audio.setStreamVolume(AudioManager.STREAM_MUSIC, (int) Math.round(Math.max(0, Math.min(100, percent)) / 100 * max), 0);
    }

    /** The brightness slider in quick settings, 5 to 100. A sleeping screen stays dark and wakes at this level. */
    void setBrightness(double percent) {
        float level = (float) (Math.max(5, Math.min(100, percent)) / 100);
        ui.post(() -> {
            brightness = level;
            if (asleep || night) return;
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.screenBrightness = level;
            getWindow().setAttributes(lp);
        });
    }

    /** Android's own brightness setting as a percentage, the slider's starting point; -1 if it cannot be read. */
    double systemBrightness() {
        try { return Math.round(android.provider.Settings.System.getInt(getContentResolver(), android.provider.Settings.System.SCREEN_BRIGHTNESS) * 100 / 255.0); }
        catch (android.provider.Settings.SettingNotFoundException e) { return -1; }
    }

    void openSettings(String kind) {
        ui.post(() -> {
            Intent intent = new Intent("wifi".equals(kind) ? android.provider.Settings.ACTION_WIFI_SETTINGS : android.provider.Settings.ACTION_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try { startActivity(intent); } catch (Exception e) { Log.e(TAG, "settings", e); }
        });
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) hideSystemBars();
    }

    private void hideSystemBars() {
        WindowInsetsController bars = getWindow().getInsetsController();
        if (bars == null) return;
        bars.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
        bars.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
    }

    @Override protected void onResume() {
        super.onResume(); SystemUi.lock(this, true); hideSystemBars(); if (pageLoaded) sendVolume(false);
        // Started again while in front, the brain's service may use the microphone with the screen off (Android 11
        // lets a service hear only if it was started while the app was in front).
        startForegroundService(new Intent(this, BrainService.class));
    }
    @Override protected void onPause() { super.onPause(); SystemUi.lock(this, false); }

    /**
     * The page keeps the time zone it started with, so a new time zone reloads it. The brain restarts
     * on its own for the same change; the reload waits a few seconds for it.
     */
    private final BroadcastReceiver zoneChanged = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            ui.postDelayed(() -> { if (web != null && !isDestroyed()) web.loadUrl(PAGE); }, 4000);
        }
    };

    @Override
    protected void onDestroy() {
        try { unregisterReceiver(zoneChanged); } catch (IllegalArgumentException ignored) { }
        ui.removeCallbacksAndMessages(null);
        if (bridge != null) bridge.close();
        if (web != null) { web.destroy(); web = null; }
        super.onDestroy();
    }
}
